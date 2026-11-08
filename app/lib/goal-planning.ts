/** Monthly JPY planning. No market data, tax, borrowing, or fitted probabilities. */
export const GOAL_PLANNING_VERSION = "goal-planning-v1.2";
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
  dueNominal: number; paidNominal: number; unpaidNominal: number; unpaidReal: number; shortfall: boolean;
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
function factor(exponent: number): number {
  if (!Number.isFinite(exponent) || Math.abs(exponent) > 600) throw new Error("率と期間の組合せが計算可能範囲を超えました。極端な前提を見直してください。");
  return Math.exp(exponent);
}
// Decimal fixed point: products/divisions truncate toward zero at 30 decimal places.
// Input decimals must be exact here; number conversion is only for outputs/error budgets.
const FIXED_SCALE = BigInt("1000000000000000000000000000000");
const FIXED_SCALE_NUMBER = 1e30;
const FIXED_UNIT = 1e-30;
const FIXED_MAX_MONEY = BigInt("1000000000000000000") * FIXED_SCALE;
const FIXED_SHORTFALL_TOLERANCE = BigInt("1000000000000000000000000"); // 1e-6 JPY
const PRECISION_BUDGET_JPY = 1e-8;
const ZERO = BigInt(0), ONE = BigInt(1), TWO = BigInt(2), TWELVE = BigInt(12);
const precisionError = () => new Error("金額・率・期間の組合せが計算精度の範囲を超えました。正の値を0にしたり、不確かな不足を経路割合へ数えたりせず、試算全体を中止します。");
function fixedInput(value: number): bigint {
  if (!Number.isFinite(value)) throw precisionError();
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/.exec(value.toString());
  if (!match) throw precisionError();
  const fraction = match[3] ?? "";
  const digits = BigInt(match[2] + fraction);
  const shift = 30 + Number(match[4] ?? 0) - fraction.length;
  let absolute: bigint;
  if (shift >= 0) absolute = digits * BigInt(10) ** BigInt(shift);
  else {
    const divisor = BigInt(10) ** BigInt(-shift);
    if (digits % divisor !== ZERO) throw precisionError();
    absolute = digits / divisor;
  }
  return match[1] ? -absolute : absolute;
}
function fixedProduct(a: bigint, b: bigint): bigint {
  if (a === ZERO || b === ZERO) return ZERO;
  if (a === FIXED_SCALE) return b;
  if (b === FIXED_SCALE) return a;
  const raw = a * b, value = raw / FIXED_SCALE;
  if (raw > ZERO && value === ZERO) throw precisionError();
  return value;
}
function fixedQuotient(a: bigint, b: bigint): bigint {
  if (a < ZERO || b <= ZERO) throw precisionError();
  if (a === ZERO) return ZERO;
  if (b === FIXED_SCALE) return a;
  const value = a * FIXED_SCALE / b;
  if (a > ZERO && value === ZERO) throw precisionError();
  return value;
}
function fixedMoney(value: bigint): bigint {
  if (value < ZERO || value > FIXED_MAX_MONEY) throw new Error("計算可能な資金範囲（0〜10^18円）を超えました。金額・期間・率を見直してください。経路の切捨ては行いません。");
  return value;
}
function outputNumber(value: bigint): number { return Number(value) / FIXED_SCALE_NUMBER; }
interface FixedFactor { value: bigint; error: number }
/** The true positive 12th root lies in [floor, floor + one fixed unit). */
function twelfthRoot(annualGross: bigint): FixedFactor {
  if (annualGross <= ZERO) throw precisionError();
  const target = annualGross * FIXED_SCALE ** BigInt(11);
  let low = ZERO, high = (annualGross > FIXED_SCALE ? annualGross : FIXED_SCALE) + ONE;
  while (high - low > ONE) {
    const middle = (low + high) / TWO;
    if (middle ** TWELVE <= target) low = middle;
    else high = middle;
  }
  if (low === ZERO) throw precisionError();
  return { value: low, error: low ** TWELVE === target ? 0 : FIXED_UNIT };
}
function productError(a: bigint, aError: number, b: bigint, bError: number): number {
  if ((a === ZERO && aError === 0) || (b === ZERO && bError === 0)) return 0;
  if (a === FIXED_SCALE && aError === 0) return bError;
  if (b === FIXED_SCALE && bError === 0) return aError;
  if (aError === 0 && bError === 0 && (a * b) % FIXED_SCALE === ZERO) return 0;
  return (aError * outputNumber(b) + (outputNumber(a) + aError) * bError + FIXED_UNIT) * (1 + 1e-12);
}
function minimumError(a: bigint, aError: number, b: bigint, bError: number): number {
  if (outputNumber(a - b) > aError + bError) return bError;
  if (outputNumber(b - a) > aError + bError) return aError;
  return Math.max(aError, bError);
}
/** Difficult deflation/cancellation aborts the whole trial; no path is discarded. */
function ensurePrecision(value: bigint, error: number, index: bigint, indexError: number): void {
  const i = outputNumber(index), v = outputNumber(value);
  const denominator = i - indexError;
  const realError = (error + Math.abs(v / i) * indexError) / denominator + FIXED_UNIT;
  if (!(denominator > 0) || !Number.isFinite(error) || !Number.isFinite(realError) || error >= PRECISION_BUDGET_JPY || realError >= PRECISION_BUDGET_JPY) throw precisionError();
}
/** Enclose a nonnegative error on the fixed grid, including binary64 scaling roundoff. */
function fixedErrorCeiling(error: number): bigint {
  if (error === 0) return ZERO;
  if (!(error > 0) || !Number.isFinite(error)) throw precisionError();
  return BigInt(Math.ceil(error * FIXED_SCALE_NUMBER * (1 + 1e-12)));
}
function classifiedUnpaid(gap: bigint, gapError: number, index: FixedFactor, month: number, kind: "支出" | "費用"): bigint {
  ensurePrecision(gap, gapError, index.value, index.error);
  // With both precision budgets below 1e-8 JPY, a zero gap is safely below 1e-6 JPY.
  if (gap === ZERO) return ZERO;
  const error = fixedErrorCeiling(gapError), indexError = fixedErrorCeiling(index.error);
  const indexLow = index.value - indexError, indexHigh = index.value + indexError;
  if (indexLow <= ZERO) throw precisionError();
  const upper = gap + error, lower = gap > error ? gap - error : ZERO;
  // Cross-multiplication compares real gaps without rounding a quotient.
  if (upper <= FIXED_SHORTFALL_TOLERANCE && upper * FIXED_SCALE <= FIXED_SHORTFALL_TOLERANCE * indexLow) return ZERO;
  if (lower > FIXED_SHORTFALL_TOLERANCE || lower * FIXED_SCALE > FIXED_SHORTFALL_TOLERANCE * indexHigh) return gap;
  throw new Error(`${month}月の${kind}合計が1マイクロ円の判定境界にあり、計算精度内で不足の有無を確定できません。試算全体を中止しました。不足割合は算出していません。`);
}
interface PlanningKernel {
  config: GoalPlanningConfig;
  index: FixedFactor[];
  cash: FixedFactor;
  stock: FixedFactor;
  fee: FixedFactor;
  weight: bigint;
  initial: bigint;
  contributions: { amount: bigint; error: number }[];
  fixedFee: bigint;
  goalsByMonth: { goal: PlanningGoal; amount: bigint; error: number }[][];
}
function planningKernel(config: GoalPlanningConfig, a: PlanningAssumption): PlanningKernel {
  const inflation = twelfthRoot(FIXED_SCALE + fixedInput(a.inflation));
  const index: FixedFactor[] = [{ value: FIXED_SCALE, error: 0 }];
  const inflationLog = Math.log1p(a.inflation) / 12;
  for (let month = 1; month <= config.horizonMonths; month++) {
    factor(inflationLog * month);
    const previous = index[month - 1];
    index.push({ value: fixedProduct(previous.value, inflation.value), error: productError(previous.value, previous.error, inflation.value, inflation.error) });
  }
  const retention = twelfthRoot(FIXED_SCALE - fixedInput(config.annualFee));
  const goalsByMonth: PlanningKernel["goalsByMonth"] = Array.from({ length: config.horizonMonths + 1 }, () => []);
  config.goals.forEach((goal) => {
    const amount = fixedInput(goal.amount), i = index[goal.month];
    goalsByMonth[goal.month].push({ goal, amount: goal.basis === "real" ? fixedMoney(fixedProduct(amount, i.value)) : amount, error: goal.basis === "real" ? productError(amount, 0, i.value, i.error) : 0 });
  });
  const contribution = fixedInput(config.monthlyContribution.amount);
  const contributions = index.slice(0, config.horizonMonths).map((i) => ({ amount: config.monthlyContribution.basis === "real" ? fixedMoney(fixedProduct(contribution, i.value)) : contribution, error: config.monthlyContribution.basis === "real" ? productError(contribution, 0, i.value, i.error) : 0 }));
  return { config, index, cash: twelfthRoot(FIXED_SCALE + fixedInput(a.cashReturn)), stock: twelfthRoot(FIXED_SCALE + fixedInput(a.stockReturn)), fee: { value: FIXED_SCALE - retention.value, error: retention.error }, weight: fixedInput(config.stockWeight), initial: fixedInput(config.initial.amount), contributions, fixedFee: fixedInput(config.monthlyFixedFee), goalsByMonth };
}
/** Asset mixing is path/month specific but shared by alternatives with the same weight. */
function portfolioFactors(kernel: PlanningKernel, stock: readonly FixedFactor[]): readonly FixedFactor[] {
  if (kernel.weight === FIXED_SCALE) return stock;
  if (kernel.weight === ZERO) return stock.map(() => kernel.cash);
  return stock.map((s) => ({
    value: fixedProduct(kernel.weight, s.value) + fixedProduct(FIXED_SCALE - kernel.weight, kernel.cash.value),
    error: productError(kernel.weight, 0, s.value, s.error) + productError(FIXED_SCALE - kernel.weight, 0, kernel.cash.value, kernel.cash.error),
  }));
}
/** Proportional settlement; deterministic largest-remainder allocation of 1e-30 JPY. */
function allocatePayments(due: { id: string; amount: bigint }[], totalDue: bigint, totalPaid: bigint): bigint[] {
  if (totalDue === ZERO) return due.map(() => ZERO);
  const parts = due.map((g) => ({ id: g.id, paid: g.amount * totalPaid / totalDue, remainder: g.amount * totalPaid % totalDue }));
  let remainder = totalPaid - parts.reduce((sum, p) => sum + p.paid, ZERO);
  const ranked = [...parts].sort((a, b) => a.remainder === b.remainder ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.remainder > b.remainder ? -1 : 1);
  for (const part of ranked) { if (remainder === ZERO) break; part.paid += ONE; remainder -= ONE; }
  return parts.map((p) => p.paid);
}
/** Internal kernel. Money, settlement decisions and shortage flags stay fixed-point. */
interface WalkResult extends PlanningPath {
  monthlyReal: number[];
  goalShortfalls: { id: string; unpaidReal: number; shortfall: boolean }[];
}
function detailedPath(r: WalkResult): PlanningPath {
  return { points: r.points, goals: r.goals, terminalReal: r.terminalReal, totalGoalUnpaidReal: r.totalGoalUnpaidReal, totalFeeUnpaidReal: r.totalFeeUnpaidReal, firstGoalShortfallMonth: r.firstGoalShortfallMonth, firstFeeShortfallMonth: r.firstFeeShortfallMonth };
}
function walk(kernel: PlanningKernel, stockGross: readonly FixedFactor[], captureDetails = true): WalkResult {
  const { config } = kernel, h = config.horizonMonths;
  let balance = fixedMoney(kernel.initial), balanceError = 0;
  const points: PlanningPoint[] = [], goals: GoalPayment[] = [];
  const monthlyReal: number[] = [], goalShortfalls: WalkResult["goalShortfalls"] = [];
  let firstGoalShortfallMonth: number | null = null, firstFeeShortfallMonth: number | null = null;
  let totalGoalUnpaidReal = ZERO, totalFeeUnpaidReal = ZERO;
  for (let month = 0; month <= h; month++) {
    const index = kernel.index[month];
    let contributionNominal = ZERO, feePaidNominal = ZERO, feeUnpaidReal = ZERO;
    if (month > 0) {
      const contribution = kernel.contributions[month - 1];
      contributionNominal = contribution.amount;
      balance = fixedMoney(balance + contributionNominal); balanceError += contribution.error;
      const gross = stockGross[month - 1];
      balanceError = productError(balance, balanceError, gross.value, gross.error);
      balance = fixedMoney(fixedProduct(balance, gross.value));
      const proportionalFee = fixedMoney(fixedProduct(balance, kernel.fee.value));
      const feeError = productError(balance, balanceError, kernel.fee.value, kernel.fee.error);
      const feeDue = fixedMoney(proportionalFee + kernel.fixedFee);
      feePaidNominal = balance < feeDue ? balance : feeDue;
      const paidError = minimumError(balance, balanceError, feeDue, feeError);
      const feeUnpaid = classifiedUnpaid(feeDue - feePaidNominal, feeError + paidError, index, month, "費用");
      feeUnpaidReal = fixedMoney(fixedQuotient(feeUnpaid, index.value));
      const certainlyExhausted = feeDue - balance > ZERO && outputNumber(feeDue - balance) > feeError + balanceError;
      balance = fixedMoney(balance - feePaidNominal);
      balanceError = certainlyExhausted ? 0 : balanceError + paidError;
      if (feeUnpaidReal > ZERO && firstFeeShortfallMonth === null) firstFeeShortfallMonth = month;
      totalFeeUnpaidReal = fixedMoney(totalFeeUnpaidReal + feeUnpaidReal);
    }
    const due = kernel.goalsByMonth[month];
    const totalDue = fixedMoney(due.reduce((sum, g) => sum + g.amount, ZERO));
    const dueError = due.reduce((sum, g) => sum + g.error, 0);
    const totalPaid = balance < totalDue ? balance : totalDue;
    const paidError = minimumError(balance, balanceError, totalDue, dueError);
    const totalUnpaid = classifiedUnpaid(totalDue - totalPaid, dueError + paidError, index, month, "支出");
    const payments = allocatePayments(due.map((g) => ({ id: g.goal.id, amount: g.amount })), totalDue, totalPaid);
    for (let i = 0; i < due.length; i++) {
      const { goal, amount } = due[i];
      const unpaidNominal = totalUnpaid === ZERO ? ZERO : amount - payments[i];
      const unpaidReal = fixedMoney(fixedQuotient(unpaidNominal, index.value));
      goalShortfalls.push({ id: goal.id, unpaidReal: outputNumber(unpaidReal), shortfall: unpaidNominal > ZERO });
      if (captureDetails) goals.push({ id: goal.id, label: goal.label, month, dueNominal: outputNumber(amount), paidNominal: outputNumber(payments[i]), unpaidNominal: outputNumber(unpaidNominal), unpaidReal: outputNumber(unpaidReal), shortfall: unpaidNominal > ZERO });
    }
    const goalUnpaidReal = fixedMoney(fixedQuotient(totalUnpaid, index.value));
    const certainlyExhausted = totalDue - balance > ZERO && outputNumber(totalDue - balance) > dueError + balanceError;
    balance = fixedMoney(balance - totalPaid);
    balanceError = certainlyExhausted ? 0 : balanceError + paidError;
    ensurePrecision(balance, balanceError, index.value, index.error);
    if (goalUnpaidReal > ZERO && firstGoalShortfallMonth === null) firstGoalShortfallMonth = month;
    totalGoalUnpaidReal = fixedMoney(totalGoalUnpaidReal + goalUnpaidReal);
    const real = outputNumber(fixedMoney(fixedQuotient(balance, index.value)));
    monthlyReal.push(real);
    if (captureDetails) points.push({ month, nominal: outputNumber(balance), real, contributionNominal: outputNumber(contributionNominal), feePaidNominal: outputNumber(feePaidNominal), feeUnpaidReal: outputNumber(feeUnpaidReal), goalUnpaidReal: outputNumber(goalUnpaidReal) });
  }
  return { points, goals, monthlyReal, goalShortfalls, terminalReal: monthlyReal[h], totalGoalUnpaidReal: outputNumber(totalGoalUnpaidReal), totalFeeUnpaidReal: outputNumber(totalFeeUnpaidReal), firstGoalShortfallMonth, firstFeeShortfallMonth };
}
export function simulateGoalPlan(config: GoalPlanningConfig, assumption: PlanningAssumption, stockGross?: readonly number[]): PlanningPath {
  assertConfig(config);
  const candidate = { ...config, assumptions: config.assumptions.map((a) => a.id === assumption.id ? assumption : a) };
  assertConfig(candidate);
  if (!config.assumptions.some((a) => a.id === assumption.id)) throw new Error("未知の前提です。");
  if (stockGross && (stockGross.length !== config.horizonMonths || stockGross.some((g) => !Number.isFinite(g) || g <= 0))) throw new Error("株式の月次倍率は、固定期間と同じ長さの正の有限数列にしてください。");
  const kernel = planningKernel(config, assumption);
  return detailedPath(walk(kernel, portfolioFactors(kernel, stockGross ? stockGross.map((g) => ({ value: fixedInput(g), error: 0 })) : Array.from({ length: config.horizonMonths }, () => kernel.stock))));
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
function distributions(kernels: PlanningKernel[], a: PlanningAssumption, shocks: Float64Array, onProgress?: (paths: number) => void): PlanningDistribution[] {
  const config = kernels[0].config;
  const states = kernels.map((kernel) => ({
    config: kernel.config,
    terminals: [] as number[], firstMonths: [] as number[],
    monthly: Array.from({ length: config.horizonMonths + 1 }, () => [] as number[]),
    perGoal: new Map(kernel.config.goals.map((g) => [g.id, { g, amounts: [] as number[], count: 0 }])),
    anyGoalShortfallCount: 0, feeShortfallCount: 0, meanGoalUnpaidReal: 0, meanFeeUnpaidReal: 0,
  }));
  const drift = (Math.log1p(a.stockReturn) - a.stockVolatility ** 2 / 2) / 12;
  for (let path = 0; path < config.paths; path++) {
    // All four alternatives share this exact immutable factor vector.
    const gross = Array.from({ length: config.horizonMonths }, (_, month) => a.stockVolatility === 0 ? kernels[0].stock : { value: fixedInput(factor(drift + a.stockVolatility * shocks[path * config.horizonMonths + month] / Math.sqrt(12))), error: 0 });
    const mixed = new Map<bigint, readonly FixedFactor[]>();
    kernels.forEach((kernel, i) => {
      let portfolio = mixed.get(kernel.weight);
      if (!portfolio) { portfolio = portfolioFactors(kernel, gross); mixed.set(kernel.weight, portfolio); }
      const r = walk(kernel, portfolio, false), state = states[i];
      state.terminals.push(r.terminalReal);
      if (r.firstGoalShortfallMonth !== null) { state.anyGoalShortfallCount++; state.firstMonths.push(r.firstGoalShortfallMonth); }
      if (r.firstFeeShortfallMonth !== null) state.feeShortfallCount++;
      state.meanGoalUnpaidReal += r.totalGoalUnpaidReal / config.paths;
      state.meanFeeUnpaidReal += r.totalFeeUnpaidReal / config.paths;
      for (const g of r.goalShortfalls) {
        const bucket = state.perGoal.get(g.id)!;
        bucket.amounts.push(g.unpaidReal); if (g.shortfall) bucket.count++;
      }
      r.monthlyReal.forEach((real, month) => state.monthly[month].push(real));
    });
    if ((path + 1) % 10 === 0 || path + 1 === config.paths) onProgress?.(path + 1);
  }
  return states.map((s) => ({
    count: config.paths, anyGoalShortfallCount: s.anyGoalShortfallCount, feeShortfallCount: s.feeShortfallCount,
    firstGoalShortfallMedianMonth: s.firstMonths.length ? quantile(s.firstMonths, 0.5) : null,
    terminal: { p10: quantile(s.terminals, 0.1), p50: quantile(s.terminals, 0.5), p90: quantile(s.terminals, 0.9) },
    meanGoalUnpaidReal: s.meanGoalUnpaidReal, meanFeeUnpaidReal: s.meanFeeUnpaidReal,
    goals: [...s.perGoal.values()].map(({ g, count, amounts }) => ({ id: g.id, label: g.label, month: g.month, shortfallCount: count, meanUnpaidReal: amounts.reduce((sum, v) => sum + v / config.paths, 0), p90UnpaidReal: quantile(amounts, 0.9) })),
    band: s.monthly.map((values, month) => ({ month, p10: quantile(values, 0.1), p50: quantile(values, 0.5), p90: quantile(values, 0.9) })),
  }));
}
export function evaluateGoalPlanning(config: GoalPlanningConfig, onProgress?: (progress: { completed: number; total: number }) => void): PlanningReport {
  assertConfig(config);
  const shocks = planningShocks(config.seed, config.paths, config.horizonMonths);
  const variants = [
    { id: "current", label: "現在の計画", config },
    { id: "contribution", label: "積立増額", config: { ...config, monthlyContribution: { ...config.monthlyContribution, amount: config.monthlyContribution.amount + config.alternatives.contributionIncrease } } },
    { id: "deadline", label: "期限変更", config: { ...config, goals: config.goals.map((g) => ({ ...g, month: g.month + config.alternatives.deadlineShiftMonths })) } },
    { id: "allocation", label: "配分変更", config: { ...config, stockWeight: config.alternatives.stockWeight } },
  ];
  const byId = new Map<string, PlanningComparison>();
  config.assumptions.forEach((a, scenario) => {
    const kernels = variants.map((v) => planningKernel(v.config, a));
    const results = distributions(kernels, a, shocks, (completed) => onProgress?.({ completed: (scenario * config.paths + completed) * variants.length, total: config.assumptions.length * config.paths * variants.length }));
    variants.forEach((v, i) => {
      const kernel = kernels[i], id = `${v.id}-${a.id}`;
      byId.set(id, { id, label: `${v.label} / ${PLANNING_ASSUMPTION_LABELS[a.id]}`, assumption: a, deterministic: detailedPath(walk(kernel, portfolioFactors(kernel, Array.from({ length: config.horizonMonths }, () => kernel.stock)))), distribution: results[i] });
    });
  });
  const comparisons = variants.flatMap((v) => config.assumptions.map((a) => byId.get(`${v.id}-${a.id}`)!));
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
