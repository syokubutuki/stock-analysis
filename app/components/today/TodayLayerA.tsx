"use client";

// 層A ─ 変わったもの（設計書 §4.3）。常に開いている。
// 変わった行だけを上に出し、変わっていない項目は1行の要約にまとめる。
// 出さないもの（§11.5〜7・§13）: 取得単価・含み損益・買値からの距離、上昇/下落の見込み、
// 買い/売りの推奨、総合点、signal-digest のバッジや方向、銘柄別の退避規則の成績。

import Link from "next/link";
import type { ReactNode } from "react";
import EvidenceSummary from "../analysis/EvidenceSummary";
import { EVIDENCE_METHOD_LABELS, type AnalysisEvidence } from "../../lib/analysis-evidence";
import type { DecisionRecord, ReviewCondition } from "../../lib/decision-records";
import type { DeriskCrossRow } from "../../lib/derisk-cross";
import { DERISK_EVIDENCE, corrStageEvidence, volStageEvidence } from "../../lib/today-evidence";
import { upcomingEvents } from "../../lib/event-calendar";
import { zonedNow } from "../../lib/today-brief";
import { ACCOUNT_KIND_LABELS, STAGE_LABELS, type TodayBrief, type TodayChange, type TodayHolding } from "../../lib/today-types";
import {
  PARTIAL_LABELS,
  decisionLink,
  deriskPanelHref,
  formatJst,
  holdingLabel,
  lightsLabel,
} from "./todayLabels";

export interface TodayLayerAProps {
  brief: TodayBrief;
  holdings: TodayHolding[];
  /** 判断記録（見直し条件の行を開いたときに、書いた内容を出すため）。読めなければ null。 */
  records: DecisionRecord[] | null;
  now: Date;
  /** 狙い銘柄の取得が終わっていない（brief に狙いの行がまだ無い）。 */
  targetsPending?: boolean;
  /** 狙い銘柄の価格の取得の進み具合。 */
  targetProgress?: { done: number; total: number };
}

/** 退避規則の行に常に添える限界（DERISK_EVIDENCE の文面をそのまま使う。§7・§11.11）。 */
const DERISK_SAMPLE_NOTE = DERISK_EVIDENCE.limitations.find((l) => l.startsWith("アプリの10年標本")) ?? null;

const REVIEW_STATUS_LABEL = { "suspected-change": "前提変化の疑い", deadline: "期限到達" } as const;

function conditionText(c: ReviewCondition): string {
  switch (c.metric) {
    case "return-below": return `判断終値からの騰落率が ${c.threshold}% 以下`;
    case "return-above": return `判断終値からの騰落率が ${c.threshold}% 以上`;
    case "volume-ratio-below": return `出来高が判断前20本平均の ${c.threshold} 倍以下`;
    case "deadline": return "凍結した期限に到達";
    case "fundamental-unconfirmed": return `財務・開示の確認: ${c.fact}`;
  }
}

function MethodTag({ evidence }: { evidence: AnalysisEvidence | null }) {
  return (
    <span className="text-[11px] text-slate-500">
      方式: {evidence ? EVIDENCE_METHOD_LABELS[evidence.method] : "—（予測ではないため付けません）"}
    </span>
  );
}

function RowLinks({ links }: { links: { href: string; label: string }[] }) {
  return (
    <>
      {links.map((l) => (
        <Link key={l.href + l.label} href={l.href} className="text-[11px] text-blue-700 underline underline-offset-2">{l.label}</Link>
      ))}
    </>
  );
}

interface RowSpec {
  key: string;
  what: ReactNode;
  fromTo: ReactNode;
  evidence: AnalysisEvidence | null;
  links: { href: string; label: string }[];
  extra?: ReactNode;
  detail?: ReactNode;
}

function ChangeRow({ row }: { row: RowSpec }) {
  return (
    <li className="rounded border border-amber-200 bg-white p-3">
      <p className="text-sm text-slate-900 break-words">
        <span className="font-semibold">{row.what}</span> <span>{row.fromTo}</span>
      </p>
      {row.extra && <p className="mt-0.5 text-xs text-slate-600">{row.extra}</p>}
      <p className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <MethodTag evidence={row.evidence} />
        <RowLinks links={row.links} />
      </p>
      {(row.evidence || row.detail) && (
        <details className="mt-2">
          <summary className="cursor-pointer text-[11px] text-slate-600">根拠を開く</summary>
          <div className="mt-2 space-y-2">
            {row.detail}
            {row.evidence && <EvidenceSummary evidence={row.evidence} />}
          </div>
        </details>
      )}
    </li>
  );
}

