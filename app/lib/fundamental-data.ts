import { isValuationDate, isValuationTimestamp, validValuationField, overrideValuationField, financialSetIssue, type ValuationField, type FinancialEvidence } from "./valuation-provenance";
import { demoValuationSettings, type ValuationSettings } from "./reverse-valuation";

export const SEC_COMPANIES = [{ ticker: "AAPL", cik: "0000320193", name: "Apple Inc." }, { ticker: "MSFT", cik: "0000789019", name: "Microsoft Corporation" }] as const;
export const FUNDAMENTAL_LIMIT = 300;
export const FUNDAMENTAL_FILE_BYTES = 1800000;
export const SEC_LICENSE = "SEC EDGAR public filing content: free access and reuse; https://www.sec.gov/about/webmaster-frequently-asked-questions";
export const METRICS = {
  "diluted-eps": { tag: "EarningsPerShareDiluted", rawUnit: "USD/shares", unit: "currency/share", label: "希薄化後EPS" },
  "net-income": { tag: "NetIncomeLoss", rawUnit: "USD", unit: "million-currency", label: "純利益" },
  "diluted-weighted-shares": { tag: "WeightedAverageNumberOfDilutedSharesOutstanding", rawUnit: "shares", unit: "million-shares", label: "希薄化後期中加重平均株式数" },
} as const;
export type Metric = keyof typeof METRICS;
export interface FundamentalBundle {
  version: 1; provider: "SEC EDGAR" | "local-file"; retrievedAt: string;
  observations: ValuationField[]; issues: string[];
  coverage: { received: number; excluded: number; truncated: boolean; recentSubmissionsOnly: boolean; historyComplete: false };
}
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
export function evidence(field: ValuationField): FinancialEvidence { return field.provenance.observation!.financialEvidence!; }
export function validFundamentalField(v: unknown): v is ValuationField {
  if (!validValuationField(v) || v.provenance.origin !== "observed" || v.overriddenObservation) return false;
  const p = v.provenance, e = p.observation?.financialEvidence;
  if (!e) return false;
  return p.unit === METRICS[e.metric].unit && p.currency === "USD" && p.accountingStandard === "US-GAAP" && p.referenceDate === e.fiscalPeriodEnd &&
    p.accountingPeriod?.start === e.fiscalPeriodStart && p.accountingPeriod.end === e.fiscalPeriodEnd &&
    v.value === e.rawValue / (e.conversion === "identity" ? 1 : 1000000) && p.observation!.revisionId === e.accession;
}
export function parseFundamentalJSON(text: string): FundamentalBundle {
  if (text.length > 600000) throw new Error("観測ファイルは60万文字以下です。");
  const v: unknown = JSON.parse(text);
  if (!record(v) || v.version !== 1 || !["SEC EDGAR", "local-file"].includes(v.provider as string) || !isValuationTimestamp(v.retrievedAt) ||
    !Array.isArray(v.observations) || v.observations.length > FUNDAMENTAL_LIMIT || !v.observations.every(validFundamentalField) ||
    !Array.isArray(v.issues) || v.issues.length > 50 || !v.issues.every((s) => typeof s === "string" && s.length <= 1000) || !record(v.coverage) ||
    !Number.isInteger(v.coverage.received) || (v.coverage.received as number) < v.observations.length || !Number.isInteger(v.coverage.excluded) || (v.coverage.excluded as number) < 0 ||
    typeof v.coverage.truncated !== "boolean" || typeof v.coverage.recentSubmissionsOnly !== "boolean" || v.coverage.historyComplete !== false) throw new Error("観測の型・発行体・期間・原単位・出典・利用権限の必須項目が不正です。");
  const bundle = v as unknown as FundamentalBundle;
  const issue = financialSetIssue(bundle.observations); if (issue) throw new Error(issue);
  return bundle;
}
export const FUNDAMENTAL_CSV_COLUMNS = ["issuerCik", "ticker", "issuerName", "metric", "rawValue", "rawUnit", "fiscalPeriodStart", "fiscalPeriodEnd", "accession", "form", "filedDate", "publishedAt", "retrievedAt", "acceptedAt", "reportingScope", "accountingStandard", "shareClass", "splitBasis", "sourceUrl", "apiUrl", "license", "provider", "revision", "priceBasis"] as const;
function flatCSVObservation(row: string[]): ValuationField {
  if (row.length !== FUNDAMENTAL_CSV_COLUMNS.length) throw new Error("CSVの必須列が欠けています。");
  const r = Object.fromEntries(FUNDAMENTAL_CSV_COLUMNS.map((key, i) => [key, row[i]]));
  if (!Object.hasOwn(METRICS, r.metric) || !r.rawValue.trim()) throw new Error("CSVの指標または原数値が不正です。");
  const metric = r.metric as Metric;
  const e = { issuerCik: r.issuerCik, ticker: r.ticker, issuerName: r.issuerName, metric, rawValue: Number(r.rawValue), rawUnit: r.rawUnit,
    conversion: metric === "diluted-eps" ? "identity" : "divide-1000000", fiscalPeriodStart: r.fiscalPeriodStart, fiscalPeriodEnd: r.fiscalPeriodEnd, periodDays: (Date.parse(r.fiscalPeriodEnd) - Date.parse(r.fiscalPeriodStart)) / 86400000 + 1,
    accession: r.accession, form: r.form, filedDate: r.filedDate, acceptedAt: r.acceptedAt || null, apiUrl: r.apiUrl, revision: r.revision, historyComplete: false, license: r.license };
  const field = { value: e.rawValue / (metric === "diluted-eps" ? 1 : 1000000), provenance: { origin: "observed", unit: METRICS[metric].unit, referenceDate: r.fiscalPeriodEnd, currency: "USD", reportingScope: r.reportingScope || null,
    accountingPeriod: { kind: "annual", start: r.fiscalPeriodStart, end: r.fiscalPeriodEnd }, accountingStandard: r.accountingStandard, shareClass: r.shareClass || null, splitBasis: r.splitBasis || null, priceBasis: r.priceBasis || null,
    observation: { provider: r.provider, sourceUrl: r.sourceUrl, publishedAt: r.publishedAt || null, retrievedAt: r.retrievedAt, revisionId: r.accession, financialEvidence: e } } };
  if (!validFundamentalField(field)) throw new Error("CSVの原単位・発行体・期間・日付・出典・権限が不正です。");
  return field;
}
/** Flat columns are editable in a spreadsheet. Legacy observation_json remains readable. */
export function parseFundamentalFile(text: string, format: "json" | "csv"): FundamentalBundle {
  if (format === "json") return parseFundamentalJSON(text);
  if (text.length > 600000) throw new Error("観測ファイルは60万文字以下です。");
  text = text.replace(/^\uFEFF/, "");
  const rows: string[][] = []; let row: string[] = [], cell = "", quoted = false, closed = false;
  for (let i = 0; i <= text.length; i++) {
    const c = text[i];
    if (quoted) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') { quoted = false; closed = true; } else if (c === undefined) throw new Error("CSVの引用符が閉じていません。"); else cell += c; }
    else if (c === '"' && cell === "" && !closed) quoted = true;
    else if (c === "," || c === "\n" || c === undefined) { row.push(cell); cell = ""; closed = false; if (c !== ",") { if (row.some((x) => x)) rows.push(row); row = []; } }
    else if (c === "\r" && (text[i + 1] === "\n" || i === text.length - 1)) continue;
    else { if (closed || c === '"') throw new Error("CSVの引用・列が不正です。"); cell += c; }
    if (rows.length > FUNDAMENTAL_LIMIT + 1) throw new Error("観測件数上限です。");
  }
  const header = rows.shift();
  const legacy = header?.length === 1 && header[0] === "observation_json";
  if (!legacy && (header?.length !== FUNDAMENTAL_CSV_COLUMNS.length || !FUNDAMENTAL_CSV_COLUMNS.every((key, i) => header[i] === key))) throw new Error("CSVの必須列・順序が不正です。テンプレートの列を使ってください。");
  if (legacy && rows.some((r) => r.length !== 1)) throw new Error("CSVに不正な列があります。");
  const observations = rows.map((r) => legacy ? JSON.parse(r[0]) : flatCSVObservation(r));
  const retrievedAt = observations[0]?.provenance?.observation?.retrievedAt ?? new Date().toISOString();
  return parseFundamentalJSON(JSON.stringify({ version: 1, provider: "local-file", retrievedAt, observations, issues: [], coverage: { received: observations.length, excluded: 0, truncated: false, recentSubmissionsOnly: false, historyComplete: false } }));
}
/** Output is checked using the same parser and limits before any download starts. */
export function serializeFundamentalFile(bundle: FundamentalBundle, format: "json" | "csv"): string {
  let text = JSON.stringify(bundle);
  parseFundamentalJSON(text);
  if (format === "csv") {
    const quote = (s: unknown) => '"' + String(s ?? "").replaceAll('"', '""') + '"';
    const rows = bundle.observations.map((f) => {
      const p = f.provenance, o = p.observation!, e = evidence(f);
      const r: Record<string, unknown> = { ...e, publishedAt: o.publishedAt, retrievedAt: o.retrievedAt, reportingScope: p.reportingScope, accountingStandard: p.accountingStandard, shareClass: p.shareClass, splitBasis: p.splitBasis, sourceUrl: o.sourceUrl, provider: o.provider, priceBasis: p.priceBasis };
      return FUNDAMENTAL_CSV_COLUMNS.map((key) => quote(r[key])).join(",");
    });
    text = FUNDAMENTAL_CSV_COLUMNS.join(",") + "\r\n" + rows.join("\r\n");
  }
  if (text.length > 600000 || new TextEncoder().encode(text).byteLength > FUNDAMENTAL_FILE_BYTES) throw new Error("この形式の書出しは再読込上限を超えます。観測を減らすかJSON形式を選んでください。");
  parseFundamentalFile(text, format);
  return text;
}
export function normalizeSECConcept(raw: unknown, metric: Metric, company: typeof SEC_COMPANIES[number], retrievedAt: string, submissions: unknown): { fields: ValuationField[]; received: number; excluded: number } {
  if (!record(raw) || !["string", "number"].includes(typeof raw.cik) || !/^\d{1,10}$/.test(String(raw.cik)) || String(raw.cik).padStart(10, "0") !== company.cik || raw.taxonomy !== "us-gaap" || raw.tag !== METRICS[metric].tag || !record(raw.units)) throw new Error(`${metric}: SECの発行体・タグ・応答が不一致です。`);
  const all = Object.values(raw.units).flatMap((x) => Array.isArray(x) ? x : []);
  const expected = raw.units[METRICS[metric].rawUnit];
  if (!Array.isArray(expected)) return { fields: [], received: all.length, excluded: all.length };
  const recent = record(submissions) && record(submissions.filings) && record(submissions.filings.recent) ? submissions.filings.recent : {};
  const accessions = Array.isArray(recent.accessionNumber) ? recent.accessionNumber : [];
  const fields: ValuationField[] = [];
  for (const fact of expected) {
    if (!record(fact) || !isValuationDate(fact.start) || !isValuationDate(fact.end) || !isValuationDate(fact.filed) || !["10-K", "10-K/A"].includes(fact.form as string) || typeof fact.val !== "number") continue;
    const periodDays = (Date.parse(fact.end) - Date.parse(fact.start)) / 86400000 + 1;
    if (periodDays < 350 || periodDays > 371) continue;
    const i = accessions.indexOf(fact.accn);
    const accepted = i >= 0 && Array.isArray(recent.acceptanceDateTime) ? recent.acceptanceDateTime[i] : null;
    const e: FinancialEvidence = { issuerCik: company.cik, ticker: company.ticker, issuerName: typeof raw.entityName === "string" ? raw.entityName : company.name,
      metric, rawValue: fact.val, rawUnit: METRICS[metric].rawUnit, conversion: metric === "diluted-eps" ? "identity" : "divide-1000000", fiscalPeriodStart: fact.start, fiscalPeriodEnd: fact.end, periodDays,
      accession: fact.accn as string, form: fact.form as "10-K", filedDate: fact.filed, acceptedAt: isValuationTimestamp(accepted) ? accepted as string : null,
      apiUrl: `https://data.sec.gov/api/xbrl/companyconcept/CIK${company.cik}/us-gaap/${METRICS[metric].tag}.json`, revision: fact.form === "10-K/A" ? "amendment" : "as-filed-or-represented", historyComplete: false, license: SEC_LICENSE };
    const field: ValuationField = { value: fact.val / (metric === "diluted-eps" ? 1 : 1000000), provenance: { origin: "observed", unit: METRICS[metric].unit, referenceDate: fact.end, currency: "USD", reportingScope: null,
      accountingPeriod: { kind: "annual", start: fact.start, end: fact.end }, accountingStandard: "US-GAAP", splitBasis: null, shareClass: null, priceBasis: null,
      observation: { provider: "SEC EDGAR", sourceUrl: `https://www.sec.gov/Archives/edgar/data/${Number(company.cik)}/${String(fact.accn).replaceAll("-", "")}/${fact.accn}-index.html`, publishedAt: null, retrievedAt, revisionId: fact.accn as string, financialEvidence: e } } };
    if (validFundamentalField(field)) fields.push(field);
  }
  return { fields, received: all.length, excluded: all.length - fields.length };
}
/** Selection is individual-accession based: no most-recent row silently overwrites an older one. */
export function fundamentalTimingIssue(field: ValuationField, cutoff: string | null, asOf: string, manualCopy: boolean): string | null {
  if (!cutoff || !isValuationTimestamp(cutoff) || cutoff.slice(0, 10) !== asOf) return "予測起点と同じ日のoffset付き知識時点を入力してください。";
  if (!validFundamentalField(field)) return "財務の指標・単位・期間・既知時点が不正です。";
  const e = evidence(field), o = field.provenance.observation!;
  if (e.fiscalPeriodEnd > asOf || e.filedDate > asOf) return "会計期末または提出日が判断時点より後です。仮定へのコピーもできません。";
  if (o.publishedAt && Date.parse(o.publishedAt) > Date.parse(cutoff)) return "公開が知識時点より後です。仮定へのコピーもできません。";
  if (!o.publishedAt && (!manualCopy || Date.parse(o.retrievedAt) > Date.parse(cutoff))) return manualCopy ? "取得前の知識時点へ、公開不明の値をコピーできません。独立した手入力は自己仮定です。" : "公開時刻不明のため観測のまま算出できません。";
  return null;
}
/** Ambiguous share candidates are rejected; input order must never choose a value. */
export function selectFundamentalEarnings(bundle: FundamentalBundle, field: ValuationField, route: "eps" | "net-income", sharesIndex?: number): ValuationField[] {
  if (!bundle.observations.every(validFundamentalField)) throw new Error("財務の観測に不正な識別・指標・時点があります。");
  const issue = financialSetIssue(bundle.observations); if (issue) throw new Error(issue);
  if (!bundle.observations.includes(field)) throw new Error("選択した観測が取込データにありません。");
  if (route === "eps") return [field];
  const e = evidence(field);
  const candidates = bundle.observations.filter((f) => { const x = evidence(f); return x.metric === "diluted-weighted-shares" && x.issuerCik === e.issuerCik && x.ticker === e.ticker && x.accession === e.accession && x.fiscalPeriodStart === e.fiscalPeriodStart && x.fiscalPeriodEnd === e.fiscalPeriodEnd; });
  const selected = sharesIndex === undefined ? undefined : bundle.observations[sharesIndex];
  if (sharesIndex !== undefined && (!Number.isInteger(sharesIndex) || !selected || !candidates.includes(selected))) throw new Error("選択した株数は同じ発行体・期間・提出の候補ではありません。");
  if (candidates.length > 1 && (!selected || !candidates.includes(selected))) throw new Error("同じ発行体・期間・提出の株数候補が複数あります。出典・取得時点を確認して1件を明示選択してください。");
  if (!candidates.length) throw new Error("同じ発行体・期間・提出の希薄化後期中加重平均株式数がありません。");
  return [field, selected && candidates.includes(selected) ? selected : candidates[0]];
}
export interface FundamentalImportOptions { issuerCik: string; ticker: string; asOf: string; cutoff: string; price: number; currency: string; shareClass: string; splitBasis: string; scope: "consolidated" | "standalone"; manualCopy: boolean }
export function createFundamentalValuation(fields: ValuationField[], options: FundamentalImportOptions): ValuationSettings {
  if (fields.length < 1 || fields.length > 2 || !fields.every(validFundamentalField)) throw new Error("有効なEPS、または純利益と希薄化後期中加重平均株式数が必要です。");
  const setIssue = financialSetIssue(fields); if (setIssue) throw new Error(setIssue);
  const first = evidence(fields[0]);
  for (const f of fields) {
    const e = evidence(f);
    if (e.issuerCik !== options.issuerCik || e.ticker !== options.ticker || e.issuerCik !== first.issuerCik || e.ticker !== first.ticker) throw new Error("発行体・CIK・銘柄が一致しません。");
    if (e.fiscalPeriodStart !== first.fiscalPeriodStart || e.fiscalPeriodEnd !== first.fiscalPeriodEnd || e.accession !== first.accession || f.provenance.accountingStandard !== fields[0].provenance.accountingStandard) throw new Error("期間・提出・会計基準の異なる観測を混ぜられません。");
    const issue = fundamentalTimingIssue(f, options.cutoff, options.asOf, options.manualCopy); if (issue) throw new Error(issue);
    if (options.currency !== f.provenance.currency) throw new Error("価格と財務の通貨が一致しません。為替換算は行いません。");
    if (f.provenance.shareClass && f.provenance.shareClass !== options.shareClass || f.provenance.splitBasis && f.provenance.splitBasis !== options.splitBasis || f.provenance.reportingScope && f.provenance.reportingScope !== options.scope) throw new Error("株式種類・分割基準・連結範囲が一致しません。");
  }
  if (!(options.price > 0) || !Number.isFinite(options.price) || !options.shareClass.trim() || !options.splitBasis.trim() || options.shareClass.length > 200 || options.splitBasis.length > 200) throw new Error("価格・株式種類・分割基準の明示が必要です。");
  const eps = fields.find((f) => evidence(f).metric === "diluted-eps"), ni = fields.find((f) => evidence(f).metric === "net-income"), shares = fields.find((f) => evidence(f).metric === "diluted-weighted-shares");
  if (!(fields.length === 1 && eps || fields.length === 2 && ni && shares)) throw new Error("EPS単独、または純利益と希薄化後加重平均株式数の組が必要です。");
  const adapt = (f: ValuationField): ValuationField => {
    if (!options.manualCopy) return structuredClone(f);
    const result = overrideValuationField(structuredClone(f), f.value, new Date().toISOString(), "取得時点以降の自己仮定へコピー。未知の公開時刻・株式/連結基準は元観測に保持し、過去PITと実株価は保証しない");
    result.provenance = { ...result.provenance, reportingScope: options.scope, splitBasis: options.splitBasis, shareClass: options.shareClass };
    return result;
  };
  const settings = demoValuationSettings();
  settings.label = `${first.ticker} / CIK ${first.issuerCik} / ${options.manualCopy ? "観測を参考にした自己仮定" : "ファイル観測（未監査）"}`;
  settings.illustrative = false; settings.projectionStart = options.asOf; settings.knowledgeCutoff = options.cutoff;
  settings.price = { value: options.price, provenance: { ...settings.price.provenance, currency: options.currency, referenceDate: options.asOf, shareClass: options.shareClass, splitBasis: options.splitBasis } };
  settings.earnings = eps ? { route: "eps", eps: adapt(eps) } : { route: "net-income", netIncome: adapt(ni!), shares: adapt(shares!) };
  return settings;
}
/** Comparability is deliberately strict; no industry ranking is produced by S09. */
export function comparableFundamentals(a: ValuationField, b: ValuationField): boolean {
  if (!validFundamentalField(a) || !validFundamentalField(b)) return false;
  const x = a.provenance, y = b.provenance;
  return evidence(a).metric === evidence(b).metric && x.unit === y.unit && x.currency === y.currency && x.accountingPeriod?.start === y.accountingPeriod?.start && x.accountingPeriod?.end === y.accountingPeriod?.end &&
    !!x.reportingScope && x.reportingScope === y.reportingScope && !!x.shareClass && x.shareClass === y.shareClass && !!x.splitBasis && x.splitBasis === y.splitBasis && x.accountingStandard === y.accountingStandard;
}
