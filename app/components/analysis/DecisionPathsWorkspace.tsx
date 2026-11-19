"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import Link from "next/link";
import { capturePaths } from "../../lib/decision-record-capture";
import { DEFAULT_COMPARISON_LOSS, decisionViewHref, populationViewParams, withComparisonLoss } from "../../lib/decision-navigation";
import { buildDecisionSnapshot, DECISION_MARKETS, defaultDecisionContext, HISTORICAL_BARS, parseDecisionContext, serializeDecisionContext } from "../../lib/decision-context";
import { buildDecisionPaths, PATH_CONDITIONS, PATHS_VERSION, type PathCondition, type PathGroup } from "../../lib/decision-paths";
import type { StockData } from "../../lib/types";
import DataQualityNotice from "./DataQualityNotice";
import EvidenceSummary from "./EvidenceSummary";
import DecisionRecordEvidence from "./DecisionRecordEvidence";
import { freezeDecision, freezePaths } from "../../lib/decision-records";
import DecisionPathsChart from "./DecisionPathsChart";
import DecisionPathsDistribution from "./DecisionPathsDistribution";
import DecisionPathsGuide from "./DecisionPathsGuide";

const inputClass = "mt-1 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm";
const box = "space-y-3 rounded-xl border border-slate-200 bg-white p-4";
const fmt = (value: number | null, suffix = "%") => value === null ? "算出不可" : `${value.toFixed(2)}${suffix}`;
const interval = (value: [number, number] | null, fraction = false) => value ? `${fmt(value[0] * (fraction ? 100 : 1))}〜${fmt(value[1] * (fraction ? 100 : 1))}` : "非表示";
function readState() {
  const params = new URLSearchParams(window.location.search);
  const defaultLower = !params.has("lossThreshold");
  const decision = parseDecisionContext(params), condition = params.get("condition") ?? "joint", upper = params.get("upperPct") ?? "5";
  const errors = decision.ok ? [] : [...decision.errors];
  for (const name of ["condition", "upperPct"]) if (params.getAll(name).length > 1) errors.push(`${name}が重複しています。`);
  if (!Object.hasOwn(PATH_CONDITIONS, condition)) errors.push("類似条件が不正です。");
  if (!upper.trim() || !Number.isFinite(Number(upper)) || Number(upper) <= 0 || Number(upper) > 1000) errors.push("上側の終値閾値は0より大きく1000以下の%で指定してください。");
  const context = decision.ok ? decision.context : null;
  return { context, errors, condition: condition as PathCondition, upperPct: Number(upper), defaultLower,
    values: { ...Object.fromEntries(serializeDecisionContext(context ?? defaultDecisionContext())), ...Object.fromEntries(params), condition, upperPct: upper, lowerPct: String((context?.lossThreshold ?? DEFAULT_COMPARISON_LOSS) * 100) } };
}

