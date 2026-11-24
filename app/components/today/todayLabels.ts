// /today の表示用の小さな変換（ラベル・日付の書式・リンク）。計算はしない。
// 段階・損失・判定の値は計算層（app/lib/today-brief.ts）の出力をそのまま出す。

import { decisionHref, defaultDecisionContext, marketToday } from "../../lib/decision-context";
import { isFundCode, yahooSymbolFromTicker } from "../../lib/instrument-resolver";
import { LIGHT_LABELS, type LightKey } from "../../lib/derisk-rule";
import type { TodayPartial } from "../../lib/today-types";

export const PARTIAL_LABELS: Record<TodayPartial["item"], string> = {
  "vol-stage": "ボラ段階",
  "corr-stage": "相関段階",
  "review-condition": "見直し条件",
};

export const THESIS_STATUS_LABELS = {
  within: "想定内",
  "suspected-change": "前提変化の疑い",
  deadline: "期限到達",
  insufficient: "判断材料不足",
  waiting: "観測待ち",
  unrecorded: "未記録",
} as const;

export const holdingLabel = (holding: boolean) => (holding ? "保有" : "現金");

export const lightsLabel = (keys: readonly LightKey[]) => (keys.length === 0 ? "点灯なし" : keys.map((k) => LIGHT_LABELS[k]).join("・"));

/** 退避規則の1銘柄版（成績・エピソードはこちらにだけある）。 */
export const deriskPanelHref = (ticker: string) => `/?ticker=${encodeURIComponent(ticker)}&panel=regime-derisk`;

/**
 * 判断を進めるリンク（/decision?ticker=…）。既存の decisionHref で組む。
 * 銘柄コードは yahooSymbolFromTicker で正規化する（「7203」→「7203.T」）。
 * 日付を解釈する市場は、東証の銘柄と投信コードなら日本、それ以外は米国とする（/decision で変えられる）。
 * asOf はその市場の今日にする。東京の午前は米国ではまだ前日なので、東京の日付を入れると
 * /decision で「未来の判断日」として弾かれる。
 */
export function decisionLink(ticker: string, now: Date): string {
  const symbol = yahooSymbolFromTicker(ticker) ?? ticker;
  const market = symbol.endsWith(".T") || isFundCode(symbol) ? "JP" : "US";
  return decisionHref({ ...defaultDecisionContext(now), ticker: symbol, market, asOf: marketToday(market, now) });
}

const JST = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

/** ISO の時刻を日本時間の「YYYY/MM/DD HH:mm」に。読めなければそのまま返す。 */
export function formatJst(iso: string): string {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? JST.format(new Date(t)) : iso;
}

const JST_TIME = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", hour: "2-digit", minute: "2-digit" });

/** ISO の時刻を日本時間の「HH:mm」に。 */
export function formatJstTime(iso: string): string {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? JST_TIME.format(new Date(t)) : iso;
}

/** 「YYYY-MM-DD」を「M月D日」に（暦日の表記を変えるだけで、時差の換算はしない）。 */
export function formatMonthDay(date: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  return m ? `${Number(m[2])}月${Number(m[3])}日` : date;
}

/**
 * 共通期間の長さ（年）。暦日の差を365.25で割る。表示の言い換え（「この10年」か「対象期間」か）にだけ使う。
 * 日付が読めなければ null。
 */
export function periodYears(start: string | null, end: string | null): number | null {
  if (!start || !end) return null;
  const a = Date.parse(`${start}T00:00:00Z`), b = Date.parse(`${end}T00:00:00Z`);
  return Number.isFinite(a) && Number.isFinite(b) && b >= a ? (b - a) / (365.25 * 86400000) : null;
}

// ── 層C（判断の記録）用。文言は /decision/records（DecisionEvaluationPanel）に合わせる。 ──

/** 事後評価の状態（EvaluationState）。 */
export const EVALUATION_STATE_LABELS = {
  waiting: "観測待ち",
  partial: "部分観測",
  complete: "評価完了",
  unavailable: "欠測・不足で評価不可",
} as const;

/** 事後評価の出自（EvaluationOrigin）。前向きに数えるのは prospective だけ。 */
export const EVALUATION_ORIGIN_LABELS = {
  prospective: "時点確認済みの前向き",
  retrospective: "過去as-of・遡及",
  local: "端末由来・後日同期・未受付",
  unverified: "時点・正本の確認不足",
} as const;

/** 確認の履歴に残した判定（TodayVerdict）。 */
export const LOG_VERDICT_LABELS = {
  "no-change": "変更なし",
  review: "確認が必要",
  undetermined: "判定不能",
  "no-baseline": "基準なし",
} as const;

// ───────────────────────── 層B（持ち高全体のリスク）用 ─────────────────────────

/** 実額か仮想か（TodayRisk.mode）。仮想の金額にはこの語を必ず付ける（§3.2）。 */
export const RISK_MODE_LABELS = { actual: "実額", virtual: "仮想" } as const;

const YEN = new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 0 });

/** 円を「1,234,567円」に（整数に丸める）。損失は loss=true で「−」を付ける。 */
export function formatYen(yen: number, loss = false): string {
  const v = Math.round(Math.abs(yen));
  return `${loss && v > 0 ? "−" : yen < 0 && !loss ? "−" : ""}${YEN.format(v)}円`;
}

/** 割合（%）を小数2桁で。 */
export const formatPct = (pct: number, digits = 2) => `${pct.toFixed(digits)}%`;

/**
 * 現金の入力欄の文字列を円に。空（空白のみ）は null（未入力に戻す）。
 * 数字以外が混ざる・負数・小数は { error }。「,」「円」「 」は読み飛ばす。
 */
export function parseCashInput(text: string): { yen: number | null } | { error: string } {
  const s = text.replace(/[,，\s円]/g, "").replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  if (s === "") return { yen: null };
  if (!/^\d+$/.test(s)) return { error: "現金は0以上の整数（円）で入力してください。" };
  const v = Number(s);
  if (!Number.isSafeInteger(v)) return { error: "現金の値が大きすぎます。" };
  return { yen: v };
}
