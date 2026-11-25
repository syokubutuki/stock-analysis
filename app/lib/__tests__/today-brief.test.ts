// today-brief.ts（/today の計算層）の回帰テスト。docs/today-screen-design.md §10 の 1〜19 を合成データで固定する。
// 退避規則・相関・日次リスク・見直し条件の中身は既存テストが縛っているので、ここで縛るのは
//   判定（3値＋基準なし）・差分・狙い銘柄の除外・as-of の不変性・段階・悪い月・最大の下落・
//   株数の扱い・隠れレバレッジ・保有理由の点検のまとめ
// だけである。

import { test, describe } from "node:test";
import assert from "node:assert/strict";

import {
  applyStageHysteresis,
  badMonth,
  commonDateBefore,
  computeTodayBrief,
  holdingsKey,
  isYenDenominated,
  maxDrawdown,
  MIN_HISTORY_DAYS,
  NY_SETTLED_AT,
  priceClock,
  refetchKey,
  refetchTargets,
  settledRows,
  STAGE_DOWN_DAYS,
  TSE_SETTLED_AT,
  US_CLOSED_GRACE_MINUTES,
  US_CLOSED_MAX_DAYS,
  US_STALE_REASON,
  VIRTUAL_EQUITY_YEN,
  volStageSeries,
} from "../today-brief";
import { alignReturns, correlationMatrix, stressRiskFromCorr } from "../portfolio-risk";
import { decisionReceipt, type DecisionRecord } from "../decision-records";
import type { LightKey } from "../derisk-rule";
import type { PricePoint, StockData } from "../types";
import { TODAY_BRIEF_VERSION, type TodayInput } from "../today-types";
import {
  asBaseline,
  factorSeries,
  held,
  makeInput,
  pricesFromLogReturns,
  series,
  settledAfter,
  target,
  tokyoAt,
  weekdaysEnding,
  withFutureRows,
} from "./helpers/today";
import { freezeTime, recordFixture } from "./helpers/decision-record";
import { makeNormal, mulberry32 } from "./helpers/rng";

// ───────── 共通の場面: 保有2銘柄（7203.T・6758.T）＋狙い1銘柄（T.T）、620営業日、2026-06-08 まで ─────────
const END = "2026-06-08";
const NOW = new Date("2026-06-09T03:00:00.000Z"); // 東京 2026-06-09 12:00。06-08 の足までが「過去」
const TIMES = weekdaysEnding(620, END);
const VIX = series(TIMES, 11, { vol: 0.05, drift: 0 });
const KRE = series(TIMES, 12);
const P_A = series(TIMES, 21);
const P_B = series(TIMES, 22);
const P_T = series(TIMES, 23);
const P_T_CRASH = series(TIMES, 23, { crashLen: 6 });

function baseInput(over: Partial<TodayInput> = {}): TodayInput {
  return makeInput({
    now: NOW,
    holdings: [held("7203.T", 100, "tokutei"), held("6758.T", 200, "nisa-growth"), target("T.T")],
    prices: { "7203.T": P_A, "6758.T": P_B, "T.T": P_T },
    vix: VIX,
    kre: KRE,
    ...over,
  });
}

/** 現在の状態をそのまま基準にした入力（＝「確認した」直後）。 */
function withOwnBaseline(input: TodayInput): TodayInput {
  const first = computeTodayBrief({ ...input, baseline: null });
  assert.ok(first.snapshot, "基準を作れる場面であること");
  return { ...input, baseline: asBaseline(first.snapshot!) };
}

describe("判定と差分（§10 1〜7）", () => {
  test("§10-1 基準と現在が同じなら no-change、changes は空", () => {
    const b = computeTodayBrief(withOwnBaseline(baseInput()));
    assert.equal(b.verdict, "no-change");
    assert.deepEqual(b.changes, []);
    assert.deepEqual(b.undeterminedReasons, []);
    assert.equal(b.holdingsChanged, false);
    assert.ok(b.snapshot);
  });

  test("§10-2 保有銘柄の1つで holding が反転したら review、derisk-holding が1件", () => {
    const input = withOwnBaseline(baseInput());
    const cur = input.baseline!.tickers["7203.T"].holding;
    input.baseline!.tickers["7203.T"].holding = !cur;
    const b = computeTodayBrief(input);
    assert.equal(b.verdict, "review");
    assert.deepEqual(b.changes, [{ kind: "derisk-holding", ticker: "7203.T", from: !cur, to: cur }]);
  });

  test("灯の集合が変われば derisk-lights（行動は変えない警戒だが、判定に入る状態）", () => {
    const input = withOwnBaseline(baseInput());
    const lit = input.baseline!.tickers["6758.T"].lit;
    const toggled: LightKey[] = lit.includes("dd60") ? lit.filter((k) => k !== "dd60") : [...lit, "dd60" as const].sort();
    input.baseline!.tickers["6758.T"].lit = toggled;
    const b = computeTodayBrief(input);
    assert.equal(b.verdict, "review");
    assert.equal(b.changes.length, 1);
    assert.equal(b.changes[0].kind, "derisk-lights");
  });

  test("§10-3 狙い銘柄の holding が反転しても判定は変わらない", () => {
    const calm = baseInput();
    const crash = baseInput({ prices: { ...calm.prices, "T.T": P_T_CRASH } });
    const bCalm = computeTodayBrief(withOwnBaseline(calm));
    const crashInput = { ...crash, baseline: withOwnBaseline(calm).baseline };
    const bCrash = computeTodayBrief(crashInput);
    const rowCalm = bCalm.derisk!.rows.find((r) => r.ticker === "T.T")!;
    const rowCrash = bCrash.derisk!.rows.find((r) => r.ticker === "T.T")!;
    assert.equal(rowCalm.state!.holding, true, "前提: 平穏なら保有");
    assert.equal(rowCrash.state!.holding, false, "前提: 暴落させると現金");
    assert.equal(bCrash.verdict, "no-change");
    assert.deepEqual(bCrash.changes, []);
    assert.equal(bCrash.snapshot!.tickers["T.T"], undefined, "狙い銘柄は基準に入らない");
  });

  test("§10-4 保有銘柄の1つで価格が120行未満なら undetermined、snapshot は null", () => {
    const b = computeTodayBrief(baseInput({
      prices: { "7203.T": P_A.slice(-100), "6758.T": P_B, "T.T": P_T },
      baseline: asBaseline(computeTodayBrief(baseInput()).snapshot!),
    }));
    assert.equal(b.verdict, "undetermined");
    assert.ok(b.undeterminedReasons.some((r) => r.startsWith("7203.T") && r.includes("120")), b.undeterminedReasons.join("/"));
    assert.equal(b.snapshot, null);
    assert.deepEqual(b.changes, []);
  });

  test("取得失敗の保有銘柄は理由に出て undetermined。狙い銘柄の失敗は判定を止めない", () => {
    const failHeld = computeTodayBrief(baseInput({ prices: { "6758.T": P_B, "T.T": P_T }, fetchErrors: { "7203.T": "429" } }));
    assert.equal(failHeld.verdict, "undetermined");
    assert.ok(failHeld.undeterminedReasons.some((r) => r.includes("7203.T") && r.includes("429")));
    const failTarget = computeTodayBrief(withOwnBaseline(baseInput({ prices: { "7203.T": P_A, "6758.T": P_B }, fetchErrors: { "T.T": "429" } })));
    assert.equal(failTarget.verdict, "no-change");
  });

  test("§10-5 usStale が真なら undetermined、理由に米国終値の未確定が入る", () => {
    // 東京 06-09 06:00 = NY 06-08 17:00（引けから90分未満）。米国 06-08 の行がまだ無い。
    // 90分を過ぎても両系列に行が無ければ休場とみなす（usClosedAssumed の describe を参照）ので、この時刻で固定する。
    const b = computeTodayBrief(baseInput({ now: tokyoAt("2026-06-09", "06:00"), vix: VIX.slice(0, -1), kre: KRE.slice(0, -1), baseline: asBaseline(computeTodayBrief(baseInput()).snapshot!) }));
    assert.equal(b.derisk!.common!.usStale, true, "前提: 米国の最終行が日本の最終立会日より前");
    assert.equal(b.verdict, "undetermined");
    assert.ok(b.undeterminedReasons.includes(US_STALE_REASON));
  });

  test("参照系列が無い・取得失敗なら derisk は null で undetermined", () => {
    const b = computeTodayBrief(baseInput({ vix: [], benchmarkError: "timeout" }));
    assert.equal(b.derisk, null);
    assert.equal(b.verdict, "undetermined");
    assert.ok(b.undeterminedReasons.some((r) => r.includes("timeout")));
  });

  test("§10-6 基準が無ければ no-baseline。snapshot は作る", () => {
    const b = computeTodayBrief(baseInput());
    assert.equal(b.verdict, "no-baseline");
    assert.deepEqual(b.changes, []);
    assert.ok(b.snapshot);
    assert.equal(b.snapshot!.decisionDate, b.decisionDate);
    assert.deepEqual(Object.keys(b.snapshot!.tickers).sort(), ["6758.T", "7203.T"]);
  });

  test("§10-7 now の東京の日付より後の価格行を足しても、結果のすべてのフィールドが一致する", () => {
    const { input: rec, stock } = recordFixture();
    rec.choice = "hold"; rec.rejected = ["half"];
    const record: DecisionRecord = { input: rec, receipt: decisionReceipt(rec, "direct", freezeTime), amendments: [] };
    const close = rec.frozen.basis.lastClose;
    const st: StockData = { ...stock, prices: [...stock.prices, { time: "2026-06-08", open: close, high: close, low: close * 0.9, close: close * 0.9, volume: 1000 }] };
    const base = withOwnBaseline(baseInput({ records: [record], stocks: { "7203.T": st } }));
    const today = "2026-06-09";
    const fut = (p: PricePoint[]) => withFutureRows(p, today);
    const shifted: TodayInput = {
      ...base,
      prices: Object.fromEntries(Object.entries(base.prices).map(([k, v]) => [k, fut(v)])),
      vix: fut(base.vix),
      kre: fut(base.kre),
      stocks: { "7203.T": { ...st, prices: fut(st.prices) } },
    };
    assert.deepEqual(computeTodayBrief(shifted), computeTodayBrief(base));
  });

  test("確定時刻を過ぎた当日の足は捨てない（東証も米国も確定した後なら、当日の行まで使う）", () => {
    const after = settledAfter(END); // 東京 06-09 07:00 = ニューヨーク 06-08 18:00
    const a = computeTodayBrief(baseInput({ now: after }));
    const b = computeTodayBrief(baseInput({ now: after, prices: { "7203.T": P_A.slice(0, -1), "6758.T": P_B, "T.T": P_T } }));
    assert.equal(a.provisional, null);
    assert.equal(a.risk!.commonEnd, END);
    assert.notEqual(a.risk!.commonEnd, b.risk!.commonEnd);
  });

  test("持ち高（株数・口座区分）を変えたら holdingsChanged。並び順と狙い銘柄は効かない", () => {
    const input = withOwnBaseline(baseInput());
    const reordered = computeTodayBrief({ ...input, holdings: [...input.holdings].reverse().concat([target("X.T")]) });
    assert.equal(reordered.holdingsChanged, false);
    const changed = computeTodayBrief({ ...input, holdings: [held("7203.T", 300, "tokutei"), held("6758.T", 200, "nisa-growth"), target("T.T")] });
    assert.equal(changed.holdingsChanged, true);
    assert.equal(holdingsKey([held("B", 1), held("A", null, "margin"), target("C")]), "A:-:margin|B:1:-");
  });

  test("保有の登録が無ければ risk は null で undetermined", () => {
    const b = computeTodayBrief(baseInput({ holdings: [target("T.T")] }));
    assert.equal(b.risk, null);
    assert.equal(b.riskUnavailable!.reason, "保有の登録がありません");
    assert.equal(b.verdict, "undetermined");
    assert.equal(b.theses!.length, 0);
  });
});

