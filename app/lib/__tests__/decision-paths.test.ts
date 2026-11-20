import { test } from "node:test";
import assert from "node:assert/strict";
import { buildDecisionSnapshot, type DecisionContext } from "../decision-context";
import { buildDecisionPaths, observeDecisionPath, pathBlockInterval, pathDistance, pathFeatures, selectNonOverlapping, type PathCandidate } from "../decision-paths";
import type { StockData } from "../types";
import { assertGolden } from "./helpers/golden";

const now = new Date("2030-01-01T00:00:00Z");
function stock(count = 302): StockData {
  return { ticker: "7203.T", name: "合成", currency: "JPY", prices: Array.from({ length: count }, (_, i) => ({ time: new Date(Date.UTC(2020, 0, 1 + i)).toISOString().slice(0, 10), close: 100 + i, open: 100 + i, high: 102 + i, low: 98 + i, volume: 1000 })), dataQuality: { repaired: [], suspects: [] } };
}
const source = stock();
const context: DecisionContext = { version: 1, ticker: source.ticker, market: "JP", asOf: source.prices[301].time, historicalRange: "10y", horizon: 10, thesisStart: source.prices[297].time, lossThreshold: -0.05 };
function snapshot(data = source, ctx = context) { const value = buildDecisionSnapshot(data, ctx, now); if (!value.ok) assert.fail(value.error); return value; }
function candidate(index: number, elapsed = 0): PathCandidate { return { id: source.prices[index].time, originDate: source.prices[index - elapsed].time, decisionDate: source.prices[index].time, originIndex: index - elapsed, decisionIndex: index, features: { returnPct: 0, volatilityPct: 0 }, distance: { return: 0, volatility: 0, joint: 0 } }; }
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-10, `${actual} != ${expected}`);

test("S03 H10/k4=残り6: 同じ期間・判断終値基準・末尾打切りと各stepの分母", () => {
  const result = buildDecisionPaths(snapshot(), context);
  assert.equal(result.status, "ready"); assert.equal(result.mode, "elapsed"); assert.equal(result.elapsed, 4); assert.equal(result.remaining, 6);
  const baseline = result.groups[0];
  assert.deepEqual(baseline.counts, { candidates: 301, featureEligible: 281, matched: 281, overlapExcluded: 240, adopted: 41, complete: 40, censored: 1 });
  assert.deepEqual(baseline.bands.map((b) => b.n), [41, 41, 40, 40, 40, 40, 40]);
  assert.deepEqual(baseline.paths.map((p) => p.candidate.decisionIndex), Array.from({ length: 41 }, (_, i) => 20 + 7 * i));
  const tail = baseline.paths.at(-1)!;
  assert.equal(tail.availableSteps, 1); assert.equal(tail.finalPct, null); assert.equal(tail.complete, false);
  assert.equal(tail.firstPassage.outcome, "censored"); assert.equal(tail.recovery.status, "censored");
  assert.equal(baseline.terminal.n, 40); assert.equal(baseline.adversePartial.n, 1); assert.equal(baseline.bands[0].q50, 0);
  near(result.current!.returnPct, 100 * (401 / 397 - 1));
  const independentFinals = Array.from({ length: 40 }, (_, i) => 600 / (120 + 7 * i));
  near(baseline.terminal.mean!, independentFinals.reduce((a, b) => a + b, 0) / 40);
  near(baseline.terminal.median!, (independentFinals[19] + independentFinals[20]) / 2);
  for (const group of result.groups) { assert.equal(group.paths[0].requestedSteps, 6); assert.equal(group.paths[0].priceBasis.close, 120); assert.equal(group.paths[0].origin.time, source.prices[16].time); assert.equal(group.paths[0].decision.time, source.prices[20].time); }
});

test("S03 境界 k0 / kH / k>H / 起点不明: 自動延長・不明の0補完なし", () => {
  for (const [start, expected, remaining] of [[undefined, "ready", 10], [291, "at-horizon", 0], [290, "past-horizon", 0], [-1, "unknown-origin", null]] as const) {
    const ctx = { ...context, thesisStart: start === undefined ? undefined : start < 0 ? "2010-01-01" : source.prices[start].time };
    const result = buildDecisionPaths(snapshot(source, ctx), ctx);
    assert.equal(result.status, expected); assert.equal(result.remaining, remaining);
    if (expected !== "ready") assert.deepEqual(result.groups, []);
    else { assert.equal(result.mode, "start"); assert.equal(result.elapsed, 0); near(result.current!.returnPct, 100 * (401 / 396 - 1)); }
  }
});

