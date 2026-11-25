import test from "node:test";
import assert from "node:assert/strict";
import { aggregateDecisionEvaluations, evaluateDecisionRecord } from "../decision-evaluation";
import { decisionReceipt, type DecisionRecord } from "../decision-records";
import { chartDailyTiming } from "../stock-daily-timing";
import { brierText, coverageText, evaluationTickers, summarizeTodayAcks, summarizeTodayEvaluations, summarizeTodayLog, todayAckKind } from "../today-records";
import type { TodayAckRecord, TodayLogEntry } from "../today-types";
import { recordFixture } from "./helpers/decision-record";

const freeze = new Date("2026-06-07T23:30:00.000Z"), now = new Date("2026-06-10T05:00:00.000Z");

/** decision-evaluation.test.ts と同じ組み立て: R 日先まで将来足を足した、前向きに成立する記録。 */
function fixture(R: number, rows: number, at = now) {
  const { input, stock } = recordFixture(R, -0.1);
  input.clientCreatedAt = input.frozen.capturedAt = freeze.toISOString();
  const record: DecisionRecord = { input, receipt: decisionReceipt(input, "direct", freeze), amendments: [] };
  const future = [
    { time: "2026-06-08", open: 80, high: 100, low: 70, close: 90, volume: 1000 },
    { time: "2026-06-09", open: 95, high: 115, low: 90, close: 110, volume: 1000 },
  ].slice(0, rows);
  stock.prices.push(...future);
  stock.dailyTiming = chartDailyTiming(future.map((r) => Date.parse(`${r.time}T09:00:00+09:00`) / 1000), future.map((r) => r.time), "Asia/Tokyo", "JPX", at.toISOString());
  return { record, stock };
}

const entry = (over: Partial<TodayLogEntry>): TodayLogEntry => ({ ackAt: "2026-11-01T00:00:00.000Z", decisionDate: "2026-11-04", verdict: "no-change", changes: [], action: "none", ...over });

test("確認の履歴: 回数・状態が変わっていた回数・変えた回数・直近は新しい順", () => {
  const log = [
    entry({ ackAt: "2026-11-01T00:00:00.000Z" }),
    entry({ ackAt: "2026-11-02T00:00:00.000Z", verdict: "review", action: "changed", note: "縮小" }),
    entry({ ackAt: "2026-11-03T00:00:00.000Z", verdict: "review" }),
    entry({ ackAt: "2026-11-04T00:00:00.000Z", verdict: "undetermined" }),
  ];
  const s = summarizeTodayLog(log, 2);
  assert.equal(s.count, 4);
  assert.equal(s.reviewCount, 2);
  assert.equal(s.changedCount, 1);
  assert.deepEqual(s.recent.map((e) => e.ackAt), ["2026-11-04T00:00:00.000Z", "2026-11-03T00:00:00.000Z"]);
  assert.deepEqual(summarizeTodayLog([]), { count: 0, reviewCount: 0, changedCount: 0, recent: [] });
});

