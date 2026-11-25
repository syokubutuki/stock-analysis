"use client";

// 層C ─ 判断の記録（設計書 §4.5）。月1回見る層なので、初期は閉じている。
// 開いたときに初めて、記録のある銘柄の価格を /api/stock から取り、事後評価（DV-S06）を出す。
// 採点・集計は decision-evaluation.ts をそのまま呼ぶ（useTodayEvaluations）。ここでは件数を並べるだけ。
//
// 出さないもの（§11.5〜6・§13）: 取得単価・評価損益・買値からの距離、上昇/下落の見込み、売買の勧め、総合点。
// 記録の thesis.acquisitionPrice は出さない。仮想の方針比較の損益は出さず /decision/records へ任せる。
// 前向きとして数えるのは origin === "prospective" のコホートだけ。それ以外は件数だけを別に出す。

import Link from "next/link";
import { useState, type ReactNode } from "react";
import EvidenceSummary from "../analysis/EvidenceSummary";
import { evaluationEvidence, type DecisionEvaluation, type EvaluationCohort, type EvaluationOrigin, type EvaluationState } from "../../lib/decision-evaluation";
import type { DecisionRecord } from "../../lib/decision-records";
import type { StockData } from "../../lib/types";
import type { TodayBrief, TodayLogEntry } from "../../lib/today-types";
import { brierText, coverageText, summarizeTodayAcks, summarizeTodayEvaluations, summarizeTodayLog, todayAckKind, type TodayAckBucketCount, type TodayAckKind } from "../../lib/today-records";
import { useTodayEvaluations, type TodayEvaluationsState } from "../../hooks/useTodayEvaluations";
import type { TodayAckLogView } from "../../hooks/useTodayBrief";
import { EVALUATION_ORIGIN_LABELS, EVALUATION_STATE_LABELS, LOG_VERDICT_LABELS, formatJst } from "./todayLabels";

export interface TodayLayerCProps {
  /** 判断記録。読み出しに失敗したら null（0件は []）。失敗を0件として見せないこと。 */
  records: DecisionRecord[] | null;
  recordsError: string | null;
  /** 記録のある保有銘柄の StockData（/api/stock の応答そのまま）。評価で再取得しない。 */
  stocks: Record<string, StockData>;
  /** 確認の履歴（古い順・端末だけの記録）。 */
  log: TodayLogEntry[];
  /** 確認の履歴が壊れていて読めないときの理由。 */
  logError?: string | null;
  /**
   * 確認の履歴のサーバー保存（T4）。ready のときはこちらを3区分で出し、
   * 無い・読み込み中・失敗のときは端末の旧い履歴（log）を出す。
   */
  ackLog?: TodayAckLogView;
  /** 今回のサーバー応答と一致した記録の id（DecisionStoreState.confirmedRecordIds）。 */
  confirmedRecordIds?: string[];
  /** records を読み出したときの所有者 id。 */
  ownerId?: string | null;
  /** records が null のとき、端末の退避にだけある記録の件数（数えられなければ null）。 */
  localOnlyRecordCount?: number | null;
  brief?: TodayBrief;
  now?: Date;
}

export const TODAY_LAYER_C_OPEN_KEY = "sa:today:layerC:open";
const NO_IDS: string[] = [];

function readOpen(): boolean {
  try {
    return window.localStorage.getItem(TODAY_LAYER_C_OPEN_KEY) === "1";
  } catch {
    return false;
  }
}

function writeOpen(open: boolean) {
  try {
    window.localStorage.setItem(TODAY_LAYER_C_OPEN_KEY, open ? "1" : "0");
  } catch {
    // 開閉の記憶は便宜だけ。保存できなくても表示は変わらない。
  }
}

const STATE_KEYS: EvaluationState[] = ["waiting", "partial", "complete", "unavailable"];
const OTHER_ORIGINS: EvaluationOrigin[] = ["retrospective", "local", "unverified"];

