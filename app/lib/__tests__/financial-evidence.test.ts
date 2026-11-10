import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createFundamentalValuation, evidence, parseFundamentalJSON, parseFundamentalFile, selectFundamentalEarnings, type FundamentalBundle, type FundamentalImportOptions } from "../fundamental-data";
import { validValuationField, overrideValuationField, financialSetIssue, type ValuationField } from "../valuation-provenance";
import { parseValuationSettings, projectValuation, demoValuationSettings, type ValuationSettings } from "../reverse-valuation";
const fixture = (): FundamentalBundle => JSON.parse(readFileSync(new URL("./fixtures/fundamental-fixtures.json", import.meta.url), "utf8"));
const options = (manualCopy = false): FundamentalImportOptions => ({ issuerCik: "0000000001", ticker: "DEMO", asOf: "2025-02-03", cutoff: "2025-02-03T00:00:00Z", price: 100, currency: "USD", shareClass: "common", splitBasis: "2025年普通株基準", scope: "consolidated", manualCopy });
const observation = (f: ValuationField) => f.provenance.observation!;
const epsSettings = (manual = false) => createFundamentalValuation([fixture().observations[0]], options(manual));
const mutableEPS = (s: ValuationSettings) => { assert.equal(s.earnings.route, "eps"); return s.earnings.route === "eps" ? s.earnings.eps : s.price; };
function blockedSettings(s: ValuationSettings) {
  assert.equal(parseValuationSettings(JSON.stringify(s)).ok, false);
  assert.equal(projectValuation(s).ok, false);
}
function blockedField(f: ValuationField) {
  assert.equal(validValuationField(f), false);
  const b = fixture(); b.observations = [f]; b.coverage.received = 1;
  assert.throws(() => parseFundamentalJSON(JSON.stringify(b)));
  assert.throws(() => createFundamentalValuation([f], options(true)));
  const s = epsSettings(); s.earnings = { route: "eps", eps: f }; blockedSettings(s);
}
const csv = (fields: ValuationField[]) => "observation_json\r\n" + fields.map((f) => '"' + JSON.stringify(f).replaceAll('"', '""') + '"').join("\r\n");

