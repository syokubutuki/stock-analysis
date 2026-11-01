import { test } from "node:test";
import assert from "node:assert/strict";
import { defaultGoalPlanningConfig, simulateGoalPlan, evaluateGoalPlanning, planningShocks, validateGoalPlanningConfig, exportGoalPlanningConfig, importGoalPlanningConfig, sequenceRiskExample, type GoalPlanningConfig } from "../goal-planning";
const close = (actual: number, expected: number, tolerance = 1e-8) => assert.ok(Math.abs(actual - expected) <= tolerance * Math.max(1, Math.abs(expected)), `${actual} != ${expected}`);
function config(h = 3): GoalPlanningConfig {
  const c = defaultGoalPlanningConfig();
  c.horizonMonths = h; c.initial.amount = 1000; c.monthlyContribution = { amount: 0, basis: "nominal" };
  c.monthlyFixedFee = 0; c.annualFee = 0; c.stockWeight = 0;
  c.goals = []; c.paths = 8; c.alternatives = { contributionIncrease: 0, deadlineShiftMonths: 0, stockWeight: 0 };
  c.assumptions = c.assumptions.map((a) => ({ ...a, stockReturn: 0, stockVolatility: 0, cashReturn: 0, inflation: 0 }));
  return c;
}
test("goal planning: independent zero-return ledger conserves money with month0 and fees", () => {
  const c = config(); c.monthlyContribution.amount = 100; c.monthlyFixedFee = 10;
  c.goals = [{ id: "today", label: "今日", month: 0, amount: 200, basis: "nominal" }, { id: "one", label: "1月", month: 1, amount: 300, basis: "nominal" }, { id: "three", label: "3月", month: 3, amount: 400, basis: "nominal" }];
  const r = simulateGoalPlan(c, c.assumptions[0]);
  assert.deepEqual(r.points.map((p) => p.nominal), [800, 590, 680, 370]);
  close(r.terminalReal, 1000 + 3 * 100 - 200 - 300 - 400 - 3 * 10);
  assert.equal(r.totalGoalUnpaidReal, 0); assert.equal(r.totalFeeUnpaidReal, 0);
});
test("annual proportional fee compounds to its declared one-year retention", () => {
  const c = config(12); c.annualFee = 0.12;
  close(simulateGoalPlan(c, c.assumptions[0]).terminalReal, 880);
});
test("inflation lowers real purchasing power without changing nominal balance", () => {
  const c = config(12); c.initial.amount = 1020000;
  const noInflation = simulateGoalPlan(c, c.assumptions[0]);
  c.assumptions[0].inflation = 0.02;
  const inflation = simulateGoalPlan(c, c.assumptions[0]);
  close(inflation.points[12].nominal, noInflation.points[12].nominal);
  close(inflation.terminalReal, 1000000); assert.ok(inflation.terminalReal < noInflation.terminalReal);
});
test("real month-start contributions use previous index, month-end goals use current index", () => {
  const c = config(2); c.initial.amount = 0; c.monthlyContribution = { amount: 100, basis: "real" }; c.assumptions[0].inflation = 0.12;
  const r = simulateGoalPlan(c, c.assumptions[0]);
  close(r.points[1].contributionNominal, 100);
  close(r.points[2].contributionNominal, 100 * 1.12 ** (1 / 12));
  close(r.terminalReal, (100 + 100 * 1.12 ** (1 / 12)) / 1.12 ** (2 / 12));
  const g = config(12); g.initial.amount = 1000000; g.assumptions[0].inflation = 0.02;
  g.goals = [{ id: "g", label: "実質", month: 12, amount: 1000000, basis: "real" }];
  const result = simulateGoalPlan(g, g.assumptions[0]);
  close(result.goals[0].dueNominal, 1020000); close(result.goals[0].unpaidReal, 20000 / 1.02);
});
test("same-month shortfalls are proportional and independent of goal input order", () => {
  const c = config(1); c.initial.amount = 200;
  c.goals = [{ id: "a", label: "a", month: 1, amount: 100, basis: "nominal" }, { id: "b", label: "b", month: 1, amount: 300, basis: "nominal" }];
  const r = simulateGoalPlan(c, c.assumptions[0]);
  assert.deepEqual(r.goals.map((g) => [g.paidNominal, g.unpaidReal]), [[50, 50], [150, 150]]);
  c.goals.reverse(); const reverse = simulateGoalPlan(c, c.assumptions[0]);
  assert.deepEqual([...reverse.goals].sort((a, b) => a.id.localeCompare(b.id)), r.goals);
});
test("fees have priority, balances never borrow, unpaid fees and goals remain separate", () => {
  const c = config(1); c.initial.amount = 100; c.monthlyFixedFee = 60;
  c.goals = [{ id: "g", label: "g", month: 1, amount: 100, basis: "nominal" }];
  const r = simulateGoalPlan(c, c.assumptions[0]); assert.equal(r.totalGoalUnpaidReal, 60); assert.equal(r.totalFeeUnpaidReal, 0); assert.equal(r.terminalReal, 0);
  c.monthlyFixedFee = 150;
  const depleted = simulateGoalPlan(c, c.assumptions[0]);
  assert.equal(depleted.totalFeeUnpaidReal, 50); assert.equal(depleted.totalGoalUnpaidReal, 100); assert.equal(depleted.firstFeeShortfallMonth, 1);
});
test("later contributions do not hide or repay an earlier unmet goal", () => {
  const c = config(1); c.initial.amount = 0; c.monthlyContribution.amount = 100;
  c.goals = [{ id: "g", label: "g", month: 0, amount: 50, basis: "nominal" }];
  const r = simulateGoalPlan(c, c.assumptions[0]);
  assert.equal(r.terminalReal, 100); assert.equal(r.totalGoalUnpaidReal, 50); assert.equal(r.firstGoalShortfallMonth, 0);
  const d = evaluateGoalPlanning(c).comparisons[0].distribution;
  assert.equal(d.anyGoalShortfallCount, 8); assert.equal(d.goals[0].shortfallCount, 8); assert.equal(d.firstGoalShortfallMedianMonth, 0); assert.equal(d.terminal.p50, 100);
});
test("horizon zero only spends immediate goals; no monthly fee, contribution, or return", () => {
  const c = config(0); c.initial.amount = 100; c.monthlyContribution.amount = 999; c.monthlyFixedFee = 999; c.annualFee = 0.5;
  c.goals = [{ id: "g", label: "g", month: 0, amount: 150, basis: "real" }];
  const r = simulateGoalPlan(c, c.assumptions[0]);
  assert.equal(r.points.length, 1); assert.equal(r.totalGoalUnpaidReal, 50); assert.equal(r.totalFeeUnpaidReal, 0); assert.equal(r.terminalReal, 0);
});
test("one-year simple return means 1+r; deterministic result is not stochastic median", () => {
  const c = config(12); c.stockWeight = 1; c.assumptions[0].stockReturn = 0.1; c.assumptions[0].stockVolatility = 0.5;
  const r = simulateGoalPlan(c, c.assumptions[0]); close(r.terminalReal, 1100);
  const d = evaluateGoalPlanning(c).comparisons[0].distribution;
  assert.notEqual(d.terminal.p50, r.terminalReal);
});
test("identical alternatives share exactly the same random paths; fixed seed reproduces", () => {
  const c = config(6); c.paths = 20; c.stockWeight = 0.6; c.alternatives.stockWeight = 0.6;
  c.assumptions = c.assumptions.map((a) => ({ ...a, stockReturn: 0.04, stockVolatility: 0.2 }));
  const r = evaluateGoalPlanning(c); assert.deepEqual(evaluateGoalPlanning(c), r);
  for (const item of r.comparisons) assert.deepEqual(item.distribution, r.comparisons[0].distribution);
  assert.deepEqual(planningShocks(0, 2, 3), planningShocks(0, 2, 3));
  assert.notDeepEqual(planningShocks(0, 2, 3), planningShocks(1, 2, 3));
});
test("sequence example uses identical return multiset and different withdrawal outcomes", () => {
  const s = sequenceRiskExample();
  close(s.returns.reduce((p, r) => p * (1 + r), 1), [...s.returns].reverse().reduce((p, r) => p * (1 + r), 1));
  // Independent cash-flow recursion: apply supplied gross, then subtract 50,000.
  const independent = (rs: number[]) => rs.reduce((balance, r) => Math.max(0, balance * (1 + r) - 50000), 1000000);
  close(s.forward.terminalReal, independent(s.returns)); close(s.reverse.terminalReal, independent([...s.returns].reverse()));
  assert.ok(s.forward.terminalReal > s.reverse.terminalReal);
});
test("invalid rates, NaN, extreme amounts, noninteger months, seeds and outside deadlines are rejected", () => {
  for (const mutate of [
    (c: GoalPlanningConfig) => { c.assumptions[0].stockReturn = -1; },
    (c: GoalPlanningConfig) => { c.assumptions[0].cashReturn = -2; },
    (c: GoalPlanningConfig) => { c.assumptions[0].inflation = Infinity; },
    (c: GoalPlanningConfig) => { c.assumptions[0].stockVolatility = -0.1; },
    (c: GoalPlanningConfig) => { c.annualFee = 1; },
    (c: GoalPlanningConfig) => { c.initial.amount = 1e20; },
    (c: GoalPlanningConfig) => { c.monthlyContribution.amount = NaN; },
    (c: GoalPlanningConfig) => { c.horizonMonths = 1.5; },
    (c: GoalPlanningConfig) => { c.seed = 4294967296; },
    (c: GoalPlanningConfig) => { c.goals = [{ id: "g", label: "g", month: 3, amount: 1, basis: "nominal" }]; c.alternatives.deadlineShiftMonths = 1; },
  ]) { const c = config(); mutate(c); assert.ok(validateGoalPlanningConfig(c).length); assert.throws(() => evaluateGoalPlanning(c)); }
});
test("overflow is an explicit whole-trial error rather than capped or dropped paths", () => {
  const c = config(600); c.initial.amount = 1e12; c.stockWeight = 1; c.assumptions[0].stockReturn = 10;
  assert.equal(validateGoalPlanningConfig(c).length, 0);
  assert.throws(() => evaluateGoalPlanning(c), /計算可能/);
  const deflation = config(600); deflation.assumptions[0].inflation = -1 + Number.EPSILON;
  assert.throws(() => simulateGoalPlan(deflation, deflation.assumptions[0]), /計算可能/);
});
test("empty goals do not fabricate a per-goal probability and invalid gross paths fail", () => {
  const c = config(1); const d = evaluateGoalPlanning(c).comparisons[0].distribution;
  assert.deepEqual(d.goals, []); assert.equal(d.anyGoalShortfallCount, 0); assert.equal(d.firstGoalShortfallMedianMonth, null);
  assert.throws(() => simulateGoalPlan(c, c.assumptions[0], [])); assert.throws(() => simulateGoalPlan(c, c.assumptions[0], [NaN]));
});
test("JSON roundtrip preserves seed, basis, reasons and all results; malformed imports fail", () => {
  const c = defaultGoalPlanningConfig(); c.paths = 3; c.horizonMonths = 12; c.goals[0].month = 12; c.alternatives.deadlineShiftMonths = -1;
  const restored = importGoalPlanningConfig(exportGoalPlanningConfig(c));
  assert.deepEqual(restored, c); assert.deepEqual(evaluateGoalPlanning(restored), evaluateGoalPlanning(c));
  const extra = JSON.parse(exportGoalPlanningConfig(c)); extra.foreign = "discard";
  assert.equal("foreign" in importGoalPlanningConfig(JSON.stringify(extra)), false);
  for (const text of ["null", "{}", "{", JSON.stringify({ ...c, version: 99 }), " ".repeat(100001)]) assert.throws(() => importGoalPlanningConfig(text));
});

