import { isValuationDate, isValuationTimestamp, validValuationField, financialSetIssue, type ValuationField, type ValuationProvenance, type ValuationUnit } from "./valuation-provenance";

export const VALUATION_MODEL_VERSION = "eps-cash-per-v1";
export const GROWTH_RANGE = [-0.9, 1] as const;
export const PER_RANGE = [0, 100] as const;
export const SCENARIO_KEYS = ["bear", "base", "bull"] as const;
export type ScenarioKey = typeof SCENARIO_KEYS[number];
export interface ValuationScenario { growth: ValuationField; dilution: ValuationField; terminalPER: ValuationField }
export interface ValuationSettings {
  version: 1;
  modelVersion: typeof VALUATION_MODEL_VERSION;
  label: string;
  illustrative: boolean;
  companyType: "general" | "bank" | "other";
  projectionStart: string;
  /** Exact knowledge instant for observed inputs; manual dates are not evidence of historical availability. */
  knowledgeCutoff: string | null;
  price: ValuationField;
  earnings: { route: "eps"; eps: ValuationField } | { route: "net-income"; netIncome: ValuationField; shares: ValuationField };
  horizon: ValuationField;
  payout: ValuationField;
  targetAnnualReturn: ValuationField;
  scenarios: Record<ScenarioKey, ValuationScenario>;
}
export type ValuationIssue = { kind: "invalid" | "inapplicable"; message: string };
export type ValuationFailure = { ok: false; issues: ValuationIssue[] };
export interface ValuationYear { year: number; eps: number; dividend: number; cumulativeDividends: number; netIncome?: number; shares?: number }
export interface ValuationProjection {
  ok: true; initialEPS: number; currentPER: number; terminalEPS: number; terminalPrice: number;
  dividends: number; terminalWealth: number; totalReturn: number; annualReturn: number; years: ValuationYear[];
}
export type ValuationResult = ValuationProjection | ValuationFailure;
export type ReverseSolution =
  | { status: "solved"; value: number; verifiedAnnualReturn: number; residual: number }
  | { status: "no-solution"; range: readonly [number, number]; endpointAnnualReturns?: readonly [number, number] }
  | { status: "multiple"; range: readonly [number, number] }
  | { status: "invalid"; message: string };

