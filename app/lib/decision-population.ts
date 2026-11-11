import { compareDecisionPercent } from "./decision-threshold";
import { buildDecisionSnapshot, serializeDecisionContext, type CohortSpec, type DecisionContext, type DecisionSnapshot } from "./decision-context";
import { median, std } from "./stats-significance";
import type { PricePoint } from "./types";
import type { UniStock } from "./universe-fetch";
import type { UniverseDef } from "./universes";
import { UNIVERSE_HISTORY_VERSION, resolveHistoryTarget, type HistoricalTargetIdentity, type ImportedUniverseHistory, type HistorySelection } from "./universe-history";

export const POPULATION_VERSION = "dp-v1.1";
export const POPULATION_INDICATORS = {
  "return-5": { label: "5観測営業日騰落率", closes: 6, threshold: -5, unit: "%", definition: "直近6有効終値の最初と最後の単純騰落率" },
  "volatility-20": { label: "20観測営業日実現ボラ", closes: 21, threshold: 20, unit: "%/年", definition: "20対数リターンの標本標準偏差（分母19）を252日で年率化" },
  "drawdown-60": { label: "60観測終値高値からの下落率", closes: 60, threshold: -10, unit: "%", definition: "当日を含む直近60有効終値の最大値に対する下落率（OHLC高値ではない）" },
} as const;
export type PopulationIndicator = keyof typeof POPULATION_INDICATORS;
type Snapshot = Extract<DecisionSnapshot, { ok: true }>;
export interface PopulationObservation {
  ticker: string; date: string; value: number; name: string; companyId?: string; securityId?: string;
  /** Invalid closes omitted before the cross-section basis date, distinct from source repair reports. */
  excludedInvalidClose?: number;
}
export interface PopulationExclusion { ticker: string; date: string | null; reason: string; companyId?: string }
export interface PopulationStats { count: number; percentile: number | null; median: number | null; fractionBelowThreshold: number | null }
export interface PopulationResult {
  cohort: CohortSpec;
  indicator: PopulationIndicator;
  threshold: number;
  settingsId: string;
  current: number | null;
  currentUnavailableReason: string | null;
  targetIdentity?: HistoricalTargetIdentity;
  observations: PopulationObservation[];
  exclusions: PopulationExclusion[];
  counts: { candidates: number; selfExcluded: number; excluded: number; adopted: number };
  stats: PopulationStats;
}

/** Input must be the valid closes in a DecisionSnapshot. No price repair or future rows here. */
export function populationFeature(prices: readonly PricePoint[], index: number, indicator: PopulationIndicator): number | null {
  const required = POPULATION_INDICATORS[indicator].closes;
  if (index < required - 1 || index >= prices.length) return null;
  const window = prices.slice(index - required + 1, index + 1).map((p) => p.close);
  if (window.some((v) => !Number.isFinite(v) || v <= 0)) return null;
  let value: number;
  if (indicator === "return-5") value = 100 * (window.at(-1)! / window[0] - 1);
  else if (indicator === "volatility-20") value = 100 * Math.sqrt(252) * std(window.slice(1).map((v, i) => Math.log(v / window[i])));
  else value = 100 * (window.at(-1)! / Math.max(...window) - 1);
  return Number.isFinite(value) ? value : null;
}

/** Called on date-aligned, validated eligible closes when populationFeature returned null. */
function unavailableFeatureReason(availableCloses: number, indicator: PopulationIndicator): string {
  const required = POPULATION_INDICATORS[indicator].closes;
  if (availableCloses < required) return `計算窓不足（${required}有効終値が必要）`;
  return "指標の計算が数値範囲を超えています。";
}

/** Midrank percentile; a lone comparison has no rank. Fractions are [0,1], values are percentage units. */
export function summarizePopulation(values: readonly number[], current: number | null, threshold: number): PopulationStats {
  const finite = values.filter(Number.isFinite);
  const count = finite.length;
  const rankSum = current !== null && Number.isFinite(current) && count >= 2
    ? finite.reduce((sum, value) => {
      const order = compareDecisionPercent(value, current);
      return sum + (order < 0 ? 1 : order === 0 ? 0.5 : 0);
    }, 0)
    : null;
  return {
    count,
    percentile: rankSum === null ? null : 100 * rankSum / count,
    median: count ? median(finite) : null,
    fractionBelowThreshold: count && Number.isFinite(threshold) ? finite.filter((v) => compareDecisionPercent(v, threshold) <= 0).length / count : null,
  };
}

