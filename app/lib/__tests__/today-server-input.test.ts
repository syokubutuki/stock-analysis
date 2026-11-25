// today-server-input.server.ts（サーバーでの TodayInput の組み立て）の検証。合成データだけを使う。
import test from "node:test";
import assert from "node:assert/strict";
import { computeTodayBrief, holdingsKey } from "../today-brief";
import { buildServerTodayInput, createStockMemo } from "../today-server-input.server";
import type { StockData } from "../types";
import type { TodayPushSnapshotInput } from "../today-push-types";
import { asBaseline, held, makeInput, series, weekdaysEnding } from "./helpers/today";

const END = "2026-06-08";
const NOW = new Date("2026-06-09T03:00:00.000Z");
const TIMES = weekdaysEnding(620, END);
const DATA: Record<string, StockData> = {
  "^VIX": { ticker: "^VIX", name: "VIX", currency: "USD", prices: series(TIMES, 11, { vol: 0.05, drift: 0 }) },
  KRE: { ticker: "KRE", name: "KRE", currency: "USD", prices: series(TIMES, 12) },
  "^GSPC": { ticker: "^GSPC", name: "S&P 500", currency: "USD", prices: series(TIMES, 13) },
  "7203.T": { ticker: "7203.T", name: "トヨタ", currency: "JPY", prices: series(TIMES, 21) },
  "6758.T": { ticker: "6758.T", name: "ソニー", currency: "JPY", prices: series(TIMES, 22, { vol: 0.02 }) },
};
const SHARES = { "7203.T": 100, "6758.T": 300 };
const K = 0.0123; // 端末だけが知っている倍率

function fetcher(fail: Set<string> = new Set()) {
  const calls: string[] = [];
  const fn = async (t: string) => {
    calls.push(t);
    if (fail.has(t)) throw new Error("HTTP 429");
    const d = DATA[t];
    if (!d) throw new Error("not found");
    return structuredClone(d);
  };
  return { fn, calls };
}

/** 端末（実株数）の入力と、その基準。 */
function clientScene(flip = false) {
  const holdings = [held("7203.T", SHARES["7203.T"], "tokutei"), held("6758.T", SHARES["6758.T"], "nisa-growth")];
  const input = makeInput({ now: NOW, holdings, prices: { "7203.T": DATA["7203.T"].prices, "6758.T": DATA["6758.T"].prices }, vix: DATA["^VIX"].prices, kre: DATA.KRE.prices });
  const snap = computeTodayBrief(input).snapshot!;
  const baseline = asBaseline(snap);
  if (flip) baseline.tickers["7203.T"].holding = !baseline.tickers["7203.T"].holding;
  return { input: { ...input, baseline }, baseline };
}

function pushSnapshot(baseline: ReturnType<typeof clientScene>["baseline"]): TodayPushSnapshotInput {
  return {
    holdings: [{ ticker: "7203.T", relShares: SHARES["7203.T"] * K }, { ticker: "6758.T", relShares: SHARES["6758.T"] * K }],
    baseline: { ...baseline, holdingsKey: "" },
  };
}

test("相対株数で作った入力から、実株数で作った入力と同じ volStage・corrStage・verdict・changes が出る", async () => {
  for (const flip of [false, true]) {
    const c = clientScene(flip);
    const client = computeTodayBrief(c.input);
    const f = fetcher();
    const input = await buildServerTodayInput({ ownerId: "o", snapshot: pushSnapshot(c.baseline), now: NOW, deps: { stocks: createStockMemo(f.fn), listRecords: async () => [] } });
    const server = computeTodayBrief(input);
    assert.ok(client.volStage !== null && client.corrStage !== null, "前提: 段階が出る場面");
    assert.equal(server.volStage, client.volStage);
    assert.equal(server.corrStage, client.corrStage);
    assert.equal(server.verdict, client.verdict);
    assert.equal(server.verdict, flip ? "review" : "no-change");
    assert.deepEqual(server.changes, client.changes);
    assert.equal(server.decisionDate, client.decisionDate);
    assert.deepEqual(server.risk?.weights, client.risk?.weights, "構成比が一致する");
    assert.equal(server.holdingsChanged, false);
    assert.equal(input.cashYen, null);
    assert.ok(input.holdings.every((h) => h.account === null && h.kind === "held"));
    assert.equal(input.holdings[0].currency, "JPY");
    assert.equal(input.holdings[0].name, "トヨタ");
  }
});

