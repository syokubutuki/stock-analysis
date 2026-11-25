// /today の「2008年型」（設計書 §6・§12 T5）。純関数。判定（computeTodayBrief）には入れない。
//
// 定義は「この10年の最大の下落」と同じ: 現在の構成比 w を固定し、日次の単純リターンで合成した
//   r_{p,t} = Σ_i w_i · (exp(ℓ_{i,t}) − 1) ,  W_t = Π_{s≤t}(1 + r_{p,s}) ,  最大の下落 = −min_t (W_t / max_{s≤t} W_s − 1)
// を、2007-01-01〜2009-12-31 の窓の中だけで計算する。整列・合成・最大の下落は today-brief.ts の関数をそのまま使い、
// 書き直さない（定義が「この10年の最大の下落」とずれないように）。
//
// 守ること:
//   ・全銘柄の長期系列が窓を覆うときだけ計算する。履歴のある銘柄だけで代用しない。10年の値で代用しない。
//   ・窓の外の価格は整列の前に捨てる。W は窓の中の最初の共通日で 1 になり、山も窓の中だけで探す
//     （2006年の山からの下落を 2008年型に混ぜない）。

import { alignForRisk, commonDateBefore, maxDrawdown, portfolioSimpleReturns } from "./today-brief";
import type { TodayCrisis } from "./today-types";
import type { PricePoint } from "./types";

/** 窓（固定）。 */
export const CRISIS_WINDOW_START = "2007-01-01";
export const CRISIS_WINDOW_END = "2009-12-31";
/** 系列がこの日以前から始まっていること（窓の始まりの1か月以内に最初の行がある）。 */
export const CRISIS_REQUIRED_FIRST = "2007-01-31";
/** 系列がこの日以降まであること（窓の終わりの1か月以内に行がある）。 */
export const CRISIS_REQUIRED_LAST = "2009-12-01";
/**
 * 窓の中の共通の営業日（共通日付の数）の下限。窓の3年は東証でおよそ 730 営業日
 * （実測: 8306.T・8316.T とも窓の中 732 行）。600 はその約82%で、休場日の違う市場の銘柄を混ぜたときの
 * 目減り（年に十数日）は通し、合わせて約130営業日（半年強）を超える欠落がある系列は弾く。成績を見て決めた値ではない。
 */
export const CRISIS_MIN_COMMON_DAYS = 600;

export interface CrisisInput {
  /** 円建ての保有の構成比（合計1）。TodayRisk.weights をそのまま受ける。 */
  weights: Record<string, number>;
  /** 株式評価額（円）。TodayRisk.equityYen。 */
  equityYen: number;
  mode: "actual" | "virtual";
  /** ticker → 長期の日足（/api/stock?range=long）。 */
  longPrices: Record<string, PricePoint[]>;
  /** 取得できなかった銘柄 → 理由。 */
  errors: Record<string, string>;
  /** まだ取得中。 */
  pending: boolean;
}