export default function DecisionPathsWorkspace() {
  const [state, setState] = useState(readState);
  const [values, setValues] = useState<Record<string, string>>(state.values);
  const [retry, setRetry] = useState(0);
  const [target, setTarget] = useState<{ key: string; data?: StockData; error?: string } | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const context = state.errors.length ? null : state.context, ticker = context?.ticker, key = `${ticker}|${retry}`;
  useEffect(() => {
    const restore = () => { const next = readState(); setState(next); setValues(next.values); };
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);
  useEffect(() => {
    if (!ticker) return;
    const controller = new AbortController();
    fetch(`/api/stock?ticker=${encodeURIComponent(ticker)}&range=10y`, { signal: controller.signal }).then(async (response) => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "価格取得失敗");
      if (!Array.isArray(data.prices)) throw new Error("価格形式が不正です。");
      if (!controller.signal.aborted) setTarget({ key, data });
    }).catch((error: unknown) => { if (!controller.signal.aborted) setTarget({ key, error: error instanceof Error ? error.message : "通信エラー" }); });
    return () => controller.abort();
  }, [ticker, key]);
  const data = target?.key === key ? target.data : undefined, error = target?.key === key ? target.error : undefined;
  const snapshot = useMemo(() => data && context ? buildDecisionSnapshot(data, context) : null, [data, context]);
  const result = useMemo(() => snapshot?.ok && context ? buildDecisionPaths(snapshot, withComparisonLoss(context), state.upperPct) : null, [snapshot, context, state.upperPct]);
  const evidenceFrozen = useMemo(() => {
    if (!snapshot?.ok || !context || !result) return null;
    const paths = freezePaths(result, snapshot, "displayed-S03", new Date().toISOString(), state.condition);
    const groupIds = paths.groups.map((group) => group.id);
    paths.s03Display = { selectedGroupId: state.condition, displayedGroupIds: groupIds, matchingGroupIds: groupIds, observedAt: paths.observedAt };
    return freezeDecision(snapshot, context, state.values, paths, null, null);
  }, [snapshot, context, result, state.values, state.condition]);
  useEffect(() => { if (context && snapshot?.ok && result) capturePaths(context, snapshot, result, state.condition); }, [context, snapshot, result, state.condition]);
  const baseline = result?.groups[0], active = result?.groups.find((group) => group.id === state.condition);
  const selected = active?.paths.find((path) => path.candidate.id === selectedId) ?? active?.paths[0];
  const set = (name: string, value: string) => setValues((old) => ({ ...old, [name]: value }));
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const params = populationViewParams(state.values);
    for (const [name, value] of new FormData(event.currentTarget)) if (String(value) && name !== "lowerPct") params.set(name, String(value));
    params.set("lossThreshold", String(Number(values.lowerPct) / 100));
    if (values.benchmark) params.set("benchmark", values.benchmark);
    window.history.pushState(null, "", `/decision/paths?${params}`);
    const next = readState(); setState(next); setValues(next.values);
  };
  return <div className="min-h-screen bg-slate-50 text-slate-900"><main className="mx-auto max-w-6xl space-y-5 px-4 py-6">
    <nav className="flex flex-wrap gap-4 text-sm text-blue-700 underline"><Link href={context ? decisionViewHref(context, state.values) : "/decision"}>判断の入口へ</Link><Link href={context ? decisionViewHref(context, state.values, "/decision/population") : "/decision/population"}>比較母集団と現在地へ</Link>{context && <Link href={`${decisionViewHref(context, state.values, "/decision/compare")}&condition=${state.condition}&upperPct=${state.upperPct}`}>同じ残り期間で保有・縮小・待機を比べる</Link>}</nav>
    <header><p className="text-sm text-blue-700">同じ銘柄の過去・口座登録不要</p><h1 className="mt-2 text-2xl font-bold">類似局面の経路と残り期間</h1><p className="mt-3 text-sm leading-7 text-slate-600">今までの状態が似ていた時点を選び、その後の値動きを無条件と比べます。経験的なばらつき、推定の誤差、比較条件の違いを分けて読みます。</p></header>
    <form onSubmit={submit} className={box}><input type="hidden" name="v" value="1" /><div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      <label className="text-sm">銘柄コード<input name="ticker" className={inputClass} value={values.ticker ?? ""} onChange={(e) => set("ticker", e.target.value)} required /></label>
      <label className="text-sm">日付を解釈する市場<select name="market" className={inputClass} value={values.market} onChange={(e) => set("market", e.target.value)}>{Object.entries(DECISION_MARKETS).map(([id, market]) => <option key={id} value={id}>{market.label}</option>)}</select></label>
      <label className="text-sm">判断日（現地暦日）<input name="asOf" type="date" className={inputClass} value={values.asOf ?? ""} onChange={(e) => set("asOf", e.target.value)} required /></label>
      <label className="text-sm">過去の比較範囲<select name="historicalRange" className={inputClass} value={values.historicalRange} onChange={(e) => set("historicalRange", e.target.value)}>{Object.entries(HISTORICAL_BARS).map(([id, bars]) => <option key={id} value={id}>{id}相当・最大{bars}観測本</option>)}</select></label>
      <label className="text-sm">総検討期間H（観測営業日）<input name="horizon" type="number" min="1" max="2520" step="1" className={inputClass} value={values.horizon ?? "10"} onChange={(e) => set("horizon", e.target.value)} required /></label>
      <label className="text-sm">仮説起点日（空欄なら開始分析）<input name="thesisStart" type="date" className={inputClass} value={values.thesisStart ?? ""} onChange={(e) => set("thesisStart", e.target.value)} /></label>
      <label className="text-sm">詳しく見る類似条件<select name="condition" className={inputClass} value={values.condition} onChange={(e) => set("condition", e.target.value)}>{Object.entries(PATH_CONDITIONS).map(([id, condition]) => <option key={id} value={id}>{condition.label}</option>)}</select></label>
      <label className="text-sm">下側の終値閾値（%・負の値）<input name="lowerPct" type="number" min="-100" max="0" step="any" className={inputClass} value={values.lowerPct} onChange={(e) => set("lowerPct", e.target.value)} required /></label>
      <label className="text-sm">上側の終値閾値（%・正の値）<input name="upperPct" type="number" min="0" max="1000" step="any" className={inputClass} value={values.upperPct} onChange={(e) => set("upperPct", e.target.value)} required /></label>
    </div><button type="submit" className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white">条件を適用して経路を比較</button><p className="text-xs leading-6 text-slate-600">下側未指定なら、この画面の比較仮定として−5%を明示して適用します。URLのlossThresholdは比率（−0.05）、上側は%（初期+5）です。判断終値は評価基準で、その終値で売買できる保証ではありません。</p></form>
    {values.composition === "imported" && <p className="rounded bg-amber-50 p-4 text-sm">取込構成の参照IDを保持しています。この画面は同じ銘柄の取得済み過去経路だけの比較です。横断構成の将来経路・廃止損益を混ぜません。構成ファイルがこの端末にあるかはS02で確認してください。</p>}
    {!!state.errors.length && <div role="alert" className="rounded bg-amber-50 p-4 text-sm">{state.errors.join(" ")}</div>}
    {ticker && !data && !error && <p role="status">対象銘柄の日足を取得しています…</p>}
    {error && <div role="alert" className="rounded bg-amber-50 p-4 text-sm">日足の取得に失敗しました：{error}<button className="ml-3 underline" onClick={() => setRetry((n) => n + 1)}>再取得する</button></div>}
    {data && <DataQualityNotice report={data.dataQuality} />}
    {snapshot && !snapshot.ok && <p role="alert" className="rounded bg-amber-50 p-4 text-sm">{snapshot.error}</p>}
    {snapshot?.ok && context && result && <>
      <section className={box}><h2 className="font-bold">{data?.name}（{context.ticker}）の時間軸</h2>
        <p className="text-sm">判断日 {context.asOf} / 実際の基準日 {snapshot.basis.lastCompleteDate} / 基準終値 {snapshot.basis.lastClose} {snapshot.basis.currency}</p><p className="text-sm">{result.mode === "start" ? "開始時の分析（k=0）" : result.mode === "elapsed" ? "経過後の残り期間分析" : "経過不明"}：総期間H={result.horizon}日 / 経過k={result.elapsed ?? "不明"}日 / 残り={result.remaining ?? "不明"}日。実起点 {snapshot.basis.effectiveThesisStart ?? "不明"}</p>
        {result.current && <p className="text-sm">現在特徴：{result.elapsed === 0 ? "直近5日騰落率" : `起点から${result.elapsed}日騰落率`} {fmt(result.current.returnPct)} / 20日実現ボラ {fmt(result.current.volatilityPct, "%/年")}</p>}
        <p className="text-xs leading-6">固定尺度：騰落率5ポイント、ボラ年率10ポイント。各絶対差÷固定尺度が1以下なら一致。推定による標準化期間はありません。現在も各候補も同じk日目まで（当日を含む）の特徴を使い、良い成績の条件を自動探索しません。</p>
        <p className="text-xs leading-6">時点内有効終値 {snapshot.basis.eligiblePrices.length}本 / 無効終値除外 {snapshot.basis.excludedInvalidClose}行。候補判断日の範囲 {snapshot.basis.historyPrices[0].time}〜{snapshot.basis.lastCompleteDate}（現在最終行を除外）。除外後の観測本数で日数を数えるため、欠損により暦期間が延びます。</p><p className="text-xs leading-6 text-slate-600">取得全体の診断：{snapshot.coverage.receivedStart}〜{snapshot.coverage.receivedEnd}、{snapshot.coverage.receivedCount}本。希望最大{snapshot.coverage.requestedBars}本相当。APIは現在から最長10年です。品質報告は取得全体の診断で、未来行は特徴・経路に使いません。</p>
        {state.defaultLower && <p className="text-xs text-amber-800">下側閾値が未指定のため、−5%を比較仮定として適用中です。</p>}
        <details><summary className="cursor-pointer text-xs font-semibold">日付・品質・取得範囲の制約</summary><ul className="mt-2 list-disc space-y-2 pl-5 text-xs leading-6">{snapshot.basis.notices.map((notice) => <li key={notice}>{notice}</li>)}<li>既存価格修復は将来の復帰点や全期間統計を使う場合があります。確認対象は修復済み入力の切り出し後段で、取得・修復全体のpoint-in-time保証ではありません。</li></ul></details>
      </section>
      {result.status !== "ready" && <p role={result.status === "numerical-error" ? "alert" : "status"} className="rounded bg-amber-50 p-4 text-sm">{result.reason}</p>}
      {baseline && active && <>
        <section className={box}><h2 className="font-bold">比較条件を変えたときの感度</h2><p className="text-xs leading-6">同じ銘柄・判断終値基準・残り{result.remaining}日・候補期間で比較。3条件の差は比較条件の感度で、未来モデルの確率差ではありません。下側 {result.lowerThresholdPct}% / 上側 +{result.upperThresholdPct}%。</p><div className="overflow-x-auto"><table className="w-full text-left text-xs"><thead><tr><th className="p-2">条件</th><th>完了/採用</th><th>終端中央値</th><th>終端平均</th><th>下側以下の経験割合</th></tr></thead><tbody>{result.groups.map((group) => <tr key={group.id} className="border-t"><th className="p-2 font-medium">{group.label}</th><td>{group.counts.complete}/{group.counts.adopted}</td><td>{fmt(group.terminal.median)}</td><td>{fmt(group.terminal.mean)}</td><td>{group.terminal.belowFraction === null ? "算出不可" : fmt(group.terminal.belowFraction * 100)}</td></tr>)}</tbody></table></div></section>
        <section className={box}><h2 className="font-bold">候補から採用・完了まで</h2><p className="text-xs leading-6">条件一致後、判断日の昇順で予定区間[d,d+残り日数]が重なる候補を除外。共有端点も重複です。選定・重複除外に結果や完了可否を使いません。無条件にも同じ特徴計算可能候補・重複規則を使います。</p><div className="overflow-x-auto"><table className="w-full text-left text-xs"><thead><tr>{["群", "候補", "特徴計算可", "条件一致", "重複除外", "採用", "完了", "打切り"].map((label) => <th className="p-2 whitespace-nowrap" key={label}>{label}</th>)}</tr></thead><tbody>{result.groups.map((group) => <tr key={group.id} className="border-t"><th className="p-2 font-medium">{group.label}</th>{Object.values(group.counts).map((count, index) => <td className="p-2" key={index}>{count}</td>)}</tr>)}</tbody></table></div><p className="text-xs">各群で重複除外するため採用日は同一とは限りません。件数は独立な証拠数ではありません。</p><details><summary className="cursor-pointer text-xs">特徴計算の除外（{result.exclusions.length}件）</summary><ul className="mt-2 max-h-40 overflow-auto text-xs">{result.exclusions.map((item) => <li key={item.date}>{item.date}：{item.reason}</li>)}</ul></details></section>
        <section className={box} aria-labelledby="paths-empirical"><h2 id="paths-empirical" className="font-bold">経験的な経路のばらつき</h2><p className="text-xs leading-6">灰色は無条件、青は「{active.label}」。破線の10〜90%点の間が各日の経験分位帯、実線が中央値。日ごとに観測できる標本が変わり、中央値線は実在する1経路ではありません。帯は平均の信頼区間や将来の同時被覆確率ではありません。</p>
          {!active.paths.length && <p role="status" className="rounded bg-amber-50 p-3 text-sm">条件付きの採用事例は0件です。無条件だけを表示します。</p>}
          <label className="block text-sm">重ねる実在の個別経路<select className={inputClass} value={selected?.candidate.id ?? ""} onChange={(e) => setSelectedId(e.target.value)} disabled={!active.paths.length}>{!active.paths.length && <option value="">事例なし</option>}{active.paths.map((path) => <option key={path.candidate.id} value={path.candidate.id}>{path.candidate.decisionDate}：{path.complete ? "完了" : `打切り${path.availableSteps}/${path.requestedSteps}日`}、最大逆行{fmt(path.adversePct)}</option>)}</select></label><DecisionPathsChart baseline={baseline} conditional={active} selectedId={selected?.candidate.id ?? ""} />
          <details><summary className="cursor-pointer text-xs font-semibold">各stepで利用できた標本数（打切り後は補完しない）</summary><div className="mt-3 max-h-64 overflow-auto"><table className="w-full text-left text-xs"><thead><tr><th>判断からの日数</th><th>無条件n</th><th>条件付きn</th><th>10%点</th><th>中央値</th><th>90%点</th></tr></thead><tbody>{active.bands.map((band, index) => <tr key={band.step} className="border-t"><td className="py-2">{band.step}</td><td>{baseline.bands[index]?.n ?? 0}</td><td>{band.n}</td><td>{fmt(band.q10)}</td><td>{fmt(band.q50)}</td><td>{fmt(band.q90)}</td></tr>)}</tbody></table></div></details>
        </section>
        <section className={box}><h2 className="font-bold">完了例だけの終端分布</h2><p className="text-xs leading-6">同一目盛りの経験累積分布。横軸の値以下だった経験割合を縦軸で読みます。無条件は灰色、条件付きは青。打切りを0や最終観測値で補いません。分母は無条件{baseline.counts.complete}件、条件付き{active.counts.complete}件。</p><DecisionPathsDistribution baseline={baseline} conditional={active} lowerPct={result.lowerThresholdPct} /></section>
        <section className={box}><h2 className="font-bold">途中の逆行・回復・終値閾値の先着</h2><p className="text-xs leading-6">最大逆行は判断終値からの最低リターン。回復は判断からの日数と初下落後の待機を区別します。未回復・未到達・打切りを0や成功例に置換せず、日中高安値の先着順は判定しません。</p><div className="grid gap-4 md:grid-cols-2">{[baseline, active].map((group) => <PathOutcomes key={group.id} group={group} />)}</div>
          <details><summary className="cursor-pointer text-xs font-semibold">条件付きの全採用経路・利用可能範囲（{active.paths.length}件）</summary><div className="mt-3 max-h-96 overflow-auto"><table className="w-full text-left text-xs"><thead><tr>{["仮説起点", "判断日", "利用末尾", "観測/予定", "終端", "最大逆行", "回復日/初下落後", "先着"].map((label) => <th className="p-2 whitespace-nowrap" key={label}>{label}</th>)}</tr></thead><tbody>{active.paths.map((path) => <tr key={path.candidate.id} className="border-t"><td className="p-2 whitespace-nowrap">{path.candidate.originDate}</td><td className="p-2 whitespace-nowrap">{path.candidate.decisionDate}</td><td className="p-2 whitespace-nowrap">{path.availableEnd}</td><td className="p-2">{path.availableSteps}/{path.requestedSteps}{path.complete ? " 完了" : " 打切り"}</td><td className="p-2">{fmt(path.finalPct)}</td><td className="p-2">{fmt(path.adversePct)}{!path.complete && " 暫定"}</td><td className="p-2 whitespace-nowrap">{path.recovery.stepFromDecision !== null ? `${path.recovery.stepFromDecision}日 / ${path.recovery.waitAfterDecline}日` : recoveryLabel[path.recovery.status]}</td><td className="p-2 whitespace-nowrap">{passageLabel[path.firstPassage.outcome]}{path.firstPassage.step !== null && ` ${path.firstPassage.step}日`}</td></tr>)}</tbody></table></div></details>
          {selected && <p className="text-xs leading-6">選択経路の基準：判断終値 {selected.priceBasis.close} {selected.priceBasis.currency}、リターン単位%。OHLC形状 {selected.ohlc.allObservedRowsValid ? "整合" : "欠損・不整合あり"}、始値約定能力 {selected.ohlc.openExecution === "unavailable" ? "利用不可（合成・終値のみ）" : "未検証"}。将来の寄り値を現在株数に使えません。</p>}
        </section>
        <section className={box}><h2 className="font-bold">推定の誤差：完了例集合の95%ブロック区間</h2><p className="text-xs leading-6">終端平均と下側以下割合が対象。時系列順の完了例から連続3事例の円環移動ブロックを復元抽出し、末尾を先頭へ折返し、n件で最後のブロックを切ります。seed=20261031、500反復の2.5〜97.5%点。打切り、探索、将来モデルの不確実性は補正しません。</p><div className="grid gap-4 md:grid-cols-2">{[baseline, active].map((group) => <div className="rounded border p-3 text-xs leading-6" key={group.id}><h3 className="font-semibold">{group.label}</h3>{group.interval.reason ? <p>{group.interval.reason}</p> : <><p>終端平均の区間 {interval(group.interval.meanPct)}</p><p>下側以下割合の区間 {interval(group.interval.lossFraction, true)}</p><p>完了{group.interval.completeCount}件、floor(n/3)={group.interval.nonOverlappingBlocks}。下限30件/10ブロックを満たしても十分な独立証拠とは保証しません。</p></>}</div>)}</div></section>
        <section className={box}><h2 className="font-bold">判断年ごとの集中</h2><p className="text-xs leading-6">同じ危機・相場局面への集中に注意してください。3事例ブロックは一定の暦期間ではなく、長期依存は残ります。</p><div className="overflow-x-auto"><table className="w-full text-left text-xs"><thead><tr><th className="p-2">群</th><th>年</th><th>採用</th><th>完了</th><th>打切り</th></tr></thead><tbody>{result.groups.flatMap((group) => group.years.map((year) => <tr key={`${group.id}-${year.year}`} className="border-t"><td className="p-2">{group.label}</td><td>{year.year}</td><td>{year.adopted}</td><td>{year.complete}</td><td>{year.censored}</td></tr>))}</tbody></table></div></section>
        {evidenceFrozen && <DecisionRecordEvidence frozen={evidenceFrozen} stock={data!} section="paths" />}
      <EvidenceSummary evidence={{ method: "descriptive", statement: "時点までの特徴で選んだ過去事例の経験分布です。将来確率の較正・売買効果・前向き成績は未検証です。", modelVersion: PATHS_VERSION, settingsId: `${result.settingsId}&condition=${state.condition}`, sample: { count: active.paths.length, unit: "過去の非重複予定経路", dependence: "特徴窓・相場局面・長期依存は残る" }, comparison: `同銘柄の計算可能候補・判断終値基準・残り${result.remaining}日。無条件にも同じ重複規則。`, limitations: ["終端分布と推定区間は完了例集合のみ。打切りは別途表示し補正していません。", "分位帯は経験ばらつき、ブロック区間は推定誤差、3条件の差は比較条件の感度です。", "取得・調整・修復全体を含むpoint-in-time再現ではありません。"] }} />
      </>}
    </>}
    <DecisionPathsGuide />
  </main></div>;
}

const recoveryLabel = { "not-declined": "期限まで未下落", recovered: "回復済み", unrecovered: "期限まで未回復", censored: "観測打切り" } as const;
const passageLabel = { upper: "上側先着", lower: "下側先着", "not-reached": "期限まで未到達", censored: "観測打切り" } as const;
function PathOutcomes({ group }: { group: PathGroup }) {
  return <div className="rounded border p-3 text-xs leading-6"><h3 className="font-semibold">{group.label}</h3><p>完了例の最大逆行中央値 {fmt(group.adverseComplete.median)}（{group.adverseComplete.n}件）</p><p>打切り例の暫定最大逆行中央値 {fmt(group.adversePartial.median)}（{group.adversePartial.n}件）</p><p>{Object.entries(recoveryLabel).map(([key, label]) => `${label} ${group.recoveryCounts[key as keyof typeof recoveryLabel]}件`).join(" / ")}</p><p>{Object.entries(passageLabel).map(([key, label]) => `${label} ${group.passageCounts[key as keyof typeof passageLabel]}件`).join(" / ")}</p></div>;
}
