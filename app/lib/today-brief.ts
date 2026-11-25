// /today（「今日、何かを変える必要があるか」に答える1画面）の計算層。
//
// 設計書: docs/today-screen-design.md（§3.2 入力の状態・§4.2 判定・§5 判定に使う状態・§6 円建てリスク・
// §8 計算層・§9 基準と確認・§10 テスト）。型の契約は today-types.ts。
//
// 方針:
//   ・退避規則（buildDeriskCross）・相関（correlationMatrix / stressCorrelation）・日次リスク（portfolioRisk /
//     stressRiskFromCorr）・実効銘柄数（effectiveNFromWeights / hiddenLeverage）・見直し条件
//     （inspectDecisionRecord）は既存関数を呼ぶだけ。同じ計算を書き直すと、/portfolio と数字がずれる。
//   ・新しく書くのは §5.2 ボラ段階・§5.3 相関段階・§6 の悪い月と最大の下落・差分と判定・保有理由のまとめ。
//   ・純粋関数。時刻は input.now だけ。Date.now()・引数なしの new Date()・localStorage・fetch に触らない。
//     as-of で過去の任意の日を再現できるようにするため（§8.3）。
//   ・判定に入れるのは保有（kind: "held"）だけ。狙い銘柄は退避規則の状態を見せるだけ（§3.2）。

import { buildDeriskCross, type DeriskCrossItem, type DeriskCrossResult } from "./derisk-cross";
import type { LightKey } from "./derisk-rule";
import { alignReturns, correlationMatrix, portfolioRisk, stressRiskFromCorr, type AlignedReturns } from "./portfolio-risk";
import { stressCorrelation } from "./dcc";
import { effectiveNFromWeights, hiddenLeverage as hiddenLeverageOf } from "./growth-drag";
import { inspectDecisionRecord, type DecisionRecord } from "./decision-records";
import { isFundCode } from "./instrument-resolver";
import type { PricePoint, StockData } from "./types";
import {
  TODAY_BRIEF_VERSION,
  type ReviewTriggeredStatus,
  type Stage,
  type TodayBaselineState,
  type TodayBrief,
  type TodayChange,
  type TodayHolding,
  type TodayInput,
  type TodayPartial,
  type TodayPriceFetch,
  type TodayPriceRole,
  type TodayRisk,
  type TodayRiskItem,
  type TodayRiskUnavailable,
  type TodayThesisRow,
} from "./today-types";

// ───────────────────────── 閾値（§5.2・§6。成績を見て調整した値ではない） ─────────────────────────

/** ボラ段階の実現ボラの窓（営業日）。 */
export const VOL_WINDOW = 20;
/** 相関段階の相関の窓（営業日）。 */
export const CORR_WINDOW = 60;
/** これ以上のパーセント点で「高」。 */
export const STAGE_HIGH_QUANTILE = 0.75;
/** これ以上のパーセント点で「極端」。 */
export const STAGE_EXTREME_QUANTILE = 0.95;
/** 段階が下がるには、境界を下回る日がこの営業日数だけ続く必要がある（上がるときは即日）。 */
export const STAGE_DOWN_DAYS = 5;
/** 段階を出すのに要る共通期間（日次リターンの本数・約2年）。 */
export const MIN_HISTORY_DAYS = 504;
/** 悪い月の窓（営業日）。 */
export const MONTH_DAYS = 21;
/** 悪い日・悪い月の「下位5%」。 */
export const TAIL_FRACTION = 0.05;
/** 保有はあるが株数が1つも無いときの仮想の株式評価額（円）。 */
export const VIRTUAL_EQUITY_YEN = 1_000_000;

/** 米国終値が未確定のときの文言（roadmap S2 の受け入れ条件）。 */
export const US_STALE_REASON = "米国の終値が未確定です。6〜7時（日本時間）以降に更新されます";

/** alignReturns に渡す窓。全期間を使うので実質無限にする（既定の窓で切ると最大の下落が短くなる）。 */
const FULL_WINDOW = Number.MAX_SAFE_INTEGER;

/** nullReasons を埋めるときの全項目。 */
const RISK_ITEMS: readonly TodayRiskItem[] = ["badDay", "badMonth", "maxDrawdown", "normalBadDay", "stressBadDay", "hiddenLeverage", "hiddenLeverageStress", "topContributors"];

const STAGE_RANK: Record<Stage, number> = { normal: 0, high: 1, extreme: 2 };
const STAGE_BY_RANK: Stage[] = ["normal", "high", "extreme"];

// ───────────────────────── 入力の前処理: 確定した足だけを使う ─────────────────────────
//
// 配信元は取引時間中の当日足を返す。これを確定足として使うと、場中の値で退避規則・段階・損失が出てしまう。
// そこで now から見て確定していない行を、計算の前に捨てる。時刻は Intl の timeZone で取り、夏時間を自前で計算しない。
// 先の日付の行も同じ規則で落ちるので、as-of で過去の日を再現できる（後から来た行に結果が依存しない）。

/** 東証の当日足を確定とみなす東京の時刻（大引け 15:30 の後、配信の遅れを見込む）。 */
export const TSE_SETTLED_AT = "15:40";
/** 米国（米国株・^VIX・KRE）の当日足を確定とみなすニューヨークの時刻（16:00 の引けの後、配信の遅れを見込む）。 */
export const NY_SETTLED_AT = "16:15";

/**
 * 米国の休場とみなすまでの猶予（分）。来るはずの米国の日 d* の引け（NY_SETTLED_AT）からこれだけ過ぎても
 * ^VIX・KRE のどちらにも d* の行が無ければ、休場とみなす（配信の遅れなら通常この間に届く）。
 */
export const US_CLOSED_GRACE_MINUTES = 90;
/** 休場とみなしてよい米国の連続した平日の数の上限。これを超える欠けは休場ではなく、配信・取得の停止とみなす。 */
export const US_CLOSED_MAX_DAYS = 2;

/** 足の確定の規則の種類。tse＝東証、fund＝投信（基準価額は出た時点で確定）、ny＝それ以外（米国の暦と時刻）。 */
export type PriceClock = "tse" | "fund" | "ny";

export function priceClock(ticker: string): PriceClock {
  const t = ticker.trim().toUpperCase();
  if (t.endsWith(".T")) return "tse";
  if (isFundCode(t)) return "fund";
  return "ny";
}

/** now をその地域の日付（YYYY-MM-DD）と時刻（HH:MM、24時間制）にする。 */
export function zonedNow(now: Date, timeZone: "Asia/Tokyo" | "America/New_York"): { date: string; time: string } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)!.value;
  return { date: `${get("year")}-${get("month")}-${get("day")}`, time: `${get("hour")}:${get("minute")}` };
}

/**
 * now の時点で確定している行だけを返す（時刻順）。
 *   tse : 東京の日付が d より後、または d と同じで東京の時刻が 15:40 以降
 *   fund: 東京の日付が d 以後（基準価額は出た時点で確定。日付の先送りだけ捨てる）
 *   ny  : ニューヨークの日付が d より後、または d と同じでニューヨークの時刻が 16:15 以降
 */
