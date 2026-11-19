import test from "node:test";
import assert from "node:assert/strict";
import { aggregateDecisionEvaluations, decisionEvaluationSpec, decisionEvidenceScope, decisionRecordReturnHref, evaluateDecisionRecord, plannedEvaluationDates, scoreFrozenForecast } from "../decision-evaluation";
import { decisionReceipt, canonicalDecisionJson, type DecisionRecord } from "../decision-records";
import { chartDailyTiming } from "../stock-daily-timing";
import { recordFixture } from "./helpers/decision-record";
const freeze = new Date("2026-06-07T23:30:00.000Z"), now = new Date("2026-06-10T05:00:00.000Z");
// These pure numerical fixtures explicitly assume a matching current server response.
function evaluateConfirmed(...args: Parameters<typeof evaluateDecisionRecord>) {
  return evaluateDecisionRecord(args[0], args[1], args[2], args[3], { serverConfirmed: true });
}
function fixture(R = 2) {
  const { input, stock } = recordFixture(R, -.1);
  input.clientCreatedAt = input.frozen.capturedAt = freeze.toISOString();
  const record: DecisionRecord = { input, receipt: decisionReceipt(input, "direct", freeze), amendments: [] };
  const rows = [{ time: "2026-06-08", open: 80, high: 100, low: 70, close: 90, volume: 1000 }, { time: "2026-06-09", open: 95, high: 115, low: 90, close: 110, volume: 1000 }];
  stock.prices.push(...rows);
  stock.dailyTiming = chartDailyTiming(rows.map((r) => Date.parse(`${r.time}T09:00:00+09:00`) / 1000), rows.map((r) => r.time), "Asia/Tokyo", "JPX", now.toISOString());
  return { record, stock };
}
test("S06 固定監督値: Brier・無条件・端点・幅・確率0/1", () => {
  assert.deepEqual(scoreFrozenForecast(.25, .5, [-10, 10], -10, -10), { event: 1, brier: .5625, baselineBrier: .25, covered: true, widthPctPoints: 20 });
  const result = scoreFrozenForecast(.8, .1, [-5, 9], 10, -10);
  assert.ok(Math.abs(result.brier! - .64) < 1e-15); assert.ok(Math.abs(result.baselineBrier! - .01) < 1e-15); assert.equal(result.covered, false); assert.equal(result.widthPctPoints, 14);
  assert.equal(scoreFrozenForecast(0, 1, [0, 10], 10, -10).brier, 0);
  assert.equal(scoreFrozenForecast(1, 0, [-10, 0], -10, -10).brier, 0);
  assert.equal(scoreFrozenForecast(0, 1, null, -10, -10).brier, 1);
  assert.equal(scoreFrozenForecast(null, null, null, 0, -10).brier, null);
});
test("S06 同経路・仮想100・1%費用の4方針は独立監督黄金値、原本不変", () => {
  const { record, stock } = fixture(); const f = record.input.frozen;
  // Rescale all original rows so the freeze has a 100 basis while preserving its fixed window.
  const scale = 100 / f.basis.lastClose;
  const original = recordFixture(2, -.1); const originalStock = original.stock;
  for (const p of originalStock.prices) for (const key of ["open", "high", "low", "close"] as const) p[key] *= scale;
  // Re-freeze this deterministic history using the production capture, then append only future rows.
  return import("../decision-context").then(async ({ buildDecisionSnapshot }) => {
    const { freezeDecision, freezePaths } = await import("../decision-records"), { buildDecisionPaths } = await import("../decision-paths"), { buildDecisionPolicies } = await import("../decision-policies");
    const snap = buildDecisionSnapshot(originalStock, f.context, freeze); assert.equal(snap.ok, true); if (!snap.ok) return;
    const paths = buildDecisionPaths(snap, f.context), settings = { initialCapital: 100, costBps: 100, reentryRule: "fall" as const, reentryThresholdPct: -10, signalDeadline: 2, reentryFraction: 1 };
    record.input.frozen = freezeDecision(snap, f.context, {}, freezePaths(paths, snap, "S04-path-calculation"), buildDecisionPolicies(snap, f.context, settings, "return"), null, freeze.toISOString());
    record.input.choice = "hold"; record.input.rejected = ["half", "cash", "reenter"];
    stock.prices = [...originalStock.prices, ...stock.prices.slice(-2)];
    const before = canonicalDecisionJson(record), e = evaluateConfirmed(record, stock, now);
    assert.equal(e.state, "complete"); assert.equal(e.origin, "prospective"); assert.equal(e.policies.runs.length, 4);
    const golden = [108.9, 94.05, 79.2, 89.88931735278791];
    for (let i = 0; i < 4; i++) assert.ok(Math.abs(e.policies.runs[i].finalCapital - golden[i]) < 1e-10, `${e.policies.runs[i].id}: ${e.policies.runs[i].finalCapital}`);
    assert.equal(e.policies.comparisons.length, 3); assert.equal(canonicalDecisionJson(record), before);
  });
});
test("S06 前向き成立と同日既知の寄り・日付のみ・遡及/端末同期・旧版の対照", () => {
  const { record, stock } = fixture(); assert.equal(evaluateConfirmed(record, stock, now).origin, "prospective");
  const later = structuredClone(record); later.receipt = decisionReceipt(later.input, "direct", new Date("2026-06-08T03:00:00Z")); assert.equal(evaluateConfirmed(later, stock, now).origin, "unverified");
  const labels = structuredClone(stock); delete labels.dailyTiming; assert.equal(evaluateConfirmed(record, labels, now).origin, "unverified"); assert.equal(evaluateConfirmed(record, labels, now).state, "complete");
  for (const origin of ["retrospective", "local-created"] as const) { const r = structuredClone(record); r.input.origin = origin; r.receipt = decisionReceipt(r.input, "recovery", freeze); assert.notEqual(evaluateConfirmed(r, stock, now).origin, "prospective"); }
  const old = structuredClone(record); old.input.frozen.policies!.modelVersion = "policies-v1"; const e = evaluateConfirmed(old, stock, now); assert.equal(e.policies.runs.length, 0); assert.match(e.policies.reason!, /旧policies-v1/); assert.notEqual(e.forecasts[0].brier, null);
});
test("S06 取得市場当日の未確定キャッシュ足を翌日に確定終値として採点しない", () => {
  const { record, stock } = fixture(1); stock.prices = stock.prices.filter((p) => p.time !== "2026-06-09");
  stock.dailyTiming!.retrievedAt = "2026-06-08T01:00:00.000Z";
  const stale = evaluateConfirmed(record, stock, new Date("2026-06-09T03:00:00.000Z"));
  assert.equal(stale.state, "waiting"); assert.equal(stale.origin, "unverified"); assert.equal(stale.returnPct, null); assert.equal(stale.forecasts[0].brier, null);
  stock.dailyTiming!.retrievedAt = "2026-06-09T03:00:00.000Z";
  const fresh = evaluateConfirmed(record, stock, new Date("2026-06-09T04:00:00.000Z")); assert.equal(fresh.state, "complete"); assert.equal(fresh.origin, "prospective");
});
test("S06 待機・部分・完了・欠測を分離、第一足欠落と途中欠損を飛ばさず、完了後の欠測は不問", () => {
  const { record, stock } = fixture();
  assert.equal(evaluateConfirmed(record, stock, freeze).state, "waiting");
  const partial = evaluateConfirmed(record, stock, new Date("2026-06-09T03:00:00.000Z")); assert.equal(partial.state, "partial"); assert.equal(partial.forecasts[0].brier, null);
  assert.equal(evaluateConfirmed(record, stock, now).state, "complete");
  const missing = structuredClone(stock); missing.prices = missing.prices.filter((p) => p.time !== "2026-06-08"); assert.equal(evaluateConfirmed(record, missing, now).state, "unavailable"); assert.notEqual(evaluateConfirmed(record, missing, now).origin, "prospective");
  const broken = structuredClone(stock); broken.prices.at(-2)!.close = NaN; assert.equal(evaluateConfirmed(record, broken, now).state, "unavailable");
  assert.equal(evaluateConfirmed(record, stock, new Date("2026-07-01T03:00:00.000Z")).origin, "prospective");
  const currency = structuredClone(stock); currency.currency = "USD"; assert.equal(evaluateConfirmed(record, currency, now).state, "unavailable");
  const basis = structuredClone(stock); basis.prices.at(-3)!.close += 1; assert.equal(evaluateConfirmed(record, basis, now).state, "unavailable");
  assert.equal(evaluateConfirmed(record, null, now, "HTTP404・廃止の可能性").state, "unavailable");
});
test("S06 空・全未完了・同日重複・出自ごとの集計と同仕様別日の識別", () => {
  assert.deepEqual(aggregateDecisionEvaluations([], []), []); const { record, stock } = fixture();
  const dup = structuredClone(record); dup.input.id = crypto.randomUUID(); dup.input.clientCreatedAt = "2026-06-07T23:31:00.000Z";
  const rows = aggregateDecisionEvaluations([record, dup], [evaluateConfirmed(record, stock, now), evaluateConfirmed(dup, stock, now)]);
  assert.equal(rows.length, 1); assert.equal(rows[0].admitted.length, 1); assert.equal(rows[0].duplicates.length, 1); assert.equal(rows[0].prospectiveN, 1);
  const pending = aggregateDecisionEvaluations([record], [evaluateConfirmed(record, stock, freeze)]); assert.equal(pending[0].prospectiveN, 0); assert.equal(pending[0].forecast.length, 0);
  const local = structuredClone(dup); local.input.origin = "local-created"; local.receipt = decisionReceipt(local.input, "recovery", freeze);
  const separated = aggregateDecisionEvaluations([record, local], [evaluateConfirmed(record, stock, now), evaluateConfirmed(local, stock, now)]); assert.equal(separated.length, 2); assert.deepEqual(separated.map((c) => c.origin).sort(), ["local", "prospective"]);
  const otherDay = structuredClone(record); otherDay.input.frozen.context.asOf = "2026-06-15"; otherDay.input.frozen.basis.lastCompleteDate = "2026-06-12";
  otherDay.input.frozen.paths!.target.basisDate = "2026-06-12"; assert.equal(decisionEvaluationSpec(record), decisionEvaluationSpec(otherDay));
  const otherModel = structuredClone(record); otherModel.input.frozen.policies!.modelVersion = "policies-v1"; assert.notEqual(decisionEvaluationSpec(record), decisionEvaluationSpec(otherModel)); assert.notEqual(decisionEvidenceScope(record.input.frozen, "compare"), decisionEvidenceScope(otherModel.input.frozen, "compare"));
});
test("S06 年度をまたぐ予定保有期間を報告年だけで独立に数えない", () => {
  const { record } = fixture(4), next = structuredClone(record); record.input.frozen.context.asOf = "2026-12-30"; record.input.frozen.basis.lastCompleteDate = "2026-12-29"; next.input.frozen.context.asOf = "2027-01-04"; next.input.frozen.basis.lastCompleteDate = "2026-12-30"; next.input.id = crypto.randomUUID();
  const e = evaluateConfirmed(record, null, now), e2 = evaluateConfirmed(next, null, now); const groups = aggregateDecisionEvaluations([record, next], [e, e2]); assert.equal(groups.length, 2); assert.equal(groups.reduce((n, c) => n + c.admitted.length, 0), 1); assert.equal(groups.reduce((n, c) => n + c.duplicates.length, 0), 1);
  assert.ok(plannedEvaluationDates(record)!.at(-1)! >= "2027-01-04");
});
test("S06 raw時刻は配信ラベルで照合し、重複/時刻違い・未知venueを採用しない", () => {
  const { record, stock } = fixture(); stock.dailyTiming!.sessions.reverse(); assert.equal(evaluateConfirmed(record, stock, now).origin, "prospective");
  stock.dailyTiming!.sessions[0].timestamp += 3600; assert.equal(evaluateConfirmed(record, stock, now).origin, "unverified");
  assert.equal(chartDailyTiming([1], ["2026-06-08"], "UTC", "JPX", now.toISOString()), undefined);
  const duplicate = fixture(); duplicate.stock.dailyTiming!.sessions.push(duplicate.stock.dailyTiming!.sessions[0]); assert.equal(evaluateConfirmed(duplicate.record, duplicate.stock, now).origin, "unverified");
});
test("S06 元の設定へ戻るURLは期間/群/代替費用を保持、見送りには対応差を生成しない", () => {
  const { record, stock } = fixture(), url = new URL(decisionRecordReturnHref(record), "http://localhost"); assert.equal(url.searchParams.get("lossThreshold"), "-0.1"); assert.equal(url.searchParams.get("condition"), record.input.frozen.policies!.condition); assert.equal(Number(url.searchParams.get("costBps")), record.input.frozen.policies!.settings.costBps); assert.deepEqual(evaluateConfirmed(record, stock, now).policies.comparisons, []);
});

