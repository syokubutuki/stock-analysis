"use client";

import { useEffect, useRef } from "react";
import { createChart, LineSeries, LineStyle, type UTCTimestamp } from "lightweight-charts";
import type { PathGroup } from "../../lib/decision-paths";

const STEP_ZERO = 946684800;
const stepTime = (step: number) => (STEP_ZERO + step * 86400) as UTCTimestamp;
const stepLabel = (time: unknown) => String(Math.round((Number(time) - STEP_ZERO) / 86400));

export default function DecisionPathsChart({ baseline, conditional, selectedId }: { baseline: PathGroup; conditional: PathGroup; selectedId: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const container = ref.current;
    if (!container) return;
    const chart = createChart(container, {
      width: container.clientWidth, height: 360,
      layout: { background: { color: "#ffffff" }, textColor: "#475569", attributionLogo: false },
      grid: { vertLines: { color: "#f1f5f9" }, horzLines: { color: "#f1f5f9" } },
      localization: { timeFormatter: stepLabel, priceFormatter: (price: number) => `${price.toFixed(2)}%` },
      timeScale: { tickMarkFormatter: stepLabel, timeVisible: false, borderColor: "#cbd5e1" },
      rightPriceScale: { borderColor: "#cbd5e1" },
      handleScroll: { mouseWheel: false, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
      handleScale: { mouseWheel: true, pinch: true, axisPressedMouseMove: true },
    });
    for (const [group, color] of [[baseline, "#64748b"], [conditional, "#2563eb"]] as const) {
      for (const key of ["q10", "q50", "q90"] as const) {
        const series = chart.addSeries(LineSeries, { color, lineWidth: key === "q50" ? 2 : 1, lineStyle: key === "q50" ? LineStyle.Solid : LineStyle.Dashed, priceLineVisible: false, lastValueVisible: false, title: `${group.id === "unconditional" ? "無条件" : "条件付"} ${key.slice(1)}%点` });
        series.setData(group.bands.filter((band) => band[key] !== null).map((band) => ({ time: stepTime(band.step), value: band[key]! })));
      }
    }
    const selected = conditional.paths.find((path) => path.candidate.id === selectedId);
    if (selected) {
      const series = chart.addSeries(LineSeries, { color: "#b45309", lineWidth: 3, priceLineVisible: false, lastValueVisible: false, title: `実在経路 ${selected.candidate.decisionDate}` });
      series.setData(selected.pathPct.map((value, step) => ({ time: stepTime(step), value })));
    }
    chart.timeScale().fitContent();
    const observer = new ResizeObserver(() => {
      const range = chart.timeScale().getVisibleLogicalRange();
      chart.applyOptions({ width: container.clientWidth });
      if (range) chart.timeScale().setVisibleLogicalRange(range);
    });
    observer.observe(container);
    return () => { observer.disconnect(); chart.remove(); };
  }, [baseline, conditional, selectedId]);
  return <div><div ref={ref} role="img" aria-label={`判断時点を0日目とする残り期間の経路。無条件は灰色、条件付きは青。各日の10、50、90%点、実在の選択経路は茶色。条件付き採用${conditional.paths.length}件。`} className="w-full min-w-0" /><p className="mt-2 text-center text-xs text-slate-600">横軸：判断終値からの観測営業日（0日目）。ホイールで拡大、ドラッグで移動できます。</p></div>;
}
