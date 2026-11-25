import test from "node:test";
import assert from "node:assert/strict";
import { createTodayLogHandlers } from "../today-log-api";
import { TodayLogConflictError, type TodayLogRepository } from "../today-log-db";
import { createTodayLogStore, isTodayAckWrittenError, TodayLogOwnerChangedError, TodayLogStoreConflictError, TODAY_ACK_BUCKET_PREFIX, TODAY_ACK_LEGACY_IMPORTED_KEY, TODAY_ACK_RECOVER_DELAY_MS } from "../today-log-store";
import { canonicalTodayAckJson, todayAckReceipt, TODAY_OWNER_SCOPE_HEADER } from "../today-ack";
import { decisionOwnerScope } from "../decision-records";
import { isTodayLogEntry, TODAY_LOG_KEY } from "../today-baseline";
import type { TodayAckInput, TodayAckRecord, TodayLogEntry } from "../today-types";

const A = "00000000-0000-4000-8000-000000000001", B = "00000000-0000-4000-8000-000000000002";
/** サーバー時刻。端末の確認はその2分前（server-online の幅 10 分の内）。 */
const T = new Date("2026-11-24T00:00:00.000Z");
const ACK_AT = "2026-11-23T23:58:00.000Z";
class Storage {
  values = new Map<string, string>(); failBucket = false; failFlag = false;
  getItem(k: string) { return this.values.get(k) ?? null; }
  setItem(k: string, v: string) {
    if (this.failBucket && k.startsWith(TODAY_ACK_BUCKET_PREFIX)) throw new Error("quota");
    if (this.failFlag && k === TODAY_ACK_LEGACY_IMPORTED_KEY) throw new Error("quota");
    this.values.set(k, v);
  }
}
const entry = (over: Partial<TodayLogEntry> = {}): TodayLogEntry => ({ id: crypto.randomUUID(), ackAt: ACK_AT, decisionDate: "2026-11-24", verdict: "no-change", changes: [], action: "none", ...over });
const opts = { briefVersion: 2, provisional: false };
function deferred() { let resolve!: () => void; const promise = new Promise<void>((r) => { resolve = r; }); return { promise, resolve }; }
const bucketOf = (storage: Storage, owner: string) => JSON.parse(storage.getItem(TODAY_ACK_BUCKET_PREFIX + owner) ?? '{"records":[],"creates":[]}');

/** 偽 repository（today-log-db と同じ不変性）＋実ハンドラ＋偽 fetch。storage を渡せば同じ端末の別タブを作れる。 */
function setup() {
  const rows = new Map<string, TodayAckRecord>();
  let owner = A, configured = true, offline = false, lost = false, posts = 0, clock = T.getTime();
  let pause: { entered: ReturnType<typeof deferred>; release: ReturnType<typeof deferred> } | null = null, beforePost: (() => void) | null = null;
  const repository: TodayLogRepository = {
    async list(o) { return [...rows].filter(([key]) => key.startsWith(o)).map(([, value]) => structuredClone(value)); },
    async create(o, input, submission) {
      const key = o + input.id, old = rows.get(key);
      if (old) { if (canonicalTodayAckJson(old.input) !== canonicalTodayAckJson(input)) throw new TodayLogConflictError("同じIDで異なる確認の内容は保存できません。"); return structuredClone(old); }
      const r: TodayAckRecord = { input: structuredClone(input), receipt: todayAckReceipt(input, submission, T) }; rows.set(key, r); return structuredClone(r);
    },
  };
  const handlers = createTodayLogHandlers(repository, () => configured);
  const transport: typeof fetch = async (url, init) => {
    if (offline) throw new TypeError("offline");
    if (String(url) === "/api/ledger/owner") return Response.json({ ownerId: owner, configured });
    if (init?.method === "POST") {
      posts++; beforePost?.(); beforePost = null;
      if (pause) { const p = pause; pause = null; p.entered.resolve(); await p.release.promise; }
    }
    const req = new Request("http://localhost/api/ledger/today-log", { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers)), cookie: `ledger_owner=${owner}` } });
    const response = init?.method === "POST" ? await handlers.POST(req) : await handlers.GET(req);
    if (init?.method === "POST" && lost) { lost = false; throw new TypeError("response lost after commit"); }
    return response;
  };
  const device = (storage = new Storage()) => ({ storage, store: createTodayLogStore({ fetch: transport, storage, now: () => new Date(clock) }) });
  return {
    rows, handlers, device,
    configure: (v: boolean) => { configured = v; }, offline: (v: boolean) => { offline = v; }, lose: () => { lost = true; },
    setOwner: (o: string) => { owner = o; }, posts: () => posts,
    /** 端末の時計を進める（作成から60秒以内の未送信は再送しないため）。 */
    advance: (ms = TODAY_ACK_RECOVER_DELAY_MS + 1000) => { clock += ms; },
    pauseNextPost: () => { const p = { entered: deferred(), release: deferred() }; pause = p; return p; },
    switchBeforePost: (o: string) => { beforePost = () => { owner = o; }; },
  };
}

