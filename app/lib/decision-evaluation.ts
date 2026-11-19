import type { StockData, PricePoint } from "./types";
import { isDecisionDate, marketToday, serializeDecisionContext } from "./decision-context";
import { canonicalDecisionJson, decisionPathBandCoverage, type DecisionRecord, type DecisionFrozen } from "./decision-records";
import { policyContentId, simulateDecisionPolicy, POLICY_LABELS, type PolicyId, type PolicyRun } from "./decision-policies";
import type { DecisionPath } from "./decision-paths";
import type { AnalysisEvidence } from "./analysis-evidence";
import { compareDecisionPercent } from "./decision-threshold";
import { tokyoDailySessionTimestamp } from "./stock-daily-timing";
import { SANITIZER_VERSION } from "./price-sanity";
import { tseClosureReason } from "./tse-calendar";

export const EVALUATION_VERSION = "decision-evaluation-v1";
export type EvaluationState = "waiting" | "partial" | "complete" | "unavailable";
export type EvaluationOrigin = "prospective" | "retrospective" | "local" | "unverified";
export interface ForecastEvaluation {
  groupId: string; label: string; probability: number | null; baselineProbability: number | null;
  brier: number | null; baselineBrier: number | null; event: 0 | 1 | null;
  band: [number, number] | null; covered: boolean | null; widthPctPoints: number | null;
  bandCoverage: string; displayed: boolean; reasons: string[];
}
export interface DecisionEvaluation {
  serverConfirmed: boolean; recordId: string; ticker: string; basisDate: string; plannedEnd: string | null; terminalDate: string | null;
  remaining: number | null; observed: number; state: EvaluationState; reasons: string[];
  origin: EvaluationOrigin; timingReasons: string[]; firstFutureDate: string | null;
  returnPct: number | null; forecasts: ForecastEvaluation[];
  policies: { version: string | null; reason: string | null; runs: PolicyRun[]; comparisons: { chosen: PolicyId; alternative: PolicyId; differencePctPoints: number; differenceCapital: number }[] };
  dataQuality: StockData["dataQuality"] | null;
}
const finite = (v: number | null | undefined): v is number => typeof v === "number" && Number.isFinite(v);
export function scoreFrozenForecast(p: number | null, baseline: number | null, band: [number, number] | null, actualPct: number, thresholdPct: number) {
  const event: 0 | 1 = compareDecisionPercent(actualPct, thresholdPct) <= 0 ? 1 : 0;
  const validP = (value: number | null) => finite(value) && value >= 0 && value <= 1;
  const validBand = band && band.every(finite) && compareDecisionPercent(band[0], band[1]) <= 0;
  return { event, brier: validP(p) ? (p! - event) ** 2 : null, baselineBrier: validP(baseline) ? (baseline! - event) ** 2 : null,
    covered: validBand ? compareDecisionPercent(actualPct, band[0]) >= 0 && compareDecisionPercent(actualPct, band[1]) <= 0 : null,
    widthPctPoints: validBand ? band[1] - band[0] : null };
}
/** A planned interval is computed without the observed outcome or the record's success. */
export function plannedEvaluationDates(record: DecisionRecord): string[] | null {
  const f = record.input.frozen, R = f.basis.remaining;
  if (f.context.market !== "JP" || !f.context.ticker.endsWith(".T") || !R || R > 2520 || !isDecisionDate(f.basis.lastCompleteDate)) return null;
  const dates: string[] = [], date = new Date(`${f.basis.lastCompleteDate}T00:00:00Z`);
  for (let i = 0; dates.length < R && i < R * 5 + 30; i++) {
    date.setUTCDate(date.getUTCDate() + 1); const day = date.toISOString().slice(0, 10);
    if (day < "2000-01-01" || day > "2099-12-31") return null;
    if (!tseClosureReason(day)) dates.push(day);
  }
  return dates.length === R ? dates : null;
}
function basisMatches(record: DecisionRecord, stock: StockData, rows: PricePoint[]): boolean {
  const f = record.input.frozen, basis = rows.find((p) => p.time === f.basis.lastCompleteDate), w = f.inspectionBasis;
  const prior = rows.filter((p) => p.time <= f.basis.lastCompleteDate);
  const window = w ? prior.filter((p) => p.time >= w.windowStart && p.time <= w.date) : prior;
  return stock.ticker === f.context.ticker && stock.currency === f.basis.currency && f.sanitizerVersion === SANITIZER_VERSION && basis?.close === f.basis.lastClose &&
    (w ? window.length === w.windowCount && policyContentId({ prices: window, currency: stock.currency }) === w.windowId : policyContentId({ prices: prior, currency: stock.currency, sanitizerVersion: f.sanitizerVersion }) === f.basis.inputId);
}
function timing(record: DecisionRecord, stock: StockData | null, dates: string[] | null, future: PricePoint[], state: EvaluationState, now: Date): Pick<DecisionEvaluation, "origin" | "timingReasons"> {
  const f = record.input.frozen, receipt = record.receipt, timingReasons: string[] = [];
  if (record.input.origin === "retrospective" || receipt?.origin === "retrospective") return { origin: "retrospective", timingReasons: ["遡及・過去as-ofの記録は前向き成績と分けます。", ...(receipt?.timing.reasons ?? [])] };
  if (!receipt || record.input.origin !== "online-attempt" || receipt.origin !== "server-online" || receipt.submission !== "direct") return { origin: "local", timingReasons: ["端末由来・受付未確認・後日同期は前向きへ格上げしません。"] };
  if (receipt.timing.status === "excluded" || f.context.asOf !== receipt.timing.serverMarketDate || marketToday(f.context.market, new Date(receipt.serverFrozenAt)) !== f.context.asOf) return { origin: "retrospective", timingReasons: ["サーバー受付時点の適格条件外です。過去as-of等の理由は元の受付記録を確認してください。", ...receipt.timing.reasons] };
  const meta = stock?.dailyTiming;
  if (!dates || !meta || meta.version !== 1 || meta.source !== "yahoo-chart" || meta.timezone !== "Asia/Tokyo" || meta.exchange !== "JPX") timingReasons.push("取引所・現地時刻の根拠不足。日付ラベルだけでは前向きと証明できません。");
  else {
    const firstStart = Date.parse(`${dates[0]}T09:00:00+09:00`);
    if (!Number.isFinite(Date.parse(receipt.serverFrozenAt)) || Date.parse(receipt.serverFrozenAt) >= firstStart) timingReasons.push("最初の予定将来足の寄り以前に凍結されていません。同日既知の寄りを飛ばしません。");
    if (!Number.isFinite(Date.parse(meta.retrievedAt)) || Date.parse(meta.retrievedAt) > now.getTime() || Date.parse(meta.retrievedAt) <= Date.parse(receipt.serverFrozenAt)) timingReasons.push("凍結後の価格取得時刻を確認できません。");
    for (const row of future.slice(0, f.basis.remaining ?? 0)) {
      if (tokyoDailySessionTimestamp(stock!, row.time) === null) { timingReasons.push("必要な日足の取引所現地日・09:00のraw timestampが一意に一致しません。"); break; }
    }
  }
  if (state === "unavailable") timingReasons.push("必要期間の価格・基準または連続性を確認できません。");
  if (!future.length) timingReasons.push("最初の将来観測を待っています。");
  return { origin: timingReasons.length ? "unverified" : "prospective", timingReasons: timingReasons.length ? timingReasons : ["直接のサーバー凍結が第一予定取引時刻より前。必要期間の東証暦とraw timestamp・基準窓が一致（実約定の証明ではありません）。"] };
}
export function evaluateDecisionRecord(record: DecisionRecord, stock: StockData | null, now = new Date(), sourceError?: string, verification: { serverConfirmed?: boolean } = {}): DecisionEvaluation {
  const f = record.input.frozen, R = f.basis.remaining, dates = plannedEvaluationDates(record), reasons: string[] = [];
  const result: DecisionEvaluation = { serverConfirmed: verification.serverConfirmed === true, recordId: record.input.id, ticker: f.context.ticker, basisDate: f.basis.lastCompleteDate, plannedEnd: dates?.at(-1) ?? null, terminalDate: null, remaining: R, observed: 0, state: "waiting", reasons, origin: "unverified", timingReasons: [], firstFutureDate: null, returnPct: null, forecasts: [], policies: { version: f.policies?.modelVersion ?? null, reason: null, runs: [], comparisons: [] }, dataQuality: stock?.dataQuality ?? null };
  const today = marketToday(f.context.market, now);
  const retrievedDay = stock?.dailyTiming && Number.isFinite(Date.parse(stock.dailyTiming.retrievedAt)) ? marketToday(f.context.market, new Date(stock.dailyTiming.retrievedAt)) : null;
  const confirmedBefore = retrievedDay && retrievedDay < today ? retrievedDay : today;
  const rows = stock?.prices.filter((p) => isDecisionDate(p.time) && p.time < confirmedBefore && (!dates || p.time <= dates.at(-1)!)) ?? [];
  const future = rows.filter((p) => p.time > f.basis.lastCompleteDate), observed = future.slice(0, R ?? 0);
  result.observed = observed.length; result.firstFutureDate = future[0]?.time ?? null;
  if (!stock) reasons.push(sourceError ?? "価格を未取得です。記録を消さず評価不可とします。");
  if (R === null || R <= 0) reasons.push("固定した残り期間が不明または0です。");
  if (stock && (!rows.every((p, i) => i === 0 || p.time > rows[i - 1].time) || stock.prices.some((p) => !isDecisionDate(p.time)))) reasons.push("日付・重複・順序が不正です。");
  if (stock && !basisMatches(record, stock, rows)) reasons.push("凍結基準・直近点検窓（旧記録は全履歴）・通貨・修復版が一致しません。予測を再計算して埋めません。");
  if (observed.some((p) => !finite(p.close) || p.close <= 0)) reasons.push("途中の無効終値を飛ばして期間を延長しません。");
  if (stock && dates) {
    const due = dates.filter((day) => day < confirmedBefore), expected = dates.slice(0, Math.max(due.length, observed.length));
    if (due.some((day) => !future.some((p) => p.time === day)) || observed.some((p, i) => p.time !== expected[i])) reasons.push("必要期間に東証立会日の欠測または余分な日付があります。第一行を飛ばして採点しません。");
  }
  result.state = reasons.length ? "unavailable" : !observed.length ? "waiting" : observed.length < R! ? "partial" : "complete";
  Object.assign(result, timing(record, stock, dates, observed, result.state, now));
  if (!result.serverConfirmed) {
    if (result.origin === "prospective") result.origin = "unverified";
    result.timingReasons.push("この所有者の現在のサーバー応答と保存時の判断内容・受付記録の一致を確認できません。非公式な端末の検算として扱い、前向き実績には数えません。");
  }
  if (retrievedDay && retrievedDay < today && result.state !== "complete") result.timingReasons.push("取得した市場当日の日足は未確定として除外しています。キャッシュの取得日が古いため、新しい取得が必要です。");
  if (!dates) reasons.push("取引所の完全な予定日カレンダーがなく欠測・期間重複の完全性は未確認です。");
  if (result.state === "complete") {
    result.terminalDate = observed.at(-1)!.time;
    const value = 100 * (observed.at(-1)!.close / f.basis.lastClose - 1);
    if (Number.isFinite(value)) result.returnPct = value; else { result.state = "unavailable"; reasons.push("終値リターンが数値範囲外です。"); }
  }
  if (f.paths) {
    const baseline = f.paths.groups.find((g) => g.id === "unconditional");
    result.forecasts = f.paths.groups.map((g) => {
      const t = g.terminal, band: [number, number] | null = finite(t.q10) && finite(t.q90) ? [t.q10, t.q90] : null;
      const scored = result.returnPct === null ? { event: null, brier: null, baselineBrier: null, covered: null, widthPctPoints: band ? band[1] - band[0] : null } : scoreFrozenForecast(t.belowFraction, baseline?.terminal.belowFraction ?? null, band, result.returnPct, f.paths!.target.lowerThresholdPct);
      return { groupId: g.id, label: g.label, probability: t.belowFraction, baselineProbability: baseline?.terminal.belowFraction ?? null, band, ...scored, bandCoverage: decisionPathBandCoverage(f.paths!, g).status, displayed: f.paths!.s03Display?.matchingGroupIds.includes(g.id) ?? false, reasons: [t.belowFraction === null ? "確率未保存。点予測から作りません。" : "", !band ? "終端経験分位が未保存。推定区間で代用しません。" : "", !f.paths!.s03Display?.matchingGroupIds.includes(g.id) ? "S03のこの群の実表示は未確認。S04内計算と区別。" : ""].filter(Boolean) };
    });
  } else reasons.push("凍結した終端予測はありません。確率を後付けしません。");
  const policy = f.policies;
  if (!policy) result.policies.reason = "方針の固定設定がありません。";
  else if (policy.modelVersion !== "policies-v1.1") result.policies.reason = "旧policies-v1の執行規則は未対応。v1.1へ置換して採点しません。";
  else if (result.state !== "complete") result.policies.reason = "必要な将来経路が完了・確認できていません。";
  else {
    const basis = rows.find((p) => p.time === f.basis.lastCompleteDate)!;
    const path = { complete: true, prices: [basis, ...observed], requestedSteps: R, decision: basis, ohlc: { openExecution: f.basis.capabilities.openExecution } } as DecisionPath;
    try {
      result.policies.runs = (Object.keys(POLICY_LABELS) as PolicyId[]).map((id) => simulateDecisionPolicy(path, policy.settings, id));
      const hold = result.policies.runs[0]; for (const run of result.policies.runs) run.differenceFromHoldPct = run.returnPct - hold.returnPct;
      if (record.input.choice !== "defer") { const chosen = result.policies.runs.find((r) => r.id === record.input.choice)!; result.policies.comparisons = record.input.rejected.map((id) => { const alt = result.policies.runs.find((r) => r.id === id)!; return { chosen: chosen.id, alternative: id, differencePctPoints: chosen.returnPct - alt.returnPct, differenceCapital: chosen.finalCapital - alt.finalCapital }; }); }
    } catch (error) { result.policies.reason = error instanceof Error ? error.message : "共通執行条件で評価できません。"; }
  }
  return result;
}
function evaluationPopulationView(frozen: DecisionFrozen): Record<string, string> {
  const population = frozen.population;
  const view = population.status === "observed" ? population.display.view : population.view;
  if (view.composition !== undefined && view.composition !== "current") return view;
  // The legacy default and S10's explicit current-list selector describe the same universe.
  const current = { ...view };
  delete current.composition;
  delete current.compositionId;
  return current;
}

