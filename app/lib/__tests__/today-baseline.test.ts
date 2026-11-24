import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createTodayStore,
  getBaseline,
  getCash,
  getLog,
  saveBaseline,
  appendLog,
  setCash,
  PORTFOLIO_CASH_KEY,
  TODAY_BASELINE_KEY,
  TODAY_LOG_KEY,
  TODAY_LOG_LIMIT,
  TodayStorageError,
  type StorageLike,
} from "../today-baseline";
import { TODAY_BRIEF_VERSION, type TodayBaselineState, type TodayLogEntry } from "../today-types";

class MemoryStorage implements StorageLike {
  values = new Map<string, string>();
  writes = 0;
  failWrites = false;
  getItem(k: string) {
    return this.values.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    if (this.failWrites) throw new Error("quota");
    this.writes++;
    this.values.set(k, v);
  }
  removeItem(k: string) {
    this.writes++;
    this.values.delete(k);
  }
}

const NOW = new Date("2026-11-23T08:30:00.000Z");

const state = (): TodayBaselineState => ({
  decisionDate: "2026-11-24",
  holdingsKey: "8306.T:100:nisa-growth|8316.T:50:",
  tickers: {
    "8316.T": { holding: true, lit: ["volRatio", "dd60"] },
    "8306.T": { holding: false, lit: [] },
  },
  volStage: "high",
  corrStage: null,
  reviewTriggered: { b: "deadline", a: "suspected-change" },
});

const entry = (over: Partial<TodayLogEntry> = {}): TodayLogEntry => ({
  ackAt: "2026-11-23T08:30:00.000Z",
  decisionDate: "2026-11-24",
  verdict: "review",
  changes: [
    { kind: "derisk-holding", ticker: "8306.T", from: true, to: false },
    { kind: "vol-stage", from: "normal", to: "high" },
  ],
  action: "none",
  ...over,
});

test("基準: 保存して読める。ackAt は now から取り、集合は昇順に揃う", () => {
  const storage = new MemoryStorage();
  const store = createTodayStore(storage);
  assert.equal(store.getBaseline(), null);
  const saved = store.saveBaseline(state(), NOW);
  assert.equal(saved.version, 1);
  assert.equal(saved.briefVersion, TODAY_BRIEF_VERSION);
  assert.equal(saved.ackAt, "2026-11-23T08:30:00.000Z");
  assert.deepEqual(saved.tickers["8316.T"].lit, ["dd60", "volRatio"]);
  assert.deepEqual(saved.reviewTriggered, { a: "suspected-change", b: "deadline" });
  assert.deepEqual(Object.keys(saved.reviewTriggered), ["a", "b"]);
  assert.deepEqual(store.getBaseline(), saved);
  assert.deepEqual(createTodayStore(storage).getBaseline(), saved);
  assert.deepEqual(store.readBaseline(), { value: saved, error: null });
});

test("基準: 壊れた JSON・違う version・形の違う値は null で、例外にならず上書きもしない", () => {
  const good = JSON.parse(JSON.stringify(createTodayStore(new MemoryStorage()).saveBaseline(state(), NOW)));
  const cases: string[] = [
    "{not json",
    "null",
    "[]",
    "42",
    JSON.stringify({ ...good, version: 2 }),
    JSON.stringify({ ...good, ackAt: "昨日" }),
    JSON.stringify({ ...good, volStage: "medium" }),
    JSON.stringify(Object.fromEntries(Object.entries(good).filter(([k]) => k !== "corrStage"))),
    JSON.stringify({ ...good, tickers: { "8306.T": { holding: "yes", lit: [] } } }),
    JSON.stringify({ ...good, tickers: { "8306.T": { holding: true, lit: ["unknownLight"] } } }),
    JSON.stringify({ ...good, reviewTriggered: "a" }),
    // 旧形式（brief v1）: briefVersion が無い・reviewTriggered が id の配列
    JSON.stringify(Object.fromEntries(Object.entries(good).filter(([k]) => k !== "briefVersion"))),
    JSON.stringify({ ...good, reviewTriggered: ["a", "b"] }),
    JSON.stringify({ ...good, reviewTriggered: { a: "within" } }),
    JSON.stringify({ ...good, briefVersion: 1.5 }),
  ];
  for (const raw of cases) {
    const storage = new MemoryStorage();
    storage.values.set(TODAY_BASELINE_KEY, raw);
    const store = createTodayStore(storage);
    assert.equal(store.getBaseline(), null, raw);
    assert.ok(store.readBaseline().error, raw);
    assert.equal(storage.values.get(TODAY_BASELINE_KEY), raw, "読み出しで既存の値を書き換えない");
    assert.equal(storage.writes, 0);
  }
});

