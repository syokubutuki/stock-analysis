import { isFundCode, yahooSymbolFromTicker } from "./instrument-resolver";
import type { StockData, PricePoint } from "./types";

/** Contract: docs/decision-value-contract.md. Dates are market-local YYYY-MM-DD. */
export const DECISION_CONTEXT_VERSION = 1;
export const HISTORICAL_BARS = { "1m": 21, "3m": 63, "6m": 126, "1y": 252, "2y": 504, "3y": 756, "5y": 1260, "10y": 2520 } as const;
export type HistoricalRange = keyof typeof HISTORICAL_BARS;
export const DECISION_MARKETS = {
  JP: { label: "日本（東京）", timeZone: "Asia/Tokyo" },
  US: { label: "米国（ニューヨーク）", timeZone: "America/New_York" },
  UTC: { label: "その他（UTC・日付解釈を要確認）", timeZone: "UTC" },
} as const;
export type DecisionMarket = keyof typeof DECISION_MARKETS;

export interface DecisionContext {
  version: 1;
  ticker: string;
  market: DecisionMarket;
  asOf: string;
  historicalRange: HistoricalRange;
  /** Total observed sessions from thesis origin, not a calendar duration. */
  horizon: number;
  thesisStart?: string;
  benchmark?: string;
  /** Simple return fraction in [-1, 0), e.g. -0.05 = -5%. */
  lossThreshold?: number;
}

export interface CohortSpec {
  id: string;
  kind: "same-instrument-history" | "same-time-cross-section" | "similar-past";
  unit: string;
  definition: string;
}
export interface Provenance {
  source: string;
  retrievedAt?: string;
  compositionAsOf?: string;
  limitations: string[];
  dataQuality?: StockData["dataQuality"];
}

