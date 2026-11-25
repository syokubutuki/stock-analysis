// /today の寄り前の通知（T6）— 端末・API・cron が共有する契約。
//
// 設計: docs/today-screen-design.md §16。
//
// 何を送るか:
//   通知を有効にした端末だけが、(1) ブラウザの購読情報（通知の宛先）、(2) 保有銘柄と構成比、
//   (3) 最後に「確認した」ときの基準、をサーバーへ送る。
//   金額・株数の値そのもの・口座区分・現金・取得単価は送らない。
//
// 構成比の送り方:
//   実株数に共通の倍率を掛けた「相対株数」で送る（仮想100万円あたりの株数に直す）。
//   サーバーは相対株数をそのまま株数として計算層へ渡す。判定（退避規則・ボラ段階・相関段階）は
//   構成比だけで決まるので、端末の判定と一致する。
//
// これは匿名化ではない（独立レビュー H2）:
//   株数の比はそのまま残る。株数が単元（100株）の整数倍だと仮定すれば、比を最小の整数比に直して
//   100 を掛けるだけで株数の候補が出て、公開の株価から評価額も推定できる。分からないのは
//   「その何倍か」だけである。画面と設計書には「株数と金額はおおよそ推定できる」と書く。
//   「金額は復元できない」と書かないこと。
//
// このファイルは型と定数だけを置く。サーバー専用の import（@vercel/postgres・next/server・
// server-only）を足さないこと。端末のコードが読み込むため。

import type { TodayBaseline, TodayVerdict } from "./today-types";

/** 1人の所有者が送れる保有銘柄の上限。 */
export const TODAY_PUSH_HOLDINGS_MAX = 50;
/** 1人の所有者が登録できる端末（購読）の上限。 */
export const TODAY_PUSH_SUBSCRIPTIONS_MAX = 5;
/** 相対株数の基準にする仮想の評価額（円）。 */
export const TODAY_PUSH_VIRTUAL_EQUITY = 1_000_000;

/** サーバーに送る保有。金額・株数・口座区分は入れない。 */
export interface TodayPushHolding {
  /** 正規化済みの ticker（例 8306.T）。 */
  ticker: string;
  /** 相対株数（実株数 × 共通の倍率）。株数が未入力の保有は null。 */
  relShares: number | null;
}

/**
 * サーバーに置く「最後に確認したときの持ち高と基準」。
 * baseline.holdingsKey は実株数を含むので、端末は空文字にして送る。
 * サーバーは計算の直前に、相対株数から作った holdingsKey を入れ直す。
 */
export interface TodayPushSnapshotInput {
  holdings: TodayPushHolding[];
  baseline: TodayBaseline;
}

/** ブラウザの PushSubscription.toJSON() から、送信に要る欄だけを取ったもの。 */
export interface TodayPushSubscriptionInput {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/** 通知の種類。review＝状態が変わった。undetermined＝今朝は判定できなかった。 */
export type TodayPushKind = "review" | "undetermined";

/** cron が1人の所有者について行った直近の判定。画面に開示する。 */
export interface TodayPushRun {
  /** サーバー時刻（ISO）。 */
  at: string;
  /** 判定に使った判断日。出せなかったときは null。 */
  decisionDate: string | null;
  /** 計算層の判定。計算自体が失敗したときは "error"。 */
  verdict: TodayVerdict | "error";
  /** この回に通知を送ったか。 */
  sent: boolean;
  /** 送った（または送ろうとした）通知の種類。送る理由が無かった回は null。 */
  kind: TodayPushKind | null;
  /** 送らなかった理由・判定できなかった理由。無ければ null。 */
  reason: string | null;
}

/** GET /api/today/push の応答。 */
export interface TodayPushStatus {
  /** サーバーに通知の鍵と記録サーバーの両方があるか。 */
  configured: boolean;
  /** configured が false のときの理由（画面にそのまま出せる日本語）。 */
  unconfiguredReason: string | null;
  /** 購読に使う公開鍵（VAPID）。configured が false なら null。 */
  publicKey: string | null;
  ownerId: string;
  /** この所有者の登録済み端末の数。 */
  subscriptions: number;
  /**
   * 登録済みの宛先（endpoint）の SHA-256（16進小文字）。端末は自分の購読の endpoint を同じ方法で
   * ハッシュし、この端末の宛先がサーバーにあるかを確かめる（宛先そのものは返さない）。
   */
  endpointHashes: string[];
  /** サーバーにある持ち高と基準の要約。無ければ null。 */
  snapshot: {
    updatedAt: string;
    holdings: number;
    baselineDecisionDate: string;
    baselineAckAt: string;
  } | null;
  /** cron の直近の判定。まだ一度も走っていなければ null。 */
  lastRun: TodayPushRun | null;
}

/** POST /api/today/push の本文。キー集合は完全一致で検査する。 */
export type TodayPushRequest =
  | { action: "subscribe"; subscription: TodayPushSubscriptionInput; snapshot: TodayPushSnapshotInput }
  | { action: "snapshot"; snapshot: TodayPushSnapshotInput }
  | { action: "unsubscribe"; endpoint: string }
  | { action: "test"; endpoint: string }
  /** この所有者の宛先・銘柄と構成比・基準をサーバーからすべて消す（端末の購読を失った後の後始末用）。 */
  | { action: "purge" };

// POST の応答:
//   subscribe / snapshot / unsubscribe / purge … 200 で TodayPushStatus
//   test … 200 で { sent: true }。未登録の宛先は 404、失効した宛先は 410（その宛先は消す）、
//          送信失敗は 502、60秒以内の再送は 429
//   失敗 … { error: string（画面に出せる日本語）, code: string }。400 検証 / 409 所有者の食い違い・
//          cookie なし・端末数の上限・購読の無い snapshot / 413 / 503 未設定・障害
//
// subscribe は、同じ宛先（endpoint）が別の所有者に登録されていたら、そちらの行を消す。
// 宛先はそのブラウザだけが持つ値で、提示できること自体がその端末を使っている証明になる。
// これをしないと、cookie を消して所有者が変わった端末に、前の所有者の分の通知も届き続ける。
// 宛先を失った前の所有者に購読が1つも残らなければ、その銘柄と構成比・基準も消す。

/** 通知の本文（暗号化して送る JSON）。service worker がこの形で受け取る。 */
export interface TodayPushPayload {
  kind: TodayPushKind | "test";
  title: string;
  body: string;
  /** 押したときに開くパス。常に同一オリジンの相対パス。 */
  url: string;
  /** 同じ判断日の通知を1つにまとめるためのタグ。 */
  tag: string;
}

/** service worker のファイル名（public/ 直下）。 */
export const TODAY_PUSH_SW_PATH = "/today-sw.js";
/** 書き込みのときに送る、所有者の事前条件のヘッダ（値は decisionOwnerScope(ownerId)）。 */
export const TODAY_PUSH_OWNER_SCOPE_HEADER = "x-today-owner-scope";
