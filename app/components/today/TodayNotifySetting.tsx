"use client";

// 寄り前の通知（T6）の設定。/today の層Cの後に置く小さなブロックで、既定で閉じている。
// 開いただけでは何も書かない。通知を有効にした端末だけが、銘柄と株数の比（相対株数）・最後に確認したときの基準・
// このブラウザの通知の宛先をサーバーへ送る。株数・金額の値そのもの・口座区分・現金は送らない（today-push-client.ts）。
// ただし匿名化ではない: 株数の比と公開の株価から、株数と金額はおおよそ推定できる（独立レビュー H2）。画面にもそう書く。
//
// 出さないもの（§11.5〜6・§13）: 取得単価・含み損益、買い/売りの推奨、総合点。

import { useState } from "react";
import type { TodayPushHandle, TodayPushPhase } from "../../hooks/useTodayPush";
import { buildSnapshot, holdingsDifferFromBaseline, MSG_HOLDINGS_CHANGED } from "../../lib/today-push-client";
import type { TodayPushKind, TodayPushRun } from "../../lib/today-push-types";
import type { TodayBaseline, TodayHolding } from "../../lib/today-types";
import { LOG_VERDICT_LABELS, formatJst } from "./todayLabels";

export interface TodayNotifySettingProps {
  push: TodayPushHandle;
  /** この端末に保存した基準（最後に［確認した］を押したときのもの）。無ければ null。 */
  baseline: TodayBaseline | null;
  holdings: TodayHolding[];
  lastCloseByTicker: Record<string, number>;
}

const PHASE_LABELS: Record<TodayPushPhase, string> = {
  loading: "確認中",
  unsupported: "非対応",
  unconfigured: "このサーバーでは未設定",
  denied: "無効（ブラウザでブロック中）",
  off: "無効",
  on: "有効",
  error: "状態を確かめられません",
};

const RUN_VERDICT_LABELS: Record<TodayPushRun["verdict"], string> = { ...LOG_VERDICT_LABELS, error: "計算できませんでした" };
const KIND_LABELS: Record<TodayPushKind, string> = { review: "状態が変わった", undetermined: "判定できませんでした" };

function LastRun({ run }: { run: TodayPushRun | null }) {
  if (!run) return <p className="text-xs text-slate-700">サーバーの直近の判定: まだ一度も判定していません。</p>;
  return (
    <div className="space-y-0.5 text-xs leading-5 text-slate-700">
      <p className="font-semibold text-slate-900">サーバーの直近の判定</p>
      <p className="break-words">
        {formatJst(run.at)}・判断日 {run.decisionDate ?? "—"}・判定 {RUN_VERDICT_LABELS[run.verdict] ?? run.verdict}
      </p>
      <p className="break-words">
        通知 {run.sent ? `送った（${run.kind ? KIND_LABELS[run.kind] : "種類不明"}）` : run.kind ? `送れなかった（${KIND_LABELS[run.kind]}）` : "送っていない"}
        {run.reason ? `・理由: ${run.reason}` : ""}
      </p>
    </div>
  );
}