test("オンラインで作った確認は server-online。別の端末（同じ所有者）でも同じ履歴が出る", async () => {
  const s = setup(), d1 = s.device();
  await d1.store.load();
  const e = entry({ verdict: "review", action: "changed", note: "縮小した" });
  const st = await d1.store.create(e, opts);
  assert.equal(st.source, "server"); assert.equal(st.pending, 0); assert.equal(st.rejected, 0);
  assert.equal(st.records.length, 1); assert.equal(st.records[0].receipt!.origin, "server-online");
  assert.equal(st.records[0].receipt!.serverAckedAt, T.toISOString()); assert.equal(st.records[0].receipt!.serverDate, "2026-11-24");
  assert.equal(st.records[0].input.origin, "online"); assert.equal(st.records[0].input.id, e.id);
  const d2 = s.device(); const other = await d2.store.load();
  assert.equal(other.source, "server"); assert.equal(other.records.length, 1);
  assert.equal(canonicalTodayAckJson(other.records[0]), canonicalTodayAckJson(st.records[0]));
});

test("503 なら端末に残り（未送信）、復帰後の load() で再送して local-import になる。オフライン作成も同じ", async () => {
  for (const mode of ["db", "offline"] as const) {
    const s = setup(), d = s.device(); await d.store.load();
    d.storage.setItem("decision-records:active-owner:v1", A); // 判断記録の store が書いた最後の所有者（読むだけ）
    if (mode === "db") s.configure(false); else s.offline(true);
    const local = await d.store.create(entry(), opts);
    assert.equal(local.source, "local"); assert.equal(local.pending, 1); assert.equal(local.records.length, 1); assert.equal(local.records[0].receipt, null);
    assert.ok(local.reason);
    assert.equal(local.records[0].input.origin, mode === "db" ? "online" : "local-created");
    // 503 のままの load でも端末の件数は出る（0 にならない）
    s.advance();
    const still = await d.store.load(); assert.equal(still.records.length, 1); assert.equal(still.pending, 1); assert.equal(still.source, "local");
    s.configure(true); s.offline(false);
    const synced = await d.store.load();
    assert.equal(synced.source, "server"); assert.equal(synced.pending, 0); assert.equal(synced.records[0].receipt!.origin, "local-import");
    assert.equal(s.rows.size, 1);
  }
});

test("commit 後に応答を失っても、二重にならず最初の受付（server-online）に収束する", async () => {
  const s = setup(), d = s.device(); await d.store.load(); s.lose();
  const local = await d.store.create(entry(), opts);
  assert.equal(local.pending, 1); assert.equal(local.records[0].receipt, null);
  // 60秒以内の load は再送せず、GET でサーバーの受付を拾う
  const synced = await d.store.load();
  assert.equal(synced.pending, 0); assert.equal(synced.records.length, 1); assert.equal(s.rows.size, 1);
  assert.equal(synced.records[0].receipt!.origin, "server-online");
  // 60秒後に再送しても（recovery）元の受付が返る
  const s2 = setup(), d2 = s2.device(); await d2.store.load(); s2.lose();
  await d2.store.create(entry(), opts); s2.advance();
  const recovered = await d2.store.load();
  assert.equal(recovered.records[0].receipt!.origin, "server-online"); assert.equal(s2.rows.size, 1);
  // 同じ確認をもう一度 create しても行は増えない
  const again = await d.store.create(synced.records[0].input.entry, opts);
  assert.equal(again.records.length, 1); assert.equal(s.rows.size, 1);
});

