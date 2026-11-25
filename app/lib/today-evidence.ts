// /today の各項目に添える根拠（AnalysisEvidence）。設計書 docs/today-screen-design.md §7・§6。
//
// 画面のコンポーネントには文面を直書きせず、ここから受け取って <EvidenceSummary> に渡す。
// 期間・標本数が実行時に決まる項目は関数にして、計算層の TodayRisk をそのまま受ける。
//
// 文面の規則（§7「見せ方の規則」・§13）:
// - 方式と成績は別の属性。成績は §7 の表のとおり（退避規則は mixed、段階は unmeasured、
//   「—」の行は performance を付けない）。
// - 「有意でない」を「効果がない」と書かない。上昇・下落の見込みや売買の推奨に読める文を書かない。
// - 退避規則の数字は docs/bank-derisk-research.md と docs/derisk-rule-design.md にあるものだけ。
//   ここで新しい数字を作らない。

import type { AnalysisEvidence } from "./analysis-evidence";
import { TODAY_BRIEF_VERSION, type TodayCrisis, type TodayRisk } from "./today-types";

const MODEL_VERSION = `today-brief v${TODAY_BRIEF_VERSION}`;

// ───────────────────────── 退避規則 ─────────────────────────

/**
 * 退避規則（stress-hyst）の根拠。研究の記録で、保有銘柄ごとの成績ではない。
 * 銘柄別の成績は並べない（derisk-rule-design.md §7.5）。成績は1銘柄版 regime-derisk にある。
 */
export const DERISK_EVIDENCE: AnalysisEvidence = {
  method: "time-separated-validation",
  statement:
    "これは保険である。前日までに確定した4つの指標のうち2つ以上が点灯したら現金、全指標が5営業日続けて消灯したら保有に戻す固定の規則で、方向は当てません。研究では設計の多くを2018年以降のデータを見て決めており、2006〜2017年が時間外の検証にあたります。",
  period: { start: "2006-09", end: "2026-10" },
  settingsId: "stress-hyst（k_in=2・calm_n=5）",
  sample: { count: 3, unit: "銘柄の等ウェイト（3メガバンク）", dependence: "3行の相関は高く、独立な標本ではない" },
  comparison: "同じ銘柄の買い持ち。片道5bp",
  performance: {
    status: "mixed",
    description: "研究標本で最大ドローダウンは縮小、年率の上積みは有意でない、V字の急落では買い持ちより悪化。銘柄別の成績はここに並べない。",
  },
  limitations: [
    "最大ドローダウンは研究標本（3メガバンク等ウェイト・2006-09〜2026-10・片道5bp）で、買い持ち −83.0% に対し規則 −33.6% に縮小した。規則側は4つの時代すべてで −25〜−34%。",
    "年率の上積みは有意でない。研究標本のブートストラップで、年率差の90%区間は [−4.5pt, +13.4pt] と0をまたぐ。0と区別できないという意味で、効果が0だと示したものではない。強い上昇相場（2018〜2026）では年率 22.6% → 16.5% と買い持ちに劣後した。",
    // 画面（層A）はこの文を「アプリの10年標本では偶然と区別できない」の書き出しで拾う。書き出しを変えないこと。
    "アプリの10年標本では偶然と区別できない。研究の強さは2008年を避けたことに由来し、上昇相場だけの10年標本ではそれが現れない。",
    "V字の急落では逆効果だった。2024年8月（買い持ち −14.9% に対し規則 −25.7%）と2026年3月（−6.2% に対し −14.1%）で買い持ちより悪化した。指標は前日までの確定値なので、1日で終わる急落そのものは避けられず、急落の後に退避して戻りを逃す。",
    "設計に使っていない7銘柄（銀行以外を含む）では、最大ドローダウンは7中6で改善し、年率は一貫しなかった。",
    "最終定義の微調整は全期間を見て行った。税・信用取引の金利・現金の運用益は考慮せず、約定は始値を仮定している。",
  ],
};

// ───────────────────────── 共通の注記 ─────────────────────────

