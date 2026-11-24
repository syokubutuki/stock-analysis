// /today（「今日、何かを変える必要があるか」に答える1画面）の型の契約。
//
// 設計書: docs/today-screen-design.md（§3 入力・§5 判定に使う状態・§8 計算層・§9 基準と確認）。
// このファイルは**型と表示ラベルだけ**を持つ。計算は today-brief.ts、保存は today-baseline.ts、
// 根拠の文面は today-evidence.ts。計算層・保存層・画面が別々に作られても噛み合うように、
// 境界の型をここに1か所で固定している。フィールドを変えるときは設計書 §8.2 / §9.2 も直す。

import type { DecisionInspection, DecisionRecord } from "./decision-records";
import type { DeriskCrossResult } from "./derisk-cross";
import type { LightKey } from "./derisk-rule";
import type { PricePoint, StockData } from "./types";

/**
 * 判定に使う状態（§5.1 の表）や段階の閾値（§5.2）、基準の形を変えたら上げる。
 * 基準（TodayBaseline.briefVersion）がこれと違えば、比較に使わず no-baseline にする。
 * v2: 確定していない足を捨てる・米国終値が未確定のときの退避・見直し条件の状態を基準に持つ（reviewTriggered を Record に）。
 */
export const TODAY_BRIEF_VERSION = 2;

// ───────────────────────── 入力 ─────────────────────────

/** 口座区分（roadmap L1 の区分）。未設定は null で表す。 */
export type AccountKind = "nisa-growth" | "nisa-tsumitate" | "tokutei" | "margin";

export const ACCOUNT_KIND_LABELS: Record<AccountKind, string> = {
  "nisa-growth": "NISA（成長投資枠）",
  "nisa-tsumitate": "NISA（つみたて投資枠）",
  tokutei: "特定口座",
  margin: "信用",
};

export interface TodayHolding {
  ticker: string;
  name: string;
  /** 判定に入るのは held だけ。target（狙い）は退避規則の状態を見せるだけ（§3.2）。 */
  kind: "held" | "target";
  /** 株数。未入力・0 は null。 */
  shares: number | null;
  account: AccountKind | null;
  /**
   * 価格の通貨（/api/stock の StockData.currency）。分からなければ null。
   * 円建てでない銘柄を「株数×終値」のまま円の合計に足すと金額が壊れるので、
   * 円の数字からは除く（TodayRisk.excludedNonJpy）。退避規則の判定には通貨は関係しない。
   */
  currency: string | null;
}

export interface TodayInput {
  /** 時刻の出どころはここ1つ。計算層は Date.now() を呼ばない。 */
  now: Date;
  holdings: TodayHolding[];
  /** 現金（円）。未入力は null。 */
  cashYen: number | null;
  /** ticker → 日足。/api/stock 経由・10y。取得できなかった銘柄はキーが無いか空配列。 */
  prices: Record<string, PricePoint[]>;
  /** ticker → 取得失敗の理由。判定不能の理由に出す。 */
  fetchErrors: Record<string, string>;
  vix: PricePoint[];
  kre: PricePoint[];
  /** 参照系列（^VIX・KRE）の取得失敗の理由。無ければ null。 */
  benchmarkError: string | null;
  baseline: TodayBaseline | null;
  /**
   * 判断記録（DV-S05）。読み出しに失敗したら null と recordsError を渡す。
   * **0件（[]）と失敗（null）は別物**。失敗を「記録なし」に落とさない。
   */
  records: DecisionRecord[] | null;
  recordsError: string | null;
  /** inspectDecisionRecord が要る StockData（通貨を含む）。記録のある銘柄の分だけあればよい。 */
  stocks: Record<string, StockData>;
}

// ───────────────────────── 状態と差分 ─────────────────────────

export type Stage = "normal" | "high" | "extreme";

export const STAGE_LABELS: Record<Stage, string> = {
  normal: "平常",
  high: "高",
  extreme: "極端",
};

/** 見直し条件に「到達」とみなす点検の状態（§5.1）。 */
export type ReviewTriggeredStatus = "suspected-change" | "deadline";

/** 基準からの変化。§5.1 の表にある状態だけがここに現れる。 */
export type TodayChange =
  | { kind: "derisk-holding"; ticker: string; from: boolean; to: boolean }
  | { kind: "derisk-lights"; ticker: string; from: LightKey[]; to: LightKey[] }
  | { kind: "vol-stage"; from: Stage; to: Stage }
  | { kind: "corr-stage"; from: Stage; to: Stage }
  | {
      kind: "review-condition";
      ticker: string;
      recordId: string;
      /** 基準の時点の到達状態。null は「基準では到達していなかった」（期限到達 → 前提変化の疑い、なども変化として出す）。 */
      from: ReviewTriggeredStatus | null;
      status: ReviewTriggeredStatus;
    };

