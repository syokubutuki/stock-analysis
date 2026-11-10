import "server-only";
import { financialSetIssue } from "./valuation-provenance";
import { createSECReader } from "./fundamental-transport";
import { SEC_COMPANIES, METRICS, FUNDAMENTAL_LIMIT, normalizeSECConcept, type FundamentalBundle, type Metric } from "./fundamental-data";

const CACHE_MS = 3600000;
const FAILURE_CACHE_MS = 60000;

const cache = new Map<string, { until: number; bundle: FundamentalBundle }>();
const pending = new Map<string, Promise<FundamentalBundle>>();
const secJSON = createSECReader();
async function retrieve(ticker: string): Promise<FundamentalBundle> {
  const company = SEC_COMPANIES.find((c) => c.ticker === ticker);
  if (!company) throw new Error("接続対象はAAPLとMSFTだけです。日本株・指数構成・廃止銘柄は対象外です。");
  const issues: string[] = [];
  let submissions: unknown = null;
  try {
    submissions = await secJSON(`https://data.sec.gov/submissions/CIK${company.cik}.json`);
    const s = submissions as { cik?: string; tickers?: unknown };
    if (String(s?.cik).padStart(10, "0") !== company.cik || !Array.isArray(s?.tickers) || !s.tickers.includes(ticker)) throw new Error("submissionsのCIK/銘柄不一致");
  } catch (e) { if (e instanceof Error && e.message.includes("CIK/銘柄不一致")) throw e; issues.push(`受付履歴を照合できません: ${e instanceof Error ? e.message : "取得失敗"}`); submissions = null; }
  const observations: FundamentalBundle["observations"] = [];
  let received = 0, excluded = 0;
  for (const metric of Object.keys(METRICS) as Metric[]) {
    try {
      const raw = await secJSON(`https://data.sec.gov/api/xbrl/companyconcept/CIK${company.cik}/us-gaap/${METRICS[metric].tag}.json`);
      const normalized = normalizeSECConcept(raw, metric, company, new Date().toISOString(), submissions);
      observations.push(...normalized.fields); received += normalized.received; excluded += normalized.excluded;
    } catch (e) { issues.push(`${METRICS[metric].label}: ${e instanceof Error ? e.message : "取得失敗"}`); }
  }
  const integrityIssue = financialSetIssue(observations); if (integrityIssue) throw new Error(integrityIssue);
  observations.sort((a, b) => b.provenance.referenceDate.localeCompare(a.provenance.referenceDate) || b.provenance.observation!.financialEvidence!.filedDate.localeCompare(a.provenance.observation!.financialEvidence!.filedDate));
  const truncated = observations.length > FUNDAMENTAL_LIMIT;
  if (truncated) issues.push(`年次観測を最新${FUNDAMENTAL_LIMIT}件に制限しました。`);
  issues.push("年次10-K/10-K/A・USDの標準タグだけを保持。四半期、他通貨、不正行は除外。submissionsは最近の履歴のみで、受付未照合は不明です。訂正前・削除前の完全な履歴ではありません。公開時刻・連結範囲・株式種類・分割基準は自動補完しません。");
  return { version: 1, provider: "SEC EDGAR", retrievedAt: new Date().toISOString(), observations: observations.slice(0, FUNDAMENTAL_LIMIT), issues,
    coverage: { received, excluded: excluded + Math.max(0, observations.length - FUNDAMENTAL_LIMIT), truncated, recentSubmissionsOnly: true, historyComplete: false } };
}
export async function getFundamentals(ticker: string): Promise<{ bundle: FundamentalBundle; cached: boolean }> {
  if (!SEC_COMPANIES.some((c) => c.ticker === ticker)) throw new Error("接続対象はAAPLとMSFTだけです。");
  const existing = cache.get(ticker);
  if (existing && existing.until > Date.now()) return { bundle: existing.bundle, cached: true };
  let promise = pending.get(ticker);
  if (!promise) {
    promise = retrieve(ticker).then((bundle) => { cache.set(ticker, { until: Date.now() + (bundle.observations.length ? CACHE_MS : FAILURE_CACHE_MS), bundle }); return bundle; }).finally(() => pending.delete(ticker));
    pending.set(ticker, promise);
  }
  return { bundle: await promise, cached: false };
}
