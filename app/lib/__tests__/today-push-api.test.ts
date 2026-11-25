// today-push-api.ts（/api/today/push）の検証。偽の repository と偽の sender で、ネットワーク・DB に出ない。
import test from "node:test";
import assert from "node:assert/strict";
import { createTodayPushHandlers, type TodayPushConfigured } from "../today-push-api";
import { decisionOwnerScope } from "../decision-records";
import { isAllowedPushEndpoint } from "../today-push-validate";
import { endpointHash } from "../today-push-db";
import { TODAY_PUSH_OWNER_SCOPE_HEADER } from "../today-push-types";
import { fakeRepo, fakeSender, OWNER_A, OWNER_B, snapshot, sub } from "./helpers/today-push";

const OK: TodayPushConfigured = () => ({ ok: true, publicKey: "PUBLIC" });

function setup(opts: { configured?: TodayPushConfigured; send?: Parameters<typeof fakeSender>[0] } = {}) {
  let clock = new Date("2026-11-24T12:00:00.000Z");
  const f = fakeRepo(() => clock);
  const s = fakeSender(opts.send);
  const h = createTodayPushHandlers(f.repo, { configured: opts.configured ?? OK, sender: s.sender });
  const call = async (body?: unknown, o: { owner?: string | null; scope?: string; rawCookie?: string } = {}) => {
    const owner = o.owner === undefined ? OWNER_A : o.owner;
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (o.rawCookie !== undefined) headers.cookie = o.rawCookie;
    else if (owner) headers.cookie = `ledger_owner=${owner}`;
    headers[TODAY_PUSH_OWNER_SCOPE_HEADER] = await decisionOwnerScope(o.scope ?? owner ?? OWNER_A);
    const init: RequestInit = { method: body === undefined ? "GET" : "POST", headers, ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }) };
    const req = new Request("http://localhost/api/today/push", init);
    return body === undefined ? h.GET(req) : h.POST(req);
  };
  return { f, s, call, advance: (ms: number) => { clock = new Date(clock.getTime() + ms); } };
}

test("endpoint の許可リスト: 既知のプッシュサービスの https だけ", () => {
  for (const ok of [
    "https://fcm.googleapis.com/fcm/send/x",
    "https://updates.push.services.mozilla.com/wpush/v2/x",
    "https://wns2-par02p.notify.windows.com/w/?token=x",
    "https://web.push.apple.com/x",
  ]) assert.ok(isAllowedPushEndpoint(ok), ok);
  for (const bad of [
    "http://fcm.googleapis.com/fcm/send/x",
    "https://evil.example.com/x",
    "https://fcm.googleapis.com.evil.com/x",
    "https://push.apple.com/x",
    "https://api.push.apple.com/3/device/x",
    "https://FCM.googleapis.com/fcm/send/x",
    "https://fcm.googleapis.com:443/fcm/send/x",
    "https:fcm.googleapis.com/fcm/send/x",
    "https://fcm.googleapis.com/fcm/send/x y",
    "https://evilpush.apple.com/x",
    "https://user:pw@fcm.googleapis.com/x",
    "https://fcm.googleapis.com:8443/x",
    "https://169.254.169.254/latest",
    "https://localhost/x",
    "https://fcm.googleapis.com/" + "x".repeat(2000),
    " https://fcm.googleapis.com/x",
  ]) assert.ok(!isAllowedPushEndpoint(bad), bad);
});

