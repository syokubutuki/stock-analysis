"use client";

// 層B ─ 持ち高全体のリスク（設計書 §4.4・§6・§3.2）。折りたためる（初期は開いた状態）。
// 円の数字は計算層（today-brief.ts の TodayRisk）の「正の損失率（%）× 株式評価額」だけ。画面では新しい計算をしない。
// 根拠の文面は today-evidence.ts から受け取り、ここに直書きしない。
// 出さないもの（§11.5〜7・§13）: 取得単価・含み損益・買値からの距離、上昇/下落の見込み、
// 買い/売りの推奨、総合点、銘柄別の退避規則の成績。チャートは足さない。

import Link from "next/link";
import { useState, type ReactNode } from "react";
import EvidenceSummary from "../analysis/EvidenceSummary";
import { EVIDENCE_METHOD_LABELS, type AnalysisEvidence } from "../../lib/analysis-evidence";
import type { CashResult } from "../../hooks/useTodayBrief";
import type { PortfolioCash } from "../../lib/today-baseline";
import {
  CASH_MISSING_NOTE,
  CASH_VIRTUAL_NOTE,
  CRISIS_2008_PENDING,
  crisis2008Evidence,
  todayEvidenceCatalog,
  yenNotes,
} from "../../lib/today-evidence";
import { CRISIS_WINDOW_END, CRISIS_WINDOW_START } from "../../lib/today-crisis";
import type { TodayBrief, TodayCrisis, TodayHolding, TodayRisk, TodayRiskItem, TodayThesisRow } from "../../lib/today-types";
import TodayRiskGuide from "./TodayRiskGuide";
import { RISK_MODE_LABELS, THESIS_STATUS_LABELS, formatJst, formatPct, formatYen, parseCashInput, periodYears } from "./todayLabels";

export interface TodayLayerBProps {
  brief: TodayBrief;
  /** 現金（円）。未入力は null。 */
  cash: PortfolioCash | null;
  /** 保存されている現金の値が壊れていて読めないときの理由。 */
  cashError?: string | null;
  /** 現金を保存する（null は未入力に戻す）。保存はフック側（setCash）が行う。失敗は理由が返る。 */
  onCashChange: (yen: number | null) => CashResult;
  /** 保有と狙い（通貨・口座区分・株数を含む）。 */
  holdings?: TodayHolding[];
  /** brief を計算したときの now（リンクの組み立てなどに使う）。 */
  now?: Date;
  /** 2008年型（T5）。長期データの取得前・未配線なら null（「取得中」と出す）。 */
  crisis?: TodayCrisis | null;
  /** 長期データの取得の進み具合。 */
  crisisProgress?: { done: number; total: number } | null;
  /** 取得層が長期データに入れた修復（銘柄ごとの1文）。2008年型の行に開示する。 */
  crisisRepairs?: readonly string[];
}

const NO_REPAIRS: readonly string[] = [];

// ───────────────────────── 小さな部品 ─────────────────────────

function MethodTag({ evidence }: { evidence: AnalysisEvidence | null }) {
  return (
    <span className="text-[11px] text-slate-500">
      方式: {evidence ? EVIDENCE_METHOD_LABELS[evidence.method] : "—（計算していないため付けません）"}
    </span>
  );
}

function ModeBadge({ mode }: { mode: TodayRisk["mode"] }) {
  return (
    <span
      data-mode={mode}
      className={`mr-1 inline-block rounded px-1 text-[11px] font-semibold ${mode === "virtual" ? "bg-amber-100 text-amber-800" : "bg-slate-100 text-slate-600"}`}
    >
      {RISK_MODE_LABELS[mode]}
    </span>
  );
}

interface LossRowSpec {
  key: string;
  label: ReactNode;
  /** 正の損失率（%）。null なら reason を出す。 */
  pct: number | null;
  reason?: string | null;
  /** 数字の下に添える注記（月数・山と谷など）。 */
  note?: ReactNode;
  evidence: AnalysisEvidence | null;
  /** 数字の代わりに出す状態（2008年型の「取得中」「計算できません」）。 */
  status?: string;
  /** 対象期間の表示を差し替える（2008年型は窓の中の期間）。省略時は共通期間。 */
  period?: string | null;
}

