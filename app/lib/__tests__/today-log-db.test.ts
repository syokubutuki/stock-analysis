import test from "node:test";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { createTodayLogRepository, type TodayLogSql } from "../today-log-db";
import { createTodayLogHandlers } from "../today-log-api";
import { decisionOwnerScope } from "../decision-records";
import { TODAY_OWNER_SCOPE_HEADER } from "../today-ack";
import type { TodayAckInput } from "../today-types";

// decision-record-db.test.ts と同じく、DECISION_PGLITE_MODULE（@electric-sql/pglite の入口）があるときだけ
// 製品の SQL をインメモリの Postgres で実走させる。無ければ skip。
const modulePath = process.env.DECISION_PGLITE_MODULE;
const A = "00000000-0000-4000-8000-000000000001", B = "00000000-0000-4000-8000-000000000002";
const T = new Date("2026-11-24T00:00:00.000Z");
const input = (over: Partial<TodayAckInput> = {}): TodayAckInput => {
  const id = crypto.randomUUID();
  return { id, clientAckAt: "2026-11-23T23:58:00.000Z", briefVersion: 2, provisional: false, entry: { id, ackAt: "2026-11-23T23:58:00.000Z", decisionDate: "2026-11-24", verdict: "review", changes: [{ kind: "vol-stage", from: "normal", to: "high" }], action: "changed", note: "減らした" }, origin: "online", ...over };
};

test("PGlite: 製品SQLで不変性・同内容の再送は元の受付・内容違いは409・所有者分離・503・400・413", { skip: !modulePath, timeout: 60000 }, async () => {
  const { PGlite } = await import(pathToFileURL(modulePath!).href) as { PGlite: { create(args: { dataDir: string }): Promise<TodayLogSql & { close(): Promise<void> }> } };
  const db = await PGlite.create({ dataDir: "memory://" });
  let clock = T, configured = true;
  const handlers = createTodayLogHandlers(createTodayLogRepository(db, () => clock), () => configured);
  const request = async (owner: string, body?: unknown, scope = owner) => {
    const init: RequestInit = { method: body === undefined ? "GET" : "POST", headers: { cookie: `ledger_owner=${owner}`, "Content-Type": "application/json", [TODAY_OWNER_SCOPE_HEADER]: await decisionOwnerScope(scope) }, ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }) };
    const req = new Request("http://localhost/api/ledger/today-log", init);
    return body === undefined ? handlers.GET(req) : handlers.POST(req);
  };
  try {
    const a = input(), direct = { action: "create", input: a, submission: "direct" };
    let res = await request(A, direct); assert.equal(res.status, 200);
    const first = (await res.json()).record;
    assert.deepEqual(first.receipt, { serverAckedAt: T.toISOString(), serverDate: "2026-11-24", origin: "server-online" });
    // 同内容の再送（recovery・時刻が進んでいても）は最初の受付を返す。格上げも格下げもしない。
    clock = new Date("2026-11-24T03:00:00.000Z");
    res = await request(A, { ...direct, submission: "recovery" }); assert.equal(res.status, 200);
    assert.deepEqual((await res.json()).record.receipt, first.receipt);
    // 内容違いは 409、行は変わらない
    assert.equal((await request(A, { ...direct, input: { ...a, entry: { ...a.entry, note: "書き換え" } } })).status, 409);
    const rows = await db.query<{ n: number; note: string }>("SELECT count(*)::int AS n, max(payload->'entry'->>'note') AS note FROM today_ack_log_v1");
    assert.equal(rows.rows[0].n, 1); assert.equal(rows.rows[0].note, "減らした");
    // 取り込み（local-created）は local-import
    const imported = input({ origin: "local-created", briefVersion: 0 });
    res = await request(A, { action: "create", input: imported, submission: "direct" });
    assert.equal((await res.json()).record.receipt.origin, "local-import");
    // 所有者分離: B からは見えない・B の同じ id は別の行
    assert.equal((await (await request(B)).json()).records.length, 0);
    assert.equal((await request(B, direct)).status, 200);
    const listA = (await (await request(A)).json()).records;
    assert.equal(listA.length, 2); assert.equal(listA[0].input.id, a.id); // 受付の古い順
    assert.equal((await (await request(B)).json()).records.length, 1);
    // 所有者スコープの食い違いは書かない
    assert.equal((await request(B, { ...direct, input: input() }, A)).status, 409);
    // 検証エラー 400 / 413
    assert.equal((await request(A, { ...direct, input: { ...input(), id: "x" } })).status, 400);
    assert.equal((await request(A, { ...direct, extra: true })).status, 400);
    assert.equal((await request(A, "x".repeat(200_001))).status, 413);
    // 未設定は 503、アダプタ例外も 503
    configured = false; assert.equal((await request(A)).status, 503); configured = true;
    const broken = createTodayLogHandlers(createTodayLogRepository({ query: async () => { throw new Error("transport unavailable"); } }), () => true);
    assert.equal((await broken.GET(new Request("http://localhost/api/ledger/today-log", { headers: { cookie: `ledger_owner=${A}` } }))).status, 503);
    // 端末の時計が進んでいる直送も受け付け、前向きには数えない（未来の時刻で同期を止めない）
    const futureId = crypto.randomUUID(), futureAt = "2026-11-24T05:00:00.000Z";
    const future = input({ id: futureId, clientAckAt: futureAt, entry: { id: futureId, ackAt: futureAt, decisionDate: "2026-11-24", verdict: "no-change", changes: [], action: "none" } });
    res = await request(A, { action: "create", input: future, submission: "direct" }); assert.equal(res.status, 200);
    assert.equal((await res.json()).record.receipt.origin, "local-import");
    // NUL は Postgres に渡す前に 400
    const nul = input(); nul.entry = { ...nul.entry, note: "a\u0000b" };
    assert.equal((await request(A, { action: "create", input: nul, submission: "direct" })).status, 400);
    const total = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM today_ack_log_v1");
    assert.equal(total.rows[0].n, 4);
    const version = await db.query<{ server_version: string }>("SHOW server_version");
    console.log(JSON.stringify({ productSql: true, serverVersion: version.rows[0].server_version, hostedTransport: "unverified" }));
  } finally { await db.close(); }
});

test("アダプタ例外で 503（PGlite 不要）、初回の CREATE TABLE 失敗は次の呼び出しでやり直す", async () => {
  let calls = 0, fail = true;
  const adapter: TodayLogSql = { query: async <T,>() => { calls++; if (fail) throw new Error("down"); return { rows: [] as T[] }; } };
  const handlers = createTodayLogHandlers(createTodayLogRepository(adapter, () => T), () => true);
  const get = () => handlers.GET(new Request("http://localhost/api/ledger/today-log", { headers: { cookie: `ledger_owner=${A}` } }));
  assert.equal((await get()).status, 503);
  fail = false;
  const res = await get(); assert.equal(res.status, 200); assert.deepEqual((await res.json()).records, []);
  assert.ok(calls >= 3);
  // 未設定なら DB に触れずに 503
  const before = calls;
  const unconfigured = createTodayLogHandlers(createTodayLogRepository(adapter, () => T), () => false);
  assert.equal((await unconfigured.GET(new Request("http://localhost/api/ledger/today-log", { headers: { cookie: `ledger_owner=${A}` } }))).status, 503);
  assert.equal(calls, before);
});