test("subscribe の検証: 許可リスト外・http・holdingsKey 空でない・保有51件・ticker 重複/未正規化・relShares 0 は 400", async () => {
  const { call, f } = setup();
  const bad = [
    { action: "subscribe", subscription: sub("a", "evil.example.com"), snapshot: snapshot() },
    { action: "subscribe", subscription: { ...sub(), endpoint: "http://fcm.googleapis.com/fcm/send/a" }, snapshot: snapshot() },
    { action: "subscribe", subscription: sub(), snapshot: snapshot({ holdingsKey: "8306.T:100:tokutei" }) },
    { action: "subscribe", subscription: sub(), snapshot: snapshot({}, Array.from({ length: 51 }, (_, i) => ({ ticker: `${1000 + i}.T`, relShares: 1 }))) },
    { action: "subscribe", subscription: sub(), snapshot: snapshot({}, [{ ticker: "8306.T", relShares: 1 }, { ticker: "8306.T", relShares: 2 }]) },
    { action: "subscribe", subscription: sub(), snapshot: snapshot({}, [{ ticker: "8306", relShares: 1 }]) },
    { action: "subscribe", subscription: sub(), snapshot: snapshot({}, [{ ticker: "8306.T", relShares: 0 }]) },
    { action: "subscribe", subscription: { ...sub(), keys: { p256dh: "short", auth: sub().keys.auth } }, snapshot: snapshot() },
    { action: "subscribe", subscription: sub(), snapshot: { ...snapshot(), extra: 1 } },
    { action: "subscribe", subscription: sub(), snapshot: snapshot(), extra: 1 },
    { action: "subscribe", subscription: sub(), snapshot: snapshot({ briefVersion: 0 }) },
    { action: "delete", endpoint: sub().endpoint },
  ];
  for (const body of bad) assert.equal((await call(body)).status, 400, JSON.stringify(body).slice(0, 120));
  assert.equal(f.subs.size, 0);
  // 50件はちょうど通る
  const fifty = snapshot({}, Array.from({ length: 50 }, (_, i) => ({ ticker: `${1000 + i}.T`, relShares: i % 2 ? null : 1.5 })));
  assert.equal((await call({ action: "subscribe", subscription: sub(), snapshot: fifty })).status, 200);
});

test("fresh cookie の書き込みは 409・スコープ不一致は 409・未設定は 503（GET は 200 で理由）・413", async () => {
  const { call } = setup();
  assert.equal((await call({ action: "snapshot", snapshot: snapshot() }, { owner: null })).status, 409);
  assert.equal((await call({ action: "snapshot", snapshot: snapshot() }, { scope: OWNER_B })).status, 409);
  assert.equal((await call("x".repeat(200_001))).status, 413);
  assert.equal((await call("{")).status, 400);

  const un = setup({ configured: () => ({ ok: false, reason: "記録サーバーが未設定です" }) });
  const get = await un.call();
  assert.equal(get.status, 200);
  const body = await get.json();
  assert.equal(body.configured, false);
  assert.equal(body.unconfiguredReason, "記録サーバーが未設定です");
  assert.equal(body.publicKey, null);
  assert.equal(get.headers.get("cache-control"), "no-store");
  assert.equal((await un.call({ action: "subscribe", subscription: sub(), snapshot: snapshot() })).status, 503);
});

test("subscribe → status に反映、snapshot の更新、unsubscribe で最後の端末を消すと snapshot も消える", async () => {
  const { call, f } = setup();
  let res = await call({ action: "subscribe", subscription: sub("a"), snapshot: snapshot() });
  assert.equal(res.status, 200);
  let st = await res.json();
  assert.equal(st.configured, true);
  assert.equal(st.publicKey, "PUBLIC");
  assert.equal(st.subscriptions, 1);
  assert.equal(st.snapshot.holdings, 1);
  assert.equal(st.snapshot.baselineDecisionDate, "2026-11-25");
  await call({ action: "subscribe", subscription: sub("b"), snapshot: snapshot() });
  st = await (await call()).json();
  assert.equal(st.subscriptions, 2);
  assert.equal((await call({ action: "snapshot", snapshot: snapshot({}, [{ ticker: "8306.T", relShares: 1 }, { ticker: "8316.T", relShares: 2 }]) })).status, 200);
  assert.equal((await (await call()).json()).snapshot.holdings, 2);
  // 他の所有者からは見えない
  assert.equal((await (await call(undefined, { owner: OWNER_B })).json()).subscriptions, 0);
  // 購読の無い所有者の snapshot は 409
  assert.equal((await call({ action: "snapshot", snapshot: snapshot() }, { owner: OWNER_B })).status, 409);

  await call({ action: "unsubscribe", endpoint: sub("a").endpoint });
  assert.ok(f.snaps.has(OWNER_A), "端末が残っている間は snapshot を残す");
  res = await call({ action: "unsubscribe", endpoint: sub("b").endpoint });
  st = await res.json();
  assert.equal(st.subscriptions, 0);
  assert.equal(st.snapshot, null);
  assert.ok(!f.snaps.has(OWNER_A));
});

