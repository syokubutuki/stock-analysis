import { canonicalDecisionJson, freezePaths, freezePopulationResult, populationView, snapshotInputId, type DisplayedPopulation, type FrozenPaths } from "./decision-records";
import type { DecisionContext, DecisionSnapshot } from "./decision-context";
import { POPULATION_VERSION, type PopulationResult } from "./decision-population";
import type { DecisionPathsResult } from "./decision-paths";
type Snapshot = Extract<DecisionSnapshot, { ok: true }>;
const POP = "decision-display:population:v1", PATH = "decision-display:paths:v1", DRAFT = "decision-display:draft:v1";
function put(key: string, value: unknown) { try { sessionStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; } }
function get<T>(key: string): T | null { try { return JSON.parse(sessionStorage.getItem(key) ?? "null"); } catch { return null; } }
export function capturePopulation(context: DecisionContext, values: Record<string, string>, snapshot: Snapshot, result: PopulationResult) {
  put(POP, { version: POPULATION_VERSION, context, view: populationView(values), basisId: snapshotInputId(snapshot), displayedAt: new Date().toISOString(), source: "/decision/population", result: freezePopulationResult(result), dataQuality: snapshot.source.dataQuality ?? null } satisfies DisplayedPopulation);
}
export function displayedPopulation(): DisplayedPopulation | null { return get(POP); }
export function capturePaths(context: DecisionContext, snapshot: Snapshot, result: DecisionPathsResult) { put(PATH, { context, value: freezePaths(result, snapshot, "displayed-S03") }); }
export function displayedPaths(context: DecisionContext, snapshot: Snapshot, result: DecisionPathsResult): FrozenPaths {
  const saved = get<{ context: DecisionContext; value: FrozenPaths }>(PATH);
  return saved && canonicalDecisionJson(saved.context) === canonicalDecisionJson(context) && saved.value.inputId === snapshotInputId(snapshot) && saved.value.settingsId === result.settingsId ? saved.value : freezePaths(result, snapshot, "S04-path-calculation");
}
export function storeDecisionDraft(value: unknown) { return put(DRAFT, value); }
export function loadDecisionDraft<T>(): T | null { return get(DRAFT); }
