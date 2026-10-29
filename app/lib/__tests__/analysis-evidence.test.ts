import { test } from "node:test";
import assert from "node:assert/strict";
import { evidenceDetails, type AnalysisEvidence } from "../analysis-evidence";

test("根拠: 与えていない期間・検証・成績・モデル版を生成しない", () => {
  assert.deepEqual(evidenceDetails({ method: "descriptive", statement: "過去の記述", limitations: [] }), [{ label: "方式", value: "記述統計（過去の観測）" }]);
});
test("根拠: 検証方式と成績は独立属性、ゼロ件はゼロ件と表示", () => {
  const evidence: AnalysisEvidence = {
    method: "time-separated-validation", statement: "分離した評価",
    period: { start: "2020-01-01", end: "2021-01-01" }, settingsId: "frozen-v1", modelVersion: "1",
    sample: { count: 0, unit: "件", dependence: "欠損" }, comparison: "現金",
    performance: { status: "inconclusive", description: "評価標本なし" }, limitations: ["未評価"],
  };
  assert.deepEqual(evidenceDetails(evidence), [
    { label: "方式", value: "時系列を分けた検証" }, { label: "対象期間", value: "2020-01-01〜2021-01-01" },
    { label: "条件識別子", value: "frozen-v1" }, { label: "設定・モデル版", value: "1" }, { label: "標本", value: "0件（欠損）" },
    { label: "比較", value: "現金" }, { label: "成績の評価", value: "判断材料不足：評価標本なし" },
  ]);
  assert.equal(evidenceDetails({ ...evidence, performance: { status: "unfavorable", description: "コスト後に悪化" } })[0].value, "時系列を分けた検証");
});
