"use client";
import { useEffect, useMemo, useState, type ChangeEvent } from "react";
import Link from "next/link";
import { defaultDecisionContext, parseDecisionContext } from "../../lib/decision-context";
import { decisionViewHref } from "../../lib/decision-navigation";
import { HISTORY_CSV_FIELDS, HISTORY_STORAGE_PREFIX, importUniverseHistory, originalHistoryBytes, selectHistoryMembership, type ImportedUniverseHistory } from "../../lib/universe-history";
import { UNIVERSE_HISTORY_TEMPLATE } from "../../lib/universe-history-template";
import { loadStoredUniverseHistory, storeUniverseHistory } from "../../hooks/useUniverseHistory";
import AnalysisGuide from "./AnalysisGuide";
import UniverseHistorySummary from "./UniverseHistorySummary";

function download(raw: string | Uint8Array, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([typeof raw === "string" ? raw : new Uint8Array(raw).buffer], { type }));
  const anchor = document.createElement("a"); anchor.href = url; anchor.download = name; anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function csvTemplate() {
  const d = UNIVERSE_HISTORY_TEMPLATE, r = d.records[0];
  const row = [d.id, d.label, d.market, d.source.name, d.source.url, d.source.rights, d.source.retrievedAt, d.coverage.from, d.coverage.to, d.coverage.completeness, "", d.coverage.notes, r.recordId, r.eventId, r.revision, r.companyId, r.securityId, r.ticker, r.name, r.from, "", r.reason, r.publishedAt, "", "", "unknown", "", "", "", "", ""];
  return [HISTORY_CSV_FIELDS, row].map((cells) => cells.map((v) => `"${String(v).replaceAll('"', '""')}"`).join(",")).join("\r\n");
}
export default function UniverseHistoryWorkspace() {
  const [view] = useState(() => {
    const params = new URLSearchParams(window.location.search), parsed = parseDecisionContext(params);
    return { context: parsed.ok ? parsed.context : defaultDecisionContext(), errors: parsed.ok ? [] : parsed.errors, values: Object.fromEntries(params) };
  });
  const [accepted, setAccepted] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [imports, setImports] = useState<ImportedUniverseHistory[]>([]), [selected, setSelected] = useState<ImportedUniverseHistory | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    Promise.resolve().then(async () => {
      const ids = Object.keys(localStorage).filter((key) => key.startsWith(HISTORY_STORAGE_PREFIX)).map((key) => key.slice(HISTORY_STORAGE_PREFIX.length));
      const all = await Promise.allSettled(ids.map(loadStoredUniverseHistory));
      if (active) setImports(all.flatMap((r) => r.status === "fulfilled" ? [r.value] : []));
    }).catch(() => { if (active) setError("この端末の保存領域を読めません。ブラウザ設定を確認してください。"); });
    return () => { active = false; };
  }, [revision]);
  const selection = useMemo(() => selected ? selectHistoryMembership(selected.data, view.context.asOf) : null, [selected, view.context.asOf]);
  const upload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]; event.target.value = "";
    if (!file) return;
    setBusy(true); setError("");
    try {
      if (!accepted) throw new Error("このファイルを端末内で分析する利用権を確認してください。");
      if (file.size > 2_000_000) throw new Error("ファイル上限は2MBです。");
      const format = file.name.toLowerCase().endsWith(".csv") ? "csv" : file.name.toLowerCase().endsWith(".json") ? "json" : null;
      if (!format) throw new Error("CSVまたはJSONを選んでください。");
      const imported = await importUniverseHistory(new Uint8Array(await file.arrayBuffer()), format, file.name);
      storeUniverseHistory(imported);
      setSelected(imported); setRevision((v) => v + 1);
    } catch (e) { setError(e instanceof Error ? e.message : "取込に失敗しました。"); }
    finally { setBusy(false); }
  };
  return <div className="min-h-screen bg-slate-50 text-slate-900"><main className="mx-auto min-w-0 max-w-5xl space-y-5 px-4 py-6 [overflow-wrap:anywhere]">
    <Link className="text-sm text-blue-700 underline" href={decisionViewHref(view.context, view.values, "/decision/population")}>比較母集団へ戻る</Link>
    <header><h1 className="text-2xl font-bold">当時構成のファイルを取り込む</h1><p className="mt-3 text-sm leading-7">利用権のあるCSV/JSONをこの端末で検証・保存します。構成の原本は送信しません。選択した会社のコードだけを日足APIへの取得要求に使います。別端末へは原本を持ち出して再取込してください。</p></header>
    {!!view.errors.length && <p role="alert">判断条件が不正です：{view.errors.join(" ")}</p>}
    <section className="space-y-3 rounded-xl border bg-white p-4 text-sm">
      <h2 className="font-bold">1. 原本の出典と利用権を確認</h2><p className="leading-7">当時の実構成・廃止価格の契約や自動接続はありません。公式ページの閲覧や現行マスターから、過去の完全な構成・交換対価・再配信権を推定しません。公表日時が不明な行も保存しますが、当時の比較には採用しません。</p>
      <label className="flex items-start gap-2"><input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} /><span>自分がこのファイルを端末内で分析する利用権を持ち、出典と収録範囲を記載したことを確認しました。</span></label>
      <label className="block">CSV / JSONファイル（UTF-8）<input type="file" accept=".json,.csv,application/json,text/csv" className="mt-2 block w-full text-sm" onChange={upload} disabled={!accepted || busy} /></label>
      {busy && <p role="status">原本と時点・identityを検証し、内容IDを計算しています…</p>}
      {error && <p role="alert" className="rounded bg-amber-50 p-3">{error} 既存の取込は置き換えていません。</p>}
      <p className="text-xs leading-6">保存はこのブラウザの構成データ領域です。判断記録とは別で、ファイル消去は凍結済み判断記録を変更しません。容量不足やブラウザ制限で保存できなければ利用リンクを追加しません。取込は実市場の被覆や価格の正しさを検証したという意味ではありません。</p>
    </section>
    <section className="space-y-3 rounded-xl border bg-white p-4 text-sm"><h2 className="font-bold">2. 形式と必要な情報</h2><p className="leading-7">会社ID・証券ID・元行IDを持ち、実効区間は加入日を含み除外日を含みません。同じ会社のコード変更は別区間・同じ会社IDで記載します。訂正はeventIdを保ちrevisionを増やし、revisedAtに訂正公開日時を記録してください。公表・取得・訂正日時は時差付きです。</p>
      <div className="flex flex-wrap gap-4 text-blue-700 underline"><button onClick={() => download(JSON.stringify(UNIVERSE_HISTORY_TEMPLATE, null, 2), "universe-template-fictional.json", "application/json")}>JSON雛形（架空）</button><button onClick={() => download(csvTemplate(), "universe-template-fictional.csv", "text/csv")}>CSV雛形（架空）</button></div>
      <p className="text-xs leading-6">雛形は架空の1会社で、実構成データではありません。UTF-8のみ対応し、BOMを含む原本バイトのSHA-256と再書き出しを保持します。その他の文字コードは拒否します。上限は2MB・4000行。priceIdentityBasisには原本の会社・証券・コード・価格対応を確認した根拠を記載します。不明ならnull/空欄のまま残し、価格比較には採用しません。終端がunknownならvalueはnull、documentedなら実値・通貨・株数/調整基準・出典・公開日時を記載します。日足価格列は取り込みません。</p>
    </section>
    <section className="space-y-3 rounded-xl border bg-white p-4 text-sm"><h2 className="font-bold">3. 保存済みファイルを選ぶ</h2>{!imports.length && <p role="status">保存済みファイルはありません。実データ未接続です。</p>}<ul className="space-y-3">{imports.map((item) => <li key={item.contentId} className="min-w-0 rounded border p-3"><button className="text-blue-700 underline" onClick={() => setSelected(item)}>{item.data.label} / {item.fileName}</button><p className="break-all text-xs">内容ID {item.contentId}</p><Link className="mt-2 inline-block text-blue-700 underline" href={decisionViewHref(view.context, { ...view.values, mode: "cross", composition: "imported", compositionId: item.contentId }, "/decision/population")}>この構成でS02を開く</Link><button className="ml-4 underline" onClick={() => { localStorage.removeItem(HISTORY_STORAGE_PREFIX + item.contentId); window.dispatchEvent(new Event("universe-history-changed")); if (selected?.contentId === item.contentId) setSelected(null); setRevision((v) => v + 1); }}>端末の構成ファイルを消去</button></li>)}</ul></section>
    {selected && selection && <><UniverseHistorySummary imported={selected} selection={selection} /><div className="flex flex-wrap gap-4 text-sm text-blue-700 underline"><button onClick={() => download(originalHistoryBytes(selected), selected.fileName, selected.format === "csv" ? "text/csv" : "application/json")}>元ファイルを書き出す</button><button onClick={() => download(JSON.stringify(selected.data, null, 2), "universe-normalized.json", "application/json")}>正規化したJSONを書き出す（内容IDは変わる）</button></div></>}
    <AnalysisGuide title="構成・知識時点・被覆の数式と限界"><div className="space-y-3 text-xs leading-7"><p>手法：会社は法人の同一性、証券は発行された株式等の同一性、銘柄コードは取引所・配信元の識別ラベルです。コードが同じでも会社が同じとは限りません。ここでは会社IDで1社1票とし、同じ日の異なる証券・重なる不一致区間は理由付きで不採用にします。</p><p>数式：判断日d、イベントeの版rの公表日p(e,r)、実効加入a(e,r)、実効除外b(e,r)とする。利用版L(e,d)=max&#123;r : p(e,r)≤d&#125;（初回・訂正の両公表が判明した版だけ）。会社cの在籍M(c,d)=1&#123;その利用版にa≤d&lt;bを満たす矛盾のない証券区間がある&#125;。b未指定は継続、p不明は候補不明で0とは断定しません。時差は選択市場の現地暦日に変換し日末を使います。取得時刻はこれらのpへ代入しません。</p><p>被覆：Nは取込により確認できた基準日在籍会社数、Eは自己会社数、FはAPI取得失敗数、Uは同日価格・計算窓・identityが不足した数、Aは採用数です。採用率=A/(N−E)（分母が正のときだけ）で、これは取込集合内の率です。市場全体の真の会社数Tが不明ならA/Tは不明です。想定会社数は原本の申告でありTの検証値ではありません。</p><p>例：1月加入・3月除外・7月再加入なら5月は在籍外です。7月の計算窓に2月の値を連結しません。倒産の最終対価が分からなくても当時の在籍を消さず、終端は未知として別表示します。−99%や合併損失0%は仮定しません。</p><p>読み方と活用：現行集合との順位差を、構成・取得・採用のどこで生じたか確認します。収録範囲内・公表済みでも価格がない銘柄は不採用の理由を残します。終端不明を除いて勝率だけをよくする集計は作りません。S03/S04は同じ銘柄の取得済み経路に限定し、横断経路や退場込み運用成績を追加していません。</p><p>限界：原本の利用権・完全性・identity対応は利用者の申告です。当時配信された修復前の価格や、未知の訂正履歴は再現しません。コード再利用が原本に見つかる場合、既存APIには証券IDを検証する機構がないため価格比較を拒否します。構成が正しくても廃止銘柄価格や交換対価が不足すれば生存者への偏りは残ります。</p></div></AnalysisGuide>
  </main></div>;
}
