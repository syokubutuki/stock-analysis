// /api/stock の range（取得期間）の契約と、Yahoo の日足 URL の組み立て。
//
// stock-source.server.ts は "server-only" を読み込むのでテストから import できない。
// ネットワークに出ずに縛れるよう、期間の解釈と URL の組み立てだけをこの純関数のファイルに置く。

import { isFundCode } from "./instrument-resolver";

/**
 * "long" は「LONG_HISTORY_START から今日まで」（固定の開始日。roadmap L6 の最小版・/today の 2008年型）。
 * それ以外は Yahoo の range= にそのまま渡す相対期間。
 */
export const STOCK_RANGES = [
  "1mo",
  "3mo",
  "6mo",
  "1y",
  "2y",
  "3y",
  "5y",
  "10y",
  "long",
] as const;

export type StockRange = (typeof STOCK_RANGES)[number];

/** range= で要求する相対期間（"long" 以外）。投信の月数表もこの型で引く。 */
export type RelativeStockRange = Exclude<StockRange, "long">;

/**
 * 長期データの開始日。2000 年にしないのは、2000〜2001 年の先頭行に東証休場日の幻の行があり
 * （例 8309.T 2001-01-01 → 01-04 で −57%）、先頭行は修復（repairPriceGlitches）で落ちないため。
 */
export const LONG_HISTORY_START = "2006-01-01";

/** LONG_HISTORY_START（UTC 0時）の epoch 秒 = 1136073600。 */
export const LONG_HISTORY_PERIOD1 = Date.UTC(2006, 0, 1) / 1000;

/** 未指定のときの期間（従来どおり）。 */
export const DEFAULT_STOCK_RANGE: StockRange = "1y";

const STOCK_RANGE_SET = new Set<string>(STOCK_RANGES);

/** range が不正（未知の値）。route は 400 にする。 */
export class InvalidStockRangeError extends Error {
  readonly status = 400;
  constructor(readonly value: string) {
    super("range が不正です");
    this.name = "InvalidStockRangeError";
  }
}

/**
 * 未指定（null・空文字）は従来どおり "1y"。未知の値は黙って "1y" にせず InvalidStockRangeError を投げる
 * （以前は黙って 1y になり、range=max を渡しても1年分しか返らないことに気づけなかった）。
 */
export function parseStockRange(range: string | null): StockRange {
  if (range === null || range === "") return DEFAULT_STOCK_RANGE;
  if (STOCK_RANGE_SET.has(range)) return range as StockRange;
  throw new InvalidStockRangeError(range);
}

/** その銘柄でその期間を扱えないときの応答（status と文言）。扱えるなら null。 */
export function unsupportedStockRange(ticker: string, range: StockRange): { status: 400; message: string } | null {
  if (range === "long" && isFundCode(ticker)) return { status: 400, message: "投信の長期データは未対応です" };
  return null;
}

/** 株式・指数・ETF の日足の URL（Yahoo chart API）。"long" は period1/period2 で、他は range= で要求する。 */
export function chartUrl(ticker: string, range: StockRange, now: Date): string {
  const base = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}`;
  if (range === "long") {
    const period2 = Math.floor(now.getTime() / 1000);
    return `${base}?period1=${LONG_HISTORY_PERIOD1}&period2=${period2}&interval=1d`;
  }
  return `${base}?range=${range}&interval=1d`;
}

/** 投信の取得期間（月数）。"long" は持たない（unsupportedStockRange で先に断る）。 */
export const FUND_RANGE_MONTHS: Record<RelativeStockRange, number> = {
  "1mo": 1, "3mo": 3, "6mo": 6, "1y": 12, "2y": 24, "3y": 36, "5y": 60, "10y": 120,
};
