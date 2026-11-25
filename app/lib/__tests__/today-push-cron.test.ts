// today-push-cron.ts（寄り前の通知の cron）の検証。偽の repository・sender・計算で、ネットワーク・DB に出ない。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkCronAuthorization, createTodayCronHandler, runTodayPushForOwner, tokyoClosedReason, type TodayCronDeps } from "../today-push-cron";
import { endpointHash } from "../today-push-db";
import { cronSecretFromEnv, pushConfigFromEnv } from "../today-push-validate";
import { createPushSender } from "../today-push-sender";
import { TODAY_BRIEF_VERSION, type TodayBrief, type TodayChange } from "../today-types";
import { fakeRepo, fakeSender, OWNER_A, OWNER_B, snapshot, sub } from "./helpers/today-push";

// 2026-11-25（水）07:50 JST = 2026-11-24T22:50Z。東証の立会日。
const NOW = new Date("2026-11-24T22:50:00.000Z");
const HOLD: TodayChange = { kind: "derisk-holding", ticker: "8306.T", from: true, to: false };

function brief(over: Partial<TodayBrief> = {}): TodayBrief {
  return {
    version: TODAY_BRIEF_VERSION, decisionDate: "2026-11-25", decisionDateDiffers: false, provisional: null, baselineRejected: null,
    usClosedAssumed: null, verdict: "review", undeterminedReasons: [], partial: [], changes: [HOLD], holdingsChanged: false,
    derisk: null, volStage: "normal", corrStage: null, risk: null, riskUnavailable: null, theses: [], snapshot: null, ...over,
  };
}

let clockMs = Date.parse("2026-11-20T00:00:00.000Z");
async function seeded(owners: string[] = [OWNER_A], holdings?: Parameters<typeof snapshot>[1][]) {
  clockMs = Date.parse("2026-11-20T00:00:00.000Z");
  const f = fakeRepo(() => new Date(clockMs));
  for (const [i, o] of owners.entries()) {
    clockMs += 1000;
    await f.repo.subscribe(o, sub(`${o}-1`), snapshot({}, holdings?.[i]));
    await f.repo.subscribe(o, sub(`${o}-2`), snapshot({}, holdings?.[i]));
  }
  return f;
}

const fakeInput = async () => ({}) as never;
const req = (auth = "Bearer S") => new Request("http://localhost/api/cron/today", { headers: auth ? { authorization: auth } : {} });
function handler(f: Awaited<ReturnType<typeof seeded>>, o: Partial<TodayCronDeps> = {}) {
  return createTodayCronHandler({
    secret: () => "S", repo: f.repo, sender: fakeSender().sender, unconfigured: () => null, now: () => NOW,
    makeBuildInput: () => fakeInput, compute: () => brief({ verdict: "no-change", changes: [] }), ...o,
  });
}

test("所有者1人: 送信成功で last_key が進み、同じ変化の翌朝は送らない", async () => {
  const f = await seeded();
  const s = fakeSender();
  let [row] = await f.repo.listQueue(10);
  const r = await runTodayPushForOwner(row, { repo: f.repo, sender: s.sender, buildInput: fakeInput, compute: () => brief(), now: NOW });
  assert.equal(r.sent, true);
  assert.equal(r.delivered, 2);
  assert.equal(s.sent.length, 2);
  [row] = await f.repo.listQueue(10);
  assert.ok(row.lastKey);
  const run = f.snaps.get(OWNER_A)!.lastRun!;
  assert.deepEqual({ verdict: run.verdict, sent: run.sent, kind: run.kind, decisionDate: run.decisionDate }, { verdict: "review", sent: true, kind: "review", decisionDate: "2026-11-25" });
  const tomorrow = new Date(NOW.getTime() + 86400_000);
  const again = await runTodayPushForOwner(row, { repo: f.repo, sender: s.sender, buildInput: fakeInput, compute: () => brief({ decisionDate: "2026-11-26" }), now: tomorrow });
  assert.equal(again.sent, false);
  assert.equal(s.sent.length, 2, "同じ変化は送らない");
});

