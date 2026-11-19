"use client";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { createDecisionRecordStore, type DecisionStoreState } from "../../lib/decision-record-store";
import { aggregateDecisionEvaluations, decisionEvidenceScope, evaluateDecisionRecord } from "../../lib/decision-evaluation";
import type { DecisionFrozen } from "../../lib/decision-records";
import type { StockData } from "../../lib/types";
import { CohortSummary } from "./DecisionEvaluationPanel";
/** The scope comes from the actual calculation, not a URL label or a different panel's score. */
export default function DecisionRecordEvidence({ frozen, stock, section }: { frozen: DecisionFrozen; stock: StockData; section: "population" | "paths" | "compare" }) {
  const [snapshot, setSnapshot] = useState<DecisionStoreState | null>(null), [reason, setReason] = useState("保存記録を照合中…");
  const records = snapshot?.records;
  const scope = decisionEvidenceScope(frozen, section);
  useEffect(() => {
    let live = true; const store = createDecisionRecordStore({ fetch: (...args) => fetch(...args), storage: window.localStorage });
    const changed = (event: StorageEvent) => { if (event.key === "decision-records:owner-epoch:v1" || event.key === "decision-records:active-owner:v1") { store.invalidateOwner(); if (live) { setSnapshot(null); setReason("所有者変更後の根拠は再読み込みが必要です。"); } } };
    store.load().then((state) => { if (live) { setSnapshot(state); setReason(state.reason ?? ""); } }).catch((e: unknown) => { if (live) { setSnapshot(null); setReason(e instanceof Error ? e.message : "記録を確認できません。"); } });
    window.addEventListener("storage", changed); return () => { live = false; store.invalidateOwner(); window.removeEventListener("storage", changed); };
  }, []);
  const matching = useMemo(() => (records ?? []).filter((r) => scope !== null && decisionEvidenceScope(r.input.frozen, section) === scope), [records, scope, section]);
  const cohorts = useMemo(() => aggregateDecisionEvaluations(matching, matching.map((r) => evaluateDecisionRecord(r, stock, new Date(), undefined, { serverConfirmed: snapshot?.confirmedRecordIds?.includes(r.input.id) === true }))), [matching, stock, snapshot?.confirmedRecordIds]);
  return <aside aria-label="保存した判断の根拠" className="space-y-3 rounded-lg border border-blue-200 bg-white p-4 text-sm leading-7"><h3 className="font-semibold">同じ仕様で固定した判断の評価</h3><p>この計算のモデル版・対象量・期間・母集団条件が一致する記録だけです。各凍結期間と出自を表示し、現在の分析の成績へ読み替えません。</p>{reason && <p className="text-xs">{reason}</p>}{!cohorts.length && <p>一致する記録0件・前向き0件・観測待ち。別の分析や設定の好成績を転用しません。</p>}{cohorts.map((cohort) => <CohortSummary key={cohort.id} cohort={cohort} />)}<div className="flex flex-wrap gap-3 text-blue-700 underline">{matching.map((r) => <Link key={r.input.id} href={`/decision/records?id=${r.input.id}`}>根拠を見る：{r.input.thesis.title}（{r.input.frozen.context.asOf}）</Link>)}<Link href={`/decision/records?ticker=${encodeURIComponent(frozen.context.ticker)}`}>この銘柄の判断記録を確認</Link></div></aside>;
}
