"use client";

// 判定ヘッダー（設計書 §4.2）。判定は計算層の verdict をそのまま出す。ここで判定し直さない。

import { zonedNow } from "../../lib/today-brief";
import { US_STALE_REASON } from "../../lib/today-brief";
import { describeFilledLastClose } from "../../lib/price-sanity";
import type { TodayBaseline, TodayBrief } from "../../lib/today-types";
import type { TodayDuplicateTicker } from "../../hooks/useTodayBrief";
import { PARTIAL_LABELS, formatJst, formatJstTime, formatMonthDay } from "./todayLabels";

export interface TodayVerdictHeaderProps {
  brief: TodayBrief;
  baseline: TodayBaseline | null;
  baselineError: string | null;
  onReload: () => void;
  /** brief を計算した時刻（取得時刻を「今日なら時刻だけ」で出すため）。 */
  now?: Date;
  /** 判定に使った値のうち、いちばん古い取得時刻（epoch ms）。 */
  oldestFetchedAt?: number | null;
  /** 正規化で重なったウォッチリストの行。 */
  duplicateTickers?: TodayDuplicateTicker[];
}

/** 判定不能のとき、いつ再確認すればよいか。理由の種類から決める（判定そのものは変えない）。 */
function recheckHint(reasons: readonly string[]): string[] {
  const out: string[] = [];
  if (reasons.includes(US_STALE_REASON)) out.push("米国の終値が届く 6〜7時（日本時間）以降に、もう一度開いてください。");
  const other = reasons.filter((r) => r !== US_STALE_REASON);
  if (other.some((r) => r.includes("取得できませんでした") || r.includes("価格がありません") || r.includes("参照系列"))) {
    out.push("価格の取得に失敗しています。数分おいてから再読み込みしてください。続く場合は配信元の制限（混雑）の可能性があります。");
  }
  if (other.some((r) => r.startsWith("価格が古い"))) {
    out.push("手元の価格が古いままです。再読み込みで取り直してください。取り直しても同じなら、配信元の更新が遅れています。");
  }
  if (other.some((r) => r.includes("退避規則の状態が出ません"))) {
    out.push("履歴が足りない銘柄は、価格が120行たまるまで判定に入れられません。/portfolio で保有の登録を見直すこともできます。");
  }
  return out;
}