test("M5: 同じ朝に重複して起動しても、送信権を取れた1本だけが送る", async () => {
  const f = await seeded();
  const s = fakeSender();
  const [row] = await f.repo.listQueue(10);
  const deps = { repo: f.repo, sender: s.sender, buildInput: fakeInput, compute: () => brief(), now: NOW };
  const [a, b] = await Promise.all([runTodayPushForOwner(row, deps), runTodayPushForOwner(row, deps)]);
  assert.deepEqual([a.sent || b.sent, a.duplicate || b.duplicate, a.sent && b.sent], [true, true, false]);
  assert.equal(s.sent.length, 2, "端末2台に1回ずつ");
  // 判断日が無い朝は東京の日付で取る
  const f2 = await seeded();
  const [row2] = await f2.repo.listQueue(10);
  const d2 = { ...deps, repo: f2.repo, compute: () => brief({ verdict: "undetermined", decisionDate: null, changes: [], undeterminedReasons: ["参照系列（^VIX・KRE）がありません"] }) };
  assert.equal((await runTodayPushForOwner(row2, d2)).sent, true);
  assert.equal((await runTodayPushForOwner(row2, d2)).duplicate, true);
  assert.equal(f2.snaps.get(OWNER_A)!.lastClaim, "jst:2026-11-25");
});

test("gone（404/410）の端末は消える。1台にも届かなければ last_key を進めない。5xx は消さない", async () => {
  const f = await seeded();
  const goneEp = sub(`${OWNER_A}-1`).endpoint;
  const s = fakeSender((e) => (e === goneEp ? { ok: false, gone: true, status: 410 } : { ok: false, gone: false, status: 500 }));
  const [row] = await f.repo.listQueue(10);
  const r = await runTodayPushForOwner(row, { repo: f.repo, sender: s.sender, buildInput: fakeInput, compute: () => brief(), now: NOW });
  assert.equal(r.sent, false);
  assert.equal(r.gone, 1);
  assert.equal(r.failed, 1);
  assert.ok(!f.subs.get(OWNER_A)!.has(endpointHash(goneEp)));
  assert.equal(f.subs.get(OWNER_A)!.size, 1, "5xx の端末は残る");
  assert.equal(f.snaps.get(OWNER_A)!.lastKey, null, "届かなかったので key を進めない");
});

test("(d) 400/403 は、その所有者の全端末が 4xx のときだけ消す。1台でも 2xx・5xx なら残す", async () => {
  // 全端末 400/403/404 → すべて消え、snapshot も消える
  let f = await seeded();
  const eps = [sub(`${OWNER_A}-1`).endpoint, sub(`${OWNER_A}-2`).endpoint];
  let s = fakeSender((e) => (e === eps[0] ? { ok: false, gone: false, status: 400 } : { ok: false, gone: false, status: 403 }));
  let [row] = await f.repo.listQueue(10);
  await runTodayPushForOwner(row, { repo: f.repo, sender: s.sender, buildInput: fakeInput, compute: () => brief(), now: NOW });
  assert.equal(f.subs.get(OWNER_A)?.size ?? 0, 0);
  assert.ok(!f.snaps.has(OWNER_A));
  // 1台が 403、もう1台が 503 → どちらも残す
  f = await seeded();
  s = fakeSender((e) => (e === eps[0] ? { ok: false, gone: false, status: 403 } : { ok: false, gone: false, status: 503 }));
  [row] = await f.repo.listQueue(10);
  await runTodayPushForOwner(row, { repo: f.repo, sender: s.sender, buildInput: fakeInput, compute: () => brief(), now: NOW });
  assert.equal(f.subs.get(OWNER_A)!.size, 2);
  // 1台が 400、もう1台が成功 → 400 の端末も残す
  f = await seeded();
  s = fakeSender((e) => (e === eps[0] ? { ok: false, gone: false, status: 400 } : { ok: true }));
  [row] = await f.repo.listQueue(10);
  const r = await runTodayPushForOwner(row, { repo: f.repo, sender: s.sender, buildInput: fakeInput, compute: () => brief(), now: NOW });
  assert.equal(r.sent, true);
  assert.equal(f.subs.get(OWNER_A)!.size, 2);
});

test("計算の例外で error が残り、次の所有者へ進む（handler 全体）。応答に ID・銘柄・宛先を出さない", async () => {
  const f = await seeded([OWNER_A, OWNER_B]);
  const s = fakeSender();
  const res = await handler(f, {
    sender: s.sender,
    makeBuildInput: () => async (row) => { if (row.ownerId === OWNER_A) throw new Error("boom 8306.T"); return {} as never; },
    compute: () => brief(),
  })(req());
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.processed, 2);
  assert.equal(body.errors, 1);
  assert.equal(body.sent, 1);
  assert.equal(f.snaps.get(OWNER_A)!.lastRun!.verdict, "error");
  assert.equal(f.snaps.get(OWNER_B)!.lastRun!.verdict, "review");
  const text = JSON.stringify(body);
  for (const leak of [OWNER_A, OWNER_B, "8306", "fcm.googleapis.com"]) assert.ok(!text.includes(leak), `応答に ${leak}`);
});

