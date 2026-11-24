"use client";

// /today の全体（設計書 §4.1）。1列で上から: 判断日と基準 → 判定 → ［確認した］ → 層A → 層B → 層C。
// 取得と計算は useTodayBrief、判定は計算層（computeTodayBrief）。この画面では新しい計算をしない。
// 258パネル（panel-registry）は読み込まない。根拠の詳細は各行のリンク先にある。

import Link from "next/link";
import { useTodayBrief } from "../../hooks/useTodayBrief";
import TodayVerdictHeader from "./TodayVerdictHeader";
import TodayAckControl from "./TodayAckControl";
import TodayLayerA from "./TodayLayerA";
import TodayLayerB from "./TodayLayerB";
import TodayLayerC from "./TodayLayerC";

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
      <TodayAckControl brief={brief} holdings={t.holdings} now={now} onAcknowledge={t.acknowledge} />
      <TodayLayerA
        brief={brief}
        holdings={t.holdings}
        records={t.records}
        now={now}
        targetsPending={t.targetsPending}
        targetProgress={t.targetProgress}
      />
      <TodayLayerB brief={brief} cash={t.cash} cashError={t.cashError} onCashChange={t.onCashChange} holdings={t.holdings} now={now} />
      <TodayLayerC
        records={t.records}
        recordsError={t.recordsError}
        confirmedRecordIds={t.recordsConfirmedIds}
        ownerId={t.recordsOwnerId}
        localOnlyRecordCount={t.localOnlyRecordCount}
        stocks={t.stocks}
        log={t.log}
        logError={t.logError}
        brief={brief}
        now={now}
      />
      {t.logError && <p role="alert" className="text-xs text-red-700">確認の履歴を読めません: {t.logError}</p>}
    </PageShell>
  );
}
