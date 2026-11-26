"""夜間/日中の内訳の説明図（売り方の視点）。局面フラグは SPEC §3 の D0 を t-1 終値で判定。"""
import pandas as pd, numpy as np, matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
plt.rcParams["font.family"] = ["Yu Gothic", "Meiryo", "MS Gothic"]
plt.rcParams["axes.unicode_minus"] = False
B = "research/short-timing"
INK, SUB, GRID, SURF = "#0b0b0b", "#52514e", "#e4e3df", "#fcfcfb"
CN, CD = "#2a78d6", "#eb6834"   # 夜間 / 日中
NAMES = {"on": "夜間だけ売り持ち", "id": "日中だけ売り持ち", "cc": "両方（売りっぱなし）"}
COLS = {"on": CN, "id": CD, "cc": INK}

rows = []
for tk in ["8306.T", "8316.T", "8411.T"]:
    p = pd.read_csv(f"{B}/data/{tk}.csv", parse_dates=["time"]).set_index("time")
    C = p.close
    s20 = C.rolling(20).mean()
    s50 = C.rolling(50).mean()
    f = ((C < s20) & (C < s50) & (s20 < s20.shift(10)) & (s50 < s50.shift(20))).shift(1)
    d = pd.DataFrame({"on": -np.log(p.open / C.shift(1)), "id": -np.log(p.close / p.open), "f": f}).dropna()
    d["f"] = d.f.astype(bool)
    d["tk"] = tk
    rows.append(d.reset_index())
D = pd.concat(rows)
D["cc"] = D.on + D["id"]
ALLDATES = D.groupby("time")["on"].mean().index


def cl(x, col):
    """日付クラスタの平均と標準誤差（bp）。"""
    g = x.groupby("time")[col].agg(["sum", "size"])
    m = g["sum"].sum() / g["size"].sum()
    se = np.sqrt(((g["sum"] - m * g["size"]) ** 2).sum()) / g["size"].sum()
    return m * 1e4, se * 1e4


def cum(a, x, title):
    m = x.groupby("time")[["on", "id", "cc"]].mean().reindex(ALLDATES).fillna(0).cumsum() * 100
    for col in ["on", "id", "cc"]:
        a.plot(m.index, m[col], color=COLS[col], lw=2)
    lo, hi = m.min().min(), m.max().max()
    span = hi - lo
    ends = sorted([(m[c].iloc[-1], c) for c in ["on", "id", "cc"]])
    ys = [e[0] for e in ends]
    for i in range(1, 3):
        if ys[i] - ys[i - 1] < span * 0.09:
            ys[i] = ys[i - 1] + span * 0.09
    for (v, c), y in zip(ends, ys):
        a.text(m.index[-1] + pd.Timedelta(days=150), y, f"{NAMES[c]} {v:+.0f}%", color=INK, fontsize=10, va="center")
        a.plot([m.index[-1]], [v], "o", ms=7, color=COLS[c], mec=SURF, mew=2, clip_on=False, zorder=6)
    a.axhline(0, color=INK, lw=0.8)
    a.set_xlim(m.index[0], m.index[-1] + pd.Timedelta(days=2500))
    a.set_xticks(pd.to_datetime([f"{y}-01-01" for y in range(2002, 2027, 4)]))
    a.set_xticklabels([str(y) for y in range(2002, 2027, 4)])
    a.set_ylabel("売りの累積損益（対数・費用前）", color=SUB, fontsize=9)
    a.yaxis.set_major_formatter(lambda v, _: f"{v:+.0f}%")
    a.set_title(title, loc="left", fontsize=11, color=INK)


fig = plt.figure(figsize=(12, 17), facecolor=SURF)
gs = fig.add_gridspec(4, 1, height_ratios=[1, 0.8, 0.75, 0.8], hspace=0.5)
ax = [fig.add_subplot(gs[i]) for i in range(4)]

cum(ax[0], D, "① 全部の日（3社平均、2000〜2026年）：夜間（前日の引け→寄り）と日中（寄り→引け）に分けて、毎日売り持ちした累積")
cum(ax[1], D[D.f], "② 下落局面の日だけを足したもの（それ以外の日は横ばい）")

# ③ 1日あたりの平均と95%区間
cats = [("全部の日", D), ("下落局面の日", D[D.f]), ("それ以外の日", D[~D.f])]
w = 0.34
for i, (name, x) in enumerate(cats):
    for j, col in enumerate(["on", "id"]):
        m, se = cl(x, col)
        xp = i + (j - 0.5) * (w + 0.04)
        ax[2].bar(xp, m, width=w, color=COLS[col])
        ax[2].errorbar(xp, m, yerr=1.96 * se, color=INK, lw=1.3, capsize=4)
        top = m + 1.96 * se + 0.8 if m > 0 else m - 1.96 * se - 0.8
        ax[2].text(xp, top, f"{m:+.1f}bp", ha="center", va="bottom" if m > 0 else "top", fontsize=10, fontweight="bold", color=INK)
