"use client";

// /today（「今日、何かを変える必要があるか」）の取得と計算をまとめるフック。
// 設計書: docs/today-screen-design.md §3・§4.2・§8.3・§9。
//
// 約束:
//   ・価格は usePortfolioData（/api/stock 経由・10y）、参照系列は useBenchmarkSet(["^VIX","KRE"])。
//     Yahoo Finance を直接叩かない（CLAUDE.md）。
//   ・判定に要るもの（保有銘柄の価格・参照系列・判断記録・記録のある銘柄の価格）が揃うまで
//     computeTodayBrief を呼ばない。途中の欠けたデータで「変更なし」「判定不能」を一瞬でも見せないため。
//   ・狙い銘柄は判定に入らないので、保有を先に取り、狙いは保有の取得が終わってから取る。
//     狙いが揃うまでは保有だけで計算し、揃ったら狙いを足して計算し直す（狙いの遅れ・失敗で判定を止めない）。
//   ・ウォッチリストの銘柄コードは yahooSymbolFromTicker で正規化してから使う（「7203」→「7203.T」）。
//     保存値そのものは書き換えない。
//   ・モジュール内キャッシュは TODAY_MEM_MAX_AGE_MS で切る。タブを開いたまま日をまたいだときに、
//     古い価格で判定を出さないため（IndexedDB の8時間の層と CDN の層は変えない）。
//   ・時刻の出どころは1回の計算につき1つ（ここで作る new Date()）。計算層は Date.now() を呼ばない。
//   ・配信元の取得時刻（StockData.sourceFetchedAt）を系列ごとに計算層へ渡す。計算層が「確定前に取得された行」や
//     「取得時刻が分からない系列」を報告したら、判定に使う系列だけを `/api/stock?fresh=1` で1回だけ取り直す
//     （§8.4。他の画面の取得とキャッシュの挙動は変えない）。
//   ・判断記録の読み出しに失敗したら records: null と理由。0件（[]）に落とさない（§5.1 補足）。
//   ・/today の基準・履歴・現金は「確認した」と現金の入力のときだけ書く。開いただけ・再読み込みしただけでは
//     書かない（§9.1）。書き込みの例外は握りつぶさず、呼び出し側へ理由として返す。
//     ただし判断記録の読み出し（createDecisionRecordStore().load()）は /decision と同じく、開いただけで
//     所有者の確認を行い、端末に退避されている未送信の記録・追記をサーバーへ送り、端末の退避を更新する。
//     store に送らずに読むだけの手段は無い。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchStockFresh, usePortfolioData, type FetchedStock } from "./usePortfolioData";
import { useBenchmarkSet } from "./useBenchmarkSet";
import { fetchBenchmarkPrices, type CacheEntry } from "./useBenchmarkPrices";
import { effectiveKind, getWatchlist, type WatchKind, type WatchlistItem } from "../lib/watchlist";
import { yahooSymbolFromTicker } from "../lib/instrument-resolver";
import { computeTodayBrief, refetchKey, refetchTargets } from "../lib/today-brief";
import {
  TODAY_BASELINE_KEY,
  TODAY_LOG_KEY,
  PORTFOLIO_CASH_KEY,
  appendLog,
  readBaseline,
  readCash,
  readLog,
  saveBaseline,
  setCash,
  type PortfolioCash,
  type StoredRead,
} from "../lib/today-baseline";
import { createDecisionRecordStore } from "../lib/decision-record-store";
import { createTodayLogStore, isTodayAckWrittenError, TodayLogOwnerChangedError, type TodayLogStoreState } from "../lib/today-log-store";
import type { DecisionRecord } from "../lib/decision-records";
import type { PricePoint, StockData } from "../lib/types";
import type { TodayAckRecord, TodayBaseline, TodayBrief, TodayHolding, TodayLogEntry } from "../lib/today-types";

/**
 * 参照系列。^VIX・KRE は退避規則の市場共通の2灯（VIX 比・KRE dd60）に使う。^GSPC は判定に使わず、
 * 米国の休場とみなすときの証人だけに使う（§8.4。^GSPC の取得失敗は判定を止めず、休場とみなさないだけ）。
 */
export const TODAY_BENCHMARKS = ["^VIX", "KRE", "^GSPC"] as const;
const NO_BENCH: readonly string[] = [];

/**
 * /today でモジュール内キャッシュ（価格・参照系列）を使ってよい時間。これを過ぎた値は取り直す。
 * タブが再び表示されたとき、前回の計算からこの時間が過ぎていれば取り直して計算し直す。
 */
export const TODAY_MEM_MAX_AGE_MS = 15 * 60 * 1000;

const OWNER_KEYS = new Set(["decision-records:owner-epoch:v1", "decision-records:active-owner:v1"]);

export type TodayStatus =
  /** ウォッチリストが空 */
  | "empty"
  /** ウォッチリストはあるが保有の登録が無い */
  | "no-holdings"
  | "loading"
  | "ready";

