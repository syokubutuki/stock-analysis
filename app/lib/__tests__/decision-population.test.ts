import { decisionViewHref, withComparisonLoss } from "../decision-navigation";
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildDecisionSnapshot, type DecisionContext } from "../decision-context";
import { buildCrossPopulation, buildHistoryPopulation, populationFeature, populationSettingsId, summarizePopulation, type PopulationIndicator } from "../decision-population";
import type { StockData } from "../types";
import type { UniverseDef } from "../universes";
import type { UniStock } from "../universe-fetch";

const now = new Date("2026-10-30T00:00:00Z");
function stock(ticker = "7203.T", count = 90): StockData {
  return { ticker, name: ticker, currency: "JPY", prices: Array.from({ length: count }, (_, i) => ({ time: new Date(Date.UTC(2026, 5, 1 + i)).toISOString().slice(0, 10), open: 100 + i, close: 100 + i + Math.sin(i) * 2, high: 10000, low: 1, volume: 1000 })), dataQuality: { repaired: [], suspects: [] } };
}
const source = stock();
const context: DecisionContext = { version: 1, ticker: "7203.T", market: "JP", asOf: source.prices.at(-1)!.time, historicalRange: "1m", horizon: 10 };
function snapshot(data = source, ctx = context) { const s = buildDecisionSnapshot(data, ctx, now); if (!s.ok) throw Error(s.error); return s; }
const universe: UniverseDef = { id: "fixture", label: "固定群", note: "", tickers: ["7203.T", "A", "B", "C", "D", "E"].map((ticker) => ({ ticker, name: ticker })) };
function peer(ticker: string): UniStock { const s = stock(ticker); return { prices: s.prices, name: s.name, dataQuality: s.dataQuality }; }

test("S02指標の固定黄金値: 単純5日・対数20日標本SD・終値60日高値", () => {
  const prices = source.prices;
  // Recorded fixed outputs; high=10000 deliberately differs from close maximum.
  assert.ok(Math.abs(populationFeature(prices, 89, "return-5")! - 2.8327280412464573) < 1e-12);
  assert.ok(Math.abs(populationFeature(prices, 89, "volatility-20")! - 12.493301146274383) < 1e-12);
  assert.equal(populationFeature(prices, 89, "drawdown-60"), 0);
  const drawdown = prices.map((p, i) => ({ ...p, close: i === 29 ? 1000 : i === 30 ? 200 : 90 }));
  assert.ok(Math.abs(populationFeature(drawdown, 89, "drawdown-60")! + 55) < 1e-12);
  for (const [id, minimum] of [["return-5", 6], ["volatility-20", 21], ["drawdown-60", 60]] as const) {
    assert.equal(populationFeature(prices, minimum - 2, id), null);
    assert.notEqual(populationFeature(prices, minimum - 1, id), null);
  }
});

test("S02母集団感度: 同じ現在値でも過去と横断で百分位が変わる", () => {
  const target = { ...source, prices: source.prices.map((p, i) => ({ ...p, close: i === 89 ? 95 : 100 })) };
  const lower = (ticker: string) => ({ name: ticker, prices: source.prices.map((p, i) => ({ ...p, close: i === 89 ? 90 : 100 })) });
  const s = snapshot(target);
  const history = buildHistoryPopulation(s, context, "return-5", -5);
  const cross = buildCrossPopulation(s, context, "return-5", -5, universe, { A: lower("A"), B: lower("B") }, now);
  assert.equal(history.current, cross.current);
  assert.ok(Math.abs(history.current! + 5) < 1e-12);
  assert.equal(history.stats.percentile, 0);
  assert.equal(cross.stats.percentile, 100);
});

test("S02分布の境界: 0件/1件/同値/以下の割合を分離", () => {
  assert.deepEqual(summarizePopulation([], 0, 0), { count: 0, percentile: null, median: null, fractionBelowThreshold: null });
  assert.deepEqual(summarizePopulation([5], 5, 5), { count: 1, percentile: null, median: 5, fractionBelowThreshold: 1 });
  assert.deepEqual(summarizePopulation([-10, -5, 0], -5, -5), { count: 3, percentile: 50, median: -5, fractionBelowThreshold: 2 / 3 });
  assert.equal(summarizePopulation([0, 1, 2], -5, -5).percentile, 0);
  for (const [current, expected] of [[5, 50], [6, 100], [4, 0]]) assert.equal(summarizePopulation([5, 5, 5], current, 5).percentile, expected);
  assert.equal(summarizePopulation([0, 1], null, 0).percentile, null);
  assert.equal(summarizePopulation([NaN, Infinity], 0, 0).median, null);
});

