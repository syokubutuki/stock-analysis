"""仕様の問題点を数字で確かめる補助計算。出力: out/inference/spec_checks.txt"""
import warnings

import numpy as np
import pandas as pd

import core

warnings.filterwarnings("ignore")
lines = []


def P(*a):
    s = " ".join(str(x) for x in a)
    print(s)
    lines.append(s)


# 1. 対数リターン規約による売りの水増し: g = −ln(Pexit/Pentry) と s = 1 − Pexit/Pentry の差（局面日 / 全日）
panel = core.load_panel(core.BANKS)
P("## 1. 売りの対数リターン g と実損益 s = 1 − Pexit/Pentry の差（プール3銘柄、粗、bp/取引）")
P("mode h | D0: mean g, mean s, g−s | 全日: mean g, mean s, g−s")
for j, (m, h) in enumerate(core.J_LIST):
    if m != "open":
        continue
    gr, sr, ga, sa = [], [], [], []
    for tk in panel.tks:
        f = tk.flags["D0"]
        ok = np.isfinite(tk.G[:, j])
        gr.append(tk.G[f & ok, j]); sr.append(tk.S[f & ok, j])
        a = ok.copy(); a[:70] = False
        ga.append(tk.G[a, j]); sa.append(tk.S[a, j])
    gr, sr, ga, sa = map(np.concatenate, (gr, sr, ga, sa))
    P(f"open {h:>2} | {gr.mean()*1e4:8.1f} {sr.mean()*1e4:8.1f} {(gr-sr).mean()*1e4:7.1f} | {ga.mean()*1e4:8.1f} {sa.mean()*1e4:8.1f} {(ga-sa).mean()*1e4:7.1f}")

# 2. 局面日のボラティリティ（機械的な偏りの源）
P("\n## 2. 日次リターン(始値→翌始値)の標準偏差: D0 局面日 vs 局面外（プール、%）")
for tk in panel.tks:
    f = tk.flags["D0"]
    r = tk.r["log"]["oo"]
    v = np.ones(len(r), bool); v[:70] = False; v[-1] = False
    P(tk.name, "D0 sd %.2f%%" % (r[f & v].std() * 100), "外 sd %.2f%%" % (r[~f & v].std() * 100),
      "D0 mean %.1fbp" % (r[f & v].mean() * 1e4), "外 mean %.1fbp" % (r[~f & v].mean() * 1e4), "D0比率 %.3f" % f[v].mean())

# 3. 売買できない日（出来高 0）・祝日の幻の行
P("\n## 3. 出来高 0 の日に建てることになる D0 局面日、および他系列に無い日付")
for nm in ["8306.T", "8316.T", "8411.T", "1615.T"]:
    df = core.load_csv(nm)
    p1 = core.load_panel([nm])
    f = p1.tks[0].flags["D0"]
    v0 = (df["volume"].values == 0)
    flat = (df["high"].values == df["low"].values)
    P(nm, "行数", len(df), "出来高0", int(v0.sum()), "うち D0 局面日", int((v0 & f).sum()),
      "高値=安値の日", int(flat.sum()), "うち D0", int((flat & f).sum()),
      "D0 かつ出来高0 の日付:", list(df["time"][v0 & f].dt.strftime("%Y-%m-%d"))[:12])
n225 = set(core.load_csv("^N225")["time"])
for nm in ["8306.T", "8316.T", "8411.T"]:
    df = core.load_csv(nm)
    extra = [d.strftime("%Y-%m-%d") for d in df["time"] if d not in n225 and d >= pd.Timestamp("2000-01-04")]
    P(nm, "^N225 に無い日付（祝日の幻の行の疑い）:", extra)

# 4. 米国リターンの使い回し（同じ米国行が連続する JP 立会日で再利用される日数）
gs = core.load_csv("^GSPC")
d = panel.dates
pos = np.searchsorted(gs["time"].values, d, side="left") - 1
P("\n## 4. 前夜の米国が更新されていないのに同じ値を条件に使う日数（^GSPC）:", int((np.diff(pos) == 0).sum()), "/", len(d))

# 5. D1 と D2 が D0 を分割しない日数（SMA200 未定義）
P("\n## 5. D0 だが D1 にも D2 にも入らない日数（SMA200 が未定義の初期）")
for nm in ["8306.T", "8316.T", "8411.T", "1615.T"]:
    tk = core.load_panel([nm]).tks[0]
    P(nm, int((tk.flags["D0"] & ~tk.flags["D1"] & ~tk.flags["D2"]).sum()))

# 6. エピソードの繋ぎ方（消灯 3 日以内 / 2 日以内）で k 区分がどれだけ動くか
P("\n## 6. 繋ぎ方で k 区分が変わる局面日の割合（D0）")
for tk in panel.tks:
    f = tk.flags["D0"]
    k3 = core.episodes(f, 3)[1]; k2 = core.episodes(f, 2)[1]
    b3 = np.digitize(k3[f], [2, 4, 6, 11, 21, 41]); b2 = np.digitize(k2[f], [2, 4, 6, 11, 21, 41])
    P(tk.name, "%.3f" % (b3 != b2).mean())

# 7. 共通期間の銘柄間相関（日付クラスタが必要な理由）
R = np.column_stack([tk.r["log"]["oo"][70:-1] for tk in panel.tks])
P("\n## 7. 始値→翌始値リターンの銘柄間相関（共通期間）\n", np.round(np.corrcoef(R.T), 3))
fl = np.column_stack([tk.flags["D0"] for tk in panel.tks])
P("D0 フラグの一致: 3社とも点灯 %d 日, いずれか点灯 %d 日" % (int(fl.all(1).sum()), int(fl.any(1).sum())))

open(f"{core.OUT}/spec_checks.txt", "w", encoding="utf-8", newline="\n").write("\n".join(lines) + "\n")
