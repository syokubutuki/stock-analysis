import { compareDecisionPercent } from "./decision-threshold";
import { serializeDecisionContext, type DecisionContext, type DecisionSnapshot } from "./decision-context";
import { populationFeature, POPULATION_VERSION } from "./decision-population";
import type { PricePoint } from "./types";

/** Units: all return/volatility values below are percentage units, never fractions. */
export const PATHS_VERSION = "paths-v1.1";
export const PATH_CONDITIONS = {
  return: { label: "騰落率が近い", description: "騰落率の差が5ポイント以内" },
  volatility: { label: "ボラが近い", description: "20日ボラの差が年率10ポイント以内" },
  joint: { label: "騰落率とボラの両方が近い", description: "上の2条件をともに満たす" },
} as const;
export type PathCondition = keyof typeof PATH_CONDITIONS;
export const PATH_BOOTSTRAP = { blockLength: 3, repetitions: 500, seed: 20261031, minComplete: 30, minBlocks: 10 } as const;
export interface PathFeatures { returnPct: number; volatilityPct: number }
export interface PathCandidate {
  id: string;
  originIndex: number;
  decisionIndex: number;
  originDate: string;
  decisionDate: string;
  features: PathFeatures;
  distance: { return: number; volatility: number; joint: number };
}
export interface DecisionPath {
  candidate: PathCandidate;
  priceBasis: { kind: "decision-close"; close: number; currency: string; returnUnit: "percent" };
  /** k=0 origin is decision; otherwise origin precedes decision by elapsed valid-close observations. */
  origin: PricePoint;
  decision: PricePoint;
  requestedSteps: number;
  availableSteps: number;
  availableStart: string;
  availableEnd: string;
  complete: boolean;
  /** Only observed rows, starting at the decision close. No future execution price for current sizing. */
  prices: PricePoint[];
  pathPct: number[];
  ohlc: { allObservedRowsValid: boolean; syntheticOrUnavailable: boolean; openExecution: "unavailable" | "unverified" };
  finalPct: number | null;
  adversePct: number;
  recovery: { status: "not-declined" | "recovered" | "unrecovered" | "censored"; firstDeclineStep: number | null; stepFromDecision: number | null; waitAfterDecline: number | null };
  firstPassage: { outcome: "upper" | "lower" | "not-reached" | "censored"; step: number | null };
}
export interface PathBand { step: number; n: number; q10: number | null; q50: number | null; q90: number | null }
export interface PathSummary { n: number; mean: number | null; q10: number | null; median: number | null; q90: number | null; belowFraction: number | null }
export interface PathInterval {
  meanPct: [number, number] | null;
  lossFraction: [number, number] | null;
  reason: string | null;
  completeCount: number;
  nonOverlappingBlocks: number;
}
export interface PathGroup {
  id: "unconditional" | PathCondition;
  label: string;
  counts: { candidates: number; featureEligible: number; matched: number; overlapExcluded: number; adopted: number; complete: number; censored: number };
  overlapExcluded: string[];
  paths: DecisionPath[];
  bands: PathBand[];
  terminal: PathSummary;
  adverseComplete: PathSummary;
  adversePartial: PathSummary;
  interval: PathInterval;
  recoveryCounts: Record<DecisionPath["recovery"]["status"], number>;
  passageCounts: Record<DecisionPath["firstPassage"]["outcome"], number>;
  years: { year: string; adopted: number; complete: number; censored: number }[];
}
export interface DecisionPathsResult {
  status: "ready" | "unknown-origin" | "at-horizon" | "past-horizon" | "insufficient-current" | "numerical-error";
  reason: string | null;
  mode: "start" | "elapsed" | "unknown";
  horizon: number;
  elapsed: number | null;
  remaining: number | null;
  current: PathFeatures | null;
  lowerThresholdPct: number;
  upperThresholdPct: number;
  settingsId: string;
  candidates: PathCandidate[];
  exclusions: { date: string; reason: string }[];
  groups: PathGroup[];
}
type Snapshot = Extract<DecisionSnapshot, { ok: true }>;
class PathNumericalError extends Error {}
function finiteNumbers(values: readonly number[]): void {
  if (values.some((value) => !Number.isFinite(value))) throw new PathNumericalError("価格比率または集計が数値計算の範囲を超えました。");
}