export function marketToday(market: DecisionMarket, now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: DECISION_MARKETS[market].timeZone, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(now);
  const get = (type: string) => parts.find((part) => part.type === type)!.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export function isDecisionDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function defaultDecisionContext(now = new Date()): DecisionContext {
  return { version: 1, ticker: "7203.T", market: "JP", asOf: marketToday("JP", now), historicalRange: "10y", horizon: 10 };
}

export type DecisionValidation = { ok: true; context: DecisionContext } | { ok: false; errors: string[] };
const KEYS = ["v", "ticker", "market", "asOf", "historicalRange", "horizon", "thesisStart", "benchmark", "lossThreshold"] as const;

export function parseDecisionContext(params: URLSearchParams, now = new Date()): DecisionValidation {
  const defaults = defaultDecisionContext(now);
  const errors: string[] = [];
  for (const key of KEYS) if (params.getAll(key).length > 1) errors.push(`${key}が重複しています。`);
  if (params.has("v") && params.get("v") !== "1") errors.push("未対応の判断条件バージョンです。");
  const ticker = yahooSymbolFromTicker(params.get("ticker") ?? defaults.ticker);
  if (!ticker) errors.push("銘柄コードが不正です。");
  const rawMarket = params.get("market") ?? defaults.market;
  const market = Object.hasOwn(DECISION_MARKETS, rawMarket) ? rawMarket as DecisionMarket : null;
  if (!market) errors.push("日付を解釈する市場を選んでください。");
  const asOf = params.get("asOf") ?? marketToday(market ?? "JP", now);
  if (!isDecisionDate(asOf)) errors.push("判断日は実在するYYYY-MM-DDで指定してください。");
  else if (asOf > marketToday(market ?? "JP", now)) errors.push("未来の判断日は指定できません。");
  const rawRange = params.get("historicalRange") ?? defaults.historicalRange;
  const historicalRange = Object.hasOwn(HISTORICAL_BARS, rawRange) ? rawRange as HistoricalRange : null;
  if (!historicalRange) errors.push("表示履歴の範囲が不正です。");
  const rawHorizon = params.get("horizon") ?? String(defaults.horizon);
  const horizon = /^\d+$/.test(rawHorizon) ? Number(rawHorizon) : NaN;
  if (!Number.isInteger(horizon) || horizon < 1 || horizon > 2520) errors.push("総検討期間は1〜2520の整数で指定してください。");
  const thesisStart = params.get("thesisStart") ?? undefined;
  if (thesisStart !== undefined) {
    if (!isDecisionDate(thesisStart)) errors.push("仮説起点日は実在するYYYY-MM-DDで指定してください。");
    else if (thesisStart > asOf) errors.push("仮説起点日は判断日以前にしてください。");
  }
  const rawBenchmark = params.get("benchmark");
  const benchmark = rawBenchmark === null ? undefined : yahooSymbolFromTicker(rawBenchmark);
  if (rawBenchmark !== null && !benchmark) errors.push("ベンチマークの銘柄コードが不正です。");
  const rawLoss = params.get("lossThreshold");
  const lossThreshold = rawLoss === null ? undefined : rawLoss.trim() === "" ? NaN : Number(rawLoss);
  if (lossThreshold !== undefined && (!Number.isFinite(lossThreshold) || lossThreshold < -1 || lossThreshold >= 0)) errors.push("損失閾値は-1以上0未満の比率で指定してください（-0.05 = -5%）。");
  if (errors.length || !ticker || !market || !historicalRange) return { ok: false, errors };
  return { ok: true, context: { version: 1, ticker, market, asOf, historicalRange, horizon, ...(thesisStart !== undefined ? { thesisStart } : {}), ...(benchmark ? { benchmark } : {}), ...(lossThreshold !== undefined ? { lossThreshold } : {}) } };
}

export function serializeDecisionContext(context: DecisionContext): URLSearchParams {
  const params = new URLSearchParams({
    v: String(context.version), ticker: context.ticker, market: context.market, asOf: context.asOf,
    historicalRange: context.historicalRange, horizon: String(context.horizon),
  });
  if (context.thesisStart !== undefined) params.set("thesisStart", context.thesisStart);
  if (context.benchmark !== undefined) params.set("benchmark", context.benchmark);
  if (context.lossThreshold !== undefined) params.set("lossThreshold", String(context.lossThreshold));
  return params;
}

export function decisionHref(context: DecisionContext, path = "/decision"): string {
  return `${path}?${serializeDecisionContext(context)}`;
}

export interface DecisionBasis {
  /** All eligible closes, before the display window is applied. */
  eligiblePrices: PricePoint[];
  historyPrices: PricePoint[];
  lastCompleteDate: string;
  lastClose: number;
  currency: string;
  effectiveThesisStart: string | null;
  elapsed: number | null;
  remaining: number | null;
  excludedInvalidClose: number;
  capabilities: { close: true; openExecution: "unavailable" | "unverified" };
  notices: string[];
}
export type DecisionSnapshot = { ok: false; error: string } | {
  ok: true;
  basis: DecisionBasis;
  /** Current retrieval diagnostics, deliberately outside the as-of basis. */
  coverage: { receivedStart: string | null; receivedEnd: string | null; receivedCount: number; requestedBars: number; shortHistory: boolean };
  /** Retains the entire source object, including dataQuality and future metadata extensions. */
  source: StockData;
};

export function buildDecisionSnapshot(source: StockData, context: DecisionContext, now = new Date()): DecisionSnapshot {
  const validated = parseDecisionContext(serializeDecisionContext(context), now);
  if (!validated.ok) return { ok: false, error: validated.errors.join(" ") };
  if (yahooSymbolFromTicker(source.ticker) !== validated.context.ticker) return { ok: false, error: "取得銘柄と判断条件の銘柄が一致しません。" };
  const today = marketToday(context.market, now);
  const eligiblePrices: PricePoint[] = [];
  let previous = "";
  let excludedInvalidClose = 0;
  for (const price of source.prices) {
    if (!isDecisionDate(price.time)) return { ok: false, error: "日付が不正な価格行があります。" };
    // Inspect only information in the decision window: future order/values cannot change the basis.
    if (price.time > context.asOf || price.time >= today) continue;
    if (price.time <= previous) return { ok: false, error: "判断日以前の価格行に日付の重複または順序の不整合があります。" };
    previous = price.time;
    if (!Number.isFinite(price.close) || price.close <= 0) { excludedInvalidClose++; continue; }
    eligiblePrices.push(price);
  }
  if (!eligiblePrices.length) return { ok: false, error: "判断日以前に利用できる確定済み終値がありません。当日の足は終日除外します。判断日と実取得範囲を確認してください。" };
  const last = eligiblePrices[eligiblePrices.length - 1];
  const requestedBars = HISTORICAL_BARS[context.historicalRange];
  const historyPrices = eligiblePrices.slice(-requestedBars);
  const notices = [
    "日数は有効な終値の観測行で数えます。欠損と休場日は価格だけでは区別できず、完全な取引所営業日数ではありません。",
    "現地の当日足は閉場後も終日除外します。翌営業日の始値・約定価格はまだ未知です。",
    "現在のAPI応答にある修正済み履歴の切り出しです。当時の配信履歴・当時既知の調整値を再現したものではありません。",
    "配信行の日付が選択市場の現地日と一致することや、配信元の確定状態は未検証です。市場選択は日付の切り出し規則であり、取引所日付の保証ではありません。",
    "APIは古いキャッシュに退避する場合があり、取得日時・鮮度の情報は未提供です。最終行が市場の最新日とは保証しません。",
  ];
  if (last.time !== context.asOf) notices.push("判断日そのものの確定行がないため、その日以前の最新行を使います（休場・欠損・取得末尾・当日除外のいずれか）。");
  if (eligiblePrices.length < requestedBars) notices.push(`希望する最大${requestedBars}観測本に対し、利用できるのは${historyPrices.length}本です。APIの現在から最長10年という取得制約や上場日・欠損により履歴が短い可能性があります。`);
  if (excludedInvalidClose) notices.push(`判断日以前の終値が無効な${excludedInvalidClose}行を除外しました。0で補完していません。`);
  const start = context.thesisStart;
  let startIndex = eligiblePrices.length - 1;
  if (start) {
    startIndex = eligiblePrices.findLastIndex((price) => price.time <= start);
    if (startIndex < 0) notices.push("仮説起点が取得できた有効履歴より前のため、経過・残り日数は不明です。");
    else if (eligiblePrices[startIndex].time !== start) notices.push("仮説起点日に確定行がないため、起点をその日以前の最新観測行へ寄せました。");
  }
  const elapsed = startIndex < 0 ? null : eligiblePrices.length - 1 - startIndex;
  const remaining = elapsed === null ? null : Math.max(context.horizon - elapsed, 0);
  if (elapsed !== null && elapsed >= context.horizon) notices.push("総検討期間に達しています。残りは0日で、検討期間を自動延長しません。");
  const closeOnly = isFundCode(source.ticker) || eligiblePrices.every((price) => price.open === price.close && price.high === price.close && price.low === price.close && !(price.volume > 0));
  return {
    ok: true,
    basis: {
      eligiblePrices, historyPrices, lastCompleteDate: last.time, lastClose: last.close, currency: source.currency,
      effectiveThesisStart: startIndex < 0 ? null : eligiblePrices[startIndex].time, elapsed, remaining, excludedInvalidClose,
      capabilities: { close: true, openExecution: closeOnly ? "unavailable" : "unverified" }, notices,
    },
    coverage: { receivedStart: source.prices[0]?.time ?? null, receivedEnd: source.prices.at(-1)?.time ?? null, receivedCount: source.prices.length, requestedBars, shortHistory: eligiblePrices.length < requestedBars },
    source,
  };
}
