import { test } from "node:test";
import assert from "node:assert/strict";
import { EVIDENCE_METHOD_LABELS, type AnalysisEvidence } from "../analysis-evidence";
import {
  DERISK_EVIDENCE,
  badDayEvidence,
  badMonthEvidence,
  corrStageEvidence,
  crisis2008Evidence,
  hiddenLeverageEvidence,
  maxDrawdownEvidence,
  stressBadDayEvidence,
  todayEvidenceCatalog,
  volStageEvidence,
} from "../today-evidence";
import type { TodayCrisis, TodayRisk } from "../today-types";

const risk = (over: Partial<TodayRisk> = {}): TodayRisk => ({
  mode: "actual",
  equityYen: 3_000_000,
  totalYen: null,
  excludedNoShares: [],
  excludedNonJpy: [],
  excludedNoPrice: [],
  hasMargin: false,
  tickers: ["8306.T", "8316.T"],
  weights: { "8306.T": 0.5, "8316.T": 0.5 },
  commonStart: "2016-11-24",
  commonEnd: "2026-11-20",
  commonDays: 2440,
  badDayPct: 3.1,
  badMonthPct: 12.4,
  badMonthIndependentMonths: 116,
  badMonthTailMonths: 6,
  maxDrawdownPct: 45,
  maxDrawdownPeak: "2018-01-15",
  maxDrawdownTrough: "2020-03-17",
  normalBadDayPct: 3.0,
  stressBadDayPct: 4.2,
  hiddenLeverage: 1.3,
  hiddenLeverageStress: 1.4,
  topContributors: [],
  nullReasons: {},
  ...over,
});

const CRISIS_OK: TodayCrisis = {
  status: "ok",
  pct: 62.5,
  yen: 1_875_000,
  peak: "2007-02-26",
  trough: "2009-03-10",
  windowStart: "2007-01-01",
  windowEnd: "2009-12-31",
  commonStart: "2007-01-04",
  days: 727,
  tickers: ["8306.T", "8316.T"],
  missing: [],
};

const all = (): [string, AnalysisEvidence][] => [
  ["derisk", DERISK_EVIDENCE],
  ["vol-stage", volStageEvidence(risk())],
  ["vol-stage(no ctx)", volStageEvidence()],
  ["corr-stage", corrStageEvidence(risk())],
  ["bad-day", badDayEvidence(risk())],
  ["bad-month", badMonthEvidence(risk())],
  ["bad-month(null)", badMonthEvidence(risk({ badMonthIndependentMonths: null, badMonthTailMonths: null }))],
  ["max-drawdown", maxDrawdownEvidence(risk())],
  ["max-drawdown(virtual)", maxDrawdownEvidence(risk({ mode: "virtual", excludedNoShares: ["7203.T"], hasMargin: true, commonStart: null }))],
  ["stress-bad-day", stressBadDayEvidence(risk())],
  ["hidden-leverage", hiddenLeverageEvidence(risk())],
  ["crisis-2008(ok)", crisis2008Evidence(CRISIS_OK, risk())],
  ["crisis-2008(unavailable)", crisis2008Evidence({ ...CRISIS_OK, status: "unavailable", pct: null, yen: null, peak: null, trough: null, commonStart: null, days: null })],
];

const texts = (e: AnalysisEvidence): string[] => [
  e.statement,
  ...e.limitations,
  e.performance?.description ?? "",
  e.comparison ?? "",
  e.sample?.unit ?? "",
  e.sample?.dependence ?? "",
  e.settingsId ?? "",
];

test("根拠: 全項目が4方式のどれかを持ち、限界が空でない", () => {
  for (const [name, e] of all()) {
    assert.ok(Object.hasOwn(EVIDENCE_METHOD_LABELS, e.method), name);
    assert.ok(e.statement.length > 0, name);
    assert.ok(e.limitations.length > 0, name);
    // undefined のキーを作らない（evidenceDetails は「与えたものだけ」を行にする）。
    for (const [k, v] of Object.entries(e)) assert.notEqual(v, undefined, `${name}.${k}`);
  }
});

test("根拠: 方式と成績は §7 の表のとおり", () => {
  assert.equal(DERISK_EVIDENCE.method, "time-separated-validation");
  assert.equal(DERISK_EVIDENCE.performance?.status, "mixed");
  for (const e of [volStageEvidence(risk()), corrStageEvidence(risk())]) {
    assert.equal(e.method, "descriptive");
    assert.equal(e.performance?.status, "unmeasured");
    assert.ok(e.limitations.includes("段階が上がった後の損失を予測するものではない。"));
  }
  for (const e of [badDayEvidence(risk()), badMonthEvidence(risk()), maxDrawdownEvidence(risk())]) {
    assert.equal(e.method, "descriptive");
    assert.equal(e.performance, undefined, "「—」の行は performance を付けない");
  }
  const stress = stressBadDayEvidence(risk());
  assert.equal(stress.method, "model-assumption");
  assert.equal(stress.performance, undefined);
  assert.ok(stress.limitations.some((l) => l.includes("正規分布の仮定") && l.includes("裾は実際より薄い")));
});

test("根拠: 退避規則の限界に4点が数字ごと入っている", () => {
  const l = DERISK_EVIDENCE.limitations;
  const has = (...parts: string[]) => l.some((s) => parts.every((p) => s.includes(p)));
  assert.ok(has("最大ドローダウン", "縮小", "−83.0%", "−33.6%"), "最大DDは研究標本で縮小");
  assert.ok(has("年率の上積みは有意でない", "[−4.5pt, +13.4pt]"), "年率の上積みは有意でない");
  assert.ok(has("アプリの10年標本では偶然と区別できない"), "10年標本では偶然と区別できない");
  assert.ok(has("V字の急落では逆効果", "2024年8月", "2026年3月"), "V字の急落では逆効果");
  assert.ok(DERISK_EVIDENCE.statement.includes("これは保険である"));
  // 「有意でない」を「効果がない」と書かない。
  for (const s of texts(DERISK_EVIDENCE)) assert.doesNotMatch(s, /効果がない|効果は無い|効果はない|無効/);
});

