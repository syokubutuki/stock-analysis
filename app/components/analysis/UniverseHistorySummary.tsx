"use client";
import { historyExitSummary, type HistorySelection, type ImportedUniverseHistory } from "../../lib/universe-history";

export default function UniverseHistorySummary({ imported, selection }: { imported: ImportedUniverseHistory; selection: HistorySelection }) {
  const { data } = imported, exits = historyExitSummary(data, selection);
  return <section className="space-y-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs leading-6" aria-label="取込構成の範囲と欠落">
    <h2 className="text-base font-bold">取込済み当時構成：{data.label}</h2>
    <p className="break-all">ファイル {imported.fileName} / 元データID {data.id} / 内容ID {imported.contentId}</p>
    <p>実効区間 [加入日, 除外日) / 選択基準日 {selection.date} / 市場 {data.market}。公表・訂正がこの市場の日末までに判明した版だけを使います。取得時刻は知識時点の代用にしません。</p>
    <p>出典 {data.source.name}：<span className="break-all">{data.source.url}</span><br />利用権の申告：{data.source.rights}<br />取得日時 {data.source.retrievedAt} / この端末への取込 {imported.importedAt}</p>
    <p>収録申告 {data.coverage.from}〜{data.coverage.to} / {data.coverage.completeness === "partial" ? "部分収録" : "完全収録という利用者の申告（未検証）"} / 想定会社数 {data.coverage.expectedCompanies ?? "不明"}。{data.coverage.notes}</p>
    <p>原本 {data.records.length}行 → 公表済み選択版 {selection.knownRecords.length}行 / 公表時点不明 {selection.unknownPublication}行 / 将来公表 {selection.futurePublication}行 / 同一意味の重複 {selection.duplicateRows}行。基準日の確定在籍 {selection.companyCount}会社（証券が一意な{selection.members.length}会社） / 証券・区間競合 {new Set(selection.exclusions.map((r) => r.companyId)).size}会社 / 在籍自体が不明 {selection.unknownCompanyIds.length}会社 / 現在のAPI価格対応不可 {selection.priceExclusions.length}会社。</p>
    {selection.outsideCoverage && <p role="alert" className="font-bold">基準日は収録申告範囲の外です。このファイルによる横断採用は0件です。現行集合へ戻しません。</p>}
    <p>既知の退場イベント（同じ会社・実効日で重複排除）：指数除外 {exits.counts["index-drop"]} / コード変更 {exits.counts["code-change"]} / 合併 {exits.counts.merger} / 倒産 {exits.counts.bankruptcy} / その他廃止 {exits.counts.delisted} / 取引停止 {exits.counts.suspended} / 理由不明 {exits.counts.unknown}。</p>
    <p>損益終端が必要な退場のうち、公表済み実値 {exits.documentedTerminal}件 / 終端不明 {exits.unknownTerminal}件（後日判明 {exits.laterTerminal}、対価の競合 {exits.conflictingTerminal}）。指数除外・コード変更・取得失敗を倒産として扱いません。終端の判明有無で当日の在籍を選別せず、実値もこの指標の価格足に合成しません。</p>
    <p className="font-semibold">実構成・廃止価格の自動接続はありません。構成の取込成功だけで生存者バイアスの解消とはいえません。在籍の真偽が競合する会社は確定分母に入れず別数で残し、別イベントで在籍が確定した同会社を二重には数えません。銘柄コードだけでは会社・証券や価格の対応を保証できず、対応根拠のない系列は不採用です。区間内のAPI価格だけを使い、加入前・再加入の空白・別コードで計算窓を補いません。</p>
    <details><summary className="cursor-pointer font-semibold">元ID・各時点・在籍区間と曖昧な行を確認</summary><div className="mt-2 max-h-80 overflow-auto"><table className="w-full text-left"><thead><tr><th className="p-2">元ID / 会社 / 証券</th><th>区間 / 理由</th><th>公表 / 訂正 / 対応根拠</th></tr></thead><tbody>{data.records.map((r) => <tr key={r.recordId} className="border-t"><td className="p-2">{r.recordId}<br />{r.companyId} / {r.securityId}<br />{r.ticker} {r.name}</td><td className="p-2 whitespace-nowrap">{r.from}〜{r.to ?? "継続"}<br />{r.reason}</td><td className="min-w-48 p-2">{r.publishedAt ?? "公表不明"}<br />訂正 {r.revisedAt ?? "なし"} / 版 {r.revision}<br />{r.priceIdentityBasis ?? "価格対応根拠なし"}<br />終端 {r.terminal.status}：{r.terminal.value ?? "不明"} {r.terminal.currency ?? ""} / {r.terminal.basis ?? "基準不明"} / {r.terminal.source ?? "出典不明"} / {r.terminal.publishedAt ?? "公表不明"}</td></tr>)}</tbody></table></div><ul className="mt-2">{[...selection.exclusions, ...selection.priceExclusions].map((r, i) => <li key={`${r.recordId}-${i}`}>{r.recordId} / {r.ticker}：{r.reason}</li>)}</ul></details>
  </section>;
}
