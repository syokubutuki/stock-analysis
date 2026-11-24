"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  WatchlistItem,
  WatchKind,
  getWatchlist,
  addToWatchlist,
  addManyToWatchlist,
  removeFromWatchlist,
  updateWatchlistItem,
  effectiveKind,
} from "../lib/watchlist";
import { UNIVERSES, getUniverse } from "../lib/universes";
import {
  Horizon,
  HORIZON_CONFIG,
  HORIZONS,
  SignalDigest,
  Position,
  evaluateHeld,
  evaluateTarget,
  HeldEval,
  TargetEval,
  HELD_BADGE_META,
  TARGET_BADGE_META,
  emptyDigest,
} from "../lib/signal-digest";
import {
  PortfolioSnapshot,
  DiffResult,
  getSnapshot,
  saveSnapshot,
  diffAgainstSnapshot,
} from "../lib/portfolio-snapshot";
import { usePortfolioData } from "../hooks/usePortfolioData";
import { PricePoint } from "../lib/types";
import { usePortfolioDigests } from "../hooks/usePortfolioDigests";
import { useBadgeBacktest } from "../hooks/useBadgeBacktest";
import { useStopCompare } from "../hooks/useStopCompare";
import { classifySignalEvent, SIGNAL_EVENT_META } from "../lib/signal-digest";
import { BacktestResult } from "../lib/badge-backtest";
import { ACCOUNT_KIND_LABELS, type AccountKind } from "../lib/today-types";
import AccordionSection, { AccordionItem } from "../components/analysis/AccordionSection";
import dynamic from "next/dynamic";

const GrowthIntuitionPanel = dynamic(
  () => import("../components/analysis/GrowthIntuitionPanel"),
  { ssr: false }
);
const CorrelationDragChart = dynamic(
  () => import("../components/analysis/CorrelationDragChart"),
  { ssr: false }
);
const ExceedanceCorrelationChart = dynamic(
  () => import("../components/analysis/ExceedanceCorrelationChart"),
  { ssr: false }
);
const YourPortfolioDragPanel = dynamic(
  () => import("../components/analysis/YourPortfolioDragPanel"),
  { ssr: false }
);
const PortfolioRiskPanel = dynamic(
  () => import("../components/analysis/PortfolioRiskPanel"),
  { ssr: false }
);
const EfficientFrontierChart = dynamic(
  () => import("../components/analysis/EfficientFrontierChart"),
  { ssr: false }
);
const CapmSmlChart = dynamic(
  () => import("../components/analysis/CapmSmlChart"),
  { ssr: false }
);
const OosBacktestChart = dynamic(
  () => import("../components/analysis/OosBacktestChart"),
  { ssr: false }
);
const ResampledFrontierChart = dynamic(
  () => import("../components/analysis/ResampledFrontierChart"),
  { ssr: false }
);
const BadgeTrackRecordPanel = dynamic(
  () => import("../components/analysis/BadgeTrackRecordPanel"),
  { ssr: false }
);
const StopComparePanel = dynamic(
  () => import("../components/analysis/StopComparePanel"),
  { ssr: false }
);
const WeekdayUsCrossChart = dynamic(
  () => import("../components/analysis/WeekdayUsCrossChart"),
  { ssr: false }
);
const WeeklyAnalogCrossChart = dynamic(
  () => import("../components/analysis/WeeklyAnalogCrossChart"),
  { ssr: false }
);
const WeekdayCrossSectionChart = dynamic(
  () => import("../components/analysis/WeekdayCrossSectionChart"),
  { ssr: false }
);
const ExitCrossChart = dynamic(
  () => import("../components/analysis/ExitCrossChart"),
  { ssr: false }
);
const WeeklyAllocationChart = dynamic(
  () => import("../components/analysis/WeeklyAllocationChart"),
  { ssr: false }
);
const EntryVsBenchmarkChart = dynamic(
  () => import("../components/analysis/EntryVsBenchmarkChart"),
  { ssr: false }
);
const CrossSectionalEdgeChart = dynamic(
  () => import("../components/analysis/CrossSectionalEdgeChart"),
  { ssr: false }
);
const ParticipationPremiumChart = dynamic(
  () => import("../components/analysis/ParticipationPremiumChart"),
  { ssr: false }
);
const ParticipationCrossChart = dynamic(
  () => import("../components/analysis/ParticipationCrossChart"),
  { ssr: false }
);
const DriftIdentifiabilityChart = dynamic(
  () => import("../components/analysis/DriftIdentifiabilityChart"),
  { ssr: false }
);
const MuSigmaPersistenceChart = dynamic(
  () => import("../components/analysis/MuSigmaPersistenceChart"),
  { ssr: false }
);
const SelectionTiltChart = dynamic(
  () => import("../components/analysis/SelectionTiltChart"),
  { ssr: false }
);
const SectorFactorSelectChart = dynamic(
  () => import("../components/analysis/SectorFactorSelectChart"),
  { ssr: false }
);
const DeriskCrossChart = dynamic(
  () => import("../components/analysis/DeriskCrossChart"),
  { ssr: false }
);

type ViewFilter = "all" | "held" | "target" | "changed";

interface Row {
  item: WatchlistItem;
  kind: WatchKind;
  digest: SignalDigest;
  held?: HeldEval;
  target?: TargetEval;
  badge: string;
  badgeColor: string;
  priority: number;
  diff: DiffResult;
  urgent: boolean; // 要対応(損切り警告 / エントリー好機 / 変化あり)
  sparkCloses: number[]; // 直近終値(ミニチャート用)
  note?: string; // 取得失敗など、判定理由の代わりに出す注記
}

const COLOR_CLASS: Record<string, string> = {
  red: "bg-red-100 text-red-700 border-red-200",
  amber: "bg-amber-100 text-amber-700 border-amber-200",
  green: "bg-green-100 text-green-700 border-green-200",
  gray: "bg-gray-100 text-gray-600 border-gray-200",
};

// 左端の太線(判定色)
const BORDER_CLASS: Record<string, string> = {
  red: "border-l-red-400",
  amber: "border-l-amber-400",
  green: "border-l-green-400",
  gray: "border-l-gray-300",
};

type Tone = "good" | "warn" | "bad" | "neutral";
// 値は常に表示し、色は「注意・警戒」だけを浮かせる(平常はグレー)。
const TONE_TEXT: Record<Tone, string> = {
  good: "text-emerald-700",
  warn: "text-amber-600 font-medium",
  bad: "text-red-600 font-semibold",
  neutral: "text-gray-600",
};

interface SignalStat {
  label: string; // 指標名(短縮)
  display: string; // 表示する実数値
  tone: Tone;
  title: string; // ホバー時の補足
}