export type AckResult =
  /** baseline: 保存した基準（寄り前の通知 T6 が、サーバーへ送る基準を作るのに使う）。 */
  | { ok: true; ackAt: string; changedTickers: string[]; warning: string | null; baseline: TodayBaseline }
  /**
   * unreadableBaseline: 保存されている基準が読めない（旧形式・壊れた値）ため保存しなかった。
   * 画面で「読めない基準を捨てて新しい基準にする」を明示的に選んだときだけ replaceUnreadable で再度呼ぶ。
   */
  | { ok: false; error: string; unreadableBaseline?: boolean };

export interface AckOptions {
  /** 読めない基準を捨てて、いまの状態を新しい基準にする（利用者が明示的に選んだときだけ）。 */
  replaceUnreadable?: boolean;
}

export type CashResult = { ok: true } | { ok: false; error: string };

/**
 * 確認の履歴のサーバー保存（T4）の表示用。status が ready のときだけ records の件数を数えてよい
 * （loading・error のときの records は空で、「0回」という意味ではない）。
 */
export interface TodayAckLogView {
  status: "loading" | "ready" | "error";
  records: TodayAckRecord[];
  /** server: 今回サーバーで確かめた。local: 端末の保存だけ（理由は reason）。 */
  source: "server" | "local";
  /** 未送信（後で再送する）の件数。 */
  pending: number;
  /** サーバーが受け付けなかった（送れなかった）件数と理由。端末には残っている。pending には入れない。 */
  rejected: number;
  rejectedReasons: string[];
  reason: string | null;
}

const ACK_LOADING: TodayAckLogView = { status: "loading", records: [], source: "local", pending: 0, rejected: 0, rejectedReasons: [], reason: null };
const ackView = (s: TodayLogStoreState): TodayAckLogView => ({ status: "ready", records: s.records, source: s.source, pending: s.pending, rejected: s.rejected, rejectedReasons: s.rejectedReasons, reason: s.reason });

type RecordsState =
  | { status: "loading" }
  | { status: "ok"; records: DecisionRecord[]; confirmedRecordIds: string[]; ownerId: string | null }
  /** localCount: サーバーで確かめられなかったときに端末の退避にある記録の件数（分からなければ null）。 */
  | { status: "error"; error: string; localCount: number | null };

/** 正規化で同じ銘柄になったウォッチリストの行。採用したのは先頭（保有があれば最初の保有）の1行だけ。 */
export interface TodayDuplicateTicker {
  /** 正規化後の銘柄コード。 */
  ticker: string;
  /** ウォッチリストに保存されている表記（保存順）。先頭が採用した行。 */
  raw: string[];
}

export interface TodayBriefState {
  status: TodayStatus;
  /** 取得の進み具合（保有銘柄の価格＋参照系列2本＋判断記録1）。狙い銘柄は含まない。 */
  progress: { done: number; total: number };
  /** 取得中の項目名（「価格」「参照系列」「判断記録」など）。 */
  pending: string[];
  /** 狙い銘柄の価格の取得の進み具合（判定には関係しない）。狙いが無ければ 0/0。 */
  targetProgress: { done: number; total: number };
  /** 狙い銘柄の取得がまだ終わっていない（brief に狙いの退避規則の行がまだ入っていない）。 */
  targetsPending: boolean;
  watchlistCount: number;
  /** 正規化で重なったウォッチリストの行（空なら重なりなし）。 */
  duplicateTickers: TodayDuplicateTicker[];
  holdings: TodayHolding[];
  /**
   * 保有銘柄の直近終値（取得した日足の最後の行の終値。取れていない銘柄はキーが無い）。
   * 寄り前の通知（T6）が構成比（相対株数）を作るためだけに使う。判定には使わない。
   */
  lastCloseByTicker: Record<string, number>;
  brief: TodayBrief | null;
  /** brief を計算したときの now。 */
  computedAt: Date | null;
  /** 計算にかかった時間（ミリ秒）。相関の移動計算の重さを見るため。 */
  computeMs: number | null;
  /**
   * 判定に使った値のうち、いちばん古い**配信元の**取得時刻（StockData.sourceFetchedAt・epoch ms）。
   * 保有銘柄の価格・参照系列・記録のある銘柄の価格が対象。端末が受け取った時刻・IndexedDB に保存した時刻ではない。
   * 取得時刻の分からない値は数えない（brief.priceFetch.unknown に出る）。1つも分からなければ null。
   */
  oldestFetchedAt: number | null;
  baseline: TodayBaseline | null;
  baselineError: string | null;
  cash: PortfolioCash | null;
  cashError: string | null;
  log: TodayLogEntry[];
  logError: string | null;
  /** 判断記録。読み出しに失敗したら null（0件は []）。 */
  records: DecisionRecord[] | null;
  recordsError: string | null;
  /**
   * 層C用（判定には使わない）。records のうち、今回のサーバー応答と端末の内容・受付が一致した記録の id
   * （DecisionStoreState.confirmedRecordIds）。records が null なら []。
   */
  recordsConfirmedIds: string[];
  /** 層C用。records を読み出したときの所有者 id（評価の後に所有者が変わっていないか確かめる）。 */
  recordsOwnerId: string | null;
  /**
   * 層C用。サーバーで確かめられなかったとき（records が null）に、端末の退避にだけある記録の件数。
   * 前向きの件数には入れない。読み出し自体が失敗して数えられないときは null。records があるときも null。
   */
  localOnlyRecordCount: number | null;
  /** 記録のある保有銘柄の StockData（/api/stock の応答そのまま。通貨・dailyTiming を含む）。 */
  stocks: Record<string, StockData>;
  fetchErrors: Record<string, string>;
  benchmarkError: string | null;
  /** 確認の履歴のサーバー保存（T4）。端末だけ・未送信を区別して出すための状態。 */
  ackLog: TodayAckLogView;
  /**
   * 「確認した」。brief.snapshot を基準として保存し、確認の履歴に1件足す。
   * その後サーバーへ送る（非同期）。サーバー保存の失敗は「確認した」自体を失敗にしない（端末に残り、次に開いたときに再送する）。
   */
  acknowledge:(action: "none" | "changed", note: string, opts?: AckOptions) => AckResult;
  /** 現金（円）を保存する。null は未入力に戻す。 */
  onCashChange: (yen: number | null) => CashResult;
  /**
   * 取得し直す。価格・参照系列のモジュール内キャッシュを通さず（IndexedDB の層は通る）、判断記録も読み直す。
   * ページは再読み込みしない。基準は動かさない。
   */
  reload: () => void;
}

