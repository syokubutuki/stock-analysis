import type { PricePoint } from "./types";

/** 補完した価格欄を識別できない旧キャッシュと区別する。 */
export const PRICE_PAYLOAD_VERSION = 2;

type QuoteColumn = readonly (number | null)[];
type Quote = Partial<Record<"open" | "high" | "low" | "close" | "volume", QuoteColumn>>;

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
