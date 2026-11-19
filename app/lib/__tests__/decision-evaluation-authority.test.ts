import test from "node:test";
import assert from "node:assert/strict";
import { createDecisionRecordStore, DecisionOwnerChangedError, type DecisionStoreState } from "../decision-record-store";
import { aggregateDecisionEvaluations, evaluateDecisionRecord, evaluationEvidence } from "../decision-evaluation";
import { buildDecisionSnapshot } from "../decision-context";
import { buildDecisionPaths } from "../decision-paths";
import { buildDecisionPolicies, DEFAULT_POLICY_SETTINGS } from "../decision-policies";
import { canonicalDecisionJson, decisionReceipt, freezeDecision, freezePaths, validateSavedDecisionRecord, type DecisionRecord } from "../decision-records";
import { chartDailyTiming } from "../stock-daily-timing";
import { recordFixture } from "./helpers/decision-record";
const A = "00000000-0000-4000-8000-000000000001", B = "00000000-0000-4000-8000-000000000002";
const freeze = new Date("2026-06-07T23:30:00.000Z"), now = new Date("2026-06-09T02:00:00.000Z");
const bucketKey = (owner: string) => `decision-records:bucket:v1:${owner}`;
class Storage {
  values = new Map<string, string>();
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { this.values.set(key, value); }
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
function fixture() {
  const { input: template, stock } = recordFixture(1, -.05);
  const context = template.frozen.context, snapshot = buildDecisionSnapshot(stock, context, freeze);
  if (!snapshot.ok) throw new Error(snapshot.error);
  const paths = buildDecisionPaths(snapshot, context);
  // A legal fixed probabilistic prediction; its provenance, not refitting, is under test.
  for (const group of paths.groups) if (group.terminal.n) group.terminal.belowFraction = .5;
  const policies = buildDecisionPolicies(snapshot, context, DEFAULT_POLICY_SETTINGS, "return");
  const input = { ...template, clientCreatedAt: freeze.toISOString(), frozen: freezeDecision(snapshot, context, { mode: "history" }, freezePaths(paths, snapshot, "S04-path-calculation", freeze.toISOString(), "return"), policies, null, freeze.toISOString()) };
  const record: DecisionRecord = { input, receipt: decisionReceipt(input, "direct", freeze), amendments: [] };
  assert.equal(validateSavedDecisionRecord(record, now), true);
  const row = { time: "2026-06-08", open: 105, high: 110, low: 50, close: 60, volume: 10000 };
  stock.prices.push(row);
  stock.dailyTiming = chartDailyTiming([Date.parse(`${row.time}T09:00:00+09:00`) / 1000], [row.time], "Asia/Tokyo", "JPX", now.toISOString());
  return { record, stock };
}
function setup(record: DecisionRecord) {
  const storage = new Storage();
  storage.setItem("decision-records:active-owner:v1", A);
  storage.setItem(bucketKey(A), JSON.stringify({ records: [record], creates: [], amendments: [] }));
  let owner = A, mode: "normal" | "empty" | "503" | "offline" = "normal";
  let held: { entered: ReturnType<typeof deferred<void>>; release: ReturnType<typeof deferred<void>> } | null = null;
  const serverRecord = structuredClone(record), serverRecords = [serverRecord];
  const transport: typeof fetch = async (url, init) => {
    if (mode === "offline") throw new TypeError("offline");
    if (String(url) === "/api/ledger/owner") {
      if (init?.method === "POST") owner = JSON.parse(String(init.body)).ownerId;
      return Response.json({ ownerId: owner, configured: true });
    }
    assert.equal(init?.method, "GET");
    const response = mode === "503" ? Response.json({ error: "DB503" }, { status: 503 })
      : Response.json({ ownerId: owner, records: owner === A && mode === "normal" ? serverRecords : [] });
    if (held) { const pending = held; held = null; pending.entered.resolve(); await pending.release.promise; }
    return response;
  };
  const store = createDecisionRecordStore({ storage, fetch: transport });
  const replaceLocal = (record: DecisionRecord) => storage.setItem(bucketKey(A), JSON.stringify({ records: [record], creates: [], amendments: [] }));
  return { storage, store, serverRecord, serverRecords, replaceLocal, mode: (next: typeof mode) => { mode = next; }, hold: () => { const next = { entered: deferred<void>(), release: deferred<void>() }; held = next; return next; } };
}
function evaluate(state: DecisionStoreState, stock: ReturnType<typeof fixture>["stock"]) {
  const record = state.records[0];
  return evaluateDecisionRecord(record, stock, now, undefined, { serverConfirmed: state.confirmedRecordIds?.includes(record.input.id) === true });
}
test("S06 P1 正常一致p=.5は現在のinput+receipt確認後だけ前向きBrier=.25", async () => {
  const { record, stock } = fixture(), s = setup(record), state = await s.store.load();
  assert.equal(state.source, "server"); assert.deepEqual(state.confirmedRecordIds, [record.input.id]);
  const result = evaluate(state, stock); assert.equal(result.origin, "prospective"); assert.equal(result.forecasts.find((row) => row.groupId === "return")!.brier, .25);
  assert.equal(aggregateDecisionEvaluations(state.records, [result])[0].prospectiveN, 1);
  assert.equal(evaluateDecisionRecord(record, stock, now).origin, "unverified");
  assert.equal(s.storage.getItem(bucketKey(A))!.includes("confirmedRecordIds"), false);
});
test("S06 P1 同ID端末p=0の競合を保持し、Brier=1の非公式検算を前向きにしない", async () => {
  const { record, stock } = fixture(), s = setup(record), changed = structuredClone(record);
  for (const group of changed.input.frozen.paths!.groups) if (group.terminal.n) group.terminal.belowFraction = 0;
  assert.equal(validateSavedDecisionRecord(changed, now), true); s.replaceLocal(changed);
  const before = canonicalDecisionJson(changed), state = await s.store.load(), result = evaluate(state, stock);
  assert.equal(state.source, "local"); assert.match(state.reason!, /異なります/); assert.deepEqual(state.confirmedRecordIds, []);
  assert.equal(canonicalDecisionJson(state.records[0]), before); assert.equal(s.serverRecord.input.frozen.paths!.groups[0].terminal.belowFraction, .5);
  assert.equal(result.forecasts.find((row) => row.groupId === "return")!.brier, 1); assert.equal(result.origin, "unverified");
  const cohort = aggregateDecisionEvaluations(state.records, [result])[0]; assert.equal(cohort.prospectiveN, 0); assert.match(evaluationEvidence(cohort).statement, /非公式/);
});
test("S06 P1 成功GET空と503+cachedは、source/既存receiptだけで確認を継承しない", async () => {
  for (const mode of ["empty", "503", "offline"] as const) {
    const { record, stock } = fixture(), s = setup(record); assert.deepEqual((await s.store.load()).confirmedRecordIds, [record.input.id]);
    s.mode(mode); const state = await s.store.load(), result = evaluate(state, stock);
    assert.equal(state.source, mode === "empty" ? "server" : "local"); assert.equal(state.records.length, 1); assert.deepEqual(state.confirmedRecordIds, []);
    assert.equal(result.origin, "unverified"); assert.equal(result.forecasts[0].brier, .25); assert.equal(aggregateDecisionEvaluations(state.records, [result])[0].prospectiveN, 0);
  }
});
test("S06 P1 input一致でもreceiptが違えば正本確認せず端末の受付を保護する", async () => {
  const { record } = fixture(), s = setup(record), changed = structuredClone(record); changed.receipt!.serverFrozenAt = "2026-06-07T23:31:00.000Z"; s.replaceLocal(changed);
  const state = await s.store.load(); assert.deepEqual(state.confirmedRecordIds, []); assert.match(state.reason!, /受付内容/); assert.equal(state.records[0].receipt!.serverFrozenAt, changed.receipt!.serverFrozenAt);
});
test("S06 P1 owner切替中の古いGETは破棄し、BにはAの正本確認が移らない", async () => {
  const { record } = fixture(), s = setup(record), hold = s.hold();
  const loading = s.store.load(), rejected = assert.rejects(loading, DecisionOwnerChangedError); await hold.entered.promise;
  const restored = await s.store.restoreOwner(B); assert.deepEqual(restored.confirmedRecordIds, []); hold.release.resolve(); await rejected;
  const state = await s.store.load(); assert.equal(state.ownerId, B); assert.equal(state.records.length, 0); assert.deepEqual(state.confirmedRecordIds, []);
});
test("S06 P1 古い成功GETが新しい空応答の後に戻っても確認集合を復活させない", async () => {
  const { record } = fixture(), s = setup(record), hold = s.hold(), old = s.store.load(); await hold.entered.promise;
  s.mode("empty"); const current = await s.store.load(); assert.deepEqual(current.confirmedRecordIds, []);
  hold.release.resolve(); const late = await old; assert.equal(late.records.length, 1); assert.deepEqual(late.confirmedRecordIds, []);
});

test("S06 P1 重複IDの端末原本を黙って畳まず、別IDの正常記録だけ確認する", async () => {
  for (const modified of [false, true]) {
    const { record, stock } = fixture(), s = setup(record), duplicate = structuredClone(record), other = structuredClone(record);
    other.input.id = crypto.randomUUID();
    if (modified) for (const group of duplicate.input.frozen.paths!.groups) if (group.terminal.n) group.terminal.belowFraction = 0;
    const local = [record, duplicate, other];
    s.storage.setItem(bucketKey(A), JSON.stringify({ records: local, creates: [], amendments: [] })); s.serverRecords.push(structuredClone(other));
    const state = await s.store.load(); assert.equal(state.source, "local"); assert.match(state.reason!, /複数/); assert.deepEqual(state.confirmedRecordIds, [other.input.id]);
    assert.equal(state.records.filter((row) => row.input.id === record.input.id).length, 2);
    const evaluations = state.records.map((row) => evaluateDecisionRecord(row, stock, now, undefined, { serverConfirmed: state.confirmedRecordIds!.includes(row.input.id) }));
    assert.equal(evaluations.filter((row) => row.origin === "prospective").length, 1);
    const cohorts = aggregateDecisionEvaluations(state.records, evaluations);
    assert.equal(cohorts.reduce((n, row) => n + row.prospectiveN, 0), 1);
    assert.equal(cohorts.filter((row) => !row.serverConfirmed).reduce((n, row) => n + row.admitted.length, 0), 0);
  }
});
test("S06 P1 GET結果の同一/改変重複IDは確認せず、正当な別IDへ波及させない", async () => {
  for (const modified of [false, true]) {
    const { record } = fixture(), s = setup(record), duplicate = structuredClone(record), other = structuredClone(record); other.input.id = crypto.randomUUID();
    if (modified) for (const group of duplicate.input.frozen.paths!.groups) if (group.terminal.n) group.terminal.belowFraction = 0;
    s.storage.setItem(bucketKey(A), JSON.stringify({ records: [record, other], creates: [], amendments: [] })); s.serverRecords.push(duplicate, structuredClone(other));
    const state = await s.store.load(); assert.deepEqual(state.confirmedRecordIds, [other.input.id]); assert.match(state.reason!, /複数/);
    assert.equal(canonicalDecisionJson(state.records.find((row) => row.input.id === record.input.id)), canonicalDecisionJson(record));
  }
});
test("S06 P1 単独IDの本文競合でも一致する別IDの現在確認を消さない", async () => {
  const { record } = fixture(), s = setup(record), changed = structuredClone(record), other = structuredClone(record); other.input.id = crypto.randomUUID();
  changed.input.frozen.paths!.groups[0].terminal.belowFraction = 0;
  s.storage.setItem(bucketKey(A), JSON.stringify({ records: [changed, other], creates: [], amendments: [] })); s.serverRecords.push(structuredClone(other));
  const state = await s.store.load(); assert.equal(state.source, "local"); assert.deepEqual(state.confirmedRecordIds, [other.input.id]);
});
