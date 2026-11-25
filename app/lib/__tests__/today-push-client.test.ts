import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildSnapshot,
  createTodayPushClient,
  endpointHash,
  MSG_DENIED,
  MSG_ENABLED,
  MSG_NOT_ON_SERVER,
  MSG_OTHER_OWNER,
  holdingsDifferFromBaseline,
  MSG_IOS_HOME,
  MSG_UNSUPPORTED,
  safeNotificationUrl,
  toRelShares,
  TodayPushSnapshotError,
  TODAY_PUSH_API,
  uniqueHeld,
  vapidKeyToBytes,
  type PermissionLike,
  type PushSubscriptionLike,
  type TodayPushEnv,
} from "../today-push-client";
import { decisionOwnerScope } from "../decision-records";
import { TODAY_PUSH_OWNER_SCOPE_HEADER, TODAY_PUSH_SW_PATH, TODAY_PUSH_VIRTUAL_EQUITY, type TodayPushRequest, type TodayPushStatus } from "../today-push-types";
import type { TodayBaseline, TodayHolding } from "../today-types";

// ───────────────────────── 素材 ─────────────────────────

const held = (ticker: string, shares: number | null, over: Partial<TodayHolding> = {}): TodayHolding =>
  ({ ticker, name: ticker, kind: "held", shares, account: "tokutei", currency: "JPY", ...over });

const baseline = (over: Partial<TodayBaseline> = {}): TodayBaseline => ({
  version: 1,
  briefVersion: 2,
  ackAt: "2026-11-24T22:00:00.000Z",
  decisionDate: "2026-11-25",
  holdingsKey: "8306.T:12345:nisa-growth|8316.T:300:tokutei",
  tickers: { "8306.T": { holding: true, lit: [] }, "8316.T": { holding: false, lit: ["vix" as never] } },
  volStage: "normal",
  corrStage: "high",
  reviewTriggered: { "00000000-0000-4000-8000-000000000001": "deadline" },
  ...over,
});

/** 有効な VAPID 公開鍵（65バイト・先頭 0x04）の base64url。 */
function vapidKey(fill: number): string {
  const b = new Uint8Array(65).fill(fill); b[0] = 4;
  return Buffer.from(b).toString("base64url");
}
const KEY_A = vapidKey(1), KEY_B = vapidKey(2);
const OWNER = "00000000-0000-4000-8000-0000000000aa";

// ───────────────────────── toRelShares ─────────────────────────

test("toRelShares: 比が実株数の比と一致し、評価額の合計が仮想の評価額になる", () => {
  const hs = [held("A", 100), held("B", 300), held("C", 50)];
  const px = { A: 1000, B: 250.5, C: 4000 };
  const out = toRelShares(hs, px);
  assert.deepEqual(out.map((h) => h.ticker), ["A", "B", "C"]);
  const r = out.map((h) => h.relShares!);
  assert.ok(Math.abs(r[1] / r[0] - 3) < 1e-5);
  assert.ok(Math.abs(r[2] / r[0] - 0.5) < 1e-5);
  const value = r[0] * px.A + r[1] * px.B + r[2] * px.C;
  assert.ok(Math.abs(value / TODAY_PUSH_VIRTUAL_EQUITY - 1) < 1e-5);
  // 有効数字6桁に丸めてある
  for (const x of r) assert.equal(x, Number(x.toPrecision(6)));
});

test("toRelShares: 通貨が混ざっても共通の倍率で比だけが残る", () => {
  const out = toRelShares([held("A", 10), held("AAPL", 20, { currency: "USD" })], { A: 3000, AAPL: 200 });
  assert.ok(Math.abs(out[1].relShares! / out[0].relShares! - 2) < 1e-5);
});

test("toRelShares: 株数なしは null、全部株数なしは全部 null", () => {
  const mixed = toRelShares([held("A", 100), held("B", null)], { A: 1000, B: 500 });
  assert.equal(mixed[1].relShares, null);
  assert.ok(mixed[0].relShares! > 0);
  const none = toRelShares([held("A", null), held("B", null)], { A: 1000 });
  assert.deepEqual(none, [{ ticker: "A", relShares: null }, { ticker: "B", relShares: null }]);
});

test("toRelShares: 狙い銘柄は入らない", () => {
  const out = toRelShares([held("A", 100), held("T", 999, { kind: "target" })], { A: 1000, T: 10 });
  assert.deepEqual(out.map((h) => h.ticker), ["A"]);
  assert.ok(Math.abs(out[0].relShares! * 1000 - TODAY_PUSH_VIRTUAL_EQUITY) < 1);
});