export default function TodayVerdictHeader({ brief, baseline, baselineError, onReload, now, oldestFetchedAt = null, duplicateTickers = [] }: TodayVerdictHeaderProps) {
  // 判断日が東京の今日なら「次の立会日」とは書かない（立会の最中に「次」と出るのを避ける）。
  const decisionIsToday = !!now && !!brief.decisionDate && zonedNow(now, "Asia/Tokyo").date === brief.decisionDate;
  const partialNames = [...new Set(brief.partial.map((p) => PARTIAL_LABELS[p.item]))];
  const partialSuffix = partialNames.length > 0 ? `（一部未判定: ${partialNames.join("・")}）` : "";
  const prov = brief.provisional;

  let title: string;
  let lead: string;
  let tone: string;
  switch (brief.verdict) {
    case "no-change":
      title = `変更なし${partialSuffix}`;
      lead = "前回の確認から、判定に使う状態は変わっていません";
      tone = "border-emerald-300 bg-emerald-50 text-emerald-900";
      break;
    case "review":
      title = `確認が必要（${brief.changes.length}件）${partialSuffix}`;
      lead = `${brief.changes.length}件の状態が変わりました。変わった行を下の「変わったもの」の先頭に出しています`;
      tone = "border-amber-300 bg-amber-50 text-amber-900";
      break;
    case "undetermined":
      title = "判定不能";
      lead = "判定に要るデータが揃わないため、「変更なし」とは言えません";
      tone = "border-red-300 bg-red-50 text-red-900";
      break;
    case "no-baseline":
      if (brief.baselineRejected) {
        title = "前回の基準と比べられません";
        lead = brief.baselineRejected;
        tone = "border-amber-300 bg-amber-50 text-amber-900";
      } else {
        title = "基準がまだありません";
        lead = "いまの状態を下に並べています。確認して［確認した］を押すと、次回からこの状態との差分が出ます";
        tone = "border-slate-300 bg-white text-slate-900";
      }
      break;
  }
  const hints = brief.verdict === "undetermined" ? recheckHint(brief.undeterminedReasons) : [];

  const fetchedText = (() => {
    if (oldestFetchedAt === null || !Number.isFinite(oldestFetchedAt)) return null;
    const iso = new Date(oldestFetchedAt).toISOString();
    const sameDay = now ? formatJst(iso).slice(0, 10) === formatJst(now.toISOString()).slice(0, 10) : false;
    return sameDay ? formatJstTime(iso) : formatJst(iso);
  })();

  return (
    <section aria-label="判定" className="space-y-3">
      <dl className="space-y-1 text-sm text-slate-700">
        <div className="flex flex-wrap gap-x-2">
          <dt className="text-slate-500">判断日</dt>
          <dd className="font-semibold text-slate-900">
            {brief.decisionDate ?? "—"}
            <span className="ml-1 font-normal text-slate-500">{prov ? "（今日の寄りに適用済みの状態）" : decisionIsToday ? "（今日の立会日）" : "（次の立会日）"}</span>
          </dd>
        </div>
        <div className="flex flex-wrap gap-x-2">
          <dt className="text-slate-500">基準</dt>
          <dd className="min-w-0">
            {baseline ? (
              <>
                {formatJst(baseline.ackAt)} に確認（判断日 {baseline.decisionDate} の状態）
                {brief.baselineRejected && <span className="text-amber-800">・計算の版が違うため比較に使っていません</span>}
              </>
            ) : (
              <>まだありません</>
            )}
          </dd>
        </div>
      </dl>
      {prov && (
        <p data-provisional className="text-xs text-amber-800 break-words">
          次の立会日{prov.nextDecisionDate ? `（${prov.nextDecisionDate}）` : ""}の判定は、米国の終値が確定した後（日本時間6〜7時以降）に出ます。いま出しているのは、今日の寄りに適用済みの状態です。
        </p>
      )}
      {brief.usClosedAssumed && (
        <p data-us-closed className="text-xs text-amber-800 break-words">
          米国は {formatMonthDay(brief.usClosedAssumed.date)} を休場とみなし、最新の米国の値で判定しています（その日の行がありません）。
        </p>
      )}
      {brief.verdict !== "undetermined" && (brief.priceFetch?.preSettle.length ?? 0) > 0 && (
        <p data-pre-settle className="text-xs text-amber-800 break-words">
          確定前に取得された行を使っていません:{" "}
          {brief.priceFetch!.preSettle.map((p) => `${p.series}（${formatMonthDay(p.date)}）`).join("・")}。再読み込みで取り直せます。
        </p>
      )}
      {(brief.priceFetch?.filledLastClose ?? []).map((f) => (
        <p key={`fill-${f.series}-${f.time}`} data-filled-close className="text-xs text-sky-800 break-words">
          データ品質: {describeFilledLastClose(f, f.series)}。
        </p>
      ))}
      {(() => {
        const unknown = (brief.priceFetch?.unknown ?? []).filter((u) => u.role !== "target");
        return unknown.length > 0 ? (
          <p data-fetch-unknown className="text-xs text-slate-600 break-words">
            配信元からの取得時刻が分からない価格があります（{unknown.map((u) => u.series).join("・")}。旧い端末のキャッシュなど）。
            これらは時計の上で確定した行を、そのまま確定した終値として使っています。取引時間中に取得された値が混じっていても見分けられません。
          </p>
        ) : null;
      })()}
      {brief.decisionDateDiffers && (
        <p className="text-xs text-amber-800">銘柄によって判断日が異なります（東証と海外・投信の暦、またはデータ最終日の違い）。銘柄ごとの日付は /portfolio の退避規則（横断）で確認してください。</p>
      )}
      {baselineError && (
        <p role="alert" className="text-xs text-red-700 break-words">
          保存されている基準を読めません: {baselineError} 基準が無いものとして表示しています。［確認した］のときに、読めない基準を捨てて新しい基準にするかを選べます。
        </p>
      )}
      {brief.holdingsChanged && (
        <p className="text-xs text-amber-800">前回の確認から持ち高が変わっています。リスクの差は持ち高の変更を含みます。</p>
      )}
      {duplicateTickers.length > 0 && (
        <p data-duplicates className="text-xs text-amber-800 break-words">
          同じ銘柄が複数行あります:{" "}
          {duplicateTickers.map((d) => `${d.raw.join("・")}（${d.raw[0]} の行を使っています）`).join("、")}。
          保有の行があれば最初の保有の行、無ければ最初の行を使い、株数は合算していません。
        </p>
      )}

      <div className={`rounded-lg border p-4 ${tone}`} role="status" aria-live="polite">
        {prov && brief.verdict !== "undetermined" && (
          <p className="mb-1 inline-block rounded bg-white/70 px-1.5 py-0.5 text-xs font-semibold">
            今日の寄りに適用済みの状態での判定（次の立会日{prov.nextDecisionDate ? ` ${prov.nextDecisionDate}` : ""} の判定ではありません）
          </p>
        )}
        <p className="text-2xl font-bold leading-tight break-words">{title}</p>
        <p className="mt-1 text-sm break-words">{lead}</p>
        {brief.verdict === "undetermined" && (
          <>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
              {brief.undeterminedReasons.map((r) => <li key={r} className="break-words">{r}</li>)}
            </ul>
            {hints.map((h) => <p key={h} className="mt-2 text-sm">{h}</p>)}
            <button type="button" onClick={onReload} className="mt-3 rounded border border-red-300 bg-white px-3 py-1.5 text-sm text-red-800 hover:bg-red-100">再読み込み</button>
          </>
        )}
        {brief.partial.length > 0 && brief.verdict !== "undetermined" && (
          <ul className="mt-2 space-y-0.5 text-xs">
            {brief.partial.map((p, i) => (
              <li key={`${p.item}-${i}`} className="break-words">未判定（{PARTIAL_LABELS[p.item]}）: {p.reason}</li>
            ))}
          </ul>
        )}
      </div>
      {fetchedText && <p data-fetched className="text-[11px] text-slate-500">データの取得 {fetchedText}（いちばん古いもの）</p>}
    </section>
  );
}