/** 判定を止めないが、出せなかった項目。ヘッダーの「一部未判定」に出す。 */
export interface TodayPartial {
  item: "vol-stage" | "corr-stage" | "review-condition";
  reason: string;
}

/**
 * 「確認した」で基準として保存する中身（時刻以外）。
 * 計算層が現在の状態から作り、保存層は ackAt を付けて書くだけにする。
 */
export interface TodayBaselineState {
  /** 確認時の判断日（次の立会日）。 */
  decisionDate: string;
  /** 保有銘柄の ticker・株数・口座区分を正規化した文字列。持ち高の変更検知に使う。 */
  holdingsKey: string;
  /** 保有銘柄ごとの退避規則の状態。lit は点灯している灯のキー（昇順）。 */
  tickers: Record<string, { holding: boolean; lit: LightKey[] }>;
  volStage: Stage | null;
  corrStage: Stage | null;
  /**
   * 見直し条件に到達していた判断記録の id → 到達の種類。新たに到達した・種類が変わったものだけを変化として出すため。
   * 点検できなかった日（insufficient・waiting・StockData 無し・記録の読み出し失敗）は基準の値を引き継いでいる。
   */
  reviewTriggered: Record<string, ReviewTriggeredStatus>;
}

export interface TodayBaseline extends TodayBaselineState {
  /** 保存形式の版（localStorage の形）。 */
  version: 1;
  /** 保存したときの計算層の版（TODAY_BRIEF_VERSION）。違えば比較に使わない。 */
  briefVersion: number;
  /** 端末の時刻（ISO）。 */
  ackAt: string;
}

export type TodayVerdict = "no-change" | "review" | "undetermined" | "no-baseline";

/** 確認の履歴（追記のみ）。端末だけの記録で、前向きに検証済みとは数えない。 */
export interface TodayLogEntry {
  ackAt: string;
  decisionDate: string;
  verdict: TodayVerdict;
  changes: TodayChange[];
  action: "none" | "changed";
  note?: string;
}

// ───────────────────────── 出力 ─────────────────────────

export interface TodayRisk {
  /** actual＝株数から出した実額、virtual＝仮想100万円を等分（§3.2）。両者を同じ合計に混ぜない。 */
  mode: "actual" | "virtual";
  /** 株式評価額（円）。virtual なら 1,000,000。 */
  equityYen: number;
  /** 現金を含む総資産（円）。現金が未入力・仮想・信用建玉を含むときは null（理由は nullReasons.totalYen）。 */
  totalYen: number | null;
  /** 保有だが株数が無く、合計から除いた銘柄。 */
  excludedNoShares: string[];
  /** 保有だが円建てでない（または通貨を確かめられない）ため、円の数字から除いた銘柄。 */
  excludedNonJpy: string[];
  /** 保有（円建て・株数あり。仮想なら円建て）だが、価格が取れていない・3行に満たないため円の数字から除いた銘柄。 */
  excludedNoPrice: string[];
  /** 信用建玉を含むか。 */
  hasMargin: boolean;
  /** リスク計算に使った銘柄（整列から落ちた銘柄は入らない）。 */
  tickers: string[];
  /** 共通期間の開始日・終了日と営業日数。 */
  commonStart: string | null;
  commonEnd: string | null;
  commonDays: number;
  /** 以下の Pct はすべて**正の損失率（%）**。出せなければ null。 */
  badDayPct: number | null;
  badMonthPct: number | null;
  /** 悪い月の注記用: 独立な月数 floor(T/21) と、下位5%に当たる月数。 */
  badMonthIndependentMonths: number | null;
  badMonthTailMonths: number | null;
  maxDrawdownPct: number | null;
  /** 最大の下落の山と谷の日付。 */
  maxDrawdownPeak: string | null;
  maxDrawdownTrough: string | null;
  /**
   * 全期間の相関で正規近似した悪い日（95% CVaR）。stressBadDayPct と同じ正規近似なので、
   * 「相関が危機時の水準になると、どれだけ増えるか」はこの値と比べる（履歴の badDayPct と比べると裾の厚さの差が混ざる）。
   * 保有1銘柄でも出る。
   */
  normalBadDayPct: number | null;
  /** 相関が危機時の水準になった場合の悪い日（正規近似）。 */
  stressBadDayPct: number | null;
  /** √(N/N_eff)。全期間の相関と、危機時の相関。保有1銘柄なら null。 */
  hiddenLeverage: number | null;
  hiddenLeverageStress: number | null;
  /** リスク寄与の大きい順。pctr は 0〜1。 */
  topContributors: { ticker: string; pctr: number }[];
  /**
   * 上の値が null（topContributors は空）になった理由。値が出ている項目にはキーが無い。
   * 層Bが「—」ではなく、なぜ出せないかを書くため（保有1銘柄・履歴不足・危機時の相関を推定できない等）。
   */
  nullReasons: Partial<Record<TodayRiskItem, string>>;
}

