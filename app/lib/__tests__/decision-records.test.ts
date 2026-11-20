import test from "node:test";
import assert from "node:assert/strict";
import { canonicalDecisionJson, decisionReceipt, decisionPathBandCoverage, decisionRecordForwardStatus, freezeDecision, freezePaths, inspectDecisionRecord, validateDecisionRecord, validateDecisionAmendment, validateSavedDecisionRecord, type DecisionRecord } from "../decision-records";
import { buildDecisionPolicies, DEFAULT_POLICY_SETTINGS, decisionPolicySettingsId } from "../decision-policies";
import { buildDecisionPaths } from "../decision-paths";
import { withComparisonLoss } from "../decision-navigation";
import { buildDecisionSnapshot } from "../decision-context";
import { recordFixture, freezeTime } from "./helpers/decision-record";
const clone = <T>(v: T): T => structuredClone(v);
test("凍結は元条件と既定仮定を分け、実表示値・選択群と無条件・共通分母を維持", () => {
  const { input } = recordFixture(); const f = input.frozen;
  assert.equal(validateDecisionRecord(input, freezeTime), true); assert.equal(f.context.lossThreshold, undefined); assert.equal(f.comparisonLoss.source, "comparison-default"); assert.equal(f.comparisonLoss.value, -0.05);
  assert.deepEqual(f.paths!.groups.map((g) => g.id), ["unconditional", "return"]); assert.equal(f.population.status, "observed"); assert.equal(f.policies!.caseCount, f.policies!.counts.executable);
  assert.equal("cases" in f.policies!, false); assert.ok(JSON.stringify(input).length < 50000);
  assert.equal(f.paths!.groups[0].terminal.belowFraction, 0); assert.equal(f.paths!.groups[0].terminal.n, 16);
});
test("enum配列・必須の欠落・未来時刻・負母数・不正確率を保存前に拒否", () => {
  const { input } = recordFixture();
  const mutations: ((v: Record<string, unknown>) => void)[] = [v => { v.choice = ["hold"]; }, v => { v.origin = ["online-attempt"]; }, v => { (v.thesis as Record<string, unknown>).kind = ["rebound"]; }, v => { v.rejected = [["hold"]]; }, v => { delete (v.frozen as Record<string, unknown>).basis; }, v => { v.clientCreatedAt = "2099-01-01T00:00:00.000Z"; }, v => { (v.frozen as Record<string, unknown>).dataQuality = {}; }, v => { v.ownerId = crypto.randomUUID(); }];
  for (const mutate of mutations) { const v = clone(input) as unknown as Record<string, unknown>; mutate(v); assert.equal(validateDecisionRecord(v, freezeTime), false); }
  const bad = clone(input); bad.frozen.paths!.groups[0].terminal.belowFraction = 1.1; assert.equal(validateDecisionRecord(bad, freezeTime), false);
  const missing = clone(input); delete (missing.frozen.policies!.summaries[0] as unknown as Record<string, unknown>).lossPrecisionReason; assert.equal(validateDecisionRecord(missing, freezeTime), false);
  const count = clone(input); count.frozen.policies!.summaries[0].n++; assert.equal(validateDecisionRecord(count, freezeTime), false);
});
test("固定価格条件で想定内・前提変化・期限・未確認・待機を区別し、元を変更しない", () => {
  const { input, stock } = recordFixture(2); const original = canonicalDecisionJson(input);
  const record: DecisionRecord = { input, receipt: decisionReceipt(input, "direct", freezeTime), amendments: [] };
  assert.equal(inspectDecisionRecord(record, stock, freezeTime).status, "waiting");
  const next = clone(stock), close = input.frozen.basis.lastClose;
  next.prices.push({ time: "2026-06-08", open: close, high: close, low: close * .97, close: close * .97, volume: 1000 });
  assert.equal(inspectDecisionRecord(record, next, new Date("2026-06-09T03:00Z")).status, "within");
  next.prices[stock.prices.length].close = close * .90;
  assert.equal(inspectDecisionRecord(record, next, new Date("2026-06-09T03:00Z")).status, "suspected-change");
  next.prices[stock.prices.length].close = close; next.prices.push({ ...next.prices.at(-1)!, time: "2026-06-09" });
  assert.equal(inspectDecisionRecord(record, next, new Date("2026-06-10T03:00Z")).status, "deadline");
  const financial = clone(record); financial.input.conditions.push({ metric: "fundamental-unconfirmed", fact: "利益成長" });
  assert.equal(inspectDecisionRecord(financial, { ...next, prices: next.prices.slice(0, -1) }, new Date("2026-06-09T03:00Z")).status, "insufficient");
  assert.equal(canonicalDecisionJson(input), original);
});
test("履歴の改訂・欠落・同日足欠落は前向き成功へ昇格しない", () => {
  const { input, stock } = recordFixture(); const record: DecisionRecord = { input, receipt: decisionReceipt(input, "direct", freezeTime), amendments: [] };
  const changed = clone(stock); changed.prices[changed.prices.length - 2].close++;
  const result = inspectDecisionRecord(record, changed, new Date("2026-06-10T03:00Z")); assert.equal(result.status, "insufficient"); assert.match(result.forward.reasons.join(), /履歴/);
  const missing = clone(stock); missing.prices.splice(-2, 1); assert.equal(inspectDecisionRecord(record, missing, freezeTime).status, "insufficient");
  const skipped = clone(stock); skipped.prices.push({ ...stock.prices.at(-1)!, time: "2026-06-09" });
  const future = inspectDecisionRecord(record, skipped, new Date("2026-06-10T03:00Z")); assert.equal(future.forward.status, "pending"); assert.match(future.forward.reasons.join(), /欠測/);
  const same = clone(stock); same.prices.push({ ...stock.prices.at(-1)!, time: "2026-06-08" }); assert.equal(inspectDecisionRecord(record, same, new Date("2026-06-09T03:00Z")).forward.status, "excluded");
});
test("未取得予測・過去asOf・ローカル出自を前向きへ格上げしない", () => {
  const { input } = recordFixture(); assert.equal(decisionReceipt(input, "direct", freezeTime).timing.status, "pending-first-future-observation");
  assert.equal(decisionReceipt(input, "recovery", freezeTime).origin, "local-import");
  assert.equal(decisionReceipt(input, "direct", new Date("2026-06-09T03:00Z")).timing.status, "excluded");
  const missing = clone(input); missing.frozen.paths = null; missing.frozen.policies = null; missing.frozen.comparisonLoss = { value: null, unit: "return-fraction", source: "unavailable" };
  assert.equal(decisionReceipt(missing, "direct", freezeTime).timing.status, "excluded"); assert.equal(validateDecisionRecord(missing, freezeTime), true);
});
test("追記・応答の不正な必須値は受け付けない", () => {
  const { input } = recordFixture(); const a = { id: crypto.randomUUID(), recordId: input.id, clientCreatedAt: freezeTime.toISOString(), note: "次を確認", nextFact: "期限", inspection: null };
  assert.equal(validateDecisionAmendment(a, freezeTime), true); assert.equal(validateDecisionAmendment({ ...a, inspection: {} }, freezeTime), false);
  assert.equal(validateSavedDecisionRecord({ input, receipt: null, amendments: [] }, freezeTime), true); assert.equal(validateSavedDecisionRecord({ input, receipt: {} }, freezeTime), false);
});

