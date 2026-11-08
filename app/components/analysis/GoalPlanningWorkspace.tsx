"use client";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { decisionHref, parseDecisionContext } from "../../lib/decision-context";
import { defaultGoalPlanningConfig, exportGoalPlanningConfig, importGoalPlanningConfig, validateGoalPlanningConfig, sequenceRiskExample, GOAL_PLANNING_VERSION, PLANNING_ASSUMPTION_LABELS, type GoalPlanningConfig, type PlanningMoney, type PlanningReport } from "../../lib/goal-planning";
import GoalPlanningChart, { type PlanningChartLine } from "./GoalPlanningChart";
import GoalPlanningGuide from "./GoalPlanningGuide";
import EvidenceSummary from "./EvidenceSummary";
const inputStyle = "mt-1 w-full min-w-0 rounded border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-900";
const buttonStyle = "rounded border border-slate-300 bg-white px-3 py-2 text-sm hover:bg-slate-50 disabled:opacity-50";
const yen = (v: number) => v > 0 && v < 1 ? "1円未満" : `${Math.round(v).toLocaleString("ja-JP")}円`;
const ratio = (n: number, d: number) => `${(100 * n / d).toFixed(1)}% (${n}/${d}経路)`;
function NumberField({ label, value, onChange, percent = false, step = "any" }: { label: string; value: number; onChange: (n: number) => void; percent?: boolean; step?: string }) {
  return <label className="block min-w-0 text-xs text-slate-700">{label}<input className={inputStyle} type="number" step={step} value={Number.isFinite(value) ? (percent ? Number((value * 100).toPrecision(15)) : value) : ""} onChange={(e) => onChange(e.target.value === "" ? NaN : Number(e.target.value) / (percent ? 100 : 1))} /></label>;
}
function MoneyField({ label, value, onChange }: { label: string; value: PlanningMoney; onChange: (m: PlanningMoney) => void }) {
  return <div className="grid min-w-0 grid-cols-2 gap-2"><NumberField label={`${label}（円）`} value={value.amount} onChange={(amount) => onChange({ ...value, amount })} /><label className="block min-w-0 text-xs text-slate-700">{label}の区分<select className={inputStyle} value={value.basis} onChange={(e) => onChange({ ...value, basis: e.target.value as PlanningMoney["basis"] })}><option value="nominal">固定名目</option><option value="real">現在購買力の実質</option></select></label></div>;
}
export default function GoalPlanningWorkspace() {
  const [config, setConfig] = useState(defaultGoalPlanningConfig);
  const [report, setReport] = useState<PlanningReport | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [progress, setProgress] = useState({ completed: 0, total: 0 });
  const [json, setJson] = useState(""), [notice, setNotice] = useState("");
  const [selected, setSelected] = useState("current-base");
  const worker = useRef<Worker | null>(null);
  const [context] = useState(() => parseDecisionContext(new URLSearchParams(window.location.search)));
  const sequence = useMemo(() => sequenceRiskExample(), []);
  useEffect(() => () => { worker.current?.terminate(); }, []);
  const dirty = report !== null && JSON.stringify(config) !== JSON.stringify(report.config);
  const update = <K extends keyof GoalPlanningConfig>(key: K, value: GoalPlanningConfig[K]) => setConfig((old) => ({ ...old, [key]: value }));
  const run = () => {
    worker.current?.terminate(); worker.current = null;
    setReport(null); setError(""); setNotice(""); setBusy(false);
    const errors = validateGoalPlanningConfig(config);
    if (errors.length) { setError(errors.join("\n")); return; }
    setProgress({ completed: 0, total: config.paths * config.assumptions.length * 4 });
    setBusy(true);
    try {
      const task = new Worker(new URL("../../lib/goal-planning.worker.ts", import.meta.url));
      worker.current = task;
      task.onmessage = (event: MessageEvent<{ ok?: boolean; report?: PlanningReport; error?: string; progress?: { completed: number; total: number } }>) => {
        if (worker.current !== task) return;
        if (event.data.progress) { setProgress(event.data.progress); return; }
        setBusy(false);
        if (event.data.ok && event.data.report) { setReport(event.data.report); setSelected("current-base"); }
        else setError(event.data.error ?? "試算結果を読み取れませんでした。");
        task.terminate(); worker.current = null;
      };
      task.onerror = () => { if (worker.current === task) { setError("計算処理を起動できませんでした。再試算してください。"); setBusy(false); task.terminate(); worker.current = null; } };
      task.postMessage(config);
    } catch { setBusy(false); setError("計算処理を起動できませんでした。ブラウザの設定を確認してください。"); }
  };
  const cancel = () => { worker.current?.terminate(); worker.current = null; setBusy(false); setNotice("試算を中止しました。設定は残っています。"); };
  const loadJson = (text: string) => {
    try { const imported = importGoalPlanningConfig(text); cancel(); setConfig(imported); setReport(null); setError(""); setNotice("設定を取り込みました。変更理由を確認して「同じ条件で試算」を押してください。"); }
    catch (e) { setError(e instanceof Error ? e.message : "設定を読み込めません。"); }
  };
  const exportJson = (download: boolean) => {
    try {
      const content = exportGoalPlanningConfig(config); setJson(content); setError(""); setNotice(`現在の入力設定をJSONへ出力しました。モデル版は ${GOAL_PLANNING_VERSION} です。`);
      if (download) { const url = URL.createObjectURL(new Blob([content], { type: "application/json" })); const a = document.createElement("a"); a.href = url; a.download = "goal-planning-v1.json"; a.click(); URL.revokeObjectURL(url); }
    } catch (e) { setError(e instanceof Error ? e.message : "出力できません。"); }
  };
  const chosen = report?.comparisons.find((r) => r.id === selected);
  const scenarioLines = useMemo<PlanningChartLine[]>(() => report ? report.comparisons.filter((r) => r.id.startsWith("current-")).map((r, i) => ({ label: `${PLANNING_ASSUMPTION_LABELS[r.assumption.id]}・確定シナリオ`, color: ["#2563eb", "#e11d48", "#059669"][i], values: r.deterministic.points.map((p) => ({ month: p.month, value: p.real })) })) : [], [report]);
  const bandLines = useMemo<PlanningChartLine[]>(() => chosen ? (["p10", "p50", "p90"] as const).map((q, i) => ({ label: `${q.toUpperCase()} 実質資金`, color: ["#dc2626", "#2563eb", "#059669"][i], values: chosen.distribution.band.map((p) => ({ month: p.month, value: p[q] })) })) : [], [chosen]);
  return <main className="mx-auto max-w-6xl space-y-6 px-4 py-6 text-slate-900 sm:px-6">
    <nav className="flex flex-wrap gap-4 text-sm text-blue-700"><Link href={context.ok ? decisionHref(context.context) : "/decision"}>判断の入口へ戻る</Link><Link href="/">分析一覧</Link><a href="#planning-input">計画を入力する</a></nav>
    <header><p className="text-xs font-medium tracking-wide text-slate-500">長期の資金計画 / JPY / モデル仮定</p><h1 className="mt-1 text-2xl font-semibold">使う日に、資金が足りるか</h1><p className="mt-2 text-sm leading-6 text-slate-600">積立・支出月・株式と現金の配分を、今日の購買力で比較します。口座や実残高は不要です。初期値は説明用の仮定です。</p></header>
    <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm leading-6"><strong>将来確率の実測値ではありません。</strong> 3つの長期前提を別々に計算し、その前提のもとでの生成経路の不足割合を表示します。確定シナリオと生成分布は別物です。税と配分売買費用は0、入力した運用費用だけを控除します。</div>
    <p className="text-xs leading-5 text-slate-500">{context.ok ? `戻り先の条件: ${context.context.ticker} / 判断日${context.context.asOf} / 総検討${context.context.horizon}観測営業日。この画面の0月は今日で、月次期間は下で独立に指定します。銘柄の日足や期待収益を自動取得・転用しません。` : `戻り先URLの条件に誤りがあります: ${context.errors.join(" / ")}。資金計画自体は独立して入力できます。`}</p>
    <section id="planning-input" aria-label="資金計画の入力" className="space-y-5 rounded-xl border border-slate-200 bg-slate-50 p-4">
      <h2 className="text-lg font-semibold">1. 資金と使う時期</h2>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3"><NumberField label="計算期間（月・0〜600）" step="1" value={config.horizonMonths} onChange={(n) => update("horizonMonths", n)} /><MoneyField label="初期資金" value={config.initial} onChange={(m) => update("initial", m)} /><MoneyField label="月初入金" value={config.monthlyContribution} onChange={(m) => update("monthlyContribution", m)} /><NumberField label="株式比率（%・残りは現金）" percent value={config.stockWeight} onChange={(n) => update("stockWeight", n)} /><NumberField label="年間比例費用（%）" percent value={config.annualFee} onChange={(n) => update("annualFee", n)} /><NumberField label="毎月固定費（名目円）" value={config.monthlyFixedFee} onChange={(n) => update("monthlyFixedFee", n)} /></div>
      <p className="text-xs leading-5 text-slate-600">0月=今日。月0支出は即時。月1以降は月初入金→配分リバランス→運用→費用→月末支出。実質入金は月初時点、実質支出は月末時点の物価で名目へ換算します。同月支出は金額比例、費用が先です。</p>
      <div className="space-y-3">{config.goals.map((g, i) => <fieldset key={g.id} className="rounded border border-slate-200 bg-white p-3"><legend className="px-1 text-sm font-medium">支出 {i + 1}</legend><div className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-4"><label className="text-xs">支出{i + 1}の名前<input className={inputStyle} maxLength={80} value={g.label} onChange={(e) => update("goals", config.goals.map((v) => v.id === g.id ? { ...v, label: e.target.value } : v))} /></label><NumberField label={`支出${i + 1}の月`} step="1" value={g.month} onChange={(month) => update("goals", config.goals.map((v) => v.id === g.id ? { ...v, month } : v))} /><MoneyField label={`支出${i + 1}必要額`} value={g} onChange={(m) => update("goals", config.goals.map((v) => v.id === g.id ? { ...v, ...m } : v))} /><button className={buttonStyle} onClick={() => update("goals", config.goals.filter((v) => v.id !== g.id))}>支出{i + 1}を削除</button></div></fieldset>)}</div>
      {config.goals.length === 0 && <p className="text-sm text-slate-600">支出は未設定です。残高と費用のみを計算し、支出不足割合は「対象なし」と表示します。</p>}
      <button className={buttonStyle} disabled={config.goals.length >= 24} onClick={() => { const used = new Set(config.goals.map((g) => g.id)); let i = 1; while (used.has(`goal-${i}`)) i++; update("goals", [...config.goals, { id: `goal-${i}`, label: `支出${i}`, month: Number.isInteger(config.horizonMonths) ? config.horizonMonths : 0, amount: 1000000, basis: "real" }]); }}>支出を追加</button>
      <h2 className="text-lg font-semibold">2. 全期間に置く3つの前提</h2>
      <p className="text-xs leading-5 text-slate-600">各前提に確率重みはありません。「不利」「有利」は編集可能な名前で、上下限の保証ではありません。rは名目の1年間単純期待収益率、σは年率対数リターン拡散係数です。</p>
      <div className="grid gap-4 lg:grid-cols-3">{config.assumptions.map((a) => <fieldset key={a.id} className="space-y-3 rounded border border-slate-200 bg-white p-3"><legend className="px-1 font-medium">{PLANNING_ASSUMPTION_LABELS[a.id]}</legend>{([['stockReturn', '株式の期待収益率'], ['stockVolatility', '株式の年率ボラσ'], ['cashReturn', '現金収益率'], ['inflation', 'インフレ率']] as const).map(([key, label]) => <NumberField key={key} label={`${PLANNING_ASSUMPTION_LABELS[a.id]}・${label}（%）`} percent value={a[key]} onChange={(n) => update("assumptions", config.assumptions.map((v) => v.id === a.id ? { ...v, [key]: n } : v))} />)}</fieldset>)}</div>
      <h2 className="text-lg font-semibold">3. 単独変更する代案と再現条件</h2>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3"><NumberField label="月初入金の増額（元と同じ区分・円）" value={config.alternatives.contributionIncrease} onChange={(n) => update("alternatives", { ...config.alternatives, contributionIncrease: n })} /><NumberField label="全支出の期限移動（月・負は前倒し）" step="1" value={config.alternatives.deadlineShiftMonths} onChange={(n) => update("alternatives", { ...config.alternatives, deadlineShiftMonths: n })} /><NumberField label="代案の株式比率（%）" percent value={config.alternatives.stockWeight} onChange={(n) => update("alternatives", { ...config.alternatives, stockWeight: n })} /><NumberField label="各条件の生成経路数（1〜2000）" step="1" value={config.paths} onChange={(n) => update("paths", n)} /><NumberField label="乱数seed（0〜4294967295整数）" step="1" value={config.seed} onChange={(n) => update("seed", n)} /></div>
      <p className="text-xs text-slate-600">期限変更でも計算期間は固定。範囲外の支出を黙って延長しません。全比較で同じZ（経路・月）を共有します。経路数や期間を増やすと、端末により数十秒〜数分かかります。進捗を表示し、いつでも中止できます。</p>
      <label className="block text-xs">前提を選んだ理由・変更理由<textarea className={inputStyle} maxLength={1000} rows={2} value={config.changeReason} onChange={(e) => update("changeReason", e.target.value)} /></label>
      <div className="flex flex-wrap gap-3"><button className="rounded bg-blue-700 px-4 py-2 text-sm font-medium text-white disabled:opacity-50" onClick={run} disabled={busy}>同じ条件で試算</button>{busy && <button className={buttonStyle} onClick={cancel}>試算を中止</button>}<button className={buttonStyle} onClick={() => { cancel(); setConfig(defaultGoalPlanningConfig()); setReport(null); setError(""); setNotice("入力を初期例に戻しました。"); }}>初期例へ戻す</button></div>
    </section>
    {busy && <p role="status" className="rounded bg-blue-50 p-4 text-sm">月次経路を計算しています… 進捗{progress.total ? Math.floor(100 * progress.completed / progress.total) : 0}%（{progress.completed}/{progress.total}経路）。画面を離れるか中止すると処理を終了します。</p>}
    {error && <p role="alert" className="whitespace-pre-wrap break-words rounded border border-red-200 bg-red-50 p-4 text-sm text-red-800">{error}</p>}
    {notice && <p role="status" className="text-sm text-slate-700">{notice}</p>}
    {!report && !busy && <p className="text-sm text-slate-600">計算前です。入力を確認して試算してください。結果の自動保存はありません。再現には設定JSONを保存してください。</p>}
    {report && <section aria-label="資金計画の試算結果" className="space-y-5">
      <h2 className="text-xl font-semibold">試算結果</h2>
      {dirty && <p role="status" className="rounded bg-amber-50 p-3 text-sm text-amber-900">入力に未適用の変更があります。以下は前回試算の保存条件です。再試算で更新してください。</p>}
      <div className="rounded border border-slate-200 p-4 text-sm leading-6"><strong>この結果の固定条件:</strong> {report.config.horizonMonths}か月、seed {report.config.seed}、各{report.config.paths}経路。株式{report.config.stockWeight * 100}%、月初入金{yen(report.config.monthlyContribution.amount)}（{report.config.monthlyContribution.basis === "real" ? "実質" : "名目"}）、増額{yen(report.config.alternatives.contributionIncrease)}、期限移動{report.config.alternatives.deadlineShiftMonths}月、配分代案{report.config.alternatives.stockWeight * 100}%。<p>理由: {report.config.changeReason}</p><details className="mt-2"><summary className="cursor-pointer text-blue-700">この結果の全入力設定を見る</summary><pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-all rounded bg-slate-50 p-2 text-xs">{JSON.stringify(report.config, null, 2)}</pre></details></div>
      <div className="rounded-xl border border-slate-200 p-4"><h3 className="font-semibold">確定シナリオ: 現在の計画・全支出後の実質残高</h3><p className="my-2 text-xs leading-5 text-slate-600">毎月一定の成長を置く例。ボラによるノイズもσ²/2の減算もありません。生成分布の中央値を表していません。</p><GoalPlanningChart lines={scenarioLines} label="3つの確定シナリオの実質残高推移" /></div>
      <div className="overflow-x-auto rounded border border-slate-200"><table className="w-full min-w-[900px] text-left text-xs"><caption className="p-3 text-left text-sm font-semibold">各代案は1条件だけ変更。金額は現在購買力、全支出後の終端と過去の不足を別表示</caption><thead className="bg-slate-100"><tr>{["計画 / 前提", "確定: 終端残高", "確定: 支出不足累計 / 初回月", "モデル: 終端P10 / P50 / P90", "モデル: いずれか支出不足", "モデル: 支出不足の平均額", "モデル: 費用不足", "モデル: 費用不足平均額"].map((s) => <th className="p-3" key={s}>{s}</th>)}</tr></thead><tbody>{report.comparisons.map((r) => <tr key={r.id} className="border-t border-slate-100"><th className="p-3 font-medium">{r.label}</th><td className="p-3">{yen(r.deterministic.terminalReal)}</td><td className="p-3">{yen(r.deterministic.totalGoalUnpaidReal)} / {r.deterministic.firstGoalShortfallMonth === null ? "なし" : `${r.deterministic.firstGoalShortfallMonth}月`}</td><td className="p-3">{yen(r.distribution.terminal.p10)} / {yen(r.distribution.terminal.p50)} / {yen(r.distribution.terminal.p90)}</td><td className="p-3">{report.config.goals.length ? ratio(r.distribution.anyGoalShortfallCount, r.distribution.count) : "対象なし"}</td><td className="p-3">{yen(r.distribution.meanGoalUnpaidReal)}</td><td className="p-3">{ratio(r.distribution.feeShortfallCount, r.distribution.count)}</td><td className="p-3">{yen(r.distribution.meanFeeUnpaidReal)}</td></tr>)}</tbody></table></div>
      <label className="block text-sm font-medium">支出別・経路分布を詳しく見る<select className={`${inputStyle} max-w-md`} value={selected} onChange={(e) => setSelected(e.target.value)}>{report.comparisons.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}</select></label>
      {chosen && <div className="space-y-4 rounded-xl border border-slate-200 p-4"><h3 className="font-semibold">{chosen.label} / モデル条件付きの分布</h3><p className="text-xs leading-5 text-slate-600">株式r={chosen.assumption.stockReturn * 100}%、σ={chosen.assumption.stockVolatility * 100}%、現金={chosen.assumption.cashReturn * 100}%、インフレ={chosen.assumption.inflation * 100}%。初回支出不足月の中央値: {chosen.distribution.firstGoalShortfallMedianMonth === null ? "該当経路なし" : `${chosen.distribution.firstGoalShortfallMedianMonth}月（不足した${chosen.distribution.anyGoalShortfallCount}経路のみ）`}。各月の百分位線は1本の経路ではありません。</p><GoalPlanningChart lines={bandLines} label={`${chosen.label}のモデル条件付き実質残高の百分位推移`} />
        {chosen.deterministic.goals.length ? <div className="overflow-x-auto"><table className="w-full min-w-[660px] text-left text-xs"><thead><tr>{["支出 / 月", "確定: 必要名目 / 支払名目", "確定: 実質不足", "モデル: 各支出不足", "モデル: 実質不足平均 / P90"].map((s) => <th className="p-2" key={s}>{s}</th>)}</tr></thead><tbody>{chosen.deterministic.goals.map((g) => { const d = chosen.distribution.goals.find((v) => v.id === g.id)!; return <tr key={g.id} className="border-t border-slate-100"><th className="p-2 font-medium">{g.label} / {g.month}月</th><td className="p-2">{yen(g.dueNominal)} / {yen(g.paidNominal)}</td><td className="p-2">{yen(g.unpaidReal)}</td><td className="p-2">{ratio(d.shortfallCount, chosen.distribution.count)}</td><td className="p-2">{yen(d.meanUnpaidReal)} / {yen(d.p90UnpaidReal)}</td></tr>; })}</tbody></table></div> : <p className="text-sm">支出対象なし。支出不足確率は評価しません。</p>}
        <p className="text-xs">確定シナリオの費用不足累計: {yen(chosen.deterministic.totalFeeUnpaidReal)}、初回費用不足月: {chosen.deterministic.firstFeeShortfallMonth === null ? "なし" : `${chosen.deterministic.firstFeeShortfallMonth}月`}。</p><details><summary className="cursor-pointer text-sm text-blue-700">確定シナリオの不足履歴を見る</summary><ul className="mt-2 space-y-1 text-xs">{chosen.deterministic.points.filter((p) => p.goalUnpaidReal > 0 || p.feeUnpaidReal > 0).map((p) => <li key={p.month}>{p.month}月: 支出不足{yen(p.goalUnpaidReal)}、費用不足{yen(p.feeUnpaidReal)}</li>)}{chosen.deterministic.firstGoalShortfallMonth === null && chosen.deterministic.firstFeeShortfallMonth === null && <li>不足は発生しませんでした。</li>}</ul></details>
      </div>}
      <EvidenceSummary evidence={{ method: "model-assumption", statement: "利用者の仮定による税引前の資金推移と条件付き生成分布です。", modelVersion: GOAL_PLANNING_VERSION, settingsId: `seed:${report.config.seed} / H:${report.config.horizonMonths}月（全設定は上記JSON）`, sample: { count: report.config.paths, unit: "生成経路 / 条件", dependence: "比較間で同じ乱数を共有。実市場の独立標本ではない" }, comparison: "現在の計画、積立増額、期限変更、配分変更。同じ固定期間・同じショック", performance: { status: "unmeasured", description: "将来の実成績・モデル較正は未計測" }, limitations: ["3前提に確率重みなし。実世界の不足確率は未推定。", "月次独立の対数正規モデル。裾・危機・インフレ変動・期待収益の推定誤差を網羅しない。", "過去の不足は終端残高で相殺しない。税0・配分取引費用0。"] }} />
    </section>}
    <section className="space-y-3 rounded-xl border border-slate-200 p-4"><h2 className="text-lg font-semibold">順序リスクを比べる</h2><p className="text-sm leading-6">初期100万円、株式100%、毎月末5万円支出、入金・費用・インフレ0。次の同じ12個の収益率を正順と逆順で使います。買い持ちの複利倍率は同じでも、支出後の残高は変わります。</p><p className="break-words text-xs">正順: {sequence.returns.map((r) => `${Math.round(r * 100)}%`).join(" → ")}</p><div className="grid gap-3 sm:grid-cols-2"><p className="rounded bg-blue-50 p-3 text-sm">正順・終端: {yen(sequence.forward.terminalReal)} / 支出不足 {yen(sequence.forward.totalGoalUnpaidReal)}</p><p className="rounded bg-rose-50 p-3 text-sm">逆順・終端: {yen(sequence.reverse.terminalReal)} / 支出不足 {yen(sequence.reverse.totalGoalUnpaidReal)}</p></div></section>
    <section className="space-y-3 rounded-xl border border-slate-200 p-4"><h2 className="text-lg font-semibold">設定JSONで保存・再現</h2><p className="text-xs leading-5 text-slate-600">入力設定と変更理由を保存します。試算結果や個人の口座情報は含みません。同じモデル版・seed・固定期間・全設定で再現できます。自動送信・端末への自動保存はありません。</p><div className="flex flex-wrap gap-3"><button className={buttonStyle} onClick={() => exportJson(false)}>入力をJSONへ出力</button><button className={buttonStyle} onClick={() => exportJson(true)}>設定JSONを保存</button><label className={`${buttonStyle} cursor-pointer`}>JSONファイルを開く<input type="file" accept=".json,application/json" className="sr-only" aria-label="設定JSONファイル" onChange={async (e) => { const file = e.target.files?.[0]; if (!file) return; if (file.size > 100000) { setError("設定JSONは100KB以内にしてください。"); return; } try { const text = await file.text(); setJson(text); loadJson(text); } catch { setError("ファイルを読み込めません。"); } e.target.value = ""; }} /></label></div><label className="block text-xs">設定JSON<textarea aria-label="設定JSON" className={`${inputStyle} font-mono`} rows={7} value={json} onChange={(e) => setJson(e.target.value)} /></label><button className={buttonStyle} onClick={() => loadJson(json)}>JSONを取り込む</button></section>
    <GoalPlanningGuide />
  </main>;
}
