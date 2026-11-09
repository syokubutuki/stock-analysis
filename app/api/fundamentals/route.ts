import { NextRequest, NextResponse } from "next/server";
import { getFundamentals } from "@/app/lib/fundamental-data.server";
import { SEC_COMPANIES } from "@/app/lib/fundamental-data";
export const runtime = "nodejs";
export const maxDuration = 90;
export async function GET(request: NextRequest) {
  const ticker = request.nextUrl.searchParams.get("ticker");
  if (!SEC_COMPANIES.some((c) => c.ticker === ticker)) return NextResponse.json({ error: "接続対象はAAPLとMSFTのみです。tickerを指定してください。" }, { status: 400 });
  try {
    const result = await getFundamentals(ticker!);
    return NextResponse.json(result, { status: result.bundle.observations.length ? 200 : 502, headers: { "Cache-Control": "private, no-store" } });
  } catch { return NextResponse.json({ error: "財務取得に失敗しました。時間をおいて再取得するか、権限のあるファイルを取り込んでください。" }, { status: 502 }); }
}
