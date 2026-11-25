// today-push-db.ts の製品 SQL を、DECISION_PGLITE_MODULE（@electric-sql/pglite の入口）があるときだけ
// インメモリの Postgres で実走させる（today-log-db.test.ts と同じ方式）。無ければ skip。
import test from "node:test";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { createTodayPushRepository, endpointHash, TodayPushFullError, TodayPushLimitError, TodayPushNotSubscribedError, type TodayPushSql } from "../today-push-db";
import type { TodayPushRun } from "../today-push-types";
import { OWNER_A, OWNER_B, snapshot, sub } from "./helpers/today-push";

const modulePath = process.env.DECISION_PGLITE_MODULE;
type Db = TodayPushSql & { close(): Promise<void> };
async function open(): Promise<Db> {
  const { PGlite } = await import(pathToFileURL(modulePath!).href) as { PGlite: { create(args: { dataDir: string }): Promise<Db> } };
  return PGlite.create({ dataDir: "memory://" });
}
const OWNER_C = "00000000-0000-4000-8000-00000000000c";

test("PGlite: 登録・上限・snapshot・last_key・recordRun の照合・所有者またぎ・purge・テストの間隔（宛先単位）", { skip: !modulePath, timeout: 60000 }, async () => {
  const db = await open();
  let clock = new Date("2026-11-24T12:00:00.000Z");
  const repo = createTodayPushRepository(db, () => clock);
  const tick = (ms = 1000) => { clock = new Date(clock.getTime() + ms); };
  try {
    await assert.rejects(repo.putSnapshot(OWNER_A, snapshot()), TodayPushNotSubscribedError);
    let st = await repo.subscribe(OWNER_A, sub("a"), snapshot());
    assert.deepEqual([st.subscriptions, st.endpointHashes, st.snapshot?.holdings, st.snapshot?.updatedAt, st.lastRun], [1, [endpointHash(sub("a").endpoint)], 1, "2026-11-24T12:00:00.000Z", null]);
    assert.deepEqual(await repo.subscribeCheck(OWNER_A, sub("a").endpoint), { registered: true, ownerLimit: false, full: false });
    st = await repo.subscribe(OWNER_A, { ...sub("a"), keys: { ...sub("a").keys, auth: Buffer.alloc(16, 9).toString("base64url") } }, snapshot());
    assert.equal(st.subscriptions, 1);
    for (let i = 1; i < 5; i++) await repo.subscribe(OWNER_A, sub(`d${i}`), snapshot());
    assert.deepEqual(await repo.subscribeCheck(OWNER_A, sub("d5").endpoint), { registered: false, ownerLimit: true, full: false });
    await assert.rejects(repo.subscribe(OWNER_A, sub("d5"), snapshot()), TodayPushLimitError);

    // recordRun と last_key
    const [rowA] = await repo.listQueue(10);
    const run: TodayPushRun = { at: "2026-11-24T22:50:00.000Z", decisionDate: "2026-11-25", verdict: "review", sent: true, kind: "review", reason: null };
    await repo.recordRun(OWNER_A, run, "K1", rowA.updatedAt);
    assert.equal((await repo.listQueue(10))[0].lastKey, "K1");
    assert.deepEqual((await repo.status(OWNER_A)).lastRun, run);
    tick();
    await repo.putSnapshot(OWNER_A, snapshot({}, [{ ticker: "8306.T", relShares: 20 }]));
    assert.equal((await repo.listQueue(10))[0].lastKey, "K1", "基準が同じなら残す");
    const stale = (await repo.listQueue(10))[0];
    tick();
    await repo.putSnapshot(OWNER_A, snapshot({ ackAt: "2026-11-24T23:00:00.000Z" }));
    assert.equal((await repo.listQueue(10))[0].lastKey, null, "基準が変わったら消す");
    await repo.recordRun(OWNER_A, { ...run, at: "2026-11-25T22:50:00.000Z" }, "K-stale", stale.updatedAt);
    assert.equal((await repo.listQueue(10))[0].lastKey, null, "読んだ後に基準が変わっていたら書き戻さない");

    // M5 送信権
    assert.equal(await repo.claimSend(OWNER_A, "2026-11-26"), true);
    assert.equal(await repo.claimSend(OWNER_A, "2026-11-26"), false);
    assert.equal(await repo.claimSend(OWNER_A, "2026-11-27"), true);

    // テスト通知の間隔は宛先単位（unsubscribe→subscribe・所有者の作り直しで回避できない）
    assert.equal((await repo.claimTest(OWNER_A, sub("a").endpoint, 60_000)).ok, true);
    await repo.unsubscribe(OWNER_A, sub("a").endpoint);
    await repo.subscribe(OWNER_B, sub("a"), snapshot());
    tick(30_000);
    assert.deepEqual(await repo.claimTest(OWNER_B, sub("a").endpoint, 60_000), { ok: false, reason: "rate-limited" });
    tick(30_000);
    assert.equal((await repo.claimTest(OWNER_B, sub("a").endpoint, 60_000)).ok, true);
    assert.deepEqual(await repo.claimTest(OWNER_A, sub("a").endpoint, 60_000), { ok: false, reason: "not-found" });

    // 所有者またぎ: subscribe は相手の行を消す。購読0件の相手の snapshot も消す
    await repo.subscribe(OWNER_C, sub("c1"), snapshot());
    await repo.subscribe(OWNER_B, sub("c1"), snapshot());
    assert.equal((await repo.status(OWNER_C)).snapshot, null);
    // M4: unsubscribe も所有者をまたいで消す（呼んだのは C、宛先は B のもの）
    await repo.unsubscribe(OWNER_C, sub("c1").endpoint);
    assert.deepEqual((await repo.status(OWNER_B)).endpointHashes, [endpointHash(sub("a").endpoint)]);
    await repo.unsubscribe(OWNER_C, sub("a").endpoint);
    assert.equal((await repo.status(OWNER_B)).snapshot, null, "B の最後の端末が消えたら snapshot も消える");

    // 掃除と purge
    await repo.removeEndpoint(OWNER_A, endpointHash(sub("d1").endpoint));
    assert.equal((await repo.status(OWNER_A)).subscriptions, 3);
    st = await repo.purge(OWNER_A);
    assert.deepEqual([st.subscriptions, st.endpointHashes, st.snapshot, st.lastRun], [0, [], null, null]);
    assert.equal((await repo.purge(OWNER_A)).subscriptions, 0);
    const left = await db.query<{ n: number }>("SELECT (SELECT count(*) FROM today_push_subscription_v1)::int + (SELECT count(*) FROM today_push_snapshot_v1)::int AS n");
    assert.equal(left.rows[0].n, 0);
    const version = await db.query<{ server_version: string }>("SHOW server_version");
    console.log(JSON.stringify({ productSql: true, serverVersion: version.rows[0].server_version }));
  } finally { await db.close(); }
});