test("現用/元観測は別コピーで片側の欠落・識別と時点の改変を復元/計算で拒否", () => {
  const s = epsSettings(true), f = mutableEPS(s);
  assert.notStrictEqual(f.provenance.observation, f.overriddenObservation!.provenance.observation);
  assert.notStrictEqual(f.provenance.accountingPeriod, f.overriddenObservation!.provenance.accountingPeriod);
  const mutations: ((f: ValuationField) => void)[] = [
    (f) => { delete f.provenance.observation!.financialEvidence; },
    (f) => { delete f.overriddenObservation!.provenance.observation!.financialEvidence; },
    (f) => { delete f.overriddenObservation; },
    (f) => { f.provenance.observation!.retrievedAt = "2025-02-03T00:00:00Z"; },
    (f) => { f.provenance.observation!.publishedAt = null; },
    (f) => { f.provenance.observation!.sourceUrl = "https://example.invalid/another"; },
    (f) => { f.provenance.observation!.financialEvidence!.issuerCik = "0000000002"; },
    (f) => { f.provenance.observation!.financialEvidence!.rawValue = 7; },
    (f) => { f.provenance.observation!.financialEvidence!.acceptedAt = null; },
    (f) => { f.provenance.currency = "JPY"; },
    (f) => { f.provenance.accountingPeriod!.start = "2024-01-02"; },
  ];
  for (const mutate of mutations) { const candidate = structuredClone(s); mutate(mutableEPS(candidate)); blockedSettings(candidate); }
});
test("値と明示した自己仮定のscope/share/split変更は元資料を保持、キー順/同一instantのoffset差も許容", () => {
  const s = epsSettings(true), f = mutableEPS(s);
  f.value = 7; f.provenance.reportingScope = "standalone"; f.provenance.shareClass = s.price.provenance.shareClass = "自己仮定のcommon"; f.provenance.splitBasis = s.price.provenance.splitBasis = "自己仮定の分割基準";
  f.overriddenObservation!.reason = "資料は連結普通株のまま保持し、利用者の個別仮定として別の範囲と株式基準を置く";
  const o = f.provenance.observation!;
  o.publishedAt = "2025-02-01T05:05:00-05:00"; o.retrievedAt = "2025-02-01T19:00:00-05:00"; o.financialEvidence!.acceptedAt = "2025-02-01T05:00:00-05:00";
  o.financialEvidence = Object.fromEntries(Object.entries(o.financialEvidence!).reverse()) as typeof o.financialEvidence;
  f.provenance.accountingPeriod = { end: "2024-12-31", start: "2024-01-01", kind: "annual" };
  assert.equal(validValuationField(f), true); assert.equal(parseValuationSettings(JSON.stringify(s)).ok, true);
  const result = projectValuation(s); assert.equal(result.ok, true); if (result.ok) assert.equal(result.initialEPS, 7);
  assert.equal(f.overriddenObservation!.value, 5); assert.equal(f.overriddenObservation!.provenance.reportingScope, "consolidated");
  f.overriddenObservation!.reason = ""; blockedSettings(s);
  assert.equal(projectValuation(demoValuationSettings()).ok, true);
});
test("受付/公開/取得の順序とSEC暦日: 1ms矛盾を全入口で拒否", () => {
  const changes: ((f: ValuationField) => void)[] = [
    (f) => { observation(f).publishedAt = null; observation(f).retrievedAt = "2025-02-01T09:59:59.999Z"; },
    (f) => { observation(f).retrievedAt = "2025-02-01T10:04:59.999Z"; },
    (f) => { observation(f).publishedAt = "2025-02-01T09:59:59.999Z"; },
    (f) => { evidence(f).acceptedAt = "2024-12-30T23:00:00Z"; },
    (f) => { observation(f).publishedAt = null; evidence(f).acceptedAt = null; observation(f).retrievedAt = "2025-01-29T00:00:00Z"; },
    (f) => { evidence(f).filedDate = "2025-02-02"; observation(f).publishedAt = "2025-02-02T04:59:59.999Z"; observation(f).retrievedAt = "2025-02-03T00:00:00Z"; },
  ];
  for (const change of changes) { const f = fixture().observations[0]; change(f); blockedField(f); }
});
test("夕刻受付と翌filedDate、NYの標準/夏時間境界、公開=cutoffと後日取得を正当に保持", () => {
  for (const [filed, accepted, published] of [["2025-02-02", "2025-02-01T22:08:00Z", "2025-02-02T05:00:00Z"], ["2025-07-02", "2025-07-01T22:08:00Z", "2025-07-02T04:00:00Z"]]) {
    const f = fixture().observations[0]; evidence(f).filedDate = filed; evidence(f).acceptedAt = accepted; observation(f).publishedAt = published; observation(f).retrievedAt = published;
    const s = createFundamentalValuation([f], { ...options(), asOf: filed, cutoff: published });
    assert.equal(projectValuation(s).ok, true); assert.equal(parseValuationSettings(JSON.stringify(s)).ok, true);
  }
  const f = fixture().observations[0]; const s = createFundamentalValuation([f], { ...options(), asOf: "2025-02-01", cutoff: "2025-02-01T10:05:00Z" }); assert.equal(projectValuation(s).ok, true);
  observation(f).publishedAt = null; const manual = createFundamentalValuation([f], { ...options(true), asOf: "2025-02-02", cutoff: observation(f).retrievedAt }); assert.equal(projectValuation(manual).ok, true);
  manual.projectionStart = manual.price.provenance.referenceDate = "2025-02-01"; manual.knowledgeCutoff = "2025-02-01T23:59:59.999Z"; assert.equal(projectValuation(manual).ok, false);
});
test("原EPSを株数へ置換/前年の原株数のまま今年ラベルを付ける設定を拒否", () => {
  const base = fixture();
  for (const kind of ["metric", "period"] as const) {
    const s = createFundamentalValuation(base.observations.slice(1), options(true)); if (s.earnings.route !== "net-income") throw new Error("route");
    const shares = s.earnings.shares;
    if (kind === "metric") {
      shares.overriddenObservation = { ...shares.overriddenObservation!, value: 5, provenance: structuredClone(base.observations[0].provenance) };
      shares.provenance.observation = structuredClone(base.observations[0].provenance.observation); shares.value = 5;
    } else {
      for (const p of [shares.provenance, shares.overriddenObservation!.provenance]) Object.assign(p.observation!.financialEvidence!, { rawValue: 200000000, fiscalPeriodStart: "2023-01-01", fiscalPeriodEnd: "2023-12-31", periodDays: 365 });
      shares.overriddenObservation!.value = 200; shares.value = 200;
      const p = shares.overriddenObservation!.provenance; p.accountingPeriod = { kind: "annual", start: "2023-01-01", end: "2023-12-31" }; p.referenceDate = "2023-12-31";
    }
    blockedSettings(s);
  }
});
test("同一accessionのform/filed/受付/公開の矛盾をbundle・NI取込・保存復元・直接計算で拒否", () => {
  for (const kind of ["form", "filed", "accepted", "published"] as const) {
    const b = fixture(), f = b.observations[2];
    if (kind === "form") { evidence(f).form = "10-K/A"; evidence(f).revision = "amendment"; }
    if (kind === "filed") { evidence(f).filedDate = "2025-02-02"; observation(f).publishedAt = "2025-02-02T12:00:00Z"; observation(f).retrievedAt = "2025-02-03T00:00:00Z"; }
    if (kind === "accepted") evidence(f).acceptedAt = "2025-02-01T10:00:00.001Z";
    if (kind === "published") observation(f).publishedAt = "2025-02-01T10:05:00.001Z";
    assert.equal(validValuationField(f), true);
    assert.throws(() => parseFundamentalJSON(JSON.stringify(b)), /提出番号/);
    assert.throws(() => createFundamentalValuation(b.observations.slice(1), options()), /提出番号/);
    const s = createFundamentalValuation(fixture().observations.slice(1), options()); s.earnings = { route: "net-income", netIncome: b.observations[1], shares: f }; blockedSettings(s);
  }
  const b = fixture(); evidence(b.observations[0]).revision = "amendment"; blockedField(b.observations[0]);
});
test("既知/不明の受付・公開を混同せず、別accessionの改訂・同じ期末の再掲を個別保持", () => {
  const b = fixture(); evidence(b.observations[2]).acceptedAt = null; observation(b.observations[2]).publishedAt = null;
  assert.equal(parseFundamentalJSON(JSON.stringify(b)).observations.length, 3);
  const revised = structuredClone(b.observations[0]); evidence(revised).accession = "0000000001-25-000002"; observation(revised).revisionId = evidence(revised).accession; evidence(revised).form = "10-K/A"; evidence(revised).revision = "amendment"; revised.value = evidence(revised).rawValue = 6;
  b.observations.push(revised); b.coverage.received++;
  assert.equal(parseFundamentalJSON(JSON.stringify(b)).observations.length, 4);
  for (const field of [b.observations[0], revised]) assert.equal(projectValuation(createFundamentalValuation([field], options())).ok, true);
});
test("同じ完全識別の全3指標の異値は行順によらずJSON/CSV/直接選択で拒否", () => {
  for (const metricIndex of [0, 1, 2]) {
    const b = fixture(), duplicate = structuredClone(b.observations[metricIndex]); evidence(duplicate).rawValue *= 2; duplicate.value *= 2; b.observations.push(duplicate); b.coverage.received++;
    for (const observations of [b.observations, [...b.observations].reverse()]) {
      const candidate = { ...b, observations };
      assert.throws(() => parseFundamentalJSON(JSON.stringify(candidate)), /原数値/);
      assert.throws(() => parseFundamentalFile(csv(observations), "csv"), /原数値/);
      assert.throws(() => selectFundamentalEarnings(candidate, b.observations[0], "eps"), /原数値/);
    }
  }
});
test("同値重複を捨てず識別してEPS選択、株数は出典の明示選択を要求", () => {
  const b = fixture(); const duplicate = structuredClone(b.observations[2]); observation(duplicate).retrievedAt = "2025-02-03T00:00:00Z"; b.observations.push(duplicate); b.coverage.received++;
  const loaded = parseFundamentalJSON(JSON.stringify(b)); assert.equal(loaded.observations.length, 4);
  assert.throws(() => selectFundamentalEarnings(loaded, loaded.observations[1], "net-income"), /明示選択/);
  for (const index of [2, 3]) {
    const pair = selectFundamentalEarnings(loaded, loaded.observations[1], "net-income", index); assert.strictEqual(pair[1], loaded.observations[index]); assert.equal(projectValuation(createFundamentalValuation(pair, options())).ok, true);
  }
  const epsDuplicate = structuredClone(b.observations[0]); b.observations.push(epsDuplicate); b.coverage.received++;
  assert.equal(parseFundamentalJSON(JSON.stringify(b)).observations.length, 5);
  assert.equal(selectFundamentalEarnings(b, epsDuplicate, "eps")[0], epsDuplicate);
  assert.equal(financialSetIssue(b.observations), null);
});
test("上書きの連鎖で元資料を再ラベルせず、元観測の共有参照も作らない", () => {
  const original = fixture().observations[0]; const first = overrideValuationField(original, 6, "2025-02-03T00:00:00Z", "自己仮定"); const second = overrideValuationField(first, 7, "2025-02-04T00:00:00Z", "見直し");
  observation(second).provider = "changed";
  assert.equal(original.provenance.observation!.provider, "local-file"); assert.equal(first.provenance.observation!.provider, "local-file"); assert.equal(second.overriddenObservation!.value, 5);
  assert.equal(validValuationField(second), false);
});

test("別タグでのみ既知の提出時刻も同一提出の取得前へ置かず、不明時刻を補完しない", () => {
  const b = fixture(); const early = b.observations[2]; evidence(early).acceptedAt = null; observation(early).publishedAt = null; observation(early).retrievedAt = "2025-02-01T10:04:59.999Z";
  assert.equal(validValuationField(early), true);
  for (const fields of [b.observations, [...b.observations].reverse()]) assert.match(financialSetIssue(fields)!, /順序/);
  observation(early).retrievedAt = "2025-02-01T10:05:00Z";
  assert.equal(financialSetIssue(b.observations), null); assert.equal(observation(early).publishedAt, null);
  const c = fixture(); evidence(c.observations[2]).acceptedAt = null; observation(c.observations[2]).publishedAt = "2025-02-01T09:59:59.999Z";
  evidence(c.observations[0]).acceptedAt = null; observation(c.observations[0]).publishedAt = null; observation(c.observations[1]).publishedAt = null;
  assert.equal(validValuationField(c.observations[2]), true); assert.match(financialSetIssue(c.observations)!, /順序/);
});
