// /today の寄り前の通知（T6）のサーバー側の入力検証と、送信の差し込み口の型。
// API（today-push-api.ts）・送信（today-push-send.server.ts）・cron（today-push-cron.ts）が共有する。
// テストから読めるように server-only・@vercel/postgres・web-push を読み込まない。
//
// 厳しくする理由:
//   ・endpoint はサーバーが POST する宛先。任意の URL を許すと、サーバーを踏み台にした SSRF になる。
//     既知のプッシュサービスのホストだけを通す（送信の直前にも同じ検査をする）。
//   ・snapshot の baseline.holdingsKey は実株数を含む値。空文字以外を拒み、金額に繋がる値がサーバーに
//     届かないことをコードで縛る（相対株数から作り直すのはサーバーの役目）。

import { yahooSymbolFromTicker } from "./instrument-resolver";
import { isTodayBaseline } from "./today-baseline";
import {
  TODAY_PUSH_HOLDINGS_MAX,
  type TodayPushHolding,
  type TodayPushPayload,
  type TodayPushSnapshotInput,
  type TodayPushSubscriptionInput,
} from "./today-push-types";

/** POST の本文の上限（文字数）。超えたら 413。 */
export const TODAY_PUSH_BODY_LIMIT = 200_000;
export const TODAY_PUSH_ENDPOINT_MAX = 2000;
/** テスト通知の間隔（同じ端末）。 */
export const TODAY_PUSH_TEST_INTERVAL_MS = 60_000;
/** 基準の銘柄数の上限（保有の上限より緩くする: 確認した後に保有を減らした場合も読めるように）。 */
const BASELINE_TICKERS_MAX = 200;
const BASELINE_REVIEW_MAX = 2000;
const TICKER_MAX = 32;

/** 送信の結果。404/410 は宛先の失効（gone）。 */
export type TodayPushSendResult = { ok: true } | { ok: false; gone: boolean; status: number | null };

/** 送信の差し込み口。実物は today-push-send.server.ts（web-push）。テストは偽物を渡す。 */
export interface TodayPushSender {
  send(subscription: TodayPushSubscriptionInput, payload: TodayPushPayload): Promise<TodayPushSendResult>;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const keysOf = (o: Obj) => Object.keys(o).sort().join();

/**
 * 既知のプッシュサービスのホスト。完全一致か、ラベルを1つ以上前に持つ接尾辞一致だけ。
 *   Chrome（FCM）: fcm.googleapis.com
 *   Firefox     : *.push.services.mozilla.com
 *   Edge（WNS）  : *.notify.windows.com
 *   Safari      : web.push.apple.com だけ（*.push.apple.com には APNs のプロバイダ API 等の別のサービスが含まれる）
 */
const EXACT_HOSTS = new Set(["fcm.googleapis.com", "web.push.apple.com"]);
const HOST_SUFFIX_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:push\.services\.mozilla\.com|notify\.windows\.com)$/;

export function isAllowedPushEndpoint(v: unknown): v is string {
  if (typeof v !== "string" || v.length === 0 || v.length > TODAY_PUSH_ENDPOINT_MAX) return false;
  // 空白・制御文字は URL の解釈で黙って落ちるので、元の文字列の段階で拒む。
  if (/[\s\u0000-\u001f\u007f]/.test(v)) return false;
  let url: URL;
  try { url = new URL(v); } catch { return false; }
  if (url.protocol !== "https:") return false;
  if (url.username || url.password) return false;
  if (url.port !== "") return false;
  // 正規形（new URL(v).href と同じ文字列）だけを通す。大文字のホスト・":443"・"https:fcm…" などの別表記を
  // 許すと、同じ宛先が別のハッシュになり、所有者またぎの移動やテスト通知の間隔を回避できる。
  // 書き直して受け付けると、端末がハッシュする PushSubscription.endpoint（ブラウザが返す正規形）と
  // サーバーのハッシュが食い違うので、書き直さずに断る。
  if (url.href !== v) return false;
  const host = url.hostname;
  return EXACT_HOSTS.has(host) || HOST_SUFFIX_RE.test(host);
}

const B64URL_RE = /^[A-Za-z0-9_-]+={0,2}$/;
function base64UrlBytes(v: unknown, maxChars: number): number | null {
  if (typeof v !== "string" || v.length === 0 || v.length > maxChars || !B64URL_RE.test(v)) return null;
  const s = v.replace(/=+$/, "");
  if (s.length % 4 === 1) return null;
  return Math.floor((s.length * 3) / 4);
}

/** PushSubscription.toJSON() の送信に要る欄。p256dh は非圧縮の P-256 公開鍵（65 バイト）、auth は 16 バイト以上。 */
export function validatePushSubscription(v: unknown): v is TodayPushSubscriptionInput {
  if (!isObj(v) || keysOf(v) !== "endpoint,keys") return false;
  if (!isAllowedPushEndpoint(v.endpoint)) return false;
  const k = v.keys;
  if (!isObj(k) || keysOf(k) !== "auth,p256dh") return false;
  if (base64UrlBytes(k.p256dh, 128) !== 65) return false;
  const auth = base64UrlBytes(k.auth, 64);
  return auth !== null && auth >= 16;
}

