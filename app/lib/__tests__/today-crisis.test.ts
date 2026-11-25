// today-crisis.ts（/today の「2008年型」）の回帰テスト。合成データだけを使う（ネットワークに出ない）。

import { test } from "node:test";
import assert from "node:assert/strict";
import { computeCrisis2008, CRISIS_MIN_COMMON_DAYS, CRISIS_WINDOW_END, CRISIS_WINDOW_START } from "../today-crisis";
import type { PricePoint } from "../types";
import { computeTodayBrief } from "../today-brief";
import { held, makeInput, series, settledAfter, weekdaysAfter, weekdaysEnding } from "./helpers/today";

/** 2006-01-02（月）〜2010-06-30 の平日。 */
const DATES = ["2006-01-02", ...weekdaysAfter(1300, "2006-01-02")].filter((d) => d <= "2010-06-30");

/** 節点の間を線形に補間した終値の系列（節点は平日）。 */
function piecewise(knots: [string, number][], dates = DATES): PricePoint[] {
  const idx = (d: string) => dates.indexOf(d);
  for (const [d] of knots) assert.ok(idx(d) >= 0, `節点 ${d} が平日の列に無い`);
  const out: PricePoint[] = [];
  for (let k = 0; k < knots.length - 1; k++) {
    const [d0, v0] = knots[k];
    const [d1, v1] = knots[k + 1];
    const i0 = idx(d0), i1 = idx(d1);
    for (let i = i0; i < i1 || (k === knots.length - 2 && i === i1); i++) {
      const c = v0 + ((v1 - v0) * (i - i0)) / (i1 - i0);
      out.push({ time: dates[i], open: c, high: c, low: c, close: c, volume: 1000 });
    }
  }
  return out;
}

// 2006年に 200 の山を作ってから窓の始まりで 150 に下げる。窓の中の山は 2007-06-01 の 180、谷は 2009-03-10 の 90。
// 2006年の山を使うと 55%（200→90）、窓の中だけなら 50%（180→90）。
const A = piecewise([["2006-01-02", 100], ["2006-12-29", 200], ["2007-01-01", 150], ["2007-06-01", 180], ["2009-03-10", 90], ["2010-06-30", 120]]);
const FLAT = piecewise([["2006-01-02", 100], ["2010-06-30", 100]]);

const base = { equityYen: 2_000_000, mode: "actual" as const, errors: {}, pending: false };

test("2008年型: 既知の系列で pct・山・谷・円が一致し、窓の外（2006年）の山を使わない", () => {
  const c = computeCrisis2008({ ...base, weights: { "A.T": 1 }, longPrices: { "A.T": A } });
  assert.equal(c.status, "ok");
  assert.ok(Math.abs(c.pct! - 50) < 1e-9, `pct=${c.pct}`);
  assert.equal(c.peak, "2007-06-01");
  assert.equal(c.trough, "2009-03-10");
  assert.ok(Math.abs(c.yen! - 1_000_000) < 1e-3);
  assert.equal(c.windowStart, CRISIS_WINDOW_START);
  assert.equal(c.windowEnd, CRISIS_WINDOW_END);
  assert.equal(c.commonStart, "2007-01-01");
  assert.deepEqual(c.missing, []);
});

test("2008年型: 山が窓の始まりの日なら、その日を山として返す", () => {
  const B = piecewise([["2006-01-02", 300], ["2007-01-01", 100], ["2008-06-02", 60], ["2010-06-30", 80]]);
  const c = computeCrisis2008({ ...base, weights: { "B.T": 1 }, longPrices: { "B.T": B } });
  assert.equal(c.status, "ok");
  assert.equal(c.peak, "2007-01-01");
  assert.equal(c.trough, "2008-06-02");
  assert.ok(Math.abs(c.pct! - 40) < 1e-9);
});