export function valuationFields(s: ValuationSettings): [string, ValuationField, ValuationUnit][] {
  return [
    ["現在価格", s.price, "currency/share"], ["検討年数", s.horizon, "years"], ["配当性向", s.payout, "ratio"], ["目標年率", s.targetAnnualReturn, "ratio"],
    ...(s.earnings.route === "eps" ? [["基準EPS", s.earnings.eps, "currency/share"] as [string, ValuationField, ValuationUnit]] :
      [["基準純利益", s.earnings.netIncome, "million-currency"], ["基準株式数", s.earnings.shares, "million-shares"]] as [string, ValuationField, ValuationUnit][]),
    ...SCENARIO_KEYS.flatMap((key): [string, ValuationField, ValuationUnit][] => [[`${key}成長率`, s.scenarios[key].growth, "ratio"], [`${key}株式数変化率`, s.scenarios[key].dilution, "ratio"], [`${key}期末PER`, s.scenarios[key].terminalPER, "multiple"]]),
  ];
}
export function validateValuation(s: ValuationSettings): ValuationIssue[] {
  const issues: ValuationIssue[] = [];
  const invalid = (message: string) => issues.push({ kind: "invalid", message });
  const inapplicable = (message: string) => issues.push({ kind: "inapplicable", message });
  if (s.version !== 1 || s.modelVersion !== VALUATION_MODEL_VERSION) invalid("設定・モデル版が未対応です。");
  if (!isValuationDate(s.projectionStart)) invalid("予測起点の日付が不正です。");
  if (s.knowledgeCutoff !== null && (!isValuationTimestamp(s.knowledgeCutoff) || s.knowledgeCutoff.slice(0, 10) !== s.projectionStart)) invalid("知識時点は予測起点の日付ラベルと同じ日を明示した、UTCまたはoffset付きISO日時が必要です。");
  if (s.companyType !== "general") inapplicable("銀行・その他の業態にはこのPERモデルを適用しません。正利益の一般事業会社が対象です。");
  for (const [name, field, unit] of valuationFields(s)) {
    if (!validValuationField(field)) invalid(`${name}: 有限数と有効な由来・基準情報が必要です。`);
    else if (field.provenance.unit !== unit) inapplicable(`${name}: 単位が${unit}と一致しません。`);
  }
  if (issues.some((i) => i.kind === "invalid")) return issues;
  const financialIssue = financialSetIssue(valuationFields(s).map(([, field]) => field));
  if (financialIssue) invalid(financialIssue);
  if (issues.some((i) => i.kind === "invalid")) return issues;
  if (!(s.price.value > 0)) invalid("現在価格は正の値が必要です。");
  if (!Number.isInteger(s.horizon.value) || s.horizon.value < 1 || s.horizon.value > 30) invalid("検討年数は1〜30の整数です。");
  if (s.payout.value < 0 || s.payout.value > 1) invalid("配当性向は0〜100%です。");
  if (s.targetAnnualReturn.value < -1) invalid("目標年率は-100%以上です。");
  const fundamentals = s.earnings.route === "eps" ? [s.earnings.eps] : [s.earnings.netIncome, s.earnings.shares];
  const earnings = fundamentals[0];
  if (!(earnings.value > 0)) inapplicable("利益が0または赤字の企業には適用できません。");
  if (s.earnings.route === "net-income" && !(s.earnings.shares.value > 0)) invalid("株式数は百万株で正の値が必要です。");
  const p = s.price.provenance;
  if (!p.currency || !/^[A-Z]{3}$/.test(p.currency)) inapplicable("価格の通貨（3文字）が必要です。");
  if (p.priceBasis !== "unadjusted" && p.priceBasis !== "split-adjusted") inapplicable("価格は配当調整なしの基準が必要です。配当込み・基準不明の価格は使えません。");
  if (!p.splitBasis || !p.shareClass) inapplicable("価格の株式分割基準と株式種類が不明です。");
  for (const field of fundamentals) {
    const m = field.provenance;
    if (m.currency !== p.currency) inapplicable("価格・利益・株式数の通貨メタデータが一致しません。為替換算は行いません。");
    if (!m.splitBasis || m.splitBasis !== p.splitBasis || !m.shareClass || m.shareClass !== p.shareClass) inapplicable("価格・利益・株式数の分割基準または株式種類が不明・不一致です。");
    if (!m.reportingScope || !m.accountingPeriod || !m.accountingStandard) inapplicable("利益・株式数には連結/単体、年次会計期間、会計基準の指定が必要です。");
    if (m.reportingScope !== earnings.provenance.reportingScope || m.accountingStandard !== earnings.provenance.accountingStandard ||
      m.accountingPeriod?.kind !== earnings.provenance.accountingPeriod?.kind ||
      m.accountingPeriod?.start !== earnings.provenance.accountingPeriod?.start || m.accountingPeriod?.end !== earnings.provenance.accountingPeriod?.end) inapplicable("純利益と株式数の会計期間・連結/単体・会計基準が一致しません。");
    if (m.referenceDate > s.projectionStart || (m.accountingPeriod && m.accountingPeriod.end > s.projectionStart)) inapplicable("基準日・会計期末が予測起点より後です。将来の財務を現在値として使えません。");
  }
  const financialSources = fundamentals.map((f) => (f.overriddenObservation?.provenance ?? f.provenance).observation?.financialEvidence).filter((e) => e !== undefined);
  if (financialSources.length > 1 && financialSources.some((e) => e.issuerCik !== financialSources[0].issuerCik || e.ticker !== financialSources[0].ticker || e.accession !== financialSources[0].accession)) inapplicable("財務の発行体・銘柄・提出が一致しません。");
  for (const [, field] of valuationFields(s)) {
    const m = field.provenance;
    const original = field.overriddenObservation?.provenance ?? m;
    const financial = original.observation?.financialEvidence;
    if (financial) {
      const observation = original.observation!;
      if (!s.knowledgeCutoff) inapplicable("財務由来の自己仮定にも元観測と照合する知識時点が必要です。");
      if (financial.fiscalPeriodEnd > s.projectionStart || financial.filedDate > s.projectionStart) inapplicable("元財務の会計期末または提出日が予測起点より後です。自己仮定への変更でも過去へ持ち込めません。");
      if (s.knowledgeCutoff && observation.publishedAt && Date.parse(observation.publishedAt) > Date.parse(s.knowledgeCutoff)) inapplicable("元財務の公開が知識時点より後です。自己仮定への変更でも適用できません。");
      if (m.origin === "manual" && observation.publishedAt === null && s.knowledgeCutoff && Date.parse(observation.retrievedAt) > Date.parse(s.knowledgeCutoff)) inapplicable("公開不明の元財務を取得前の知識時点へコピーできません。独立した手入力は自己仮定です。");
    }
    if (m.origin === "observed" || m.origin === "derived") {
      if (!s.knowledgeCutoff) inapplicable("観測値・計算値には公開時刻を照合する明示的な知識時点（offset付き日時）が必要です。");
      if (!m.observation || m.observation.publishedAt === null) inapplicable("公開時刻が不明の観測値・計算値は、この起点で既知と確認できないため適用できません。観測の由来は保持します。");
      else if (s.knowledgeCutoff && Date.parse(m.observation.publishedAt) > Date.parse(s.knowledgeCutoff)) inapplicable("知識時点より後に公開された値は適用できません（UTC/offsetを瞬間へ換算して比較）。");
    }
  }
  if (p.referenceDate !== s.projectionStart) inapplicable("価格の基準日と予測起点を揃えてください。");
  for (const key of SCENARIO_KEYS) {
    const scenario = s.scenarios[key];
    if (scenario.growth.value <= -1) invalid(`${key}: 成長率は-100%より大きくしてください。`);
    if (scenario.dilution.value <= -1) invalid(`${key}: 株式数変化率は-100%より大きくしてください。`);
    if (scenario.terminalPER.value < 0) invalid(`${key}: 期末PERは0以上です。`);
  }
  return issues;
}
function projectUnchecked(s: ValuationSettings, scenario: ValuationScenario): ValuationResult {
  const initialEPS = s.earnings.route === "eps" ? s.earnings.eps.value : s.earnings.netIncome.value / s.earnings.shares.value;
  const years: ValuationYear[] = [];
  let dividends = 0;
  for (let year = 1; year <= s.horizon.value; year++) {
    const netIncome = s.earnings.route === "net-income" ? s.earnings.netIncome.value * (1 + scenario.growth.value) ** year : undefined;
    const shares = s.earnings.route === "net-income" ? s.earnings.shares.value * (1 + scenario.dilution.value) ** year : undefined;
    const eps = s.earnings.route === "eps" ? initialEPS * (1 + scenario.growth.value) ** year : netIncome! / shares!;
    const dividend = s.payout.value * eps;
    dividends += dividend;
    if (!(eps > 0) || (s.payout.value > 0 && dividend === 0) || ![initialEPS, eps, dividend, dividends, ...(netIncome === undefined ? [] : [netIncome, shares!])].every(Number.isFinite) || shares === 0 || netIncome === 0) {
      return { ok: false, issues: [{ kind: "invalid", message: "派生値が数値範囲を超えました（オーバーフロー/アンダーフロー）。前提を見直してください。" }] };
    }
    years.push({ year, eps, dividend, cumulativeDividends: dividends, ...(netIncome === undefined ? {} : { netIncome, shares }) });
  }
  const terminalEPS = years[years.length - 1].eps;
  const terminalPrice = terminalEPS * scenario.terminalPER.value;
  const terminalWealth = terminalPrice + dividends;
  const wealthMultiple = terminalWealth / s.price.value;
  const totalReturn = wealthMultiple - 1;
  const annualReturn = wealthMultiple ** (1 / s.horizon.value) - 1;
  const currentPER = s.price.value / initialEPS;
  if (!(currentPER > 0) || (scenario.terminalPER.value > 0 && terminalPrice === 0) || (terminalWealth > 0 && wealthMultiple === 0) || ![currentPER, terminalEPS, terminalPrice, terminalWealth, totalReturn, annualReturn].every(Number.isFinite)) return { ok: false, issues: [{ kind: "invalid", message: "派生値が有限数になりません。価格・利益・倍率の桁を見直してください。" }] };
  return { ok: true, initialEPS, currentPER, terminalEPS, terminalPrice, dividends, terminalWealth, totalReturn, annualReturn, years };
}
export function projectValuation(s: ValuationSettings, key: ScenarioKey = "base"): ValuationResult {
  const issues = validateValuation(s);
  return issues.length ? { ok: false, issues } : projectUnchecked(s, s.scenarios[key]);
}
function candidate(s: ValuationSettings, key: ScenarioKey, property: "growth" | "terminalPER", value: number): ValuationScenario {
  return { ...s.scenarios[key], [property]: { ...s.scenarios[key][property], value } };
}
function targetWealth(s: ValuationSettings): number { return s.price.value * (1 + s.targetAnnualReturn.value) ** s.horizon.value; }
function verifySolution(s: ValuationSettings, result: ValuationResult, value: number): ReverseSolution {
  if (!result.ok) return { status: "invalid", message: result.issues.map((i) => i.message).join(" ") };
  const residual = result.annualReturn - s.targetAnnualReturn.value;
  return Number.isFinite(value) && Math.abs(residual) <= 1e-8
    ? { status: "solved", value, verifiedAnnualReturn: result.annualReturn, residual }
    : { status: "invalid", message: "逆算値の順計算による検算が数値精度内で一致しません。" };
}
export function solveRequiredGrowth(s: ValuationSettings, key: ScenarioKey = "base"): ReverseSolution {
  const issues = validateValuation(s);
  if (issues.length) return { status: "invalid", message: issues.map((i) => i.message).join(" ") };
  const target = targetWealth(s);
  if (!Number.isFinite(target) || (target === 0 && s.targetAnnualReturn.value > -1)) return { status: "invalid", message: "目標終端資産が数値範囲を超えました（オーバーフロー/アンダーフロー）。" };
  const low = projectUnchecked(s, candidate(s, key, "growth", GROWTH_RANGE[0]));
  const high = projectUnchecked(s, candidate(s, key, "growth", GROWTH_RANGE[1]));
  if (!low.ok || !high.ok) return { status: "invalid", message: "探索端点を有限数で評価できません。株式数変化率・利益の桁を見直してください。" };
  if (s.scenarios[key].terminalPER.value === 0 && s.payout.value === 0) return target === 0 ? { status: "multiple", range: GROWTH_RANGE } : { status: "no-solution", range: GROWTH_RANGE, endpointAnnualReturns: [-1, -1] };
  if (Math.abs(target - low.terminalWealth) <= Math.max(target, low.terminalWealth) * 1e-12) return verifySolution(s, low, GROWTH_RANGE[0]);
  if (Math.abs(target - high.terminalWealth) <= Math.max(target, high.terminalWealth) * 1e-12) return verifySolution(s, high, GROWTH_RANGE[1]);
  if (target < low.terminalWealth || target > high.terminalWealth) return { status: "no-solution", range: GROWTH_RANGE, endpointAnnualReturns: [low.annualReturn, high.annualReturn] };
  let left: number = GROWTH_RANGE[0], right: number = GROWTH_RANGE[1];
  for (let i = 0; i < 100; i++) {
    const middle = (left + right) / 2;
    const result = projectUnchecked(s, candidate(s, key, "growth", middle));
    if (!result.ok) return { status: "invalid", message: "探索中の派生値を有限数で評価できません。" };
    if (result.terminalWealth < target) left = middle; else right = middle;
  }
  const value = (left + right) / 2;
  return verifySolution(s, projectUnchecked(s, candidate(s, key, "growth", value)), value);
}
export function solveRequiredPER(s: ValuationSettings, key: ScenarioKey = "base"): ReverseSolution {
  const forward = projectValuation(s, key);
  if (!forward.ok) return { status: "invalid", message: forward.issues.map((i) => i.message).join(" ") };
  const target = targetWealth(s);
  if (!Number.isFinite(target) || (target === 0 && s.targetAnnualReturn.value > -1)) return { status: "invalid", message: "目標終端資産が数値範囲を超えました（オーバーフロー/アンダーフロー）。" };
  // At a target of exactly -100%, even the smallest positive cash dividend rules out zero wealth.
  if (s.targetAnnualReturn.value === -1 && forward.dividends > 0) return { status: "no-solution", range: PER_RANGE };
  const low = projectUnchecked(s, candidate(s, key, "terminalPER", PER_RANGE[0]));
  const high = projectUnchecked(s, candidate(s, key, "terminalPER", PER_RANGE[1]));
  if (!low.ok || !high.ok) return { status: "invalid", message: "倍率の探索端点を有限数で評価できません。" };
  const gross = 1 + s.targetAnnualReturn.value;
  // First-order roundoff scale, not a rigorous bound: H steps of EPS/dividend arithmetic,
  // plus H/gross sensitivity when reconstructing wealth from a rounded annual return.
  // Factor 8 allows several operations/pow rounding per step; it never widens the PER range.
  // gross=0 is the exact target W*=0, so it has no annual-to-wealth reconstruction term.
  const condition = gross === 0 ? 0 : Math.max(1, Math.abs(s.targetAnnualReturn.value)) / gross;
  const wealthError = 8 * Number.EPSILON * (s.horizon.value + 1) * high.terminalWealth +
    (gross === 0 ? 0 : 8 * Number.EPSILON * s.horizon.value * (1 + condition) * target);
  if (!Number.isFinite(wealthError)) return { status: "invalid", message: "必要倍率の数値誤差尺度を有限数で評価できません。" };
  if (target < low.terminalWealth && low.terminalWealth - target > wealthError ||
    target > high.terminalWealth && target - high.terminalWealth > wealthError) return { status: "no-solution", range: PER_RANGE };
  const wealthSpan = (PER_RANGE[1] - PER_RANGE[0]) * forward.terminalEPS;
  if (!(wealthSpan > wealthError)) return { status: "invalid", message: "配当に対して終端EPSの感度が小さく、必要PERを数値精度内で識別できません。" };
  const rawValue = (target - forward.dividends) / forward.terminalEPS;
  const value = rawValue >= -1e-10 && rawValue <= 100 + 1e-10 ? Math.max(0, Math.min(100, rawValue)) : rawValue;
  if (!Number.isFinite(value)) return { status: "invalid", message: "必要倍率を数値精度内で評価できません。" };
  if (value < PER_RANGE[0] || value > PER_RANGE[1]) return { status: "invalid", message: "目標が倍率の探索端点の数値誤差近傍にあり、範囲内の必要PERを識別できません。" };
  return verifySolution(s, projectUnchecked(s, candidate(s, key, "terminalPER", value)), value);
}
export function valuationSensitivity(s: ValuationSettings) {
  const growths = [...new Set([-0.1, -0.05, 0, 0.05, 0.1].map((delta) => Math.max(GROWTH_RANGE[0], Math.min(GROWTH_RANGE[1], s.scenarios.base.growth.value + delta))))];
  const multiples = [...new Set([-10, -5, 0, 5, 10].map((delta) => Math.max(0, Math.min(100, s.scenarios.base.terminalPER.value + delta))))];
  const issues = validateValuation(s);
  return { growths, multiples, cells: growths.map((growth) => multiples.map((per) => issues.length ? { ok: false, issues } as ValuationFailure : projectUnchecked(s, { ...candidate(s, "base", "growth", growth), terminalPER: { ...s.scenarios.base.terminalPER, value: per } }))) };
}

