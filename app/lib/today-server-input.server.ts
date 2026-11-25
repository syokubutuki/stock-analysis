// /today の寄り前の通知（T6）: サーバーで computeTodayBrief の入力（TodayInput）を組み立てる。
// 端末の組み立て（app/hooks/useTodayBrief.ts）をサーバーで再現する。
//
// 約束:
//   ・価格は getStockData（修復 repairPriceGlitches を通る唯一の入口）だけ。依存として注入し、
//     既定の配線は cron の route（app/api/cron/today/route.ts）が行う。このファイルは server-only を
//     読み込まない（テストからネットワーク・DB に出ずに読むため）。
//   ・同じ実行の中では ticker ごとに1回だけ取る（複数の所有者で共有するメモ）。同時に走る取得は4本まで。
//   ・取得の失敗は fetchErrors / benchmarkError に入れ、古い値に黙って落とさない（cron は noStaleFallback）。
//   ・判断記録の読み出しの失敗は records: null と理由（0件 [] と区別する）。
//   ・金額は扱わない。株数は端末が送った相対株数（構成比だけが残る値）、現金は null。
//   ・基準の holdingsKey は、相対株数で作った holdings から作り直す（端末は実株数を含む値を空にして送る）。

import { holdingsKey } from "./today-brief";
import type { DecisionRecord } from "./decision-records";
import type { StockData, PricePoint } from "./types";
import type { TodayHolding, TodayInput } from "./today-types";
import type { TodayPushSnapshotInput } from "./today-push-types";

/** 判定に使う参照系列（useTodayBrief.ts の TODAY_BENCHMARKS のうち ^VIX・KRE）。 */
export const SERVER_TODAY_BENCHMARKS = ["^VIX", "KRE"] as const;
/**
 * 米国の休場とみなすときの証人（§8.4）。判定には使わず、取得に失敗しても判定を止めない（休場とみなさないだけ）。
 * today-push-cron.ts の tickersOf（銘柄の種類の上限の数え方）は、参照系列と一緒にこれも数える。
 */
export const SERVER_TODAY_WITNESSES = ["^GSPC"] as const;
/** cron で Runtime Cache を使ってよい古さ（場中に入ったキャッシュを引け後の終値として使わない）。 */
export const TODAY_PUSH_PRICE_MAX_AGE_MS = 20 * 60 * 1000;
/** 同時に走らせる価格取得の本数。 */
export const TODAY_PUSH_FETCH_CONCURRENCY = 4;

export type StockFetchResult = { ok: true; data: StockData } | { ok: false; error: string };

/** ticker → 取得結果のメモ。1回の cron 実行の中で、所有者をまたいで共有する。 */
export interface StockMemo {
  get(ticker: string): Promise<StockFetchResult>;
  /** 実際に取りに行った回数（テスト用）。 */
  readonly fetchCount: number;
}

/**
 * fetchStock は失敗を投げる関数（cron の既定は getStockData(t, "10y", { maxAgeMs: 20分, noStaleFallback: true })）。
 * 例外の文面は内部の情報を含みうるので、既知の形（Error の message）だけを短く切って理由にする。
 */
export function createStockMemo(fetchStock: (ticker: string) => Promise<StockData>, concurrency = TODAY_PUSH_FETCH_CONCURRENCY): StockMemo {
  const memo = new Map<string, Promise<StockFetchResult>>();
  let active = 0;
  let count = 0;
  const queue: (() => void)[] = [];
  const acquire = () => new Promise<void>((resolve) => {
    if (active < concurrency) { active++; resolve(); } else queue.push(() => { active++; resolve(); });
  });
  const release = () => { active--; queue.shift()?.(); };
  return {
    get(ticker) {
      const hit = memo.get(ticker);
      if (hit) return hit;
      const p = (async (): Promise<StockFetchResult> => {
        await acquire();
        count++;
        try {
          const data = await fetchStock(ticker);
          if (!data || !Array.isArray(data.prices)) return { ok: false, error: "価格の形式が不正です" };
          return { ok: true, data };
        } catch (e) {
          const msg = e instanceof Error && e.message ? e.message.slice(0, 200) : "価格を取得できませんでした";
          return { ok: false, error: msg };
        } finally {
          release();
        }
      })();
      memo.set(ticker, p);
      return p;
    },
    get fetchCount() { return count; },
  };
}

export interface ServerTodayInputDeps {
  stocks: StockMemo;
  /** decisionRecordRepository.list(ownerId)。失敗は投げる。 */
  listRecords: (ownerId: string) => Promise<DecisionRecord[]>;
}

