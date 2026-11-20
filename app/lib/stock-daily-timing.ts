import type { StockData } from "./types";

/** Raw upstream anchors, keyed by the unchanged delivered label, never by an array offset. */
export function chartDailyTiming(timestamps: readonly number[], labels: readonly string[], timezone: unknown, exchange: unknown, retrievedAt: string): StockData["dailyTiming"] {
  if (timezone !== "Asia/Tokyo" || exchange !== "JPX") return undefined;
  return { version: 1, source: "yahoo-chart", timezone, exchange, retrievedAt, sessions: timestamps.map((timestamp, i) => ({ label: labels[i], timestamp })).filter((row) => typeof row.label === "string" && Number.isFinite(row.timestamp)) };
}

/** Only the supported raw Tokyo opening anchor; this does not decide forward eligibility. */
export function tokyoDailySessionTimestamp(stock: StockData, date: string): number | null {
  const timing = stock.dailyTiming;
  if (!stock.ticker.endsWith(".T") || !timing || timing.version !== 1 || timing.source !== "yahoo-chart" || timing.timezone !== "Asia/Tokyo" || timing.exchange !== "JPX" || !Array.isArray(timing.sessions)) return null;
  const anchors = timing.sessions.filter((row) => row && row.label === date);
  const expected = Date.parse(`${date}T09:00:00+09:00`);
  return anchors.length === 1 && Number.isFinite(anchors[0].timestamp) && anchors[0].timestamp * 1000 === expected ? expected : null;
}