test("2008年型: 2銘柄の構成比が効いている（日次の単純リターンを現在の構成比で合成）", () => {
  const run = (wA: number) =>
    computeCrisis2008({ ...base, weights: { "A.T": wA, "F.T": 1 - wA }, longPrices: { "A.T": A, "F.T": FLAT } });
  // 期待値を独立に計算する: r_p = wA·(A_t/A_{t−1} − 1)（F は動かない）、W の山→谷。
  const expected = (wA: number) => {
    const win = A.filter((p) => p.time >= CRISIS_WINDOW_START && p.time <= CRISIS_WINDOW_END);
    let w = 1, peak = 1, worst = 0;
    for (let t = 1; t < win.length; t++) {
      w *= 1 + wA * (win[t].close / win[t - 1].close - 1);
      peak = Math.max(peak, w);
      worst = Math.min(worst, w / peak - 1);
    }
    return -worst * 100;
  };
  const c40 = run(0.4);
  const c80 = run(0.8);
  assert.equal(c40.status, "ok");
  assert.ok(Math.abs(c40.pct! - expected(0.4)) < 1e-9, `${c40.pct} vs ${expected(0.4)}`);
  assert.ok(Math.abs(c80.pct! - expected(0.8)) < 1e-9);
  assert.ok(c40.pct! < c80.pct! && c80.pct! < 50, "構成比が大きいほど深い。単独（50%）より浅い");
  assert.deepEqual(c40.tickers, ["A.T", "F.T"]);
});

test("2008年型: 1銘柄が2009年始まりなら unavailable で、その銘柄と開始日が missing に入る（代用しない）", () => {
  const late = FLAT.filter((p) => p.time >= "2009-01-05");
  const c = computeCrisis2008({ ...base, weights: { "A.T": 0.5, "N.T": 0.5 }, longPrices: { "A.T": A, "N.T": late } });
  assert.equal(c.status, "unavailable");
  assert.equal(c.pct, null);
  assert.equal(c.yen, null);
  assert.equal(c.peak, null);
  assert.equal(c.missing.length, 1);
  assert.equal(c.missing[0].ticker, "N.T");
  assert.equal(c.missing[0].start, "2009-01-05");
  assert.match(c.missing[0].reason, /2009-01-05 から。2007年1月以前の価格がありません/);
});

test("2008年型: 2009年12月より前で終わる系列も unavailable", () => {
  const early = A.filter((p) => p.time <= "2009-06-30");
  const c = computeCrisis2008({ ...base, weights: { "A.T": 1 }, longPrices: { "A.T": early } });
  assert.equal(c.status, "unavailable");
  assert.match(c.missing[0].reason, /2009-06-30 まで/);
});

test("2008年型: 窓の途中が欠けた系列（2007-03 まで、次は 2012 年から）は ok・0% にせず unavailable", () => {
  const D2 = ["2006-01-02", ...weekdaysAfter(2000, "2006-01-02")].filter((d) => d <= "2013-06-28");
  const full = piecewise([["2006-01-02", 100], ["2013-06-28", 100]], D2);
  const gapped = full.filter((p) => p.time <= "2007-03-30" || p.time >= "2012-01-02");
  // A は 2008-09 に 60% 下落する。B の欠落を見逃すと、共通の数十日だけで「下落 0%」になる。
  const A2 = piecewise([["2006-01-02", 100], ["2008-09-01", 100], ["2008-09-30", 40], ["2013-06-28", 50]], D2);
  const c = computeCrisis2008({ ...base, weights: { "A.T": 0.5, "B.T": 0.5 }, longPrices: { "A.T": A2, "B.T": gapped } });
  assert.equal(c.status, "unavailable");
  assert.equal(c.pct, null);
  assert.deepEqual(c.missing.map((m) => m.ticker), ["B.T"]);
  assert.match(c.missing[0].reason, /窓の中の価格が 2007-03-30 までしかありません/);
});

