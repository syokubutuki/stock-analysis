import { evaluateGoalPlanning, type GoalPlanningConfig } from "./goal-planning";
self.onmessage = (event: MessageEvent<GoalPlanningConfig>) => {
  try { self.postMessage({ ok: true, report: evaluateGoalPlanning(event.data) }); }
  catch (error) { self.postMessage({ ok: false, error: error instanceof Error ? error.message : "計算できませんでした。" }); }
};
export {};
