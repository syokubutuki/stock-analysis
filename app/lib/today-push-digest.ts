// /today の寄り前の通知（T6）: 計算層の結果から「送るか・何を送るか」を決める純関数。
// server import なし（cron とテストから使う）。
//
// 送るのは状態が変わった日と、判定できなかった日だけ（設計書 §13「毎日の通知」は作らない）。
// 同じ内容の通知を毎朝くり返さないため、前回送った内容（lastKey）と比べる。
//
// lastKey の形（呼び出し側には不透明な文字列）: JSON {"r": 変化の集合 | null, "u": 判定不能の理由の集合 | null}
//   ・review       : 今回の変化の集合に、これまでに送った r に無い要素が1つでもあれば送る。r は**和集合**で積む
//                    （{A,B}→{A}→{A,B} と行き来しても B を何度も送らない。独立レビュー M2）。u は消す
//                    （判定できたので「この理由での通知は止まります」の期間は終わり）。
//   ・undetermined : 理由を本文と同じ分類（reasonLabel）にした集合に、これまでに送った u に無い分類があれば送る。
//                    u も和集合で積む（^VIX→KRE→両方 のように銘柄だけ変わる朝に毎朝送らない。M1）。r は残す
//                    （判定できなかった日を挟んでも、確認されていない同じ変化を再び送らない）。
//   ・no-change    : 送らない。lastKey を消す。後日また同じ変化・同じ理由が起きれば、再び送る。
//                    （{A,B}→{A}→{}→{B} は B を送る。{A,B}→{A}→{A,B} は送らない）
//   ・no-baseline  : 送らない。lastKey はそのまま（サーバーの snapshot は必ず基準を持つので、通常は起きない）。
// 基準が変わった（「確認した」）ら、保存層（today-push-db.ts の putSnapshot）が lastKey を消す。

import type { TodayBrief, TodayChange } from "./today-types";
import type { TodayPushKind, TodayPushPayload } from "./today-push-types";

export interface TodayPushDecision {
  /** 送るときだけ。 */
  send: { kind: TodayPushKind; payload: TodayPushPayload } | null;
  /** 次回の比較に使う値（recordRun でそのまま保存する）。null は「平常」。 */
  nextKey: string | null;
  /** 今回の種類（送らなかった場合も含む）。no-change・no-baseline は null。 */
  kind: TodayPushKind | null;
  /** 送らなかった理由・判定できなかった理由の要約（銘柄名を含まない）。 */
  reason: string | null;
}

interface KeyState { r: string[] | null; u: string[] | null }

export const TODAY_PUSH_TITLE_REVIEW = "確認が必要です";
export const TODAY_PUSH_TITLE_UNDETERMINED = "今朝は判定できませんでした";
const STOP_NOTE = "判定できるようになるまで、この理由での通知は止まります。";
const OPEN_NOTE = "/today で内容を確認してください。";

function parseKey(lastKey: string | null): KeyState {
  if (!lastKey) return { r: null, u: null };
  try {
    const v = JSON.parse(lastKey) as unknown;
    if (typeof v !== "object" || v === null) return { r: null, u: null };
    const o = v as Record<string, unknown>;
    const arr = (x: unknown) => (Array.isArray(x) && x.every((s) => typeof s === "string") ? (x as string[]) : null);
    return { r: arr(o.r), u: arr(o.u) };
  } catch {
    return { r: null, u: null };
  }
}

function encodeKey(s: KeyState): string | null {
  if (s.r === null && s.u === null) return null;
  return JSON.stringify({ r: s.r, u: s.u });
}

const isNew = (current: readonly string[], sent: readonly string[] | null) => sent === null || current.some((x) => !sent.includes(x));
const union = (a: readonly string[] | null, b: readonly string[]) => [...new Set([...(a ?? []), ...b])].sort();

/** 判定に効いた変化1件の正規形（種類・銘柄・from→to）。 */
export function changeKey(c: TodayChange): string {
  switch (c.kind) {
    case "derisk-holding": return `derisk-holding:${c.ticker}:${c.from}>${c.to}`;
    case "derisk-lights": return `derisk-lights:${c.ticker}:${[...c.from].sort().join(",")}>${[...c.to].sort().join(",")}`;
    case "vol-stage": return `vol-stage:${c.from}>${c.to}`;
    case "corr-stage": return `corr-stage:${c.from}>${c.to}`;
    case "review-condition": return `review-condition:${c.ticker}:${c.recordId}:${c.from ?? "-"}>${c.status}`;
  }
}