test("toRelShares: 価格の無い保有は和から外し、同じ倍率を掛ける（比は保たれる）", () => {
  const out = toRelShares([held("A", 100), held("B", 50)], { A: 1000 });
  // 和は A だけ → k = 1e6 / 1e5 = 10
  assert.equal(out[0].relShares, 1000);
  assert.equal(out[1].relShares, 500);
  // 株数のある保有の価格が1つも無ければ倍率を出せない
  assert.throws(() => toRelShares([held("A", 100)], {}), TodayPushSnapshotError);
  assert.throws(() => toRelShares([held("A", 100)], { A: Number.NaN }), TodayPushSnapshotError);
});

// ───────────────────────── buildSnapshot ─────────────────────────

test("buildSnapshot: holdingsKey が空、他の基準の欄は変わらない", () => {
  const b = baseline();
  const s = buildSnapshot([held("8306.T", 12345), held("8316.T", 300)], { "8306.T": 1800, "8316.T": 9000 }, b);
  assert.equal(s.baseline.holdingsKey, "");
  assert.deepEqual({ ...s.baseline, holdingsKey: b.holdingsKey }, b);
  assert.deepEqual(Object.keys(s.baseline).sort(), Object.keys(b).sort());
  // 入力の基準は書き換えない
  assert.equal(b.holdingsKey, "8306.T:12345:nisa-growth|8316.T:300:tokutei");
});

test("buildSnapshot: 51 銘柄で例外、50 銘柄は通る", () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => held(`T${i}`, 100));
  const px = Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`T${i}`, 100]));
  assert.equal(buildSnapshot(many(50), px, baseline()).holdings.length, 50);
  assert.throws(() => buildSnapshot(many(51), px, baseline()), TodayPushSnapshotError);
  // 狙い銘柄は数えない
  assert.equal(buildSnapshot([...many(50), held("X", 1, { kind: "target" })], px, baseline()).holdings.length, 50);
});

// 注意: 株数の比はそのまま残る（匿名化ではない。単元を仮定すれば株数の候補が出る）。ここで縛るのは、
// 実株数・円の金額・口座区分の「値そのもの」が JSON に入らないことだけ。
test("buildSnapshot: 出力の JSON に実株数・円の金額・口座区分の値そのものが含まれない", () => {
  const cash = 6789012;
  const hs = [held("8306.T", 12345, { account: "nisa-growth" }), held("8316.T", 300, { account: "margin" })];
  const px = { "8306.T": 1777, "8316.T": 9123 };
  const s = buildSnapshot(hs, px, baseline());
  const json = JSON.stringify(s);
  assert.ok(!json.includes("12345"), json);
  assert.ok(!json.includes(String(cash)));
  assert.ok(!json.includes(String(12345 * 1777)));
  assert.ok(!json.includes(String(12345 * 1777 + 300 * 9123)));
  for (const a of ["nisa", "tokutei", "margin", "account", "shares\"", "yen", "cash"]) assert.ok(!json.includes(a), `${a} が含まれる: ${json}`);
  assert.deepEqual(Object.keys(s.holdings[0]).sort(), ["relShares", "ticker"]);
});

test("重複した ticker: 先勝ちで1行にまとめ、株数は合算しない（useTodayBrief の normalizeWatchlist と同じ規則）", () => {
  const hs = [held("8306.T", 100), held("8316.T", 50), held("8306.T", 900), held(" 8316.T ", 7), held("8306.T", 5, { kind: "target" })];
  assert.deepEqual(uniqueHeld(hs).map((h) => [h.ticker, h.shares]), [["8306.T", 100], ["8316.T", 50]]);
  const s = buildSnapshot(hs, { "8306.T": 1000, "8316.T": 2000 }, baseline());
  assert.deepEqual(s.holdings.map((h) => h.ticker), ["8306.T", "8316.T"]);
  // 合算していない: 100:50 の比のまま（900 を足すと 1000:50 になる）
  assert.ok(Math.abs(s.holdings[0].relShares! / s.holdings[1].relShares! - 2) < 1e-5);
  // 51 件の判定も1行化した後の件数で行う
  const dup = [...Array.from({ length: 50 }, (_, i) => held(`T${i}`, 1)), held("T0", 1)];
  assert.equal(buildSnapshot(dup, Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`T${i}`, 1])), baseline()).holdings.length, 50);
});

// ───────────────────────── safeNotificationUrl ─────────────────────────

