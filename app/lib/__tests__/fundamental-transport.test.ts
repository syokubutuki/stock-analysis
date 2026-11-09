import test from "node:test";
import assert from "node:assert/strict";
import { createSECReader } from "../fundamental-transport";
const limits = { intervalMs: 0, timeoutMs: 100, maxBytes: 40 };
const mock = (response: () => Response) => (async () => response()) as typeof fetch;
test("SEC transport: 宣言UA・非cache・リダイレクト拒否とJSON", async () => {
  let seen: RequestInit | undefined;
  const fetcher = (async (_url: unknown, init: RequestInit) => { seen = init; return new Response('{"value":5}'); }) as typeof fetch;
  assert.deepEqual(await createSECReader(fetcher, limits)("https://data.sec.gov/fixture"), { value: 5 });
  assert.match((seen!.headers as Record<string, string>)["User-Agent"], /stock-analysis-local/); assert.equal(seen!.cache, "no-store"); assert.equal(seen!.redirect, "error");
});
test("SEC transport: HTTP/巨大ヘッダ/巨大本文/不正JSON/本文欠損を制御", async () => {
  for (const response of [() => new Response('denied', { status: 403 }), () => new Response('{}', { headers: { 'content-length': '41' } }), () => new Response('日'.repeat(20)), () => new Response('<html>'), () => new Response(null)]) await assert.rejects(createSECReader(mock(response), limits)("https://data.sec.gov/fixture"));
});
test("SEC transport: timeout後もqueueが解放され次の部分取得が進む", async () => {
  let n = 0;
  const fetcher = (async (_url: unknown, init: RequestInit) => { if (n++ > 0) return new Response('{}'); return new Promise<Response>((_resolve, reject) => init.signal!.addEventListener('abort', () => reject(new Error('timeout')), { once: true })); }) as typeof fetch;
  const read = createSECReader(fetcher, { ...limits, timeoutMs: 10 });
  await assert.rejects(read('https://data.sec.gov/fixture'), /timeout/); assert.deepEqual(await read('https://data.sec.gov/fixture'), {});
});
