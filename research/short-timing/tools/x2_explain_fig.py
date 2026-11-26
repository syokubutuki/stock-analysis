"""「トレンドが終わるまで持つ」（X2）の説明図。エンジンの取引表 out/engine/trades/X2_*_D0.csv をそのまま使う。"""
import pandas as pd, numpy as np, matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt, matplotlib.dates as mdates
plt.rcParams["font.family"] = ["Yu Gothic", "Meiryo", "MS Gothic"]
plt.rcParams["axes.unicode_minus"] = False
B = "research/short-timing"
INK, SUB, GRID, SURF = "#0b0b0b", "#52514e", "#e4e3df", "#fcfcfb"
C20, C50, GAIN, LOSS, BAND = "#2a78d6", "#eb6834", "#2a78d6", "#e34948", "#f1efe8"

px = pd.read_csv(f"{B}/data/8306.T.csv", parse_dates=["time"]).set_index("time")
px["s20"] = px.close.rolling(20).mean(); px["s50"] = px.close.rolling(50).mean()
x2 = pd.read_csv(f"{B}/out/engine/trades/X2_8306.T_D0.csv", parse_dates=["entry_date", "exit_date"])
x2["s"] = 1 - np.exp(-x2.g)

def panel(ax, exit_date, w0, w1, title, lab_xy):
    t = x2[x2.exit_date == exit_date]
    w = px.loc[w0:w1]
    ax.axvspan(t.entry_date.min() - pd.Timedelta(hours=12), t.entry_date.max() + pd.Timedelta(hours=12), color=BAND, lw=0)
    ax.plot(w.index, w.s50, color=C50, lw=1.4, label="50日線")
    ax.plot(w.index, w.s20, color=C20, lw=1.4, label="20日線")
    ax.plot(w.index, w.close, color=INK, lw=2, label="終値")
    eo = px.open[t.entry_date]; xo = px.open[exit_date]
    ax.scatter(t.entry_date, eo, marker="v", s=46, color=SURF, edgecolor=INK, lw=1.4, zorder=5, label="売り建て（その日の寄り）")
    ax.scatter([exit_date], [xo], marker="^", s=110, color=INK, zorder=6, label="買い戻し（判定が消えた朝の寄り）")
    ax.axhline(xo, color=SUB, lw=0.8, ls=(0, (4, 3)))
    n = len(t); win = int((t.s > 0).sum())
    lo = px.low[t.entry_date.min():exit_date]; lod = lo.idxmin()
    ax.annotate(f"買い戻し {xo:,.0f}円", (exit_date, xo), xytext=(8, 10), textcoords="offset points", color=INK, fontsize=10, fontweight="bold")
    ax.annotate(f"途中の安値 {lo.min():,.0f}円\n（初日の売りに含み益 {100*(1-lo.min()/eo.iloc[0]):.1f}%）", (lod, lo.min()),
                xytext=(0, -38), textcoords="offset points", ha="center", color=SUB, fontsize=9)
    ax.annotate(f"初日の売り {eo.iloc[0]:,.0f}円", (t.entry_date.min(), eo.iloc[0]), xytext=lab_xy, textcoords="offset points", ha="right", va="center", color=INK, fontsize=10, bbox=dict(fc=SURF, ec="none", pad=1.5), arrowprops=dict(arrowstyle="-", color=SUB, lw=0.8))
    ax.set_title(f"{title}\n下落局面の判定 {n}日 → 毎朝の売り {n}回のうち勝ち {win}回・平均 {100*t.s.mean():+.1f}%（初日の売りは {100*t.s.iloc[0]:+.1f}%）",
                 loc="left", fontsize=11, color=INK)
    ax.xaxis.set_major_formatter(mdates.DateFormatter("%m/%d")); ax.xaxis.set_major_locator(mdates.WeekdayLocator(byweekday=0, interval=1 if len(w) < 50 else 2))
    ax.set_ylabel("株価（円・配当調整済み）", color=SUB, fontsize=9)
    pad = (w.high.max() - w.low.min()) * 0.12
    ax.set_ylim(min(w.low.min(), lo.min()) - pad * 2.6, w.high.max() + pad)

