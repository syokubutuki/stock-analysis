/** Compare a measured percentage to a boundary, both in percentage points. */
export const RETURN_COMPARISON_EPSILON_PCT = 1e-10;

export function compareDecisionPercent(value: number, boundary: number): -1 | 0 | 1 {
  if (value === boundary) return 0;
  if (value !== 0 && boundary !== 0 && Math.sign(value) === Math.sign(boundary)) {
    const tolerance = Math.min(RETURN_COMPARISON_EPSILON_PCT, Math.abs(boundary) * 1e-12);
    if (Math.abs(value - boundary) <= tolerance) return 0;
  }
  return value < boundary ? -1 : 1;
}
