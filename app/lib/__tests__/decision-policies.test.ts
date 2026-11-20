import { test } from "node:test";
import assert from "node:assert/strict";
import { buildDecisionSnapshot, type DecisionContext } from "../decision-context";
import { buildDecisionPaths, type DecisionPath } from "../decision-paths";
import { buildDecisionPolicies, DEFAULT_POLICY_SETTINGS, policyContentId, policyReentrySignal, policyTerminalTradable, policyTradable, simulateDecisionPolicy, validatePolicySettings, type PolicyId, type PolicySettings } from "../decision-policies";
import type { PricePoint, StockData } from "../types";
import { chartQuotePrice } from "../chart-quote";
import { assertGolden } from "./helpers/golden";

const now = new Date("2030-01-01T00:00:00Z");
const settings: PolicySettings = { ...DEFAULT_POLICY_SETTINGS, initialCapital: 100, costBps: 0, reentryRule: "previous" };
const ids: PolicyId[] = ["hold", "half", "cash", "reenter"];
const near = (a: number, b: number, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} != ${b}`);
function rows(closes: number[], opens = closes): PricePoint[] {
  return closes.map((close, i) => ({ time: new Date(Date.UTC(2020, 0, i + 1)).toISOString().slice(0, 10), close, open: opens[i], high: Math.max(close, opens[i]) + 1, low: Math.min(close, opens[i]) - 1, volume: 1000 }));
}
function path(closes: number[], opens = closes): DecisionPath {
  const prices = rows(closes, opens), decision = prices[0];
  return { candidate: { id: decision.time, originDate: decision.time, decisionDate: decision.time, originIndex: 0, decisionIndex: 0, features: { returnPct: 0, volatilityPct: 0 }, distance: { return: 0, volatility: 0, joint: 0 } }, priceBasis: { kind: "decision-close", close: decision.close, currency: "JPY", returnUnit: "percent" }, origin: decision, decision, requestedSteps: prices.length - 1, availableSteps: prices.length - 1, availableStart: decision.time, availableEnd: prices.at(-1)!.time, complete: true, prices, pathPct: closes.map((c) => 100 * (c / closes[0] - 1)), ohlc: { allObservedRowsValid: true, syntheticOrUnavailable: false, openExecution: "unverified" }, finalPct: 0, adversePct: 0, recovery: { status: "not-declined", firstDeclineStep: null, stepFromDecision: null, waitAfterDecline: null }, firstPassage: { outcome: "not-reached", step: null } };
}
function source(count = 122, price = 100): StockData { return { ticker: "7203.T", name: "固定合成", currency: "JPY", prices: rows(Array(count).fill(price)), dataQuality: { repaired: [], suspects: [] } }; }
function setup(data = source(), changes: Partial<DecisionContext> = {}) {
  const context: DecisionContext = { version: 1, ticker: data.ticker, market: "JP", asOf: data.prices.at(-1)!.time, historicalRange: "10y", horizon: 10, thesisStart: data.prices.at(-5)!.time, lossThreshold: -.05, ...changes };
  const snapshot = buildDecisionSnapshot(data, context, now); if (!snapshot.ok) assert.fail(snapshot.error);
  return { context, snapshot };
}

test("取得元で欠けた寄りを同日終値で執行せず、次の実始値へ順延する", () => {
  const quote = { close: [100, 105, 84], open: [100, null, 80], high: [101, 110, 87], low: [99, 95, 79], volume: [100, 100, 100] };
  const p = path(quote.close);
  p.prices = p.prices.map((row, index) => chartQuotePrice(row.time, quote, index)!);
  const missing = p.prices[1];
  assert.equal(missing.open, 105);
  assert.deepEqual(missing.missingQuoteFields, ["open"]);
  const cash = simulateDecisionPolicy(p, settings, "cash");
  assert.deepEqual(cash.orders[0].deferredSteps, [1]);
  assert.equal(cash.points[1].openingEquityBeforeActions, null);
  assert.equal(cash.orders[0].executedStep, 2);
  assert.equal(cash.finalCapital, 80);
  assert.equal(policyTerminalTradable(missing), true);

  for (const field of ["high", "low"] as const) {
    const row = chartQuotePrice(missing.time, { ...quote, [field]: undefined }, 0)!;
    assert.deepEqual(row.missingQuoteFields, [field]);
    assert.equal(policyTradable(row), false);
    assert.equal(policyTerminalTradable(row), false);
  }
  const genuine = chartQuotePrice(missing.time, { ...quote, open: quote.close }, 1)!;
  assert.equal(genuine.open, genuine.close);
  assert.equal(policyTradable(genuine), true);
  assert.equal(genuine.missingQuoteFields, undefined);
  const adjusted = chartQuotePrice(missing.time, quote, 1, [50, 52.5, 42])!;
  assert.equal(adjusted.open, 52.5);
  assert.deepEqual(adjusted.missingQuoteFields, ["open"]);
});

test("S04 平坦・費用0は全方針で資本一致、過去購入費用なし", () => {
  const p = path([100, 100, 100, 100]);
  for (const id of ids) {
    const run = simulateDecisionPolicy(p, settings, id);
    near(run.finalCapital, 100); near(run.fees, 0); near(run.returnPct, 0);
    assert.equal(run.points[0].shares, 1); assert.equal(run.points[0].cash, 0); assert.equal(run.points.at(-1)!.shares, 0);
    assert.ok(run.orders.every((o) => o.executedStep !== 0));
  }
  assert.deepEqual(ids.map((id) => simulateDecisionPolicy(p, settings, id).tradeCount), [1, 2, 1, 3]);
});

test("S04 平坦1%費用の黄金値: 売却・費用込み買付・共通清算の回数と代金", () => {
  const p = path([100, 100, 100, 100]), s = { ...settings, costBps: 100 };
  const [hold, half, cash, reenter] = ids.map((id) => simulateDecisionPolicy(p, s, id));
  near(hold.finalCapital, 99); near(half.finalCapital, 99); near(cash.finalCapital, 99);
  // Independent cash ledger: 100*(1-.01)/(1+.01)*(1-.01).
  const expected = 100 * .99 / 1.01 * .99;
  near(reenter.finalCapital, expected); assertGolden(reenter.finalCapital, 97.03960396);
  near(reenter.fees, 100 - expected); near(reenter.orders[1].shares, .99 / 1.01);
  near(reenter.tradedNotional, 100 + 99 / 1.01 + 99 / 1.01);
  near(half.orders[0].notional, 50); near(half.orders[1].notional, 50); near(hold.turnover, 1);
  assert.deepEqual([hold.tradeCount, half.tradeCount, cash.tradeCount, reenter.tradeCount], [1, 2, 1, 3]);
});

test("S04 上昇・下落・gap: 初期数量は判断終値、4方針が最初の同じ窓を負う", () => {
  for (const [closes, expected] of [[[100, 110, 120], [120, 115, 110]], [[100, 90, 80], [80, 85, 90]]] as const) {
    const runs = ids.slice(0, 3).map((id) => simulateDecisionPolicy(path([...closes]), settings, id));
    runs.forEach((run, i) => near(run.finalCapital, expected[i]));
  }
  const p = path([100, 90, 100, 110], [100, 80, 95, 105]);
  const runs = ids.map((id) => simulateDecisionPolicy(p, { ...settings, reentryRule: "rise", reentryThresholdPct: 0 }, id));
  runs.forEach((r) => near(r.points[1].openingEquityBeforeActions!, 80));
  near(runs[0].finalCapital, 110); near(runs[1].finalCapital, 95); near(runs[2].finalCapital, 80);
  near(runs[3].finalCapital, 80 / 105 * 110);
  assert.equal(runs[3].orders[1].signalStep, 2); assert.equal(runs[3].orders[1].executedStep, 3);
});

test("S04 資金保存・50%買付・不足資金の借入なし、入力を変更しない", () => {
  const p = path([100, 110, 90, 120], [100, 80, 95, 100]), before = structuredClone(p);
  const run = simulateDecisionPolicy(p, { ...settings, costBps: 100, reentryFraction: .5 }, "reenter");
  const sell = 80 * .99, buyBudget = sell * .5, qty = buyBudget / 1.01 / 95;
  near(run.orders[1].shares, qty); near(run.points[2].cash, sell - buyBudget);
  near(run.finalCapital, sell - buyBudget + qty * 120 * .99);
  for (const point of run.points) { assert.ok(point.cash >= 0 && point.shares >= 0); near(point.equity, point.cash + point.shares * point.close); }
  const buy = run.orders[1]; near(buy.notional + buy.fee, buyBudget);
  assert.deepEqual(p, before);
});

test("S04 寄りの欠損/不整合/出来高0は順延、closeで埋めない", () => {
  const p = path([100, 80, 95, 100, 110]); p.prices[1].volume = 0; p.prices[3].open = NaN;
  const run = simulateDecisionPolicy(p, settings, "reenter");
  assert.deepEqual(run.orders[0].deferredSteps, [1]); assert.equal(run.orders[0].executedStep, 2); near(run.orders[0].price!, 95);
  assert.equal(run.orders[1].signalStep, 2); assert.deepEqual(run.orders[1].deferredSteps, [3]); assert.equal(run.orders[1].executedStep, 4);
  near(run.orders[1].price!, 110); near(run.finalCapital, 95);
  const impossible = { ...p.prices[4], high: 50 }; assert.equal(policyTradable(impossible), false);
});

test("S04 全寄り欠損は初期売却未執行、残株だけ同じ終端引けで清算", () => {
  const p = path([100, 90, 80, 110]); p.prices.slice(1).forEach((row) => { row.open = NaN; });
  assert.equal(policyTerminalTradable(p.prices[3]), true);
  for (const id of ids) {
    const run = simulateDecisionPolicy(p, settings, id); near(run.finalCapital, 110);
    assert.equal(run.tradeCount, 1);
    if (id !== "hold") { assert.equal(run.orders[0].status, "unfilled"); assert.deepEqual(run.orders[0].deferredSteps, [1, 2, 3]); near(run.points[2].shares, 1); near(run.points[2].cash, 0); }
  }
  const pending = path([100, 100, 100, 100]); pending.prices[2].open = NaN; pending.prices[3].open = NaN;
  const reentry = simulateDecisionPolicy(pending, settings, "reenter");
  assert.equal(reentry.reentryStatus, "unfilled"); assert.equal(reentry.orders[1].signalStep, 1); assert.equal(reentry.orders[1].executedStep, null);
  near(reentry.points.at(-1)!.cash, 100); near(reentry.points.at(-1)!.shares, 0);
});

test("S04 R1・期限末・受付期限: 翌日を捏造せず、受付と執行の締切を分離", () => {
  const one = simulateDecisionPolicy(path([100, 110]), settings, "reenter");
  assert.equal(one.reentryStatus, "no-signal"); assert.equal(one.orders.length, 1);
  const lastOnly = simulateDecisionPolicy(path([100, 90, 90, 120]), { ...settings, reentryRule: "rise", reentryThresholdPct: 15 }, "reenter");
  assert.equal(lastOnly.reentryStatus, "no-signal");
  const late = simulateDecisionPolicy(path([100, 90, 110, 120]), { ...settings, reentryRule: "rise", reentryThresholdPct: 5, signalDeadline: 1 }, "reenter");
  assert.equal(late.reentryStatus, "no-signal");
  const pending = path([100, 110, 110, 120]); pending.prices[2].volume = 0;
  const run = simulateDecisionPolicy(pending, { ...settings, signalDeadline: 1 }, "reenter");
  assert.equal(run.orders[1].signalStep, 1); assert.equal(run.orders[1].executedStep, 3);
});

test("S04 再参入のinclusive境界・真の未到達: ±10/15%の丸めを区別", () => {
  assert.equal(policyReentrySignal({ ...settings, reentryRule: "fall", reentryThresholdPct: -10 }, 100, 100, 90), true);
  assert.equal(policyReentrySignal({ ...settings, reentryRule: "rise", reentryThresholdPct: 15 }, 100, 100, 115), true);
  assert.equal(policyReentrySignal({ ...settings, reentryRule: "fall", reentryThresholdPct: -10 }, 100, 100, 90.000001), false);
  assert.equal(policyReentrySignal({ ...settings, reentryRule: "rise", reentryThresholdPct: 15 }, 100, 100, 114.999999), false);
});

test("S04 未知の将来で判断を変えない: 既知信号後のopen/高安/出来高変更は執行だけに効く", () => {
  const p = path([100, 110, 115, 120]), altered = structuredClone(p);
  altered.prices[2].open = 200; altered.prices[2].high = 201; altered.prices[2].low = 100; altered.prices[2].volume = 8000;
  const first = simulateDecisionPolicy(p, settings, "reenter"), after = simulateDecisionPolicy(altered, settings, "reenter");
  assert.equal(first.orders[1].signalStep, after.orders[1].signalStep); assert.equal(first.orders[1].scheduledStep, after.orders[1].scheduledStep);
  assert.deepEqual(first.points.slice(0, 2), after.points.slice(0, 2)); assert.notEqual(first.finalCapital, after.finalCapital);
});

test("S04 回復の2時計・未回復・未下落、平坦29の丸めは架空下落にしない", () => {
  const recovered = simulateDecisionPolicy(path([100, 95, 90, 100]), settings, "hold");
  assert.deepEqual(recovered.recovery, { status: "recovered", firstDeclineStep: 1, stepFromDecision: 3, waitAfterDecline: 2 }); near(recovered.adversePct, -10);
  assert.equal(simulateDecisionPolicy(path([100, 95, 90]), settings, "hold").recovery.status, "unrecovered");
  const flat = path([29, 29, 29, 29]);
  for (const id of ids) assert.equal(simulateDecisionPolicy(flat, { ...settings, initialCapital: 1e6 }, id).recovery.status, "not-declined");
  assert.equal(simulateDecisionPolicy(path([29, 28.9999999, 29]), { ...settings, initialCapital: 1e6 }, "hold").recovery.status, "recovered");
});

test("S04 S03同一群・H10/k4/R6、採用/完了/共通計算可能と全方針の分母", () => {
  const { snapshot, context } = setup(); const paths = buildDecisionPaths(snapshot, context, 7), selected = paths.groups.find((g) => g.id === "joint")!;
  const result = buildDecisionPolicies(snapshot, context, settings, "joint", 7);
  assert.equal(result.remaining, 6); assert.equal(result.elapsed, 4); assert.equal(result.upperThresholdPct, 7); assert.equal(result.lowerThresholdPct, -5);
  assert.deepEqual(result.cases.map((c) => c.id), selected.paths.filter((p) => p.complete).map((p) => p.candidate.id));
  assert.equal(result.counts.adopted, selected.counts.adopted); assert.equal(result.counts.censored, selected.counts.censored);
  result.summaries.forEach((s) => { assert.equal(s.n, result.counts.executable); near(s.meanPct!, 0); near(s.meanDifferencePct!, 0); });
  assert.equal(result.basis.currency, "JPY"); assert.equal(result.modelVersion, "policies-v1.1");
  assert.match(result.settingsId, /lossThreshold=-0.05/); assert.match(result.settingsId, /condition=joint/); assert.match(result.settingsId, /upperPct%3D7/);
});

test("S04 終端無取引/close-onlyは全方針共通除外、打切りを混ぜない", () => {
  const data = source(); const initial = setup(data), base = buildDecisionPaths(initial.snapshot, initial.context);
  const complete = base.groups.find((g) => g.id === "joint")!.paths.filter((p) => p.complete);
  data.prices[complete[0].candidate.decisionIndex + 6].volume = 0;
  const { snapshot, context } = setup(data), result = buildDecisionPolicies(snapshot, context, settings);
  assert.equal(result.counts.commonExcluded, 1); assert.equal(result.counts.executable, complete.length - 1);
  result.summaries.forEach((s) => assert.equal(s.n, complete.length - 1));
  const closed = source(); closed.prices.forEach((p) => { p.volume = 0; }); const all = setup(closed);
  const none = buildDecisionPolicies(all.snapshot, all.context, settings); assert.equal(none.status, "no-executable-cases"); assert.equal(none.counts.executable, 0);
  const fund = source(); fund.prices.forEach((p) => { p.open = p.high = p.low = p.close; p.volume = 0; }); const f = setup(fund);
  assert.equal(buildDecisionPolicies(f.snapshot, f.context, settings).status, "no-executable-cases");
});

test("S04 終端損失inclusive丸め: -10%ちょうどを損失割合に含める", () => {
  const data = source(), initial = setup(data), group = buildDecisionPaths(initial.snapshot, initial.context).groups.find((g) => g.id === "joint")!;
  const d = group.paths[0].candidate.decisionIndex;
  data.prices[d + 6] = { ...data.prices[d + 6], close: 90, low: 89, high: 101 };
  const { snapshot, context } = setup(data, { lossThreshold: -.1 });
  const result = buildDecisionPolicies(snapshot, context, settings);
  const n = result.counts.executable; near(result.summaries.find((s) => s.id === "hold")!.lossFraction!, 1 / n);
});

test("S04 凍結用IDはキー順に不変・価格/OHLC/出来高/通貨/設定を区別・asOf後は不変", () => {
  const data = source(), { snapshot, context } = setup(data), first = buildDecisionPolicies(snapshot, context, settings);
  const reordered = { ...snapshot, basis: { ...snapshot.basis, eligiblePrices: snapshot.basis.eligiblePrices.map((p) => ({ volume: p.volume, low: p.low, high: p.high, close: p.close, open: p.open, time: p.time })) } };
  const reorderedContext = { ...Object.fromEntries(Object.entries(context).reverse()) } as unknown as DecisionContext;
  assert.equal(buildDecisionPolicies(reordered, reorderedContext, settings).inputId, first.inputId);
  for (const key of ["open", "high", "low", "close", "volume"] as const) {
    const next = structuredClone(snapshot); next.basis.eligiblePrices[30][key] += .01;
    assert.notEqual(buildDecisionPolicies(next, context, settings).inputId, first.inputId);
  }
  assert.notEqual(buildDecisionPolicies({ ...snapshot, basis: { ...snapshot.basis, currency: "USD" } }, context, settings).inputId, first.inputId);
  assert.notEqual(buildDecisionPolicies(snapshot, context, { ...settings, costBps: 1 }).settingsId, first.settingsId);
  const extended = structuredClone(data); extended.prices.push({ ...data.prices.at(-1)!, time: "2021-01-01", open: -1, close: 1e9, volume: 0 });
  const s = buildDecisionSnapshot(extended, context, now); assert.ok(s.ok); assert.deepEqual(buildDecisionPolicies(s, context, settings), first);
  assert.equal(policyContentId({ a: 1, b: 2 }), policyContentId({ b: 2, a: 1 })); assert.notEqual(policyContentId({ p: NaN }), policyContentId({ p: Infinity }));
});

test("S04 入力の拒否と数値範囲: enumの型・上下・費用・不足/期限・overflow", () => {
  for (const bad of [{ costBps: -1 }, { costBps: Infinity }, { reentryFraction: 0 }, { reentryFraction: 2 }, { signalDeadline: .5 }, { reentryRule: ["rise"] as unknown as "rise" }, { reentryRule: "rise" as const, reentryThresholdPct: -1 }]) assert.ok(validatePolicySettings({ ...settings, ...bad }).length);
  for (const [start, expected] of [["2019-01-01", "unknown-origin"], ["2020-04-21", "insufficient-current"]] as const) {
    const data = expected === "insufficient-current" ? source(10) : source();
    const { snapshot, context } = setup(data, { thesisStart: start === "2020-04-21" ? undefined : start });
    assert.equal(buildDecisionPolicies(snapshot, context, settings).status, expected);
  }
  const tiny = source(122, 1e-310); tiny.prices.forEach((p) => { p.high = p.low = p.open = p.close; }); const t = setup(tiny);
  const overflow = buildDecisionPolicies(t.snapshot, t.context, { ...settings, initialCapital: 1e6 }); assert.equal(overflow.status, "numerical-error"); assert.equal(overflow.basis.initialShares, null); assert.deepEqual(overflow.cases, []);
  const huge = source(122, 1e300); huge.prices.forEach((p) => { p.high = p.low = p.open = p.close; }); const h = setup(huge);
  assert.equal(buildDecisionPolicies(h.snapshot, h.context, settings).status, "ready");
});


test("S04 S03 numerical-errorをそのまま表示、期間到達・超過を自動延長しない", () => {
  for (const [horizon, expected] of [[4, "at-horizon"], [3, "past-horizon"]] as const) {
    const { snapshot, context } = setup(source(), { horizon });
    const result = buildDecisionPolicies(snapshot, context, settings);
    assert.equal(result.status, expected); assert.equal(result.remaining, 0); assert.deepEqual(result.cases, []);
  }
  const data = source();
  data.prices.forEach((p, i) => { p.open = p.high = p.low = p.close = i < 60 ? 1e-300 : 1e300; });
  const { snapshot, context } = setup(data), result = buildDecisionPolicies(snapshot, context, settings);
  assert.equal(result.pathsStatus, "numerical-error"); assert.equal(result.status, "numerical-error"); assert.deepEqual(result.summaries, []);
  const huge = source(122, 1e300); huge.prices.forEach((p) => { p.open = p.high = p.low = p.close; });
  const h = setup(huge), underflow = buildDecisionPolicies(h.snapshot, h.context, { ...settings, initialCapital: 1e-300 });
  assert.equal(underflow.status, "numerical-error"); assert.equal(underflow.basis.initialShares, null);
});


test("S04 0をまたぐ極小閾値を許容差で到達させない、損失精度不足を明示", () => {
  assert.equal(policyReentrySignal({ ...settings, reentryRule: "rise", reentryThresholdPct: 1e-12 }, 100, 100, 100), false);
  assert.equal(policyReentrySignal({ ...settings, reentryRule: "fall", reentryThresholdPct: -1e-12 }, 100, 100, 100), false);
  assert.equal(policyReentrySignal({ ...settings, reentryRule: "rise", reentryThresholdPct: 1e-12 }, 100, 100, 99.99999999999999), false);
  assert.equal(policyReentrySignal({ ...settings, reentryRule: "fall", reentryThresholdPct: -1e-12 }, 100, 100, 100.00000000000001), false);
  const { snapshot, context } = setup(source(122, 29), { lossThreshold: -1e-14 });
  const result = buildDecisionPolicies(snapshot, context, { ...settings, initialCapital: 1e6 });
  assert.equal(result.status, "ready");
  result.summaries.forEach((s) => { assert.equal(s.lossFraction, null); assert.match(s.lossPrecisionReason!, /精度/); });
});


test("S04 費用込み1の予算×価格3の丸め境界で現金を増やさず負残高も作らない", () => {
  const p = path([100, 100, 3, 3], [100, 100 / .999, 3, 3]);
  const run = simulateDecisionPolicy(p, { ...settings, initialCapital: 1, costBps: 10 }, "reenter");
  const budget = run.points[1].cash, buy = run.orders[1];
  near(budget, 1); assert.ok(buy.notional + buy.fee <= budget);
  assert.equal(run.points[2].cash, budget - (buy.notional + buy.fee));
  assert.ok(run.points.every((point) => point.cash >= 0));
  const { snapshot, context } = setup();
  const unavailable = buildDecisionPolicies(snapshot, context, { ...settings, initialCapital: 1e-100, reentryFraction: 1e-300 });
  assert.equal(unavailable.status, "numerical-error"); assert.deepEqual(unavailable.cases, []);
});
