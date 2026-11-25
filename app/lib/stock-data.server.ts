import "server-only";

import { PRICE_PAYLOAD_VERSION } from "./chart-quote";
import { getCache } from "@vercel/functions";
import {
  repairPriceGlitches,
  SANITIZER_VERSION,
  type PriceSanityReport,
} from "./price-sanity";
import { fetchStockSource, type StockRange } from "./stock-source.server";
import type { PricePoint, StockData } from "./types";

const STOCK_CACHE_FRESH_MS = 8 * 60 * 60 * 1000;
const STOCK_CACHE_TTL_SECONDS = 7 * 24 * 60 * 60;
const PRICE_SIGNIFICANT_DIGITS = 8;

interface StockCacheEntry {
  data: StockData;
  fetchedAt: number;
}

const inFlight = new Map<string, Promise<StockData>>();

/** 修復判定後の配信用価格だけを、価格水準によらない有効桁数で縮める。 */
function roundPricePayload(prices: PricePoint[]): PricePoint[] {
  return prices.map((price) => ({
    ...price,
    open: Number(price.open.toPrecision(PRICE_SIGNIFICANT_DIGITS)),
    high: Number(price.high.toPrecision(PRICE_SIGNIFICANT_DIGITS)),
    low: Number(price.low.toPrecision(PRICE_SIGNIFICANT_DIGITS)),
    close: Number(price.close.toPrecision(PRICE_SIGNIFICANT_DIGITS)),
  }));
}

function logSanity(ticker: string, report: PriceSanityReport): void {
  for (const glitch of report.repaired) {
    console.warn(
      `[price-sanity] ${ticker}: repaired ${glitch.from}..${glitch.to} (${glitch.days}d) factor=${glitch.factor}`,
    );
  }
  const removed = report.removedClosedDays ?? [];
  if (removed.length > 0) {
    console.warn(
      `[price-sanity] ${ticker}: removed ${removed.length} row(s) on TSE closed days ` +
        `(${removed[0].time}..${removed[removed.length - 1].time})`,
    );
  }
  for (const suspect of report.sessionSuspects ?? []) {
    if (suspect.kind === "closedDay") {
      console.warn(`[price-sanity] ${ticker}: row with content on TSE closed day ${suspect.time}`);
    }
  }
  if (report.suspects.length > 0) {
    console.warn(
      `[price-sanity] ${ticker}: ${report.suspects.length} unrepaired jump(s) >35%: ` +
        report.suspects
          .map((suspect) => `${suspect.time}:${suspect.logReturn.toFixed(2)}`)
          .join(","),
    );
  }
}

function cacheKey(ticker: string, range: StockRange): string {
  return `v${PRICE_PAYLOAD_VERSION}:s${SANITIZER_VERSION}:timing1:${ticker}:${range}`;
}

function isStockCacheEntry(value: unknown): value is StockCacheEntry {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<StockCacheEntry>;
  return (
    typeof candidate.fetchedAt === "number" &&
    !!candidate.data &&
    Array.isArray(candidate.data.prices)
  );
}

async function fetchAndRepair(ticker: string, range: StockRange): Promise<StockData> {
  // 配信元へ要求を出した時刻。応答の中身はこの時刻以後の配信元の状態なので、「確定時刻より後に取得したか」の
  // 判定（/today）では、応答を受け取った時刻より保守側になる。
  const sourceFetchedAt = Date.now();
  const data = await fetchStockSource(ticker, range);
  const fixed = repairPriceGlitches(data.prices, { ticker });
  logSanity(ticker, fixed.report);
  const deliveredLabels = new Set(fixed.prices.map((price) => price.time));
  return {
    ...data,
    prices: roundPricePayload(fixed.prices),
    ...(data.dailyTiming ? { dailyTiming: { ...data.dailyTiming, sessions: data.dailyTiming.sessions.filter((row) => deliveredLabels.has(row.label)) } } : {}),
    // 取得層で最終行の終値を補ったことは、修復の報告と同じ dataQuality で開示する（補った行が残っているときだけ）。
    dataQuality: data.dataQuality?.filledLastClose && deliveredLabels.has(data.dataQuality.filledLastClose.time)
      ? { ...fixed.report, filledLastClose: data.dataQuality.filledLastClose }
      : fixed.report,
    sourceFetchedAt,
  };
}

