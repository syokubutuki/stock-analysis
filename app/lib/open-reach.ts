/**
 * 寄り値（当日の始値）を基準にした「到達割合」の計算。
 *
 * 各営業日について、寄りから上にどこまで伸びたか u = H/O − 1 と、
 * 下にどこまで伸びたか m = 1 − L/O（= −d、d = L/O − 1）を求め、
 * 値幅 x ごとに「u ≥ x になった日の割合」「m ≥ x になった日の割合」を数える。
 *
 * - u と m そのものは `computeMFEMAE`（mfe / mae）を使い回す。ここで足すのは
 *   値幅ごとの到達割合（生存関数）・二項の信頼区間・ボラ単位への換算だけ。
 * - 純粋関数。React・DOM・fetch を持ち込まない。
 */
import type { PricePoint } from "./types";
import { computeMFEMAE } from "./mfe-mae";

/** 到達割合を測る単位。pct=値幅そのもの、sigma=直前20日の日次σ、atr=直前20日のATR/終値 */
export type ReachUnit = "pct" | "sigma" | "atr";

export const VOL_WINDOW = 20;

export interface ReachDay {
  time: string;
  /** u = H/O − 1（≥ 0） */
  up: number;
  /** m = 1 − L/O = −d（≥ 0） */
  down: number;
  /** 寄り→引けの変化 C/O − 1 */
  close: number;
  /** 前日までの20日の日次σ（対数リターンの標準偏差）。当日を含めない。履歴不足なら null */
  sigma: number | null;
  /** 前日までの20日の ATR を前日終値で割ったもの。当日を含めない。履歴不足なら null */
  atr: number | null;
}

export interface ReachExclusions {
  /** 入力の本数 */
  total: number;
  /** 始値・高値・安値・終値のいずれかが 0 以下または数値でない */
  invalid: number;
  /** O=H=L=C（出来高0の幻の行・終値だけの系列など） */
  flat: number;
  /** H < max(O,C) または L > min(O,C)（四本値の整合が取れない） */
  inconsistent: number;
}

export interface ReachDaysResult {
  days: ReachDay[];
  excluded: ReachExclusions;
}

/**
 * 集計に使える日だけを取り出し、u・m・寄り→引け・ボラの尺度を付ける。
 * ボラの尺度は「除外後に残った日」の並びで計算する（除外日は値が当てにならないため）。
 */
export function buildReachDays(prices: PricePoint[]): ReachDaysResult {
  const excluded: ReachExclusions = { total: prices.length, invalid: 0, flat: 0, inconsistent: 0 };
  const clean: PricePoint[] = [];
  for (const p of prices) {
    const { open: o, high: h, low: l, close: c } = p;
    if (![o, h, l, c].every((v) => Number.isFinite(v) && v > 0)) { excluded.invalid++; continue; }
    if (o === h && h === l && l === c) { excluded.flat++; continue; }
    // 1e-9 の相対許容は配信元の丸め（小数点以下の誤差）を不整合扱いしないため
    const tol = 1e-9 * o;
    if (h + tol < Math.max(o, c) || l - tol > Math.min(o, c)) { excluded.inconsistent++; continue; }
    clean.push(p);
  }

  const mm = computeMFEMAE(clean); // clean は open > 0 なので 1:1 に対応する
  const days: ReachDay[] = [];
  for (let i = 0; i < clean.length; i++) {
    days.push({
      time: mm[i].time,
      up: Math.max(0, mm[i].mfe),
      down: Math.max(0, mm[i].mae),
      close: mm[i].realized,
      sigma: trailingSigma(clean, i),
      atr: trailingAtr(clean, i),
    });
  }
  return { days, excluded };
}

/** 日 i の直前 VOL_WINDOW 日（i−20 … i−1）の対数リターンの標準偏差。日 i 自身は含めない */
function trailingSigma(p: PricePoint[], i: number): number | null {
  if (i < VOL_WINDOW + 1) return null;
  let s = 0, s2 = 0;
  for (let k = i - VOL_WINDOW; k < i; k++) {
    const r = Math.log(p[k].close / p[k - 1].close);
    s += r; s2 += r * r;
  }
  const n = VOL_WINDOW;
  const v = (s2 - (s * s) / n) / (n - 1);
  return v > 0 ? Math.sqrt(v) : null;
}

/** 日 i の直前 VOL_WINDOW 日の平均 True Range を、日 i−1 の終値で割る。日 i 自身は含めない */
function trailingAtr(p: PricePoint[], i: number): number | null {
  if (i < VOL_WINDOW + 1) return null;
  let s = 0;
  for (let k = i - VOL_WINDOW; k < i; k++) {
    const pc = p[k - 1].close;
    s += Math.max(p[k].high - p[k].low, Math.abs(p[k].high - pc), Math.abs(p[k].low - pc));
  }
  const atr = s / VOL_WINDOW / p[i - 1].close;
  return atr > 0 ? atr : null;
}

