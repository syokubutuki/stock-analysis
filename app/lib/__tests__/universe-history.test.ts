import assert from "node:assert/strict";
import { test } from "node:test";
import { applyConstituents, membersOn, membershipWindowOn, parseMembershipCsv } from "../constituents";
import { computeCrossSectional, DEFAULT_X_PARAMS } from "../cross-sectional-edge";
import { buildDecisionSnapshot, type DecisionContext } from "../decision-context";
import { decisionViewHref, populationViewParams } from "../decision-navigation";
import { buildHistoricalCrossPopulation } from "../decision-population";
import { HISTORY_CSV_FIELDS, historyExitSummary, importUniverseHistory, parseUniverseHistory, selectHistoryMembership, validateUniverseHistory, type ImportedUniverseHistory } from "../universe-history";
import type { PricePoint } from "../types";
import type { UniStock } from "../universe-fetch";
import { historyFixture, historyRecord } from "./fixtures/universe-history-fixture";

const date = "2026-08-20", now = new Date("2026-11-02T00:00:00Z");
const series = (ticker: string, count = 300): UniStock => ({ name: ticker, prices: Array.from({ length: count }, (_, i) => ({ time: new Date(Date.UTC(2025, 10, 1 + i)).toISOString().slice(0, 10), close: 100 + i, open: 100 + i, high: 100 + i, low: 100 + i, volume: 100 })) });
function imported(data = historyFixture()): ImportedUniverseHistory { return { data, raw: JSON.stringify(data), contentId: "a".repeat(64), format: "json", fileName: "same-name.json", importedAt: now.toISOString() }; }
const context: DecisionContext = { version: 1, ticker: "TARGET", market: "JP", asOf: date, historicalRange: "1y", horizon: 10 };
function snapshot() { const s = buildDecisionSnapshot({ ...series("TARGET"), ticker: "TARGET", currency: "JPY" }, context, now); if (!s.ok) throw Error(s.error); return s; }

test("S10固定在籍: 加入前・除外日・再加入gap・コード変更を半開区間で判定", () => {
  const data = historyFixture();
  assert.equal(validateUniverseHistory(data).errors.length, 0);
  const on = (d: string) => selectHistoryMembership(data, d).members.map((r) => r.ticker);
  assert.deepEqual(on("2026-02-28"), ["A", "B", "C", "D", "E", "F", "1111"]);
  assert.deepEqual(on("2026-03-01"), ["B", "C", "D", "E", "F", "1111"]);
  assert.deepEqual(on("2026-06-01"), ["D", "E", "F", "2222"]);
  assert.deepEqual(on("2026-07-01"), ["A", "D", "F", "2222"]);
  assert.equal(selectHistoryMembership(data, "2026-07-01").companyCount, 4);
  assert.deepEqual(on("2027-01-01"), []);
});

test("S10知識時点: 後日訂正を遡及せず、取得時刻で未知の公表を埋めない", () => {
  const first = historyRecord("old", { eventId: "event" });
  const correction = historyRecord("new", { eventId: "event", revision: 2, companyId: first.companyId, to: "2026-02-01", reason: "index-drop", revisedAt: "2026-06-01T15:30:00Z" });
  const data = historyFixture([first, correction, historyRecord("unknown", { publishedAt: null })]);
  assert.deepEqual(selectHistoryMembership(data, "2026-06-01").members.map((r) => r.recordId), ["old"]); // JST next day
  assert.deepEqual(selectHistoryMembership(data, "2026-06-02").members, []);
  assert.equal(selectHistoryMembership(data, date).unknownPublication, 1);
  assert.equal(selectHistoryMembership(data, "2026-05-01").futurePublication, 1);
});

test("S10公表/取得: 取得後の公表・訂正・終端は拒否、取得前公表の将来発効は受理", () => {
  for (const field of ["publishedAt", "revisedAt", "terminal"] as const) {
    const row = historyRecord("A");
    const data = historyFixture([row]); data.source.retrievedAt = "2026-01-01T00:00:00Z";
    if (field === "publishedAt") row.publishedAt = "2026-06-01T00:00:00Z";
    else if (field === "revisedAt") { row.revision = 2; row.revisedAt = "2026-06-01T00:00:00Z"; }
    else row.terminal = { status: "documented", value: 0, currency: "JPY", basis: "株あたり", source: "urn:fixture", publishedAt: "2026-06-01T00:00:00Z" };
    assert.match(validateUniverseHistory(data).errors.join(" "), /取得日時より後/);
  }
  const data = historyFixture([historyRecord("A", { from: "2026-07-01" })]); data.source.retrievedAt = "2026-01-01T00:00:00Z";
  assert.equal(validateUniverseHistory(data).errors.length, 0);
});