test("同じ id で内容が食い違えば上書きせずエラー（端末）・送れない印（サーバー 409）", async () => {
  const s = setup(), d = s.device(); await d.store.load();
  const e = entry(); await d.store.create(e, opts);
  const before = d.storage.getItem(TODAY_ACK_BUCKET_PREFIX + A);
  await assert.rejects(d.store.create({ ...e, note: "書き換え" }, opts), TodayLogStoreConflictError);
  assert.equal(d.storage.getItem(TODAY_ACK_BUCKET_PREFIX + A), before);
  // 別の端末から同じ id で違う内容を送ると 409 → 端末に残り、送れない印が付く。サーバーの行は元のまま
  const d2 = s.device();
  const conflict = await d2.store.create({ ...e, note: "別端末の内容" }, opts);
  assert.equal(conflict.source, "local"); assert.match(conflict.reason ?? "", /異なる/);
  assert.equal(conflict.pending, 0); assert.equal(conflict.rejected, 1); assert.match(conflict.rejectedReasons[0], /409/);
  assert.equal(conflict.records.length, 1);
  assert.equal(s.rows.get(A + e.id)!.input.entry.note, undefined);
});

test("M2: 送れない確認・時計の進んだ確認があっても、他の未送信は送られ、他端末の履歴も出る", async () => {
  const s = setup(), d1 = s.device(); await d1.store.load();
  const x = entry(), z = entry({ note: "他端末の確認" });
  await d1.store.create(x, opts); await d1.store.create(z, opts);
  // 端末2: x と同じ id で違う内容の未送信（409 になる）と、正しい未送信 y を持つ
  const d2 = s.device(); await d2.store.load();
  const y = entry({ note: "端末2の確認" });
  const mk = (e: TodayLogEntry): TodayAckRecord => ({ input: { id: e.id!, clientAckAt: e.ackAt, briefVersion: 2, provisional: false, entry: e, origin: "online" }, receipt: null });
  const badX = mk({ ...x, note: "食い違い" });
  d2.storage.setItem(TODAY_ACK_BUCKET_PREFIX + A, JSON.stringify({ records: [badX, mk(y)], creates: [x.id, y.id] }));
  const st = await d2.store.load();
  assert.equal(st.rejected, 1); assert.equal(st.pending, 0);
  assert.equal(st.records.find((r) => r.input.id === y.id)!.receipt!.origin, "local-import");
  assert.ok(st.records.some((r) => r.input.id === z.id && r.receipt?.origin === "server-online")); // GET まで進んだ
  assert.equal(st.records.find((r) => r.input.id === x.id)!.input.entry.note, "食い違い"); // 端末の内容は上書きしない
  // 送れない確認は毎回の load で送り直さない
  const posts = s.posts(); await d2.store.load(); assert.equal(s.posts(), posts);
  // 端末の時計が20分進んでいても、サーバーは受け付ける（ただし前向きには数えない）
  const d3 = s.device(); await d3.store.load();
  const ahead = await d3.store.create(entry({ ackAt: "2026-11-24T00:20:00.000Z" }), opts);
  assert.equal(ahead.source, "server"); assert.equal(ahead.records.at(-1)!.receipt!.origin, "local-import");
});

test("10分の境界: direct・online・|サーバー時刻−clientAckAt|≤10分 のときだけ server-online", () => {
  const at = (iso: string, over: Partial<TodayAckInput> = {}): TodayAckInput => ({ id: crypto.randomUUID(), clientAckAt: iso, briefVersion: 2, provisional: false, entry: entry({ ackAt: iso }), origin: "online", ...over });
  assert.equal(todayAckReceipt(at("2026-11-23T23:50:00.000Z"), "direct", T).origin, "server-online");
  assert.equal(todayAckReceipt(at("2026-11-24T00:10:00.000Z"), "direct", T).origin, "server-online");
  assert.equal(todayAckReceipt(at("2026-11-23T23:49:59.999Z"), "direct", T).origin, "local-import");
  assert.equal(todayAckReceipt(at("2026-11-24T00:10:00.001Z"), "direct", T).origin, "local-import");
  assert.equal(todayAckReceipt(at(ACK_AT), "recovery", T).origin, "local-import");
  assert.equal(todayAckReceipt(at(ACK_AT, { origin: "local-created" }), "direct", T).origin, "local-import");
});

test("M4: 直送の応答待ちの id を、同じ store の load も別タブの load も再送しない", async () => {
  const s = setup(), d = s.device(); await d.store.load();
  const p = s.pauseNextPost();
  const creating = d.store.create(entry(), opts);
  await p.entered.promise;
  const same = await d.store.load(); assert.equal(same.pending, 1);
  const tab2 = s.device(d.storage); const other = await tab2.store.load(); assert.equal(other.pending, 1);
  assert.equal(s.posts(), 1);
  p.release.resolve();
  const done = await creating;
  assert.equal(done.records[0].receipt!.origin, "server-online"); assert.equal(done.pending, 0); assert.equal(s.rows.size, 1);
});

