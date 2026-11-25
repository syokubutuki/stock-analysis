// /today の寄り前の通知（T6）の端末側。ブラウザ API と fetch は引数で受ける（テストで偽物を注入する）。
//
// 契約: today-push-types.ts（監督が置いた。ここでは読むだけ）。
//
// 約束:
// - サーバーに送るのは (1) 通知の宛先（PushSubscription の endpoint と鍵）、(2) 保有銘柄と相対株数、
//   (3) 最後に「確認した」ときの基準（holdingsKey は空文字にする）だけ。
//   金額・実株数の値そのもの・口座区分・現金・取得単価は送らない。
// - これは匿名化ではない: 相対株数は株数の比をそのまま残すので、単元（100株）を仮定すれば株数の候補が出て、
//   公開の株価から金額もおおよそ推定できる（today-push-types.ts 冒頭・独立レビュー H2）。画面にもそう書く。
// - 書き込み（POST）には所有者の事前条件のヘッダ（decisionOwnerScope(ownerId)）を付ける。ownerId は直前の
//   GET の応答のもの。所有者が変わっていればサーバーが 409 で断る。
// - 通知を止めるときは、サーバーに届かなくてもブラウザ側の購読は必ず解除する（サーバーに残った旨を返す）。
// - 対応の判定は機能の有無だけで行う。UA は案内文を選ぶためだけに使い、機能を止める理由にしない。

import { decisionOwnerScope } from "./decision-records";
import {
  TODAY_PUSH_HOLDINGS_MAX,
  TODAY_PUSH_OWNER_SCOPE_HEADER,
  TODAY_PUSH_SW_PATH,
  TODAY_PUSH_VIRTUAL_EQUITY,
  type TodayPushHolding,
  type TodayPushRequest,
  type TodayPushSnapshotInput,
  type TodayPushStatus,
  type TodayPushSubscriptionInput,
} from "./today-push-types";
import { holdingsKey } from "./today-brief";
import type { TodayBaseline, TodayHolding } from "./today-types";

export const TODAY_PUSH_API = "/api/today/push";

// ───────────────────────── 持ち高 → 送る形 ─────────────────────────

/** スナップショットを作れない（保有が多すぎる・構成比の倍率を出せない）。message は画面にそのまま出せる。 */
export class TodayPushSnapshotError extends Error {}

/** 有効数字6桁に丸める。 */
const round6 = (x: number) => Number(x.toPrecision(6));

const validShares = (s: number | null): s is number => typeof s === "number" && Number.isFinite(s) && s > 0;
const validPrice = (p: number | undefined): p is number => typeof p === "number" && Number.isFinite(p) && p > 0;

/**
 * 保有（kind が held）だけを取り、同じ ticker が複数行あれば先頭の1行だけを残す（株数は合算しない）。
 * useTodayBrief の normalizeWatchlist と同じ規則（正規化して先勝ち・保有を優先・合算しない）。holdings は
 * あちらで正規化・1行化済みなので通常は何も落ちないが、サーバーは重複した ticker を 400 で断るため、ここでも縛る。
 */
export function uniqueHeld(holdings: readonly TodayHolding[]): TodayHolding[] {
  const seen = new Set<string>();
  const out: TodayHolding[] = [];
  for (const h of holdings) {
    if (h.kind !== "held") continue;
    const t = h.ticker.trim();
    if (!t || seen.has(t)) continue;
    seen.add(t);
    out.push(t === h.ticker ? h : { ...h, ticker: t });
  }
  return out;
}

/**
 * 保有を相対株数にする（純関数）。
 *   relShares_i = shares_i × k、 k = TODAY_PUSH_VIRTUAL_EQUITY / Σ_j shares_j × 直近終値_j
 * 和は株数と直近終値の両方がある保有について取る（通貨は問わない。共通の倍率なので比だけが残る）。
 *
 * 価格の無い保有（株数はある）の扱い: **和から外し、同じ倍率 k を掛けて送る**。
 *   k は全銘柄で共通なので、和から外しても株数の比は崩れない（null にすると、サーバーはその銘柄を
 *   「株数未入力」として扱い、構成比が端末と食い違う）。
 * 株数が未入力の保有は null。全銘柄で株数が無ければ全部 null（サーバーは仮想の等分で計算する）。
 * 株数はあるのに、株数と価格の両方がある保有が1つも無いときは倍率を出せないので TodayPushSnapshotError。
 * 狙い銘柄（kind が target）は入れない。同じ ticker の保有が複数あれば先頭の1行だけを使う（uniqueHeld）。
 */
