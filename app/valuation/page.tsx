"use client";

import dynamic from "next/dynamic";

const ReverseValuationWorkspace = dynamic(() => import("../components/analysis/ReverseValuationWorkspace"), {
  ssr: false,
  loading: () => <p role="status" className="p-8 text-sm text-slate-600">逆算の画面を準備しています…</p>,
});
export default function ValuationPage() { return <ReverseValuationWorkspace />; }