test("端末の上限（5台）を超える新しい端末は 409", async () => {
  const { call } = setup();
  for (let i = 0; i < 5; i++) assert.equal((await call({ action: "subscribe", subscription: sub(`d${i}`), snapshot: snapshot() })).status, 200);
  assert.equal((await call({ action: "subscribe", subscription: sub("d5"), snapshot: snapshot() })).status, 409);
  assert.equal((await call({ action: "subscribe", subscription: sub("d0"), snapshot: snapshot() })).status, 200, "登録済みの端末の更新は通る");
});

test("test: 1通送る・60秒以内の2回目は 429・60秒後は通る・未登録は 404・失効は 410 で消す", async () => {
  const gone = new Set<string>();
  const { call, s, f, advance } = setup({ send: (e) => (gone.has(e) ? { ok: false, gone: true, status: 410 } : { ok: true }) });
  await call({ action: "subscribe", subscription: sub("a"), snapshot: snapshot() });
  let res = await call({ action: "test", endpoint: sub("a").endpoint });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { sent: true });
  assert.equal(s.sent.length, 2, "有効化の確認＋テスト通知");
  assert.equal((s.sent[1].payload as { kind: string; tag: string }).kind, "test");
  assert.equal((s.sent[1].payload as { kind: string; tag: string }).tag, "today-test");
  assert.equal((await call({ action: "test", endpoint: sub("a").endpoint })).status, 429);
  assert.equal(s.sent.length, 2);
  advance(60_000);
  assert.equal((await call({ action: "test", endpoint: sub("a").endpoint })).status, 200);
  assert.equal((await call({ action: "test", endpoint: sub("zz").endpoint })).status, 404);
  assert.equal((await call({ action: "test", endpoint: "https://evil.example.com/x" })).status, 400);
  advance(60_000);
  gone.add(sub("a").endpoint);
  res = await call({ action: "test", endpoint: sub("a").endpoint });
  assert.equal(res.status, 410);
  assert.equal(f.subs.get(OWNER_A)?.size, 0);
  assert.ok(!f.snaps.has(OWNER_A));
});

test("repository の例外は 503（エラー文を出さない）", async () => {
  const f = fakeRepo();
  const broken = { ...f.repo, status: async () => { throw new Error("password=secret"); } };
  const h = createTodayPushHandlers(broken, { configured: OK, sender: fakeSender().sender });
  const res = await h.GET(new Request("http://localhost/api/today/push", { headers: { cookie: `ledger_owner=${OWNER_A}` } }));
  assert.equal(res.status, 503);
  assert.ok(!(await res.text()).includes("secret"));
});

test("endpoint_hash は端末の WebCrypto の計算（SHA-256・16進小文字）と一致する。既知の値で固定", async () => {
  const ep = "https://fcm.googleapis.com/fcm/send/abc";
  assert.equal(endpointHash(ep), "4e9bdab8bbe7189c00aebb0922fc49fe40e00594c400f3e1b5dcf97a35c79f85");
  const web = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ep))).toString("hex");
  assert.equal(endpointHash(ep), web);
  const { call } = setup();
  await call({ action: "subscribe", subscription: sub("abc"), snapshot: snapshot() });
  const st = await (await call()).json();
  assert.deepEqual(st.endpointHashes, [web]);
  assert.ok(!JSON.stringify(st).includes("fcm.googleapis.com"), "宛先そのものは返さない");
});

test("purge: 宛先・snapshot をすべて消す。何も無い所有者でも 200。fresh cookie・スコープ不一致は 409・余計なキーは 400", async () => {
  const { call, f } = setup();
  await call({ action: "subscribe", subscription: sub("a"), snapshot: snapshot() });
  await call({ action: "subscribe", subscription: sub("b"), snapshot: snapshot() });
  assert.equal((await call({ action: "purge" }, { owner: null })).status, 409);
  assert.equal((await call({ action: "purge" }, { scope: OWNER_B })).status, 409);
  assert.equal((await call({ action: "purge", endpoint: sub("a").endpoint })).status, 400);
  const res = await call({ action: "purge" });
  assert.equal(res.status, 200);
  const st = await res.json();
  assert.equal(st.subscriptions, 0);
  assert.deepEqual(st.endpointHashes, []);
  assert.equal(st.snapshot, null);
  assert.equal(st.lastRun, null);
  assert.ok(!f.snaps.has(OWNER_A));
  assert.equal((await call({ action: "purge" }, { owner: OWNER_B })).status, 200, "何も無い所有者でも 200");
});

