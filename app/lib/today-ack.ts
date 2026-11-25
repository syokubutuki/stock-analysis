// /today 確認の履歴のサーバー保存（設計書 §12 T4）の共通部: 入力の検証・受付の組み立て・正準 JSON。
// サーバー（today-log-db.ts / today-log-api.ts）と端末（today-log-store.ts）の両方から使うので、
// @vercel/postgres や next/server を読み込まない純粋な関数だけを置く。
//
// 時刻の扱い: 正は受付時刻（serverAckedAt）。clientAckAt は端末の時計による参考値で、未来でも拒否しない
// （拒否すると時計の進んだ端末の確認が永久に送れず、同期が詰まる）。そのかわり、端末の時刻がサーバー時刻と
// TODAY_ACK_ONLINE_WINDOW_MS より離れていれば、前向き（server-online）とは数えない。

import { canonicalDecisionJson } from "./decision-records";
import { isTodayLogEntry } from "./today-baseline";
import type { TodayAckInput, TodayAckReceipt, TodayAckRecord } from "./today-types";

/** 書き込みの事前条件（保存を始めたときの所有者）。値は decisionOwnerScope(ownerId)。 */
export const TODAY_OWNER_SCOPE_HEADER = "x-today-owner-scope";
/** POST の本文の上限（文字数）。超えたら 413。 */
export const TODAY_ACK_BODY_LIMIT = 200_000;
export const TODAY_ACK_NOTE_LIMIT = 2000;
export const TODAY_ACK_CHANGES_LIMIT = 200;
/** GET で返す件数の上限（直近から）。 */
export const TODAY_ACK_LIST_LIMIT = 2000;
/** server-online と数える、端末の時刻とサーバー時刻のずれの上限（両方向）。 */
export const TODAY_ACK_ONLINE_WINDOW_MS = 10 * 60 * 1000;
const MIN_TIME = Date.parse("2000-01-01T00:00:00.000Z");
const MAX_TIME = Date.parse("2100-01-01T00:00:00.000Z");

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_MS_Z = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const INPUT_KEYS = "briefVersion,clientAckAt,entry,id,origin,provisional";
const RECEIPT_KEYS = "origin,serverAckedAt,serverDate";
const ENTRY_KEYS = new Set(["id", "ackAt", "decisionDate", "verdict", "changes", "action", "note"]);
/** Postgres の JSONB / TEXT が受け付けない文字: NUL と、対になっていないサロゲート。 */
const BAD_TEXT = /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const BAD_TEXT_G = new RegExp(BAD_TEXT.source, "g");

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const keysOf = (o: Obj) => Object.keys(o).sort().join();

export function isTodayAckId(v: unknown): v is string {
  return typeof v === "string" && UUID_RE.test(v);
}

/** ISO ミリ秒・Z の形で、読み直して同じ文字列になる時刻か。 */
export function isIsoMsZ(v: unknown): v is string {
  if (typeof v !== "string" || !ISO_MS_Z.test(v)) return false;
  const t = Date.parse(v);
  return Number.isFinite(t) && new Date(t).toISOString() === v;
}

/** 文字列・キーのどこかに、保存できない文字（NUL・対になっていないサロゲート）があるか。 */
export function hasMalformedText(v: unknown): boolean {
  if (typeof v === "string") return BAD_TEXT.test(v);
  if (Array.isArray(v)) return v.some(hasMalformedText);
  if (isObj(v)) return Object.entries(v).some(([k, x]) => BAD_TEXT.test(k) || hasMalformedText(x));
  return false;
}

/** 保存できない文字を取り除いた写し（端末で create の前に使う）。 */
export function stripMalformedText<T>(v: T): T {
  if (typeof v === "string") return v.replace(BAD_TEXT_G, "") as T;
  if (Array.isArray(v)) return v.map(stripMalformedText) as T;
  if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k.replace(BAD_TEXT_G, ""), stripMalformedText(x)])) as T;
  return v;
}

