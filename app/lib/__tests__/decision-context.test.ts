import { test } from "node:test";
import assert from "node:assert/strict";
import { buildDecisionSnapshot, decisionHref, defaultDecisionContext, marketToday, parseDecisionContext, serializeDecisionContext, type DecisionContext, type DecisionSnapshot } from "../decision-context";
import type { StockData } from "../types";

const now = new Date("2026-10-29T12:00:00Z");
const dates = ["2026-10-01", "2026-10-02", "2026-10-05", "2026-10-06", "2026-10-07", "2026-10-08", "2026-10-09", "2026-10-13", "2026-10-14"];
const stock: StockData = {
  ticker: "7203.T", name: "合成テスト", currency: "JPY",
  prices: dates.map((time, index) => ({ time, open: 99 + index, high: 102 + index, low: 98 + index, close: 100 + index, volume: 1000 })),
  dataQuality: { repaired: [], suspects: [] },
};
const context: DecisionContext = { version: 1, ticker: "7203.T", market: "JP", asOf: "2026-10-09", historicalRange: "10y", horizon: 10, thesisStart: "2026-10-05" };
function good(snapshot: DecisionSnapshot) {
  assert.equal(snapshot.ok, true);
  if (!snapshot.ok) throw new Error(snapshot.error);
  return snapshot;
}
function validation(query: string) { return parseDecisionContext(new URLSearchParams(query), now); }

test("判断URL: 全条件の往復と表記正規化", () => {
  const full = { ...context, benchmark: "^N225", lossThreshold: -0.05 };
  assert.deepEqual(parseDecisionContext(serializeDecisionContext(full), now), { ok: true, context: full });
  assert.equal(decisionHref(full).startsWith("/decision?v=1&ticker=7203.T"), true);
  const normalized = validation("ticker=7203&market=JP&asOf=2026-10-09&horizon=5");
  assert.equal(normalized.ok && normalized.context.ticker, "7203.T");
  assert.deepEqual(validation(""), { ok: true, context: defaultDecisionContext(now) });
});

test("判断URL: 不正日・未来・未知版・不正期間・重複・不正単位を拒否", () => {
  for (const query of [
    "asOf=2026-02-30", "asOf=2026-10-30", "asOf=", "asOf=2026-1-01",
    "v=2", "ticker=", "ticker=hello/world", "market=UK", "historicalRange=all",
    "historicalRange=__proto__", "market=toString", "horizon=0", "horizon=1.5", "horizon=2521", "horizon=1e2",
    "ticker=AAPL&ticker=MSFT", "asOf=2026-10-09&thesisStart=2026-10-10",
    "thesisStart=2030-01-01", "thesisStart=2026-02-30", "benchmark=", "lossThreshold=0",
    "lossThreshold=-5", "lossThreshold=NaN", "lossThreshold=",
  ]) assert.equal(validation(query).ok, false, query);
  assert.equal(validation("lossThreshold=-1").ok, true);
});

test("判断時点の黄金値: 履歴10年相当、総検討10日、経過4日・残り6日", () => {
  const snapshot = good(buildDecisionSnapshot(stock, context, now));
  assert.deepEqual({
    last: snapshot.basis.lastCompleteDate, close: snapshot.basis.lastClose,
    dates: snapshot.basis.historyPrices.map((price) => price.time),
    start: snapshot.basis.effectiveThesisStart, elapsed: snapshot.basis.elapsed, remaining: snapshot.basis.remaining,
    requested: snapshot.coverage.requestedBars, short: snapshot.coverage.shortHistory,
  }, { last: "2026-10-09", close: 106, dates: dates.slice(0, 7), start: "2026-10-05", elapsed: 4, remaining: 6, requested: 2520, short: true });
  assert.equal(snapshot.source, stock);
  assert.equal(snapshot.source.dataQuality, stock.dataQuality);
});

test("先読み: asOf以後の価格・OHLC・末尾・品質報告の変更で基礎情報は不変", () => {
  const changed: StockData = {
    ...stock,
    prices: stock.prices.map((price) => price.time > context.asOf ? { ...price, close: 99999, open: 0, volume: 0 } : { ...price }),
    dataQuality: { repaired: [], suspects: [{ time: "2026-10-14", logReturn: 10 }] },
  };
  changed.prices.push({ time: "2030-01-01", open: 1, high: 1, low: 1, close: 1, volume: 0 });
  const baseline = good(buildDecisionSnapshot(stock, context, now));
  const future = good(buildDecisionSnapshot(changed, context, now));
  assert.deepEqual(future.basis, baseline.basis);
  assert.notDeepEqual(future.coverage, baseline.coverage);
  const earlier = good(buildDecisionSnapshot(changed, { ...context, asOf: "2026-10-02", thesisStart: undefined }, now));
  assert.equal(earlier.basis.lastClose, 101);
  assert.equal(earlier.basis.historyPrices.length, 2);
});