export function toRelShares(holdings: readonly TodayHolding[], lastCloseByTicker: Readonly<Record<string, number>>): TodayPushHolding[] {
  const held = uniqueHeld(holdings);
  const anyShares = held.some((h) => validShares(h.shares));
  if (!anyShares) return held.map((h) => ({ ticker: h.ticker, relShares: null }));
  let value = 0;
  for (const h of held) {
    const p = lastCloseByTicker[h.ticker];
    if (validShares(h.shares) && validPrice(p)) value += h.shares * p;
  }
  if (!(value > 0) || !Number.isFinite(value)) {
    throw new TodayPushSnapshotError("株数のある保有銘柄の直近終値が1つも無いため、構成比を作れません。価格の取得を待ってから、もう一度お試しください。");
  }
  const k = TODAY_PUSH_VIRTUAL_EQUITY / value;
  return held.map((h) => ({ ticker: h.ticker, relShares: validShares(h.shares) ? round6(h.shares * k) : null }));
}

/**
 * サーバーに置く「最後に確認したときの持ち高と基準」を作る。
 * baseline.holdingsKey は実株数・口座区分を含むので空文字にする（サーバーは空でない値を 400 で断る）。
 * 基準の欄は型にある欄だけを明示的に写す（他の欄を送らないため）。
 */
export function buildSnapshot(
  holdings: readonly TodayHolding[],
  lastCloseByTicker: Readonly<Record<string, number>>,
  baseline: TodayBaseline,
): TodayPushSnapshotInput {
  const heldCount = uniqueHeld(holdings).length;
  if (heldCount > TODAY_PUSH_HOLDINGS_MAX) {
    throw new TodayPushSnapshotError(`保有銘柄が ${heldCount} 件あります。通知に使えるのは ${TODAY_PUSH_HOLDINGS_MAX} 件までです。`);
  }
  return {
    holdings: toRelShares(holdings, lastCloseByTicker),
    baseline: {
      version: baseline.version,
      briefVersion: baseline.briefVersion,
      ackAt: baseline.ackAt,
      decisionDate: baseline.decisionDate,
      holdingsKey: "",
      tickers: Object.fromEntries(Object.entries(baseline.tickers).map(([t, v]) => [t, { holding: v.holding, lit: [...v.lit] }])),
      volStage: baseline.volStage,
      corrStage: baseline.corrStage,
      reviewTriggered: { ...baseline.reviewTriggered },
    },
  };
}

export const MSG_HOLDINGS_CHANGED = "持ち高が前回の確認から変わっています。先に［確認した］を押してください（サーバーには、確認したときの持ち高と基準を組にして送ります）。";

/**
 * 現在の持ち高（保有の ticker・株数・口座区分）が、基準を保存したときと違うか（独立レビュー L4）。
 * 違うときに有効化・送り直しをすると、確認していない持ち高が古い基準と組になってサーバーに置かれる。
 * 比べ方は計算層の holdingsKey（brief.holdingsChanged と同じ）。
 */
export function holdingsDifferFromBaseline(holdings: readonly TodayHolding[], baseline: TodayBaseline): boolean {
  return holdingsKey(holdings) !== baseline.holdingsKey;
}

// ───────────────────────── 通知を押したときに開く URL ─────────────────────────

/** 通知を押したときに既定で開くパス。 */
export const TODAY_PUSH_DEFAULT_URL = "/today";

/**
 * 通知の data.url を、開いてよい同一オリジンの相対パスに絞る（public/today-sw.js と同じ規則。sw はビルドを
 * 通らないので import できず、同じ規則を sw 側にも書いてある。変えるときは両方を直す）。
 *   ・文字列で、"/" で始まり "//" で始まらない
 *   ・バックスラッシュと制御文字（U+0000〜U+001F・U+007F）を含まない（"/\\evil" や "/\t/evil" は
 *     URL の解釈で "//evil" と同じ扱いになり、別オリジンに化けるため）
 *   ・仮のオリジンで解決しても同じオリジンのまま
 * どれかを満たさなければ TODAY_PUSH_DEFAULT_URL。
 */
