import { NextRequest, NextResponse } from "next/server";
import { getStockData } from "@/app/lib/stock-data.server";
import {
  InvalidStockRangeError,
  normalizeStockTicker,
  parseStockRange,
  StockSourceError,
  type StockRange,
} from "@/app/lib/stock-source.server";

const SUCCESS_CACHE_HEADERS = {
  "Cache-Control": "private, no-store",
  "Vercel-CDN-Cache-Control":
    "public, s-maxage=3600, stale-while-revalidate=25200",
};

/** fresh=1 のときに使ってよい Runtime Cache の古さ（today-server-input の cron と同じ20分）。 */
const FRESH_MAX_AGE_MS = 20 * 60 * 1000;
/** fresh=1 の応答は CDN に載せない（Vercel-CDN-Cache-Control を付けない）。 */
const FRESH_HEADERS = { "Cache-Control": "private, no-store" };

export async function GET(request: NextRequest) {
  const tickerParam = request.nextUrl.searchParams.get("ticker");
  if (!tickerParam) {
    return NextResponse.json({ error: "ticker is required" }, { status: 400 });
  }

  const ticker = normalizeStockTicker(tickerParam);
  if (!ticker) {
    return NextResponse.json({ error: "ticker is invalid" }, { status: 400 });
  }
  // 未指定は 1y。未知の値は黙って 1y にせず 400 にする（stock-range.ts）。
  let range: StockRange;
  try {
    range = parseStockRange(request.nextUrl.searchParams.get("range"));
  } catch (error) {
    if (error instanceof InvalidStockRangeError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    throw error;
  }

  // fresh=1: /today が「確定前に取得された行」を見つけた系列だけを取り直すとき（useTodayBrief）。
  // 20分より新しい Runtime Cache があればそれを返し（配信元への負荷を抑える）、無ければ配信元から取る。
  // 応答は CDN にも端末にも載せない。他の画面の取得（fresh なし）の挙動は変えない。
  const fresh = request.nextUrl.searchParams.get("fresh") === "1";

  try {
    if (fresh) {
      const data = await getStockData(ticker, range, { maxAgeMs: FRESH_MAX_AGE_MS });
      return NextResponse.json(data, { headers: FRESH_HEADERS });
    }
    const data = await getStockData(ticker, range);
    return NextResponse.json(data, {
      headers: {
        ...SUCCESS_CACHE_HEADERS,
        "Vercel-Cache-Tag": `stock-prices,stock:${ticker}`,
      },
    });
  } catch (error) {
    if (error instanceof StockSourceError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error("Stock API error:", error);
    return NextResponse.json(
      { error: "Failed to fetch stock data" },
      { status: 500 },
    );
  }
}
