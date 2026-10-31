import { test } from "node:test";
import assert from "node:assert/strict";
import {
  demoValuationSettings, GROWTH_RANGE, parseValuationSettings, PER_RANGE, projectValuation, serializeValuationSettings,
  solveRequiredGrowth, solveRequiredPER, valuationSensitivity, type ValuationProjection, type ValuationSettings,
} from "../reverse-valuation";
import { overrideValuationField, type ValuationField } from "../valuation-provenance";

const close = (actual: number, expected: number, tolerance = 1e-10) => assert.ok(Math.abs(actual - expected) <= tolerance * Math.max(1, Math.abs(expected)), `${actual} != ${expected}`);
function project(s: ValuationSettings): ValuationProjection {
  const result = projectValuation(s); assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) throw new Error("expected projection"); return result;
}
function flat() {
  const s = demoValuationSettings(); s.scenarios.base.growth.value = 0; s.payout.value = 0; return s;
}
function income(s = flat()) {
  const eps = s.earnings.route === "eps" ? s.earnings.eps : null; assert.ok(eps);
  s.earnings = { route: "net-income", netIncome: { value: 10000, provenance: { ...eps.provenance, unit: "million-currency" } }, shares: { value: 100, provenance: { ...eps.provenance, unit: "million-shares" } } };
  return s;
}
function observed(field: ValuationField, publishedAt: string | null): ValuationField {
  return { ...field, provenance: { ...field.provenance, origin: "observed", observation: { provider: "fixture-official", sourceUrl: "https://example.test/release", publishedAt, retrievedAt: "2026-10-30T23:00:00Z", revisionId: "release-v1" } } };
}