export function settledRows(prices: readonly PricePoint[] | undefined, clock: PriceClock, now: Date, fetchedAt?: number | null): PricePoint[] {
  if (!prices) return [];
  const settledAt = clock === "tse" ? TSE_SETTLED_AT : clock === "ny" ? NY_SETTLED_AT : null;
  const okAt = (at: Date) => {
    const tz = clock === "ny" ? zonedNow(at, "America/New_York") : zonedNow(at, "Asia/Tokyo");
    return (d: string) => d < tz.date || (d === tz.date && (settledAt === null || tz.time >= settledAt));
  };
  const okNow = okAt(now);
  // 取得時刻が分かれば、その時刻でも確定していた行だけ（＝確定時刻より後に取得された行）。
  // 配信元は取引時間中の当日足を返すので、時計の上で確定していても、場中に取った値は終値ではない。
  const okFetched = typeof fetchedAt === "number" && Number.isFinite(fetchedAt) ? okAt(new Date(fetchedAt)) : null;
  return sortByTime(prices.filter((p) => okNow(p.time) && (okFetched === null || okFetched(p.time))));
}

/** 取り直しの対象を表す鍵（`role:series`）。 */
export const refetchKey = (r: { series: string; role: TodayPriceRole }) => `${r.role}:${r.series}`;

/**
 * 端末が `/api/stock?fresh=1` で取り直す系列（§8.4）。確定前に取得された行があった系列と、取得時刻の分からない系列のうち、
 * 判定に使うもの（保有・参照系列・記録のある銘柄）だけ。狙い銘柄は判定に入らないので取り直さない（配信元への負荷）。
 * attempted（この読み込みで既に取り直した鍵）は除く。取り直しても確定前なら、理由を出したまま止まる（無限に繰り返さない）。
 */
export function refetchTargets(priceFetch: TodayPriceFetch | undefined, attempted: ReadonlySet<string>): { series: string; role: TodayPriceRole }[] {
  if (!priceFetch) return [];
  const out = new Map<string, { series: string; role: TodayPriceRole }>();
  for (const r of [...priceFetch.preSettle, ...priceFetch.unknown]) {
    if (r.role === "target") continue;
    const k = refetchKey(r);
    if (!attempted.has(k) && !out.has(k)) out.set(k, { series: r.series, role: r.role });
  }
  return [...out.values()];
}

/** 確定前に取得された行の文言（§8.4）。US_STALE_REASON（6〜7時以降に更新）とは別の事実なので混ぜない。 */
export function preSettleReason(row: { series: string; date: string; fetchedAt: number }): string {
  const t = zonedNow(new Date(row.fetchedAt), "Asia/Tokyo");
  return `${row.series} の価格は確定前に取得されたものです（${row.date} の行を日本時間 ${t.date.slice(5)} ${t.time} に取得。取引時間中の値なので判定に使っていません）。再読み込みで取り直してください`;
}

/** その規則での「今日」（鮮度の比較に使う）。東証・投信は東京、それ以外はニューヨーク。 */
function clockToday(clock: PriceClock, now: Date): string {
  return zonedNow(now, clock === "ny" ? "America/New_York" : "Asia/Tokyo").date;
}

function sortByTime(p: PricePoint[]): PricePoint[] {
  return [...p].sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
}

/**
 * 保有銘柄の ticker・株数・口座区分を正規化した文字列（§9.2 holdingsKey）。
 * 並び順や狙い銘柄の増減で「持ち高が変わった」と出さないため、保有だけを ticker 順に並べる。
 */
export function holdingsKey(holdings: readonly TodayHolding[]): string {
  return holdings
    .filter((h) => h.kind === "held")
    .map((h) => `${h.ticker.trim()}:${h.shares !== null && h.shares > 0 ? String(h.shares) : "-"}:${h.account ?? "-"}`)
    .sort()
    .join("|");
}

/**
 * 円建てとして円の数字に入れてよいか。
 *   currency === "JPY" → 円建て。それ以外の通貨 → 円建てでない。
 *   currency が null → 東証の銘柄（.T で終わる）か投信コードなら円建てとみなし、それ以外は確かめられないので除く。
 * 為替を持たないまま「株数×終値」を円の合計に足すと金額が黙って壊れるため、疑わしいものは除く側に倒す。
 * 退避規則の判定（保有か現金か・灯）は通貨と無関係なので、ここでは使わない。
 */
export function isYenDenominated(holding: Pick<TodayHolding, "ticker" | "currency">): boolean {
  if (holding.currency !== null) return holding.currency.trim().toUpperCase() === "JPY";
  const t = holding.ticker.trim().toUpperCase();
  return t.endsWith(".T") || isFundCode(t);
}

/** 時刻順に並べた最後の正の終値。無ければ null。 */
function lastClose(prices: readonly PricePoint[]): number | null {
  let best: PricePoint | null = null;
  for (const p of prices) if (p.close > 0 && (best === null || p.time > best.time)) best = p;
  return best ? best.close : null;
}

/**
 * 1銘柄でも alignReturns と同じ整列（正の終値だけ・共通日付・最低12日）を使うための入口。
 * alignReturns は2銘柄未満で空を返すので、同じ系列を影として1本足して整列し、影を捨てる。
 * 整列の規則を書き写すと、2銘柄以上のときと1銘柄のときで定義がずれるため、この形にしている。
 */
export function alignForRisk(series: { ticker: string; prices: PricePoint[] }[]): AlignedReturns {
  if (series.length !== 1) return alignReturns(series, FULL_WINDOW);
  const only = series[0];
  const a = alignReturns([only, { ticker: `${only.ticker}\u0000shadow`, prices: only.prices }], FULL_WINDOW);
  if (a.tickers.length === 0) return a;
  return { tickers: [a.tickers[0]], dates: a.dates, returns: [a.returns[0]], vols: [a.vols[0]] };
}

/**
 * 現在の構成比を過去のどの日にも当てた仮想の日次リターン r_{p,t} = Σ_i w_i · (exp(ℓ_{i,t}) − 1)（§5.2）。
 * alignReturns は対数リターン ℓ を返す。対数リターンは銘柄間で足せないので、単純リターンに直してから合成する。
 */
export function portfolioSimpleReturns(aligned: AlignedReturns, weights: readonly number[]): number[] {
  const T = aligned.dates.length;
  const out = new Array<number>(T).fill(0);
  for (let i = 0; i < aligned.returns.length; i++) {
    const w = weights[i] ?? 0;
    if (w === 0) continue;
    const r = aligned.returns[i];
    for (let t = 0; t < T; t++) out[t] += w * (Math.exp(r[t]) - 1);
  }
  return out;
}

// ───────────────────────── 段階（§5.2・§5.3） ─────────────────────────

/** 標本標準偏差（ddof=1）の移動窓。t < window−1 は null。 */
export function rollingStd(values: readonly number[], window: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  for (let t = window - 1; t < values.length; t++) {
    let m = 0;
    for (let s = t - window + 1; s <= t; s++) m += values[s];
    m /= window;
    let v = 0;
    for (let s = t - window + 1; s <= t; s++) v += (values[s] - m) ** 2;
    out[t] = Math.sqrt(v / (window - 1));
  }
  return out;
}

/**
 * 全組の相関の単純平均 ρ̄_t を、直近 window 日の対数リターンで出す（§5.3）。t < window−1 は null。
 * 相関そのものは correlationMatrix（/portfolio の相関行列と同じ pearson）に任せる。
 * 下落日で切り出さず、直近の水準そのものを使う（regime-conditioning-bias: 下落日で切ると機械的に低く出る）。
 */
export function rollingAverageCorrelation(aligned: AlignedReturns, window: number): (number | null)[] {
  const T = aligned.dates.length;
  const out: (number | null)[] = new Array(T).fill(null);
  if (aligned.tickers.length < 2) return out;
  for (let t = window - 1; t < T; t++) {
    const from = t - window + 1;
    out[t] = correlationMatrix({
      tickers: aligned.tickers,
      dates: aligned.dates.slice(from, t + 1),
      returns: aligned.returns.map((r) => r.slice(from, t + 1)),
      vols: aligned.vols,
    }).avgCorr;
  }
  return out;
}