/** 層Bの損失・倍率の行。TodayRisk.nullReasons のキー。 */
export type TodayRiskItem =
  | "totalYen"
  | "badDay"
  | "badMonth"
  | "maxDrawdown"
  | "normalBadDay"
  | "stressBadDay"
  | "hiddenLeverage"
  | "hiddenLeverageStress"
  | "topContributors";

/** risk が null のときの理由と、除いた銘柄（円建ての保有が1つも無い場合などに、層Bで銘柄名を出すため）。 */
export interface TodayRiskUnavailable {
  reason: string;
  excludedNoShares: string[];
  excludedNonJpy: string[];
  excludedNoPrice: string[];
}

/** 米国終値が未確定のため、今日の寄りに適用済みの状態へ退避したときの印。 */
export interface TodayProvisional {
  /** 本来の判断日（次の立会日）。この日の状態は米国終値が確定してから出る。 */
  nextDecisionDate: string | null;
  reason: string;
}

/** 保有銘柄ごとの保有理由の点検（§4.4）。記録が無ければ unrecorded。 */
export interface TodayThesisRow {
  ticker: string;
  recordId: string | null;
  status: DecisionInspection["status"] | "unrecorded";
  /** 記録を凍結した日時（サーバー、無ければ端末）。記録が無ければ null。 */
  frozenAt: string | null;
}

export interface TodayBrief {
  version: number;
  /**
   * 判断日（保有銘柄の行の多数派。この日の寄りから状態を適用する）。出せなければ null。
   * provisional のときは、今日の寄りに適用済みの日（＝本来の判断日の1立会日前）。
   */
  decisionDate: string | null;
  /** 判断日が保有銘柄でずれている（投信と東証暦の違いなど）。 */
  decisionDateDiffers: boolean;
  /** 米国終値が未確定のため、今日の寄りに適用済みの状態を出しているとき。通常は null。 */
  provisional: TodayProvisional | null;
  /** 基準はあるが比較に使わなかった理由（計算の版が違う）。このとき verdict は no-baseline。使ったか基準が無ければ null。 */
  baselineRejected: string | null;
  /**
   * 米国を休場とみなして、最新の米国行のまま判定したとき、その日付（行が無かった米国の日付）。通常は null。
   * 米国の休場日の翌朝は、待っても米国の行は来ない。引けから一定時間たっても行が無ければ休場とみなす
   * （配信の遅れと区別する表を持っていないので、みなした事実を必ず画面に出す）。
   */
  usClosedAssumed: { date: string } | null;
  verdict: TodayVerdict;
  /** verdict が undetermined のときの理由（1件以上）。 */
  undeterminedReasons: string[];
  partial: TodayPartial[];
  /** 基準からの変化。verdict が review のとき1件以上。 */
  changes: TodayChange[];
  /** 基準があるとき、持ち高（銘柄・株数・口座区分）が基準から変わっているか。 */
  holdingsChanged: boolean;
  /** 退避規則の横断結果（保有と狙いの両方を含む）。参照系列が無ければ null。 */
  derisk: DeriskCrossResult | null;
  volStage: Stage | null;
  corrStage: Stage | null;
  /** 保有の登録が無い・価格が無いなどで出せなければ null。 */
  risk: TodayRisk | null;
  /** risk が null のときの理由。risk が出ていれば null。 */
  riskUnavailable: TodayRiskUnavailable | null;
  /** 記録の読み出しに失敗したら null（partial に理由が入る）。 */
  theses: TodayThesisRow[] | null;
  /** 「確認した」で保存する現在の状態。判定不能のときは null（基準にしてはいけない）。 */
  snapshot: TodayBaselineState | null;
}
