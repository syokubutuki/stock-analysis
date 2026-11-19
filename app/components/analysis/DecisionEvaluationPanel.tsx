"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { createDecisionRecordStore, type DecisionStoreState } from "../../lib/decision-record-store";
import { aggregateDecisionEvaluations, decisionRecordReturnHref, evaluateDecisionRecord, evaluationEvidence, type DecisionEvaluation, type EvaluationCohort } from "../../lib/decision-evaluation";
import { POLICY_LABELS } from "../../lib/decision-policies";
import { compareDecisionPercent } from "../../lib/decision-threshold";
import type { DecisionRecord } from "../../lib/decision-records";
import type { StockData } from "../../lib/types";
import AnalysisGuide from "./AnalysisGuide";
import EvidenceSummary from "./EvidenceSummary";
import DataQualityNotice from "./DataQualityNotice";
const box = "space-y-3 rounded-xl border border-slate-200 bg-white p-4", button = "rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50";
const states = { waiting: "観測待ち", partial: "部分観測", complete: "評価完了", unavailable: "欠測・不足で評価不可" };
const origins = { prospective: "時点確認済みの前向き", retrospective: "過去as-of・遡及", local: "端末由来・後日同期・未受付", unverified: "時点・正本の確認不足" };
const fmt = (v: number | null, suffix = "") => v === null ? "未確認" : `${v.toFixed(4)}${suffix}`;
export default function DecisionEvaluationPanel() {
  const [store] = useState(() => createDecisionRecordStore({ fetch: (...args) => fetch(...args), storage: window.localStorage }));
  const [state, setState] = useState<DecisionStoreState | null>(null), [evaluations, setEvaluations] = useState<DecisionEvaluation[]>([]), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [selectedId, setSelectedId] = useState(() => new URLSearchParams(window.location.search).get("id") ?? "");
  const [ticker] = useState(() => new URLSearchParams(window.location.search).get("ticker"));
  const epoch = useRef(0), abort = useRef<AbortController | null>(null);
  async function load() { const generation = ++epoch.current; abort.current?.abort(); setBusy(true); setError(""); setEvaluations([]);
    try { const next = await store.load(); if (generation === epoch.current) setState(next); } catch (e) { if (generation === epoch.current) { setState(null); setError(e instanceof Error ? e.message : "読込失敗"); } } finally { if (generation === epoch.current) setBusy(false); }
  }
  useEffect(() => {
    let live = true; const generation = epoch.current;
    store.load().then((next) => { if (live && generation === epoch.current) setState(next); }).catch((e: unknown) => { if (live) setError(e instanceof Error ? e.message : "読込失敗"); });
    const changed = (event: StorageEvent) => { if (event.key === "decision-records:owner-epoch:v1" || event.key === "decision-records:active-owner:v1") { epoch.current++; abort.current?.abort(); store.invalidateOwner(); setState(null); setEvaluations([]); setBusy(false); setSelectedId(""); setError("所有者が変更されました。記録を再読み込みしてください。"); } };
    window.addEventListener("storage", changed); return () => { live = false; abort.current?.abort(); store.invalidateOwner(); window.removeEventListener("storage", changed); };
  }, [store]);
  const records = useMemo(() => state?.records.filter((r) => !ticker || r.input.frozen.context.ticker === ticker) ?? [], [state, ticker]);
  const displayed = useMemo(() => records.map((r) => evaluations.find((e) => e.recordId === r.input.id) ?? evaluateDecisionRecord(r, null, new Date(), undefined, { serverConfirmed: state?.confirmedRecordIds?.includes(r.input.id) === true })), [records, evaluations, state?.confirmedRecordIds]);
  const cohorts = useMemo(() => aggregateDecisionEvaluations(records, displayed), [records, displayed]);
  const selected = records.find((r) => r.input.id === selectedId) ?? records[0], selectedEvaluation = displayed.find((e) => e.recordId === selected?.input.id);
  async function evaluate() {
    if (!state?.ownerId) return; const owner = state.ownerId, generation = ++epoch.current; abort.current?.abort(); const controller = new AbortController(); abort.current = controller; setBusy(true); setError(""); setEvaluations([]);
    try {
      const prices = new Map<string, { stock: StockData | null; error?: string }>();
      for (const code of new Set(records.map((r) => r.input.frozen.context.ticker))) {
        try { const response = await fetch(`/api/stock?ticker=${encodeURIComponent(code)}&range=10y`, { signal: controller.signal, cache: "no-store" }); const stock = await response.json(); if (!response.ok || !Array.isArray(stock.prices)) throw new Error(stock.error ?? `価格形式不正 HTTP ${response.status}`); prices.set(code, { stock }); }
        catch (e) { if (controller.signal.aborted) return; prices.set(code, { stock: null, error: e instanceof Error ? e.message : "価格取得失敗" }); }
      }
      // Recheck the cookie as well as storage notifications before exposing a late response.
      const ownerResponse = await fetch("/api/ledger/owner", { signal: controller.signal, credentials: "same-origin", cache: "no-store" }); const current = await ownerResponse.json();
      if (!ownerResponse.ok || current.ownerId !== owner) { if (generation === epoch.current) { store.invalidateOwner(); setState(null); setEvaluations([]); setError("所有者を再確認できないため結果を破棄しました。再読み込みしてください。"); } return; }
      if (generation === epoch.current && !controller.signal.aborted) setEvaluations(records.map((r) => { const value = prices.get(r.input.frozen.context.ticker)!; return evaluateDecisionRecord(r, value.stock, new Date(), value.error, { serverConfirmed: state.confirmedRecordIds?.includes(r.input.id) === true }); }));
    } catch (e) { if (generation === epoch.current && !controller.signal.aborted) setError(e instanceof Error ? e.message : "評価失敗"); } finally { if (generation === epoch.current) setBusy(false); }
  }
  return <div className="min-h-screen bg-slate-50 text-slate-900"><main className="mx-auto max-w-6xl space-y-5 px-4 py-6">
    <nav className="flex flex-wrap gap-4 text-sm text-blue-700 underline"><Link href="/decision/theses">判断の作成・追記・所有者の復元へ</Link><Link href="/decision">判断の入口へ</Link></nav>
    <header><h1 className="text-2xl font-bold">固定した判断の事後評価</h1><p className="mt-3 text-sm leading-7">選択案・代替案・見送りを、凍結した予測とその後の観測で点検します。すべての方針損益は仮想です。売買しなかった場合の実現損益は作りません。</p></header>
    <section className={box}><div className="flex flex-wrap gap-3"><button className={button} disabled={busy} onClick={load}>所有者と記録を再読み込み</button><button className={button} disabled={busy || !records.length} onClick={evaluate}>{busy ? "読み込み・評価中…" : "この一覧の将来観測を取得して評価"}</button></div>{!state && !error && <p role="status">所有者と不変記録を読み込んでいます…</p>}{busy && <p role="status">日足と所有者を確認しています。遅い応答は所有者変更後に表示しません。</p>}{state && <p className="text-xs">保存元 {state.source === "server" ? "サーバー" : "端末退避"} / 送信待ち{state.pending}件。{state.reason}</p>}{error && <p role="alert" className="text-sm text-amber-800">{error}</p>}</section>
    {state && !records.length && <p className={box}>この所有者・対象銘柄の判断は0件です。前向き0件・観測待ち。判断の作成画面から固定してください。</p>}
    {!!records.length && <><section className={box}><h2 className="font-bold">全記録（取得不能も残します）</h2><div className="grid gap-2 sm:grid-cols-2">{records.map((r) => { const e = displayed.find((v) => v.recordId === r.input.id)!; return <button className={`rounded border p-3 text-left text-sm ${selected?.input.id === r.input.id ? "border-blue-600 bg-blue-50" : "border-slate-200"}`} key={r.input.id} onClick={() => { setSelectedId(r.input.id); window.history.replaceState(null, "", `/decision/records?id=${r.input.id}`); }}><span className="block font-semibold">{r.input.frozen.context.ticker} / {r.input.thesis.title}</span><span className="block">{r.input.frozen.context.asOf} / {states[e.state]} / {origins[e.origin]}</span></button>; })}</div></section>
    {selected && selectedEvaluation && <RecordEvaluation record={selected} value={selectedEvaluation} />}
    <section className={box}><h2 className="font-bold">仕様・凍結年・出自ごとの集計</h2><p className="text-sm leading-7">同じ版・対象量・母集団ルール・H/k/R・通貨・費用・選択/代替だけをまとめます。入力価格や日付そのものは仕様に含めません。年と出自を分け、同銘柄の同日・予定期間重複は成績に関係なく基準日順、同日は受付順で採用します。独立な証拠の投票数とは呼びません。</p>{cohorts.map((cohort) => <CohortSummary key={cohort.id} cohort={cohort} />)}</section></>}
    <AnalysisGuide title="事後評価の数式・時点・不足の読み方"><p>判断終値C₀、凍結した残り観測数R、そのR本目の終値Cᴿからr=100(Cᴿ/C₀−1)%を計算します。下限a以下の事象y=1[r≤a]を、固定確率p∈[0,1]で予測したBrierは(p−y)²。0が誤差なし、1が最大誤差です。同時凍結した無条件確率p₀の(p₀−y)²と対応比較し、後から実測率を基準に作り直しません。例えばp=.25でy=1なら.5625です。</p><p>経験分位帯[q₁₀,q₉₀]は個々の終端リターンの範囲です。被覆I=1[q₁₀≤r≤q₉₀]、幅w=q₉₀−q₁₀（パーセントポイント）。集計は同じ定義で採点可能なn件のΣBrier/n、ΣI/n、Σw/n。平均・損失割合の推定区間を被覆帯に代用しません。全stepが未保存でも終端帯が保存されていれば終端だけ採点し、途中の被覆は補完しません。</p><p>方針jの仮想資本Wʲᴿ、元資本A、費用Fʲ=Σ売買代金×片道bps/10000から費用後リターン100(Wʲᴿ/A−1)%を出します。選択jと固定した代替kの差は100(Wʲᴿ−Wᵏᴿ)/Aポイントです。資金と端株、税・金利0、最初の有効な寄りで縮小、終値信号の次の有効寄りで再参入、共通R終値で清算という元のv1.1モデルを使います。旧v1は未対応として残します。見送りには実損益を与えず、全案を仮想比較に留めます。</p><p>前向きは、直接サーバー受付が第一予定東証立会日09:00より前、当日as-of、凍結基準窓/通貨/修復版の一致、必要日までの東証暦とraw取引時刻の一致が必要です。日付のみ・後日同期・過去as-ofを昇格しません。必要なR日より後の欠測は採点に影響しません。公開画面に合成の前向き実績は注入していません。</p><p>待機はまだ観測可能な将来足がない、部分はR未満、完了はR本が揃う、欠測・不一致は評価不可です。取引停止・廃止・配信欠測を損失0や正常へ置き換えません。上場廃止の最終清算価値・実約定・市場影響・当時の調整配信は保証しません。小標本や相場集中があり、有意でないことを無効と断定せず、良い損益だけで予測力があるとも断定しません。</p></AnalysisGuide>
  </main></div>;
}
export function CohortSummary({ cohort: c }: { cohort: EvaluationCohort }) {
  return <article className="space-y-2 rounded border border-slate-200 p-3 text-sm leading-7">
    <h3 className="font-semibold">{c.serverConfirmed ? "正本一致確認済み" : "正本未確認・非公式"} / {origins[c.origin]} / {c.period.start}〜{c.period.end} / {c.id}</h3>
    <p>原本{c.records.length}件、採用{c.admitted.length}件、重複除外{c.duplicates.length}件、予定期間未確認{c.unknownOverlap.length}件。観測待ち{c.stateCounts.waiting}・部分{c.stateCounts.partial}・完了{c.stateCounts.complete}・評価不可{c.stateCounts.unavailable}。</p>
    {c.forecast.length ? c.forecast.map((forecast) => <p key={forecast.groupId}>
      {forecast.groupId}：Brier {fmt(forecast.brier)} / n={forecast.n}。
      無条件と対応する{forecast.baselineN}件：{fmt(forecast.pairedBrier)} / 固定無条件 {fmt(forecast.baselineBrier)}。
      被覆{fmt(forecast.coverage === null ? null : forecast.coverage * 100, "%")}・平均幅{fmt(forecast.widthPctPoints, "ポイント")} / n={forecast.coverageN}。
    </p>) : <p>採点できる完了予測0件・不足を他条件で埋めません。</p>}
    <p>時点確認済みの前向き完了{c.prospectiveN}件 / Brier {fmt(c.prospectiveBrier)}。{c.prospectiveN === 0 ? "前向き0件・観測待ち。" : ""}方針の共通経路評価{c.policyN}件。</p>
    {c.policyMetrics.map((policy) => <p key={policy.id}>
      仮想{POLICY_LABELS[policy.id]}：平均費用{fmt(policy.meanFees)}、終端損失閾値以下{fmt(policy.lossFraction === null ? null : policy.lossFraction * 100, "%")} / n={policy.n}
    </p>)}
    {c.policyComparisons.map((pair) => <p key={`${pair.chosen}:${pair.alternative}`}>
      仮想{POLICY_LABELS[pair.chosen]}−{POLICY_LABELS[pair.alternative]}：平均差{fmt(pair.meanDifferencePctPoints, "ポイント")} / n={pair.n}
    </p>)}
    {c.duplicates.map((duplicate) => <p key={duplicate.id} className="break-all text-xs">除外 {duplicate.id}：{duplicate.reason}</p>)}
    <EvidenceSummary evidence={evaluationEvidence(c)} />
    <details>
      <summary>この集計の仕様</summary>
      <pre className="whitespace-pre-wrap break-all text-xs">{c.spec}</pre>
    </details>
  </article>;
}