function LossRow({ row, risk }: { row: LossRowSpec; risk: TodayRisk }) {
  const period = row.period !== undefined ? row.period : risk.commonStart && risk.commonEnd ? `${risk.commonStart}〜${risk.commonEnd}` : null;
  return (
    <li data-row={row.key} className="border-t border-slate-100 py-2 first:border-t-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <span className="text-sm text-slate-700">{row.label}</span>
        {row.status ? (
          <span data-status className="text-sm font-semibold text-slate-600">{row.status}</span>
        ) : row.pct !== null ? (
          <span className="text-base font-bold tabular-nums text-slate-900">
            <ModeBadge mode={risk.mode} />
            <span data-yen>{formatYen((risk.equityYen * row.pct) / 100, true)}</span>
          </span>
        ) : (
          <span className="text-sm text-slate-600">出せません</span>
        )}
      </div>
      {row.status ? null : row.pct !== null ? (
        <p className="mt-0.5 text-xs text-slate-600 break-words">
          株式評価額の <span data-pct>{formatPct(row.pct)}</span>
          {risk.totalYen !== null && risk.totalYen > 0 && (
            <>・総資産の <span data-pct-total>{formatPct((row.pct * risk.equityYen) / risk.totalYen)}</span></>
          )}
          {period && <>｜{RISK_MODE_LABELS[risk.mode]}・対象期間 {period}</>}
        </p>
      ) : (
        <p className="mt-0.5 text-xs text-slate-600 break-words">理由: {row.reason ?? "計算層から値が返りませんでした"}</p>
      )}
      {row.note && <p className="mt-0.5 text-xs text-slate-600 break-words">{row.note}</p>}
      <div className="mt-1 flex flex-wrap items-baseline gap-x-3">
        <MethodTag evidence={row.evidence} />
      </div>
      {row.evidence && (
        <details className="mt-1">
          <summary className="cursor-pointer text-[11px] text-slate-600">根拠を開く</summary>
          <div className="mt-2"><EvidenceSummary evidence={row.evidence} /></div>
        </details>
      )}
    </li>
  );
}

/**
 * 相関が危機時水準の悪い日。同じ正規近似どうし（全期間の相関 → 危機時の相関）で並べる。
 * 上の履歴の「悪い日」（実際の分布）と比べると、正規近似は裾が薄いので小さく見え、「危機時の方がまし」と読まれるため。
 */
function StressPairRow({ risk, evidence }: { risk: TodayRisk; evidence: AnalysisEvidence | null }) {
  const period = risk.commonStart && risk.commonEnd ? `${risk.commonStart}〜${risk.commonEnd}` : null;
  const side = (label: string, pct: number | null, item: TodayRiskItem, attr: string) => (
    <div className="min-w-0" data-side={attr}>
      <p className="text-[11px] text-slate-500">{label}</p>
      {pct !== null ? (
        <p className="tabular-nums">
          <span className="text-base font-bold text-slate-900"><ModeBadge mode={risk.mode} /><span data-yen>{formatYen((risk.equityYen * pct) / 100, true)}</span></span>
          <span className="ml-1 text-xs text-slate-600">（株式評価額の <span data-pct>{formatPct(pct)}</span>）</span>
        </p>
      ) : (
        <p className="text-xs text-slate-600 break-words">出せません（{nullReason(risk, item) ?? "計算層から値が返りませんでした"}）</p>
      )}
    </div>
  );
  return (
    <li data-row="stress-bad-day" className="border-t border-slate-100 py-2">
      <p className="text-sm text-slate-700">相関が危機時水準の悪い日（正規近似どうしの比較）</p>
      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
        {side("全期間の相関", risk.normalBadDayPct, "normalBadDay", "normal")}
        <span aria-hidden="true" className="text-slate-400">→</span>
        {side("危機時の相関", risk.stressBadDayPct, "stressBadDay", "stress")}
      </div>
      <p className="mt-1 text-xs text-slate-600 break-words">
        左右の差が、相関が危機時の水準に上がる分です。どちらも正規分布で近似した値で、上の「悪い日」（実際の日次リターンの下位5%）より小さく見えても、危機時の方がましという意味ではありません。
        {period && <>｜{RISK_MODE_LABELS[risk.mode]}・対象期間 {period}</>}
      </p>
      <div className="mt-1"><MethodTag evidence={evidence} /></div>
      {evidence && (
        <details className="mt-1">
          <summary className="cursor-pointer text-[11px] text-slate-600">根拠を開く</summary>
          <div className="mt-2"><EvidenceSummary evidence={evidence} /></div>
        </details>
      )}
    </li>
  );
}

// ───────────────────────── 現金の入力 ─────────────────────────