/** Model specification, not a date/input realization: comparable different days can share a cohort. */
export function decisionEvaluationSpec(record: DecisionRecord): string {
  const f = record.input.frozen, p = f.policies, paths = f.paths, pop = evaluationPopulationView(f);
  return canonicalDecisionJson({ evaluation: EVALUATION_VERSION,
    ticker: f.context.ticker, market: f.context.market, history: f.context.historicalRange, H: f.context.horizon, k: f.basis.elapsed, R: f.basis.remaining, currency: f.basis.currency, sanitizer: f.sanitizerVersion, comparisonLoss: f.comparisonLoss,
    populationRule: pop, populationObservation: f.population.status === "observed" ? { version: f.population.display.version, cohort: f.population.display.result.cohort.id, indicator: f.population.display.result.indicator, threshold: f.population.display.result.threshold } : null, 
    paths: paths ? {
      version: paths.version, target: { ...paths.target, basisDate: undefined, basisClose: undefined }, upper: paths.upperThresholdPct, groups: paths.groups.map((g) => g.id), source: paths.source, s03Groups: paths.s03Display?.matchingGroupIds ?? null } : null, 
    policy: p ? {
      version: p.modelVersion, settings: p.settings, condition: p.condition, price: p.basis.price, cost: p.basis.cost } : null, 
    choice: record.input.choice, rejected: [...record.input.rejected].sort() });
}
export interface EvaluationCohort {
  serverConfirmed: boolean;
  origin: EvaluationOrigin; policyComparisons: { chosen: PolicyId; alternative: PolicyId; n: number; meanDifferencePctPoints: number | null }[];
  policyMetrics: { id: PolicyId; n: number; meanFees: number | null; lossFraction: number | null }[];
  id: string; spec: string; period: { start: string; end: string }; records: string[]; stateCounts: Record<EvaluationState, number>;
  admitted: string[]; duplicates: { id: string; reason: string }[]; unknownOverlap: string[];
  forecast: { groupId: string; n: number; brier: number | null; baselineN: number; pairedBrier: number | null; baselineBrier: number | null; coverageN: number; coverage: number | null; widthPctPoints: number | null }[];
  prospectiveN: number; prospectiveBrier: number | null; policyN: number; meanChosenDifference: number | null; originCounts: Record<EvaluationOrigin, number>;
}
const average = (values: number[]) => values.length ? values.reduce((a, b) => a + b / values.length, 0) : null;
export function aggregateDecisionEvaluations(records: DecisionRecord[], evaluations: DecisionEvaluation[]): EvaluationCohort[] {
  const byId = new Map(evaluations.map((evaluation) => [evaluation.recordId, evaluation]));
  const buckets = new Map<string, DecisionRecord[]>();
  for (const record of records) {
    const spec = decisionEvaluationSpec(record);
    const year = record.input.frozen.context.asOf.slice(0, 4);
    const origin = byId.get(record.input.id)?.origin ?? "unverified";
    const confirmed = byId.get(record.input.id)?.serverConfirmed === true;
    const key = `${spec}|freeze-year:${year}|origin:${origin}|server-confirmed:${confirmed}`;
    buckets.set(key, [...(buckets.get(key) ?? []), record]);
  }

  const recordCounts = new Map<string, number>();
  for (const record of records) recordCounts.set(record.input.id, (recordCounts.get(record.input.id) ?? 0) + 1);
  const ordered = [...records].sort((a, b) =>
    a.input.frozen.basis.lastCompleteDate.localeCompare(b.input.frozen.basis.lastCompleteDate)
    || (a.receipt?.serverFrozenAt ?? a.input.clientCreatedAt).localeCompare(b.receipt?.serverFrozenAt ?? b.input.clientCreatedAt)
    || a.input.id.localeCompare(b.input.id));
  const admissions = new Map<string, { end: string }>();
  const excluded = new Map<string, string>();
  const accepted = new Set<string>();
  const unknown = new Set<string>();
  // Keep selection continuous across reporting years; a reporting boundary cannot make overlap independent.
  for (const record of ordered) {
    if (recordCounts.get(record.input.id)! > 1) {
      excluded.set(record.input.id, "同一記録IDの入力が複数あるため、どの内容も独立した評価件数へ採用しません。");
      continue;
    }
    const dates = plannedEvaluationDates(record);
    const start = record.input.frozen.basis.lastCompleteDate;
    const origin = byId.get(record.input.id)?.origin ?? "unverified";
    const confirmed = byId.get(record.input.id)?.serverConfirmed === true;
    const rule = `${decisionEvaluationSpec(record)}|origin:${origin}|server-confirmed:${confirmed}`;
    const previous = admissions.get(rule);
    if (!dates) {
      unknown.add(record.input.id);
    } else if (previous && start <= previous.end) {
      excluded.set(record.input.id, `同銘柄・同日/予定保有期間が先行記録の${previous.end}までと重複（結果非依存の基準日順・同日は受付順・年度をまたいで除外）`);
    } else {
      accepted.add(record.input.id);
      admissions.set(rule, { end: dates.at(-1)! });
    }
  }

  return [...buckets.entries()].map(([key, items]) => {
    const admitted = items.filter((record) => accepted.has(record.input.id)).map((record) => record.input.id);
    const duplicates = items.flatMap((record) => excluded.has(record.input.id)
      ? [{ id: record.input.id, reason: excluded.get(record.input.id)! }]
      : []);
    const unknownOverlap = items.filter((record) => unknown.has(record.input.id)).map((record) => record.input.id);
    const all = items.flatMap((record) => byId.get(record.input.id) ?? []);
    const selected = all.filter((evaluation) => admitted.includes(evaluation.recordId));
    const completed = selected.filter((evaluation) => evaluation.state === "complete");
    const stateCounts = { waiting: 0, partial: 0, complete: 0, unavailable: 0 };
    const originCounts = { prospective: 0, retrospective: 0, local: 0, unverified: 0 };
    for (const evaluation of all) {
      stateCounts[evaluation.state]++;
      originCounts[evaluation.origin]++;
    }

    const groups = [...new Set(completed.flatMap((evaluation) => evaluation.forecasts.map((forecast) => forecast.groupId)))];
    const forecast = groups.map((groupId) => {
      const rows = completed.flatMap((evaluation) => evaluation.forecasts.filter((value) => value.groupId === groupId));
      const scored = rows.filter((value) => value.brier !== null && value.baselineBrier !== null);
      const covered = rows.filter((value) => value.covered !== null);
      return {
        groupId,
        n: rows.filter((value) => value.brier !== null).length,
        brier: average(rows.flatMap((value) => value.brier === null ? [] : [value.brier])),
        baselineN: scored.length,
        pairedBrier: average(scored.map((value) => value.brier!)),
        baselineBrier: average(scored.map((value) => value.baselineBrier!)),
        coverageN: covered.length,
        coverage: average(covered.map((value) => Number(value.covered))),
        widthPctPoints: average(covered.map((value) => value.widthPctPoints!)),
      };
    });
    const firstFrozen = items[0].input.frozen;
    const activeGroup = firstFrozen.policies?.condition
      ?? firstFrozen.paths?.s03Display?.selectedGroupId
      ?? firstFrozen.paths?.groups.find((group) => group.id !== "unconditional")?.id
      ?? "unconditional";
    const prospective = completed.filter((evaluation) => evaluation.origin === "prospective")
      .flatMap((evaluation) => evaluation.forecasts.filter((value) => value.groupId === activeGroup && value.brier !== null));
    const policyMetrics = (Object.keys(POLICY_LABELS) as PolicyId[]).flatMap((id) => {
      const runs = completed.flatMap((evaluation) => evaluation.policies.runs.filter((run) => run.id === id));
      const threshold = firstFrozen.policies?.lowerThresholdPct;
      return runs.length ? [{
        id,
        n: runs.length,
        meanFees: average(runs.map((run) => run.fees)),
        lossFraction: threshold === undefined || Math.abs(threshold) < 1e-10
          ? null
          : average(runs.map((run) => Number(compareDecisionPercent(run.returnPct, threshold) <= 0))),
      }] : [];
    });
    const pairs = completed.flatMap((evaluation) => evaluation.policies.comparisons);
    const policyComparisons = [...new Set(pairs.map((pair) => `${pair.chosen}:${pair.alternative}`))].map((pairKey) => {
      const rows = pairs.filter((pair) => `${pair.chosen}:${pair.alternative}` === pairKey);
      return {
        chosen: rows[0].chosen,
        alternative: rows[0].alternative,
        n: rows.length,
        meanDifferencePctPoints: average(rows.map((pair) => pair.differencePctPoints)),
      };
    });
    const dates = items.map((record) => record.input.frozen.context.asOf).sort();
    return {
      serverConfirmed: all[0]?.serverConfirmed === true,
      origin: all[0]?.origin ?? "unverified",
      policyMetrics,
      policyComparisons,
      id: policyContentId(key),
      spec: decisionEvaluationSpec(items[0]),
      period: { start: dates[0], end: dates.at(-1)! },
      records: items.map((record) => record.input.id),
      stateCounts,
      admitted,
      duplicates,
      unknownOverlap,
      forecast,
      prospectiveN: prospective.length,
      prospectiveBrier: average(prospective.map((value) => value.brier!)),
      policyN: completed.filter((evaluation) => evaluation.policies.runs.length).length,
      meanChosenDifference: pairs.length && items[0].input.rejected.length === 1
        ? average(pairs.map((pair) => pair.differencePctPoints))
        : null,
      originCounts,
    };
  });
}
export function evaluationEvidence(cohort: EvaluationCohort): AnalysisEvidence {
  return { method: cohort.prospectiveN ? "forward-record" : "descriptive", statement: cohort.serverConfirmed ? "現在のサーバー正本と一致する固定した判断の評価です。成績の良し悪しや投資効果の立証とは別です。" : "正本照合が未確認の非公式な端末検算です。公式の前向き実績・根拠として扱いません。", period: cohort.period, modelVersion: EVALUATION_VERSION, sample: { count: cohort.prospectiveN, unit: "件の時点確認済み・非重複の完了予測", dependence: "同じ銘柄・相場局面の依存は残る" }, comparison: "同時凍結した無条件確率／同じ経路の指定代替方針", performance: { status: cohort.prospectiveN ? "inconclusive" : "unmeasured", description: cohort.prospectiveN ? "記述集計のみ。有意性・因果効果・独立した証拠数を推定していません。" : "前向き0件・観測待ち。遡及・端末・時点未確認を混ぜません。" }, limitations: ["少数・細分化は不足のまま保持し、他の版・設定・期間の成績を転用しません。", "全方針は仮想資本の試算。実約定・実現損益ではありません。"] };
}
export function decisionRecordReturnHref(record: DecisionRecord, section: "population" | "paths" | "compare" = "compare"): string {
  const f = record.input.frozen;
  const params = serializeDecisionContext(f.context);
  const view = f.population.status === "observed" ? f.population.display.view : f.population.view;
  for (const [key, value] of Object.entries(view)) params.set(key, value);
  if (section !== "population" && f.paths) params.set("upperPct", String(f.paths.upperThresholdPct));
  if (section === "paths") {
    // This is the actual S03 display, which can differ from the later S04 choice.
    if (f.paths?.s03Display) params.set("condition", f.paths.s03Display.selectedGroupId);
  } else if (section === "compare" && f.policies) {
    const policy = f.policies;
    const settings = {
      condition: policy.condition,
      capital: policy.settings.initialCapital,
      costBps: policy.settings.costBps,
      rule: policy.settings.reentryRule,
      triggerPct: policy.settings.reentryThresholdPct,
      deadline: policy.settings.signalDeadline,
      allocationPct: policy.settings.reentryFraction * 100,
    };
    for (const [key, value] of Object.entries(settings)) params.set(key, String(value));
  }
  return `/decision/${section}?${params}`;
}

