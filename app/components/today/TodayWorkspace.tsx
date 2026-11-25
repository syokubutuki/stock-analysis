"use client";

// /today の全体（設計書 §4.1）。1列で上から: 判断日と基準 → 判定 → ［確認した］ → 層A → 層B → 層C。
// 取得と計算は useTodayBrief、判定は計算層（computeTodayBrief）。この画面では新しい計算をしない。
// 258パネル（panel-registry）は読み込まない。根拠の詳細は各行のリンク先にある。

import Link from "next/link";
import { useCallback } from "react";
import { useTodayBrief, type AckOptions, type AckResult } from "../../hooks/useTodayBrief";
import { useTodayPush } from "../../hooks/useTodayPush";
import { buildSnapshot } from "../../lib/today-push-client";
import { useTodayCrisis } from "../../hooks/useTodayLongPrices";
import TodayVerdictHeader from "./TodayVerdictHeader";
import TodayAckControl from "./TodayAckControl";
import TodayLayerA from "./TodayLayerA";
import TodayLayerB from "./TodayLayerB";
import TodayLayerC from "./TodayLayerC";
import TodayNotifySetting from "./TodayNotifySetting";

function PageShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-4">
          <div className="min-w-0">
            <h1 className="text-lg font-bold">今日の確認</h1>
            <p className="text-xs text-slate-500">今日、持ち高を変える必要があるか</p>
          </div>
          <nav className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-blue-700">
            <Link href="/portfolio" className="underline underline-offset-2">ポートフォリオ</Link>
            <Link href="/decision" className="underline underline-offset-2">判断の入口</Link>
            <Link href="/" className="underline underline-offset-2">個別分析</Link>
          </nav>
        </div>
      </header>
      <main className="mx-auto max-w-3xl space-y-4 px-4 py-6">{children}</main>
    </div>
  );
}

export default function TodayWorkspace() {
  const t = useTodayBrief();
  // 2008年型（T5）: brief.risk が出てから長期データを取る。取得待ちで判定ヘッダー・層Aを止めない（層Bの1行だけが「取得中」）。
  const longCrisis = useTodayCrisis(t.brief?.risk ?? null);
  // 寄り前の通知（T6）。判定が出てから状態を読む（ウォッチリストが空・保有なしの画面では読まない）。
  const push = useTodayPush(t.status === "ready");
  const { acknowledge, holdings, lastCloseByTicker } = t;
  const { syncSnapshot } = push;
  // 「確認した」を包む: 基準を保存できたら、サーバーの持ち高と基準を置き換える。画面の phase（loading・error を含む）
  // に関係なく呼ぶ（このブラウザに購読が無ければ中で何もしない。独立レビュー M3）。送る内容は購読があるときだけ作る。
  // 同期は待たず、失敗しても「確認した」を失敗にしない（設定ブロックの見出しに「サーバーの基準が古いままです」が出る）。
  const onAcknowledge = useCallback(
    (action: "none" | "changed", note: string, opts?: AckOptions): AckResult => {
      const r = acknowledge(action, note, opts);
      if (r.ok) {
        const saved = r.baseline;
        void syncSnapshot(() => buildSnapshot(holdings, lastCloseByTicker, saved));
      }
      return r;
    },
    [acknowledge, syncSnapshot, holdings, lastCloseByTicker],
  );

  if (t.status === "empty" || t.status === "no-holdings") {
    return (
      <PageShell>
        <section className="space-y-2 rounded-lg border border-slate-200 bg-white p-4 text-sm">
          <p className="font-semibold">
            {t.status === "empty" ? "ウォッチリストが空です。" : "保有の登録がありません。"}
          </p>
          <p className="text-slate-700">
            この画面は、保有している銘柄の全体について「前回の確認から変わった状態があるか」を出します。
            判定を出すには、ポートフォリオで銘柄を登録し、区分を「保有」にしてください（株数と口座区分も入れられます）。
          </p>
          <p>
            <Link href="/portfolio" className="text-blue-700 underline underline-offset-2">ポートフォリオで保有を登録する</Link>
          </p>
        </section>
      </PageShell>
    );
  }

  if (t.status === "loading" || !t.brief || !t.computedAt) {
    return (
      <PageShell>
        <section role="status" aria-live="polite" className="rounded-lg border border-slate-200 bg-white p-4 text-sm text-slate-700">
          <p className="font-semibold">読み込み中 {t.progress.done}/{t.progress.total}</p>
          <p className="mt-1 text-xs text-slate-500">{t.pending.join("・")}。すべて揃ってから判定を出します。</p>
        </section>
      </PageShell>
    );
  }

  const { brief, computedAt: now } = t;
  return (
    <PageShell>
      <TodayVerdictHeader
        brief={brief}
        baseline={t.baseline}
        baselineError={t.baselineError}
        onReload={t.reload}
        now={now}
        oldestFetchedAt={t.oldestFetchedAt}
        duplicateTickers={t.duplicateTickers}
      />
      <TodayAckControl brief={brief} holdings={t.holdings} now={now} onAcknowledge={onAcknowledge} />
      <TodayLayerA
        brief={brief}
        holdings={t.holdings}
        records={t.records}
        now={now}
        targetsPending={t.targetsPending}
        targetProgress={t.targetProgress}
      />
      <TodayLayerB brief={brief} cash={t.cash} cashError={t.cashError} onCashChange={t.onCashChange} holdings={t.holdings} now={now} crisis={longCrisis.crisis} crisisProgress={longCrisis.progress} crisisRepairs={longCrisis.repairs} />
      <TodayLayerC
        records={t.records}
        recordsError={t.recordsError}
        confirmedRecordIds={t.recordsConfirmedIds}
        ownerId={t.recordsOwnerId}
        localOnlyRecordCount={t.localOnlyRecordCount}
        stocks={t.stocks}
        log={t.log}
        logError={t.logError}
        ackLog={t.ackLog}
        brief={brief}
        now={now}
      />
      <TodayNotifySetting push={push} baseline={t.baseline} holdings={t.holdings} lastCloseByTicker={t.lastCloseByTicker} />
      {t.logError && <p role="alert" className="text-xs text-red-700">確認の履歴を読めません: {t.logError}</p>}
    </PageShell>
  );
}
