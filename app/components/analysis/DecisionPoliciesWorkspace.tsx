"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import Link from "next/link";
import { displayedPaths, displayedPopulation, storeDecisionDraft } from "../../lib/decision-record-capture";
import { freezeDecision } from "../../lib/decision-records";
import { DEFAULT_COMPARISON_LOSS, decisionViewHref, populationViewParams, withComparisonLoss } from "../../lib/decision-navigation";
import { buildDecisionSnapshot, DECISION_MARKETS, defaultDecisionContext, HISTORICAL_BARS, parseDecisionContext, serializeDecisionContext } from "../../lib/decision-context";
import { buildDecisionPaths, PATH_CONDITIONS, type PathCondition } from "../../lib/decision-paths";
import { buildDecisionPolicies, DEFAULT_POLICY_SETTINGS, POLICY_LABELS, POLICIES_VERSION, REENTRY_RULES, validatePolicySettings, type PolicySettings } from "../../lib/decision-policies";
import type { StockData } from "../../lib/types";
import DataQualityNotice from "./DataQualityNotice";
import EvidenceSummary from "./EvidenceSummary";
import DecisionRecordEvidence from "./DecisionRecordEvidence";
import DecisionPoliciesChart from "./DecisionPoliciesChart";
import DecisionPoliciesGuide from "./DecisionPoliciesGuide";