test("S03 特徴の黄金値と独立SD検算: k日目当日既知・必要21終値・固定距離境界", () => {
  const prices = source.prices;
  const value = pathFeatures(prices, 30, 4)!;
  near(value.returnPct, 100 * (130 / 126 - 1));
  const returns: number[] = [];
  for (let i = 11; i <= 30; i++) returns.push(Math.log((100 + i) / (99 + i)));
  const average = returns.reduce((a, b) => a + b, 0) / 20;
  const sd = Math.sqrt(returns.map((x) => (x - average) ** 2).reduce((a, b) => a + b, 0) / 19);
  near(value.volatilityPct, 100 * Math.sqrt(252) * sd);
  assertGolden(value.returnPct, 3.174603175);
  assert.equal(pathFeatures(prices, 19, 4), null); assert.equal(pathFeatures(prices, 20, 21), null);
  assert.deepEqual(pathDistance({ returnPct: -5, volatilityPct: 20 }, { returnPct: 0, volatilityPct: 30 }), { return: 1, volatility: 1, joint: 1 });
  assert.ok(pathDistance({ returnPct: -5.1, volatilityPct: 20 }, { returnPct: 0, volatilityPct: 30 }).joint > 1);
  const changedKnown = structuredClone(prices); changedKnown[30].close *= 0.8;
  assert.notDeepEqual(pathFeatures(changedKnown, 30, 4), value);
});

test("S03 候補dより後の価格/OHLC/出来高変更: 当該特徴・一致・採用不変、評価だけ変化", () => {
  const original = buildDecisionPaths(snapshot(), context);
  const changed = structuredClone(source), d = 48;
  for (let i = d + 1; i <= d + 6; i++) { changed.prices[i].close *= 0.5; changed.prices[i].open *= 9; changed.prices[i].high *= 11; changed.prices[i].low *= 0.1; changed.prices[i].volume *= 20; }
  const after = buildDecisionPaths(snapshot(changed), context);
  assert.deepEqual(original.current, after.current); // The current query's own input is held fixed.
  assert.deepEqual(original.candidates.filter((c) => c.decisionIndex <= d), after.candidates.filter((c) => c.decisionIndex <= d));
  for (let i = 0; i < original.groups.length; i++) {
    const oldPath = original.groups[i].paths.find((p) => p.candidate.decisionIndex === d)!;
    const newPath = after.groups[i].paths.find((p) => p.candidate.decisionIndex === d)!;
    assert.ok(oldPath && newPath); assert.deepEqual(oldPath.candidate, newPath.candidate); assert.notEqual(oldPath.finalPct, newPath.finalPct);
  }
});

test("S03 asOf後を改変・追加しても全結果不変: 取得診断/sourceは計算に使わない", () => {
  const extended = stock(340), first = buildDecisionPaths(snapshot(extended), context);
  for (let i = 302; i < extended.prices.length; i++) { extended.prices[i].close = i % 2 ? 0 : 1e8; extended.prices[i].open = -1; extended.prices[i].volume = 0; }
  extended.dataQuality = { repaired: [], suspects: [] };
  const s = snapshot(extended), second = buildDecisionPaths(s, context);
  assert.equal(s.basis.eligiblePrices.length, 302); assert.equal(s.coverage.receivedCount, 340);
  assert.deepEqual(second, first);
  assert.ok(first.groups.flatMap((g) => g.paths).every((p) => p.availableEnd <= context.asOf));
});

test("S03 重複除外は予定時間だけ: 打切りの成功/失敗や入力順に依存しない", () => {
  const c = [candidate(20), candidate(26), candidate(27), candidate(28), candidate(300)];
  const selection = selectNonOverlapping(c, 6);
  assert.deepEqual(selection.adopted.map((p) => p.decisionIndex), [20, 27, 300]);
  assert.deepEqual(selection.excluded, [c[1].id, c[3].id]);
  assert.deepEqual(selectNonOverlapping([...c].reverse(), 6), selection);
  const s = snapshot();
  assert.equal(observeDecisionPath(s, selection.adopted.at(-1)!, 6, -5, 5).complete, false);
});

test("S03 回復の2時計・終値先着・未到達と打切り: 日中上下接触を断定しない", () => {
  const make = (closes: number[], horizon = closes.length - 1) => {
    const data = stock(30 + closes.length);
    closes.forEach((close, i) => { data.prices[30 + i] = { ...data.prices[30 + i], close, high: 1000, low: 1 }; });
    const ctx = { ...context, asOf: data.prices.at(-1)!.time, thesisStart: undefined };
    return observeDecisionPath(snapshot(data, ctx), candidate(30), horizon, -5, 5);
  };
  const recovered = make([100, 95, 90, 100]);
  assert.deepEqual(recovered.recovery, { status: "recovered", firstDeclineStep: 1, stepFromDecision: 3, waitAfterDecline: 2 });
  near(recovered.adversePct, -10); assert.deepEqual(recovered.firstPassage, { outcome: "lower", step: 1 });
  assert.equal(make([100, 100, 101, 102]).firstPassage.outcome, "not-reached");
  assert.equal(make([100, 100, 101, 102]).recovery.status, "not-declined");
  assert.equal(make([100, 95, 90]).recovery.status, "unrecovered");
  assert.deepEqual(make([100, 105, 90]).firstPassage, { outcome: "upper", step: 1 });
  const censored = make([100, 95], 3);
  assert.equal(censored.recovery.status, "censored"); assert.equal(censored.finalPct, null); assert.equal(censored.firstPassage.outcome, "lower");
});