function heldRow(brief: TodayBrief, ticker: string): DeriskCrossRow | undefined {
  return brief.derisk?.rows.find((r) => r.ticker === ticker && r.kind === "held");
}

function accountNote(holdings: TodayHolding[], ticker: string): string | null {
  const a = holdings.find((h) => h.ticker === ticker)?.account ?? null;
  return a ? `口座区分: ${ACCOUNT_KIND_LABELS[a]}` : "口座区分: 未設定";
}

const UPCOMING_DAYS = 7;
const WEEKDAY_JA = ["日", "月", "火", "水", "木", "金", "土"];
const REGION_LABEL = { US: "米国", JP: "日本" } as const;

/** YYYY-MM-DD（曜）。暦日の曜日なので UTC で数える。 */
function dateWithWeekday(date: string): string {
  return `${date}（${WEEKDAY_JA[new Date(`${date}T00:00:00Z`).getUTCDay()]}）`;
}

/**
 * 今後7日のイベント（表示だけ。判定には入れない。§4.3・T5）。「今日」は brief を作ったときの now の東京の日付。
 * 表が切れているときは「予定なし」と出さず、その表ごとに確認できないと書く。売買の示唆は書かない。
 */
function UpcomingEventsRow({ now }: { now: Date }) {
  const today = zonedNow(now, "Asia/Tokyo").date;
  const { items, expired } = upcomingEvents(today, UPCOMING_DAYS);
  return (
    <div data-row="upcoming-events" className="space-y-1">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-slate-500">今後7日のイベント</span>
        <span className="text-[11px] text-slate-500">{today} から{UPCOMING_DAYS}日後まで・表示だけで判定には入れません</span>
      </div>
      {items.length > 0 && (
        <ul className="space-y-0.5 pl-2 text-xs">
          {items.map((e) => (
            <li key={`${e.date}-${e.id}`} data-event={e.id} className="break-words">
              <span className="tabular-nums">{dateWithWeekday(e.date)}</span> {e.label}
              <span className="text-slate-500">（{REGION_LABEL[e.region]}）</span>
              {e.note && <span className="block pl-2 text-[11px] text-slate-500">{e.note}</span>}
            </li>
          ))}
        </ul>
      )}
      {expired.map((x) => (
        <p key={x.id} data-expired={x.id} className="pl-2 text-xs text-amber-800 break-words">
          {x.label}の表は {x.coverageEnd} までです。この期間の予定は確認できません。
        </p>
      ))}
      {items.length === 0 && expired.length === 0 && (
        <p className="pl-2 text-xs text-slate-600 break-words">
          この7日間に、表にある予定はありません（対象: FOMC・日銀・米CPI・米雇用統計・SQ・東証の休場日）
        </p>
      )}
    </div>
  );
}