/**
 * 拡張窓のパーセント点 q_t = #{s ≤ t : x_s ≤ x_t} / #{s ≤ t}（null は数えない）。
 * **その日までのデータだけ**で決める。全期間の分布で順位を付けると、後から来た危機が過去の段階を書き換える。
 */
export function expandingPercentile(values: readonly (number | null)[]): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  const seen: number[] = [];
  for (let t = 0; t < values.length; t++) {
    const x = values[t];
    if (x === null || !Number.isFinite(x)) continue;
    seen.push(x);
    let le = 0;
    for (const y of seen) if (y <= x) le++;
    out[t] = le / seen.length;
  }
  return out;
}

/** パーセント点 → その日だけで見た段階（ヒステリシス前）。 */
export function rawStage(q: number): Stage {
  if (q >= STAGE_EXTREME_QUANTILE) return "extreme";
  if (q >= STAGE_HIGH_QUANTILE) return "high";
  return "normal";
}

/**
 * 段階のヒステリシス。上がるときは即日。下がるときは、いまの段階の境界を下回る日が
 * downDays 営業日続いてから、その連続区間で最も高かった段階まで下げる。
 * 境界付近で毎日上下すると、確認するたびに「変わった」が出て差分を見る意味が消えるため。
 */
export function applyStageHysteresis(raw: readonly (Stage | null)[], downDays = STAGE_DOWN_DAYS): (Stage | null)[] {
  const out: (Stage | null)[] = new Array(raw.length).fill(null);
  let cur = -1;
  let below = 0;
  let belowMax = -1;
  for (let t = 0; t < raw.length; t++) {
    const st = raw[t];
    if (st === null) continue;
    const r = STAGE_RANK[st];
    if (cur < 0 || r > cur) {
      cur = r;
      below = 0;
      belowMax = -1;
    } else if (r < cur) {
      below++;
      belowMax = Math.max(belowMax, r);
      if (below >= downDays) {
        cur = belowMax;
        below = 0;
        belowMax = -1;
      }
    } else {
      below = 0;
      belowMax = -1;
    }
    out[t] = STAGE_BY_RANK[cur];
  }
  return out;
}

export interface StageSeries {
  /** 段階の元になる量（σ20 や ρ̄60）。窓が埋まらない日は null。 */
  metric: (number | null)[];
  /** 拡張窓のパーセント点（0〜1）。 */
  percentile: (number | null)[];
  raw: (Stage | null)[];
  stage: (Stage | null)[];
}

function stageSeriesFromMetric(metric: (number | null)[]): StageSeries {
  const percentile = expandingPercentile(metric);
  const raw = percentile.map((q) => (q === null ? null : rawStage(q)));
  return { metric, percentile, raw, stage: applyStageHysteresis(raw) };
}

/** §5.2 ボラ段階の系列。入力は r_{p,t}（単純リターン）。添字は入力と同じ。 */
export function volStageSeries(portfolioReturns: readonly number[]): StageSeries {
  return stageSeriesFromMetric(rollingStd(portfolioReturns, VOL_WINDOW));
}

/** §5.3 相関段階の系列。添字は aligned.dates と同じ。 */
export function corrStageSeries(aligned: AlignedReturns): StageSeries {
  return stageSeriesFromMetric(rollingAverageCorrelation(aligned, CORR_WINDOW));
}

// ───────────────────────── 円建てリスク（§6） ─────────────────────────

/**
 * 下位 p の平均。分位点は portfolioRisk と同じ線形補間（(n−1)·p）で取り、それ以下の値を平均する。
 * 悪い日（既存 cvar95Pct）と悪い月で「下位5%の平均」の定義を揃えるため。
 */
export function lowerTailMean(values: readonly number[], p = TAIL_FRACTION): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = p * (sorted.length - 1);
  const lo = Math.floor(idx), hi = Math.ceil(idx);
  const q = lo === hi ? sorted[lo] : sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
  let s = 0, n = 0;
  for (const v of sorted) {
    if (v > q) break;
    s += v;
    n++;
  }
  return n > 0 ? s / n : q;
}

export interface BadMonth {
  /** 21日累積リターンの下位5%の平均を、正の損失率（%）にしたもの。 */
  pct: number | null;
  /** 独立な月数 floor(T/21)。窓は重なっているので、窓の本数ではなくこちらを注記に出す。 */
  independentMonths: number;
  /** 下位5%に当たる月数 floor(T/21)·0.05（10年で約6か月分）。 */
  tailMonths: number;
}

/** 悪い月: R21_t = Π_{s=t−20}^{t}(1 + r_{p,s}) − 1 の下位5%の平均（§6）。複利で効くので単純リターンから積む。 */
export function badMonth(portfolioReturns: readonly number[]): BadMonth {
  const T = portfolioReturns.length;
  const independentMonths = Math.floor(T / MONTH_DAYS);
  const tailMonths = independentMonths * TAIL_FRACTION;
  if (T < MONTH_DAYS) return { pct: null, independentMonths, tailMonths };
  const windows: number[] = [];
  for (let t = MONTH_DAYS - 1; t < T; t++) {
    let g = 1;
    for (let s = t - MONTH_DAYS + 1; s <= t; s++) g *= 1 + portfolioReturns[s];
    windows.push(g - 1);
  }
  const m = lowerTailMean(windows);
  return { pct: m === null ? null : -m * 100, independentMonths, tailMonths };
}

export interface MaxDrawdown {
  /** 正の損失率（%）。下落が無ければ 0。 */
  pct: number;
  /** 山の添字。-1 は期間の始点（最初のリターンの前日の終値）。下落が無ければ null。 */
  peakIndex: number | null;
  troughIndex: number | null;
}

/** 最大の下落: W_t = Π_{s≤t}(1 + r_{p,s})、min_t (W_t / max_{s≤t} W_s − 1)。W は始点で 1（§6）。 */
export function maxDrawdown(portfolioReturns: readonly number[]): MaxDrawdown {
  let w = 1, peak = 1, peakIdx = -1;
  let worst = 0, worstPeak: number | null = null, worstTrough: number | null = null;
  for (let t = 0; t < portfolioReturns.length; t++) {
    w *= 1 + portfolioReturns[t];
    if (w > peak) { peak = w; peakIdx = t; }
    const dd = w / peak - 1;
    if (dd < worst) { worst = dd; worstPeak = peakIdx; worstTrough = t; }
  }
  // worst = 0 のとき −0 にしない（表示や等値比較で −0 が漏れるため）。
  return { pct: worst < 0 ? -worst * 100 : 0, peakIndex: worstPeak, troughIndex: worstTrough };
}

interface RiskCalc {
  risk: TodayRisk | null;
  /** risk が null のときの理由。 */
  unavailable: TodayRiskUnavailable | null;
  aligned: AlignedReturns | null;
  /** 仮想リターン（段階の計算に使う）。risk が出せなければ null。 */
  portfolioReturns: number[] | null;
}

/**
 * 整列の始点（最初のリターンの前日）。最大の下落の山が始点のときの日付に使う。
 * 共通日付（全銘柄に正の終値がある日）のうち、最初のリターンの日より前で最も新しい日。
 * 先頭銘柄の前の行で代用すると、その日が他の銘柄に無い場合に共通日付とずれる。
 */
