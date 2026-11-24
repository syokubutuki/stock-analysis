// /today 層C「判断の記録」（docs/today-screen-design.md §4.5）の表示用の受け渡し。
// 採点・集計はしない。aggregateDecisionEvaluations() の出力（EvaluationCohort[]）と
// 確認の履歴（TodayLogEntry[]）から、画面に出す件数を数えて並べるだけの純粋関数。
//
// 約束:
//   ・前向きとして数えるのは origin === "prospective" のコホートだけ。成績（Brier・被覆）を出すのもそこだけ。
//     retrospective・local・unverified は件数だけを別に出す（成績に混ぜない）。
//   ・コホートの並びは aggregateDecisionEvaluations() の返す順のまま（/decision/records と同じ）。
//     コホートをまたいで Brier や被覆率を平均しない。足すのは件数だけ。
//   ・端末の確認の履歴は前向きの記録として数えない（§9.2・DV の固定点6）。

import type { EvaluationCohort, EvaluationOrigin, EvaluationState } from "./decision-evaluation";
import type { TodayLogEntry } from "./today-types";

export interface TodayLogSummary {
  /** 確認した回数（履歴の件数）。 */
  count: number;
  /** 確認したときに状態が変わっていた回数（verdict === "review"）。 */
  reviewCount: number;
  /** 「変えた」を選んだ回数（action === "changed"）。 */
  changedCount: number;
  /** 直近の確認（新しい順）。 */
  recent: TodayLogEntry[];
}

/** 確認の履歴の要約。履歴は古い順（appendLog の追記順）で受け取る。 */
export function summarizeTodayLog(log: readonly TodayLogEntry[], recentN = 5): TodayLogSummary {
  return {
    count: log.length,
    reviewCount: log.filter((e) => e.verdict === "review").length,
    changedCount: log.filter((e) => e.action === "changed").length,
    recent: [...log].reverse().slice(0, Math.max(0, recentN)),
  };
}

const zeroStates = (): Record<EvaluationState, number> => ({ waiting: 0, partial: 0, complete: 0, unavailable: 0 });
const zeroOrigins = (): Record<EvaluationOrigin, number> => ({ prospective: 0, retrospective: 0, local: 0, unverified: 0 });

export interface TodayEvaluationSummary {
  /** 評価に渡した記録の件数（全コホートの原本の合計）。 */
  recordCount: number;
  /** 時点確認済みの前向き・非重複の完了予測の件数（Σ cohort.prospectiveN。前向きのコホートにしか立たない）。 */
  prospectiveN: number;
  /** 前向きのコホートに属する記録の、状態別の件数。 */
  prospectiveStates: Record<EvaluationState, number>;
  /** 前向き以外（遡及・端末由来・時点未確認）の記録の、状態別の件数。成績には使わない。 */
  otherStates: Record<EvaluationState, number>;
  /** 出自別の記録の件数（Σ cohort.originCounts）。 */
  originCounts: Record<EvaluationOrigin, number>;
  /** 成績を出してよいコホート（origin === "prospective"）。並びは入力のまま。 */
  prospectiveCohorts: EvaluationCohort[];
  /** 件数だけを出すコホート（それ以外）。並びは入力のまま。 */
  otherCohorts: EvaluationCohort[];
}

/** EvaluationCohort[] を、前向きとそれ以外に分けて件数を数える。成績の値は作らない。 */
export function summarizeTodayEvaluations(cohorts: readonly EvaluationCohort[]): TodayEvaluationSummary {
  const out: TodayEvaluationSummary = {
    recordCount: 0,
    prospectiveN: 0,
    prospectiveStates: zeroStates(),
    otherStates: zeroStates(),
    originCounts: zeroOrigins(),
    prospectiveCohorts: [],
    otherCohorts: [],
  };
  for (const c of cohorts) {
    const prospective = c.origin === "prospective";
    out.recordCount += c.records.length;
    // prospectiveN は計算層が origin === "prospective" の完了予測だけから数えている。念のため前向きのコホートだけ足す。
    if (prospective) out.prospectiveN += c.prospectiveN;
    const states = prospective ? out.prospectiveStates : out.otherStates;
    for (const k of Object.keys(states) as EvaluationState[]) states[k] += c.stateCounts[k];
    for (const k of Object.keys(out.originCounts) as EvaluationOrigin[]) out.originCounts[k] += c.originCounts[k];
    (prospective ? out.prospectiveCohorts : out.otherCohorts).push(c);
  }
  return out;
}

/** 評価に要る銘柄（記録のある銘柄すべて。保有していない銘柄・見送りの記録も含む）。昇順・重複なし。 */
export function evaluationTickers(records: readonly { input: { frozen: { context: { ticker: string } } } }[]): string[] {
  return [...new Set(records.map((r) => r.input.frozen.context.ticker))].sort();
}

/** Brier（0〜1）の表示。null は「未計測」と理由。数字が無いことを良い成績に見せない。 */
export function brierText(v: number | null, reasonIfNull: string): string {
  return v === null || !Number.isFinite(v) ? `未計測（${reasonIfNull}）` : v.toFixed(4);
}

/** 被覆率（0〜1）の表示。null は「未計測」と理由。 */
export function coverageText(v: number | null, n: number, reasonIfNull: string): string {
  return v === null || !Number.isFinite(v) ? `未計測（${reasonIfNull}）` : `${(v * 100).toFixed(1)}%（n=${n}）`;
}