function stateLine(states: Record<EvaluationState, number>): string {
  return STATE_KEYS.map((k) => `${EVALUATION_STATE_LABELS[k]} ${states[k]}`).join("・");
}

function SubHeading({ children }: { children: ReactNode }) {
  return <h3 className="text-sm font-semibold text-slate-900">{children}</h3>;
}

// ───────────────────────── 確認の履歴 ─────────────────────────

function LogSummary({ log, logError }: { log: TodayLogEntry[]; logError: string | null }) {
  const s = summarizeTodayLog(log, 5);
  return (
    <div className="space-y-2">
      <SubHeading>自分の確認の履歴</SubHeading>
      {logError ? (
        <p role="alert" className="rounded border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900 break-words">
          確認の履歴を読めません（{logError}）。回数は数えられません（0回という意味ではありません）。
        </p>
      ) : (
        <>
          <p className="text-sm text-slate-800">
            確認 <b>{s.count}</b> 回・状態が変わっていた <b>{s.reviewCount}</b> 回・「変えた」 <b>{s.changedCount}</b> 回
          </p>
          {s.count === 0 && <p className="text-xs text-slate-600">まだ［確認した］を押した記録がありません。</p>}
          {s.recent.length > 0 && (
            <ul className="space-y-1.5">
              {s.recent.map((e, i) => (
                <li key={`${e.ackAt}-${i}`} className="rounded border border-slate-200 bg-slate-50 p-2 text-xs leading-5 text-slate-700">
                  <p className="break-words">
                    <span className="font-semibold text-slate-900">{formatJst(e.ackAt)}</span>
                    <span className="ml-2">判断日 {e.decisionDate}</span>
                  </p>
                  <p className="break-words">
                    判定 {LOG_VERDICT_LABELS[e.verdict]}（変わった状態 {e.changes.length} 件）｜{e.action === "changed" ? "変えた（変える）" : "変えない"}
                  </p>
                  {e.note && <p className="break-words text-slate-600">メモ: {e.note}</p>}
                </li>
              ))}
            </ul>
          )}
          {s.count > s.recent.length && <p className="text-[11px] text-slate-500">直近 {s.recent.length} 件だけを出しています。</p>}
        </>
      )}
      <p className="text-[11px] text-slate-500">この端末だけの記録で、前向きに検証済みとは数えません。</p>
    </div>
  );
}

// ───────────────────────── 確認の履歴（サーバー保存・T4） ─────────────────────────

const ACK_KIND_LABELS: Record<TodayAckKind, string> = {
  "server-online": "サーバーで受け付けた確認",
  "local-import": "端末から取り込んだ確認",
  unsent: "端末だけ（未送信）",
};

function countLine(label: string, c: TodayAckBucketCount) {
  return (
    <li className="break-words">
      {label} <b>{c.count}</b> 回
      <span className="text-xs text-slate-600">（状態が変わっていた {c.reviewCount} 回・「変えた」 {c.changedCount} 回）</span>
    </li>
  );
}