describe("段階（§10 8〜10）", () => {
  test("ヒステリシス: 上がるのは即日、下がるのは境界の下が5日続いてから（その間の最高段階へ）", () => {
    const raw = ["normal", "extreme", "normal", "normal", "normal", "normal", "high", "normal", "normal", "normal", "normal", "normal"] as const;
    const st = applyStageHysteresis([...raw]);
    assert.deepEqual(st.slice(0, 7), ["normal", "extreme", "extreme", "extreme", "extreme", "extreme", "high"]);
    // high に下がった後、normal が5日続いて normal
    assert.deepEqual(st.slice(7), ["high", "high", "high", "high", "normal"]);
    assert.equal(STAGE_DOWN_DAYS, 5);
  });

  test("§10-8 一定のボラの後に3倍のボラを20日続けると極端。戻して4日では下がらず、5日で下がる", () => {
    const n = 700, hiFrom = 600, hiLen = 20;
    const times = weekdaysEnding(n, END);
    const normal = makeNormal(mulberry32(81));
    const logs = times.map((_, i) => (i >= hiFrom && i < hiFrom + hiLen ? 0.03 : 0.01) * normal());
    const P = pricesFromLogReturns(times, logs);
    const vix = series(times, 82, { vol: 0.05, drift: 0 }), kre = series(times, 83);
    const at = (i: number) => computeTodayBrief(makeInput({ now: settledAfter(times[i]), holdings: [held("V.T", 100)], prices: { "V.T": P }, vix, kre }));

    // 3倍のボラを20日続けた最終日（価格の添字 hiFrom+hiLen−1）
    assert.equal(at(hiFrom + hiLen - 1).volStage, "extreme");

    // 単純リターン（価格の添字 i ↔ リターンの添字 i−1）で、境界を下回り始めた日 d0 を探す
    const rp = P.slice(1).map((p, i) => p.close / P[i].close - 1);
    const s = volStageSeries(rp);
    let d0 = -1;
    for (let d = hiFrom + hiLen - 1; d + 4 < rp.length; d++) {
      if (s.raw[d - 1] === "extreme" && [0, 1, 2, 3, 4].every((k) => s.raw[d + k] !== "extreme")) { d0 = d; break; }
    }
    assert.ok(d0 > 0, "前提: 極端を下回る日が5日続く区間がある");
    assert.equal(s.stage[d0 + 3], "extreme", "4日目では下がらない");
    assert.notEqual(s.stage[d0 + 4], "extreme", "5日目で下がる");
    // 同じことを computeTodayBrief（now で切る）でも確認する
    assert.equal(at(d0 + 3 + 1).volStage, "extreme");
    assert.notEqual(at(d0 + 4 + 1).volStage, "extreme");
  });

  test("段階のパーセント点は拡張窓（その日までのデータだけ）: 後のデータを足しても過去の段階は変わらない", () => {
    const normal = makeNormal(mulberry32(5));
    const r = Array.from({ length: 800 }, (_, i) => (i > 700 ? 0.05 : 0.01) * normal());
    const full = volStageSeries(r);
    const cut = volStageSeries(r.slice(0, 650));
    assert.deepEqual(full.stage.slice(0, 650), cut.stage);
    assert.deepEqual(full.percentile.slice(0, 650), cut.percentile);
  });

  test(`§10-9 共通期間が ${MIN_HISTORY_DAYS - 1} 営業日なら volStage は null で partial、${MIN_HISTORY_DAYS} 営業日なら値が出る`, () => {
    const mk = (rows: number) => {
      const t = weekdaysEnding(rows, END);
      return computeTodayBrief(makeInput({
        now: NOW,
        holdings: [held("7203.T", 100), held("6758.T", 100)],
        prices: { "7203.T": series(t, 91), "6758.T": series(t, 92) },
        vix: series(t, 93, { vol: 0.05, drift: 0 }),
        kre: series(t, 94),
      }));
    };
    const short = mk(MIN_HISTORY_DAYS); // 価格 504 行 → リターン 503 本
    assert.equal(short.risk!.commonDays, MIN_HISTORY_DAYS - 1);
    assert.equal(short.volStage, null);
    assert.equal(short.corrStage, null);
    assert.ok(short.partial.some((p) => p.item === "vol-stage"));
    assert.ok(short.partial.some((p) => p.item === "corr-stage"));
    assert.notEqual(short.verdict, "undetermined", "段階が出ないだけでは判定を止めない");
    const ok = mk(MIN_HISTORY_DAYS + 1);
    assert.equal(ok.risk!.commonDays, MIN_HISTORY_DAYS);
    assert.ok(ok.volStage !== null);
    assert.ok(ok.corrStage !== null);
    assert.ok(!ok.partial.some((p) => p.item === "vol-stage" || p.item === "corr-stage"));
  });

  test("§10-10 相関段階: 保有が1銘柄なら null（partial に対象外）", () => {
    const b = computeTodayBrief(baseInput({ holdings: [held("7203.T", 100), target("T.T")] }));
    assert.equal(b.corrStage, null);
    assert.ok(b.volStage !== null, "ボラ段階は1銘柄でも出る");
    assert.ok(b.partial.some((p) => p.item === "corr-stage" && p.reason.includes("1銘柄")));
    assert.equal(b.risk!.hiddenLeverage, null);
    assert.equal(b.risk!.hiddenLeverageStress, null);
    assert.equal(b.risk!.stressBadDayPct, null);
    assert.deepEqual(b.risk!.topContributors, [{ ticker: "7203.T", pctr: 1 }]);
    assert.ok(b.risk!.badDayPct !== null && b.risk!.badDayPct > 0);
  });

  test("段階が基準から変われば vol-stage / corr-stage の変化が出る", () => {
    const input = withOwnBaseline(baseInput());
    const cur = input.baseline!.volStage!;
    input.baseline!.volStage = cur === "extreme" ? "normal" : "extreme";
    const b = computeTodayBrief(input);
    assert.equal(b.verdict, "review");
    assert.deepEqual(b.changes, [{ kind: "vol-stage", from: input.baseline!.volStage, to: cur }]);
  });
});