test("S02履歴: 起点は表示窓内・現在行除外・助走はeligiblePrices", () => {
  const r = buildHistoryPopulation(snapshot(), context, "drawdown-60", -10);
  assert.deepEqual(r.counts, { candidates: 21, selfExcluded: 1, excluded: 0, adopted: 20 });
  assert.equal(r.observations[0].date, source.prices[69].time);
  assert.equal(r.observations.at(-1)!.date, source.prices[88].time);
  assert.equal(r.cohort.id, "dp-v1.1:history");
  const short = stock("7203.T", 3);
  const empty = buildHistoryPopulation(snapshot(short), context, "return-5", -5);
  assert.equal(empty.current, null);
  assert.deepEqual(empty.counts, { candidates: 3, selfExcluded: 1, excluded: 2, adopted: 0 });
  assert.equal(empty.stats.percentile, null);
});

test("S02横断: 同日一致だけ・自己除外・取得失敗・窓不足・不正系列を明示", () => {
  const stocks: Record<string, UniStock> = { A: peer("A"), B: peer("B"), C: { prices: [], name: "C", error: "503" }, D: { ...peer("D"), prices: source.prices.slice(-3) }, E: { ...peer("E"), prices: [...source.prices, source.prices.at(-1)!] } };
  stocks.B.prices = stocks.B.prices.slice(0, -1);
  const r = buildCrossPopulation(snapshot(), context, "return-5", -5, universe, stocks, now);
  assert.deepEqual(r.counts, { candidates: 6, selfExcluded: 1, excluded: 4, adopted: 1 });
  assert.equal(r.observations[0].ticker, "A");
  assert.equal(r.stats.percentile, null);
  assert.match(r.exclusions.find((p) => p.ticker === "B")!.reason, /前日補完しない/);
  assert.match(r.exclusions.find((p) => p.ticker === "C")!.reason, /503/);
  assert.match(r.exclusions.find((p) => p.ticker === "D")!.reason, /計算窓不足/);
  assert.match(r.exclusions.find((p) => p.ticker === "E")!.reason, /重複/);
  assert.equal(r.cohort.id, "dp-v1.1:cross:fixture:exclude-self");
  assert.equal(buildCrossPopulation(snapshot(), context, "return-5", -5, universe, {}, now).stats.count, 0);
});

test("S02先読み: asOf以後の終値・OHLC・末尾変更で現在地/採用値が不変", () => {
  const ctx = { ...context, asOf: source.prices[75].time };
  const changed = { ...source, prices: source.prices.map((p, i) => i <= 75 ? p : { ...p, close: 1e9, high: 1e20, low: 0, open: NaN }) };
  changed.prices.push({ ...changed.prices.at(-1)!, time: "2026-10-29", close: 1 });
  for (const indicator of ["return-5", "volatility-20", "drawdown-60"] as PopulationIndicator[]) {
    assert.deepEqual(buildHistoryPopulation(snapshot(source, ctx), ctx, indicator, -5), buildHistoryPopulation(snapshot(changed, ctx), ctx, indicator, -5));
    const a = buildCrossPopulation(snapshot(source, ctx), ctx, indicator, -5, universe, { A: peer("A") }, now);
    const b = buildCrossPopulation(snapshot(changed, ctx), ctx, indicator, -5, universe, { A: { ...peer("A"), prices: changed.prices } }, now);
    assert.deepEqual(a, b);
  }
});

test("S02横断: 対象の最終確定日を基準にし、後日の有効値へ移らない", () => {
  const target = { ...source, prices: source.prices.slice(0, -2) };
  const r = buildCrossPopulation(snapshot(target), context, "return-5", -5, universe, { A: peer("A") }, now);
  assert.equal(r.observations[0].date, target.prices.at(-1)!.time);
  assert.equal(r.observations[0].value, populationFeature(source.prices, 87, "return-5"));
});