export function populationSettingsId(context: DecisionContext, indicator: PopulationIndicator, cohortId: string, threshold: number): string {
  return `${POPULATION_VERSION}?${serializeDecisionContext(context)}&indicator=${indicator}&cohort=${encodeURIComponent(cohortId)}&threshold=${threshold}`;
}

function result(snapshot: Snapshot, context: DecisionContext, indicator: PopulationIndicator, threshold: number, cohort: CohortSpec, observations: PopulationObservation[], exclusions: PopulationExclusion[], candidates: number, selfExcluded: number): PopulationResult {
  const current = populationFeature(snapshot.basis.eligiblePrices, snapshot.basis.eligiblePrices.length - 1, indicator);
  return { cohort, indicator, threshold, settingsId: populationSettingsId(context, indicator, cohort.id, threshold), current, currentUnavailableReason: current === null ? unavailableFeatureReason(snapshot.basis.eligiblePrices.length, indicator) : null, observations, exclusions,
    counts: { candidates, selfExcluded, excluded: exclusions.length, adopted: observations.length }, stats: summarizePopulation(observations.map((p) => p.value), current, threshold) };
}

export function buildHistoryPopulation(snapshot: Snapshot, context: DecisionContext, indicator: PopulationIndicator, threshold: number): PopulationResult {
  const observations: PopulationObservation[] = [];
  const exclusions: PopulationExclusion[] = [];
  const prices = snapshot.basis.eligiblePrices;
  const first = prices.length - snapshot.basis.historyPrices.length;
  // The display window limits observation origins. Earlier eligible rows may warm up their features.
  for (let index = first; index < prices.length - 1; index++) {
    const value = populationFeature(prices, index, indicator);
    if (value === null) exclusions.push({ ticker: context.ticker, date: prices[index].time, reason: unavailableFeatureReason(index + 1, indicator) });
    else observations.push({ ticker: context.ticker, date: prices[index].time, value, name: snapshot.source.name });
  }
  return result(snapshot, context, indicator, threshold, { id: `${POPULATION_VERSION}:history`, kind: "same-instrument-history", unit: "過去の観測日", definition: "表示履歴内の同銘柄の過去。現在の最終利用日は除外し、計算の助走には時点内全履歴を使う。" }, observations, exclusions, snapshot.basis.historyPrices.length, 1);
}

export function buildCrossPopulation(snapshot: Snapshot, context: DecisionContext, indicator: PopulationIndicator, threshold: number, universe: UniverseDef, stocks: Record<string, UniStock>, now = new Date()): PopulationResult {
  const observations: PopulationObservation[] = [];
  const exclusions: PopulationExclusion[] = [];
  const members = [...new Map(universe.tickers.map((member) => [member.ticker, member])).values()];
  let selfExcluded = 0;
  const date = snapshot.basis.lastCompleteDate;
  for (const member of members) {
    if (member.ticker === context.ticker) { selfExcluded++; continue; }
    const stock = stocks[member.ticker];
    if (!stock || stock.error) { exclusions.push({ ticker: member.ticker, date: null, reason: stock?.error || "未取得・取得中断" }); continue; }
    const peer = buildDecisionSnapshot({ ticker: member.ticker, name: stock.name, prices: stock.prices, currency: "", dataQuality: stock.dataQuality }, { ...context, ticker: member.ticker, asOf: date, thesisStart: undefined }, now);
    if (!peer.ok) { exclusions.push({ ticker: member.ticker, date: null, reason: peer.error }); continue; }
    if (peer.basis.lastCompleteDate !== date) { exclusions.push({ ticker: member.ticker, date: peer.basis.lastCompleteDate, reason: `基準日${date}の有効終値なし（前日補完しない）` }); continue; }
    const value = populationFeature(peer.basis.eligiblePrices, peer.basis.eligiblePrices.length - 1, indicator);
    if (value === null) exclusions.push({ ticker: member.ticker, date, reason: unavailableFeatureReason(peer.basis.eligiblePrices.length, indicator) });
    else observations.push({ ticker: member.ticker, date, value, name: stock.name, excludedInvalidClose: peer.basis.excludedInvalidClose });
  }
  return result(snapshot, context, indicator, threshold, { id: `${POPULATION_VERSION}:cross:${universe.id}:exclude-self`, kind: "same-time-cross-section", unit: "銘柄", definition: `${universe.label}の現行リストを過去へ適用。対象銘柄を除外し、${date}と完全一致する有効終値のある銘柄だけを採用。` }, observations, exclusions, members.length, selfExcluded);
}

