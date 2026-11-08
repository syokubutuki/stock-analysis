"use client";

import dynamic from "next/dynamic";
const DecisionPoliciesWorkspace = dynamic(() => import("../../components/analysis/DecisionPoliciesWorkspace"), { ssr: false, loading: () => <p role="status" className="p-8 text-sm">同じ経路で方針を比べる画面を準備しています…</p> });
export default function ComparePage() { return <DecisionPoliciesWorkspace />; }