test("S10退場: 倒産・合併・指数除外・停止・実値不明と後日対価を区別", () => {
  const data = historyFixture(), selection = selectHistoryMembership(data, "2026-06-01");
  const summary = historyExitSummary(data, selection);
  assert.deepEqual(summary, { counts: { active: 0, "index-drop": 1, "code-change": 1, merger: 1, bankruptcy: 1, delisted: 0, suspended: 0, unknown: 0 }, unknownTerminal: 2, documentedTerminal: 0, laterTerminal: 1, conflictingTerminal: 0 });
  assert.equal(historyExitSummary(data, selectHistoryMembership(data, date)).documentedTerminal, 1);
  const changed = structuredClone(data); changed.records.find((r) => r.recordId === "B")!.terminal = { status: "documented", value: 0, currency: "JPY", basis: "旧株あたり", source: "urn:fixture", publishedAt: "2026-10-01T00:00:00Z" };
  assert.deepEqual(selectHistoryMembership(changed, "2026-04-01").members.map((r) => r.recordId), selectHistoryMembership(data, "2026-04-01").members.map((r) => r.recordId));
});

test("S10重複: 同一意味だけ重複排除、重複区間・二証券は会社数を保持して価格不採用", () => {
  const a = historyRecord("a", { companyId: "A", ticker: "A", securityId: "A-share" });
  const duplicate = { ...a, recordId: "dup", eventId: "dup" };
  const same = selectHistoryMembership(historyFixture([a, duplicate]), date);
  assert.equal(same.members.length, 1); assert.equal(same.companyCount, 1); assert.equal(same.duplicateRows, 1);
  for (const patch of [{ from: "2026-02-01" }, { ticker: "B", securityId: "other" }]) {
    const selection = selectHistoryMembership(historyFixture([a, { ...duplicate, ...patch }]), date);
    assert.equal(selection.companyCount, 1); assert.equal(selection.members.length, 0); assert.equal(selection.exclusions.length, 2);
    const result = buildHistoricalCrossPopulation(snapshot(), context, "return-5", -5, imported(historyFixture([a, { ...duplicate, ...patch }])), selection, {}, now);
    assert.deepEqual(result.counts, { candidates: 1, selfExcluded: 0, excluded: 1, adopted: 0 });
  }
});

test("S10対価競合は未知を開示し、対価判明の有無で当日の在籍を選別しない", () => {
  const a = historyRecord("a", { ticker: "A", companyId: "A", securityId: "A-share", to: "2026-09-01", reason: "merger" });
  const b = { ...a, recordId: "b", eventId: "b", terminal: { status: "documented" as const, value: 0, currency: "JPY", basis: "株あたり", source: "urn:fixture", publishedAt: "2026-10-01T00:00:00Z" } };
  const data = historyFixture([a, b]);
  assert.equal(selectHistoryMembership(data, date).members.length, 1);
  const summary = historyExitSummary(data, selectHistoryMembership(data, "2026-10-20"));
  assert.equal(summary.counts.merger, 1); assert.equal(summary.conflictingTerminal, 1); assert.equal(summary.unknownTerminal, 1);
});

test("S10コード再利用: 後日の別証券は過去の在籍を消さず、現在APIの照合制約だけにする", () => {
  const old = historyRecord("old", { companyId: "old-company", ticker: "CODE", to: "2026-09-01", reason: "delisted" });
  const future = historyRecord("future", { companyId: "new-company", ticker: "CODE", from: "2026-10-01", publishedAt: "2026-09-20T00:00:00Z" });
  const selection = selectHistoryMembership(historyFixture([old, future]), date);
  assert.equal(selection.companyCount, 1); assert.equal(selection.members[0].companyId, "old-company");
  assert.equal(selection.priceExclusions.length, 1); assert.equal(selection.futurePublication, 1);
  const result = buildHistoricalCrossPopulation(snapshot(), context, "return-5", -5, imported(historyFixture([old, future])), selection, { CODE: series("CODE") }, now);
  assert.equal(result.counts.adopted, 0); assert.match(result.exclusions[0].reason, /当時の在籍は保持/);
});