export function safeNotificationUrl(raw: unknown): string {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2000) return TODAY_PUSH_DEFAULT_URL;
  if (!raw.startsWith("/") || raw.startsWith("//")) return TODAY_PUSH_DEFAULT_URL;
  if (/[\\\u0000-\u001f\u007f]/.test(raw)) return TODAY_PUSH_DEFAULT_URL;
  try {
    const base = "https://origin.invalid";
    if (new URL(raw, base).origin !== base) return TODAY_PUSH_DEFAULT_URL;
  } catch {
    return TODAY_PUSH_DEFAULT_URL;
  }
  return raw;
}

// ───────────────────────── VAPID 公開鍵 ─────────────────────────

/** base64url（パディング無しでも可）→ バイト列。VAPID の公開鍵（非圧縮の P-256 点、65バイト・先頭 0x04）だけを受ける。 */
export function vapidKeyToBytes(key: string): Uint8Array<ArrayBuffer> {
  if (typeof key !== "string" || !/^[A-Za-z0-9_-]+={0,2}$/.test(key)) throw new Error("通知の公開鍵の形式が不正です。");
  const b64 = key.replace(/=+$/, "").replace(/-/g, "+").replace(/_/g, "/");
  const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
  let bin: string;
  try { bin = atob(padded); } catch { throw new Error("通知の公開鍵の形式が不正です。"); }
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  if (out.length !== 65 || out[0] !== 0x04) throw new Error("通知の公開鍵の形式が不正です。");
  return out;
}

function sameBytes(a: ArrayBuffer | ArrayBufferView | null | undefined, b: Uint8Array): boolean {
  if (!a) return false;
  const x = a instanceof ArrayBuffer ? new Uint8Array(a) : new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  if (x.length !== b.length) return false;
  for (let i = 0; i < x.length; i++) if (x[i] !== b[i]) return false;
  return true;
}

// ───────────────────────── ブラウザ API（注入する形） ─────────────────────────

export interface PushSubscriptionLike {
  endpoint: string;
  /** 購読に使った公開鍵。ブラウザによっては無い（そのときは鍵の食い違いを判定できないので、同じとみなす）。 */
  options?: { applicationServerKey?: ArrayBuffer | ArrayBufferView | null };
  toJSON(): { endpoint?: string; keys?: Record<string, string> };
  unsubscribe(): Promise<boolean>;
}
export interface PushManagerLike {
  getSubscription(): Promise<PushSubscriptionLike | null>;
  subscribe(options: { userVisibleOnly: true; applicationServerKey: Uint8Array<ArrayBuffer> }): Promise<PushSubscriptionLike>;
}
export interface SwRegistrationLike { pushManager: PushManagerLike }
export interface ServiceWorkerContainerLike {
  register(url: string, options: { scope: string }): Promise<SwRegistrationLike>;
  getRegistration(scope?: string): Promise<SwRegistrationLike | undefined>;
  /** 有効な（active な）worker を持つ登録。購読は active な worker が要る。 */
  ready: Promise<SwRegistrationLike>;
}
export type PermissionLike = "default" | "granted" | "denied";
export interface NotificationLike {
  readonly permission: PermissionLike;
  requestPermission(): Promise<PermissionLike>;
}
export interface TodayPushEnv {
  serviceWorker: ServiceWorkerContainerLike | null;
  /** window.PushManager があるか。 */
  hasPushManager: boolean;
  notification: NotificationLike | null;
  /** 案内文を選ぶためだけに使う（機能は止めない）。 */
  userAgent: string;
  maxTouchPoints: number;
  /** ホーム画面から開いているか（display-mode: standalone・navigator.standalone）。 */
  standalone: boolean;
  /** 宛先のハッシュ（SHA-256・16進小文字）。省略時は endpointHash（crypto.subtle）。テストで差し替える。 */
  hashEndpoint?: (endpoint: string) => Promise<string>;
}

/**
 * 宛先（endpoint）の SHA-256 を16進小文字で。TodayPushStatus.endpointHashes と同じ方法（サーバー側も同じ期待値で縛る:
 * "https://fcm.googleapis.com/fcm/send/abc" → 4e9bdab8…9f85）。
 */
