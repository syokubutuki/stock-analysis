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
export function validValuationField(v: unknown): v is ValuationField {
  if (!object(v) || typeof v.value !== "number" || !Number.isFinite(v.value) || !validValuationProvenance(v.provenance)) return false;
  const e = v.provenance.observation?.financialEvidence;
  if (e && v.provenance.origin === "observed") {
    const p = v.provenance;
    if (p.currency !== "USD" || p.accountingStandard !== "US-GAAP" || p.unit !== (e.metric === "diluted-eps" ? "currency/share" : e.metric === "net-income" ? "million-currency" : "million-shares") ||
      v.value !== e.rawValue / (e.conversion === "identity" ? 1 : 1000000) || p.referenceDate !== e.fiscalPeriodEnd ||
      p.accountingPeriod?.start !== e.fiscalPeriodStart || p.accountingPeriod?.end !== e.fiscalPeriodEnd || p.observation!.revisionId !== e.accession) return false;
  }
  if (v.overriddenObservation === undefined) return true;
  const o = v.overriddenObservation;
  return object(o) && typeof o.value === "number" && Number.isFinite(o.value) && validValuationProvenance(o.provenance) && validValuationField({ value: o.value, provenance: o.provenance }) &&
    ["observed", "derived"].includes(o.provenance.origin) && isValuationTimestamp(o.changedAt) && typeof o.reason === "string" && o.reason.trim().length > 0 && o.reason.length <= 1000;
}
/** Retain upstream observation when a manual value is substituted. Never invent an observation for S08. */
export function overrideValuationField(field: ValuationField, value: number, changedAt: string, reason: string): ValuationField {
  const overriddenObservation = field.provenance.origin === "observed" || field.provenance.origin === "derived"
    ? { value: field.value, provenance: field.provenance, changedAt, reason }
    : field.overriddenObservation ? { ...field.overriddenObservation, changedAt, reason } : undefined;
  return { value, provenance: { ...field.provenance, origin: "manual" }, ...(overriddenObservation ? { overriddenObservation } : {}) };
}