test("PGlite: cron の順番（判定の古い順・新しい行は既存の後ろ）・回転・全体の上限", { skip: !modulePath, timeout: 60000 }, async () => {
  const db = await open();
  let clock = new Date("2026-11-20T00:00:00.000Z");
  const repo = createTodayPushRepository(db, () => clock);
  const owners = Array.from({ length: 4 }, (_, i) => `00000000-0000-4000-8000-00000000030${i}`);
  try {
    for (const [i, o] of owners.entries()) { clock = new Date(Date.parse("2026-11-20T00:00:00.000Z") + i * 1000); await repo.subscribe(o, sub(o), snapshot()); }
    const run = (at: string): TodayPushRun => ({ at, decisionDate: null, verdict: "no-change", sent: false, kind: null, reason: null });
    // 1日目: 先頭2人だけ判定
    let q = await repo.listQueue(2);
    assert.deepEqual(q.map((r) => r.ownerId), owners.slice(0, 2));
    for (const r of q) await repo.recordRun(r.ownerId, run("2026-11-24T22:50:00.000Z"), null, r.updatedAt);
    // 1日目の後に作られた新しい行（攻撃者の作り直しを想定）
    clock = new Date("2026-11-25T01:00:00.000Z");
    await repo.subscribe(OWNER_C, sub("new"), snapshot());
    // 2日目: 打ち切られた2人が先頭、次に1日目に判定した2人、新しい行は最後
    q = await repo.listQueue(10);
    assert.deepEqual(q.map((r) => r.ownerId), [owners[2], owners[3], owners[0], owners[1], OWNER_C]);
    assert.equal(await repo.countOwners(), 5);
    // 全体の上限（定数 1000 を直接は埋めないので、check の計算だけ縛る）
    assert.deepEqual(await repo.subscribeCheck(OWNER_B, sub("b").endpoint), { registered: false, ownerLimit: false, full: false });
  } finally { await db.close(); }
});

