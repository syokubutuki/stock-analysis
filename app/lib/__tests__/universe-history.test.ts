import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { loadStoredUniverseHistory } from "../../hooks/useUniverseHistory";
import { test } from "node:test";
import { applyConstituents, membersOn, membershipWindowOn, parseMembershipCsv } from "../constituents";
import { computeCrossSectional, DEFAULT_X_PARAMS } from "../cross-sectional-edge";
import { buildDecisionSnapshot, type DecisionContext } from "../decision-context";
import { decisionViewHref, populationViewParams } from "../decision-navigation";
import { buildHistoricalCrossPopulation } from "../decision-population";
import { HISTORY_CSV_FIELDS, HISTORY_STORAGE_PREFIX, originalHistoryBytes, encodeHistoryBytes, historyExitSummary, importUniverseHistory, parseUniverseHistory, selectHistoryMembership, validateUniverseHistory, type ImportedUniverseHistory } from "../universe-history";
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
  assert.deepEqual(summary.counts, { active: 0, "index-drop": 1, "code-change": 1, merger: 1, bankruptcy: 1, delisted: 0, suspended: 0, unknown: 0 });
  assert.deepEqual([summary.unknownTerminal, summary.documentedTerminal, summary.laterTerminal, summary.conflictingTerminal, summary.incomparableTerminal], [2, 0, 1, 0, 0]);
  assert.deepEqual([summary.exitCompanies, summary.exitSecurities, summary.exitEvents, summary.reportedEventCount], [4, 4, 4, 4]);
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