test("S06 S02の根拠は実表示と実cohortだけが一致し、S03/S04はS02未表示でも使える", () => {
  const { record } = fixture(), f = record.input.frozen;
  assert.notEqual(decisionEvidenceScope(f, "population"), null);
  const unobserved = structuredClone(f); unobserved.population = { status: "unconfirmed", view: f.population.status === "observed" ? f.population.display.view : {}, reason: "S02未表示" };
  assert.equal(decisionEvidenceScope(unobserved, "population"), null);
  assert.equal(decisionEvidenceScope(unobserved, "paths"), decisionEvidenceScope(f, "paths"));
  assert.equal(decisionEvidenceScope(unobserved, "compare"), decisionEvidenceScope(f, "compare"));
  const other = structuredClone(f); if (other.population.status === "observed") other.population.display.result.cohort.id = "uh-v1:another-import:members";
  assert.notEqual(decisionEvidenceScope(other, "population"), decisionEvidenceScope(f, "population"));
  const nextDate = structuredClone(f); nextDate.context.asOf = "2026-06-15"; if (nextDate.population.status === "observed") nextDate.population.display.result.settingsId += "&asOf=2026-06-15";
  assert.equal(decisionEvidenceScope(nextDate, "population"), decisionEvidenceScope(f, "population"));
});
test("S06 無条件不足でもBrierを消さず、対応する比較母数を別に保つ", () => {
  const { record, stock } = fixture(); record.input.frozen.paths!.groups.find((g) => g.id === "unconditional")!.terminal.belowFraction = null;
  const e = evaluateConfirmed(record, stock, now), group = aggregateDecisionEvaluations([record], [e])[0].forecast.find((f) => f.groupId === "return")!;
  assert.equal(group.n, 1); assert.notEqual(group.brier, null); assert.equal(group.baselineN, 0); assert.equal(group.pairedBrier, null); assert.equal(group.baselineBrier, null);
});

