"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { capturePopulation } from "../../lib/decision-record-capture";
import { decisionViewHref } from "../../lib/decision-navigation";
import { buildDecisionSnapshot, DECISION_MARKETS, defaultDecisionContext, HISTORICAL_BARS, parseDecisionContext, serializeDecisionContext } from "../../lib/decision-context";
import { buildCrossPopulation, buildHistoricalCrossPopulation, buildHistoryPopulation, POPULATION_INDICATORS, POPULATION_VERSION, type PopulationIndicator } from "../../lib/decision-population";
import { fetchUniverse, type UniStock } from "../../lib/universe-fetch";
import { getUniverse, UNIVERSES } from "../../lib/universes";
import type { StockData } from "../../lib/types";
import AnalysisGuide from "./AnalysisGuide";
import DataQualityNotice from "./DataQualityNotice";
import DecisionPopulationChart from "./DecisionPopulationChart";
import EvidenceSummary from "./EvidenceSummary";
import DecisionRecordEvidence from "./DecisionRecordEvidence";
import { freezeDecision, freezePopulationResult, populationView, snapshotInputId } from "../../lib/decision-records";
import { useUniverseHistory } from "../../hooks/useUniverseHistory";
import { selectHistoryMembership, resolveHistoryTarget, UNIVERSE_HISTORY_VERSION } from "../../lib/universe-history";
import UniverseHistorySummary from "./UniverseHistorySummary";

const EMPTY_STOCKS: Record<string, UniStock> = {};
const inputClass = "mt-1 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm";
function readState() {
  const params = new URLSearchParams(window.location.search);
  const decision = parseDecisionContext(params);
  const indicator = params.get("indicator") ?? "return-5";
  const universe = params.get("universe") ?? "sec-auto";
  const mode = params.get("mode") ?? "history";
  const composition = params.get("composition") ?? "current", compositionId = params.get("compositionId") ?? "";
  const threshold = params.get("threshold") ?? String(POPULATION_INDICATORS[indicator as PopulationIndicator]?.threshold ?? -5);
  const errors = decision.ok ? [] : [...decision.errors];
  for (const key of ["indicator", "universe", "mode", "threshold", "composition", "compositionId"]) if (params.getAll(key).length > 1) errors.push(`${key}が重複しています。`);
  if (!Object.hasOwn(POPULATION_INDICATORS, indicator)) errors.push("指標が不正です。");
  if (composition !== "current" && composition !== "imported") errors.push("構成の選び方が不正です。");
  if (composition === "imported" && !/^[a-f0-9]{64}$/.test(compositionId)) errors.push("取込内容IDがありません。構成ファイル画面から選択してください。");
  if (!getUniverse(universe)) errors.push("比較銘柄群が不正です。");
  if (mode !== "history" && mode !== "cross") errors.push("比較モードが不正です。");
  if (!threshold.trim() || !Number.isFinite(Number(threshold))) errors.push("裾の閾値は有限の数値で指定してください。");
  return { context: decision.ok ? decision.context : null, indicator: indicator as PopulationIndicator, universe, mode, composition, compositionId, threshold: Number(threshold), errors,
    values: { ...Object.fromEntries(serializeDecisionContext(decision.ok ? decision.context : defaultDecisionContext())), ...Object.fromEntries(params), indicator, universe, mode, threshold, composition, compositionId } };
}
const fmt = (v: number | null, suffix = "%") => v === null ? "算出不可" : `${v.toFixed(2)}${suffix}`;