/** 保存先の開示。サーバーに保存できているか・端末だけか・未送信が何件あるかを隠さない。 */
function AckStorageNotice({ ackLog }: { ackLog: TodayAckLogView }) {
  const pendingLine = ackLog.pending > 0
    ? `未送信 ${ackLog.pending} 件（端末に残しています。次に開いたときに再送します。最初の送信がサーバーに届いていなかった確認は、再送すると「端末から取り込んだ確認」に数えます。届いていて応答だけを失っていた確認は、最初の受付のまま数えます）。`
    : null;
  const rejectedLine = ackLog.rejected > 0
    ? `送れなかった確認 ${ackLog.rejected} 件（記録サーバーが受け付けませんでした。端末に残していますが、自動では送り直しません。理由: ${ackLog.rejectedReasons.join(" ") || "不明"}）。「端末だけ（未送信）」の回数に含まれます。`
    : null;
  if (ackLog.source === "server") {
    return (
      <div role="status" className="space-y-0.5 rounded border border-slate-200 bg-slate-50 p-2 text-xs leading-5 text-slate-700">
        <p>保存先: 記録サーバー（同じ所有者なら、別の端末でも同じ履歴が出ます）。</p>
        {pendingLine && <p className="text-amber-900">{pendingLine}</p>}
        {rejectedLine && <p className="break-words text-amber-900">{rejectedLine}</p>}
        {ackLog.reason && <p className="break-words text-slate-600">補足: {ackLog.reason}</p>}
      </div>
    );
  }
  return (
    <div role="status" className="space-y-0.5 rounded border border-amber-300 bg-amber-50 p-2 text-xs leading-5 text-amber-900">
      <p className="font-semibold">保存先: この端末だけ。記録サーバーに保存できていません。</p>
      <p className="break-words">理由: {ackLog.reason ?? "不明"}</p>
      {pendingLine && <p>{pendingLine}</p>}
      {rejectedLine && <p className="break-words">{rejectedLine}</p>}
    </div>
  );
}

function AckLogSummary({ ackLog }: { ackLog: TodayAckLogView }) {
  const s = summarizeTodayAcks(ackLog.records, 5);
  return (
    <div className="space-y-2">
      <SubHeading>自分の確認の履歴</SubHeading>
      <AckStorageNotice ackLog={ackLog} />
      <ul className="space-y-0.5 text-sm text-slate-800">
        {countLine(ACK_KIND_LABELS["server-online"], s.serverOnline)}
        {countLine(ACK_KIND_LABELS["local-import"], s.localImport)}
        {countLine(ACK_KIND_LABELS.unsent, s.unsent)}
      </ul>
      <p className="text-xs text-slate-700">前向きに記録した確認は「サーバーで受け付けた確認」だけで、取り込んだ確認と未送信の確認は含めません。</p>
      {s.total === 0 && <p className="text-xs text-slate-600">まだ［確認した］を押した記録がありません。</p>}
      {s.recent.length > 0 && (
        <ul className="space-y-1.5">
          {s.recent.map((r) => {
            const e = r.input.entry;
            return (
              <li key={r.input.id} className="rounded border border-slate-200 bg-slate-50 p-2 text-xs leading-5 text-slate-700">
                <p className="break-words">
                  <span className="font-semibold text-slate-900">{formatJst(r.input.clientAckAt)}</span>
                  <span className="ml-2">判断日 {e.decisionDate}</span>
                  <span className="ml-2 text-slate-600">［{ACK_KIND_LABELS[todayAckKind(r)]}］</span>
                </p>
                <p className="break-words">
                  判定 {LOG_VERDICT_LABELS[e.verdict]}（変わった状態 {e.changes.length} 件）｜{e.action === "changed" ? "変えた（変える）" : "変えない"}
                </p>
                {r.receipt && <p className="text-slate-600">サーバーの受付 {formatJst(r.receipt.serverAckedAt)}</p>}
                {e.note && <p className="break-words text-slate-600">メモ: {e.note}</p>}
              </li>
            );
          })}
        </ul>
      )}
      {s.total > s.recent.length && <p className="text-[11px] text-slate-500">直近 {s.recent.length} 件だけを出しています。</p>}
    </div>
  );
}

/** サーバー保存の状態が出せないとき（読み込み中・失敗・未配線）は、端末の旧い履歴を出し、その旨を書く。 */
function AckFallbackNotice({ ackLog }: { ackLog: TodayAckLogView | undefined }) {
  if (!ackLog) return null;
  if (ackLog.status === "loading") return <p role="status" className="text-xs text-slate-600">確認の履歴の保存先（記録サーバー）を確かめています。下はこの端末の履歴です。</p>;
  return (
    <p role="alert" className="rounded border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900 break-words">
      確認の履歴の保存先を確かめられません（{ackLog.reason ?? "不明"}）。下はこの端末の履歴で、サーバーに保存できたかは分かりません。
    </p>
  );
}

