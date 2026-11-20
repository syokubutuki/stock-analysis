import { compareDecisionPercent, RETURN_COMPARISON_EPSILON_PCT } from "./decision-threshold";
import { serializeDecisionContext, type DecisionContext, type DecisionSnapshot } from "./decision-context";
import { buildDecisionPaths, PATHS_VERSION, type DecisionPath, type DecisionPathsResult, type PathCondition } from "./decision-paths";
import type { PricePoint } from "./types";

export const POLICIES_VERSION = "policies-v1.1";
/** Comparison tolerance in percentage points; balances are never topped up. */
export const POLICY_COMPARISON_EPSILON_PCT = RETURN_COMPARISON_EPSILON_PCT;
export const POLICY_LABELS = { hold: "保有継続", half: "半分に縮小", cash: "全額現金待機", reenter: "条件で再参入" } as const;
export type PolicyId = keyof typeof POLICY_LABELS;
export const REENTRY_RULES = { rise: "判断終値から指定%以上", fall: "判断終値から指定%以下", previous: "前日終値以上" } as const;
export interface PolicySettings {
  /** Display currency units, with no currency conversion. */
  initialCapital: number;
  costBps: number;
  reentryRule: keyof typeof REENTRY_RULES;
  reentryThresholdPct: number;
  signalDeadline: number;
  reentryFraction: number;
}
export const DEFAULT_POLICY_SETTINGS: PolicySettings = { initialCapital: 1_000_000, costBps: 10, reentryRule: "rise", reentryThresholdPct: 2, signalDeadline: 5, reentryFraction: 1 };
export interface PolicyOrder {
  kind: "reduction" | "reentry" | "terminal";
  signalStep: number;
  scheduledStep: number;
  executedStep: number | null;
  date: string | null;
  status: "filled" | "unfilled";
  price: number | null;
  shares: number;
  notional: number;
  fee: number;
  deferredSteps: number[];
  reason: string | null;
}
export interface PolicyPoint {
  step: number; date: string; cash: number; shares: number; close: number; equity: number; returnPct: number;
  /** Before any opening action. Missing/non-tradable opens remain null. */
  openingEquityBeforeActions: number | null;
  valuation: "close" | "liquidated";
}
export interface PolicyRun {
  id: PolicyId; points: PolicyPoint[]; orders: PolicyOrder[];
  finalCapital: number; returnPct: number; differenceFromHoldPct: number;
  adversePct: number; fees: number; tradedNotional: number; turnover: number; tradeCount: number;
  recovery: { status: "not-declined" | "recovered" | "unrecovered"; firstDeclineStep: number | null; stepFromDecision: number | null; waitAfterDecline: number | null };
  reentryStatus: "not-applicable" | "no-signal" | "unfilled" | "filled" | "reduction-unfilled";
}
export interface PolicyCase {
  id: string; originDate: string; decisionDate: string; terminalDate: string; currency: string;
  decisionClose: number; initialShares: number; prices: PricePoint[]; runs: PolicyRun[];
}
export interface PolicySummary {
  id: PolicyId; n: number; meanPct: number | null; medianPct: number | null; q10Pct: number | null;
  lossFraction: number | null; lossPrecisionReason: string | null; meanDifferencePct: number | null; q10DifferencePct: number | null;
  meanAdversePct: number | null; worstAdversePct: number | null; meanFees: number | null;
  meanTurnover: number | null; meanTrades: number | null;
  recoveryCounts: Record<PolicyRun["recovery"]["status"], number>;
  meanRecoveryStep: number | null; meanWaitAfterDecline: number | null; unfilledOrders: number;
}
export interface DecisionPoliciesResult {
  status: DecisionPathsResult["status"] | "no-executable-cases";
  reason: string | null; pathsStatus: DecisionPathsResult["status"];
  modelVersion: typeof POLICIES_VERSION; pathsVersion: typeof PATHS_VERSION;
  context: DecisionContext; condition: PathCondition; settings: PolicySettings;
  horizon: number; elapsed: number | null; remaining: number | null; effectiveSignalDeadline: number;
  lowerThresholdPct: number; upperThresholdPct: number; currency: string;
  settingsId: string; populationId: string; inputId: string;
  basis: { date: string; close: number; initialShares: number | null; capital: number; currency: string; price: string; cost: string };
  counts: { adopted: number; complete: number; censored: number; executable: number; commonExcluded: number };
  excluded: { id: string; reason: string }[];
  cases: PolicyCase[]; summaries: PolicySummary[];
}
type Snapshot = Extract<DecisionSnapshot, { ok: true }>;
class PolicyNumericalError extends Error {}
function finite(...values: number[]) { if (values.some((v) => !Number.isFinite(v))) throw new PolicyNumericalError("資金・比率または集計が数値計算範囲を超えました。"); }
export function validatePolicySettings(settings: PolicySettings): string[] {
  const errors: string[] = [];
  if (!Number.isFinite(settings.initialCapital) || settings.initialCapital <= 0 || settings.initialCapital > 1e12) errors.push("仮想資本は0より大きく1兆以下の表示通貨単位で指定してください。");
  if (!Number.isFinite(settings.costBps) || settings.costBps < 0 || settings.costBps > 1000) errors.push("片道費用は0〜1000bpsで指定してください。");
  if (typeof settings.reentryRule !== "string" || !Object.hasOwn(REENTRY_RULES, settings.reentryRule)) errors.push("再参入条件が不正です。");
  if (!Number.isFinite(settings.reentryThresholdPct) || settings.reentryThresholdPct < -100 || settings.reentryThresholdPct > 1000 || (settings.reentryRule === "rise" && settings.reentryThresholdPct < 0) || (settings.reentryRule === "fall" && settings.reentryThresholdPct > 0)) errors.push("再参入閾値は上昇条件で0〜1000%、下落条件で−100〜0%です。");
  if (!Number.isInteger(settings.signalDeadline) || settings.signalDeadline < 1 || settings.signalDeadline > 2520) errors.push("信号受付期限は1〜2520の整数で指定してください。");
  if (!Number.isFinite(settings.reentryFraction) || settings.reentryFraction <= 0 || settings.reentryFraction > 1) errors.push("再参入割合は0より大きく1以下の比率で指定してください。");
  return errors;
}
/** Shape/positive volume is only a model eligibility check, never proof of a real fill. */
export function policyTradable(row: PricePoint): boolean {
  if (row.missingQuoteFields?.length) return false;
  return [row.open, row.high, row.low, row.close, row.volume].every(Number.isFinite) && row.open > 0 && row.close > 0 && row.low > 0 && row.high >= Math.max(row.open, row.close) && row.low <= Math.min(row.open, row.close) && row.high >= row.low && row.volume > 0;
}
/** A scheduled close liquidation does not require an available opening price. */
export function policyTerminalTradable(row: PricePoint): boolean {
  if (row.missingQuoteFields?.some((field) => field !== "open")) return false;
  return [row.high, row.low, row.close, row.volume].every(Number.isFinite) && row.close > 0 && row.low > 0 && row.high >= row.close && row.low <= row.close && row.volume > 0;
}
function commonExclusion(path: DecisionPath): string | null {
  if (!path.complete || path.prices.length !== path.requestedSteps + 1) return "S03の予定期間が未完了";
  if (path.ohlc.openExecution === "unavailable") return "始値約定を利用できない価格（終値のみ・合成等）";
  if (!policyTerminalTradable(path.prices[path.requestedSteps])) return "共通の予定終端で清算を仮定できない（終値/高安不整合・欠損・出来高なし）";
  return null;
}
function order(kind: PolicyOrder["kind"], signalStep: number, scheduledStep: number): PolicyOrder {
  return { kind, signalStep, scheduledStep, executedStep: null, date: null, status: "unfilled", price: null, shares: 0, notional: 0, fee: 0, deferredSteps: [], reason: null };
}
/** Close-only signal. This function cannot inspect a next open or any later row. */
export function policyReentrySignal(settings: PolicySettings, decisionClose: number, previousClose: number, close: number): boolean {
  const change = 100 * (close / decisionClose - 1); finite(change);
  if (settings.reentryRule === "previous") return close >= previousClose;
  const order = compareDecisionPercent(change, settings.reentryThresholdPct);
  return settings.reentryRule === "rise" ? order >= 0 : order <= 0;
}
export function simulateDecisionPolicy(path: DecisionPath, settings: PolicySettings, id: PolicyId): PolicyRun {
  const errors = validatePolicySettings(settings); if (errors.length) throw new Error(errors.join(" "));
  const unavailable = commonExclusion(path); if (unavailable) throw new Error(unavailable);
  const capital = settings.initialCapital, rate = settings.costBps / 10000, R = path.requestedSteps;
  const initialShares = capital / path.decision.close; finite(initialShares);
  if (initialShares <= 0) throw new PolicyNumericalError("初期数量が数値計算の精度を下回りました。");
  let shares = initialShares, cash = 0, reductionDone = id === "hold";
  let entry: PolicyOrder | null = null;
  const reduction = id === "hold" ? null : order("reduction", 0, 1);
  const orders: PolicyOrder[] = reduction ? [reduction] : [];
  const points: PolicyPoint[] = [{ step: 0, date: path.decision.time, cash, shares, close: path.decision.close, equity: capital, returnPct: 0, openingEquityBeforeActions: null, valuation: "close" }];
  const fill = (trade: PolicyOrder, step: number, price: number, quantity: number, buy: boolean) => {
    const notional = quantity * price, fee = notional * rate;
    finite(notional, fee);
    cash += buy ? -(notional + fee) : notional - fee;
    shares += buy ? quantity : -quantity;
    finite(cash, shares);
    if (cash < 0 || shares < 0) throw new PolicyNumericalError("資金保存条件に反する残高です。");
    Object.assign(trade, { executedStep: step, date: path.prices[step].time, status: "filled", price, shares: quantity, notional, fee });
  };
  for (let step = 1; step <= R; step++) {
    const row = path.prices[step], tradable = policyTradable(row);
    const openingEquityBeforeActions = tradable ? cash + shares * row.open : null;
    if (openingEquityBeforeActions !== null) finite(openingEquityBeforeActions);
    if (reduction && !reductionDone) {
      if (tradable) { fill(reduction, step, row.open, id === "half" ? initialShares / 2 : initialShares, false); reductionDone = true; }
      else reduction.deferredSteps.push(step);
    }
    if (entry && entry.status === "unfilled") {
      if (tradable) {
        const budget = cash * settings.reentryFraction;
        let quantity = (budget / (1 + rate)) / row.open;
        finite(budget, quantity);
        // Round quantity down only when floating-point multiplication exceeds the cash budget.
        for (let attempt = 0; attempt < 8 && quantity * row.open + quantity * row.open * rate > budget; attempt++) quantity *= 1 - Number.EPSILON;
        if (!(quantity > 0) || quantity * row.open + quantity * row.open * rate > budget) throw new PolicyNumericalError("費用込み予算内の買付数量を数値精度内で表現できません。");
        fill(entry, step, row.open, quantity, true);
      } else entry.deferredSteps.push(step);
    }
    if (id === "reenter" && reductionDone && !entry && step <= Math.min(settings.signalDeadline, R - 1) && policyReentrySignal(settings, path.decision.close, path.prices[step - 1].close, row.close)) {
      entry = order("reentry", step, step + 1); orders.push(entry);
    }
    if (step === R && shares > 0) { const terminal = order("terminal", 0, R); orders.push(terminal); fill(terminal, step, row.close, shares, false); }
    const equity = cash + shares * row.close, returnPct = 100 * (equity / capital - 1); finite(equity, returnPct);
    points.push({ step, date: row.time, cash, shares, close: row.close, equity, returnPct, openingEquityBeforeActions, valuation: step === R ? "liquidated" : "close" });
  }
  for (const trade of orders) if (trade.status === "unfilled") trade.reason = "予定期間内に有効な次の寄りがなく未執行。残高は売買前のまま。";
  const decline = points.find((p) => p.returnPct < -POLICY_COMPARISON_EPSILON_PCT), recovered = decline ? points.find((p) => p.step > decline.step && p.returnPct >= -POLICY_COMPARISON_EPSILON_PCT) : undefined;
  const fees = orders.reduce((sum, trade) => sum + trade.fee, 0), notional = orders.reduce((sum, trade) => sum + trade.notional, 0);
  const adversePct = Math.min(0, ...points.map((p) => p.returnPct)), last = points[points.length - 1]; finite(fees, notional, notional / capital, adversePct);
  return { id, points, orders, finalCapital: last.equity, returnPct: last.returnPct, differenceFromHoldPct: 0, adversePct, fees, tradedNotional: notional, turnover: notional / capital, tradeCount: orders.filter((o) => o.status === "filled").length,
    recovery: { status: !decline ? "not-declined" : recovered ? "recovered" : "unrecovered", firstDeclineStep: decline?.step ?? null, stepFromDecision: recovered?.step ?? null, waitAfterDecline: recovered && decline ? recovered.step - decline.step : null },
    reentryStatus: id !== "reenter" ? "not-applicable" : !reductionDone ? "reduction-unfilled" : !entry ? "no-signal" : entry.status };
}
function quantile(values: number[], q: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b), at = (sorted.length - 1) * q, lo = Math.floor(at);
  const value = sorted[lo] * (1 - (at - lo)) + sorted[Math.ceil(at)] * (at - lo); finite(value); return value;
}
function mean(values: number[]): number | null {
  if (!values.length) return null;
  const value = values.reduce((sum, v) => sum + v / values.length, 0); finite(value); return value;
}
function summarize(cases: PolicyCase[], id: PolicyId, lower: number): PolicySummary {
  const runs = cases.map((item) => item.runs.find((run) => run.id === id)!);
  const recoveryCounts = { "not-declined": 0, recovered: 0, unrecovered: 0 };
  const lossPrecisionReason = Math.abs(lower) < POLICY_COMPARISON_EPSILON_PCT ? "損失閾値の絶対値が1e−10パーセントポイント未満で、資産計算の比較精度が不足します。割合を0や成功扱いにしません。" : null;
  for (const run of runs) recoveryCounts[run.recovery.status]++;
  return { id, n: runs.length, meanPct: mean(runs.map((r) => r.returnPct)), medianPct: quantile(runs.map((r) => r.returnPct), .5), q10Pct: quantile(runs.map((r) => r.returnPct), .1), lossFraction: runs.length && !lossPrecisionReason ? runs.filter((r) => compareDecisionPercent(r.returnPct, lower) <= 0).length / runs.length : null, lossPrecisionReason,
    meanDifferencePct: mean(runs.map((r) => r.differenceFromHoldPct)), q10DifferencePct: quantile(runs.map((r) => r.differenceFromHoldPct), .1), meanAdversePct: mean(runs.map((r) => r.adversePct)), worstAdversePct: runs.length ? Math.min(...runs.map((r) => r.adversePct)) : null,
    meanFees: mean(runs.map((r) => r.fees)), meanTurnover: mean(runs.map((r) => r.turnover)), meanTrades: mean(runs.map((r) => r.tradeCount)), recoveryCounts,
    meanRecoveryStep: mean(runs.flatMap((r) => r.recovery.stepFromDecision === null ? [] : [r.recovery.stepFromDecision])), meanWaitAfterDecline: mean(runs.flatMap((r) => r.recovery.waitAfterDecline === null ? [] : [r.recovery.waitAfterDecline])), unfilledOrders: runs.flatMap((r) => r.orders).filter((o) => o.status === "unfilled").length };
}
/** Deterministic 64-bit content label, not a signature or authenticity guarantee. */
export function policyContentId(value: unknown): string {
  const canonical = (item: unknown): unknown => {
    if (typeof item === "number" && !Number.isFinite(item)) return { $nonfinite: String(item) };
    if (Array.isArray(item)) return item.map(canonical);
    if (item && typeof item === "object") return Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([key, entry]) => [key, canonical(entry)]));
    return item;
  };
  const content = JSON.stringify(canonical(value)) ?? "undefined"; let hash = BigInt("14695981039346656037");
  for (let i = 0; i < content.length; i++) hash = BigInt.asUintN(64, (hash ^ BigInt(content.charCodeAt(i))) * BigInt("1099511628211"));
  return hash.toString(16).padStart(16, "0");
}
/** Both frozen model versions use this identifier grammar, with their original version prefix. */
export function decisionPolicySettingsId(context: DecisionContext, pathsSettingsId: string, condition: PathCondition, settings: PolicySettings, version: "policies-v1" | "policies-v1.1" = POLICIES_VERSION): string {
  return `${version}?${serializeDecisionContext(context)}&pathsSettings=${encodeURIComponent(pathsSettingsId)}&condition=${condition}&capital=${settings.initialCapital}&costBps=${settings.costBps}&rule=${settings.reentryRule}&triggerPct=${settings.reentryThresholdPct}&signalDeadline=${settings.signalDeadline}&fraction=${settings.reentryFraction}&terminal=scheduled-R-close&buy=fee-inclusive`;
}
export function buildDecisionPolicies(snapshot: Snapshot, context: DecisionContext, settings: PolicySettings, condition: PathCondition = "joint", upperPct = 5): DecisionPoliciesResult {
  const errors = validatePolicySettings(settings); if (errors.length) throw new Error(errors.join(" "));
  if (!["return", "volatility", "joint"].includes(condition)) throw new Error("類似条件が不正です。");
  const paths = buildDecisionPaths(snapshot, context, upperPct), group = paths.groups.find((g) => g.id === condition);
  const settingsId = decisionPolicySettingsId(context, paths.settingsId, condition, settings);
  const result: DecisionPoliciesResult = { status: paths.status, reason: paths.reason, pathsStatus: paths.status, modelVersion: POLICIES_VERSION, pathsVersion: PATHS_VERSION, context: { ...context }, condition, settings: { ...settings }, horizon: paths.horizon, elapsed: paths.elapsed, remaining: paths.remaining, effectiveSignalDeadline: Math.min(settings.signalDeadline, Math.max(0, (paths.remaining ?? 0) - 1)), lowerThresholdPct: paths.lowerThresholdPct, upperThresholdPct: paths.upperThresholdPct, currency: snapshot.basis.currency, settingsId,
    populationId: policyContentId({ version: PATHS_VERSION, settings: paths.settingsId, condition, adopted: group?.paths.map((p) => [p.candidate, p.complete]) ?? [] }),
    inputId: policyContentId({ version: POLICIES_VERSION, pathsVersion: PATHS_VERSION, currency: snapshot.basis.currency, context, prices: snapshot.basis.eligiblePrices }),
    basis: { date: snapshot.basis.lastCompleteDate, close: snapshot.basis.lastClose, initialShares: Number.isFinite(settings.initialCapital / snapshot.basis.lastClose) && settings.initialCapital / snapshot.basis.lastClose > 0 ? settings.initialCapital / snapshot.basis.lastClose : null, capital: settings.initialCapital, currency: snapshot.basis.currency, price: "APIが返す履歴基準の合成単位。調整状態は個別保証なし。追加配当・分割なし", cost: "片道bps×売買代金。税・現金金利0。過去購入費用なし。端株可、借入なし" },
    counts: { adopted: group?.counts.adopted ?? 0, complete: group?.counts.complete ?? 0, censored: group?.counts.censored ?? 0, executable: 0, commonExcluded: 0 }, excluded: [], cases: [], summaries: [] };
  if (paths.status !== "ready" || !group) return result;
  try {
    if (result.basis.initialShares === null) throw new PolicyNumericalError("初期数量が数値範囲を超えました。");
    finite(result.basis.initialShares);
    for (const path of group.paths.filter((p) => p.complete)) {
      const reason = commonExclusion(path);
      if (reason) { result.excluded.push({ id: path.candidate.id, reason }); continue; }
      const runs = (Object.keys(POLICY_LABELS) as PolicyId[]).map((id) => simulateDecisionPolicy(path, settings, id));
      for (const run of runs) { run.differenceFromHoldPct = run.returnPct - runs[0].returnPct; finite(run.differenceFromHoldPct); }
      result.cases.push({ id: path.candidate.id, originDate: path.candidate.originDate, decisionDate: path.candidate.decisionDate, terminalDate: path.prices[path.requestedSteps].time, currency: path.priceBasis.currency, decisionClose: path.decision.close, initialShares: settings.initialCapital / path.decision.close, prices: path.prices.map((p) => ({ ...p })), runs });
    }
    result.counts.executable = result.cases.length; result.counts.commonExcluded = result.excluded.length;
    result.summaries = (Object.keys(POLICY_LABELS) as PolicyId[]).map((id) => summarize(result.cases, id, paths.lowerThresholdPct));
    if (!result.cases.length) { result.status = "no-executable-cases"; result.reason = "同じ完了例のうち、共通の執行・終端条件で計算できる事例は0件です。方針別に分母を変えません。"; }
    return result;
  } catch (error) {
    if (!(error instanceof PolicyNumericalError)) throw error;
    return { ...result, status: "numerical-error", reason: "資金・比率または集計が数値範囲を超えました。事例を選別し直さず条件全体を計算不可にし、非有限値をチャートへ渡しません。", cases: [], summaries: [], counts: { ...result.counts, executable: 0 } };
  }
}