export function commonDateBefore(series: readonly (readonly PricePoint[])[], date: string): string | null {
  if (series.length === 0) return null;
  const sets = series.map((p) => new Set(p.filter((x) => x.close > 0).map((x) => x.time)));
  let best: string | null = null;
  for (const d of sets[0]) if (d < date && (best === null || d > best) && sets.every((s) => s.has(d))) best = d;
  return best;
}

const hasShares = (h: TodayHolding) => h.shares !== null && h.shares > 0;

function computeRisk(held: TodayHolding[], prices: Record<string, PricePoint[]>, cashYen: number | null): RiskCalc {
  const none = (reason: string, excludedNoShares: string[], excludedNonJpy: string[], excludedNoPrice: string[]): RiskCalc => ({
    risk: null,
    unavailable: { reason, excludedNoShares, excludedNonJpy, excludedNoPrice },
    aligned: null,
    portfolioReturns: null,
  });
  // 円建てでない保有は、円の数字（評価額・構成比・損失・隠れレバレッジ・寄与）と段階の材料から先に除く。
  // 実額・仮想の別も円建ての保有だけで決める（外貨建てにだけ株数があっても実額にはしない）。
  const yen = held.filter(isYenDenominated);
  const excludedNonJpy = held.filter((h) => !isYenDenominated(h)).map((h) => h.ticker);
  if (held.length === 0) return none("保有の登録がありません", [], [], []);
  if (yen.length === 0) {
    return none(`円建ての保有がありません（円建てでない、または通貨を確かめられないため除いた: ${excludedNonJpy.join("・")}）`, [], excludedNonJpy, []);
  }

  // §3.2: 株数のある保有銘柄だけで実額。株数が1つも無ければ仮想100万円を等分。実額と仮想は混ぜない。
  const anyShares = yen.some(hasShares);
  const mode: TodayRisk["mode"] = anyShares ? "actual" : "virtual";
  const excludedNoShares = anyShares ? yen.filter((h) => !hasShares(h)).map((h) => h.ticker) : [];
  const pool = anyShares ? yen.filter(hasShares) : yen;
  const usable = (h: TodayHolding) => (prices[h.ticker]?.length ?? 0) > 2 && lastClose(prices[h.ticker]) !== null;
  // 取得に失敗した・価格の無い銘柄は、黙って落とさず excludedNoPrice に出す（円の合計が小さく出た理由を示すため）。
  const excludedNoPrice = pool.filter((h) => !usable(h)).map((h) => h.ticker);
  const candidates = pool.filter(usable);
  if (candidates.length === 0) {
    return none(
      anyShares ? "株数のある円建ての保有銘柄に、価格（3行以上の正の終値）がありません" : "円建ての保有銘柄に、価格（3行以上の正の終値）がありません",
      excludedNoShares,
      excludedNonJpy,
      excludedNoPrice,
    );
  }

  const aligned = alignForRisk(candidates.map((h) => ({ ticker: h.ticker, prices: prices[h.ticker] })));
  // 整列から落ちた銘柄（共通日付が12日未満など）は評価額にも入れない。円と%の母数を揃えるため。
  const used = aligned.tickers.length > 0 ? candidates.filter((h) => aligned.tickers.includes(h.ticker)) : candidates;
  const mv: Record<string, number> = {};
  for (const h of used) {
    mv[h.ticker] = mode === "actual" ? (h.shares as number) * (lastClose(prices[h.ticker]) as number) : VIRTUAL_EQUITY_YEN / used.length;
  }
  const equityYen = mode === "virtual" ? VIRTUAL_EQUITY_YEN : used.reduce((a, h) => a + mv[h.ticker], 0);
  const hasMargin = used.some((h) => h.account === "margin");
  // 総資産（株式＋現金）に対する割合は、実額で現金が入っていて信用建玉を含まないときだけ出す。
  // 信用建玉は時価の全額を株式評価額に数えるが、手元の資産は差し入れた資金だけなので、合計で割ると割合が過小になる。
  // 現金が未入力・仮想のときの文言は today-evidence の CASH_MISSING_NOTE / CASH_VIRTUAL_NOTE（画面が出す）。
  // 信用建玉のときだけは画面が知らない理由なので、nullReasons.totalYen に入れる。
  const marginReason = "信用建玉を含むため、総資産に対する割合は出さない（建玉の時価を全額数えるので、手元の資産に対する割合が過小に出る）";
  const baseNull: Partial<Record<TodayRiskItem, string>> = mode === "actual" && hasMargin ? { totalYen: marginReason } : {};
  const base: TodayRisk = {
    mode,
    equityYen,
    totalYen: mode === "actual" && !hasMargin && cashYen !== null ? equityYen + cashYen : null,
    excludedNoShares,
    excludedNonJpy,
    excludedNoPrice,
    hasMargin,
    tickers: used.map((h) => h.ticker),
    // 構成比（評価額比）。整列できたときは下で aligned.tickers の順の w と同じ値になる（used と同じ銘柄の集合）。
    weights: Object.fromEntries(used.map((h) => [h.ticker, mv[h.ticker] / equityYen])),
    commonStart: null,
    commonEnd: null,
    commonDays: 0,
    badDayPct: null,
    badMonthPct: null,
    badMonthIndependentMonths: null,
    badMonthTailMonths: null,
    maxDrawdownPct: null,
    maxDrawdownPeak: null,
    maxDrawdownTrough: null,
    normalBadDayPct: null,
    stressBadDayPct: null,
    hiddenLeverage: null,
    hiddenLeverageStress: null,
    topContributors: [],
    nullReasons: { ...baseNull },
  };
  if (aligned.tickers.length === 0) {
    const why = "保有銘柄の価格を共通の日付で整列できません（共通の日付が12日未満）";
    const nullReasons: Partial<Record<TodayRiskItem, string>> = { ...baseNull };
    for (const k of RISK_ITEMS) nullReasons[k] = why;
    return { risk: { ...base, nullReasons }, unavailable: null, aligned: null, portfolioReturns: null };
  }

  const total = aligned.tickers.reduce((a, t) => a + mv[t], 0);
  const w = aligned.tickers.map((t) => mv[t] / total);
  const rp = portfolioSimpleReturns(aligned, w);
  const T = aligned.dates.length;

  // 悪い日は pf-risk と同じ数字を出すため既存 portfolioRisk().cvar95Pct（対数リターン）をそのまま使う（§6 注記）。
  const pr = portfolioRisk(aligned, mv);
  const bm = badMonth(rp);
  const dd = maxDrawdown(rp);
  const startDate = commonDateBefore(aligned.tickers.map((t) => prices[t]), aligned.dates[0]);
  const dateAt = (i: number | null): string | null => (i === null ? null : i < 0 ? startDate : aligned.dates[i]);

  const nullReasons: Partial<Record<TodayRiskItem, string>> = { ...baseNull };
  // 全期間の相関での正規近似。危機時の相関での値（同じ正規近似）と並べて、相関が上がった分だけを見せる。
  // 履歴の悪い日（badDayPct）と比べると、正規近似の裾の薄さの差が混ざり、危機時の方がましに読めてしまう。
  const corr = correlationMatrix(aligned).matrix;
  const normal = stressRiskFromCorr(aligned, mv, corr, aligned.vols);
  const normalBadDayPct = normal.ok ? normal.cvar95Pct : null;
  if (!normal.ok) nullReasons.normalBadDay = "全期間の相関でのリスクを計算できません";

  let stressBadDayPct: number | null = null;
  let hl: number | null = null;
  let hlStress: number | null = null;
  if (aligned.tickers.length >= 2) {
    const N = aligned.tickers.length;
    hl = hiddenLeverageOf(N, effectiveNFromWeights(w, corr));
    const sc = stressCorrelation(aligned);
    if (sc.ok) {
      const sr = stressRiskFromCorr(aligned, mv, sc.matrix, aligned.vols);
      if (sr.ok) stressBadDayPct = sr.cvar95Pct;
      else nullReasons.stressBadDay = "危機時の相関でのリスクを計算できません";
      hlStress = hiddenLeverageOf(N, effectiveNFromWeights(w, sc.matrix));
    } else {
      const why = `危機時の相関を推定できません（${sc.reason}）`;
      nullReasons.stressBadDay = why;
      nullReasons.hiddenLeverageStress = why;
    }
  } else {
    const why = "保有が1銘柄のため対象外（相関は2銘柄以上で定義される）";
    nullReasons.stressBadDay = why;
    nullReasons.hiddenLeverage = why;
    nullReasons.hiddenLeverageStress = why;
  }
  if (!pr.ok) {
    const why = `日次リスクを計算できません（共通期間 ${T} 営業日）`;
    nullReasons.badDay = why;
    nullReasons.topContributors = why;
  }
  if (bm.pct === null) nullReasons.badMonth = `履歴不足（共通期間 ${T} 営業日、${MONTH_DAYS} 営業日必要）`;

  return {
    aligned,
    portfolioReturns: rp,
    unavailable: null,
    risk: {
      ...base,
      weights: Object.fromEntries(aligned.tickers.map((t, i) => [t, w[i]])),
      commonStart: aligned.dates[0],
      commonEnd: aligned.dates[T - 1],
      commonDays: T,
      badDayPct: pr.ok ? pr.cvar95Pct : null,
      badMonthPct: bm.pct,
      badMonthIndependentMonths: bm.independentMonths,
      badMonthTailMonths: bm.tailMonths,
      maxDrawdownPct: dd.pct,
      maxDrawdownPeak: dateAt(dd.peakIndex),
      maxDrawdownTrough: dateAt(dd.troughIndex),
      normalBadDayPct,
      stressBadDayPct,
      hiddenLeverage: hl,
      hiddenLeverageStress: hlStress,
      topContributors: pr.ok ? pr.components.slice(0, 3).map((c) => ({ ticker: c.ticker, pctr: c.pctr })) : [],
      nullReasons,
    },
  };
}

