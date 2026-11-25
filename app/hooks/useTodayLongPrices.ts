"use client";

// /today の「2008年型」に使う長期の日足（2006-01-01〜今日）を、保有銘柄ぶん取得するフック（T5）。
//
//   ・価格は /api/stock?ticker=…&range=long 経由だけ（CLAUDE.md）。修復（repairPriceGlitches）は取得層で済んでいる。
//   ・IndexedDB（price-cache）には入れない。price-cache のキーは ticker だけなので、入れると 10y のエントリを上書きする。
//   ・メモリのキャッシュは usePortfolioData（10y）とは別の Map に持つ。
//   ・同時取得は4本まで。投信は route が 400（投信の長期データは未対応です）を返すので、その理由を errors に入れる。
//   ・判定（computeTodayBrief）には入れない。取得待ちで判定ヘッダー・層Aを止めない。

import { useEffect, useMemo, useRef, useState } from "react";
import { computeCrisis2008 } from "../lib/today-crisis";
import type { TodayCrisis, TodayRisk } from "../lib/today-types";
import type { PriceSanityReport } from "../lib/price-sanity";
import type { PricePoint, StockData } from "../lib/types";

const CONCURRENCY = 4;

type LongResult = { prices: PricePoint[] } | { error: string };

/** 長期データ専用のセッション内メモリキャッシュ（10y の memCache とは別）。失敗は入れない（再訪で取り直す）。 */
const longMemCache = new Map<string, PricePoint[]>();
/** 取得層が長期データに入れた修復の要約（画面に開示する。CLAUDE.md「手を入れたことは画面に開示する」）。 */
const longRepairNotes = new Map<string, string | null>();

function repairNote(ticker: string, q: PriceSanityReport | undefined): string | null {
  if (!q) return null;
  const parts: string[] = [];
  const removed = q.removedClosedDays?.length ?? 0;
  if (removed > 0) parts.push(`東証の休場日の行 ${removed} 行を除去`);
  if (q.repaired.length > 0) parts.push(`価格の桁ずれ ${q.repaired.length} 区間を修復`);
  if (q.suspects.length > 0) parts.push(`修復していない大きな跳び ${q.suspects.length} 件`);
  return parts.length > 0 ? `${ticker}: ${parts.join("・")}` : null;
}

async function fetchLong(ticker: string): Promise<LongResult> {
  const cached = longMemCache.get(ticker);
  if (cached) return { prices: cached };
  try {
    const res = await fetch(`/api/stock?ticker=${encodeURIComponent(ticker)}&range=long`);
    const json = (await res.json()) as Partial<StockData> & { error?: string };
    if (!res.ok) return { error: json.error || `取得失敗（HTTP ${res.status}）` };
    if (!Array.isArray(json.prices)) return { error: "価格の形式が不正です" };
    longRepairNotes.set(ticker, repairNote(ticker, json.dataQuality));
    longMemCache.set(ticker, json.prices);
    return { prices: json.prices };
  } catch {
    return { error: "通信エラー" };
  }
}

export interface TodayLongPrices {
  prices: Record<string, PricePoint[]>;
  errors: Record<string, string>;
  loading: boolean;
  done: number;
  total: number;
}

const NO_TICKERS: readonly string[] = [];

/**
 * 層B の「2008年型」: brief.risk が出た後に、その銘柄の長期データを取り、computeCrisis2008 に通す。
 * risk が null（円建てのリスクを出せない）なら何も取らず null を返す。
 */
export function useTodayCrisis(risk: TodayRisk | null): {
  crisis: TodayCrisis | null;
  progress: { done: number; total: number };
  /** 取得層が長期データに入れた修復（銘柄ごとの1文）。修復が無ければ空。 */
  repairs: string[];
} {
  const long = useTodayLongPrices(risk?.tickers ?? NO_TICKERS);
  const { prices, errors, loading, done, total } = long;
  const crisis = useMemo(
    () =>
      risk
        ? computeCrisis2008({ weights: risk.weights, equityYen: risk.equityYen, mode: risk.mode, longPrices: prices, errors, pending: loading })
        : null,
    [risk, prices, errors, loading],
  );
  const repairs = useMemo(
    () => Object.keys(prices).map((t) => longRepairNotes.get(t) ?? null).filter((s): s is string => s !== null),
    [prices],
  );
  return { crisis, progress: { done, total }, repairs };
}

export function useTodayLongPrices(tickers: readonly string[]): TodayLongPrices {
  const key = [...new Set(tickers)].join(",");
  const [state, setState] = useState<TodayLongPrices & { key: string }>({ key: "", prices: {}, errors: {}, loading: false, done: 0, total: 0 });
  const runRef = useRef(0);

  useEffect(() => {
    const list = key === "" ? [] : key.split(",");
    const run = ++runRef.current;
    const prices: Record<string, PricePoint[]> = {};
    const errors: Record<string, string> = {};
    let done = 0;
    const publish = (loading: boolean) => {
      if (run !== runRef.current) return;
      setState({ key, prices: { ...prices }, errors: { ...errors }, loading, done, total: list.length });
    };
    queueMicrotask(() => publish(list.length > 0));
    if (list.length === 0) return;

    const queue = [...list];
    const worker = async () => {
      while (queue.length > 0) {
        const t = queue.shift()!;
        const r = await fetchLong(t);
        if (run !== runRef.current) return;
        if ("error" in r) errors[t] = r.error;
        else prices[t] = r.prices;
        done++;
        publish(done < list.length);
      }
    };
    void Promise.all(Array.from({ length: Math.min(CONCURRENCY, list.length) }, worker));
  }, [key]);

  // 銘柄の並びが変わった直後（effect が走る前）は、前の銘柄の結果を返さず取得中として返す。
  if (state.key !== key) {
    const total = key === "" ? 0 : key.split(",").length;
    return { prices: {}, errors: {}, loading: total > 0, done: 0, total };
  }
  return { prices: state.prices, errors: state.errors, loading: state.loading, done: state.done, total: state.total };
}