describe("円建てリスク（§10 11〜14）", () => {
  test("§10-11 悪い月: 手計算できる系列で値が一致し、独立な月数は floor(T/21)", () => {
    // 1本だけ −10%。窓は5本で、下位5%の線形補間分位点は −0.08 → 平均は −10% の窓1本だけ
    const r1 = new Array(25).fill(0); r1[0] = -0.1;
    const m1 = badMonth(r1);
    assert.ok(Math.abs(m1.pct! - 10) < 1e-12, String(m1.pct));
    assert.equal(m1.independentMonths, 1);
    // 複利: 窓0 は 0.95² − 1 = −0.0975、窓1 は −0.05、+10% を含む窓は +0.1、他は 0（窓22本）
    // 分位点 = −0.05 + 0.05·(0 − (−0.05)) = −0.0475 → 下位は {−0.0975, −0.05} の平均 −0.07375
    const r2 = new Array(42).fill(0); r2[0] = -0.05; r2[1] = -0.05; r2[30] = 0.1;
    const m2 = badMonth(r2);
    assert.ok(Math.abs(m2.pct! - 7.375) < 1e-9, String(m2.pct));
    assert.equal(m2.independentMonths, 2);
    assert.equal(m2.tailMonths, 2 * 0.05);
    assert.equal(badMonth(new Array(20).fill(0)).pct, null, "21本未満は出さない");
  });

  test("悪い月の独立な月数は risk.commonDays から floor(T/21)", () => {
    const b = computeTodayBrief(baseInput());
    assert.equal(b.risk!.badMonthIndependentMonths, Math.floor(b.risk!.commonDays / 21));
    assert.ok(b.risk!.badMonthPct !== null);
  });

  test("§10-12 最大の下落: +10%、−20%、+5% で −20%（山は1日目、谷は2日目）", () => {
    const d = maxDrawdown([0.1, -0.2, 0.05]);
    assert.ok(Math.abs(d.pct - 20) < 1e-12, String(d.pct));
    assert.equal(d.peakIndex, 0);
    assert.equal(d.troughIndex, 1);
    assert.deepEqual(maxDrawdown([0.01, 0.02]), { pct: 0, peakIndex: null, troughIndex: null });
    assert.equal(maxDrawdown([-0.1, 0.05]).peakIndex, -1, "始点が山");
  });

  test("§10-13 株数の無い銘柄は excludedNoShares に入り合計に含まれない。全銘柄で無ければ virtual", () => {
    const part = computeTodayBrief(baseInput({ holdings: [held("7203.T", 100), held("6758.T", null), target("T.T")], cashYen: 50_000 }));
    assert.equal(part.risk!.mode, "actual");
    assert.deepEqual(part.risk!.excludedNoShares, ["6758.T"]);
    assert.deepEqual(part.risk!.tickers, ["7203.T"]);
    assert.ok(Math.abs(part.risk!.equityYen - 100 * P_A[P_A.length - 1].close) < 1e-6);
    assert.equal(part.risk!.totalYen, part.risk!.equityYen + 50_000);
    const virt = computeTodayBrief(baseInput({ holdings: [held("7203.T"), held("6758.T"), target("T.T")], cashYen: 50_000 }));
    assert.equal(virt.risk!.mode, "virtual");
    assert.equal(virt.risk!.equityYen, VIRTUAL_EQUITY_YEN);
    assert.deepEqual(virt.risk!.excludedNoShares, []);
    assert.equal(virt.risk!.totalYen, null, "仮想と実額の現金を同じ合計に混ぜない");
    assert.deepEqual([...virt.risk!.tickers].sort(), ["6758.T", "7203.T"]);
  });

  test("外貨建ての保有は excludedNonJpy に入り、評価額・構成比・段階の材料に含まれない", () => {
    const withUsd = computeTodayBrief(baseInput({ holdings: [held("7203.T", 100), held("AAPL", 10, null, "USD"), target("T.T")], prices: { "7203.T": P_A, AAPL: P_B, "T.T": P_T } }));
    const jpOnly = computeTodayBrief(baseInput({ holdings: [held("7203.T", 100), target("T.T")] }));
    assert.deepEqual(withUsd.risk!.excludedNonJpy, ["AAPL"]);
    assert.deepEqual(withUsd.risk!.tickers, ["7203.T"]);
    assert.equal(withUsd.risk!.equityYen, jpOnly.risk!.equityYen);
    assert.equal(withUsd.risk!.badDayPct, jpOnly.risk!.badDayPct);
    assert.equal(withUsd.volStage, jpOnly.volStage);
    assert.equal(withUsd.corrStage, null, "円建ては1銘柄だけなので相関段階は対象外");
    assert.deepEqual(withUsd.risk!.excludedNoShares, []);
    // 仮想モード（株数が1つも無い）でも同じく除く
    const virt = computeTodayBrief(baseInput({ holdings: [held("7203.T"), held("6758.T"), held("AAPL", null, null, "USD")], prices: { "7203.T": P_A, "6758.T": P_B, AAPL: P_T } }));
    assert.equal(virt.risk!.mode, "virtual");
    assert.deepEqual(virt.risk!.excludedNonJpy, ["AAPL"]);
    assert.deepEqual([...virt.risk!.tickers].sort(), ["6758.T", "7203.T"]);
    // 外貨建てにだけ株数があっても実額にはしない（実額と仮想を混ぜない）
    assert.equal(computeTodayBrief(baseInput({ holdings: [held("7203.T"), held("AAPL", 10, null, "USD")], prices: { "7203.T": P_A, AAPL: P_B } })).risk!.mode, "virtual");
  });

  test("円建ての保有が1つも無ければ risk は null で、除いた銘柄は段階の partial の理由に出る", () => {
    const b = computeTodayBrief(baseInput({ holdings: [held("AAPL", 10, null, "USD"), held("MSFT", 5, null, null)], prices: { AAPL: P_A, MSFT: P_B } }));
    assert.equal(b.risk, null);
    const p = b.partial.find((x) => x.item === "vol-stage")!;
    assert.ok(p.reason.includes("AAPL") && p.reason.includes("MSFT"), p.reason);
    assert.notEqual(b.verdict, "undetermined", "退避規則の判定は通貨と無関係に出る");
    // 層Bが除いた銘柄と理由を出せるよう、riskUnavailable に同じ内容が入る
    assert.deepEqual(b.riskUnavailable!.excludedNonJpy, ["AAPL", "MSFT"]);
    assert.ok(b.riskUnavailable!.reason.includes("円建ての保有がありません"), b.riskUnavailable!.reason);
  });

  test("risk が出ていれば riskUnavailable は null。値が null の行には nullReasons に理由が入る", () => {
    const two = computeTodayBrief(baseInput());
    assert.equal(two.riskUnavailable, null);
    assert.deepEqual(two.risk!.nullReasons, {}, "値がすべて出ていれば理由は空");
    const one = computeTodayBrief(baseInput({ holdings: [held("7203.T", 100), target("T.T")] }));
    for (const k of ["stressBadDay", "hiddenLeverage", "hiddenLeverageStress"] as const) {
      assert.ok(one.risk!.nullReasons[k]?.includes("1銘柄"), `${k}: ${one.risk!.nullReasons[k]}`);
    }
    assert.equal(one.risk!.nullReasons.badDay, undefined);
    assert.equal(one.risk!.nullReasons.badMonth, undefined);
    // 値が null の項目と nullReasons のキーが一致する
    const r = one.risk!;
    const nulls = (
      [["badDay", r.badDayPct], ["badMonth", r.badMonthPct], ["maxDrawdown", r.maxDrawdownPct], ["stressBadDay", r.stressBadDayPct], ["hiddenLeverage", r.hiddenLeverage], ["hiddenLeverageStress", r.hiddenLeverageStress]] as const
    ).filter(([, v]) => v === null).map(([k]) => k).sort();
    assert.deepEqual(Object.keys(r.nullReasons).sort(), nulls);
  });

  test("外貨建ての保有でも退避規則の反転は review になる。holdingsKey に通貨は入らない", () => {
    const input = withOwnBaseline(baseInput({ holdings: [held("7203.T", 100), held("AAPL", 10, null, "USD")], prices: { "7203.T": P_A, AAPL: P_B } }));
    const cur = input.baseline!.tickers["AAPL"].holding;
    input.baseline!.tickers["AAPL"].holding = !cur;
    const b = computeTodayBrief(input);
    assert.equal(b.verdict, "review");
    assert.deepEqual(b.changes, [{ kind: "derisk-holding", ticker: "AAPL", from: !cur, to: cur }]);
    assert.equal(holdingsKey([held("AAPL", 10, null, "USD")]), holdingsKey([held("AAPL", 10, null, "JPY")]));
  });

  test("円建ての判定: JPY は円建て。null なら .T と投信コードだけ円建てとみなす", () => {
    assert.equal(isYenDenominated({ ticker: "AAPL", currency: "JPY" }), true);
    assert.equal(isYenDenominated({ ticker: "7203.T", currency: "USD" }), false);
    assert.equal(isYenDenominated({ ticker: "7203.T", currency: null }), true);
    assert.equal(isYenDenominated({ ticker: "0331418A", currency: null }), true);
    assert.equal(isYenDenominated({ ticker: "AAPL", currency: null }), false);
    const b = computeTodayBrief(baseInput({ holdings: [held("7203.T", 100, null, null), held("6758.T", 100)] }));
    assert.deepEqual(b.risk!.excludedNonJpy, [], "currency: null で .T の銘柄は除かれない");
    assert.deepEqual([...b.risk!.tickers].sort(), ["6758.T", "7203.T"]);
  });

  test("信用建玉を含めば hasMargin", () => {
    const b = computeTodayBrief(baseInput({ holdings: [held("7203.T", 100, "margin"), held("6758.T", 100)] }));
    assert.equal(b.risk!.hasMargin, true);
    assert.equal(computeTodayBrief(baseInput()).risk!.hasMargin, false);
  });

  test("§10-14 等ウェイト・共通相関の合成データで、隠れレバレッジが √(1+(N−1)ρ) に一致する", () => {
    const N = 4, rho = 0.5;
    const ps = factorSeries(TIMES, N, rho, 141);
    const tickers = ["F1.T", "F2.T", "F3.T", "F4.T"];
    const b = computeTodayBrief(makeInput({
      now: NOW, holdings: tickers.map((t) => held(t)), prices: Object.fromEntries(tickers.map((t, i) => [t, ps[i]])), vix: VIX, kre: KRE,
    }));
    const avg = correlationMatrix(alignReturns(tickers.map((t, i) => ({ ticker: t, prices: ps[i] })), Number.MAX_SAFE_INTEGER)).avgCorr;
    // 標本相関の平均 ρ̄ で恒等式として一致し、真の ρ にも近い
    assert.ok(Math.abs(b.risk!.hiddenLeverage! - Math.sqrt(1 + (N - 1) * avg)) < 1e-12, `${b.risk!.hiddenLeverage} vs ${Math.sqrt(1 + (N - 1) * avg)}`);
    assert.ok(Math.abs(b.risk!.hiddenLeverage! - Math.sqrt(1 + (N - 1) * rho)) < 0.05);
    assert.ok(b.risk!.hiddenLeverageStress !== null);
    assert.ok(b.risk!.stressBadDayPct !== null && b.risk!.stressBadDayPct > 0);
    assert.equal(b.risk!.topContributors.length, 3);
  });
});