// ───────────────────────── 事後評価 ─────────────────────────

function groupLabels(evaluations: DecisionEvaluation[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const e of evaluations) for (const f of e.forecasts) if (!m.has(f.groupId)) m.set(f.groupId, f.label);
  return m;
}

function CohortHeader({ c }: { c: EvaluationCohort }) {
  return (
    <p className="font-semibold text-slate-900 break-words">
      {EVALUATION_ORIGIN_LABELS[c.origin]}／{c.serverConfirmed ? "正本一致確認済み" : "正本未確認・非公式"}／凍結 {c.period.start}〜{c.period.end}
    </p>
  );
}

function CohortCounts({ c }: { c: EvaluationCohort }) {
  return (
    <p className="break-words">
      原本 {c.records.length} 件（採用 {c.admitted.length}・重複除外 {c.duplicates.length}・予定期間未確認 {c.unknownOverlap.length}）。{stateLine(c.stateCounts)}。
    </p>
  );
}

function EvidenceDetails({ c }: { c: EvaluationCohort }) {
  return (
    <details>
      <summary className="cursor-pointer text-[11px] text-slate-600">根拠を開く</summary>
      <div className="mt-2">
        <EvidenceSummary evidence={evaluationEvidence(c)} />
      </div>
    </details>
  );
}

function ProspectiveCohort({ c, labels }: { c: EvaluationCohort; labels: Map<string, string> }) {
  return (
    <li className="space-y-1 rounded border border-slate-200 bg-white p-3 text-xs leading-5 text-slate-700">
      <CohortHeader c={c} />
      <CohortCounts c={c} />
      <p>
        時点確認済みの前向きの完了予測 <b>{c.prospectiveN}</b> 件{c.prospectiveN === 0 ? "・観測待ち" : ""}。
      </p>
      {c.forecast.length === 0 ? (
        <p>Brier・被覆率: 未計測（採点できる完了予測が0件。他の条件の成績で埋めません）。</p>
      ) : (
        <ul className="space-y-1">
          {c.forecast.map((f) => (
            <li key={f.groupId} className="break-words">
              <span className="font-semibold">{labels.get(f.groupId) ?? f.groupId}</span>:
              {" "}Brier {brierText(f.pairedBrier, "無条件と対応する完了予測が0件")}／無条件の基準 {brierText(f.baselineBrier, "無条件と対応する完了予測が0件")}（対応 n={f.baselineN}）。
              {" "}区間 [q10, q90] の被覆率 {coverageText(f.coverage, f.coverageN, "被覆を判定できる完了予測が0件")}。
            </li>
          ))}
        </ul>
      )}
      <p className="text-[11px] text-slate-500">Brier は 0 が誤差なし・1 が最大。無条件の基準より小さければ条件付きの予測が上回った記録ですが、件数が少ないうちは偶然と区別できません。被覆率は 80% 前後が帯の幅どおりです。</p>
      <EvidenceDetails c={c} />
    </li>
  );
}

function OtherCohort({ c }: { c: EvaluationCohort }) {
  return (
    <li className="space-y-1 rounded border border-slate-200 bg-slate-50 p-3 text-xs leading-5 text-slate-700">
      <CohortHeader c={c} />
      <CohortCounts c={c} />
      <p className="text-slate-600">前向きの件数・成績に入れません（件数だけを出します）。</p>
      <EvidenceDetails c={c} />
    </li>
  );
}

