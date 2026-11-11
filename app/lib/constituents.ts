import type { PricePoint } from "./types";
import { isDecisionDate } from "./decision-context";

export type MembershipReason = "active" | "index-drop" | "merger" | "delist-zero" | "bankruptcy" | "delisted" | "suspended" | "unknown";
export interface MembershipInterval {
  ticker: string; name?: string;
  /** Effective interval [from,to); to is the first day outside the universe. */
  from: string; to?: string; reason?: MembershipReason;
  /** Explicit evidence only. Never converted into a price path by this module. */
  terminalPrice?: number;
  companyId?: string; securityId?: string;
}
export interface ConstituentTable { intervals: MembershipInterval[] }
export interface MembershipWindow { from?: string; to?: string }
/** Legacy single windows retain inclusive-to semantics. New arrays are half-open intervals. */
export type MembershipWindows = MembershipWindow | MembershipWindow[];
export function membershipWindowOn(windows: MembershipWindows | undefined, date: string): MembershipWindow | undefined {
  if (!windows) return {};
  if (!Array.isArray(windows)) return (!windows.from || windows.from <= date) && (!windows.to || date <= windows.to) ? windows : undefined;
  return windows.find((w) => (!w.from || w.from <= date) && (!w.to || date < w.to));
}
const normTicker = (raw: string) => /^\d{4}$/.test(raw.trim()) ? `${raw.trim()}.T` : raw.trim().toUpperCase();
function normDate(raw: string): string | undefined {
  const m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(raw.trim());
  const date = m ? `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}` : "";
  return isDecisionDate(date) ? date : undefined;
}
export function parseMembershipCsv(raw: string): { intervals: MembershipInterval[]; errors: string[] } {
  const intervals: MembershipInterval[] = [], errors: string[] = [];
  const allowed: MembershipReason[] = ["active", "index-drop", "merger", "delist-zero", "bankruptcy", "delisted", "suspended", "unknown"];
  raw.split(/\r?\n/).forEach((line, i) => {
    if (!line.trim() || (i === 0 && /ticker|code|銘柄/i.test(line) && /from|開始/i.test(line))) return;
    const [code, f = "", t = "", r = "", name, terminal] = line.split(/[,\t]/).map((v) => v.trim());
    const ticker = normTicker(code), from = normDate(f), to = t ? normDate(t) : undefined;
    const reason = (r || (t ? "unknown" : "active")) as MembershipReason;
    if (!ticker || !from || (t && (!to || to <= from)) || !allowed.includes(reason) || (terminal && (!Number.isFinite(Number(terminal)) || Number(terminal) < 0))) { errors.push(`行${i + 1}: コード・実効区間・理由・終端値が不正です。`); return; }
    intervals.push({ ticker, from, to, reason, name: name || undefined, terminalPrice: terminal ? Number(terminal) : undefined });
  });
  return { intervals, errors };
}
export function intervalsFromCurrentList(list: { ticker: string; name?: string }[], from: string): MembershipInterval[] {
  return list.map((m) => ({ ticker: normTicker(m.ticker), name: m.name, from: normDate(from) ?? from, reason: "active" }));
}
export function membersOn(intervals: MembershipInterval[], date: string): Set<string> {
  return new Set(intervals.filter((r) => r.from <= date && (!r.to || date < r.to)).map((r) => r.ticker));
}
export interface ClosePoint { time: string; close: number }
export interface ApplyConstituentsInput {
  pricesByTicker: Record<string, PricePoint[]>;
  intervals: MembershipInterval[];
  /** Compatibility input: caller is responsible for the existing server sanitation boundary. No new external fetch. */
  delistedPrices?: Record<string, ClosePoint[]>;
  /** Deprecated: fractional bankruptcy values are never fabricated. */
  delistZeroFraction?: number;
}
export interface ConstituentDiagnostics {
  nIntervals: number; nTickers: number; nSurvivors: number; nIndexDrop: number; nMerger: number; nDelistZero: number;
  survivorFraction: number; coverage: number; missingPrice: string[]; multiIntervalTickers: string[]; syntheticTerminals: number;
  unknownTerminals: string[];
}
export interface ApplyConstituentsResult {
  pricesByTicker: Record<string, PricePoint[]>; names: Record<string, string>;
  membership: Record<string, MembershipWindow[]>;
  diagnostics: ConstituentDiagnostics; intervals: MembershipInterval[];
}
/** Keep re-entry gaps and unknown exits. A removal reason never supplies a return. */
export function applyConstituents(input: ApplyConstituentsInput): ApplyConstituentsResult {
  // This compatibility adapter has no event-revision or API-security resolution. Refuse ambiguous identities.
  const normalized = [...new Map(input.intervals.map((r) => [JSON.stringify([r.ticker, r.companyId, r.securityId, r.from, r.to, r.reason, r.terminalPrice]), r])).values()];
  for (let i = 0; i < normalized.length; i++) {
    const a = normalized[i];
    if (!isDecisionDate(a.from) || (a.to && (!isDecisionDate(a.to) || a.to <= a.from))) throw new Error("構成の実効区間が不正です。");
    for (let j = 0; j < i; j++) {
      const b = normalized[j];
      if (a.ticker === b.ticker && ((a.securityId && b.securityId && a.securityId !== b.securityId) || (a.companyId && b.companyId && a.companyId !== b.companyId))) throw new Error("コード再利用の価格対応が不明です。運用推定に渡せません。");
      const sameCompany = a.companyId && b.companyId ? a.companyId === b.companyId : a.ticker === b.ticker;
      const overlap = (!a.to || b.from < a.to) && (!b.to || a.from < b.to);
      if (sameCompany && overlap) throw new Error("同一会社の証券・実効区間が競合しています。訂正済みの一意な区間を渡してください。");
    }
  }
  const byTicker = new Map<string, MembershipInterval[]>();
  for (const r of normalized) { const rows = byTicker.get(r.ticker) ?? []; rows.push(r); byTicker.set(r.ticker, rows); }
  const pricesByTicker: Record<string, PricePoint[]> = {}, names: Record<string, string> = {}, membership: Record<string, MembershipWindow[]> = {};
  const missingPrice: string[] = [], multiIntervalTickers: string[] = [], unknownTerminals: string[] = [];
  let nSurvivors = 0, nIndexDrop = 0, nMerger = 0, nDelistZero = 0;
  for (const [ticker, raw] of byTicker) {
    const rows = [...raw].sort((a, b) => a.from.localeCompare(b.from));
    membership[ticker] = rows.map((r) => ({ from: r.from, to: r.to }));
    if (rows.length > 1) multiIntervalTickers.push(ticker);
    names[ticker] = rows.find((r) => r.name)?.name ?? ticker;
    const latest = rows.at(-1)!;
    if (!latest.to) nSurvivors++;
    else if (latest.reason === "index-drop") nIndexDrop++;
    else if (latest.reason === "merger") nMerger++;
    else if (latest.reason === "delist-zero" || latest.reason === "bankruptcy") nDelistZero++;
    if (rows.some((r) => r.to && ["merger", "delist-zero", "bankruptcy", "delisted", "unknown"].includes(r.reason ?? "unknown") && r.terminalPrice === undefined)) unknownTerminals.push(ticker);
    const internal = input.pricesByTicker[ticker] ?? [];
    const external = (input.delistedPrices?.[ticker] ?? []).map((p) => ({ ...p, open: p.close, high: p.close, low: p.close, volume: 0 }));
    const prices = (internal.length ? internal : external).filter((p) => Number.isFinite(p.close) && p.close > 0).map((p) => ({ ...p })).sort((a, b) => a.time.localeCompare(b.time));
    if (!prices.length) missingPrice.push(ticker); else pricesByTicker[ticker] = prices;
  }
  const nTickers = byTicker.size;
  return { pricesByTicker, names, membership, intervals: input.intervals, diagnostics: { nIntervals: input.intervals.length, nTickers, nSurvivors, nIndexDrop, nMerger, nDelistZero, survivorFraction: nTickers ? nSurvivors / nTickers : 0, coverage: nTickers ? (nTickers - missingPrice.length) / nTickers : 0, missingPrice, multiIntervalTickers, syntheticTerminals: 0, unknownTerminals } };
}