/** 期間・営業日数。計算層の TodayRisk の該当フィールドをそのまま渡せる。 */
export type TodayPeriodContext = Pick<TodayRisk, "commonStart" | "commonEnd" | "commonDays">;

/** 円の数字に添える注記に要るもの。TodayRisk をそのまま渡せる。 */
export type TodayRiskEvidenceContext = TodayPeriodContext & Pick<TodayRisk, "mode" | "excludedNoShares" | "excludedNonJpy" | "excludedNoPrice" | "hasMargin">;

/** §3.2「現金が未入力」の注記。 */
export const CASH_MISSING_NOTE = "総資産に対する割合は現金を入れると出ます。";

/** 仮想のとき、入力済みの現金を総資産の割合に使わない理由（実額と仮想を同じ合計に混ぜない。§3.2）。 */
export const CASH_VIRTUAL_NOTE = "株式が仮想の金額のため、現金と合わせた総資産に対する割合は出しません（実額と仮想を混ぜない）。";

/** §6「全体」の注記。 */
export const VIRTUAL_HISTORY_NOTE =
  "現在の銘柄・現在の構成比を過去に当てた仮想であり、実際の過去の損益ではない。いま残っている銘柄だけを見ているので、過去の損失は小さめに出る。";

function periodOf(ctx: TodayPeriodContext | null | undefined): AnalysisEvidence["period"] {
  return ctx && ctx.commonStart && ctx.commonEnd ? { start: ctx.commonStart, end: ctx.commonEnd } : undefined;
}

function daysSample(ctx: TodayPeriodContext | null | undefined): AnalysisEvidence["sample"] {
  return ctx && ctx.commonDays > 0
    ? { count: ctx.commonDays, unit: "営業日（共通期間）", dependence: "日次の値は互いに独立ではない" }
    : undefined;
}

/**
 * 実額か仮想か・除外・信用建玉の注記（§3.2）。円の各項目の根拠に入れ、層Bの注記にも同じ文をそのまま出す
 * （画面と根拠で文面が食い違わないように、ここ1か所で作る）。
 */
export function yenNotes(ctx: Pick<TodayRiskEvidenceContext, "mode" | "excludedNoShares" | "excludedNonJpy" | "excludedNoPrice" | "hasMargin">): string[] {
  const notes: string[] = [];
  if (ctx.mode === "virtual") notes.push("株数が入力されていないため、仮想100万円を等分した金額。実額ではない。");
  if (ctx.excludedNoShares.length > 0) {
    notes.push(`株数未入力: ${ctx.excludedNoShares.length}銘柄（${ctx.excludedNoShares.join("・")}）を除いた値。`);
  }
  if (ctx.excludedNonJpy.length > 0) {
    notes.push(`円建てでない、または通貨を確かめられないため、${ctx.excludedNonJpy.length}銘柄（${ctx.excludedNonJpy.join("・")}）を除いた値。為替を換算していない。`);
  }
  if (ctx.excludedNoPrice.length > 0) {
    notes.push(`価格を取得できない、または価格が足りないため、${ctx.excludedNoPrice.length}銘柄（${ctx.excludedNoPrice.join("・")}）を除いた値。`);
  }
  if (ctx.hasMargin) notes.push("信用建玉を含む。建玉の時価を全額リスクとして数えている。損失は差し入れた資金を超えうる。");
  return notes;
}

/** 返り値に付ける項目を省略可能なまま組み立てる（undefined のキーを作らない）。 */
function compact(e: AnalysisEvidence): AnalysisEvidence {
  const out = { ...e } as Record<string, unknown>;
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
  return out as unknown as AnalysisEvidence;
}

// ───────────────────────── 段階 ─────────────────────────

const STAGE_THRESHOLD_NOTE =
  "閾値（75%・95%、平常側へ戻すときの5営業日）は成績を見て調整したものではなく、先に決めた値。";
const STAGE_NOT_PREDICTIVE = "段階が上がった後の損失を予測するものではない。";
const STAGE_PERFORMANCE = {
  status: "unmeasured",
  description: "段階の後に生じた損失や、段階に応じて大きさを変えた場合の成績は計測していない。",
} as const;