export async function endpointHash(endpoint: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint));
  return Array.from(new Uint8Array(d), (v) => v.toString(16).padStart(2, "0")).join("");
}

/** 実ブラウザの API から TodayPushEnv を作る。SSR では null。 */
export function browserPushEnv(): TodayPushEnv | null {
  if (typeof window === "undefined" || typeof navigator === "undefined") return null;
  const sw = "serviceWorker" in navigator ? navigator.serviceWorker : null;
  const n = typeof Notification !== "undefined" ? Notification : null;
  let standalone = false;
  try {
    standalone = window.matchMedia?.("(display-mode: standalone)").matches === true || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  } catch { /* 判定できなければ false（案内文が変わるだけ） */ }
  return {
    serviceWorker: sw as unknown as ServiceWorkerContainerLike | null,
    hasPushManager: "PushManager" in window,
    notification: n ? { get permission() { return n.permission as PermissionLike; }, requestPermission: () => n.requestPermission() as Promise<PermissionLike> } : null,
    userAgent: navigator.userAgent ?? "",
    maxTouchPoints: navigator.maxTouchPoints ?? 0,
    standalone,
  };
}

export const MSG_UNSUPPORTED = "このブラウザは通知に対応していません。";
/** このサイトには web app manifest が無いので、ホーム画面に追加しても通知は使えない可能性が高い。届くとは約束しない。 */
export const MSG_IOS_HOME = "iPhone・iPad では現在届きません（ホーム画面アプリとしての設定が未実装です）。";
export const MSG_DENIED = "このサイトの通知はブラウザでブロックされています。ここから許可を求め直すことはできません。ブラウザ（または端末）の設定でこのサイトの通知を許可してから、ページを開き直してください。";

const isIosLike = (env: TodayPushEnv) => /iPhone|iPad|iPod/.test(env.userAgent) || (/Macintosh/.test(env.userAgent) && env.maxTouchPoints > 1);

/** 対応していなければ理由（画面に出す文）、対応していれば null。 */
export function unsupportedReason(env: TodayPushEnv | null): string | null {
  if (env && env.serviceWorker && env.hasPushManager && env.notification) return null;
  if (env && isIosLike(env)) return `${MSG_UNSUPPORTED}${MSG_IOS_HOME}`;
  return MSG_UNSUPPORTED;
}

// ───────────────────────── サーバーとのやり取り ─────────────────────────

/** サーバーが断った・届かなかった。status は HTTP の状態（届かなければ null）。 */
export class TodayPushRequestError extends Error {
  constructor(message: string, readonly status: number | null, readonly code: string | null = null) { super(message); }
}

function isStatus(v: unknown): v is TodayPushStatus {
  if (!v || typeof v !== "object") return false;
  const s = v as Record<string, unknown>;
  return typeof s.configured === "boolean" && typeof s.ownerId === "string" && typeof s.subscriptions === "number"
    && Array.isArray(s.endpointHashes) && s.endpointHashes.every((h) => typeof h === "string")
    && (s.publicKey === null || typeof s.publicKey === "string")
    && (s.unconfiguredReason === null || typeof s.unconfiguredReason === "string")
    && (s.snapshot === null || typeof s.snapshot === "object")
    && (s.lastRun === null || typeof s.lastRun === "object");
}

/** サーバーの code ごとの既定の文（サーバーの error が無いときに使う）。 */
const CODE_MESSAGES: Record<string, string> = {
  undeliverable: "このブラウザの宛先に確認の通知を届けられなかったため、登録しませんでした。ブラウザ・OS の通知の設定を確かめてください。",
  push_unavailable: "配信元に確認の通知を送れなかったため、登録しませんでした。時間をおいてお試しください。",
  full: "登録できる端末の数の上限に達しています。使わない端末で通知を止めるか、サーバーに残っている登録を消してください。",
};