test("実表示Aの数値は再取得Bで埋めず未確認にし、凍結Aは不変", () => {
  const { input, stock } = recordFixture(); const f = input.frozen; assert.equal(f.population.status, "observed"); if (f.population.status !== "observed") return;
  const before = canonicalDecisionJson(f); const changed = structuredClone(stock); changed.prices[0].volume++;
  const snapshot = buildDecisionSnapshot(changed, f.context, freezeTime); assert.equal(snapshot.ok, true); if (!snapshot.ok) return;
  const next = freezeDecision(snapshot, f.context, f.population.display.view, null, null, f.population.display, freezeTime.toISOString());
  assert.equal(next.population.status, "unconfirmed"); assert.equal(canonicalDecisionJson(f), before);
});
test("精度不足のnullと新旧policy版を保存し、未知版を拒否", () => {
  const { input } = recordFixture(6, -1e-15); assert.equal(validateDecisionRecord(input, freezeTime), true); assert.equal(input.frozen.policies!.summaries[0].lossFraction, null); assert.match(input.frozen.policies!.summaries[0].lossPrecisionReason!, /精度/);
  const newer = structuredClone(input); newer.frozen.policies!.modelVersion = "policies-v1"; newer.frozen.policies!.settingsId = decisionPolicySettingsId(newer.frozen.policies!.context, newer.frozen.paths!.settingsId, newer.frozen.policies!.condition, newer.frozen.policies!.settings, "policies-v1"); assert.equal(validateDecisionRecord(newer, freezeTime), true);
  (newer.frozen.policies as unknown as Record<string, unknown>).modelVersion = "unknown"; assert.equal(validateDecisionRecord(newer, freezeTime), false);
});