/** ボラ段階（§5.2）。 */
export function volStageEvidence(ctx?: TodayPeriodContext | null): AnalysisEvidence {
  return compact({
    method: "descriptive",
    statement:
      "現在の構成比を過去に当てた仮想の日次リターンについて、直近20営業日の標準偏差が、その日までの履歴の中で何パーセント点にあるかを段階にしたものです。75%以上で高、95%以上で極端です。",
    period: periodOf(ctx),
    modelVersion: MODEL_VERSION,
    sample: daysSample(ctx),
    performance: { ...STAGE_PERFORMANCE },
    limitations: [
      STAGE_NOT_PREDICTIVE,
      STAGE_THRESHOLD_NOTE,
      "共通期間が504営業日（約2年）に満たなければ未判定。",
      VIRTUAL_HISTORY_NOTE,
    ],
  });
}

/** 相関段階（§5.3）。 */
export function corrStageEvidence(ctx?: TodayPeriodContext | null): AnalysisEvidence {
  return compact({
    method: "descriptive",
    statement:
      "保有銘柄のすべての組について直近60営業日の日次リターンの相関を取り、その単純平均が、その日までの履歴の中で何パーセント点にあるかを段階にしたものです。",
    period: periodOf(ctx),
    modelVersion: MODEL_VERSION,
    sample: daysSample(ctx),
    performance: { ...STAGE_PERFORMANCE },
    limitations: [
      STAGE_NOT_PREDICTIVE,
      "相関を下落した日で切り出して測ると機械的に低く出るため、リターンで条件付けず直近の水準そのものを使っている。",
      STAGE_THRESHOLD_NOTE,
      "保有が1銘柄なら対象外。共通期間が504営業日（約2年）に満たなければ未判定。",
    ],
  });
}

// ───────────────────────── 円建てリスク（§6） ─────────────────────────

/** 悪い日（95% CVaR）。 */
export function badDayEvidence(ctx: TodayRiskEvidenceContext): AnalysisEvidence {
  return compact({
    method: "descriptive",
    statement: "現在の構成比を過去に当てた仮想の日次リターンのうち、下位5%の平均（95% CVaR）に株式評価額を掛けたものです。",
    period: periodOf(ctx),
    sample: daysSample(ctx),
    limitations: [
      "/portfolio のリスク分解（pf-risk）と同じ数字を出すため、この行だけは対数リターンの加重和で計算している。単純リターンとの差は日次では小さい（−5% で約0.1ポイント）。",
      VIRTUAL_HISTORY_NOTE,
      ...yenNotes(ctx),
    ],
  });
}

/** 悪い月（21営業日の累積の下位5%の平均）。独立な月数と下位5%の月数は文面に入れる。 */
export function badMonthEvidence(
  ctx: TodayRiskEvidenceContext & Pick<TodayRisk, "badMonthIndependentMonths" | "badMonthTailMonths">
): AnalysisEvidence {
  const n = ctx.badMonthIndependentMonths;
  const k = ctx.badMonthTailMonths;
  const months =
    n !== null && k !== null
      ? `21営業日の窓は重なっている。独立な月は約${n}か月、下位5%に当たるのはそのうち約${k}か月分。`
      : "21営業日の窓は重なっている。共通期間が短く、独立な月数を数えられない。";
  return compact({
    method: "descriptive",
    statement: "現在の構成比を過去に当てた仮想の21営業日の累積リターン（単純リターンの複利）のうち、下位5%の平均に株式評価額を掛けたものです。",
    period: periodOf(ctx),
    sample: n !== null ? { count: n, unit: "か月（独立な月の数）", dependence: "21営業日の窓は重なっている" } : undefined,
    limitations: [months, VIRTUAL_HISTORY_NOTE, ...yenNotes(ctx)],
  });
}

