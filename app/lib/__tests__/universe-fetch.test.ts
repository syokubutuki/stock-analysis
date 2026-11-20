import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchUniverse } from "../universe-fetch";
import { getCached, getManyCached, type CachedPrices } from "../price-cache";
import { PRICE_PAYLOAD_VERSION } from "../chart-quote";
import { SANITIZER_VERSION } from "../price-sanity";

// Minimal asynchronous IndexedDB surface used by price-cache. No live service or extra dependency.
function fakeDatabase(records: Map<string, CachedPrices>): IDBFactory {
  const db = {
    close() {},
    transaction() {
      const transaction = {
        oncomplete: undefined as undefined | (() => void),
        objectStore() {
          return {
            get(key: string) { const req = { result: undefined as CachedPrices | undefined, onsuccess: undefined as undefined | (() => void) }; queueMicrotask(() => { req.result = records.get(key); req.onsuccess?.(); }); return req; },
            put(value: CachedPrices) { records.set(value.ticker, value); queueMicrotask(() => transaction.oncomplete?.()); },
          };
        },
      };
      return transaction;
    },
  };
  return { open() { const req = { result: db, onsuccess: undefined as undefined | (() => void) }; queueMicrotask(() => req.onsuccess?.()); return req; } } as unknown as IDBFactory;
}

test("ユニバース取得: L1/L2/network品質保持、TTL境界・失効・未来時刻・強制取得・旧API", async (t) => {
  let clock = 1000000;
  t.mock.method(Date, "now", () => clock);
  const prices = [{ time: "2026-10-01", open: 100, close: 100, high: 101, low: 99, volume: 100 }];
  const dataQuality = { repaired: [], suspects: [], removedClosedDays: [{ time: "2026-01-01", close: 100, reason: "固定テストの休場日" }] };
  const records = new Map<string, CachedPrices>();
  const original = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: fakeDatabase(records) });
  let requests = 0;
  t.mock.method(globalThis, "fetch", async () => { requests++; return new Response(JSON.stringify({ prices, dataQuality, name: "固定銘柄" }), { status: 200 }); });
  try {
    const first = (await fetchUniverse(["TTL-A"], { ttlMs: 100 }))["TTL-A"];
    assert.equal(first.cacheSource, "network"); assert.deepEqual(first.dataQuality, dataQuality);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(records.get("TTL-A")?.dataQuality, dataQuality);
    clock += 100;
    let fromCache = -1;
    const second = (await fetchUniverse(["TTL-A"], { ttlMs: 100, onProgress: (_d, _t, c) => { fromCache = c; } }))["TTL-A"];
    assert.equal(second.cacheSource, "memory"); assert.deepEqual(second.dataQuality, dataQuality); assert.equal(fromCache, 1); assert.equal(requests, 1);
    clock++;
    assert.equal((await fetchUniverse(["TTL-A"], { ttlMs: 100 }))["TTL-A"].cacheSource, "network"); assert.equal(requests, 2);
    const entry = { ticker: "TTL-B", name: "L2", prices, dataQuality, fetchedAt: clock, sanitizerVersion: SANITIZER_VERSION };
    records.set("OLD-SCHEMA", { ...entry, ticker: "OLD-SCHEMA" });
    assert.equal(await getCached("OLD-SCHEMA", 100), null);
    assert.deepEqual(await getManyCached(["OLD-SCHEMA"], 100), {});
    records.set("TTL-B", { ...entry, pricePayloadVersion: PRICE_PAYLOAD_VERSION });
    assert.equal((await fetchUniverse(["TTL-B"], { ttlMs: 100 }))["TTL-B"].cacheSource, "indexeddb");
    assert.deepEqual((await fetchUniverse(["TTL-B"]))["TTL-B"].dataQuality, dataQuality);
    assert.equal(requests, 2);
    await fetchUniverse(["TTL-B"], { forceRefresh: true }); assert.equal(requests, 3);
    // Both cache levels reject future timestamps and invalid TTLs; neither may stay alive indefinitely.
    clock -= 1;
    assert.equal((await fetchUniverse(["TTL-B"], { ttlMs: 100 }))["TTL-B"].cacheSource, "network");
    for (const ttlMs of [NaN, Infinity, -1]) assert.equal((await fetchUniverse(["TTL-B"], { ttlMs }))["TTL-B"].cacheSource, "network");
    records.set("INVALID", { ...entry, pricePayloadVersion: PRICE_PAYLOAD_VERSION, ticker: "INVALID", fetchedAt: NaN });
    records.set("FUTURE", { ...entry, pricePayloadVersion: PRICE_PAYLOAD_VERSION, ticker: "FUTURE", fetchedAt: clock + 1 });
    assert.equal(await getCached("INVALID", 100), null); assert.equal(await getCached("FUTURE", 100), null);
    assert.deepEqual(await getManyCached(["INVALID", "FUTURE"], 100), {});
    let progress = "";
    await fetchUniverse(["OLD-API"], (done, total) => { progress = `${done}/${total}`; }, new AbortController().signal);
    assert.equal(progress, "1/1");
  } finally {
    if (original) Object.defineProperty(globalThis, "indexedDB", original); else Reflect.deleteProperty(globalThis, "indexedDB");
  }
});

test("ユニバース取得: 最大4同時・キャンセルで新規開始を止め、失敗を0補完しない", async (t) => {
  let active = 0, maximum = 0, starts = 0;
  const controller = new AbortController();
  t.mock.method(globalThis, "fetch", async () => {
    active++; starts++; maximum = Math.max(maximum, active);
    await new Promise((resolve) => setTimeout(resolve, 10));
    active--; controller.abort();
    return new Response(JSON.stringify({ error: "固定503" }), { status: 503 });
  });
  const result = await fetchUniverse(Array.from({ length: 12 }, (_, i) => `CANCEL-${i}`), { signal: controller.signal, forceRefresh: true });
  assert.equal(maximum, 4); assert.equal(starts, 4); assert.equal(Object.keys(result).length, 4);
  for (const s of Object.values(result)) { assert.equal(s.error, "固定503"); assert.deepEqual(s.prices, []); }
  assert.deepEqual(await fetchUniverse(["CANCEL-NEW"], { signal: controller.signal }), {});
});