test("逆算評価: 成長0・倍率一定・配当0・株数一定の黄金値は収益0", () => {
  const s = flat(); const r = project(s);
  assert.deepEqual({ eps: r.initialEPS, per: r.currentPER, terminal: r.terminalPrice, dividends: r.dividends, total: r.totalReturn, annual: r.annualReturn }, { eps: 100, per: 15, terminal: 1500, dividends: 0, total: 0, annual: 0 });
  assert.equal(project(income(s)).annualReturn, 0);
});
test("逆算評価: 年末配当を現金保持した5年固定黄金値（再投資/IRRではない）", () => {
  const r = project(demoValuationSettings());
  close(r.terminalEPS, 127.62815625); close(r.dividends, 174.057384375); close(r.terminalPrice, 1914.42234375);
  close(r.terminalWealth, 2088.479728125); close(r.totalReturn, 0.39231981875); close(r.annualReturn, 0.06843424898775519);
  close(r.years[0].dividend, 31.5); close(r.years[4].dividend, 38.288446875);
});
test("逆算評価: 希薄化と買戻しの独立した一年度の黄金値（百万/百万）", () => {
  const s = income(); s.horizon.value = 1; s.scenarios.base.dilution.value = 0.1;
  const diluted = project(s); close(diluted.terminalEPS, 90.9090909090909); close(diluted.terminalPrice, 1363.6363636363635); close(diluted.annualReturn, -0.0909090909090909);
  assert.equal(diluted.years[0].netIncome, 10000); close(diluted.years[0].shares!, 110);
  s.scenarios.base.dilution.value = -0.1; const buyback = project(s); close(buyback.terminalEPS, 111.11111111111111); close(buyback.annualReturn, 0.1111111111111111);
});
test("逆算評価: EPS直入力は別入力の希薄化率を二重適用しない", () => {
  const s = demoValuationSettings(); const before = project(s); s.scenarios.base.dilution.value = 0.5;
  assert.deepEqual(project(s), before);
});
test("逆算評価: 成長率と倍率の逆算を独立目標から順計算して再現", () => {
  const s = flat(); s.targetAnnualReturn.value = 0.1;
  const growth = solveRequiredGrowth(s); assert.equal(growth.status, "solved");
  if (growth.status === "solved") { close(growth.value, 0.1); s.scenarios.base.growth.value = growth.value; close(project(s).annualReturn, 0.1); close(growth.residual, 0); }
  s.scenarios.base.growth.value = 0; const per = solveRequiredPER(s); assert.equal(per.status, "solved");
  if (per.status === "solved") { close(per.value, 24.15765); s.scenarios.base.terminalPER.value = per.value; close(project(s).annualReturn, 0.1); }
});
test("逆算評価: 配当ありNI経路の成長/倍率逆算→順計算、希薄化独立", () => {
  const s = income(demoValuationSettings()); s.scenarios.base.dilution.value = 0.025; s.targetAnnualReturn.value = 0.08;
  const g = solveRequiredGrowth(s); assert.equal(g.status, "solved");
  if (g.status === "solved") { s.scenarios.base.growth.value = g.value; close(project(s).annualReturn, 0.08); }
  s.scenarios.base.growth.value = 0.03; const m = solveRequiredPER(s); assert.equal(m.status, "solved");
  if (m.status === "solved") { s.scenarios.base.terminalPER.value = m.value; close(project(s).annualReturn, 0.08); }
});
test("逆算評価: 検索端点、範囲外、ゼロ感度の複数解を区別", () => {
  const s = flat(); s.targetAnnualReturn.value = 2;
  assert.deepEqual(solveRequiredGrowth(s).status, "no-solution");
  assert.deepEqual(solveRequiredPER(s), { status: "no-solution", range: PER_RANGE });
  for (const g of GROWTH_RANGE) {
    s.scenarios.base.growth.value = g; s.targetAnnualReturn.value = project(s).annualReturn;
    const result = solveRequiredGrowth(s); assert.equal(result.status, "solved"); if (result.status === "solved") close(result.value, g);
  }
  s.scenarios.base.terminalPER.value = 0; s.targetAnnualReturn.value = -1;
  assert.deepEqual(solveRequiredGrowth(s), { status: "multiple", range: GROWTH_RANGE });
  const per = solveRequiredPER(s); assert.equal(per.status, "solved"); if (per.status === "solved") assert.equal(per.value, 0);
  s.targetAnnualReturn.value = 0; assert.equal(solveRequiredGrowth(s).status, "no-solution");
});
test("逆算評価: 非ゼロ感度で目標-100%は有限成長探索内に解がない", () => {
  const s = flat(); s.targetAnnualReturn.value = -1;
  assert.equal(solveRequiredGrowth(s).status, "no-solution");
});
test("逆算評価: 必要PER=0の配当のみ目標を丸め誤差で範囲外にしない", () => {
  const s = demoValuationSettings(); s.scenarios.base.terminalPER.value = 0; s.targetAnnualReturn.value = project(s).annualReturn;
  const result = solveRequiredPER(s); assert.equal(result.status, "solved"); if (result.status === "solved") close(result.value, 0);
});
test("逆算評価: 赤字・利益0・銀行を適用不可、無効数やH範囲は入力不正", () => {
  for (const earnings of [0, -1]) { const s = flat(); if (s.earnings.route === "eps") s.earnings.eps.value = earnings; const r = projectValuation(s); assert.equal(r.ok, false); if (!r.ok) assert.ok(r.issues.some((i) => i.kind === "inapplicable")); }
  const bank = flat(); bank.companyType = "bank"; assert.equal(projectValuation(bank).ok, false);
  for (const h of [0, 1.5, 31, Infinity, NaN]) { const s = flat(); s.horizon.value = h; assert.equal(projectValuation(s).ok, false); }
  for (const p of [-0.01, 1.01]) { const s = flat(); s.payout.value = p; assert.equal(projectValuation(s).ok, false); }
  for (const d of [-1, -2]) { const s = income(); s.scenarios.base.dilution.value = d; assert.equal(projectValuation(s).ok, false); }
  const negativeTarget = flat(); negativeTarget.targetAnnualReturn.value = -1.01; assert.equal(projectValuation(negativeTarget).ok, false);
});
test("逆算評価: 単位・通貨・分割・株式種類・会計期間の不一致を計算しない", () => {
  const cases: ((s: ValuationSettings) => void)[] = [
    (s) => { s.price.provenance.unit = "million-currency"; }, (s) => { s.price.provenance.currency = "USD"; },
    (s) => { s.price.provenance.splitBasis = null; }, (s) => { s.price.provenance.shareClass = "優先株"; },
    (s) => { s.price.provenance.priceBasis = "total-return-adjusted"; }, (s) => { s.price.provenance.priceBasis = "unknown"; },
    (s) => { if (s.earnings.route === "net-income") s.earnings.shares.provenance.accountingPeriod = { kind: "annual", start: "2024-04-01", end: "2025-03-31" }; },
    (s) => { if (s.earnings.route === "net-income") s.earnings.shares.provenance.reportingScope = "standalone"; },
    (s) => { if (s.earnings.route === "net-income") s.earnings.shares.provenance.accountingStandard = "IFRS"; },
    (s) => { s.price.provenance.referenceDate = "2026-10-29"; },
  ];
  for (const change of cases) { const s = income(); change(s); assert.equal(projectValuation(s).ok, false); }
  const usd = income(); for (const field of [usd.price, ...(usd.earnings.route === "net-income" ? [usd.earnings.netIncome, usd.earnings.shares] : [])]) field.provenance.currency = "USD"; assert.equal(project(usd).annualReturn, 0);
});
test("逆算評価: 年次会計期間と予測起点の差は保持、未来財務と四半期を拒否", () => {
  const s = flat(); assert.equal(project(s).annualReturn, 0);
  if (s.earnings.route !== "eps") throw new Error();
  assert.deepEqual(s.earnings.eps.provenance.accountingPeriod, { kind: "annual", start: "2025-04-01", end: "2026-03-31" });
  s.earnings.eps.provenance.accountingPeriod = { kind: "annual", start: "2026-04-01", end: "2027-03-31" }; assert.equal(projectValuation(s).ok, false);
  s.earnings.eps.provenance.accountingPeriod = { kind: "annual", start: "2026-01-01", end: "2026-03-31" }; assert.equal(projectValuation(s).ok, false);
});
test("逆算評価: overflow/underflowと逆算の数値評価不能を有限値に化けさせない", () => {
  const huge = flat(); huge.scenarios.base.growth.value = 1e308; assert.equal(projectValuation(huge).ok, false);
  const underflow = income(); if (underflow.earnings.route === "net-income") underflow.earnings.shares.value = Number.MIN_VALUE; assert.equal(projectValuation(underflow).ok, false);
  const target = flat(); target.targetAnnualReturn.value = 1e308; assert.equal(solveRequiredGrowth(target).status, "invalid"); assert.equal(solveRequiredPER(target).status, "invalid");
  const tiny = flat(); tiny.price.value = 1e-200; if (tiny.earnings.route === "eps") tiny.earnings.eps.value = 1e-200;
  tiny.scenarios.base.terminalPER.value = 0; tiny.payout.value = 1e-200; assert.equal(projectValuation(tiny).ok, false);
  tiny.payout.value = 0; tiny.scenarios.base.terminalPER.value = 1e-200; assert.equal(projectValuation(tiny).ok, false);
  tiny.scenarios.base.terminalPER.value = 0; tiny.horizon.value = 30; tiny.targetAnnualReturn.value = -0.99999;
  assert.equal(solveRequiredGrowth(tiny).status, "invalid"); assert.equal(solveRequiredPER(tiny).status, "invalid");
  const extreme = income(); extreme.horizon.value = 30; extreme.scenarios.base.dilution.value = -1 + Number.EPSILON; assert.equal(solveRequiredGrowth(extreme).status, "invalid");
});
test("逆算評価: 感度は基本の1変数ずつを変え、中心セルが順計算と同じ", () => {
  const s = demoValuationSettings(); const sensitivity = valuationSensitivity(s);
  const row = sensitivity.growths.indexOf(s.scenarios.base.growth.value), col = sensitivity.multiples.indexOf(s.scenarios.base.terminalPER.value);
  assert.deepEqual(sensitivity.cells[row][col], project(s));
  const lower = sensitivity.cells[0][col], upper = sensitivity.cells[4][col]; assert.ok(lower.ok && upper.ok && lower.annualReturn < upper.annualReturn);
});
test("逆算評価: 設定JSONの往復で全入力・由来・数値結果を再現", () => {
  for (const s of [demoValuationSettings(), income(demoValuationSettings())]) {
    const parsed = parseValuationSettings(serializeValuationSettings(s)); assert.equal(parsed.ok, true);
    if (parsed.ok) { assert.deepEqual(parsed.settings, s); assert.deepEqual(projectValuation(parsed.settings), projectValuation(s)); assert.deepEqual(solveRequiredGrowth(parsed.settings), solveRequiredGrowth(s)); }
  }
  for (const invalid of ["", "{}", "null", "[]", "{", "x".repeat(200001)]) assert.equal(parseValuationSettings(invalid).ok, false);
  const nonfinite = flat(); nonfinite.price.value = Infinity; assert.throws(() => serializeValuationSettings(nonfinite));
  const missing = JSON.parse(serializeValuationSettings(flat())); delete missing.knowledgeCutoff; assert.equal(parseValuationSettings(JSON.stringify(missing)).ok, false);
  missing.knowledgeCutoff = null; missing.version = 2; assert.equal(parseValuationSettings(JSON.stringify(missing)).ok, false);
});
test("逆算評価: unknown公開日時/分割基準は観測のままJSON保持して適用停止", () => {
  const s = flat(); s.price = observed(s.price, null); s.price.provenance.splitBasis = null;
  const parsed = parseValuationSettings(serializeValuationSettings(s)); assert.equal(parsed.ok, true);
  if (parsed.ok) { assert.equal(parsed.settings.price.provenance.origin, "observed"); assert.equal(parsed.settings.price.provenance.observation?.publishedAt, null); assert.equal(parsed.settings.price.provenance.splitBasis, null); assert.equal(projectValuation(parsed.settings).ok, false); }
});
test("逆算評価: 開示/知識時点はoffsetを含むinstant比較、日付文字列だけで既知にしない", () => {
  const s = flat(); s.knowledgeCutoff = "2026-10-30T01:00:00+09:00";
  s.price = observed(s.price, "2026-10-29T17:00:00Z"); // local 10/30 02:00 -> future, although raw date is earlier.
  assert.equal(projectValuation(s).ok, false);
  s.price = observed(s.price, "2026-10-30T01:00:00+09:00"); assert.equal(project(s).annualReturn, 0);
  s.knowledgeCutoff = null; assert.equal(projectValuation(s).ok, false);
  s.knowledgeCutoff = "2026-10-30T01:00:00"; assert.equal(parseValuationSettings(JSON.stringify(s)).ok, false);
  s.knowledgeCutoff = "2026-02-30T01:00:00Z"; assert.equal(parseValuationSettings(JSON.stringify(s)).ok, false);
});
test("逆算評価: 観測値の上書きは元の値・公開日時・基準・訂正を失わない", () => {
  const s = flat(); const source = observed(s.price, "2026-10-29T00:00:00Z");
  s.price = overrideValuationField(source, 1600, "2026-10-30T00:00:00Z", "株価を手動で入力");
  assert.equal(s.price.provenance.origin, "manual"); assert.deepEqual(s.price.overriddenObservation?.provenance, source.provenance); assert.equal(s.price.overriddenObservation?.value, 1500);
  s.price = overrideValuationField(s.price, 1700, "2026-10-30T01:00:00Z", "再入力");
  assert.equal(s.price.overriddenObservation?.value, 1500); assert.equal(s.price.overriddenObservation?.provenance.observation?.revisionId, "release-v1");
  const parsed = parseValuationSettings(serializeValuationSettings(s)); assert.equal(parsed.ok, true); if (parsed.ok) assert.deepEqual(parsed.settings.price, s.price);
});