test("休場日（土日・東証の休日）は何もしない", async () => {
  const f = await seeded();
  let built = 0;
  for (const at of ["2026-11-22T22:50:00.000Z", "2026-11-27T22:50:00.000Z"]) {
    const res = await handler(f, { now: () => new Date(at), makeBuildInput: () => async () => { built++; return {} as never; } })(req());
    assert.deepEqual(await res.json(), { skipped: "tse-closed" });
  }
  assert.equal(built, 0);
  assert.ok(tokyoClosedReason(new Date("2026-11-22T22:50:00.000Z")));
  assert.equal(tokyoClosedReason(NOW), null);
});

test("CRON_SECRET 未設定・空白だけは 503・不一致は 401（何もしない）", async () => {
  assert.equal(checkCronAuthorization("Bearer x", undefined), 503);
  assert.equal(checkCronAuthorization("Bearer x", ""), 503);
  assert.equal(checkCronAuthorization("Bearer ", "   "), 503);
  assert.equal(checkCronAuthorization("Bearer x", "y"), 401);
  assert.equal(checkCronAuthorization(null, "y"), 401);
  assert.equal(checkCronAuthorization("Bearer y", "y"), 200);
  assert.equal(cronSecretFromEnv({ CRON_SECRET: " \t\n" }), undefined);
  assert.equal(cronSecretFromEnv({}), undefined);
  assert.equal(cronSecretFromEnv({ CRON_SECRET: " abc " }), "abc");
  const f = await seeded();
  let listed = 0;
  const repo = { ...f.repo, listQueue: async (n: number) => { listed++; return f.repo.listQueue(n); } };
  for (const [secret, header, status] of [[undefined, "Bearer S", 503], ["  ", "Bearer   ", 503], ["S", "Bearer T", 401], ["S", "", 401]] as const) {
    const res = await handler(f, { secret: () => secret, repo })(req(header));
    assert.equal(res.status, status);
  }
  assert.equal(listed, 0);
});

test("(c) 打ち切られた所有者は翌朝先頭に来る（回転）。新しく作られた行は既存の所有者より先に処理されない", async () => {
  const owners = Array.from({ length: 5 }, (_, i) => `00000000-0000-4000-8000-00000000010${i}`);
  const f = await seeded(owners);
  const order: string[][] = [];
  const day = (n: number) => new Date(NOW.getTime() + n * 86400_000);
  const run = async (n: number, o: Partial<TodayCronDeps> = {}) => {
    const seen: string[] = [];
    const body = await (await handler(f, { now: () => day(n), maxOwners: 3, makeBuildInput: () => async (row) => { seen.push(row.ownerId); return {} as never; }, ...o })(req())).json();
    order.push(seen);
    return body;
  };
  const b1 = await run(0);
  assert.deepEqual([b1.processed, b1.remaining, b1.stopped], [3, 2, "max-owners"]);
  await run(1);
  await run(2);
  assert.deepEqual(order[0], owners.slice(0, 3));
  assert.deepEqual(order[1].slice(0, 2), owners.slice(3, 5), "前日に打ち切られた2人が先頭");
  const counted = new Map<string, number>();
  for (const o of order.flat()) counted.set(o, (counted.get(o) ?? 0) + 1);
  assert.ok(owners.every((o) => (counted.get(o) ?? 0) >= 1), "3日で全員が処理される");
  // 攻撃者が毎日新しい所有者を作り直しても、既存の所有者より後ろに並ぶ
  for (let i = 0; i < 10; i++) {
    clockMs = day(3).getTime() - 3600_000 + i; // 3日目の cron の前に作られた行
    const attacker = `00000000-0000-4000-8000-0000000002${String(i).padStart(2, "0")}`;
    await f.repo.subscribe(attacker, sub(`x${i}`), snapshot());
  }
  await run(3);
  assert.ok(order[3].every((o) => owners.includes(o)), "既存の所有者が先に処理される");
});

test("(e) 銘柄の種類の上限を超える所有者は今回は回さず remaining に数え、翌朝に回す", async () => {
  const many = (base: number) => Array.from({ length: 4 }, (_, i) => ({ ticker: `${base + i}.T`, relShares: 1 }));
  const f = await seeded([OWNER_A, OWNER_B], [many(1000), many(2000)]);
  // 参照系列2（^VIX・KRE）＋休場の証人1（^GSPC）＋A の4銘柄 = 7。上限 8 なら B（新しい4銘柄）は入らない
  const seen: string[] = [];
  const mk = () => async (row: { ownerId: string }) => { seen.push(row.ownerId); return {} as never; };
  let body = await (await handler(f, { maxTickers: 8, makeBuildInput: mk })(req())).json();
  assert.deepEqual([body.processed, body.deferred, body.remaining, body.tickers], [1, 1, 1, 7]);
  assert.deepEqual(seen, [OWNER_A]);
  body = await (await handler(f, { maxTickers: 8, makeBuildInput: mk, now: () => new Date(NOW.getTime() + 86400_000) })(req())).json();
  assert.equal(seen[1], OWNER_B, "翌朝は B が先頭");
});

