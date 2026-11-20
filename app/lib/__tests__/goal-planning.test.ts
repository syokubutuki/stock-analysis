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
  assert.throws(() => simulateGoalPlan(deflation, deflation.assumptions[0]), /計算精度|計算可能/);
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

test("360/600-month real equality never becomes a false all-path shortage, even at large capital", () => {
  for (const months of [360, 600]) for (const capital of [30000000, 1e12]) {
    const c = config(months); c.initial.amount = capital;
    c.assumptions = c.assumptions.map((a) => ({ ...a, cashReturn: 0.01, inflation: 0.01 }));
    c.goals = [{ id: "equal", label: "同じ購買力", month: months, amount: capital, basis: "real" }];
    const r = evaluateGoalPlanning(c).comparisons[0];
    // Independent identity: B0*(1+r)^(H/12)/(1+pi)^(H/12) = B0 when r=pi.
    assert.equal(r.deterministic.totalGoalUnpaidReal, 0);
    assert.equal(r.deterministic.firstGoalShortfallMonth, null);
    assert.equal(r.deterministic.goals[0].shortfall, false);
    assert.equal(r.distribution.anyGoalShortfallCount, 0); assert.equal(r.distribution.goals[0].shortfallCount, 0);
    assert.ok(r.deterministic.terminalReal < 1e-12);
  }
});
test("nominal equality remains funded after 600 inflation conversions; exact monthly root retains capital", () => {
  const c = config(600); c.initial.amount = 1e12;
  c.assumptions[0].inflation = 0.01;
  c.goals = [{ id: "nominal", label: "名目固定", month: 600, amount: 1e12, basis: "nominal" }];
  assert.equal(simulateGoalPlan(c, c.assumptions[0]).totalGoalUnpaidReal, 0);
  const exact = config(12); exact.initial.amount = 1000; exact.assumptions[0].cashReturn = 2.138428376721;
  const r = simulateGoalPlan(exact, exact.assumptions[0]);
  // 1.1^12=3.138428376721, a terminating-decimal perfect 12th power.
  assert.ok(Math.abs(r.points[1].nominal - 1100) < 1e-10);
  assert.ok(Math.abs(r.terminalReal - 3138.428376721) < 1e-10);
});
test("genuine two-micro-yen shortfall survives long real conversion and same-month splitting", () => {
  const c = config(600); c.initial.amount = 30000000;
  c.assumptions = c.assumptions.map((a) => ({ ...a, cashReturn: 0.01, inflation: 0.01 }));
  c.goals = [{ id: "tiny", label: "実不足", month: 600, amount: 30000000.000002, basis: "real" }];
  const r = evaluateGoalPlanning(c).comparisons[0];
  assert.ok(Math.abs(r.deterministic.totalGoalUnpaidReal - 0.000002) < 1e-15);
  assert.equal(r.distribution.anyGoalShortfallCount, 8); assert.equal(r.distribution.goals[0].shortfallCount, 8);
  c.goals = [0, 1, 2].map((i) => ({ id: `${i}`, label: `${i}`, month: 600, amount: 10000000.000001, basis: "real" }));
  const split = simulateGoalPlan(c, c.assumptions[0]);
  assert.ok(Math.abs(split.totalGoalUnpaidReal - 0.000003) < 1e-15);
  assert.ok(split.goals.every((g) => g.shortfall));
  const reversed = { ...c, goals: [...c.goals].reverse() };
  assert.deepEqual([...simulateGoalPlan(reversed, reversed.assumptions[0]).goals].sort((a, b) => a.id.localeCompare(b.id)), split.goals);
});
test("one-year cash boundary aborts the full report; nearby amounts retain all four paths", () => {
  const c = config(12); c.paths = 4; c.initial.amount = 100;
  c.assumptions.forEach((a) => { a.cashReturn = 0.01; });
  c.goals = [{ id: "edge", label: "12月支出", month: 12, amount: 101.000001, basis: "nominal" }];
  // 100 × 1.01 = 101 exactly. The 12th root needed by the monthly ledger is inexact.
  assert.throws(() => simulateGoalPlan(c, c.assumptions[0]), /12月の支出合計.*判定境界.*確定できません/);
  assert.throws(() => evaluateGoalPlanning(c), /判定境界.*試算全体.*不足割合/);
  for (const [amount, expectedCount] of [[101.00000099999, 0], [101.00000100001, 4]]) {
    c.goals[0].amount = amount;
    const report = evaluateGoalPlanning(c);
    assert.equal(report.modelVersion, "goal-planning-v1.2"); assert.equal(report.config.version, 1);
    for (const row of report.comparisons) {
      assert.equal(row.distribution.count, 4); assert.equal(row.distribution.anyGoalShortfallCount, expectedCount);
      assert.equal(row.distribution.goals[0].shortfallCount, expectedCount);
      assert.equal(row.deterministic.terminalReal, 0); close(row.deterministic.goals[0].paidNominal, 101);
    }
  }
});
test("real boundary uses the uncertainty of CPI even when the nominal gap is exact", () => {
  const c = config(12); c.initial.amount = 100;
  c.assumptions[0].inflation = -0.5;
  c.goals = [{ id: "real-edge", label: "実質境界", month: 12, amount: 100.0000005, basis: "nominal" }];
  // CPI is 0.5 at month 12. The exact nominal gap is half a micro-yen.
  assert.throws(() => simulateGoalPlan(c, c.assumptions[0]), /12月の支出合計.*判定境界/);
  for (const [amount, expected] of [[100.00000049999, false], [100.00000050001, true]] as const) {
    c.goals[0].amount = amount;
    assert.equal(simulateGoalPlan(c, c.assumptions[0]).goals[0].shortfall, expected);
  }
  // One definitely violated bound decides the OR, even when the other bound straddles equality.
  c.assumptions[0].cashReturn = 0.01; c.goals[0].amount = 101.000001;
  assert.equal(simulateGoalPlan(c, c.assumptions[0]).goals[0].shortfall, true); // real gap = 2 µJPY
  c.assumptions[0].cashReturn = 0; c.assumptions[0].inflation = 0.5; c.goals[0].amount = 100.0000015;
  assert.equal(simulateGoalPlan(c, c.assumptions[0]).goals[0].shortfall, true); // nominal gap = 1.5 µJPY
  c.goals[0].amount = 100.000001;
  assert.equal(simulateGoalPlan(c, c.assumptions[0]).goals[0].shortfall, false); // exact nominal equality, real safely below
});
test("combine simultaneous nominal and real goals before classifying a one-micro-yen gap", () => {
  const c = config(12); c.initial.amount = 100;
  c.assumptions[0].cashReturn = c.assumptions[0].inflation = 0.01;
  c.goals = [{ id: "nominal", label: "名目", month: 12, amount: 50.500001, basis: "nominal" },
    { id: "real", label: "実質", month: 12, amount: 50, basis: "real" }];
  // Total due is 50.500001 + (50 × 1.01). Each individual share of the unpaid amount is below tolerance.
  assert.throws(() => evaluateGoalPlanning(c), /12月の支出合計.*判定境界/);
  c.goals.reverse();
  assert.throws(() => simulateGoalPlan(c, c.assumptions[0]), /12月の支出合計.*判定境界/);
  c.goals[1].amount = 50.500002;
  const result = simulateGoalPlan(c, c.assumptions[0]);
  assert.ok(result.goals.every((g) => g.shortfall)); close(result.totalGoalUnpaidReal, 0.000002 / 1.01, 1e-14);
  close(result.goals.reduce((sum, g) => sum + g.paidNominal, 0), 101);
});
test("monthly fees classify both nominal and real boundary errors, independently of goals", () => {
  const c = config(1); c.initial.amount = 100; c.monthlyFixedFee = 100.000001;
  c.assumptions[0].cashReturn = 1e-30;
  // The true month-end balance exceeds 100 by less than one input decimal place at this magnitude.
  assert.throws(() => evaluateGoalPlanning(c), /1月の費用合計.*判定境界.*不足割合/);
  for (const [fee, expected] of [[100.00000099999, false], [100.00000100001, true]] as const) {
    c.monthlyFixedFee = fee;
    const path = simulateGoalPlan(c, c.assumptions[0]);
    assert.equal(path.firstFeeShortfallMonth === 1, expected); assert.equal(path.firstGoalShortfallMonth, null);
  }
  const deflation = config(12); deflation.initial.amount = 0; deflation.monthlyFixedFee = 0.0000005;
  deflation.assumptions[0].inflation = -0.5;
  assert.throws(() => evaluateGoalPlanning(deflation), /12月の費用合計.*判定境界/);
});
test("exact unit factors, terminating products and exact real conversion retain equality", () => {
  const unit = config(1); unit.initial.amount = 100; unit.monthlyFixedFee = 100.000001;
  unit.stockWeight = 0.5; unit.alternatives.stockWeight = 0.5;
  assert.equal(evaluateGoalPlanning(unit).comparisons[0].distribution.feeShortfallCount, 0);
  const exact = config(12); exact.initial.amount = 1000; exact.assumptions[0].cashReturn = 2.138428376721;
  exact.goals = [{ id: "exact", label: "完全12乗", month: 12, amount: 3138.428377721, basis: "nominal" }];
  // 1000 × 1.1^12 = 3138.428376721, and each monthly product is exact on the grid.
  assert.equal(simulateGoalPlan(exact, exact.assumptions[0]).goals[0].shortfall, false);
  const real = config(1); real.assumptions[0].inflation = -0.999755859375; // 0.5^12 - 1
  real.goals = [{ id: "exact-real", label: "実質等号", month: 1, amount: 1000.0000005, basis: "nominal" }];
  assert.equal(simulateGoalPlan(real, real.assumptions[0]).goals[0].shortfall, false);
  const adjacent = config(0); adjacent.initial.amount = 0;
  adjacent.goals = [{ id: "micro", label: "許容値", month: 0, amount: 1e-6, basis: "nominal" },
    { id: "unit", label: "最小格子", month: 0, amount: 1e-30, basis: "nominal" }];
  assert.equal(simulateGoalPlan(adjacent, adjacent.assumptions[0]).firstGoalShortfallMonth, 0);
  adjacent.initial.amount = 1e-30;
  assert.equal(simulateGoalPlan(adjacent, adjacent.assumptions[0]).firstGoalShortfallMonth, null);
});