test("S06 同じ仕様でも出自の異なるBrierと方針差を混ぜない", () => {
  const { record, stock } = fixture(); record.input.choice = "hold"; record.input.rejected = ["half"];
  const local = structuredClone(record); local.input.id = crypto.randomUUID(); local.input.origin = "local-created"; local.receipt = decisionReceipt(local.input, "recovery", freeze);
  const loss = structuredClone(stock); Object.assign(loss.prices.at(-1)!, { close: 50, low: 40 });
  const groups = aggregateDecisionEvaluations([record, local], [evaluateConfirmed(record, stock, now), evaluateConfirmed(local, loss, now)]);
  assert.equal(groups.length, 2);
  const a = groups.find((g) => g.origin === "prospective")!, b = groups.find((g) => g.origin === "local")!;
  assert.notEqual(a.forecast.find((f) => f.groupId === "return")!.brier, b.forecast.find((f) => f.groupId === "return")!.brier);
  assert.notEqual(a.policyComparisons[0].meanDifferencePctPoints, b.policyComparisons[0].meanDifferencePctPoints);
});
test("S06 S05点検は根拠付き同日寄り前を暫定保留に留め、旧追記は不変", async () => {
  const { inspectDecisionRecord } = await import("../decision-records");
  const { record, stock } = fixture();
  const noTiming = structuredClone(stock); delete noTiming.dailyTiming;
  const previous = inspectDecisionRecord(record, noTiming, now); assert.equal(previous.forward.status, "excluded");
  record.amendments.push({ id: crypto.randomUUID(), recordId: record.input.id, clientCreatedAt: now.toISOString(), serverAppendedAt: null, note: "以前の暫定点検", nextFact: "S06", inspection: previous });
  const before = canonicalDecisionJson(record), current = inspectDecisionRecord(record, stock, now);
  assert.equal(current.forward.status, "pending"); assert.ok(current.forward.reasons.some((r) => r.includes("S06"))); assert.equal(canonicalDecisionJson(record), before);
  const afterOpen = structuredClone(record); afterOpen.receipt = decisionReceipt(afterOpen.input, "direct", new Date("2026-06-08T03:00:00Z")); assert.equal(inspectDecisionRecord(afterOpen, stock, now).forward.status, "excluded");
  const retro = structuredClone(record); retro.input.origin = "retrospective"; retro.receipt = decisionReceipt(retro.input, "direct", freeze); assert.equal(inspectDecisionRecord(retro, stock, now).forward.status, "excluded");
});

