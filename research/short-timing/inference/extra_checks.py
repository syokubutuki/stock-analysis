"""最良セル（木曜・始値・h=2）の掘り下げと、時代別の局面内リターン。出力: out/inference/extra_checks.txt"""
import warnings

import numpy as np
import pandas as pd

import analysis as an
import core

warnings.filterwarnings("ignore")
lines = []


def P(*a):
    s = " ".join(str(x) for x in a)
    print(s)
    lines.append(s)


panel = core.load_panel(core.BANKS)
T = panel.T
E = [core.entries_for(tk, "D0") for tk in panel.tks]
yrs = pd.DatetimeIndex(panel.dates).year.values
ERAS = [("2006-2012", 2005, 2012), ("2013-2019", 2013, 2019), ("2020-2026", 2020, 2026), ("2006-2018", 2005, 2018), ("2019-2026", 2019, 2026), ("all", 2005, 2026)]


def cell_era(c, j, kind, c0=0.001, tickers=None):
    rows = []
    for nm, y0, y1 in ERAS:
        m = (yrs >= y0) & (yrs <= y1)
        Es = []
        for i, e in enumerate(E):
            v = e[:, c] & m
            if tickers is not None and i not in tickers:
                v = np.zeros(T, bool)
            Es.append(v)
        ser, n = an._trade_series(panel, Es, j, kind, c0)
        x = ser[m.argmax():]
        rows.append((nm, n, ser.sum() / max(n, 1) * 1e4, an.series_t(x)))
    return rows


for kind in ("log", "simple"):
    for cname, mode, h in (("ALL", "open", 5), ("ALL", "open", 1), ("ALL", "open", 20), ("wd=Thu", "open", 2), ("wd=Thu", "open", 1), ("wd=Thu", "open", 3), ("wd=Wed", "open", 2), ("wd=Fri", "open", 2)):
        c = core.COND_NAMES.index(cname)
        j = core.J_index(mode, h)
        P(f"\n## {cname} {mode} h={h} [{kind}, 費用10bp+貸株料] 時代別（プール3銘柄）: 時代, 取引数, 純bp/取引, t")
        for r in cell_era(c, j, kind):
            P("  %-10s n=%5d  %8.1f bp  t=%6.2f" % r)
        if cname == "wd=Thu" and h == 2:
            for i, nm in enumerate(panel.names):
                r = cell_era(c, j, kind, tickers=[i])[-1]
                P("  銘柄別 %-7s n=%5d  %8.1f bp  t=%6.2f" % (nm, r[1], r[2], r[3]))

# 曜日×h=2 の全体像（木曜だけが突出しているのか）
P("\n## 曜日別・始値建ての純bp/取引（プール D0 log 10bp）")
Pm, n = core.pooled_pnl(panel, E, "log", 0.001)
t, S1 = core.tstats(Pm, n, 90)
hdr = "cond     " + " ".join("h=%-6d" % h for h in core.H_LIST)
P(hdr)
for c in range(8, 13):
    P("%-8s " % core.COND_NAMES[c] + " ".join("%7.1f" % (S1[c, j] / n[c, j] * 1e4) for j in range(12)))
P("t:")
for c in range(8, 13):
    P("%-8s " % core.COND_NAMES[c] + " ".join("%7.2f" % t[c, j] for j in range(12)))
P("\n## 経過日数 k 別・始値建ての純bp/取引 と t（プール D0 log 10bp）")
for c in range(0, 8):
    P("%-8s n=%5d " % (core.COND_NAMES[c], n[c, 1]) + " ".join("%7.1f" % (S1[c, j] / max(n[c, j], 1) * 1e4) for j in range(12)))
P("t:")
for c in range(0, 8):
    P("%-8s " % core.COND_NAMES[c] + " ".join("%7.2f" % t[c, j] for j in range(12)))
P("\n## 格子全体: 純リターン平均が正のセル数 / 有効セル数, t>1.645 のセル数, t<-1.645 のセル数")
ok = np.isfinite(t)
P(int(((S1 > 0) & ok).sum()), "/", int(ok.sum()), ";", int((t[ok] > 1.645).sum()), ";", int((t[ok] < -1.645).sum()))

# 事前に 1 本だけ決めた検定の最小検出可能エッジ（実データの標準誤差から）
i1 = pd.read_csv(f"{core.OUT}/i1_regime.csv")
d = i1[(i1.panel == "pooled") & (i1.regime == "D0") & (i1.kind == "log") & (i1.c0_bp == 10) & (i1["mode"] == "open")]
P("\n## 事前に 1 本だけ決めた検定（局面内すべて・始値・h）の標準誤差と最小検出可能エッジ（片側5%）")
P("h, SE(bp/取引), 検出力50%に必要な純リターン(bp/取引), 80%に必要(bp/取引), 同・保有1日あたり(bp)")
for _, r in d.iterrows():
    se = abs(r.net_regime_bp / r.net_t)
    hh = max(r.h, 1)
    P("h=%2d  SE=%6.1f  50%%: %6.1f  80%%: %6.1f  → 1日あたり 50%%: %5.1f  80%%: %5.1f" % (r.h, se, 1.645 * se, 2.486 * se, 1.645 * se / hh, 2.486 * se / hh))

open(f"{core.OUT}/extra_checks.txt", "w", encoding="utf-8", newline="\n").write("\n".join(lines) + "\n")
