// stock-range.ts（/api/stock の range の契約と Yahoo の URL の組み立て）。ネットワークには出ない。

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  chartUrl,
  FUND_RANGE_MONTHS,
  InvalidStockRangeError,
  LONG_HISTORY_PERIOD1,
  LONG_HISTORY_START,
  parseStockRange,
  STOCK_RANGES,
  unsupportedStockRange,
} from "../stock-range";

test("parseStockRange: 未指定は従来どおり 1y", () => {
  assert.equal(parseStockRange(null), "1y");
  assert.equal(parseStockRange(""), "1y");
});

test("parseStockRange: 既知の値はそのまま（long を含む）", () => {
  for (const r of STOCK_RANGES) assert.equal(parseStockRange(r), r);
  assert.equal(parseStockRange("long"), "long");
});

test("parseStockRange: 未知の値は黙って 1y にせずエラー（route は 400）", () => {
  for (const bad of ["max", "20y", "LONG", "10Y", " 10y"]) {
    assert.throws(() => parseStockRange(bad), (e: unknown) => e instanceof InvalidStockRangeError && e.status === 400 && e.message === "range が不正です", bad);
  }
});

test("chartUrl: long は period1=1136073600（2006-01-01 UTC）・period2=現在・interval=1d", () => {
  assert.equal(LONG_HISTORY_START, "2006-01-01");
  assert.equal(LONG_HISTORY_PERIOD1, 1136073600);
  const now = new Date("2026-11-24T03:00:00.000Z");
  const url = new URL(chartUrl("8306.T", "long", now));
  assert.equal(url.origin + url.pathname, "https://query1.finance.yahoo.com/v8/finance/chart/8306.T");
  assert.equal(url.searchParams.get("period1"), "1136073600");
  assert.equal(url.searchParams.get("period2"), String(Math.floor(now.getTime() / 1000)));
  assert.equal(url.searchParams.get("interval"), "1d");
  assert.equal(url.searchParams.get("range"), null, "long は range= を送らない");
});

test("chartUrl: 相対期間は従来どおり range=…&interval=1d", () => {
  assert.equal(chartUrl("^VIX", "10y", new Date()), "https://query1.finance.yahoo.com/v8/finance/chart/%5EVIX?range=10y&interval=1d");
});

test("unsupportedStockRange: 投信の long は 400、株式の long と投信の 10y は扱える", () => {
  assert.deepEqual(unsupportedStockRange("03311187", "long"), { status: 400, message: "投信の長期データは未対応です" });
  assert.equal(unsupportedStockRange("0331418A", "10y"), null);
  assert.equal(unsupportedStockRange("8306.T", "long"), null);
  // 月数表に long は無い（黙って別の期間にしない）。
  assert.ok(!Object.hasOwn(FUND_RANGE_MONTHS, "long"));
  assert.equal(FUND_RANGE_MONTHS["10y"], 120);
});