test("S06 独立P2: S03 joint実表示→S04 returnの正規記録は戻り条件と保存予測を分ける", async () => {
  const { validateDecisionRecord } = await import("../decision-records");
  const { input } = recordFixture();
  const paths = input.frozen.paths!;
  paths.source = "S04-path-calculation";
  paths.s03Display = { selectedGroupId: "joint", displayedGroupIds: ["unconditional", "joint"], matchingGroupIds: ["unconditional"], observedAt: paths.observedAt };
  assert.equal(validateDecisionRecord(input, new Date("2026-06-08T03:00:00.000Z")), true);
  const record: DecisionRecord = { input, receipt: null, amendments: [] };
  const before = canonicalDecisionJson(record);
  const s03 = new URL(decisionRecordReturnHref(record, "paths"), "http://localhost");
  const s04 = new URL(decisionRecordReturnHref(record, "compare"), "http://localhost");
  assert.equal(s03.searchParams.get("condition"), "joint");
  assert.equal(s04.searchParams.get("condition"), "return");
  assert.equal(decisionEvidenceScope(input.frozen, "paths"), null);
  assert.notEqual(decisionEvidenceScope(input.frozen, "compare"), null);
  assert.deepEqual(evaluateConfirmed(record, null).forecasts.map((forecast) => forecast.groupId), ["unconditional", "return"]);
  assert.equal(canonicalDecisionJson(record), before);
  paths.s03Display = null;
  assert.equal(new URL(decisionRecordReturnHref(record, "paths"), "http://localhost").searchParams.has("condition"), false);
  assert.equal(decisionEvidenceScope(input.frozen, "paths"), null);
  paths.s03Display = { selectedGroupId: "return", displayedGroupIds: ["unconditional", "return"], matchingGroupIds: ["unconditional", "return"], observedAt: paths.observedAt };
  assert.notEqual(decisionEvidenceScope(input.frozen, "paths"), null);
});

