"use client";

import { useMemo, useState, type ChangeEvent } from "react";
import Link from "next/link";
import {
  demoValuationSettings, parseValuationSettings, projectValuation, SCENARIO_KEYS, serializeValuationSettings,
  solveRequiredGrowth, solveRequiredPER, valuationFields, valuationSensitivity, VALUATION_MODEL_VERSION,
  VALUATION_JSON_MAX_BYTES, type ReverseSolution, type ScenarioKey, type ValuationResult, type ValuationSettings,
} from "../../lib/reverse-valuation";
import { overrideValuationField, type ValuationField, type ValuationProvenance, type ValuationUnit } from "../../lib/valuation-provenance";
import { decisionHref, parseDecisionContext } from "../../lib/decision-context";
import EvidenceSummary from "./EvidenceSummary";
import ReverseValuationGuide from "./ReverseValuationGuide";
import FundamentalImport from "./FundamentalImport";

const inputClass = "mt-1 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900";
const buttonClass = "rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-blue-500";
const names: Record<ScenarioKey, string> = { bear: "弱気", base: "基本", bull: "強気" };
const unitLabels: Record<ValuationUnit, string> = { "currency/share": "通貨/株", "million-currency": "百万通貨", "million-shares": "百万株", ratio: "比率", years: "年", multiple: "倍" };
const origins = { manual: "手入力の仮定", observed: "観測値（外部JSON由来・未監査）", derived: "計算値" };
const pct = (v: number) => `${(v * 100).toLocaleString("ja-JP", { maximumFractionDigits: 2 })}%`;
const num = (v: number) => v.toLocaleString("ja-JP", { maximumFractionDigits: 4 });
const manualChange = (field: ValuationField, value: number) => overrideValuationField(field, value, new Date().toISOString(), "利用者が画面で値を変更");