/**
 * 判定不能の理由の正規形。日付と（）内の詳細（取得エラーの文面・最終行の日付など）を落とす。
 * 落とさないと「価格が古い: X・最終行 11-20」が翌朝「11-21」になり、同じ理由なのに毎朝送ってしまう。
 */
export function reasonKey(reason: string): string {
  return reason
    .replace(/（[^）]*）/g, "")
    .replace(/\d{4}-\d{2}-\d{2}/g, "#")
    .replace(/\s+/g, " ")
    .trim();
}

const CHANGE_LABELS: { label: string; kinds: TodayChange["kind"][] }[] = [
  { label: "退避規則", kinds: ["derisk-holding", "derisk-lights"] },
  { label: "ボラ段階", kinds: ["vol-stage"] },
  { label: "相関段階", kinds: ["corr-stage"] },
  { label: "見直し条件", kinds: ["review-condition"] },
];

/** 本文に使う判定不能の理由の分類（銘柄名を出さない）。 */
function reasonLabel(reason: string): string {
  if (reason.includes("米国の終値が未確定")) return "米国終値の未確定";
  if (reason.startsWith("参照系列")) return "参照系列（^VIX・KRE）の取得";
  if (reason.startsWith("価格が古い")) return "価格が古い銘柄";
  if (reason.includes("価格を取得できませんでした") || reason.includes("価格がありません")) return "価格の取得失敗";
  if (reason.includes("退避規則の状態が出ません")) return "退避規則の状態が出ない銘柄";
  if (reason.includes("保有の登録がありません")) return "保有の登録なし";
  if (reason.startsWith("基準は計算の版")) return "計算の版の変更（もう一度「確認した」が必要）";
  return "その他";
}

function tagOf(brief: TodayBrief): string {
  return `today-${brief.decisionDate ?? "undetermined"}`;
}

/** 判定不能として扱う理由の一覧（未確定の判定・provisional・基準の版違い）。空なら判定できている。 */
function undeterminedReasons(brief: TodayBrief): string[] {
  const out: string[] = [];
  if (brief.verdict === "undetermined") out.push(...brief.undeterminedReasons);
  if (brief.provisional) out.push(brief.provisional.reason);
  if (brief.baselineRejected) out.push(brief.baselineRejected);
  if (brief.verdict === "undetermined" && out.length === 0) out.push("判定不能（理由不明）");
  return out;
}

export function decideTodayPush(brief: TodayBrief, lastKey: string | null): TodayPushDecision {
  const prev = parseKey(lastKey);
  const reasons = undeterminedReasons(brief);

  if (reasons.length > 0) {
    const keys = [...new Set(reasons.map(reasonLabel))].sort();
    const labels = [...new Set(reasons.map(reasonLabel))];
    const next = encodeKey({ r: prev.r, u: union(prev.u, keys) });
    const summary = `${labels.join("・")}。`;
    if (!isNew(keys, prev.u)) return { send: null, nextKey: next, kind: "undetermined", reason: `判定不能（前回と同じ理由のため送らない）: ${summary}` };
    return {
      send: {
        kind: "undetermined",
        payload: { kind: "undetermined", title: TODAY_PUSH_TITLE_UNDETERMINED, body: `${summary}${STOP_NOTE}${OPEN_NOTE}`, url: "/today", tag: tagOf(brief) },
      },
      nextKey: next,
      kind: "undetermined",
      reason: `判定不能: ${summary}`,
    };
  }

  if (brief.verdict === "review") {
    const keys = [...new Set(brief.changes.map(changeKey))].sort();
    const next = encodeKey({ r: union(prev.r, keys), u: null });
    const parts = CHANGE_LABELS
      .map(({ label, kinds }) => ({ label, n: brief.changes.filter((c) => kinds.includes(c.kind)).length }))
      .filter((p) => p.n > 0)
      .map((p) => `${p.label} ${p.n}件`);
    if (!isNew(keys, prev.r)) return { send: null, nextKey: next, kind: "review", reason: "前回送った変化から増えていないため送らない" };
    return {
      send: {
        kind: "review",
        payload: { kind: "review", title: TODAY_PUSH_TITLE_REVIEW, body: `${parts.join("・")}。${OPEN_NOTE}`, url: "/today", tag: tagOf(brief) },
      },
      nextKey: next,
      kind: "review",
      reason: null,
    };
  }

  if (brief.verdict === "no-change") return { send: null, nextKey: null, kind: null, reason: "変更なし" };
  // no-baseline（基準の版違いは上で判定不能として扱った）。
  return { send: null, nextKey: lastKey, kind: null, reason: "基準がありません" };
}
