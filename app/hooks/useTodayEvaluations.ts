"use client";

// /today 層C の事後評価（DV-S06）の取得。採点・集計は書かない。
// 流れは /decision/records（DecisionEvaluationPanel）と同じ:
//   記録 → 銘柄ごとに /api/stock?ticker=…&range=10y → 所有者の再確認 → evaluateDecisionRecord → aggregateDecisionEvaluations。
//
// 約束:
//   ・enabled（層Cを開いた）になって初めて取得する。閉じたままなら /api/stock を1本も叩かない。
//   ・価格は /api/stock 経由だけ（CLAUDE.md）。useTodayBrief がすでに持つ StockData は再取得しない。
//   ・同時接続は usePortfolioData と同じ 4。
//   ・時刻は1回の評価につき1つ。価格をすべて取り終えた後に new Date() を1回だけ作り、全記録に渡す
//     （DecisionEvaluationPanel と同じく取得後の時刻。取得前の時刻を使うと、価格の取得時刻が now より後になり
//      evaluateDecisionRecord が「凍結後の価格取得時刻を確認できません」として前向きから外してしまう）。
//   ・serverConfirmed は DecisionStoreState.confirmedRecordIds から渡す（DecisionEvaluationPanel と同じ）。
//   ・取得の後に所有者が変わっていたら結果を捨てる（DecisionEvaluationPanel と同じ再確認）。

import { useCallback, useEffect, useMemo, useState } from "react";
import { aggregateDecisionEvaluations, evaluateDecisionRecord, type DecisionEvaluation, type EvaluationCohort } from "../lib/decision-evaluation";
import type { DecisionRecord } from "../lib/decision-records";
import type { StockData } from "../lib/types";
import { evaluationTickers } from "../lib/today-records";

const CONCURRENCY = 4;

export type TodayEvaluationsState =
  | { status: "idle" }
  | { status: "loading"; done: number; total: number }
  | {
      status: "ready";
      now: Date;
      evaluations: DecisionEvaluation[];
      cohorts: EvaluationCohort[];
      /** 価格を取れなかった銘柄と理由（その銘柄の記録は「評価不可」として集計に残る）。 */
      failed: { ticker: string; reason: string }[];
      tickerCount: number;
    }
  | { status: "error"; error: string };

const errorText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

async function fetchStock(ticker: string, signal: AbortSignal): Promise<{ stock: StockData | null; error?: string }> {
  try {
    const res = await fetch(`/api/stock?ticker=${encodeURIComponent(ticker)}&range=10y`, { signal, cache: "no-store" });
    const json = (await res.json()) as StockData & { error?: string };
    if (!res.ok || !Array.isArray(json.prices)) throw new Error(json.error ?? `価格形式不正 HTTP ${res.status}`);
    return { stock: json };
  } catch (e) {
    if (signal.aborted) throw e;
    return { stock: null, error: errorText(e, "価格取得失敗") };
  }
}

export function useTodayEvaluations(opts: {
  enabled: boolean;
  records: DecisionRecord[] | null;
  confirmedRecordIds: string[];
  ownerId: string | null;
  /** useTodayBrief がすでに取得した StockData（保有かつ見送り以外の記録の銘柄）。 */
  stocks: Record<string, StockData>;
}): TodayEvaluationsState & { retry: () => void } {
  const { enabled, records, confirmedRecordIds, ownerId, stocks } = opts;
  // 再試行の回数。「もう一度」で増やすと、同じキーでも取り直す。
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  // 記録・所有者・照合結果が同じなら、閉じて開き直しても取り直さない。
  const key = useMemo(
    () => (records ? `${ownerId ?? ""}|${records.map((r) => r.input.id).join(",")}|${[...confirmedRecordIds].sort().join(",")}` : null),
    [records, ownerId, confirmedRecordIds],
  );
  const [result, setResult] = useState<{ key: string; attempt: number; state: TodayEvaluationsState } | null>(null);

  useEffect(() => {
    if (!enabled || !records || key === null) return;
    // 取り直さないのは、同じキー・同じ試行で評価が出来上がっているときだけ。
    // error は、層Cを開き直す（enabled が入り直す）か retry で取り直す。
    if (result?.key === key && result.attempt === attempt && result.state.status === "ready") return;
    const controller = new AbortController();
    let live = true;
    const set = (state: TodayEvaluationsState) => { if (live) setResult({ key, attempt, state }); };
    const tickers = evaluationTickers(records);
    const need = tickers.filter((t) => !stocks[t]);
    void (async () => {
      const prices = new Map<string, { stock: StockData | null; error?: string }>();
      for (const t of tickers) if (stocks[t]) prices.set(t, { stock: stocks[t] });
      let done = tickers.length - need.length;
      set({ status: "loading", done, total: tickers.length });
      try {
        const queue = [...need];
        const worker = async () => {
          while (queue.length > 0) {
            const t = queue.shift()!;
            prices.set(t, await fetchStock(t, controller.signal));
            done++;
            set({ status: "loading", done, total: tickers.length });
          }
        };
        await Promise.all(Array.from({ length: Math.min(CONCURRENCY, need.length) }, worker));
        // 遅い応答を、所有者が変わった後に見せない（DecisionEvaluationPanel と同じ再確認）。
        if (ownerId) {
          const res = await fetch("/api/ledger/owner", { signal: controller.signal, credentials: "same-origin", cache: "no-store" });
          const current = (await res.json()) as { ownerId?: string };
          if (!res.ok || current.ownerId !== ownerId) {
            set({ status: "error", error: "所有者を再確認できないため評価の結果を破棄しました。ページを再読み込みしてください。" });
            return;
          }
        }
        const now = new Date();
        const confirmed = new Set(confirmedRecordIds);
        const evaluations = records.map((r) => {
          const v = prices.get(r.input.frozen.context.ticker) ?? { stock: null, error: "価格を未取得です" };
          return evaluateDecisionRecord(r, v.stock, now, v.error, { serverConfirmed: confirmed.has(r.input.id) });
        });
        const failed = tickers.flatMap((t) => {
          const v = prices.get(t);
          return v && !v.stock ? [{ ticker: t, reason: v.error ?? "価格取得失敗" }] : [];
        });
        set({ status: "ready", now, evaluations, cohorts: aggregateDecisionEvaluations(records, evaluations), failed, tickerCount: tickers.length });
      } catch (e) {
        if (controller.signal.aborted) return;
        set({ status: "error", error: errorText(e, "評価に失敗しました") });
      }
    })();
    return () => { live = false; controller.abort(); };
    // result は「すでに結果があるか」の確認だけに使う。結果が入るたびに走り直さないよう依存に入れない。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, key, attempt]);

  if (!records || key === null) return { status: "idle", retry };
  // 再試行の直後は前の試行の状態が見えるが、取得の開始時にすぐ loading に置き換わる。
  return result?.key === key ? { ...result.state, retry } : { status: "idle", retry };
}
