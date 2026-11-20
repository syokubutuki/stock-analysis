import { serializeDecisionContext, type DecisionContext } from "./decision-context";

/** Keep the population view as a setting, separately from the path population and its outcomes. */
export function populationViewParams(values: Readonly<Record<string, string>>): URLSearchParams {
  const params = new URLSearchParams();
  for (const key of ["mode", "indicator", "universe", "threshold", "composition", "compositionId"]) {
    if (values[key] !== undefined) params.set(key, values[key]);
  }
  return params;
}

export function decisionViewHref(context: DecisionContext, values: Readonly<Record<string, string>>, path = "/decision"): string {
  const params = serializeDecisionContext(context);
  for (const [key, value] of populationViewParams(values)) params.set(key, value);
  return `${path}?${params}`;
}

/** A missing user threshold stays missing on navigation; only the comparison uses this assumption. */
export const DEFAULT_COMPARISON_LOSS = -0.05;
export function withComparisonLoss(context: DecisionContext): DecisionContext {
  return context.lossThreshold === undefined ? { ...context, lossThreshold: DEFAULT_COMPARISON_LOSS } : context;
}