describe("保有理由の点検（§10 15〜19）", () => {
  const { input: REC, stock: STOCK } = recordFixture();
  REC.choice = "hold"; REC.rejected = ["half"];
  const CLOSE = REC.frozen.basis.lastClose;
  /** 判断後の終値を1本足した StockData（factor=0.97 で想定内、0.90 で −10% 条件に到達）。 */
  const stockAfter = (factor: number): StockData => ({ ...STOCK, prices: [...STOCK.prices, { time: "2026-06-08", open: CLOSE, high: CLOSE, low: CLOSE * factor, close: CLOSE * factor, volume: 1000 }] });
  const recordAt = (iso: string, mutate?: (r: DecisionRecord) => void): DecisionRecord => {
    const input = structuredClone(REC);
    input.id = crypto.randomUUID();
    input.clientCreatedAt = iso;
    const r: DecisionRecord = { input, receipt: decisionReceipt(input, "direct", new Date(iso)), amendments: [] };
    mutate?.(r);
    return r;
  };
  const R1 = recordAt(freezeTime.toISOString());

  test("§10-15 保有銘柄の最新の記録が suspected-change なら review、review-condition が1件", () => {
    const calm = withOwnBaseline(baseInput({ records: [R1], stocks: { "7203.T": stockAfter(0.97) } }));
    assert.equal(computeTodayBrief(calm).theses!.find((t) => t.ticker === "7203.T")!.status, "within");
    const b = computeTodayBrief({ ...calm, stocks: { "7203.T": stockAfter(0.9) } });
    assert.equal(b.verdict, "review");
    assert.deepEqual(b.changes, [{ kind: "review-condition", ticker: "7203.T", recordId: R1.input.id, from: null, status: "suspected-change" }]);
    assert.deepEqual(b.snapshot!.reviewTriggered, { [R1.input.id]: "suspected-change" });
    // 到達したまま基準にした（確認した）後は、もう変化として出さない
    const acked = computeTodayBrief({ ...calm, stocks: { "7203.T": stockAfter(0.9) }, baseline: asBaseline(b.snapshot!) });
    assert.equal(acked.verdict, "no-change");
    // 記録の無い保有銘柄は unrecorded
    assert.deepEqual(b.theses!.find((t) => t.ticker === "6758.T"), { ticker: "6758.T", recordId: null, status: "unrecorded", frozenAt: null });
  });

  test("§10-16 同じ銘柄に新旧2件の記録があるとき、点検されるのは新しい方だけ", () => {
    // 古い方は −2% 条件なので、点検されれば 0.97 で到達する。新しい方（既定の −10%）は想定内。
    const older = recordAt("2026-06-08T02:00:00.000Z", (r) => { r.input.conditions = [{ metric: "deadline" }, { metric: "return-below", threshold: -2 }]; });
    const newer = recordAt("2026-06-08T04:00:00.000Z");
    for (const records of [[older, newer], [newer, older]]) {
      const base = withOwnBaseline(baseInput({ records: [], stocks: { "7203.T": stockAfter(0.97) } }));
      const b = computeTodayBrief({ ...base, records });
      const row = b.theses!.find((t) => t.ticker === "7203.T")!;
      assert.equal(row.recordId, newer.input.id);
      assert.equal(row.status, "within");
      assert.equal(row.frozenAt, newer.receipt!.serverFrozenAt);
      assert.equal(b.verdict, "no-change");
    }
    // サーバー受付の無い記録は端末の作成時刻で比べる
    const local = recordAt("2026-06-08T05:00:00.000Z", (r) => { r.receipt = null; });
    const b2 = computeTodayBrief(baseInput({ records: [newer, local], stocks: { "7203.T": stockAfter(0.97) } }));
    assert.equal(b2.theses!.find((t) => t.ticker === "7203.T")!.recordId, local.input.id);
  });

  test("§10-17 見送りの記録と、保有していない銘柄の記録は判定を変えない", () => {
    const deferred = recordAt(freezeTime.toISOString(), (r) => { r.input.choice = "defer"; });
    const other = recordAt(freezeTime.toISOString(), (r) => { r.input.frozen.context.ticker = "9984.T"; });
    const base = withOwnBaseline(baseInput({ records: [], stocks: { "7203.T": stockAfter(0.9), "9984.T": stockAfter(0.9) } }));
    const b = computeTodayBrief({ ...base, records: [deferred, other] });
    assert.equal(b.verdict, "no-change");
    assert.deepEqual(b.changes, []);
    assert.equal(b.theses!.find((t) => t.ticker === "7203.T")!.status, "unrecorded");
    assert.equal(b.theses!.some((t) => t.ticker === "9984.T"), false);
  });

  test("§10-18 records: null なら見直し条件は partial に入り判定は止まらない。[] なら全保有銘柄が unrecorded", () => {
    const base = withOwnBaseline(baseInput({ records: [] }));
    const failed = computeTodayBrief({ ...base, records: null, recordsError: "503" });
    assert.equal(failed.theses, null);
    assert.ok(failed.partial.some((p) => p.item === "review-condition" && p.reason.includes("503")));
    assert.equal(failed.verdict, "no-change");
    const empty = computeTodayBrief(base);
    assert.deepEqual(empty.theses!.map((t) => [t.ticker, t.status]), [["7203.T", "unrecorded"], ["6758.T", "unrecorded"]]);
    assert.ok(!empty.partial.some((p) => p.item === "review-condition"));
  });

  test("読み出しに失敗した日の snapshot は、到達済みの記録を基準から引き継ぐ", () => {
    const reached = withOwnBaseline(baseInput({ records: [R1], stocks: { "7203.T": stockAfter(0.9) } }));
    assert.deepEqual(reached.baseline!.reviewTriggered, { [R1.input.id]: "suspected-change" });
    const failed = computeTodayBrief({ ...reached, records: null, recordsError: "x" });
    assert.deepEqual(failed.snapshot!.reviewTriggered, { [R1.input.id]: "suspected-change" });
    // 点検できなかった日（insufficient・StockData 無し）も引き継ぐ。翌日また「新たに到達」と出さないため
    const noStock = computeTodayBrief({ ...reached, stocks: {} });
    assert.equal(noStock.theses!.find((t) => t.ticker === "7203.T")!.status, "insufficient");
    assert.deepEqual(noStock.snapshot!.reviewTriggered, { [R1.input.id]: "suspected-change" });
    const next = computeTodayBrief({ ...reached, baseline: asBaseline(noStock.snapshot!) });
    assert.equal(next.verdict, "no-change");
    // 想定内に戻った記録は外す
    const recovered = computeTodayBrief({ ...reached, stocks: { "7203.T": stockAfter(0.97) } });
    assert.deepEqual(recovered.snapshot!.reviewTriggered, {});
  });

  test("所見3: 期限到達を確認した後に損失条件へ到達すると、deadline → suspected-change の変化が出る", () => {
    // 記録は 2026-06-05 基準・残り6観測・条件は期限と −10%。06-08〜06-15 の6本で期限に到達する。
    const days = ["2026-06-08", "2026-06-09", "2026-06-10", "2026-06-11", "2026-06-12", "2026-06-15"];
    const flat = (lastFactor: number): StockData => ({
      ...STOCK,
      prices: [...STOCK.prices, ...days.map((time, i) => {
        const c = i === days.length - 1 ? CLOSE * lastFactor : CLOSE;
        return { time, open: CLOSE, high: CLOSE, low: c, close: c, volume: 1000 };
      })],
    });
    const t2 = weekdaysEnding(620, "2026-06-15");
    const mk = (stock: StockData) => makeInput({
      now: settledAfter("2026-06-15"),
      holdings: [held("7203.T", 100)],
      prices: { "7203.T": series(t2, 21) },
      vix: series(t2, 11, { vol: 0.05, drift: 0 }),
      kre: series(t2, 12),
      records: [R1],
      stocks: { "7203.T": stock },
    });
    const atDeadline = computeTodayBrief(mk(flat(1)));
    assert.equal(atDeadline.theses![0].status, "deadline");
    assert.deepEqual(atDeadline.snapshot!.reviewTriggered, { [R1.input.id]: "deadline" });
    const after = computeTodayBrief({ ...mk(flat(0.8)), baseline: asBaseline(atDeadline.snapshot!) });
    assert.equal(after.theses![0].status, "suspected-change");
    assert.equal(after.verdict, "review");
    assert.deepEqual(after.changes, [{ kind: "review-condition", ticker: "7203.T", recordId: R1.input.id, from: "deadline", status: "suspected-change" }]);
    // 期限到達のまま確認し直した日は変化なし
    assert.equal(computeTodayBrief({ ...mk(flat(1)), baseline: asBaseline(atDeadline.snapshot!) }).verdict, "no-change");
  });

  test("§10-19 status が insufficient の記録は到達に数えず、partial に入る", () => {
    const broken = stockAfter(0.9);
    broken.prices = broken.prices.map((p, i) => (i === broken.prices.length - 5 ? { ...p, close: p.close + 1 } : p));
    const base = withOwnBaseline(baseInput({ records: [], stocks: { "7203.T": broken } }));
    const b = computeTodayBrief({ ...base, records: [R1] });
    assert.equal(b.theses!.find((t) => t.ticker === "7203.T")!.status, "insufficient");
    assert.equal(b.verdict, "no-change");
    assert.ok(b.partial.some((p) => p.item === "review-condition" && p.reason.startsWith("7203.T")));
    assert.deepEqual(b.snapshot!.reviewTriggered, {});
    // StockData が無い記録も insufficient 扱い
    const noStock = computeTodayBrief({ ...base, records: [R1], stocks: {} });
    assert.equal(noStock.theses!.find((t) => t.ticker === "7203.T")!.status, "insufficient");
    assert.ok(noStock.partial.some((p) => p.item === "review-condition" && p.reason.includes("StockData")));
  });

  test("now より後に凍結された記録は使わない（as-of 再現）", () => {
    const future = recordAt("2026-06-10T00:00:00.000Z");
    const b = computeTodayBrief(baseInput({ records: [future], stocks: { "7203.T": stockAfter(0.9) } }));
    assert.equal(b.theses!.find((t) => t.ticker === "7203.T")!.status, "unrecorded");
  });
});

// ───────────────────────── レビュー後の追補（A 確定足・B 米国終値未確定の退避・C 所見・D 正規近似） ─────────────────────────

describe("A: 確定していない足を捨てる", () => {
  const row = (time: string): PricePoint => ({ time, open: 1, high: 1, low: 1, close: 1, volume: 1 });
  const P = [row("2026-06-05"), row("2026-06-08")];
  test(`東証は東京の ${TSE_SETTLED_AT} から当日足を使う`, () => {
    assert.equal(TSE_SETTLED_AT, "15:40");
    assert.deepEqual(settledRows(P, "tse", tokyoAt("2026-06-08", "15:39")).map((p) => p.time), ["2026-06-05"]);
    assert.deepEqual(settledRows(P, "tse", tokyoAt("2026-06-08", "15:40")).map((p) => p.time), ["2026-06-05", "2026-06-08"]);
    assert.equal(priceClock("7203.T"), "tse");
  });
  test("投信は基準価額が出た時点で確定（東京の今日より後の日付だけ捨てる）", () => {
    assert.equal(priceClock("0331418A"), "fund");
    assert.deepEqual(settledRows(P, "fund", tokyoAt("2026-06-08", "09:00")).map((p) => p.time), ["2026-06-05", "2026-06-08"]);
    assert.deepEqual(settledRows(P, "fund", tokyoAt("2026-06-07", "23:59")).map((p) => p.time), ["2026-06-05"]);
  });
  test(`米国はニューヨークの ${NY_SETTLED_AT} から。夏時間（EDT）と冬時間（EST）の両方`, () => {
    assert.equal(NY_SETTLED_AT, "16:15");
    assert.equal(priceClock("AAPL"), "ny");
    // 夏時間: 16:15 EDT = 20:15Z
    assert.deepEqual(settledRows(P, "ny", new Date("2026-06-08T20:14:00Z")).map((p) => p.time), ["2026-06-05"]);
    assert.deepEqual(settledRows(P, "ny", new Date("2026-06-08T20:15:00Z")).map((p) => p.time), ["2026-06-05", "2026-06-08"]);
    // 冬時間: 16:15 EST = 21:15Z
    const W = [row("2026-01-07"), row("2026-01-08")];
    assert.deepEqual(settledRows(W, "ny", new Date("2026-01-08T21:14:00Z")).map((p) => p.time), ["2026-01-07"]);
    assert.deepEqual(settledRows(W, "ny", new Date("2026-01-08T21:15:00Z")).map((p) => p.time), ["2026-01-07", "2026-01-08"]);
  });
  test("場中の東証の当日足は判定・円の数字・段階に使わない（足しても足さなくても同じ）", () => {
    const noon = tokyoAt(END, "12:00");
    const intraday = { ...P_A[P_A.length - 1], time: END, close: P_A[P_A.length - 1].close * 0.7 };
    const without = baseInput({ now: noon, prices: { "7203.T": P_A.slice(0, -1), "6758.T": P_B.slice(0, -1), "T.T": P_T.slice(0, -1) } });
    const withBar = baseInput({ now: noon, prices: { "7203.T": [...P_A.slice(0, -1), intraday], "6758.T": P_B, "T.T": P_T } });
    assert.deepEqual(computeTodayBrief(withBar), computeTodayBrief(without));
  });
});