function quantile(sorted: number[], q: number): number | null {
  if (!sorted.length) return null;
  const x = (sorted.length - 1) * q, low = Math.floor(x), high = Math.ceil(x);
  const value = sorted[low] + (sorted[high] - sorted[low]) * (x - low);
  finiteNumbers([value]);
  return value;
}
function summarize(values: number[], threshold: number): PathSummary {
  finiteNumbers(values);
  const sorted = [...values].sort((a, b) => a - b), n = sorted.length;
  const result = { n, mean: n ? sorted.reduce((a, b) => a + b, 0) / n : null, q10: quantile(sorted, 0.1), median: quantile(sorted, 0.5), q90: quantile(sorted, 0.9), belowFraction: n ? sorted.filter((v) => compareDecisionPercent(v, threshold) <= 0).length / n : null };
  finiteNumbers(Object.values(result).filter((value): value is number => value !== null));
  return result;
}

/** Includes d itself, never d+1. Fixed physical scales: no fitted or full-history standardization. */
export function pathFeatures(prices: readonly PricePoint[], decisionIndex: number, elapsed: number): PathFeatures | null {
  if (!Number.isInteger(elapsed) || elapsed < 0 || decisionIndex - elapsed < 0 || decisionIndex < 20 || decisionIndex >= prices.length) return null;
  const volatilityPct = populationFeature(prices, decisionIndex, "volatility-20");
  const returnPct = elapsed === 0 ? populationFeature(prices, decisionIndex, "return-5") : 100 * (prices[decisionIndex]?.close / prices[decisionIndex - elapsed]?.close - 1);
  if (volatilityPct === null || returnPct === null) throw new PathNumericalError("特徴の価格比率・対数リターンを計算できません。");
  finiteNumbers([returnPct, volatilityPct]);
  return { returnPct, volatilityPct };
}

/** Matching boundaries are inclusive; a tiny tolerance only absorbs floating-point roundoff. */
export function pathDistance(a: PathFeatures, b: PathFeatures): PathCandidate["distance"] {
  const r = Math.abs(a.returnPct - b.returnPct) / 5;
  const v = Math.abs(a.volatilityPct - b.volatilityPct) / 10;
  finiteNumbers([r, v]);
  return { return: r, volatility: v, joint: Math.max(r, v) };
}

/** Ascending-time greedy selection on planned [d,d+remaining]; no outcome or completion input. */
export function selectNonOverlapping(candidates: readonly PathCandidate[], remaining: number): { adopted: PathCandidate[]; excluded: string[] } {
  const adopted: PathCandidate[] = [], excluded: string[] = [];
  let previousEnd = -Infinity;
  for (const candidate of [...candidates].sort((a, b) => a.decisionIndex - b.decisionIndex)) {
    if (candidate.decisionIndex <= previousEnd) excluded.push(candidate.id);
    else { adopted.push(candidate); previousEnd = candidate.decisionIndex + remaining; }
  }
  return { adopted, excluded };
}

/** Close-only event definitions, from the decision close, not a trade execution simulation. */
export function observeDecisionPath(snapshot: Snapshot, candidate: PathCandidate, remaining: number, lowerPct: number, upperPct: number): DecisionPath {
  const all = snapshot.basis.eligiblePrices;
  const prices = all.slice(candidate.decisionIndex, candidate.decisionIndex + remaining + 1);
  const availableSteps = prices.length - 1, complete = availableSteps === remaining;
  const base = prices[0].close, pathPct = prices.map((p) => 100 * (p.close / base - 1));
  finiteNumbers(pathPct);
  const decline = pathPct.findIndex((value, i) => i > 0 && value < 0);
  const recover = decline < 0 ? -1 : pathPct.findIndex((value, i) => i > decline && value >= 0);
  const passage = pathPct.findIndex((value, i) => i > 0 && (compareDecisionPercent(value, lowerPct) <= 0 || compareDecisionPercent(value, upperPct) >= 0));
  const validOHLC = prices.every((p) => !p.missingQuoteFields?.length && [p.open, p.high, p.low].every((v) => Number.isFinite(v) && v > 0) && p.low <= Math.min(p.open, p.close) && p.high >= Math.max(p.open, p.close));
  const synthetic = snapshot.basis.capabilities.openExecution === "unavailable" || prices.every((p) => p.open === p.close && p.high === p.close && p.low === p.close && !(p.volume > 0));
  return {
    candidate, priceBasis: { kind: "decision-close", close: base, currency: snapshot.basis.currency, returnUnit: "percent" },
    origin: all[candidate.originIndex], decision: prices[0], requestedSteps: remaining, availableSteps,
    availableStart: prices[0].time, availableEnd: prices.at(-1)!.time, complete, prices, pathPct,
    ohlc: { allObservedRowsValid: validOHLC, syntheticOrUnavailable: synthetic, openExecution: synthetic ? "unavailable" : "unverified" },
    finalPct: complete ? pathPct.at(-1)! : null, adversePct: Math.min(0, ...pathPct),
    recovery: { status: recover >= 0 ? "recovered" : !complete ? "censored" : decline >= 0 ? "unrecovered" : "not-declined", firstDeclineStep: decline >= 0 ? decline : null, stepFromDecision: recover >= 0 ? recover : null, waitAfterDecline: recover >= 0 ? recover - decline : null },
    firstPassage: { outcome: passage >= 0 ? compareDecisionPercent(pathPct[passage], upperPct) >= 0 ? "upper" : "lower" : complete ? "not-reached" : "censored", step: passage >= 0 ? passage : null },
  };
}