export default function TodayNotifySetting({ push, baseline, holdings, lastCloseByTicker }: TodayNotifySettingProps) {
  const [open, setOpen] = useState(false);
  const { state } = push;
  const { phase, status, busy, message } = state;

  const holdingsChanged = baseline !== null && holdingsDifferFromBaseline(holdings, baseline);

  const snapshotOrError = (): ReturnType<typeof buildSnapshot> | null => {
    if (!baseline) {
      push.reportError("先に［確認した］を押してください。サーバーは最後に確認したときの状態と比べます。");
      return null;
    }
    // 確認した後に持ち高を変えていたら送らない（確認していない持ち高を古い基準と組にしないため。独立レビュー L4）。
    if (holdingsChanged) {
      push.reportError(MSG_HOLDINGS_CHANGED);
      return null;
    }
    try {
      return buildSnapshot(holdings, lastCloseByTicker, baseline);
    } catch (e) {
      push.reportError(e instanceof Error && e.message ? e.message : "送る内容を作れませんでした。");
      return null;
    }
  };

  const onEnable = () => {
    const s = snapshotOrError();
    if (s) void push.enable(s);
  };
  const onResend = () => {
    const s = snapshotOrError();
    if (s) void push.syncSnapshot(s);
  };

  const serverSnap = status?.snapshot ?? null;
  // サーバーの基準が古い: 有効なのに基準の確認時刻が食い違う、または直近の同期が失敗した（phase に関係なく出す）。
  const stale = (phase === "on" && baseline !== null && (serverSnap === null || serverSnap.baselineAckAt !== baseline.ackAt)) || state.syncError !== null;
  const canStop = phase === "on" || state.hasLocalSubscription;
  const [confirmPurge, setConfirmPurge] = useState(false);

  const btn = "rounded-lg border px-4 py-1.5 text-sm disabled:cursor-not-allowed disabled:opacity-50";

  return (
    <section aria-labelledby="today-notify" className="rounded-lg border border-slate-200 bg-white p-4">
      <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary className="cursor-pointer list-inside">
          <h2 id="today-notify" className="inline text-base font-bold text-slate-900">寄り前の通知</h2>
          <span className="ml-2 text-xs text-slate-600">{PHASE_LABELS[phase]}</span>
          {stale && <span role="alert" className="mt-1 block text-xs font-semibold text-amber-800">サーバーの基準が古いままです（開いて送り直してください）</span>}
        </summary>
        {open && (
          <div className="mt-3 space-y-3 text-sm text-slate-800">
            <ul className="list-disc space-y-1 pl-5 text-xs leading-5 text-slate-700">
              <li className="break-words">届くのは、状態が変わった朝だけです。変わらない朝は届きません。判定できなかった朝は、その旨が1回届きます。</li>
              <li className="break-words">時刻は平日の朝 7 時台です（東証の休場日を除きます）。米国の休場日の翌朝などは「判定できませんでした」が届くことがあります。</li>
              <li className="break-words">サーバーに送るのは、銘柄と株数の比（構成比が分かる値）、最後に確認したときの基準、このブラウザの通知の宛先です。株数や金額の値そのもの、口座区分、現金は送りません。<b>ただし株数の比と公開の株価から、株数と金額はおおよそ推定できます。</b></li>
              <li className="break-words">サーバーが比べる相手は、最後に［確認した］を押したときの持ち高と基準です。その後に株数や銘柄を変えても、次に［確認した］を押すまでサーバーには伝わりません。</li>
              <li className="break-words">通知は届かないことがあります（ブラウザ・OS の設定、端末の電源、配信元の障害）。<b>通知が来ないことは「変更なし」の保証ではありません。</b></li>
              <li className="break-words">iPhone・iPad では現在届きません（ホーム画面アプリとしての設定が未実装です）。</li>
              <li className="break-words">端末とサーバーの判定は食い違うことがあります。サーバーは最後に［確認した］ときの銘柄と株数の比で判定します。サーバーに届いていない判断記録（この端末だけに保存されたもの）は、サーバーの見直し条件の点検に入りません。</li>
            </ul>

            {phase === "loading" && <p role="status" className="text-xs text-slate-600">通知の状態を確かめています。</p>}

            {(phase === "unsupported" || phase === "unconfigured" || phase === "denied" || phase === "error") && message && (
              <p role="status" className="rounded border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900 break-words">{message}</p>
            )}

            {phase === "error" && (
              <button type="button" disabled={busy} onClick={() => void push.refresh()} className={`${btn} border-slate-300 bg-white text-slate-700 hover:bg-slate-50`}>
                もう一度確かめる
              </button>
            )}

            {phase === "off" && (
              <div className="space-y-2">
                {!baseline && <p className="text-xs text-slate-700">基準がまだありません。先に［確認した］を押してください。</p>}
                {holdingsChanged && <p className="text-xs text-amber-900 break-words">{MSG_HOLDINGS_CHANGED}</p>}
                <button
                  type="button"
                  disabled={busy || !baseline || holdingsChanged}
                  onClick={onEnable}
                  className={`${btn} border-slate-800 bg-slate-900 font-semibold text-white hover:bg-slate-700`}
                >
                  {busy ? "処理中…" : "この端末で通知を受け取る"}
                </button>
              </div>
            )}

            {stale && phase !== "unsupported" && (
              <div role="alert" className="space-y-1 rounded border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900">
                <p className="font-semibold">サーバーの基準が古いままです。</p>
                <p className="break-words">
                  この端末の基準（{baseline ? formatJst(baseline.ackAt) : "—"} に確認）がサーバーに届いていません。
                  このままでは、サーバーは古い基準と比べて通知します。
                </p>
                {state.syncError && <p className="break-words">理由: {state.syncError}</p>}
                {holdingsChanged && <p className="break-words">{MSG_HOLDINGS_CHANGED}</p>}
                <button type="button" disabled={busy || holdingsChanged} onClick={onResend} className="rounded border border-amber-400 bg-white px-3 py-1 text-xs text-amber-900 hover:bg-amber-100 disabled:opacity-50">
                  いまの基準を送り直す
                </button>
              </div>
            )}

            {phase === "on" && (
              <div className="space-y-2">
                <p className="text-xs text-emerald-800">この端末で通知を受け取ります。</p>
                <div className="space-y-0.5 text-xs leading-5 text-slate-700">
                  <p className="font-semibold text-slate-900">サーバーにある持ち高</p>
                  {serverSnap ? (
                    <p className="break-words">
                      {serverSnap.holdings} 銘柄・基準の判断日 {serverSnap.baselineDecisionDate}・更新 {formatJst(serverSnap.updatedAt)}
                      {status && status.subscriptions > 0 ? `・登録した端末 ${status.subscriptions} 台` : ""}
                    </p>
                  ) : (
                    <p>ありません。</p>
                  )}
                </div>
                <LastRun run={status?.lastRun ?? null} />
              </div>
            )}

            {message && phase !== "unsupported" && phase !== "unconfigured" && phase !== "denied" && phase !== "error" && (
              <p role="status" className="text-xs text-slate-700 break-words">{message}</p>
            )}

            {canStop && (
              <div className="flex flex-wrap gap-2">
                {phase === "on" && (
                  <button type="button" disabled={busy} onClick={() => void push.sendTest()} className={`${btn} border-slate-300 bg-white text-slate-700 hover:bg-slate-50`}>
                    テスト通知を送る
                  </button>
                )}
                {canStop && (
                  <button type="button" disabled={busy} onClick={() => void push.disable()} className={`${btn} border-slate-300 bg-white text-slate-700 hover:bg-slate-50`}>
                    通知を止める（サーバーに送った銘柄と株数の比も消します）
                  </button>
                )}
              </div>
            )}

            {state.serverResidual && phase !== "on" && phase !== "unsupported" && (
              <div className="space-y-1 rounded border border-slate-300 bg-slate-50 p-2 text-xs leading-5 text-slate-700">
                <p className="font-semibold text-slate-900">サーバーに残っているデータ</p>
                <p className="break-words">
                  {status && status.subscriptions > 0 ? `宛先 ${status.subscriptions} 件` : "宛先 0 件"}・
                  {serverSnap ? `銘柄と株数の比 ${serverSnap.holdings} 銘柄（更新 ${formatJst(serverSnap.updatedAt)}）` : "銘柄と株数の比なし"}。
                </p>
                <p className="break-words text-amber-900">
                  消すと、この所有者の宛先がすべて消えるため、<b>ほかの端末で受け取っている通知も止まります</b>。消した後に通知を使うには、端末ごとに有効にし直してください。
                </p>
                {!confirmPurge ? (
                  <button type="button" disabled={busy} onClick={() => setConfirmPurge(true)} className="rounded border border-slate-400 bg-white px-3 py-1 text-xs text-slate-800 hover:bg-slate-100 disabled:opacity-50">
                    サーバーに残っている宛先と銘柄・株数の比をすべて消す
                  </button>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => { setConfirmPurge(false); void push.purge(); }}
                      className="rounded border border-red-400 bg-white px-3 py-1 text-xs font-semibold text-red-800 hover:bg-red-50 disabled:opacity-50"
                    >
                      すべて消す（ほかの端末の通知も止まります）
                    </button>
                    <button type="button" onClick={() => setConfirmPurge(false)} className="rounded border border-slate-300 bg-white px-3 py-1 text-xs text-slate-700 hover:bg-slate-50">
                      やめる
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </details>
    </section>
  );
}