export default function TodayLayerA({ brief, holdings, records, now, targetsPending = false, targetProgress = { done: 0, total: 0 } }: TodayLayerAProps) {
  const nameOf = (t: string) => holdings.find((h) => h.ticker === t)?.name ?? t;
  const volEv = volStageEvidence(brief.risk);
  const corrEv = corrStageEvidence(brief.risk);

  const rows: RowSpec[] = brief.changes.map((c: TodayChange, i): RowSpec => {
    switch (c.kind) {
      case "derisk-holding": {
        const st = heldRow(brief, c.ticker)?.state;
        return {
          key: `${c.kind}-${c.ticker}-${i}`,
          what: <>{nameOf(c.ticker)} <span className="font-mono text-xs text-slate-500">{c.ticker}</span> 退避規則:</>,
          fromTo: <>{holdingLabel(c.from)} → {holdingLabel(c.to)}{st ? `（4灯のうち${st.stress}灯）` : ""}</>,
          evidence: DERISK_EVIDENCE,
          extra: (
            <>
              {!c.to && <>{accountNote(holdings, c.ticker)}。</>}
              {DERISK_SAMPLE_NOTE}
            </>
          ),
          links: [
            { href: deriskPanelHref(c.ticker), label: "詳細（1銘柄版）" },
            { href: decisionLink(c.ticker, now), label: "判断を進める" },
          ],
        };
      }
      case "derisk-lights":
        return {
          key: `${c.kind}-${c.ticker}-${i}`,
          what: <>{nameOf(c.ticker)} <span className="font-mono text-xs text-slate-500">{c.ticker}</span> 点灯している灯:</>,
          fromTo: <>{lightsLabel(c.from)} → {lightsLabel(c.to)}</>,
          evidence: DERISK_EVIDENCE,
          extra: <>警戒の変化で、建玉を変える合図ではありません（2灯以上で現金）。{DERISK_SAMPLE_NOTE}</>,
          links: [
            { href: deriskPanelHref(c.ticker), label: "詳細（1銘柄版）" },
            { href: decisionLink(c.ticker, now), label: "判断を進める" },
          ],
        };
      case "vol-stage":
        return {
          key: `${c.kind}-${i}`,
          what: <>ボラ段階:</>,
          fromTo: <>{STAGE_LABELS[c.from]} → {STAGE_LABELS[c.to]}</>,
          evidence: volEv,
          links: [{ href: "/portfolio", label: "詳細（ポートフォリオ）" }],
        };
      case "corr-stage":
        return {
          key: `${c.kind}-${i}`,
          what: <>相関段階:</>,
          fromTo: <>{STAGE_LABELS[c.from]} → {STAGE_LABELS[c.to]}</>,
          evidence: corrEv,
          links: [{ href: "/portfolio", label: "詳細（ポートフォリオ）" }],
        };
      case "review-condition": {
        const rec = records?.find((r) => r.input.id === c.recordId) ?? null;
        const frozenAt = brief.theses?.find((t) => t.recordId === c.recordId)?.frozenAt ?? null;
        return {
          key: `${c.kind}-${c.recordId}`,
          what: <>{nameOf(c.ticker)} <span className="font-mono text-xs text-slate-500">{c.ticker}</span> 見直し条件:</>,
          fromTo: <>{c.from ? REVIEW_STATUS_LABEL[c.from] : "未到達"} → {REVIEW_STATUS_LABEL[c.status]}</>,
          evidence: null,
          extra: frozenAt ? <>条件を凍結した日時: {formatJst(frozenAt)}</> : null,
          detail: rec ? (
            <div className="rounded border border-slate-200 bg-slate-50 p-3 text-xs leading-6 text-slate-700">
              <p className="font-semibold text-slate-900">書いた内容（凍結時のまま）</p>
              <p className="break-words">{rec.input.thesis.title}</p>
              <ul className="list-disc pl-4">
                {rec.input.conditions.map((cond, j) => <li key={j} className="break-words">{conditionText(cond)}</li>)}
              </ul>
              {rec.input.thesis.nextFact && <p className="break-words">次に確かめる事実: {rec.input.thesis.nextFact}</p>}
            </div>
          ) : undefined,
          links: [
            { href: `/decision/theses?id=${encodeURIComponent(c.recordId)}`, label: "記録を開く" },
            { href: decisionLink(c.ticker, now), label: "判断を進める" },
          ],
        };
      }
    }
  });

  // ── 変わっていない項目の要約 ──
  const s = brief.derisk?.summary ?? null;
  const partialOf = (item: "vol-stage" | "corr-stage" | "review-condition") => brief.partial.filter((p) => p.item === item);
  const stageText = (v: TodayBrief["volStage"], item: "vol-stage" | "corr-stage") =>
    v ? STAGE_LABELS[v] : `未判定（${partialOf(item).map((p) => p.reason).join("・") || "—"}）`;
  const triggered = brief.theses?.filter((t) => t.status === "suspected-change" || t.status === "deadline").length ?? null;
  const heldRows = (brief.derisk?.rows ?? []).filter((r) => r.kind === "held");
  const cashRows = heldRows.filter((r) => r.state && !r.state.holding);
  const targetRows = (brief.derisk?.rows ?? []).filter((r) => r.kind === "target");

  return (
    <section aria-labelledby="today-layer-a" className="space-y-3 rounded-lg border border-slate-200 bg-white p-4">
      <h2 id="today-layer-a" className="text-base font-bold text-slate-900">
        A 変わったもの（{brief.verdict === "no-baseline" || brief.verdict === "undetermined" ? "基準との比較なし" : `${rows.length}件`}）
      </h2>

      {rows.length > 0 && <ul className="space-y-2">{rows.map((r) => <ChangeRow key={r.key} row={r} />)}</ul>}

      <div className="space-y-1.5 text-sm text-slate-800">
        <p className="text-xs text-slate-500">{rows.length > 0 ? "変わっていない項目を含む、いまの状態" : "いまの状態"}</p>
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="text-slate-500">退避規則</span>
          {s ? (
            <span>保有 {s.held} のうち現金 <b className={s.heldCash > 0 ? "text-red-700" : ""}>{s.heldCash}</b>・警戒 <b className={s.heldWarn > 0 ? "text-amber-700" : ""}>{s.heldWarn}</b></span>
          ) : (
            <span>未計算（参照系列がありません）</span>
          )}
          <MethodTag evidence={DERISK_EVIDENCE} />
          <Link href="/portfolio" className="text-[11px] text-blue-700 underline underline-offset-2">横断の表（ポートフォリオ）</Link>
        </div>
        {DERISK_SAMPLE_NOTE && <p className="text-[11px] text-slate-500">{DERISK_SAMPLE_NOTE}</p>}
        {cashRows.length > 0 && (
          <ul className="space-y-0.5 pl-2 text-xs">
            {cashRows.map((r) => (
              <li key={r.ticker} className="break-words">
                <span className="font-semibold text-red-700">現金</span> {r.name} <span className="font-mono text-slate-500">{r.ticker}</span>（4灯のうち{r.state!.stress}灯）｜{accountNote(holdings, r.ticker)}｜
                <Link href={deriskPanelHref(r.ticker)} className="text-blue-700 underline underline-offset-2">詳細</Link>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="text-slate-500">ボラ段階</span>
          <span>{stageText(brief.volStage, "vol-stage")}</span>
          <MethodTag evidence={volEv} />
          <span className="text-slate-500">相関段階</span>
          <span>{stageText(brief.corrStage, "corr-stage")}</span>
          <MethodTag evidence={corrEv} />
        </div>
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="text-slate-500">見直し条件</span>
          {triggered === null ? (
            <span>未判定（{partialOf("review-condition").map((p) => p.reason).join("・") || "判断記録を読めません"}）</span>
          ) : (
            <span>
              到達 {triggered} 件
              {partialOf("review-condition").length > 0 && <span className="text-slate-500">（{PARTIAL_LABELS["review-condition"]}の一部が未判定）</span>}
            </span>
          )}
          <MethodTag evidence={null} />
          <Link href="/decision/theses" className="text-[11px] text-blue-700 underline underline-offset-2">記録の一覧</Link>
        </div>
        <UpcomingEventsRow now={now} />
        <div data-row="earnings" className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="text-slate-500">決算日</span>
          <span className="text-slate-600">未取得（取得元が未接続です。予定が無いという意味ではありません）</span>
        </div>
      </div>

      <details className="rounded border border-slate-200 p-2">
        <summary className="cursor-pointer text-xs text-slate-600">根拠の全文（退避規則・ボラ段階・相関段階）</summary>
        <div className="mt-2 space-y-2">
          <EvidenceSummary evidence={DERISK_EVIDENCE} />
          <EvidenceSummary evidence={volEv} />
          <EvidenceSummary evidence={corrEv} />
        </div>
      </details>

      {heldRows.length > 0 && (
        <details className="rounded border border-slate-200 p-2">
          <summary className="cursor-pointer text-xs text-slate-600">保有銘柄ごとの退避規則の状態（{heldRows.length}銘柄）</summary>
          <ul className="mt-2 space-y-1 text-xs">
            {heldRows.map((r) => (
              <li key={r.ticker} className="break-words">
                {r.name} <span className="font-mono text-slate-500">{r.ticker}</span>:{" "}
                {r.state ? (
                  <>
                    {holdingLabel(r.state.holding)}{r.state.holding && r.state.stress > 0 ? "・警戒" : ""}（4灯のうち{r.state.stress}灯・判断日 {r.state.time}{r.isNext ? "" : "・最終行"}）
                    {!r.state.holding && <>｜{accountNote(holdings, r.ticker)}</>}
                  </>
                ) : (
                  <>計算できません（{r.skipped}）</>
                )}
                ｜<Link href={deriskPanelHref(r.ticker)} className="text-blue-700 underline underline-offset-2">詳細</Link>
              </li>
            ))}
          </ul>
        </details>
      )}

      {targetsPending && targetProgress.total > 0 && (
        <p data-targets-pending role="status" className="rounded border border-slate-200 p-2 text-xs text-slate-600">
          狙い銘柄（判定に入れません）: 取得中 {targetProgress.done}/{targetProgress.total}。判定は保有銘柄だけで出しています。
        </p>
      )}

      {!targetsPending && targetRows.length > 0 && (
        <details className="rounded border border-slate-200 p-2">
          <summary className="cursor-pointer text-xs text-slate-600">狙い銘柄（判定に入れません・{targetRows.length}銘柄）</summary>
          <ul className="mt-2 space-y-1 text-xs">
            {targetRows.map((r) => (
              <li key={r.ticker} className="break-words">
                {r.name} <span className="font-mono text-slate-500">{r.ticker}</span>:{" "}
                {r.state ? <>退避規則 {holdingLabel(r.state.holding)}（4灯のうち{r.state.stress}灯）</> : <>計算できません（{r.skipped}）</>}
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs">
            <Link href="/portfolio" className="text-blue-700 underline underline-offset-2">狙い銘柄の詳細はポートフォリオへ</Link>
          </p>
        </details>
      )}
    </section>
  );
}
