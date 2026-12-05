"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  createChart,
  CandlestickSeries,
  LineStyle,
  type IChartApi,
  type ISeriesApi,
  type IPriceLine,
  type Time,
} from "lightweight-charts";
import type { PricePoint } from "../../lib/types";
import type { PeriodKey } from "../../hooks/useAnalysisData";
import {
  buildReachDays,
  keyLevels,
  reachCurve,
  reachGrid,
  scaleDay,
  twoProportionTest,
  VOL_WINDOW,
  type ReachCurve,
  type ReachDay,
  type ReachUnit,
} from "../../lib/open-reach";
import { setInitialVisibleRange } from "../../lib/chart-visible-range";
import { CANDLESTICK_OPTIONS, CHART_COLORS, DIRECTION_COLORS } from "../../lib/chart-colors";
import AnalysisGuide from "./AnalysisGuide";
import AccessibleCanvas from "./AccessibleCanvas";

interface Props {
  prices: PricePoint[];
  period?: PeriodKey;
}

// useAnalysisData の PERIOD_DAYS と同じ値（選択期間を「直近N本」で切る）
const PERIOD_DAYS: Record<PeriodKey, number> = {
  "1m": 21, "3m": 63, "6m": 126, "1y": 252, "2y": 504, "3y": 756, "5y": 1260, "10y": 2520,
};

type CompareMode = "full" | "halves" | "none";

const UNIT_OPTIONS: { value: ReachUnit; label: string }[] = [
  { value: "pct", label: "%（値幅そのもの）" },
  { value: "sigma", label: `σ単位（前日までの${VOL_WINDOW}日の日次σ）` },
  { value: "atr", label: `ATR単位（前日までの${VOL_WINDOW}日ATR/終値）` },
];

const COMPARE_OPTIONS: { value: CompareMode; label: string }[] = [
  { value: "full", label: "選択期間 vs 全期間" },
  { value: "halves", label: "前半 vs 後半" },
  { value: "none", label: "比較なし" },
];

const PURPLE = "#7e22ce";
const CURVE_H = 300;
const BAR_H = 280;

function fmtX(x: number, unit: ReachUnit): string {
  if (unit === "pct") return `${(x * 100).toFixed(1)}%`;
  return `${x.toFixed(2)}${unit === "sigma" ? "σ" : "ATR"}`;
}
const pct1 = (p: number) => (Number.isFinite(p) ? `${(p * 100).toFixed(1)}%` : "—");
const wari = (p: number) => `約${(p * 10).toFixed(1)}割`;

function initCanvas(canvas: HTMLCanvasElement, height: number) {
  const parent = canvas.parentElement;
  if (!parent) return null;
  const width = parent.clientWidth;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = width * dpr; canvas.height = height * dpr;
  canvas.style.width = `${width}px`; canvas.style.height = `${height}px`;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.scale(dpr, dpr);
  ctx.fillStyle = CHART_COLORS.surface; ctx.fillRect(0, 0, width, height);
  return { ctx, width, height };
}

const MARGIN = { top: 14, right: 14, bottom: 34, left: 44 };

function scaleDays(ds: ReachDay[], unit: ReachUnit) {
  const out: { time: string; up: number; down: number; close: number }[] = [];
  for (const d of ds) {
    const s = scaleDay(d, unit);
    if (s) out.push({ time: d.time, ...s });
  }
  return out;
}

interface Group {
  label: string;
  curve: ReachCurve;
}