test("S03 閾値単位・識別子・OHLC能力をS04へ保持、入力を変えない", () => {
  const input = structuredClone(source), before = structuredClone(input);
  const result = buildDecisionPaths(snapshot(input), context, 7);
  assert.equal(result.lowerThresholdPct, -5); assert.equal(result.upperThresholdPct, 7);
  assert.match(result.settingsId, /lossThreshold=-0.05/); assert.match(result.settingsId, /upperPct=7/); assert.match(result.settingsId, /circular3/); assert.match(result.settingsId, /seed=20261031/);
  const path = result.groups[0].paths[0];
  assert.equal(path.priceBasis.kind, "decision-close"); assert.equal(path.priceBasis.returnUnit, "percent"); assert.equal(path.ohlc.openExecution, "unverified"); assert.equal(path.ohlc.allObservedRowsValid, true);
  assert.deepEqual(input, before);
  assert.throws(() => buildDecisionPaths(snapshot(), { ...context, lossThreshold: undefined }));
  for (const upper of [0, -1, NaN, Infinity, 1001]) assert.throws(() => buildDecisionPaths(snapshot(), context, upper));
  const flat = structuredClone(source); flat.prices = flat.prices.map((p) => ({ ...p, open: p.close, high: p.close, low: p.close, volume: 0 }));
  assert.equal(buildDecisionPaths(snapshot(flat), context).groups[0].paths[0].ohlc.openExecution, "unavailable");
  const substituted = structuredClone(source); substituted.prices[22].missingQuoteFields = ["open"];
  assert.equal(buildDecisionPaths(snapshot(substituted), context).groups[0].paths[0].ohlc.allObservedRowsValid, false);
  const invalid = structuredClone(source); invalid.prices[22].open = NaN;
  assert.equal(buildDecisionPaths(snapshot(invalid), context).groups[0].paths[0].ohlc.allObservedRowsValid, false);
});

test("S03 無効終値除外・薄い0/1件・計算窓不足・全同値・年別集中", () => {
  const invalid = structuredClone(source); invalid.prices[10].close = 0;
  assert.equal(snapshot(invalid).basis.excludedInvalidClose, 1);
  assert.equal(buildDecisionPaths(snapshot(invalid), context).elapsed, 4);
  const flat = stock(23); flat.prices = flat.prices.map((p) => ({ ...p, close: 100 }));
  const ctx = { ...context, asOf: flat.prices.at(-1)!.time, thesisStart: undefined, horizon: 1 };
  const one = buildDecisionPaths(snapshot(flat, ctx), ctx).groups[0];
  assert.equal(one.terminal.n, 1); assert.equal(one.terminal.median, 0); assert.equal(one.terminal.belowFraction, 0); assert.equal(one.bands[0].n, 1);
  assert.deepEqual(one.years, [{ year: "2020", adopted: 1, complete: 1, censored: 0 }]);
  const twenty = stock(20), shortCtx = { ...ctx, asOf: twenty.prices.at(-1)!.time };
  assert.equal(buildDecisionPaths(snapshot(twenty, shortCtx), shortCtx).status, "insufficient-current");
  const twentyOne = stock(21), zeroCtx = { ...ctx, asOf: twentyOne.prices.at(-1)!.time };
  const zero = buildDecisionPaths(snapshot(twentyOne, zeroCtx), zeroCtx).groups[0];
  assert.equal(zero.paths.length, 0); assert.equal(zero.terminal.median, null); assert.equal(zero.bands[0].q50, null); assert.ok(zero.interval.reason);
});