test("equal cash return and inflation funds a real goal without floating-point false failures", () => {
  const c = config(12); c.initial.amount = 100; c.assumptions[0].cashReturn = 0.02; c.assumptions[0].inflation = 0.02;
  c.goals = [{ id: "g", label: "g", month: 12, amount: 100, basis: "real" }];
  const r = evaluateGoalPlanning(c).comparisons[0];
  close(r.deterministic.goals[0].paidNominal, 102);
  assert.equal(r.deterministic.totalGoalUnpaidReal, 0); assert.equal(r.distribution.anyGoalShortfallCount, 0);
  assert.equal(r.distribution.goals[0].shortfallCount, 0);
  // Independent conservation uses actual payments, never the classified shortfall.
  close(r.deterministic.points[12].nominal + r.deterministic.goals[0].paidNominal, 100 * 1.02);
});
test("settlement tolerance has absolute nominal and real caps and is applied to monthly totals", () => {
  const c = config(0); c.initial.amount = 100;
  c.goals = [{ id: "g", label: "g", month: 0, amount: 100.0000005, basis: "nominal" }];
  const tiny = simulateGoalPlan(c, c.assumptions[0]);
  assert.equal(tiny.totalGoalUnpaidReal, 0); assert.equal(tiny.goals[0].paidNominal, 100); assert.equal(tiny.terminalReal, 0);
  c.goals[0].amount = 100.000002;
  assert.ok(simulateGoalPlan(c, c.assumptions[0]).totalGoalUnpaidReal > 0.000001);
  c.goals = [0, 1, 2].map((i) => ({ id: `${i}`, label: `${i}`, month: 0, amount: (100 + 0.000002) / 3, basis: "nominal" }));
  const multiple = simulateGoalPlan(c, c.assumptions[0]);
  assert.ok(multiple.totalGoalUnpaidReal > 0.000001); assert.ok(multiple.goals.every((g) => g.unpaidReal > 0));
  const deflation = config(12); deflation.initial.amount = 100; deflation.assumptions[0].inflation = -0.75;
  deflation.goals = [{ id: "g", label: "g", month: 12, amount: 100.0000005, basis: "nominal" }];
  assert.ok(simulateGoalPlan(deflation, deflation.assumptions[0]).totalGoalUnpaidReal > 0.000001);
});