/** Circular moving blocks of 3 consecutive completed, time-ordered events; wrap at the end. */
export function pathBlockInterval(paths: readonly DecisionPath[], lowerPct: number): PathInterval {
  const values = paths.filter((p) => p.complete).sort((a, b) => a.candidate.decisionIndex - b.candidate.decisionIndex).map((p) => p.finalPct!);
  finiteNumbers(values);
  const n = values.length, blocks = Math.floor(n / PATH_BOOTSTRAP.blockLength);
  const empty = { meanPct: null, lossFraction: null, completeCount: n, nonOverlappingBlocks: blocks };
  if (n < PATH_BOOTSTRAP.minComplete || blocks < PATH_BOOTSTRAP.minBlocks) return { ...empty, reason: `完了${n}件・3事例単位の目安${blocks}ブロック。計算表示の下限は完了30件かつ10ブロックです。これは十分な独立証拠の保証ではありません。` };
  let seed: number = PATH_BOOTSTRAP.seed;
  const random = () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const means: number[] = [], fractions: number[] = [];
  for (let repetition = 0; repetition < PATH_BOOTSTRAP.repetitions; repetition++) {
    let sum = 0, losses = 0, used = 0;
    while (used < n) {
      const start = Math.floor(random() * n);
      for (let j = 0; j < PATH_BOOTSTRAP.blockLength && used < n; j++, used++) {
        const value = values[(start + j) % n];
        sum += value; if (compareDecisionPercent(value, lowerPct) <= 0) losses++;
      }
    }
    means.push(sum / n); fractions.push(losses / n);
  }
  finiteNumbers(means); finiteNumbers(fractions);
  means.sort((a, b) => a - b); fractions.sort((a, b) => a - b);
  return { completeCount: n, nonOverlappingBlocks: blocks, meanPct: [quantile(means, 0.025)!, quantile(means, 0.975)!], lossFraction: [quantile(fractions, 0.025)!, quantile(fractions, 0.975)!], reason: null };
}

function group(snapshot: Snapshot, candidates: PathCandidate[], total: number, featureEligible: number, remaining: number, lower: number, upper: number, id: PathGroup["id"]): PathGroup {
  const selection = selectNonOverlapping(candidates, remaining);
  const paths = selection.adopted.map((candidate) => observeDecisionPath(snapshot, candidate, remaining, lower, upper));
  const complete = paths.filter((p) => p.complete), censored = paths.filter((p) => !p.complete);
  const bands = Array.from({ length: remaining + 1 }, (_, step) => {
    const values = paths.filter((p) => p.availableSteps >= step).map((p) => p.pathPct[step]).sort((a, b) => a - b);
    return { step, n: values.length, q10: quantile(values, 0.1), q50: quantile(values, 0.5), q90: quantile(values, 0.9) };
  });
  const recoveryCounts: PathGroup["recoveryCounts"] = { "not-declined": 0, recovered: 0, unrecovered: 0, censored: 0 };
  const passageCounts: PathGroup["passageCounts"] = { upper: 0, lower: 0, "not-reached": 0, censored: 0 };
  for (const path of paths) { recoveryCounts[path.recovery.status]++; passageCounts[path.firstPassage.outcome]++; }
  const years = new Map<string, { year: string; adopted: number; complete: number; censored: number }>();
  for (const path of paths) {
    const year = path.candidate.decisionDate.slice(0, 4), row = years.get(year) ?? { year, adopted: 0, complete: 0, censored: 0 };
    row.adopted++; if (path.complete) row.complete++; else row.censored++; years.set(year, row);
  }
  return { id, label: id === "unconditional" ? "無条件（同じ計算可能候補）" : PATH_CONDITIONS[id].label,
    counts: { candidates: total, featureEligible, matched: candidates.length, overlapExcluded: selection.excluded.length, adopted: paths.length, complete: complete.length, censored: censored.length },
    overlapExcluded: selection.excluded, paths, bands,
    terminal: summarize(complete.map((p) => p.finalPct!), lower), adverseComplete: summarize(complete.map((p) => p.adversePct), lower), adversePartial: summarize(censored.map((p) => p.adversePct), lower), interval: pathBlockInterval(paths, lower), recoveryCounts, passageCounts, years: [...years.values()] };
}