export function computeCrisis2008(input: CrisisInput): TodayCrisis {
  const tickers = Object.keys(input.weights).filter((t) => input.weights[t] > 0);
  const base: TodayCrisis = {
    status: "unavailable",
    pct: null,
    yen: null,
    peak: null,
    trough: null,
    windowStart: CRISIS_WINDOW_START,
    windowEnd: CRISIS_WINDOW_END,
    commonStart: null,
    days: null,
    tickers,
    missing: [],
  };
  if (input.pending) return { ...base, status: "pending" };
  if (tickers.length === 0) return { ...base, missing: [] };

  const missing: TodayCrisis["missing"] = [];
  const series: { ticker: string; prices: PricePoint[] }[] = [];
  for (const t of tickers) {
    const err = input.errors[t];
    if (err) {
      missing.push({ ticker: t, reason: `長期の価格を取得できませんでした（${err}）` });
      continue;
    }
    const p = (input.longPrices[t] ?? []).filter((x) => x.close > 0).sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
    if (p.length === 0) {
      missing.push({ ticker: t, reason: "長期の価格がありません" });
      continue;
    }
    const first = p[0].time;
    if (first > CRISIS_REQUIRED_FIRST) {
      missing.push({ ticker: t, reason: `${first} から。2007年1月以前の価格がありません`, start: first });
      continue;
    }
    // 窓の外を捨ててから判定・整列する。全系列の first/last で判定すると、窓の途中が欠けた系列
    // （例: 2007-03 まで行があり、次は 2012 年から）でも通ってしまう（今の保有は今日まで行があるので last は必ず通る）。
    // 山も窓の中だけで探す（2006年の山を使わない）。
    const inWin = p.filter((x) => x.time >= CRISIS_WINDOW_START && x.time <= CRISIS_WINDOW_END);
    if (inWin.length === 0) {
      missing.push({ ticker: t, reason: `窓（${CRISIS_WINDOW_START}〜${CRISIS_WINDOW_END}）の中に価格がありません`, start: first });
      continue;
    }
    const wFirst = inWin[0].time;
    const wLast = inWin[inWin.length - 1].time;
    if (wFirst > CRISIS_REQUIRED_FIRST) {
      missing.push({ ticker: t, reason: `窓の中の価格が ${wFirst} からしかありません（2007年1月の価格がありません）`, start: first });
      continue;
    }
    if (wLast < CRISIS_REQUIRED_LAST) {
      missing.push({ ticker: t, reason: `窓の中の価格が ${wLast} までしかありません（2009年12月の価格がありません）`, start: first });
      continue;
    }
    series.push({ ticker: t, prices: inWin });
  }
  if (missing.length > 0) return { ...base, missing };

  // 共通日付（全銘柄に正の終値がある日）でも同じ判定をする。個々は窓を覆っていても、重なりが足りないことがある。
  const sets = series.map((s) => new Set(s.prices.map((x) => x.time)));
  const common = [...sets[0]].filter((d) => sets.every((s) => s.has(d))).sort();
  const commonFail = (reason: string) => ({ ...base, missing: tickers.map((t) => ({ ticker: t, reason })) });
  if (common.length === 0) return commonFail("保有銘柄に共通の日付が窓の中にありません");
  if (common[0] > CRISIS_REQUIRED_FIRST) return commonFail(`保有銘柄に共通の日付が ${common[0]} からしかありません（2007年1月の共通の価格がありません）`);
  if (common[common.length - 1] < CRISIS_REQUIRED_LAST) return commonFail(`保有銘柄に共通の日付が ${common[common.length - 1]} までしかありません（2009年12月の共通の価格がありません）`);
  if (common.length < CRISIS_MIN_COMMON_DAYS) {
    return commonFail(`窓の中の共通の営業日が ${common.length} 日しかありません（${CRISIS_MIN_COMMON_DAYS} 日以上が必要。途中に長い欠落があります）`);
  }

  const aligned = alignForRisk(series);
  if (aligned.tickers.length !== tickers.length) {
    return { ...base, missing: tickers.map((t) => ({ ticker: t, reason: "窓の中で保有銘柄の価格を共通の日付で整列できません" })) };
  }
  const total = aligned.tickers.reduce((a, t) => a + input.weights[t], 0);
  const w = aligned.tickers.map((t) => input.weights[t] / total);
  const rp = portfolioSimpleReturns(aligned, w);
  const dd = maxDrawdown(rp);
  // W = 1 の日（最初のリターンの前日の共通日）。山がこの日のとき peakIndex は −1。
  const startDate = commonDateBefore(series.map((s) => s.prices), aligned.dates[0]);
  const dateAt = (i: number | null): string | null => (i === null ? null : i < 0 ? startDate : aligned.dates[i]);
  return {
    ...base,
    status: "ok",
    pct: dd.pct,
    yen: (input.equityYen * dd.pct) / 100,
    peak: dateAt(dd.peakIndex),
    trough: dateAt(dd.troughIndex),
    commonStart: startDate ?? aligned.dates[0],
    days: aligned.dates.length,
  };
}