export function demoValuationSettings(): ValuationSettings {
  const provenance = (unit: ValuationUnit, fundamental = false): ValuationProvenance => ({ origin: "manual", unit, referenceDate: "2026-10-30", currency: ["ratio", "years", "multiple"].includes(unit) ? null : "JPY", reportingScope: fundamental ? "consolidated" : null,
    accountingPeriod: fundamental ? { kind: "annual", start: "2025-04-01", end: "2026-03-31" } : null, accountingStandard: fundamental ? "仮定の日本基準" : null,
    splitBasis: fundamental || unit === "currency/share" ? "2026-10-30の普通株基準（仮定）" : null, shareClass: fundamental || unit === "currency/share" ? "普通株" : null, priceBasis: unit === "currency/share" && !fundamental ? "unadjusted" : null });
  const field = (value: number, unit: ValuationUnit, fundamental = false): ValuationField => ({ value, provenance: provenance(unit, fundamental) });
  const scenario = (growth: number, per: number): ValuationScenario => ({ growth: field(growth, "ratio"), dilution: field(0, "ratio"), terminalPER: field(per, "multiple") });
  return { version: 1, modelVersion: VALUATION_MODEL_VERSION, label: "架空の一般事業会社（説明用）", illustrative: true, companyType: "general", projectionStart: "2026-10-30", knowledgeCutoff: null,
    price: field(1500, "currency/share"), earnings: { route: "eps", eps: field(100, "currency/share", true) }, horizon: field(5, "years"), payout: field(0.3, "ratio"), targetAnnualReturn: field(0.08, "ratio"),
    scenarios: { bear: scenario(0, 10), base: scenario(0.05, 15), bull: scenario(0.1, 20) } };
}
// A UTF-16 code unit uses at most three UTF-8 bytes (surrogate pairs use fewer).
export const VALUATION_JSON_MAX_CHARS = 200000;
export const VALUATION_JSON_MAX_BYTES = VALUATION_JSON_MAX_CHARS * 3;
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
/** Versioned settings only; derived results are recalculated. Incompatible bases may load, but never calculate. */
export function parseValuationSettings(json: string): { ok: true; settings: ValuationSettings } | { ok: false; error: string } {
  try {
    if (json.length > VALUATION_JSON_MAX_CHARS) throw new Error("large");
    const s: unknown = JSON.parse(json);
    if (!record(s) || s.version !== 1 || s.modelVersion !== VALUATION_MODEL_VERSION || typeof s.label !== "string" || s.label.length > 200 ||
      typeof s.illustrative !== "boolean" || typeof s.companyType !== "string" || !["general", "bank", "other"].includes(s.companyType) || !isValuationDate(s.projectionStart) || !(s.knowledgeCutoff === null || isValuationTimestamp(s.knowledgeCutoff)) ||
      !record(s.earnings) || typeof s.earnings.route !== "string" || !["eps", "net-income"].includes(s.earnings.route) || !record(s.scenarios) ||
      !SCENARIO_KEYS.every((key) => record(s.scenarios) && record(s.scenarios[key]) && ["growth", "dilution", "terminalPER"].every((property) => validValuationField((s.scenarios as Record<string, Record<string, unknown>>)[key][property])))) throw new Error("shape");
    const settings = s as unknown as ValuationSettings;
    if (!valuationFields(settings).every(([, field, unit]) => validValuationField(field) && (!field.provenance.observation?.financialEvidence || field.provenance.unit === unit))) throw new Error("field");
    if (financialSetIssue(valuationFields(settings).map(([, field]) => field))) throw new Error("financial-source");
    return { ok: true, settings };
  } catch { return { ok: false, error: "読込できません。対応する版の設定JSONと、各値・単位・基準情報（年次会計期間は350〜371日）を確認してください。" }; }
}
export function serializeValuationSettings(s: ValuationSettings): string {
  const json = JSON.stringify(s, null, 2);
  if (!parseValuationSettings(json).ok) throw new Error("有限数と有効な基準情報が揃った設定だけ保存できます。");
  return json;
}
