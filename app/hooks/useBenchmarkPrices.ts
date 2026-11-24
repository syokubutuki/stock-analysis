"use client";

import { useEffect, useState } from "react";
import { PricePoint, StockData } from "../lib/types";
import type { PriceSanityReport } from "../lib/price-sanity";

// 指数(ベンチマーク)価格の取得フック。/api/stock から10年分を取得する。
// 複数コンポーネントが同一指数を使うため、モジュール内キャッシュで再取得を避ける。

export interface BenchmarkPrices {
  prices: PricePoint[] | null;
  name: string;
  loading: boolean;
  error: string | null;
  /**
   * 取得時に修復した価格スケール破損。
   *
   * **これを落としてはいけない。** 破損していた 1306.T はベンチマークであって検索対象の
   * 銘柄ではないため、個別分析ページのバナー（＝検索した銘柄の報告）には出てこない。
   * β を見ている画面に開示が無いと、利用者は自分が見ている数値の出自を知れない。
   */
  dataQuality?: PriceSanityReport;
}

export interface CacheEntry {
  prices: PricePoint[];
  name: string;
  dataQuality?: PriceSanityReport;
  /** /api/stock から受け取った時刻（epoch ms）。任意（後方互換）。 */
  fetchedAt?: number;
}

export interface BenchmarkFetchOptions {
  /** モジュール内キャッシュの期限（ミリ秒）。これより古い項目は使わずに取り直す。省略時は期限なし（従来どおり）。 */
  maxAgeMs?: number;
  /** モジュール内キャッシュを通さずに取り直す（実行中の同じ要求があればそれを待つ）。 */
  force?: boolean;
}

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<CacheEntry>>();

/** フック外（複数銘柄の一括取得など）からも同じキャッシュを共有して使う。 */
export function fetchBenchmarkPrices(ticker: string, options?: BenchmarkFetchOptions): Promise<CacheEntry> {
  return fetchBench(ticker, options);
}

async function fetchBench(ticker: string, options?: BenchmarkFetchOptions): Promise<CacheEntry> {
  const cached = cache.get(ticker);
  const expired =
    options?.force === true ||
    (options?.maxAgeMs !== undefined && (cached?.fetchedAt === undefined || Date.now() - cached.fetchedAt > options.maxAgeMs));
  if (cached && !expired) return cached;
  const existing = inflight.get(ticker);
  if (existing) return existing;
  const p = (async () => {
    const res = await fetch(`/api/stock?ticker=${encodeURIComponent(ticker)}&range=10y`);
    const json = (await res.json()) as StockData & { error?: string };
    if (!res.ok) throw new Error(json.error || "取得失敗");
    const entry: CacheEntry = {
      prices: json.prices ?? [], name: json.name ?? ticker, dataQuality: json.dataQuality, fetchedAt: Date.now(),
    };
    cache.set(ticker, entry);
    return entry;
  })();
  inflight.set(ticker, p);
  try {
    return await p;
  } finally {
    inflight.delete(ticker);
  }
}

interface ResolvedEntry {
  ticker: string;
  prices: PricePoint[] | null;
  name: string;
  error: string | null;
  dataQuality?: PriceSanityReport;
}

export function useBenchmarkPrices(ticker: string): BenchmarkPrices {
  // 解決済みデータは ticker 付きで保持し、setState は非同期(fetch解決時)だけで行う。
  const [entry, setEntry] = useState<ResolvedEntry>(() => {
    const c = cache.get(ticker);
    return { ticker, prices: c?.prices ?? null, name: c?.name ?? ticker, error: null };
  });

  useEffect(() => {
    let cancelled = false;
    fetchBench(ticker)
      .then((e) => {
        if (!cancelled)
          setEntry({ ticker, prices: e.prices, name: e.name, error: null, dataQuality: e.dataQuality });
      })
      .catch((err) => {
        if (!cancelled) setEntry({ ticker, prices: null, name: ticker, error: String(err?.message || err) });
      });
    return () => {
      cancelled = true;
    };
  }, [ticker]);

  // 現在の ticker に対する値を render 中に導出(loading も派生。effect内 setState を避ける)。
  const cached = cache.get(ticker);
  const resolved = entry.ticker === ticker;
  const prices = resolved ? entry.prices : cached?.prices ?? null;
  const name = resolved ? entry.name : cached?.name ?? ticker;
  const error = resolved ? entry.error : null;
  const dataQuality = resolved ? entry.dataQuality : cached?.dataQuality;
  const loading = prices === null && error === null;
  return { prices, name, loading, error, dataQuality };
}

// 主要ベンチマーク指数のプリセット。/api/stock(Yahoo Finance)で取得可能なシンボル。
export const BENCHMARK_PRESETS: { ticker: string; label: string; region: "JP" | "US" }[] = [
  { ticker: "^N225", label: "日経225", region: "JP" },
  { ticker: "1306.T", label: "TOPIX(ETF)", region: "JP" },
  { ticker: "^GSPC", label: "S&P500", region: "US" },
  { ticker: "^IXIC", label: "NASDAQ", region: "US" },
];