const input = "mt-1 min-w-0 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm";
const box = "space-y-3 rounded-xl border border-slate-200 bg-white p-4";
const fmt = (value: number | null, suffix = "%") => value === null ? "算出不可" : `${Number(value.toFixed(2)).toFixed(2)}${suffix}`;
function readState() {
  const params = new URLSearchParams(window.location.search), defaultLower = !params.has("lossThreshold");
  const decision = parseDecisionContext(params), condition = params.get("condition") ?? "joint", upper = params.get("upperPct") ?? "5";
  const settings: PolicySettings = { initialCapital: Number(params.get("capital") ?? DEFAULT_POLICY_SETTINGS.initialCapital), costBps: Number(params.get("costBps") ?? DEFAULT_POLICY_SETTINGS.costBps), reentryRule: (params.get("rule") ?? DEFAULT_POLICY_SETTINGS.reentryRule) as PolicySettings["reentryRule"], reentryThresholdPct: Number(params.get("triggerPct") ?? DEFAULT_POLICY_SETTINGS.reentryThresholdPct), signalDeadline: Number(params.get("deadline") ?? DEFAULT_POLICY_SETTINGS.signalDeadline), reentryFraction: Number(params.get("allocationPct") ?? 100) / 100 };
  const errors = decision.ok ? [] : [...decision.errors];
  for (const key of ["condition", "upperPct", "capital", "costBps", "rule", "triggerPct", "deadline", "allocationPct"]) {
    if (params.getAll(key).length > 1) errors.push(`${key}が重複しています。`);
    if (params.has(key) && !params.get(key)?.trim()) errors.push(`${key}が空です。`);
  }
  if (!Object.hasOwn(PATH_CONDITIONS, condition)) errors.push("類似条件が不正です。");
  if (!upper.trim() || !Number.isFinite(Number(upper)) || Number(upper) <= 0 || Number(upper) > 1000) errors.push("上側閾値は0より大きく1000以下の%です。");
  errors.push(...validatePolicySettings(settings));
  const context = decision.ok ? decision.context : null;
  return { context, condition: condition as PathCondition, upperPct: Number(upper), settings, errors, defaultLower,
    values: { ...Object.fromEntries(serializeDecisionContext(context ?? defaultDecisionContext())), capital: String(settings.initialCapital), costBps: String(settings.costBps), rule: settings.reentryRule, triggerPct: String(settings.reentryThresholdPct), deadline: String(settings.signalDeadline), allocationPct: String(settings.reentryFraction * 100), ...Object.fromEntries(params), condition, upperPct: upper, lowerPct: String((context?.lossThreshold ?? DEFAULT_COMPARISON_LOSS) * 100) } };
}
export default function DecisionPoliciesWorkspace() {
  const [state, setState] = useState(readState), [values, setValues] = useState<Record<string, string>>(state.values);
  const [retry, setRetry] = useState(0), [selectedId, setSelectedId] = useState("");
  const [target, setTarget] = useState<{ key: string; data?: StockData; error?: string } | null>(null);
  const context = state.errors.length ? null : state.context, ticker = context?.ticker, key = `${ticker}|${retry}`;
  useEffect(() => { const restore = () => { const next = readState(); setState(next); setValues(next.values); }; window.addEventListener("popstate", restore); return () => window.removeEventListener("popstate", restore); }, []);
  useEffect(() => {
    if (!ticker) return;
    const controller = new AbortController();
    fetch(`/api/stock?ticker=${encodeURIComponent(ticker)}&range=10y`, { signal: controller.signal }).then(async (response) => { const data = await response.json(); if (!response.ok) throw new Error(data.error || "価格取得失敗"); if (!Array.isArray(data.prices)) throw new Error("価格形式が不正です。"); if (!controller.signal.aborted) setTarget({ key, data }); }).catch((error: unknown) => { if (!controller.signal.aborted) setTarget({ key, error: error instanceof Error ? error.message : "通信エラー" }); });
    return () => controller.abort();
  }, [ticker, key]);
  const data = target?.key === key ? target.data : undefined, error = target?.key === key ? target.error : undefined;
  const snapshot = useMemo(() => data && context ? buildDecisionSnapshot(data, context) : null, [data, context]);
  const result = useMemo(() => snapshot?.ok && context ? buildDecisionPolicies(snapshot, withComparisonLoss(context), state.settings, state.condition, state.upperPct) : null, [snapshot, context, state.settings, state.condition, state.upperPct]);
  const evidenceFrozen = useMemo(() => snapshot?.ok && context && result ? freezeDecision(snapshot, context, state.values, displayedPaths(context, snapshot, buildDecisionPaths(snapshot, withComparisonLoss(context), state.upperPct), state.condition), result, displayedPopulation()) : null, [snapshot, context, result, state.values, state.upperPct, state.condition]);
  const selected = result?.cases.find((item) => item.id === selectedId) ?? result?.cases[0];
  const set = (name: string, value: string) => setValues((old) => ({ ...old, [name]: value }));
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); const params = populationViewParams(state.values);
    for (const [name, value] of new FormData(event.currentTarget)) if (String(value) && name !== "lowerPct") params.set(name, String(value));
    params.set("lossThreshold", String(Number(values.lowerPct) / 100)); if (values.benchmark) params.set("benchmark", values.benchmark);
    window.history.pushState(null, "", `/decision/compare?${params}`); const next = readState(); setState(next); setValues(next.values);
  };
  const recordDecision = () => {
    if (!context || !snapshot?.ok || !result) return;
    const paths = buildDecisionPaths(snapshot, withComparisonLoss(context), state.upperPct);
    const frozen = freezeDecision(snapshot, context, state.values, displayedPaths(context, snapshot, paths, state.condition), result, displayedPopulation());
    const draftId = crypto.randomUUID();
    if (!storeDecisionDraft({ draftId, frozen, compareUrl: window.location.pathname + window.location.search })) { window.alert("表示スナップショットを端末に保存できません。空き容量・ブラウザの保存設定を確認してください。"); return; }
    const params = new URLSearchParams(window.location.search); params.set("draftId", draftId);
    window.location.assign(`/decision/theses?${params}`);
  };
  const back = context ? `${decisionViewHref(context, state.values, "/decision/paths")}&condition=${state.condition}&upperPct=${state.upperPct}` : "/decision/paths";
  return <div className="min-h-screen bg-slate-50 text-slate-900"><main className="mx-auto max-w-6xl space-y-5 px-4 py-6">
    <nav className="flex flex-wrap gap-4 text-sm text-blue-700 underline"><Link href={back}>類似局面の経路へ戻る</Link><Link href={context ? decisionViewHref(context, state.values) : "/decision"}>判断の入口へ</Link></nav>
    <header><p className="text-sm text-blue-700">口座登録不要・同じ過去経路上の仮想資本</p><h1 className="mt-2 text-2xl font-bold">今日からの保有・縮小・待機を比較</h1><p className="mt-3 text-sm leading-7 text-slate-600">同じ起点・残り期間・資本で、利益と下振れ、逆行・回復、売買費用を比べます。現在100%保有しているという仮定を置き、縮小による露出の減少を予測力とは呼びません。</p></header>
    <form onSubmit={submit} className={box}><input name="v" type="hidden" value="1" /><div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      <label className="text-sm">銘柄コード<input name="ticker" className={input} value={values.ticker ?? ""} onChange={(e) => set("ticker", e.target.value)} required /></label>
      <label className="text-sm">日付を解釈する市場<select name="market" className={input} value={values.market} onChange={(e) => set("market", e.target.value)}>{Object.entries(DECISION_MARKETS).map(([id, value]) => <option key={id} value={id}>{value.label}</option>)}</select></label>
      <label className="text-sm">判断日<input name="asOf" type="date" className={input} value={values.asOf ?? ""} onChange={(e) => set("asOf", e.target.value)} required /></label>
      <label className="text-sm">過去の比較範囲<select name="historicalRange" className={input} value={values.historicalRange} onChange={(e) => set("historicalRange", e.target.value)}>{Object.entries(HISTORICAL_BARS).map(([id, bars]) => <option key={id} value={id}>{id}相当・最大{bars}本</option>)}</select></label>
      <label className="text-sm">総検討期間H（観測営業日）<input name="horizon" type="number" min="1" max="2520" className={input} value={values.horizon ?? "10"} onChange={(e) => set("horizon", e.target.value)} required /></label>
      <label className="text-sm">仮説起点日<input name="thesisStart" type="date" className={input} value={values.thesisStart ?? ""} onChange={(e) => set("thesisStart", e.target.value)} /></label>
      <label className="text-sm">S03の選択群<select name="condition" className={input} value={values.condition} onChange={(e) => set("condition", e.target.value)}>{Object.entries(PATH_CONDITIONS).map(([id, value]) => <option key={id} value={id}>{value.label}</option>)}</select></label>
      <label className="text-sm">終端損失の閾値（%・負）<input name="lowerPct" type="number" min="-100" max="0" step="any" className={input} value={values.lowerPct} onChange={(e) => set("lowerPct", e.target.value)} required /></label>
      <label className="text-sm">S03の上側閾値（%・正）<input name="upperPct" type="number" min="0" max="1000" step="any" className={input} value={values.upperPct} onChange={(e) => set("upperPct", e.target.value)} required /></label>
      <label className="text-sm">仮想資本（銘柄の表示通貨単位）<input name="capital" type="number" min="0.000001" max="1000000000000" step="any" className={input} value={values.capital} onChange={(e) => set("capital", e.target.value)} required /></label>
      <label className="text-sm">片道費用（bps・1bps=0.01%）<input name="costBps" type="number" min="0" max="1000" step="any" className={input} value={values.costBps} onChange={(e) => set("costBps", e.target.value)} required /></label>
      <label className="text-sm">固定する再参入条件<select name="rule" className={input} value={values.rule} onChange={(e) => set("rule", e.target.value)}>{Object.entries(REENTRY_RULES).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
      <label className="text-sm">再参入の終値閾値（%・下落は負）<input name="triggerPct" type="number" min="-100" max="1000" step="any" className={input} value={values.triggerPct} onChange={(e) => set("triggerPct", e.target.value)} required /><span className="text-xs text-slate-500">前日終値条件では閾値を使いません。</span></label>
      <label className="text-sm">信号受付期限（判断からの観測日）<input name="deadline" type="number" min="1" max="2520" className={input} value={values.deadline} onChange={(e) => set("deadline", e.target.value)} required /></label>
      <label className="text-sm">再参入時に使う現金（%）<input name="allocationPct" type="number" min="0.000001" max="100" step="any" className={input} value={values.allocationPct} onChange={(e) => set("allocationPct", e.target.value)} required /></label>
    </div><button type="submit" className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white">条件を適用して4方針を比較</button><p className="text-xs leading-6">下側未指定時は−5%を比較仮定にします（URLのlossThresholdは比率−0.05）。S03上側閾値は往復時の意味を保存し、再参入閾値とは別です。税・現金金利0、追加配当なし。再参入は受付翌日以降、最終執行は残り期間内です。</p></form>
    {!!state.errors.length && <p role="alert" className="rounded bg-amber-50 p-4 text-sm">{state.errors.join(" ")}</p>}
    {ticker && !data && !error && <p role="status">対象銘柄の日足を取得しています…</p>}
    {error && <div role="alert" className="rounded bg-amber-50 p-4 text-sm">日足の取得に失敗しました：{error}<button className="ml-3 underline" onClick={() => setRetry((n) => n + 1)}>再取得する</button></div>}
    {data && <DataQualityNotice report={data.dataQuality} />}
    {snapshot && !snapshot.ok && <p role="alert" className="rounded bg-amber-50 p-4 text-sm">{snapshot.error}</p>}
    {snapshot?.ok && context && result && <>
      <section className={box}><h2 className="font-bold">{data?.name}（{context.ticker}）の比較基準</h2><p className="text-sm">判断日 {context.asOf} / 基準日 {result.basis.date} / 終値 {result.basis.close} {result.currency}。総期間H={result.horizon} / 経過k={result.elapsed ?? "不明"} / 残りR={result.remaining ?? "不明"}観測日。</p><p className="text-sm">仮想資本 {result.basis.capital.toLocaleString()} {result.currency}、判断終値で100%保有。初期合成数量 {fmt(result.basis.initialShares, "単位")}、現金0。為替換算なし、過去の購入費用なし。</p><p className="text-xs leading-6">
        {result.remaining === null ? "仮説起点を確認できないため、再参入の受付期間は不明です。"
          : result.remaining === 0 ? "検討期限に達したため、新しい注文や再参入の受付はありません。"
          : <>「{PATH_CONDITIONS[state.condition].label}」の同じ完了例を比べます。{result.remaining === 1
            ? "残り1日のため再参入の信号は受け付けません。"
            : `信号受付は1〜${result.effectiveSignalDeadline}日目、受付済み注文の執行は残り${result.remaining}日目の寄りまでです。`}
            全方針を残り{result.remaining}日目の終値で清算する仮定です。</>}
      </p><p className="text-xs leading-6">時点内有効終値 {snapshot.basis.eligiblePrices.length}本 / 無効終値除外 {snapshot.basis.excludedInvalidClose}行。取得全体 {snapshot.coverage.receivedStart}〜{snapshot.coverage.receivedEnd}・{snapshot.coverage.receivedCount}本。希望最大{snapshot.coverage.requestedBars}本相当、APIは現在から最長10年。</p>{state.defaultLower && <p className="text-xs text-amber-800">下側閾値未指定につき−5%を明示した比較仮定として使用中です。</p>}<details><summary className="cursor-pointer text-xs font-semibold">日付・価格と品質の制約</summary><ul className="mt-2 list-disc space-y-2 pl-5 text-xs leading-6">{snapshot.basis.notices.map((notice) => <li key={notice}>{notice}</li>)}<li>品質報告は取得全体。修復済み入力の切り出し後段であり、既存修復を含む全工程のpoint-in-time保証はありません。</li><li>APIが返す履歴基準の合成単位を使用し、配当・分割調整状態を個別に保証せず、配当・分割を追加加算しません。実株数や寄り・引けの実際の約定能力は未保証です。</li></ul></details></section>
      <section className={box}><h2 className="font-bold">同じ分母で比較できる範囲</h2><p className="text-sm">S03採用 {result.counts.adopted}件 → 完了 {result.counts.complete}件 / 打切り {result.counts.censored}件 → 共通執行計算可能 {result.counts.executable}件 / 共通除外 {result.counts.commonExcluded}件。</p><p className="text-xs leading-6">取得元で始値・高値・安値が欠けた足や出来高0の足では、寄り注文を次の有効な足へ順延します。終端引けの高安/終値不整合・出来高0や始値能力unavailableは事例全体を共通除外。終端に始値は不要で、寄り注文が未執行でも残株は同じ引けで清算します。全方針の計算対象は同一です。順延・待機中は保有/現金残高を維持し、執行したことにしません。OHLC形状と出来高はモデル上の点検で、真の約定は未検証です。</p><details><summary className="cursor-pointer text-xs">共通除外の理由（{result.excluded.length}件）</summary><ul className="mt-2 max-h-48 overflow-auto text-xs leading-6">{result.excluded.map((item) => <li key={item.id}>{item.id}：{item.reason}</li>)}</ul></details></section>
      {result.status !== "ready" && <p role={result.status === "numerical-error" ? "alert" : "status"} className="rounded bg-amber-50 p-4 text-sm">{result.reason}</p>}
      {!!result.summaries.length && result.status !== "numerical-error" && <section className={box}><h2 className="font-bold">終端資金の損益と、途中の下振れ</h2><p className="text-xs leading-6">共通n={result.counts.executable}。終端は清算費用後、途中は終値資産。閾値{result.lowerThresholdPct}%以下の割合と、途中の最大逆行は別です。10%点は下位の経験分位で、将来の保証や平均の信頼区間ではありません。</p><div className="overflow-x-auto"><table className="w-full text-left text-xs"><thead><tr>{["方針", "n", "終端平均", "中央値", "10%点", "終端閾値以下", "保有との差平均/10%点", "最大逆行平均/最悪", "費用平均", "回転/売買回数平均"].map((label) => <th key={label} className="p-2 whitespace-nowrap">{label}</th>)}</tr></thead><tbody>{result.summaries.map((s) => <tr key={s.id} className="border-t"><th className="p-2 whitespace-nowrap">{POLICY_LABELS[s.id]}</th><td className="p-2">{s.n}</td><td className="p-2">{fmt(s.meanPct)}</td><td className="p-2">{fmt(s.medianPct)}</td><td className="p-2">{fmt(s.q10Pct)}</td><td className="p-2">{fmt(s.lossFraction === null ? null : s.lossFraction * 100)}</td><td className="p-2 whitespace-nowrap">{fmt(s.meanDifferencePct, "pt")} / {fmt(s.q10DifferencePct, "pt")}</td><td className="p-2 whitespace-nowrap">{fmt(s.meanAdversePct)} / {fmt(s.worstAdversePct)}</td><td className="p-2 whitespace-nowrap">{fmt(s.meanFees, ` ${result.currency}`)}</td><td className="p-2 whitespace-nowrap">{fmt(s.meanTurnover, "倍")} / {fmt(s.meanTrades, "回")}</td></tr>)}</tbody></table></div>{result.summaries[0]?.lossPrecisionReason && <p role="status" className="text-xs text-amber-800">{result.summaries[0].lossPrecisionReason}</p>}<p className="text-xs">回転は片道売買代金合計÷初期資本、費用は片道{state.settings.costBps}bps×各売買代金。保有の過去購入費用は含まず、期限末清算には費用を課します。</p><div className="grid gap-3 sm:grid-cols-2">{result.summaries.map((s) => <div key={s.id} className="rounded border p-3 text-xs leading-6"><h3 className="font-semibold">{POLICY_LABELS[s.id]}の回復</h3><p>未下落{s.recoveryCounts["not-declined"]} / 回復{s.recoveryCounts.recovered} / 期限まで未回復{s.recoveryCounts.unrecovered}件。</p><p>回復例だけの平均：判断から{fmt(s.meanRecoveryStep, "日")} / 初下落後{fmt(s.meanWaitAfterDecline, "日")}。未執行注文{s.unfilledOrders}件。</p></div>)}</div></section>}
      {selected && result.status === "ready" && <section className={box}><h2 className="font-bold">同じ個別経路で4方針を点検</h2><label className="block text-sm">事例の判断日<select className={input} value={selected.id} onChange={(e) => setSelectedId(e.target.value)}>{result.cases.map((item) => <option key={item.id} value={item.id}>{item.decisionDate} → {item.terminalDate}</option>)}</select></label><p className="text-xs">事例の判断終値 {selected.decisionClose} {selected.currency}、初期合成数量 {fmt(selected.initialShares, "単位")}。判断後の値動きが同じでも売買時点・費用・露出が違います。</p><DecisionPoliciesChart item={selected} /><div className="overflow-x-auto"><table className="w-full text-left text-xs"><thead><tr>{["方針", "終端資金", "損益", "保有との差", "費用", "売買代金", "再参入"].map((label) => <th key={label} className="p-2 whitespace-nowrap">{label}</th>)}</tr></thead><tbody>{selected.runs.map((run) => <tr key={run.id} className="border-t"><th className="p-2 whitespace-nowrap">{POLICY_LABELS[run.id]}</th><td className="p-2 whitespace-nowrap">{fmt(run.finalCapital, ` ${selected.currency}`)}</td><td className="p-2">{fmt(run.returnPct)}</td><td className="p-2">{fmt(run.differenceFromHoldPct, "pt")}</td><td className="p-2">{fmt(run.fees, "")}</td><td className="p-2">{fmt(run.tradedNotional, "")}</td><td className="p-2 whitespace-nowrap">{reentryLabel[run.reentryStatus]}</td></tr>)}</tbody></table></div>
        {selected.runs.map((run) => <details key={run.id}><summary className="cursor-pointer text-sm font-semibold">{POLICY_LABELS[run.id]}の注文・資金台帳</summary><div className="mt-3 space-y-3"><div className="overflow-x-auto"><table className="w-full text-left text-xs"><thead><tr>{["注文", "信号/予定step", "執行日/step", "価格", "数量", "代金", "費用", "順延/状態"].map((label) => <th key={label} className="p-2 whitespace-nowrap">{label}</th>)}</tr></thead><tbody>{run.orders.map((o, index) => <tr key={index} className="border-t"><td className="p-2 whitespace-nowrap">{orderLabel[o.kind]}</td><td className="p-2">{o.signalStep}/{o.scheduledStep}</td><td className="p-2 whitespace-nowrap">{o.date ?? "未執行"}/{o.executedStep ?? "—"}</td><td className="p-2">{fmt(o.price, "")}</td><td className="p-2">{fmt(o.shares, "")}</td><td className="p-2">{fmt(o.notional, "")}</td><td className="p-2">{fmt(o.fee, "")}</td><td className="p-2 min-w-40">{o.deferredSteps.length ? `順延step ${o.deferredSteps.join(",")}。` : ""}{o.reason ?? "仮想執行"}</td></tr>)}</tbody></table></div><div className="max-h-60 overflow-auto"><table className="w-full text-left text-xs"><thead><tr>{["step/日付", "現金", "残数量", "終値資産", "売買前の寄り資産"].map((label) => <th key={label} className="p-2 whitespace-nowrap">{label}</th>)}</tr></thead><tbody>{run.points.map((p) => <tr key={p.step} className="border-t"><td className="p-2 whitespace-nowrap">{p.step}/{p.date}{p.valuation === "liquidated" && " 清算後"}</td><td className="p-2">{fmt(p.cash, "")}</td><td className="p-2">{fmt(p.shares, "")}</td><td className="p-2">{fmt(p.equity, "")}</td><td className="p-2">{fmt(p.openingEquityBeforeActions, "")}</td></tr>)}</tbody></table></div></div></details>)}
      </section>}
      <details className={box}><summary className="cursor-pointer text-sm font-semibold">設定・母集団・入力の識別（後続記録用）</summary><p className="text-xs leading-6">版 {result.modelVersion} / {result.pathsVersion}。母集団ID {result.populationId}、入力ID {result.inputId}。入力IDは時点内の価格・OHLC・出来高・通貨・版を含む内容ラベルで、真正性や当時配信値の保証ではありません。結果はcontext/設定/群/基準/個別価格・取引・集計を保持します。ここから判断の記録画面へ進むと、この結果を凍結できます。</p><p className="break-all text-xs leading-6">{result.settingsId}</p></details>
      <section className={box}><h2 className="font-bold">この比較を判断として残す</h2><p className="text-sm leading-7">選んだ方針・見送り、理由、棄却条件を入力し、この場で表示した設定と数値を凍結します。元の損失閾値と比較仮定は別に保存します。</p><button type="button" className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white" onClick={recordDecision}>同じ設定・表示値で判断を記録する</button></section>
      {evidenceFrozen && <DecisionRecordEvidence frozen={evidenceFrozen} stock={data!} section="compare" />}
      <EvidenceSummary evidence={{ method: "model-assumption", statement: "同じ過去経路に事前指定の方針を当てる反実仮想モデルです。実現損益・現実の執行実績・因果効果ではありません。", modelVersion: POLICIES_VERSION, settingsId: result.settingsId, sample: { count: result.counts.executable, unit: "共通執行計算可能な過去経路", dependence: "S03の予定非重複後も特徴窓・危機集中・長期依存が残る" }, comparison: `同銘柄・選択群${state.condition}・残り${result.remaining ?? "不明"}日・同資本。保有継続との差。`, performance: { status: "unmeasured", description: "将来の投資効果・時系列分離/前向き成績は未計測" }, limitations: ["共通の完了・終端執行可能集合に限る経験統計。除外・打切りの偏りは未補正。", "日中の順序・実際の流動性・寄り引けの執行を保証しない。税・現金金利0。", "縮小による露出の低下は予測力の改善ではない。取得・調整・修復全体の時点再現は未保証。"] }} />
    </>}
    <DecisionPoliciesGuide />
  </main></div>;
}
const reentryLabel = { "not-applicable": "対象外", "no-signal": "期限内信号なし", unfilled: "信号あり未執行", filled: "再参入済み", "reduction-unfilled": "初期売却が未執行" } as const;
const orderLabel = { reduction: "初期縮小", reentry: "再参入", terminal: "予定終端清算" } as const;
