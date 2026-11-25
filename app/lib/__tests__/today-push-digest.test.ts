// today-push-digest.ts（寄り前の通知を送るか）の回帰テスト。計算層の結果を手で組んで縛る。
import test from "node:test";
import assert from "node:assert/strict";
import { decideTodayPush, reasonKey, TODAY_PUSH_TITLE_REVIEW, TODAY_PUSH_TITLE_UNDETERMINED } from "../today-push-digest";
import { US_STALE_REASON } from "../today-brief";
import { TODAY_BRIEF_VERSION, type TodayBrief, type TodayChange } from "../today-types";

function brief(over: Partial<TodayBrief> = {}): TodayBrief {
  return {
    version: TODAY_BRIEF_VERSION, decisionDate: "2026-11-25", decisionDateDiffers: false, provisional: null, baselineRejected: null,
    usClosedAssumed: null, verdict: "no-change", undeterminedReasons: [], partial: [], changes: [], holdingsChanged: false,
    derisk: null, volStage: "normal", corrStage: "normal", risk: null, riskUnavailable: null, theses: [], snapshot: null, ...over,
  };
}
const HOLD: TodayChange = { kind: "derisk-holding", ticker: "8306.T", from: true, to: false };
const VOL: TodayChange = { kind: "vol-stage", from: "normal", to: "high" };
const review = (changes: TodayChange[]) => brief({ verdict: "review", changes });

test("review で送る。タイトル・本文・url・tag", () => {
  const d = decideTodayPush(review([HOLD, VOL]), null);
  assert.ok(d.send);
  assert.equal(d.send.kind, "review");
  assert.equal(d.send.payload.title, TODAY_PUSH_TITLE_REVIEW);
  assert.equal(d.send.payload.body, "退避規則 1件・ボラ段階 1件。/today で内容を確認してください。");
  assert.equal(d.send.payload.url, "/today");
  assert.equal(d.send.payload.tag, "today-2026-11-25");
  assert.ok(d.nextKey);
});

test("同じ変化の集合（順序違いも）では送らない。変化が増えた・変わったら送る。減っただけでは送らない", () => {
  const first = decideTodayPush(review([HOLD, VOL]), null);
  const same = decideTodayPush(review([VOL, HOLD]), first.nextKey);
  assert.equal(same.send, null);
  assert.equal(same.nextKey, first.nextKey);
  const more = decideTodayPush(review([HOLD, VOL, { kind: "corr-stage", from: "normal", to: "high" }]), first.nextKey);
  assert.ok(more.send);
  const changed = decideTodayPush(review([HOLD, { kind: "vol-stage", from: "normal", to: "extreme" }]), first.nextKey);
  assert.ok(changed.send, "from→to が変われば別の変化");
  const fewer = decideTodayPush(review([HOLD]), first.nextKey);
  assert.equal(fewer.send, null);
  // 減った後に戻ってきた変化は、確認されていない同じ変化なので送らない（基準が同じ間は和集合。M2）
  assert.equal(decideTodayPush(review([HOLD, VOL]), fewer.nextKey).send, null);
});

test("review → 確認なしで no-change に戻り、後日また同じ変化が起きたら再び送る", () => {
  const first = decideTodayPush(review([HOLD]), null);
  const calm = decideTodayPush(brief(), first.nextKey);
  assert.equal(calm.send, null);
  assert.equal(calm.nextKey, null);
  assert.ok(decideTodayPush(review([HOLD]), calm.nextKey).send);
});

test("undetermined は理由が同じなら1回だけ（日付・括弧内の詳細が違っても同じ理由）。本文に止まる旨", () => {
  const u1 = brief({ verdict: "undetermined", undeterminedReasons: ["価格が古い: 8306.T・最終行 2026-11-20（判断日 2026-11-21 が今日より前）"] });
  const u2 = brief({ verdict: "undetermined", undeterminedReasons: ["価格が古い: 8306.T・最終行 2026-11-21（判断日 2026-11-24 が今日より前）"] });
  const a = decideTodayPush(u1, null);
  assert.ok(a.send);
  assert.equal(a.send.kind, "undetermined");
  assert.equal(a.send.payload.title, TODAY_PUSH_TITLE_UNDETERMINED);
  assert.match(a.send.payload.body, /判定できるようになるまで、この理由での通知は止まります/);
  const b = decideTodayPush(u2, a.nextKey);
  assert.equal(b.send, null);
  // 別の理由が加われば送る
  const c = decideTodayPush(brief({ verdict: "undetermined", undeterminedReasons: [...u2.undeterminedReasons, "8316.T: 価格を取得できませんでした（timeout）"] }), b.nextKey);
  assert.ok(c.send);
  // 判定できた日（no-change）を挟めば、同じ理由でも再び送る
  const calm = decideTodayPush(brief(), c.nextKey);
  assert.ok(decideTodayPush(u1, calm.nextKey).send);
});