function RecordEvaluation({ record: r, value: e }: { record: DecisionRecord; value: DecisionEvaluation }) {
  const f = r.input.frozen;
  return <section className={box}>
    <h2 className="font-bold">{r.input.thesis.title} / {states[e.state]}</h2>
    <p className="text-sm leading-7">選択 {r.input.choice === "defer" ? "見送り（実損益を作りません）" : POLICY_LABELS[r.input.choice]} / 固定代替 {r.input.rejected.map((id) => POLICY_LABELS[id]).join("・") || "なし"}。理由：{r.input.thesis.reason}。却下理由：{r.input.rejectionReason}</p>
    <p className="text-sm leading-7">基準 {e.basisDate} / C₀={f.basis.lastClose} {f.basis.currency} / R={e.remaining ?? "不明"}・観測{e.observed}。最初の将来足 {e.firstFutureDate ?? "未観測"} / 予定終端{e.plannedEnd ?? "未確認"} / 採点終端{e.terminalDate ?? "未完了"} / 終値リターン{fmt(e.returnPct, "%")}。</p>
    <p className="break-all text-xs">サーバー受付 {r.receipt?.serverFrozenAt ?? "未受付"} / {r.receipt?.submission ?? "経路未確認"} / {origins[e.origin]} / 正本照合 {e.serverConfirmed ? "現在応答と一致" : "未確認・非公式の端末検算"} / 記録ID {r.input.id}</p>
    {[...e.reasons, ...e.timingReasons].map((reason, i) => <p className="text-sm text-amber-900" key={i}>{reason}</p>)}

    {e.forecasts.map((forecast) => <article key={forecast.groupId} className="space-y-1 rounded bg-slate-50 p-3 text-sm leading-7">
      <h3 className="font-semibold">{forecast.label} / {f.paths?.version} / {forecast.displayed ? "S03実表示値" : "実表示未確認・固定計算"}</h3>
      <p>閾値{f.paths?.target.lowerThresholdPct}%以下の確率p={fmt(forecast.probability)}、無条件p₀={fmt(forecast.baselineProbability)}、観測y={forecast.event ?? "未完了"}。Brier {fmt(forecast.brier)} / 固定無条件 {fmt(forecast.baselineBrier)}。</p>
      <p>終端[q10,q90]={forecast.band ? forecast.band.map((value) => fmt(value, "%")).join("〜") : "未保存"} / 被覆{forecast.covered === null ? "未確認" : forecast.covered ? "帯内" : "帯外"} / 幅{fmt(forecast.widthPctPoints, "ポイント")} / 全step保存{forecast.bandCoverage}。</p>
      {forecast.reasons.map((reason) => <p key={reason}>{reason}</p>)}
    </article>)}

    {f.paths?.s03Display && !f.paths.groups.some((group) => group.id === f.paths!.s03Display!.selectedGroupId) && <p className="text-sm text-amber-900">S03で実表示した条件群の予測本体は保存されていません。経路画面には当時の条件で戻れますが、戻り先の再計算値を凍結予測として表示・採点しません。</p>}
    <h3 className="font-semibold">同じ将来経路での仮想方針（{e.policies.version ?? "未保存"}）</h3>
    {e.policies.reason && <p className="text-sm">{e.policies.reason}</p>}
    {!!e.policies.runs.length && <>
      <p className="text-sm">共通資本{f.policies?.settings.initialCapital} {f.basis.currency}、片道{f.policies?.settings.costBps}bps。閾値{f.policies?.lowerThresholdPct}%以下は端点を含みます。全案は同じR終値で清算した仮想資本で、見送りの実現損益ではありません。</p>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs leading-7">
          <thead>
            <tr>{["方針", "終端資本", "費用後%", "費用", "終端閾値以下", "最大逆行%", "未執行"].map((label) => <th className="whitespace-nowrap px-2" key={label}>{label}</th>)}</tr>
          </thead>
          <tbody>
            {e.policies.runs.map((run) => <tr key={run.id}>
              <th className="whitespace-nowrap px-2">{POLICY_LABELS[run.id]}</th>
              <td className="px-2">{fmt(run.finalCapital)}</td>
              <td className="px-2">{fmt(run.returnPct)}</td>
              <td className="px-2">{fmt(run.fees)}</td>
              <td className="px-2">{compareDecisionPercent(run.returnPct, f.policies!.lowerThresholdPct) <= 0 ? "超過・到達" : "未到達"}</td>
              <td className="px-2">{fmt(run.adversePct)}</td>
              <td className="px-2">{run.orders.filter((order) => order.status === "unfilled").length}</td>
            </tr>)}
          </tbody>
        </table>
      </div>
      {e.policies.comparisons.map((pair) => <p key={pair.alternative} className="text-sm">
        選択{POLICY_LABELS[pair.chosen]}−代替{POLICY_LABELS[pair.alternative]}：{fmt(pair.differencePctPoints, "ポイント")} / {fmt(pair.differenceCapital)} {f.basis.currency}（対応する同経路）
      </p>)}
    </>}

    <div className="flex flex-wrap gap-4 text-sm text-blue-700 underline">
      <Link href={decisionRecordReturnHref(r, "population")}>元の母集団設定へ</Link>
      <Link href={decisionRecordReturnHref(r, "paths")}>{f.paths?.s03Display ? "元の経路設定へ" : "経路を新たに計算する（S03実表示なし）"}</Link>
      <Link href={decisionRecordReturnHref(r)}>元の方針設定へ</Link>
      <Link href={`/decision/theses?id=${r.input.id}`}>不変原本と追記へ</Link>
    </div>
    <DataQualityNotice report={e.dataQuality ?? undefined} />
    <p className="text-xs">凍結時の品質</p>
    <DataQualityNotice report={f.dataQuality ?? undefined} />
    <details>
      <summary className="cursor-pointer text-sm">保存原本（読み取り専用）</summary>
      <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-all text-xs">{JSON.stringify(r, null, 2)}</pre>
    </details>
  </section>;
}