/** Reused for frozen-record validation; this does not recalculate any predictions. */
export function decisionPathsSettingsId(context: DecisionContext, upperThresholdPct: number): string {
  return `${PATHS_VERSION}?${serializeDecisionContext(context)}&population=${POPULATION_VERSION}&upperPct=${upperThresholdPct}&returnScalePct=5&volScaleAnnualPct=10&overlap=planned-closed-ascending&block=circular3&repetitions=${PATH_BOOTSTRAP.repetitions}&seed=${PATH_BOOTSTRAP.seed}&minComplete=30&minBlocks=10`;
}

/** Source/coverage are retrieval diagnostics only; features and observations use basis exclusively. */
export function buildDecisionPaths(snapshot: Snapshot, context: DecisionContext, upperThresholdPct = 5): DecisionPathsResult {
  if (context.lossThreshold === undefined || !Number.isFinite(context.lossThreshold) || context.lossThreshold < -1 || context.lossThreshold >= 0) throw new Error("下側閾値はDecisionContext.lossThresholdの比率[-1,0)で明示してください。");
  if (!Number.isFinite(upperThresholdPct) || upperThresholdPct <= 0 || upperThresholdPct > 1000) throw new Error("上側閾値は0より大きく1000以下の%で指定してください。");
  const lowerThresholdPct = context.lossThreshold * 100;
  const { elapsed, remaining, eligiblePrices: prices } = snapshot.basis;
  const result: DecisionPathsResult = {
    status: "ready", reason: null, mode: elapsed === null ? "unknown" : elapsed === 0 ? "start" : "elapsed",
    horizon: context.horizon, elapsed, remaining, current: null, lowerThresholdPct, upperThresholdPct,
    settingsId: decisionPathsSettingsId(context, upperThresholdPct),
    candidates: [], exclusions: [], groups: [],
  };
  if (elapsed === null || remaining === null) return { ...result, status: "unknown-origin", reason: "起点が取得できた履歴より前のため、経過・残り期間を確定できません。" };
  if (elapsed >= context.horizon) return { ...result, status: elapsed === context.horizon ? "at-horizon" : "past-horizon", reason: elapsed === context.horizon ? "総検討期間に到達し、残り0日です。新たな将来経路は推定しません。" : "総検討期間を超えています。期間を自動延長せず、将来経路は推定しません。" };
  try {
    const current = pathFeatures(prices, prices.length - 1, elapsed);
    if (!current) return { ...result, status: "insufficient-current", reason: "現在の特徴計算に必要な21有効終値、またはk日前の起点が不足しています。" };
    result.current = current;
    const first = prices.length - snapshot.basis.historyPrices.length;
    for (let d = first; d < prices.length - 1; d++) {
      const features = pathFeatures(prices, d, elapsed);
      if (!features) { result.exclusions.push({ date: prices[d].time, reason: "21有効終値または同じk日経過の起点が不足" }); continue; }
      result.candidates.push({ id: prices[d].time, originIndex: d - elapsed, decisionIndex: d, originDate: prices[d - elapsed].time, decisionDate: prices[d].time, features, distance: pathDistance(features, current) });
    }
    const total = Math.max(0, snapshot.basis.historyPrices.length - 1);
    result.groups = [group(snapshot, result.candidates, total, result.candidates.length, remaining, lowerThresholdPct, upperThresholdPct, "unconditional"), ...Object.keys(PATH_CONDITIONS).map((id) => group(snapshot, result.candidates.filter((candidate) => candidate.distance[id as PathCondition] <= 1 + 1e-12), total, result.candidates.length, remaining, lowerThresholdPct, upperThresholdPct, id as PathCondition))];
    return result;
  } catch (error) {
    if (!(error instanceof PathNumericalError)) throw error;
    return { ...result, status: "numerical-error", reason: "有限で正の価格でも、価格比率・特徴・経路または集計が数値計算の範囲を超えました。分母や事例を選別し直さず、この条件全体の分布・区間・チャートを表示しません。", groups: [] };
  }
}
