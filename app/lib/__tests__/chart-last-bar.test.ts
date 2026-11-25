// 引け後なのに終値が空の最終行を、配信元の終値欄で補う規則（chart-quote.ts の resolveLastBarClose）。
// fixture は 2026-11-25 10:05 JST（NY 11/24 20:05）に確かめた KRE の chart API（range=5d, interval=1d）の形。
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyLastBarFill, chartQuotePrice, LAST_TRADE_NEAR_CLOSE_SECONDS, resolveLastBarClose, type ChartMetaForLastBar, type Quote } from "../chart-quote";

const START = 1795530600; // 2026-11-24 14:30Z（NY 09:30）＝最終行の timestamp
const END = 1795554000; // 2026-11-24 21:00Z（NY 16:00）
const NOW = Date.parse("2026-11-25T01:05:00Z"); // NY 20:05
const DAY = 86400;
const TS = [START - 4 * DAY, START - 1 * DAY, START]; // 11/20(金)・11/23(月)・11/24(火)（間の土日は省略。日付だけ合っていればよい）
const QUOTE: Quote = {
  open: [68.1, 68.9, 69.15],
  high: [68.8, 69.4, 70.055],
  low: [67.9, 68.5, 68.945],
  close: [68.5, 69.0, null],
  volume: [12000000, 13000000, 15366260],
};
const ADJ = [68.5, 69.0, null];
const META: ChartMetaForLastBar = {
  regularMarketPrice: 69.76,
  regularMarketTime: Date.parse("2026-11-24T21:00:00Z") / 1000,
  currentTradingPeriod: { regular: { start: START, end: END } },
  exchangeTimezoneName: "America/New_York",
  gmtoffset: -18000,
};

test("実データの形（NY 20:05・close null・regularMarketTime=引け）: 69.76 で補う", () => {
  const r = resolveLastBarClose(TS, QUOTE, ADJ, META, NOW);
  assert.deepEqual(r, { kind: "filled", index: 2, close: 69.76 });
  const { quote, adjustedCloses } = applyLastBarFill(QUOTE, ADJ, r as { index: number; close: number });
  const p = chartQuotePrice("2026-11-24", quote, 2, adjustedCloses);
  assert.ok(p);
  assert.equal(p.close, 69.76);
  assert.equal(p.open, 69.15, "調整係数は 1");
  assert.equal(p.high, 70.055);
  assert.equal(QUOTE.close![2], null, "入力は変えない");
  assert.equal(ADJ[2], null);
});

test("条件を1つずつ外すと補わない（足はあるので pending）", () => {
  const cases: [string, () => ReturnType<typeof resolveLastBarClose>][] = [
    ["取引時間中（NY 15:00）", () => resolveLastBarClose(TS, QUOTE, ADJ, META, Date.parse("2026-11-24T20:00:00Z"))],
    ["引けちょうど（end を過ぎていない）", () => resolveLastBarClose(TS, QUOTE, ADJ, META, END * 1000)],
    ["最後の約定が引けの10分より前", () => resolveLastBarClose(TS, QUOTE, ADJ, { ...META, regularMarketTime: END - LAST_TRADE_NEAR_CLOSE_SECONDS - 1 }, NOW)],
    ["regularMarketTime が無い", () => resolveLastBarClose(TS, QUOTE, ADJ, { ...META, regularMarketTime: null }, NOW)],
    ["regularMarketPrice が無い", () => resolveLastBarClose(TS, QUOTE, ADJ, { ...META, regularMarketPrice: null }, NOW)],
    ["regularMarketPrice が 0", () => resolveLastBarClose(TS, QUOTE, ADJ, { ...META, regularMarketPrice: 0 }, NOW)],
    ["高値より上", () => resolveLastBarClose(TS, QUOTE, ADJ, { ...META, regularMarketPrice: 70.1 }, NOW)],
    ["安値より下", () => resolveLastBarClose(TS, QUOTE, ADJ, { ...META, regularMarketPrice: 68.9 }, NOW)],
    ["いまの取引期間の足ではない（期間は翌日）", () => resolveLastBarClose(TS, QUOTE, ADJ, { ...META, currentTradingPeriod: { regular: { start: START + DAY, end: END + DAY } }, regularMarketTime: END + DAY }, NOW + DAY * 1000)],
    ["取引期間が無い", () => resolveLastBarClose(TS, QUOTE, ADJ, { ...META, currentTradingPeriod: null }, NOW)],
    ["meta が無い", () => resolveLastBarClose(TS, QUOTE, ADJ, null, NOW)],
  ];
  for (const [name, run] of cases) assert.deepEqual(run(), { kind: "pending", index: 2 }, name);
});

test("最終行以外の null は対象外。最終行の終値が入っていれば何もしない", () => {
  const midNull: Quote = { ...QUOTE, close: [68.5, null, 69.7] };
  assert.deepEqual(resolveLastBarClose(TS, midNull, [68.5, null, 69.7], META, NOW), { kind: "none" });
  assert.deepEqual(resolveLastBarClose(TS, { ...QUOTE, close: [68.5, 69.0, 69.7] }, [68.5, 69.0, 69.7], META, NOW), { kind: "none" });
});

test("adjclose だけが null でも補う対象。足の中身が全部空なら none（行が無いのと同じ）", () => {
  const adjOnly = resolveLastBarClose(TS, { ...QUOTE, close: [68.5, 69.0, 69.76] }, ADJ, META, NOW);
  assert.equal(adjOnly.kind, "filled");
  const empty: Quote = { open: [68.1, 68.9, null], high: [68.8, 69.4, null], low: [67.9, 68.5, null], close: [68.5, 69.0, null], volume: [1, 1, null] };
  assert.deepEqual(resolveLastBarClose(TS, empty, ADJ, META, NOW), { kind: "none" });
});

test("市場を問わない: 東証の足（timestamp 09:00 JST・regular 09:00〜15:30）も同じ条件で補う", () => {
  const s = Date.parse("2026-11-25T00:00:00Z") / 1000; // 09:00 JST
  const e = Date.parse("2026-11-25T06:30:00Z") / 1000; // 15:30 JST
  const meta: ChartMetaForLastBar = { regularMarketPrice: 2500, regularMarketTime: e, currentTradingPeriod: { regular: { start: s, end: e } }, exchangeTimezoneName: "Asia/Tokyo" };
  const q: Quote = { open: [2480, 2490], high: [2510, 2520], low: [2470, 2480], close: [2500, null], volume: [1e6, 1e6] };
  assert.deepEqual(resolveLastBarClose([s - DAY, s], q, undefined, meta, Date.parse("2026-11-25T07:00:00Z")), { kind: "filled", index: 1, close: 2500 });
  assert.deepEqual(resolveLastBarClose([s - DAY, s], q, undefined, meta, Date.parse("2026-11-25T03:00:00Z")), { kind: "pending", index: 1 }, "場中は補わない");
  // タイムゾーン名が無ければ gmtoffset で日付を比べる
  assert.equal(resolveLastBarClose([s - DAY, s], q, undefined, { ...meta, exchangeTimezoneName: null, gmtoffset: 32400 }, Date.parse("2026-11-25T07:00:00Z")).kind, "filled");
});
