import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseFundamentalJSON, parseFundamentalFile, serializeFundamentalFile, FUNDAMENTAL_CSV_COLUMNS, selectFundamentalEarnings, createFundamentalValuation, fundamentalTimingIssue, normalizeSECConcept, comparableFundamentals, evidence, SEC_COMPANIES, METRICS, type FundamentalImportOptions } from "../fundamental-data";
import { overrideValuationField, validValuationField } from "../valuation-provenance";
import { projectValuation, serializeValuationSettings, parseValuationSettings, demoValuationSettings, valuationFields, VALUATION_JSON_MAX_BYTES } from "../reverse-valuation";
const source = readFileSync(new URL("./fixtures/fundamental-fixtures.json", import.meta.url), "utf8");
const fixture = () => parseFundamentalJSON(source);
const opts = (): FundamentalImportOptions => ({ issuerCik: "0000000001", ticker: "DEMO", asOf: "2025-02-03", cutoff: "2025-02-03T00:00:00Z", price: 100, currency: "USD", shareClass: "common", splitBasis: "2025年普通株基準", scope: "consolidated", manualCopy: false });
test("合法な既知公開観測はobservedのまま計算、NI/期中希薄化株数も同値", () => {
  const b = fixture();
  for (const fields of [[b.observations[0]], b.observations.slice(1)]) {
    const s = createFundamentalValuation(fields, opts()); const result = projectValuation(s);
    assert.equal(s.earnings.route === "eps" ? s.earnings.eps.provenance.origin : s.earnings.netIncome.provenance.origin, "observed");
    assert.equal(result.ok, true); if (!result.ok) return;
    assert.equal(result.initialEPS, 5); assert.ok(Math.abs(result.terminalEPS - 6.381407812500002) < 1e-12);
    assert.ok(Math.abs(result.annualReturn - 0.008695431109087659) < 1e-12);
    assert.equal(parseValuationSettings(serializeValuationSettings(s)).ok, true);
  }
});
test("公開時点の前/等時/1ms未来・不明・filed未来・取得前コピーを区別", () => {
  const field = fixture().observations[0];
  assert.equal(fundamentalTimingIssue(field, "2025-02-01T10:05:00Z", "2025-02-01", false), null);
  assert.match(fundamentalTimingIssue(field, "2025-02-01T10:04:59.999Z", "2025-02-01", true)!, /公開/);
  field.provenance.observation!.publishedAt = null;
  assert.match(fundamentalTimingIssue(field, opts().cutoff, opts().asOf, false)!, /不明/);
  assert.equal(fundamentalTimingIssue(field, opts().cutoff, opts().asOf, true), null);
  assert.match(fundamentalTimingIssue(field, "2025-02-01T23:59:59Z", "2025-02-01", true)!, /取得前/);
  assert.match(fundamentalTimingIssue(field, "2025-01-31T23:59:59Z", "2025-01-31", true)!, /提出日/);
  const s = createFundamentalValuation([field], { ...opts(), manualCopy: true });
  assert.equal(s.earnings.route, "eps"); if (s.earnings.route !== "eps") return;
  assert.equal(s.earnings.eps.provenance.origin, "manual"); assert.equal(s.earnings.eps.overriddenObservation!.provenance.observation!.publishedAt, null);
  assert.equal(projectValuation(s).ok, true);
});
test("反復上書き・保存復元で元原数値・単位・改訂・未知時刻を保持", () => {
  const f = fixture().observations[0]; f.provenance.observation!.publishedAt = null;
  const s = createFundamentalValuation([f], { ...opts(), manualCopy: true }); if (s.earnings.route !== "eps") return;
  s.earnings.eps = overrideValuationField(s.earnings.eps, 7, "2025-02-04T00:00:00Z", "成長仮定");
  s.earnings.eps = overrideValuationField(s.earnings.eps, 8, "2025-02-05T00:00:00Z", "見直し");
  const restored = parseValuationSettings(serializeValuationSettings(s)); assert.equal(restored.ok, true); if (!restored.ok || restored.settings.earnings.route !== "eps") return;
  assert.equal(restored.settings.earnings.eps.overriddenObservation!.value, 5);
  assert.deepEqual(restored.settings.earnings.eps.overriddenObservation!.provenance, f.provenance);
});
test("発行体・通貨・株式・会計期間・accession不一致を拒否", () => {
  const b = fixture();
  for (const mismatch of [{ issuerCik: "0000000002" }, { ticker: "OTHER" }, { currency: "JPY" }, { shareClass: "preferred" }, { splitBasis: "別基準" }, { scope: "standalone" as const }]) assert.throws(() => createFundamentalValuation([b.observations[0]], { ...opts(), ...mismatch }), /一致/);
  const shares = structuredClone(b.observations[2]); shares.provenance.observation!.financialEvidence!.accession = "0000000001-25-000002"; shares.provenance.observation!.revisionId = "0000000001-25-000002";
  assert.throws(() => createFundamentalValuation([b.observations[1], shares], opts()), /提出/);
  assert.throws(() => createFundamentalValuation([b.observations[1]], opts()), /組/);
  assert.equal(comparableFundamentals(b.observations[0], b.observations[1]), false);
  assert.equal(comparableFundamentals(b.observations[0], structuredClone(b.observations[0])), true);
  const unknown = structuredClone(b.observations[0]); unknown.provenance.reportingScope = null;
  assert.equal(comparableFundamentals(b.observations[0], unknown), false);
});
test("不正型/欠損/不正時刻/原数値・単位/利用許諾/issuerを拒否、S08のenum回避も拒否", () => {
  const changes = [
    (f: ReturnType<typeof fixture>["observations"][number]) => { f.value = 100000000; },
    (f: ReturnType<typeof fixture>["observations"][number]) => { evidence(f).periodDays = 365; },
    (f: ReturnType<typeof fixture>["observations"][number]) => { evidence(f).issuerCik = "invalid"; },
    (f: ReturnType<typeof fixture>["observations"][number]) => { evidence(f).rawUnit = "shares"; },
    (f: ReturnType<typeof fixture>["observations"][number]) => { evidence(f).license = ""; },
    (f: ReturnType<typeof fixture>["observations"][number]) => { f.provenance.observation!.publishedAt = "2025-02-30T00:00:00Z"; },
  ];
  for (const change of changes) { const b = fixture(); change(b.observations[0]); assert.throws(() => parseFundamentalJSON(JSON.stringify(b))); }
  const bad = JSON.parse(source); delete bad.observations[0].provenance.observation.financialEvidence; assert.throws(() => parseFundamentalJSON(JSON.stringify(bad)));
  bad.observations[0].provenance.origin = ["observed"]; assert.equal(validValuationField(bad.observations[0]), false);
});
test("SEC固定応答: 年次/四半期/別通貨・訂正・未知受付を保全、発行体タグ不一致を拒否", () => {
  const facts = [{ start: "2024-01-01", end: "2024-12-31", val: 100000000, accn: "0000320193-25-000001", form: "10-K", filed: "2025-02-01" }, { start: "2024-01-01", end: "2024-12-31", val: 90000000, accn: "0000320193-25-000002", form: "10-K/A", filed: "2025-03-01" }, { start: "2024-10-01", end: "2024-12-31", val: 25000000, accn: "0000320193-25-000003", form: "10-Q", filed: "2025-02-01" }];
  const raw = { cik: 320193, taxonomy: "us-gaap", tag: METRICS["net-income"].tag, entityName: "Synthetic Apple fixture", units: { USD: facts, CAD: facts.slice(0, 1) } };
  const r = normalizeSECConcept(raw, "net-income", SEC_COMPANIES[0], "2025-04-01T00:00:00Z", null);
  assert.equal(r.received, 4); assert.equal(r.excluded, 2); assert.equal(r.fields.length, 2); assert.deepEqual(r.fields.map((f) => f.value), [100, 90]);
  assert.equal(evidence(r.fields[1]).revision, "amendment"); assert.equal(evidence(r.fields[0]).acceptedAt, null); assert.equal(r.fields[0].provenance.observation!.publishedAt, null);
  assert.throws(() => normalizeSECConcept({ ...raw, cik: 1 }, "net-income", SEC_COMPANIES[0], "2025-04-01T00:00:00Z", null), /不一致/);
  assert.throws(() => normalizeSECConcept([], "net-income", SEC_COMPANIES[0], "2025-04-01T00:00:00Z", null), /不一致/);
});
test("CSV/JSON往復・余分な列/欠損/不正引用を拒否、空を0としない", () => {
  const b = fixture(); const csv = "observation_json\r\n" + b.observations.map((f) => '"' + JSON.stringify(f).replaceAll('"', '""') + '"').join("\r\n");
  assert.deepEqual(parseFundamentalFile(csv, "csv").observations, b.observations);
  for (const bad of ["observation_json,secret\n{},a", "other\n{}", 'observation_json\n"not-closed', 'observation_json\n"{}"x']) assert.throws(() => parseFundamentalFile(bad, "csv"));
  const empty = { ...b, observations: [], coverage: { ...b.coverage, received: 0 } }; assert.equal(parseFundamentalJSON(JSON.stringify(empty)).observations.length, 0);
});
test("既存schema1の日本語20万UTF16文字は貼付・UTF8ファイル・書出し互換", () => {
  const s = demoValuationSettings();
  for (const [, f] of valuationFields(s)) {
    f.provenance.observation = { provider: "日".repeat(200), sourceUrl: "https://example.invalid/" + "日".repeat(1900), publishedAt: null, retrievedAt: "2025-02-02T00:00:00Z", revisionId: "日".repeat(200) };
    f.provenance.derivation = { formula: "日".repeat(1000), inputFields: Array.from({ length: 30 }, () => "日".repeat(200)) };
  }
  const json = serializeValuationSettings(s), bytes = Buffer.from(json, "utf8");
  assert.ok(json.length < 200000); assert.ok(bytes.length > 200000); assert.ok(bytes.length <= VALUATION_JSON_MAX_BYTES);
  assert.equal(parseValuationSettings(json).ok, true); assert.equal(parseValuationSettings(bytes.toString("utf8")).ok, true);
  assert.equal(parseValuationSettings(" ".repeat(200001)).ok, false);
});