test("safeNotificationUrl: 同一オリジンの相対パスだけを通す", () => {
  assert.equal(safeNotificationUrl("/today"), "/today");
  assert.equal(safeNotificationUrl("/today?d=2026-11-25#a"), "/today?d=2026-11-25#a");
  for (const bad of [undefined, null, 1, "", "today", "https://evil.example/", "//evil.example/x", "/\\evil.example", "/\t/evil.example", "/\n/evil.example", "javascript:alert(1)", " /today", "/" + "a".repeat(2001)]) {
    assert.equal(safeNotificationUrl(bad), "/today", String(bad));
  }
});

test("vapidKeyToBytes: base64url の 65 バイト鍵だけを受ける", () => {
  const b = vapidKeyToBytes(KEY_A);
  assert.equal(b.length, 65);
  assert.equal(b[0], 4);
  assert.equal(b[1], 1);
  assert.throws(() => vapidKeyToBytes("not+base64url/"));
  assert.throws(() => vapidKeyToBytes(Buffer.from(new Uint8Array(64).fill(4)).toString("base64url")));
});

// ───────────────────────── client（偽のブラウザと fetch） ─────────────────────────

interface FakeSub extends PushSubscriptionLike { unsubscribed: boolean }

const OLD = "https://push.example/old";

function makeSub(endpoint: string, key: string | null, log: string[]): FakeSub {
  const sub: FakeSub = {
    endpoint,
    unsubscribed: false,
    options: key ? { applicationServerKey: vapidKeyToBytes(key).buffer } : {},
    toJSON: () => ({ endpoint, expirationTime: null, keys: { p256dh: "p256dh-value", auth: "auth-value" } } as { endpoint: string; keys: Record<string, string> }),
    async unsubscribe() { log.push(`unsubscribe:${endpoint}`); sub.unsubscribed = true; return true; },
  };
  return sub;
}

/** 注入するハッシュ（照合が env の関数を通ることを見るため、実の SHA-256 とは別の値にする）。 */
const fakeHash = async (e: string) => `h(${e})`;

/**
 * 偽のブラウザと、契約どおりに振る舞う偽のサーバー。
 * サーバー: 宛先の集合（ハッシュで返す）と持ち高の有無を持ち、subscribe / snapshot / unsubscribe / purge は 200 で TodayPushStatus、
 * test は登録済みなら 200 { sent: true }・未登録なら 404。post で上書きできる（undefined を返せば既定の動き）。
 */
function setup(opts: {
  permission?: PermissionLike;
  grant?: PermissionLike;
  status?: Partial<TodayPushStatus>;
  existing?: { key: string | null } | null;
  /** サーバーに最初からある宛先。 */
  serverEndpoints?: string[];
  serverSnapshot?: boolean;
  post?: (body: TodayPushRequest) => Response | undefined | Promise<Response | undefined>;
  getFails?: boolean;
  env?: Partial<TodayPushEnv>;
} = {}) {
  const log: string[] = [];
  const posts: { body: TodayPushRequest; headers: Headers }[] = [];
  let permission: PermissionLike = opts.permission ?? "default";
  let current: FakeSub | null = opts.existing ? makeSub(OLD, opts.existing.key, log) : null;
  let n = 0;
  const reg = {
    pushManager: {
      async getSubscription() { return current && !current.unsubscribed ? current : null; },
      async subscribe(o: { userVisibleOnly: true; applicationServerKey: Uint8Array }) {
        log.push(`subscribe:${o.userVisibleOnly}:${Buffer.from(o.applicationServerKey).toString("base64url")}`);
        current = makeSub(`https://push.example/new${++n}`, Buffer.from(o.applicationServerKey).toString("base64url"), log);
        return current;
      },
    },
  };
  let registered = !!opts.existing;
  const env: TodayPushEnv = {
    serviceWorker: {
      async register(url, o) { log.push(`register:${url}:${o.scope}`); registered = true; return reg; },
      async getRegistration() { return registered ? reg : undefined; },
      get ready() { return Promise.resolve(reg); },
    },
    hasPushManager: true,
    notification: {
      get permission() { return permission; },
      async requestPermission() { log.push("permission"); permission = opts.grant ?? "granted"; return permission; },
    },
    userAgent: "Mozilla/5.0 (Windows NT 10.0)",
    maxTouchPoints: 0,
    standalone: false,
    hashEndpoint: fakeHash,
    ...opts.env,
  };
  const hashOf = env.hashEndpoint ?? endpointHash;
  const endpoints = new Set(opts.serverEndpoints ?? []);
  let hasSnapshot = opts.serverSnapshot ?? false;
  const status = async (): Promise<TodayPushStatus> => ({
    configured: true, unconfiguredReason: null, publicKey: KEY_A, ownerId: OWNER,
    subscriptions: endpoints.size,
    endpointHashes: await Promise.all([...endpoints].map(hashOf)),
    snapshot: hasSnapshot ? { updatedAt: "2026-11-24T22:00:01.000Z", holdings: 1, baselineDecisionDate: "2026-11-25", baselineAckAt: "2026-11-24T22:00:00.000Z" } : null,
    lastRun: null,
    ...opts.status,
  });
  const fetchImpl: typeof fetch = async (url, init) => {
    assert.equal(String(url), TODAY_PUSH_API);
    if (!init?.method || init.method === "GET") {
      log.push("GET");
      if (opts.getFails) throw new TypeError("offline");
      return Response.json(await status());
    }
    const body = JSON.parse(String(init.body)) as TodayPushRequest;
    log.push(`POST:${body.action}`);
    posts.push({ body, headers: new Headers(init.headers) });
    const custom = opts.post ? await opts.post(body) : undefined;
    if (custom) return custom;
    switch (body.action) {
      case "subscribe": endpoints.add(body.subscription.endpoint); hasSnapshot = true; break;
      case "snapshot": hasSnapshot = true; break;
      case "unsubscribe": endpoints.delete(body.endpoint); if (endpoints.size === 0) hasSnapshot = false; break;
      case "purge": endpoints.clear(); hasSnapshot = false; break;
      case "test": return endpoints.has(body.endpoint) ? Response.json({ sent: true }) : Response.json({ error: "未登録の宛先です", code: "not_found" }, { status: 404 });
    }
    return Response.json(await status());
  };
  const client = createTodayPushClient({ fetch: fetchImpl, env });
  return { client, log, posts, env, endpoints, current: () => current, gets: () => log.filter((l) => l === "GET").length };
}

