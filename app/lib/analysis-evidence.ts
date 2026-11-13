export const EVIDENCE_METHOD_LABELS = {
  descriptive: "記述統計（過去の観測）",
  "model-assumption": "モデル仮定による試算",
  "time-separated-validation": "時系列を分けた検証",
  "forward-record": "前向き記録",
} as const;
export interface AnalysisEvidence {
  method: keyof typeof EVIDENCE_METHOD_LABELS;
  statement: string;
  period?: { start: string; end: string };
  settingsId?: string;
  modelVersion?: string;
  sample?: { count: number; unit: string; dependence?: string };
  comparison?: string;
  /** Validation design is independent of whether the performance was good. */
  performance?: { status: "unmeasured" | "favorable" | "unfavorable" | "mixed" | "inconclusive"; description: string };
  recordLink?: { href: string; label: string };
  limitations: string[];
}
const PERFORMANCE_LABELS = { unmeasured: "未計測", favorable: "良好", unfavorable: "不良", mixed: "混在", inconclusive: "判断材料不足" };
/** Only supplied, grounded attributes become rows; absence is never a passing grade. */
export function evidenceDetails(evidence: AnalysisEvidence): { label: string; value: string }[] {
  const rows: { label: string; value: string }[] = [{ label: "方式", value: EVIDENCE_METHOD_LABELS[evidence.method] }];
  if (evidence.period) rows.push({ label: "対象期間", value: `${evidence.period.start}〜${evidence.period.end}` });
  if (evidence.settingsId) rows.push({ label: "条件識別子", value: evidence.settingsId });
  if (evidence.modelVersion) rows.push({ label: "設定・モデル版", value: evidence.modelVersion });
  if (evidence.sample) rows.push({ label: "標本", value: `${evidence.sample.count}${evidence.sample.unit}${evidence.sample.dependence ? `（${evidence.sample.dependence}）` : ""}` });
  if (evidence.comparison) rows.push({ label: "比較", value: evidence.comparison });
  if (evidence.performance) rows.push({ label: "成績の評価", value: `${PERFORMANCE_LABELS[evidence.performance.status]}：${evidence.performance.description}` });
  return rows;
}