test("holdingsKey はサーバーの holdings から作り直される（端末の空文字を使わない）", async () => {
  const c = clientScene();
  const input = await buildServerTodayInput({ ownerId: "o", snapshot: pushSnapshot(c.baseline), now: NOW, deps: { stocks: createStockMemo(fetcher().fn), listRecords: async () => [] } });
  assert.notEqual(input.baseline!.holdingsKey, "");
  assert.equal(input.baseline!.holdingsKey, holdingsKey(input.holdings));
  assert.ok(!input.baseline!.holdingsKey.includes(String(SHARES["7203.T"]) + ":"), "実株数は入らない");
});

test("取得失敗の銘柄は fetchErrors に入り undetermined。参照系列の失敗は benchmarkError。記録の失敗は records: null", async () => {
  const c = clientScene();
  const f = fetcher(new Set(["6758.T", "KRE"]));
  const input = await buildServerTodayInput({
    ownerId: "o", snapshot: pushSnapshot(c.baseline), now: NOW,
    deps: { stocks: createStockMemo(f.fn), listRecords: async () => { throw new Error("db down: secret"); } },
  });
  assert.deepEqual(Object.keys(input.fetchErrors), ["6758.T"]);
  assert.deepEqual(input.prices["6758.T"], []);
  assert.equal(input.benchmarkError, "KRE の取得に失敗しました");
  assert.deepEqual(input.kre, []);
  assert.equal(input.records, null);
  assert.ok(input.recordsError && !input.recordsError.includes("secret"));
  const b = computeTodayBrief(input);
  assert.equal(b.verdict, "undetermined");
  assert.ok(b.undeterminedReasons.some((r) => r.startsWith("6758.T: 価格を取得できませんでした")));
});

test("同じ ticker は所有者をまたいで1回だけ取りに行く。同時の取得は4本まで", async () => {
  let active = 0, peak = 0;
  const calls: string[] = [];
  const memo = createStockMemo(async (t) => {
    calls.push(t);
    active++; peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 5));
    active--;
    if (DATA[t]) return structuredClone(DATA[t]);
    return { ...structuredClone(DATA["7203.T"]), ticker: t };
  });
  const c = clientScene();
  const many: TodayPushSnapshotInput = { holdings: Array.from({ length: 10 }, (_, i) => ({ ticker: `${1000 + i}.T`, relShares: 1 })), baseline: { ...c.baseline, holdingsKey: "" } };
  const deps = { stocks: memo, listRecords: async () => [] };
  await Promise.all([
    buildServerTodayInput({ ownerId: "a", snapshot: pushSnapshot(c.baseline), now: NOW, deps }),
    buildServerTodayInput({ ownerId: "b", snapshot: pushSnapshot(c.baseline), now: NOW, deps }),
    buildServerTodayInput({ ownerId: "c", snapshot: many, now: NOW, deps }),
  ]);
  assert.equal(new Set(calls).size, calls.length, "同じ ticker を2回取りに行かない");
  assert.equal(calls.length, 2 + 3 + 10);
  assert.equal(memo.fetchCount, calls.length);
  assert.ok(peak <= 4, `同時 ${peak} 本`);
});

test("記録のある保有銘柄の StockData だけが stocks に入る（見送りは除く）", async () => {
  const c = clientScene();
  const rec = (ticker: string, choice: string) => ({ input: { id: `${ticker}-${choice}`, choice, frozen: { context: { ticker } } } }) as never;
  const input = await buildServerTodayInput({
    ownerId: "o", snapshot: pushSnapshot(c.baseline), now: NOW,
    deps: { stocks: createStockMemo(fetcher().fn), listRecords: async () => [rec("7203.T", "hold"), rec("6758.T", "defer"), rec("9999.T", "hold")] },
  });
  assert.deepEqual(Object.keys(input.stocks), ["7203.T"]);
});

test("relShares が 1e-9 倍・1e9 倍でも、構成比・段階・判定は実株数と一致する", async () => {
  const c = clientScene(true);
  const client = computeTodayBrief(c.input);
  for (const k of [1e-9 / 300, 1e9 / 100]) {
    const snap: TodayPushSnapshotInput = { holdings: [{ ticker: "7203.T", relShares: SHARES["7203.T"] * k }, { ticker: "6758.T", relShares: SHARES["6758.T"] * k }], baseline: { ...c.baseline, holdingsKey: "" } };
    const server = computeTodayBrief(await buildServerTodayInput({ ownerId: "o", snapshot: snap, now: NOW, deps: { stocks: createStockMemo(fetcher().fn), listRecords: async () => [] } }));
    assert.equal(server.verdict, client.verdict);
    assert.equal(server.volStage, client.volStage);
    assert.equal(server.corrStage, client.corrStage);
    for (const t of Object.keys(client.risk!.weights)) assert.ok(Math.abs(server.risk!.weights[t] - client.risk!.weights[t]) < 1e-12);
  }
});