function statusMessage(status: number, serverText: string | null, code: string | null = null): string {
  if (!serverText && code && CODE_MESSAGES[code]) return CODE_MESSAGES[code];
  switch (status) {
    case 409: return `サーバーが受け付けませんでした（所有者の食い違い・記録サーバーの cookie が無い・端末数の上限など）。${serverText ?? "ページを再読み込みしてください。"}`;
    case 429: return serverText ?? "テスト通知は60秒以上空けて送ってください。";
    case 503: return serverText ?? "通知のサーバーがいま使えません（未設定か障害）。時間をおいてお試しください。";
    case 413: return serverText ?? "送る内容が大きすぎます。";
    case 400: return serverText ?? "送った内容をサーバーが受け付けませんでした。";
    default: return serverText ?? `通知のサーバーの応答が不正です（${status}）。`;
  }
}

async function readJson(res: Response): Promise<unknown> {
  try { return await res.json(); } catch { return null; }
}
const stringField = (data: unknown, key: "error" | "code"): string | null =>
  data && typeof data === "object" && typeof (data as Record<string, unknown>)[key] === "string" ? (data as Record<string, string>)[key] : null;

export interface TodayPushClientOptions {
  fetch: typeof fetch;
  env: TodayPushEnv | null;
}

/**
 * 画面の状態。phase は useTodayPush と同じ語。
 * serverResidual: このブラウザが有効ではないのに、サーバーに宛先か銘柄・構成比が残っている（purge を出す）。
 */
export type TodayPushClientState =
  | { phase: "unsupported"; message: string; status: null; hasLocalSubscription: false; serverResidual: false }
  | { phase: "unconfigured" | "denied" | "off" | "on"; message: string | null; status: TodayPushStatus; hasLocalSubscription: boolean; serverResidual: boolean };

/** state があれば、それで画面を更新する（POST の応答の TodayPushStatus から作った。GET し直さない）。 */
export type TodayPushActionResult =
  | { ok: true; message: string | null; state?: TodayPushClientState }
  | { ok: false; message: string; state?: TodayPushClientState };

export const MSG_NOT_ON_SERVER = "このブラウザの宛先がサーバーにありません。有効にし直してください。";
/** 所有者（cookie）が変わった端末では、宛先が前の所有者で登録されたまま残りうる（独立レビュー M4）。 */
export const MSG_OTHER_OWNER = "このブラウザの宛先は、別の所有者（以前の cookie）で登録されている可能性があります。［通知を止める］を押すと、その登録も消えます。";
export const MSG_ENABLED = "確認の通知を1通送りました。届いていなければ、ブラウザや OS の通知の設定を確認してください。";

