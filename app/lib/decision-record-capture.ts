import { canonicalDecisionJson, freezePaths, freezePopulationResult, populationView, snapshotInputId, type DisplayedPopulation, type FrozenPaths } from "./decision-records";
import type { DecisionContext, DecisionSnapshot } from "./decision-context";
import { POPULATION_VERSION, type PopulationResult } from "./decision-population";
import { PATH_CONDITIONS, type PathCondition, type DecisionPathsResult } from "./decision-paths";
type Snapshot = Extract<DecisionSnapshot, { ok: true }>;
const POP = "decision-display:population:v1", PATH = "decision-display:paths:v1", DRAFT = "decision-display:draft:v1";
function put(key: string, value: unknown) { try { sessionStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; } }
function get<T>(key: string): T | null { try { return JSON.parse(sessionStorage.getItem(key) ?? "null"); } catch { return null; } }
export function capturePopulation(context: DecisionContext, values: Record<string, string>, snapshot: Snapshot, result: PopulationResult) {
  put(POP, { version: POPULATION_VERSION, context, view: populationView(values), basisId: snapshotInputId(snapshot), displayedAt: new Date().toISOString(), source: "/decision/population", result: freezePopulationResult(result), dataQuality: snapshot.source.dataQuality ?? null } satisfies DisplayedPopulation);
}
export function displayedPopulation(): DisplayedPopulation | null { return get(POP); }
export function capturePaths(context: DecisionContext, snapshot: Snapshot, result: DecisionPathsResult, selectedGroupId: PathCondition) {
  const value = freezePaths(result, snapshot, "displayed-S03", new Date().toISOString(), selectedGroupId);
  const groupIds = value.groups.map((g) => g.id);
  value.s03Display = { selectedGroupId, displayedGroupIds: groupIds, matchingGroupIds: groupIds, observedAt: value.observedAt };
  put(PATH, { context, selectedGroupId, value });
}
export function displayedPaths(context: DecisionContext, snapshot: Snapshot, result: DecisionPathsResult, selectedGroupId: PathCondition): FrozenPaths {
  const saved = get<{ context: DecisionContext; selectedGroupId?: PathCondition; value: FrozenPaths }>(PATH);
  const computed = freezePaths(result, snapshot, "S04-path-calculation", new Date().toISOString(), selectedGroupId);
  const matches = saved && typeof saved.selectedGroupId === "string" && Object.hasOwn(PATH_CONDITIONS, saved.selectedGroupId) && canonicalDecisionJson(saved.context) === canonicalDecisionJson(context) && saved.value?.inputId === snapshotInputId(snapshot) && saved.value?.settingsId === result.settingsId && Array.isArray(saved.value.groups);
  if (!matches) return { ...computed, s03Display: null };
  const displayed = saved.value.groups.filter((g) => g.id === "unconditional" || g.id === saved.selectedGroupId);
  const matching = computed.groups.filter((g) => displayed.some((old) => old.id === g.id));
  return { ...computed, ...(saved.selectedGroupId === selectedGroupId ? { source: "displayed-S03" as const, observedAt: saved.value.observedAt } : {}),
    groups: computed.groups.map((g) => displayed.find((old) => old.id === g.id) ?? g),
    s03Display: { selectedGroupId: saved.selectedGroupId!, displayedGroupIds: displayed.map((g) => g.id), matchingGroupIds: matching.map((g) => g.id), observedAt: saved.value.observedAt } };
}
export function storeDecisionDraft(value: unknown) { return put(DRAFT, value); }
export function loadDecisionDraft<T>(): T | null { return get(DRAFT); }