test("S10特徴量: 同じ会社を自己除外、旧コードで新価格を補完せず、再加入gapを使わない", () => {
  const rows = [historyRecord("A", { from: "2026-08-18" }), historyRecord("F"), historyRecord("G", { ticker: "OLD", companyId: "G" }), historyRecord("self", { ticker: "OTHER", companyId: "same-target" }), historyRecord("target-alias", { ticker: "TARGET", companyId: "same-target", to: "2026-07-01", reason: "code-change" }), historyRecord("I", { priceIdentityBasis: null }), historyRecord("OK")];
  const data = historyFixture(rows), selection = selectHistoryMembership(data, date);
  const result = buildHistoricalCrossPopulation(snapshot(), context, "return-5", -5, imported(data), selection, { A: series("A"), F: { prices: [], name: "F", error: "503取得失敗" }, NEW: series("NEW"), OTHER: series("OTHER"), I: series("I"), OK: series("OK") }, now);
  assert.deepEqual(result.counts, { candidates: 6, selfExcluded: 1, excluded: 4, adopted: 1 });
  assert.equal(result.observations[0].ticker, "OK");
  assert.ok(Math.abs(result.observations[0].value - 1.2919896640826822) < 1e-12);
  assert.match(result.exclusions.find((r) => r.ticker === "A")!.reason, /計算窓不足/);
  assert.match(result.exclusions.find((r) => r.ticker === "F")!.reason, /503/);
  assert.match(result.exclusions.find((r) => r.ticker === "OLD")!.reason, /未取得/);
  assert.match(result.exclusions.find((r) => r.ticker === "I")!.reason, /対応根拠/);
  assert.match(result.settingsId, /a{64}/);
});

test("S10旧constituents互換: 合成99%損失・合併無損失を作らず複数区間を維持", () => {
  const intervals = [{ ticker: "A", from: "2026-01-01", to: "2026-03-01", reason: "delist-zero" as const }, { ticker: "A", from: "2026-07-01" }, { ticker: "B", from: "2026-01-01", to: "2026-06-01", reason: "merger" as const }];
  const prices = series("A").prices;
  const result = applyConstituents({ pricesByTicker: { A: prices, B: prices }, intervals, delistZeroFraction: 0.01 });
  assert.equal(result.pricesByTicker.A.length, prices.length); assert.equal(result.pricesByTicker.B.length, prices.length);
  assert.equal(result.diagnostics.syntheticTerminals, 0); assert.deepEqual(result.diagnostics.unknownTerminals, ["A", "B"]);
  assert.equal(result.membership.A.length, 2);
  assert.equal(membershipWindowOn(result.membership.A, "2026-05-01"), undefined);
  assert.equal(membershipWindowOn(result.membership.A, "2026-03-01"), undefined);
  assert.deepEqual([...membersOn(intervals, "2026-07-01")], ["A"]);
  assert.notEqual(membershipWindowOn({ from: "2026-01-01", to: "2026-03-01" }, "2026-03-01"), undefined);
  assert.throws(() => applyConstituents({ pricesByTicker: {}, intervals: [{ ticker: "OLD", companyId: "same", from: "2026-01-01" }, { ticker: "NEW", companyId: "same", from: "2026-02-01" }] }), /同一会社/);
  assert.throws(() => applyConstituents({ pricesByTicker: {}, intervals: [{ ticker: "CODE", companyId: "old", securityId: "old-share", from: "2026-01-01", to: "2026-03-01" }, { ticker: "CODE", companyId: "new", securityId: "new-share", from: "2026-04-01" }] }), /コード再利用/);
  assert.ok(parseMembershipCsv("ticker,from,to,reason\n7203,2026-02-30,,active").errors.length);
});

test("S10明示区間の運用推定: 次期欠測・除外跨ぎ・短い退場銘柄を勝者に入れ替えない", () => {
  const prices: Record<string, PricePoint[]> = Object.fromEntries(["A", "B", "C", "D", "E"].map((t) => [t, series(t).prices]));
  const full = prices.A;
  const membership = Object.fromEntries(Object.keys(prices).map((t) => [t, [{ from: full[0].time }]]));
  const complete = computeCrossSectional(prices, {}, { ...DEFAULT_X_PARAMS, membership });
  assert.equal(complete.ok, true);
  const gap = { ...prices, A: full.filter((_, i) => i !== 10) };
  const failed = computeCrossSectional(gap, {}, { ...DEFAULT_X_PARAMS, membership, rebalanceDays: 2 });
  assert.equal(failed.ok, false); assert.match(failed.reason!, /運用推定は不可/);
  const reentry = { ...membership, A: [{ from: full[0].time, to: full[10].time }, { from: full[20].time }] };
  assert.equal(computeCrossSectional(prices, {}, { ...DEFAULT_X_PARAMS, membership: reentry, rebalanceDays: 2 }).ok, false);
  assert.equal(computeCrossSectional({ ...prices, A: full.slice(0, 200) }, {}, { ...DEFAULT_X_PARAMS, membership }).ok, false);
});

