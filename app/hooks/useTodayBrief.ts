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
//   ・判断記録の読み出しに失敗したら records: null と理由。0件（[]）に落とさない（§5.1 補足）。
//   ・/today の基準・履歴・現金は「確認した」と現金の入力のときだけ書く。開いただけ・再読み込みしただけでは
//     書かない（§9.1）。書き込みの例外は握りつぶさず、呼び出し側へ理由として返す。
//     ただし判断記録の読み出し（createDecisionRecordStore().load()）は /decision と同じく、開いただけで
//     所有者の確認を行い、端末に退避されている未送信の記録・追記をサーバーへ送り、端末の退避を更新する。
//     store に送らずに読むだけの手段は無い。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePortfolioData } from "./usePortfolioData";
import { useBenchmarkSet } from "./useBenchmarkSet";
import { effectiveKind, getWatchlist, type WatchKind, type WatchlistItem } from "../lib/watchlist";
import { yahooSymbolFromTicker } from "../lib/instrument-resolver";
import { computeTodayBrief } from "../lib/today-brief";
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
import type { DecisionRecord } from "../lib/decision-records";
import type { PricePoint, StockData } from "../lib/types";
import type { TodayBaseline, TodayBrief, TodayHolding, TodayLogEntry } from "../lib/today-types";

/** 参照系列。退避規則の市場共通の2灯（VIX 比・KRE dd60）に使う。 */
export const TODAY_BENCHMARKS = ["^VIX", "KRE"] as const;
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
  | { ok: true; ackAt: string; changedTickers: string[]; warning: string | null }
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
  brief: TodayBrief | null;
  /** brief を計算したときの now。 */
  computedAt: Date | null;
  /** 計算にかかった時間（ミリ秒）。相関の移動計算の重さを見るため。 */
  computeMs: number | null;
  /**
   * 判定に使った値のうち、いちばん古い取得時刻（epoch ms）。保有銘柄の価格・参照系列・記録のある銘柄の価格が対象。
   * IndexedDB から読んだ価格は保存した時刻。取得時刻の分からない値しか無ければ null。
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
  /** 「確認した」。brief.snapshot を基準として保存し、確認の履歴に1件足す。 */
  acknowledge: (action: "none" | "changed", note: string, opts?: AckOptions) => AckResult;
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
  const [stocksState, setStocksState] = useState<{ key: string; stocks: Record<string, StockData>; fetchedAt: number } | null>(null);
  useEffect(() => {
    if (!recordKey) return;
    let live = true;
    const list = recordKey.split("|");
    void (async () => {
      const out: Record<string, StockData> = {};
      let fetchedAt = Number.POSITIVE_INFINITY;
      for (const t of list) {
        try {
          const res = await fetch(`/api/stock?ticker=${encodeURIComponent(t)}&range=10y`);
          const json = (await res.json()) as StockData & { error?: string };
          if (res.ok && Array.isArray(json.prices)) {
            out[t] = json;
            fetchedAt = Math.min(fetchedAt, Date.now());
          }
        } catch {
          // 取れなかった銘柄は stocks に入れない。計算層が「点検に要る価格がありません」として未判定に数える。
        }
      }
      if (live) setStocksState({ key: stocksKey, stocks: out, fetchedAt });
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
  if (!benchDone) pending.push(`参照系列（^VIX・KRE） ${bench.done}/${bench.total}`);
  if (!recordsDone) pending.push("判断記録");
  else if (!stocksDone) pending.push("判断記録の銘柄の価格");
  const targetProgress = {
    done: targetsEnabled ? targetTickers.filter((t) => target.data[t] !== undefined).length : 0,
    total: targetTickers.length,
  };

  const data = useMemo(() => ({ ...target.data, ...held.data }), [target.data, held.data]);

  const holdings = useMemo(() => items.map((n) => holdingFrom(n, data[n.ticker])), [items, data]);

  const fetchErrors = useMemo(() => {
    const out: Record<string, string> = {};
    for (const [t, v] of Object.entries(data)) if (v.error) out[t] = v.error;
    return out;
  }, [data]);

  const benchmarkError = bench.failed.length > 0 ? `${bench.failed.join("・")} の取得に失敗しました` : null;
  const vix = bench.entries.get("^VIX")?.prices;
  const kre = bench.entries.get("KRE")?.prices;

  const records = recordsState.status === "ok" ? recordsState.records : null;
  const recordsError = recordsState.status === "error" ? recordsState.error : null;
  const recordsConfirmedIds = useMemo(() => (recordsState.status === "ok" ? recordsState.confirmedRecordIds : []), [recordsState]);
  const recordsOwnerId = recordsState.status === "ok" ? recordsState.ownerId : null;
  const localOnlyRecordCount = recordsState.status === "error" ? recordsState.localCount : null;
  const stocks = useMemo(() => (stocksState && stocksState.key === stocksKey ? stocksState.stocks : {}), [stocksState, stocksKey]);
  const baseline = baselineRead.value;

  const oldestFetchedAt = useMemo(() => {
    const times: number[] = [];
    for (const t of heldTickers) {
      const f = held.data[t]?.fetchedAt;
      if (f !== undefined) times.push(f);
    }
    for (const e of bench.entries.values()) if (e.fetchedAt !== undefined) times.push(e.fetchedAt);
    if (stocksState && stocksState.key === stocksKey && Number.isFinite(stocksState.fetchedAt)) times.push(stocksState.fetchedAt);
    return times.length > 0 ? Math.min(...times) : null;
  }, [heldTickers, held.data, bench.entries, stocksState, stocksKey]);

  // 狙いが揃うまでは保有だけで計算する（狙いは判定に入らない。揃ったら足して計算し直す）。
  const computeHoldings = useMemo(() => (targetsDone ? holdings : holdings.filter((h) => h.kind === "held")), [targetsDone, holdings]);

  const computed = useMemo(() => {
    if (!ready) return null;
    const prices: Record<string, PricePoint[]> = {};
    for (const h of computeHoldings) prices[h.ticker] = data[h.ticker]?.prices ?? [];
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
    });
    return { brief, now, ms: performance.now() - t0 };
  }, [ready, computeHoldings, data, cashRead, fetchErrors, vix, kre, benchmarkError, baseline, records, recordsError, stocks]);

  const brief = computed?.brief ?? null;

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
        ackAt: saved.ackAt,
        decisionDate: brief.snapshot.decisionDate,
        verdict: brief.verdict,
        changes: brief.changes,
        action,
        ...(trimmed ? { note: trimmed } : {}),
      };
      const changedTickers = [...new Set(brief.changes.flatMap((c) => ("ticker" in c ? [c.ticker] : [])))];
      try {
        setLogRead({ value: appendLog(entry), error: null });
      } catch (e) {
        setLogRead(readLog());
        return { ok: true, ackAt: saved.ackAt, changedTickers, warning: `基準は保存しましたが、確認の履歴に追記できませんでした。${errorText(e, "")}` };
      }
      return { ok: true, ackAt: saved.ackAt, changedTickers, warning: null };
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