test("当日足は閉場後も除外、市場時差を区別、未来判断を拒否", () => {
  const snapshot = good(buildDecisionSnapshot(stock, context, new Date("2026-10-09T14:00:00Z")));
  assert.equal(snapshot.basis.lastCompleteDate, "2026-10-08");
  assert.equal(snapshot.basis.lastClose, 105);
  const crossing = new Date("2026-10-09T00:30:00Z");
  assert.equal(marketToday("JP", crossing), "2026-10-09");
  assert.equal(marketToday("US", crossing), "2026-10-08");
  assert.equal(buildDecisionSnapshot(stock, { ...context, asOf: "2030-01-01" }, now).ok, false);
});

test("休場相当日と取得末尾: 直前の行、休日の起点は前行へ寄せる", () => {
  const snapshot = good(buildDecisionSnapshot(stock, { ...context, asOf: "2026-10-11", thesisStart: "2026-10-04" }, now));
  assert.equal(snapshot.basis.lastCompleteDate, "2026-10-09");
  assert.equal(snapshot.basis.effectiveThesisStart, "2026-10-02");
  assert.deepEqual([snapshot.basis.elapsed, snapshot.basis.remaining], [5, 5]);
  const tail = good(buildDecisionSnapshot(stock, { ...context, asOf: "2026-10-28" }, now));
  assert.equal(tail.basis.lastCompleteDate, "2026-10-14");
  assert.ok(tail.basis.notices.some((notice) => notice.includes("取得末尾")));
});

test("起点なしは0日目、取得前なら不明、経過がHを超えても残り0", () => {
  const fresh = good(buildDecisionSnapshot(stock, { ...context, thesisStart: undefined, horizon: 5 }, now));
  assert.deepEqual([fresh.basis.elapsed, fresh.basis.remaining], [0, 5]);
  const missing = good(buildDecisionSnapshot(stock, { ...context, thesisStart: "2020-01-01" }, now));
  assert.deepEqual([missing.basis.effectiveThesisStart, missing.basis.elapsed, missing.basis.remaining], [null, null, null]);
  const expired = good(buildDecisionSnapshot(stock, { ...context, horizon: 3 }, now));
  assert.deepEqual([expired.basis.elapsed, expired.basis.remaining], [4, 0]);
  assert.ok(expired.basis.notices.some((notice) => notice.includes("自動延長")));
});

test("欠損: 無効終値を0補完しない。空・取得前・日付重複/逆順は理由付き拒否", () => {
  const invalid = { ...stock, prices: stock.prices.map((price, index) => index === 3 ? { ...price, close: NaN } : price) };
  const snapshot = good(buildDecisionSnapshot(invalid, context, now));
  assert.equal(snapshot.basis.excludedInvalidClose, 1);
  assert.equal(snapshot.basis.eligiblePrices.length, 6);
  assert.equal(snapshot.basis.elapsed, 3);
  for (const prices of [[], [stock.prices[0], stock.prices[0]], [stock.prices[1], stock.prices[0]], [{ ...stock.prices[0], time: "2026-02-30" }]]) {
    const result = buildDecisionSnapshot({ ...stock, prices }, context, now);
    assert.equal(result.ok, false);
    if (!result.ok) assert.ok(result.error.length > 0);
  }
  assert.equal(buildDecisionSnapshot(stock, { ...context, asOf: "2000-01-01", thesisStart: undefined }, now).ok, false);
  assert.equal(buildDecisionSnapshot({ ...stock, ticker: "AAPL" }, context, now).ok, false);
});

test("価格のみの系列は終値に限定し、合成OHLCを寄り値にしない", () => {
  const fund = { ...stock, ticker: "03311187", prices: stock.prices.map((price) => ({ ...price, open: price.close, high: price.close, low: price.close, volume: 0 })) };
  const snapshot = good(buildDecisionSnapshot(fund, { ...context, ticker: fund.ticker }, now));
  assert.deepEqual(snapshot.basis.capabilities, { close: true, openExecution: "unavailable" });
  assert.equal(good(buildDecisionSnapshot(stock, context, now)).basis.capabilities.openExecution, "unverified");
});

test("表示窓は時点で切ってから末尾21本、起点経過は窓の外も数える", () => {
  const prices = Array.from({ length: 28 }, (_, index) => ({ ...stock.prices[0], time: `2026-09-${String(index + 1).padStart(2, "0")}`, close: 100 + index }));
  const snapshot = good(buildDecisionSnapshot({ ...stock, prices }, { ...context, asOf: "2026-09-26", historicalRange: "1m", thesisStart: "2026-09-01", horizon: 30 }, now));
  assert.equal(snapshot.basis.historyPrices.length, 21);
  assert.equal(snapshot.basis.historyPrices[0].time, "2026-09-06");
  assert.equal(snapshot.basis.lastClose, 125);
  assert.deepEqual([snapshot.basis.elapsed, snapshot.basis.remaining], [25, 5]);
});

test("欠損OHLCを始値約定可能にしない（終値記述は継続）", () => {
  const missing = { ...stock, prices: stock.prices.map((price) => ({ ...price, open: NaN, high: NaN, low: NaN })) };
  const snapshot = good(buildDecisionSnapshot(missing, context, now));
  assert.equal(snapshot.basis.lastClose, 106);
  assert.equal(snapshot.basis.capabilities.openExecution, "unverified");
});
