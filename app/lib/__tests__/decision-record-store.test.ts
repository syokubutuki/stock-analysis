import test from "node:test";
import assert from "node:assert/strict";
import { createDecisionHandlers } from "../decision-record-api";
import { DecisionConflictError, DecisionNotFoundError, type DecisionRecordRepository } from "../decision-record-db";
import { createDecisionRecordStore, DecisionOwnerChangedError } from "../decision-record-store";
import { canonicalDecisionJson, decisionOwnerScope, decisionReceipt, type DecisionRecord, type DecisionRecordInput, type DecisionAmendmentInput } from "../decision-records";
import { recordFixture, freezeTime } from "./helpers/decision-record";
const A = "00000000-0000-4000-8000-000000000001", B = "00000000-0000-4000-8000-000000000002";
class Storage { values = new Map<string, string>(); quota = Infinity; getItem(k: string) { return this.values.get(k) ?? null; } setItem(k: string, v: string) { if (k.startsWith("decision-records:bucket") && v.length > this.quota) throw new Error("quota"); this.values.set(k, v); } }
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; }
function setup() {
  const storage = new Storage(), rows = new Map<string, DecisionRecord>();
  let owner = A, configured = true, offline = false, lost = false, beforePost: (() => void) | null = null, pause: { entered: ReturnType<typeof deferred<void>>; release: ReturnType<typeof deferred<void>> } | null = null, posts = 0;
  const repository: DecisionRecordRepository = {
    async list(o) { return [...rows].filter(([key]) => key.startsWith(o)).map(([, value]) => structuredClone(value)); },
    async get(o, id) { const r = rows.get(o + id); if (!r) throw new DecisionNotFoundError(); return structuredClone(r); },
    async create(o, input, submission) { const key = o + input.id, old = rows.get(key); if (old) { if (canonicalDecisionJson(old.input) !== canonicalDecisionJson(input)) throw new DecisionConflictError(); return structuredClone(old); } const r: DecisionRecord = { input: structuredClone(input), receipt: decisionReceipt(input, submission, freezeTime), amendments: [] }; rows.set(key, r); return structuredClone(r); },
    async append(o, input) { const r = rows.get(o + input.recordId); if (!r) throw new DecisionNotFoundError(); const old = r.amendments.find((a) => a.id === input.id); if (!old) r.amendments.push({ ...input, serverAppendedAt: freezeTime.toISOString() }); return structuredClone(r); },
  };
  const handlers = createDecisionHandlers(repository, () => configured, () => freezeTime);
  const transport: typeof fetch = async (url, init) => {
    if (offline) throw new TypeError("offline");
    if (String(url) === "/api/ledger/owner") { if (init?.method === "POST") owner = JSON.parse(String(init.body)).ownerId; return Response.json({ ownerId: owner, configured }); }
    if (init?.method === "POST") { posts++; beforePost?.(); beforePost = null; }
    const req = new Request("http://localhost:3215/api/ledger/decisions", { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers)), cookie: `ledger_owner=${owner}` } });
    const response = init?.method === "POST" ? await handlers.POST(req) : await handlers.GET(req);
    if (init?.method === "POST" && pause) { const p = pause; pause = null; p.entered.resolve(); await p.release.promise; }
    if (init?.method === "POST" && lost) { lost = false; throw new TypeError("response lost after commit"); }
    return response;
  };
  return { storage, rows, repository, handlers, transport, store: createDecisionRecordStore({ fetch: transport, storage }), configure: (v: boolean) => { configured = v; }, offline: (v: boolean) => { offline = v; }, lose: () => { lost = true; }, switchBeforePost: () => { beforePost = () => { owner = B; }; }, pauseNextPost: () => { const p = { entered: deferred<void>(), release: deferred<void>() }; pause = p; return p; }, posts: () => posts };
}
const amendment = (input: DecisionRecordInput): DecisionAmendmentInput => ({ id: crypto.randomUUID(), recordId: input.id, clientCreatedAt: freezeTime.toISOString(), note: "理由を再評価", nextFact: "次の終値", inspection: null });
test("実API: strict submission enum・owner body・新cookie・owner scope mismatchを保存前に拒否", async () => {
  const s = setup(), { input } = recordFixture();
  async function post(body: unknown, cookie = A, scope = A) { return s.handlers.POST(new Request("http://localhost:3215/api/ledger/decisions", { method: "POST", headers: { cookie: cookie ? `ledger_owner=${cookie}` : "", "x-decision-owner-scope": await decisionOwnerScope(scope) }, body: JSON.stringify(body) })); }
  assert.equal((await post({ action: "create", input, submission: ["recovery"] })).status, 400);
  assert.equal((await post({ action: "create", input, submission: "direct", ownerId: B })).status, 400);
  assert.equal((await post({ action: "create", input, submission: "direct" }, "")).status, 409);
  assert.equal((await post({ action: "create", input, submission: "direct" }, B, A)).status, 409);
  assert.equal(s.rows.size, 0);
});
test("commit後応答喪失は同じID/本文で元server日時と出自へ収束", async () => {
  const s = setup(), { input } = recordFixture(); await s.store.load(); s.lose();
  const local = await s.store.create(input); assert.equal(local.pending, 1); assert.equal(local.records[0].receipt, null);
  const server = await s.store.load(); assert.equal(server.pending, 0); assert.equal(server.records.length, 1); assert.equal(server.records[0].receipt!.origin, "server-online"); assert.equal(server.records[0].receipt!.serverFrozenAt, freezeTime.toISOString()); assert.equal(s.rows.size, 1);
});
test("最初からDB503とoffline作成は同期後もlocal-import", async () => {
  for (const mode of ["db", "offline"]) { const s = setup(); await s.store.load(); const { input } = recordFixture(); if (mode === "db") s.configure(false); else s.offline(true);
    const local = await s.store.create(input); assert.equal(local.pending, 1); assert.equal(local.source, "local"); s.configure(true); s.offline(false);
    const synced = await s.store.load(); assert.equal(synced.pending, 0); assert.equal(synced.records[0].receipt!.origin, "local-import"); assert.equal(synced.records[0].receipt!.timing.status, "excluded");
  }
});
test("ownerScope A取得直後にcookie Bへ切替→POST前提条件がB書込を拒否", async () => {
  const s = setup(); await s.store.load(); const { input } = recordFixture(); s.switchBeforePost();
  await assert.rejects(s.store.create(input), DecisionOwnerChangedError); assert.equal(s.rows.size, 0);
  const b = await s.store.load(); assert.equal(b.ownerId, B); assert.equal(b.records.length, 0); assert.equal(b.pending, 0);
});
test("A応答保留→B復元→古いA応答はB表示/退避/同期へ入らない", async () => {
  const s = setup(); await s.store.load(); const p = s.pauseNextPost(); const creating = s.store.create(recordFixture().input); const rejection = assert.rejects(creating, DecisionOwnerChangedError); await p.entered.promise;
  const restored = await s.store.restoreOwner(B); assert.equal(restored.records.length, 0); p.release.resolve(); await rejection;
  const b = await s.store.load(); assert.equal(b.records.length, 0); assert.equal(b.pending, 0); assert.equal((await s.repository.list(A)).length, 1); assert.equal((await s.repository.list(B)).length, 0);
});
test("同ownerの保留保存と別保存・追記が最新bucketを消さない", async () => {
  const s = setup(); await s.store.load(); const first = recordFixture().input; const p = s.pauseNextPost(); const a = s.store.create(first); await p.entered.promise;
  const second = recordFixture().input; await s.store.create(second); await s.store.append(amendment(second)); p.release.resolve(); await a;
  const final = await s.store.load(); assert.equal(final.records.length, 2); assert.equal(final.records.find((r) => r.input.id === second.id)!.amendments.length, 1); assert.equal(final.pending, 0);
});
test("owner別端末退避と未割当退避は別ownerへ自動送信しない", async () => {
  const s = setup(); await s.store.load(); s.configure(false); await s.store.create(recordFixture().input); await s.store.restoreOwner(B); s.configure(true);
  const b = await s.store.load(); assert.equal(b.records.length, 0); assert.equal(s.rows.size, 0); await s.store.restoreOwner(A); assert.equal((await s.store.load()).records.length, 1);
  const other = setup(); other.offline(true); await other.store.create(recordFixture().input); other.offline(false); assert.equal((await other.store.load()).records.length, 0); assert.equal(other.rows.size, 0);
});
test("容量不足は保存完了にせず、元bucketを保存しPOSTを送らない", async () => {
  const s = setup(); await s.store.load(); const old = new Map(s.storage.values), posts = s.posts(); s.storage.quota = 50;
  await assert.rejects(s.store.create(recordFixture().input), /保存容量/); assert.equal(s.posts(), posts); assert.deepEqual(s.storage.values, old);
});
test("破損端末退避・不正server応答を自動同期・上書きしない", async () => {
  const s = setup(); await s.store.load(); const key = `decision-records:bucket:v1:${A}`; s.storage.values.set(key, "{broken"); await assert.rejects(s.store.load(), /形式が不正/); assert.equal(s.storage.getItem(key), "{broken");
  const other = setup(); await other.store.load(); const store = createDecisionRecordStore({ storage: other.storage, fetch: async (url, init) => String(url) === "/api/ledger/owner" ? other.transport(url, init) : Response.json({ ownerId: A, records: [{}] }) });
  const result = await store.load(); assert.match(result.reason!, /応答の形式/); assert.equal(result.records.length, 0);
});
test("compact凍結20件は5MB以下・queueは本文を重複保存しない", async () => {
  const s = setup(); await s.store.load(); s.configure(false);
  for (let i = 0; i < 20; i++) await s.store.create(recordFixture(1).input);
  const raw = s.storage.getItem(`decision-records:bucket:v1:${A}`)!; assert.ok(raw.length < 1_000_000); assert.equal(JSON.parse(raw).creates.every((id: unknown) => typeof id === "string"), true);
});

test("不正cookieと重複読取IDをエラー応答にし、保存しない", async () => {
  const s = setup(); const badCookie = await s.handlers.GET(new Request("http://localhost:3215/api/ledger/decisions", { headers: { cookie: "ledger_owner=%ZZ" } })); assert.equal(badCookie.status, 400);
  const duplicate = await s.handlers.GET(new Request(`http://localhost:3215/api/ledger/decisions?id=${crypto.randomUUID()}&id=${crypto.randomUUID()}`, { headers: { cookie: `ledger_owner=${A}` } })); assert.equal(duplicate.status, 400); assert.equal(s.rows.size, 0);
});