describe("B: 米国終値が未確定のときは、今日の寄りに適用済みの状態へ退避する", () => {
  // 東証の1日（D = 2026-06-08 月曜）。配信元は場中も当日足を返す想定で、全系列に D の行がある。
  const at = (now: Date) => computeTodayBrief(baseInput({ now }));
  test("08:30 と 12:00（場中）: 判断日は D、退避なし", () => {
    for (const hhmm of ["08:30", "12:00"]) {
      const b = at(tokyoAt(END, hhmm));
      assert.equal(b.decisionDate, END, hhmm);
      assert.equal(b.provisional, null, hhmm);
      assert.notEqual(b.verdict, "undetermined", `${hhmm}: ${b.undeterminedReasons.join("/")}`);
      assert.equal(b.risk!.commonEnd, "2026-06-05", "D の足は使わない");
    }
  });
  test("16:00（引け後・米国 D の終値は未確定）: 判断日は D に退避し provisional に本来の判断日 D+1", () => {
    const b = at(tokyoAt(END, "16:00"));
    assert.notEqual(b.verdict, "undetermined", b.undeterminedReasons.join("/"));
    assert.equal(b.decisionDate, END);
    assert.deepEqual(b.provisional, { nextDecisionDate: "2026-06-09", reason: US_STALE_REASON });
    assert.equal(b.snapshot!.decisionDate, END);
    // 段階・円の数字も判断日より前の行（D−1 まで）から出す
    assert.equal(b.risk!.commonEnd, "2026-06-05");
    // 判断日 D の状態は、場中（12:00）に出していたものと同じ
    assert.deepEqual(b.snapshot!.tickers, at(tokyoAt(END, "12:00")).snapshot!.tickers);
  });
  test("翌 05:00（ニューヨーク D 16:00・米国終値はまだ未確定）: 退避先 D は過ぎているので判定不能", () => {
    const b = at(tokyoAt("2026-06-09", "05:00"));
    assert.equal(b.verdict, "undetermined");
    assert.ok(b.undeterminedReasons.includes(US_STALE_REASON), b.undeterminedReasons.join("/"));
    assert.equal(b.provisional, null);
    assert.equal(b.snapshot, null);
  });
  test("翌 06:30（米国 D の終値が確定）: 判断日は D+1 で通常の判定", () => {
    const b = at(tokyoAt("2026-06-09", "06:30"));
    assert.equal(b.decisionDate, "2026-06-09");
    assert.equal(b.provisional, null);
    assert.notEqual(b.verdict, "undetermined", b.undeterminedReasons.join("/"));
    assert.equal(b.risk!.commonEnd, END);
  });
  test("冬時間でも同じ: 翌 06:00（EST 16:00）は判定不能、06:30（EST 16:30）は通常", () => {
    const D = "2026-01-08";
    const t = weekdaysEnding(620, D);
    const mk = (now: Date) => computeTodayBrief(makeInput({ now, holdings: [held("7203.T", 100), held("6758.T", 100)], prices: { "7203.T": series(t, 21), "6758.T": series(t, 22) }, vix: series(t, 11, { vol: 0.05, drift: 0 }), kre: series(t, 12) }));
    assert.equal(mk(tokyoAt("2026-01-09", "06:00")).verdict, "undetermined");
    const ok = mk(tokyoAt("2026-01-09", "06:30"));
    assert.equal(ok.decisionDate, "2026-01-09");
    assert.equal(ok.provisional, null);
  });
  test("金曜の引け後に土日に開く: 判断日は月曜で、古いとは判定しない", () => {
    const fri = "2026-06-05";
    const t = weekdaysEnding(620, fri);
    const mk = (now: Date) => computeTodayBrief(makeInput({ now, holdings: [held("7203.T", 100), held("6758.T", 100)], prices: { "7203.T": series(t, 21), "6758.T": series(t, 22) }, vix: series(t, 11, { vol: 0.05, drift: 0 }), kre: series(t, 12) }));
    for (const now of [tokyoAt("2026-06-06", "10:00"), tokyoAt("2026-06-07", "21:00")]) {
      const b = mk(now);
      assert.equal(b.decisionDate, "2026-06-08");
      assert.equal(b.provisional, null);
      assert.notEqual(b.verdict, "undetermined", b.undeterminedReasons.join("/"));
    }
    // 金曜 18:00（米国 金曜の終値は未確定）は金曜の状態へ退避
    const eve = mk(tokyoAt(fri, "18:00"));
    assert.equal(eve.decisionDate, fri);
    assert.equal(eve.provisional!.nextDecisionDate, "2026-06-08");
  });
});

describe("C: レビュー所見", () => {
  test("所見1: 米国終値の新旧は保有行で判定する（先頭が投信・米国株の狙い銘柄でも判定不能になる）", () => {
    // 東京 06-09 12:00。日本株は 06-08 まで、米国は 06-03 まで（3日遅れ。休場とみなせる2日を超える）
    // → 退避しても米国終値が足りない。
    const FUND = "0331418A";
    for (const holdings of [
      [target(FUND), held("7203.T", 100), held("6758.T", 100)],
      [{ ...target("AAPL"), currency: "USD" }, held("7203.T", 100), held("6758.T", 100)],
      [held("7203.T", 100), held("6758.T", 100), target(FUND)],
    ]) {
      const b = computeTodayBrief(baseInput({
        holdings, prices: { [FUND]: P_T.slice(0, -3), AAPL: P_T.slice(0, -3), "7203.T": P_A, "6758.T": P_B }, vix: VIX.slice(0, -3), kre: KRE.slice(0, -3),
      }));
      assert.equal(b.verdict, "undetermined", holdings.map((h) => h.ticker).join(","));
      assert.ok(b.undeterminedReasons.includes(US_STALE_REASON));
    }
  });

  test("所見1: 判断日は保有行の多数派（狙い銘柄の暦に引かれない）", () => {
    const b = computeTodayBrief(baseInput({
      holdings: [target("Z1"), target("Z2"), target("Z3"), held("7203.T", 100)],
      prices: { Z1: P_T, Z2: P_T, Z3: P_T, "7203.T": P_A },
    }));
    assert.equal(b.decisionDate, "2026-06-09");
    assert.equal(b.decisionDateDiffers, false);
  });

  test("所見2: 全系列が3営業日古いと判定不能（価格が古い）", () => {
    const cut = (p: PricePoint[]) => p.slice(0, -3);
    const b = computeTodayBrief(baseInput({
      prices: { "7203.T": cut(P_A), "6758.T": cut(P_B), "T.T": cut(P_T) }, vix: cut(VIX), kre: cut(KRE),
      baseline: asBaseline(computeTodayBrief(baseInput()).snapshot!),
    }));
    assert.equal(b.verdict, "undetermined");
    assert.ok(b.undeterminedReasons.some((r) => r.startsWith("価格が古い: 7203.T") && r.includes("2026-06-03")), b.undeterminedReasons.join("/"));
    assert.equal(b.snapshot, null);
  });

  test("所見2: 参照系列だけが古い場合は米国終値の未確定として拾う", () => {
    const cut = (p: PricePoint[]) => p.slice(0, -3);
    const b = computeTodayBrief(baseInput({ vix: cut(VIX), kre: cut(KRE) }));
    assert.equal(b.verdict, "undetermined");
    assert.ok(b.undeterminedReasons.includes(US_STALE_REASON), b.undeterminedReasons.join("/"));
  });

  test("所見5: 信用建玉を含むと、現金があっても totalYen は null で理由が入る", () => {
    const m = computeTodayBrief(baseInput({ holdings: [held("7203.T", 100, "margin"), held("6758.T", 100)], cashYen: 1_000_000 }));
    assert.equal(m.risk!.totalYen, null);
    assert.ok(m.risk!.nullReasons.totalYen?.includes("信用建玉"));
    const c = computeTodayBrief(baseInput({ cashYen: 1_000_000 }));
    assert.equal(c.risk!.totalYen, c.risk!.equityYen + 1_000_000);
    assert.equal(c.risk!.nullReasons.totalYen, undefined);
  });

  test("所見6a: 段階が出せない日に確認しても、基準の段階を引き継ぐ", () => {
    const input = withOwnBaseline(baseInput());
    const stage = input.baseline!.volStage;
    assert.ok(stage !== null, "前提: 基準に段階がある");
    // 履歴の短い銘柄を買い足した日 → 共通期間が短く段階は未判定
    const short = computeTodayBrief({ ...input, holdings: [...input.holdings, held("NEW.T", 10)], prices: { ...input.prices, "NEW.T": series(TIMES.slice(-300), 31) } });
    assert.equal(short.volStage, null);
    assert.equal(short.snapshot!.volStage, stage);
    assert.equal(short.snapshot!.corrStage, input.baseline!.corrStage);
  });

  test("所見6b: 基準に無い保有銘柄（買い足し）が既に現金なら、保有・点灯なしからの変化として出す", () => {
    const input = withOwnBaseline(baseInput());
    const b = computeTodayBrief({ ...input, holdings: [...input.holdings, held("NEW.T", 10)], prices: { ...input.prices, "NEW.T": P_T_CRASH } });
    assert.equal(b.holdingsChanged, true);
    assert.equal(b.verdict, "review");
    assert.ok(b.changes.some((c) => c.kind === "derisk-holding" && c.ticker === "NEW.T" && c.from === true && c.to === false));
    assert.ok(b.changes.some((c) => c.kind === "derisk-lights" && c.ticker === "NEW.T" && c.from.length === 0));
    // 平穏な銘柄を買い足しただけなら、退避規則の変化は出ない
    const calm = computeTodayBrief({ ...input, holdings: [...input.holdings, held("NEW.T", 10)], prices: { ...input.prices, "NEW.T": P_T } });
    const quiet = calm.derisk!.rows.find((r) => r.ticker === "NEW.T")!.state!;
    if (quiet.holding && quiet.stress === 0) assert.ok(!calm.changes.some((c) => "ticker" in c && c.ticker === "NEW.T"));
  });

  test("所見7: 取得に失敗した保有銘柄は excludedNoPrice に出る。全滅なら riskUnavailable に出る", () => {
    const b = computeTodayBrief(baseInput({ prices: { "7203.T": P_A, "T.T": P_T }, fetchErrors: { "6758.T": "429" } }));
    assert.equal(b.verdict, "undetermined");
    assert.deepEqual(b.risk!.excludedNoPrice, ["6758.T"]);
    assert.deepEqual(b.risk!.tickers, ["7203.T"]);
    const all = computeTodayBrief(baseInput({ prices: { "T.T": P_T }, fetchErrors: { "7203.T": "429", "6758.T": "429" } }));
    assert.equal(all.risk, null);
    assert.deepEqual(all.riskUnavailable!.excludedNoPrice, ["7203.T", "6758.T"]);
  });

  test("最大の下落の山が始点のときの日付は、共通日付から取る", () => {
    const r = (time: string): PricePoint => ({ time, open: 1, high: 1, low: 1, close: 1, volume: 1 });
    // A だけに 06-04 がある。共通日付は 06-03 と 06-05 以降。最初のリターンの日が 06-05 なら始点は 06-03。
    const A = ["2026-06-03", "2026-06-04", "2026-06-05"].map(r);
    const B = ["2026-06-03", "2026-06-05"].map(r);
    assert.equal(commonDateBefore([A, B], "2026-06-05"), "2026-06-03");
  });

  test("設計D5: 版の違う基準は比較に使わず no-baseline、理由を出す", () => {
    const own = withOwnBaseline(baseInput());
    const old = { ...own, baseline: { ...own.baseline!, briefVersion: TODAY_BRIEF_VERSION - 1 } };
    old.baseline.tickers["7203.T"] = { holding: !old.baseline.tickers["7203.T"].holding, lit: [] };
    const b = computeTodayBrief(old);
    assert.equal(b.verdict, "no-baseline");
    assert.deepEqual(b.changes, []);
    assert.ok(b.baselineRejected && b.baselineRejected.includes(String(TODAY_BRIEF_VERSION - 1)));
    assert.equal(b.holdingsChanged, false);
    assert.ok(b.snapshot);
    assert.equal(computeTodayBrief(own).baselineRejected, null);
  });
});