test("S08で起点変更・JSON復元を経ても元財務を過去へ戻せない", () => {
  const field = fixture().observations[0]; field.provenance.observation!.publishedAt = null;
  const s = createFundamentalValuation([field], { ...opts(), manualCopy: true });
  s.projectionStart = "2025-02-01"; s.knowledgeCutoff = "2025-02-01T23:59:59Z"; s.price.provenance.referenceDate = s.projectionStart;
  const restored = parseValuationSettings(serializeValuationSettings(s)); assert.equal(restored.ok, true);
  if (!restored.ok) return;
  const result = projectValuation(restored.settings); assert.equal(result.ok, false); if (result.ok) return;
  assert.ok(result.issues.some((i) => /取得前/.test(i.message)));
  if (s.earnings.route !== "eps") return;
  for (const p of [s.earnings.eps.provenance, s.earnings.eps.overriddenObservation!.provenance]) {
    p.observation!.publishedAt = "2025-02-03T00:00:00Z";
    p.observation!.retrievedAt = "2025-02-04T00:00:00Z";
  }
  const future = projectValuation(s); assert.equal(future.ok, false); if (!future.ok) assert.ok(future.issues.some((i) => /公開/.test(i.message)));
  s.projectionStart = "2025-01-31"; s.knowledgeCutoff = "2025-01-31T00:00:00Z"; s.price.provenance.referenceDate = s.projectionStart;
  const filing = projectValuation(s); assert.equal(filing.ok, false); if (!filing.ok) assert.ok(filing.issues.some((i) => /提出日/.test(i.message)));
});
test("設定JSON経由の純利益・株数の異issuerも計算側で拒否", () => {
  const b = fixture(); const s = createFundamentalValuation(b.observations.slice(1), opts());
  if (s.earnings.route !== "net-income") return;
  s.earnings.shares.provenance.observation!.financialEvidence!.issuerCik = "0000000002";
  const result = projectValuation(s); assert.equal(result.ok, false); if (!result.ok) assert.ok(result.issues.some((i) => /発行体/.test(i.message)));
});


