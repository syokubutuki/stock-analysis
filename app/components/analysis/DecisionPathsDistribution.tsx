"use client";

import { useEffect, useRef } from "react";
import type { PathGroup } from "../../lib/decision-paths";
import AccessibleCanvas from "./AccessibleCanvas";

export default function DecisionPathsDistribution({ baseline, conditional, lowerPct }: { baseline: PathGroup; conditional: PathGroup; lowerPct: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const draw = () => {
      const width = canvas.clientWidth, height = 270, ratio = window.devicePixelRatio || 1;
      canvas.width = Math.round(width * ratio); canvas.height = height * ratio;
      const ctx = canvas.getContext("2d");
      if (!ctx || width < 1) return;
      ctx.scale(ratio, ratio); ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, width, height);
      const values = [...baseline.paths, ...conditional.paths].filter((p) => p.complete).map((p) => p.finalPct!);
      if (!values.length) { ctx.fillStyle = "#475569"; ctx.font = "13px sans-serif"; ctx.fillText("完了した経路がないため終端分布は表示できません。", 12, 40); return; }
      const low = Math.min(lowerPct, 0, ...values) - 1, high = Math.max(0, ...values) + 1;
      const left = 44, right = 18, top = 18, bottom = 42;
      const x = (value: number) => left + (value - low) / (high - low) * (width - left - right);
      const y = (fraction: number) => height - bottom - fraction * (height - bottom - top);
      ctx.font = "11px sans-serif";
      for (let tick = 0; tick <= 4; tick++) {
        ctx.strokeStyle = "#e2e8f0"; ctx.beginPath(); ctx.moveTo(left, y(tick / 4)); ctx.lineTo(width - right, y(tick / 4)); ctx.stroke();
        ctx.fillStyle = "#475569"; ctx.textAlign = "right"; ctx.fillText(`${tick * 25}%`, left - 5, y(tick / 4) + 4);
      }
      ctx.textAlign = "center";
      for (let tick = 0; tick <= 4; tick++) { const value = low + (high - low) * tick / 4; ctx.fillText(`${value.toFixed(1)}%`, x(value), height - bottom + 18); }
      ctx.fillText("残り期間の終端リターン（完了例のみ）", width / 2, height - 4);
      ctx.strokeStyle = "#dc2626"; ctx.setLineDash([4, 3]); ctx.beginPath(); ctx.moveTo(x(lowerPct), top); ctx.lineTo(x(lowerPct), height - bottom); ctx.stroke(); ctx.setLineDash([]);
      for (const [group, color] of [[baseline, "#64748b"], [conditional, "#2563eb"]] as const) {
        const sorted = group.paths.filter((p) => p.complete).map((p) => p.finalPct!).sort((a, b) => a - b);
        if (!sorted.length) continue;
        ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(x(low), y(0));
        sorted.forEach((value, i) => { ctx.lineTo(x(value), y(i / sorted.length)); ctx.lineTo(x(value), y((i + 1) / sorted.length)); });
        ctx.lineTo(x(high), y(1)); ctx.stroke();
      }
    };
    draw(); const observer = new ResizeObserver(draw); observer.observe(canvas);
    return () => observer.disconnect();
  }, [baseline, conditional, lowerPct]);
  return <AccessibleCanvas ref={ref} className="w-full" style={{ height: 270 }} description={`完了例だけの終端リターン経験累積分布。同一目盛りで無条件${baseline.terminal.n}件と条件付き${conditional.terminal.n}件を比較。赤線は${lowerPct}%閾値。打切りは含めない。`} />;
}
