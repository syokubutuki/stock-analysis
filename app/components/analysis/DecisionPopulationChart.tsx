"use client";

import { useEffect, useRef, useState } from "react";
import { histogram } from "../../lib/distribution";
import type { PopulationResult } from "../../lib/decision-population";
import AccessibleCanvas from "./AccessibleCanvas";

export default function DecisionPopulationChart({ result, cumulative }: { result: PopulationResult; cumulative: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(1, Math.floor(entry.contentRect.width))));
    observer.observe(container);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const height = 280;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    ctx.scale(ratio, ratio);
    ctx.fillStyle = "#f8fafc"; ctx.fillRect(0, 0, width, height);
    const values = result.observations.map((p) => p.value).sort((a, b) => a - b);
    if (!values.length) return;
    const candidates = [...values, result.threshold, ...(result.current === null ? [] : [result.current])];
    const min = Math.min(...candidates), max = Math.max(...candidates);
    const pad = (max - min) * 0.08 || 1;
    const lo = min - pad, hi = max + pad;
    const left = 44, right = Math.max(left + 1, width - 18), top = 26, bottom = 230;
    const x = (v: number) => left + (v - lo) / (hi - lo) * (right - left);
    const bins = values[0] === values.at(-1) ? [{ x: values[0], count: values.length }] : histogram(values, 16);
    const maxCount = Math.max(...bins.map((b) => b.count));
    const y = (v: number) => bottom - v * (bottom - top);
    ctx.strokeStyle = "#cbd5e1"; ctx.lineWidth = 1;
    const axisMax = cumulative ? 100 : maxCount;
    const ticks = new Set([0, 1, 2, 3, 4].map((i) => Math.round(axisMax * i / 4)));
    for (const tick of ticks) {
      const yy = y(tick / axisMax); ctx.beginPath(); ctx.moveTo(left, yy); ctx.lineTo(right, yy); ctx.stroke();
      ctx.fillStyle = "#475569"; ctx.font = "10px sans-serif"; ctx.textAlign = "right";
      ctx.fillText(cumulative ? `${tick}%` : String(tick), left - 5, yy + 3);
    }
    ctx.strokeStyle = "#2563eb"; ctx.fillStyle = "#93c5fd"; ctx.lineWidth = 2;
    if (cumulative) {
      ctx.beginPath(); ctx.moveTo(x(lo), bottom);
      for (let i = 0; i < values.length; i++) { ctx.lineTo(x(values[i]), y(i / values.length)); ctx.lineTo(x(values[i]), y((i + 1) / values.length)); }
      ctx.lineTo(x(hi), top); ctx.stroke();
    } else {
      const barWidth = bins.length === 1 ? Math.min(30, right - left) : (x(values.at(-1)!) - x(values[0])) / bins.length;
      for (const bin of bins) ctx.fillRect(x(bin.x) - barWidth / 2, y(bin.count / maxCount), Math.max(1, barWidth - 1), bottom - y(bin.count / maxCount));
    }
    for (const [value, color] of [[result.threshold, "#b45309"], [result.current, "#be123c"]] as const) {
      if (value === null) continue;
      ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.setLineDash(color === "#b45309" ? [5, 4] : []);
      ctx.beginPath(); ctx.moveTo(x(value), top); ctx.lineTo(x(value), bottom); ctx.stroke();
    }
    ctx.setLineDash([]); ctx.fillStyle = "#475569"; ctx.textAlign = "center";
    for (let i = 0; i <= 4; i++) { const value = lo + (hi - lo) * i / 4; ctx.fillText(value.toFixed(1), x(value), bottom + 19); }
    ctx.fillText("指標値（%・ボラは%/年）", (left + right) / 2, 269);
  }, [result, cumulative, width]);
  return <div ref={containerRef} className="min-w-0">
    <p className="mb-2 text-xs text-slate-600">青：{cumulative ? "閾値以下の経験割合（同値を含む）" : "観測件数"} / <span className="text-rose-700">赤線：現在値</span> / <span className="text-amber-700">茶破線：裾の閾値</span></p>
    {result.stats.count ? <AccessibleCanvas ref={canvasRef} className="h-[280px] w-full" description={`${cumulative ? "経験累積分布" : "ヒストグラム"}。${result.stats.count}件、現在値${result.current ?? "不明"}、百分位${result.stats.percentile ?? "算出不可"}。正確な値は統計カードと観測一覧を参照。`} /> : <p role="status" className="rounded bg-amber-50 p-5 text-sm">比較できる観測が0件です。分布・順位を表示しません。</p>}
  </div>;
}