/** 単位を当てはめた u・m・寄り→引け。σ/ATR 単位で履歴不足の日は null */
export function scaleDay(d: ReachDay, unit: ReachUnit): { up: number; down: number; close: number } | null {
  const s = unit === "pct" ? 1 : unit === "sigma" ? d.sigma : d.atr;
  if (s == null || !(s > 0)) return null;
  return { up: d.up / s, down: d.down / s, close: d.close / s };
}

export interface Proportion {
  k: number;
  n: number;
  p: number;
  lo: number;
  hi: number;
}

/** 二項比率の Wilson スコア区間（z=1.96 で95%） */
export function wilson(k: number, n: number, z = 1.959964): Proportion {
  if (n <= 0) return { k, n, p: NaN, lo: NaN, hi: NaN };
  const p = k / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return { k, n, p, lo: Math.max(0, center - half), hi: Math.min(1, center + half) };
}

export interface ReachPoint {
  /** 値幅（pct 単位なら小数 0.01=1%、σ/ATR 単位なら倍数） */
  x: number;
  /** P(u ≥ x)：寄りから +x に届いた日の割合 */
  up: Proportion;
  /** P(m ≥ x)：寄りから −x まで下げた日の割合 */
  down: Proportion;
  /** P(u ≥ x かつ m ≥ x)：上下どちらにも届いた日の割合（順序は日足では不明） */
  both: Proportion;
  /** P(u ≥ x または m ≥ x)：どちらか一方以上に届いた日の割合 */
  either: Proportion;
}

export interface ReachCurve {
  n: number;
  points: ReachPoint[];
  from: string | null;
  to: string | null;
}

/** 単位ごとの既定の値幅グリッド */
export function reachGrid(unit: ReachUnit): number[] {
  const [max, step] = unit === "pct" ? [0.05, 0.001] : [3, 0.05];
  const n = Math.round(max / step);
  return Array.from({ length: n + 1 }, (_, i) => +(i * step).toFixed(6));
}

/** 表に出す主要な値幅 */
export function keyLevels(unit: ReachUnit): number[] {
  return unit === "pct" ? [0.005, 0.01, 0.02, 0.03] : [0.25, 0.5, 1, 1.5];
}

/**
 * 値幅 x ごとの到達割合。days は単位換算済みの u・m を渡す。
 * x の比較は ≥（ちょうど届いた日も「届いた」に数える。指値が約定しうる境界）。
 */
export function reachCurve(
  days: { time: string; up: number; down: number }[],
  grid: number[],
): ReachCurve {
  const n = days.length;
  const ups = days.map((d) => d.up).sort((a, b) => a - b);
  const downs = days.map((d) => d.down).sort((a, b) => a - b);
  // min(u,m) ≥ x ⟺ 両方届いた。max(u,m) ≥ x ⟺ どちらかに届いた
  const mins = days.map((d) => Math.min(d.up, d.down)).sort((a, b) => a - b);
  const maxs = days.map((d) => Math.max(d.up, d.down)).sort((a, b) => a - b);
  // 浮動小数の境界誤差（例: 1.01/1 − 1 = 0.010000000000000009）で1%ちょうどを取りこぼさない
  const eps = 1e-12;
  const atLeast = (sorted: number[], x: number) => n - lowerBound(sorted, x - eps);
  const points = grid.map((x) => ({
    x,
    up: wilson(atLeast(ups, x), n),
    down: wilson(atLeast(downs, x), n),
    both: wilson(atLeast(mins, x), n),
    either: wilson(atLeast(maxs, x), n),
  }));
  return { n, points, from: days[0]?.time ?? null, to: days[n - 1]?.time ?? null };
}

/** sorted の中で値が v 以上になる最初の添字 */
function lowerBound(sorted: number[], v: number): number {
  let lo = 0, hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < v) lo = mid + 1; else hi = mid;
  }
  return lo;
}

export interface ProportionDiff {
  diff: number;
  z: number;
  p: number;
}

/**
 * 2群の比率の差の z 検定（プールした分散）。2群が別の日から成ることが前提。
 * 日々の値幅はボラの持続で自己相関するため、実効標本数は n より小さく、p は甘めに出る。
 */
export function twoProportionTest(a: Proportion, b: Proportion): ProportionDiff | null {
  if (a.n <= 0 || b.n <= 0) return null;
  const pool = (a.k + b.k) / (a.n + b.n);
  const se = Math.sqrt(pool * (1 - pool) * (1 / a.n + 1 / b.n));
  const diff = a.p - b.p;
  if (!(se > 0)) return { diff, z: 0, p: 1 };
  const z = diff / se;
  return { diff, z, p: 2 * (1 - normalCdf(Math.abs(z))) };
}

function normalCdf(x: number): number {
  // Abramowitz-Stegun 7.1.26（誤差 < 1.5e-7）
  const a = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * a);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a); // = erf(a)
  return x >= 0 ? 0.5 * (1 + y) : 0.5 * (1 - y);
}
