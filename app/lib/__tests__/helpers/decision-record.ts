import { buildDecisionSnapshot, type DecisionContext } from "../../decision-context";
import { withComparisonLoss } from "../../decision-navigation";
import { buildDecisionPaths } from "../../decision-paths";
import { buildDecisionPolicies, DEFAULT_POLICY_SETTINGS } from "../../decision-policies";
import { buildHistoryPopulation, POPULATION_VERSION } from "../../decision-population";
import { DECISION_RECORD_VERSION, freezeDecision, freezePaths, freezePopulationResult, snapshotInputId, type DecisionRecordInput } from "../../decision-records";
import type { StockData } from "../../types";
export const freezeTime = new Date("2026-06-08T03:00:00.000Z");
export function recordFixture(horizon = 6, lossThreshold?: number): { input: DecisionRecordInput; stock: StockData } {
  const prices = []; const date = new Date("2025-12-01T00:00:00Z"); let i = 0;
  while (date.toISOString().slice(0, 10) <= "2026-06-05") { if (date.getUTCDay() !== 0 && date.getUTCDay() !== 6) { const close = 100 + 0.05 * i + 3 * Math.sin(i / 4); prices.push({ time: date.toISOString().slice(0, 10), open: close - 0.1, high: close + 1, low: close - 1, close, volume: 1000 + i }); i++; } date.setUTCDate(date.getUTCDate() + 1); }
  const stock: StockData = { ticker: "7203.T", name: "合成固定系列", currency: "JPY", prices, dataQuality: { repaired: [], suspects: [] } };
  const context: DecisionContext = { version: 1, ticker: stock.ticker, market: "JP", asOf: "2026-06-08", historicalRange: "10y", horizon, ...(lossThreshold !== undefined ? { lossThreshold } : {}) };
  const snapshot = buildDecisionSnapshot(stock, context, freezeTime); if (!snapshot.ok) throw new Error(snapshot.error);
  const view = { mode: "history", indicator: "return-5", universe: "core30", threshold: "-5" };
  const population = buildHistoryPopulation(snapshot, context, "return-5", -5);
  const paths = buildDecisionPaths(snapshot, withComparisonLoss(context));
  const policies = buildDecisionPolicies(snapshot, withComparisonLoss(context), DEFAULT_POLICY_SETTINGS, "return");
  const frozen = freezeDecision(snapshot, context, { ...view, condition: "return" }, freezePaths(paths, snapshot, "displayed-S03", freezeTime.toISOString(), "return"), policies, { version: POPULATION_VERSION, context, view, basisId: snapshotInputId(snapshot), displayedAt: freezeTime.toISOString(), source: "/decision/population", result: freezePopulationResult(population), dataQuality: stock.dataQuality! }, freezeTime.toISOString());
  return { stock, input: { id: crypto.randomUUID(), version: DECISION_RECORD_VERSION, clientCreatedAt: freezeTime.toISOString(), origin: "online-attempt", thesis: { kind: "rebound", title: "固定の反発仮説", reason: "判断時の反発条件を検討", nextFact: "下落率と期限を確認", acquisitionPrice: null }, choice: "defer", rejected: ["hold", "half"], rejectionReason: "比較して見送り", conditions: [{ metric: "deadline" }, { metric: "return-below", threshold: -10 }], frozen } };
}