test("旧い端末だけの履歴は1回だけ取り込み、2人目の所有者に複製しない。旧キーは書き換えない", async () => {
  const s = setup(), d = s.device();
  const legacy = [
    { ackAt: "2026-10-01T00:00:00.000Z", decisionDate: "2026-10-01", verdict: "no-change", changes: [], action: "none" },
    { ackAt: "2026-10-02T00:00:00Z", decisionDate: "2026-10-02", verdict: "review", changes: [{ kind: "vol-stage", from: "normal", to: "high" }], action: "changed", note: "減らした" },
  ];
  const raw = JSON.stringify(legacy); d.storage.setItem(TODAY_LOG_KEY, raw);
  const first = await d.store.load();
  assert.equal(first.records.length, 2); assert.equal(first.pending, 0);
  assert.ok(first.records.every((r) => r.input.origin === "local-created" && r.receipt!.origin === "local-import" && r.input.briefVersion === 0));
  assert.equal(first.records[1].input.clientAckAt, "2026-10-02T00:00:00.000Z"); // 元の ackAt（ミリ秒・Z に揃える）
  assert.equal(first.records[1].input.entry.ackAt, "2026-10-02T00:00:00Z"); // エントリ自体は書き換えない
  assert.ok(d.storage.getItem(TODAY_ACK_LEGACY_IMPORTED_KEY));
  assert.equal(d.storage.getItem(TODAY_LOG_KEY), raw);
  const second = await d.store.load(); assert.equal(second.records.length, 2); assert.equal(s.rows.size, 2);
  s.setOwner(B);
  const b = await d.store.load(); assert.equal(b.ownerId, B); assert.equal(b.records.length, 0); assert.equal(s.rows.size, 2);
  assert.equal(bucketOf(d.storage, B).records.length, 0);
});

test("M3: bucket の書き込みに失敗したら取り込み済みの印を付けない。印だけ失敗しても二重に取り込まない", async () => {
  const s = setup(), d = s.device();
  d.storage.setItem(TODAY_LOG_KEY, JSON.stringify([
    { ackAt: "2026-10-01T00:00:00.000Z", decisionDate: "2026-10-01", verdict: "no-change", changes: [], action: "none" },
    { ackAt: "2026-10-01T00:00:00.000Z", decisionDate: "2026-10-01", verdict: "no-change", changes: [], action: "none" }, // 同じ内容が2回
  ]));
  d.storage.failBucket = true;
  await assert.rejects(d.store.load(), /保存容量/);
  assert.equal(d.storage.getItem(TODAY_ACK_LEGACY_IMPORTED_KEY), null);
  d.storage.failBucket = false; d.storage.failFlag = true;
  const st = await d.store.load();
  assert.equal(st.records.length, 2); assert.match(st.reason ?? "", /印を保存できません/);
  assert.equal(d.storage.getItem(TODAY_ACK_LEGACY_IMPORTED_KEY), null);
  d.storage.failFlag = false;
  const again = await d.store.load();
  assert.equal(again.records.length, 2); assert.equal(s.rows.size, 2);
  assert.ok(d.storage.getItem(TODAY_ACK_LEGACY_IMPORTED_KEY));
});

test("T4 以降の id 付きエントリは、取り込みで二重にならない", async () => {
  const s = setup(), d = s.device();
  const st0 = await d.store.load(); assert.equal(st0.records.length, 0); // 旧キーが無い端末も印を付ける
  assert.ok(d.storage.getItem(TODAY_ACK_LEGACY_IMPORTED_KEY));
  // まだ取り込んでいない端末で、先に新しい確認が bucket に入り、同じ id のエントリが旧キーにもある（appendLog は続けている）
  const e = entry();
  const fresh = s.device();
  fresh.storage.setItem(TODAY_LOG_KEY, JSON.stringify([e]));
  await fresh.store.create(e, opts);
  const loaded = await fresh.store.load();
  assert.equal(loaded.records.length, 1); assert.equal(loaded.records[0].receipt!.origin, "server-online"); assert.equal(s.rows.size, 1);
});

