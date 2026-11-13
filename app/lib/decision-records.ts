import { isDecisionDate, marketToday, parseDecisionContext, serializeDecisionContext, type DecisionContext, type DecisionSnapshot } from "./decision-context";
import { PATHS_VERSION, decisionPathsSettingsId, type DecisionPathsResult, type PathGroup, type PathCondition } from "./decision-paths";
import { policyContentId, decisionPolicySettingsId, validatePolicySettings, type DecisionPoliciesResult, type PolicyId } from "./decision-policies";
import { POPULATION_VERSION, type PopulationResult } from "./decision-population";
import { tokyoDailySessionTimestamp } from "./stock-daily-timing";
import { SANITIZER_VERSION } from "./price-sanity";
import { compareDecisionPercent } from "./decision-threshold";
import type { StockData } from "./types";

export const DECISION_RECORD_VERSION = "decision-records-v1";
export const EQUALITY_RULE = "decision-percent-v1: same-sign nonzero tolerance=min(1e-10 pct-point,abs(boundary)*1e-12); zero exact";
type Snapshot = Extract<DecisionSnapshot, { ok: true }>;
export type PopulationView = Record<string, string>;
export interface DisplayedPopulation {
  version: typeof POPULATION_VERSION; context: DecisionContext; view: PopulationView; basisId: string;
  displayedAt: string; source: "/decision/population"; result: Omit<PopulationResult, "observations" | "exclusions"> & { observationsId: string; exclusionsId: string };
  dataQuality: StockData["dataQuality"] | null;
}
export type FrozenPathGroup = Omit<PathGroup, "paths" | "overlapExcluded"> & { adoptedId: string; overlapExcludedId: string };
export type FrozenPaths = Omit<DecisionPathsResult, "groups" | "candidates"> & {
  /** Missing on legacy records: do not infer which conditional panel was displayed. */
  s03Display?: { selectedGroupId: PathCondition; displayedGroupIds: PathGroup["id"][]; matchingGroupIds: PathGroup["id"][]; observedAt: string } | null;
  /** Missing on legacy endpoint-only snapshots; use decisionPathBandCoverage to report partial data. */
  bandsCoverage?: "all-steps";
  version: typeof PATHS_VERSION; source: "displayed-S03" | "S04-path-calculation"; observedAt: string;
  target: { kind: "terminal-close-return"; basisDate: string; basisClose: number; currency: string; remaining: number | null; operator: "lte"; lowerThresholdPct: number; returnUnit: "percent"; probabilityUnit: "fraction"; quantileMethod: "linear-(n-1)"; bandQuantiles: [0.1, 0.9] };
  groups: FrozenPathGroup[]; candidateCount: number; inputId: string; equalityRule: string;
};
export type FrozenPolicies = Omit<DecisionPoliciesResult, "cases" | "excluded" | "modelVersion"> & {
  modelVersion: "policies-v1" | "policies-v1.1"; caseCount: number; casesId: string; excludedId: string;
  executionRule: string; equalityRule: string;
};
export interface DecisionFrozen {
  version: typeof DECISION_RECORD_VERSION; context: DecisionContext; capturedAt: string; source: "/api/stock";
  basis: Omit<Snapshot["basis"], "eligiblePrices" | "historyPrices"> & {
    inputId: string; eligibleCount: number; historyCount: number; historyStart: string;
    baselineVolume20: number | null;
  };
  inspectionBasis?: { version: 1; date: string; currency: string; windowStart: string; windowCount: number; windowId: string };
  coverage: Snapshot["coverage"]; sanitizerVersion: number; dataQuality: StockData["dataQuality"] | null;
  population: { status: "observed"; display: DisplayedPopulation } | { status: "unconfirmed"; view: PopulationView; reason: string };
  paths: FrozenPaths | null; policies: FrozenPolicies | null;
  comparisonLoss: { value: number | null; unit: "return-fraction"; source: "user-specified" | "comparison-default" | "unavailable" };
}
export const THESIS_KINDS = { rebound: "短期反発", trend: "トレンド", participation: "長期の市場参加", growth: "利益成長", dividend: "配当", other: "その他" } as const;
export type ReviewCondition = { metric: "return-below" | "return-above" | "volume-ratio-below"; threshold: number } | { metric: "deadline" } | { metric: "fundamental-unconfirmed"; fact: string };
export interface DecisionRecordInput {
  id: string; version: typeof DECISION_RECORD_VERSION; clientCreatedAt: string;
  origin: "online-attempt" | "local-created" | "retrospective";
  thesis: { kind: keyof typeof THESIS_KINDS; title: string; reason: string; nextFact: string; acquisitionPrice: number | null };
  choice: PolicyId | "defer"; rejected: PolicyId[]; rejectionReason: string;
  conditions: ReviewCondition[]; frozen: DecisionFrozen;
}
export interface DecisionReceipt {
  serverFrozenAt: string; submission?: "direct" | "recovery"; origin: "server-online" | "local-import" | "retrospective";
  timing: { status: "excluded" | "pending-first-future-observation"; reasons: string[]; serverMarketDate: string; asOf: string; basisDate: string; firstFutureDate: null };
}
export interface DecisionAmendmentInput {
  id: string; recordId: string; clientCreatedAt: string; note: string; nextFact: string;
  inspection: DecisionInspection | null;
}
export interface DecisionAmendment extends DecisionAmendmentInput { serverAppendedAt: string | null }
export interface DecisionRecord {
  input: DecisionRecordInput; receipt: DecisionReceipt | null; amendments: DecisionAmendment[];
}
export interface DecisionInspection {
  version: "decision-inspection-v1"; inspectedAt: string; asOf: string; basisDate: string | null;
  status: "waiting" | "within" | "suspected-change" | "insufficient" | "deadline";
  observations: number; remaining: number | null; returnPct: number | null; volumeRatio: number | null;
  conditions: { metric: ReviewCondition["metric"]; status: "triggered" | "clear" | "unconfirmed"; reason: string }[];
  nextFact: string; dataQuality: StockData["dataQuality"] | null;
  forward: { status: "excluded" | "pending"; firstFutureDate: string | null; reasons: string[] };
}
export function canonicalDecisionJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalDecisionJson).join(",")}]`;
  return `{${Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${canonicalDecisionJson(v)}`).join(",")}}`;
}
export function snapshotInputId(snapshot: Snapshot): string {
  return policyContentId({ prices: snapshot.basis.eligiblePrices, currency: snapshot.basis.currency, sanitizerVersion: SANITIZER_VERSION });
}
export function populationView(values: PopulationView): PopulationView {
  // Preserve future provenance/reference keys too; never synthesize statistics from URL values.
  return Object.fromEntries(Object.entries(values).filter(([k]) => ["mode", "indicator", "universe", "threshold"].includes(k) || /^(composition|cohort|population|reference)/i.test(k)));
}
export function freezePopulationResult(result: PopulationResult): DisplayedPopulation["result"] {
  const { observations, exclusions, ...rest } = result;
  return { ...rest, observationsId: policyContentId(observations), exclusionsId: policyContentId(exclusions) };
}
export function freezePaths(result: DecisionPathsResult, snapshot: Snapshot, source: FrozenPaths["source"], observedAt = new Date().toISOString(), selectedGroupId: PathCondition = "joint"): FrozenPaths {
  const { groups, candidates, ...rest } = result;
  return JSON.parse(JSON.stringify({ ...rest, version: PATHS_VERSION, source, observedAt, inputId: snapshotInputId(snapshot), equalityRule: EQUALITY_RULE,
    target: { kind: "terminal-close-return", basisDate: snapshot.basis.lastCompleteDate, basisClose: snapshot.basis.lastClose, currency: snapshot.basis.currency, remaining: result.remaining, operator: "lte", lowerThresholdPct: result.lowerThresholdPct, returnUnit: "percent", probabilityUnit: "fraction", quantileMethod: "linear-(n-1)", bandQuantiles: [0.1, 0.9] }, bandsCoverage: "all-steps", candidateCount: candidates.length, groups: groups.filter((g) => g.id === "unconditional" || g.id === selectedGroupId).map(({ paths, overlapExcluded, ...group }) => ({ ...group, bands: group.bands, adoptedId: policyContentId(paths.map((p) => p.candidate.id)), overlapExcludedId: policyContentId(overlapExcluded) })) }));
}
export function decisionPathBandCoverage(paths: FrozenPaths, group: FrozenPathGroup): { status: "complete" | "partial" | "unavailable"; storedSteps: number; expectedSteps: number | null } {
  const expectedSteps = paths.remaining === null ? null : paths.remaining + 1;
  return { status: expectedSteps === null || group.bands.length === 0 ? "unavailable" : group.bands.length === expectedSteps && group.bands.every((band, i) => band.step === i) ? "complete" : "partial", storedSteps: group.bands.length, expectedSteps };
}
export function freezeDecision(snapshot: Snapshot, context: DecisionContext, values: PopulationView, paths: FrozenPaths | null, policies: DecisionPoliciesResult | null, displayed: DisplayedPopulation | null, capturedAt = new Date().toISOString()): DecisionFrozen {
  const { eligiblePrices, historyPrices, ...basis } = snapshot.basis;
  const id = snapshotInputId(snapshot), view = populationView(values);
  const match = displayed && canonicalDecisionJson(displayed.context) === canonicalDecisionJson(context) && displayed.basisId === id && canonicalDecisionJson(displayed.view) === canonicalDecisionJson(view);
  const volume = eligiblePrices.slice(-20).map((p) => p.volume);
  const baselineVolume20 = volume.length === 20 && volume.every((v) => Number.isFinite(v) && v > 0) ? volume.reduce((a, b) => a + b, 0) / 20 : null;
  return JSON.parse(JSON.stringify({ version: DECISION_RECORD_VERSION, context, capturedAt, source: "/api/stock", basis: { ...basis, inputId: id, eligibleCount: eligiblePrices.length, historyCount: historyPrices.length, historyStart: historyPrices[0].time, baselineVolume20 }, inspectionBasis: { version: 1, date: basis.lastCompleteDate, currency: basis.currency, windowStart: eligiblePrices.slice(-20)[0].time, windowCount: Math.min(20, eligiblePrices.length), windowId: policyContentId({ prices: eligiblePrices.slice(-20), currency: basis.currency }) }, coverage: snapshot.coverage, sanitizerVersion: SANITIZER_VERSION, dataQuality: snapshot.source.dataQuality ?? null,
    population: match ? { status: "observed", display: displayed } : { status: "unconfirmed", view, reason: "同一条件・同一入力でS02に実表示したスナップショットがありません。後の再取得値で埋めません。" },
    paths: paths ? { ...paths, groups: paths.groups.filter((g) => g.id === "unconditional" || g.id === (policies?.condition ?? values.condition ?? "joint")) } : null, policies: policies ? { ...Object.fromEntries(Object.entries(policies).filter(([key]) => key !== "cases" && key !== "excluded")), caseCount: policies.cases.length, casesId: policyContentId(policies.cases.map((c) => c.id)), excludedId: policyContentId(policies.excluded), executionRule: "initial 100% synthetic holding; reduction at first valid future open; close signal then next valid open; defer invalid/nontraded opens within R; all policies liquidate at common R valid close; tax/interest=0; no extra dividend", equalityRule: EQUALITY_RULE } : null,
    comparisonLoss: { value: context.lossThreshold ?? (policies ? policies.lowerThresholdPct / 100 : paths ? paths.lowerThresholdPct / 100 : null), unit: "return-fraction", source: context.lossThreshold !== undefined ? "user-specified" : paths || policies ? "comparison-default" : "unavailable" } }));
}
export function decisionReceipt(input: DecisionRecordInput, submission: "direct" | "recovery", now = new Date()): DecisionReceipt {
  const context = input.frozen.context, day = marketToday(context.market, now), reasons: string[] = [];
  const origin = input.origin === "retrospective" ? "retrospective" : input.origin === "local-created" || submission === "recovery" ? "local-import" : "server-online";
  if (origin !== "server-online") reasons.push("端末退避・遡及の出自は同期後も前向きへ格上げしません。");
  if (context.asOf < day) reasons.push("サーバー受付より前の判断日です。遡及記録として扱います。");
  if (input.frozen.basis.remaining === null || input.frozen.basis.remaining <= 0) reasons.push("残り評価期間が不明または期限到達です。");
  const prediction = input.frozen.paths?.groups.some((g) => g.terminal.n > 0 && g.terminal.belowFraction !== null && g.terminal.q10 !== null && g.terminal.q90 !== null);
  if (!prediction) reasons.push("採点対象の終端予測・分位帯が不足しています。");
  if (input.frozen.basis.excludedInvalidClose) reasons.push("無効終値の除外があり、将来足との順序を立証できません。");
  if (!reasons.length) reasons.push("最初の将来足を未観測です。同一市場暦日の寄りが既知だった可能性と欠測を後で点検するまで前向き実績に数えません。");
  return { serverFrozenAt: now.toISOString(), submission, origin, timing: { status: reasons.length === 1 && origin === "server-online" && context.asOf === day && prediction && input.frozen.basis.remaining! > 0 && !input.frozen.basis.excludedInvalidClose ? "pending-first-future-observation" : "excluded", reasons, serverMarketDate: day, asOf: context.asOf, basisDate: input.frozen.basis.lastCompleteDate, firstFutureDate: null } };
}
/** Conservative display state, shared by records with and without a server receipt. */
export function decisionRecordForwardStatus(record: DecisionRecord): "excluded" | "pending" {
  const f = record.input.frozen;
  return record.input.origin !== "online-attempt" || record.receipt?.timing.status === "excluded" || f.basis.remaining === null || f.basis.remaining <= 0 || !f.paths?.groups.some((g) => g.terminal.n > 0 && g.terminal.belowFraction !== null && g.terminal.q10 !== null && g.terminal.q90 !== null) ? "excluded" : "pending";
}
export function inspectDecisionRecord(record: DecisionRecord, stock: StockData, now = new Date()): DecisionInspection {
  const frozen = record.input.frozen, today = marketToday(frozen.context.market, now);
  const rows = stock.prices.filter((p) => isDecisionDate(p.time) && p.time < today && Number.isFinite(p.close) && p.close > 0);
  const ordered = rows.every((p, i) => i === 0 || p.time > rows[i - 1].time);
  const basis = rows.find((p) => p.time === frozen.basis.lastCompleteDate);
  const historicalId = policyContentId({ prices: rows.filter((p) => p.time <= frozen.basis.lastCompleteDate), currency: stock.currency, sanitizerVersion: frozen.sanitizerVersion });
  const windowBasis = frozen.inspectionBasis;
  const inspectionWindow = windowBasis ? rows.filter((p) => p.time >= windowBasis.windowStart && p.time <= windowBasis.date) : [];
  const fullHistoryMatches = historicalId === frozen.basis.inputId;
  const windowMatches = windowBasis ? inspectionWindow.length === windowBasis.windowCount && policyContentId({ prices: inspectionWindow, currency: stock.currency }) === windowBasis.windowId : fullHistoryMatches;
  const valid = stock.ticker === frozen.context.ticker && ordered && basis?.close === frozen.basis.lastClose && stock.currency === frozen.basis.currency && windowMatches;
  const future = valid ? rows.filter((p) => p.time > frozen.basis.lastCompleteDate) : [];
  const remaining = frozen.basis.remaining, observed = future.length, last = future.at(-1);
  const returnPct = last ? 100 * (last.close / frozen.basis.lastClose - 1) : null;
  const volumeRatio = last && frozen.basis.baselineVolume20 !== null && Number.isFinite(last.volume) && last.volume > 0 ? last.volume / frozen.basis.baselineVolume20 : null;
  const conditions: DecisionInspection["conditions"] = record.input.conditions.map((c) => {
    if (c.metric === "fundamental-unconfirmed") return { metric: c.metric, status: "unconfirmed", reason: `財務・開示未取得：${c.fact}` };
    if (c.metric === "deadline") return { metric: c.metric, status: remaining === null ? "unconfirmed" : observed >= remaining ? "triggered" : "clear", reason: remaining === null ? "元の残り期間が不明" : `判断後${observed}/${remaining}有効観測。期限を自動延長しません。` };
    const value = c.metric === "volume-ratio-below" ? volumeRatio : returnPct;
    if (value === null || !Number.isFinite(value)) return { metric: c.metric, status: "unconfirmed", reason: "必要な将来終値・出来高または凍結した基準が不足しています。" };
    const order = c.metric === "volume-ratio-below" ? value <= c.threshold ? -1 : 1 : compareDecisionPercent(value, c.threshold);
    return { metric: c.metric, status: (c.metric === "return-above" ? order >= 0 : order <= 0) ? "triggered" : "clear", reason: `${c.metric === "volume-ratio-below" ? "直近出来高÷判断前20本平均" : "判断終値から直近終値の騰落率%"}=${value} / 閾値${c.threshold}` };
  });
  const reasons = [...(record.receipt?.timing.reasons ?? ["サーバー凍結を確認できない端末記録です。"] )];
  const first = future[0]?.time ?? null;
  const serverDay = record.receipt?.timing.serverMarketDate;
  const originExcluded = record.input.origin === "retrospective" || record.input.origin === "local-created";
  const predictionMissing = !frozen.paths?.groups.some((g) => g.terminal.n > 0 && g.terminal.belowFraction !== null && g.terminal.q10 !== null && g.terminal.q90 !== null);
  if (originExcluded) reasons.push("端末作成・遡及の出自により前向き実績から除外します。");
  if (predictionMissing) reasons.push("凍結された終端予測・分位帯が不足しており、前向き採点の対象にできません。");
  const firstTimestamp = first ? tokyoDailySessionTimestamp(stock, first) : null;
  const beforeObservedOpen = firstTimestamp !== null && record.receipt?.origin === "server-online" && record.receipt.submission === "direct" && Date.parse(record.receipt.serverFrozenAt) < firstTimestamp;
  if (first && serverDay && first <= serverDay) reasons.push(beforeObservedOpen
    ? "取引時刻の根拠では観測した寄りより前の受付です。S05の暫定判定は保留とし、第一予定日・欠測・確定性をS06の正式評価で確認してください。"
    : "最初の将来足が凍結と同日以前で、寄りより前の受付を確認できません。この点検時の暫定判定は対象外です。正式評価はS06で確認してください。");
  if (valid && !fullHistoryMatches) reasons.push("凍結時の全履歴一致は未確認です。10年取得窓の先頭脱落や窓外の改訂を区別できません。基準と直近点検窓は一致し、当初の分布・予測は再計算していません。");
  if (!valid) reasons.push("凍結した点検窓（旧記録は判断前全履歴）・OHLC・出来高・終値・通貨または順序が再取得履歴と一致しません。調整変更・欠測等を要確認です。");
  if (first && serverDay && first > serverDay) reasons.push("日足の日付ラベルだけでは取引所現地日・欠測・当時の未公開を立証できないため、前向き判定は保留です。");
  const status: DecisionInspection["status"] = !valid ? "insufficient" : !observed ? "waiting" : conditions.some((c) => c.status === "triggered" && c.metric !== "deadline") ? "suspected-change" : conditions.some((c) => c.metric === "deadline" && c.status === "triggered") ? "deadline" : conditions.some((c) => c.status === "unconfirmed") ? "insufficient" : "within";
  return { version: "decision-inspection-v1", inspectedAt: now.toISOString(), asOf: today, basisDate: last?.time ?? basis?.time ?? null, status, observations: observed, remaining, returnPct: Number.isFinite(returnPct) ? returnPct : null, volumeRatio, conditions, nextFact: record.input.thesis.nextFact, dataQuality: stock.dataQuality ?? null, forward: { status: originExcluded || predictionMissing || record.receipt?.timing.status === "excluded" || !valid || !!(first && serverDay && first <= serverDay && !beforeObservedOpen) ? "excluded" : "pending", firstFutureDate: first, reasons } };
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function validRecordId(value: unknown): value is string { return typeof value === "string" && uuid.test(value); }
type Check = (value: unknown) => boolean;
const str: Check = (v) => typeof v === "string" && v.length <= 30000;
const nonempty: Check = (v) => typeof v === "string" && v.trim().length > 0 && v.length <= 4000;
const num: Check = (v) => typeof v === "number" && Number.isFinite(v);
const count: Check = (v) => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 1000000;
const positive: Check = (v) => num(v) && (v as number) > 0;
const bool: Check = (v) => typeof v === "boolean";
const date: Check = (v) => typeof v === "string" && isDecisionDate(v);
const fraction: Check = (v) => num(v) && (v as number) >= 0 && (v as number) <= 1;
const nullable = (test: Check): Check => (v) => v === null || test(v);
const one = (...values: string[]): Check => (v) => typeof v === "string" && values.includes(v);
const list = (test: Check, max = 10000): Check => (v) => Array.isArray(v) && v.length <= max && v.every(test);
const object: Check = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const shape = (required: Record<string, Check>, optional: Record<string, Check> = {}): Check => (v) => {
  if (!object(v)) return false;
  const value = v as Record<string, unknown>;
  return Object.entries(required).every(([k, test]) => Object.hasOwn(value, k) && test(value[k])) && Object.entries(optional).every(([k, test]) => !Object.hasOwn(value, k) || test(value[k]));
};
const exact = (required: Record<string, Check>): Check => (v) => shape(required)(v) && Object.keys(v as object).length === Object.keys(required).length;
const strings = list(str);
const counts = (...keys: string[]): Check => shape(Object.fromEntries(keys.map((k) => [k, count])));
// Interval statistics are compared in percentage points; loss fractions are scaled by 100.
const pair = (test: Check, toPercentagePoints = 1): Check => (v) => Array.isArray(v) && v.length === 2 && v.every(test) && compareDecisionPercent(v[0] * toPercentagePoints, v[1] * toPercentagePoints) <= 0;
const quality: Check = nullable(shape({
  repaired: list(shape({ from: date, to: date, days: count, factor: positive, anchorBefore: date, anchorAfter: date, points: list(shape({ time: date, closeBefore: num, closeAfter: num, volumeBefore: num, volumeAfter: num })) })),
  suspects: list(shape({ time: date, logReturn: num })),
}, { removedClosedDays: list(shape({ time: date, reason: str, close: num })), sessionSuspects: list(shape({ time: date, kind: one("zeroVolume", "closedDay") }, { reason: str })), sigmaBefore: num, sigmaAfter: num }));
const pathSummary = shape({ n: count, mean: nullable(num), q10: nullable(num), median: nullable(num), q90: nullable(num), belowFraction: nullable(fraction) });
const pathStatus = one("ready", "unknown-origin", "at-horizon", "past-horizon", "insufficient-current", "numerical-error");
const condition = one("return", "volatility", "joint");
const recoveryCounts = counts("not-declined", "recovered", "unrecovered");
const pathGroup = shape({ id: one("unconditional", "return", "volatility", "joint"), label: str,
  counts: counts("candidates", "featureEligible", "matched", "overlapExcluded", "adopted", "complete", "censored"), overlapExcludedId: nonempty, adoptedId: nonempty,
  bands: list(shape({ step: count, n: count, q10: nullable(num), q50: nullable(num), q90: nullable(num) }), 2521), terminal: pathSummary, adverseComplete: pathSummary, adversePartial: pathSummary,
  interval: shape({ meanPct: nullable(pair(num)), lossFraction: nullable(pair(fraction, 100)), reason: nullable(str), completeCount: count, nonOverlappingBlocks: count }),
  recoveryCounts: shape({ "not-declined": count, recovered: count, unrecovered: count, censored: count }), passageCounts: counts("upper", "lower", "not-reached", "censored"), years: list(shape({ year: str, adopted: count, complete: count, censored: count })) });
const pathsCheck = shape({ version: one(PATHS_VERSION), source: one("displayed-S03", "S04-path-calculation"), observedAt: str, inputId: nonempty, equalityRule: one(EQUALITY_RULE), status: pathStatus, reason: nullable(str), mode: one("start", "elapsed", "unknown"), horizon: count, elapsed: nullable(count), remaining: nullable(count), current: nullable(shape({ returnPct: num, volatilityPct: num })), lowerThresholdPct: num, upperThresholdPct: positive, settingsId: nonempty, target: shape({ kind: one("terminal-close-return"), basisDate: date, basisClose: positive, currency: nonempty, remaining: nullable(count), operator: one("lte"), lowerThresholdPct: num, returnUnit: one("percent"), probabilityUnit: one("fraction"), quantileMethod: one("linear-(n-1)"), bandQuantiles: (v) => Array.isArray(v) && v.length === 2 && v[0] === 0.1 && v[1] === 0.9 }), candidateCount: count, exclusions: list(shape({ date, reason: str })), groups: list(pathGroup, 4) }, {
  bandsCoverage: one("all-steps"),
  s03Display: nullable(shape({ selectedGroupId: condition, displayedGroupIds: list(one("unconditional", "return", "volatility", "joint"), 2), matchingGroupIds: list(one("unconditional", "return", "volatility", "joint"), 2), observedAt: str })),
});
const policyId = one("hold", "half", "cash", "reenter");
const policySettings = shape({ initialCapital: positive, costBps: num, reentryRule: one("rise", "fall", "previous"), reentryThresholdPct: num, signalDeadline: count, reentryFraction: fraction });
const policySummary = shape({ id: policyId, n: count, meanPct: nullable(num), medianPct: nullable(num), q10Pct: nullable(num), lossFraction: nullable(fraction), lossPrecisionReason: nullable(str), meanDifferencePct: nullable(num), q10DifferencePct: nullable(num), meanAdversePct: nullable(num), worstAdversePct: nullable(num), meanFees: nullable(num), meanTurnover: nullable(num), meanTrades: nullable(num), recoveryCounts, meanRecoveryStep: nullable(num), meanWaitAfterDecline: nullable(num), unfilledOrders: count });
const policiesCheck = shape({ status: one("ready", "unknown-origin", "at-horizon", "past-horizon", "insufficient-current", "numerical-error", "no-executable-cases"), reason: nullable(str), pathsStatus: pathStatus, modelVersion: one("policies-v1", "policies-v1.1"), pathsVersion: one(PATHS_VERSION), context: object, condition, settings: policySettings, horizon: count, elapsed: nullable(count), remaining: nullable(count), effectiveSignalDeadline: count, lowerThresholdPct: num, upperThresholdPct: positive, currency: nonempty, settingsId: nonempty, populationId: nonempty, inputId: nonempty, basis: shape({ date, close: positive, initialShares: nullable(positive), capital: positive, currency: nonempty, price: str, cost: str }), counts: counts("adopted", "complete", "censored", "executable", "commonExcluded"), caseCount: count, casesId: nonempty, excludedId: nonempty, summaries: list(policySummary, 4), executionRule: nonempty, equalityRule: one(EQUALITY_RULE) });
const viewCheck: Check = (v) => object(v) && Object.keys(v as object).length <= 30 && Object.values(v as object).every(str);
const populationResult = shape({ cohort: shape({ id: nonempty, kind: one("same-instrument-history", "same-time-cross-section", "similar-past"), unit: str, definition: str }), indicator: one("return-5", "volatility-20", "drawdown-60"), threshold: num, settingsId: nonempty, current: nullable(num), currentUnavailableReason: nullable(str), observationsId: nonempty, exclusionsId: nonempty, counts: counts("candidates", "selfExcluded", "excluded", "adopted"), stats: shape({ count, percentile: nullable((v) => num(v) && (v as number) >= 0 && (v as number) <= 100), median: nullable(num), fractionBelowThreshold: nullable(fraction) }) });
const populationCheck: Check = (v) => shape({ status: one("unconfirmed"), view: viewCheck, reason: nonempty })(v) || shape({ status: one("observed"), display: shape({ version: one(POPULATION_VERSION), context: object, view: viewCheck, basisId: nonempty, displayedAt: str, source: one("/decision/population"), result: populationResult, dataQuality: quality }) })(v);
const reviewCondition: Check = (v) => exact({ metric: one("deadline") })(v) || exact({ metric: one("fundamental-unconfirmed"), fact: nonempty })(v) || exact({ metric: one("return-below", "return-above", "volume-ratio-below"), threshold: num })(v);
function timestamp(value: unknown, now: Date): boolean {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value && ms >= Date.UTC(2000, 0, 1) && ms <= now.getTime() + 300000;
}
function quantilesInOrder(values: (number | null)[]): boolean {
  return values.every((value) => value !== null) && values.every((value, i) => i === 0 || compareDecisionPercent(values[i - 1]!, value!) <= 0);
}
function validPathSummary(summary: FrozenPathGroup["terminal"]): boolean {
  const values = [summary.mean, summary.q10, summary.median, summary.q90, summary.belowFraction];
  return summary.n === 0 ? values.every((value) => value === null) : values.every((value) => value !== null) && quantilesInOrder([summary.q10, summary.median, summary.q90]);
}
function validFrozenPathGroup(paths: FrozenPaths, group: FrozenPathGroup): boolean {
  if (![group.terminal, group.adverseComplete, group.adversePartial].every(validPathSummary)) return false;
  if (group.terminal.n !== group.counts.complete || group.adverseComplete.n !== group.counts.complete || group.adversePartial.n !== group.counts.censored || group.counts.complete + group.counts.censored !== group.counts.adopted || group.interval.completeCount !== group.counts.complete) return false;
  if (group.counts.adopted > group.counts.matched || group.counts.matched > group.counts.featureEligible || group.counts.featureEligible > group.counts.candidates) return false;
  if (Object.values(group.recoveryCounts).reduce((a, b) => a + b, 0) !== group.counts.adopted || Object.values(group.passageCounts).reduce((a, b) => a + b, 0) !== group.counts.adopted) return false;
  for (let i = 0; i < group.bands.length; i++) {
    const band = group.bands[i], prior = group.bands[i - 1];
    if (paths.remaining === null || band.step > paths.remaining || band.n > group.counts.adopted || prior && (prior.step >= band.step || prior.n < band.n)) return false;
    if (band.n === 0 ? [band.q10, band.q50, band.q90].some((value) => value !== null) : !quantilesInOrder([band.q10, band.q50, band.q90])) return false;
    if (band.step === paths.remaining && (band.n !== group.terminal.n || band.q10 !== group.terminal.q10 || band.q50 !== group.terminal.median || band.q90 !== group.terminal.q90)) return false;
  }
  return paths.bandsCoverage !== "all-steps" || decisionPathBandCoverage(paths, group).status === "complete";
}
function validPolicySummary(summary: FrozenPolicies["summaries"][number]): boolean {
  const values = [summary.meanPct, summary.medianPct, summary.q10Pct, summary.meanDifferencePct, summary.q10DifferencePct, summary.meanAdversePct, summary.worstAdversePct, summary.meanFees, summary.meanTurnover, summary.meanTrades];
  if (Object.values(summary.recoveryCounts).reduce((a, b) => a + b, 0) !== summary.n) return false;
  if (summary.n === 0) return [...values, summary.lossFraction, summary.meanRecoveryStep, summary.meanWaitAfterDecline].every((value) => value === null);
  return values.every((value) => value !== null) && quantilesInOrder([summary.q10Pct, summary.medianPct]) && summary.meanFees! >= 0 && summary.meanTurnover! >= 0 && summary.meanTrades! >= 0 && compareDecisionPercent(summary.meanAdversePct!, 0) <= 0 && compareDecisionPercent(summary.worstAdversePct!, summary.meanAdversePct!) <= 0 && (summary.lossFraction !== null || !!summary.lossPrecisionReason);
}
export function validateDecisionRecord(value: unknown, now = new Date()): value is DecisionRecordInput {
  try {
    const stamp: Check = (v) => timestamp(v, now);
    if (!exact({ id: validRecordId, version: one(DECISION_RECORD_VERSION), clientCreatedAt: stamp, origin: one("online-attempt", "local-created", "retrospective"), thesis: exact({ kind: one(...Object.keys(THESIS_KINDS)), title: (v) => nonempty(v) && (v as string).length <= 200, reason: nonempty, nextFact: nonempty, acquisitionPrice: nullable(positive) }), choice: one("defer", "hold", "half", "cash", "reenter"), rejected: list(policyId, 4), rejectionReason: nonempty, conditions: list(reviewCondition, 20), frozen: shape({ version: one(DECISION_RECORD_VERSION), context: object, capturedAt: stamp, source: one("/api/stock"), basis: shape({ lastCompleteDate: date, lastClose: positive, currency: nonempty, effectiveThesisStart: nullable(date), elapsed: nullable(count), remaining: nullable(count), excludedInvalidClose: count, capabilities: shape({ close: (v) => v === true, openExecution: one("unavailable", "unverified") }), notices: strings, inputId: nonempty, eligibleCount: positive, historyCount: positive, historyStart: date, baselineVolume20: nullable(positive) }), coverage: shape({ receivedStart: nullable(date), receivedEnd: nullable(date), receivedCount: count, requestedBars: count, shortHistory: bool }), sanitizerVersion: count, dataQuality: quality, population: populationCheck, paths: nullable(pathsCheck), policies: nullable(policiesCheck), comparisonLoss: shape({ value: nullable(num), unit: one("return-fraction"), source: one("user-specified", "comparison-default", "unavailable") }) }, { inspectionBasis: shape({ version: (v) => v === 1, date, currency: nonempty, windowStart: date, windowCount: count, windowId: nonempty }) }) })(value)) return false;
    const v = value as DecisionRecordInput, f = v.frozen;
    const context = parseDecisionContext(serializeDecisionContext(f.context), now);
    if (!context.ok || canonicalDecisionJson(context.context) !== canonicalDecisionJson(f.context) || new Set(v.rejected).size !== v.rejected.length || v.rejected.some((id) => id === v.choice)) return false;
    if (["growth", "dividend"].includes(v.thesis.kind) && !v.conditions.some((c) => c.metric === "fundamental-unconfirmed")) return false;
    if (v.conditions.some((c) => "threshold" in c && (c.metric === "volume-ratio-below" ? c.threshold < 0 : c.threshold < -100 || c.threshold > 1000))) return false;
    const b = f.basis;
    if (b.lastCompleteDate > f.context.asOf || b.lastCompleteDate >= marketToday(f.context.market, now) || b.historyStart > b.lastCompleteDate || b.historyCount > b.eligibleCount || !Number.isInteger(b.eligibleCount) || !Number.isInteger(b.historyCount) || b.eligibleCount > 100000 || b.effectiveThesisStart !== null && b.effectiveThesisStart > b.lastCompleteDate) return false;
    if (f.inspectionBasis && (f.inspectionBasis.date !== b.lastCompleteDate || f.inspectionBasis.currency !== b.currency || f.inspectionBasis.windowCount < 1 || f.inspectionBasis.windowCount > 20 || f.inspectionBasis.windowCount > b.eligibleCount || f.inspectionBasis.windowStart > b.lastCompleteDate)) return false;
    if ((b.elapsed === null) !== (b.remaining === null) || b.elapsed !== null && b.remaining !== Math.max(f.context.horizon - b.elapsed, 0)) return false;
    if (f.context.lossThreshold === undefined ? f.comparisonLoss.source === "user-specified" : f.comparisonLoss.source !== "user-specified" || f.comparisonLoss.value !== f.context.lossThreshold) return false;
    if (f.paths) {
      const paths = f.paths;
      if (!stamp(paths.observedAt) || paths.inputId !== b.inputId || paths.horizon !== f.context.horizon || paths.elapsed !== b.elapsed || paths.remaining !== b.remaining || f.comparisonLoss.value === null || f.comparisonLoss.value * 100 !== paths.lowerThresholdPct) return false;
      if (paths.target.basisDate !== b.lastCompleteDate || paths.target.basisClose !== b.lastClose || paths.target.currency !== b.currency || paths.target.remaining !== b.remaining || paths.target.lowerThresholdPct !== paths.lowerThresholdPct) return false;
      const comparison = { ...f.context, lossThreshold: f.comparisonLoss.value };
      if (paths.settingsId !== decisionPathsSettingsId(comparison, paths.upperThresholdPct)) return false;
      if (new Set(paths.groups.map((g) => g.id)).size !== paths.groups.length || !paths.groups.every((group) => validFrozenPathGroup(paths, group))) return false;
      if (paths.s03Display) {
        const display = paths.s03Display, expected = paths.groups.filter((g) => display.displayedGroupIds.includes(g.id)).map((g) => g.id);
        if (!stamp(display.observedAt) || new Set(display.displayedGroupIds).size !== display.displayedGroupIds.length || display.displayedGroupIds.some((id) => id !== "unconditional" && id !== display.selectedGroupId) || canonicalDecisionJson(expected) !== canonicalDecisionJson(display.matchingGroupIds)) return false;
        if (paths.source === "displayed-S03" && expected.length !== paths.groups.length) return false;
      }
    }
    if (f.context.lossThreshold === undefined && ((f.paths || f.policies) ? f.comparisonLoss.source !== "comparison-default" || f.comparisonLoss.value !== -0.05 : f.comparisonLoss.source !== "unavailable" || f.comparisonLoss.value !== null)) return false;
    if (f.policies) {
      const p = f.policies, expected = { ...f.context, ...(f.comparisonLoss.value !== null ? { lossThreshold: f.comparisonLoss.value } : {}) };
      if (canonicalDecisionJson(p.context) !== canonicalDecisionJson(expected) || p.basis.date !== b.lastCompleteDate || p.basis.close !== b.lastClose || p.currency !== b.currency || p.horizon !== f.context.horizon || p.elapsed !== b.elapsed || p.remaining !== b.remaining || p.settings.initialCapital > 1e12 || p.settings.costBps < 0 || p.settings.costBps > 1000 || p.settings.reentryFraction <= 0 || p.settings.signalDeadline < 1 || p.settings.signalDeadline > 2520) return false;
      if (validatePolicySettings(p.settings).length || p.basis.capital !== p.settings.initialCapital || p.basis.currency !== p.currency || p.lowerThresholdPct !== f.comparisonLoss.value! * 100 || p.effectiveSignalDeadline !== Math.min(p.settings.signalDeadline, Math.max(0, (p.remaining ?? 0) - 1))) return false;
      const quantity = p.settings.initialCapital / b.lastClose;
      if (p.basis.initialShares !== (Number.isFinite(quantity) && quantity > 0 ? quantity : null)) return false;
      const pathsId = decisionPathsSettingsId(p.context, p.upperThresholdPct);
      if (p.settingsId !== decisionPolicySettingsId(p.context, pathsId, p.condition, p.settings, p.modelVersion)) return false;
      if (f.paths && (f.paths.settingsId !== pathsId || p.pathsStatus !== f.paths.status || p.upperThresholdPct !== f.paths.upperThresholdPct)) return false;
      const selected = f.paths?.groups.find((group) => group.id === p.condition);
      if (selected && (selected.counts.adopted !== p.counts.adopted || selected.counts.complete !== p.counts.complete || selected.counts.censored !== p.counts.censored)) return false;
      if (f.paths?.s03Display && f.paths.source === "displayed-S03" && f.paths.s03Display.selectedGroupId !== p.condition) return false;
      if (p.counts.complete + p.counts.censored !== p.counts.adopted || (p.status === "ready" || p.status === "no-executable-cases") && p.counts.executable + p.counts.commonExcluded !== p.counts.complete) return false;
      if (!p.summaries.every(validPolicySummary)) return false;
      if (p.status === "ready" && (p.summaries.length !== 4 || new Set(p.summaries.map((s) => s.id)).size !== 4 || p.caseCount === 0)) return false;
      if (p.caseCount !== p.counts.executable || p.summaries.some((s) => s.n !== p.counts.executable)) return false;
    }
    if (f.population.status === "observed") {
      const d = f.population.display;
      if (!stamp(d.displayedAt) || d.basisId !== b.inputId || canonicalDecisionJson(d.context) !== canonicalDecisionJson(f.context) || d.result.stats.count !== d.result.counts.adopted) return false;
    }
    return JSON.stringify(v).length <= 8_000_000;
  } catch { return false; }
}
export function validateDecisionAmendment(value: unknown, now = new Date()): value is DecisionAmendmentInput {
  try {
    const inspection = shape({ version: one("decision-inspection-v1"), inspectedAt: (v) => timestamp(v, now), asOf: date, basisDate: nullable(date), status: one("waiting", "within", "suspected-change", "insufficient", "deadline"), observations: count, remaining: nullable(count), returnPct: nullable(num), volumeRatio: nullable(num), conditions: list(shape({ metric: one("deadline", "fundamental-unconfirmed", "return-below", "return-above", "volume-ratio-below"), status: one("triggered", "clear", "unconfirmed"), reason: str }), 20), nextFact: str, dataQuality: quality, forward: shape({ status: one("excluded", "pending"), firstFutureDate: nullable(date), reasons: strings }) });
    return exact({ id: validRecordId, recordId: validRecordId, clientCreatedAt: (v) => timestamp(v, now), note: nonempty, nextFact: nonempty, inspection: nullable(inspection) })(value) && JSON.stringify(value).length < 100000;
  } catch { return false; }
}

/** An owner precondition only: the cookie remains the sole source of ownership. */
export async function decisionOwnerScope(owner: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`decision-records-v1:${owner}`));
  return Array.from(new Uint8Array(hash), (v) => v.toString(16).padStart(2, "0")).join("");
}
export function validateSavedDecisionRecord(value: unknown, now = new Date()): value is DecisionRecord {
  try {
    if (!shape({ input: (v) => validateDecisionRecord(v, now), amendments: list((v) => object(v) && validateDecisionAmendment(Object.fromEntries(Object.entries(v as object).filter(([k]) => k !== "serverAppendedAt")), now) && nullable((t) => timestamp(t, now))((v as DecisionAmendment).serverAppendedAt)), receipt: nullable(shape({ serverFrozenAt: (v) => timestamp(v, now), origin: one("server-online", "local-import", "retrospective"), timing: shape({ status: one("excluded", "pending-first-future-observation"), reasons: strings, serverMarketDate: date, asOf: date, basisDate: date, firstFutureDate: (v) => v === null }) })) })(value)) return false;
    const v = value as DecisionRecord;
    return v.amendments.every((a) => a.recordId === v.input.id) && new Set(v.amendments.map((a) => a.id)).size === v.amendments.length;
  } catch { return false; }
}