export interface BuildServerTodayInputArgs {
  ownerId: string;
  snapshot: TodayPushSnapshotInput;
  now: Date;
  deps: ServerTodayInputDeps;
}

export async function buildServerTodayInput({ ownerId, snapshot, now, deps }: BuildServerTodayInputArgs): Promise<TodayInput> {
  const tickers = snapshot.holdings.map((h) => h.ticker);
  const [priceResults, benchResults, recordsResult] = await Promise.all([
    Promise.all(tickers.map((t) => deps.stocks.get(t))),
    Promise.all([...SERVER_TODAY_BENCHMARKS, ...SERVER_TODAY_WITNESSES].map((t) => deps.stocks.get(t))),
    deps.listRecords(ownerId).then(
      (records) => ({ ok: true as const, records }),
      () => ({ ok: false as const, error: "判断記録をサーバーから読み出せませんでした" }),
    ),
  ]);

  const holdings: TodayHolding[] = [];
  const prices: Record<string, PricePoint[]> = {};
  const priceFetchedAt: Record<string, number | null> = {};
  const fetchErrors: Record<string, string> = {};
  const fetched: Record<string, StockData> = {};
  snapshot.holdings.forEach((h, i) => {
    const r = priceResults[i];
    const data = r.ok ? r.data : null;
    holdings.push({
      ticker: h.ticker,
      name: data?.name || h.ticker,
      kind: "held",
      shares: h.relShares !== null && Number.isFinite(h.relShares) && h.relShares > 0 ? h.relShares : null,
      account: null,
      currency: data?.currency ?? null,
    });
    if (r.ok) { prices[h.ticker] = r.data.prices; fetched[h.ticker] = r.data; priceFetchedAt[h.ticker] = fetchedAtOf(r.data); }
    else { prices[h.ticker] = []; fetchErrors[h.ticker] = r.error; }
  });

  const [vixR, kreR, gspcR] = benchResults;
  const failedBench = SERVER_TODAY_BENCHMARKS.filter((_, i) => !benchResults[i].ok);
  const benchmarkError = failedBench.length > 0 ? `${failedBench.join("・")} の取得に失敗しました` : null;

  const records = recordsResult.ok ? recordsResult.records : null;
  const recordsError = recordsResult.ok ? null : recordsResult.error;

  // 記録のある保有銘柄の StockData（見送りは点検しない。useTodayBrief.ts の recordTickers と同じ条件）。
  const stocks: Record<string, StockData> = {};
  if (records) {
    const heldSet = new Set(tickers);
    for (const r of records) {
      const t = r.input.frozen.context.ticker;
      if (heldSet.has(t) && r.input.choice !== "defer" && fetched[t]) stocks[t] = fetched[t];
    }
  }

  return {
    now,
    holdings,
    cashYen: null,
    prices,
    fetchErrors,
    vix: vixR.ok ? vixR.data.prices : [],
    kre: kreR.ok ? kreR.data.prices : [],
    benchmarkError,
    baseline: { ...snapshot.baseline, holdingsKey: holdingsKey(holdings) },
    records,
    recordsError,
    stocks,
    // 端末と同じく、配信元の取得時刻を渡す。20分以内の値でも、確定時刻より前に取った行は計算層が捨てて理由を出す。
    sourceFetchedAt: {
      prices: priceFetchedAt,
      vix: vixR.ok ? fetchedAtOf(vixR.data) : null,
      kre: kreR.ok ? fetchedAtOf(kreR.data) : null,
    },
    gspc: gspcR.ok ? gspcR.data.prices : [],
    gspcError: gspcR.ok ? null : "^GSPC の取得に失敗しました",
    pendingLastBar: {
      "^VIX": vixR.ok ? vixR.data.pendingLastBar?.time ?? null : null,
      KRE: kreR.ok ? kreR.data.pendingLastBar?.time ?? null : null,
      "^GSPC": gspcR.ok ? gspcR.data.pendingLastBar?.time ?? null : null,
    },
    lastCloseFills: [
      ...tickers.flatMap((t) => fillOf(t, fetched[t])),
      ...fillOf("^VIX", vixR.ok ? vixR.data : undefined),
      ...fillOf("KRE", kreR.ok ? kreR.data : undefined),
    ],
  };
}

function fillOf(series: string, d: StockData | undefined): { series: string; time: string; close: number }[] {
  const f = d?.dataQuality?.filledLastClose;
  return f ? [{ series, time: f.time, close: f.close }] : [];
}

function fetchedAtOf(d: StockData): number | null {
  return typeof d.sourceFetchedAt === "number" && Number.isFinite(d.sourceFetchedAt) ? d.sourceFetchedAt : null;
}