// ───────────────────────── 保有理由の点検（§4.4・§5.1 補足） ─────────────────────────

const isTriggered = (s: TodayThesisRow["status"]): s is ReviewTriggeredStatus => s === "suspected-change" || s === "deadline";

/** 記録を凍結した時刻。サーバー受付があればそれ、無ければ端末の作成時刻。 */
export function recordFrozenAt(record: DecisionRecord): string {
  return record.receipt?.serverFrozenAt ?? record.input.clientCreatedAt;
}

/**
 * 保有銘柄ごとの最新の記録1件。見送り（defer）と now より後に凍結された記録は先に除く。
 * 見送りは「持つ理由」ではないので、保有理由の点検の対象にしない。
 * now より後の記録を除くのは、as-of で過去の日を再現したときにまだ無かった記録を使わないため。
 */
export function latestRecordsByTicker(records: readonly DecisionRecord[], heldTickers: readonly string[], now: Date): Map<string, DecisionRecord> {
  const held = new Set(heldTickers);
  const nowIso = now.toISOString();
  const out = new Map<string, DecisionRecord>();
  for (const r of records) {
    const ticker = r.input.frozen.context.ticker;
    if (!held.has(ticker) || r.input.choice === "defer") continue;
    const at = recordFrozenAt(r);
    if (at > nowIso) continue;
    const prev = out.get(ticker);
    if (!prev) { out.set(ticker, r); continue; }
    const pAt = recordFrozenAt(prev);
    if (at > pAt || (at === pAt && r.input.id > prev.input.id)) out.set(ticker, r);
  }
  return out;
}

function inspectTheses(
  heldTickers: readonly string[],
  records: readonly DecisionRecord[],
  stocks: Record<string, StockData>,
  now: Date,
  partial: TodayPartial[],
): TodayThesisRow[] {
  const latest = latestRecordsByTicker(records, heldTickers, now);
  return heldTickers.map((ticker) => {
    const rec = latest.get(ticker);
    if (!rec) return { ticker, recordId: null, status: "unrecorded", frozenAt: null };
    const frozenAt = recordFrozenAt(rec);
    const stock = stocks[ticker];
    if (!stock) {
      partial.push({ item: "review-condition", reason: `${ticker}: 点検に要る価格（StockData）がありません` });
      return { ticker, recordId: rec.input.id, status: "insufficient", frozenAt };
    }
    const status = inspectDecisionRecord(rec, stock, now).status;
    if (status === "insufficient") partial.push({ item: "review-condition", reason: `${ticker}: 判断材料不足（再取得した履歴が凍結時と一致しない、または条件を確認できない）` });
    if (status === "waiting") partial.push({ item: "review-condition", reason: `${ticker}: 観測待ち（判断後の終値がまだありません）` });
    return { ticker, recordId: rec.input.id, status, frozenAt };
  });
}

/**
 * 基準に保存する「到達していた記録」。点検できた記録は今の状態（到達なら種類、想定内なら外す）。
 * 点検できなかった記録（insufficient・waiting・StockData 無し）と、記録を読めなかった日（theses が null）は
 * 基準の値を引き継ぐ。外すと、到達済みの記録が翌日また「新たに到達」として出てしまう。
 */
export function nextReviewTriggered(
  theses: readonly TodayThesisRow[] | null,
  baseline: Record<string, ReviewTriggeredStatus> | null,
): Record<string, ReviewTriggeredStatus> {
  const prev = baseline ?? {};
  if (theses === null) return sortRecord({ ...prev });
  const out: Record<string, ReviewTriggeredStatus> = {};
  for (const row of theses) {
    if (row.recordId === null) continue;
    if (isTriggered(row.status)) out[row.recordId] = row.status;
    else if (row.status !== "within" && Object.prototype.hasOwnProperty.call(prev, row.recordId)) out[row.recordId] = prev[row.recordId];
  }
  return sortRecord(out);
}

function sortRecord<T>(r: Record<string, T>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const k of Object.keys(r).sort()) out[k] = r[k];
  return out;
}

// ───────────────────────── 差分（§9.2） ─────────────────────────

function sameKeys(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const sa = [...a].sort(), sb = [...b].sort();
  return sa.every((x, i) => x === sb[i]);
}

/** 基準に無い保有銘柄（確認後に買い足した銘柄）を比べるときの基準: 保有・点灯なし（規則が何も言っていない状態）。 */
const QUIET_DERISK = { holding: true, lit: [] as LightKey[] };

/**
 * 基準と現在の状態の差。§5.1 の表にある状態だけを比べる。
 * ・基準に無い保有銘柄は「保有・点灯なし」を基準とみなす。買い足した銘柄が既に現金・点灯ありなら変化として出す。
 * ・段階はどちらかが null（未判定）なら比べない。未判定を「平常」とみなすと偽の変化が出る。
 * ・見直し条件は、到達の状態（未到達・期限到達・前提変化の疑い）が基準から変わった記録を出す。
 */
