"use client";

// 「確認した」（設計書 §9）。押したときだけ基準を保存し、確認の履歴に1件足す。
// ページを開いただけ・再読み込みしただけでは基準を動かさない。書き込みの失敗は画面に出す。

import Link from "next/link";
import { useId, useState } from "react";
import type { AckOptions, AckResult } from "../../hooks/useTodayBrief";
import type { TodayBrief, TodayHolding } from "../../lib/today-types";
import { decisionLink, formatJst } from "./todayLabels";

export interface TodayAckControlProps {
  brief: TodayBrief;
  holdings: TodayHolding[];
  now: Date;
  onAcknowledge: (action: "none" | "changed", note: string, opts?: AckOptions) => AckResult;
}

type Phase =
  | { kind: "idle" }
  | { kind: "choosing" }
  | { kind: "done"; ackAt: string; action: "none" | "changed"; tickers: string[]; warning: string | null };

/** 「変えた」のときに判断を進める先。状態が変わった銘柄。銘柄の無い変化（段階）だけなら保有の全銘柄。 */
function decisionTickers(brief: TodayBrief, holdings: TodayHolding[]): string[] {
  const fromChanges = [...new Set(brief.changes.flatMap((c) => ("ticker" in c ? [c.ticker] : [])))];
  return fromChanges.length > 0 ? fromChanges : holdings.filter((h) => h.kind === "held").map((h) => h.ticker);
}