/** この10年の最大の下落。共通期間の開始日を文面に入れる。 */
export function maxDrawdownEvidence(ctx: TodayRiskEvidenceContext): AnalysisEvidence {
  const start = ctx.commonStart;
  const startNote = start
    ? `共通期間の開始日は ${start}。いちばん履歴の短い銘柄で決まる。`
    : "共通期間の開始日を出せない。";
  // 開始日が2009年以降なら2008年の下落は入っていない（10年の取得では常にこちら。2008年は「2008年型」の行が別に出す）。
  const scopeNote =
    start && start > "2008-12-31" ? "この期間に限った値で、2008年は含まない。" : "この期間に限った値。";
  return compact({
    method: "descriptive",
    statement: "現在の構成比を過去に当てた仮想の資産曲線で、それまでの最高値からの下落率がもっとも深かった値に、株式評価額を掛けたものです。",
    period: periodOf(ctx),
    sample: daysSample(ctx),
    limitations: [startNote, scopeNote, VIRTUAL_HISTORY_NOTE, ...yenNotes(ctx)],
  });
}

/**
 * 相関が危機時水準の悪い日（stressRiskFromCorr）。比べる相手は、同じ正規近似で全期間の相関を当てた値
 * （TodayRisk.normalBadDayPct）。履歴の「悪い日」は裾が厚い実際の分布なので、正規近似の値と並べると
 * 危機時の方が小さく出ることがあり、「危機時の方がまし」と読まれてしまう。
 */
export function stressBadDayEvidence(ctx: TodayRiskEvidenceContext): AnalysisEvidence {
  return compact({
    method: "model-assumption",
    statement:
      "銘柄ごとのボラはそのままに、相関だけを危機時の相関行列（保有銘柄の等加重の直近60営業日ボラが上位25%だった日の相関）に置き換え、正規分布で近似した95% CVaR に株式評価額を掛けたものです。比べる相手は、同じ正規近似で全期間の相関を使った値（全期間の相関 → 危機時の相関）で、その差が相関の上昇による分です。",
    period: periodOf(ctx),
    sample: daysSample(ctx),
    limitations: [
      "正規分布の仮定。裾は実際より薄い。",
      "履歴の「悪い日」（実際の日次リターンの下位5%の平均）とは計算の仕方が違うので、直接は比べない。正規近似は裾が薄いため、履歴の値より小さく出ることがある。",
      VIRTUAL_HISTORY_NOTE,
      ...yenNotes(ctx),
    ],
  });
}

/** 隠れレバレッジ √(N/N_eff)。全期間の相関と危機時の相関の2通り。 */
export function hiddenLeverageEvidence(ctx?: TodayPeriodContext | null): AnalysisEvidence {
  return compact({
    method: "descriptive",
    statement:
      "相関を含めた実効銘柄数 N_eff = (Σw)² / (wᵀRw) から出した倍率 √(N / N_eff) です。R に全期間の相関行列を使った値と、危機時の相関行列を使った値の2つを出します。",
    period: periodOf(ctx),
    sample: daysSample(ctx),
    limitations: [
      "構成比の偏りだけの実効銘柄数（1/Σw²）とは別の量。",
      "現在の構成比と、過去に観測した相関から出した値。",
      "保有が1銘柄なら対象外。",
    ],
  });
}

/** リスク寄与（portfolioRisk().components[].pctr。/portfolio の pf-risk と同じ計算）。 */
export function riskContributionEvidence(ctx: TodayRiskEvidenceContext): AnalysisEvidence {
  return compact({
    method: "descriptive",
    statement:
      "各銘柄が持ち高全体の日次の分散のうちどれだけを占めるか（pctr_i = w_i·(Σw)_i / wᵀΣw、合計100%）です。Σ は共通期間の日次対数リターンの共分散行列で、/portfolio のリスク分解と同じ計算です。",
    period: periodOf(ctx),
    sample: daysSample(ctx),
    limitations: [
      "構成比の大きさと値動きの大きさ・他の銘柄との連動の両方を含む。構成比そのものではない。",
      "過去の共分散から出した値で、危機時には相関が上がり寄与の並びが変わりうる。",
      ...yenNotes(ctx),
    ],
  });
}

/**
 * 2008年型（§6・T5）の、数字を出さないときの文面。取得中と、取得できない（足りない銘柄がある）の2通り。
 * どちらでも10年の値を引き伸ばした代用値や、履歴のある銘柄だけの値は置かない。
 */