/**
 * キャッシュの値に配信元の取得時刻を付ける。sourceFetchedAt を持たない旧いエントリは、書き込んだ時刻
 * （配信元の応答の直後）で代える。どちらも Runtime Cache から返すときに書き換えない（元の取得時刻のまま）。
 */
function withSourceFetchedAt(entry: StockCacheEntry): StockData {
  return typeof entry.data.sourceFetchedAt === "number" ? entry.data : { ...entry.data, sourceFetchedAt: entry.fetchedAt };
}

async function readRuntimeCache(key: string): Promise<StockCacheEntry | null> {
  try {
    const value = await getCache({ namespace: "stock-prices" }).get(key);
    return isStockCacheEntry(value) ? value : null;
  } catch (error) {
    console.warn("[stock-cache] read failed; fetching from source", error);
    return null;
  }
}

/**
 * 配信元から取り直して Runtime Cache に書く。失敗は投げる（古い値への退避は呼び出し側が決める）。
 * 同じ key の取り直しは1本にまとめる。退避の可否を中に持たないので、退避しない呼び出し（cron）が
 * 退避する呼び出しの取り直しに相乗りしても、古い値を受け取ることはない。
 */
async function refreshStockData(key: string, ticker: string, range: StockRange): Promise<StockData> {
  const existing = inFlight.get(key);
  if (existing) return existing;

  const refresh = (async () => {
    const data = await fetchAndRepair(ticker, range);
    try {
      await getCache({ namespace: "stock-prices" }).set(
        key,
        { data, fetchedAt: Date.now() } satisfies StockCacheEntry,
        {
          ttl: STOCK_CACHE_TTL_SECONDS,
          tags: ["stock-prices", `stock:${ticker}`],
          name: "stock-price-history",
        },
      );
    } catch (error) {
      console.warn("[stock-cache] write failed; returning fresh data", error);
    }
    return data;
  })();

  inFlight.set(key, refresh);
  try {
    return await refresh;
  } finally {
    inFlight.delete(key);
  }
}

export interface GetStockDataOptions {
  /**
   * Runtime Cache の値をこの時間（ミリ秒）より古ければ使わずに取り直す。既定は8時間。
   * 場中に入ったキャッシュ（当日足が途中の値）を、引け後に確定した終値として使わないため（/today の cron は20分）。
   */
  maxAgeMs?: number;
  /**
   * true なら、取り直しに失敗したとき古いキャッシュへ退避せず、失敗を投げる。
   * 判定に使う呼び出し（cron）は、古い値を黙って新しい値として扱ってはいけないので true にする。
   */
  noStaleFallback?: boolean;
}

/** Shared repaired-price entry point for Route Handlers and Server Components. */
export async function getStockData(ticker: string, range: StockRange, opts?: GetStockDataOptions): Promise<StockData> {
  const key = cacheKey(ticker, range);
  const maxAgeMs = opts?.maxAgeMs !== undefined && Number.isFinite(opts.maxAgeMs) && opts.maxAgeMs >= 0
    ? opts.maxAgeMs
    : STOCK_CACHE_FRESH_MS;
  const cached = await readRuntimeCache(key);
  if (cached && Date.now() - cached.fetchedAt <= maxAgeMs) {
    return withSourceFetchedAt(cached);
  }
  try {
    return await refreshStockData(key, ticker, range);
  } catch (error) {
    if (cached && !opts?.noStaleFallback) {
      console.warn(`[stock-cache] refresh failed; serving stale ${ticker} ${range}`, error);
      return withSourceFetchedAt(cached);
    }
    throw error;
  }
}
