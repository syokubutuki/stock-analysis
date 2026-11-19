/** S08 field contract with optional S09 financial evidence. Unknown bases remain null; they are never inferred from ticker or price. */
export type ValuationUnit = "currency/share" | "million-currency" | "million-shares" | "ratio" | "years" | "multiple";
/** S09 evidence is kept verbatim when the model input becomes a manual assumption. */
export interface FinancialEvidence {
  issuerCik: string; ticker: string; issuerName: string;
  metric: "diluted-eps" | "net-income" | "diluted-weighted-shares";
  rawValue: number; rawUnit: "USD/shares" | "USD" | "shares";
  conversion: "identity" | "divide-1000000";
  fiscalPeriodStart: string; fiscalPeriodEnd: string; periodDays: number;
  accession: string; form: "10-K" | "10-K/A"; filedDate: string;
  acceptedAt: string | null; apiUrl: string;
  revision: "as-filed-or-represented" | "amendment";
  historyComplete: false; license: string;
}
export interface ValuationProvenance {
  origin: "manual" | "observed" | "derived";
  unit: ValuationUnit;
  referenceDate: string;
  currency: string | null;
  reportingScope: "consolidated" | "standalone" | null;
  accountingPeriod: { kind: "annual"; start: string; end: string } | null;
  accountingStandard: string | null;
  splitBasis: string | null;
  shareClass: string | null;
  priceBasis: "unadjusted" | "split-adjusted" | "total-return-adjusted" | "unknown" | null;
  observation?: { provider: string; sourceUrl: string; publishedAt: string | null; retrievedAt: string; revisionId: string | null; financialEvidence?: FinancialEvidence };
  derivation?: { formula: string; inputFields: string[] };
}
export interface ValuationField {
  value: number;
  provenance: ValuationProvenance;
  /** A user override keeps the observation, its release time and revision instead of relabelling it. */
  overriddenObservation?: { value: number; provenance: ValuationProvenance; changedAt: string; reason: string };
}
export function isValuationDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const nullableText = (v: unknown) => v === null || (typeof v === "string" && v.trim().length > 0 && v.length <= 200);
export const isValuationTimestamp = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(v) && isValuationDate(v.slice(0, 10)) && Number.isFinite(Date.parse(v));
export function validFinancialEvidence(v: unknown): v is FinancialEvidence {
  if (!object(v) || typeof v.issuerCik !== "string" || !/^\d{10}$/.test(v.issuerCik) ||
    typeof v.ticker !== "string" || !/^[A-Z][A-Z0-9.-]{0,14}$/.test(v.ticker) ||
    typeof v.issuerName !== "string" || !v.issuerName.trim() || v.issuerName.length > 200 ||
    typeof v.metric !== "string" || !["diluted-eps", "net-income", "diluted-weighted-shares"].includes(v.metric) ||
    typeof v.rawValue !== "number" || !Number.isFinite(v.rawValue) ||
    !isValuationDate(v.fiscalPeriodStart) || !isValuationDate(v.fiscalPeriodEnd) ||
    v.periodDays !== (Date.parse(v.fiscalPeriodEnd) - Date.parse(v.fiscalPeriodStart)) / 86400000 + 1 ||
    (v.periodDays as number) < 350 || (v.periodDays as number) > 371 ||
    typeof v.accession !== "string" || !/^\d{10}-\d{2}-\d{6}$/.test(v.accession) ||
    !["10-K", "10-K/A"].includes(v.form as string) || !isValuationDate(v.filedDate) || v.filedDate < v.fiscalPeriodEnd ||
    !(v.acceptedAt === null || isValuationTimestamp(v.acceptedAt)) ||
    typeof v.apiUrl !== "string" || v.apiUrl.length > 2000 || !/^https:\/\//.test(v.apiUrl) ||
    !["as-filed-or-represented", "amendment"].includes(v.revision as string) || v.historyComplete !== false ||
    typeof v.license !== "string" || !v.license.trim() || v.license.length > 1000) return false;
  if ((v.form === "10-K/A") !== (v.revision === "amendment")) return false;
  return v.metric === "diluted-eps" ? v.rawUnit === "USD/shares" && v.conversion === "identity" :
    v.rawUnit === (v.metric === "net-income" ? "USD" : "shares") && v.conversion === "divide-1000000";
}
export function validValuationProvenance(v: unknown): v is ValuationProvenance {
  if (!object(v) || typeof v.origin !== "string" || !["manual", "observed", "derived"].includes(v.origin) ||
    typeof v.unit !== "string" || !["currency/share", "million-currency", "million-shares", "ratio", "years", "multiple"].includes(v.unit) ||
    !isValuationDate(v.referenceDate) || !nullableText(v.currency) ||
    ![null, "consolidated", "standalone"].includes(v.reportingScope as null) ||
    !nullableText(v.accountingStandard) || !nullableText(v.splitBasis) || !nullableText(v.shareClass) ||
    ![null, "unadjusted", "split-adjusted", "total-return-adjusted", "unknown"].includes(v.priceBasis as null)) return false;
  if (v.accountingPeriod !== null) {
    const p = v.accountingPeriod;
    if (!object(p) || p.kind !== "annual" || !isValuationDate(p.start) || !isValuationDate(p.end)) return false;
    const days = (Date.parse(p.end) - Date.parse(p.start)) / 86400000 + 1;
    if (days < 350 || days > 371) return false; // 12 months, including 52/53-week fiscal years.
  }
  if (v.observation !== undefined) {
    const o = v.observation;
    if (!object(o) || typeof o.provider !== "string" || !o.provider.trim() || o.provider.length > 200 ||
      typeof o.sourceUrl !== "string" || o.sourceUrl.length > 2000 || !/^https?:\/\//.test(o.sourceUrl) ||
      !(o.publishedAt === null || isValuationTimestamp(o.publishedAt)) || !isValuationTimestamp(o.retrievedAt) || !nullableText(o.revisionId)) return false;
  }
  if (object(v.observation) && v.observation.financialEvidence !== undefined && !validFinancialEvidence(v.observation.financialEvidence)) return false;
  if (v.origin === "observed" && !v.observation) return false;
  if (v.derivation !== undefined) {
    const d = v.derivation;
    if (!object(d) || typeof d.formula !== "string" || !d.formula.trim() || d.formula.length > 1000 ||
      !Array.isArray(d.inputFields) || d.inputFields.length > 30 || !d.inputFields.every((s) => typeof s === "string" && s.length > 0 && s.length <= 200)) return false;
  }
  return v.origin !== "derived" || v.derivation !== undefined;
}
const secCalendar = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
function secDate(instant: string): string {
  const parts = secCalendar.formatToParts(new Date(instant));
  return ["year", "month", "day"].map((type) => parts.find((p) => p.type === type)!.value).join("-");
}
const sameInstant = (a: string | null, b: string | null) => a === null || b === null ? a === b : Date.parse(a) === Date.parse(b);
/** These are assertions about one statutory filing, not about an earlier earnings release. */
export function validFinancialObservation(p: ValuationProvenance): boolean {
  const o = p.observation, e = o?.financialEvidence;
  if (!e) return true;
  if (p.priceBasis !== null || p.currency !== "USD" || p.accountingStandard !== "US-GAAP" || p.unit !== (e.metric === "diluted-eps" ? "currency/share" : e.metric === "net-income" ? "million-currency" : "million-shares") ||
    p.referenceDate !== e.fiscalPeriodEnd || p.accountingPeriod?.kind !== "annual" || p.accountingPeriod.start !== e.fiscalPeriodStart || p.accountingPeriod.end !== e.fiscalPeriodEnd || o!.revisionId !== e.accession) return false;
  // filedDate is an official New York calendar label. Never turn it into a publication instant.
  // An evening acceptance may precede the next day's filedDate, so do not equate those dates.
  if (secDate(o!.retrievedAt) < e.filedDate || (o!.publishedAt !== null && secDate(o!.publishedAt) < e.filedDate)) return false;
  if (e.acceptedAt !== null && (secDate(e.acceptedAt) < e.fiscalPeriodEnd || Date.parse(e.acceptedAt) > Date.parse(o!.retrievedAt))) return false;
  if (o!.publishedAt !== null && (Date.parse(o!.publishedAt) > Date.parse(o!.retrievedAt) || e.acceptedAt !== null && Date.parse(e.acceptedAt) > Date.parse(o!.publishedAt))) return false;
  return true;
}
/** Explicit scalar comparison is independent of JSON key order. Only model values and assumed bases may change. */
function sameFinancialSource(a: ValuationProvenance, b: ValuationProvenance): boolean {
  const x = a.observation!, y = b.observation!, e = x.financialEvidence!, f = y.financialEvidence!;
  const keys: (keyof FinancialEvidence)[] = ["issuerCik", "ticker", "issuerName", "metric", "rawValue", "rawUnit", "conversion", "fiscalPeriodStart", "fiscalPeriodEnd", "periodDays", "accession", "form", "filedDate", "apiUrl", "revision", "historyComplete", "license"];
  return keys.every((key) => e[key] === f[key]) && sameInstant(e.acceptedAt, f.acceptedAt) &&
    x.provider === y.provider && x.sourceUrl === y.sourceUrl && x.revisionId === y.revisionId && sameInstant(x.publishedAt, y.publishedAt) && sameInstant(x.retrievedAt, y.retrievedAt) &&
    a.unit === b.unit && a.currency === b.currency && a.referenceDate === b.referenceDate && a.accountingStandard === b.accountingStandard && a.priceBasis === b.priceBasis &&
    a.accountingPeriod?.kind === b.accountingPeriod?.kind && a.accountingPeriod?.start === b.accountingPeriod?.start && a.accountingPeriod?.end === b.accountingPeriod?.end;
}
export function validValuationField(v: unknown): v is ValuationField {
  if (!object(v) || typeof v.value !== "number" || !Number.isFinite(v.value) || !validValuationProvenance(v.provenance)) return false;
  const p = v.provenance, e = p.observation?.financialEvidence;
  if (!validFinancialObservation(p)) return false;
  if (e && p.origin === "observed" && v.value !== e.rawValue / (e.conversion === "identity" ? 1 : 1000000)) return false;
  if (e && p.origin === "derived") return false; // S09 stores observed NI and shares separately, never a relabelled raw fact.
  if (v.overriddenObservation === undefined) return !e || p.origin === "observed";
  const o = v.overriddenObservation;
  if (!object(o) || typeof o.value !== "number" || !Number.isFinite(o.value) || !validValuationProvenance(o.provenance) || !validValuationField({ value: o.value, provenance: o.provenance }) ||
    !["observed", "derived"].includes(o.provenance.origin) || !isValuationTimestamp(o.changedAt) || typeof o.reason !== "string" || !o.reason.trim() || o.reason.length > 1000) return false;
  const original = o.provenance.observation?.financialEvidence;
  if (!!e !== !!original) return false;
  return !e || p.origin === "manual" && sameFinancialSource(p, o.provenance);
}
/** Cross-field/bundle consistency of the same statutory submission and the same complete observation. */
export function financialSetIssue(fields: readonly ValuationField[]): string | null {
  const filings = new Map<string, { form: string; filed: string; revision: string; ticker: string; accepted: string | null; published: string | null; earliestRetrieved: number }>();
  const values = new Map<string, number>();
  for (const field of fields) {
    if (!validValuationField(field)) return "財務の現用値と元観測の識別・単位・期間・時点が不正です。";
    const p = field.overriddenObservation?.provenance ?? field.provenance, o = p.observation, e = o?.financialEvidence;
    if (!e) continue;
    const key = JSON.stringify([e.issuerCik, e.accession]);
    const prior = filings.get(key);
    if (prior && (prior.ticker !== e.ticker || prior.form !== e.form || prior.filed !== e.filedDate || prior.revision !== e.revision ||
      prior.accepted !== null && e.acceptedAt !== null && !sameInstant(prior.accepted, e.acceptedAt) ||
      prior.published !== null && o!.publishedAt !== null && !sameInstant(prior.published, o!.publishedAt))) return "同じ提出番号の銘柄・提出種別・提出日・受付/公開時刻が矛盾しています。";
    const merged = { ticker: e.ticker, form: e.form, filed: e.filedDate, revision: e.revision, accepted: prior?.accepted ?? e.acceptedAt, published: prior?.published ?? o!.publishedAt, earliestRetrieved: Math.min(prior?.earliestRetrieved ?? Infinity, Date.parse(o!.retrievedAt)) };
    if (merged.accepted !== null && (Date.parse(merged.accepted) > merged.earliestRetrieved || merged.published !== null && Date.parse(merged.accepted) > Date.parse(merged.published)) ||
      merged.published !== null && Date.parse(merged.published) > merged.earliestRetrieved) return "同じ提出番号の既知の受付・公開と取得の順序が矛盾しています。";
    filings.set(key, merged);
    const identity = JSON.stringify([e.issuerCik, e.ticker, e.accession, e.metric, e.rawUnit, e.conversion, e.fiscalPeriodStart, e.fiscalPeriodEnd, p.currency, p.unit, p.accountingStandard, p.reportingScope, p.shareClass, p.splitBasis, p.priceBasis]);
    const raw = values.get(identity);
    if (raw !== undefined && raw !== e.rawValue) return "同じ発行体・期間・提出・指標・株式基準の原数値が矛盾しています。行順では採用できません。";
    values.set(identity, e.rawValue);
  }
  return null;
}
/** Retain upstream observation when a manual value is substituted. Never invent an observation for S08. */
export function overrideValuationField(field: ValuationField, value: number, changedAt: string, reason: string): ValuationField {
  const overriddenObservation = field.provenance.origin === "observed" || field.provenance.origin === "derived"
    ? { value: field.value, provenance: structuredClone(field.provenance), changedAt, reason }
    : field.overriddenObservation ? { ...structuredClone(field.overriddenObservation), changedAt, reason } : undefined;
  return { value, provenance: { ...structuredClone(field.provenance), origin: "manual" }, ...(overriddenObservation ? { overriddenObservation } : {}) };
}