const errorText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

interface NormalizedItem {
  item: WatchlistItem;
  /** 正規化後の銘柄コード。 */
  ticker: string;
  kind: WatchKind;
}

/**
 * ウォッチリストの銘柄コードを正規化する。正規化で同じ銘柄が複数行になったら1行だけ採用する。
 * 採用するのは、保有の行があれば最初の保有、無ければ最初の行（先勝ち）。株数は合算しない:
 * 同じ銘柄を表記違いで2回登録したのは入力の重複である可能性が高く、合算するとリスクを2倍に数えうるため。
 */
function normalizeWatchlist(list: readonly WatchlistItem[]): { items: NormalizedItem[]; duplicates: TodayDuplicateTicker[] } {
  const groups = new Map<string, NormalizedItem[]>();
  for (const item of list) {
    const ticker = yahooSymbolFromTicker(item.ticker) ?? item.ticker.trim();
    if (!ticker) continue;
    const row: NormalizedItem = { item, ticker, kind: effectiveKind(item) };
    const g = groups.get(ticker);
    if (g) g.push(row);
    else groups.set(ticker, [row]);
  }
  const items: NormalizedItem[] = [];
  const duplicates: TodayDuplicateTicker[] = [];
  for (const [ticker, g] of groups) {
    const chosen = g.find((r) => r.kind === "held") ?? g[0];
    items.push(chosen);
    if (g.length > 1) duplicates.push({ ticker, raw: [chosen.item.ticker, ...g.filter((r) => r !== chosen).map((r) => r.item.ticker)] });
  }
  return { items, duplicates };
}

function holdingFrom(n: NormalizedItem, fetched: { name?: string; currency?: string } | undefined): TodayHolding {
  const pos = n.item.position;
  const shares = pos && Number.isFinite(pos.shares) && pos.shares > 0 ? pos.shares : null;
  return {
    ticker: n.ticker,
    name: n.item.name || fetched?.name || n.ticker,
    kind: n.kind,
    shares,
    account: pos?.account ?? null,
    currency: fetched?.currency ?? null,
  };
}

const allFetched = (tickers: readonly string[], data: Record<string, unknown>) => tickers.every((t) => data[t] !== undefined);

/** 記録のある銘柄の StockData（/api/stock の応答そのまま）。取れなければ null。fresh は「確定前の取得」の取り直し。 */
async function fetchStockData(ticker: string, fresh: boolean): Promise<StockData | null> {
  try {
    const res = await fetch(`/api/stock?ticker=${encodeURIComponent(ticker)}&range=10y${fresh ? "&fresh=1" : ""}`);
    const json = (await res.json()) as StockData & { error?: string };
    return res.ok && Array.isArray(json.prices) ? json : null;
  } catch {
    return null;
  }
}

/** 「確定前に取得された行」の取り直しの結果（この読み込みの間だけ。reload で捨てる）。 */
interface FreshState {
  /** refreshNonce。違えば無いものとして扱う。 */
  nonce: number;
  /** 取り直しを始めた鍵（refetchKey）。1回だけにするため、終わっても残す。 */
  attempted: string[];
  /** 取り直し中の本数。 */
  inFlight: number;
  held: Record<string, FetchedStock>;
  bench: Record<string, CacheEntry>;
  stocks: Record<string, StockData>;
}
const freshEmpty = (nonce: number): FreshState => ({ nonce, attempted: [], inFlight: 0, held: {}, bench: {}, stocks: {} });