test("10y先頭の自然脱落は点検窓が一致すれば点検継続、元予測を変えない", () => {
  const { input, stock } = recordFixture(); const original = canonicalDecisionJson(input); const record: DecisionRecord = { input, receipt: decisionReceipt(input, "direct", freezeTime), amendments: [] };
  const rolling = structuredClone(stock); rolling.prices.shift(); rolling.prices.push({ ...stock.prices.at(-1)!, time: "2026-06-08" });
  const result = inspectDecisionRecord(record, rolling, new Date("2026-06-09T03:00Z")); assert.equal(result.status, "within"); assert.match(result.forward.reasons.join(), /全履歴一致は未確認/); assert.equal(result.forward.status, "excluded"); assert.equal(canonicalDecisionJson(input), original);
  const changed = structuredClone(rolling); changed.prices[changed.prices.length - 3].volume++; assert.equal(inspectDecisionRecord(record, changed, new Date("2026-06-09T03:00Z")).status, "insufficient");
  const missing = structuredClone(rolling); missing.prices.splice(-3, 1); assert.equal(inspectDecisionRecord(record, missing, new Date("2026-06-09T03:00Z")).status, "insufficient");
  const reversed = structuredClone(rolling); reversed.prices.reverse(); assert.equal(inspectDecisionRecord(record, reversed, new Date("2026-06-09T03:00Z")).status, "insufficient");
  const legacy = structuredClone(record); delete legacy.input.frozen.inspectionBasis; assert.equal(inspectDecisionRecord(legacy, rolling, new Date("2026-06-09T03:00Z")).status, "insufficient");
});

test("未同期でも遡及/端末作成/予測不足を前向き採点対象にしない", () => {
  const { input, stock } = recordFixture(); const local = structuredClone(input); local.origin = "retrospective";
  const record: DecisionRecord = { input: local, receipt: null, amendments: [] };
  assert.equal(inspectDecisionRecord(record, stock, freezeTime).forward.status, "excluded");
  local.origin = "local-created"; assert.equal(inspectDecisionRecord(record, stock, freezeTime).forward.status, "excluded");
  local.origin = "online-attempt"; local.frozen.paths = null; assert.equal(inspectDecisionRecord(record, stock, freezeTime).forward.status, "excluded");
  assert.equal(input.frozen.paths!.target.kind, "terminal-close-return"); assert.equal(input.frozen.paths!.target.operator, "lte"); assert.deepEqual(input.frozen.paths!.target.bandQuantiles, [0.1, 0.9]);
});

test("R1/R6/R2520の全step n/分位を保存し、0件をnullのまま保持", () => {
  for (const horizon of [1, 6, 2520]) {
    const { input } = recordFixture(horizon); assert.equal(validateDecisionRecord(input, freezeTime), true); const paths = input.frozen.paths!;
    for (const group of paths.groups) { assert.equal(group.bands.length, horizon + 1); assert.equal(decisionPathBandCoverage(paths, group).status, "complete"); for (const band of group.bands.filter((b) => b.n === 0)) assert.deepEqual([band.q10, band.q50, band.q90], [null, null, null]); }
    assert.ok(JSON.stringify(input).length < 500000);
  }
});
test("旧endpointだけの正本は読めるがpartialを明示し欠けたstepを補完しない", () => {
  const { input } = recordFixture(); const paths = input.frozen.paths!; delete paths.bandsCoverage; for (const group of paths.groups) group.bands = group.bands.filter((b) => b.step === 0 || b.step === paths.remaining); const before = canonicalDecisionJson(input);
  assert.equal(validateDecisionRecord(input, freezeTime), true); assert.deepEqual(decisionPathBandCoverage(paths, paths.groups[0]), { status: "partial", storedSteps: 2, expectedSteps: 7 }); assert.equal(canonicalDecisionJson(input), before);
  paths.bandsCoverage = "all-steps"; assert.equal(validateDecisionRecord(input, freezeTime), false);
});
test("一覧の未同期遡及/端末作成も前向き対象外、元の任意価格/期限/条件は正本に残る", () => {
  const { input } = recordFixture(); input.origin = "retrospective"; input.thesis.acquisitionPrice = 123.456; const record: DecisionRecord = { input, receipt: null, amendments: [] };
  assert.equal(decisionRecordForwardStatus(record), "excluded"); assert.equal(JSON.parse(JSON.stringify(record)).input.thesis.acquisitionPrice, 123.456); assert.equal(input.conditions[0].metric, "deadline"); assert.deepEqual(input.conditions[1], { metric: "return-below", threshold: -10 });
});