export function diffStates(baseline: TodayBaselineState, current: TodayBaselineState, theses: readonly TodayThesisRow[] | null): TodayChange[] {
  const changes: TodayChange[] = [];
  for (const ticker of Object.keys(current.tickers).sort()) {
    const b = baseline.tickers[ticker] ?? QUIET_DERISK;
    const c = current.tickers[ticker];
    if (b.holding !== c.holding) changes.push({ kind: "derisk-holding", ticker, from: b.holding, to: c.holding });
    if (!sameKeys(b.lit, c.lit)) changes.push({ kind: "derisk-lights", ticker, from: [...b.lit].sort(), to: [...c.lit].sort() });
  }
  if (baseline.volStage !== null && current.volStage !== null && baseline.volStage !== current.volStage) {
    changes.push({ kind: "vol-stage", from: baseline.volStage, to: current.volStage });
  }
  if (baseline.corrStage !== null && current.corrStage !== null && baseline.corrStage !== current.corrStage) {
    changes.push({ kind: "corr-stage", from: baseline.corrStage, to: current.corrStage });
  }
  if (theses) {
    for (const row of theses) {
      if (row.recordId === null || !isTriggered(row.status)) continue;
      const from = Object.prototype.hasOwnProperty.call(baseline.reviewTriggered, row.recordId) ? baseline.reviewTriggered[row.recordId] : null;
      if (from === row.status) continue;
      changes.push({ kind: "review-condition", ticker: row.ticker, recordId: row.recordId, from, status: row.status });
    }
  }
  return changes;
}

// ───────────────────────── 退避規則の2段計算（米国終値が未確定のとき） ─────────────────────────

function runDerisk(holdings: readonly TodayHolding[], prices: Record<string, PricePoint[]>, vix: PricePoint[], kre: PricePoint[]): DeriskCrossResult | null {
  if (vix.length === 0 || kre.length === 0) return null;
  const items: DeriskCrossItem[] = holdings.map((h) => ({ ticker: h.ticker, name: h.name, kind: h.kind, prices: prices[h.ticker] }));
  return buildDeriskCross(items, vix, kre);
}

const heldRows = (d: DeriskCrossResult | null) => (d ? d.rows.filter((r) => r.kind === "held") : []);

/** 保有行の判断日の多数派（同数なら新しい方。buildDeriskCross の nextTime と同じ決め方を保有行だけで行う）。 */
export function heldDecisionDate(d: DeriskCrossResult | null): { date: string | null; differs: boolean } {
  const count = new Map<string, number>();
  for (const r of heldRows(d)) if (r.state) count.set(r.state.time, (count.get(r.state.time) ?? 0) + 1);
  let date: string | null = null, best = 0;
  for (const [t, c] of count) if (c > best || (c === best && date !== null && t > date)) { best = c; date = t; }
  return { date, differs: count.size > 1 };
}

/** 保有行のうち、判断日がその規則での今日より前のもの（＝価格が古い）。 */
function staleHeldRows(d: DeriskCrossResult | null, now: Date): { ticker: string; decision: string }[] {
  const out: { ticker: string; decision: string }[] = [];
  for (const r of heldRows(d)) {
    if (!r.state) continue;
    if (r.state.time < clockToday(priceClock(r.ticker), now)) out.push({ ticker: r.ticker, decision: r.state.time });
  }
  return out;
}

/** "HH:MM" に分を足す。24時を超えたら翌日の時刻と nextDay: true を返す。 */
function addMinutes(hhmm: string, minutes: number): { time: string; nextDay: boolean } {
  const [h, m] = hhmm.split(":").map(Number);
  const total = h * 60 + m + minutes;
  const day = Math.floor(total / 1440), rest = total % 1440;
  return { time: `${String(Math.floor(rest / 60)).padStart(2, "0")}:${String(rest % 60).padStart(2, "0")}`, nextDay: day > 0 };
}

/** (from, to] の平日（土日を除く）の日付。 */
function weekdaysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  const d = new Date(`${from}T00:00:00Z`);
  for (let i = 0; i < 40; i++) {
    d.setUTCDate(d.getUTCDate() + 1);
    const iso = d.toISOString().slice(0, 10);
    if (iso > to) break;
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) out.push(iso);
  }
  return out;
}

/**
 * 米国の休場とみなせるか（1回目の計算で保有行が usStale のときだけ呼ぶ）。みなせれば、行が無かった米国の日付 d* を返す。
 *
 * 保有行の usStale は「使えた米国行 usAsOf（VIX と KRE の古い方）が、その銘柄の最終行の日付 L より前」。d* = L。
 * 休場かどうかは **KRE（株式市場で取引される ETF）の行の有無**で決める。^VIX は指数で、株式市場の休場日にも
 * 値が出ることがある（実データ: 2026-09-07 Labor Day に VIX の行はあり、KRE の行は無い）ので、判断に使わない。
 * usStale の保有行がすべて次を満たすときだけ休場とみなす:
 *   ① VIX が KRE より古くない（vixAsOf ≥ kreAsOf）。VIX の方が古いのは VIX の配信の遅れ。VIX は L の行が
 *      あってもなくてもよい
 *   ② KRE に行の無い米国の平日 (kreAsOf, L] が 1 日以上 US_CLOSED_MAX_DAYS 日以下（連休の休場は2日まで。
 *      それ以上は停止とみなす）。KRE に L の行があれば 0 日で、みなさない（VIX だけが古い場合）
 *   ③ ニューヨークの時刻が d* の NY_SETTLED_AT ＋ US_CLOSED_GRACE_MINUTES を過ぎている
 * 日本だけが休場だった日（米国の行はある）をまたいでも、その行は usAsOf に入るので usStale にならず、ここは通らない。
 */
function assumeUsClosed(pass1: DeriskCrossResult, prices: Record<string, PricePoint[]>, now: Date, witness: UsWitness): UsClosedCheck {
  const ny = zonedNow(now, "America/New_York");
  const cutoff = addMinutes(NY_SETTLED_AT, US_CLOSED_GRACE_MINUTES);
  let latest: string | null = null;
  for (const r of heldRows(pass1)) {
    if (!r.state?.usStale) continue;
    const L = prices[r.ticker].at(-1)?.time;
    if (!L) return null;
    if (r.state.vixAsOf < r.state.kreAsOf) return null; // ①
    const missing = weekdaysBetween(r.state.kreAsOf, L);
    if (missing.length === 0 || missing.length > US_CLOSED_MAX_DAYS) return null; // ②
    const passed = cutoff.nextDay ? ny.date > L : ny.date > L || (ny.date === L && ny.time >= cutoff.time);
    if (!passed) return null; // ③
    // ④ 証人: KRE の行が無い日でも、足があって終値だけが未配信、または ^GSPC にその日の行があれば立会日。
    //    証人（^GSPC）が取れていなければ休場とは言わない。
    for (const m of missing) {
      if (witness.krePending === m || witness.gspcPending === m || witness.gspcDates?.has(m)) {
        return { notClosed: `KRE の ${monthDay(m)} の終値がまだ配信されていません（米国は立会日です）` };
      }
      if (witness.gspcDates === null) {
        return { notClosed: `米国の立会日を確かめる ^GSPC を取得できないため、KRE に ${monthDay(m)} の行が無いことを休場とはみなしません${witness.gspcError ? `（${witness.gspcError}）` : ""}` };
      }
    }
    if (latest === null || L > latest) latest = L;
  }
  return latest === null ? null : { date: latest };
}

/** 休場とみなすかの結果。null は条件①〜③を満たさない（従来どおり米国終値が未確定として扱う）。 */
type UsClosedCheck = { date: string } | { notClosed: string } | null;

