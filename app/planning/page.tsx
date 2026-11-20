"use client";
import dynamic from "next/dynamic";
const GoalPlanningWorkspace = dynamic(() => import("../components/analysis/GoalPlanningWorkspace"), {
  ssr: false,
  loading: () => <p role="status" className="p-8 text-sm text-slate-600">資金計画を準備しています…</p>,
});
export default function PlanningPage() { return <GoalPlanningWorkspace />; }