ax[2].axhline(0, color=INK, lw=0.8)
ax[2].set_xticks(range(3))
ax[2].set_xticklabels([f"{n}\n（延べ{len(x):,}回・{x.time.nunique():,}日）" for n, x in cats], fontsize=10)
ax[2].set_ylim(-24, 24)
ax[2].set_ylabel("売りの1日あたり平均損益", color=SUB, fontsize=9)
ax[2].yaxis.set_major_formatter(lambda v, _: f"{v:+.0f}bp")
ax[2].bar([0], [0], color=CN, label="夜間")
ax[2].bar([0], [0], color=CD, label="日中")
ax[2].legend(loc="upper right", ncol=2, frameon=False, fontsize=10)
ax[2].set_title("③ 1日あたりの平均（棒）と95%区間（縦線）。縦線が0をまたぐものは「あるとは言えない」", loc="left", fontsize=11, color=INK)

# ④ 下落局面で売り建てて h 日持ったときの内訳（エンジン出力）
b = pd.read_csv(f"{B}/out/engine/B_overnight_intraday_byh.csv")
b = b[(b.ticker == "POOL3") & (b.regime == "D0") & (b.side == "in") & (b.h.isin([1, 5, 10, 20, 40, 60]))]
xs = np.arange(len(b))
ax[3].bar(xs - 0.19, 100 * b.short_overnight, width=0.34, color=CN, label="夜間の分")
ax[3].bar(xs + 0.19, 100 * b.short_intraday, width=0.34, color=CD, label="日中の分")
for i, r in enumerate(b.itertuples()):
    ax[3].text(i - 0.19, 100 * r.short_overnight - 0.15, f"{100*r.short_overnight:+.2f}%", ha="center", va="top", fontsize=9, color=INK)
    ax[3].text(i + 0.19, 100 * r.short_intraday + 0.15, f"{100*r.short_intraday:+.2f}%", ha="center", va="bottom", fontsize=9, color=INK)
    ax[3].text(i, -7.7, f"合計 {100*r.short_total:+.2f}%", ha="center", fontsize=10, fontweight="bold", color=INK)
ax[3].axhline(0, color=INK, lw=0.8)
ax[3].set_xticks(xs)
ax[3].set_xticklabels([f"{h}日保有" for h in b.h], fontsize=10)
ax[3].set_ylim(-8.6, 5.4)
ax[3].yaxis.set_major_formatter(lambda v, _: f"{v:+.0f}%")
ax[3].set_ylabel("売り1回あたりの平均損益（対数・費用前）", color=SUB, fontsize=9)
ax[3].legend(loc="upper left", ncol=2, frameon=False, fontsize=10)
ax[3].set_title("④ 下落局面の朝に売り建てて、そのまま持ったときの内訳（3社・延べ約3,200回）", loc="left", fontsize=11, color=INK)

for a in ax:
    a.set_facecolor(SURF)
    a.grid(axis="y", color=GRID, lw=0.7)
    a.set_axisbelow(True)
    for s in ("top", "right", "left"):
        a.spines[s].set_visible(False)
    a.spines["bottom"].set_color(GRID)
    a.tick_params(colors=SUB, length=0)
fig.suptitle("銀行株の売りを「夜間」と「日中」に分けると（売り方の損益。プラスが売りの得）", x=0.065, y=0.925, ha="left", fontsize=14, fontweight="bold", color=INK)
fig.savefig(f"{B}/out/fig_night_day.png", dpi=130, bbox_inches="tight", facecolor=SURF)

for a_, b_ in [("2000", "2012"), ("2013", "2019"), ("2020", "2026")]:
    x = D[(D.time >= a_) & (D.time <= b_ + "-12-31")]
    xi = x[x.f]
    print(a_, b_, "all night %.1f+-%.1f day %.1f+-%.1f" % (*cl(x, "on"), *cl(x, "id")),
          "| regime night %.1f+-%.1f day %.1f+-%.1f n=%d" % (*cl(xi, "on"), *cl(xi, "id"), len(xi)))
for tk, x in D.groupby("tk"):
    xi = x[x.f]
    print(tk, "all night %.1f day %.1f | regime night %.1f day %.1f n=%d" % (1e4 * x.on.mean(), 1e4 * x["id"].mean(), 1e4 * xi.on.mean(), 1e4 * xi["id"].mean(), len(xi)))
