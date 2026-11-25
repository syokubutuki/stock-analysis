// 配信元の取得時刻（StockData.sourceFetchedAt）と /api/stock?fresh=1 の契約（docs/today-screen-design.md §8.4）。
//
// stock-data.server.ts と app/api/stock/route.ts は `import "server-only"`・Runtime Cache・Next のリクエストに
// 依存して Node から直接は走らせられない（price-payload-rounding.test.ts と同じ事情）。ここではソースのテキストで
// 契約を固定する。実際の応答は確かめていない（それは本テストの限界）。

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const DATA = readFileSync(join(here, "..", "stock-data.server.ts"), "utf8");
const SOURCE = readFileSync(join(here, "..", "stock-source.server.ts"), "utf8");
const ROUTE = readFileSync(join(here, "..", "..", "api", "stock", "route.ts"), "utf8");

test("取得時刻は配信元へ要求を出す前に取り、応答に載せる", () => {
  assert.match(DATA, /const sourceFetchedAt = Date\.now\(\);\s*\n\s*const data = await fetchStockSource\(ticker, range\);/);
  assert.match(DATA, /: fixed\.report,\s*\n\s*sourceFetchedAt,/);
});

test("Runtime Cache から返すときは元の取得時刻のまま（旧いエントリは書き込み時刻で代える）", () => {
  const returns = DATA.match(/return (withSourceFetchedAt\(cached\)|cached\.data);/g) ?? [];
  assert.deepEqual(returns, ["return withSourceFetchedAt(cached);", "return withSourceFetchedAt(cached);"]);
  assert.match(DATA, /typeof entry\.data\.sourceFetchedAt === "number" \? entry\.data : \{ \.\.\.entry\.data, sourceFetchedAt: entry\.fetchedAt \}/);
});

test("fresh=1 は 20分の maxAgeMs で取り、CDN に載せない。fresh なしは従来どおり opts なし", () => {
  assert.match(ROUTE, /const FRESH_MAX_AGE_MS = 20 \* 60 \* 1000;/);
  assert.match(ROUTE, /const FRESH_HEADERS = \{ "Cache-Control": "private, no-store" \};/);
  assert.match(ROUTE, /getStockData\(ticker, range, \{ maxAgeMs: FRESH_MAX_AGE_MS \}\);\s*\n\s*return NextResponse\.json\(data, \{ headers: FRESH_HEADERS \}\);/);
  assert.match(ROUTE, /const data = await getStockData\(ticker, range\);/);
  assert.ok(!/FRESH_HEADERS = [^\n]*Vercel-CDN-Cache-Control/.test(ROUTE));
});

test("chart の応答を PricePoint にする前に、最終行の終値の補いを判定する（補えなければ pendingLastBar）", () => {
  assert.match(SOURCE, /const lastBar = resolveLastBarClose\(timestamps, rawQuote, rawAdjClose, meta, Date\.now\(\)\);/);
  assert.match(SOURCE, /lastBar\.kind === "filled"\s*\n\s*\? applyLastBarFill\(rawQuote, rawAdjClose, lastBar\)/);
  assert.match(SOURCE, /pendingLastBar: \{ time: labels\[lastBar\.index\] \}/);
  // 補ったことは修復の報告に載せる（補った行が残っているときだけ）。修復（repairPriceGlitches）は従来どおり後段で通る
  assert.match(DATA, /filledLastClose && deliveredLabels\.has\(data\.dataQuality\.filledLastClose\.time\)/);
  assert.match(DATA, /const fixed = repairPriceGlitches\(data\.prices, \{ ticker \}\);/);
});