function NumericInput({ label, field, onChange, percent = false, hint }: { label: string; field: ValuationField; onChange: (v: ValuationField) => void; percent?: boolean; hint?: string }) {
  return <label className="block min-w-0 text-sm font-medium text-slate-700">{label}
    <input aria-label={label} type="number" step="any" value={Number.isFinite(field.value) ? (percent ? Number((field.value * 100).toPrecision(12)) : field.value) : ""} className={inputClass}
      onChange={(e) => onChange(manualChange(field, e.target.value === "" ? NaN : Number(e.target.value) / (percent ? 100 : 1)))} />
    <span className="mt-1 block text-xs font-normal text-slate-500">{hint ?? `${origins[field.provenance.origin]}・${unitLabels[field.provenance.unit]}`}</span>
  </label>;
}
function MetadataEditor({ title, field, onChange, price = false }: { title: string; field: ValuationField; onChange: (v: ValuationField) => void; price?: boolean }) {
  const p = field.provenance;
  const set = (key: keyof ValuationProvenance, value: unknown) => {
    const changed = manualChange(field, field.value);
    onChange({ ...changed, provenance: { ...changed.provenance, [key]: value } });
  };
  const text = (label: string, key: "currency" | "accountingStandard" | "splitBasis" | "shareClass") => <label className="block text-xs">{title} {label}<input aria-label={`${title} ${label}`} className={inputClass} value={p[key] ?? ""} onChange={(e) => set(key, e.target.value.trim() || null)} /></label>;
  return <fieldset className="min-w-0 rounded-lg border border-slate-200 p-3">
    <legend className="px-1 text-sm font-semibold">{title}の基準</legend>
    <p className="mb-3 text-xs text-slate-600">{origins[p.origin]}・単位 {unitLabels[p.unit]}{field.overriddenObservation ? "・元の観測値と公開日時を保持した上書き" : ""}</p>
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      <label className="block text-xs">{title} 基準日<input aria-label={`${title} 基準日`} type="date" className={inputClass} value={p.referenceDate} onChange={(e) => set("referenceDate", e.target.value)} /></label>
      {text("通貨", "currency")}{text("株式種類", "shareClass")}{text("分割基準", "splitBasis")}
      {price ? <label className="block text-xs">価格の調整基準<select aria-label="価格の調整基準" className={inputClass} value={p.priceBasis ?? "unknown"} onChange={(e) => set("priceBasis", e.target.value)}><option value="unadjusted">配当調整なし（未調整価格）</option><option value="split-adjusted">分割のみ調整済み</option><option value="total-return-adjusted">配当込み調整済み（適用不可）</option><option value="unknown">不明（適用不可）</option></select></label> : <>
        <label className="block text-xs">{title} 連結・単体<select aria-label={`${title} 連結・単体`} className={inputClass} value={p.reportingScope ?? ""} onChange={(e) => set("reportingScope", e.target.value || null)}><option value="">不明</option><option value="consolidated">連結</option><option value="standalone">単体</option></select></label>
        {text("会計基準", "accountingStandard")}
        <label className="block text-xs">{title} 年次会計期間の開始<input aria-label={`${title} 年次会計期間の開始`} type="date" className={inputClass} value={p.accountingPeriod?.start ?? ""} onChange={(e) => set("accountingPeriod", { kind: "annual", start: e.target.value, end: p.accountingPeriod?.end ?? "" })} /></label>
        <label className="block text-xs">{title} 年次会計期間の終了<input aria-label={`${title} 年次会計期間の終了`} type="date" className={inputClass} value={p.accountingPeriod?.end ?? ""} onChange={(e) => set("accountingPeriod", { kind: "annual", start: p.accountingPeriod?.start ?? "", end: e.target.value })} /></label>
      </>}
    </div>
    {p.observation?.financialEvidence && <p className="mt-2 break-all text-xs">財務原証拠: {JSON.stringify(p.observation.financialEvidence)} {field.overriddenObservation ? "元の観測と異なる自己仮定です。" : ""}</p>}
    {p.observation && <p className="mt-2 break-all text-xs">申告された観測元: {p.observation.provider} / 公開 {p.observation.publishedAt ?? "不明（適用不可）"} / 取得 {p.observation.retrievedAt} / 出典 {p.observation.sourceUrl} / 訂正識別 {p.observation.revisionId ?? "不明"}。ファイルの出典は自己申告です。</p>}
  </fieldset>;
}
function Solution({ title, solution, growth }: { title: string; solution: ReverseSolution; growth?: boolean }) {
  const value = (v: number) => growth ? pct(v) : `${num(v)}倍`;
  return <div className="rounded-xl border border-slate-200 bg-white p-4"><h3 className="text-sm font-semibold text-slate-700">{title}</h3>
    {solution.status === "solved" ? <><p className="mt-2 text-2xl font-bold text-blue-800">{value(solution.value)}</p><p className="mt-2 text-xs text-slate-600">順計算の年率 {pct(solution.verifiedAnnualReturn)}・目標との差 {solution.residual.toExponential(2)}</p></> :
      <p className="mt-2 text-sm text-amber-800">{solution.status === "invalid" ? solution.message : solution.status === "multiple" ? `複数解: ${value(solution.range[0])}〜${value(solution.range[1])}の全てで目標と一致します。` : `探索範囲内の解なし（${value(solution.range[0])}〜${value(solution.range[1])}）。範囲外を含めた解の不存在を意味しません。`}</p>}
  </div>;
}
function ScenarioResult({ name, result }: { name: string; result: ValuationResult }) {
  return <article className="rounded-xl border border-slate-200 bg-white p-4"><h3 className="font-semibold">{name}</h3>{result.ok ? <>
    <p className="mt-2 text-2xl font-bold text-slate-900">年率 {pct(result.annualReturn)}</p><dl className="mt-3 space-y-1 text-sm text-slate-600">
      <div className="flex justify-between gap-3"><dt>総収益</dt><dd>{pct(result.totalReturn)}</dd></div>
      <div className="flex justify-between gap-3"><dt>期末売却額 / 株</dt><dd>{num(result.terminalPrice)}</dd></div>
      <div className="flex justify-between gap-3"><dt>累積配当 / 株</dt><dd>{num(result.dividends)}</dd></div>
      <div className="flex justify-between gap-3"><dt>終端総資産 / 株</dt><dd>{num(result.terminalWealth)}</dd></div>
    </dl></> : <p className="mt-2 text-sm text-amber-800">{result.issues.map((i) => i.message).join(" ")}</p>}</article>;
}
function initialLink() {
  const validation = parseDecisionContext(new URLSearchParams(window.location.search));
  return validation.ok ? { href: decisionHref(validation.context), ticker: validation.context.ticker, explicit: new URLSearchParams(window.location.search).has("ticker") } : { href: "/decision", ticker: "", explicit: false };
}
function projectionEnd(start: string, years: number) {
  const date = new Date(`${start}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || !Number.isInteger(years) || years < 1 || years > 30) return "不明";
  const month = date.getUTCMonth();
  date.setUTCFullYear(date.getUTCFullYear() + years);
  if (date.getUTCMonth() !== month) date.setUTCDate(0);
  return date.toISOString().slice(0, 10);
}
export default function ReverseValuationWorkspace() {
  const [settings, setSettings] = useState(demoValuationSettings);
  const [beforeImport, setBeforeImport] = useState<ValuationSettings | null>(null);
  const [back] = useState(initialLink);
  const [json, setJson] = useState("");
  const [message, setMessage] = useState("");
  const [storageError, setStorageError] = useState(false);
  const results = useMemo(() => Object.fromEntries(SCENARIO_KEYS.map((key) => [key, projectValuation(settings, key)])) as Record<ScenarioKey, ValuationResult>, [settings]);
  const growth = useMemo(() => solveRequiredGrowth(settings), [settings]);
  const multiple = useMemo(() => solveRequiredPER(settings), [settings]);
  const sensitivity = useMemo(() => valuationSensitivity(settings), [settings]);
  const base = results.base;
  const epsRoute = settings.earnings.route === "eps";
  const currency = settings.price.provenance.currency ?? "通貨不明";
  const fundamental = settings.earnings.route === "eps" ? settings.earnings.eps : settings.earnings.netIncome;
  const period = fundamental.provenance.accountingPeriod;
  const update = <K extends keyof ValuationSettings>(key: K, value: ValuationSettings[K]) => setSettings((previous) => ({ ...previous, [key]: value }));
  const scenarioField = (key: ScenarioKey, property: "growth" | "dilution" | "terminalPER", value: ValuationField) => setSettings((previous) => ({ ...previous, scenarios: { ...previous.scenarios, [key]: { ...previous.scenarios[key], [property]: value } } }));
  const load = (source: string) => {
    const result = parseValuationSettings(source);
    setStorageError(!result.ok);
    if (result.ok) { setSettings(result.settings); setJson(source); setMessage("設定JSONを読み込み、結果を再計算しました。由来・上書き履歴も保持しています。"); }
    else setMessage(result.error);
  };
  const save = (download = false) => {
    try {
      const content = serializeValuationSettings(settings);
      setJson(content);
      if (download) {
        const url = URL.createObjectURL(new Blob([content], { type: "application/json" }));
        const link = document.createElement("a"); link.href = url; link.download = "valuation-settings-v1.json"; link.click(); URL.revokeObjectURL(url);
        setMessage("設定JSONをダウンロードしました。");
      } else { localStorage.setItem("sa:valuation:v1", content); setMessage("この端末に設定を保存しました（他の端末には同期しません）。"); }
      setStorageError(false);
    } catch (e) { setStorageError(true); setMessage(e instanceof Error ? e.message : "保存できません。"); }
  };
  const file = async (event: ChangeEvent<HTMLInputElement>) => {
    const selected = event.target.files?.[0];
    if (!selected) return;
    try { if (selected.size > VALUATION_JSON_MAX_BYTES) throw new Error("設定ファイルは600KB以下、解析後20万UTF-16文字以下です。"); load(await selected.text()); }
    catch (e) { setStorageError(true); setMessage(e instanceof Error ? e.message : "ファイルを読めません。"); }
    event.target.value = "";
  };
  const switchRoute = (route: "eps" | "net-income") => {
    if (route === settings.earnings.route) return;
    const p = fundamental.provenance;
    const field = (value: number, unit: "currency/share" | "million-currency" | "million-shares"): ValuationField => ({ value, provenance: { ...p, origin: "manual", unit, observation: undefined, derivation: undefined } });
    update("earnings", route === "eps" ? { route, eps: field(100, "currency/share") } : { route, netIncome: field(10000, "million-currency"), shares: field(100, "million-shares") });
    update("illustrative", true);
    setStorageError(false); setMessage("入力経路を変更し、利益・株式数に説明用初期値を置きました。利用する値を入力し直してください。");
  };
  return <div className="min-h-screen bg-slate-50 text-slate-900">
    <header className="border-b border-slate-200 bg-white"><div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-4"><Link href={back.href} className="text-sm font-semibold text-blue-700">判断の入口へ戻る</Link><span className="text-xs text-slate-500">口座・データ契約不要 / 手入力で完結</span></div></header>
    <main className="mx-auto max-w-6xl space-y-6 px-4 py-8">
      <section><p className="text-sm font-semibold text-blue-700">長期の前提を点検する</p><h1 className="mt-1 text-2xl font-bold sm:text-3xl">この価格で持つために必要な成長は？</h1><p className="mt-3 max-w-3xl text-sm leading-7 text-slate-600">現在価格・年次利益・配当・将来の評価倍率から、望む収益に必要な前提を逆算します。将来の確率や一つの適正価格を求めるものではありません。</p>
        {back.explicit && <p className="mt-2 text-xs text-slate-600">共通条件の対象メモ: {back.ticker}。価格・財務は引き継いでいません。以下の数値はこの銘柄の実データではありません。検討期間は営業日ではなく年単位で独立入力します。</p>}
      </section>
      <aside className={`rounded-xl border p-4 text-sm leading-6 ${settings.illustrative ? "border-amber-300 bg-amber-50 text-amber-950" : "border-blue-200 bg-blue-50 text-blue-950"}`}><strong>{settings.illustrative ? "説明用の架空デモ値・モデル仮定" : "利用者が入力・読み込みした仮定（未監査）"}</strong><p>SEC米国2社の年次財務と権限のあるファイルを下の取込欄で確認できます。価格は手入力の仮定です。公開時刻・株式基準が不明の観測は算出不可で、同業種・過去実績分布はありません。</p></aside>
      <FundamentalImport onImport={(next) => { setBeforeImport(settings); setSettings(next); setStorageError(false); setMessage("発行体の新しい評価を作りました。成長率・倍率・配当性向は初期仮定です。取込前の評価は一時退避しています。"); }} />
      {beforeImport && <button className={buttonClass} onClick={() => { setSettings(beforeImport); setBeforeImport(null); setMessage("取込前の評価へ戻しました。端末保存は変更していません。"); }}>取込前の評価へ戻す</button>}
      <section aria-label="評価の入力" className="space-y-5 rounded-xl border border-slate-200 bg-white p-4 sm:p-6">
        <h2 className="text-lg font-bold">1. 現在の価格と利益の基準</h2>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <label className="block min-w-0 text-sm font-medium">対象メモ<input aria-label="対象メモ" className={inputClass} maxLength={200} value={settings.label} onChange={(e) => update("label", e.target.value)} /></label>
          <label className="block text-sm font-medium">業態<select aria-label="業態" className={inputClass} value={settings.companyType} onChange={(e) => update("companyType", e.target.value as ValuationSettings["companyType"])}><option value="general">一般事業会社（正利益のみ）</option><option value="bank">銀行（適用不可）</option><option value="other">その他（適用不可）</option></select></label>
          <label className="block text-sm font-medium">予測起点<input aria-label="予測起点" type="date" className={inputClass} value={settings.projectionStart} onChange={(e) => update("projectionStart", e.target.value)} /><span className="mt-1 block text-xs font-normal text-slate-500">価格基準日も詳細設定で同じ日に揃えてください。</span></label>
          <NumericInput label={`現在価格（${currency}/株）`} field={settings.price} onChange={(v) => update("price", v)} />
          <label className="block text-sm font-medium">利益の入力経路<select aria-label="利益の入力経路" className={inputClass} value={settings.earnings.route} onChange={(e) => switchRoute(e.target.value as "eps" | "net-income")}><option value="eps">EPS成長を直接入力</option><option value="net-income">純利益と株式数からEPSを計算</option></select></label>
          {settings.earnings.route === "eps" ? <NumericInput label={`基準年次EPS（${currency}/株）`} field={settings.earnings.eps} onChange={(v) => update("earnings", { route: "eps", eps: v })} /> : <>
            <NumericInput label={`基準年次純利益（百万${currency}）`} field={settings.earnings.netIncome} onChange={(v) => setSettings((s) => s.earnings.route === "net-income" ? { ...s, earnings: { ...s.earnings, netIncome: v } } : s)} />
            <NumericInput label="希薄化後加重平均株式数（百万株）" field={settings.earnings.shares} onChange={(v) => setSettings((s) => s.earnings.route === "net-income" ? { ...s, earnings: { ...s.earnings, shares: v } } : s)} />
          </>}
          <NumericInput label="検討年数（年・整数1〜30）" field={settings.horizon} onChange={(v) => update("horizon", v)} />
          <NumericInput label="配当性向（%・年末EPSに対する比率）" field={settings.payout} percent onChange={(v) => update("payout", v)} />
          <NumericInput label="目標年率収益（%・終端総資産CAGR）" field={settings.targetAnnualReturn} percent onChange={(v) => update("targetAnnualReturn", v)} />
        </div>
        <p className="rounded-lg bg-slate-50 p-3 text-xs leading-6 text-slate-600">基準会計期間: {period ? `${period.start}〜${period.end}` : "不明"}（年次）。予測は {settings.projectionStart || "不明"} を起点に {projectionEnd(settings.projectionStart, settings.horizon.value)} まで。会計期末と予測終点は別です。配当は各予測年末に受取り、現金保持・利息0・再投資なし・税/費用0。全金額は一株当たり{currency}で比較します。</p>
        <details><summary className="cursor-pointer text-sm font-semibold text-blue-700">通貨・年次会計期間・分割基準を確認／編集</summary><div className="mt-3 space-y-3">
          <p className="text-xs leading-6 text-slate-600">同じ文字列の基準に揃えたことは利用者の宣言です。資料を照合していません。年次期間は350〜371日。価格は配当調整なしが必要です。純利益・株式数にも対象通貨のメタデータを付けて一致を確認します。</p>
          <label className="block text-sm">観測値を適用する知識時点（手入力のみなら不要）<input aria-label="知識時点" className={inputClass} value={settings.knowledgeCutoff ?? ""} placeholder="2026-10-30T15:00:00+09:00" onChange={(e) => update("knowledgeCutoff", e.target.value || null)} /><span className="text-xs text-slate-500">予測起点と同じ日付ラベル・明示offset付き日時。公開時刻を瞬間として比較します。公開時刻不明は適用不可です。</span></label>
          <MetadataEditor title="価格" field={settings.price} price onChange={(v) => update("price", v)} />
          {settings.earnings.route === "eps" ? <MetadataEditor title="EPS" field={settings.earnings.eps} onChange={(v) => update("earnings", { route: "eps", eps: v })} /> : <>
            <MetadataEditor title="純利益" field={settings.earnings.netIncome} onChange={(v) => setSettings((s) => s.earnings.route === "net-income" ? { ...s, earnings: { ...s.earnings, netIncome: v } } : s)} />
            <MetadataEditor title="株式数" field={settings.earnings.shares} onChange={(v) => setSettings((s) => s.earnings.route === "net-income" ? { ...s, earnings: { ...s.earnings, shares: v } } : s)} />
          </>}
        </div></details>
        <label className="flex items-start gap-2 text-sm"><input aria-label="説明用の架空デモとして扱う" type="checkbox" className="mt-1" checked={settings.illustrative} onChange={(e) => update("illustrative", e.target.checked)} />説明用の架空デモとして扱う（自分の仮定を揃えたら外せます。観測値として認証されるものではありません）</label>
      </section>
      <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 sm:p-6"><h2 className="text-lg font-bold">2. 弱気・基本・強気の前提</h2><p className="text-sm leading-6 text-slate-600">3つの仮定に確率は付けません。{epsRoute ? "EPS成長には株式数変化を含めます。希薄化を別に差し引きません。" : "純利益と株式数を別々に成長させます。株式数変化率は正が希薄化、負が買戻しです。"}</p>
        <div className="grid gap-4 md:grid-cols-3">{SCENARIO_KEYS.map((key) => <fieldset key={key} className="min-w-0 space-y-3 rounded-lg border border-slate-200 p-4"><legend className="px-1 font-semibold">{names[key]}</legend>
          <NumericInput label={`${names[key]} ${epsRoute ? "EPS" : "純利益"}年成長率（%）`} field={settings.scenarios[key].growth} percent onChange={(v) => scenarioField(key, "growth", v)} />
          {!epsRoute && <NumericInput label={`${names[key]} 株式数年変化率（%）`} field={settings.scenarios[key].dilution} percent onChange={(v) => scenarioField(key, "dilution", v)} />}
          <NumericInput label={`${names[key]} 期末PER（倍）`} field={settings.scenarios[key].terminalPER} onChange={(v) => scenarioField(key, "terminalPER", v)} />
        </fieldset>)}</div>
      </section>
      {!base.ok ? <section role="alert" className="rounded-xl border border-amber-300 bg-amber-50 p-5"><h2 className="font-bold">{base.issues.some((i) => i.kind === "inapplicable") ? "この条件では適用できません" : "入力を確認してください"}</h2><ul className="mt-2 list-disc space-y-1 pl-5 text-sm">{[...new Set(base.issues.map((i) => i.message))].map((issue) => <li key={issue}>{issue}</li>)}</ul><p className="mt-2 text-xs">不明値を0や正常として補完せず、結果表示を止めています。</p></section> : <>
        <section aria-label="逆算結果" className="space-y-3"><h2 className="text-lg font-bold">3. 基本シナリオで目標{pct(settings.targetAnnualReturn.value)}に必要な前提</h2><p className="text-sm leading-6 text-slate-600">現在の入力PERは {num(base.currentPER)}倍。下の2つは別々の逆算です。必要成長率は基本の期末PERと株数変化を固定、必要PERは基本の成長率と株数変化を固定します。両方の必要値を同時に採用する計算ではありません。</p><div className="grid gap-4 md:grid-cols-2"><Solution title={`必要な${epsRoute ? "EPS" : "純利益"}年成長率（−90%〜100%）`} solution={growth} growth /><Solution title="必要な期末PER（0〜100倍）" solution={multiple} /></div></section>
        <section aria-label="シナリオの試算" className="space-y-3"><h2 className="text-lg font-bold">4. 各シナリオの試算</h2><p className="text-xs text-slate-600">金額は{currency}/株。実績や期待値ではなく、上で置いた前提からの計算値です。</p><div className="grid gap-4 md:grid-cols-3">{SCENARIO_KEYS.map((key) => <ScenarioResult key={key} name={names[key]} result={results[key]} />)}</div></section>
        <section aria-label="成長率と倍率の感度" className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 sm:p-6"><h2 className="text-lg font-bold">5. 成長率と倍率で結論がどう変わるか</h2><p className="text-sm leading-6 text-slate-600">セルは終端総資産の年率。基本の成長率±5/10ポイント、期末PER±5/10倍を並べます（成長−90〜100%、倍率0〜100倍に制限）。行だけ／列だけを変えて差を比べてください。株数変化・価格・配当性向は基本と同じです。青は目標以上、淡赤は目標未満で、確率や推奨ではありません。</p>
          <div className="overflow-x-auto"><table className="w-full min-w-[460px] border-collapse text-center text-xs"><caption className="sr-only">{epsRoute ? "EPS" : "純利益"}年成長率と期末PERの感度表（セルは年率収益）</caption><thead><tr><th className="p-2 text-left">成長率 ＼ PER</th>{sensitivity.multiples.map((per) => <th key={per} className="p-2">{num(per)}倍</th>)}</tr></thead><tbody>{sensitivity.growths.map((g, row) => <tr key={g}><th className="p-2 text-left">{pct(g)}</th>{sensitivity.cells[row].map((cell, col) => <td key={col} className="border border-white p-3" style={{ backgroundColor: !cell.ok ? "#f1f5f9" : cell.annualReturn >= settings.targetAnnualReturn.value ? "#dbeafe" : "#fef2f2" }}>{cell.ok ? pct(cell.annualReturn) : "計算不可"}</td>)}</tr>)}</tbody></table></div>
          <details><summary className="cursor-pointer text-sm font-semibold text-blue-700">基本シナリオの年別計算を確認</summary><div className="mt-3 overflow-x-auto"><table className="w-full min-w-[430px] text-right text-xs"><thead><tr><th className="p-2 text-left">起点から</th><th>EPS</th><th>年末配当</th><th>保持現金累計</th>{!epsRoute && <><th>純利益（百万）</th><th>株式数（百万）</th></>}</tr></thead><tbody>{base.years.map((year) => <tr key={year.year} className="border-t border-slate-100"><th className="p-2 text-left">{year.year}年</th><td>{num(year.eps)}</td><td>{num(year.dividend)}</td><td>{num(year.cumulativeDividends)}</td>{!epsRoute && <><td>{num(year.netIncome!)}</td><td>{num(year.shares!)}</td></>}</tr>)}</tbody></table></div></details>
        </section>
      </>}
      <EvidenceSummary evidence={{ method: "model-assumption", statement: "利用者が置いた利益成長・株式数変化・配当・倍率を、限定した数式で試算しています。正利益の一般事業会社に限ります。", modelVersion: VALUATION_MODEL_VERSION, settingsId: "画面の入力と設定JSONで再現", comparison: "同じ価格・期間・配当性向の3仮定と成長/倍率感度。観測分布との比較なし。", performance: { status: "unmeasured", description: "投資効果、時系列を分けた検証、前向き成績は未計測" }, limitations: ["配当現金保持・再投資なし・税/費用0。年率は終端総資産CAGRでIRRではありません。", "SECは米国2社の年次3タグのみ。正確な公開時刻・株式基準不明。同業種/過去分布なし。ファイル由来は自己申告で未監査。", "成長率・配当・買戻しの財源制約や実現確率をモデル化していません。"] }} />
      <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 sm:p-6"><h2 className="text-lg font-bold">設定の保存・読み込み</h2><p className="text-sm text-slate-600">値と各入力の由来・単位・基準情報を保存します。結果は読込後に再計算します。端末保存はこのブラウザだけです。</p>
        <div className="flex flex-wrap gap-2"><button className={buttonClass} onClick={() => save()}>この端末に保存</button><button className={buttonClass} onClick={() => { try { const saved = localStorage.getItem("sa:valuation:v1"); if (saved) load(saved); else { setStorageError(false); setMessage("この端末に保存設定はありません。"); } } catch { setStorageError(true); setMessage("端末の保存領域を読めません。JSONで読み込んでください。"); } }}>保存を読込</button><button className={buttonClass} onClick={() => save(true)}>JSONをダウンロード</button><button className={buttonClass} onClick={() => { setSettings(demoValuationSettings()); setStorageError(false); setMessage("架空デモ値に戻しました。端末保存は変更していません。"); }}>架空デモに戻す</button></div>
        <label className="block text-sm font-medium">設定JSON<input aria-label="設定JSONファイル" type="file" accept="application/json,.json" className="mt-2 block w-full text-xs" onChange={file} /><textarea aria-label="設定JSON" className={`${inputClass} h-36 font-mono text-xs`} value={json} onChange={(e) => setJson(e.target.value)} placeholder="設定JSONを貼り付けるか、保存して表示してください" /></label>
        <button className={buttonClass} onClick={() => load(json)}>JSONから読込</button>
        {message && <p role={storageError ? "alert" : "status"} className={`rounded-lg p-3 text-sm ${storageError ? "bg-red-50 text-red-800" : "bg-slate-50 text-slate-700"}`}>{message}</p>}
        <details><summary className="cursor-pointer text-sm font-semibold text-blue-700">全入力の由来と単位を見る</summary><div className="mt-3 space-y-3 text-xs leading-6">{valuationFields(settings).map(([name, field]) => <div key={name} className="rounded border border-slate-100 p-2"><strong>{name}</strong>: {origins[field.provenance.origin]} / {unitLabels[field.provenance.unit]} / 基準 {field.provenance.referenceDate} / 通貨 {field.provenance.currency ?? "不明・対象外"} / {field.provenance.reportingScope ?? "連結/単体の対象外"} / 会計期間 {field.provenance.accountingPeriod ? `${field.provenance.accountingPeriod.start}〜${field.provenance.accountingPeriod.end}` : "対象外"} / 会計基準 {field.provenance.accountingStandard ?? "対象外"}<br /><span className="break-all">分割基準: {field.provenance.splitBasis ?? "不明・対象外"} / 株式種類: {field.provenance.shareClass ?? "対象外"}</span>{field.overriddenObservation && <p>元の観測値 {num(field.overriddenObservation.value)} / 公開 {field.overriddenObservation.provenance.observation?.publishedAt ?? "不明"} / 上書き日時 {field.overriddenObservation.changedAt} / 理由 {field.overriddenObservation.reason}</p>}</div>)}</div></details>
      </section>
      <ReverseValuationGuide />
    </main>
  </div>;
}
