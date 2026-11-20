"use client";
import dynamic from "next/dynamic";
const UniverseHistoryWorkspace = dynamic(() => import("../../components/analysis/UniverseHistoryWorkspace"), { ssr: false, loading: () => <p role="status" className="p-8 text-sm">構成ファイルの画面を準備しています…</p> });
export default function UniverseHistoryPage() { return <UniverseHistoryWorkspace />; }
