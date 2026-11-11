import type { UniverseHistoryData, UniverseHistoryRecord } from "../../universe-history";
/** Synthetic records, deliberately unrelated to actual index membership. */
export function historyRecord(recordId: string, patch: Partial<UniverseHistoryRecord> = {}): UniverseHistoryRecord {
  return { recordId, eventId: recordId, revision: 1, companyId: recordId, securityId: `${recordId}-share`, ticker: recordId, name: `架空${recordId}`, from: "2026-01-01", to: null, reason: "active", publishedAt: "2025-12-01T00:00:00Z", revisedAt: null, priceIdentityBasis: "合成fixtureで会社・証券・コードを固定", terminal: { status: "unknown", value: null, currency: null, basis: null, source: null, publishedAt: null }, ...patch };
}
export function historyFixture(records = [
  historyRecord("A1", { companyId: "A", securityId: "A-share", ticker: "A", to: "2026-03-01", reason: "index-drop" }),
  historyRecord("A2", { companyId: "A", securityId: "A-share", ticker: "A", from: "2026-07-01", publishedAt: "2026-06-01T00:00:00Z" }),
  historyRecord("B", { to: "2026-05-10", reason: "bankruptcy" }),
  historyRecord("C", { to: "2026-05-20", reason: "merger", terminal: { status: "documented", value: 35, currency: "JPY", basis: "合成1旧株あたりの対価", source: "urn:fixture:exchange", publishedAt: "2026-07-01T00:00:00Z" } }),
  historyRecord("D", { to: "2026-08-01", reason: "index-drop" }),
  historyRecord("E", { to: "2026-06-20", reason: "suspended" }),
  historyRecord("F"),
  historyRecord("G-old", { companyId: "G", securityId: "G-share", ticker: "1111", to: "2026-06-01", reason: "code-change" }),
  historyRecord("G-new", { companyId: "G", securityId: "G-share", ticker: "2222", from: "2026-06-01", publishedAt: "2026-05-01T00:00:00Z" }),
]): UniverseHistoryData {
  return { version: 1, id: "fixed-history", label: "合成構成の固定fixture", market: "JP", source: { name: "固定fixture", url: "urn:fixture:history", rights: "独自の合成系列。市場データを含まない", retrievedAt: "2026-11-01T00:00:00Z" }, coverage: { from: "2026-01-01", to: "2026-12-31", completeness: "partial", expectedCompanies: null, notes: "故意に不完全な架空集合" }, records };
}