function CashInput({ cash, cashError, onCashChange }: Pick<TodayLayerBProps, "cash" | "cashError" | "onCashChange">) {
  const [text, setText] = useState(() => (cash ? String(cash.yen) : ""));
  const [msg, setMsg] = useState<{ kind: "error" | "ok"; text: string } | null>(null);

  const save = (value: string) => {
    const parsed = parseCashInput(value);
    if ("error" in parsed) {
      setMsg({ kind: "error", text: parsed.error });
      return;
    }
    // 入力値をその場で計算に使わない。保存 → フックの再計算に任せる。
    const res = onCashChange(parsed.yen);
    if (!res.ok) setMsg({ kind: "error", text: `保存できませんでした: ${res.error}` });
    else setMsg({ kind: "ok", text: parsed.yen === null ? "現金を未入力に戻しました。" : "保存しました。" });
  };

  return (
    <form
      aria-label="現金の入力"
      className="space-y-1 rounded border border-slate-200 p-2"
      onSubmit={(e) => {
        e.preventDefault();
        save(text);
      }}
    >
      <label htmlFor="today-cash" className="block text-xs font-semibold text-slate-700">現金（円）</label>
      <div className="flex flex-wrap items-center gap-2">
        <input
          id="today-cash"
          type="text"
          inputMode="numeric"
          autoComplete="off"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="例: 1000000（空にすると未入力）"
          className="w-full min-w-0 max-w-[16rem] rounded border border-slate-300 px-2 py-1 text-sm tabular-nums"
        />
        <button type="submit" className="rounded border border-slate-300 bg-white px-3 py-1 text-sm hover:bg-slate-50">保存</button>
        {cash && (
          <button
            type="button"
            onClick={() => {
              setText("");
              save("");
            }}
            className="rounded border border-slate-300 bg-white px-3 py-1 text-sm text-slate-600 hover:bg-slate-50"
          >
            未入力に戻す
          </button>
        )}
      </div>
      <p className="text-[11px] text-slate-500">
        {cash ? <>保存済み: {formatYen(cash.yen)}（{formatJst(cash.updatedAt)} に更新）。この端末だけに保存します。</> : <>未入力です。この端末だけに保存します。</>}
      </p>
      {cashError && <p role="alert" className="text-xs text-red-700">保存されている現金を読めません: {cashError}</p>}
      {msg && (
        <p role={msg.kind === "error" ? "alert" : "status"} className={`text-xs ${msg.kind === "error" ? "text-red-700" : "text-slate-600"}`}>
          {msg.text}
        </p>
      )}
    </form>
  );
}

// ───────────────────────── 保有理由の点検 ─────────────────────────

const THESIS_TONE: Record<TodayThesisRow["status"], string> = {
  within: "text-slate-700",
  "suspected-change": "text-red-700 font-semibold",
  deadline: "text-red-700 font-semibold",
  insufficient: "text-slate-500",
  waiting: "text-slate-500",
  unrecorded: "text-slate-500",
};

const THESIS_ORDER: TodayThesisRow["status"][] = ["within", "suspected-change", "deadline", "insufficient", "waiting", "unrecorded"];