test("基準: 版の違う基準も読める（比較に使うかは計算層が決める）", () => {
  const storage = new MemoryStorage();
  const good = createTodayStore(new MemoryStorage()).saveBaseline(state(), NOW);
  storage.values.set(TODAY_BASELINE_KEY, JSON.stringify({ ...good, briefVersion: 1 }));
  assert.equal(createTodayStore(storage).getBaseline()!.briefVersion, 1);
});

test("基準: 読めない基準（旧形式）は黙って上書きしない。replaceUnreadable のときだけ置き換える", () => {
  const legacy = JSON.stringify({ version: 1, ackAt: NOW.toISOString(), ...state(), reviewTriggered: ["a"] });
  const storage = new MemoryStorage();
  storage.values.set(TODAY_BASELINE_KEY, legacy);
  const store = createTodayStore(storage);
  assert.ok(store.readBaseline().error);
  assert.throws(() => store.saveBaseline(state(), NOW), TodayStorageError);
  assert.equal(storage.values.get(TODAY_BASELINE_KEY), legacy);
  const saved = store.saveBaseline(state(), NOW, { replaceUnreadable: true });
  assert.deepEqual(store.getBaseline(), saved);
});

test("履歴: 旧形式の review-condition（from 無し）は from: null として読み、保存値は書き換えない", () => {
  const legacy = [entry({ changes: [{ kind: "review-condition", ticker: "8306.T", recordId: "r1", status: "deadline" } as unknown as TodayLogEntry["changes"][number]] })];
  const raw = JSON.stringify(legacy);
  const storage = new MemoryStorage();
  storage.values.set(TODAY_LOG_KEY, raw);
  const store = createTodayStore(storage);
  assert.deepEqual(store.getLog()[0].changes[0], { kind: "review-condition", ticker: "8306.T", recordId: "r1", status: "deadline", from: null });
  assert.equal(storage.values.get(TODAY_LOG_KEY), raw);
  assert.equal(store.appendLog(entry()).length, 2);
  // 新しい形は from を必須とする
  assert.throws(() => store.appendLog(entry({ changes: [{ kind: "review-condition", ticker: "8306.T", recordId: "r1", status: "deadline" } as unknown as TodayLogEntry["changes"][number]] })), TypeError);
});

test("基準: 形の不正な状態や不正な時刻は保存しない", () => {
  const storage = new MemoryStorage();
  const store = createTodayStore(storage);
  assert.throws(() => store.saveBaseline({ ...state(), volStage: "medium" } as unknown as TodayBaselineState, NOW), TypeError);
  assert.throws(() => store.saveBaseline(state(), new Date("invalid")), RangeError);
  assert.equal(storage.writes, 0);
});

test("履歴: 追記され、古い順に並ぶ。既存の項目は残る", () => {
  const storage = new MemoryStorage();
  const store = createTodayStore(storage);
  assert.deepEqual(store.getLog(), []);
  store.appendLog(entry());
  const after = store.appendLog(entry({ ackAt: "2026-11-24T08:30:00.000Z", verdict: "no-change", changes: [], action: "changed", note: "縮小を検討" }));
  assert.equal(after.length, 2);
  assert.equal(after[0].verdict, "review");
  assert.equal(after[1].note, "縮小を検討");
  assert.deepEqual(createTodayStore(storage).getLog(), after);
});

test("履歴: 上限を超えたら古い方から落とす", () => {
  const storage = new MemoryStorage();
  const many = Array.from({ length: TODAY_LOG_LIMIT }, (_, i) => entry({ note: `n${i}` }));
  storage.values.set(TODAY_LOG_KEY, JSON.stringify(many));
  const after = createTodayStore(storage).appendLog(entry({ note: "最新" }));
  assert.equal(after.length, TODAY_LOG_LIMIT);
  assert.equal(after[0].note, "n1");
  assert.equal(after.at(-1)!.note, "最新");
});

test("履歴: 壊れた値は空配列で読み、追記は例外にして既存の値を上書きしない", () => {
  for (const raw of ["{broken", JSON.stringify({ entries: [] }), JSON.stringify([entry(), { ...entry(), verdict: "maybe" }]), JSON.stringify([{ ...entry(), changes: [{ kind: "badge" }] }])]) {
    const storage = new MemoryStorage();
    storage.values.set(TODAY_LOG_KEY, raw);
    const store = createTodayStore(storage);
    assert.deepEqual(store.getLog(), [], raw);
    assert.ok(store.readLog().error, raw);
    assert.throws(() => store.appendLog(entry()), TodayStorageError);
    assert.equal(storage.values.get(TODAY_LOG_KEY), raw);
    assert.equal(storage.writes, 0);
  }
});