test("PGlite: 既に作られた旧いテーブル（追加の列が無い）でも ALTER TABLE で動く", { skip: !modulePath, timeout: 60000 }, async () => {
  const db = await open();
  try {
    await db.query(`CREATE TABLE today_push_subscription_v1 (owner_id UUID NOT NULL, endpoint_hash TEXT NOT NULL, subscription JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL, last_test_at TIMESTAMPTZ, PRIMARY KEY (owner_id,endpoint_hash))`);
    await db.query(`CREATE TABLE today_push_snapshot_v1 (owner_id UUID PRIMARY KEY, snapshot JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL, last_key TEXT, last_run JSONB)`);
    await db.query("INSERT INTO today_push_subscription_v1 VALUES ($1::uuid,$2,$3::jsonb,now(),NULL)", [OWNER_A, endpointHash(sub("old").endpoint), JSON.stringify(sub("old"))]);
    await db.query("INSERT INTO today_push_snapshot_v1 VALUES ($1::uuid,$2::jsonb,now(),'K',NULL)", [OWNER_A, JSON.stringify(snapshot())]);
    const repo = createTodayPushRepository(db);
    const q = await repo.listQueue(10);
    assert.deepEqual(q.map((r) => [r.ownerId, r.lastKey]), [[OWNER_A, "K"]], "旧い行（created_at・last_run_at が null）も並ぶ");
    assert.equal(await repo.claimSend(OWNER_A, "2026-11-25"), true);
    assert.equal((await repo.claimTest(OWNER_A, sub("old").endpoint, 60_000)).ok, true);
    await repo.recordRun(OWNER_A, { at: "2026-11-24T22:50:00.000Z", decisionDate: null, verdict: "no-change", sent: false, kind: null, reason: null }, null, q[0].updatedAt);
    const cols = await db.query<{ column_name: string }>("SELECT column_name FROM information_schema.columns WHERE table_name='today_push_snapshot_v1' ORDER BY column_name");
    assert.deepEqual(cols.rows.map((r) => r.column_name), ["created_at", "last_claim", "last_key", "last_run", "last_run_at", "owner_id", "snapshot", "updated_at"]);
  } finally { await db.close(); }
});

test("初回の CREATE TABLE の失敗は次の呼び出しでやり直す・全体の上限で TodayPushFullError（PGlite 不要）", async () => {
  let fail = true, creates = 0;
  const adapter: TodayPushSql = { query: async <T,>(text: string) => {
    if (text.startsWith("CREATE")) creates++;
    if (fail) throw new Error("down");
    if (text.includes("AS owners")) return { rows: [{ registered: false, owner_subs: 0, has_snapshot: false, owners: 1000 }] as T[] };
    return { rows: [] as T[] };
  } };
  const repo = createTodayPushRepository(adapter);
  await assert.rejects(repo.status(OWNER_A));
  fail = false;
  assert.equal((await repo.status(OWNER_A)).subscriptions, 0);
  assert.ok(creates >= 2);
  assert.equal((await repo.subscribeCheck(OWNER_A, sub().endpoint)).full, true);
  await assert.rejects(repo.subscribe(OWNER_A, sub(), snapshot()), TodayPushFullError);
});