function EvaluationSummary({
  records,
  recordsError,
  localOnlyRecordCount,
  ev,
  onRetry,
}: {
  records: DecisionRecord[] | null;
  recordsError: string | null;
  localOnlyRecordCount: number | null;
  ev: TodayEvaluationsState;
  /** 評価が error のとき、同じ記録でもう一度取り直す。 */
  onRetry: () => void;
}) {

  if (records === null) {
    return (
      <div className="space-y-2">
        <SubHeading>判断の事後評価</SubHeading>
        <div role="status" className="space-y-1 rounded border border-amber-300 bg-amber-50 p-3 text-xs leading-5 text-amber-900">
          <p className="font-semibold">判断記録をサーバーで確認できないため、事後評価を出しません。</p>
          <p className="break-words">理由: {recordsError ?? "不明"}</p>
          <p>前向きの件数: 未判定（読み出せないためで、0件という意味ではありません）。</p>
          {localOnlyRecordCount === null ? (
            <p>端末に退避された記録の件数も確かめられません。</p>
          ) : localOnlyRecordCount > 0 ? (
            <p>端末だけの記録 {localOnlyRecordCount} 件（前向きの件数に入れません。サーバーで確認できた記録と混ぜて採点しません）。</p>
          ) : (
            <p>端末だけの記録 0 件。</p>
          )}
        </div>
      </div>
    );
  }

  if (records.length === 0) {
    return (
      <div className="space-y-2">
        <SubHeading>判断の事後評価</SubHeading>
        <p className="text-sm text-slate-800">記録 0 件。前向き 0 件・観測待ち。</p>
        <p className="text-xs text-slate-600">
          Brier・被覆率: 未計測（固定した判断がまだありません）。
          {" "}<Link href="/decision/theses" className="text-blue-700 underline underline-offset-2">判断を固定する</Link>
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <SubHeading>判断の事後評価</SubHeading>
      {(ev.status === "idle" || ev.status === "loading") && (
        <p role="status" aria-live="polite" className="text-xs text-slate-700">
          記録 {records.length} 件の評価のため、価格を取得しています
          {ev.status === "loading" ? ` ${ev.done}/${ev.total} 銘柄` : ""}。揃ってから件数を出します。
        </p>
      )}
      {ev.status === "error" && (
        <div role="alert" className="space-y-1 rounded border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900">
          <p className="break-words">{ev.error}</p>
          <button type="button" onClick={onRetry} className="rounded border border-amber-400 bg-white px-3 py-1 text-xs text-amber-900 hover:bg-amber-100">もう一度</button>
        </div>
      )}
      {ev.status === "ready" && <ReadySummary state={ev} />}
    </div>
  );
}

function ReadySummary({ state }: { state: Extract<TodayEvaluationsState, { status: "ready" }> }) {
  const s = summarizeTodayEvaluations(state.cohorts);
  const labels = groupLabels(state.evaluations);
  const otherTotal = OTHER_ORIGINS.reduce((a, k) => a + s.originCounts[k], 0);
  return (
    <div className="space-y-2 text-sm text-slate-800">
      <p>
        前向き（時点確認済み）の完了予測 <b>{s.prospectiveN}</b> 件
        {s.prospectiveN === 0 && <span className="text-slate-600">・観測待ち（成績は未計測）</span>}
      </p>
      <p className="text-xs text-slate-700 break-words">
        前向きの記録 {s.originCounts.prospective} 件の状態: {stateLine(s.prospectiveStates)}
      </p>
      <p className="text-xs text-slate-700 break-words">
        前向きに数えない記録 {otherTotal} 件（{OTHER_ORIGINS.map((k) => `${EVALUATION_ORIGIN_LABELS[k]} ${s.originCounts[k]}`).join("・")}）
        {otherTotal > 0 && <>。状態: {stateLine(s.otherStates)}</>}
      </p>
      {state.failed.length > 0 && (
        <div className="rounded border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900">
          <p className="font-semibold">価格を取れず評価できなかった銘柄 {state.failed.length}/{state.tickerCount}（その記録は「評価不可」に数えています）</p>
          <ul className="list-disc pl-4">
            {state.failed.map((f) => <li key={f.ticker} className="break-words"><span className="font-mono">{f.ticker}</span>: {f.reason}</li>)}
          </ul>
        </div>
      )}
      {s.prospectiveCohorts.length === 0 ? (
        <p className="text-xs text-slate-600">前向きの集計はありません。Brier・被覆率: 未計測（前向きの完了予測が0件）。</p>
      ) : (
        <ul className="space-y-2">
          {s.prospectiveCohorts.map((c) => <ProspectiveCohort key={c.id} c={c} labels={labels} />)}
        </ul>
      )}
      {s.otherCohorts.length > 0 && (
        <details className="rounded border border-slate-200 p-2">
          <summary className="cursor-pointer text-xs text-slate-600">前向きに数えない集計（{s.otherCohorts.length} 件の仕様・出自の組）</summary>
          <ul className="mt-2 space-y-2">
            {s.otherCohorts.map((c) => <OtherCohort key={c.id} c={c} />)}
          </ul>
        </details>
      )}
      <p className="text-[11px] text-slate-500">
        評価した時刻 {formatJst(state.now.toISOString())}。集計の区切り（仕様・凍結年・出自）は /decision/records と同じで、区切りをまたいで平均しません。
      </p>
    </div>
  );
}

// ───────────────────────── 層C ─────────────────────────

export default function TodayLayerC({
  records,
  recordsError,
  stocks,
  log,
  logError = null,
  ackLog,
  confirmedRecordIds = NO_IDS,
  ownerId = null,
  localOnlyRecordCount = null,
}: TodayLayerCProps) {
  const [open, setOpen] = useState<boolean>(readOpen);
  // 評価は層Cに置く（中身は閉じると外れるので、そこに置くと開き直すたびに取り直してしまう）。
  // 開くまでは取得しない。記録が0件・読み出せないときも取得しない。
  const ev = useTodayEvaluations({ enabled: open && !!records && records.length > 0, records, confirmedRecordIds, ownerId, stocks });
  const ackReady = ackLog?.status === "ready";
  const ackSummary = ackReady ? summarizeTodayAcks(ackLog.records, 0) : null;
  const logText = ackSummary
    ? `確認 サーバー受付 ${ackSummary.serverOnline.count}・取り込み ${ackSummary.localImport.count}・未送信 ${ackSummary.unsent.count} 回${ackLog?.source === "local" ? "（端末だけに保存中）" : ""}`
    : logError ? "確認の履歴を読めません" : `確認 ${log.length} 回・変えた ${log.filter((e) => e.action === "changed").length} 回（この端末の履歴）`;
  const recordText = records === null ? "判断記録を読み出せません" : `判断記録 ${records.length} 件${open ? "" : "（開くと評価します）"}`;

  return (
    <section aria-labelledby="today-layer-c" className="rounded-lg border border-slate-200 bg-white p-4">
      <details
        open={open}
        onToggle={(e) => {
          const next = e.currentTarget.open;
          if (next !== open) {
            setOpen(next);
            writeOpen(next);
          }
        }}
      >
        <summary className="cursor-pointer list-inside">
          <h2 id="today-layer-c" className="inline text-base font-bold text-slate-900">C 判断の記録</h2>
          <span className="mt-1 block text-xs text-slate-600 break-words">{logText}｜{recordText}</span>
        </summary>
        {open && (
          <div className="mt-3 space-y-4">
            {ackReady && ackLog ? (
              <AckLogSummary ackLog={ackLog} />
            ) : (
              <div className="space-y-2">
                <AckFallbackNotice ackLog={ackLog} />
                <LogSummary log={log} logError={logError} />
              </div>
            )}
            <EvaluationSummary
              records={records}
              recordsError={recordsError}
              localOnlyRecordCount={localOnlyRecordCount}
              ev={ev}
              onRetry={ev.retry}
            />
            <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
              <Link href="/decision/records" className="text-blue-700 underline underline-offset-2">詳細（記録ごとの評価・仮想の方針比較）</Link>
              <Link href="/decision/theses" className="text-blue-700 underline underline-offset-2">記録の作成・追記</Link>
            </p>
          </div>
        )}
      </details>
    </section>
  );
}
