"use client";
import { useEffect, useRef } from "react";
import { createChart, LineSeries, type Time, type UTCTimestamp } from "lightweight-charts";
export interface PlanningChartLine { label: string; color: string; values: { month: number; value: number }[] }
/** Synthetic time is only an axis adapter. Labels are elapsed months, never forecast dates. */
export default function GoalPlanningChart({ lines, label }: { lines: PlanningChartLine[]; label: string }) {
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!container.current || !lines.length) return;
    const step = 86400, origin = 946684800;
    const monthLabel = (time: number) => `${Math.round((time - origin) / step)}月`;
    const manYen = new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 6 });
    const chart = createChart(container.current, {
      height: 310, width: container.current.clientWidth,
      layout: { background: { color: "#ffffff" }, textColor: "#475569", fontSize: 11 },
      localization: { timeFormatter: (time: Time) => monthLabel(Number(time)), priceFormatter: (value: number) => `${manYen.format(value / 10000)}万円` },
      timeScale: { tickMarkFormatter: (time: Time) => monthLabel(Number(time)), borderVisible: false },
      rightPriceScale: { borderVisible: false },
      grid: { vertLines: { color: "#f1f5f9" }, horzLines: { color: "#f1f5f9" } },
      handleScroll: true, handleScale: true,
    });
    for (const line of lines) {
      const series = chart.addSeries(LineSeries, { title: line.label, color: line.color, lineWidth: 2, priceLineVisible: false, lastValueVisible: false });
      series.setData(line.values.map((p) => ({ time: (origin + p.month * step) as UTCTimestamp, value: p.value })));
    }
    chart.timeScale().fitContent();
    const observer = new ResizeObserver(() => { if (container.current) chart.applyOptions({ width: container.current.clientWidth }); });
    observer.observe(container.current);
    return () => { observer.disconnect(); chart.remove(); };
  }, [lines]);
  return <div><div role="img" aria-label={label} ref={container} className="min-w-0" /><p className="mt-2 text-xs text-slate-500">横軸は今日を0月とした経過月。ホイールで拡大・縮小、ドラッグで移動できます。縦軸は現在購買力の万円。</p><div className="mt-2 flex flex-wrap gap-3 text-xs">{lines.map((l) => <span key={l.label} style={{ color: l.color }}>━ {l.label}</span>)}</div></div>;
}
