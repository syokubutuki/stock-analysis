import type { PriceSanityReport } from "./price-sanity";

export interface PricePoint {
  time: string; // YYYY-MM-DD
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  /** 取得元で欠け、チャート表示用に終値を代入した価格欄。 */
  missingQuoteFields?: ("open" | "high" | "low")[];
}

export interface StockData {
  ticker: string;
  name: string;
  prices: PricePoint[];
  currency: string;
  /**
   * 取得時に検出した価格スケール破損の記録（app/lib/price-sanity.ts）。
   * prices は既に修復済み。UI で「黙って書き換えた」ことを開示するために使う。
   */
  dataQuality?: PriceSanityReport;
  /**
   * サーバーが配信元（Yahoo）へ取りに行った時刻（epoch ms。要求を出した時点）。任意（後方互換）。
   * Runtime Cache・CDN から返すときも元の取得時刻のまま。/today が「確定前に取得された行」を見分けるのに使う
   * （配信元は取引時間中の当日足を返すため）。
   */
  sourceFetchedAt?: number;
  /**
   * 最終行の足は配信元にあるが、終値が空で補えなかった（chart-quote.ts の resolveLastBarClose）。その行は prices に入らない。
   * 「行が無い＝休場」と区別するために伝える。任意（後方互換）。
   */
  pendingLastBar?: { time: string };
  /** Optional raw chart session anchors. Legacy date labels and stored records stay unchanged. */
  dailyTiming?: {
    version: 1; source: "yahoo-chart"; timezone: "Asia/Tokyo"; exchange: "JPX"; retrievedAt: string;
    sessions: { label: string; timestamp: number }[];
  };
}