const snap = () => buildSnapshot([held("8306.T", 100)], { "8306.T": 1000 }, baseline());
const nonGet = (log: string[]) => log.filter((l) => l !== "GET").map((l) => l.split(":")[0]);

test("endpointHash: SHA-256 の16進小文字（サーバー側と同じ期待値で固定）", async () => {
  assert.equal(await endpointHash("https://fcm.googleapis.com/fcm/send/abc"), "4e9bdab8bbe7189c00aebb0922fc49fe40e00594c400f3e1b5dcf97a35c79f85");
});

test("client: 非対応（PushManager が無い）。iPhone・iPad は「現在届きません」の案内を足し、届くとは約束しない", async () => {
  const { client } = setup({ env: { hasPushManager: false } });
  const s = await client.status();
  assert.equal(s.phase, "unsupported");
  assert.equal(s.message, MSG_UNSUPPORTED);
  for (const standalone of [false, true]) {
    const ios = setup({ env: { hasPushManager: false, standalone, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)" } });
    const si = await ios.client.status();
    assert.equal(si.phase, "unsupported");
    assert.ok(si.message!.includes(MSG_IOS_HOME));
    assert.ok(!/ホーム画面に追加し/.test(si.message!));
    assert.equal((await ios.client.enable(snap())).ok, false);
  }
  assert.match(MSG_IOS_HOME, /現在届きません/);
  // 機能があれば UA で止めない
  const iosOk = setup({ env: { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)" } });
  assert.equal((await iosOk.client.status()).phase, "off");
});

test("client: 許可 denied ならダイアログを出さず、設定で許可し直す旨を返す", async () => {
  const { client, log } = setup({ permission: "denied" });
  assert.equal((await client.status()).phase, "denied");
  const r = await client.enable(snap());
  assert.deepEqual(r, { ok: false, message: MSG_DENIED });
  assert.ok(!log.includes("permission"));
  const d = setup({ grant: "denied" });
  assert.deepEqual(await d.client.enable(snap()), { ok: false, message: MSG_DENIED });
  assert.ok(!d.log.some((l) => l.startsWith("register")));
});

test("client: 未設定（configured false）は unconfigured で理由を返し、購読しない", async () => {
  const { client, log } = setup({ status: { configured: false, publicKey: null, unconfiguredReason: "通知の鍵がありません" } });
  const s = await client.status();
  assert.equal(s.phase, "unconfigured");
  assert.equal(s.message, "通知の鍵がありません");
  assert.equal((await client.enable(snap())).ok, false);
  assert.ok(!log.some((l) => l.startsWith("register") || l.startsWith("subscribe") || l.startsWith("POST")));
});

test("client: enable の順序は 許可→登録→購読→POST、送る本文とヘッダ。応答の状態で on になり GET し直さない", async () => {
  const { client, log, posts, gets } = setup();
  const s = snap();
  const r = await client.enable(s);
  assert.equal(r.ok, true);
  assert.equal(r.message, MSG_ENABLED);
  assert.equal(r.state?.phase, "on");
  assert.deepEqual(nonGet(log), ["permission", "register", "subscribe", "POST"]);
  assert.equal(gets(), 1); // POST の前の1回（ownerId と公開鍵）だけ
  assert.ok(log.includes(`register:${TODAY_PUSH_SW_PATH}:/`));
  assert.ok(log.includes(`subscribe:true:${KEY_A}`));
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0].body, { action: "subscribe", subscription: { endpoint: "https://push.example/new1", keys: { p256dh: "p256dh-value", auth: "auth-value" } }, snapshot: s });
  assert.deepEqual(Object.keys(posts[0].body).sort(), ["action", "snapshot", "subscription"]);
  assert.equal(posts[0].headers.get(TODAY_PUSH_OWNER_SCOPE_HEADER), await decisionOwnerScope(OWNER));
  assert.equal(posts[0].headers.get("content-type"), "application/json");
});

test("client: 409・503 はサーバーの文言を返し、作った購読は解除する。200 でも状態の形でなければ失敗", async () => {
  const c409 = setup({ post: () => Response.json({ error: "所有者が違います", code: "owner_changed" }, { status: 409 }) });
  const r409 = await c409.client.enable(snap());
  assert.equal(r409.ok, false);
  assert.match(r409.message, /所有者が違います/);
  assert.equal(c409.current()?.unsubscribed, true);

  const c503 = setup({ post: () => Response.json({ error: "記録サーバーが使えません", code: "unavailable" }, { status: 503 }) });
  const r503 = await c503.client.enable(snap());
  assert.equal(r503.ok, false);
  assert.match(r503.message, /記録サーバーが使えません/);
  assert.equal(c503.current()?.unsubscribed, true);

  const bad = setup({ post: () => Response.json({ ok: true }) });
  assert.equal((await bad.client.enable(snap())).ok, false);

  const g = setup({ getFails: true });
  await assert.rejects(() => g.client.status(), /届きませんでした/);
});

test("client: 「有効」はこのブラウザの宛先のハッシュが endpointHashes にあるときだけ（注入したハッシュ関数で照合）", async () => {
  const on = setup({ existing: { key: KEY_A }, permission: "granted", serverEndpoints: [OLD], serverSnapshot: true });
  const s = await on.client.status();
  assert.equal(s.phase, "on");
  assert.equal(s.serverResidual, false);
  assert.deepEqual(s.status?.endpointHashes, [`h(${OLD})`]);

  // ブラウザに購読があるのにサーバーに無い（ほかの端末の宛先はある）
  const other = setup({ existing: { key: KEY_A }, permission: "granted", serverEndpoints: ["https://push.example/other"], serverSnapshot: true });
  const o = await other.client.status();
  assert.equal(o.phase, "off");
  assert.equal(o.message, `${MSG_NOT_ON_SERVER}${MSG_OTHER_OWNER}`);
  assert.equal(o.hasLocalSubscription, true);
  assert.equal(o.serverResidual, true);

  // 逆: ブラウザに購読が無いのにサーバーに宛先・持ち高がある
  const lost = setup({ permission: "granted", serverEndpoints: [OLD], serverSnapshot: true });
  const l = await lost.client.status();
  assert.equal(l.phase, "off");
  assert.equal(l.serverResidual, true);
  assert.match(l.message!, /宛先 1 件と銘柄と構成比・基準が残っています/);

  // 何も無ければ off・残りなし
  const none = await setup({ permission: "granted" }).client.status();
  assert.deepEqual([none.phase, none.serverResidual, none.message], ["off", false, null]);

  // 既定（注入なし）は実の SHA-256 で照合する
  const real = setup({ existing: { key: KEY_A }, permission: "granted", serverEndpoints: [OLD], env: { hashEndpoint: undefined } });
  assert.equal((await real.client.status()).phase, "on");
  assert.deepEqual((await real.client.status()).status?.endpointHashes, [await endpointHash(OLD)]);
});

test("client: disable は応答の状態で off になる。サーバーが落ちていてもブラウザ側を解除し、残った旨を返す", async () => {
  const up = setup({ existing: { key: KEY_A }, serverEndpoints: [OLD], serverSnapshot: true });
  const ok = await up.client.disable();
  assert.equal(ok.ok, true);
  assert.equal(ok.message, null);
  assert.equal(ok.state?.phase, "off");
  assert.equal(ok.state?.serverResidual, false);
  assert.deepEqual(nonGet(up.log), ["POST", "unsubscribe"]);
  assert.equal(up.gets(), 1);

  const down = setup({ existing: { key: KEY_A }, serverEndpoints: [OLD], post: () => Response.json({ error: "down", code: "unavailable" }, { status: 503 }) });
  const r = await down.client.disable();
  assert.equal(r.ok, true);
  assert.match(r.message!, /サーバーに残っています/);
  assert.equal(r.state, undefined);
  assert.equal(down.current()?.unsubscribed, true);
  assert.deepEqual(down.posts[0].body, { action: "unsubscribe", endpoint: OLD });

  const offline = setup({ existing: { key: KEY_A }, getFails: true });
  assert.equal((await offline.client.disable()).ok, true);
  assert.equal(offline.current()?.unsubscribed, true);
});

test("client: purge は { action: \"purge\" } を送り、応答の状態で残りなしになる。ブラウザの購読も解除する", async () => {
  const c = setup({ existing: { key: KEY_A }, serverEndpoints: ["https://push.example/other", "https://push.example/gone"], serverSnapshot: true, permission: "granted" });
  const before = await c.client.status();
  assert.equal(before.serverResidual, true);
  const r = await c.client.purge();
  assert.equal(r.ok, true);
  assert.deepEqual(c.posts.at(-1)!.body, { action: "purge" });
  assert.deepEqual(Object.keys(c.posts.at(-1)!.body), ["action"]);
  assert.equal(c.posts.at(-1)!.headers.get(TODAY_PUSH_OWNER_SCOPE_HEADER), await decisionOwnerScope(OWNER));
  assert.equal(r.state?.phase, "off");
  assert.equal(r.state?.serverResidual, false);
  assert.equal(r.state?.status?.subscriptions, 0);
  assert.equal(c.current()?.unsubscribed, true);

  const fail = setup({ serverEndpoints: [OLD], post: () => Response.json({ error: "障害", code: "unavailable" }, { status: 503 }) });
  const f = await fail.client.purge();
  assert.equal(f.ok, false);
  assert.match(f.message, /障害/);
});

test("client: テスト通知の 200・404・410・429・502 をそれぞれの実態の文言にする", async () => {
  const ok = setup({ existing: { key: KEY_A }, serverEndpoints: [OLD] });
  const r = await ok.client.sendTest();
  assert.equal(r.ok, true);
  assert.deepEqual(ok.posts[0].body, { action: "test", endpoint: OLD });

  const nf = setup({ existing: { key: KEY_A } });
  const r404 = await nf.client.sendTest();
  assert.equal(r404.ok, false);
  assert.match(r404.message, /宛先がサーバーにありません/);
  assert.equal(nf.current()?.unsubscribed, false);

  const gone = setup({ existing: { key: KEY_A }, serverEndpoints: [OLD], post: (b) => b.action === "test" ? Response.json({ error: "失効", code: "gone" }, { status: 410 }) : undefined });
  const r410 = await gone.client.sendTest();
  assert.equal(r410.ok, false);
  assert.match(r410.message, /失効/);
  assert.match(r410.message, /無効にしました/);
  assert.equal(gone.current()?.unsubscribed, true);

  const busy = setup({ existing: { key: KEY_A }, serverEndpoints: [OLD], post: (b) => b.action === "test" ? Response.json({ error: "1分おいてください", code: "rate_limited" }, { status: 429 }) : undefined });
  const r429 = await busy.client.sendTest();
  assert.equal(r429.ok, false);
  assert.match(r429.message, /1分おいてください/);
  assert.equal(busy.current()?.unsubscribed, false);

  const fail = setup({ existing: { key: KEY_A }, serverEndpoints: [OLD], post: (b) => b.action === "test" ? Response.json({ error: "配信元 500", code: "send_failed" }, { status: 502 }) : undefined });
  const r502 = await fail.client.sendTest();
  assert.equal(r502.ok, false);
  assert.match(r502.message, /配信元への送信に失敗/);
  assert.match(r502.message, /登録は残っています/);
  assert.equal(fail.current()?.unsubscribed, false);
});

test("client: 鍵が変わったら購読し直す。status は off と理由", async () => {
  const c = setup({ existing: { key: KEY_B }, permission: "granted", serverEndpoints: [OLD] });
  const s = await c.client.status();
  assert.equal(s.phase, "off");
  assert.match(s.message!, /鍵が変わりました/);
  const r = await c.client.enable(snap());
  assert.equal(r.ok, true);
  assert.deepEqual(nonGet(c.log), ["register", "unsubscribe", "subscribe", "POST"]);
  const body = c.posts[0].body as Extract<TodayPushRequest, { action: "subscribe" }>;
  assert.equal(body.subscription.endpoint, "https://push.example/new1");

  const same = setup({ existing: { key: KEY_A }, permission: "granted" });
  await same.client.enable(snap());
  assert.ok(!same.log.some((l) => l.startsWith("subscribe") || l.startsWith("unsubscribe")));
  assert.equal((same.posts[0].body as Extract<TodayPushRequest, { action: "subscribe" }>).subscription.endpoint, OLD);
});

test("client: syncSnapshot は購読が無ければ何もしない。あれば snapshot を送り、応答の状態を返す", async () => {
  const none = setup();
  assert.deepEqual(await none.client.syncSnapshot(snap()), { ok: true, message: null, skipped: true });
  assert.equal(none.log.length, 0);
  const c = setup({ existing: { key: KEY_A }, serverEndpoints: [OLD] });
  const s = snap();
  const r = await c.client.syncSnapshot(s);
  assert.equal(r.ok, true);
  assert.equal(r.state?.phase, "on");
  assert.ok(r.state?.status?.snapshot);
  assert.deepEqual(c.posts[0].body, { action: "snapshot", snapshot: s });
  const fail = setup({ existing: { key: KEY_A }, post: () => Response.json({ error: "購読がありません", code: "no_subscription" }, { status: 409 }) });
  const f = await fail.client.syncSnapshot(s);
  assert.equal(f.ok, false);
  assert.match(f.message, /購読がありません/);
});

// ───────────────────────── public/today-sw.js（ファイルをそのまま偽の self で動かす） ─────────────────────────

function loadSw(windows: { url: string }[] = []) {
  const listeners = new Map<string, (ev: unknown) => void>();
  const shown: { title: string; options: { body: string; tag?: string; data: { url: string } } }[] = [];
  const opened: string[] = [], focused: string[] = [];
  const self = {
    location: { origin: "https://app.example" },
    addEventListener: (name: string, fn: (ev: unknown) => void) => listeners.set(name, fn),
    skipWaiting: () => undefined,
    registration: { showNotification: async (title: string, options: never) => { shown.push({ title, options }); } },
    clients: {
      claim: async () => undefined,
      matchAll: async () => windows.map((w) => ({ url: w.url, focus: async () => { focused.push(w.url); } })),
      openWindow: async (u: string) => { opened.push(u); },
    },
  };
  const src = readFileSync(join(process.cwd(), "public", "today-sw.js"), "utf8");
  new Function("self", src)(self);
  async function fire(name: string, ev: Record<string, unknown>) {
    let p: Promise<unknown> = Promise.resolve();
    listeners.get(name)!({ ...ev, waitUntil: (x: Promise<unknown>) => { p = x; } });
    await p;
  }
  return { listeners, shown, opened, focused, fire };
}

test("today-sw.js: kind が test（有効化の確認の通知を含む）の通知も同じ形で出す", async () => {
  const sw = loadSw();
  await sw.fire("push", { data: { json: () => ({ kind: "test", title: "寄り前の通知を有効にしました", body: "テスト", url: "/today", tag: "today-test" }) } });
  assert.deepEqual(sw.shown, [{ title: "寄り前の通知を有効にしました", options: { body: "テスト", tag: "today-test", data: { url: "/today" } } }]);
});

test("today-sw.js: fetch ハンドラを持たない", () => {
  const sw = loadSw();
  assert.deepEqual([...sw.listeners.keys()].sort(), ["activate", "install", "notificationclick", "push"]);
});

test("today-sw.js: 本文を通知にし、読めない本文でも必ず1つ出す。外部の URL は /today に落とす", async () => {
  const sw = loadSw();
  await sw.fire("push", { data: { json: () => ({ kind: "review", title: "状態が変わりました", body: "8306.T", url: "/today", tag: "today-2026-11-25" }) } });
  assert.deepEqual(sw.shown[0], { title: "状態が変わりました", options: { body: "8306.T", tag: "today-2026-11-25", data: { url: "/today" } } });
  await sw.fire("push", { data: { json: () => { throw new SyntaxError("bad"); } } });
  await sw.fire("push", { data: null });
  await sw.fire("push", { data: { json: () => ({ title: "x", body: "y", url: "//evil.example/", tag: "t" }) } });
  assert.equal(sw.shown.length, 4);
  assert.equal(sw.shown[1].options.body, "/today を確認してください");
  assert.equal(sw.shown[2].options.body, "/today を確認してください");
  assert.equal(sw.shown[3].options.data.url, "/today");
});

test("today-sw.js: 通知を押すと /today のタブを前面に、無ければ開く。開く URL は同一オリジンの相対パスだけ", async () => {
  const notification = (url: unknown) => ({ notification: { data: { url }, close: () => undefined } });
  const has = loadSw([{ url: "https://other.example/today" }, { url: "https://app.example/today?x=1" }]);
  await has.fire("notificationclick", notification("/today"));
  assert.deepEqual(has.focused, ["https://app.example/today?x=1"]);
  assert.deepEqual(has.opened, []);
  const none = loadSw([{ url: "https://app.example/portfolio" }]);
  for (const u of ["/today", "https://evil.example/", "//evil.example", "/\\evil.example"]) await none.fire("notificationclick", notification(u));
  assert.deepEqual(none.opened, ["/today", "/today", "/today", "/today"]);
  // sw の規則と純関数の規則が一致する
  for (const u of ["/today", "/today?a=1", "//x", "/\\x", "/\t/x", "x", "https://x/"]) {
    const sw = loadSw();
    await sw.fire("notificationclick", notification(u));
    assert.deepEqual(sw.opened, [safeNotificationUrl(u)], u);
  }
});

// ───────────────────────── 独立レビューの所見（H2・M3・M4・L4・有効化の確認の通知） ─────────────────────────

test("L4: 現在の持ち高が基準と違うかを計算層の holdingsKey で判定する", () => {
  const b = baseline(); // holdingsKey "8306.T:12345:nisa-growth|8316.T:300:tokutei"
  const same = [held("8316.T", 300, { account: "tokutei" }), held("8306.T", 12345, { account: "nisa-growth" }), held("X", 1, { kind: "target" })];
  assert.equal(holdingsDifferFromBaseline(same, b), false);
  assert.equal(holdingsDifferFromBaseline([held("8306.T", 12345, { account: "nisa-growth" }), held("8316.T", 400, { account: "tokutei" })], b), true);
  assert.equal(holdingsDifferFromBaseline([held("8306.T", 12345, { account: "nisa-growth" })], b), true);
});

test("M3: syncSnapshot は購読が無ければ送る内容を作らずに戻り、作れなければ理由を返す", async () => {
  const none = setup();
  let built = 0;
  const r = await none.client.syncSnapshot(() => { built++; return snap(); });
  assert.deepEqual(r, { ok: true, message: null, skipped: true });
  assert.equal(built, 0);
  const c = setup({ existing: { key: KEY_A }, serverEndpoints: [OLD] });
  const f = await c.client.syncSnapshot(() => { throw new Error("保有銘柄が 51 件あります"); });
  assert.equal(f.ok, false);
  assert.match(f.message, /51 件/);
  assert.equal(c.posts.length, 0);
  const ok = await c.client.syncSnapshot(() => snap());
  assert.equal(ok.ok, true);
  assert.equal(c.posts[0].body.action, "snapshot");
});

test("M4: この所有者のサーバーに宛先が無くても、ブラウザに購読があれば「通知を止める」は unsubscribe を必ず送る", async () => {
  const c = setup({ existing: { key: KEY_A }, permission: "granted", serverEndpoints: [] });
  const s = await c.client.status();
  assert.equal(s.phase, "off");
  assert.match(s.message!, /別の所有者/);
  const r = await c.client.disable();
  assert.equal(r.ok, true);
  assert.deepEqual(c.posts.map((p) => p.body), [{ action: "unsubscribe", endpoint: OLD }]);
  assert.equal(c.current()?.unsubscribed, true);
  // 鍵が変わった購読・許可がブロックされた購読でも送る
  for (const o of [{ existing: { key: KEY_B } }, { existing: { key: KEY_A }, permission: "denied" as const }]) {
    const d = setup(o);
    await d.client.disable();
    assert.deepEqual(d.posts.map((p) => p.body.action), ["unsubscribe"]);
  }
});

test("有効化: サーバーの確認の通知が届かない（400 undeliverable / 502 push_unavailable）・上限（503 full）は、それぞれの文言を出し、作った購読を解除する", async () => {
  const cases: [number, string, RegExp][] = [
    [400, "undeliverable", /確認の通知を届けられなかった/],
    [502, "push_unavailable", /配信元に確認の通知を送れなかった/],
    [503, "full", /上限/],
  ];
  for (const [code, name, re] of cases) {
    const c = setup({ post: (b) => b.action === "subscribe" ? Response.json({ code: name }, { status: code }) : undefined });
    const r = await c.client.enable(snap());
    assert.equal(r.ok, false, name);
    assert.match(r.message, re, name);
    assert.equal(c.current()?.unsubscribed, true, name);
    // サーバーの error があればそれを出す
    const d = setup({ post: (b) => b.action === "subscribe" ? Response.json({ error: `サーバーの文言 ${name}`, code: name }, { status: code }) : undefined });
    assert.match((await d.client.enable(snap())).message!, new RegExp(`サーバーの文言 ${name}`));
  }
});