export default function OpenReachChart({ prices, period = "10y" }: Props) {
  const [unit, setUnit] = useState<ReachUnit>("pct");
  const [mode, setMode] = useState<CompareMode>("full");
  const [xIdx, setXIdx] = useState(10); // pct の 1.0%

  const grid = useMemo(() => reachGrid(unit), [unit]);
  const safeIdx = Math.min(xIdx, grid.length - 1);
  const xSel = grid[safeIdx];

  // ── データ ──
  const full = useMemo(() => buildReachDays(prices), [prices]);
  const periodStart = useMemo(() => {
    const maxDays = PERIOD_DAYS[period];
    if (prices.length === 0) return null;
    return prices.length > maxDays ? prices[prices.length - maxDays].time : prices[0].time;
  }, [prices, period]);
  const periodCovered = prices.length <= PERIOD_DAYS[period];
  const periodPrices = useMemo(
    () => (periodStart ? prices.filter((p) => p.time >= periodStart) : []),
    [prices, periodStart],
  );
  // 除外件数は選択期間について開示する（ボラ尺度は全履歴の続きで計算済みのものを使う）
  const periodExcluded = useMemo(() => buildReachDays(periodPrices).excluded, [periodPrices]);

  const scaledAll = useMemo(() => scaleDays(full.days, unit), [full, unit]);
  const periodDays = useMemo(
    () => full.days.filter((d) => periodStart != null && d.time >= periodStart),
    [full, periodStart],
  );
  const scaledPeriod = useMemo(() => scaleDays(periodDays, unit), [periodDays, unit]);
  const noVolHistory = periodDays.length - scaledPeriod.length;

  const groups = useMemo<{ a: Group; b: Group | null } | null>(() => {
    if (scaledPeriod.length < 2) return null;
    if (mode === "halves") {
      const h = Math.floor(scaledPeriod.length / 2);
      return {
        a: { label: "後半", curve: reachCurve(scaledPeriod.slice(h), grid) },
        b: { label: "前半", curve: reachCurve(scaledPeriod.slice(0, h), grid) },
      };
    }
    const a: Group = { label: "選択期間", curve: reachCurve(scaledPeriod, grid) };
    if (mode === "full") return { a, b: { label: "全期間", curve: reachCurve(scaledAll, grid) } };
    return { a, b: null };
  }, [scaledPeriod, scaledAll, mode, grid]);

  const sel = groups?.a.curve.points[safeIdx] ?? null;
  const selB = groups?.b?.curve.points[safeIdx] ?? null;

  // 単位の目安（最新日の尺度）
  const latestScale = useMemo(() => {
    const last = full.days[full.days.length - 1];
    if (!last) return null;
    return { sigma: last.sigma, atr: last.atr };
  }, [full]);

  // 中央値（読みの目安）
  const medians = useMemo(() => {
    if (scaledPeriod.length === 0) return null;
    const med = (v: number[]) => { const s = [...v].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
    return { up: med(scaledPeriod.map((d) => d.up)), down: med(scaledPeriod.map((d) => d.down)) };
  }, [scaledPeriod]);

  // ── 到達割合の曲線（Canvas2D：横軸は値幅で時間ではない） ──
  const curveRef = useRef<HTMLCanvasElement>(null);
  const hasGroups = groups != null;
  const [curveW, setCurveW] = useState(0);
  useEffect(() => {
    const el = curveRef.current?.parentElement;
    if (!el) return;
    const ro = new ResizeObserver(() => setCurveW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasGroups]);

  useEffect(() => {
    const canvas = curveRef.current;
    if (!canvas || !groups) return;
    const r = initCanvas(canvas, CURVE_H);
    if (!r) return;
    const { ctx, width, height } = r;
    const pw = width - MARGIN.left - MARGIN.right;
    const ph = height - MARGIN.top - MARGIN.bottom;
    const xMax = grid[grid.length - 1];
    const sx = (x: number) => MARGIN.left + (x / xMax) * pw;
    const sy = (p: number) => MARGIN.top + (1 - p) * ph;

    // グリッドと目盛り
    ctx.font = "10px sans-serif";
    ctx.fillStyle = CHART_COLORS.ink;
    ctx.strokeStyle = CHART_COLORS.grid;
    ctx.lineWidth = 1;
    ctx.textAlign = "right";
    for (let p = 0; p <= 1.0001; p += 0.2) {
      ctx.beginPath(); ctx.moveTo(MARGIN.left, sy(p)); ctx.lineTo(MARGIN.left + pw, sy(p)); ctx.stroke();
      ctx.fillText(`${Math.round(p * 100)}%`, MARGIN.left - 4, sy(p) + 3);
    }
    ctx.textAlign = "center";
    const ticks = unit === "pct" ? [0, 0.01, 0.02, 0.03, 0.04, 0.05] : [0, 0.5, 1, 1.5, 2, 2.5, 3];
    for (const t of ticks) {
      ctx.beginPath(); ctx.moveTo(sx(t), MARGIN.top); ctx.lineTo(sx(t), MARGIN.top + ph); ctx.stroke();
      // 目盛りは短く（スマホ幅で「0.00σ」が重ならないように）
      const tickLabel = unit === "pct" ? `${Math.round(t * 100)}%` : `${t}${unit === "sigma" ? "σ" : ""}`;
      ctx.fillText(tickLabel, sx(t), MARGIN.top + ph + 13);
    }
    ctx.fillText(
      unit === "pct" ? "寄りからの値幅 x" : `寄りからの値幅 x（${unit === "sigma" ? "日次σ" : "ATR"}の倍数）`,
      MARGIN.left + pw / 2, height - 4,
    );
    ctx.strokeStyle = CHART_COLORS.axis;
    ctx.beginPath(); ctx.moveTo(MARGIN.left, MARGIN.top); ctx.lineTo(MARGIN.left, MARGIN.top + ph); ctx.lineTo(MARGIN.left + pw, MARGIN.top + ph); ctx.stroke();

    const pts = groups.a.curve.points;
    const band = (key: "up" | "down" | "both", color: string) => {
      ctx.beginPath();
      pts.forEach((p, i) => { const X = sx(p.x), Y = sy(p[key].hi); if (i === 0) ctx.moveTo(X, Y); else ctx.lineTo(X, Y); });
      for (let i = pts.length - 1; i >= 0; i--) ctx.lineTo(sx(pts[i].x), sy(pts[i][key].lo));
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
    };
    const line = (curve: ReachCurve, key: "up" | "down" | "both", color: string, dashed: boolean, w: number) => {
      ctx.beginPath();
      curve.points.forEach((p, i) => { const X = sx(p.x), Y = sy(p[key].p); if (i === 0) ctx.moveTo(X, Y); else ctx.lineTo(X, Y); });
      ctx.strokeStyle = color; ctx.lineWidth = w;
      ctx.setLineDash(dashed ? [5, 4] : []);
      ctx.stroke();
      ctx.setLineDash([]);
    };
    band("up", "rgba(22,163,74,0.15)");
    band("down", "rgba(220,38,38,0.15)");
    band("both", "rgba(126,34,206,0.12)");
    if (groups.b) {
      line(groups.b.curve, "up", DIRECTION_COLORS.up, true, 1.5);
      line(groups.b.curve, "down", DIRECTION_COLORS.down, true, 1.5);
      line(groups.b.curve, "both", PURPLE, true, 1.5);
    }
    line(groups.a.curve, "up", DIRECTION_COLORS.up, false, 2);
    line(groups.a.curve, "down", DIRECTION_COLORS.down, false, 2);
    line(groups.a.curve, "both", PURPLE, false, 2);

    // 選択中の値幅
    const X = sx(xSel);
    ctx.strokeStyle = CHART_COLORS.reference;
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.moveTo(X, MARGIN.top); ctx.lineTo(X, MARGIN.top + ph); ctx.stroke();
    ctx.setLineDash([]);
    const p = pts[safeIdx];
    for (const [key, color] of [["up", DIRECTION_COLORS.up], ["down", DIRECTION_COLORS.down], ["both", PURPLE]] as const) {
      ctx.beginPath(); ctx.arc(X, sy(p[key].p), 3.5, 0, Math.PI * 2); ctx.fillStyle = color; ctx.fill();
    }
  }, [groups, grid, unit, xSel, safeIdx, curveW]);

  // 曲線上をなぞる・タップすると値幅を選ぶ
  const onCurvePointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const pw = rect.width - MARGIN.left - MARGIN.right;
    const t = (e.clientX - rect.left - MARGIN.left) / pw;
    if (t < -0.02 || t > 1.02) return;
    const i = Math.round(Math.max(0, Math.min(1, t)) * (grid.length - 1));
    setXIdx(i);
  };

  const curveDescription = useMemo(() => {
    if (!groups || !sel) return "寄りからの到達割合の曲線。計算できるデータが不足しています。";
    return `寄り値から値幅xに届いた日の割合の曲線（${groups.a.label}${groups.a.curve.n}日）。x=${fmtX(xSel, unit)}で、上に届いた日${pct1(sel.up.p)}、下に届いた日${pct1(sel.down.p)}、両方に届いた日${pct1(sel.both.p)}。`;
  }, [groups, sel, xSel, unit]);

  // ── 日ごとの棒（lightweight-charts：横軸は日付） ──
  const barRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const linesRef = useRef<IPriceLine[]>([]);
  const [hover, setHover] = useState<{ time: string; up: number; down: number; close: number } | null>(null);
  const barByTime = useMemo(() => new Map(scaledAll.map((d) => [d.time, d])), [scaledAll]);
  const barByTimeRef = useRef(barByTime);
  useEffect(() => { barByTimeRef.current = barByTime; }, [barByTime]);

  useEffect(() => {
    const el = barRef.current;
    if (!el) return;
    const chart = createChart(el, {
      layout: { background: { color: "#ffffff" }, textColor: "#333" },
      grid: { vertLines: { color: "#f0f0f0" }, horzLines: { color: "#f0f0f0" } },
      width: el.clientWidth,
      height: BAR_H,
      rightPriceScale: { visible: true },
      timeScale: { timeVisible: false },
    });
    chartRef.current = chart;
    const series = chart.addSeries(CandlestickSeries, { ...CANDLESTICK_OPTIONS, priceLineVisible: false, lastValueVisible: false });
    seriesRef.current = series;
    series.createPriceLine({ price: 0, color: CHART_COLORS.reference, lineWidth: 1, lineStyle: LineStyle.Solid, axisLabelVisible: true, title: "始値" });

    chart.subscribeCrosshairMove((param) => {
      if (!param.time) { setHover(null); return; }
      const d = barByTimeRef.current.get(String(param.time));
      setHover(d ?? null);
    });
    const ro = new ResizeObserver(() => chart.applyOptions({ width: el.clientWidth }));
    ro.observe(el);
    return () => {
      ro.disconnect();
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
      linesRef.current = [];
    };
  }, []);

  const k = unit === "pct" ? 100 : 1;
  useEffect(() => {
    const series = seriesRef.current;
    if (!series) return;
    series.setData(scaledAll.map((d) => ({
      time: d.time as Time,
      open: 0,
      high: d.up * k,
      low: -d.down * k,
      close: d.close * k,
    })));
    series.applyOptions({
      priceFormat: { type: "custom", minMove: 0.01, formatter: (v: number) => (unit === "pct" ? `${v.toFixed(2)}%` : v.toFixed(2)) },
    });
  }, [scaledAll, unit, k]);

  useEffect(() => {
    if (chartRef.current && prices.length > 0) setInitialVisibleRange(chartRef.current, prices, period);
  }, [prices, period, unit]);

  useEffect(() => {
    const series = seriesRef.current;
    if (!series) return;
    for (const l of linesRef.current) series.removePriceLine(l);
    linesRef.current = [
      series.createPriceLine({ price: xSel * k, color: DIRECTION_COLORS.up, lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: `+${fmtX(xSel, unit)}` }),
      series.createPriceLine({ price: -xSel * k, color: DIRECTION_COLORS.down, lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: `−${fmtX(xSel, unit)}` }),
    ];
  }, [xSel, k, unit, scaledAll]);

  // ── 表 ──
  const levels = keyLevels(unit);
  const levelIdx = levels.map((lv) => grid.findIndex((g) => Math.abs(g - lv) < 1e-9));

  const ex = periodExcluded;
  const nExcluded = ex.invalid + ex.flat + ex.inconsistent;

  return (
    <div className="bg-white rounded-lg border border-gray-200 p-4">
      <h3 className="font-bold text-gray-800 mb-1">寄りから何%動いたか（到達割合）</h3>
      <p className="text-xs text-gray-500 mb-3">
        当日の始値を0%に置き、高値が +x、安値が −x に届いた日が何割あったかを値幅ごとに数えます。過去の分布であり、将来の約定を保証するものではありません。
      </p>

      {/* 操作 */}
      <div className="flex flex-wrap gap-x-4 gap-y-2 text-xs mb-3">
        <label className="flex items-center gap-1">
          <span className="text-gray-600">単位</span>
          <select
            className="border border-gray-300 rounded px-1 py-0.5"
            value={unit}
            onChange={(e) => {
              const next = e.target.value as ReachUnit;
              setUnit(next);
              setXIdx(next === "pct" ? 10 : 20); // 1.0% / 1.00σ
            }}
          >
            {UNIT_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-1">
          <span className="text-gray-600">比較</span>
          <select
            className="border border-gray-300 rounded px-1 py-0.5"
            value={mode}
            onChange={(e) => setMode(e.target.value as CompareMode)}
          >
            {COMPARE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-2 grow min-w-[220px]">
          <span className="text-gray-600 whitespace-nowrap">値幅 x = <b className="font-mono">{fmtX(xSel, unit)}</b></span>
          <input
            type="range"
            min={0}
            max={grid.length - 1}
            step={1}
            value={safeIdx}
            onChange={(e) => setXIdx(Number(e.target.value))}
            className="grow"
            aria-label="値幅 x"
          />
        </label>
      </div>

      {/* 標本の開示 */}
      <p className="text-[11px] text-gray-500 mb-3 leading-relaxed">
        選択期間 {ex.total}本 → 集計 <b>{scaledPeriod.length}日</b>
        {groups?.a.curve.from && `（${periodDays[0]?.time}〜${periodDays[periodDays.length - 1]?.time}）`}。
        除外 {nExcluded}本
        {nExcluded > 0 && `（四本値の欠損・0以下 ${ex.invalid}／O=H=L=C の日 ${ex.flat}／高安と始終値の不整合 ${ex.inconsistent}）`}
        {unit !== "pct" && noVolHistory > 0 && `。さらに直前${VOL_WINDOW}日の履歴が無い ${noVolHistory}日を除外`}
        。
        {unit !== "pct" && latestScale && (
          <>
            {" "}最新日の尺度: 1σ = {latestScale.sigma != null ? `${(latestScale.sigma * 100).toFixed(2)}%` : "—"}、
            1ATR = {latestScale.atr != null ? `${(latestScale.atr * 100).toFixed(2)}%` : "—"}。
          </>
        )}
        {mode === "full" && periodCovered && " 選択期間が全履歴を覆っているため、2本の曲線は重なります。"}
      </p>

      {!groups || !sel ? (
        <p className="text-sm text-gray-500">集計できる日が足りません。</p>
      ) : (
        <>
          {/* 読み取り */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs mb-3">
            <div className="p-2 rounded bg-green-50 border border-green-100">
              <div className="text-gray-600">寄りから <b>+{fmtX(xSel, unit)}</b> に届いた日</div>
              <div className="font-mono text-base font-semibold text-green-700">{pct1(sel.up.p)} <span className="text-xs font-normal">（{wari(sel.up.p)}）</span></div>
              <div className="text-gray-500">95%CI {pct1(sel.up.lo)}–{pct1(sel.up.hi)}・{sel.up.k}/{sel.up.n}日</div>
              <div className="text-gray-600 mt-1">寄りの +{fmtX(xSel, unit)} に置いた売り指値は、過去{wari(sel.up.p)}の日で日中に届いた計算です。</div>
            </div>
            <div className="p-2 rounded bg-red-50 border border-red-100">
              <div className="text-gray-600">寄りから <b>−{fmtX(xSel, unit)}</b> まで下げた日</div>
              <div className="font-mono text-base font-semibold text-red-700">{pct1(sel.down.p)} <span className="text-xs font-normal">（{wari(sel.down.p)}）</span></div>
              <div className="text-gray-500">95%CI {pct1(sel.down.lo)}–{pct1(sel.down.hi)}・{sel.down.k}/{sel.down.n}日</div>
              <div className="text-gray-600 mt-1">寄りの −{fmtX(xSel, unit)} に置いた売りの逆指値は、過去{wari(sel.down.p)}の日で引っかかった計算です。</div>
            </div>
            <div className="p-2 rounded bg-purple-50 border border-purple-100">
              <div className="text-gray-600">上下<b>両方</b>に届いた日</div>
              <div className="font-mono text-base font-semibold" style={{ color: PURPLE }}>{pct1(sel.both.p)}</div>
              <div className="text-gray-500">95%CI {pct1(sel.both.lo)}–{pct1(sel.both.hi)}・どちらか一方以上 {pct1(sel.either.p)}</div>
              <div className="text-gray-600 mt-1">両方に届いた日は、日足ではどちらが先だったか分かりません。</div>
            </div>
          </div>

          {/* 曲線 */}
          <div className="mb-1 flex flex-wrap gap-x-3 text-[11px] text-gray-600">
            <span><span className="inline-block w-4 h-0.5 align-middle mr-1" style={{ background: DIRECTION_COLORS.up }} />P(高値 ≥ 寄り+x)</span>
            <span><span className="inline-block w-4 h-0.5 align-middle mr-1" style={{ background: DIRECTION_COLORS.down }} />P(安値 ≤ 寄り−x)</span>
            <span><span className="inline-block w-4 h-0.5 align-middle mr-1" style={{ background: PURPLE }} />両方に届いた</span>
            <span>実線＋帯＝{groups.a.label}（帯は95%CI）{groups.b && `／破線＝${groups.b.label}`}</span>
          </div>
          <div className="w-full mb-1">
            <AccessibleCanvas
              ref={curveRef}
              description={curveDescription}
              className="w-full rounded border border-gray-100 touch-none cursor-crosshair"
              style={{ height: CURVE_H }}
              onPointerMove={onCurvePointer}
              onPointerDown={onCurvePointer}
            />
          </div>
          <p className="text-[11px] text-gray-500 mb-3">
            曲線をなぞる・タップすると値幅 x を選べます。
            {medians && ` 中央値: 上の伸び ${fmtX(medians.up, unit)}、下の伸び ${fmtX(medians.down, unit)}（曲線が50%を横切る位置）。`}
          </p>

          {/* 主要な値幅の表 */}
          <div className="overflow-x-auto mb-4">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-gray-500 border-b border-gray-200">
                  <th className="py-1 pr-2 text-left font-normal">値幅 x</th>
                  <th className="py-1 px-2 text-right font-normal">+x 到達（95%CI）</th>
                  <th className="py-1 px-2 text-right font-normal">−x 到達（95%CI）</th>
                  <th className="py-1 px-2 text-right font-normal">両方</th>
                  <th className="py-1 px-2 text-right font-normal">どちらか</th>
                  {groups.b && <th className="py-1 px-2 text-right font-normal">{groups.b.label}: +x / −x</th>}
                  {mode === "halves" && <th className="py-1 pl-2 text-right font-normal">差のp（+x / −x）</th>}
                </tr>
              </thead>
              <tbody>
                {levels.map((lv, j) => {
                  const i = levelIdx[j];
                  if (i < 0) return null;
                  const a = groups.a.curve.points[i];
                  const b = groups.b?.curve.points[i];
                  const tu = b && mode === "halves" ? twoProportionTest(a.up, b.up) : null;
                  const td = b && mode === "halves" ? twoProportionTest(a.down, b.down) : null;
                  const fp = (t: ReturnType<typeof twoProportionTest>) =>
                    t ? <span className={t.p < 0.05 ? "font-semibold text-gray-800" : "text-gray-500"}>{t.p < 0.001 ? "<0.001" : t.p.toFixed(3)}</span> : "—";
                  return (
                    <tr key={lv} className={`border-b border-gray-100 ${i === safeIdx ? "bg-yellow-50" : ""}`}>
                      <td className="py-1 pr-2 font-mono">
                        <button type="button" className="underline decoration-dotted" onClick={() => setXIdx(i)}>{fmtX(lv, unit)}</button>
                      </td>
                      <td className="py-1 px-2 text-right font-mono text-green-700">{pct1(a.up.p)} <span className="text-gray-400">({pct1(a.up.lo)}–{pct1(a.up.hi)})</span></td>
                      <td className="py-1 px-2 text-right font-mono text-red-700">{pct1(a.down.p)} <span className="text-gray-400">({pct1(a.down.lo)}–{pct1(a.down.hi)})</span></td>
                      <td className="py-1 px-2 text-right font-mono" style={{ color: PURPLE }}>{pct1(a.both.p)}</td>
                      <td className="py-1 px-2 text-right font-mono">{pct1(a.either.p)}</td>
                      {b && <td className="py-1 px-2 text-right font-mono text-gray-600">{pct1(b.up.p)} / {pct1(b.down.p)}</td>}
                      {mode === "halves" && <td className="py-1 pl-2 text-right font-mono">{fp(tu)} / {fp(td)}</td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <p className="mt-1 text-[10px] text-gray-500 leading-relaxed">
              集計 {groups.a.label} {groups.a.curve.n}日{groups.b && `、${groups.b.label} ${groups.b.curve.n}日`}。
              届いたかどうかは「高値 ≥ 始値×(1+x)」「安値 ≤ 始値×(1−x)」で判定しています（ちょうど届いた日も含む）。
              {mode === "halves" && " 差のpは2群の比率の z 検定です。値幅はボラの持続で日ごとに似るため、pは小さめ（有意に出やすい）に出ます。"}
              {mode === "full" && " 全期間は選択期間を含むため、差の検定はしていません。"}
              {mode === "full" && (() => {
                const fe = full.excluded;
                const n = fe.invalid + fe.flat + fe.inconsistent;
                return ` 全期間 ${fe.total}本のうち除外 ${n}本${n > 0 ? `（欠損・0以下 ${fe.invalid}／O=H=L=C ${fe.flat}／不整合 ${fe.inconsistent}）` : ""}${unit !== "pct" ? `、直前${VOL_WINDOW}日の履歴が無い日も除外` : ""}。`;
              })()}
              {selB && ` x=${fmtX(xSel, unit)} の${groups.b?.label}: +x ${pct1(selB.up.p)}、−x ${pct1(selB.down.p)}。`}
            </p>
          </div>
        </>
      )}

      {/* 日ごとの棒 */}
      <div className="mb-1 text-xs text-gray-600 font-medium">
        日ごとの値幅（始値=0、ヒゲ=安値〜高値、胴=始値→終値{unit === "pct" ? "、単位%" : unit === "sigma" ? "、単位σ" : "、単位ATR"}）
      </div>
      <div className="text-[11px] text-gray-500 mb-1 min-h-[1.25rem]">
        {hover
          ? `${hover.time}: 高値 +${fmtX(hover.up, unit)} ／ 安値 −${fmtX(hover.down, unit)} ／ 終値 ${hover.close >= 0 ? "+" : "−"}${fmtX(Math.abs(hover.close), unit)}`
          : `破線は選んだ値幅 ±${fmtX(xSel, unit)}。ヒゲが破線を越えた日が「届いた日」です。`}
      </div>
      <div ref={barRef} className="w-full rounded border border-gray-100" />

      <AnalysisGuide title="寄り基準の到達割合の詳細理論">
        <p className="font-medium text-gray-700">1. 手法の概要</p>
        <p>
          毎日「始値で何かをしたら、その日のうちに上下どこまで動いたか」を、始値を0%に置いて測ります。
          そのうえで、値幅 x ごとに「高値が始値の +x 以上に届いた日」「安値が始値の −x 以下まで下げた日」が全体の何割だったかを数え、x を横軸にした曲線にします。
          「+1% の売り指値は過去に何割の日で届いたか」「−2% の逆指値は何割の日で引っかかったか」を、値幅を動かしながら1枚で読むための図です。
        </p>
        <p>
          同じ u・d を使う既存の分析との違い: <b>MFE/MAE 分析</b>（同じ節）は u と −d の平均・移動平均・散布図で「ふつうどれくらい動くか」を見ます。
          この分析は平均ではなく<b>値幅ごとの到達割合（分布の裾）</b>を見ます。
          数日保有したときの利確・損切りの幅は <b>最適 TP/SL（保有期間別 MFE/MAE）</b>、終値が高安のどこで引けたかは <b>Close Position分析</b>、
          高値・安値が何時に付いたか（どちらが先か）は「いつ買って、いつ降りるか」節の <b>高値・安値の時間帯分析</b>（日中足）を見てください。
        </p>

        <p className="font-medium text-gray-700">2. 数式</p>
        <p>営業日 t の始値 O<sub>t</sub>・高値 H<sub>t</sub>・安値 L<sub>t</sub>・終値 C<sub>t</sub> から、</p>
        <p className="font-mono text-xs">u<sub>t</sub> = H<sub>t</sub>/O<sub>t</sub> − 1 （上の伸び、≥ 0）</p>
        <p className="font-mono text-xs">d<sub>t</sub> = L<sub>t</sub>/O<sub>t</sub> − 1 （下の伸び、≤ 0）、m<sub>t</sub> = −d<sub>t</sub> = 1 − L<sub>t</sub>/O<sub>t</sub></p>
        <p>
          H ≥ O ≥ L なので u と m はいつも0以上です。値幅 x ≥ 0 に対し、集計対象の日数を N として
        </p>
        <p className="font-mono text-xs">
          P̂<sub>上</sub>(x) = (1/N) Σ<sub>t</sub> 1[u<sub>t</sub> ≥ x]、 P̂<sub>下</sub>(x) = (1/N) Σ<sub>t</sub> 1[m<sub>t</sub> ≥ x]
        </p>
        <p className="font-mono text-xs">
          P̂<sub>両方</sub>(x) = (1/N) Σ<sub>t</sub> 1[min(u<sub>t</sub>, m<sub>t</sub>) ≥ x]、 P̂<sub>どちらか</sub>(x) = (1/N) Σ<sub>t</sub> 1[max(u<sub>t</sub>, m<sub>t</sub>) ≥ x]
        </p>
        <p>
          1[·] は条件を満たせば1、満たさなければ0の関数です。両方届く ⟺ 小さいほうも x 以上、どちらかに届く ⟺ 大きいほうが x 以上、なので min・max で書けます。
          恒等式 P̂<sub>どちらか</sub> = P̂<sub>上</sub> + P̂<sub>下</sub> − P̂<sub>両方</sub> が成り立ちます（包除原理）。
          P̂<sub>上</sub>(x) は u の経験生存関数（1 − 経験分布関数）そのもので、x が大きくなるほど減ります（単調非増加）。x = 0 では必ず1です。
        </p>
        <p>
          <b>95%信頼区間（Wilson 区間）</b>: 届いた日数 k、全日数 N、p̂ = k/N、z = 1.96 として
        </p>
        <p className="font-mono text-xs">
          中心 = (p̂ + z²/(2N)) / (1 + z²/N)、 半幅 = z·√(p̂(1−p̂)/N + z²/(4N²)) / (1 + z²/N)
        </p>
        <p>
          「各日が独立に確率 p で届く」と仮定したとき、検定 |p̂ − p| / √(p(1−p)/N) ≤ z を満たす p の範囲を p について解いた2次方程式の解です。
          p̂ が0や1に近いときも区間が [0,1] からはみ出さず、通常の p̂ ± z√(p̂(1−p̂)/N) より正確です。
        </p>
        <p>
          <b>σ単位・ATR単位</b>: 当日を含めない直前20日の尺度 s<sub>t</sub> で割り、u<sub>t</sub>/s<sub>t</sub>、m<sub>t</sub>/s<sub>t</sub> を同じ式で数えます。
          σ<sub>t</sub> は日 t−20〜t−1 の対数リターン r = ln(C<sub>k</sub>/C<sub>k−1</sub>) の標準偏差（不偏）、
          ATR<sub>t</sub> は同じ20日の True Range TR<sub>k</sub> = max(H<sub>k</sub>−L<sub>k</sub>, |H<sub>k</sub>−C<sub>k−1</sub>|, |L<sub>k</sub>−C<sub>k−1</sub>|) の平均を C<sub>t−1</sub> で割ったものです。
          当日を含めないのは、寄りの時点で分かっている情報だけで値幅を決めるためです（当日の高安を尺度に入れると、値幅を自分自身で割ることになる）。
        </p>
        <p>
          <b>前半 vs 後半の差</b>: 2群の届いた日数 k₁, k₂、日数 N₁, N₂、プールした比率 p̄ = (k₁+k₂)/(N₁+N₂) として
          z = (p̂₁ − p̂₂) / √(p̄(1−p̄)(1/N₁ + 1/N₂))、p = 2(1 − Φ(|z|))。
        </p>

        <p className="font-medium text-gray-700">3. 専門用語の日本語定義</p>
        <ul className="list-disc pl-5 space-y-1">
          <li><b>寄り値（始値）</b>: その日の最初の約定価格。ここでは「始値で建てた・始値を見て注文を置いた」ときの基準点。</li>
          <li><b>到達割合</b>: 寄りから見て値幅 x の価格に、日中に一度でも届いた日の割合。届いた後に戻ったかどうかは問わない。</li>
          <li><b>指値</b>: 「この価格かそれより有利なら売買する」注文。売り指値は価格が上がって届けば約定する。</li>
          <li><b>逆指値（ストップ注文）</b>: 「この価格まで不利に動いたら売買する」注文。損切りに使う。</li>
          <li><b>生存関数</b>: 「値が x 以上になる確率」を x の関数として表したもの。到達割合の曲線はこれの経験版。</li>
          <li><b>信頼区間（95%CI）</b>: 同じ作り方で区間を何度も作ると、その95%が真の割合を含むような幅。標本が少ないほど広い。</li>
          <li><b>日次σ（ボラティリティ）</b>: 1日あたりの値動きの標準的な大きさ。対数リターンの標準偏差。</li>
          <li><b>ATR（Average True Range）</b>: 前日終値からの窓も含めた1日の値幅の平均。</li>
        </ul>

        <p className="font-medium text-gray-700">4. 直感的な例え</p>
        <p>
          走り高跳びのバーの高さを変えながら「この高さを跳べた日は何割あったか」を数えるようなものです。
          バー（値幅 x）を低くすればほぼ毎日越えられ、高くすれば越えられる日は減っていきます。
          上向きのバーと下向きのバーを別々に数え、その両方を越えた日（上にも下にも大きく振れた日）も数えています。
          σ単位は「その日の選手の調子（直近のボラ）に合わせてバーの高さを変える」ことに当たり、荒れた時期と静かな時期を同じ物差しで比べられます。
        </p>

        <p className="font-medium text-gray-700">5. 結果の読み方</p>
        <ul className="list-disc pl-5 space-y-1">
          <li>緑の曲線が x=1% で0.4なら、「寄りから +1% に届いた日は過去約4割」。+1% の売り指値は約4割の日で日中に届いた、と読みます。</li>
          <li>赤の曲線が x=2% で0.15なら、「寄りから −2% まで下げた日は約1.5割」。−2% の逆指値が引っかかった日が約1.5割です。</li>
          <li>同じ x で緑が赤より高ければ、寄り後に上へ伸びやすかった期間です。差が信頼区間の帯の幅より小さければ、上下差はほぼ無いと読みます。</li>
          <li>紫（両方）が高い値幅、たとえば x=1% で2割を超えるなら、その幅の利確と損切りを両方置くと「どちらが先か」で結果が決まる日が多く、日足だけでは損益を見積もれません。</li>
          <li>曲線が50%を横切る x が中央値です。「半分の日はここまでは届く」幅の目安になります。</li>
          <li>比較で破線と実線の差が帯の外に出ていれば、期間によって値幅の出方が違います。%単位でずれていてσ単位でそろうなら、違いはボラの大きさだけで説明できます。</li>
          <li>前半 vs 後半で差のpが0.05未満でも、値幅は日ごとに似る（自己相関する）ためpは甘めです。0.01未満を目安にしてください。</li>
        </ul>

        <p className="font-medium text-gray-700">6. 投資判断への活用</p>
        <ul className="list-disc pl-5 space-y-1">
          <li><b>利確幅の下調べ</b>: 寄りで建てて当日中に利確したいとき、利確の指値を何%に置くと過去何割の日で届いたかが分かります。幅を広げると1回の利益は増えますが、届く日は減ります。</li>
          <li><b>損切り幅の下調べ</b>: 逆指値を浅く置きすぎると、ふだんの振れだけで何割もの日に引っかかります。赤の曲線が十分下がる値幅が、ふだんの振れで切られにくい幅の目安です。</li>
          <li><b>両方に届く割合を見る</b>: 利確と損切りを同時に置くなら、紫の曲線の高さが「日足では結果が分からない日」の割合です。ここが高いなら日中足（高値・安値の時間帯分析）で順序を確かめる必要があります。</li>
          <li><b>σ単位で幅を決める</b>: 荒れた時期は固定%の逆指値がすぐ引っかかります。σ単位の曲線が時期によらず安定しているなら、幅を「直近σの何倍」で決めると時期をまたいで同じ確率に近づけられます。</li>
          <li>到達割合だけでは期待損益は決まりません。届かなかった日の引け値（Close Position）や、手数料・スリッページを合わせて考えてください。ここに出ているのは過去の分布で、売買の推奨ではありません。</li>
        </ul>

        <p className="font-medium text-gray-700">7. 注意点・限界</p>
        <ul className="list-disc pl-5 space-y-1">
          <li><b>日足では高値と安値のどちらが先かが分からない。</b>「両方に届いた日」に利確と損切りを両方置いていた場合、どちらが約定したかはこの図からは決められません。順序は日中足（高値・安値の時間帯分析）で確かめてください。</li>
          <li><b>過去の割合は将来の約定確率を保証しない。</b>ボラティリティの水準や相場の地合いが変われば割合も変わります。信頼区間は「各日が独立で、確率が一定」という仮定のもとでの幅で、ボラが日ごとに似る実際の相場ではもっと広く見るべきです。</li>
          <li><b>曜日や時期で変わる。</b>決算発表・SQ・配当落ち・連休明けなどで値幅の出方は大きく変わり、ここではそれらを混ぜて数えています。期間の比較やσ単位で時期の違いを確かめてください。</li>
          <li>届いたこと（高値 ≥ 指値）と約定したことは同じではありません。高値ちょうどの指値は板の順番で約定しないことがあり、呼値の刻みで実際の価格もずれます。逆指値は値が飛ぶと不利な価格で約定します。</li>
          <li>始値そのもので建てられるとは限りません（寄付きの成行でも気配次第）。また前日終値からの窓（ギャップ）はこの図に含まれません。夜間の動きは窓の分析を見てください。</li>
          <li>O=H=L=C の日（出来高0の幻の行や、終値だけの系列）・四本値が欠けた日・高安と始終値が矛盾する日は除外し、件数を上に表示しています。</li>
        </ul>
      </AnalysisGuide>
    </div>
  );
}