test("2008年型: 個々は窓を覆っていても、共通の日付の重なりが足りなければ unavailable", () => {
  // P は 2007-01〜2008-06 と 2009-12 だけ、Q は 2007-01 と 2008-07〜2009-12。共通は 2007-01 の数日と 2009-12 だけ。
  const P = FLAT.filter((p) => (p.time >= "2007-01-01" && p.time <= "2008-06-30") || p.time >= "2009-12-01");
  const Q = FLAT.filter((p) => (p.time >= "2006-12-01" && p.time <= "2007-01-10") || (p.time >= "2008-07-01"));
  const c = computeCrisis2008({ ...base, weights: { "P.T": 0.5, "Q.T": 0.5 }, longPrices: { "P.T": [...FLAT.filter((p) => p.time < "2007-01-01"), ...P], "Q.T": Q } });
  assert.equal(c.status, "unavailable");
  assert.equal(c.missing.length, 2);
  assert.match(c.missing[0].reason, /共通の営業日が \d+ 日しかありません（600 日以上が必要/);
});

test("2008年型: 窓の中の日数が閾値未満（途中に長い欠落）なら unavailable で日数を出す", () => {
  // 2007-06〜2008-06 の約1年が欠けた1銘柄。両端は足りている。
  const holed = A.filter((p) => p.time < "2007-06-01" || p.time > "2008-06-30");
  const c = computeCrisis2008({ ...base, weights: { "A.T": 1 }, longPrices: { "A.T": holed } });
  assert.equal(c.status, "unavailable");
  const n = holed.filter((p) => p.time >= CRISIS_WINDOW_START && p.time <= CRISIS_WINDOW_END).length;
  assert.ok(n < CRISIS_MIN_COMMON_DAYS);
  assert.match(c.missing[0].reason, new RegExp(`共通の営業日が ${n} 日しかありません`));
  // 境界: ちょうど閾値なら通る（窓の先頭から間引いて CRISIS_MIN_COMMON_DAYS 行にする）。
  const win = A.filter((p) => p.time >= CRISIS_WINDOW_START && p.time <= CRISIS_WINDOW_END);
  const drop = new Set(win.slice(30, 30 + (win.length - CRISIS_MIN_COMMON_DAYS)).map((p) => p.time));
  const atMin = A.filter((p) => !drop.has(p.time));
  assert.equal(computeCrisis2008({ ...base, weights: { "A.T": 1 }, longPrices: { "A.T": atMin } }).status, "ok");
});

test("2008年型: 取得エラーの銘柄があれば unavailable で、理由が missing に入る", () => {
  const c = computeCrisis2008({ ...base, weights: { "A.T": 0.5, "X": 0.5 }, longPrices: { "A.T": A }, errors: { X: "投信の長期データは未対応です" } });
  assert.equal(c.status, "unavailable");
  assert.deepEqual(c.missing.map((m) => m.ticker), ["X"]);
  assert.match(c.missing[0].reason, /投信の長期データは未対応です/);
});

test("2008年型: 取得中は pending で数字を出さない", () => {
  const c = computeCrisis2008({ ...base, weights: { "A.T": 1 }, longPrices: {}, pending: true });
  assert.equal(c.status, "pending");
  assert.equal(c.pct, null);
  assert.deepEqual(c.missing, []);
});

test("TodayRisk.weights: 評価額比（株数×直近終値）で、合計1", () => {
  const T = weekdaysEnding(80, "2026-06-08");
  const pa = series(T, 31), pb = series(T, 32);
  const brief = computeTodayBrief(makeInput({
    now: settledAfter("2026-06-08"),
    holdings: [held("A.T", 100), held("B.T", 300)],
    prices: { "A.T": pa, "B.T": pb },
    vix: series(T, 11), kre: series(T, 12),
  }));
  const r = brief.risk!;
  const mvA = 100 * pa.at(-1)!.close, mvB = 300 * pb.at(-1)!.close;
  assert.ok(Math.abs(r.weights["A.T"] - mvA / (mvA + mvB)) < 1e-12);
  assert.ok(Math.abs(r.weights["A.T"] + r.weights["B.T"] - 1) < 1e-12);
  assert.deepEqual(Object.keys(r.weights).sort(), [...r.tickers].sort());
});

test("2008年型: 長期の価格が空なら unavailable", () => {
  const c = computeCrisis2008({ ...base, weights: { "A.T": 1 }, longPrices: { "A.T": [] } });
  assert.equal(c.status, "unavailable");
  assert.equal(c.missing[0].reason, "長期の価格がありません");
});