test("根拠: 悪い月の文面に渡した月数が入り、最大の下落に開始日が入る", () => {
  const month = badMonthEvidence(risk({ badMonthIndependentMonths: 73, badMonthTailMonths: 4 }));
  assert.ok(month.limitations.some((s) => s.includes("約73か月") && s.includes("約4か月分")));
  assert.equal(month.sample?.count, 73);
  const dd = maxDrawdownEvidence(risk({ commonStart: "2017-03-01" }));
  assert.ok(dd.limitations.some((s) => s.includes("2017-03-01")));
  assert.ok(dd.limitations.some((s) => s.includes("2008年は含まない")));
  assert.deepEqual(dd.period, { start: "2017-03-01", end: "2026-11-20" });
  // 開始日が2008年以前なら「2008年は含まない」とは書かない。
  assert.ok(!maxDrawdownEvidence(risk({ commonStart: "2006-01-04" })).limitations.some((s) => s.includes("2008年は含まない")));
});

test("根拠: 仮想・株数未入力・信用建玉の注記が円の項目に付く", () => {
  const e = badDayEvidence(risk({ mode: "virtual", excludedNoShares: ["7203.T", "6758.T"], hasMargin: true }));
  assert.ok(e.limitations.some((s) => s.includes("仮想100万円")));
  assert.ok(e.limitations.some((s) => s.includes("2銘柄") && s.includes("7203.T")));
  assert.ok(e.limitations.some((s) => s.includes("差し入れた資金を超えうる")));
  assert.ok(badDayEvidence(risk()).limitations.every((s) => !s.includes("仮想100万円")));
});

test("根拠: 円建てでないため除いた銘柄の注記が円の項目に付く", () => {
  const e = badMonthEvidence(risk({ excludedNonJpy: ["AAPL"] }));
  assert.ok(e.limitations.some((s) => s.includes("円建てでない") && s.includes("1銘柄") && s.includes("AAPL")));
  assert.ok(badDayEvidence(risk()).limitations.every((s) => !s.includes("円建てでない")));
});

test("根拠: 価格を取得できず除いた銘柄の注記が円の項目に付く", () => {
  const e = badDayEvidence(risk({ excludedNoPrice: ["6758.T"] }));
  assert.ok(e.limitations.some((s) => s.includes("価格を取得できない") && s.includes("1銘柄") && s.includes("6758.T")));
  assert.ok(badDayEvidence(risk()).limitations.every((s) => !s.includes("価格を取得できない")));
});

test("根拠: 危機時相関の悪い日は、同じ正規近似の全期間相関の値と比べると書いてある", () => {
  const e = stressBadDayEvidence(risk());
  assert.match(e.statement, /全期間の相関 → 危機時の相関/);
  assert.ok(e.limitations.some((s) => s.includes("履歴の「悪い日」") && s.includes("直接は比べない")));
});

test("根拠: 2008年型は記述統計で、5つの限界（仮定・1回・生き残り・調整後終値・前身）が入る", () => {
  const e = crisis2008Evidence(CRISIS_OK, risk({ mode: "virtual" }));
  assert.equal(e.method, "descriptive");
  assert.equal(e.performance, undefined);
  const has = (...parts: string[]) => e.limitations.some((s) => parts.every((p) => s.includes(p)));
  assert.ok(has("仮定の値", "実績ではない"));
  assert.ok(has("1回の出来事"));
  assert.ok(has("生き残り"));
  assert.ok(has("調整後終値"));
  assert.ok(has("前身"));
  assert.ok(has("仮想100万円"), "円の注記も付く");
  assert.deepEqual(e.period, { start: "2007-01-04", end: "2009-12-31" });
  assert.equal(e.sample?.count, 727);
});

test("根拠: 一覧は risk が無ければ円の項目を含まない", () => {
  assert.deepEqual(Object.keys(todayEvidenceCatalog(null)).sort(), ["corr-stage", "derisk", "hidden-leverage", "vol-stage"]);
  assert.equal(Object.keys(todayEvidenceCatalog(risk())).length, 9);
});

// 売買の示唆・方向の見込みに読める語。「買い持ち」（比較対象の名前）と「売買」は弾かない。
const FORBIDDEN: RegExp[] = [
  /買い(?!持ち)/,
  /売り/,
  /推奨/,
  /上がる|下がる/,
  /(上昇|下落|値上がり|値下がり)の?(見込|予想|予測|確率|可能性)/,
  /買い時|売り時|買うべき|売るべき/,
];

test("根拠: どの文面にも売買の推奨や上下の見込みに読める語が無い", () => {
  for (const [name, e] of all()) {
    for (const s of texts(e)) {
      for (const re of FORBIDDEN) assert.doesNotMatch(s, re, `${name}: ${s}`);
    }
  }
  // 検査そのものが効いていること（語の弾き方の確認）。
  assert.match("ここで買いを推奨する", FORBIDDEN[0]);
  assert.doesNotMatch("同じ銘柄の買い持ち", FORBIDDEN[0]);
  assert.doesNotMatch("売買の回数", FORBIDDEN[1]);
  assert.match("株価が上がる", FORBIDDEN[3]);
});