test("壊れた旧キーは取り込まず、理由を出す（印を付けず、旧キーも変えない）", async () => {
  const s = setup(), d = s.device();
  d.storage.setItem(TODAY_LOG_KEY, "{broken");
  const st = await d.store.load();
  assert.equal(st.records.length, 0); assert.match(st.reason ?? "", /旧い確認の履歴/);
  assert.equal(d.storage.getItem(TODAY_ACK_LEGACY_IMPORTED_KEY), null);
  assert.equal(d.storage.getItem(TODAY_LOG_KEY), "{broken");
  assert.equal(s.rows.size, 0);
});

test("所有者が切り替わったら他人の bucket を読まず、送らない。判断記録のキーは書かない", async () => {
  const s = setup(), d = s.device(); await d.store.load();
  s.configure(false); await d.store.create(entry(), opts); s.configure(true); // A の未送信1件
  s.advance();
  s.setOwner(B);
  const b = await d.store.load();
  assert.equal(b.ownerId, B); assert.equal(b.records.length, 0); assert.equal(b.pending, 0);
  assert.equal(s.rows.size, 0); // A の未送信を B として送らない
  assert.equal(d.storage.getItem("decision-records:active-owner:v1"), null);
  assert.equal(d.storage.getItem("decision-records:owner-epoch:v1"), null);
  s.setOwner(A);
  const a = await d.store.load(); assert.equal(a.records.length, 1); assert.equal(a.records[0].receipt!.origin, "local-import");
  assert.equal(s.rows.size, 1);
});

test("L3: 端末に書いた後の失敗は isTodayAckWrittenError が真（件数に入る）、書く前の失敗は偽", async () => {
  const s = setup(), d = s.device(); await d.store.load();
  s.switchBeforePost(B);
  const e = entry();
  const err = await d.store.create(e, opts).then(() => null, (x: unknown) => x);
  assert.ok(err instanceof TodayLogOwnerChangedError); assert.equal(isTodayAckWrittenError(err), true);
  assert.ok(bucketOf(d.storage, A).records.some((r: TodayAckRecord) => r.input.id === e.id));
  assert.equal(s.rows.size, 0);
  s.setOwner(A);
  const before = await d.store.create(e, opts).then(() => null, (x: unknown) => x); // 同じ id・同じ内容 → 作り直しとして通る
  assert.equal(before, null);
  const bad = await d.store.create({ ...e, note: "違う内容" }, opts).then(() => null, (x: unknown) => x);
  assert.ok(bad instanceof TodayLogStoreConflictError); assert.equal(isTodayAckWrittenError(bad), false);
});

test("L1: NUL・対になっていないサロゲートはサーバーが 400、端末は create の前に取り除く", async () => {
  const s = setup(), d = s.device(); await d.store.load();
  const st = await d.store.create(entry({ note: "a\u0000b\uD800c" }), opts);
  assert.equal(st.records[0].input.entry.note, "abc"); assert.equal(st.records[0].receipt!.origin, "server-online");
  for (const note of ["x\u0000y", "x\uDC00y", "x\uD800"]) {
    const e = entry({ note });
    const res = await s.handlers.POST(new Request("http://localhost/api/ledger/today-log", { method: "POST", headers: { cookie: `ledger_owner=${A}`, [TODAY_OWNER_SCOPE_HEADER]: await decisionOwnerScope(A) }, body: JSON.stringify({ action: "create", input: { id: e.id, clientAckAt: e.ackAt, briefVersion: 2, provisional: false, entry: e, origin: "online" }, submission: "direct" }) }));
    assert.equal(res.status, 400);
  }
  assert.equal(s.rows.size, 1);
});

test("所有者を一度も確かめられない端末（unassigned）の履歴は後から自動送信しない", async () => {
  const s = setup(), d = s.device(); s.offline(true);
  const st = await d.store.create(entry(), opts);
  assert.equal(st.ownerId, null); assert.equal(st.pending, 1);
  s.offline(false); s.advance();
  const a = await d.store.load(); assert.equal(a.records.length, 0); assert.equal(s.rows.size, 0);
});

test("壊れた bucket は自動同期・上書きしない", async () => {
  const s = setup(), d = s.device(); await d.store.load();
  const key = TODAY_ACK_BUCKET_PREFIX + A; d.storage.setItem(key, "{broken");
  await assert.rejects(d.store.load(), /形式が不正/); assert.equal(d.storage.getItem(key), "{broken");
  await assert.rejects(d.store.create(entry(), opts), /形式が不正/); assert.equal(d.storage.getItem(key), "{broken");
  assert.equal(s.rows.size, 0);
});