test("事後評価の要約: 前向きだけを前向きの件数と成績に入れ、他の出自は件数だけ別に数える", () => {
  const complete = fixture(2, 2); // 完了・前向き
  const partialNow = new Date("2026-06-09T05:00:00.000Z");
  const partial = fixture(2, 1, partialNow); // 部分観測・前向き（2日目の足がまだ無い時点で評価）
  partial.record.input.frozen.context = { ...partial.record.input.frozen.context }; // 同じ仕様・別の記録
  const retro = fixture(2, 2); // 遡及
  retro.record.input.origin = "retrospective";
  retro.record.receipt = decisionReceipt(retro.record.input, "recovery", freeze);
  const local = fixture(2, 2); // 端末由来（受付なし）
  local.record.receipt = null;
  const unconfirmed = fixture(2, 2); // サーバー応答と照合できない → 時点・正本の確認不足

  const records = [complete, partial, retro, local, unconfirmed].map((f) => f.record);
  const confirmed = new Set([complete, partial, retro, local].map((f) => f.record.input.id));
  const stockOf = new Map([complete, partial, retro, local, unconfirmed].map((f) => [f.record.input.id, f.stock]));
  const evaluations = records.map((r) => evaluateDecisionRecord(r, stockOf.get(r.input.id)!, r === partial.record ? partialNow : now, undefined, { serverConfirmed: confirmed.has(r.input.id) }));
  assert.deepEqual(evaluations.map((e) => e.origin), ["prospective", "prospective", "retrospective", "local", "unverified"]);
  assert.deepEqual(evaluations.map((e) => e.state), ["complete", "partial", "complete", "complete", "complete"]);

  const cohorts = aggregateDecisionEvaluations(records, evaluations);
  const s = summarizeTodayEvaluations(cohorts);
  // 件数は /decision/records が出すコホートの値の和と一致する（再計算しない）。
  assert.equal(s.recordCount, 5);
  assert.equal(s.prospectiveN, cohorts.filter((c) => c.origin === "prospective").reduce((a, c) => a + c.prospectiveN, 0));
  assert.deepEqual(s.originCounts, { prospective: 2, retrospective: 1, local: 1, unverified: 1 });
  assert.equal(s.prospectiveStates.complete + s.prospectiveStates.partial, 2);
  assert.equal(s.prospectiveStates.partial, 1);
  assert.deepEqual(s.otherStates, { waiting: 0, partial: 0, complete: 3, unavailable: 0 });
  assert.ok(s.prospectiveCohorts.every((c) => c.origin === "prospective"));
  assert.ok(s.otherCohorts.every((c) => c.origin !== "prospective"));
  assert.equal(s.prospectiveCohorts.length + s.otherCohorts.length, cohorts.length);
  // 並びは計算層の順のまま。
  assert.deepEqual([...s.prospectiveCohorts, ...s.otherCohorts].map((c) => cohorts.indexOf(c)).sort((a, b) => a - b), cohorts.map((_, i) => i));
  // 遡及・端末・未確認のコホートが仮に prospectiveN を持っていても足さない。
  const forged = cohorts.map((c) => (c.origin === "prospective" ? c : { ...c, prospectiveN: 7 }));
  assert.equal(summarizeTodayEvaluations(forged).prospectiveN, s.prospectiveN);
});

test("事後評価の要約: 0件は 0 のまま（null を成績に見せない）", () => {
  const s = summarizeTodayEvaluations([]);
  assert.equal(s.prospectiveN, 0);
  assert.equal(s.recordCount, 0);
  assert.equal(brierText(null, "前向き0件"), "未計測（前向き0件）");
  assert.equal(coverageText(null, 0, "前向き0件"), "未計測（前向き0件）");
  assert.equal(brierText(0.1234567, "x"), "0.1235");
  assert.equal(coverageText(0.5, 4, "x"), "50.0%（n=4）");
});

test("評価に要る銘柄: 見送り・保有外を含めて重複なく昇順", () => {
  const a = fixture(2, 0).record, b = fixture(2, 0).record;
  b.input.frozen.context = { ...b.input.frozen.context, ticker: "6758.T" };
  assert.deepEqual(evaluationTickers([a, b, a]), ["6758.T", "7203.T"]);
});

test("確認の履歴（T4）: サーバー受付・端末から取り込み・未送信の3区分で数え、区分をまたいで足さない", () => {
  const ack = (at: string, kind: "server-online" | "local-import" | null, over: Partial<TodayLogEntry> = {}): TodayAckRecord => {
    const id = crypto.randomUUID();
    return {
      input: { id, clientAckAt: at, briefVersion: 2, provisional: false, entry: entry({ id, ackAt: at, ...over }), origin: kind === "local-import" ? "local-created" : "online" },
      receipt: kind === null ? null : { serverAckedAt: "2026-11-24T00:00:00.000Z", serverDate: "2026-11-24", origin: kind },
    };
  };
  const records = [
    ack("2026-11-01T00:00:00.000Z", "server-online", { action: "changed", verdict: "review" }),
    ack("2026-11-02T00:00:00.000Z", "server-online"),
    ack("2026-10-01T00:00:00.000Z", "local-import", { action: "changed" }),
    ack("2026-11-05T00:00:00.000Z", null, { verdict: "review" }),
  ];
  const s = summarizeTodayAcks(records, 2);
  assert.equal(s.total, 4);
  assert.deepEqual(s.serverOnline, { count: 2, reviewCount: 1, changedCount: 1 });
  assert.deepEqual(s.localImport, { count: 1, reviewCount: 0, changedCount: 1 });
  assert.deepEqual(s.unsent, { count: 1, reviewCount: 1, changedCount: 0 });
  assert.deepEqual(s.recent.map((r) => r.input.clientAckAt), ["2026-11-05T00:00:00.000Z", "2026-11-02T00:00:00.000Z"]);
  assert.deepEqual(records.map(todayAckKind), ["server-online", "server-online", "local-import", "unsent"]);
  const zero = { count: 0, reviewCount: 0, changedCount: 0 };
  assert.deepEqual(summarizeTodayAcks([]), { total: 0, serverOnline: zero, localImport: zero, unsent: zero, recent: [] });
});