test("cron の入力にも配信元の取得時刻が入り、確定前に取得された KRE の行は判定に使わない（端末と同じ計算層）", async () => {
  const c = clientScene();
  const POST = new Date("2026-06-08T22:00:00Z").getTime(); // NY 06-08 18:00（確定後）
  const PRE = new Date("2026-06-08T15:00:00Z").getTime(); // NY 06-08 11:00（取引時間中）
  const withTimes = (kreAt: number) => async (t: string) => ({ ...structuredClone(DATA[t]), sourceFetchedAt: t === "KRE" ? kreAt : POST });
  const okInput = await buildServerTodayInput({ ownerId: "o", snapshot: pushSnapshot(c.baseline), now: NOW, deps: { stocks: createStockMemo(withTimes(POST)), listRecords: async () => [] } });
  assert.deepEqual(okInput.sourceFetchedAt, { prices: { "7203.T": POST, "6758.T": POST }, vix: POST, kre: POST });
  assert.equal(computeTodayBrief(okInput).verdict, "no-change");
  const preInput = await buildServerTodayInput({ ownerId: "o", snapshot: pushSnapshot(c.baseline), now: NOW, deps: { stocks: createStockMemo(withTimes(PRE)), listRecords: async () => [] } });
  const b = computeTodayBrief(preInput);
  assert.equal(b.verdict, "undetermined");
  assert.ok(b.undeterminedReasons.some((r) => r.startsWith("KRE の価格は確定前に取得されたもの")), b.undeterminedReasons.join("/"));
  // 取得時刻の無い応答（旧いキャッシュ）は null で渡る（計算層は時計だけで判定する）
  const legacy = await buildServerTodayInput({ ownerId: "o", snapshot: pushSnapshot(c.baseline), now: NOW, deps: { stocks: createStockMemo(fetcher().fn), listRecords: async () => [] } });
  assert.deepEqual(legacy.sourceFetchedAt, { prices: { "7203.T": null, "6758.T": null }, vix: null, kre: null });
});

test("cron の入力にも休場の証人（^GSPC・終値が未配信の足）が入る。KRE の足が未配信なら休場とみなさない", async () => {
  const c = clientScene();
  const at = new Date("2026-06-09T01:05:00Z"); // 東京 06-09 10:05 = NY 06-08 21:05
  const drop = (d: StockData): StockData => ({ ...structuredClone(d), prices: d.prices.slice(0, -1) });
  const make = (opts: { kre: StockData; gspc?: StockData | "fail" }) => async (t: string) => {
    if (t === "KRE") return structuredClone(opts.kre);
    if (t === "^GSPC") { if (opts.gspc === "fail") throw new Error("HTTP 429"); return structuredClone(opts.gspc ?? DATA["^GSPC"]); }
    return structuredClone(DATA[t]);
  };
  const run = async (fn: (t: string) => Promise<StockData>) => buildServerTodayInput({ ownerId: "o", snapshot: pushSnapshot(c.baseline), now: at, deps: { stocks: createStockMemo(fn), listRecords: async () => [] } });

  const pending = await run(make({ kre: { ...drop(DATA.KRE), pendingLastBar: { time: END } } }));
  assert.equal(pending.pendingLastBar!.KRE, END);
  assert.equal(pending.gspc!.length, DATA["^GSPC"].prices.length);
  const b = computeTodayBrief(pending);
  assert.equal(b.usClosedAssumed, null);
  assert.deepEqual(b.undeterminedReasons, ["KRE の 6月8日 の終値がまだ配信されていません（米国は立会日です）"]);

  // 本当の休場の形（KRE も ^GSPC も行なし）なら休場とみなす
  const holiday = computeTodayBrief(await run(make({ kre: drop(DATA.KRE), gspc: drop(DATA["^GSPC"]) })));
  assert.deepEqual(holiday.usClosedAssumed, { date: END });

  // ^GSPC を取れなければ休場とみなさない。^GSPC の失敗は benchmarkError（判定を止める理由）には入れない
  const noWitness = await run(make({ kre: drop(DATA.KRE), gspc: "fail" }));
  assert.equal(noWitness.benchmarkError, null);
  assert.equal(noWitness.gspcError, "^GSPC の取得に失敗しました");
  const nb = computeTodayBrief(noWitness);
  assert.equal(nb.usClosedAssumed, null);
  assert.equal(nb.verdict, "undetermined");
  // 補った終値は lastCloseFills で画面（通知の判定）まで通る
  const filled = await run(make({ kre: { ...structuredClone(DATA.KRE), dataQuality: { repaired: [], suspects: [], filledLastClose: { time: END, close: 1 } } } }));
  assert.deepEqual(filled.lastCloseFills, [{ series: "KRE", time: END, close: 1 }]);
});