test("旧記録の現行構成は明示的な現行構成と一致し、異なる取込原本は分ける", () => {
  const { record } = fixture();
  const paths = record.input.frozen.paths!;
  const selectedGroupId = record.input.frozen.policies!.condition;
  const displayedGroupIds = paths.groups.map(group => group.id);
  paths.s03Display = { selectedGroupId, displayedGroupIds, matchingGroupIds: displayedGroupIds, observedAt: paths.observedAt };
  function withComposition(composition: string, compositionId: string) {
    const copy = structuredClone(record);
    const pop = copy.input.frozen.population;
    assert.equal(pop.status, "observed");
    if (pop.status !== "observed") throw new Error("観測済み母集団が必要です");
    Object.assign(pop.display.view, { composition, compositionId });
    return copy;
  }
  const current = withComposition("current", "");
  const fileA = withComposition("imported", "a".repeat(64));
  const fileB = withComposition("imported", "b".repeat(64));
  const keys = [decisionEvaluationSpec, ...(["population", "paths", "compare"] as const)
    .map(section => (r: DecisionRecord) => decisionEvidenceScope(r.input.frozen, section))];
  for (const key of keys) {
    assert.equal(key(record), key(current));
    assert.notEqual(key(current), key(fileA));
    assert.notEqual(key(fileA), key(fileB));
  }
});