test("seeded model golden values retain shortages and quantiles on a fixed 24-month fixture", () => {
  const c = defaultGoalPlanningConfig(); c.horizonMonths = 24; c.paths = 12; c.goals[0].month = 24; c.goals[0].amount = 4000000; c.alternatives.deadlineShiftMonths = -1;
  const d = evaluateGoalPlanning(c).comparisons[0].distribution;
  assert.equal(d.anyGoalShortfallCount, 8); assert.equal(d.goals[0].shortfallCount, 8); assert.equal(d.firstGoalShortfallMedianMonth, 24);
  close(d.terminal.p10, 0); close(d.terminal.p50, 0); close(d.terminal.p90, 296728.9878852911);
  close(d.meanGoalUnpaidReal, 358749.2469058249); close(d.goals[0].p90UnpaidReal, 751943.5530891183);
  const shocks = planningShocks(0, 2, 3);
  [1.6264323079191505, 1.0509958430290807, -1.1843874013082385, -0.5844050185461717, -1.0935254739311109, 1.3675690837531533].forEach((v, i) => close(shocks[i], v, 1e-12));
});

test("assumption ids reject arrays, nonstrings, duplicates and missing entries; order is unrestricted", () => {
  const raw = () => JSON.parse(exportGoalPlanningConfig(config())) as { assumptions: Record<string, unknown>[] };
  for (const id of [["base"], [], { value: "base" }, { toString: null, valueOf: null }, null, 1, true]) {
    const c = raw(); c.assumptions[0].id = id;
    assert.ok(validateGoalPlanningConfig(c).some((error) => error.includes("前提id")));
    assert.throws(() => importGoalPlanningConfig(JSON.stringify(c)), /前提id/);
  }
  const allArrays = raw(); allArrays.assumptions.forEach((a) => { a.id = ["base"]; });
  assert.throws(() => importGoalPlanningConfig(JSON.stringify(allArrays)), /前提id/);
  const duplicate = raw(); duplicate.assumptions[1].id = "base";
  assert.throws(() => importGoalPlanningConfig(JSON.stringify(duplicate)), /前提id/);
  const missing = raw(); missing.assumptions.pop();
  assert.throws(() => importGoalPlanningConfig(JSON.stringify(missing)), /3前提/);
  const reordered = config(); reordered.assumptions.reverse();
  const imported = importGoalPlanningConfig(exportGoalPlanningConfig(reordered));
  assert.deepEqual(imported.assumptions.map((a) => a.id), ["favorable", "adverse", "base"]);
  const report = evaluateGoalPlanning(imported);
  assert.equal(new Set(report.comparisons.map((r) => r.id)).size, 12);
  assert.equal(report.comparisons.filter((r) => r.id === "current-base").length, 1);
});