describe("D: 正規近似の悪い日（全期間の相関 → 危機時の相関）", () => {
  test("normalBadDayPct は全期間の相関行列を stressRiskFromCorr に渡した値。1銘柄でも出る", () => {
    const b = computeTodayBrief(baseInput());
    const r = b.risk!;
    const aligned = alignReturns(r.tickers.map((t) => ({ ticker: t, prices: { "7203.T": P_A, "6758.T": P_B }[t]! })), Number.MAX_SAFE_INTEGER);
    const mv: Record<string, number> = { "7203.T": 100 * P_A.at(-1)!.close, "6758.T": 200 * P_B.at(-1)!.close };
    const expected = stressRiskFromCorr(aligned, mv, correlationMatrix(aligned).matrix, aligned.vols).cvar95Pct;
    assert.ok(Math.abs(r.normalBadDayPct! - expected) < 1e-12);
    assert.ok(r.stressBadDayPct !== null);
    const one = computeTodayBrief(baseInput({ holdings: [held("7203.T", 100)] }));
    assert.ok(one.risk!.normalBadDayPct !== null && one.risk!.normalBadDayPct > 0);
    assert.equal(one.risk!.nullReasons.normalBadDay, undefined);
  });
});

describe("米国の休場日の翌朝（usClosedAssumed）", () => {
  // jpEnd までの日本の系列と、usEnd までの米国の系列を作る。
  // 実データの形に合わせ、既定では休場日に ^VIX の行はあり（指数は休場日にも値が出る）、KRE（ETF）の行は無い。
  //   kreDrop: KRE に無い日付 / vixDrop: VIX に無い日付
  //   gspcDrop: ^GSPC に無い日付（既定は kreDrop と同じ＝休場日。S&P 500 指数は休場日に行が無い）
  const scene = (opts: { jpEnd: string; jpDrop?: string[]; usEnd: string; kreDrop?: string[]; vixDrop?: string[]; gspcDrop?: string[] }, now: Date, over: Partial<TodayInput> = {}) => {
    const jp = weekdaysEnding(620, opts.jpEnd).filter((d) => !(opts.jpDrop ?? []).includes(d));
    const usAll = weekdaysEnding(640, opts.usEnd);
    return computeTodayBrief(makeInput({
      now,
      holdings: [held("7203.T", 100), held("6758.T", 100)],
      prices: { "7203.T": series(jp, 21), "6758.T": series(jp, 22) },
      vix: series(usAll.filter((d) => !(opts.vixDrop ?? []).includes(d)), 11, { vol: 0.05, drift: 0 }),
      kre: series(usAll.filter((d) => !(opts.kreDrop ?? []).includes(d)), 12),
      gspc: series(usAll.filter((d) => !(opts.gspcDrop ?? opts.kreDrop ?? []).includes(d)), 13),
      ...over,
    }));
  };
  const THX = "2026-11-26"; // 感謝祭（米国休場・木曜）。日本は立会日

  test("実データの形（2026-09-07 Labor Day: VIX は行あり・KRE は行なし・日本株は行あり）: 東京 09-08 09:00 に判定が出る", () => {
    const LD = "2026-09-07";
    const b = scene({ jpEnd: LD, usEnd: LD, kreDrop: [LD] }, tokyoAt("2026-09-08", "09:00"));
    assert.notEqual(b.verdict, "undetermined", b.undeterminedReasons.join("/"));
    assert.deepEqual(b.usClosedAssumed, { date: LD });
    assert.equal(b.provisional, null);
    assert.equal(b.decisionDate, "2026-09-08");
    // 退避規則が使った行の日付は既存の計算のまま（VIX は 09-07、KRE は 09-04）
    const st = b.derisk!.rows.find((r) => r.ticker === "7203.T")!.state!;
    assert.equal(st.vixAsOf, LD);
    assert.equal(st.kreAsOf, "2026-09-04");
    // 東京 09-08 06:30 = NY 09-07 17:30（猶予内）では入らない
    const early = scene({ jpEnd: LD, usEnd: LD, kreDrop: [LD] }, tokyoAt("2026-09-08", "06:30"));
    assert.equal(early.usClosedAssumed, null);
    assert.equal(early.verdict, "undetermined");
    assert.ok(early.undeterminedReasons.includes(US_STALE_REASON));
  });

  test("休場明けの立会日（Labor Day 翌日 09-08）の東京 16:00・翌 05:00・翌 06:30", () => {
    const LD = "2026-09-07", NEXT = "2026-09-08";
    const at = (now: Date) => scene({ jpEnd: NEXT, usEnd: NEXT, kreDrop: [LD] }, now);
    // 16:00: 退避（判断日 09-08）し、退避先に要る米国 09-07 は休場とみなす → provisional と usClosedAssumed の両方
    const eve = at(tokyoAt(NEXT, "16:00"));
    assert.notEqual(eve.verdict, "undetermined", eve.undeterminedReasons.join("/"));
    assert.equal(eve.decisionDate, NEXT);
    assert.deepEqual(eve.provisional, { nextDecisionDate: "2026-09-09", reason: US_STALE_REASON });
    assert.deepEqual(eve.usClosedAssumed, { date: LD });
    // 翌 05:00（NY 09-08 16:00。KRE の 09-08 は未確定）: 退避先 09-08 は今日より前 → 判定不能のまま
    const dawn = at(tokyoAt("2026-09-09", "05:00"));
    assert.equal(dawn.verdict, "undetermined");
    assert.ok(dawn.undeterminedReasons.includes(US_STALE_REASON));
    assert.equal(dawn.decisionDate, "2026-09-09");
    assert.equal(dawn.provisional, null);
    // 翌 06:30（NY 09-08 17:30。KRE の 09-08 が確定）: 通常の判定
    const morning = at(tokyoAt("2026-09-09", "06:30"));
    assert.notEqual(morning.verdict, "undetermined", morning.undeterminedReasons.join("/"));
    assert.equal(morning.decisionDate, "2026-09-09");
    assert.equal(morning.provisional, null);
    assert.equal(morning.usClosedAssumed, null);
    // 休場でない通常の日の 16:00 は provisional だけ
    const normal = scene({ jpEnd: "2026-09-10", usEnd: "2026-09-10" }, tokyoAt("2026-09-10", "16:00"));
    assert.equal(normal.decisionDate, "2026-09-10");
    assert.equal(normal.provisional!.nextDecisionDate, "2026-09-11");
    assert.equal(normal.usClosedAssumed, null);
  });

  test(`東京 8:30（NY 引けから ${US_CLOSED_GRACE_MINUTES} 分以上後）に判定が出て usClosedAssumed が入る（VIX あり・両方なし の両方）`, () => {
    for (const vixDrop of [[], [THX]]) {
      const b = scene({ jpEnd: THX, usEnd: THX, kreDrop: [THX], vixDrop }, tokyoAt("2026-11-27", "08:30"));
      assert.notEqual(b.verdict, "undetermined", b.undeterminedReasons.join("/"));
      assert.deepEqual(b.usClosedAssumed, { date: THX });
      assert.equal(b.provisional, null);
      assert.equal(b.decisionDate, "2026-11-27");
      assert.equal(b.derisk!.rows.find((r) => r.ticker === "7203.T")!.state!.kreAsOf, "2026-11-25");
    }
  });

  test("冬時間の境界: NY 17:44（EST）では入らず判定不能、17:45 で入る", () => {
    assert.equal(US_CLOSED_GRACE_MINUTES, 90);
    const before = scene({ jpEnd: THX, usEnd: THX, kreDrop: [THX] }, new Date("2026-11-26T22:44:00Z"));
    assert.equal(before.usClosedAssumed, null);
    assert.equal(before.verdict, "undetermined");
    assert.ok(before.undeterminedReasons.includes(US_STALE_REASON));
    const after = scene({ jpEnd: THX, usEnd: THX, kreDrop: [THX] }, new Date("2026-11-26T22:45:00Z"));
    assert.deepEqual(after.usClosedAssumed, { date: THX });
    assert.notEqual(after.verdict, "undetermined");
  });

  test("夏時間の境界: 2026-07-03（独立記念日の振替・金曜）。NY 17:44（EDT）では入らず、17:45 で入る（判断日は月曜）", () => {
    const D = "2026-07-03";
    const before = scene({ jpEnd: D, usEnd: D, kreDrop: [D] }, new Date("2026-07-03T21:44:00Z"));
    assert.equal(before.usClosedAssumed, null);
    assert.equal(before.verdict, "undetermined");
    const after = scene({ jpEnd: D, usEnd: D, kreDrop: [D] }, new Date("2026-07-03T21:45:00Z"));
    assert.deepEqual(after.usClosedAssumed, { date: D });
    assert.equal(after.decisionDate, "2026-07-06");
    assert.notEqual(after.verdict, "undetermined", after.undeterminedReasons.join("/"));
  });

  test("KRE にだけ d* の行がある（VIX が遅れている）場合は休場とみなさない", () => {
    const b = scene({ jpEnd: THX, usEnd: THX, vixDrop: [THX] }, tokyoAt("2026-11-27", "08:30"));
    assert.equal(b.derisk!.rows.find((r) => r.ticker === "7203.T")!.state!.usStale, true, "前提: VIX が古いので usStale");
    assert.equal(b.usClosedAssumed, null);
    assert.equal(b.verdict, "undetermined");
    assert.ok(b.undeterminedReasons.includes(US_STALE_REASON));
  });

  test("全系列が古い場合は休場とみなさず、価格が古い方で判定不能", () => {
    // 日本は 11-24 まで、米国は KRE が 11-23 まで（VIX は 11-24 まで）。東京 11-27 8:30 に開く。
    const b = scene({ jpEnd: "2026-11-24", usEnd: "2026-11-24", kreDrop: ["2026-11-24"] }, tokyoAt("2026-11-27", "08:30"));
    assert.equal(b.usClosedAssumed, null);
    assert.equal(b.verdict, "undetermined");
    assert.ok(b.undeterminedReasons.some((r) => r.startsWith("価格が古い")), b.undeterminedReasons.join("/"));
  });

  test("米国の連休（2日続けて休場）は d* = 日本の最終行の日。KRE に3日以上の欠けがあれば休場とみなさない", () => {
    const two = scene({ jpEnd: "2026-11-27", usEnd: "2026-11-27", kreDrop: ["2026-11-26", "2026-11-27"] }, tokyoAt("2026-11-28", "08:30"));
    assert.deepEqual(two.usClosedAssumed, { date: "2026-11-27" });
    assert.notEqual(two.verdict, "undetermined", two.undeterminedReasons.join("/"));
    const twoBoth = scene({ jpEnd: "2026-11-27", usEnd: "2026-11-27", kreDrop: ["2026-11-26", "2026-11-27"], vixDrop: ["2026-11-26", "2026-11-27"] }, tokyoAt("2026-11-28", "08:30"));
    assert.deepEqual(twoBoth.usClosedAssumed, { date: "2026-11-27" });
    assert.equal(US_CLOSED_MAX_DAYS, 2);
    const three = scene({ jpEnd: "2026-11-27", usEnd: "2026-11-27", kreDrop: ["2026-11-25", "2026-11-26", "2026-11-27"] }, tokyoAt("2026-11-28", "08:30"));
    assert.equal(three.usClosedAssumed, null);
    assert.equal(three.verdict, "undetermined");
  });

  test("日本の連休明け（東証が休場で米国だけ開いていた日をまたぐ）は休場とみなさない", () => {
    // 2026-11-23（月・勤労感謝の日）は東証休場、米国は開場。火曜 8:30 に開く。
    const b = scene({ jpEnd: "2026-11-20", usEnd: "2026-11-23" }, tokyoAt("2026-11-24", "08:30"));
    assert.equal(b.usClosedAssumed, null);
    assert.equal(b.provisional, null);
    assert.equal(b.decisionDate, "2026-11-24");
    assert.notEqual(b.verdict, "undetermined", b.undeterminedReasons.join("/"));
    // 連休明けの引け後（米国 11-24 は未確定）は従来どおり退避
    const eve = scene({ jpEnd: "2026-11-24", jpDrop: ["2026-11-23"], usEnd: "2026-11-24" }, tokyoAt("2026-11-24", "16:00"));
    assert.equal(eve.usClosedAssumed, null);
    assert.equal(eve.decisionDate, "2026-11-24");
    assert.equal(eve.provisional!.nextDecisionDate, "2026-11-25");
  });

  describe("証人（^GSPC・終値が未配信の足）: 2026-11-25 10:05 JST（NY 11/24 20:05）の実データの形", () => {
    // 11/24（火）は立会日。KRE の 11/24 の足は配信元にあるが close が null（取得層で補えなければ行が無い）。
    // ^GSPC と ^VIX には 11/24 の行がある。
    const D = "2026-11-24";
    const OPEN = tokyoAt("2026-11-25", "10:05");
    const NOT_DELIVERED = "KRE の 11月24日 の終値がまだ配信されていません（米国は立会日です）";

    test("(a) 取得層で補えた: 11/24 の KRE で判定が出て、休場とはみなさない。補ったことを priceFetch に通す", () => {
      const fills = [{ series: "KRE", time: D, close: 69.76 }];
      const b = scene({ jpEnd: D, usEnd: D }, OPEN, { lastCloseFills: fills });
      assert.notEqual(b.verdict, "undetermined", b.undeterminedReasons.join("/"));
      assert.equal(b.usClosedAssumed, null);
      assert.equal(b.decisionDate, "2026-11-25");
      assert.equal(b.derisk!.rows.find((r) => r.ticker === "7203.T")!.state!.kreAsOf, D);
      assert.deepEqual(b.priceFetch!.filledLastClose, fills);
    });

    test("(b) 補えなかった（pendingLastBar）: 判定不能・理由は実態・「休場とみなし」も 6〜7時の理由も出ない", () => {
      const b = scene({ jpEnd: D, usEnd: D, kreDrop: [D], gspcDrop: [] }, OPEN, { pendingLastBar: { KRE: D } });
      assert.equal(b.verdict, "undetermined");
      assert.equal(b.usClosedAssumed, null);
      assert.deepEqual(b.undeterminedReasons, [NOT_DELIVERED]);
      assert.equal(b.provisional, null);
      assert.equal(b.snapshot, null);
      // pendingLastBar が無くても、^GSPC にその日の行があれば同じ
      const byGspc = scene({ jpEnd: D, usEnd: D, kreDrop: [D], gspcDrop: [] }, OPEN);
      assert.deepEqual(byGspc.undeterminedReasons, [NOT_DELIVERED]);
      assert.equal(byGspc.usClosedAssumed, null);
      // 修正前の規則（証人なし）なら休場とみなしていた形であることの確認: ^GSPC にも行が無ければ休場とみなす
      const asHoliday = scene({ jpEnd: D, usEnd: D, kreDrop: [D] }, OPEN);
      assert.deepEqual(asHoliday.usClosedAssumed, { date: D });
    });

    test("(b') 引け後の東京 16:00（退避の2回目で休場を試す経路）でも、証人があれば休場とみなさない", () => {
      const b = scene({ jpEnd: "2026-11-25", usEnd: D, kreDrop: [D], gspcDrop: [] }, tokyoAt("2026-11-25", "16:00"), { pendingLastBar: { KRE: D } });
      assert.equal(b.usClosedAssumed, null);
      assert.equal(b.verdict, "undetermined");
      assert.deepEqual(b.undeterminedReasons, [NOT_DELIVERED]);
    });

    test("(c) 本当の休場（2026-09-07 Labor Day: KRE も ^GSPC も行なし・^VIX だけ行あり）は従来どおり休場とみなす", () => {
      const LD = "2026-09-07";
      const b = scene({ jpEnd: LD, usEnd: LD, kreDrop: [LD], gspcDrop: [LD] }, tokyoAt("2026-09-08", "09:00"));
      assert.deepEqual(b.usClosedAssumed, { date: LD });
      assert.notEqual(b.verdict, "undetermined", b.undeterminedReasons.join("/"));
    });

    test("(d) ^GSPC が取得できない・渡されないときは休場とみなさない（証人が居ないのに休場と言わない）", () => {
      const LD = "2026-09-07";
      for (const over of [{ gspc: [], gspcError: "^GSPC の取得に失敗しました" }, { gspc: undefined }] as Partial<TodayInput>[]) {
        const b = scene({ jpEnd: LD, usEnd: LD, kreDrop: [LD] }, tokyoAt("2026-09-08", "09:00"), over);
        assert.equal(b.usClosedAssumed, null);
        assert.equal(b.verdict, "undetermined");
        assert.equal(b.undeterminedReasons.length, 1);
        assert.ok(b.undeterminedReasons[0].startsWith("米国の立会日を確かめる ^GSPC を取得できないため、KRE に 9月7日 の行が無いことを休場とはみなしません"), b.undeterminedReasons[0]);
        assert.ok(!b.undeterminedReasons.includes(US_STALE_REASON));
      }
      // 休場とみなす必要の無い日は ^GSPC が無くても判定が出る（判定そのものには使わない）
      const normal = scene({ jpEnd: "2026-09-10", usEnd: "2026-09-10" }, tokyoAt("2026-09-11", "08:30"), { gspc: undefined });
      assert.notEqual(normal.verdict, "undetermined", normal.undeterminedReasons.join("/"));
    });
  });

  test("通常の朝（米国の行が届いている）は null", () => {
    assert.equal(computeTodayBrief(baseInput()).usClosedAssumed, null);
  });
});