test("判定不能の日を挟んでも、確認されていない同じ変化は再び送らない", () => {
  const r = decideTodayPush(review([HOLD]), null);
  const u = decideTodayPush(brief({ verdict: "undetermined", undeterminedReasons: [US_STALE_REASON] }), r.nextKey);
  assert.ok(u.send);
  assert.equal(decideTodayPush(review([HOLD]), u.nextKey).send, null);
});

test("provisional は undetermined 扱い（review でも）", () => {
  const p = brief({ verdict: "review", changes: [HOLD], provisional: { nextDecisionDate: "2026-11-26", reason: US_STALE_REASON } });
  const d = decideTodayPush(p, null);
  assert.ok(d.send);
  assert.equal(d.send.kind, "undetermined");
  assert.match(d.send.payload.body, /米国終値の未確定/);
});

test("基準の版違い（baselineRejected）は undetermined", () => {
  const d = decideTodayPush(brief({ verdict: "no-baseline", baselineRejected: "基準は計算の版 1 で保存されています（現在は 2）。" }), null);
  assert.equal(d.send?.kind, "undetermined");
});

test("no-baseline・no-change は送らない", () => {
  assert.equal(decideTodayPush(brief({ verdict: "no-baseline" }), null).send, null);
  assert.equal(decideTodayPush(brief({ verdict: "no-change" }), null).send, null);
});

test("本文・タイトルに ticker・金額・方向の語が入らない", () => {
  const cases = [
    decideTodayPush(review([HOLD, { kind: "review-condition", ticker: "7203.T", recordId: "r1", from: null, status: "deadline" }, { kind: "derisk-lights", ticker: "9984.T", from: [], to: ["dd60"] }]), null),
    decideTodayPush(brief({ verdict: "undetermined", undeterminedReasons: ["8306.T: 価格を取得できませんでした（HTTP 429）", "価格が古い: 7203.T・最終行 2026-11-20（…）", "参照系列（^VIX・KRE）を取得できませんでした: KRE の取得に失敗しました"] }), null),
  ];
  for (const d of cases) {
    assert.ok(d.send);
    const text = `${d.send.payload.title}${d.send.payload.body}`;
    for (const bad of ["8306", "7203", "9984", "円", "%", "買", "売", "上昇", "下落"]) assert.ok(!text.includes(bad), `${bad} が本文に入っている: ${text}`);
  }
});

test("reasonKey は日付と全角括弧の中身を落とす", () => {
  assert.equal(reasonKey("価格が古い: A.T・最終行 2026-11-20（判断日 2026-11-21 が今日より前）"), "価格が古い: A.T・最終行 #");
});

test("壊れた lastKey は無いものとして扱う", () => {
  assert.ok(decideTodayPush(review([HOLD]), "{not json").send);
});

test("M2: {A,B}→{A}→{A,B}→{A}→{A,B} は最初の1回だけ。{A,B}→{A}→{}→{B} は B を送る", () => {
  let key: string | null = null;
  const seq1 = [[HOLD, VOL], [HOLD], [HOLD, VOL], [HOLD], [HOLD, VOL]];
  const sent1 = seq1.map((c) => { const d = decideTodayPush(review(c), key); key = d.nextKey; return !!d.send; });
  assert.deepEqual(sent1, [true, false, false, false, false]);
  key = null;
  const a = decideTodayPush(review([HOLD, VOL]), key); key = a.nextKey;
  const b = decideTodayPush(review([HOLD]), key); key = b.nextKey;
  const c = decideTodayPush(brief(), key); key = c.nextKey;
  const d = decideTodayPush(review([VOL]), key);
  assert.deepEqual([!!a.send, !!b.send, !!c.send, !!d.send], [true, false, false, true]);
});

test("M1: 理由の鍵は本文と同じ分類。^VIX→KRE→両方 の3朝は最初の1回だけ。銘柄が入れ替わっても同じ分類なら送らない", () => {
  let key: string | null = null;
  const days = [
    ["参照系列（^VIX・KRE）を取得できませんでした: ^VIX の取得に失敗しました"],
    ["参照系列（^VIX・KRE）を取得できませんでした: KRE の取得に失敗しました"],
    ["参照系列（^VIX・KRE）を取得できませんでした: ^VIX・KRE の取得に失敗しました"],
    ["8306.T: 価格を取得できませんでした（timeout）"],
    ["7203.T: 価格を取得できませんでした（429）"],
    ["参照系列（^VIX・KRE）を取得できませんでした: KRE の取得に失敗しました"],
  ];
  const sent = days.map((r) => { const d = decideTodayPush(brief({ verdict: "undetermined", undeterminedReasons: r }), key); key = d.nextKey; return !!d.send; });
  assert.deepEqual(sent, [true, false, false, true, false, false], "判定できない日が続く間は和集合で積む");
  // 判定できた日（review）で消え、次の判定不能は再び送る
  key = decideTodayPush(review([HOLD]), key).nextKey;
  assert.ok(decideTodayPush(brief({ verdict: "undetermined", undeterminedReasons: days[0] }), key).send);
});
