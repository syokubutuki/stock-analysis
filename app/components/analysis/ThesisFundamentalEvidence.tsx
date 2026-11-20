"use client";
import { useEffect, useRef, useState } from "react";
import { SEC_COMPANIES, METRICS, FUNDAMENTAL_FILE_BYTES, evidence, parseFundamentalFile, parseFundamentalJSON, type FundamentalBundle } from "../../lib/fundamental-data";
import { marketToday } from "../../lib/decision-context";
import type { DecisionRecord } from "../../lib/decision-records";

interface Props {
  record: DecisionRecord;
  onCite: (note: string) => void;
}

/** 追記時の資料。原判断が見た資料や前向きの成績には加えない。 */
export default function ThesisFundamentalEvidence({ record, onCite }: Props) {
  const { context } = record.input.frozen;
  const company = SEC_COMPANIES.find((entry) => entry.ticker === context.ticker);
  const [bundle, setBundle] = useState<FundamentalBundle | null>(null);
  const [fromFile, setFromFile] = useState(false);
  const [selected, setSelected] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  if (record.input.thesis.kind === "dividend") {
    return <p className="text-sm">この記録で確認したい配当額・権利日・支払日は、接続済みの財務データでは未確認です。</p>;
  }
  if (record.input.thesis.kind !== "growth") return null;
  if (context.market !== "US" || record.input.frozen.basis.currency !== "USD") return <p className="text-sm">{context.ticker} の判断に対応する年次財務は未接続です。この仮説の財務条件は未確認です。</p>;

  const issuer = company;
  async function load(file?: File) {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setBundle(null);
    setSelected("");
    setError("");
    try {
      let result: FundamentalBundle;
      if (file) {
        if (file.size > FUNDAMENTAL_FILE_BYTES) throw new Error("観測ファイルは1.8MB以下です。");
        if (!/\.(csv|json)$/i.test(file.name)) throw new Error("財務観測のCSVまたはJSONを選んでください。");
        result = parseFundamentalFile(await file.text(), /\.csv$/i.test(file.name) ? "csv" : "json");
      } else {
        if (!issuer) return;
        const response = await fetch(`/api/fundamentals?ticker=${encodeURIComponent(issuer.ticker)}`, { signal: controller.signal });
        if (!response.ok) throw new Error(`SEC財務の取得に失敗しました（HTTP ${response.status}）。`);
        const body = await response.json();
        result = parseFundamentalJSON(JSON.stringify(body.bundle ?? null));
        if (result.provider !== "SEC EDGAR") throw new Error("SEC開示の取得元を確認できません。");
      }
      const matching = result.observations.filter((field) => evidence(field).ticker === context.ticker);
      if ((!file && matching.length !== result.observations.length) || (!matching.length && result.observations.length)) throw new Error("開示の銘柄と判断記録が一致しません。");
      const ciks = new Set(matching.map((field) => evidence(field).issuerCik));
      if (ciks.size > 1 || (issuer && matching.length && !ciks.has(issuer.cik))) throw new Error("この銘柄の発行体を一意に照合できません。");
      if (!controller.signal.aborted) {
        setFromFile(!!file);
        setBundle({ ...result, observations: matching });
      }
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "開示を取得できませんでした。");
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const fields = bundle?.observations.filter((field) => evidence(field).metric !== "diluted-weighted-shares") ?? [];
  const field = selected === "" ? undefined : fields[Number(selected)];
  const e = field && evidence(field), o = field?.provenance.observation;
  const frozenAt = record.receipt?.serverFrozenAt;
  const knownByCutoff = o?.publishedAt && frozenAt &&
    Date.parse(o.publishedAt) <= Date.parse(frozenAt) &&
    marketToday(context.market, new Date(o.publishedAt)) <= context.asOf;
  const timing = !o?.publishedAt ? "公開時刻不明。判断時点での利用可否は未確認です。"
    : !frozenAt ? "サーバー受付時刻がなく、判断時点での利用可否は未確認です。"
    : knownByCutoff ? "公表は判断日・サーバー受付以前です。当時この資料を見たかは未確認です。"
    : "判断日または受付時刻より後に公表された資料です。";
  const details = e && o ? [
    `${fromFile ? "利用者ファイルの申告資料" : "SEC EDGAR"} / ${e.issuerName}（${e.ticker}・CIK ${e.issuerCik}）の${METRICS[e.metric].label} ${e.rawValue} ${e.rawUnit}`,
    `会計期間 ${e.fiscalPeriodStart}〜${e.fiscalPeriodEnd} / ${e.form} ${e.accession}`,
    `提出日 ${e.filedDate}、受付 ${e.acceptedAt ?? "不明"}、公表 ${o.publishedAt ?? "不明"}、取得 ${o.retrievedAt}`,
    timing,
  ].join("\n") : "";
  return <section className="min-w-0 space-y-2 rounded-lg border p-3 text-sm">
    <h3 className="font-semibold">利益成長の理由を開示と照合</h3>
    <p>年次の希薄化後EPSと純利益から、次に確認したい期間・提出書類を選べます。仮説を維持するかは追記欄に記録できます。</p>
    {issuer && <button type="button" className="text-blue-700 underline" disabled={busy} onClick={() => load()}>{`${issuer.ticker}の年次開示を取得`}</button>}
    <label className="block">手元の財務観測を開く（CSV・JSON）<input type="file" accept=".csv,.json" className="block w-full min-w-0 text-xs" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void load(file); }} /></label>
    {busy && <p role="status">開示を読み込んでいます…</p>}
    {error && <p role="alert">{error}</p>}
    {bundle && <>
      {fromFile && <p>ファイル記載の発行体・時刻・出典です。引用前に提出資料を確認してください。下書きに選んだ観測を、追記を保存するときに記録します。</p>}
      {bundle.issues.map((issue, index) => <p key={index} className="text-amber-800">{issue}</p>)}
      {fields.length === 0 ? <p>今回の取得に該当する年次利益の観測は0件です。</p> :
        <label className="block">参照する開示<select className="block w-full min-w-0 rounded border p-2" value={selected} onChange={(event) => setSelected(event.target.value)}>
          <option value="">期間・提出書類を選ぶ</option>
          {fields.map((item, index) => { const x = evidence(item); return <option key={index} value={index}>{x.fiscalPeriodEnd} / {METRICS[x.metric].label} / {x.form} {x.accession}</option>; })}
        </select></label>}
    </>}
    {e && o && <div className="space-y-2">
      <p className="break-words whitespace-pre-line">{details}</p>
      <a href={o.sourceUrl} target="_blank" rel="noreferrer" className="text-blue-700 underline">提出書類を開く</a>
      <button type="button" className="ml-3 text-blue-700 underline" onClick={() => onCite(`${details}\n${o.sourceUrl}`)}>この開示を追記の下書きに引用</button>
    </div>}
  </section>;
}

export function ThesisAmendmentNotes({ record }: { record: DecisionRecord }) {
  const [note, setNote] = useState("");
  const [message, setMessage] = useState("");
  function cite(citation: string) {
    const next = note.length ? `${note}\n\n${citation}` : citation;
    if (next.length > 4000) {
      setMessage("引用を含めると4,000文字を超えます。追記の下書きを短くしてください。");
      return;
    }
    setNote(next);
    setMessage("開示を下書きに追加しました。「点検・判断を追記」で保存できます。");
  }
  return <>
    <ThesisFundamentalEvidence record={record} onCite={cite} />
    {message && <p role="status" className="text-sm">{message}</p>}
    <label className="block text-sm">判断と根拠<textarea name="note" rows={3} maxLength={4000} required
      className="mt-1 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
      value={note} onChange={(event) => { setMessage(""); setNote(event.target.value); }} /></label>
  </>;
}