function flatRecord(bars = 62, horizon = 1, costBps = 10) {
  const { input, stock } = recordFixture(horizon);
  stock.prices = stock.prices.slice(-bars).map((row) => ({ ...row, open: 100, high: 101, low: 99, close: 100, volume: 1000 }));
  const context = input.frozen.context, snapshot = buildDecisionSnapshot(stock, context, freezeTime); if (!snapshot.ok) throw new Error(snapshot.error);
  const comparison = withComparisonLoss(context), paths = buildDecisionPaths(snapshot, comparison), policies = buildDecisionPolicies(snapshot, comparison, { ...DEFAULT_POLICY_SETTINGS, costBps }, "return");
  input.frozen = freezeDecision(snapshot, context, { condition: "return" }, freezePaths(paths, snapshot, "S04-path-calculation", freezeTime.toISOString(), "return"), policies, null, freezeTime.toISOString());
  return input;
}
test("62営業日R1費用10bpsの21例: 最悪と平均の丸め逆転を正当な記録として受理", () => {
  const input = flatRecord(), summary = input.frozen.policies!.summaries[0];
  assert.equal(summary.n, 21); assert.equal(summary.worstAdversePct, -0.10000000000000009); assert.equal(summary.meanAdversePct, -0.10000000000000012);
  assert.equal(validateDecisionRecord(input, freezeTime), true);
  const broken = clone(input); broken.frozen.policies!.summaries[0].worstAdversePct = summary.meanAdversePct! + 0.01; assert.equal(validateDecisionRecord(broken, freezeTime), false);
});
test("平坦な固定系列80組の正当な費用後要約を受理し、明確な逆転は拒否", () => {
  let count = 0;
  for (const bars of [42, 62, 82, 102]) for (const horizon of [1, 2, 3, 6]) for (const costBps of [0, 1, 10, 20, 100]) {
    const input = flatRecord(bars, horizon, costBps); assert.equal(validateDecisionRecord(input, freezeTime), true, `${bars}/${horizon}/${costBps}`);
    const broken = clone(input); broken.frozen.policies!.summaries[0].worstAdversePct = broken.frozen.policies!.summaries[0].meanAdversePct! + 0.01; assert.equal(validateDecisionRecord(broken, freezeTime), false); count++;
  }
  assert.equal(count, 80);
});
test("平均/割合の区間の順序は単位を合わせ丸め誤差だけ許容、0境界と明確な逆転は拒否", () => {
  const input = flatRecord(42, 1, 0); input.frozen.paths!.groups[0].interval.meanPct = [-0.10000000000000009, -0.10000000000000012]; input.frozen.paths!.groups[0].interval.lossFraction = [0.5000000000000001, 0.5];
  assert.equal(validateDecisionRecord(input, freezeTime), true);
  const mean = clone(input); mean.frozen.paths!.groups[0].interval.meanPct = [-0.09, -0.1]; assert.equal(validateDecisionRecord(mean, freezeTime), false);
  const fraction = clone(input); fraction.frozen.paths!.groups[0].interval.lossFraction = [0.5000001, 0.5]; assert.equal(validateDecisionRecord(fraction, freezeTime), false);
  const zero = clone(input); zero.frozen.paths!.groups[0].interval.meanPct = [1e-15, 0]; assert.equal(validateDecisionRecord(zero, freezeTime), false);
});