test("unrepresentable positive amounts, factors, and inadequate deflation precision abort explicitly", () => {
  const c = config(1); c.initial.amount = 1e-31;
  assert.throws(() => simulateGoalPlan(c, c.assumptions[0]), /計算精度/);
  c.initial.amount = 1; assert.throws(() => simulateGoalPlan(c, c.assumptions[0], [1e-31]), /計算精度/);
  const deflation = config(600); deflation.initial.amount = 1e12; deflation.assumptions[0].inflation = -0.5;
  assert.throws(() => simulateGoalPlan(deflation, deflation.assumptions[0]), /計算精度/);
});

test("mixed money bases, portfolio growth, costs and same-month goals match 100-digit independent Decimal", () => {
  // Python Decimal(precision=100), independent 12th powers and a cash-flow ledger.
  const references = [
    { basis: "nominal" as const, nominal: 131792.318728229509, real: 125441.826273151228, fees: 3437.915079994765, contributions: 8296.08, payments: [100, 1234.56, 500, 1281.25, 5000] },
    { basis: "real" as const, nominal: 131727.174125531367, real: 125379.820702468880, fees: 3439.326865794185, contributions: 8495.599386321630, payments: [100, 1249.896737110710, 500, 1281.25, 5253.125] },
  ];
  for (const expected of references) {
    const c = config(24); c.initial.amount = 123456.789; c.monthlyContribution = { amount: 345.67, basis: expected.basis };
    c.stockWeight = 0.6; c.annualFee = 0.012; c.monthlyFixedFee = 12.34;
    c.assumptions[0] = { id: "base", stockReturn: 0.07, stockVolatility: 0, cashReturn: 0.01, inflation: 0.025 };
    c.goals = [[0, 100, "nominal"], [6, 1234.56, expected.basis], [12, 500, "nominal"], [12, 1250, "real"], [24, 5000, expected.basis]].map(([month, amount, basis], i) => ({ id: `${i}`, label: `${i}`, month: month as number, amount: amount as number, basis: basis as "nominal" | "real" }));
    const r = simulateGoalPlan(c, c.assumptions[0]);
    const absolute = (actual: number, target: number) => assert.ok(Math.abs(actual - target) < 2e-8, `${actual} != ${target}`);
    absolute(r.points[24].nominal, expected.nominal); absolute(r.terminalReal, expected.real);
    absolute(r.points.reduce((sum, p) => sum + p.feePaidNominal, 0), expected.fees);
    absolute(r.points.reduce((sum, p) => sum + p.contributionNominal, 0), expected.contributions);
    r.goals.forEach((g, i) => absolute(g.paidNominal, expected.payments[i]));
    const gross = 0.6 * 1.07 ** (1 / 12) + 0.4 * 1.01 ** (1 / 12);
    for (let month = 1; month <= 24; month++) {
      const p = r.points[month], before = r.points[month - 1].nominal;
      const withdrawals = r.goals.filter((g) => g.month === month).reduce((sum, g) => sum + g.paidNominal, 0);
      absolute((before + p.contributionNominal) * gross - p.feePaidNominal - withdrawals, p.nominal);
    }
    assert.equal(r.totalGoalUnpaidReal, 0); assert.equal(r.totalFeeUnpaidReal, 0);
  }
});
test("real tiny fee shortage is retained and fee payments still conserve nominal money", () => {
  const c = config(1); c.initial.amount = 100; c.monthlyFixedFee = 100.000002;
  c.goals = [{ id: "after-fee", label: "費用後", month: 1, amount: 100, basis: "nominal" }];
  const r = simulateGoalPlan(c, c.assumptions[0]);
  assert.ok(Math.abs(r.totalFeeUnpaidReal - 0.000002) < 1e-15);
  assert.equal(r.points[1].feePaidNominal, 100); assert.equal(r.goals[0].paidNominal, 0); assert.equal(r.terminalReal, 0);
});