test("S10取込: 原本と内容SHA256、同名異版、CSV引用符と空値、原子的な不正拒否", async () => {
  const data = historyFixture([historyRecord("A", { name: '架空,会社"A"' })]);
  const raw = JSON.stringify(data), first = await importUniverseHistory(raw, "json", "same.json", now);
  assert.equal(first.raw, raw); assert.equal(first.contentId.length, 64);
  assert.notEqual(first.contentId, (await importUniverseHistory(raw + " ", "json", "same.json", now)).contentId);
  const r = data.records[0];
  const row = [data.id, data.label, data.market, data.source.name, data.source.url, data.source.rights, data.source.retrievedAt, data.coverage.from, data.coverage.to, data.coverage.completeness, "", data.coverage.notes, r.recordId, r.eventId, r.revision, r.companyId, r.securityId, r.ticker, r.name, r.from, "", r.reason, r.publishedAt, "", r.priceIdentityBasis, "unknown", "", "", "", "", ""];
  const csv = [HISTORY_CSV_FIELDS, row].map((cells) => cells.map((v) => `"${String(v).replaceAll('"', '""')}"`).join(",")).join("\r\n");
  assert.deepEqual(parseUniverseHistory(csv, "csv").data, data);
  for (const bad of [{ ...data, source: { ...data.source, rights: "" } }, { ...data, records: [{ ...r, to: null, reason: "delisted" }] }, { ...data, records: [{ ...r, from: "2026-02-30" }] }, { ...data, records: [{ ...r, prices: [] }] }]) assert.equal(validateUniverseHistory(bad).data, null);
  assert.equal(parseUniverseHistory("bad", "json").data, null);
  assert.equal(parseUniverseHistory(csv.slice(0, -1), "csv").data, null);
  assert.equal(first.raw, raw);
});

test("S10参照scopeはS02/S03/S04と保存のURLに残り、内容IDを現行へ戻さない", () => {
  const values = { composition: "imported", compositionId: "a".repeat(64), mode: "cross", universe: "core30", indicator: "return-5", threshold: "-5" };
  for (const path of ["/decision/population", "/decision/paths", "/decision/compare", "/decision/theses"]) {
    const href = new URL(decisionViewHref(context, values, path), "http://localhost");
    assert.equal(href.searchParams.get("composition"), "imported"); assert.equal(href.searchParams.get("compositionId"), values.compositionId);
  }
  assert.equal(populationViewParams(values).get("compositionId"), values.compositionId);
});


test("S10同イベント競合: 在籍の真偽が不明な会社を確定分母へ入れず独立確認を重複計上しない", () => {
  const active = historyRecord("active", { eventId: "collision", companyId: "C", securityId: "C-share", ticker: "C" });
  const removed = historyRecord("removed", { eventId: "collision", companyId: "C", securityId: "C-share", ticker: "C", to: "2026-05-01", reason: "index-drop" });
  const data = historyFixture([active, removed]);
  const uncertain = selectHistoryMembership(data, date);
  assert.equal(uncertain.companyCount, 0); assert.deepEqual(uncertain.unknownCompanyIds, ["C"]); assert.equal(uncertain.members.length, 0);
  assert.match(uncertain.exclusions[0].reason, /在籍自体が不明/);
  const noDenominator = buildHistoricalCrossPopulation(snapshot(), context, "return-5", -5, imported(data), uncertain, {}, now);
  assert.deepEqual(noDenominator.counts, { candidates: 0, selfExcluded: 0, excluded: 0, adopted: 0 });
  const secondSecurity = { ...removed, to: null, reason: "active" as const, ticker: "OTHER", securityId: "C-other" };
  const certain = selectHistoryMembership(historyFixture([active, secondSecurity]), date);
  assert.equal(certain.companyCount, 1); assert.deepEqual(certain.unknownCompanyIds, []); assert.equal(certain.members.length, 0);
  const separate = historyRecord("separate", { companyId: "C", ticker: "C", securityId: "C-share" });
  const independentlyKnown = historyFixture([active, removed, separate]);
  const known = selectHistoryMembership(independentlyKnown, date);
  assert.equal(known.companyCount, 1); assert.deepEqual(known.confirmedCompanyIds, ["C"]); assert.deepEqual(known.unknownCompanyIds, []); assert.equal(known.members.length, 0);
  assert.match(known.exclusions[0].reason, /別イベントで会社在籍は確定/);
  assert.deepEqual(buildHistoricalCrossPopulation(snapshot(), context, "return-5", -5, imported(independentlyKnown), known, { C: series("C") }, now).counts, { candidates: 1, selfExcluded: 0, excluded: 1, adopted: 0 });
});
