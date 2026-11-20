"use client";

import dynamic from "next/dynamic";

const DecisionPopulationWorkspace = dynamic(() => import("../../components/analysis/DecisionPopulationWorkspace"), {
  ssr: false,
  loading: () => <p role="status" className="p-8 text-sm">比較母集団の画面を準備しています…</p>,
});

export default function PopulationPage() { return <DecisionPopulationWorkspace />; }