test("履歴: 形の不正な項目は追記しない", () => {
  const storage = new MemoryStorage();
  const store = createTodayStore(storage);
  assert.throws(() => store.appendLog({ ...entry(), action: "sold" } as unknown as TodayLogEntry), TypeError);
  assert.throws(() => store.appendLog({ ...entry(), changes: [{ kind: "vol-stage", from: "normal", to: "huge" }] } as unknown as TodayLogEntry), TypeError);
  assert.equal(storage.writes, 0);
});

test("現金: 保存して読める。null で未入力に戻る。0円は保存できる", () => {
  const storage = new MemoryStorage();
  const store = createTodayStore(storage);
  assert.equal(store.getCash(), null);
  assert.deepEqual(store.setCash(1_500_000, NOW), { yen: 1_500_000, updatedAt: "2026-11-23T08:30:00.000Z" });
  assert.deepEqual(store.getCash(), { yen: 1_500_000, updatedAt: "2026-11-23T08:30:00.000Z" });
  assert.deepEqual(store.setCash(0, NOW), { yen: 0, updatedAt: "2026-11-23T08:30:00.000Z" });
  assert.equal(store.setCash(null, NOW), null);
  assert.equal(store.getCash(), null);
  assert.equal(storage.values.has(PORTFOLIO_CASH_KEY), false);
});

test("現金: 負数・NaN・無限大は拒否し、既存の値を変えない", () => {
  const storage = new MemoryStorage();
  const store = createTodayStore(storage);
  store.setCash(100, NOW);
  const before = storage.values.get(PORTFOLIO_CASH_KEY);
  for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => store.setCash(bad, NOW), RangeError, String(bad));
  }
  assert.equal(storage.values.get(PORTFOLIO_CASH_KEY), before);
});

test("現金: 壊れた保存値・負数の保存値は null で読む", () => {
  for (const raw of ["oops", JSON.stringify({ yen: -5, updatedAt: NOW.toISOString() }), JSON.stringify({ yen: "100", updatedAt: NOW.toISOString() }), JSON.stringify({ yen: 100 })]) {
    const storage = new MemoryStorage();
    storage.values.set(PORTFOLIO_CASH_KEY, raw);
    assert.equal(createTodayStore(storage).getCash(), null, raw);
    assert.equal(storage.values.get(PORTFOLIO_CASH_KEY), raw);
  }
});

test("保存先が無い環境（SSR）: 読みは空、書きは何もしないで落ちない", () => {
  const store = createTodayStore(null);
  assert.equal(store.getBaseline(), null);
  assert.deepEqual(store.getLog(), []);
  assert.equal(store.getCash(), null);
  assert.equal(store.saveBaseline(state(), NOW).ackAt, NOW.toISOString());
  assert.equal(store.appendLog(entry()).length, 1);
  assert.equal(store.setCash(10, NOW)!.yen, 10);
  assert.equal(store.setCash(null, NOW), null);
  // node には window が無いので、既定の関数群も SSR として振る舞う。
  assert.equal(typeof (globalThis as { window?: unknown }).window, "undefined");
  assert.equal(getBaseline(), null);
  assert.deepEqual(getLog(), []);
  assert.equal(getCash(), null);
  assert.doesNotThrow(() => saveBaseline(state(), NOW));
  assert.doesNotThrow(() => appendLog(entry()));
  assert.doesNotThrow(() => setCash(1, NOW));
});

test("保存先の読み書きが例外を投げても読みは落ちず、書きは保存失敗として知らせる", () => {
  const throwing: StorageLike = {
    getItem() { throw new Error("SecurityError"); },
    setItem() { throw new Error("quota"); },
    removeItem() { throw new Error("SecurityError"); },
  };
  const store = createTodayStore(throwing);
  assert.equal(store.getBaseline(), null);
  assert.ok(store.readBaseline().error);
  assert.deepEqual(store.getLog(), []);
  assert.equal(store.getCash(), null);
  assert.throws(() => store.saveBaseline(state(), NOW), TodayStorageError);
  assert.throws(() => store.setCash(5, NOW), TodayStorageError);

  const full = new MemoryStorage();
  full.failWrites = true;
  assert.throws(() => createTodayStore(full).appendLog(entry()), TodayStorageError);
});

test("既存の /portfolio の差分基準のキーには触らない", () => {
  const storage = new MemoryStorage();
  storage.values.set("stock-analysis-portfolio-snapshot", "{\"savedAt\":1}");
  const store = createTodayStore(storage);
  store.saveBaseline(state(), NOW);
  store.appendLog(entry());
  store.setCash(1, NOW);
  assert.equal(storage.values.get("stock-analysis-portfolio-snapshot"), "{\"savedAt\":1}");
  assert.deepEqual([...storage.values.keys()].sort(), [PORTFOLIO_CASH_KEY, TODAY_BASELINE_KEY, TODAY_LOG_KEY, "stock-analysis-portfolio-snapshot"].sort());
});