fig = plt.figure(figsize=(12, 13.5), facecolor=SURF)
gs = fig.add_gridspec(3, 1, height_ratios=[1, 1, 0.85], hspace=0.42)
a1, a2, a3 = (fig.add_subplot(gs[i]) for i in range(3))
panel(a1, pd.Timestamp("2024-01-05"), "2023-11-20", "2024-01-19", "① よくある負け方：三菱UFJ 2023/12/15 〜 2024/1/5", (-70, -62))
panel(a2, pd.Timestamp("2020-03-30"), "2020-01-20", "2020-04-10", "② まれな勝ち方：三菱UFJ 2020/2/13 〜 3/30（コロナ急落）", (-30, -45))
a1.legend(loc="upper center", ncol=5, frameon=False, fontsize=9, bbox_to_anchor=(0.5, -0.1))

X = pd.concat([pd.read_csv(f"{B}/out/engine/trades/X2_{tk}_D0.csv") for tk in ["8306.T", "8316.T", "8411.T"]])
X["s"] = 1 - np.exp(-X.g)
bins = [0, 1, 3, 5, 10, 20, 40, 60]; labs = ["1日", "2〜3日", "4〜5日", "6〜10日", "11〜20日", "21〜40日", "41〜60日"]
X["b"] = pd.cut(X.hold, bins, labels=labs)
g = X.groupby("b", observed=False).agg(n=("s", "size"), m=("s", "mean"), win=("s", lambda v: (v > 0).mean()))
xs = np.arange(len(g)); m = 100 * g.m.values
a3.bar(xs, m, width=0.62, color=[GAIN if v > 0 else LOSS for v in m])
a3.axhline(0, color=INK, lw=0.8)
for i, (v, n, wn) in enumerate(zip(m, g.n, g.win)):
    a3.text(i, v + (0.8 if v > 0 else -0.8), f"{v:+.1f}%", ha="center", va="bottom" if v > 0 else "top", fontsize=11, fontweight="bold", color=INK)
    a3.text(i, -11.2, f"{100*n/len(X):.0f}%（{n:,}回）\n勝率 {100*wn:.0f}%", ha="center", va="top", fontsize=9, color=SUB)
a3.set_xticks(xs); a3.set_xticklabels(labs, fontsize=10); a3.set_ylim(-17, 33)
a3.set_ylabel("1回あたりの平均損益（費用前）", color=SUB, fontsize=9)
a3.yaxis.set_major_formatter(lambda v, _: f"{v:+.0f}%")
a3.set_title(f"③ 全{len(X):,}回の内訳（3社・2000〜2026年）：売ってから判定が消えるまでの営業日数ごとの平均損益\n"
             f"全体の平均 {100*X.s.mean():+.2f}%・勝率 {100*(X.s>0).mean():.0f}%。下の数字は全取引に占める割合", loc="left", fontsize=11, color=INK)
for a in (a1, a2, a3):
    a.set_facecolor(SURF); a.grid(axis="y", color=GRID, lw=0.7); a.set_axisbelow(True)
    for s in ("top", "right", "left"): a.spines[s].set_visible(False)
    a.spines["bottom"].set_color(GRID); a.tick_params(colors=SUB, length=0)
fig.suptitle("「トレンドが終わるまで持つ」とは：下落局面の日は毎朝売り、判定が消えた朝に買い戻す", x=0.065, y=0.975, ha="left", fontsize=14, fontweight="bold", color=INK)
fig.savefig(f"{B}/out/fig_x2_explained.png", dpi=130, bbox_inches="tight", facecolor=SURF)
print(g, X.s.mean(), (X.s > 0).mean(), X.hold.mean())
t=x2[x2.exit_date=="2020-03-30"]; print(len(t),(t.s>0).sum(),t.s.mean(),t.s.iloc[0]); 
t=x2[x2.exit_date=="2024-01-05"]; print(len(t),(t.s>0).sum(),t.s.mean(),t.s.iloc[0])