test("表形式CSVテンプレートの列・原単位・不明時刻を検証し再読込", () => {
  const b = fixture(); b.observations[0].provenance.observation!.publishedAt = null;
  const csv = serializeFundamentalFile(b, "csv");
  assert.equal(csv.split("\r\n")[0], FUNDAMENTAL_CSV_COLUMNS.join(","));
  assert.deepEqual(parseFundamentalFile(csv, "csv").observations, b.observations);
  const template = readFileSync(new URL("../../../public/templates/fundamental-observations.csv", import.meta.url), "utf8");
  assert.equal(parseFundamentalFile(template, "csv").observations.length, 3);
  assert.throws(() => parseFundamentalFile(csv.replace("rawValue", "wrong"), "csv"), /必須列/);
  assert.throws(() => parseFundamentalFile(csv.replace('"USD/shares"', '"JPY/shares"'), "csv"), /単位/);
});
test("60万文字近傍の有効JSONをコンパクト書出しし、同じ上限で再読込", () => {
  const b = fixture(); const f = b.observations[0];
  f.provenance.observation!.provider = '日"'.repeat(100);
  f.provenance.observation!.sourceUrl = 'https://example.invalid/' + '日"'.repeat(950);
  evidence(f).license = '日"'.repeat(500);
  b.observations = [];
  while (b.observations.length < 300) {
    b.observations.push(structuredClone(f)); b.coverage.received = b.observations.length;
    if (JSON.stringify(b).length > 595000) { b.observations.pop(); b.coverage.received--; break; }
  }
  assert.ok(JSON.stringify(b).length > 570000);
  for (const format of ["json", "csv"] as const) {
    const exported = serializeFundamentalFile(b, format);
    assert.ok(exported.length <= 600000); assert.ok(Buffer.byteLength(exported) <= 1800000);
    assert.deepEqual(parseFundamentalFile(exported, format).observations, b.observations);
  }
});

test("株数の複数候補は行順に依存せず拒否", () => {
  const b = fixture(); const duplicate = structuredClone(b.observations[2]);
  duplicate.value = 25; evidence(duplicate).rawValue = 25000000;
  b.observations.push(duplicate); b.coverage.received++;
  for (const observations of [b.observations, [...b.observations].reverse()]) {
    const next = { ...b, observations };
    assert.throws(() => selectFundamentalEarnings(next, b.observations[1], "net-income"), /矛盾/);
  }
  const single = fixture(); assert.deepEqual(selectFundamentalEarnings(single, single.observations[1], "net-income"), single.observations.slice(1));
});
