"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { loadDecisionDraft } from "../../lib/decision-record-capture";
import { buildDecisionSnapshot, decisionHref, marketToday, parseDecisionContext } from "../../lib/decision-context";
import { DECISION_RECORD_VERSION, THESIS_KINDS, canonicalDecisionJson, decisionPathBandCoverage, decisionRecordForwardStatus, freezeDecision, inspectDecisionRecord, validateDecisionRecord, type DecisionFrozen, type DecisionInspection, type DecisionRecord, type DecisionRecordInput, type ReviewCondition } from "../../lib/decision-records";
import { createDecisionRecordStore, DecisionOwnerChangedError, type DecisionStoreState } from "../../lib/decision-record-store";
import { POLICY_LABELS, type PolicyId } from "../../lib/decision-policies";
import { PATH_CONDITIONS } from "../../lib/decision-paths";
import type { StockData } from "../../lib/types";
import { ThesisAmendmentNotes } from "./ThesisFundamentalEvidence";
import AnalysisGuide from "./AnalysisGuide";
import DataQualityNotice from "./DataQualityNotice";
const box = "space-y-3 rounded-xl border border-slate-200 bg-white p-4", input = "mt-1 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm", button = "rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50";
const labels = { waiting: "待機中", within: "想定内（指定した価格・出来高条件の範囲）", "suspected-change": "前提変化の疑い", insufficient: "判断材料不足", deadline: "検討期限に到達" };
function readInitial() {
  const params = new URLSearchParams(window.location.search), parsed = parseDecisionContext(params);
  const draft = loadDecisionDraft<{ draftId: string; frozen: DecisionFrozen; compareUrl: string }>();
  const matched = parsed.ok && draft && draft.draftId === params.get("draftId") && canonicalDecisionJson(draft.frozen.context) === canonicalDecisionJson(parsed.context);
  return { context: parsed.ok ? parsed.context : null, errors: parsed.ok ? [] : parsed.errors, draft: matched ? draft : null, missingDraft: params.has("draftId") && !matched };
}
export default function DecisionThesesWorkspace() {
  const [initial] = useState(readInitial), [store] = useState(() => createDecisionRecordStore({ fetch: (...args) => fetch(...args), storage: window.localStorage }));
  const [state, setState] = useState<DecisionStoreState | null>(null), [busy, setBusy] = useState(false), [message, setMessage] = useState("");
  const [frozen, setFrozen] = useState<DecisionFrozen | null>(initial.draft?.frozen ?? null), [priceError, setPriceError] = useState(""), [priceRetry, setPriceRetry] = useState(0);
  const [selectedId, setSelectedId] = useState(() => new URLSearchParams(window.location.search).get("id") ?? ""), [inspection, setInspection] = useState<{ recordId: string; value: DecisionInspection } | null>(null), [checking, setChecking] = useState(false);
  const [ownerKey, setOwnerKey] = useState(""), [showKey, setShowKey] = useState(false), [choice, setChoice] = useState<DecisionRecordInput["choice"]>("defer");
  const inspectionSequence = useRef(0), epoch = useRef(0), controller = useRef<AbortController | null>(null);
  const selected = state?.records.find((r) => r.input.id === selectedId) ?? state?.records.at(-1);
  async function update(action: () => Promise<DecisionStoreState>, select?: string) {
    const generation = epoch.current; setBusy(true); setMessage("");
    try { const next = await action(); if (generation === epoch.current) { setState(next); if (select) setSelectedId(select); } }
    catch (error) { if (generation === epoch.current) { if (error instanceof DecisionOwnerChangedError) { setState(null); setInspection(null); } setMessage(error instanceof Error ? error.message : "記録を確認できません。"); } }
    finally { if (generation === epoch.current) setBusy(false); }
  }
  useEffect(() => {
    let live = true; const generation = epoch.current;
    store.load().then((next) => { if (live && generation === epoch.current) setState(next); }).catch((error: unknown) => { if (live && generation === epoch.current) setMessage(error instanceof Error ? error.message : "読み込み失敗"); });
    const changed = (event: StorageEvent) => { if (event.key === "decision-records:owner-epoch:v1" || event.key === "decision-records:active-owner:v1") { epoch.current++; inspectionSequence.current++; store.invalidateOwner(); setBusy(false); setChecking(false); setSelectedId(""); setState(null); setInspection(null); setShowKey(false); controller.current?.abort(); setMessage("所有者が変更されました。再読み込みしてください。"); } };
    window.addEventListener("storage", changed);
    return () => { live = false; store.invalidateOwner(); controller.current?.abort(); window.removeEventListener("storage", changed); };
  }, [store]);
  useEffect(() => {
    if (initial.draft || initial.missingDraft || !initial.context) return;
    const abort = new AbortController();
    fetch(`/api/stock?ticker=${encodeURIComponent(initial.context.ticker)}&range=10y`, { signal: abort.signal }).then(async (res) => {
      const data = await res.json(); if (!res.ok) throw new Error(data.error ?? "日足の取得失敗");
      const snapshot = buildDecisionSnapshot(data, initial.context!); if (!snapshot.ok) throw new Error(snapshot.error);
      if (!abort.signal.aborted) { setFrozen(freezeDecision(snapshot, initial.context!, {}, null, null, null)); setPriceError(""); }
    }).catch((error: unknown) => { if (!abort.signal.aborted) setPriceError(error instanceof Error ? error.message : "取得失敗"); });
    return () => abort.abort();
  }, [initial, priceRetry]);
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!frozen || busy) return;
    const values = new FormData(event.currentTarget), kind = String(values.get("kind")) as keyof typeof THESIS_KINDS;
    const threshold = String(values.get("reviewThreshold") ?? ""), volume = String(values.get("volumeThreshold") ?? "");
    const value: DecisionRecordInput = { id: crypto.randomUUID(), version: DECISION_RECORD_VERSION, clientCreatedAt: new Date().toISOString(), origin: frozen.context.asOf < marketToday(frozen.context.market) ? "retrospective" : navigator.onLine ? "online-attempt" : "local-created", thesis: { kind, title: String(values.get("title")), reason: String(values.get("reason")), nextFact: String(values.get("nextFact")), acquisitionPrice: values.get("acquisitionPrice") ? Number(values.get("acquisitionPrice")) : null }, choice, rejected: values.getAll("rejected") as PolicyId[], rejectionReason: String(values.get("rejectionReason")), conditions: [{ metric: "deadline" }, ...(threshold ? [{ metric: "return-below" as const, threshold: Number(threshold) }] : []), ...(volume ? [{ metric: "volume-ratio-below" as const, threshold: Number(volume) }] : []), ...(["growth", "dividend"].includes(kind) || values.get("fundamental") ? [{ metric: "fundamental-unconfirmed" as const, fact: String(values.get("nextFact")) }] : [])], frozen };
    if (!validateDecisionRecord(value)) { setMessage("記録の形式・数値を確認してください。比較結果の欠損は未確認のままにしてください。"); return; }
    await update(() => store.create(value), value.id);
  }
  async function inspect(record: DecisionRecord) {
    controller.current?.abort(); const abort = new AbortController(); controller.current = abort; const generation = epoch.current, sequence = ++inspectionSequence.current;
    setChecking(true); setMessage(""); setInspection(null);
    try { const res = await fetch(`/api/stock?ticker=${encodeURIComponent(record.input.frozen.context.ticker)}&range=10y`, { signal: abort.signal }); const data = await res.json(); if (!res.ok) throw new Error(data.error ?? "日足取得失敗"); if (!Array.isArray(data.prices)) throw new Error("価格の形式が不正です。"); const value = inspectDecisionRecord(record, data as StockData); if (!abort.signal.aborted && generation === epoch.current && sequence === inspectionSequence.current) setInspection({ recordId: record.input.id, value }); }
    catch (error) { if (!abort.signal.aborted && generation === epoch.current && sequence === inspectionSequence.current) setMessage(error instanceof Error ? error.message : "点検失敗"); }
    finally { if (generation === epoch.current && sequence === inspectionSequence.current) setChecking(false); }
  }
  async function append(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!selected || busy) return; const values = new FormData(event.currentTarget);
    await update(() => store.append({ id: crypto.randomUUID(), recordId: selected.input.id, clientCreatedAt: new Date().toISOString(), note: String(values.get("note")), nextFact: String(values.get("nextFact")), inspection: inspection?.recordId === selected.input.id ? inspection.value : null }));
  }
  async function restore(event: FormEvent<HTMLFormElement>) { event.preventDefault(); epoch.current++; inspectionSequence.current++; controller.current?.abort(); setInspection(null); setState(null); setShowKey(false); setChecking(false); const key = ownerKey; setOwnerKey(""); await update(() => store.restoreOwner(key)); }
  return <div className="min-h-screen bg-slate-50 text-slate-900"><main className="mx-auto max-w-5xl space-y-5 px-4 py-6">
    <nav className="flex flex-wrap gap-4 text-sm text-blue-700 underline"><Link href={initial.draft?.compareUrl ?? (initial.context ? decisionHref(initial.context, "/decision/compare") : "/decision/compare")}>方針比較へ戻る</Link><Link href={initial.context ? decisionHref(initial.context) : "/decision"}>判断の入口へ</Link></nav>
    <p className="text-sm"><Link className="text-blue-700 underline" href={selected ? `/decision/records?id=${selected.input.id}` : "/decision/records"}>固定した判断の事後評価・集計へ</Link></p><header><h1 className="text-2xl font-bold">保有理由・見直し条件・判断の記録</h1><p className="mt-3 text-sm leading-7">見送りも含めて、何を選び、何が変われば見直すかを残します。元の判断と予測は書き換えず、点検と次の判断を追記します。</p></header>
    <section className={box}><h2 className="font-bold">保存と同期</h2>{!state ? <p role="status">記録の所有者と保存先を確認しています…</p> : <><p role="status" className="text-sm">{state.source === "server" ? "サーバー保存を確認済み" : "端末退避を使用中"} / 未同期 {state.pending}件。{state.reason}</p><button className={button} disabled={busy} onClick={() => update(() => store.load())}>再読み込み・同期を再試行</button><button className="ml-3 text-sm underline" onClick={() => setShowKey((v) => !v)}>復元キーを{showKey ? "隠す" : "表示"}</button>{showKey && <p className="break-all rounded bg-amber-50 p-3 text-xs">{state.ownerId ?? "所有者未確認"}</p>}</>}
      {!state && <button className={button} disabled={busy} onClick={() => update(() => store.load())}>所有者と記録を再読み込み</button>}
      <p className="text-xs leading-6">匿名cookieが所有者です。cookieを失うとサーバー記録も見えなくなり、同じ復元キーを別端末に設定した場合だけ同じ台帳を開けます。キーを知る人は台帳を開けるため共有しないでください。端末退避は別端末へ移りません。未割当・別所有者の退避は自動移行しません。</p>
      <details><summary className="cursor-pointer text-sm">別の所有者の復元キーを設定</summary><form onSubmit={restore} className="mt-3 space-y-2"><label className="block text-sm">復元キー<input className={input} type="password" autoComplete="off" value={ownerKey} onChange={(e) => setOwnerKey(e.target.value)} required /></label><button className={button}>この所有者に切り替える</button></form></details>
    </section>
    {message && <p role="alert" className="rounded bg-amber-50 p-4 text-sm">{message}</p>}{initial.errors.length > 0 && <p role="alert">{initial.errors.join(" ")}</p>}
    {initial.missingDraft && <p role="alert" className="rounded bg-amber-50 p-4 text-sm">比較時の表示スナップショットがこのタブにありません。比較画面へ戻り、表示を確認してから記録してください。後から再計算した値では埋めません。</p>}
    {priceError && <p role="alert">日足の取得に失敗しました：{priceError} <button className="underline" onClick={() => setPriceRetry((n) => n + 1)}>再取得</button></p>}
    {!frozen && !priceError && !initial.missingDraft && initial.context && <p role="status">記録の基準となる日足を取得しています…</p>}
    {frozen && <section className={box}><h2 className="font-bold">今回凍結する根拠</h2><FrozenSummary frozen={frozen} /><form onSubmit={create} className="space-y-4 border-t pt-4">
      <div className="grid gap-4 sm:grid-cols-2"><label className="text-sm">仮説の種類<select name="kind" className={input}>{Object.entries(THESIS_KINDS).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label><label className="text-sm">選んだ方針<select className={input} value={choice} onChange={(e) => setChoice(e.target.value as DecisionRecordInput["choice"])}><option value="defer">見送り（売買しない）</option>{Object.entries(POLICY_LABELS).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label></div>
      <TextField name="title" label="判断の見出し" max={200} /><TextField name="reason" label="保有・検討・見送りの理由" />
      <fieldset><legend className="text-sm">選ばなかった比較案</legend><div className="mt-2 flex flex-wrap gap-4 text-sm">{Object.entries(POLICY_LABELS).map(([id, name]) => <label key={`${id}-${choice}`}><input name="rejected" type="checkbox" value={id} disabled={choice === id} /> {name}</label>)}</div></fieldset><TextField name="rejectionReason" label="比較案を選ばなかった理由" />
      <div className="grid gap-4 sm:grid-cols-2"><label className="text-sm">棄却・見直し条件：判断終値からの下落率（%以下・任意）<input name="reviewThreshold" type="number" step="any" min="-100" max="0" className={input} placeholder="例：-10" /></label><label className="text-sm">見直し条件：出来高÷判断前20本平均（倍以下・任意）<input name="volumeThreshold" type="number" step="any" min="0" className={input} placeholder="例：0.5" /></label><label className="text-sm">取得価格（任意・表示通貨単位）<input name="acquisitionPrice" type="number" min="0.00000001" step="any" className={input} /><span className="text-xs">買値を自動の撤退・継続条件には使いません。</span></label></div>
      <p className="text-xs">期限条件は残りR={frozen.basis.remaining ?? "不明"}有効観測日として固定します。下落率の見直し条件と分布計算の損失閾値は別です。</p><TextField name="nextFact" label="次に確認する事実" /><label className="block text-sm"><input name="fundamental" type="checkbox" /> 財務・開示の確認が必要（利益成長・配当の仮説では常に未確認として点検）</label>
      <button className={button} disabled={busy || !state}>この判断と根拠を凍結して保存</button><p className="text-xs leading-6">端末退避・遡及の出自は同期後も残ります。日足だけで凍結前の情報公開時刻を立証できず、前向き成績としての採用は保留です。選んだ方針が正しいという判定ではありません。</p>
    </form></section>}
    <section className={box}><h2 className="font-bold">保存した判断</h2>{state && state.records.length === 0 && <p className="text-sm">この所有者の判断はまだありません。上で理由と見直し条件を作成できます。</p>}{state && state.records.length > 0 && <><label className="block text-sm">記録を選ぶ<select className={input} value={selected?.input.id ?? ""} onChange={(e) => { setSelectedId(e.target.value); inspectionSequence.current++; setInspection(null); controller.current?.abort(); setChecking(false); }}>{state.records.map((r) => <option key={r.input.id} value={r.input.id}>{r.input.frozen.context.ticker} / {r.input.thesis.title} / {r.input.frozen.context.asOf}</option>)}</select></label>{selected && <><RecordSummary record={selected} /><button className={button} disabled={checking || busy} onClick={() => inspect(selected)}>{checking ? "最新の日足を取得して点検中…" : "現在の価格・出来高条件を点検する"}</button>{inspection?.recordId === selected.input.id && <InspectionSummary value={inspection.value} />}<form key={`${state.ownerId}:${selected.input.id}`} onSubmit={append} className="space-y-3 border-t pt-4"><h3 className="font-semibold">再評価・判断を追記する</h3><p className="text-xs">上の点検がある場合はその対象期間・品質・結果も追記します。元の本文・条件・予測は変えません。</p><ThesisAmendmentNotes record={selected} /><TextField name="nextFact" label="次の確認項目" /><button className={button} disabled={busy}>点検・判断を追記</button></form><h3 className="font-semibold">追記履歴（{selected.amendments.length}件）</h3>{selected.amendments.map((a) => <article key={a.id} className="min-w-0 space-y-2 rounded border p-3 text-sm [overflow-wrap:anywhere]"><p>サーバー追記 {a.serverAppendedAt ?? "未確認・端末退避"} / 端末作成 {a.clientCreatedAt}</p><p className="whitespace-pre-wrap">{a.note}</p><p>次の確認：{a.nextFact}</p>{a.inspection && <InspectionSummary value={a.inspection} />}</article>)}</>}</>}
    </section>
    <AnalysisGuide title="記録・時点・見直し条件の数式と読み方"><p>判断本体は凍結後に書き換えず、再評価を追記します。選択案と却下案、見送りの理由を損益と分けて振り返るための台帳です。サーバー保存、モデル仮定による過去比較、前向き評価可能性は別です。</p><p>凍結した判断終値をC₀、点検の最新有効終値をCₜとし、騰落率rₜ=100(Cₜ/C₀−1)%です。下側の見直し閾値aに対しrₜ≤aなら前提変化の疑いとします。等号はS03と同じ丸め許容（同符号・非ゼロのときmin(10⁻¹⁰ポイント,|a|×10⁻¹²)）です。出来高比はVₜ/[(1/20)Σᵢ₌₋₁₉⁰Vᵢ]。20本の正の出来高が揃わなければ未確認です。</p><p>総期間H、凍結までの経過k、残りR=max(H−k,0)は有効終値の観測本数です。凍結後の本数mがR以上なら期限到達。例えばR=5で2本観測し−3%なら、閾値−10%には達せず期限前です。5本目で期限に達しても仮説の成功を意味しません。買値は条件に使いません。</p><p>利益成長の記録では対応銘柄の年次開示を追記時に参照できます。提出・公表・取得の時点を示し、決算の変化だけで仮説の成否を決めません。配当条件は未確認です。価格条件の範囲内でも財務条件が未確認なら判断材料不足です。将来足が無ければ待機、基準履歴が欠落・変更されたら材料不足と表示します。欠測と休場を完全には区別できません。想定内は指定した条件の範囲という意味で、理由が健全である保証ではありません。</p><p>S03の終端経験分位と損失割合、母数・等号・対象・出典・版を固定します。S04の費用後資本損益とは異なる対象です。平均・割合の推定区間は個々の将来リターンの被覆帯ではありません。現在調整済み履歴と日付ラベルには当時配信値・現地日・鮮度の保証がなく、保存後に再計算して置き換えません。</p></AnalysisGuide>
  </main></div>;
}
function TextField({ name, label, max = 4000 }: { name: string; label: string; max?: number }) { return <label className="block text-sm">{label}<textarea name={name} className={input} rows={2} maxLength={max} required /></label>; }
function FrozenSummary({ frozen: f }: { frozen: DecisionFrozen }) { return <div className="space-y-3 text-sm leading-7"><p>{f.context.ticker} / 判断日 {f.context.asOf} / 基準日 {f.basis.lastCompleteDate} / 判断終値 {f.basis.lastClose} {f.basis.currency}。H={f.context.horizon} / k={f.basis.elapsed ?? "不明"} / R={f.basis.remaining ?? "不明"}。</p><p>元の損失閾値：{f.context.lossThreshold === undefined ? "未指定" : `${f.context.lossThreshold * 100}%`} / 計算値：{f.comparisonLoss.value === null ? "未確認" : `${f.comparisonLoss.value * 100}%`}（{f.comparisonLoss.source === "comparison-default" ? "比較の既定仮定・個人指定ではない" : f.comparisonLoss.source === "user-specified" ? "利用者指定" : "未確認"}）。画面凍結 {f.capturedAt}。</p><p>S02 {f.population.status === "observed" ? `実表示 ${f.population.display.displayedAt} / 現在値${f.population.display.result.current ?? "未確認"} / 百分位${f.population.display.result.stats.percentile ?? "未確認"} / n=${f.population.display.result.stats.count}` : `未確認：${f.population.reason}`}</p><p>S03 {f.paths ? `${f.paths.version} / ${f.paths.source} / ${f.paths.observedAt}` : "予測未確認・採点は待機"}。S04 {f.policies ? `${f.policies.modelVersion} / 共通n=${f.policies.counts.executable} / 資本${f.policies.settings.initialCapital} ${f.policies.currency}` : "方針比較未確認"}。</p>{f.paths && <><p>経路のstep要約：{f.paths.groups.map((group) => { const coverage = decisionPathBandCoverage(f.paths!, group); return `${group.label} ${coverage.storedSteps}/${coverage.expectedSteps ?? "不明"}（${coverage.status === "complete" ? "全step" : coverage.status === "partial" ? "部分保存・欠損を補完しない" : "未確認"}）`; }).join("、")}</p><p>{f.paths.s03Display ? `S03で実表示した条件：${PATH_CONDITIONS[f.paths.s03Display.selectedGroupId].label}。今回の凍結で実表示値を保持する群：${f.paths.s03Display.matchingGroupIds.map((id) => id === "unconditional" ? "無条件" : PATH_CONDITIONS[id].label).join("・") || "なし"}` : "S03の実表示群は未確認です。計算済みの群を表示済みとはみなしません。"}</p></>}<DataQualityNotice report={f.dataQuality ?? undefined} /><details><summary className="cursor-pointer text-sm font-semibold">凍結する条件・予測・分位・版・入力識別・品質の全内容</summary><pre className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap break-all rounded bg-slate-50 p-3 text-xs">{JSON.stringify(f, null, 2)}</pre></details></div>; }
function reviewConditionText(condition: ReviewCondition, frozen: DecisionFrozen): string {
  switch (condition.metric) {
    case "deadline": return `期限：総期間H=${frozen.context.horizon}、経過k=${frozen.basis.elapsed ?? "不明"}、判断基準日${frozen.basis.lastCompleteDate}から残りR=${frozen.basis.remaining ?? "不明"}有効観測日`;
    case "return-below": return `判断終値からの騰落率が${condition.threshold}%以下`;
    case "return-above": return `判断終値からの騰落率が${condition.threshold}%以上`;
    case "volume-ratio-below": return `出来高÷判断前20本平均が${condition.threshold}倍以下`;
    case "fundamental-unconfirmed": return `財務・開示は未確認：${condition.fact}`;
  }
}
function RecordSummary({ record: r }: { record: DecisionRecord }) { return <div className="space-y-3 border-t pt-3 text-sm leading-7"><h3 className="font-bold">{r.input.thesis.title}</h3><p>{THESIS_KINDS[r.input.thesis.kind]} / 選択 {r.input.choice === "defer" ? "見送り" : POLICY_LABELS[r.input.choice]} / 選ばなかった案 {r.input.rejected.map((id) => POLICY_LABELS[id]).join("・") || "指定なし"}</p><p className="whitespace-pre-wrap">理由：{r.input.thesis.reason}</p><p className="whitespace-pre-wrap">却下理由：{r.input.rejectionReason}</p><p>次の事実：{r.input.thesis.nextFact}</p><p>任意の取得価格：{r.input.thesis.acquisitionPrice === null ? "未指定" : `${r.input.thesis.acquisitionPrice} ${r.input.frozen.basis.currency}`}</p><div><p className="font-semibold">元の見直し条件</p>{r.input.conditions.length ? r.input.conditions.map((condition, i) => <p key={i}>{reviewConditionText(condition, r.input.frozen)}</p>) : <p>条件の指定なし</p>}</div><p>作成出自 {r.input.origin} / サーバー受付 {r.receipt?.serverFrozenAt ?? "未確認"} / 保存出自 {r.receipt?.origin ?? "端末退避"} / 受付経路 {r.receipt?.submission === "recovery" ? "端末退避から同期" : r.receipt?.submission === "direct" ? "直接受付" : "未記録"} / S05受付時の暫定判定 {decisionRecordForwardStatus(r) === "excluded" ? "対象外" : "判定保留"}</p><p><Link className="text-blue-700 underline" href={`/decision/records?id=${r.input.id}`}>現在の正式評価をS06で確認する</Link>（受付時・過去の点検は当時の暫定判定です）</p>{r.receipt?.timing.reasons.map((reason) => <p key={reason} className="text-xs text-amber-800">{reason}</p>)}<FrozenSummary frozen={r.input.frozen} /></div>; }
function InspectionSummary({ value: v }: { value: DecisionInspection }) { return <div className="space-y-2 rounded bg-slate-50 p-3 text-sm leading-7"><h4 className="font-bold">{labels[v.status]}</h4><p>点検 {v.inspectedAt} / 利用末尾 {v.basisDate ?? "未確認"} / 判断後 {v.observations}本・期限R={v.remaining ?? "不明"} / 終値騰落率{v.returnPct ?? "未確認"}%</p>{v.conditions.map((c, i) => <p key={i}>{c.status === "unconfirmed" ? "未確認" : c.status === "triggered" ? "条件到達" : "未到達"}：{c.reason}</p>)}<p>最初の将来足 {v.forward.firstFutureDate ?? "未観測"} / この点検時の暫定判定 {v.forward.status === "excluded" ? "対象外" : "判定保留"}</p><p className="text-xs">過去の追記に保存された判定は更新しません。現在の正式評価は元の判断のS06リンクから確認してください。</p>{v.forward.reasons.map((r) => <p key={r} className="text-xs">{r}</p>)}<DataQualityNotice report={v.dataQuality ?? undefined} /></div>; }