const finiteOrNull = (v: number | undefined): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function useTodayBrief(): TodayBriefState {
  // ページは ssr:false で読み込むので、初回描画から localStorage を読める。
  const [watchlist] = useState<WatchlistItem[]>(() => getWatchlist());
  const [baselineRead, setBaselineRead] = useState<StoredRead<TodayBaseline | null>>(() => readBaseline());
  const [cashRead, setCashRead] = useState<StoredRead<PortfolioCash | null>>(() => readCash());
  const [logRead, setLogRead] = useState<StoredRead<TodayLogEntry[]>>(() => readLog());
  // 取り直しの回数（判断記録と記録のある銘柄の価格の読み直しに使う）。
  const [refreshNonce, setRefreshNonce] = useState(0);

  const { items, duplicates } = useMemo(() => normalizeWatchlist(watchlist), [watchlist]);
  const heldTickers = useMemo(() => items.filter((n) => n.kind === "held").map((n) => n.ticker), [items]);
  const targetTickers = useMemo(() => items.filter((n) => n.kind === "target").map((n) => n.ticker), [items]);
  const hasHeld = heldTickers.length > 0;

  // ── 価格: 保有を先に。狙いは保有の取得が一度終わってから（以後は閉じない） ──
  // 保有が無ければ何も取得しない（判定を出さず登録の案内だけを出すので、Yahoo を叩く理由が無い）。
  const memOpts = useMemo(() => ({ memMaxAgeMs: TODAY_MEM_MAX_AGE_MS }), []);
  const held = usePortfolioData(heldTickers, memOpts);
  const heldPricesDone = hasHeld && !held.loading && allFetched(heldTickers, held.data);
  const [targetsEnabled, setTargetsEnabled] = useState(false);
  if (heldPricesDone && !targetsEnabled) setTargetsEnabled(true);
  const target = usePortfolioData(targetsEnabled ? targetTickers : [], memOpts);
  const targetsDone = targetTickers.length === 0 || (targetsEnabled && !target.loading && allFetched(targetTickers, target.data));

  const benchOpts = useMemo(() => ({ maxAgeMs: TODAY_MEM_MAX_AGE_MS }), []);
  const bench = useBenchmarkSet(hasHeld ? TODAY_BENCHMARKS : NO_BENCH, benchOpts);

  // ── 判断記録（DV-S05）。失敗は null と理由、0件は []。 ──
  const [recordsState, setRecordsState] = useState<RecordsState>({ status: "loading" });
  useEffect(() => {
    if (!hasHeld) return;
    let live = true;
    let store: ReturnType<typeof createDecisionRecordStore>;
    try {
      store = createDecisionRecordStore({ fetch: (...args) => fetch(...args), storage: window.localStorage });
    } catch (e) {
      queueMicrotask(() => { if (live) setRecordsState({ status: "error", error: errorText(e, "判断記録の保存領域を開けません"), localCount: null }); });
      return () => { live = false; };
    }
    store
      .load()
      .then((s) => {
        if (!live) return;
        // サーバーで確かめられなかった読み出し（503・オフライン・端末とサーバーの食い違い）は失敗として扱う。
        // 端末退避だけの一覧を「記録はこれで全部」とみなすと、到達した見直し条件を見落としうるため。
        if (s.source !== "server") setRecordsState({ status: "error", error: s.reason ?? "サーバーで記録を確認できませんでした", localCount: s.records.length });
        else setRecordsState({ status: "ok", records: s.records, confirmedRecordIds: s.confirmedRecordIds ?? [], ownerId: s.ownerId });
      })
      .catch((e: unknown) => {
        if (live) setRecordsState({ status: "error", error: errorText(e, "判断記録を読み込めませんでした"), localCount: null });
      });
    const onStorage = (ev: StorageEvent) => {
      if (ev.key && OWNER_KEYS.has(ev.key)) {
        store.invalidateOwner();
        setRecordsState({ status: "error", error: "判断記録の所有者が変更されました。ページを再読み込みしてください。", localCount: null });
      }
    };
    window.addEventListener("storage", onStorage);
    return () => {
      live = false;
      store.invalidateOwner();
      window.removeEventListener("storage", onStorage);
    };
  }, [hasHeld, refreshNonce]);

  // 他のタブで /today の基準・履歴・現金が書き換わったら読み直す（このフックは読み直すだけで書かない）。
  useEffect(() => {
    const onStorage = (ev: StorageEvent) => {
      if (ev.key === TODAY_BASELINE_KEY) setBaselineRead(readBaseline());
      if (ev.key === TODAY_LOG_KEY) setLogRead(readLog());
      if (ev.key === PORTFOLIO_CASH_KEY) setCashRead(readCash());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  // ── 確認の履歴のサーバー保存（T4）。開いたときに読み、未送信があれば再送する（判断記録の store と同じ）。 ──
  // 所有者のキーは判断記録の store が書く。ここは読むだけで、変わったら読み直す。
  const ackStoreRef = useRef<ReturnType<typeof createTodayLogStore> | null>(null);
  const [ackLogState, setAckLog] = useState<TodayAckLogView>(ACK_LOADING);
  // 直近の「確認した」の送信の結果（読み直しで消えないよう ackLog とは別に持つ）。
  const [ackNote, setAckNote] = useState<string | null>(null);
  const ackLog = useMemo<TodayAckLogView>(
    () => (ackNote ? { ...ackLogState, reason: [ackLogState.reason, ackNote].filter(Boolean).join(" ") } : ackLogState),
    [ackLogState, ackNote],
  );
  const [ackNonce, setAckNonce] = useState(0);
  const ackRetryRef = useRef(0);
  useEffect(() => {
    let live = true;
    let store: ReturnType<typeof createTodayLogStore>;
    try {
      store = createTodayLogStore({ fetch: (...args) => fetch(...args), storage: window.localStorage });
    } catch (e) {
      queueMicrotask(() => { if (live) setAckLog({ ...ACK_LOADING, status: "error", reason: errorText(e, "確認の履歴の保存領域を開けません") }); });
      return () => { live = false; };
    }
    ackStoreRef.current = store;
    store
      .load()
      .then((s) => {
        if (!live) return;
        ackRetryRef.current = 0;
        setAckLog(ackView(s));
      })
      .catch((e: unknown) => {
        if (!live) return;
        // 同じタブの判断記録の store が所有者を更新した直後は、読み直せば揃う。続けて食い違うなら止める。
        if (e instanceof TodayLogOwnerChangedError && ackRetryRef.current < 2) {
          ackRetryRef.current++;
          setAckNonce((n) => n + 1);
          return;
        }
        setAckLog({ ...ACK_LOADING, status: "error", reason: errorText(e, "確認の履歴を読み込めませんでした") });
      });
    const onStorage = (ev: StorageEvent) => {
      if (ev.key && OWNER_KEYS.has(ev.key)) {
        store.invalidateOwner();
        setAckNonce((n) => n + 1);
      }
    };
    window.addEventListener("storage", onStorage);
    return () => {
      live = false;
      store.invalidateOwner();
      if (ackStoreRef.current === store) ackStoreRef.current = null;
      window.removeEventListener("storage", onStorage);
    };
  }, [refreshNonce, ackNonce]);

  // ── 記録のある保有銘柄の StockData（inspectDecisionRecord が要る） ──
  // /decision の作成・点検画面と同じく /api/stock の応答をそのまま使う。凍結時の照合
  // （通貨・dailyTiming・OHLCV）が同じ経路の値で行われるようにするため。
  const recordTickers = useMemo(() => {
    if (recordsState.status !== "ok") return [] as string[];
    const heldSet = new Set(heldTickers);
    const out = new Set<string>();
    for (const r of recordsState.records) {
      const t = r.input.frozen.context.ticker;
      if (heldSet.has(t) && r.input.choice !== "defer") out.add(t);
    }
    return [...out].sort();
  }, [recordsState, heldTickers]);
  const recordKey = recordTickers.join("|");
  const stocksKey = `${recordKey}#${refreshNonce}`;
  const [stocksState, setStocksState] = useState<{ key: string; stocks: Record<string, StockData> } | null>(null);
  useEffect(() => {
    if (!recordKey) return;
    let live = true;
    const list = recordKey.split("|");
    void (async () => {
      const out: Record<string, StockData> = {};
      for (const t of list) {
        const s = await fetchStockData(t, false);
        // 取れなかった銘柄は stocks に入れない。計算層が「点検に要る価格がありません」として未判定に数える。
        if (s) out[t] = s;
      }
      if (live) setStocksState({ key: stocksKey, stocks: out });
    })();
    return () => { live = false; };
  }, [recordKey, stocksKey]);

  // ── 取得の完了判定（判定に要るものだけ。狙いは入れない） ──
  const benchDone = hasHeld && !bench.loading;
  const recordsDone = recordsState.status !== "loading";
  const stocksDone = recordsDone && (recordKey === "" || stocksState?.key === stocksKey);
  const ready = heldPricesDone && benchDone && stocksDone;

  const heldFetched = heldTickers.filter((t) => held.data[t] !== undefined).length;
  const progress = {
    done: heldFetched + bench.done + (recordsDone ? 1 : 0),
    total: heldTickers.length + TODAY_BENCHMARKS.length + 1,
  };
  const pending: string[] = [];
  if (!heldPricesDone) pending.push(`保有銘柄の価格 ${heldFetched}/${heldTickers.length}`);
  if (!benchDone) pending.push(`参照系列（^VIX・KRE・^GSPC） ${bench.done}/${bench.total}`);
  if (!recordsDone) pending.push("判断記録");
  else if (!stocksDone) pending.push("判断記録の銘柄の価格");
  const targetProgress = {
    done: targetsEnabled ? targetTickers.filter((t) => target.data[t] !== undefined).length : 0,
    total: targetTickers.length,
  };

  // 「確定前に取得された行」の取り直し（§8.4）。取り直した値を、保有・参照系列・記録の銘柄の取得結果の上に重ねる。
  const [freshRaw, setFresh] = useState<FreshState>(() => freshEmpty(0));
  // reload（refreshNonce が進む）で前回の取り直しを捨てる。毎回の描画で新しい空の値を作らない（下の useMemo を崩さない）。
  const fresh = useMemo(() => (freshRaw.nonce === refreshNonce ? freshRaw : freshEmpty(refreshNonce)), [freshRaw, refreshNonce]);

  const data = useMemo(() => ({ ...target.data, ...held.data, ...fresh.held }), [target.data, held.data, fresh.held]);

  const holdings = useMemo(() => items.map((n) => holdingFrom(n, data[n.ticker])), [items, data]);

  // 寄り前の通知（T6）用。判定には使わない。
  const lastCloseByTicker = useMemo(() => {
    const out: Record<string, number> = {};
    for (const t of heldTickers) {
      const p = data[t]?.prices;
      const close = p && p.length > 0 ? p[p.length - 1].close : undefined;
      if (typeof close === "number" && Number.isFinite(close) && close > 0) out[t] = close;
    }
    return out;
  }, [heldTickers, data]);

  const fetchErrors = useMemo(() => {
    const out: Record<string, string> = {};
    for (const [t, v] of Object.entries(data)) if (v.error) out[t] = v.error;
    return out;
  }, [data]);

  // 判定に使うのは ^VIX・KRE だけ。^GSPC の失敗は休場の証人が居ないことだけを意味する（計算層が扱う）。
  const failedJudge = bench.failed.filter((t) => t !== "^GSPC");
  const benchmarkError = failedJudge.length > 0 ? `${failedJudge.join("・")} の取得に失敗しました` : null;
  const gspcError = bench.failed.includes("^GSPC") ? "^GSPC の取得に失敗しました" : null;
  const vixEntry = fresh.bench["^VIX"] ?? bench.entries.get("^VIX");
  const kreEntry = fresh.bench.KRE ?? bench.entries.get("KRE");
  const gspcEntry = bench.entries.get("^GSPC");
  const vix = vixEntry?.prices;
  const kre = kreEntry?.prices;

  const records = recordsState.status === "ok" ? recordsState.records : null;
  const recordsError = recordsState.status === "error" ? recordsState.error : null;
  const recordsConfirmedIds = useMemo(() => (recordsState.status === "ok" ? recordsState.confirmedRecordIds : []), [recordsState]);
  const recordsOwnerId = recordsState.status === "ok" ? recordsState.ownerId : null;
  const localOnlyRecordCount = recordsState.status === "error" ? recordsState.localCount : null;
  const stocks = useMemo(
    () => (stocksState && stocksState.key === stocksKey ? { ...stocksState.stocks, ...fresh.stocks } : {}),
    [stocksState, stocksKey, fresh.stocks],
  );
  const baseline = baselineRead.value;

  // 配信元の取得時刻（StockData.sourceFetchedAt）。端末が受け取った時刻（fetchedAt）ではない。
  // 分からない値（旧いキャッシュ・旧いサーバーの応答）は入れない（受け取った時刻で代えると新しく見えすぎる）。
  // そのような系列があることは brief.priceFetch.unknown が画面に出す。
  const oldestFetchedAt = useMemo(() => {
    const times: number[] = [];
    for (const t of heldTickers) {
      const f = finiteOrNull(data[t]?.sourceFetchedAt);
      if (f !== null) times.push(f);
    }
    for (const e of [vixEntry, kreEntry]) {
      const f = finiteOrNull(e?.sourceFetchedAt);
      if (f !== null) times.push(f);
    }
    for (const s of Object.values(stocks)) {
      const f = finiteOrNull(s.sourceFetchedAt);
      if (f !== null) times.push(f);
    }
    return times.length > 0 ? Math.min(...times) : null;
  }, [heldTickers, data, vixEntry, kreEntry, stocks]);

  // 取得層で最終行の終値を補った系列（dataQuality.filledLastClose）。CLAUDE.md「手を入れたことは画面に開示する」。
  const lastCloseFills = useMemo(() => {
    const out: { series: string; time: string; close: number }[] = [];
    const add = (series: string, f: { time: string; close: number } | undefined) => { if (f) out.push({ series, time: f.time, close: f.close }); };
    for (const t of heldTickers) add(t, data[t]?.dataQuality?.filledLastClose);
    add("^VIX", vixEntry?.dataQuality?.filledLastClose);
    add("KRE", kreEntry?.dataQuality?.filledLastClose);
    return out;
  }, [heldTickers, data, vixEntry, kreEntry]);

  // 狙いが揃うまでは保有だけで計算する（狙いは判定に入らない。揃ったら足して計算し直す）。
  const computeHoldings = useMemo(() => (targetsDone ? holdings : holdings.filter((h) => h.kind === "held")), [targetsDone, holdings]);

  const computed = useMemo(() => {
    if (!ready) return null;
    const prices: Record<string, PricePoint[]> = {};
    const priceFetchedAt: Record<string, number | null> = {};
    for (const h of computeHoldings) {
      prices[h.ticker] = data[h.ticker]?.prices ?? [];
      priceFetchedAt[h.ticker] = finiteOrNull(data[h.ticker]?.sourceFetchedAt);
    }
    const now = new Date();
    const t0 = performance.now();
    const brief = computeTodayBrief({
      now,
      holdings: computeHoldings,
      cashYen: cashRead.value?.yen ?? null,
      prices,
      fetchErrors,
      vix: vix ?? [],
      kre: kre ?? [],
      benchmarkError,
      baseline,
      records,
      recordsError,
      stocks,
      sourceFetchedAt: { prices: priceFetchedAt, vix: finiteOrNull(vixEntry?.sourceFetchedAt), kre: finiteOrNull(kreEntry?.sourceFetchedAt) },
      // 休場の証人。^GSPC が未取得・失敗なら空（計算層は休場とみなさない）。
      gspc: gspcEntry?.prices ?? [],
      gspcError,
      pendingLastBar: { "^VIX": vixEntry?.pendingLastBar?.time ?? null, KRE: kreEntry?.pendingLastBar?.time ?? null, "^GSPC": gspcEntry?.pendingLastBar?.time ?? null },
      lastCloseFills,
    });
    return { brief, now, ms: performance.now() - t0 };
  }, [ready, computeHoldings, data, cashRead, fetchErrors, vix, kre, vixEntry, kreEntry, gspcEntry, gspcError, lastCloseFills, benchmarkError, baseline, records, recordsError, stocks]);

  // ── 「確定前に取得された行」と取得時刻の分からない系列を、`/api/stock?fresh=1` で1回だけ取り直す（§8.4） ──
  // 取り直すまで判定を見せない（場中の値で出した「変更なし」を一瞬でも見せないため）。取り直しても確定前なら、
  // 計算層が理由（「◯◯ の価格は確定前に取得されたもの」）を出したまま止まる。reload で鍵を捨てて、もう1回だけ試す。
  const attemptedSet = useMemo(() => new Set(fresh.attempted), [fresh.attempted]);
  const toRefetch = useMemo(() => refetchTargets(computed?.brief.priceFetch, attemptedSet), [computed, attemptedSet]);
  const refetchKeyList = toRefetch.map(refetchKey).join("|");
  useEffect(() => {
    if (toRefetch.length === 0) return;
    const nonce = refreshNonce;
    const keys = toRefetch.map(refetchKey);
    queueMicrotask(() => {
      setFresh((prev) => {
        const base = prev.nonce === nonce ? prev : freshEmpty(nonce);
        return { ...base, attempted: [...base.attempted, ...keys], inFlight: base.inFlight + toRefetch.length };
      });
      for (const r of toRefetch) {
        void (async () => {
          let patch: Partial<Pick<FreshState, "held" | "bench" | "stocks">> = {};
          if (r.role === "held") {
            const s = await fetchStockFresh(r.series);
            // 取り直しに失敗したら元の値のまま（計算層が理由を出す）。失敗の値で上書きしない。
            if (!s.error && s.prices.length > 0) patch = { held: { [r.series]: s } };
          } else if (r.role === "benchmark") {
            try {
              patch = { bench: { [r.series]: await fetchBenchmarkPrices(r.series, { fresh: true }) } };
            } catch {
              // 元の値のまま
            }
          } else if (r.role === "record") {
            const s = await fetchStockData(r.series, true);
            if (s) patch = { stocks: { [r.series]: s } };
          }
          setFresh((prev) => {
            if (prev.nonce !== nonce) return prev;
            return {
              ...prev,
              inFlight: Math.max(0, prev.inFlight - 1),
              held: { ...prev.held, ...patch.held },
              bench: { ...prev.bench, ...patch.bench },
              stocks: { ...prev.stocks, ...patch.stocks },
            };
          });
        })();
      }
    });
    // toRefetch は refetchKeyList が同じなら同じ中身
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refetchKeyList, refreshNonce]);
  const refetching = toRefetch.length > 0 || fresh.inFlight > 0;

  const brief = refetching ? null : computed?.brief ?? null;
  if (refetching) pending.push("確定前に取得された価格の取り直し");

  const acknowledge = useCallback(
    (action: "none" | "changed", note: string, opts?: AckOptions): AckResult => {
      if (!brief || !brief.snapshot) return { ok: false, error: "判定が出ていないため、基準として保存できません。" };
      // 履歴が壊れていて読めないときは、基準も動かさない（片方だけ進むと記録が食い違う）。
      const logNow = readLog();
      if (logNow.error) return { ok: false, error: `確認の履歴を読めないため保存しませんでした。${logNow.error}` };
      // 保存されている基準が読めない（旧形式・壊れた値）ときは、黙って上書きしない。保存層も同じ条件で拒むが、
      // 画面で「捨てて新しくする」の選択肢を出すために、ここで先に見分ける。
      const current = readBaseline();
      if (current.error && !opts?.replaceUnreadable) {
        return { ok: false, unreadableBaseline: true, error: `保存されている基準を読めないため、上書きしませんでした。${current.error}` };
      }
      const now = new Date();
      let saved: TodayBaseline;
      try {
        saved = saveBaseline(brief.snapshot, now, opts?.replaceUnreadable ? { replaceUnreadable: true } : undefined);
      } catch (e) {
        return { ok: false, error: `基準を保存できませんでした。${errorText(e, "")}` };
      }
      setBaselineRead({ value: saved, error: null });
      const trimmed = note.trim();
      const entry: TodayLogEntry = {
        // T4: サーバーへ送る確認と同じ id。旧い履歴の取り込みで重複させないため。
        // randomUUID の無い環境（非セキュアな接続）では id を付けない（「確認した」自体は止めない）。
        ...(typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? { id: crypto.randomUUID() } : {}),
        ackAt: saved.ackAt,
        decisionDate: brief.snapshot.decisionDate,
        verdict: brief.verdict,
        changes: brief.changes,
        action,
        ...(trimmed ? { note: trimmed } : {}),
      };
      const changedTickers = [...new Set(brief.changes.flatMap((c) => ("ticker" in c ? [c.ticker] : [])))];
      // サーバーへ送る（T4）。基準は保存済みなので、ここでの失敗は「確認した」を失敗にしない。
      // store は先に端末の bucket に書いてから送る。503・オフラインなら端末に残り、次に開いたときに再送する。
      const ackStore = ackStoreRef.current;
      if (ackStore) {
        ackStore
          .create(entry, { briefVersion: saved.briefVersion, provisional: brief.provisional !== null })
          .then((s) => {
            setAckNote(null);
            setAckLog(ackView(s));
          })
          .catch((e: unknown) => {
            if (isTodayAckWrittenError(e)) {
              // 端末の保存には書けている（例: 送信の途中で所有者が変わった）。読み直して件数に入れる。
              setAckNote(`今回の確認は端末に保存しましたが、送信を中断しました（${errorText(e, "理由不明")}）。次に開いたときに送ります。`);
              setAckNonce((n) => n + 1);
            } else {
              setAckNote(`今回の確認は記録サーバー用の端末保存に書けず、下の件数に入っていません（この端末の旧い履歴には残ります）。理由: ${errorText(e, "不明")}`);
            }
          });
      } else {
        setAckNote("確認の履歴の保存先を開けていないため、今回の確認は下の件数に入っていません（この端末の旧い履歴にだけ残ります）。");
      }
      try {
        setLogRead({ value: appendLog(entry), error: null });
      } catch (e) {
        setLogRead(readLog());
        return { ok: true, ackAt: saved.ackAt, changedTickers, warning: `基準は保存しましたが、確認の履歴に追記できませんでした。${errorText(e, "")}`, baseline: saved };
      }
      return { ok: true, ackAt: saved.ackAt, changedTickers, warning: null, baseline: saved };
    },
    [brief],
  );

  const onCashChange = useCallback((yen: number | null): CashResult => {
    try {
      const v = setCash(yen, new Date());
      setCashRead({ value: v, error: null });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: errorText(e, "現金を保存できませんでした。") };
    }
  }, []);

  // 取り直し: モジュール内キャッシュを通さずに価格・参照系列を取り、判断記録と記録の銘柄の価格も読み直す。
  const heldReload = held.reload;
  const targetReload = target.reload;
  const benchReload = bench.reload;
  const reload = useCallback(() => {
    setRecordsState({ status: "loading" });
    setRefreshNonce((n) => n + 1);
    heldReload();
    targetReload();
    benchReload();
  }, [heldReload, targetReload, benchReload]);

  // タブが再び表示されたとき、前回の計算から TODAY_MEM_MAX_AGE_MS を過ぎていれば取り直す。
  const computedAtRef = useRef<number | null>(null);
  const reloadRef = useRef(reload);
  useEffect(() => {
    computedAtRef.current = computed ? computed.now.getTime() : computedAtRef.current;
    reloadRef.current = reload;
  }, [computed, reload]);
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      const at = computedAtRef.current;
      if (at !== null && Date.now() - at > TODAY_MEM_MAX_AGE_MS) {
        computedAtRef.current = null; // 取り直しの途中で二重に走らせない
        reloadRef.current();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);

  const status: TodayStatus = watchlist.length === 0 ? "empty" : !hasHeld ? "no-holdings" : brief ? "ready" : "loading";

  return {
    status,
    progress,
    pending,
    targetProgress,
    targetsPending: !targetsDone,
    watchlistCount: watchlist.length,
    duplicateTickers: duplicates,
    holdings,
    lastCloseByTicker,
    brief,
    computedAt: computed?.now ?? null,
    computeMs: computed?.ms ?? null,
    oldestFetchedAt,
    baseline,
    baselineError: baselineRead.error,
    cash: cashRead.value,
    cashError: cashRead.error,
    log: logRead.value,
    logError: logRead.error,
    ackLog,
    records,
    recordsError,
    recordsConfirmedIds,
    recordsOwnerId,
    localOnlyRecordCount,
    stocks,
    fetchErrors,
    benchmarkError,
    acknowledge,
    onCashChange,
    reload,
  };
}