describe("確定前に取得された行（取得時刻 sourceFetchedAt）", () => {
  // 事故の形: 東京 D 23:45（NY D 10:45・寄り付き直後）に取得した KRE・^VIX がキャッシュに残り、
  // 東京 D+1 06:45（NY D 17:45。時計の上では D は確定済み）に /today を開く。
  const D = END; // 2026-06-08（月・夏時間）
  const OPEN = tokyoAt("2026-06-09", "06:45");
  const PRE = tokyoAt(D, "23:45").getTime();
  const POST = tokyoAt("2026-06-09", "06:40").getTime(); // NY 17:40
  const last = KRE[KRE.length - 1];
  // 本当の D の終値は急落（KRE の60日高値比が −12% を下回る）。場中（寄り付き直後）の値は前日並み。
  const KRE_TRUE = [...KRE.slice(0, -1), { ...last, close: KRE[KRE.length - 2].close * 0.75, low: KRE[KRE.length - 2].close * 0.75 }];
  const KRE_INTRA = KRE;
  const calm = () => asBaseline(computeTodayBrief(baseInput({ now: OPEN, kre: KRE_INTRA, sourceFetchedAt: { prices: {}, vix: POST, kre: POST } })).snapshot!);
  const kreLit = (b: ReturnType<typeof computeTodayBrief>) => b.derisk!.rows.find((r) => r.ticker === "7203.T")!.state!.lights.find((l) => l.key === "kreDd60")!.lit;

  test("前提: 確定後に取得した本当の終値なら kreDd60 が点き「確認が必要」", () => {
    const b = computeTodayBrief(baseInput({ now: OPEN, kre: KRE_TRUE, baseline: calm(), sourceFetchedAt: { prices: {}, vix: POST, kre: POST } }));
    assert.equal(kreLit(b), true);
    assert.equal(b.verdict, "review");
  });

  test("再現: KRE の D 行が確定前の取得なら、その値で判定しない（「変更なし」と出さない）", () => {
    const b = computeTodayBrief(baseInput({ now: OPEN, kre: KRE_INTRA, baseline: calm(), sourceFetchedAt: { prices: {}, vix: POST, kre: PRE } }));
    // 修正前はここで verdict "no-change"・kreAsOf 2026-06-08・kreDd60 −0.3%（寄り付き直後の値。本当の終値なら約 −25% で点灯）だった。
    assert.notEqual(b.verdict, "no-change");
    assert.notEqual(b.derisk?.rows.find((r) => r.ticker === "7203.T")?.state?.kreAsOf, D, "D の KRE 行を使っていない");
    // 取り直して確定後の値が来れば、本当の終値で判定が出る
    const after = computeTodayBrief(baseInput({ now: OPEN, kre: KRE_TRUE, baseline: calm(), sourceFetchedAt: { prices: {}, vix: POST, kre: POST } }));
    assert.equal(after.verdict, "review");
    assert.equal(b.verdict, "undetermined");
    assert.equal(b.usClosedAssumed, null, "確定前の行があった＝休場ではない");
    assert.ok(!b.undeterminedReasons.includes(US_STALE_REASON), "「6〜7時以降に更新」と嘘の理由を出さない");
    assert.ok(b.undeterminedReasons.some((r) => r.includes("KRE") && r.includes("確定前に取得")), b.undeterminedReasons.join("/"));
  });
  test("確定後の取得なら従来どおり使う（場中と同じ値でも、確定後に取ったものは終値）", () => {
    const b = computeTodayBrief(baseInput({ now: OPEN, kre: KRE_INTRA, baseline: calm(), sourceFetchedAt: { prices: {}, vix: POST, kre: POST } }));
    assert.equal(b.verdict, "no-change");
    assert.equal(b.derisk!.rows.find((r) => r.ticker === "7203.T")!.state!.kreAsOf, D);
    assert.deepEqual(b.priceFetch!.preSettle, []);
    assert.deepEqual(b.priceFetch!.unknown.map((u) => u.series).sort(), ["6758.T", "7203.T", "T.T"], "保有・狙いは取得時刻を渡していない");
  });

  test("^VIX だけが確定前の取得でも同じ（休場とみなさず、6〜7時の理由も出さない）", () => {
    const b = computeTodayBrief(baseInput({ now: OPEN, baseline: calm(), sourceFetchedAt: { prices: {}, vix: PRE, kre: POST } }));
    assert.equal(b.verdict, "undetermined");
    assert.equal(b.usClosedAssumed, null);
    assert.equal(b.undeterminedReasons.filter((r) => r.includes("確定前")).length, 1);
    assert.ok(b.undeterminedReasons.some((r) => r.startsWith("^VIX の価格は確定前に取得されたもの")), b.undeterminedReasons.join("/"));
    assert.ok(!b.undeterminedReasons.includes(US_STALE_REASON));
  });

  test("取得時刻が分からない系列は時計だけで判定する（従来どおり）。priceFetch.unknown に出る", () => {
    const b = computeTodayBrief(baseInput({ now: OPEN, kre: KRE_INTRA, baseline: calm() }));
    assert.equal(b.verdict, "no-change", "見分けられない（限界。端末は1回取り直す）");
    assert.deepEqual(b.priceFetch!.preSettle, []);
    assert.deepEqual(b.priceFetch!.unknown.map((u) => `${u.role}:${u.series}`).sort(), ["benchmark:KRE", "benchmark:^VIX", "held:6758.T", "held:7203.T", "target:T.T"]);
  });

  test("settledRows: 取得時刻でも確定していた行だけ（東証 15:40・NY 16:15。取得時刻が null なら時計だけ）", () => {
    const P = [{ time: "2026-06-05", open: 1, high: 1, low: 1, close: 1, volume: 1 }, { time: "2026-06-08", open: 1, high: 1, low: 1, close: 1, volume: 1 }];
    const night = tokyoAt("2026-06-09", "06:45");
    assert.deepEqual(settledRows(P, "tse", night, tokyoAt("2026-06-08", "15:39").getTime()).map((p) => p.time), ["2026-06-05"]);
    assert.deepEqual(settledRows(P, "tse", night, tokyoAt("2026-06-08", "15:40").getTime()).map((p) => p.time), ["2026-06-05", "2026-06-08"]);
    assert.deepEqual(settledRows(P, "ny", night, new Date("2026-06-08T20:14:00Z").getTime()).map((p) => p.time), ["2026-06-05"]);
    assert.deepEqual(settledRows(P, "ny", night, new Date("2026-06-08T20:15:00Z").getTime()).map((p) => p.time), ["2026-06-05", "2026-06-08"]);
    assert.deepEqual(settledRows(P, "ny", night, null).map((p) => p.time), ["2026-06-05", "2026-06-08"]);
    // 投信は基準価額が出た時点で確定なので、取得時刻で落ちることは無い
    assert.deepEqual(settledRows(P, "fund", night, tokyoAt("2026-06-08", "10:00").getTime()).map((p) => p.time), ["2026-06-05", "2026-06-08"]);
  });

  const INTRA_A = [...P_A.slice(0, -1), { ...P_A[P_A.length - 1], close: P_A[P_A.length - 2].close * 0.8, low: P_A[P_A.length - 2].close * 0.8 }];

  test("日本株の同じ形: 場中（D 12:00）に取得した 7203.T を翌朝 06:45 に開くと、その値で判定せず理由を出す", () => {
    const noon = tokyoAt(D, "12:00").getTime();
    const fa = { prices: { "7203.T": noon, "6758.T": POST, "T.T": POST }, vix: POST, kre: POST };
    const b = computeTodayBrief(baseInput({ now: OPEN, prices: { "7203.T": INTRA_A, "6758.T": P_B, "T.T": P_T }, baseline: calm(), sourceFetchedAt: fa }));
    assert.equal(b.verdict, "undetermined");
    assert.ok(b.undeterminedReasons.some((r) => r.startsWith("7203.T の価格は確定前に取得されたもの") && r.includes(D)), b.undeterminedReasons.join("/"));
    assert.ok(!b.undeterminedReasons.some((r) => r.startsWith("価格が古い: 7203.T")), "「価格が古い」ではなく実態を書く");
    assert.deepEqual(b.priceFetch!.preSettle.map((p) => [p.series, p.role, p.date]), [["7203.T", "held", D]]);
    // 修正前（取得時刻なし）は場中の値で判定が出てしまう
    const legacy = computeTodayBrief(baseInput({ now: OPEN, prices: { "7203.T": INTRA_A, "6758.T": P_B, "T.T": P_T }, baseline: calm() }));
    assert.notEqual(legacy.verdict, "undetermined");
  });

  test("日本株の同じ形を引け後（D 16:00）に開いた場合: 実害なし（今日の寄りに適用済みの状態と同じ状態が出る）", () => {
    const noon = tokyoAt(D, "12:00").getTime();
    const eve = tokyoAt(D, "16:00");
    const after = tokyoAt(D, "15:50").getTime();
    const bad = computeTodayBrief(baseInput({ now: eve, prices: { "7203.T": INTRA_A, "6758.T": P_B, "T.T": P_T }, sourceFetchedAt: { prices: { "7203.T": noon, "6758.T": after, "T.T": after }, vix: after, kre: after } }));
    const good = computeTodayBrief(baseInput({ now: eve, sourceFetchedAt: { prices: { "7203.T": after, "6758.T": after, "T.T": after }, vix: after, kre: after } }));
    // 取得時刻なし（修正前の挙動）でも、引け後は最終行を捨てて退避するので場中の値は使われない
    const legacy = computeTodayBrief(baseInput({ now: eve, prices: { "7203.T": INTRA_A, "6758.T": P_B, "T.T": P_T } }));
    assert.notEqual(bad.verdict, "undetermined", bad.undeterminedReasons.join("/"));
    assert.equal(bad.decisionDate, D);
    assert.deepEqual(good.provisional, { nextDecisionDate: "2026-06-09", reason: US_STALE_REASON });
    assert.deepEqual(bad.snapshot!.tickers, good.snapshot!.tickers, "判定に使う状態は同じ（D の場中の値は使われない）");
    assert.deepEqual(legacy.snapshot!.tickers, good.snapshot!.tickers);
    assert.equal(bad.risk!.commonEnd, good.risk!.commonEnd);
    // 6758.T は D の確定後の取得なので退避の印も同じ
    assert.deepEqual(bad.provisional, good.provisional);
    assert.deepEqual(bad.priceFetch!.preSettle.map((p) => p.series), ["7203.T"]);
  });

  test("点検用の StockData も、自分の sourceFetchedAt で確定前の行を捨てる（role: record）", () => {
    const stock: StockData = { ticker: "7203.T", name: "7203.T", currency: "JPY", prices: P_A, sourceFetchedAt: tokyoAt(D, "12:00").getTime() };
    const b = computeTodayBrief(baseInput({ now: OPEN, stocks: { "7203.T": stock }, sourceFetchedAt: { prices: { "7203.T": POST, "6758.T": POST, "T.T": POST }, vix: POST, kre: POST } }));
    assert.deepEqual(b.priceFetch!.preSettle.map((p) => `${p.role}:${p.series}`), ["record:7203.T"]);
    assert.notEqual(b.verdict, "undetermined", "保有の価格は確定後の取得なので判定は出る");
  });

  test("取り直しは1回だけ: refetchTargets は試した鍵と狙い銘柄を除く", () => {
    const b = computeTodayBrief(baseInput({ now: OPEN, kre: KRE_INTRA, sourceFetchedAt: { prices: { "7203.T": POST }, vix: POST, kre: PRE } }));
    const first = refetchTargets(b.priceFetch, new Set());
    assert.deepEqual(first.map(refetchKey).sort(), ["benchmark:KRE", "held:6758.T"], "KRE は確定前、6758.T は取得時刻不明。T.T（狙い）は取り直さない");
    const attempted = new Set(first.map(refetchKey));
    // 取り直しても確定前のまま（同じ入力）なら、対象は空＝もう取りに行かない。理由は出たまま
    assert.deepEqual(refetchTargets(b.priceFetch, attempted), []);
    assert.equal(b.verdict, "undetermined");
    assert.equal(refetchTargets(undefined, new Set()).length, 0);
  });
});