/** 正準 JSON（キー順を揃える）。同じ id の再送が同じ内容かを比べるのに使う。 */
export function canonicalTodayAckJson(value: unknown): string {
  return canonicalDecisionJson(value);
}

/**
 * 送る形の検証（サーバーの受付・端末の bucket・サーバー応答で共通）。時刻は形式と 2000〜2100 年だけを見て、
 * サーバー時刻との前後は問わない（ずれは受付の出自で扱う。todayAckReceipt）。
 */
export function validateTodayAckInput(v: unknown): v is TodayAckInput {
  if (!isObj(v) || keysOf(v) !== INPUT_KEYS) return false;
  if (!isTodayAckId(v.id)) return false;
  if (!isIsoMsZ(v.clientAckAt)) return false;
  const t = Date.parse(v.clientAckAt);
  if (t < MIN_TIME || t >= MAX_TIME) return false;
  if (typeof v.briefVersion !== "number" || !Number.isInteger(v.briefVersion) || v.briefVersion < 0 || v.briefVersion > 1_000_000) return false;
  if (typeof v.provisional !== "boolean") return false;
  if (v.origin !== "online" && v.origin !== "local-created") return false;
  const e = v.entry;
  if (!isObj(e) || !Object.keys(e).every((k) => ENTRY_KEYS.has(k))) return false;
  if (!isTodayLogEntry(e)) return false;
  if (e.id !== undefined && e.id !== v.id) return false;
  // clientAckAt は entry.ackAt と同じ時刻を指す（旧履歴の取り込みではミリ秒・Z に揃えた値なので、文字列でなく時刻で比べる）。
  if (Date.parse(e.ackAt) !== t) return false;
  if (e.decisionDate.length > 40) return false;
  if (e.note !== undefined && e.note.length > TODAY_ACK_NOTE_LIMIT) return false;
  if (e.changes.length > TODAY_ACK_CHANGES_LIMIT) return false;
  if (hasMalformedText(e)) return false;
  return true;
}

export function validateTodayAckReceipt(v: unknown): v is TodayAckReceipt {
  return isObj(v) && keysOf(v) === RECEIPT_KEYS
    && typeof v.serverAckedAt === "string" && Number.isFinite(Date.parse(v.serverAckedAt))
    && typeof v.serverDate === "string" && DATE_RE.test(v.serverDate)
    && (v.origin === "server-online" || v.origin === "local-import");
}

/** 端末の bucket・サーバー応答の1件。receipt は null（未送信）か受付。 */
export function validateSavedTodayAck(v: unknown, requireReceipt = false): v is TodayAckRecord {
  if (!isObj(v) || keysOf(v) !== "input,receipt") return false;
  if (!validateTodayAckInput(v.input)) return false;
  if (v.receipt === null) return !requireReceipt;
  return validateTodayAckReceipt(v.receipt);
}

/** 日本時間の日付（YYYY-MM-DD）。 */
export function jstDate(at: Date): string {
  return new Date(at.getTime() + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

/**
 * 受付を作る。server-online（前向きに記録した確認）は次の3つがそろうときだけ:
 *   ① submission が direct（未送信の再送ではない）
 *   ② input.origin が online（所有者を確かめたうえで作った）
 *   ③ |サーバー時刻 − clientAckAt| ≤ 10分（時計のずれた端末・古い時刻を付けた直送を前向きに数えない）
 * それ以外はすべて local-import。
 */
export function todayAckReceipt(input: TodayAckInput, submission: "direct" | "recovery", now: Date): TodayAckReceipt {
  const skew = Math.abs(now.getTime() - Date.parse(input.clientAckAt));
  const online = submission === "direct" && input.origin === "online" && skew <= TODAY_ACK_ONLINE_WINDOW_MS;
  return { serverAckedAt: now.toISOString(), serverDate: jstDate(now), origin: online ? "server-online" : "local-import" };
}