function ThesesBlock({ theses, reason, nameOf }: { theses: TodayThesisRow[] | null; reason: string | null; nameOf: (t: string) => string }) {
  if (theses === null) {
    return (
      <div className="space-y-1">
        <p className="text-sm text-slate-800">保有理由: <span className="font-semibold">記録を読み出せませんでした</span></p>
        <p className="text-xs text-slate-600 break-words">
          理由: {(reason ?? "判断記録の読み出しに失敗しました").replace(/。+$/, "")}。記録が無い（未記録）という意味ではありません。
        </p>
        <p><Link href="/decision/theses" className="text-[11px] text-blue-700 underline underline-offset-2">記録の一覧</Link></p>
      </div>
    );
  }
  const counts = THESIS_ORDER.map((s) => [s, theses.filter((t) => t.status === s).length] as const).filter(([, n]) => n > 0);
  return (
    <div className="space-y-1">
      <p className="text-sm text-slate-800 break-words">
        保有理由{" "}
        {counts.length > 0 ? counts.map(([s, n]) => `${THESIS_STATUS_LABELS[s]} ${n}`).join("・") : "保有銘柄がありません"}
      </p>
      <p className="text-[11px] text-slate-500">方式: —（予測ではないため付けません）。記録を凍結した日と書いた内容で点検します。</p>
      <ul className="space-y-1 text-xs">
        {theses.map((t) => (
          <li key={t.ticker} data-thesis={t.ticker} className="break-words">
            {nameOf(t.ticker)} <span className="font-mono text-slate-500">{t.ticker}</span>:{" "}
            <span className={THESIS_TONE[t.status]}>{THESIS_STATUS_LABELS[t.status]}</span>
            {t.frozenAt && <span className="text-slate-500">（凍結 {formatJst(t.frozenAt)}）</span>}
            ｜
            {t.recordId === null ? (
              <Link href="/decision/theses" className="text-blue-700 underline underline-offset-2">保有理由を記録する</Link>
            ) : (
              <Link href={`/decision/records?id=${encodeURIComponent(t.recordId)}`} className="text-blue-700 underline underline-offset-2">記録の評価を開く</Link>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

// ───────────────────────── 本体 ─────────────────────────

function nullReason(risk: TodayRisk, item: TodayRiskItem): string | null {
  return risk.nullReasons[item] ?? null;
}

/**
 * 2008年型の行（T5）。ok は他の損失行と同じ書式。取得中・計算できないときは数字を出さず、
 * 足りない銘柄と理由を並べる（履歴のある銘柄だけの値や、この10年の値で代用しない）。
 */
function crisisRow(
  risk: TodayRisk,
  crisis: TodayCrisis | null,
  progress: { done: number; total: number } | null,
  nameOf: (t: string) => string,
  repairs: readonly string[],
): LossRowSpec {
  const label = `2008年型（${CRISIS_WINDOW_START.slice(0, 4)}〜${CRISIS_WINDOW_END.slice(0, 4)}年の最大の下落）`;
  if (crisis === null || crisis.status === "pending") {
    return {
      key: "crisis-2008",
      label,
      pct: null,
      status: progress && progress.total > 0 ? `${CRISIS_2008_PENDING.pendingStatus} ${progress.done}/${progress.total}` : CRISIS_2008_PENDING.pendingStatus,
      note: CRISIS_2008_PENDING.pendingNote,
      evidence: null,
    };
  }
  if (crisis.status === "unavailable") {
    return {
      key: "crisis-2008",
      label,
      pct: null,
      status: CRISIS_2008_PENDING.unavailableStatus,
      note: (
        <>
          {crisis.missing.length > 0 && (
            <span className="block">
              {crisis.missing.map((m) => (
                <span key={m.ticker} data-missing={m.ticker} className="block">
                  {nameOf(m.ticker)} <span className="font-mono text-slate-500">{m.ticker}</span> は {m.reason}
                </span>
              ))}
            </span>
          )}
          <span className="block">{CRISIS_2008_PENDING.unavailableNote}</span>
        </>
      ),
      evidence: null,
    };
  }
  return {
    key: "crisis-2008",
    label,
    pct: crisis.pct,
    reason: "計算層から値が返りませんでした",
    period: crisis.commonStart ? `${crisis.commonStart}〜${crisis.windowEnd}` : `${crisis.windowStart}〜${crisis.windowEnd}`,
    note: (
      <>
        {crisis.peak && crisis.trough ? <>山 {crisis.peak} → 谷 {crisis.trough}・</> : <>この期間に下落はありません・</>}
        山は {crisis.windowStart}〜{crisis.windowEnd} の中だけで探す（現在の構成比を当時に当てた仮定の値）
        {repairs.length > 0 && (
          <span data-crisis-repairs className="block text-slate-500">
            長期データの取得時に修復した点（2006年からの全期間）: {repairs.join("／")}
          </span>
        )}
      </>
    ),
    evidence: crisis2008Evidence(crisis, risk),
  };
}

function RiskBody({
  risk,
  nameOf,
  crisis,
  crisisProgress,
  crisisRepairs,
}: {
  risk: TodayRisk;
  nameOf: (t: string) => string;
  crisis: TodayCrisis | null;
  crisisProgress: { done: number; total: number } | null;
  crisisRepairs: readonly string[];
}) {
  const ev = todayEvidenceCatalog(risk);
  const tailMonths = risk.badMonthTailMonths;
  const years = periodYears(risk.commonStart, risk.commonEnd);
  const rows: LossRowSpec[] = [
    {
      key: "bad-day",
      label: "悪い日（下位5%の平均）",
      pct: risk.badDayPct,
      reason: nullReason(risk, "badDay"),
      evidence: ev["bad-day"] ?? null,
    },
    {
      key: "bad-month",
      label: "悪い月（下位5%の平均）",
      pct: risk.badMonthPct,
      reason: nullReason(risk, "badMonth"),
      note:
        risk.badMonthIndependentMonths !== null && tailMonths !== null ? (
          <>独立な月 約{risk.badMonthIndependentMonths}か月・下位5%に当たるのは約{tailMonths.toFixed(1)}か月分（窓は重なっている）</>
        ) : null,
      evidence: ev["bad-month"] ?? null,
    },
    {
      key: "max-drawdown",
      // 共通期間が9年に満たなければ「この10年」と書かない（いちばん履歴の短い銘柄で期間が縮む）。
      label: years !== null && years < 9 ? `対象期間の最大の下落（約${years.toFixed(1)}年）` : "この10年の最大の下落",
      pct: risk.maxDrawdownPct,
      reason: nullReason(risk, "maxDrawdown"),
      note:
        risk.maxDrawdownPct !== null ? (
          <>
            {risk.maxDrawdownPeak && risk.maxDrawdownTrough ? <>山 {risk.maxDrawdownPeak} → 谷 {risk.maxDrawdownTrough}・</> : <>この期間に下落はありません・</>}
            共通期間の開始日 {risk.commonStart ?? "不明"}（いちばん履歴の短い銘柄で決まる）
          </>
        ) : null,
      evidence: ev["max-drawdown"] ?? null,
    },
    crisisRow(risk, crisis, crisisProgress, nameOf, crisisRepairs),
  ];

  const hlEv = ev["hidden-leverage"] ?? null;
  const rcEv = ev["risk-contribution"] ?? null;

  return (
    <>
      <ul aria-label="損失の行">
        {rows.map((r) => <LossRow key={r.key} row={r} risk={risk} />)}
        <StressPairRow risk={risk} evidence={ev["stress-bad-day"] ?? null} />
      </ul>

      <div data-row="hidden-leverage" className="space-y-0.5 border-t border-slate-200 pt-2">
        <p className="text-sm text-slate-800 break-words">
          隠れレバレッジ{" "}
          {risk.hiddenLeverage !== null ? (
            <b data-hl className="tabular-nums">×{risk.hiddenLeverage.toFixed(2)}</b>
          ) : (
            <span className="text-slate-600">出せません（{nullReason(risk, "hiddenLeverage") ?? "計算層から値が返りませんでした"}）</span>
          )}
          {risk.hiddenLeverage !== null && (
            <span className="text-slate-700">
              （危機時の相関では{" "}
              {risk.hiddenLeverageStress !== null ? (
                <b data-hl-stress className="tabular-nums">×{risk.hiddenLeverageStress.toFixed(2)}</b>
              ) : (
                <>出せません: {nullReason(risk, "hiddenLeverageStress") ?? "計算層から値が返りませんでした"}</>
              )}
              ）
            </span>
          )}
        </p>
        <p className="text-[11px] text-slate-500">
          全期間の相関と危機時の相関の2通り。倍率には銘柄どうしの連動と構成比の偏りの両方が入ります（無相関でも構成比が偏っていれば1を超えます）。
          偏りだけを測る実効銘柄数（1/Σw²。相関を含まない）とは別の量です。
        </p>
        <MethodTag evidence={hlEv} />
        {hlEv && (
          <details>
            <summary className="cursor-pointer text-[11px] text-slate-600">根拠を開く</summary>
            <div className="mt-2"><EvidenceSummary evidence={hlEv} /></div>
          </details>
        )}
      </div>

      <div data-row="risk-contribution" className="space-y-0.5 border-t border-slate-200 pt-2">
        <p className="text-sm text-slate-800">リスク寄与の上位</p>
        {risk.topContributors.length > 0 ? (
          <ol className="space-y-0.5 pl-1 text-xs">
            {risk.topContributors.map((c, i) => (
              <li key={c.ticker} className="break-words">
                {i + 1}. {nameOf(c.ticker)} <span className="font-mono text-slate-500">{c.ticker}</span>{" "}
                <span className="tabular-nums font-semibold">{formatPct(c.pctr * 100, 1)}</span>
              </li>
            ))}
          </ol>
        ) : (
          <p className="text-xs text-slate-600">出せません（{nullReason(risk, "topContributors") ?? "計算層から値が返りませんでした"}）</p>
        )}
        <MethodTag evidence={rcEv} />
        {rcEv && (
          <details>
            <summary className="cursor-pointer text-[11px] text-slate-600">根拠を開く</summary>
            <div className="mt-2"><EvidenceSummary evidence={rcEv} /></div>
          </details>
        )}
        <p className="text-[11px]">
          業種の集中は{" "}
          <Link href="/portfolio" className="text-blue-700 underline underline-offset-2">ポートフォリオ（業種・銘柄の選び方）</Link>{" "}
          で見られます。
        </p>
      </div>
    </>
  );
}

export default function TodayLayerB({ brief, cash, cashError, onCashChange, holdings = [], crisis = null, crisisProgress = null, crisisRepairs = NO_REPAIRS }: TodayLayerBProps) {
  const [open, setOpen] = useState(true);
  const nameOf = (t: string) => holdings.find((h) => h.ticker === t)?.name ?? t;
  const risk = brief.risk;
  const un = brief.riskUnavailable;

  // §3.2 の注記。文面は today-evidence.ts の yenNotes（円の各項目の根拠に入る文と同じ）。
  const notes: string[] = risk
    ? yenNotes(risk)
    : un
      ? yenNotes({ mode: "actual", excludedNoShares: un.excludedNoShares, excludedNonJpy: un.excludedNonJpy, excludedNoPrice: un.excludedNoPrice, hasMargin: false })
      : [];
  // 総資産に対する割合が出ない理由。計算層の nullReasons.totalYen（信用建玉を含む・仮想・現金未入力）を優先し、
  // 無ければ従来の文（現金の未入力・仮想）に戻す。
  const cashNote = risk
    ? risk.totalYen === null
      ? (nullReason(risk, "totalYen") ?? (risk.mode === "virtual" ? (cash ? CASH_VIRTUAL_NOTE : CASH_MISSING_NOTE) : CASH_MISSING_NOTE))
      : null
    : null;

  return (
    <section aria-labelledby="today-layer-b" className="rounded-lg border border-slate-200 bg-white p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 id="today-layer-b" className="text-base font-bold text-slate-900">
          <button
            type="button"
            aria-expanded={open}
            aria-controls="today-layer-b-body"
            onClick={() => setOpen((v) => !v)}
            className="inline-flex items-baseline gap-1.5 text-left"
          >
            <span aria-hidden="true" className="text-xs text-slate-500">{open ? "▼" : "▶"}</span>
            B 持ち高全体のリスク
          </button>
        </h2>
        {risk && (
          <p className="text-sm text-slate-700">
            株式評価額 <ModeBadge mode={risk.mode} /><b data-equity className="tabular-nums">{formatYen(risk.equityYen)}</b>
          </p>
        )}
      </div>

      {open && (
        <div id="today-layer-b-body" className="mt-3 space-y-3">
          {risk ? (
            <>
              <p className="text-xs text-slate-600 break-words">
                {RISK_MODE_LABELS[risk.mode]}の金額・対象期間 {risk.commonStart && risk.commonEnd ? `${risk.commonStart}〜${risk.commonEnd}（${risk.commonDays.toLocaleString("ja-JP")}営業日）` : "なし（価格を整列できません）"}・
                対象 {risk.tickers.map(nameOf).join("・")}
                {risk.totalYen !== null && (
                  <>｜現金を含む総資産 <span data-total className="tabular-nums">{formatYen(risk.totalYen)}</span></>
                )}
              </p>
              <RiskBody risk={risk} nameOf={nameOf} crisis={crisis} crisisProgress={crisisProgress} crisisRepairs={crisisRepairs} />
            </>
          ) : (
            <div className="space-y-1">
              <p className="text-sm text-slate-800">円建てのリスクは、いまの入力では計算できません。</p>
              <p className="text-xs text-slate-600 break-words">理由: {un?.reason ?? "計算層から理由が返りませんでした"}</p>
            </div>
          )}

          {(notes.length > 0 || cashNote) && (
            <ul aria-label="注記" className="list-disc space-y-0.5 pl-4 text-xs text-slate-600">
              {notes.map((n) => <li key={n} className="break-words">{n}</li>)}
              {cashNote && <li className="break-words">{cashNote}</li>}
            </ul>
          )}

          <CashInput cash={cash} cashError={cashError} onCashChange={onCashChange} />

          <div className="border-t border-slate-200 pt-2">
            <ThesesBlock
              theses={brief.theses}
              reason={brief.partial.filter((p) => p.item === "review-condition").map((p) => p.reason).join("・") || null}
              nameOf={nameOf}
            />
          </div>

          <TodayRiskGuide />
        </div>
      )}
    </section>
  );
}
