"use client";
import dynamic from "next/dynamic";
const DecisionEvaluationPanel = dynamic(() => import("../../components/analysis/DecisionEvaluationPanel"), { ssr: false, loading: () => <p role="status" className="p-8">判断の事後評価を準備しています…</p> });
export default function RecordsPage() { return <DecisionEvaluationPanel />; }