test("subscribe の所有者またぎ: 同じ宛先が別の所有者にあれば消し、購読0件になった所有者の snapshot も消す", async () => {
  const { call, f } = setup();
  await call({ action: "subscribe", subscription: sub("shared"), snapshot: snapshot() }, { owner: OWNER_B });
  assert.ok(f.snaps.has(OWNER_B));
  await call({ action: "subscribe", subscription: sub("shared"), snapshot: snapshot() });
  assert.equal(f.subs.get(OWNER_B)?.size, 0);
  assert.ok(!f.snaps.has(OWNER_B));
  assert.equal((await (await call()).json()).subscriptions, 1);
});

test("失敗の応答は { error（日本語）, code } の形で、内部の文を含まない", async () => {
  const { call } = setup();
  const bodies: Response[] = [
    await call({ action: "nope" }),
    await call("{"),
    await call("[1]"),
    await call("x".repeat(200_001)),
    await call({ action: "purge" }, { owner: null }),
    await call({ action: "snapshot", snapshot: snapshot() }),
    await call({ action: "test", endpoint: sub("zz").endpoint }),
    await call(undefined, { rawCookie: "ledger_owner=%E0%A4%A" }),
  ];
  for (const res of bodies) {
    assert.ok(res.status >= 400, String(res.status));
    const b = await res.json();
    assert.deepEqual(Object.keys(b).sort(), ["code", "error"], JSON.stringify(b));
    assert.equal(typeof b.code, "string");
    assert.match(b.error, /[ぁ-んァ-ヶ一-龠]/);
  }
  const f = fakeRepo();
  const broken = { ...f.repo, purge: async () => { throw new Error("SELECT * FROM secret_table"); } };
  const h = createTodayPushHandlers(broken, { configured: OK, sender: fakeSender().sender });
  const res = await h.POST(new Request("http://localhost/api/today/push", { method: "POST", body: JSON.stringify({ action: "purge" }), headers: { cookie: `ledger_owner=${OWNER_A}`, [TODAY_PUSH_OWNER_SCOPE_HEADER]: await decisionOwnerScope(OWNER_A) } }));
  assert.equal(res.status, 503);
  const b = await res.json();
  assert.deepEqual(Object.keys(b).sort(), ["code", "error"]);
  assert.ok(!JSON.stringify(b).includes("secret_table"));
});

test("relShares は 1e-9〜1e9 でも通る（上限は 1e15 未満、下限は 0 より大きいこと）", async () => {
  const { call } = setup();
  for (const v of [1e-9, 1e-3, 1, 1e9]) {
    assert.equal((await call({ action: "subscribe", subscription: sub("r"), snapshot: snapshot({}, [{ ticker: "8306.T", relShares: v }, { ticker: "8316.T", relShares: null }]) })).status, 200, String(v));
  }
  for (const v of [0, -1, 1e15, Number.MAX_VALUE]) {
    assert.equal((await call({ action: "snapshot", snapshot: snapshot({}, [{ ticker: "8306.T", relShares: v }]) })).status, 400, String(v));
  }
});