/** A company receives exactly one outcome: self, one exclusion, or one observation. Codes are never the counting key. */
export function buildHistoricalCrossPopulation(snapshot: Snapshot, context: DecisionContext, indicator: PopulationIndicator, threshold: number, imported: ImportedUniverseHistory, selection: HistorySelection, stocks: Record<string, UniStock>, now = new Date()): PopulationResult {
  const targetIdentity = resolveHistoryTarget(imported.data, selection, context.ticker);
  const observations: PopulationObservation[] = [], exclusions: PopulationExclusion[] = [];
  let selfExcluded = 0;
  for (const companyId of selection.confirmedCompanyIds) {
    if (companyId === targetIdentity.companyId) { selfExcluded++; continue; }
    const member = selection.members.find((r) => r.companyId === companyId);
    const exclude = (reason: string, ticker = member?.ticker ?? [...new Set(selection.exclusions.filter((r) => r.companyId === companyId).map((r) => r.ticker))].join(", "), date: string | null = selection.date) => exclusions.push({ companyId, ticker, date, reason });
    if (!member) { exclude([...new Set(selection.exclusions.filter((r) => r.companyId === companyId).map((r) => r.reason))].join(" / ") || "会社在籍は確定、比較に使う証券・区間が不明"); continue; }
    const identityError = selection.priceExclusions.find((r) => r.recordId === member.recordId)?.reason;
    if (identityError || !member.priceIdentityBasis) { exclude(identityError || "コード・証券・区間とAPI価格の対応根拠が未申告"); continue; }
    const stock = stocks[member.ticker];
    if (!stock || stock.error) { exclude(stock?.error || "未取得・取得中断", member.ticker, null); continue; }
    const prices = stock.prices.filter((p) => p.time >= member.from && (!member.to || p.time < member.to));
    const peer = buildDecisionSnapshot({ ticker: member.ticker, name: stock.name, prices, currency: "", dataQuality: stock.dataQuality }, { ...context, ticker: member.ticker, asOf: selection.date, thesisStart: undefined }, now);
    if (!peer.ok) { exclude(peer.error, member.ticker, null); continue; }
    if (peer.basis.lastCompleteDate !== selection.date) { exclude(`基準日${selection.date}の有効終値なし（前日補完しない）`, member.ticker, peer.basis.lastCompleteDate); continue; }
    const value = populationFeature(peer.basis.eligiblePrices, peer.basis.eligiblePrices.length - 1, indicator);
    if (value === null) { exclude(unavailableFeatureReason(peer.basis.eligiblePrices.length, indicator)); continue; }
    observations.push({ companyId, securityId: member.securityId, ticker: member.ticker, date: selection.date, value, name: stock.name, excludedInvalidClose: peer.basis.excludedInvalidClose });
  }
  const cohort: CohortSpec = { id: `${POPULATION_VERSION}:cross:${UNIVERSE_HISTORY_VERSION}:imported:${imported.contentId}:exclude-self`, kind: "same-time-cross-section", unit: "会社", definition: `${imported.data.label}の取込済み構成。${selection.date}に発効・公表済みの区間だけ、会社IDで1社1票。区間内の正確なコードのAPI価格のみを使い、再加入gap・旧新コードを連結しない。構成・価格の完全性と当時配信価格は未保証。内容ID ${imported.contentId}` };
  const base = result(snapshot, context, indicator, threshold, cohort, observations, exclusions, selection.companyCount, selfExcluded);
  const targetPrices = targetIdentity.record ? snapshot.basis.eligiblePrices.filter((p) => p.time >= targetIdentity.record!.from && (!targetIdentity.record!.to || p.time < targetIdentity.record!.to)) : snapshot.basis.eligiblePrices;
  const current = targetIdentity.priceUsable ? populationFeature(targetPrices, targetPrices.length - 1, indicator) : null;
  return { ...base, targetIdentity, current, currentUnavailableReason: current === null ? !targetIdentity.priceUsable ? targetIdentity.reason : unavailableFeatureReason(targetPrices.length, indicator) : null, stats: summarizePopulation(observations.map((p) => p.value), current, threshold) };
}