function DecisionLinks({ tickers, holdings, now }: { tickers: string[]; holdings: TodayHolding[]; now: Date }) {
  if (tickers.length === 0) return null;
  return (
    <div className="text-sm">
      <p className="text-slate-700">どう変えるかの比較と記録は、銘柄ごとの判断の入口で行います:</p>
      <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
        {tickers.map((t) => (
          <li key={t}>
            <Link href={decisionLink(t, now)} className="text-blue-700 underline underline-offset-2">
              {holdings.find((h) => h.ticker === t)?.name ?? t}（{t}）の判断へ
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function TodayAckControl({ brief, holdings, now, onAcknowledge }: TodayAckControlProps) {
  const uid = useId();
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [action, setAction] = useState<"none" | "changed">("none");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  // 保存されている基準が読めず、保存を止めたとき。利用者が「捨てて新しくする」を押したときだけ上書きする。
  const [unreadable, setUnreadable] = useState(false);

  const disabled = brief.snapshot === null;
  const pendingTickers = decisionTickers(brief, holdings);
  const prov = brief.provisional;

  const submit = (opts?: AckOptions) => {
    setError(null);
    const tickersAtAck = pendingTickers;
    const r = onAcknowledge(action, note, opts);
    if (!r.ok) {
      setError(r.error);
      setUnreadable(r.unreadableBaseline === true);
      return;
    }
    setUnreadable(false);
    setPhase({ kind: "done", ackAt: r.ackAt, action, tickers: tickersAtAck, warning: r.warning });
    setNote("");
    setAction("none");
  };

  return (
    <section aria-label="確認" className="space-y-2">
      {phase.kind !== "choosing" && (
        <div className="flex flex-wrap items-center justify-end gap-3">
          {disabled && (
            <p className="min-w-0 flex-1 text-xs text-slate-600">
              判定不能のため、いまの状態を基準にできません（欠けたデータを基準にすると、次回の差分が誤ります）。
            </p>
          )}
          <button
            type="button"
            disabled={disabled}
            onClick={() => { setError(null); setPhase({ kind: "choosing" }); }}
            className="rounded-lg border border-slate-800 bg-slate-900 px-5 py-2 text-sm font-semibold text-white hover:bg-slate-700 disabled:cursor-not-allowed disabled:border-slate-300 disabled:bg-slate-200 disabled:text-slate-500"
          >
            確認した
          </button>
        </div>
      )}

      {phase.kind === "choosing" && (
        <form
          className="space-y-3 rounded-lg border border-slate-300 bg-white p-4"
          onSubmit={(e) => { e.preventDefault(); submit(); }}
        >
          <fieldset className="space-y-1">
            <legend className="text-sm font-semibold text-slate-900">持ち高を</legend>
            <div className="flex items-center gap-2 text-sm">
              <input id={`${uid}-none`} type="radio" name={`${uid}-action`} value="none" aria-labelledby={`${uid}-none-label`} checked={action === "none"} onChange={() => setAction("none")} />
              <label id={`${uid}-none-label`} htmlFor={`${uid}-none`}>変えない</label>
            </div>
            <div className="flex items-center gap-2 text-sm">
              <input id={`${uid}-changed`} type="radio" name={`${uid}-action`} value="changed" aria-labelledby={`${uid}-changed-label`} checked={action === "changed"} onChange={() => setAction("changed")} />
              <label id={`${uid}-changed-label`} htmlFor={`${uid}-changed`}>変えた（変える）</label>
            </div>
          </fieldset>
          {action === "changed" && <DecisionLinks tickers={pendingTickers} holdings={holdings} now={now} />}
          <div className="text-sm">
            <label id={`${uid}-note-label`} htmlFor={`${uid}-note`} className="text-slate-700">メモ（任意）</label>
            <textarea
              id={`${uid}-note`}
              aria-labelledby={`${uid}-note-label`}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={2}
              maxLength={1000}
              className="mt-1 block w-full rounded border border-slate-300 p-2 text-sm"
            />
          </div>
          {prov ? (
            <p data-ack-provisional className="text-xs text-amber-800 break-words">
              確定すると、今日の寄りに適用済みの状態（判断日 {brief.snapshot?.decisionDate ?? "—"}）を次回の比較の基準として、この端末に保存します。
              次の立会日{prov.nextDecisionDate ? `（${prov.nextDecisionDate}）` : ""}の状態を確認したことにはなりません（米国の終値の確定後に、もう一度確認してください）。
            </p>
          ) : (
            <p className="text-xs text-slate-600">確定すると、いまの状態（判断日 {brief.snapshot?.decisionDate ?? "—"}）を次回の比較の基準として、この端末に保存します。</p>
          )}
          {error && <p role="alert" className="text-sm text-red-700 break-words">{error}</p>}
          {unreadable && (
            <div className="space-y-1 rounded border border-red-200 bg-red-50 p-2 text-xs text-red-900">
              <p>保存されている基準は、古い形式か壊れた値で読めません。そのままでは上書きしません。</p>
              <p>読めない基準を捨てて、いまの状態を新しい基準にする場合だけ、下のボタンを押してください（捨てた基準は元に戻せません）。</p>
              <button
                type="button"
                onClick={() => submit({ replaceUnreadable: true })}
                className="rounded border border-red-400 bg-white px-3 py-1 text-xs font-semibold text-red-800 hover:bg-red-100"
              >
                読めない基準を捨てて、いまの状態を新しい基準にする
              </button>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <button type="submit" className="rounded-lg border border-slate-800 bg-slate-900 px-4 py-1.5 text-sm font-semibold text-white hover:bg-slate-700">確定</button>
            <button type="button" onClick={() => { setPhase({ kind: "idle" }); setError(null); setUnreadable(false); }} className="rounded-lg border border-slate-300 bg-white px-4 py-1.5 text-sm text-slate-700 hover:bg-slate-50">やめる</button>
          </div>
        </form>
      )}

      {phase.kind !== "choosing" && error && <p role="alert" className="text-sm text-red-700 break-words">{error}</p>}

      {phase.kind === "done" && (
        <div role="status" className="space-y-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">
          <p>{formatJst(phase.ackAt)} に確認を記録しました（{phase.action === "changed" ? "変えた" : "変えない"}）。次回はこの状態との差分が出ます。</p>
          {prov && <p className="text-xs">基準にしたのは今日の寄りに適用済みの状態です。次の立会日の状態は、米国の終値の確定後に確認してください。</p>}
          {phase.warning && <p role="alert" className="text-red-700 break-words">{phase.warning}</p>}
          {phase.action === "changed" && <DecisionLinks tickers={phase.tickers} holdings={holdings} now={now} />}
        </div>
      )}
    </section>
  );
}