test("subscribe は確認の通知が届いた宛先だけを保存する。400/403/404/410 は 400 undeliverable、5xx・タイムアウトは 502 push_unavailable", async () => {
  const fail = new Map<string, number | null>();
  const { call, s, f } = setup({ send: (e) => (fail.has(e) ? { ok: false, gone: false, status: fail.get(e)! } : { ok: true }) });
  for (const [id, status, code, http] of [["a", 400, "undeliverable", 400], ["b", 403, "undeliverable", 400], ["c", 404, "undeliverable", 400], ["d", 410, "undeliverable", 400], ["e", 500, "push_unavailable", 502], ["f", 503, "push_unavailable", 502], ["g", null, "push_unavailable", 502]] as const) {
    fail.set(sub(id).endpoint, status);
    const res = await call({ action: "subscribe", subscription: sub(id), snapshot: snapshot() });
    assert.equal(res.status, http, id);
    assert.equal((await res.json()).code, code);
  }
  assert.equal(f.subs.get(OWNER_A)?.size ?? 0, 0, "保存しない");
  assert.ok(!f.snaps.has(OWNER_A));
  const res = await call({ action: "subscribe", subscription: sub("ok"), snapshot: snapshot() });
  assert.equal(res.status, 200);
  const confirm = s.sent.at(-1)!.payload as { kind: string; title: string; body: string; url: string };
  assert.deepEqual([confirm.kind, confirm.title, confirm.body, confirm.url], ["test", "寄り前の通知を有効にしました", "状態が変わった朝だけ届きます", "/today"]);
  // 同じ所有者・同じ宛先の再 subscribe（snapshot の更新）は送り直さない
  const before = s.sent.length;
  assert.equal((await call({ action: "subscribe", subscription: sub("ok"), snapshot: snapshot({ ackAt: "2026-11-25T00:00:00.000Z" }) })).status, 200);
  assert.equal(s.sent.length, before);
});

test("全体の上限: snapshot を持つ所有者が上限なら新規は 503 full（確認の通知も送らない）、既存の所有者の更新は通る", async () => {
  const clock = () => new Date("2026-11-24T12:00:00.000Z");
  const f = fakeRepo(clock, { ownersMax: 1 });
  const s = fakeSender();
  const h = createTodayPushHandlers(f.repo, { configured: OK, sender: s.sender });
  const post = async (owner: string, body: unknown) => h.POST(new Request("http://localhost/api/today/push", { method: "POST", body: JSON.stringify(body), headers: { cookie: `ledger_owner=${owner}`, [TODAY_PUSH_OWNER_SCOPE_HEADER]: await decisionOwnerScope(owner) } }));
  assert.equal((await post(OWNER_A, { action: "subscribe", subscription: sub("a"), snapshot: snapshot() })).status, 200);
  const sentBefore = s.sent.length;
  const res = await post(OWNER_B, { action: "subscribe", subscription: sub("b"), snapshot: snapshot() });
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { error: "通知の登録数が上限に達しています", code: "full" });
  assert.equal(s.sent.length, sentBefore);
  assert.equal((await post(OWNER_A, { action: "subscribe", subscription: sub("a2"), snapshot: snapshot() })).status, 200, "既存の所有者の端末追加は通る");
  assert.equal((await post(OWNER_A, { action: "snapshot", snapshot: snapshot({ ackAt: "2026-11-25T00:00:00.000Z" }) })).status, 200);
});

test("unsubscribe は同じ宛先を所有者をまたいで消し、購読0件の所有者の snapshot も消す。応答は呼んだ所有者の状態", async () => {
  const { call, f } = setup();
  await call({ action: "subscribe", subscription: sub("shared"), snapshot: snapshot() }, { owner: OWNER_B });
  const res = await call({ action: "unsubscribe", endpoint: sub("shared").endpoint });
  assert.equal(res.status, 200);
  const st = await res.json();
  assert.equal(st.ownerId, OWNER_A);
  assert.equal(st.subscriptions, 0);
  assert.equal(f.subs.get(OWNER_B)?.size, 0);
  assert.ok(!f.snaps.has(OWNER_B));
});

test("テスト通知の間隔は宛先単位: unsubscribe→subscribe や所有者の作り直しでは回避できない", async () => {
  const { call, s } = setup();
  await call({ action: "subscribe", subscription: sub("t"), snapshot: snapshot() });
  assert.equal((await call({ action: "test", endpoint: sub("t").endpoint })).status, 200);
  await call({ action: "unsubscribe", endpoint: sub("t").endpoint });
  await call({ action: "subscribe", subscription: sub("t"), snapshot: snapshot() });
  assert.equal((await call({ action: "test", endpoint: sub("t").endpoint })).status, 429);
  await call({ action: "subscribe", subscription: sub("t"), snapshot: snapshot() }, { owner: OWNER_B });
  assert.equal((await call({ action: "test", endpoint: sub("t").endpoint }, { owner: OWNER_B })).status, 429);
  assert.equal(s.sent.filter((x) => (x.payload as { tag: string }).tag === "today-test").length, 1);
});