test("S10未知の報告があっても公表済みの実対価を採用し、当日の在籍を選別しない", () => {
  const a = historyRecord("a", { ticker: "A", companyId: "A", securityId: "A-share", to: "2026-09-01", reason: "merger" });
  const b = { ...a, recordId: "b", eventId: "b", terminal: { status: "documented" as const, value: 0, currency: "JPY", basis: "株あたり", source: "urn:fixture", publishedAt: "2026-10-01T00:00:00Z" } };
  const data = historyFixture([a, b]);
  assert.equal(selectHistoryMembership(data, date).members.length, 1);
  const summary = historyExitSummary(data, selectHistoryMembership(data, "2026-10-20"));
  assert.equal(summary.counts.merger, 1); assert.equal(summary.conflictingTerminal, 0); assert.equal(summary.unknownTerminal, 0); assert.equal(summary.documentedTerminal, 1);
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


test("S10独立反例: 対象コードを基準日で解決し旧会社AAAを残す。対象API照合不可なら現在値・順位は不明", () => {
  const rows = [historyRecord("old", { companyId: "A", securityId: "a0", ticker: "TARGET", to: "2026-04-01", reason: "code-change" }), historyRecord("new-code", { companyId: "A", securityId: "a0", ticker: "AAA", from: "2026-04-01" }), historyRecord("reuser", { companyId: "B", securityId: "b0", ticker: "TARGET", from: "2026-05-01" }), historyRecord("OTHER"), historyRecord("LAST")];
  const data = historyFixture(rows), selection = selectHistoryMembership(data, date);
  const stocks = Object.fromEntries(rows.map((r) => [r.ticker, series(r.ticker)]));
  const r = buildHistoricalCrossPopulation(snapshot(), context, "return-5", -5, imported(data), selection, stocks, now);
  assert.deepEqual(r.counts, { candidates: 4, selfExcluded: 1, excluded: 0, adopted: 3 });
  assert.deepEqual(r.observations.map((p) => p.companyId), ["A", "OTHER", "LAST"]);
  assert.equal(r.targetIdentity?.companyId, "B"); assert.equal(r.current, null); assert.equal(r.stats.percentile, null); assert.match(r.currentUnavailableReason!, /再利用/);
  const outside = buildHistoricalCrossPopulation(snapshot(), context, "return-5", -5, imported(historyFixture([historyRecord("OTHER")])), selectHistoryMembership(historyFixture([historyRecord("OTHER")]), date), { OTHER: series("OTHER") }, now);
  assert.equal(outside.targetIdentity?.state, "outside"); assert.notEqual(outside.current, null);
  const unknown = historyFixture([historyRecord("x", { ticker: "TARGET", publishedAt: null })]);
  const missing = buildHistoricalCrossPopulation(snapshot(), context, "return-5", -5, imported(unknown), selectHistoryMembership(unknown, date), {}, now);
  assert.equal(missing.targetIdentity?.state, "unidentified"); assert.equal(missing.current, null);
});

test("S10独立反例: 同じコードの二会社をそれぞれ除外し、確定分母=自己+除外+採用", () => {
  const data = historyFixture([historyRecord("shared1", { companyId: "A", ticker: "XYZ" }), historyRecord("shared2", { companyId: "B", ticker: "XYZ" }), historyRecord("OTHER"), historyRecord("LAST")]);
  const r = buildHistoricalCrossPopulation(snapshot(), context, "return-5", -5, imported(data), selectHistoryMembership(data, date), { XYZ: series("XYZ"), OTHER: series("OTHER"), LAST: series("LAST") }, now);
  assert.deepEqual(r.counts, { candidates: 4, selfExcluded: 0, excluded: 2, adopted: 2 });
  assert.deepEqual(r.exclusions.map((e) => [e.companyId, e.ticker]), [["A", "XYZ"], ["B", "XYZ"]]);
  assert.equal(r.counts.candidates, r.counts.selfExcluded + r.counts.excluded + r.counts.adopted);
});

test("S10独立反例: 競合の全解釈で非在籍のB証券は正常なB別イベントを妨げない", () => {
  const a = historyRecord("a", { eventId: "collision", companyId: "A", ticker: "AAA" });
  const inactive = historyRecord("inactive", { eventId: "collision", companyId: "B", ticker: "BBB", to: "2026-07-01", reason: "index-drop" });
  const normal = historyRecord("normal", { companyId: "B", ticker: "BBN" });
  const data = historyFixture([a, inactive, normal]), selection = selectHistoryMembership(data, date);
  assert.deepEqual(selection.unknownCompanyIds, ["A"]); assert.deepEqual(selection.confirmedCompanyIds, ["B"]); assert.equal(selection.members[0].ticker, "BBN");
  const r = buildHistoricalCrossPopulation(snapshot(), context, "return-5", -5, imported(data), selection, { BBN: series("BBN") }, now);
  assert.deepEqual(r.counts, { candidates: 1, selfExcluded: 0, excluded: 0, adopted: 1 });
});

const cashTerminal = { status: "documented" as const, value: 10, currency: "JPY", basis: "cash per old security", source: "urn:test", publishedAt: "2026-07-01T01:00:00Z" };
function exitRecord(id: string, patch: Parameters<typeof historyRecord>[1] = {}) { return historyRecord(id, { companyId: "A", securityId: "A1", ticker: "AAA", to: "2026-06-15", reason: "merger", terminal: cashTerminal, ...patch }); }
function exitSummary(rows: ReturnType<typeof historyRecord>[]) { const data = historyFixture(rows); return historyExitSummary(data, selectHistoryMembership(data, date)); }

test("S10独立反例: 終端の公表ゲートを先に適用し、後日20を追加しても当日の10を維持", () => {
  const before = exitSummary([exitRecord("before")]);
  const after = exitSummary([exitRecord("before"), exitRecord("later", { terminal: { ...cashTerminal, value: 20, publishedAt: "2026-10-01T00:00:00Z" } })]);
  assert.deepEqual(after.counts, before.counts); assert.deepEqual(after.terminals, before.terminals);
  assert.equal(after.documentedTerminal, 1); assert.equal(after.unknownTerminal, 0); assert.equal(after.conflictingTerminal, 0); assert.equal(after.terminals[0].value, 10);
});

test("S10独立反例: 証券別対価、別出典の同値裏付け、同一証券対価矛盾を分離", () => {
  const separate = exitSummary([exitRecord("ordinary"), exitRecord("preferred", { securityId: "PREF", ticker: "PREF", terminal: { ...cashTerminal, value: 30 } })]);
  assert.deepEqual([separate.exitCompanies, separate.exitSecurities, separate.exitEvents, separate.documentedTerminal, separate.conflictingTerminal], [1, 2, 2, 2, 0]);
  const supported = exitSummary([exitRecord("one"), exitRecord("two", { terminal: { ...cashTerminal, source: "urn:independent" } })]);
  assert.equal(supported.documentedTerminal, 1); assert.equal(supported.conflictingTerminal, 0); assert.deepEqual(supported.terminals[0].sources, ["urn:independent", "urn:test"]);
  const conflict = exitSummary([exitRecord("one"), exitRecord("two", { terminal: { ...cashTerminal, value: 20 } })]);
  assert.equal(conflict.documentedTerminal, 0); assert.equal(conflict.conflictingTerminal, 1); assert.equal(conflict.terminals[0].value, null);
  const incomparable = exitSummary([exitRecord("one"), exitRecord("two", { terminal: { ...cashTerminal, currency: "USD" } })]);
  assert.equal(incomparable.incomparableTerminal, 1); assert.equal(incomparable.conflictingTerminal, 0);
  const closedConflict = exitSummary([exitRecord("one", { eventId: "same" }), exitRecord("two", { eventId: "same", reason: "bankruptcy" })]);
  assert.deepEqual([closedConflict.exitCompanies, closedConflict.exitSecurities, closedConflict.exitEvents, closedConflict.counts.unknown], [1, 1, 1, 1]);
});

test("S10独立反例: 旧アダプターはsecurityId未指定でも同一コードの別会社を拒否しlegacyを維持", () => {
  assert.throws(() => applyConstituents({ pricesByTicker: {}, intervals: [{ ticker: "XYZ", companyId: "A", from: "2025-01-01", to: "2025-08-01" }, { ticker: "XYZ", companyId: "B", from: "2025-09-01" }] }), /コード再利用/);
  const legacy = applyConstituents({ pricesByTicker: { XYZ: series("XYZ").prices }, intervals: [{ ticker: "XYZ", from: "2025-01-01", to: "2025-08-01" }, { ticker: "XYZ", from: "2025-09-01" }] });
  assert.equal(legacy.membership.XYZ.length, 2);
});

test("S10独立反例: BOM付きUTF-8の原本SHA/出力バイトと通常v1保存を保持、非UTF8は拒否", async () => {
  const raw = JSON.stringify(historyFixture([exitRecord("one")]));
  const plain = new TextEncoder().encode(raw), bom = new Uint8Array(plain.length + 3); bom.set([0xef, 0xbb, 0xbf]); bom.set(plain, 3);
  const bytes = await importUniverseHistory(bom, "json", "bom.json", now);
  assert.equal(bytes.contentId, createHash("sha256").update(bom).digest("hex"));
  assert.deepEqual(originalHistoryBytes(bytes), bom); assert.equal(bytes.raw.charCodeAt(0), 0xfeff);
  await assert.rejects(importUniverseHistory(new Uint8Array([0xff, 0xfe, 0x7b, 0]), "json", "utf16.json", now), /UTF-8以外/);
  await assert.rejects(importUniverseHistory(new Uint8Array([0x7b, 0x22, 0x82, 0x22, 0x7d]), "json", "sjis.json", now), /UTF-8以外/);
  const plainId = createHash("sha256").update(plain).digest("hex"), oldDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const stored = new Map([[HISTORY_STORAGE_PREFIX + plainId, JSON.stringify({ raw, format: "json", fileName: "legacy.json", importedAt: now.toISOString() })], [HISTORY_STORAGE_PREFIX + bytes.contentId, JSON.stringify({ storageVersion: 2, rawBytesBase64: encodeHistoryBytes(bom), format: "json", fileName: "bom.json" })]]);
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (key: string) => stored.get(key) ?? null } });
  try {
    const legacy = await loadStoredUniverseHistory(plainId); assert.equal(legacy.contentId, plainId); assert.equal(legacy.raw, raw); assert.equal(legacy.byteSource, "legacy-text");
    assert.deepEqual(originalHistoryBytes(await loadStoredUniverseHistory(bytes.contentId)), bom);
  } finally { if (oldDescriptor) Object.defineProperty(globalThis, "localStorage", oldDescriptor); else Reflect.deleteProperty(globalThis, "localStorage"); }
});


