"use client";

import dynamic from "next/dynamic";

const DecisionPathsWorkspace = dynamic(() => import("../../components/analysis/DecisionPathsWorkspace"), {
  ssr: false,
  loading: () => <p role="status" className="p-8 text-sm">過去の経路を比較する画面を準備しています…</p>,
});

export default function PathsPage() { return <DecisionPathsWorkspace />; }