test("実API: キー集合の完全一致・所有者スコープ・新しい cookie・入力の検証・413", async () => {
  const s = setup();
  const input = (over: Partial<TodayAckInput> = {}, ackAt = ACK_AT): TodayAckInput => { const e = entry({ ackAt }); return { id: e.id!, clientAckAt: e.ackAt, briefVersion: 2, provisional: false, entry: e, origin: "online", ...over }; };
  async function post(body: unknown, cookie: string | null = A, scope = A) {
    return s.handlers.POST(new Request("http://localhost/api/ledger/today-log", { method: "POST", headers: { ...(cookie ? { cookie: `ledger_owner=${cookie}` } : {}), [TODAY_OWNER_SCOPE_HEADER]: await decisionOwnerScope(scope) }, body: typeof body === "string" ? body : JSON.stringify(body) }));
  }
  const origin = async (res: Response) => { assert.equal(res.status, 200); return (await res.json()).record.receipt.origin; };
  const ok = await post({ action: "create", input: input(), submission: "direct" });
  assert.equal(ok.headers.get("cache-control"), "no-store"); assert.equal(await origin(ok), "server-online");
  assert.equal((await post({ action: "create", input: input(), submission: "direct", ownerId: B })).status, 400);
  assert.equal((await post({ action: "create", input: input(), submission: ["direct"] })).status, 400);
  assert.equal((await post({ action: "update", input: input(), submission: "direct" })).status, 400);
  assert.equal((await post({ action: "create", input: { ...input(), extra: 1 }, submission: "direct" })).status, 400);
  assert.equal((await post({ action: "create", input: input({ id: "not-a-uuid" }), submission: "direct" })).status, 400);
  // 未来の clientAckAt も受け付ける（前向きには数えない）。2100年以降・2000年より前・ミリ秒なしは 400
  assert.equal(await origin(await post({ action: "create", input: input({}, "2026-11-24T06:00:00.000Z"), submission: "direct" })), "local-import");
  assert.equal(await origin(await post({ action: "create", input: input({}, "2026-11-24T00:10:00.000Z"), submission: "direct" })), "server-online");
  assert.equal((await post({ action: "create", input: input({}, "2100-01-01T00:00:00.000Z"), submission: "direct" })).status, 400);
  assert.equal((await post({ action: "create", input: input({}, "1999-12-31T23:59:59.000Z"), submission: "direct" })).status, 400);
  assert.equal((await post({ action: "create", input: input({}, "2026-11-23T23:58:00Z"), submission: "direct" })).status, 400);
  // entry.ackAt と clientAckAt は同じ時刻を指す
  assert.equal((await post({ action: "create", input: input({ clientAckAt: "2026-11-23T23:57:00.000Z" }), submission: "direct" })).status, 400);
  const longNote = input(); longNote.entry = { ...longNote.entry, note: "あ".repeat(2001) };
  assert.equal((await post({ action: "create", input: longNote, submission: "direct" })).status, 400);
  const manyChanges = input(); manyChanges.entry = { ...manyChanges.entry, changes: Array.from({ length: 201 }, () => ({ kind: "vol-stage" as const, from: "normal" as const, to: "high" as const })) };
  assert.equal((await post({ action: "create", input: manyChanges, submission: "direct" })).status, 400);
  const otherId = input(); otherId.entry = { ...otherId.entry, id: crypto.randomUUID() };
  assert.equal((await post({ action: "create", input: otherId, submission: "direct" })).status, 400);
  assert.equal((await post("{broken")).status, 400);
  assert.equal((await post("x".repeat(200_001))).status, 413);
  assert.equal((await post({ action: "create", input: input(), submission: "direct" }, null)).status, 409); // 新しい cookie では書かない
  const fresh = await post({ action: "create", input: input(), submission: "direct" }, null);
  assert.match(fresh.headers.get("set-cookie") ?? "", /ledger_owner=/);
  assert.equal((await post({ action: "create", input: input(), submission: "direct" }, B, A)).status, 409);
  assert.equal(s.rows.size, 3);
  s.configure(false);
  assert.equal((await s.handlers.GET(new Request("http://localhost/api/ledger/today-log", { headers: { cookie: `ledger_owner=${A}` } }))).status, 503);
});

test("TodayLogEntry の id は任意だが、持つなら UUID", () => {
  assert.equal(isTodayLogEntry(entry({ id: undefined })), true);
  assert.equal(isTodayLogEntry(entry()), true);
  assert.equal(isTodayLogEntry({ ...entry(), id: "abc" }), false);
});