test("S03 ブロック区間の再現性・標本不足非表示・完了例だけ・固定黄金値", () => {
  const paths = buildDecisionPaths(snapshot(), context).groups[0].paths;
  const interval = pathBlockInterval(paths, -5);
  assert.equal(interval.completeCount, 40); assert.equal(interval.nonOverlappingBlocks, 13); assert.equal(interval.reason, null);
  assert.deepEqual(pathBlockInterval(paths, -5), interval);
  assert.deepEqual(pathBlockInterval(paths.filter((p) => p.complete), -5), interval);
  const small = pathBlockInterval(paths.slice(0, 29), -5);
  assert.equal(small.meanPct, null); assert.equal(small.lossFraction, null); assert.match(small.reason!, /保証ではありません/);
  assert.deepEqual(interval.lossFraction, [0, 0]);
  assert.ok(interval.meanPct![0] < 3 && interval.meanPct![1] > 2);
  // Independently reproduced in Python; a nonconstant loss fraction exercises both targets.
  const varied = paths.filter((p) => p.complete).map((p, i) => ({ ...p, finalPct: (i % 7 - 3) * 2 }));
  const golden = pathBlockInterval(varied, -5);
  near(golden.meanPct![0], -1.47625); near(golden.meanPct![1], 1.15);
  assert.deepEqual(golden.lossFraction, [0.05, 0.225]);
  assert.deepEqual(pathBlockInterval([...varied].reverse(), -5), golden);
});

test("S03 3条件の感度: 独立Pythonの候補/採用/完了件数と終端平均", () => {
  const data = structuredClone(source);
  data.prices = data.prices.map((p, i) => ({ ...p, close: 100 * Math.exp(0.0005 * i + (0.02 + (i % 80) / 1000) * Math.sin(i / 7) + 0.01 * Math.sin(i)) }));
  const result = buildDecisionPaths(snapshot(data), context);
  assert.deepEqual(result.groups.map((g) => [g.counts.matched, g.counts.adopted, g.counts.complete]), [[281, 41, 40], [259, 39, 39], [258, 38, 37], [240, 37, 37]]);
  near(result.current!.returnPct, -0.38937038408012326);
  near(result.current!.volatilityPct, 12.43865364852918);
  near(result.groups[0].terminal.mean!, 0.1001463738983499);
  assert.equal(result.groups[0].paths.at(-1)!.complete, false);
  assert.notDeepEqual(result.groups[1].paths.map((p) => p.candidate.id), result.groups[2].paths.map((p) => p.candidate.id));
});


test("S03 有限正価格でも計算範囲超過は全体numerical-error、分母を減らさずNaNを描画しない", () => {
  const data = stock(42);
  data.prices = data.prices.map((p, i) => ({ ...p, close: i < 21 ? 1e-300 : 1e300 }));
  const ctx = { ...context, asOf: data.prices.at(-1)!.time, thesisStart: undefined, horizon: 4 };
  const result = buildDecisionPaths(snapshot(data, ctx), ctx);
  assert.equal(result.status, "numerical-error"); assert.deepEqual(result.groups, []);
  assert.match(result.reason!, /分母や事例を選別し直さず/);
  const safe = structuredClone(data); safe.prices = safe.prices.map((p) => ({ ...p, close: 1e300 }));
  const safeResult = buildDecisionPaths(snapshot(safe, ctx), ctx);
  assert.equal(safeResult.status, "ready"); assert.equal(safeResult.groups[0].terminal.n, safeResult.groups[0].counts.complete);
  assert.equal(safeResult.groups[0].terminal.mean, 0);
  const currentOverflow = structuredClone(data); currentOverflow.prices[41].close = 1e-300;
  assert.equal(buildDecisionPaths(snapshot(currentOverflow, ctx), ctx).status, "numerical-error");
  const paths = buildDecisionPaths(snapshot(), context).groups[0].paths;
  assert.throws(() => pathBlockInterval(paths.map((p) => ({ ...p, complete: true, finalPct: Infinity })), -5));
  assert.throws(() => pathBlockInterval(paths.map((p) => ({ ...p, complete: true, finalPct: 1e308 })), -5));
});

test("R01 終端・先着・区間は境界を含み、極小の非ゼロと平坦な0%を区別する", () => {
  const measure = (finalClose: number, lower = -10, upper = 10) => {
    const data = stock(22);
    data.prices = data.prices.map((p, i) => ({ ...p, close: i === 21 ? finalClose : 100 }));
    const ctx = { ...context, asOf: data.prices[21].time, horizon: 1, thesisStart: undefined, lossThreshold: lower / 100 };
    return buildDecisionPaths(snapshot(data, ctx), ctx, upper).groups[0];
  };
  const tie = measure(90);
  assert.equal(tie.terminal.belowFraction, 1);
  assert.equal(tie.paths[0].firstPassage.outcome, "lower");
  assert.deepEqual(pathBlockInterval(Array(30).fill(tie.paths[0]), -10).lossFraction, [1, 1]);
  const miss = measure(90.00001);
  assert.equal(miss.terminal.belowFraction, 0);
  assert.equal(miss.paths[0].firstPassage.outcome, "not-reached");
  const flat = measure(100, -1e-12, 1e-12);
  assert.equal(flat.terminal.belowFraction, 0);
  assert.equal(flat.paths[0].firstPassage.outcome, "not-reached");
  assert.equal(measure(110).paths[0].firstPassage.outcome, "upper");
});
