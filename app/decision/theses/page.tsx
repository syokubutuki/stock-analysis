"use client";
import dynamic from "next/dynamic";
const DecisionThesesWorkspace = dynamic(() => import("../../components/analysis/DecisionThesesWorkspace"), { ssr: false, loading: () => <p role="status" className="p-8 text-sm">判断の記録を準備しています…</p> });
export default function ThesesPage() { return <DecisionThesesWorkspace />; }
