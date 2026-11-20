"use client";

import dynamic from "next/dynamic";

const DecisionWorkspace = dynamic(() => import("../components/analysis/DecisionWorkspace"), {
  ssr: false,
  loading: () => <p role="status" className="p-8 text-sm text-slate-600">判断の入口を準備しています…</p>,
});

export default function DecisionPage() {
  return <DecisionWorkspace />;
}
