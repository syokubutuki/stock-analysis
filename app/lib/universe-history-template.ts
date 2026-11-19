import type { UniverseHistoryData } from "./universe-history";
/** Deliberately fictional import template. It is never an installed market dataset. */
export const UNIVERSE_HISTORY_TEMPLATE: UniverseHistoryData = {
  version: 1, id: "fictional-example", label: "架空の構成雛形（実データではない）", market: "JP",
  source: { name: "利用権のある原本の出典へ置換", url: "urn:fictional:replace-with-your-source", rights: "独自に作成した架空雛形。実データの利用権を示すものではありません", retrievedAt: "2026-01-01T00:00:00Z" },
  coverage: { from: "2020-01-01", to: "2026-12-31", completeness: "partial", expectedCompanies: null, notes: "架空1会社。実在の指数構成ではありません。収録期間と欠落を実際の原本に合わせて変更してください。" },
  records: [{ recordId: "fictional-row-1", eventId: "fictional-membership-1", revision: 1, companyId: "fictional-company-1", securityId: "fictional-security-1", ticker: "DEMO", name: "架空会社", from: "2020-01-01", to: null, reason: "active", publishedAt: "2019-12-01T00:00:00Z", revisedAt: null, priceIdentityBasis: null, terminal: { status: "unknown", value: null, currency: null, basis: null, source: null, publishedAt: null } }],
};
