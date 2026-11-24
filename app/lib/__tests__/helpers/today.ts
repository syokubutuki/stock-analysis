// today-brief.test.ts 用の合成データ。外部データは使わない（乱数は種を固定）。
//
// 価格はすべて平日だけの日付列に載せる（東証の休場日表は無視。判断日の暦は derisk-cross 側のテストが縛る）。
// now は「最終日の 18:00（日本時間）」を既定にする。当日の足を含み、翌日以降の行は捨てられる時刻。

import type { PricePoint } from "../../types";
import { TODAY_BRIEF_VERSION, type TodayBaseline, type TodayBaselineState, type TodayHolding, type TodayInput } from "../../today-types";
import { makeNormal, mulberry32 } from "./rng";

/** end を最終日とする平日 n 日（昇順）。 */
export function weekdaysEnding(n: number, end: string): string[] {
  const out: string[] = [];
  const d = new Date(`${end}T00:00:00Z`);
  while (out.length < n) {
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() - 1);
  }
  return out.reverse();
}

/** start の翌平日から n 日。 */
export function weekdaysAfter(n: number, start: string): string[] {
  const out: string[] = [];
  const d = new Date(`${start}T00:00:00Z`);
  while (out.length < n) {
    d.setUTCDate(d.getUTCDate() + 1);
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

/** 対数リターン列から価格（始値＝前日終値）を作る。 */
export function pricesFromLogReturns(times: string[], logReturns: number[], start = 1000): PricePoint[] {
  let c = start;
  return times.map((time, i) => {
    const open = c;
    c = c * Math.exp(i === 0 ? 0 : logReturns[i]);
    return { time, open, high: Math.max(open, c), low: Math.min(open, c), close: c, volume: 1000 };
  });
}

export interface SeriesOpts {
  vol?: number;
  drift?: number;
  /** 末尾 crashLen 日を r = crashDrift + crashVol·N にする（固有2灯を点けるため）。 */
  crashLen?: number;
  crashDrift?: number;
  crashVol?: number;
}

export function series(times: string[], seed: number, opts: SeriesOpts = {}): PricePoint[] {
  const normal = makeNormal(mulberry32(seed));
  const vol = opts.vol ?? 0.012;
  const drift = opts.drift ?? 0.0002;
  const n = times.length;
  const r = times.map((_, i) => {
    if (opts.crashLen && i >= n - opts.crashLen) return (opts.crashDrift ?? -0.04) + (opts.crashVol ?? 0.06) * normal();
    return drift + vol * normal();
  });
  return pricesFromLogReturns(times, r);
}

/** 共通因子モデル ℓ_i = σ(√ρ f + √(1−ρ) e_i)。等相関 ρ の N 銘柄。 */
export function factorSeries(times: string[], N: number, rho: number, seed: number, vol = 0.012): PricePoint[][] {
  const normal = makeNormal(mulberry32(seed));
  const f = times.map(() => normal());
  return Array.from({ length: N }, () => {
    const r = times.map((_, t) => vol * (Math.sqrt(rho) * f[t] + Math.sqrt(1 - rho) * normal()));
    return pricesFromLogReturns(times, r);
  });
}

/** 最終日の 18:00 JST（= 09:00Z）。 */
export function eveningOf(date: string): Date {
  return new Date(`${date}T09:00:00.000Z`);
}

/** 保有銘柄。通貨の既定は "JPY"（外貨建て・通貨不明の場面だけ明示する）。 */
export function held(ticker: string, shares: number | null = null, account: TodayHolding["account"] = null, currency: string | null = "JPY"): TodayHolding {
  return { ticker, name: ticker, kind: "held", shares, account, currency };
}

export function target(ticker: string): TodayHolding {
  return { ticker, name: ticker, kind: "target", shares: null, account: null, currency: "JPY" };
}

export function makeInput(over: Partial<TodayInput> & Pick<TodayInput, "now" | "holdings" | "prices" | "vix" | "kre">): TodayInput {
  return {
    cashYen: null,
    fetchErrors: {},
    benchmarkError: null,
    baseline: null,
    records: [],
    recordsError: null,
    stocks: {},
    ...over,
  };
}

export function asBaseline(state: TodayBaselineState, ackAt = "2026-01-01T00:00:00.000Z", briefVersion = TODAY_BRIEF_VERSION): TodayBaseline {
  return { version: 1, briefVersion, ackAt, ...structuredClone(state) };
}

/**
 * date の足が東証でも米国でも確定した後の時刻: 翌日の 07:00（日本時間）= date の 22:00Z。
 * ニューヨークでは date の 18:00（夏時間）／17:00（冬時間）で、どちらも 16:15 を過ぎている。
 */
export function settledAfter(date: string): Date {
  return new Date(`${date}T22:00:00.000Z`);
}

/** 東京の時刻 hh:mm（日本時間）の Date。 */
export function tokyoAt(date: string, hhmm: string): Date {
  return new Date(`${date}T${hhmm}:00.000+09:00`);
}

/** 系列の末尾に、after より後の日付の行を足す（as-of の不変性テスト用）。値は大きく崩して、使われたら必ず結果が変わるようにする。 */
export function withFutureRows(prices: PricePoint[], after: string, n = 5, factor = 0.5): PricePoint[] {
  const last = prices[prices.length - 1];
  return [...prices, ...weekdaysAfter(n, after).map((time) => ({ ...last, time, open: last.close * factor, close: last.close * factor, low: last.close * factor }))];
}