/** 米国の休場とみなすときの証人（§8.4）。 */
interface UsWitness {
  /** ^GSPC の行の日付。取得できていなければ null（証人が居ない）。 */
  gspcDates: Set<string> | null;
  gspcError: string | null;
  /** 足はあるが終値が未配信の日付（StockData.pendingLastBar）。 */
  krePending: string | null;
  gspcPending: string | null;
}

/** "2026-11-24" → "11月24日"。 */
function monthDay(d: string): string {
  return `${Number(d.slice(5, 7))}月${Number(d.slice(8, 10))}日`;
}

// ───────────────────────── 本体 ─────────────────────────

export function computeTodayBrief(input: TodayInput): TodayBrief {
  const now = input.now;
  const today = zonedNow(now, "Asia/Tokyo").date;

  // ── A: 確定していない足を捨てる（狙い銘柄・参照系列・点検用の StockData も同じ規則） ──
  // 取得時刻が分かる系列は、確定時刻より後に取得された行だけを使う（§8.4「確定前に取得された行」）。
  // 分からない系列は従来どおり時計だけで判定し、priceFetch.unknown に出す（端末は1回取り直す）。
  const fa = input.sourceFetchedAt;
  const priceFetch: TodayPriceFetch = { preSettle: [], unknown: [] };
  const settle = (series: string, role: TodayPriceRole, rows: readonly PricePoint[] | undefined, clock: PriceClock, fetchedAt: number | null | undefined): PricePoint[] => {
    const byClock = settledRows(rows, clock, now);
    if (typeof fetchedAt !== "number" || !Number.isFinite(fetchedAt)) {
      if (byClock.length > 0) priceFetch.unknown.push({ series, role });
      return byClock;
    }
    const out = settledRows(byClock, clock, now, fetchedAt);
    if (out.length < byClock.length) priceFetch.preSettle.push({ series, role, date: byClock[byClock.length - 1].time, fetchedAt });
    return out;
  };
  const prices1: Record<string, PricePoint[]> = {};
  for (const h of input.holdings) prices1[h.ticker] = settle(h.ticker, h.kind, input.prices[h.ticker], priceClock(h.ticker), fa?.prices[h.ticker]);
  const vix = settle("^VIX", "benchmark", input.vix, "ny", fa?.vix);
  const kre = settle("KRE", "benchmark", input.kre, "ny", fa?.kre);
  const stocks1: Record<string, StockData> = {};
  for (const [t, s] of Object.entries(input.stocks)) {
    stocks1[t] = { ...s, prices: settle(t, "record", s.prices, priceClock(t), s.sourceFetchedAt ?? fa?.prices[t]) };
  }
  // 参照系列に確定前の行があった＝その日の米国の行は存在する（休場ではない）。行を取り直すまで米国終値は無いものとし、
  // 休場とみなす経路にも、今日の寄りへの退避（「6〜7時以降に更新」）にも入れない。どちらも事実と違う理由になる。
  const usPreSettle = priceFetch.preSettle.filter((p) => p.role === "benchmark");
  const heldPreSettle = new Map(priceFetch.preSettle.filter((p) => p.role === "held").map((p) => [p.series, p]));
  if (input.lastCloseFills && input.lastCloseFills.length > 0) priceFetch.filledLastClose = input.lastCloseFills.map((f) => ({ ...f }));
  // 休場の証人（§8.4）。^GSPC は行の有無だけを見る（確定前の取得の行でも、その日が立会日だったことは分かる）。
  // ニューヨークの今日より先の日付は as-of の再現のために除く。
  const nyToday = zonedNow(now, "America/New_York").date;
  const gspcOk = !input.gspcError && (input.gspc?.length ?? 0) > 0;
  const pendingOf = (k: "KRE" | "^GSPC") => {
    const d = input.pendingLastBar?.[k];
    return typeof d === "string" && d <= nyToday ? d : null;
  };
  const witness: UsWitness = {
    gspcDates: gspcOk ? new Set(input.gspc!.map((p) => p.time).filter((d) => d <= nyToday)) : null,
    gspcError: input.gspcError ?? (input.gspc === undefined ? null : gspcOk ? null : "行がありません"),
    krePending: pendingOf("KRE"),
    gspcPending: pendingOf("^GSPC"),
  };

  const held = input.holdings.filter((h) => h.kind === "held");
  const heldTickers = held.map((h) => h.ticker);
  const undeterminedReasons: string[] = [];
  const partial: TodayPartial[] = [];

  // ── 基準の版を確かめる（版が違えば比較に使わない） ──
  let baseline = input.baseline;
  let baselineRejected: string | null = null;
  if (baseline && baseline.briefVersion !== TODAY_BRIEF_VERSION) {
    baselineRejected = `基準は計算の版 ${baseline.briefVersion} で保存されています（現在は ${TODAY_BRIEF_VERSION}）。判定の決め方が違うため比較に使いません。もう一度「確認した」を押すと、この版の基準になります。`;
    baseline = null;
  }

  // ── B: 退避規則。保有行が米国終値の未確定（usStale）なら、今日の寄りに適用済みの状態へ退避する ──
  const pass1 = runDerisk(input.holdings, prices1, vix, kre);
  let derisk = pass1;
  let prices = prices1;
  let stocks = stocks1;
  let provisional: TodayBrief["provisional"] = null;
  let usClosedAssumed: TodayBrief["usClosedAssumed"] = null;
  let usStaleUnresolved = false;
  // 米国の休場日の翌朝は、待っても米国の行は来ない。休場とみなせれば退避せず、最新の米国行のまま次の立会日の状態を採る。
  // 鮮度を満たさない（全系列が古い）ときは休場とみなさない。価格が古い方の判定を先に効かせるため。
  // 休場とみなさない理由（KRE の足はある・^GSPC に行がある・証人が取れない）。US_STALE_REASON には合流させない。
  let usNotClosedReason: string | null = null;
  const closed1 = pass1 && usPreSettle.length === 0 && heldRows(pass1).some((r) => r.state?.usStale) && staleHeldRows(pass1, now).length === 0
    ? assumeUsClosed(pass1, prices1, now, witness)
    : null;
  if (closed1 !== null && "date" in closed1) {
    usClosedAssumed = { date: closed1.date };
  } else if (closed1 !== null) {
    // 引けから90分を過ぎても KRE の終値が無いが、立会日だった。待っても「6〜7時」に来るとは限らないので、実態を書いて止める。
    usNotClosedReason = closed1.notClosed;
    usStaleUnresolved = true;
  } else if (usPreSettle.length > 0 && heldRows(pass1).some((r) => r.state?.usStale)) {
    usStaleUnresolved = true;
  } else if (heldRows(pass1).some((r) => r.state?.usStale)) {
    // usStale になった行（保有・狙い・外貨建てを問わない）だけ最終行を捨てる。判断日がその最終行の日になり、
    // 必要な米国終値はその前の立会日の分で足りる。行の新しい銘柄（投信の基準価額の遅れ等）は捨てない。
    const prices2: Record<string, PricePoint[]> = { ...prices1 };
    const stocks2: Record<string, StockData> = { ...stocks1 };
    for (const r of pass1!.rows) {
      if (!r.state?.usStale) continue;
      const p = prices1[r.ticker];
      if (p.length === 0) continue;
      const cut = p[p.length - 1].time;
      prices2[r.ticker] = p.slice(0, -1);
      if (stocks1[r.ticker]) stocks2[r.ticker] = { ...stocks1[r.ticker], prices: stocks1[r.ticker].prices.filter((x) => x.time < cut) };
    }
    const pass2 = runDerisk(input.holdings, prices2, vix, kre);
    // 2回目でも usStale なら、2回目の行（L は2回目の最終行）に同じ休場の条件を試す。休場明けの立会日の引け後
    // （例: Labor Day 翌日の東京 16:00）は、退避先の判断日に要る米国の行が休場で無いので、ここで救う。
    const fresh2 = pass2 !== null && staleHeldRows(pass2, now).length === 0;
    const stale2 = heldRows(pass2).some((r) => r.state?.usStale);
    const check2 = fresh2 && stale2 ? assumeUsClosed(pass2!, prices2, now, witness) : null;
    const closed2 = check2 !== null && "date" in check2 ? check2.date : null;
    if (check2 !== null && "notClosed" in check2) usNotClosedReason = check2.notClosed;
    if (fresh2 && (!stale2 || closed2 !== null)) {
      derisk = pass2;
      prices = prices2;
      stocks = stocks2;
      provisional = { nextDecisionDate: heldDecisionDate(pass1).date, reason: US_STALE_REASON };
      if (closed2 !== null) usClosedAssumed = { date: closed2 };
    } else {
      usStaleUnresolved = true;
    }
  }

  if (held.length === 0) undeterminedReasons.push("保有の登録がありません");
  if (input.benchmarkError) undeterminedReasons.push(`参照系列（^VIX・KRE）を取得できませんでした: ${input.benchmarkError}`);
  else if (vix.length === 0 || kre.length === 0) undeterminedReasons.push("参照系列（^VIX・KRE）がありません");
  for (const h of held) {
    const err = input.fetchErrors[h.ticker];
    if (err) { undeterminedReasons.push(`${h.ticker}: 価格を取得できませんでした（${err}）`); continue; }
    if (prices1[h.ticker].length === 0) { undeterminedReasons.push(`${h.ticker}: 価格がありません`); continue; }
    if (!derisk) continue; // 参照系列が無い理由は上で出している
    const row = derisk.rows.find((r) => r.ticker === h.ticker && r.kind === "held");
    if (!row || !row.state) { undeterminedReasons.push(`${h.ticker}: 退避規則の状態が出ません（${row?.skipped ?? "行がありません"}）`); continue; }
    // 次の立会日の4指標が揃わず、最終行の状態に退避した行は、判断日の状態として使わない。
    if (!row.isNext) undeterminedReasons.push(`${h.ticker}: 次の立会日の退避規則の状態が出ません（4指標が揃いません。${row.state.time} の状態のみ）`);
  }
  // 米国終値の新旧は保有行の usStale で決める（狙い銘柄や行の並びに左右されない）。退避しても解けなければ判定不能。
  // 参照系列に確定前の行があったときは、米国終値が無い理由はそれ（時計の上ではもう確定している）。
  if (usStaleUnresolved) {
    if (usPreSettle.length > 0) for (const p of usPreSettle) undeterminedReasons.push(preSettleReason(p));
    else if (usNotClosedReason !== null) undeterminedReasons.push(usNotClosedReason);
    else undeterminedReasons.push(US_STALE_REASON);
  }
  // 鮮度: 保有行の判断日が、その規則での今日より前なら価格が古い（キャッシュ・配信の遅れ）。週末・祝日は
  // 判断日が次の立会日（月曜など）になるので古いとは判定しない。
  // その銘柄の最終行を「確定前の取得」で捨てたために古くなったのなら、理由はそちらを書く。
  for (const s of staleHeldRows(derisk, now)) {
    const pre = heldPreSettle.get(s.ticker);
    if (pre) { undeterminedReasons.push(preSettleReason(pre)); continue; }
    const last = prices[s.ticker].at(-1)?.time ?? "—";
    undeterminedReasons.push(`価格が古い: ${s.ticker}・最終行 ${last}（判断日 ${s.decision} が今日より前）`);
  }

  // ── 円建てリスクと段階（保有だけ。判断日より前の行だけ＝採った方の行を使う） ──
  const rc = computeRisk(held, prices, input.cashYen);
  let volStage: Stage | null = null;
  let corrStage: Stage | null = null;
  const T = rc.aligned?.dates.length ?? 0;
  if (!rc.portfolioReturns || !rc.aligned) {
    const why = rc.unavailable?.reason ?? "保有銘柄の価格を整列できません";
    partial.push({ item: "vol-stage", reason: why });
    partial.push({ item: "corr-stage", reason: why });
  } else {
    const short = `履歴不足（共通期間 ${T} 営業日、${MIN_HISTORY_DAYS} 営業日必要）`;
    if (T < MIN_HISTORY_DAYS) partial.push({ item: "vol-stage", reason: short });
    else volStage = volStageSeries(rc.portfolioReturns).stage[T - 1];
    if (rc.aligned.tickers.length < 2) partial.push({ item: "corr-stage", reason: "保有が1銘柄のため対象外" });
    else if (T < MIN_HISTORY_DAYS) partial.push({ item: "corr-stage", reason: short });
    else corrStage = corrStageSeries(rc.aligned).stage[T - 1];
  }

  // ── 保有理由の点検（読み出し失敗 null と 0件 [] は別物） ──
  let theses: TodayThesisRow[] | null = null;
  if (input.records === null) {
    partial.push({ item: "review-condition", reason: `判断記録を読み出せませんでした${input.recordsError ? `: ${input.recordsError}` : ""}` });
  } else {
    theses = inspectTheses(heldTickers, input.records, stocks, now, partial);
  }

  // ── 判定 ──
  const undetermined = undeterminedReasons.length > 0;
  const dd = heldDecisionDate(derisk);
  let snapshot: TodayBaselineState | null = null;
  let current: TodayBaselineState | null = null;
  if (!undetermined && derisk) {
    const tickers: TodayBaselineState["tickers"] = {};
    for (const h of held) {
      const st = derisk.rows.find((r) => r.ticker === h.ticker && r.kind === "held")!.state!;
      const lit: LightKey[] = st.lights.filter((l) => l.lit).map((l) => l.key).sort();
      tickers[h.ticker] = { holding: st.holding, lit };
    }
    const reviewTriggered = nextReviewTriggered(theses, baseline?.reviewTriggered ?? null);
    current = { decisionDate: dd.date ?? today, holdingsKey: holdingsKey(input.holdings), tickers, volStage, corrStage, reviewTriggered };
    // 段階が出せなかった日に確認しても、基準の段階を null で上書きしない（以後の変化が出なくなるため）。
    snapshot = {
      ...current,
      volStage: volStage ?? baseline?.volStage ?? null,
      corrStage: corrStage ?? baseline?.corrStage ?? null,
    };
  }

  let verdict: TodayBrief["verdict"];
  let changes: TodayChange[] = [];
  if (undetermined) verdict = "undetermined";
  else if (!baseline) verdict = "no-baseline";
  else {
    changes = diffStates(baseline, current!, theses);
    verdict = changes.length > 0 ? "review" : "no-change";
  }

  return {
    version: TODAY_BRIEF_VERSION,
    decisionDate: dd.date,
    decisionDateDiffers: dd.differs,
    provisional,
    baselineRejected,
    usClosedAssumed,
    verdict,
    undeterminedReasons,
    partial,
    changes,
    holdingsChanged: baseline !== null && baseline.holdingsKey !== holdingsKey(input.holdings),
    derisk,
    volStage,
    corrStage,
    risk: rc.risk,
    riskUnavailable: rc.unavailable,
    theses,
    snapshot,
    priceFetch,
  };
}