test("S10再利用gap: 基準日の対象在籍なしで別会社への再利用があれば旧会社を自己と断定しない", () => {
  const old = historyRecord("old-target", { companyId: "A", securityId: "a0", ticker: "TARGET", to: "2026-04-01", reason: "code-change" });
  const alias = historyRecord("current-alias", { companyId: "A", securityId: "a0", ticker: "AAA", from: "2026-04-01" });
  const future = historyRecord("future-target", { companyId: "B", securityId: "b0", ticker: "TARGET", from: "2026-10-01", publishedAt: "2026-09-01T00:00:00Z" });
  const others = [historyRecord("OTHER"), historyRecord("LAST")];
  const peer = (ticker: string, terminal: number): UniStock => ({ name: ticker, prices: Array.from({ length: 6 }, (_, i) => { const close = i === 5 ? terminal : 100; return { time: `2026-08-${15 + i}`, open: close, close, high: close, low: close, volume: 50 }; }) });
  const stocks = { AAA: peer("AAA", 90), OTHER: peer("OTHER", 101), LAST: peer("LAST", 110) };
  for (const rows of [[old, alias, future, ...others], [...others, future, alias, old]]) {
    const data = historyFixture(rows), selection = selectHistoryMembership(data, date);
    assert.equal(selection.members.filter((r) => r.ticker === "TARGET").length, 0);
    const r = buildHistoricalCrossPopulation(snapshot(), context, "return-5", -5, imported(data), selection, stocks, now);
    assert.equal(r.targetIdentity?.state, "unidentified"); assert.equal(r.targetIdentity?.companyId, null);
    assert.deepEqual(r.counts, { candidates: 3, selfExcluded: 0, excluded: 0, adopted: 3 });
    assert.ok(r.observations.some((p) => p.companyId === "A" && p.ticker === "AAA"));
    assert.equal(r.current, null); assert.equal(r.stats.percentile, null);
    assert.ok(Math.abs(r.stats.median! - 1) < 1e-12); assert.equal(r.stats.fractionBelowThreshold, 1 / 3);
  }
  const singleCompany = historyFixture([old, alias, ...others]);
  const control = buildHistoricalCrossPopulation(snapshot(), context, "return-5", -5, imported(singleCompany), selectHistoryMembership(singleCompany, date), stocks, now);
  assert.equal(control.targetIdentity?.companyId, "A"); assert.equal(control.targetIdentity?.state, "outside");
  assert.deepEqual(control.counts, { candidates: 3, selfExcluded: 1, excluded: 0, adopted: 2 });
  assert.ok(Math.abs(control.stats.median! - 5.5) < 1e-12); assert.equal(control.stats.fractionBelowThreshold, 0);
});


