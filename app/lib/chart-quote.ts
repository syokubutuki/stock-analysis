import type { PricePoint } from "./types";

/**
 * 補完した価格欄を識別できない旧キャッシュと区別する。
 * 3: 引け後なのに終値が空の最終行を、配信元の終値欄（meta.regularMarketPrice）で補う（resolveLastBarClose）。
 *    補えない最終行は StockData.pendingLastBar で伝える。補う前の応答を端末・Runtime Cache に残さないため上げた。
 */
export const PRICE_PAYLOAD_VERSION = 3;

export type QuoteColumn = readonly (number | null)[];
export type Quote = Partial<Record<"open" | "high" | "low" | "close" | "volume", QuoteColumn>>;

/** chart API の meta のうち、最終行の終値を補う判定に使う欄。 */
export interface ChartMetaForLastBar {
  regularMarketPrice?: number | null;
  /** 最後の約定の時刻（epoch 秒）。 */
  regularMarketTime?: number | null;
  currentTradingPeriod?: { regular?: { start?: number | null; end?: number | null } | null } | null;
  exchangeTimezoneName?: string | null;
  /** 取引所の UTC からのずれ（秒）。exchangeTimezoneName が使えないときの代わり。 */
  gmtoffset?: number | null;
}

/** 最後の約定がこの秒数以内に引け（regular.end）へ届いていれば、regularMarketPrice を終値とみなす。 */
export const LAST_TRADE_NEAR_CLOSE_SECONDS = 10 * 60;

export type LastBarResolution =
  /** 最終行の終値は入っている（何もしない）。 */
  | { kind: "none" }
  /** 終値が空だった最終行を regularMarketPrice で補う。 */
  | { kind: "filled"; index: number; close: number }
  /** 最終行の足はある（始値か出来高がある）が終値が空で、補う条件を満たさない。 */
  | { kind: "pending"; index: number };

function exchangeDay(epochSeconds: number, meta: ChartMetaForLastBar): string | null {
  const d = new Date(epochSeconds * 1000);
  if (meta.exchangeTimezoneName) {
    try {
      return new Intl.DateTimeFormat("en-CA", { timeZone: meta.exchangeTimezoneName, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
    } catch {
      // 未知のタイムゾーン名は gmtoffset へ
    }
  }
  if (typeof meta.gmtoffset === "number" && Number.isFinite(meta.gmtoffset)) {
    return new Date((epochSeconds + meta.gmtoffset) * 1000).toISOString().slice(0, 10);
  }
  return null;
}

const finitePositive = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;

/**
 * 最終行の終値が空のときの扱いを決める（純関数）。配信元は、通常取引が終わった後もしばらく当日の日足の
 * close・adjclose を null のまま返すことがある（実データ: 2026-11-24 の KRE。NY 20:05 でも null、
 * meta.regularMarketPrice には終値 69.76 が入っていた）。chartQuotePrice は close が null の行を落とすので、
 * そのままでは「行が無い」＝休場と区別できない。
 *
 * 補う（filled）のは、次をすべて満たすときだけ。市場を問わず同じ条件で、取引期間は meta から取る:
 *   ① 対象は最終行だけで、その close（adjclose があれば adjclose も）が null
 *   ② その足の取引所の日付が meta.currentTradingPeriod.regular.start と同じ（いまの取引期間の足）
 *   ③ 取得時刻 nowMs が regular.end を過ぎている（通常取引が終わっている）
 *   ④ meta.regularMarketTime ≥ regular.end − 10分（最後の約定が引け付近＝regularMarketPrice が終値）
 *   ⑤ meta.regularMarketPrice が有限の正の数で、その足の low〜high に入っている（high・low があるとき）
 * 補う値は最新の足なので調整係数 1（adjclose も同じ値）。満たさなければ補わず、足がある（始値か出来高がある）
 * なら pending を返す。足の中身が全部空なら none（行が無いのと同じ。休場日の空の足と区別できないため）。
 */
export function resolveLastBarClose(
  timestamps: readonly number[],
  quote: Quote,
  adjustedCloses: QuoteColumn | undefined,
  meta: ChartMetaForLastBar | null | undefined,
  nowMs: number,
): LastBarResolution {
  const i = timestamps.length - 1;
  if (i < 0) return { kind: "none" };
  const rawClose = quote.close?.[i];
  const adj = adjustedCloses?.[i];
  if (rawClose != null && (!adjustedCloses || adj != null)) return { kind: "none" };
  const hasBar = quote.open?.[i] != null || (quote.volume?.[i] ?? 0) > 0;
  if (!hasBar) return { kind: "none" };
  const pending: LastBarResolution = { kind: "pending", index: i };
  if (!meta) return pending;
  const start = meta.currentTradingPeriod?.regular?.start;
  const end = meta.currentTradingPeriod?.regular?.end;
  if (typeof start !== "number" || typeof end !== "number" || !Number.isFinite(start) || !Number.isFinite(end)) return pending;
  // ②
  const barDay = exchangeDay(timestamps[i], meta);
  const sameDay = barDay !== null ? barDay === exchangeDay(start, meta) : timestamps[i] === start;
  if (!sameDay) return pending;
  // ③
  if (!(nowMs / 1000 > end)) return pending;
  // ④
  const lastTrade = meta.regularMarketTime;
  if (typeof lastTrade !== "number" || !Number.isFinite(lastTrade) || lastTrade < end - LAST_TRADE_NEAR_CLOSE_SECONDS) return pending;
  // ⑤
  const price = meta.regularMarketPrice;
  if (!finitePositive(price)) return pending;
  const high = quote.high?.[i], low = quote.low?.[i];
  const tol = 1e-9 * price;
  if (high != null && price > high + tol) return pending;
  if (low != null && price < low - tol) return pending;
  return { kind: "filled", index: i, close: price };
}

/** resolveLastBarClose が filled のとき、close・adjclose の列の最終要素だけを補った写しを返す（入力は変えない）。 */
export function applyLastBarFill(quote: Quote, adjustedCloses: QuoteColumn | undefined, fill: { index: number; close: number }): { quote: Quote; adjustedCloses: QuoteColumn | undefined } {
  const patch = (col: QuoteColumn | undefined) => {
    if (!col) return col;
    const out = [...col];
    out[fill.index] = fill.close;
    return out;
  };
  const close = patch(quote.close ?? new Array<number | null>(fill.index + 1).fill(null));
  return { quote: { ...quote, close }, adjustedCloses: patch(adjustedCloses) };
}

export function chartQuotePrice(
  time: string,
  quote: Quote,
  index: number,
  adjustedCloses?: QuoteColumn,
): PricePoint | null {
  const rawClose = quote.close?.[index];
  const close = adjustedCloses ? adjustedCloses[index] : rawClose;
  if (close == null || rawClose == null) return null;
  const adjustment = adjustedCloses && rawClose !== 0 ? close / rawClose : 1;
  const missingQuoteFields = (["open", "high", "low"] as const).filter(
    (field) => quote[field]?.[index] == null,
  );
  return {
    time,
    open: (quote.open?.[index] ?? rawClose) * adjustment,
    high: (quote.high?.[index] ?? rawClose) * adjustment,
    low: (quote.low?.[index] ?? rawClose) * adjustment,
    close,
    volume: quote.volume?.[index] || 0,
    ...(missingQuoteFields.length ? { missingQuoteFields } : {}),
  };
}
