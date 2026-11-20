"use client";

import { useEffect, useRef } from "react";
import { createChart, LineSeries, type UTCTimestamp } from "lightweight-charts";
import { POLICY_COMPARISON_EPSILON_PCT, POLICY_LABELS, type PolicyCase } from "../../lib/decision-policies";

const ZERO = 946684800;
const colors = ["#2563eb", "#a16207", "#475569", "#7c3aed"];
const label = (time: unknown) => String(Math.round((Number(time) - ZERO) / 86400));
export default function DecisionPoliciesChart({ item }: { item: PolicyCase }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const container = ref.current; if (!container) return;
    const chart = createChart(container, {
      width: container.clientWidth, height: 350,
      layout: { background: { color: "#ffffff" }, textColor: "#475569", attributionLogo: false },
      grid: { vertLines: { color: "#f1f5f9" }, horzLines: { color: "#f1f5f9" } },
      localization: { timeFormatter: label, priceFormatter: (value: number) => `${value.toFixed(2)}%` },
      timeScale: { tickMarkFormatter: label, borderColor: "#cbd5e1" },
      handleScroll: { mouseWheel: false, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
      handleScale: { mouseWheel: true, pinch: true, axisPressedMouseMove: true },
    });
    item.runs.forEach((run, index) => {
      const series = chart.addSeries(LineSeries, { color: colors[index], lineWidth: 2, title: POLICY_LABELS[run.id], priceLineVisible: false, lastValueVisible: false });
      series.setData(run.points.map((point) => ({ time: (ZERO + point.step * 86400) as UTCTimestamp, value: Math.abs(point.returnPct) < POLICY_COMPARISON_EPSILON_PCT ? 0 : point.returnPct })));
    });
    chart.timeScale().fitContent();
    const observer = new ResizeObserver(() => { const range = chart.timeScale().getVisibleLogicalRange(); chart.applyOptions({ width: container.clientWidth }); if (range) chart.timeScale().setVisibleLogicalRange(range); });
    observer.observe(container);
    return () => { observer.disconnect(); chart.remove(); };
  }, [item]);
  return <div><div ref={ref} className="min-w-0 w-full" role="img" aria-label={`${item.decisionDate}の同一経路上の4方針。資本からの終値資産騰落率、期限末は清算費用控除後。`} /><p className="text-center text-xs leading-6 text-slate-600">横軸は判断からの観測日。青：保有、黄：半分、灰：現金、紫：再参入。ホイールで拡大、ドラッグで移動。比較精度1e−10ポイント未満は0として描画（台帳資金の補正なし）。</p></div>;
}
