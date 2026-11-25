"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { PricePoint, StockData } from "../lib/types";
import { getCached, putCached, DEFAULT_TTL_MS } from "../lib/price-cache";
import type { PriceSanityReport } from "../lib/price-sanity";

export interface FetchedStock {
  prices: PricePoint[];
  name: string;
  error?: string;
  /**
   * 取得時に修復した価格スケール破損（app/lib/price-sanity.ts）。
   * キャッシュ命中時は付かない（＝修復済みデータであることは版で保証され、報告だけが落ちる）。
   */
  dataQuality?: PriceSanityReport;
  /**
   * 価格の通貨（/api/stock の StockData.currency）。任意（後方互換）。
   * 通貨を保存する前のキャッシュ項目や、別経路（universe-fetch）で入れたキャッシュには無い。
   */
  currency?: string;
  /**
   * この価格を /api/stock から受け取った時刻（epoch ms）。IndexedDB から読んだときは保存時の時刻。
   * 任意（後方互換）。取得に失敗した項目には無い。
   */
  fetchedAt?: number;
  /**
   * サーバーが配信元から取得した時刻（StockData.sourceFetchedAt）。任意（後方互換）。
   * fetchedAt（端末が受け取った時刻）と違い、Runtime Cache・CDN を経ても元の取得時刻のまま。
   */
  sourceFetchedAt?: number;
}

export type PortfolioData = Record<string, FetchedStock>;

export interface PortfolioDataOptions {
  /**
   * セッション内メモリキャッシュの期限（ミリ秒）。この時間より前にメモリへ入れた項目は使わずに取り直す
   * （IndexedDB の8時間の層は変えない）。省略時は従来どおり期限なし（/portfolio などの既存の挙動）。
   */
  memMaxAgeMs?: number;
}

const CONCURRENCY = 4;

// セッション内メモリキャッシュ(同一銘柄の再取得を避ける)。cachedAt はメモリへ入れた時刻（期限の判定用）。
const memCache = new Map<string, { value: FetchedStock; cachedAt: number }>();

async function fetchOne(ticker: string, memMaxAgeMs?: number): Promise<FetchedStock> {
  // L1: セッション内メモリ
  const cached = memCache.get(ticker);
  if (cached && (memMaxAgeMs === undefined || Date.now() - cached.cachedAt <= memMaxAgeMs)) return cached.value;
  // L2: IndexedDB(ページ再読込を跨ぐ永続キャッシュ・TTL内なら Yahoo を叩かない)
  const idb = await getCached(ticker, DEFAULT_TTL_MS);
  if (idb) {
    const result: FetchedStock = {
      prices: idb.prices, name: idb.name, dataQuality: idb.dataQuality,
      ...(typeof idb.currency === "string" && idb.currency ? { currency: idb.currency } : {}),
      fetchedAt: idb.fetchedAt,
      ...(typeof idb.sourceFetchedAt === "number" ? { sourceFetchedAt: idb.sourceFetchedAt } : {}),
    };
    memCache.set(ticker, { value: result, cachedAt: Date.now() });
    return result;
  }
  // L3: Yahoo 実取得
  return fetchFromApi(ticker, false);
}

async function fetchFromApi(ticker: string, fresh: boolean): Promise<FetchedStock> {
  try {
    const res = await fetch(`/api/stock?ticker=${encodeURIComponent(ticker)}&range=10y${fresh ? "&fresh=1" : ""}`);
    const json = (await res.json()) as StockData & { error?: string };
    if (!res.ok) {
      return { prices: [], name: ticker, error: json.error || "取得失敗" };
    }
    const result: FetchedStock = {
      prices: json.prices ?? [],
      name: json.name ?? ticker,
      dataQuality: json.dataQuality,
      ...(typeof json.currency === "string" && json.currency ? { currency: json.currency } : {}),
      fetchedAt: Date.now(),
      ...(typeof json.sourceFetchedAt === "number" && Number.isFinite(json.sourceFetchedAt) ? { sourceFetchedAt: json.sourceFetchedAt } : {}),
    };
    memCache.set(ticker, { value: result, cachedAt: Date.now() });
    if (result.prices.length > 0) void putCached(ticker, result.name, result.prices, result.dataQuality, result.currency, result.sourceFetchedAt);
    return result;
  } catch {
    return { prices: [], name: ticker, error: "通信エラー" };
  }
}

/**
 * メモリ・IndexedDB を通さず `/api/stock?fresh=1` で取り直す（/today が「確定前に取得された行」を見つけた系列だけ）。
 * 取れた値でメモリと IndexedDB の項目を上書きする。失敗したら error 付きの値を返し、キャッシュは触らない。
 */
export function fetchStockFresh(ticker: string): Promise<FetchedStock> {
  return fetchFromApi(ticker, true);
}

// 同時実行数を制限しながら全ティッカーを取得する。
export function usePortfolioData(tickers: string[], options?: PortfolioDataOptions) {
  const [data, setData] = useState<PortfolioData>({});
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const runIdRef = useRef(0);
  const memMaxAgeMs = options?.memMaxAgeMs;

  const load = useCallback(async (list: string[]) => {
    const runId = ++runIdRef.current;
    if (list.length === 0) {
      setData({});
      setProgress({ done: 0, total: 0 });
      setLoading(false);
      return;
    }
    setLoading(true);
    setProgress({ done: 0, total: list.length });

    const result: PortfolioData = {};
    let done = 0;
    const queue = [...list];

    async function worker() {
      while (queue.length > 0) {
        const t = queue.shift()!;
        const r = await fetchOne(t, memMaxAgeMs);
        if (runId !== runIdRef.current) return; // 新しい読み込みが始まったら破棄
        result[t] = r;
        done++;
        setProgress({ done, total: list.length });
        setData({ ...result });
      }
    }

    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, list.length) }, worker)
    );
    if (runId === runIdRef.current) setLoading(false);
  }, [memMaxAgeMs]);

  useEffect(() => {
    queueMicrotask(() => { void load(tickers); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tickers.join(",")]);

  // メモリキャッシュを通さずに取り直す（IndexedDB の層は通る）。
  const reload = useCallback(() => {
    tickers.forEach((t) => memCache.delete(t));
    load(tickers);
  }, [tickers, load]);

  return { data, loading, progress, reload };
}