// 判定の根拠となる実数値。色は注意/警戒を浮かせるための補助で、数値そのものを見せる。
function signalStats(d: SignalDigest): SignalStat[] {
  const dirArrow = d.direction === "up" ? "↑" : d.direction === "down" ? "↓" : "→";
  const dirTone: Tone = d.highVol ? "bad" : d.direction === "up" ? "good" : d.direction === "down" ? "bad" : "neutral";
  const hurstTone: Tone = d.hurst < 0.45 ? "warn" : "neutral";
  const zTone: Tone = Math.abs(d.meanRevZ) > 2 ? "warn" : "neutral";
  const volTone: Tone = d.volSpike ? "bad" : "neutral";
  const ddTone: Tone = d.drawdownPct < -15 ? "warn" : "neutral";
  return [
    {
      label: "方向",
      display: `${dirArrow}${d.regimeScore >= 0 ? "+" : ""}${d.regimeScore.toFixed(0)}`,
      tone: dirTone,
      title: `レジーム ${d.regime} / スコア${d.regimeScore.toFixed(0)}${d.highVol ? " / 高ボラ" : ""}`,
    },
    { label: "H", display: d.hurst.toFixed(2), tone: hurstTone, title: `Hurst指数 ${d.hurst.toFixed(2)}(<0.5で平均回帰寄り)` },
    { label: "z", display: `${d.meanRevZ >= 0 ? "+" : ""}${d.meanRevZ.toFixed(1)}`, tone: zTone, title: `平均回帰z ${d.meanRevZ.toFixed(2)}` },
    { label: "σ", display: `${d.volForecastPct.toFixed(1)}%`, tone: volTone, title: `GARCH予測σ ${d.volForecastPct.toFixed(2)}%${d.volSpike ? "(急拡大)" : ""}` },
    { label: "DD", display: `${d.drawdownPct.toFixed(0)}%`, tone: ddTone, title: `直近ドローダウン ${d.drawdownPct.toFixed(1)}%` },
  ];
}