test("S10会社と証券の識別境界: 同一会社の逐次二証券では自己1、別会社再利用gapは自己未確定", () => {
  const first = historyRecord("first-security", { companyId: "A", securityId: "a1", ticker: "TARGET", to: "2026-03-01", reason: "code-change" });
  const second = historyRecord("second-security", { companyId: "A", securityId: "a2", ticker: "TARGET", from: "2026-03-01", to: "2026-04-01", reason: "code-change" });
  const alias = historyRecord("current-alias", { companyId: "A", securityId: "a2", ticker: "AAA", from: "2026-04-01" });
  const others = [historyRecord("OTHER"), historyRecord("LAST")];
  const sourceRows = [first, second, alias, ...others];
  const peer = (ticker: string, terminal: number, basis: string): UniStock => ({ name: ticker, prices: Array.from({ length: 6 }, (_, i) => { const close = i === 5 ? terminal : 100; return { time: new Date(Date.parse(basis) - (5 - i) * 86400000).toISOString().slice(0, 10), open: close, close, high: close, low: close, volume: 50 }; }) });
  const calculate = (rows: typeof sourceRows, basis: string) => {
    const ctx = { ...context, asOf: basis }, target = peer("TARGET", 105, basis);
    const snap = buildDecisionSnapshot({ ...target, ticker: "TARGET", currency: "JPY" }, ctx, now); if (!snap.ok) throw Error(snap.error);
    const data = historyFixture(rows), selection = selectHistoryMembership(data, basis);
    return { selection, result: buildHistoricalCrossPopulation(snap, ctx, "return-5", -5, imported(data), selection, { TARGET: target, AAA: peer("AAA", 90, basis), OTHER: peer("OTHER", 101, basis), LAST: peer("LAST", 110, basis) }, now) };
  };
  for (const rows of [sourceRows, [...sourceRows].reverse()]) {
    for (const [basis, ticker, security] of [["2026-02-28", "TARGET", "a1"], ["2026-03-01", "TARGET", "a2"], ["2026-03-31", "TARGET", "a2"], ["2026-04-01", "AAA", "a2"], [date, "AAA", "a2"]]) {
      const { selection, result: r } = calculate(rows, basis);
      assert.deepEqual(selection.members.filter((m) => m.companyId === "A").map((m) => [m.ticker, m.securityId]), [[ticker, security]]);
      assert.equal(r.targetIdentity?.companyId, "A"); assert.equal(r.targetIdentity?.priceUsable, false);
      assert.deepEqual(r.counts, { candidates: 3, selfExcluded: 1, excluded: 0, adopted: 2 });
      assert.deepEqual(new Set(r.observations.map((m) => m.companyId)), new Set(["OTHER", "LAST"]));
      assert.equal(r.current, null); assert.equal(r.stats.percentile, null); assert.ok(Math.abs(r.stats.median! - 5.5) < 1e-12); assert.equal(r.stats.fractionBelowThreshold, 0);
    }
  }
  const future = historyRecord("future-company", { companyId: "B", securityId: "b0", ticker: "TARGET", from: "2026-10-01", publishedAt: "2026-09-01T00:00:00Z" });
  const gap = calculate([...sourceRows, future], date).result;
  assert.equal(gap.targetIdentity?.companyId, null); assert.equal(gap.targetIdentity?.state, "unidentified");
  assert.deepEqual(gap.counts, { candidates: 3, selfExcluded: 0, excluded: 0, adopted: 3 });
  assert.equal(gap.current, null); assert.equal(gap.stats.percentile, null); assert.ok(Math.abs(gap.stats.median! - 1) < 1e-12); assert.equal(gap.stats.fractionBelowThreshold, 1 / 3);
});
