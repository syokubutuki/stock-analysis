"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import Link from "next/link";
import { decisionViewHref } from "../../lib/decision-navigation";
import {
  buildDecisionSnapshot, DECISION_MARKETS, defaultDecisionContext,
  HISTORICAL_BARS, parseDecisionContext, serializeDecisionContext, type DecisionValidation,
} from "../../lib/decision-context";
import type { StockData } from "../../lib/types";
import DataQualityNotice from "./DataQualityNotice";
import EvidenceSummary from "./EvidenceSummary";
import AnalysisGuide from "./AnalysisGuide";

const RANGE_LABELS = { "1m": "1か月", "3m": "3か月", "6m": "6か月", "1y": "1年", "2y": "2年", "3y": "3年", "5y": "5年", "10y": "10年" };
const inputClass = "mt-1 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900";
type FormValues = Record<string, string>;
function initialState() {
  const params = new URLSearchParams(window.location.search);
  const validation = parseDecisionContext(params);
  const defaults = serializeDecisionContext(validation.ok ? validation.context : defaultDecisionContext());
  const values = Object.fromEntries(defaults) as FormValues;
  for (const [key, value] of params) values[key] = value;
  return { values, validation };
}

export default function DecisionWorkspace() {
  const [initial] = useState(initialState);
  const [values, setValues] = useState(initial.values);
  const [validation, setValidation] = useState<DecisionValidation>(initial.validation);
  const [retry, setRetry] = useState(0);
  const [retrieval, setRetrieval] = useState<{ key: string; data?: StockData; error?: string } | null>(null);
  const context = validation.ok ? validation.context : null;
  const ticker = context?.ticker ?? null;
  const requestKey = `${ticker}|${retry}`;

  useEffect(() => {
    if (!ticker) return;
    const controller = new AbortController();
    fetch(`/api/stock?ticker=${encodeURIComponent(ticker)}&range=10y`, { signal: controller.signal })
      .then(async (response) => {
        const json = await response.json();
        if (!response.ok) throw new Error(json.error || "価格を取得できませんでした。");
        if (!json || !Array.isArray(json.prices)) throw new Error("取得データの形式が不正です。");
        if (!controller.signal.aborted) setRetrieval({ key: requestKey, data: json });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setRetrieval({ key: requestKey, error: error instanceof Error ? error.message : "通信に失敗しました。" });
      });
    return () => controller.abort();
  }, [ticker, requestKey]);

  useEffect(() => {
    const restore = () => {
      const restored = initialState();
      setValues(restored.values);
      setValidation(restored.validation);
    };
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);

  const data = retrieval?.key === requestKey ? retrieval.data : undefined;
  const error = retrieval?.key === requestKey ? retrieval.error : undefined;
  const loading = !!ticker && retrieval?.key !== requestKey;
  const snapshot = useMemo(() => data && context ? buildDecisionSnapshot(data, context) : null, [data, context]);
  const set = (key: string, value: string) => setValues((previous) => ({ ...previous, [key]: value }));
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const params = new URLSearchParams();
    for (const [key, value] of new FormData(event.currentTarget)) params.set(key, String(value));
    for (const key of ["thesisStart", "benchmark", "lossThreshold"]) if (!params.get(key)) params.delete(key);
    const result = parseDecisionContext(params);
    setValidation(result);
    if (result.ok) window.history.pushState(null, "", decisionViewHref(result.context, values));
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-4">
          <Link href="/" className="text-sm font-semibold text-blue-700">株価構造分析へ戻る</Link>
          <Link href="/today" className="text-sm text-blue-700 underline underline-offset-2">今日の確認</Link>
          <span className="text-xs text-slate-500">口座・ウォッチリストの登録不要</span>
        </div>
      </header>
      <main className="mx-auto max-w-5xl space-y-6 px-4 py-8">
        <div>
          <p className="text-sm font-semibold text-blue-700">判断の条件をそろえる</p>
          <h1 className="mt-2 text-2xl font-bold sm:text-3xl">判断の入口</h1>
          <p className="mt-3 text-sm leading-7 text-slate-600">銘柄と判断時点を選び、その時点までに使える日足の範囲を確認します。条件を適用するとURLに保存され、再読込や共有で復元できます。</p>
        </div>
        <form onSubmit={submit} className="rounded-xl border border-slate-200 bg-white p-4 sm:p-6">
          <input type="hidden" name="v" value="1" />
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <label className="min-w-0 text-sm font-medium">銘柄コード
              <input name="ticker" className={inputClass} value={values.ticker ?? ""} onChange={(event) => set("ticker", event.target.value)} placeholder="7203.T / AAPL / 投信コード" required />
            </label>
            <label className="min-w-0 text-sm font-medium">日付を解釈する市場
              <select name="market" className={inputClass} value={values.market ?? ""} onChange={(event) => set("market", event.target.value)}>
                {!Object.hasOwn(DECISION_MARKETS, values.market ?? "") && <option value={values.market}>不正な市場: {values.market}</option>}
                {Object.entries(DECISION_MARKETS).map(([key, market]) => <option key={key} value={key}>{market.label}</option>)}
              </select>
            </label>
            <label className="min-w-0 text-sm font-medium">判断日（現地暦日）
              <input name="asOf" className={inputClass} type="date" value={values.asOf ?? ""} onChange={(event) => set("asOf", event.target.value)} required />
            </label>
            <label className="min-w-0 text-sm font-medium">表示履歴（年・月は相当期間）
              <select name="historicalRange" className={inputClass} value={values.historicalRange ?? ""} onChange={(event) => set("historicalRange", event.target.value)}>
                {!Object.hasOwn(HISTORICAL_BARS, values.historicalRange ?? "") && <option value={values.historicalRange}>不正な範囲: {values.historicalRange}</option>}
                {Object.entries(HISTORICAL_BARS).map(([key, bars]) => <option key={key} value={key}>{RANGE_LABELS[key as keyof typeof RANGE_LABELS]}相当・最大{bars}観測本</option>)}
              </select>
            </label>
            <label className="min-w-0 text-sm font-medium">総検討期間（観測営業日）
              <input name="horizon" className={inputClass} type="number" min="1" max="2520" step="1" value={values.horizon ?? ""} onChange={(event) => set("horizon", event.target.value)} required />
            </label>
            <label className="min-w-0 text-sm font-medium">仮説起点日（任意）
              <input name="thesisStart" className={inputClass} type="date" value={values.thesisStart ?? ""} onChange={(event) => set("thesisStart", event.target.value)} />
              <span className="mt-1 block text-xs font-normal text-slate-500">省略時は当日足を除いた最終利用日を起点とします。</span>
            </label>
            <label className="min-w-0 text-sm font-medium">ベンチマーク（任意）
              <input name="benchmark" className={inputClass} value={values.benchmark ?? ""} onChange={(event) => set("benchmark", event.target.value)} placeholder="^N225" />
              <span className="mt-1 block text-xs font-normal text-slate-500">条件として引き継ぎます。この入口では比較を計算しません。</span>
            </label>
            <label className="min-w-0 text-sm font-medium">損失閾値（任意・比率）
              <input name="lossThreshold" className={inputClass} type="number" min="-1" max="0" step="any" value={values.lossThreshold ?? ""} onChange={(event) => set("lossThreshold", event.target.value)} placeholder="-0.05 = -5%" />
            </label>
          </div>
          <p className="mt-4 text-xs leading-6 text-slate-600">市場は銘柄に合わせて選んでください。選択市場の日付で当日足を閉場後も終日除外します。配信行の日付自体が取引所現地日と一致するかは未検証です。表示履歴10年相当と、検討5営業日は別の期間です。</p>
          <button type="submit" className="mt-4 rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800">条件を適用してデータを確認</button>
        </form>

        {!validation.ok && <div role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950"><p className="font-semibold">条件を確認してください</p><ul className="mt-2 list-disc pl-5">{validation.errors.map((message) => <li key={message}>{message}</li>)}</ul></div>}
        {loading && <p role="status" className="rounded-lg bg-white p-4 text-sm">日足データを取得しています… {ticker}（/api/stock・最長10年）</p>}
        {error && <div role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm"><p>価格データを取得できませんでした：{error}</p><button type="button" className="mt-2 underline" onClick={() => setRetry((value) => value + 1)}>再取得する</button></div>}
        {data && context && <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 sm:p-6" aria-labelledby="decision-result">
          <h2 id="decision-result" className="text-lg font-bold">{data.name}（{context.ticker}）の利用可能な情報</h2>
          <p className="text-sm">適用中：判断日 {context.asOf} / {DECISION_MARKETS[context.market].label} / 表示履歴 {RANGE_LABELS[context.historicalRange]}相当 / 総検討期間 {context.horizon}観測営業日</p>
          <div className="rounded-lg bg-slate-50 p-3 text-xs leading-6">
            <strong>API応答の取得全体（鮮度不明）：</strong> {data.prices[0]?.time ?? "なし"}〜{data.prices.at(-1)?.time ?? "なし"}（{data.prices.length}本、API要求 range=10y）。
            この範囲・品質報告は取得全体の診断で、判断時点の基礎情報とは範囲が異なります。過去の判断日に十分な履歴があるとは限りません。APIは古いキャッシュを返す場合もあり、取得日時・配信確定状態は未提供です。
          </div>
          <DataQualityNotice report={data.dataQuality} />
          <Link className="inline-block text-xs text-blue-700 underline" href={`/?ticker=${encodeURIComponent(context.ticker)}&panel=data-quality`}>取得全体の価格データ品質の詳細を開く</Link>
          <p className="text-xs text-slate-600">取得全体の品質報告：{data.dataQuality ? `修復${data.dataQuality.repaired.length}区間・疑い${data.dataQuality.suspects.length}件・休場行除去${data.dataQuality.removedClosedDays?.length ?? 0}件` : "品質レポート未提供（正常と判定した意味ではありません）"}。</p>
          {snapshot && !snapshot.ok && <p role="alert" className="rounded bg-amber-50 p-3 text-sm text-amber-950">{snapshot.error}</p>}
          {snapshot?.ok && <>
            <dl className="grid gap-3 sm:grid-cols-2">
              <Result label="計算に使う最終日（当日足を除く）" value={snapshot.basis.lastCompleteDate} />
              <Result label="最終利用日の終値" value={`${snapshot.basis.lastClose.toLocaleString("ja-JP", { maximumFractionDigits: 4 })} ${snapshot.basis.currency}`} />
              <Result label="判断日までの表示履歴" value={`${snapshot.basis.historyPrices[0].time}〜${snapshot.basis.lastCompleteDate} / ${snapshot.basis.historyPrices.length}本（希望は最大${snapshot.coverage.requestedBars}本）`} />
              <Result label="経過・残り（観測営業日）" value={snapshot.basis.elapsed === null ? "経過不明・残り不明" : `経過${snapshot.basis.elapsed}日・残り${snapshot.basis.remaining}日 / 総検討${context.horizon}日`} />
              <Result label="実際の仮説起点" value={snapshot.basis.effectiveThesisStart ?? "取得前のため不明"} />
              <Result label="適用できる範囲" value={snapshot.basis.capabilities.openExecution === "unavailable" ? "終値の記述のみ。終値だけの系列・合成OHLCで始値約定は不可。" : "終値の記述。真の寄り・売買成立は未検証（約定可能性を保証しません）。"} />
            </dl>
            <ul className="list-disc space-y-2 pl-5 text-xs leading-6 text-slate-600">{snapshot.basis.notices.map((notice) => <li key={notice}>{notice}</li>)}</ul>
            <EvidenceSummary evidence={{
              method: "descriptive", statement: "取得した日足を判断日で切り、利用可能な終値と観測範囲を確認したものです。",
              period: { start: snapshot.basis.historyPrices[0].time, end: snapshot.basis.lastCompleteDate },
              modelVersion: "decision-context-v1",
              sample: { count: snapshot.basis.historyPrices.length, unit: "観測本", dependence: "連続日足は独立標本ではありません" },
              limitations: ["将来の収益や投資効果の検証結果ではありません。", "業績・財務・開示・投資家の保有状況は未取得です。価格だけで保有理由の妥当性は判定しません。"],
            }} />
            <p className="break-all text-xs"><a className="text-blue-700 underline" href={decisionViewHref(context, values)}>この条件のURL</a></p>
          </>}
        </section>}

        <section className="rounded-xl border border-slate-200 bg-white p-4 text-sm sm:p-6">
          {context && <nav aria-label="同じ判断条件で分析" className="mb-5 flex flex-wrap gap-x-5 gap-y-3 text-blue-700 underline">
            <Link href={decisionViewHref(context, values, "/decision/population")}>同銘柄の過去・同時点の銘柄群で現在地を比べる</Link>
            <Link href={decisionViewHref(context, values, "/decision/paths")}>類似局面の残り期間を見る</Link>
            <Link href={decisionViewHref(context, values, "/decision/compare")}>保有・縮小・待機を比べる</Link>
          </nav>}
          <nav aria-label="記録と長期の検討" className="mb-5 flex flex-wrap gap-x-5 gap-y-3 text-blue-700 underline">
            <Link href={context ? decisionViewHref(context, values, "/decision/theses") : "/decision/theses"}>保有理由と見直し条件を記録する</Link>
            <Link href="/decision/records">保存した判断を評価する</Link>
            <Link href="/planning">積立・取り崩しと資金不足を試算する</Link>
            <Link href="/valuation">株価が前提とする利益成長を逆算する</Link>
          </nav>
          <h2 className="font-semibold">使える既存分析へ</h2>
          <p className="mt-2 text-xs leading-6 text-slate-600">既存の詳細分析は銘柄だけを引き継ぎます。判断日や仮説起点は連動しないため、移動先で分析期間を指定してください。</p>
          <Link className="mt-3 inline-block text-blue-700 underline" href={`/?ticker=${encodeURIComponent(context?.ticker ?? "7203.T")}&panel=cond-nday-move`}>値動き条件別の将来分布・売買検証を開く</Link>
        </section>
        <AnalysisGuide title="判断日・履歴・検討期間の定義と限界">
          <div className="space-y-3 text-xs leading-7">
            <p>手法：現地の判断日以前で、現地の今日より前にある有効な終値を使います。Dを判断日、Tを現地今日、観測行の日付をdᵢとすると、対象は dᵢ ≤ D かつ dᵢ &lt; T、終値Cᵢが有限かつ正の行です。</p>
            <p>表示履歴：対象行の末尾から最大B本を表示します。Bは1か月相当21本、1年相当252本、10年相当2520本です。APIは現在から最長10年を取得するため、古い判断日の前に10年分を確保できる意味ではありません。</p>
            <p>仮説起点：指定日以前の最新の有効行を0日目とします。最終行の添字をj、起点行をi、総検討期間をHとすると、経過E = j − i、残りR = max(H − E, 0)。起点を取得できないときEとRは不明です。日数は観測行の差で、暦日ではありません。</p>
            <p>例：表示履歴を10年相当、総検討期間を10日、仮説起点から4観測日経過なら、残り6日です。総検討5日は履歴10年と独立に指定できます。起点なしなら経過0日・残りH日です。</p>
            <p>読み方・活用：最終利用日と実際の履歴範囲を確かめてから、同じ期間を前提に比較します。最終利用日の終値は既知でも、次の営業日の始値や約定価格は未知です。残り0日は期限到達を意味し、売却を指示しません。</p>
            <p>限界：休場・欠損・売買停止を価格だけでは識別できません。OHLCが同じ投信等の系列を真の寄り値として扱いません。現在の調整・価格修復を含む履歴のため、当時の情報を完全に復元する機能ではありません。</p>
          </div>
        </AnalysisGuide>
      </main>
    </div>
  );
}

function Result({ label, value }: { label: string; value: string }) {
  return <div className="min-w-0 rounded-lg border border-slate-200 p-3"><dt className="text-xs text-slate-500">{label}</dt><dd className="mt-2 break-words text-sm font-semibold">{value}</dd></div>;
}