export const CRISIS_2008_PENDING = {
  pendingStatus: "取得中",
  pendingNote: "2006年からの長期の価格を取得しています。取得が終わるまで計算しません。判定（上の見出し）はこの取得を待たずに出ています。",
  unavailableStatus: "計算できません",
  unavailableNote: "保有銘柄のすべてに2007〜2009年の価格がそろったときだけ計算します。足りない銘柄があるときは、履歴のある銘柄だけの値や、この10年の値で代用しません。",
} as const;

/** 2008年型（today-crisis.ts の computeCrisis2008）。方式は最大の下落と同じ記述統計。 */
export function crisis2008Evidence(
  crisis: TodayCrisis,
  ctx?: Pick<TodayRiskEvidenceContext, "mode" | "excludedNoShares" | "excludedNonJpy" | "excludedNoPrice" | "hasMargin"> | null,
): AnalysisEvidence {
  const ok = crisis.status === "ok";
  return compact({
    method: "descriptive",
    statement:
      `現在の構成比を ${crisis.windowStart}〜${crisis.windowEnd} の価格に当てた仮想の資産曲線で、窓の中の最高値からの下落率がもっとも深かった値に、株式評価額を掛けたものです。計算の仕方は「この10年の最大の下落」と同じで、山は窓の中だけで探します。`,
    period: ok && crisis.commonStart ? { start: crisis.commonStart, end: crisis.windowEnd } : { start: crisis.windowStart, end: crisis.windowEnd },
    modelVersion: MODEL_VERSION,
    sample: ok && crisis.days !== null ? { count: crisis.days, unit: "営業日（窓の中の共通期間）", dependence: "日次の値は互いに独立ではない。出来事としては1回" } : undefined,
    limitations: [
      "現在の構成比を当時に当てはめた仮定の値で、当時その構成で持っていた実績ではない。",
      "1回の出来事である。次の危機が同じ大きさになる根拠にはならない（もっと浅いことも深いこともある）。",
      "いま上場している銘柄だけで計算している。当時に破綻・上場廃止した銘柄は入らないので、生き残りの偏りで損失は小さめに出る。",
      "価格は配当・分割を調整した終値（調整後終値）による。当時の値札の株価の下落率とは一致しない。",
      "合併・持株会社化の前の会社（前身）の系列が窓の中に含まれうる。配信元の系列がどの時点から今の銘柄かは、ここでは判定できない。",
      "保有銘柄のすべてに窓の価格がそろったときだけ計算し、履歴のある銘柄だけの値や、この10年の値で代用しない。",
      ...(ctx ? yenNotes(ctx) : []),
    ],
  });
}

// ───────────────────────── 一覧 ─────────────────────────

export type TodayEvidenceItem =
  | "derisk"
  | "vol-stage"
  | "corr-stage"
  | "bad-day"
  | "bad-month"
  | "max-drawdown"
  | "stress-bad-day"
  | "hidden-leverage"
  | "risk-contribution";

/**
 * §7 の表の全項目をまとめて返す。risk が null（円建てリスクを出せない）なら、円の項目は入らない。
 * 見直し条件（方式を付けない）と判断の採点（evaluationEvidence を使う）はここに無い。
 */
export function todayEvidenceCatalog(risk: TodayRisk | null): Partial<Record<TodayEvidenceItem, AnalysisEvidence>> {
  const out: Partial<Record<TodayEvidenceItem, AnalysisEvidence>> = {
    derisk: DERISK_EVIDENCE,
    "vol-stage": volStageEvidence(risk),
    "corr-stage": corrStageEvidence(risk),
    "hidden-leverage": hiddenLeverageEvidence(risk),
  };
  if (risk) {
    out["bad-day"] = badDayEvidence(risk);
    out["bad-month"] = badMonthEvidence(risk);
    out["max-drawdown"] = maxDrawdownEvidence(risk);
    out["stress-bad-day"] = stressBadDayEvidence(risk);
    out["risk-contribution"] = riskContributionEvidence(risk);
  }
  return out;
}
