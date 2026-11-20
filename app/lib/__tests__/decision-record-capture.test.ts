import test from "node:test";
import assert from "node:assert/strict";
import { capturePaths, displayedPaths } from "../decision-record-capture";
import { buildDecisionSnapshot } from "../decision-context";
import { buildDecisionPaths } from "../decision-paths";
import { withComparisonLoss } from "../decision-navigation";
import { recordFixture, freezeTime } from "./helpers/decision-record";
class SessionStorage { values = new Map<string, string>(); getItem(k: string) { return this.values.get(k) ?? null; } setItem(k: string, v: string) { this.values.set(k, v); } }
test("S03実表示joint→S04選択returnを実表示済みとしない", (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage"), storage = new SessionStorage();
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: storage }); t.after(() => { if (previous) Object.defineProperty(globalThis, "sessionStorage", previous); else Reflect.deleteProperty(globalThis, "sessionStorage"); });
  const { input, stock } = recordFixture(), context = input.frozen.context, snapshot = buildDecisionSnapshot(stock, context, freezeTime); if (!snapshot.ok) throw new Error(snapshot.error);
  const paths = buildDecisionPaths(snapshot, withComparisonLoss(context));
  capturePaths(context, snapshot, paths, "joint");
  const frozen = displayedPaths(context, snapshot, paths, "return");
  assert.equal(frozen.source, "S04-path-calculation"); assert.deepEqual(frozen.groups.map((g) => g.id), ["unconditional", "return"]);
  assert.equal(frozen.s03Display?.selectedGroupId, "joint"); assert.deepEqual(frozen.s03Display?.matchingGroupIds, ["unconditional"]);
});

test("同じS03群は無条件と選択群の全step実表示を保持し、群不明の旧sessionは計算由来", (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage"), storage = new SessionStorage(); Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: storage }); t.after(() => { if (previous) Object.defineProperty(globalThis, "sessionStorage", previous); else Reflect.deleteProperty(globalThis, "sessionStorage"); });
  const { input, stock } = recordFixture(), context = input.frozen.context, snapshot = buildDecisionSnapshot(stock, context, freezeTime); if (!snapshot.ok) throw new Error(snapshot.error); const paths = buildDecisionPaths(snapshot, withComparisonLoss(context));
  capturePaths(context, snapshot, paths, "return"); const same = displayedPaths(context, snapshot, paths, "return"); assert.equal(same.source, "displayed-S03"); assert.deepEqual(same.s03Display?.matchingGroupIds, ["unconditional", "return"]);
  for (const group of same.groups) assert.deepEqual(group.bands, paths.groups.find((g) => g.id === group.id)!.bands);
  const key = "decision-display:paths:v1", old = JSON.parse(storage.getItem(key)!); delete old.selectedGroupId; delete old.value.s03Display; storage.setItem(key, JSON.stringify(old)); const legacy = displayedPaths(context, snapshot, paths, "return"); assert.equal(legacy.source, "S04-path-calculation"); assert.equal(legacy.s03Display, null);
});