/** Match the calculated model/target/population rule, without borrowing another model's results. */
export function decisionEvidenceScope(f: DecisionFrozen, section: "population" | "paths" | "compare"): string | null {
  const view = evaluationPopulationView(f);
  const common = { ticker: f.context.ticker, market: f.context.market, history: f.context.historicalRange, H: f.context.horizon, k: f.basis.elapsed, R: f.basis.remaining, currency: f.basis.currency, sanitizer: f.sanitizerVersion, comparisonLoss: section === "population" ? f.context.lossThreshold ?? null : f.comparisonLoss, view };
  if (section === "population") return f.population.status === "observed" ? canonicalDecisionJson({ common, section, model: f.population.display.version, cohort: f.population.display.result.cohort.id, indicator: f.population.display.result.indicator, threshold: f.population.display.result.threshold }) : null;
  const p = f.paths;
  if (section === "paths") {
    const display = p?.s03Display;
    // A displayed but unstored group cannot lend another group's score to S03.
    if (!p || !display || !display.matchingGroupIds.includes(display.selectedGroupId)
      || !p.groups.some((group) => group.id === display.selectedGroupId)) return null;
  }
  const target = p ? { ...p.target, basisDate: undefined, basisClose: undefined } : null;
  const paths = p ? { model: p.version, target, upper: p.upperThresholdPct, groups: p.groups.map((g) => g.id) } : null;
  return canonicalDecisionJson({ common, section, paths, policy: section === "compare" && f.policies ? { model: f.policies.modelVersion, settings: f.policies.settings, condition: f.policies.condition, price: f.policies.basis.price, cost: f.policies.basis.cost } : null });
}
