"use client";

import dynamic from "next/dynamic";

// 保有・基準・確認の履歴はこの端末の localStorage にあるので、SSR では描かない（/decision と同じ形）。
const TodayWorkspace = dynamic(() => import("../components/today/TodayWorkspace"), {
  ssr: false,
  loading: () => <p role="status" className="p-8 text-sm text-slate-600">今日の確認を準備しています…</p>,
});

export default function TodayPage() {
  return <TodayWorkspace />;
}
