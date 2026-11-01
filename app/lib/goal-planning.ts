/** Monthly JPY planning. No market data, tax, borrowing, or fitted probabilities. */
export const GOAL_PLANNING_VERSION = "goal-planning-v1";
export const MAX_PLANNING_BALANCE = 1e18;
/** Settlement classification only; actual payments/balances remain unrounded. */
export const PLANNING_SHORTFALL_TOLERANCE_JPY = 1e-6;
export type MoneyBasis = "nominal" | "real";
export interface PlanningMoney { amount: number; basis: MoneyBasis }
export interface PlanningGoal extends PlanningMoney { id: string; label: string; month: number }
export interface PlanningAssumption {
  id: "base" | "adverse" | "favorable";
  stockReturn: number;
  stockVolatility: number;
  cashReturn: number;
  inflation: number;
}
export interface GoalPlanningConfig {
  version: 1;
  currency: "JPY";
  horizonMonths: number;
  initial: PlanningMoney;
  monthlyContribution: PlanningMoney;
  monthlyFixedFee: number;
  annualFee: number;
  stockWeight: number;
  goals: PlanningGoal[];
  assumptions: PlanningAssumption[];
  alternatives: { contributionIncrease: number; deadlineShiftMonths: number; stockWeight: number };
  paths: number;
  seed: number;
  changeReason: string;
}
export interface PlanningPoint {
  month: number;
  nominal: number;
  real: number;
  contributionNominal: number;
  feePaidNominal: number;
  feeUnpaidReal: number;
  goalUnpaidReal: number;
}
export interface GoalPayment {
  id: string; label: string; month: number;
  dueNominal: number; paidNominal: number; unpaidNominal: number; unpaidReal: number;
}
export interface PlanningPath {
  points: PlanningPoint[];
  goals: GoalPayment[];
  terminalReal: number;
  totalGoalUnpaidReal: number;
  totalFeeUnpaidReal: number;
  firstGoalShortfallMonth: number | null;
  firstFeeShortfallMonth: number | null;
}
export interface PlanningDistribution {
  count: number;
  anyGoalShortfallCount: number;
  feeShortfallCount: number;
  firstGoalShortfallMedianMonth: number | null;
  terminal: { p10: number; p50: number; p90: number };
  meanGoalUnpaidReal: number;
  meanFeeUnpaidReal: number;
  goals: { id: string; label: string; month: number; shortfallCount: number; meanUnpaidReal: number; p90UnpaidReal: number }[];
  band: { month: number; p10: number; p50: number; p90: number }[];
}
export interface PlanningComparison {
  id: string; label: string; assumption: PlanningAssumption;
  deterministic: PlanningPath;
  distribution: PlanningDistribution;
}
export interface PlanningReport {
  modelVersion: string;
  config: GoalPlanningConfig;
  comparisons: PlanningComparison[];
}
export const PLANNING_ASSUMPTION_LABELS = { base: "基本", adverse: "不利", favorable: "有利" };
export function defaultGoalPlanningConfig(): GoalPlanningConfig {
  return {
    version: 1, currency: "JPY", horizonMonths: 360,
    initial: { amount: 3000000, basis: "nominal" },
    monthlyContribution: { amount: 50000, basis: "real" },
    monthlyFixedFee: 0, annualFee: 0.003, stockWeight: 0.6,
    goals: [{ id: "goal-1", label: "将来の生活資金", month: 360, amount: 30000000, basis: "real" }],
    assumptions: [
      { id: "base", stockReturn: 0.05, stockVolatility: 0.2, cashReturn: 0.005, inflation: 0.02 },
      { id: "adverse", stockReturn: 0.02, stockVolatility: 0.3, cashReturn: 0.005, inflation: 0.03 },
      { id: "favorable", stockReturn: 0.08, stockVolatility: 0.18, cashReturn: 0.005, inflation: 0.01 },
    ],
    alternatives: { contributionIncrease: 10000, deadlineShiftMonths: -12, stockWeight: 0.4 },
    paths: 500, seed: 20261030, changeReason: "初期例。利用者が確認する仮定であり、推奨値や推定値ではありません。",
  };
}
const record = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
/** Strict about known semantics; unknown metadata is discarded on import. */
export function validateGoalPlanningConfig(value: unknown): string[] {
  const errors: string[] = [];
  if (!record(value)) return ["設定は JSON オブジェクトにしてください。"];
  const num = (v: unknown, lo: number, hi: number, label: string, integer = false) => {
    if (typeof v !== "number" || !Number.isFinite(v) || v < lo || v > hi || (integer && !Number.isInteger(v))) errors.push(`${label}: ${lo}〜${hi}${integer ? "の整数" : "の有限数"}を指定してください。`);
  };
  const money = (v: unknown, label: string) => {
    if (!record(v)) { errors.push(`${label}: 金額と名目/実質の指定が必要です。`); return; }
    num(v.amount, 0, 1e12, label);
    if (v.basis !== "nominal" && v.basis !== "real") errors.push(`${label}: nominal または real を指定してください。`);
  };
  if (value.version !== 1 || value.currency !== "JPY") errors.push("対応する設定は version:1 / currency:JPY です。");
  num(value.horizonMonths, 0, 600, "計算期間（月）", true);
  money(value.initial, "初期資金（円）"); money(value.monthlyContribution, "月初入金（円）");
  num(value.monthlyFixedFee, 0, 1e12, "毎月固定費（名目円）");
  num(value.annualFee, 0, 1, "年間比例費用");
  if (value.annualFee === 1) errors.push("年間比例費用は 1 未満にしてください。");
  num(value.stockWeight, 0, 1, "株式比率");
  num(value.paths, 1, 2000, "生成経路数", true); num(value.seed, 0, 4294967295, "seed", true);
  if (typeof value.changeReason !== "string" || !value.changeReason.trim() || value.changeReason.length > 1000) errors.push("変更理由を1〜1000文字で記入してください。");
  if (!Array.isArray(value.goals) || value.goals.length > 24) errors.push("支出は0〜24件にしてください。");
  else {
    const ids = new Set<string>();
    value.goals.forEach((g, i) => {
      const label = `支出${i + 1}`;
      if (!record(g)) { errors.push(`${label}: 形式が不正です。`); return; }
      money(g, `${label}（円）`); num(g.month, 0, typeof value.horizonMonths === "number" ? value.horizonMonths : 600, `${label}の月`, true);
      if (typeof g.id !== "string" || !g.id || g.id.length > 80 || ids.has(g.id)) errors.push(`${label}: idは重複しない1〜80文字にしてください。`);
      else ids.add(g.id);
      if (typeof g.label !== "string" || !g.label.trim() || g.label.length > 80) errors.push(`${label}: 名前は1〜80文字にしてください。`);
    });
  }
  if (!record(value.alternatives)) errors.push("代案の条件が必要です。");
  else {
    num(value.alternatives.contributionIncrease, 0, 1e12, "積立増額（円）");
    num(value.alternatives.deadlineShiftMonths, -600, 600, "期限移動（月）", true);
    num(value.alternatives.stockWeight, 0, 1, "代案の株式比率");
    if (record(value.monthlyContribution) && typeof value.monthlyContribution.amount === "number" && typeof value.alternatives.contributionIncrease === "number" && value.monthlyContribution.amount + value.alternatives.contributionIncrease > 1e12) errors.push("増額後の月初入金は1兆円以内にしてください。");
    if (Array.isArray(value.goals) && typeof value.alternatives.deadlineShiftMonths === "number" && typeof value.horizonMonths === "number") {
      const shift = value.alternatives.deadlineShiftMonths, horizon = value.horizonMonths;
      if (value.goals.some((g) => record(g) && typeof g.month === "number" && (g.month + shift < 0 || g.month + shift > horizon))) errors.push("期限変更後の支出が固定した計算期間の外に出ます。支出月・期限移動・計算期間を明示的に見直してください。");
    }
  }
  if (!Array.isArray(value.assumptions) || value.assumptions.length !== 3) errors.push("基本・不利・有利の3前提が必要です。");
  else {
    const ids = new Set<string>();
    value.assumptions.forEach((a) => {
      if (!record(a)) { errors.push("前提の形式が不正です。"); return; }
      if (typeof a.id !== "string" || !["base", "adverse", "favorable"].includes(a.id) || ids.has(a.id)) errors.push("前提idは文字列base/adverse/favorableを1つずつ指定してください。");
      if (typeof a.id === "string") ids.add(a.id);
      const label = typeof a.id === "string" ? a.id : "不正な前提";
      for (const [key, max] of [["stockReturn", 10], ["cashReturn", 10], ["inflation", 1]] as const) {
        num(a[key], -1, max, `${label} ${key}`);
        if (a[key] === -1) errors.push(`${label} ${key} は -1 より大きくしてください。`);
      }
      num(a.stockVolatility, 0, 3, `${label} 年率ボラ`);
    });
  }
  return errors;
}
function assertConfig(config: GoalPlanningConfig) {
  const errors = validateGoalPlanningConfig(config);
  if (errors.length) throw new Error(errors.join("\n"));
}
function checked(v: number): number {
  if (!Number.isFinite(v) || v < 0 || v > MAX_PLANNING_BALANCE) throw new Error("計算可能な資金範囲（0〜10^18円）を超えました。金額・期間・率を見直してください。経路の切捨ては行いません。");
  return v;
}
function factor(exponent: number): number {
  if (!Number.isFinite(exponent) || Math.abs(exponent) > 600) throw new Error("率と期間の組合せが計算可能範囲を超えました。極端な前提を見直してください。");
  return Math.exp(exponent);
}
function reportableUnpaid(due: number, paid: number, index: number): number {
  const gap = Math.max(0, due - paid);
  // Both nominal and today's purchasing-power gap must be <= one micro-yen.
  return gap <= PLANNING_SHORTFALL_TOLERANCE_JPY && gap / index <= PLANNING_SHORTFALL_TOLERANCE_JPY ? 0 : gap;
}
function nominal(money: PlanningMoney, inflationIndex: number): number {
  return checked(money.amount * (money.basis === "real" ? inflationIndex : 1));
}
/** Internal kernel; caller validates before bulk evaluation. Gross series is stock-only, months 1..H. */
function walk(config: GoalPlanningConfig, assumption: PlanningAssumption, stockGross: readonly number[]): PlanningPath {
  const h = config.horizonMonths;
  if (stockGross.length !== h || stockGross.some((g) => !Number.isFinite(g) || g <= 0)) throw new Error("株式の月次倍率は、固定期間と同じ長さの正の有限数列にしてください。");
  const inflationLog = Math.log1p(assumption.inflation) / 12;
  const cashGross = factor(Math.log1p(assumption.cashReturn) / 12);
  const feeRate = -Math.expm1(Math.log1p(-config.annualFee) / 12);
  let balance = nominal(config.initial, 1);
  const points: PlanningPoint[] = [], goals: GoalPayment[] = [];
  let firstGoalShortfallMonth: number | null = null, firstFeeShortfallMonth: number | null = null;
  let totalGoalUnpaidReal = 0, totalFeeUnpaidReal = 0;
  for (let month = 0; month <= h; month++) {
    const index = factor(inflationLog * month);
    let contributionNominal = 0, feePaidNominal = 0, feeUnpaidReal = 0;
    if (month > 0) {
      // Beginning-of-month real contribution uses I_(m-1), not I_m.
      contributionNominal = nominal(config.monthlyContribution, factor(inflationLog * (month - 1)));
      balance = checked(balance + contributionNominal);
      balance = checked(balance * (config.stockWeight * stockGross[month - 1] + (1 - config.stockWeight) * cashGross));
      const proportionalFee = checked(balance * feeRate);
      const feeDue = checked(proportionalFee + config.monthlyFixedFee);
      feePaidNominal = Math.min(balance, feeDue);
      feeUnpaidReal = checked(reportableUnpaid(feeDue, feePaidNominal, index) / index);
      balance = checked(balance - feePaidNominal);
      if (feeUnpaidReal > 0 && firstFeeShortfallMonth === null) firstFeeShortfallMonth = month;
      totalFeeUnpaidReal = checked(totalFeeUnpaidReal + feeUnpaidReal);
    }
    const due = config.goals.filter((g) => g.month === month).map((g) => ({ g, amount: nominal(g, index) }));
    const totalDue = checked(due.reduce((s, g) => s + g.amount, 0));
    const totalPaid = Math.min(balance, totalDue);
    const payFraction = totalDue > 0 ? totalPaid / totalDue : 1;
    const totalUnpaid = reportableUnpaid(totalDue, totalPaid, index);
    let goalUnpaidReal = 0;
    for (const { g, amount } of due) {
      const paidNominal = amount * payFraction;
      const unpaidNominal = totalDue > 0 ? totalUnpaid * (amount / totalDue) : 0;
      const unpaidReal = checked(unpaidNominal / index);
      goals.push({ id: g.id, label: g.label, month, dueNominal: amount, paidNominal, unpaidNominal, unpaidReal });
      goalUnpaidReal = checked(goalUnpaidReal + unpaidReal);
    }
    balance = checked(balance - totalPaid);
    if (goalUnpaidReal > 0 && firstGoalShortfallMonth === null) firstGoalShortfallMonth = month;
    totalGoalUnpaidReal = checked(totalGoalUnpaidReal + goalUnpaidReal);
    points.push({ month, nominal: balance, real: checked(balance / index), contributionNominal, feePaidNominal, feeUnpaidReal, goalUnpaidReal });
  }
  return { points, goals, terminalReal: points[h].real, totalGoalUnpaidReal, totalFeeUnpaidReal, firstGoalShortfallMonth, firstFeeShortfallMonth };
}
export function simulateGoalPlan(config: GoalPlanningConfig, assumption: PlanningAssumption, stockGross?: readonly number[]): PlanningPath {
  assertConfig(config);
  // Validate separate assumption even if it is not one of the stored scenarios.
  const candidate = { ...config, assumptions: config.assumptions.map((a) => a.id === assumption.id ? assumption : a) };
  assertConfig(candidate);
  if (!config.assumptions.some((a) => a.id === assumption.id)) throw new Error("未知の前提です。");
  return walk(config, assumption, stockGross ?? Array.from({ length: config.horizonMonths }, () => factor(Math.log1p(assumption.stockReturn) / 12)));
}
/** Seeded mulberry32 + Box-Muller. Fixed H => fixed Z(path, month) across all comparisons. */
export function planningShocks(seed: number, paths: number, months: number): Float64Array {
  if (!Number.isInteger(seed) || seed < 0 || seed > 4294967295 || !Number.isInteger(paths) || paths < 1 || paths > 2000 || !Number.isInteger(months) || months < 0 || months > 600) throw new Error("乱数の条件が不正です。");
  let state = seed >>> 0;
  const uniform = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (((t ^ (t >>> 14)) >>> 0) + 0.5) / 4294967296;
  };
  return Float64Array.from({ length: paths * months }, () => Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform()));
}
function quantile(values: number[], p: number): number {
  const a = [...values].sort((x, y) => x - y), at = (a.length - 1) * p, i = Math.floor(at);
  return a[i] + (a[Math.ceil(at)] - a[i]) * (at - i);
}
function distribution(config: GoalPlanningConfig, a: PlanningAssumption, shocks: Float64Array): PlanningDistribution {
  const terminals: number[] = [], firstMonths: number[] = [];
  const monthly: number[][] = Array.from({ length: config.horizonMonths + 1 }, () => []);
  const perGoal = new Map(config.goals.map((g) => [g.id, { g, amounts: [] as number[], count: 0 }]));
  let anyGoalShortfallCount = 0, feeShortfallCount = 0, meanGoalUnpaidReal = 0, meanFeeUnpaidReal = 0;
  const drift = (Math.log1p(a.stockReturn) - a.stockVolatility ** 2 / 2) / 12;
  for (let path = 0; path < config.paths; path++) {
    const gross = Array.from({ length: config.horizonMonths }, (_, month) => factor(drift + a.stockVolatility * shocks[path * config.horizonMonths + month] / Math.sqrt(12)));
    const r = walk(config, a, gross);
    terminals.push(r.terminalReal);
    if (r.firstGoalShortfallMonth !== null) { anyGoalShortfallCount++; firstMonths.push(r.firstGoalShortfallMonth); }
    if (r.firstFeeShortfallMonth !== null) feeShortfallCount++;
    meanGoalUnpaidReal += r.totalGoalUnpaidReal / config.paths;
    meanFeeUnpaidReal += r.totalFeeUnpaidReal / config.paths;
    for (const g of r.goals) {
      const bucket = perGoal.get(g.id)!;
      bucket.amounts.push(g.unpaidReal); if (g.unpaidReal > 0) bucket.count++;
    }
    r.points.forEach((p) => monthly[p.month].push(p.real));
  }
  return {
    count: config.paths, anyGoalShortfallCount, feeShortfallCount,
    firstGoalShortfallMedianMonth: firstMonths.length ? quantile(firstMonths, 0.5) : null,
    terminal: { p10: quantile(terminals, 0.1), p50: quantile(terminals, 0.5), p90: quantile(terminals, 0.9) },
    meanGoalUnpaidReal, meanFeeUnpaidReal,
    goals: [...perGoal.values()].map(({ g, count, amounts }) => ({ id: g.id, label: g.label, month: g.month, shortfallCount: count, meanUnpaidReal: amounts.reduce((s, v) => s + v / config.paths, 0), p90UnpaidReal: quantile(amounts, 0.9) })),
    band: monthly.map((values, month) => ({ month, p10: quantile(values, 0.1), p50: quantile(values, 0.5), p90: quantile(values, 0.9) })),
  };
}
export function evaluateGoalPlanning(config: GoalPlanningConfig): PlanningReport {
  assertConfig(config);
  const shocks = planningShocks(config.seed, config.paths, config.horizonMonths);
  const variants = [
    { id: "current", label: "現在の計画", config },
    { id: "contribution", label: "積立増額", config: { ...config, monthlyContribution: { ...config.monthlyContribution, amount: config.monthlyContribution.amount + config.alternatives.contributionIncrease } } },
    { id: "deadline", label: "期限変更", config: { ...config, goals: config.goals.map((g) => ({ ...g, month: g.month + config.alternatives.deadlineShiftMonths })) } },
    { id: "allocation", label: "配分変更", config: { ...config, stockWeight: config.alternatives.stockWeight } },
  ];
  const comparisons = variants.flatMap((v) => config.assumptions.map((a) => ({ id: `${v.id}-${a.id}`, label: `${v.label} / ${PLANNING_ASSUMPTION_LABELS[a.id]}`, assumption: a, deterministic: walk(v.config, a, Array.from({ length: config.horizonMonths }, () => factor(Math.log1p(a.stockReturn) / 12))), distribution: distribution(v.config, a, shocks) })));
  return { modelVersion: GOAL_PLANNING_VERSION, config: JSON.parse(exportGoalPlanningConfig(config)), comparisons };
}
export function exportGoalPlanningConfig(config: GoalPlanningConfig): string {
  assertConfig(config);
  return JSON.stringify(config, null, 2);
}
export function importGoalPlanningConfig(json: string): GoalPlanningConfig {
  if (json.length > 100000) throw new Error("設定JSONは100KB以内にしてください。");
  let value: unknown;
  try { value = JSON.parse(json); } catch { throw new Error("JSONを読み取れません。構文を確認してください。"); }
  const errors = validateGoalPlanningConfig(value);
  if (errors.length) throw new Error(errors.join("\n"));
  // Copy only supported fields; imported metadata is not executed or merged into state.
  const c = value as GoalPlanningConfig;
  const money = (m: PlanningMoney): PlanningMoney => ({ amount: m.amount, basis: m.basis });
  return { version: 1, currency: "JPY", horizonMonths: c.horizonMonths, initial: money(c.initial), monthlyContribution: money(c.monthlyContribution), monthlyFixedFee: c.monthlyFixedFee, annualFee: c.annualFee, stockWeight: c.stockWeight,
    goals: c.goals.map((g) => ({ ...money(g), id: g.id, label: g.label, month: g.month })),
    assumptions: c.assumptions.map((a) => ({ id: a.id, stockReturn: a.stockReturn, stockVolatility: a.stockVolatility, cashReturn: a.cashReturn, inflation: a.inflation })),
    alternatives: { contributionIncrease: c.alternatives.contributionIncrease, deadlineShiftMonths: c.alternatives.deadlineShiftMonths, stockWeight: c.alternatives.stockWeight }, paths: c.paths, seed: c.seed, changeReason: c.changeReason };
}
export function sequenceRiskExample(): { forward: PlanningPath; reverse: PlanningPath; returns: number[] } {
  const returns = [0.2, 0.1, 0.05, 0.02, 0, 0, 0, 0, -0.02, -0.05, -0.1, -0.2];
  const c = defaultGoalPlanningConfig();
  c.horizonMonths = 12; c.initial.amount = 1000000; c.monthlyContribution.amount = 0;
  c.stockWeight = 1; c.annualFee = 0; c.alternatives.deadlineShiftMonths = 0;
  c.goals = returns.map((_, i) => ({ id: `seq-${i}`, label: `毎月の支出${i + 1}`, month: i + 1, amount: 50000, basis: "nominal" }));
  c.assumptions = c.assumptions.map((a) => ({ ...a, inflation: 0, cashReturn: 0 }));
  return { forward: simulateGoalPlan(c, c.assumptions[0], returns.map((r) => 1 + r)), reverse: simulateGoalPlan(c, c.assumptions[0], [...returns].reverse().map((r) => 1 + r)), returns };
}