export default function PortfolioPage() {
  const router = useRouter();
  const [watchlist, setWatchlist] = useState<WatchlistItem[]>([]);
  const [horizon, setHorizon] = useState<Horizon>("swing");
  const [view, setView] = useState<ViewFilter>("all");
  const [expanded, setExpanded] = useState<Set<string>>(new Set()); // 複数同時に開ける
  const [editing, setEditing] = useState<string | null>(null);

  const toggleExpand = useCallback((ticker: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(ticker)) next.delete(ticker);
      else next.add(ticker);
      return next;
    });
  }, []);
  const [snapshot, setSnapshot] = useState<PortfolioSnapshot | null>(null);
  const [addInput, setAddInput] = useState("");
  // 一括追加。既定は銀行(拡張)＝この画面の主用途。結果は押した直後だけ文言で返す。
  const [bulkUniverse, setBulkUniverse] = useState("sec-bank-wide");
  const [bulkResult, setBulkResult] = useState<string | null>(null);

  useEffect(() => {
    // 株式原論の合流点(/axioms → /portfolio?add=…)からの銘柄追加を受ける(双方向連携)。
    const add = new URLSearchParams(window.location.search).get("add");
    if (add && add.trim()) {
      const t = add.trim().toUpperCase();
      addToWatchlist(t, t);
      router.replace("/portfolio");
    }
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      setWatchlist(getWatchlist());
      setSnapshot(getSnapshot());
    });
    return () => { cancelled = true; };
  }, [router]);

  const tickers = useMemo(() => watchlist.map((w) => w.ticker), [watchlist]);
  const tickerNames = useMemo(
    () => Object.fromEntries(watchlist.map((w) => [w.ticker, w.name])),
    [watchlist]
  );
  const tickerKinds = useMemo(
    () => Object.fromEntries(watchlist.map((w) => [w.ticker, effectiveKind(w)])),
    [watchlist]
  );
  const { data, loading, progress, reload } = usePortfolioData(tickers);
  const pricesByTicker = useMemo(
    () => Object.fromEntries(Object.entries(data).map(([t, d]) => [t, d.prices])) as Record<string, PricePoint[]>,
    [data]
  );

  // 名称の自動補完(整合性): コード追加/URL追加で name=コード のままの項目を、取得済みの
  // 正式名(API)で埋める。ユーザーが設定した名称(name≠コード)は上書きしない。収束保証あり。
  useEffect(() => {
    let changed = false;
    for (const item of watchlist) {
      const fetched = data[item.ticker]?.name;
      if (fetched && fetched !== item.ticker && (!item.name || item.name === item.ticker)) {
        updateWatchlistItem(item.ticker, { name: fetched });
        changed = true;
      }
    }
    if (changed) queueMicrotask(() => setWatchlist(getWatchlist()));
  }, [data, watchlist]);
  // 分析パネルの一括開閉(既定は全て折りたたみ)。
  const [bulk, setBulk] = useState({ nonce: 0, open: false });
  const onBulk = useCallback((open: boolean) => setBulk((b) => ({ nonce: b.nonce + 1, open })), []);
  const { digests, computing } = usePortfolioDigests(data, horizon);
  const { result: backtest, running: btRunning, progress: btProgress, run: runBacktest } =
    useBadgeBacktest(data, horizon);
  const { result: stopCmp, running: scRunning, progress: scProgress, run: runStopCompare } =
    useStopCompare(data, horizon);

  // 判定 + 差分(蒸留は Worker 済み。ここは軽い評価のみ)
  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    for (const item of watchlist) {
      const digest = digests[item.ticker];
      const kind = effectiveKind(item);
      if (!digest) {
        // digest 未着。取得が完了(=data にエントリあり)していて価格ゼロ/エラーなら
        // 「取得失敗」として必ず行を出す(お気に入りとポートフォリオの銘柄を常に揃える)。
        // それ以外(未取得/計算中)は一時状態なので出さない。
        const fetched = data[item.ticker];
        if (fetched && (fetched.error || fetched.prices.length === 0)) {
          out.push({
            item,
            kind,
            digest: emptyDigest(item.ticker, item.name || item.ticker, []),
            badge: "取得失敗",
            badgeColor: "red",
            priority: 8,
            diff: { changed: false, reasons: [], isNew: false },
            urgent: false,
            sparkCloses: [],
            note: `データを取得できません（${fetched.error || "履歴なし"}）。コード誤り/上場廃止の可能性。上部の「再取得」か、この行の「×」で削除を。`,
          });
        }
        continue;
      }
      const sparkCloses = (data[item.ticker]?.prices ?? [])
        .slice(-40)
        .map((p) => p.close);
      let row: Row;
      if (!digest.ok) {
        out.push({
          item,
          kind,
          digest,
          badge: "データ不足",
          badgeColor: "gray",
          priority: 9,
          diff: { changed: false, reasons: [], isNew: false },
          urgent: false,
          sparkCloses,
        });
        continue;
      }
      if (kind === "held") {
        const held = evaluateHeld(digest, item.position);
        const meta = HELD_BADGE_META[held.badge];
        const diff = diffAgainstSnapshot(digest, meta.label, snapshot);
        const urgent = diff.changed || held.badge === "stop";
        row = { item, kind, digest, held, badge: meta.label, badgeColor: meta.color, priority: meta.priority, diff, urgent, sparkCloses };
      } else {
        const target = evaluateTarget(digest, item.position);
        const meta = TARGET_BADGE_META[target.badge];
        const diff = diffAgainstSnapshot(digest, meta.label, snapshot);
        const urgent = diff.changed || target.badge === "entry";
        row = { item, kind, digest, target, badge: meta.label, badgeColor: meta.color, priority: meta.priority, diff, urgent, sparkCloses };
      }
      out.push(row);
    }
    // 変化あり優先 → バッジ優先度 → 保有を先
    out.sort((a, b) => {
      if (a.diff.changed !== b.diff.changed) return a.diff.changed ? -1 : 1;
      if (a.priority !== b.priority) return a.priority - b.priority;
      return a.kind === b.kind ? 0 : a.kind === "held" ? -1 : 1;
    });
    return out;
  }, [watchlist, digests, snapshot, data]);

  const visibleRows = useMemo(() => {
    switch (view) {
      case "held":
        return rows.filter((r) => r.kind === "held");
      case "target":
        return rows.filter((r) => r.kind === "target");
      case "changed":
        return rows.filter((r) => r.diff.changed);
      default:
        return rows;
    }
  }, [rows, view]);

  const changedCount = rows.filter((r) => r.diff.changed).length;

  // グループ化: 要対応(上部に浮上)/ 保有 / 狙い。要対応に入った行は各群から除外。
  const groups = useMemo(() => {
    const urgent = visibleRows.filter((r) => r.urgent);
    const held = visibleRows.filter((r) => !r.urgent && r.kind === "held");
    const target = visibleRows.filter((r) => !r.urgent && r.kind === "target");
    return { urgent, held, target };
  }, [visibleRows]);

  const refreshWatchlist = useCallback(() => setWatchlist(getWatchlist()), []);

  const handleSaveBaseline = useCallback(() => {
    const snap = saveSnapshot(rows.map((r) => ({ digest: r.digest, badge: r.badge })));
    setSnapshot(snap);
  }, [rows]);

  const handleAdd = useCallback(() => {
    const t = addInput.trim().toUpperCase();
    if (!t) return;
    setWatchlist(addToWatchlist(t, t));
    setAddInput("");
  }, [addInput]);

  const handleBulkAdd = useCallback(() => {
    const uni = getUniverse(bulkUniverse);
    if (!uni) return;
    const res = addManyToWatchlist(uni.tickers);
    setWatchlist(res.list);
    setBulkResult(
      res.added === 0
        ? `追加なし（${res.skipped}件はすべて登録済み）`
        : `${res.added}件を追加${res.skipped > 0 ? `（${res.skipped}件は登録済み）` : ""}`
    );
  }, [bulkUniverse]);

  const handleRemove = useCallback((ticker: string) => {
    setWatchlist(removeFromWatchlist(ticker));
  }, []);

  // 銘柄名のインライン編集(横断ヒートマップ等から)。ウォッチリストに永続化。
  const handleRename = useCallback((ticker: string, name: string) => {
    updateWatchlistItem(ticker, { name });
    setWatchlist(getWatchlist());
  }, []);

  const openAnalysis = useCallback(
    (ticker: string) => {
      try {
        localStorage.setItem("sa:lastTicker", ticker);
      } catch {}
      router.push("/");
    },
    [router]
  );

  return (
    <div className="min-h-screen bg-gray-50">
      <header className="bg-white border-b border-gray-200 px-4 py-4">
        <div className="max-w-7xl mx-auto flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold text-gray-900">ポートフォリオ・ダッシュボード</h1>
            <p className="text-sm text-gray-500 mt-1">
              ウォッチリストを横断し、今すべき判断を一覧する
            </p>
          </div>
          <div className="min-w-0 flex flex-wrap items-center gap-2">
            <Link href="/today" className="text-sm text-blue-700 underline underline-offset-2">今日の確認</Link>
            <Link
              href="/axioms"
              className="text-sm text-indigo-600 hover:text-indigo-700 border border-indigo-200 rounded-lg px-3 py-1.5 hover:bg-indigo-50"
            >
              株式原論
            </Link>
            <Link
              href="/strategy"
              className="text-sm text-blue-600 hover:text-blue-700 border border-blue-200 rounded-lg px-3 py-1.5 hover:bg-blue-50"
            >
              戦略ラボ
            </Link>
            <Link
              href="/"
              className="text-sm text-blue-600 hover:text-blue-700 border border-blue-200 rounded-lg px-3 py-1.5 hover:bg-blue-50"
            >
              ← 個別分析へ
            </Link>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 py-6 space-y-4">
        {/* コントロール */}
        <div className="flex flex-wrap items-center gap-3">
          {/* 時間軸トグル */}
          <div className="flex gap-1 bg-gray-100 rounded-lg p-1">
            {HORIZONS.map((h) => (
              <button
                key={h}
                onClick={() => setHorizon(h)}
                className={`px-3 py-1 text-sm rounded-md font-medium transition-colors ${
                  horizon === h ? "bg-white text-blue-600 shadow-sm" : "text-gray-500 hover:text-gray-700"
                }`}
                title={`分析窓 ${HORIZON_CONFIG[h].window}本`}
              >
                {HORIZON_CONFIG[h].label}
              </button>
            ))}
          </div>

          {/* ビューフィルタ */}
          <div className="flex gap-1 text-sm">
            {([
              ["all", "全て"],
              ["held", "保有"],
              ["target", "狙い"],
              ["changed", `変化あり${changedCount > 0 ? ` (${changedCount})` : ""}`],
            ] as [ViewFilter, string][]).map(([v, label]) => (
              <button
                key={v}
                onClick={() => setView(v)}
                className={`px-3 py-1 rounded-lg font-medium transition-colors ${
                  view === v ? "bg-blue-600 text-white" : "bg-gray-100 text-gray-600 hover:bg-gray-200"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex-1" />

          {/* 基準スナップショット */}
          <div className="flex items-center gap-2 text-xs text-gray-500">
            {snapshot ? (
              <span>基準: {new Date(snapshot.savedAt).toLocaleString("ja-JP")}</span>
            ) : (
              <span>基準未保存</span>
            )}
            <button
              onClick={handleSaveBaseline}
              className="px-2 py-1 rounded border border-gray-300 hover:bg-gray-100 text-gray-600"
            >
              現在を基準に保存
            </button>
            <button
              onClick={reload}
              disabled={loading}
              className="px-2 py-1 rounded border border-gray-300 hover:bg-gray-100 text-gray-600 disabled:opacity-50"
            >
              再取得
            </button>
          </div>
        </div>

        {/* 追加 */}
        <div className="flex items-center gap-2 flex-wrap">
          <input
            value={addInput}
            onChange={(e) => setAddInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleAdd()}
            placeholder="銘柄コードを追加 (例: 7203)"
            className="px-3 py-1.5 border border-gray-300 rounded-lg text-sm w-52 uppercase focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          <button
            onClick={handleAdd}
            className="px-3 py-1.5 bg-gray-800 text-white rounded-lg text-sm hover:bg-gray-700"
          >
            追加
          </button>

          {/* ユニバース一括追加。業種バスケットは分析側の選択肢としては既にあったが、
              お気に入りへ流し込む導線が無く、30銘柄を手で打つしかなかった。 */}
          <span className="text-gray-500">|</span>
          <select
            value={bulkUniverse}
            onChange={(e) => {
              setBulkUniverse(e.target.value);
              setBulkResult(null);
            }}
            title={getUniverse(bulkUniverse)?.note}
            className="px-2 py-1.5 border border-gray-300 rounded-lg text-sm bg-white text-gray-700 max-w-56"
          >
            {UNIVERSES.map((u) => (
              <option key={u.id} value={u.id}>
                {u.label}（{u.tickers.length}）
              </option>
            ))}
          </select>
          <button
            onClick={handleBulkAdd}
            className="px-3 py-1.5 border border-gray-300 rounded-lg text-sm text-gray-700 hover:bg-gray-100"
          >
            一括追加
          </button>
          {bulkResult ? (
            <span className="text-xs text-gray-500">{bulkResult}</span>
          ) : null}

          {loading ? (
            <span className="text-xs text-fg-muted">
              取得中… {progress.done}/{progress.total}
            </span>
          ) : computing ? (
            <span className="text-xs text-fg-muted">
              シグナル計算中… {Object.keys(digests).length}/{tickers.length}
            </span>
          ) : null}
        </div>

        {/* 横断分析は数十〜百銘柄を扱うので、銘柄ごとにバナーを出すと画面が埋まる。
            修復のあった銘柄だけを1行に集約して開示する。 */}
        {(() => {
          const repaired = Object.entries(data).filter(
            ([, v]) => (v.dataQuality?.repaired.length ?? 0) > 0
          );
          if (repaired.length === 0) return null;
          return (
            <div className="bg-amber-50 border border-amber-200 text-amber-800 rounded-lg p-3 text-xs">
              <span className="font-medium">データ品質: </span>
              {`${repaired.length}銘柄で配信元の価格スケール破損を検出し、水準を復元しました（`}
              {repaired
                .map(([t, v]) =>
                  `${t}: ${v.dataQuality!.repaired.map((g) => `${g.from}${g.days > 1 ? `〜${g.to}` : ""}`).join("・")}`
                )
                .join(", ")}
              {`）。放置すると σ・β・相関・最適化がすべて壊れます。`}
            </div>
          );
        })()}
        {(() => {
          // 休場日の行の除去は2017〜2018年を含む東証銘柄のほぼ全部に出るので、件数だけを1行で開示する。
          const removed = Object.values(data).filter(
            (v) => (v.dataQuality?.removedClosedDays?.length ?? 0) > 0
          );
          if (removed.length === 0) return null;
          const rows = removed.reduce((s, v) => s + v.dataQuality!.removedClosedDays!.length, 0);
          return (
            <div className="bg-sky-50 border border-sky-200 text-sky-800 rounded-lg p-3 text-xs">
              <span className="font-medium">データ品質: </span>
              {`${removed.length}銘柄で、配信元が東証の休場日に入れていた出来高0・前日終値据え置きの行（計${rows}行）を除去しました。`}
              {`残すと営業日数・曜日別の統計・売買シミュレーションに休場日が立会日として混ざります。`}
            </div>
          );
        })()}

        {watchlist.length === 0 ? (
          <div className="py-16 text-center text-fg-muted">
            ウォッチリストが空です。上の「一括追加」で業種バスケットをまとめて入れるか、
            入力欄／個別分析画面の ★ で1銘柄ずつ追加してください。
          </div>
        ) : (
          <>
          {(() => {
            const dn = Object.keys(data).length;
            const items: AccordionItem[] = [];
            // 系C24: 個別配分の一段手前に「参加の価値（株式プレミアムという床）」を据える。
            // 市場代理を自前取得するためウォッチリスト数に依存せず常設。
            items.push({
              id: "pf-participation-premium",
              title: "参加の価値：株式プレミアムという床（株式原論 C24）",
              subtitle: "何を保有するか＝まず市場に参加する価値を実測。実現プレミアム±SE・t値／参加のg・最大DD／エントリー時刻スイープ（タイミング無関係と床の不安定性）",
              node: <ParticipationPremiumChart />,
            });
            // 系C24 横断: 市場1本の床のあとに、全銘柄の床を並べてソート比較。
            if (tickers.length >= 1) items.push({
              id: "pf-participation-cross",
              title: "床の銘柄横断比較：各銘柄の実現プレミアム（株式原論 C24）",
              subtitle: "全銘柄に参加の価値を実測しソート比較。プレミアム±SE・t値・g・最大DD・床<0窓率／市場の床を基準線に重ね生存者バイアスに注意しつつ横断で床の不確かさを体感",
              node: <ParticipationCrossChart tickers={tickers} pricesByTicker={pricesByTicker} names={tickerNames} />,
            });
            // 系C26: 「ドリフトの高い個別銘柄を選べばよいのでは？」に識別限界から答える不可能性層。
            // C25（束にせよ）の根拠そのものなので、pf-selection-tilt の直前に置く。
            items.push({
              id: "pf-drift-id",
              title: "個別銘柄のドリフトは同定できるか：μ の識別限界（株式原論 C26）",
              subtitle: "μ̂±SE(=σ/√T)・95%CI・必要年数T*=(κσ/Δμ)²／勝者の呪い(真のμ同一というヌルでもトップはSE·√(2lnN)上振れ)をブート実測／Merton非対称性(頻度を上げてもμの精度は不変・σは√nで改善)／James-Stein収縮と順位95%CI／「過去ドリフト上位」の前向き検証。既定の結論は同定不能",
              node: <DriftIdentifiabilityChart tickers={tickers} pricesByTicker={pricesByTicker} names={tickerNames} />,
            });
            // pf-drift-id（1銘柄あたりの推定誤差の理屈）を、横断データで直接確かめる層。
            // 「μ は測れない」を SE の式ではなく「前半→後半で順位が保たれるか」で見せる。
            // σ を対照として並べるのが要点で、片方だけでは「推定が難しい」以上を言えない。
            items.push({
              id: "pf-mu-sigma-persistence",
              title: "σ は続くが μ は続かない：前半→後半で銘柄はどう動くか",
              subtitle: "(σ,μ)平面の前半→後半の矢印＋複利ゼロ線 μ=σ²/2。μ̂とσの順位相関(Spearman)を対比し、Δμが推定誤差√(SE₁²+SE₂²)で説明できるかを比で判定。壁越え判定の反転率は必ず判定余裕 margin=(μ−σ²/2)/(σ/√T)=√T(μ/σ−σ/2) と並べる（反転が少なくてもmargin<1なら頑健ではなく偶然）。marginがσの減少関数であることが「低ボラを選ぶ」の厳密な根拠",
              node: <MuSigmaPersistenceChart tickers={tickers} pricesByTicker={pricesByTicker} names={tickerNames} />,
            });
            // 系C25: 床（C24）の一段先＝特性チルトで床を底上げできるかの前向き検証。
            items.push({
              id: "pf-selection-tilt",
              title: "対象選択による床の底上げ：横断ドリフト・チルト（株式原論 C25）",
              subtitle: "特性(モメンタム/低ボラ/短期反転/トレンド)で対象をチルトし市場等加重(床)への超過ドリフトΔμを前向き検証。t値ハードル(C16)＋BH-FDR＋N_eff(C20)＋生存者バイアス診断。大半は床未達が誠実な既定",
              node: <SelectionTiltChart tickers={tickers} pricesByTicker={pricesByTicker} names={tickerNames} />,
            });
            // 系C29: C26（μでは選べない）→C25（束でチルト）の次に来る「束の中をどう選ぶか」。
            // 特定セクターに意図的に集中している場合、期待リターンの銘柄間差はファクター感応度 b に
            // しか宿らず、b は μ と違い測れる（SE(b̂)=σ_ε/(σ_F√T) は観測頻度で縮む）。
            // P0 はその手前の前提診断だけ: 「そのセクターは本当に自分が思う因子で動いているか」。
            items.push({
              id: "pf-sector-select",
              title: "セクター内選別：ファクター感応度による発掘（株式原論 C29）",
              subtitle: "銀行等のセクター集中を前提に「どの銘柄を買うか」を測れる量だけで決める層。【P0 前提診断】セクター因子(市場直交化)を金利プロキシに回帰したR²・符号・NW t で「そのセクターは本当に金利の賭けか」を検証／μは測れないがbは測れる非対称性(C26との並置)／分散を市場・セクター・固有に3分解し生の相関ρ̄と残差相関ρ̄_εを対比＝高相関の正体は欲しい共通因子か。【P1 感応度ランキング】b̂±SEとS=b/σ_ε順位・James-Stein収縮・順位95%CI・推奨ウェイトw∝b/σ_ε²・市場βと純度の並置(金利プレイのつもりで高βを買う事故の防止)。【P2 持続性】「この順位は来年も同じか」を持続率π(h)=窓をずらした横断共分散/(散らばり−推定誤差)で測り、ブートCIと銘柄ラベル横断シャッフルのヌルを併記／上位k本の生存率と遷移行列／supWaldで構造変化(共通成分と個別を切り分け)／b⁺vs b⁻と市場下落日のbで「暴落増幅」を判定／πを二段収縮でウェイトに翻訳し半減期からリバランス間隔を出す",
              node: <SectorFactorSelectChart tickers={tickers} pricesByTicker={pricesByTicker} names={tickerNames} />,
            });
            // リスク分析(pf-risk)を読む前に「なぜリスクを見る必要があるのか」を体で分からせる層。
            // 数式ゼロの直感（データ不要）→ 合成データ（相関だけを動かす）→ 実データ（自分の分解）の順。
            // 相関の話に入る前に「算術平均と幾何平均は別物」だけを先に体に入れる。データ不要なので常設。
            // data を渡すと①のゲームを実測 σ_p（相関込み／相関ゼロ）で回せる＝合成の体感と自分の資産をつなぐ橋。
            items.push({
              id: "pf-growth-intuition",
              title: "なぜ「期待リターン」は嘘をつくのか：±x%ゲームとコイン投げ",
              subtitle: "クリックするたび資産が動く±x%ゲーム（平均は0%のままなのに減る）／そのゲームを自分のウォッチリストの実測ボラで回す（「実際のあなた」vs「もし相関がゼロだったら」の2ボタン・1回＝1年）／Petersのコイン投げで100人が1回 vs 1人が100回（エルゴード性）／±x%往復表でボラティリティ税σ²/2の正体を確認",
              node: <GrowthIntuitionPanel data={data} horizon={horizon} />,
            });
            // ρ・N・σ はウォッチリストの実測値を初期値に入れる（μ は仮定のまま）。
            // 危機時の平均相関は既存 stressCorrelation（PortfolioRiskPanel と同一定義）で測り、
            // 「平時のあなた」と「暴落時のあなた」を崖の上に2ドットで並べる。
            items.push({
              id: "pf-corr-drag",
              title: "相関だけを動かす：三本の崖と、同期していく値動き",
              subtitle: "ρスライダー1本でN本の値動きが同じ形に揃っていく同期アニメ／g(建玉%)の放物線をρ=0・0.5・0.8で重ね、現在地ドットは動かないのに崖だけが手前にずり寄る／実質銘柄数N_effは等ウェイト版に加えて実際の建玉ウェイト版とペア相関の幅を併記（等ウェイトでは実測Rと等相関近似が恒等的に一致するため）／平時ρと危機時ρを実測し「平時のあなた」「暴落時のあなた」を2ドットで対比、その差Δρはブロック・ブートストラップCIでノイズかどうかを判定",
              node: <CorrelationDragChart data={data} watchlist={watchlist} horizon={horizon} />,
            });
            // 危機時ρ（上下対称な定義）では測れない「下落時 “だけ” 相関が上がる」を、
            // 2変量正規のヌルと比べて検定する。条件付けバイアスはヌル側にも同じだけ効くので差で相殺される。
            if (dn >= 2) items.push({
              id: "pf-exceedance-corr",
              title: "下落時“だけ”相関が上がるか：exceedance correlation と対称ヌル",
              subtitle: "ともに−θσ以下の日の相関ρ⁻とともに+θσ以上の日のρ⁺を θ=0/0.5/1.0/1.5 で測り、同じ無条件相関・同じ標本数のヌルと比較／条件付けバイアス(Boyer-Gibson-Loretan)はヌルにも同じだけ効くので差で相殺／ヌルは3種(符号反転ランダマイゼーション・対称t・2変量正規)を常に併記し、裾の厚さを非対称性と誤認しないか自分で確かめられる／ペア別内訳はBH-FDR補正のq値つき／測ったρ⁻は1クリックで崖の建玉判断へ",
              // 期間は渡さない: テールの標本を確保するため、この分析だけは既定を
              // 最長窓（ポジション=756日）に固定し、パネル内のボタンで切り替えさせる。
              node: <ExceedanceCorrelationChart data={data} />,
            });
            // 期待リターンは増えているのに長期成長率は下がる、を実データのウォーターフォールで示す。
            if (dn >= 2) items.push({
              id: "pf-growth-drag",
              title: "相関が食べた分：期待リターンと「実際に増える速さ」のズレ",
              subtitle: "g = W·μ − 単独ドラッグ − 相関ドラッグ の3項分解をウォーターフォールで／隠れレバレッジ√(N/N_eff)と実質銘柄数／1銘柄ずつ足す台帳(期待↑ vs 成長率↓)／倍化年数への翻訳",
              node: <YourPortfolioDragPanel data={data} watchlist={watchlist} horizon={horizon} />,
            });
            // L3 デリスク規則の横断版（docs/derisk-rule-design.md §6 P3）。リスク分析の手前に
            // 「明日の寄りで持つか現金か」を置く。配分は決めない（|q| の 1/0 だけ）。1銘柄に依存しないので常設。
            items.push({
              id: "pf-derisk",
              title: "ストレス退避規則（横断）：明日の寄りで持つ銘柄・現金にする銘柄",
              subtitle: "4指標ヒステリシス（VIX比・KRE下落は市場共通、短期ボラ比・60日高値比は銘柄固有）を全銘柄に同時適用。次の立会日の建玉（保有/警戒/現金）・固有2灯の値と余裕・復帰カウント。成績は出さない（保険の意味が壊れるため。1銘柄版で）",
              node: <DeriskCrossChart tickers={tickers} pricesByTicker={pricesByTicker} names={tickerNames} kinds={tickerKinds} />,
            });
            if (dn >= 2) items.push({ id: "pf-risk", title: "ポートフォリオ・リスク分析", node: <PortfolioRiskPanel data={data} watchlist={watchlist} horizon={horizon} /> });
            if (dn >= 2) items.push({ id: "pf-frontier", title: "効率的フロンティア・CML", node: <EfficientFrontierChart data={data} window={HORIZON_CONFIG[horizon].window} /> });
            if (dn >= 1) items.push({ id: "pf-capm", title: "CAPM・SML（β / α）", node: <CapmSmlChart data={data} window={HORIZON_CONFIG[horizon].window} /> });
            if (dn >= 2) items.push({ id: "pf-resampled", title: "リサンプリング・フロンティア（Michaud）", node: <ResampledFrontierChart data={data} window={HORIZON_CONFIG[horizon].window} /> });
            if (dn >= 2) items.push({ id: "pf-oos", title: "OOSウォークフォワード検証", node: <OosBacktestChart data={data} /> });
            items.push({ id: "pf-badge", title: "バッジ・トラックレコード", node: (
              <BadgeTrackRecordPanel result={backtest} running={btRunning} progress={btProgress} onRun={runBacktest} horizon={horizon} />
            ) });
            items.push({ id: "pf-stop", title: "ストップ手法の比較", node: (
              <StopComparePanel result={stopCmp} running={scRunning} progress={scProgress} onRun={runStopCompare} horizon={horizon} />
            ) });
            if (tickers.length >= 2) items.push({
              id: "pf-weekday-us-cross",
              title: "曜日 × 前夜米国ビン 交互作用：ウォッチリスト横断",
              subtitle: "選んだ前夜米国ビンの翌日に絞り、銘柄×曜日で日内特性を多面比較",
              node: <WeekdayUsCrossChart tickers={tickers} names={tickerNames} onRename={handleRename} />,
            });
            if (tickers.length >= 2) items.push({
              id: "pf-weekly-analog-cross",
              title: "今週の軌跡アナログ：ウォッチリスト横断",
              subtitle: "今週の入口(前夜米国ビン)や似た形から、全銘柄の来週見通しを横並び比較",
              node: <WeeklyAnalogCrossChart tickers={tickers} pricesByTicker={pricesByTicker} names={tickerNames} onRename={handleRename} />,
            });
            if (tickers.length >= 2) items.push({
              id: "pf-weekday-cross-section",
              title: "クロスセクション：銘柄×週プール（週末プレミアム・曜日効果）",
              subtitle: "同一日=1クラスタのクラスタ頑健SEで、横断相関に正直な検出力を測る",
              node: <WeekdayCrossSectionChart tickers={tickers} pricesByTicker={pricesByTicker} names={tickerNames} />,
            });
            if (tickers.length >= 2) items.push({
              id: "pf-exit-cross",
              title: "曜日固定エグジット 横断：週内どこで降りるのが最良か",
              subtitle: "月曜Open建玉→h日目引けで降りる戦略を銘柄×週でプール（クラスタ頑健・銘柄別異質性）",
              node: <ExitCrossChart tickers={tickers} pricesByTicker={pricesByTicker} names={tickerNames} />,
            });
            // 出口(pf-exit-cross)の対になる入口＋サイズ。「何%を・いつ建てるか」を1本の最適化として解く。
            if (tickers.length >= 2) items.push({
              id: "pf-entry-sizing",
              title: "週次エントリー配分・タイミング配分：どの銘柄に何%、いつ建てるか",
              subtitle: "縮小μ×Ledoit-Wolf Σのケリー配分(現金・1銘柄上限つき)＋実効銘柄数N_eff／後知恵ギャップ／時間分散k掃引CE／待つ価値の最適停止OOS",
              node: <WeeklyAllocationChart tickers={tickers} pricesByTicker={pricesByTicker} names={tickerNames} />,
            });
            // 配分(pf-entry-sizing)を固定したまま「エントリー戦略だけ」を差し替えて Buy&Hold と比べる。
            if (tickers.length >= 2) items.push({
              id: "pf-entry-vs-bh",
              title: "エントリー戦略 vs Buy&Hold：違いは「週内のどこで建てるか」だけ",
              subtitle: "同一銘柄・同一配分・同一出口で6戦略(B&H/固定/ランダム/均等/後知恵Best/最悪Worst)を比較。CAGR・Sharpe・Sortino・Calmar・DD・PF・回転率＋差分の95%CI/クラスタ頑健t/p/効果量。総リターンを市場・銘柄選択・資金配分・エントリーに加法分解",
              node: <EntryVsBenchmarkChart tickers={tickers} pricesByTicker={pricesByTicker} names={tickerNames} />,
            });
            // ユニバース(大型30/主要60/貼り付け)を自前取得できるため、ウォッチリスト数に依存せず常設。
            items.push({
              id: "pf-cross-sectional-edge",
              title: "クロスセクション・ロングショート（小エッジの棲息域）",
              subtitle: "ウォッチリスト or 大型30/主要60を横断ランク→上位ロング/下位ショートの市場中立ブック。IC・実効ブレッドス・基本法則IR・point-in-time在籍",
              node: <CrossSectionalEdgeChart tickers={tickers} pricesByTicker={pricesByTicker} names={tickerNames} />,
            });
            return items.length > 0 ? (
              <AccordionSection groups={[{ items }]} bulk={bulk} onBulk={onBulk} />
            ) : null;
          })()}

          {(() => {
            const renderRow = (row: Row) => (
              <ListRow
                key={row.item.ticker}
                row={row}
                backtest={backtest}
                expanded={expanded.has(row.item.ticker)}
                editing={editing === row.item.ticker}
                onToggleExpand={() => toggleExpand(row.item.ticker)}
                onToggleEdit={() =>
                  setEditing(editing === row.item.ticker ? null : row.item.ticker)
                }
                onSaved={() => {
                  refreshWatchlist();
                  setEditing(null);
                }}
                onRemove={() => handleRemove(row.item.ticker)}
                onOpenAnalysis={() => openAnalysis(row.item.ticker)}
              />
            );
            const section = (
              title: string,
              count: number,
              rows: Row[],
              accent: string
            ) =>
              rows.length === 0 ? null : (
                <div key={title}>
                  <div className="flex items-center gap-2 mb-1.5 mt-1">
                    <span className={`text-sm font-semibold ${accent}`}>{title}</span>
                    <span className="text-xs text-fg-muted">{count}</span>
                  </div>
                  <div className="bg-white rounded-lg border border-gray-200 divide-y divide-gray-100 overflow-hidden">
                    {rows.map(renderRow)}
                  </div>
                </div>
              );
            return (
              <div className="space-y-4">
                {section("要対応", groups.urgent.length, groups.urgent, "text-red-600")}
                {section("保有", groups.held.length, groups.held, "text-gray-700")}
                {section("狙い", groups.target.length, groups.target, "text-gray-700")}
                {groups.urgent.length + groups.held.length + groups.target.length === 0 && (
                  <div className="py-10 text-center text-fg-muted text-sm">
                    該当する銘柄がありません。
                  </div>
                )}
              </div>
            );
          })()}
          </>
        )}

        <p className="text-xs text-fg-muted">
          判定はルールベース(等重み)の暫定版です。閾値は調整前提。投資判断はご自身の責任で。
        </p>
      </main>
    </div>
  );
}

// ===================== 行 =====================

function ListRow({
  row,
  backtest,
  expanded,
  editing,
  onToggleExpand,
  onToggleEdit,
  onSaved,
  onRemove,
  onOpenAnalysis,
}: {
  row: Row;
  backtest: BacktestResult | null;
  expanded: boolean;
  editing: boolean;
  onToggleExpand: () => void;
  onToggleEdit: () => void;
  onSaved: () => void;
  onRemove: () => void;
  onOpenAnalysis: () => void;
}) {
  const d = row.digest;
  const pnl = row.held?.pnlPct ?? null;
  const dist = row.target?.distanceToEntryPct ?? null;
  const stats = d.ok ? signalStats(d) : [];
  const reason =
    row.note ?? ((row.held?.reasons ?? row.target?.reasons ?? []).join(" / ") || "—");

  return (
    <div className={`border-l-4 ${BORDER_CLASS[row.badgeColor] ?? "border-l-gray-300"} hover:bg-blue-50/30`}>
      {/* 1行目 */}
      <div className="flex items-center gap-3 px-3 py-2">
        <span
          className={`shrink-0 w-[4.5rem] text-center px-1.5 py-0.5 rounded border text-xs font-medium ${COLOR_CLASS[row.badgeColor]}`}
        >
          {row.badge}
        </span>

        <button onClick={onOpenAnalysis} className="text-left min-w-0 flex-1 hover:underline">
          <span className="font-medium text-gray-800">{d.ticker}</span>
          <span className="ml-2 text-xs text-fg-muted truncate">{d.name}</span>
        </button>

        <a
          href={`/axioms?ticker=${encodeURIComponent(d.ticker)}`}
          onClick={(e) => e.stopPropagation()}
          className="shrink-0 text-[10px] text-indigo-500 hover:text-indigo-700"
          title="株式原論の合流点で q を分析"
        >
          原論
        </a>

        <PriceSpark closes={row.sparkCloses} />

        <span className="shrink-0 w-20 text-right tabular-nums text-sm text-gray-700">
          {d.close.toLocaleString()}
        </span>

        <span className="shrink-0 w-20 text-right tabular-nums text-sm">
          {pnl !== null ? (
            <span className={pnl >= 0 ? "text-green-700" : "text-red-600"}>
              {pnl >= 0 ? "+" : ""}
              {pnl.toFixed(1)}%
            </span>
          ) : dist !== null ? (
            <span className="text-gray-500 text-xs">
              指値{dist >= 0 ? "+" : ""}
              {dist.toFixed(1)}%
            </span>
          ) : (
            <span className="text-gray-500">—</span>
          )}
        </span>

        <button
          onClick={onToggleExpand}
          className="shrink-0 text-fg-muted hover:text-gray-500 text-xs w-4"
          title="根拠"
        >
          {expanded ? "▾" : "▸"}
        </button>
      </div>

      {/* 2行目: 要約 + シグナル帯 */}
      <div className="flex items-center gap-2 px-3 pb-2 pl-[5.75rem]">
        {row.diff.changed && (
          <span
            className="shrink-0 text-[10px] text-orange-600 font-medium"
            title={row.diff.reasons.join(" / ")}
          >
            ● 変化
          </span>
        )}
        <span className="min-w-0 flex-1 truncate text-xs text-gray-500">{reason}</span>
        <SignalStats stats={stats} />
        <button onClick={onToggleEdit} className="shrink-0 text-[10px] text-fg-muted hover:text-gray-900">
          編集
        </button>
        <button onClick={onRemove} className="shrink-0 text-fg-muted hover:text-red-400 text-xs leading-none">
          ×
        </button>
      </div>

      {expanded && (
        <div className="bg-gray-50 px-4 py-3 border-t border-gray-100">
          <EvidencePanel row={row} backtest={backtest} />
        </div>
      )}
      {editing && (
        <div className="bg-amber-50/50 px-4 py-3 border-t border-gray-100">
          <PositionEditor item={row.item} onSaved={onSaved} />
        </div>
      )}
    </div>
  );
}

function SignalStats({ stats }: { stats: SignalStat[] }) {
  if (stats.length === 0) return null;
  return (
    <span className="shrink-0 flex items-center gap-2.5 text-[11px] tabular-nums">
      {stats.map((s) => (
        <span key={s.label} title={s.title} className="whitespace-nowrap">
          <span className="text-fg-muted">{s.label}</span>{" "}
          <span className={TONE_TEXT[s.tone]}>{s.display}</span>
        </span>
      ))}
    </span>
  );
}

// 直近終値のミニ折れ線。上昇=緑、下落=赤。
function PriceSpark({ closes }: { closes: number[] }) {
  if (closes.length < 2) return <span className="shrink-0 w-20" />;
  const W = 80;
  const H = 22;
  const min = Math.min(...closes);
  const max = Math.max(...closes);
  const range = max - min || 1;
  const x = (i: number) => (i / (closes.length - 1)) * W;
  const y = (v: number) => H - ((v - min) / range) * (H - 2) - 1;
  const path = closes.map((v, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const up = closes[closes.length - 1] >= closes[0];
  return (
    <svg width={W} height={H} className="shrink-0" viewBox={`0 0 ${W} ${H}`}>
      <path d={path} fill="none" stroke={up ? "#16a34a" : "#dc2626"} strokeWidth="1.5" />
    </svg>
  );
}

function EvidencePanel({ row, backtest }: { row: Row; backtest: BacktestResult | null }) {
  const d = row.digest;
  const reasons = row.held?.reasons ?? row.target?.reasons ?? [];
  const activeEvents = d.ok ? classifySignalEvent(d) : [];
  const items: [string, string][] = [
    ["レジーム", `${d.regime} (score ${d.regimeScore.toFixed(0)})`],
    ["Hurst", `${d.hurst.toFixed(2)} (${d.hurst < 0.5 ? "平均回帰寄り" : "トレンド持続"})`],
    ["平均回帰z", d.meanRevZ.toFixed(2)],
    ["GARCH予測σ(1日)", `${d.volForecastPct.toFixed(2)}%${d.volSpike ? " ⚠急拡大" : ""}`],
    ["1日上昇確率", `${(d.upProb * 100).toFixed(0)}%`],
    ["現在DD", `${d.drawdownPct.toFixed(1)}%`],
    ["CVaR95", `${d.cvar95Pct.toFixed(2)}%`],
    ["変化点確率", d.changePointProb.toFixed(2)],
    ["分析本数", `${d.bars}本 (〜${d.asOf})`],
  ];
  return (
    <div className="space-y-2">
      <div className="text-xs font-medium text-gray-700">
        判定根拠: <span className="text-gray-600">{reasons.join(" / ")}</span>
        {row.diff.changed && (
          <span className="ml-2 text-orange-600">［変化: {row.diff.reasons.join(", ")}］</span>
        )}
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-x-4 gap-y-1 text-xs">
        {items.map(([k, v]) => (
          <div key={k} className="flex justify-between border-b border-gray-200 py-0.5">
            <span className="text-fg-muted">{k}</span>
            <span className="text-gray-700 tabular-nums">{v}</span>
          </div>
        ))}
      </div>

      {/* このシグナルの実績(バックテスト済みの場合) */}
      {backtest?.ok && activeEvents.length > 0 && (
        <div className="text-xs text-gray-600 border-t border-gray-200 pt-2 space-y-0.5">
          <span className="text-fg-muted">点灯中シグナルの実績(5日後・横断プール):</span>
          {activeEvents.map((ev) => {
            const s = backtest.byEvent[ev]?.find((x) => x.horizon === 5);
            const base = backtest.baseRate.find((x) => x.horizon === 5)?.median ?? 0;
            if (!s || s.n === 0) return null;
            const lift = s.median - base;
            return (
              <div key={ev}>
                <span className="font-medium" style={{ color: "#374151" }}>
                  {SIGNAL_EVENT_META[ev].label}
                </span>
                : 中央値{" "}
                <b className={s.median < 0 ? "text-red-600" : "text-emerald-700"}>
                  {s.median >= 0 ? "+" : ""}
                  {s.median.toFixed(1)}%
                </b>{" "}
                / 続落{(s.pDown * 100).toFixed(0)}% / 地合い比 {lift >= 0 ? "+" : ""}
                {lift.toFixed(1)}pt(n={s.n})
              </div>
            );
          })}
        </div>
      )}
      {!backtest?.ok && activeEvents.length > 0 && (
        <p className="text-[10px] text-fg-muted border-t border-gray-200 pt-2">
          上の「判定の実績」で計算すると、このシグナルの過去実績がここに表示されます。
        </p>
      )}
    </div>
  );
}

// ===================== 建玉エディタ =====================

function PositionEditor({ item, onSaved }: { item: WatchlistItem; onSaved: () => void }) {
  const [kind, setKind] = useState<WatchKind>(effectiveKind(item));
  const [shares, setShares] = useState(item.position?.shares?.toString() ?? "");
  const [cost, setCost] = useState(item.position?.cost?.toString() ?? "");
  const [target, setTarget] = useState(item.position?.target?.toString() ?? "");
  const [stop, setStop] = useState(item.position?.stop?.toString() ?? "");
  // 口座区分。"" は未設定（position.account を持たないまま保存する）。
  // 保存値が既知の区分でなければ未設定として扱う（選択肢に無い値を黙って書き戻さない）。
  const [account, setAccount] = useState<AccountKind | "">(() => {
    const a = item.position?.account;
    return a && Object.hasOwn(ACCOUNT_KIND_LABELS, a) ? a : "";
  });

  const save = () => {
    const num = (s: string) => {
      const n = parseFloat(s);
      return isNaN(n) ? undefined : n;
    };
    const position: Position = {
      shares: num(shares) ?? 0,
      cost: num(cost) ?? 0,
      target: num(target),
      stop: num(stop),
      ...(account ? { account } : {}),
    };
    updateWatchlistItem(item.ticker, { kind, position });
    onSaved();
  };

  const numField = (label: string, value: string, setter: (v: string) => void) => (
    <label className="flex flex-col text-xs text-gray-500">
      {label}
      <input
        type="number"
        value={value}
        onChange={(e) => setter(e.target.value)}
        className="mt-0.5 px-2 py-1 border border-gray-300 rounded w-24 text-sm tabular-nums"
      />
    </label>
  );

  return (
    <div className="flex flex-wrap items-end gap-3">
      <label className="flex flex-col text-xs text-gray-500">
        種別
        <select
          value={kind}
          onChange={(e) => setKind(e.target.value as WatchKind)}
          className="mt-0.5 px-2 py-1 border border-gray-300 rounded text-sm"
        >
          <option value="held">保有</option>
          <option value="target">狙い</option>
        </select>
      </label>
      {kind === "held" && numField("株数", shares, setShares)}
      {kind === "held" && numField("取得単価", cost, setCost)}
      {numField(kind === "held" ? "ターゲット" : "指値", target, setTarget)}
      {kind === "held" && numField("ストップ", stop, setStop)}
      {kind === "held" && (
        <label className="flex flex-col text-xs text-gray-500">
          口座区分
          <select
            value={account}
            onChange={(e) => setAccount(e.target.value as AccountKind | "")}
            className="mt-0.5 px-2 py-1 border border-gray-300 rounded text-sm"
          >
            <option value="">未設定</option>
            {(Object.keys(ACCOUNT_KIND_LABELS) as AccountKind[]).map((k) => (
              <option key={k} value={k}>
                {ACCOUNT_KIND_LABELS[k]}
              </option>
            ))}
          </select>
        </label>
      )}
      <button
        onClick={save}
        className="px-3 py-1.5 bg-blue-600 text-white rounded text-sm hover:bg-blue-700"
      >
        保存
      </button>
    </div>
  );
}