export default function DecisionPopulationWorkspace() {
  const [state, setState] = useState(readState);
  const [values, setValues] = useState<Record<string, string>>(state.values);
  const [retry, setRetry] = useState(0);
  const [target, setTarget] = useState<{ key: string; data?: StockData; error?: string } | null>(null);
  const [batch, setBatch] = useState<{ key: string; stocks: Record<string, UniStock>; cancelled: boolean } | null>(null);
  const [progress, setProgress] = useState({ done: 0, total: 0, cached: 0 });
  const [cumulative, setCumulative] = useState(false);
  const batchController = useRef<AbortController | null>(null);
  const context = !state.errors.length ? state.context : null;
  const ticker = context?.ticker;
  const targetKey = `${ticker}|${retry}`;
  const selected = getUniverse(state.universe)!;
  const data = target?.key === targetKey ? target.data : undefined;
  const targetError = target?.key === targetKey ? target.error : undefined;
  const snapshot = useMemo(() => data && context ? buildDecisionSnapshot(data, context) : null, [data, context]);
  const historyFile = useUniverseHistory(state.compositionId, state.composition === "imported");
  const imported = historyFile?.data;
  const compositionError = historyFile?.error || (imported && context && imported.data.market !== context.market ? "構成ファイルと判断条件の市場が異なります。時点の解釈をそろえてください。" : null);
  const selection = useMemo(() => imported && context && !compositionError ? selectHistoryMembership(imported.data, snapshot?.ok ? snapshot.basis.lastCompleteDate : context.asOf) : null, [imported, context, compositionError, snapshot]);
  const crossLabel = state.composition === "imported" ? imported?.data.label ?? "取込済み当時構成（未読込）" : selected?.label;
  const targetIdentity = imported && selection && ticker ? resolveHistoryTarget(imported.data, selection, ticker) : null;
  const historicalPeers = selection?.members.filter((r) => r.companyId !== targetIdentity?.companyId) ?? [];
  // Three predefined comparisons, never choose the best-looking result automatically.
  const reference = getUniverse(state.universe === "core30" ? "sec-auto" : "core30")!;
  const tickersKey = context && selected ? (state.composition === "imported" ? historicalPeers.filter((r) => r.priceIdentityBasis && !selection?.priceExclusions.some((e) => e.recordId === r.recordId)).map((r) => r.ticker).sort().join(",") : [...new Set([...selected.tickers, ...reference.tickers].map((p) => p.ticker))].filter((t) => t !== ticker).sort().join(",")) : "";
  const batchKey = `${tickersKey}|${retry}`;
  useEffect(() => {
    const restore = () => { const next = readState(); setState(next); setValues(next.values); };
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);
  useEffect(() => {
    if (!ticker) return;
    const controller = new AbortController();
    fetch(`/api/stock?ticker=${encodeURIComponent(ticker)}&range=10y`, { signal: controller.signal }).then(async (res) => {
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "価格取得失敗");
      if (!Array.isArray(data.prices)) throw new Error("価格形式が不正です。");
      if (!controller.signal.aborted) setTarget({ key: targetKey, data });
    }).catch((error: unknown) => { if (!controller.signal.aborted) setTarget({ key: targetKey, error: error instanceof Error ? error.message : "通信エラー" }); });
    return () => controller.abort();
  }, [ticker, targetKey]);
  useEffect(() => {
    if (!tickersKey) return;
    const controller = new AbortController();
    batchController.current = controller;
    let active = true;
    fetchUniverse(tickersKey.split(","), { signal: controller.signal, forceRefresh: retry > 0, onProgress: (done, total, cached) => { if (active) setProgress({ done, total, cached }); } })
      .then((stocks) => { if (active) setBatch({ key: batchKey, stocks, cancelled: controller.signal.aborted }); });
    return () => { active = false; controller.abort(); if (batchController.current === controller) batchController.current = null; };
  }, [tickersKey, batchKey, retry]);

  const stocks = batch?.key === batchKey ? batch.stocks : state.composition === "imported" && selection && !tickersKey ? EMPTY_STOCKS : null;
  const results = useMemo(() => {
    if (!context || !snapshot?.ok) return [];
    const history = buildHistoryPopulation(snapshot, context, state.indicator, state.threshold);
    if (state.composition === "imported") return [history, ...(stocks && imported && selection ? [buildHistoricalCrossPopulation(snapshot, context, state.indicator, state.threshold, imported, selection, stocks)] : [])];
    const universeIds = [state.universe, state.universe === "core30" ? "sec-auto" : "core30"];
    return [history, ...(stocks ? universeIds.map((id) => buildCrossPopulation(snapshot, context, state.indicator, state.threshold, getUniverse(id)!, stocks)) : [])];
  }, [context, snapshot, state.indicator, state.threshold, state.composition, stocks, state.universe, imported, selection]);
  const active = state.mode === "history" ? results[0] : results[1];
  const evidenceFrozen = useMemo(() => snapshot?.ok && context && active ? freezeDecision(snapshot, context, state.values, null, null, { version: POPULATION_VERSION, context, view: populationView(state.values), basisId: snapshotInputId(snapshot), displayedAt: new Date().toISOString(), source: "/decision/population", result: freezePopulationResult(active), dataQuality: snapshot.source.dataQuality ?? null }) : null, [snapshot, context, active, state.values]);
  useEffect(() => { if (context && snapshot?.ok && active) capturePopulation(context, state.values, snapshot, active); }, [context, snapshot, active, state.values]);
  const currentResult = state.composition === "imported" && state.mode === "cross" ? results[1] : results[0];
  const unit = state.indicator === "volatility-20" ? "%/年" : "%";
  const set = (key: string, value: string) => setValues((previous) => ({ ...previous, [key]: value }));
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const params = new URLSearchParams();
    for (const [key, value] of new FormData(event.currentTarget)) if (String(value)) params.set(key, String(value));
    // Preserve S01's optional context without exposing a different meaning for its loss threshold.
    for (const key of ["thesisStart", "benchmark", "lossThreshold"]) if (values[key]) params.set(key, values[key]);
    window.history.pushState(null, "", `/decision/population?${params}`);
    const next = readState(); setState(next); setValues(next.values);
  };

  return <div className="min-h-screen bg-slate-50 text-slate-900">
    <main className="mx-auto min-w-0 max-w-5xl space-y-5 px-4 py-6 [overflow-wrap:anywhere]">
      <Link className="text-sm text-blue-700 underline" href={context ? decisionViewHref(context, state.values) : "/decision"}>判断の入口・共通条件へ戻る</Link>
      <p className="text-sm"><Link className="text-blue-700 underline" href={context ? decisionViewHref(context, state.values, "/decision/paths") : "/decision/paths"}>類似局面の経路と残り期間を比較する</Link></p>
      <p className="text-sm"><Link className="text-blue-700 underline" href={context ? decisionViewHref(context, state.values, "/decision/universe") : "/decision/universe"}>当時構成のCSV/JSONを取り込む・保存済みファイルを選ぶ</Link></p>
      <header><p className="text-sm text-blue-700">口座・ウォッチリストの登録不要</p><h1 className="mt-2 text-2xl font-bold">比較母集団と現在地</h1><p className="mt-3 text-sm leading-7 text-slate-600">同じ値でも、同銘柄の過去と同時点の銘柄群では順位が変わります。ここで測るのは現在状態の珍しさで、将来の上昇確率ではありません。</p></header>
      <form onSubmit={submit} className="rounded-xl border border-slate-200 bg-white p-4">
        <input type="hidden" name="compositionId" value={values.compositionId ?? ""} />
        <input type="hidden" name="v" value="1" /><input type="hidden" name="horizon" value={values.horizon ?? "10"} />
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <label className="text-sm">銘柄コード<input name="ticker" className={inputClass} value={values.ticker ?? ""} onChange={(e) => set("ticker", e.target.value)} required /></label>
          <label className="text-sm">日付を解釈する市場<select name="market" className={inputClass} value={values.market} onChange={(e) => set("market", e.target.value)}>{Object.entries(DECISION_MARKETS).map(([key, item]) => <option key={key} value={key}>{item.label}</option>)}</select></label>
          <label className="text-sm">判断日（現地暦日）<input name="asOf" type="date" className={inputClass} value={values.asOf ?? ""} onChange={(e) => set("asOf", e.target.value)} required /></label>
          <label className="text-sm">過去の比較範囲<select name="historicalRange" className={inputClass} value={values.historicalRange} onChange={(e) => set("historicalRange", e.target.value)}>{Object.entries(HISTORICAL_BARS).map(([key, bars]) => <option key={key} value={key}>{key}相当・最大{bars}観測本</option>)}</select></label>
          <label className="text-sm">状態の指標<select name="indicator" className={inputClass} value={values.indicator} onChange={(e) => { set("indicator", e.target.value); set("threshold", String(POPULATION_INDICATORS[e.target.value as PopulationIndicator].threshold)); }}>{Object.entries(POPULATION_INDICATORS).map(([key, item]) => <option key={key} value={key}>{item.label}</option>)}</select></label>
          <label className="text-sm">裾の閾値（%・ボラは%/年）<input name="threshold" type="number" step="any" className={inputClass} value={values.threshold ?? ""} onChange={(e) => set("threshold", e.target.value)} required /></label>
          <label className="text-sm">詳しく見る比較対象<select name="mode" className={inputClass} value={values.mode} onChange={(e) => set("mode", e.target.value)}><option value="history">同じ銘柄の過去</option><option value="cross">同時点の銘柄群（自己除外）</option></select></label>
          <label className="text-sm">構成の選び方<select name="composition" className={inputClass} value={values.composition} onChange={(e) => set("composition", e.target.value)}><option value="current">現行リストを使う参考比較</option><option value="imported">取込済み当時構成（ファイル必須）</option></select></label>
          <label className="text-sm">横断のプリセット（現行参考のみ）<select name="universe" className={inputClass} value={values.universe} onChange={(e) => set("universe", e.target.value)}>{UNIVERSES.map((u) => <option key={u.id} value={u.id}>{u.label}</option>)}</select></label>
        </div>
        <button className="mt-4 rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white" type="submit">条件を適用して比較</button>
        <p className="mt-3 text-xs leading-6 text-slate-600">{state.composition === "imported" ? "取込の基準日在籍会社のうち、価格対応根拠のあるコードを取得します。区間が正しくても価格がない状態では偏りが残ります。" : "比較用に選択群と主要群（既定は大型30）を取得します。"}同時取得は最大4銘柄、ブラウザキャッシュは8時間。選択した市場と銘柄の対応・配信行の日付と取引所現地日の一致は未検証です。</p>
      </form>
      {!!state.errors.length && <div role="alert" className="rounded bg-amber-50 p-4 text-sm">{state.errors.join(" ")}</div>}
      {ticker && !data && !targetError && <p role="status">対象銘柄の日足を取得しています…</p>}
      {targetError && <div role="alert" className="rounded bg-amber-50 p-4">対象銘柄の取得に失敗しました：{targetError}<button className="ml-3 underline" onClick={() => setRetry((n) => n + 1)}>再取得する</button></div>}
      {state.composition === "imported" && !historyFile && <p role="status">指定された当時構成をこの端末で検証しています…</p>}
      {state.composition === "imported" && compositionError && <p role="alert" className="rounded bg-amber-50 p-4 text-sm">当時構成は未読込：{compositionError} 横断比較は表示しません。</p>}
      {imported && selection && <UniverseHistorySummary imported={imported} selection={selection} />}
      {context && !!tickersKey && !stocks && <div role="status" className="rounded bg-white p-4 text-sm">比較銘柄群を取得しています… {progress.done}/{tickersKey.split(",").length}（キャッシュ再利用 {progress.cached}件）<button className="ml-3 underline" onClick={() => batchController.current?.abort()}>比較群の取得を中止</button></div>}
      {stocks && <p className="text-xs text-slate-600">{batch?.cancelled ? "取得を中止しました。未取得銘柄は除外し、部分結果を表示します。" : "比較銘柄群の取得完了。"}<button className="ml-3 text-blue-700 underline" onClick={() => setRetry((n) => n + 1)}>ブラウザキャッシュを使わず再取得</button></p>}
      {data && <DataQualityNotice report={data.dataQuality} />}
      {snapshot && !snapshot.ok && <p role="alert" className="rounded bg-amber-50 p-4 text-sm">{snapshot.error}</p>}
      {context && snapshot?.ok && <>
        <section className="space-y-2 rounded-xl border border-slate-200 bg-white p-4 text-sm">
          <h2 className="font-bold">{data?.name}（{ticker}）の現在値と基準日</h2>
          <p>判断日 {context.asOf} / 計算基準日 {snapshot.basis.lastCompleteDate} / 日付のずれ：{snapshot.basis.lastCompleteDate === context.asOf ? "なし" : "あり（休場・欠損・取得末尾・当日除外の区別は不明）"}</p>
          <p>現在値 <strong>{fmt(currentResult?.current ?? null, state.indicator === "volatility-20" ? "%/年" : "%")}</strong> — {POPULATION_INDICATORS[state.indicator].definition}</p>
          {currentResult?.current === null && <p role="status" className="text-amber-800">対象銘柄の現在値を計算できません（{currentResult.currentUnavailableReason}）。現在値・百分位は算出不可です。</p>}
          <p className="text-xs leading-6 text-slate-600">時点内の全有効終値 {snapshot.basis.eligiblePrices.length}本 / 比較起点の範囲 {snapshot.basis.historyPrices[0].time}〜{snapshot.basis.lastCompleteDate}（{snapshot.basis.historyPrices.length}本、希望最大{snapshot.coverage.requestedBars}本）。API取得全体 {snapshot.coverage.receivedStart}〜{snapshot.coverage.receivedEnd}（{snapshot.coverage.receivedCount}本）。APIは現在から最長10年で、過去判断日の前に10年分を確保する保証はありません。</p>
          <p className="text-xs leading-6 text-slate-600">{state.composition === "imported" ? "指定した構成ファイルと取得できたAPI価格の部分集合を使います。実構成・廃止価格の自動接続はありません。生存者への偏りは未解消です。" : "現行リストを過去へ適用しています。時点構成は未取得で、生存者バイアスがあります。"}市場全体の代表標本でも、時価総額・流動性をそろえた「同規模」比較でもありません。銘柄群と対象銘柄が同業種かは利用者が確認してください。</p>
          <p className="text-xs leading-6 text-slate-600">取得全体の品質報告と、判断日までの計算範囲は別です。現在の調整・修復済み履歴を切り出しており、当時配信された値の再現ではありません。修復処理を含む取得全工程の先読み防止は保証しません。APIは古い履歴に退避する場合があり、配信鮮度・確定フラグは不明です。</p>
          {!!snapshot.basis.excludedInvalidClose && <p>対象銘柄の無効終値を{snapshot.basis.excludedInvalidClose}行除外。0補完していません。</p>}
        </section>
        <section className="rounded-xl border border-slate-200 bg-white p-4">
          <h2 className="font-bold">比較対象を変えたときの現在位置</h2>
          <p className="mt-2 text-xs leading-6 text-slate-600">同じ現在値を少数の事前定義した母集団に当てはめます。百分位は低い方からの位置です。比較対象の変更で採用数も変わります。高順位を投資効果と評価しません。</p>
          <div className="mt-3 grid gap-3 sm:grid-cols-3">{results.map((r, i) => <div key={r.cohort.id} className="rounded border border-slate-200 p-3 text-sm"><h3 className="font-semibold">{i === 0 ? "同銘柄の過去" : i === 1 ? crossLabel : reference.label}</h3><p className="mt-2">百分位 {fmt(r.stats.percentile)}</p><p className="mt-1 text-xs">採用 {r.stats.count}{r.cohort.unit} / 中央値 {fmt(r.stats.median, unit)}</p></div>)}</div>
        </section>
        {state.composition === "imported" && results[1]?.targetIdentity && <p role={results[1].targetIdentity.priceUsable ? "status" : "alert"} className="rounded bg-amber-50 p-4 text-sm">対象の識別：{results[1].targetIdentity.state === "identified" ? `会社 ${results[1].targetIdentity.companyId}` : results[1].targetIdentity.state === "outside" ? "構成外・未収録" : "識別不明"}。{results[1].targetIdentity.reason}</p>}
        {state.composition === "imported" && selection && results[1] && <section className="space-y-2 rounded-xl border bg-white p-4 text-sm" aria-label="取込集合内の採用と被覆"><h2 className="font-bold">構成と価格の被覆を分けて確認</h2><p>基準日の確定在籍 {selection.companyCount}会社（証券を一意に選べた{selection.members.length}会社） / 自己会社除外 {results[1].counts.selfExcluded} / 価格対応根拠なし {historicalPeers.filter((r) => !r.priceIdentityBasis).length} / 価格の証券対応不可 {selection.priceExclusions.length} / API取得失敗・未取得 {historicalPeers.filter((r) => r.priceIdentityBasis && !selection.priceExclusions.some((e) => e.recordId === r.recordId) && (!stocks?.[r.ticker] || stocks[r.ticker].error)).length} / 指標採用 {results[1].counts.adopted}会社。</p><p>在籍自体が不明 {selection.unknownCompanyIds.length}会社は分母へ含めません。確定した取込集合内の採用率 {selection.companyCount > results[1].counts.selfExcluded ? `${(100 * results[1].counts.adopted / (selection.companyCount - results[1].counts.selfExcluded)).toFixed(1)}%` : "不明（比較候補なし）"}。市場全体に対する収録率は不明です。同日価格欠落・窓不足・identity競合は下の除外理由へ残します。結果は現在状態の記述統計で、退場を含む将来損益や勝率ではありません。</p></section>}
        {active && <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-4" aria-labelledby="population-detail">
          <h2 id="population-detail" className="font-bold">{active.cohort.kind === "same-instrument-history" ? "同じ銘柄の過去" : crossLabel}の分布</h2>
          <p className="text-xs leading-6">{active.cohort.definition}</p>
          <p className="text-sm">候補 {active.counts.candidates} → 自己・現在行除外 {active.counts.selfExcluded} → その他除外 {active.counts.excluded} → 採用 {active.counts.adopted}</p>
          {active.observations.some((p) => (p.excludedInvalidClose ?? 0) > 0) && <p className="rounded bg-amber-50 p-3 text-xs leading-6">採用銘柄にも、基準日以前の無効終値を除外した系列があります。下の観測一覧で銘柄別の除外行数を確認できます。指標の窓は除外後の有効終値で数えるため、暦期間が延びる場合があります。価格修復の品質報告とは別の処理で、0補完していません。</p>}
          <dl className="grid gap-3 sm:grid-cols-3"><Metric label="現在値の百分位（低い方から）" value={fmt(active.stats.percentile)} /><Metric label="比較対象の中央値" value={fmt(active.stats.median, unit)} /><Metric label={`${state.threshold}${unit}以下の経験割合（同値含む）`} value={active.stats.fractionBelowThreshold === null ? "算出不可" : fmt(active.stats.fractionBelowThreshold * 100)} /></dl>
          {active.stats.count === 1 && <p role="status" className="text-sm text-amber-800">比較対象は1件です。中央値と経験割合は表示できますが、百分位は算出しません。</p>}
          <div className="flex flex-wrap gap-2" role="group" aria-label="分布の表示方式"><button className="rounded border px-3 py-2 text-sm" aria-pressed={!cumulative} onClick={() => setCumulative(false)}>ヒストグラム</button><button className="rounded border px-3 py-2 text-sm" aria-pressed={cumulative} onClick={() => setCumulative(true)}>経験累積分布</button></div>
          <DecisionPopulationChart result={active} cumulative={cumulative} />
          <p className="text-xs leading-6 text-slate-600">百分位は100×（現在値未満の件数＋同値件数の半分）÷採用件数。同値だけなら同じ現在値は50%。累積分布と裾の割合は「以下」なので同値を全件含みます。0件・1件の順位は表示しません。連続する計算窓や同日銘柄は依存し、件数は独立な証拠数ではありません。信頼区間は計算していません。</p>
          {evidenceFrozen && <DecisionRecordEvidence frozen={evidenceFrozen} stock={data!} section="population" />}
          <EvidenceSummary evidence={{ method: "descriptive", statement: "現在の状態を過去または同時点の経験分布と比較しています。将来の上昇確率や前向き成績ではありません。", settingsId: active.settingsId, modelVersion: active.cohort.unit === "会社" ? `${POPULATION_VERSION}+${UNIVERSE_HISTORY_VERSION}` : POPULATION_VERSION, sample: { count: active.stats.count, unit: active.cohort.unit, dependence: "重複窓・同日共通要因による依存あり" }, comparison: active.cohort.definition, limitations: ["比較対象の変更・探索で順位が変わります。", state.composition === "imported" ? "取込済み当時構成と取得できたAPI価格に限定。構成・価格の完全性と終端損益は未保証。" : "現在のリスト・取得可能な有効終値に限定。時点構成、廃止銘柄と終端損益は未反映。", "修復済み入力の時点切り出し後の計算です。取得・調整・修復全体が当時の情報集合を再現する保証ではありません。"] }} />
          <details><summary className="cursor-pointer text-sm font-semibold">採用した観測一覧（{active.stats.count}件）</summary><div className="mt-3 max-h-80 overflow-auto"><table className="w-full text-left text-xs"><thead><tr><th className="p-2">日付</th><th className="p-2">銘柄</th><th className="p-2">指標値</th>{active.cohort.kind === "same-time-cross-section" && <th className="p-2">基準日以前の無効終値除外</th>}</tr></thead><tbody>{active.observations.map((p) => <tr key={`${p.ticker}-${p.date}`} className="border-t"><td className="p-2 whitespace-nowrap">{p.date}</td><td className="p-2">{p.name} ({p.ticker}){p.companyId ? ` / 会社 ${p.companyId} / 証券 ${p.securityId}` : ""}</td><td className="p-2 whitespace-nowrap">{fmt(p.value, unit)}</td>{active.cohort.kind === "same-time-cross-section" && <td className="p-2">{p.excludedInvalidClose ?? 0}行</td>}</tr>)}</tbody></table></div></details>
          <details><summary className="cursor-pointer text-sm font-semibold">除外理由（{active.exclusions.length}件）</summary><ul className="mt-2 max-h-64 space-y-2 overflow-auto text-xs">{active.exclusions.map((p, i) => <li key={`${p.ticker}-${p.date}-${i}`}>{p.companyId ? `会社 ${p.companyId} / ` : ""}{p.ticker} / {p.date ?? "利用可能日なし"}：{p.reason}</li>)}</ul></details>
        </section>}
        {stocks && <details className="rounded-xl border border-slate-200 bg-white p-4"><summary className="cursor-pointer text-sm font-semibold">全取得銘柄の鮮度・品質・欠損（除外銘柄も含む）</summary><p className="my-3 text-xs leading-6">保存時刻はブラウザ受信・保存時刻で、配信時刻や最新保証ではありません。品質報告は取得全体のものです。最終行が判断日の後でも、特徴量には使いません。報告なしは正常判定ではありません。</p><div className="space-y-4">{[[ticker!, { prices: data!.prices, name: data!.name, dataQuality: data!.dataQuality }], ...Object.entries(stocks)].map(([t, raw]) => { const s = raw as UniStock; return <div key={t as string} className="min-w-0 border-t pt-3 text-xs"><p className="break-words font-semibold">{t as string} {s.name} / {s.error ?? `${s.prices.length}本・取得末尾${s.prices.at(-1)?.time ?? "なし"}`}</p><p className="mt-1">経路 {s.cacheSource ?? "network"} / ブラウザ保存 {s.browserCachedAt ? new Date(s.browserCachedAt).toLocaleString("ja-JP") : "未記録"} / 品質報告 {s.dataQuality ? `あり：修復${s.dataQuality.repaired.length}区間・疑い${s.dataQuality.suspects.length}件・休場行除去${s.dataQuality.removedClosedDays?.length ?? 0}件` : "未提供"}</p><div className="mt-2"><DataQualityNotice report={s.dataQuality} /></div></div>; })}</div></details>}
      </>}
      <AnalysisGuide title="母集団・数式・百分位の読み方と限界"><div className="space-y-3 text-xs leading-7">
        <p>手法と用語：母集団は比較の基準となる観測の集合です。「同銘柄の過去」は日付が単位、「同時点横断」は現行参考なら銘柄、取込済み構成なら会社が単位です。価格水準を異なる銘柄間で比べず、同じ指標と単位で比べます。実現ボラは観測済みの値動きの大きさ、ドローダウンは直近の終値最高値からの下落率です。</p>
        <p>数式：有効終値をCₜとし、tは観測行の添字です。5日騰落率 R₅,ₜ = 100(Cₜ/Cₜ₋₅ − 1)（6終値）。対数リターン rᵢ = ln(Cᵢ/Cᵢ₋₁)、平均 r̄ = (1/20)Σᵢ₌ₜ₋₁₉ᵗ rᵢ、標本標準偏差 s = √[Σᵢ₌ₜ₋₁₉ᵗ(rᵢ−r̄)²/19]。20日実現ボラ V₂₀,ₜ = 100√252 s（21終値、年率%）。60終値高値からの下落率 D₆₀,ₜ = 100[Cₜ/max(Cₜ₋₅₉,…,Cₜ)−1]（60終値、OHLC highは使わない）。252は年の観測営業日数の仮定です。</p>
        <p>順位と割合：採用値をx₁,…,xₙ、現在値をx、閾値をaとすると、百分位 P = 100[Σ1(xᵢ&lt;x)+0.5Σ1(xᵢ=x)]/n（n≥2）、経験累積割合 F(a) = Σ1(xᵢ≤a)/n（n≥1）。1(条件)は真なら1、偽なら0です。中央値は並べた中央の値で、偶数件は中央2値の平均。n=0なら全統計は不明、n=1の順位は不明です。信頼区間は計算しません。順位と裾の等号では同符号の値に限り、丸め誤差を最大1e−10ポイントかつ比較基準の絶対値の1e−12倍まで同値として扱います。</p>
        <p>例：現在値−5%に対し、過去が−10%、−5%、0%なら百分位50%、−5%以下の割合は2/3です。横断の値が0%、1%、2%なら同じ−5%でも百分位0%です。百分位は将来の上昇確率ではありません。</p>
        <p>窓と時点：日数は暦日ではなく有効終値の観測本数です。判断日以下かつ選択市場の今日より前の終値だけを使います。履歴の比較起点は表示履歴内、現在の最終行を除外。計算の助走はそれ以前の時点内履歴から使います。横断は対象銘柄の最終利用日に完全一致する終値が必要で、前日値で補いません。自己銘柄は常に除外します。</p>
        <p>読み方と活用：百分位10%なら比較対象の低い方に位置します。ボラの高順位は値動きの大きさ、下落率の低順位は深い下落を意味し、売買指示ではありません。同じ銘柄の過去と主要群・業種群を並べ、珍しさが比較条件に依存するか点検します。閾値は初期値（騰落率−5%、ボラ20%/年、下落率−10%）から編集できます。</p>
        <p>限界：同じ日付の銘柄間相関、連続日付の重複窓、危機への集中があり、nを独立な証拠数とみなしません。現行参考は現在の構成リストを過去へ適用します。取込済み構成では原本の時点・identityが確認できた範囲だけを使い、加入区間内に価格窓を限定します。廃止価格や当時配信価格の完全性、同規模条件は未検証で、生存者への偏りが残ります。欠損と休場を完全に識別できず、観測窓が実際の営業日より長い暦期間を含む場合があります。調整・修復済み履歴は当時の配信スナップショットではありません。</p>
      </div></AnalysisGuide>
    </main>
  </div>;
}

function Metric({ label, value }: { label: string; value: string }) { return <div className="min-w-0 rounded-lg bg-slate-50 p-3"><dt className="text-xs text-slate-600">{label}</dt><dd className="mt-2 font-bold">{value}</dd></div>; }