test("S02横断: 採用銘柄の無効終値除外数を品質修復と別に保持", () => {
  const a = peer("A");
  a.prices = a.prices.map((p, i) => i === 83 ? { ...p, close: 0 } : p);
  const r = buildCrossPopulation(snapshot(), context, "return-5", -5, universe, { A: a }, now);
  assert.equal(r.stats.count, 1);
  assert.equal(r.observations[0].excludedInvalidClose, 1);
  assert.equal(r.observations[0].value, 100 * (a.prices[89].close / a.prices[84].close - 1));
});

test("S02識別子: context/指標/母集団/閾値の変更を区別", () => {
  const id = populationSettingsId(context, "return-5", "dp-v1.1:history", -5);
  for (const other of [populationSettingsId({ ...context, horizon: 5 }, "return-5", "dp-v1.1:history", -5), populationSettingsId(context, "volatility-20", "dp-v1.1:history", -5), populationSettingsId(context, "return-5", "dp-v1.1:cross:core30:exclude-self", -5), populationSettingsId(context, "return-5", "dp-v1.1:history", -10)]) assert.notEqual(id, other);
});

test("R01 母集団の順位と裾で同じ−10%を同値とし、真の未到達とゼロは区別する", () => {
  const values = [100 * (90 / 100 - 1), 100 * (90.00001 / 100 - 1)];
  const result = summarizePopulation(values, -10, -10);
  assert.equal(result.percentile, 25);
  assert.equal(result.fractionBelowThreshold, 0.5);
  assert.equal(summarizePopulation([0], 0, -1e-12).fractionBelowThreshold, 0);
});

test("R01 比較画面から戻ったとき横断条件を復元し、損失率と状態指標の閾値を分ける", () => {
  const data = { mode: "cross", indicator: "volatility-20", universe: "core30", threshold: "17.5", ticker: "OTHER", unexpected: "discard" };
  const ctx = { ...context, lossThreshold: -0.1 };
  const path = new URL(decisionViewHref(ctx, data, "/decision/paths"), "http://localhost");
  const back = new URL(decisionViewHref(ctx, Object.fromEntries(path.searchParams), "/decision/population"), path).searchParams;
  assert.equal(back.get("ticker"), ctx.ticker);
  assert.equal(back.get("lossThreshold"), "-0.1");
  for (const key of ["mode", "indicator", "universe", "threshold"] as const) assert.equal(back.get(key), data[key]);
  assert.equal(back.has("unexpected"), false);
  const direct = new URL(decisionViewHref(ctx, {}, "/decision/compare"), path);
  assert.equal(direct.searchParams.has("mode"), false);
});

test("R01 未指定の損失率は分析用の仮定だけに使い、明示した同じ値と区別する", () => {
  const computed = withComparisonLoss(context);
  assert.equal(computed.lossThreshold, -0.05);
  assert.equal(context.lossThreshold, undefined);
  assert.equal(new URL(decisionViewHref(context, {}), "http://localhost").searchParams.has("lossThreshold"), false);
  const explicit = { ...context, lossThreshold: -0.05 };
  assert.equal(withComparisonLoss(explicit), explicit);
  assert.equal(new URL(decisionViewHref(explicit, {}), "http://localhost").searchParams.get("lossThreshold"), "-0.05");
});

test("R01 計算窓が足りる桁あふれを現在値・過去例・同日横断で区別する", () => {
  const data = stock("7203.T", 7);
  data.prices = data.prices.map((p, i) => ({ ...p, close: i < 5 ? 1e-200 : 1e200 }));
  const ctx = { ...context, asOf: data.prices[6].time };
  const basis = snapshot(data, ctx);
  const history = buildHistoryPopulation(basis, ctx, "return-5", -5);
  assert.equal(history.current, null);
  assert.match(history.currentUnavailableReason!, /数値範囲/);
  assert.match(history.exclusions.find((p) => p.date === data.prices[5].time)!.reason, /数値範囲/);
  assert.match(history.exclusions.find((p) => p.date === data.prices[4].time)!.reason, /計算窓不足/);
  const cross = buildCrossPopulation(basis, ctx, "return-5", -5, universe, { A: { name: "A", prices: data.prices } }, now);
  assert.match(cross.exclusions.find((p) => p.ticker === "A")!.reason, /数値範囲/);
});