test("recordRun の失敗は握りつぶさず errors に数える（ログに所有者 ID を出さない）", async () => {
  const f = await seeded([OWNER_A, OWNER_B]);
  const repo = { ...f.repo, recordRun: async (owner: string, ...rest: Parameters<typeof f.repo.recordRun> extends [string, ...infer R] ? R : never) => {
    if (owner === OWNER_A) throw new Error(`db down ${owner}`);
    return f.repo.recordRun(owner, ...rest);
  } };
  const logs: string[] = [];
  const warn = console.warn;
  console.warn = (...a: unknown[]) => { logs.push(a.map(String).join(" ")); };
  try {
    const body = await (await handler(f, { repo, compute: () => brief() })(req())).json();
    assert.deepEqual([body.processed, body.recordFailed, body.errors, body.review], [2, 1, 1, 2]);
  } finally { console.warn = warn; }
  assert.ok(logs.length >= 1);
  assert.ok(logs.every((l) => !l.includes(OWNER_A) && !l.includes("8306")));
});

test("L6: 送信直前の許可リストの再確認（外れた宛先には web-push を呼ばない）・送信の options", async () => {
  const calls: { endpoint: string; options: unknown }[] = [];
  const vapid = { publicKey: "P", privateKey: "Q", subject: "mailto:a@example.com" };
  const sender = createPushSender(vapid, async (s, _p, options) => { calls.push({ endpoint: s.endpoint, options }); return {}; });
  const bad = { ...sub(), endpoint: "https://evil.example.com/x" };
  assert.deepEqual(await sender.send(bad, { kind: "test", title: "t", body: "b", url: "/today", tag: "x" }), { ok: false, gone: false, status: null });
  assert.equal(calls.length, 0);
  assert.deepEqual(await sender.send(sub(), { kind: "test", title: "t", body: "b", url: "/today", tag: "x" }), { ok: true });
  assert.deepEqual(calls[0].options, { vapidDetails: { subject: "mailto:a@example.com", publicKey: "P", privateKey: "Q" }, TTL: 43200, urgency: "normal", timeout: 10000 });
  const failing = createPushSender(vapid, async () => { throw Object.assign(new Error("x"), { statusCode: 410 }); });
  assert.deepEqual(await failing.send(sub(), { kind: "test", title: "t", body: "b", url: "/today", tag: "x" }), { ok: false, gone: true, status: 410 });
});

test("L6: 配線 — 環境変数の読み出しと、route がそれを使っていること", () => {
  const pub = Buffer.alloc(65, 4).toString("base64url"), priv = Buffer.alloc(32, 7).toString("base64url");
  assert.deepEqual(pushConfigFromEnv({ VAPID_PUBLIC_KEY: pub, VAPID_PRIVATE_KEY: priv, VAPID_SUBJECT: "mailto:a@b" }), { ok: false, reason: "記録サーバーが未設定です" });
  assert.deepEqual(pushConfigFromEnv({ POSTGRES_URL: "x" }), { ok: false, reason: "通知の鍵が未設定です" });
  assert.equal(pushConfigFromEnv({ POSTGRES_URL: "x", VAPID_PUBLIC_KEY: pub, VAPID_PRIVATE_KEY: priv, VAPID_SUBJECT: "mailto:a@b" }).ok, true);
  // route.ts は server-only を読むので import できない。消したら落ちるよう、配線の呼び出しを本文で縛る。
  const cron = readFileSync(new URL("../../api/cron/today/route.ts", import.meta.url), "utf8");
  assert.match(cron, /secret:\s*cronSecret\b/);
  assert.match(cron, /pushConfig\(\)/);
  assert.match(cron, /createTodayCronHandler\(/);
  assert.match(cron, /export const maxDuration = 300/);
  assert.match(cron, /noStaleFallback:\s*true/);
  const push = readFileSync(new URL("../../api/today/push/route.ts", import.meta.url), "utf8");
  assert.match(push, /pushConfig\(\)/);
  const wiring = readFileSync(new URL("../today-push-send.server.ts", import.meta.url), "utf8");
  assert.match(wiring, /cronSecretFromEnv\(process\.env\)/);
  assert.match(wiring, /pushConfigFromEnv\(process\.env\)/);
  assert.match(wiring, /createPushSender\(vapid, sendNotification/);
});