export function createTodayPushClient(options: TodayPushClientOptions) {
  const { env } = options;
  const hash = env?.hashEndpoint ?? endpointHash;

  async function getStatus(): Promise<TodayPushStatus> {
    let res: Response;
    try {
      res = await options.fetch(TODAY_PUSH_API, { method: "GET", credentials: "same-origin", cache: "no-store" });
    } catch {
      throw new TodayPushRequestError("通知のサーバーに届きませんでした（オフラインか、サーバーが応答しません）。", null);
    }
    const data = await readJson(res);
    if (!res.ok) throw new TodayPushRequestError(statusMessage(res.status, stringField(data, "error"), stringField(data, "code")), res.status, stringField(data, "code"));
    if (!isStatus(data)) throw new TodayPushRequestError("通知のサーバーの応答の形式が不正です。", res.status);
    return data;
  }

  /** POST して応答をそのまま返す（状態で例外にしない）。届かなければ TodayPushRequestError。 */
  async function postRaw(ownerId: string, body: TodayPushRequest): Promise<{ res: Response; data: unknown }> {
    const scope = await decisionOwnerScope(ownerId);
    let res: Response;
    try {
      res = await options.fetch(TODAY_PUSH_API, {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json", [TODAY_PUSH_OWNER_SCOPE_HEADER]: scope },
        body: JSON.stringify(body),
      });
    } catch {
      throw new TodayPushRequestError("通知のサーバーに届きませんでした（オフラインか、サーバーが応答しません）。", null);
    }
    return { res, data: await readJson(res) };
  }

  /** subscribe / snapshot / unsubscribe / purge。200 の応答は TodayPushStatus。 */
  async function postForStatus(ownerId: string, body: Exclude<TodayPushRequest, { action: "test" }>): Promise<TodayPushStatus> {
    const { res, data } = await postRaw(ownerId, body);
    if (!res.ok) throw new TodayPushRequestError(statusMessage(res.status, stringField(data, "error"), stringField(data, "code")), res.status, stringField(data, "code"));
    if (!isStatus(data)) throw new TodayPushRequestError("通知のサーバーの応答の形式が不正です。", res.status);
    return data;
  }

  async function localSubscription(): Promise<PushSubscriptionLike | null> {
    if (!env?.serviceWorker) return null;
    const reg = await env.serviceWorker.getRegistration("/");
    if (!reg) return null;
    return reg.pushManager.getSubscription();
  }

  /** 既存の購読の鍵がサーバーの公開鍵と食い違うか（鍵が分からなければ食い違いとはしない）。 */
  function keyMismatch(sub: PushSubscriptionLike, publicKey: string | null): boolean {
    if (!publicKey) return false;
    const k = sub.options?.applicationServerKey;
    if (!k) return false;
    try { return !sameBytes(k, vapidKeyToBytes(publicKey)); } catch { return false; }
  }

  function subscriptionInput(sub: PushSubscriptionLike): TodayPushSubscriptionInput {
    const j = sub.toJSON();
    const p256dh = j.keys?.p256dh, auth = j.keys?.auth;
    const endpoint = j.endpoint ?? sub.endpoint;
    if (typeof endpoint !== "string" || !endpoint || typeof p256dh !== "string" || !p256dh || typeof auth !== "string" || !auth) {
      throw new Error("ブラウザの購読情報が不完全です（宛先か鍵がありません）。");
    }
    return { endpoint, keys: { p256dh, auth } };
  }

  /**
   * サーバーの状態とこのブラウザの購読から、画面の状態を作る。
   * 「有効」は、このブラウザの購読の endpoint のハッシュが status.endpointHashes にあるときだけ（照合。推定しない）。
   */
  async function stateFrom(status: TodayPushStatus, sub: PushSubscriptionLike | null): Promise<TodayPushClientState> {
    const has = sub !== null;
    let registered = false;
    if (sub) {
      try { registered = status.endpointHashes.includes(await hash(sub.endpoint)); } catch { registered = false; }
    }
    const residual = !registered && (status.subscriptions > 0 || status.snapshot !== null);
    const base = { status, hasLocalSubscription: has, serverResidual: residual };
    if (!status.configured) return { ...base, phase: "unconfigured", message: status.unconfiguredReason ?? "このサーバーでは通知が設定されていません。" };
    if (env?.notification?.permission === "denied") return { ...base, phase: "denied", message: MSG_DENIED };
    if (sub && keyMismatch(sub, status.publicKey)) return { ...base, phase: "off", message: "サーバーの通知の鍵が変わりました。もう一度有効にしてください。" };
    if (registered) return { ...base, phase: "on", message: null };
    if (sub) return { ...base, phase: "off", message: `${MSG_NOT_ON_SERVER}${MSG_OTHER_OWNER}` };
    if (residual) {
      return {
        ...base,
        phase: "off",
        message: `このブラウザは通知を受け取っていませんが、サーバーに${status.subscriptions > 0 ? `宛先 ${status.subscriptions} 件` : ""}${status.subscriptions > 0 && status.snapshot ? "と" : ""}${status.snapshot ? "銘柄と構成比・基準" : ""}が残っています（ほかの端末で有効にした分か、止める操作がサーバーに届かなかった分です）。`,
      };
    }
    return { ...base, phase: "off", message: null };
  }

  const errText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);
  const subOrNull = async () => { try { return await localSubscription(); } catch { return null; } };

  return {
    /** いまの状態。サーバーに届かなければ例外（TodayPushRequestError）。 */
    async status(): Promise<TodayPushClientState> {
      const unsupported = unsupportedReason(env);
      if (unsupported || !env?.notification) return { phase: "unsupported", message: unsupported ?? MSG_UNSUPPORTED, status: null, hasLocalSubscription: false, serverResidual: false };
      const status = await getStatus();
      return stateFrom(status, await subOrNull());
    },

    /**
     * 有効にする。順序: 通知の許可 → 状態の取得 → service worker の登録 → 購読 → POST subscribe。
     * 許可を最初に求めるのは、ブラウザ（特に Safari）が利用者の操作の直後でないと許可のダイアログを出さないため。
     * POST が失敗したら、この呼び出しで作った購読は解除する（端末とサーバーの食い違いを残さない）。
     */
    async enable(snapshot: TodayPushSnapshotInput): Promise<TodayPushActionResult> {
      const unsupported = unsupportedReason(env);
      if (unsupported || !env?.notification || !env.serviceWorker) return { ok: false, message: unsupported ?? MSG_UNSUPPORTED };
      if (env.notification.permission === "denied") return { ok: false, message: MSG_DENIED };
      let permission: PermissionLike = env.notification.permission;
      if (permission !== "granted") {
        try { permission = await env.notification.requestPermission(); } catch { permission = "default"; }
      }
      if (permission === "denied") return { ok: false, message: MSG_DENIED };
      if (permission !== "granted") return { ok: false, message: "通知が許可されませんでした。もう一度押すと、許可を求め直します。" };

      let status: TodayPushStatus;
      try { status = await getStatus(); } catch (e) { return { ok: false, message: errText(e, "通知のサーバーに届きませんでした。") }; }
      if (!status.configured || !status.publicKey) return { ok: false, message: status.unconfiguredReason ?? "このサーバーでは通知が設定されていません。" };
      let key: Uint8Array<ArrayBuffer>;
      try { key = vapidKeyToBytes(status.publicKey); } catch (e) { return { ok: false, message: errText(e, "通知の公開鍵の形式が不正です。") }; }

      let reg: SwRegistrationLike;
      try {
        await env.serviceWorker.register(TODAY_PUSH_SW_PATH, { scope: "/" });
        reg = await env.serviceWorker.ready;
      } catch (e) {
        return { ok: false, message: `通知の受け口（service worker）を登録できませんでした。${errText(e, "")}` };
      }

      let sub: PushSubscriptionLike | null;
      let created = false;
      try {
        sub = await reg.pushManager.getSubscription();
        if (sub && keyMismatch(sub, status.publicKey)) {
          // 鍵が変わった: 古い鍵の購読ではサーバーが送れないので、解除して購読し直す。
          await sub.unsubscribe();
          sub = null;
        }
        if (!sub) {
          sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
          created = true;
        }
      } catch (e) {
        return { ok: false, message: `ブラウザで通知の宛先を作れませんでした。${errText(e, "")}` };
      }

      let after: TodayPushStatus;
      try {
        after = await postForStatus(status.ownerId, { action: "subscribe", subscription: subscriptionInput(sub), snapshot });
      } catch (e) {
        if (created) { try { await sub.unsubscribe(); } catch { /* 解除できなくても、サーバーに無い宛先には何も届かない */ } }
        return { ok: false, message: `サーバーに登録できませんでした。${errText(e, "")}` };
      }
      return { ok: true, message: MSG_ENABLED, state: await stateFrom(after, sub) };
    },

    /**
     * 「確認した」の後に、サーバーの持ち高と基準を置き換える。この端末に購読が無ければ何もしない（ok: true・skipped）。
     * 画面の状態（有効かどうか）に関係なく呼んでよい（独立レビュー M3）。snapshot は関数でも渡せ、購読があるときだけ作る
     * （通知を使っていない端末で、作れない理由を誤って出さないため）。
     */
    async syncSnapshot(input: TodayPushSnapshotInput | (() => TodayPushSnapshotInput)): Promise<TodayPushActionResult & { skipped?: boolean }> {
      const sub = await subOrNull();
      if (!sub) return { ok: true, message: null, skipped: true };
      let snapshot: TodayPushSnapshotInput;
      try { snapshot = typeof input === "function" ? input() : input; } catch (e) {
        return { ok: false, message: `サーバーへ送る内容を作れませんでした。${errText(e, "")}` };
      }
      try {
        const status = await getStatus();
        if (!status.configured) return { ok: false, message: status.unconfiguredReason ?? "このサーバーでは通知が設定されていません。" };
        const after = await postForStatus(status.ownerId, { action: "snapshot", snapshot });
        return { ok: true, message: null, state: await stateFrom(after, sub) };
      } catch (e) {
        return { ok: false, message: `サーバーの基準を更新できませんでした。${errText(e, "")}` };
      }
    },

    /**
     * 止める。サーバーに unsubscribe を送ってから、ブラウザの購読を解除する。
     * サーバーに届かなくても、ブラウザ側は必ず解除する（ok: true で、サーバーに残った旨を message に入れる）。
     */
    async disable(): Promise<TodayPushActionResult> {
      let sub: PushSubscriptionLike | null;
      try { sub = await localSubscription(); } catch (e) { return { ok: false, message: `ブラウザの購読を読めませんでした。${errText(e, "")}` }; }
      if (!sub) return { ok: true, message: "この端末には通知の宛先がありません。" };
      let serverNote: string | null = null;
      let after: TodayPushStatus | null = null;
      try {
        const status = await getStatus();
        after = await postForStatus(status.ownerId, { action: "unsubscribe", endpoint: sub.endpoint });
      } catch (e) {
        serverNote = `ブラウザの通知は止めましたが、サーバーから宛先と持ち高を消せませんでした（${errText(e, "不明")}）。この端末にはもう届きませんが、送った銘柄と構成比はサーバーに残っています。下の「サーバーに残っている宛先と銘柄・構成比をすべて消す」で消せます。`;
      }
      try {
        await sub.unsubscribe();
      } catch (e) {
        return { ok: false, message: `ブラウザの購読を解除できませんでした。${errText(e, "")}${serverNote ? ` ${serverNote}` : ""}` };
      }
      return { ok: true, message: serverNote, ...(after ? { state: await stateFrom(after, null) } : {}) };
    },

    /**
     * サーバーに残っているこの所有者の宛先・銘柄と構成比・基準をすべて消す（{ action: "purge" }）。
     * ほかの端末の通知も止まる。このブラウザに購読が残っていれば、それも解除する（サーバーに無い宛先は使えない）。
     */
    async purge(): Promise<TodayPushActionResult> {
      let after: TodayPushStatus;
      try {
        const status = await getStatus();
        after = await postForStatus(status.ownerId, { action: "purge" });
      } catch (e) {
        return { ok: false, message: `サーバーのデータを消せませんでした。${errText(e, "")}` };
      }
      const sub = await subOrNull();
      if (sub) { try { await sub.unsubscribe(); } catch { /* サーバーに宛先が無いので、残っても何も届かない */ } }
      return { ok: true, message: "サーバーにあった宛先と銘柄・構成比・基準をすべて消しました。", state: await stateFrom(after, null) };
    },

    /**
     * テスト通知を送る。応答: 200 { sent: true } / 404 未登録 / 410 失効（サーバーがその宛先を消すので、
     * ブラウザ側の購読も解除する） / 429 間隔 / 502 送信失敗。
     */
    async sendTest(): Promise<TodayPushActionResult> {
      const sub = await subOrNull();
      if (!sub) return { ok: false, message: "この端末には通知の宛先がありません。先に有効にしてください。" };
      let res: Response, data: unknown;
      try {
        const status = await getStatus();
        ({ res, data } = await postRaw(status.ownerId, { action: "test", endpoint: sub.endpoint }));
      } catch (e) {
        return { ok: false, message: `テスト通知を送れませんでした。${errText(e, "")}` };
      }
      const serverText = stringField(data, "error");
      if (res.ok && data && typeof data === "object" && (data as { sent?: unknown }).sent === true) {
        return { ok: true, message: "テスト通知を配信元に渡しました。数十秒たっても届かなければ、ブラウザと端末の通知の設定を確かめてください。" };
      }
      switch (res.status) {
        case 404:
          return { ok: false, message: `テスト通知を送れませんでした。${MSG_NOT_ON_SERVER}` };
        case 410:
          try { await sub.unsubscribe(); } catch { /* サーバーが宛先を消したので、残っても何も届かない */ }
          return { ok: false, message: "配信元がこのブラウザの宛先を失効扱いにしました。サーバーはその宛先を消したので、この端末の通知を無効にしました。続けるには、もう一度有効にしてください。" };
        case 429:
          return { ok: false, message: `テスト通知は送りませんでした。${serverText ?? "前回から60秒以上空けて送ってください。"}` };
        case 502:
          return { ok: false, message: `配信元への送信に失敗しました（サーバーの登録は残っています）。時間をおいてお試しください。${serverText ? `（${serverText}）` : ""}` };
        default:
          return { ok: false, message: `テスト通知を送れませんでした。${statusMessage(res.status, serverText)}` };
      }
    },
  };
}

export type TodayPushClient = ReturnType<typeof createTodayPushClient>;