/** 正規化済みの ticker（正規化しても変わらない値）だけを通す。 */
export function isNormalizedTicker(v: unknown): v is string {
  return typeof v === "string" && v.length > 0 && v.length <= TICKER_MAX && yahooSymbolFromTicker(v) === v;
}

function validateHolding(v: unknown): v is TodayPushHolding {
  if (!isObj(v) || keysOf(v) !== "relShares,ticker") return false;
  if (!isNormalizedTicker(v.ticker)) return false;
  return v.relShares === null || (typeof v.relShares === "number" && Number.isFinite(v.relShares) && v.relShares > 0 && v.relShares < 1e15);
}

const BASELINE_KEYS = "ackAt,briefVersion,corrStage,decisionDate,holdingsKey,reviewTriggered,tickers,version,volStage";
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * サーバーに置く「最後に確認したときの持ち高と基準」。
 * baseline は today-baseline.ts の型ガードに加え、キー集合の完全一致・件数の上限・holdingsKey が空文字であることを求める。
 */
export function validatePushSnapshot(v: unknown): v is TodayPushSnapshotInput {
  if (!isObj(v) || keysOf(v) !== "baseline,holdings") return false;
  if (!Array.isArray(v.holdings) || v.holdings.length > TODAY_PUSH_HOLDINGS_MAX) return false;
  const seen = new Set<string>();
  for (const h of v.holdings) {
    if (!validateHolding(h)) return false;
    if (seen.has(h.ticker)) return false;
    seen.add(h.ticker);
  }
  const b = v.baseline;
  if (!isObj(b) || keysOf(b) !== BASELINE_KEYS || !isTodayBaseline(b)) return false;
  if (b.holdingsKey !== "") return false;
  if (!DATE_RE.test(b.decisionDate) || b.ackAt.length > 40) return false;
  const tickers = Object.entries(b.tickers);
  if (tickers.length > BASELINE_TICKERS_MAX) return false;
  for (const [t, row] of tickers) {
    if (!isNormalizedTicker(t) || keysOf(row as unknown as Obj) !== "holding,lit" || row.lit.length > 10) return false;
  }
  const review = Object.keys(b.reviewTriggered);
  if (review.length > BASELINE_REVIEW_MAX || review.some((id) => id.length > 64)) return false;
  return true;
}

/** VAPID の設定。どれかが無い・形が違えば未設定とする（理由は画面にそのまま出す日本語）。 */
export type VapidConfig = { publicKey: string; privateKey: string; subject: string };

export function readVapidConfig(env: Record<string, string | undefined>): { ok: true; config: VapidConfig } | { ok: false; reason: string } {
  const publicKey = env.VAPID_PUBLIC_KEY?.trim(), privateKey = env.VAPID_PRIVATE_KEY?.trim(), subject = env.VAPID_SUBJECT?.trim();
  if (!publicKey || !privateKey || !subject) return { ok: false, reason: "通知の鍵が未設定です" };
  if (base64UrlBytes(publicKey, 128) !== 65 || base64UrlBytes(privateKey, 64) !== 32) return { ok: false, reason: "通知の鍵の形式が不正です" };
  if (!/^mailto:[^\s]+$/.test(subject) && !/^https:\/\/[^\s]+$/.test(subject)) return { ok: false, reason: "通知の連絡先（VAPID_SUBJECT）の形式が不正です" };
  return { ok: true, config: { publicKey, privateKey, subject } };
}

/**
 * 配信元の失敗の分類。
 *   gone        … 404/410。宛先の失効（RFC 8030）。その宛先だけを消す。
 *   rejected    … 400/403。web-push の実際の返り方では、400 は宛先・鍵の形が配信元に受け付けられない
 *                 （例: FCM の不正なトークン）、403 は VAPID の鍵がその購読を作った鍵と一致しない（鍵を差し替えた後の
 *                 古い購読など）。どちらもその宛先にはこの先も届かないが、サーバー側の設定の誤りでも全員に出うるので、
 *                 cron では「その所有者の全端末が 4xx（gone か rejected）」のときだけ消す（1台でも 2xx・5xx なら残す）。
 *   unavailable … 5xx・429・タイムアウト（status null）など一時的なもの。消さない。
 */
export type PushFailureKind = "gone" | "rejected" | "unavailable";
export function classifyPushFailure(status: number | null): PushFailureKind {
  if (status === 404 || status === 410) return "gone";
  if (status === 400 || status === 403) return "rejected";
  return "unavailable";
}

/** CRON_SECRET。空白だけの値は未設定とみなす（開いたままにしない）。 */
export function cronSecretFromEnv(env: Record<string, string | undefined>): string | undefined {
  const v = env.CRON_SECRET?.trim();
  return v ? v : undefined;
}

/** 通知を使えるか（記録サーバーと VAPID の鍵の両方）。GET の configured と cron の unconfigured が同じ判定を使う。 */
export function pushConfigFromEnv(env: Record<string, string | undefined>): { ok: true; config: VapidConfig } | { ok: false; reason: string } {
  if (!(env.POSTGRES_URL || env.POSTGRES_URL_NON_POOLING)) return { ok: false, reason: "記録サーバーが未設定です" };
  return readVapidConfig(env);
}
