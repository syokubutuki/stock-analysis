"use client";
import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { SEC_COMPANIES, METRICS, FUNDAMENTAL_FILE_BYTES, createFundamentalValuation, evidence, parseFundamentalFile, parseFundamentalJSON, serializeFundamentalFile, selectFundamentalEarnings, type FundamentalBundle } from "../../lib/fundamental-data";
import type { ValuationSettings } from "../../lib/reverse-valuation";
import AnalysisGuide from "./AnalysisGuide";
const input = "mt-1 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm";
const button = "rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium disabled:opacity-50";
export default function FundamentalImport({ onImport }: { onImport: (s: ValuationSettings) => void }) {
  const [ticker, setTicker] = useState("AAPL");
  const [bundle, setBundle] = useState<FundamentalBundle | null>(null);
  const [selected, setSelected] = useState(0);
  const [route, setRoute] = useState("eps");
  const [sharesIndex, setSharesIndex] = useState(-1);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const [text, setText] = useState("");
  const [format, setFormat] = useState<"json" | "csv">("json");
  const [asOf, setAsOf] = useState(() => new Date().toISOString().slice(0, 10));
  const [cutoff, setCutoff] = useState(() => new Date().toISOString());
  const [price, setPrice] = useState("");
  const [shareClass, setShareClass] = useState("");
  const [splitBasis, setSplitBasis] = useState("");
  const [scope, setScope] = useState<"" | "consolidated" | "standalone">("");
  const [confirmed, setConfirmed] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const generation = useRef(0);
  useEffect(() => () => { generation.current++; controller.current?.abort(); }, []);
  const begin = () => { const own = ++generation.current; controller.current?.abort(); setBusy(false); setBundle(null); setSelected(-1); setSharesIndex(-1); setConfirmed(false); setPrice(""); setScope(""); setShareClass(""); setSplitBasis(""); return own; };
  const accept = (next: FundamentalBundle) => { setSharesIndex(-1); setBundle(next); setSelected(next.observations.findIndex((f) => evidence(f).metric === (route === "eps" ? "diluted-eps" : "net-income"))); setConfirmed(false); setMessage(`${next.observations.length}件の観測を検証しました。まだ評価入力は変更していません。`); setFailed(false); };
  const fetchSEC = async () => {
    const own = begin(); const c = new AbortController(); controller.current = c;
    setBusy(true); setFailed(false); setMessage("SECから取得中です（最大4要求、低レート・各15秒上限）。");
    try {
      const response = await fetch(`/api/fundamentals?ticker=${ticker}`, { signal: c.signal });
      const result = await response.json();
      if (own !== generation.current) return;
      if (result.bundle) { accept(parseFundamentalJSON(JSON.stringify(result.bundle))); setMessage(`${response.ok ? "SEC実接続" : "取得失敗/空"}: ${result.bundle.observations.length}件・${result.cached ? "1時間以内のキャッシュ" : "新規取得"}。公開時刻不明のため観測のまま計算できません。`); setFailed(!response.ok); }
      else throw new Error(result.error ?? "財務応答を読めません。");
    } catch (e) { if (!c.signal.aborted && own === generation.current) { setFailed(true); setMessage(e instanceof Error ? e.message : "取得できません。"); } }
    finally { if (own === generation.current) setBusy(false); }
  };
  const local = (source: string, fileFormat: "json" | "csv") => {
    begin();
    try { accept(parseFundamentalFile(source, fileFormat)); }
    catch (e) { setFailed(true); setMessage(e instanceof Error ? e.message : "ファイルが不正です。"); }
  };
  const file = async (event: ChangeEvent<HTMLInputElement>) => {
    const element = event.currentTarget;
    const chosen = element.files?.[0]; if (!chosen) return;
    const own = begin(); setMessage("ファイルを端末内で読み込み中です…"); setFailed(false);
    element.value = "";
    try {
      if (chosen.size > FUNDAMENTAL_FILE_BYTES) throw new Error("観測ファイルは1.8MB以下です（解析後60万文字以下）。");
      const contents = await chosen.text();
      if (own !== generation.current) return;
      accept(parseFundamentalFile(contents, chosen.name.toLowerCase().endsWith(".csv") ? "csv" : "json"));
    } catch (e) { if (own === generation.current) { setFailed(true); setMessage(e instanceof Error ? e.message : "読込失敗"); } }
  };
  const field = bundle?.observations[selected];
  const selectedEvidence = field ? evidence(field) : null;
  const shareCandidates = bundle && selectedEvidence && route === "net-income" ? bundle.observations.flatMap((candidate, index) => { const e = evidence(candidate); return e.metric === "diluted-weighted-shares" && e.issuerCik === selectedEvidence.issuerCik && e.ticker === selectedEvidence.ticker && e.accession === selectedEvidence.accession && e.fiscalPeriodStart === selectedEvidence.fiscalPeriodStart && e.fiscalPeriodEnd === selectedEvidence.fiscalPeriodEnd ? [{ candidate, index }] : []; }) : [];
  const apply = (manualCopy: boolean) => {
    if (!field || !bundle || !selectedEvidence) return;
    try {
      if (!scope) throw new Error("連結または単体の仮定を明示してください。");
      if (!confirmed) throw new Error("発行体の新しい評価と、価格・株式基準の自己申告を確認してください。");
      const fields = selectFundamentalEarnings(bundle, field, route as "eps" | "net-income", sharesIndex < 0 ? undefined : sharesIndex);
      const next = createFundamentalValuation(fields, { issuerCik: selectedEvidence.issuerCik, ticker: selectedEvidence.ticker, asOf, cutoff, price: price.trim() ? Number(price) : NaN, currency: "USD", shareClass, splitBasis, scope, manualCopy });
      onImport(next); setFailed(false); setMessage(manualCopy ? "元観測を保持して自己仮定の評価を作りました。価格と基準は利用者の仮定で、過去PIT・実株価の保証はありません。" : "観測の由来を維持して新しい評価を作りました。不明/不一致があれば結果は適用不可です。");
    } catch (e) { setFailed(true); setMessage(e instanceof Error ? e.message : "取り込めません。"); }
  };
  const download = () => {
    if (!bundle) return;
    try {
      const body = serializeFundamentalFile(bundle, format);
      const url = URL.createObjectURL(new Blob([body], { type: format === "json" ? "application/json" : "text/csv" }));
      const link = document.createElement("a"); link.href = url; link.download = `fundamental-observations.${format}`; link.click(); URL.revokeObjectURL(url);
      setFailed(false); setMessage("同じ読込上限で検証した観測ファイルを書き出しました。CSVは観測単位、被覆や警告の保存にはJSONを使ってください。");
    } catch (e) { setFailed(true); setMessage(e instanceof Error ? e.message : "書き出せません。"); }
  };
  return <section id="fundamentals" aria-label="財務観測の取り込み" className="space-y-4 rounded-xl border border-blue-200 bg-white p-4 sm:p-6">
    <h2 className="text-lg font-bold">財務の観測値を確認して評価へ取り込む</h2>
    <p className="text-sm leading-6 text-slate-600">SECの米国2社の年次財務、または利用権限のあるUSD・US-GAAPのCSV/JSONを使えます。価格は取得しません。SECで取得できた事実と、公開時刻・株式基準が揃って評価に使えることは別です。日本株、配当実績、同業種ランキングは対象外です。</p>
    <div className="flex flex-wrap items-end gap-3"><label className="text-sm">SEC接続先<select aria-label="SEC接続先" className={input} value={ticker} onChange={(e) => { begin(); setTicker(e.target.value); setMessage("接続先を変更しました。新しい発行体の財務を取得してください。"); }}>{SEC_COMPANIES.map((c) => <option key={c.cik}>{c.ticker}</option>)}</select></label><button className={button} disabled={busy} onClick={fetchSEC}>{busy ? "財務を取得中…" : "SECの財務を取得"}</button>{busy && <button className={button} onClick={() => { generation.current++; controller.current?.abort(); setBusy(false); setMessage("取得表示を中止しました。サーバーで開始済みの共有取得はキャッシュ用に完了する場合があります。"); }}>取得表示を中止</button>}<a href="#fundamental-local" className="text-sm text-blue-700 underline">ファイルから取り込む</a></div>
    <details id="fundamental-local"><summary className="cursor-pointer text-sm font-semibold text-blue-700">権限のあるCSV/JSONを端末内で検証</summary><div className="mt-3 space-y-3"><p className="text-xs leading-6">ファイル本文・貼付内容は端末内だけで解析し、サーバーへ送信しません。JSONはversion 1の観測bundle。CSVは発行体・指標・原数値・会計期間・公開時点・出典を別々の列に持つ表です。下の架空テンプレートを表計算ソフトへ取り込み、正当な資料の値に置き換えてください。CIKは先頭の0を含む10桁の文字列です。余分な列、欠損、不正な型・単位を拒否します。出典と利用権限の申告は未監査です。</p><a className="text-sm text-blue-700 underline" href="/templates/fundamental-observations.csv" download>CSVの架空テンプレートをダウンロード</a><p className="text-xs">原数値はrawValue、単位はrawUnit（USD/shares・USD・shares）。公開不明はpublishedAtを空欄。詳細は取り込みガイドで確認してください。</p><input aria-label="財務観測ファイル" type="file" accept=".json,.csv" onChange={file} className="block w-full text-xs" /><label className="block text-sm">貼付形式<select aria-label="財務貼付形式" className={input} value={format} onChange={(e) => setFormat(e.target.value as "json" | "csv")}><option value="json">JSON</option><option value="csv">CSV</option></select></label><textarea aria-label="財務観測の貼付" className={`${input} h-28 font-mono text-xs`} value={text} onChange={(e) => setText(e.target.value)} /><button className={button} onClick={() => local(text, format)}>観測ファイルを検証</button></div></details>
    {message && <p role={failed ? "alert" : "status"} className={`rounded-lg p-3 text-sm ${failed ? "bg-red-50 text-red-800" : "bg-blue-50 text-blue-900"}`}>{message}</p>}
    {bundle && <div className="space-y-3"><p className="text-xs leading-6">取得/申告時点 {bundle.retrievedAt} / {bundle.provider} / 受信 {bundle.coverage.received}、除外 {bundle.coverage.excluded}、保持 {bundle.observations.length} / 上限制限 {bundle.coverage.truncated ? "あり" : "なし"} / 最近の提出履歴のみ {bundle.coverage.recentSubmissionsOnly ? "はい" : "ファイル申告"} / 完全な訂正前履歴なし</p>{bundle.issues.map((issue, i) => <p className="text-xs text-amber-900" key={i}>{issue}</p>)}<button className={button} onClick={download}>観測を{format.toUpperCase()}で書出す</button>
      {!bundle.observations.length ? <p>取り込める年次観測はありません。欠損を0で補っていません。</p> : <>
        <label className="block text-sm">評価経路<select aria-label="財務評価経路" className={input} value={route} onChange={(e) => { setRoute(e.target.value); setSharesIndex(-1); setConfirmed(false); const i = bundle.observations.findIndex((f) => evidence(f).metric === (e.target.value === "eps" ? "diluted-eps" : "net-income")); setSelected(i); }}><option value="eps">希薄化後EPS</option><option value="net-income">純利益と希薄化後期中加重平均株式数</option></select></label>
        <label className="block min-w-0 text-sm">個別の年次観測（再掲・訂正を別々に保持）<select aria-label="年次観測" className={input} value={selected} onChange={(e) => { setSelected(Number(e.target.value)); setSharesIndex(-1); setConfirmed(false); }}><option value={-1}>選択してください</option>{bundle.observations.map((f, i) => { const e = evidence(f); return e.metric === (route === "eps" ? "diluted-eps" : "net-income") ? <option key={i} value={i}>{e.ticker} / {e.fiscalPeriodStart}〜{e.fiscalPeriodEnd} / {f.value} / 提出{e.filedDate} / {e.accession} / 取得 {f.provenance.observation!.retrievedAt} / #{i + 1}</option> : null; })}</select></label>
        {shareCandidates.length > 1 && <label className="block min-w-0 text-sm">同値を含む株数候補を出典・取得時点で選ぶ<select aria-label="対応する株数観測" className={input} value={sharesIndex} onChange={(e) => { setSharesIndex(Number(e.target.value)); setConfirmed(false); }}><option value={-1}>株数の観測を明示選択してください</option>{shareCandidates.map(({ candidate, index }) => <option key={index} value={index}>{candidate.value} 百万株 / 取得 {candidate.provenance.observation!.retrievedAt} / {candidate.provenance.observation!.provider} / #{index + 1}</option>)}</select></label>}
        {shareCandidates.some(({ index }) => index === sharesIndex) && bundle && <p aria-label="選択株数の出典" className="break-all rounded-lg bg-slate-50 p-3 text-xs leading-6">選択した株数原観測: {evidence(bundle.observations[sharesIndex]).rawValue} {evidence(bundle.observations[sharesIndex]).rawUnit} → {bundle.observations[sharesIndex].value} 百万株 / 公開 {bundle.observations[sharesIndex].provenance.observation!.publishedAt ?? "不明"} / 取得 {bundle.observations[sharesIndex].provenance.observation!.retrievedAt} / <a className="text-blue-700 underline" href={bundle.observations[sharesIndex].provenance.observation!.sourceUrl} target="_blank" rel="noreferrer">株数の出典</a></p>}
        {field && selectedEvidence && <><dl className="break-all rounded-lg bg-slate-50 p-3 text-xs leading-6"><dt>原観測と出典</dt><dd>{selectedEvidence.issuerName} / {selectedEvidence.ticker} / CIK {selectedEvidence.issuerCik} / {METRICS[selectedEvidence.metric].label}: {selectedEvidence.rawValue} {selectedEvidence.rawUnit} → {field.value} {field.provenance.unit}</dd><dd>{selectedEvidence.periodDays}日 / {field.provenance.accountingStandard} / 連結範囲 {field.provenance.reportingScope ?? "不明"} / 株式種類 {field.provenance.shareClass ?? "不明"} / 分割基準 {field.provenance.splitBasis ?? "不明"}</dd><dd>公開 {field.provenance.observation!.publishedAt ?? "不明（受付時刻で代用しない）"} / 受付 {selectedEvidence.acceptedAt ?? "未照合"} / 提出 {selectedEvidence.filedDate} / {selectedEvidence.revision}</dd><dd><a className="text-blue-700 underline" href={field.provenance.observation!.sourceUrl} target="_blank" rel="noreferrer">提出書類の出典</a> / <a className="text-blue-700 underline" href={selectedEvidence.apiUrl} target="_blank" rel="noreferrer">原API</a></dd><dd>利用権限: {selectedEvidence.license}</dd></dl>
          <div className="grid gap-3 sm:grid-cols-2"><label className="text-sm">財務評価の予測起点<input aria-label="財務評価の予測起点" type="date" className={input} value={asOf} onChange={(e) => setAsOf(e.target.value)} /></label><label className="text-sm">財務評価の知識時点<input aria-label="財務評価の知識時点" className={input} value={cutoff} onChange={(e) => setCutoff(e.target.value)} /></label><label className="text-sm">{selectedEvidence.ticker}の仮定価格（USD/株）<input aria-label="財務評価の仮定価格" type="number" step="any" className={input} value={price} onChange={(e) => setPrice(e.target.value)} /></label><label className="text-sm">価格と利益の株式種類<input aria-label="財務評価の株式種類" className={input} value={shareClass} onChange={(e) => setShareClass(e.target.value)} /></label><label className="text-sm">価格と利益の分割基準<input aria-label="財務評価の分割基準" className={input} value={splitBasis} onChange={(e) => setSplitBasis(e.target.value)} /></label><label className="text-sm">仮定にする連結範囲<select aria-label="財務評価の連結範囲" className={input} value={scope} onChange={(e) => setScope(e.target.value as typeof scope)}><option value="">明示してください</option><option value="consolidated">連結</option><option value="standalone">単体</option></select></label></div>
          <button className={button} onClick={() => { const now = new Date().toISOString(); setAsOf(now.slice(0, 10)); setCutoff(now); }}>知識時点を現在へ更新</button>
          <label className="flex items-start gap-2 text-sm"><input aria-label="発行体の新規評価を確認" type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} /><span>{selectedEvidence.ticker} / CIK {selectedEvidence.issuerCik} の新しい評価を作ります。USDの価格は配当調整なしの仮定です。株式種類・分割基準・連結範囲は自己申告です。現在の評価は一時退避し、他社のデモ値とは結合しません。将来成長・倍率・配当性向は説明用初期仮定なので見直します。</span></label>
          <div className="flex flex-wrap gap-2"><button className={button} onClick={() => apply(false)}>観測のまま新しい評価へ</button><button className={button} onClick={() => apply(true)}>元観測を残し自己仮定へコピー</button></div><p className="text-xs leading-6 text-amber-900">公開不明のSEC値は観測のまま算出できません。自己仮定へのコピーは取得時点以降だけに限定します。未知の公開・株式基準は元観測に残ります。過去当時の知識や実株価の保証にはなりません。</p>
        </>}
      </>}
    </div>}
    <AnalysisGuide title="財務取り込みの意味・計算・時点と限界"><h3 className="font-semibold">観測値と単位</h3><p>EPSは希薄化後の一株当たり年次利益（USD/株）。純利益NはUSDを100万で割った百万USD、Sは希薄化後期中加重平均株式数を100万で割った百万株です。E=N/SはUSD/株となります。期末発行済株式数は使いません。原数値・原単位・変換方法・会計期間を保存します。例えば純利益100百万USD、期中株数20百万株ならE=5 USD/株です。開示EPSとNI/Sには丸めや分子の調整差があり、同じ値と断定しません。</p><h3 className="font-semibold">年次と時点</h3><p>年次は350〜371日、提出種別10-K/10-K/Aだけ。提出番号accessionは個別提出の識別子です。同じ期末の比較年度再掲・訂正を上書きしません。公開時刻publishedAt、受付acceptedAt、提出日filedDate、取得retrievedAtを分けます。受付から公開まで遅れるためSECの正確な公開時刻は不明です。公開既知の観測はpublishedAt≦知識時点、期末・提出日≦予測起点だけを使います。公開不明の自己仮定コピーはretrievedAt≦知識時点も必要で、過去PITの証明ではありません。</p><h3 className="font-semibold">提出と元観測の整合</h3><p>同じ提出番号の提出種別・提出日・既知の受付/公開が矛盾する資料や、同じ完全識別の指標で原数値が違う資料は取り込みません。同値の重複は保持し、複数の株数候補は出典・取得時点を見て明示選択します。自己仮定では値と理由付きの連結/株式基準を変えられますが、元の指標・単位・会計期間・提出・時点を書き換えることはできません。</p><h3 className="font-semibold">使い方と限界</h3><p>同じ発行体・期間・提出・通貨のEPSまたはNIとSを選び、仮定価格で新しい評価を作り、成長率とPERの感度を読みます。株式種類・分割基準・連結範囲が不明なら観測計算を止め、利用者が補うと元観測付きの自己仮定になります。例の成長率・配当性向・倍率は企業の観測値ではありません。前向き成績、配当健全性、業種比較、株価調整、訂正前・削除前の完全な履歴を提供しません。米国2社・3タグ・最大300観測の被覆で、日本株や指数の当時構成には拡張しません。</p></AnalysisGuide>
  </section>;
}
