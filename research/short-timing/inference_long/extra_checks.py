"""買い側の補助計算（run_main.py の後に実行）。出力: out/inference_long/extra_checks.txt と CSV 群。

1. 恒等式: 買いの粗 simple = −売りの粗 simple、買いの純 + 売りの純 = −2·c0 − 貸株料（out/inference/i1_regime.csv と突き合わせ）
2. 時代別（〜2012 / 2013–2019 / 2020–）と経過日数 k 別: 主なセル（局面内すべて・始値 h=1/3/5/10/20、上位セル）
   局面内の純と「全日・同じ J の買い」の純、差と差の t（日付クラスタ＋重なり込み）
3. X2 の鏡: 局面日の寄りで買い、フラグが消えた最初の日の寄りで売る（上限 60 営業日）
4. 現在地: 2026-11-24 の行（判断日）と同型の過去の日から買った場合の分布
5. log と simple の差（買いでは log が ½分散だけ悪く見える）
"""
import os
import warnings

import numpy as np
import pandas as pd

import analysis as an
import core

warnings.filterwarnings("ignore")
OUT = core.OUT
BASE_SHORT = os.path.join(core.BASE, "out", "inference")
lines = []


def P(*a):
    s = " ".join(str(x) for x in a)
    print(s)
    lines.append(s)


C0 = 0.001
KIND = "simple"

# ---------------------------------------------------------------- 1. 恒等式
P("## 1. 恒等式（プール3社 D0・始値建て、bp/取引）")
il = pd.read_csv(f"{OUT}/i1_regime.csv")
ish = pd.read_csv(f"{BASE_SHORT}/i1_regime.csv")
panel = core.load_panel(core.BANKS)
T = panel.T
idrows = []
for kind in ("simple", "log"):
    for rg in core.REGIMES:
        L0 = il[(il.panel == "pooled") & (il.regime == rg) & (il.kind == kind) & (il.c0_bp == 0) & (il.fee_rate == 0)]
        S0 = ish[(ish.panel == "pooled") & (ish.regime == rg) & (ish.kind == kind) & (ish.c0_bp == 0)]
        L1 = il[(il.panel == "pooled") & (il.regime == rg) & (il.kind == kind) & (il.c0_bp == 10) & (il.fee_rate == 0)]
        S1 = ish[(ish.panel == "pooled") & (ish.regime == rg) & (ish.kind == kind) & (ish.c0_bp == 10)]
        for _, r in L0.iterrows():
            s = S0[(S0["mode"] == r["mode"]) & (S0.h == r.h)].iloc[0]
            l1 = L1[(L1["mode"] == r["mode"]) & (L1.h == r.h)].iloc[0]
            s1 = S1[(S1["mode"] == r["mode"]) & (S1.h == r.h)].iloc[0]
            # 売りの貸株料（1取引あたり平均）: 局面日の取引の保有暦日数から直接計算
            j = core.J_index(r["mode"], r.h)
            d = np.concatenate([tk.days[tk.flags[rg], j] for tk in panel.tks])
            d = d[np.isfinite(d)]
            fee = 0.0115 * d.mean() / 365 * 1e4
            if kind == "log":
                cost = -np.log(1 - C0) * 1e4  # log では c0 の控除は −ln(1−c0)
            else:
                cost = C0 * 1e4
            idrows.append(dict(kind=kind, regime=rg, mode=r["mode"], h=r.h, n_long=r.n_trades, n_short=s.n_trades,
                               long_gross=r.gross_regime_bp, short_gross=s.gross_regime_bp, sum_gross=r.gross_regime_bp + s.gross_regime_bp,
                               long_all_gross=r.gross_all_bp, short_all_gross=s.gross_all_bp,
                               long_net=l1.net_regime_bp, short_net=s1.net_regime_bp, sum_net=l1.net_regime_bp + s1.net_regime_bp,
                               expected_sum_net=-2 * cost - fee, long_net_minus_gross=l1.net_regime_bp - r.gross_regime_bp))
idf = pd.DataFrame(idrows)
idf.to_csv(f"{OUT}/identity_checks.csv", index=False, lineterminator="\n", float_format="%.6g")
P("最大 |買い粗 + 売り粗| (bp):", round(float(idf.sum_gross.abs().max()), 6),
  " 最大 |全日: 買い粗 + 売り粗|:", round(float((idf.long_all_gross + idf.short_all_gross).abs().max()), 6))
P("最大 |(買い純+売り純) − (−2c0−貸株料)| (bp):", round(float((idf.sum_net - idf.expected_sum_net).abs().max()), 6))
P("取引数の不一致:", int((idf.n_long != idf.n_short).sum()))
x = idf[(idf.kind == "simple") & (idf.regime == "D0") & (idf["mode"] == "open")]
P(x[["h", "n_long", "long_gross", "short_gross", "long_net", "short_net", "sum_net", "expected_sum_net"]].round(3).to_string(index=False))

# ---------------------------------------------------------------- 2. 時代別・k 別
E = [core.entries_for(tk, "D0") for tk in panel.tks]
allm = an.all_mask(panel, "D0")
yrs = pd.DatetimeIndex(panel.dates).year.values
ERAS = [("2005-2012", 2005, 2012), ("2013-2019", 2013, 2019), ("2020-2026", 2020, 2026), ("2019-2026", 2019, 2026), ("all", 2005, 2026)]


def era_row(c, j, m):
    Es = [e[:, c] & m for e in E]
    ser, n = an._trade_series(panel, Es, j, KIND, C0)
    sa, na = an._trade_series(panel, [allm & m] * len(E), j, KIND, C0)
    z = ser / max(n, 1) - sa / max(na, 1)
    return dict(n=n, net_bp=ser.sum() / max(n, 1) * 1e4, t=an.series_t(ser), all_n=na, all_net_bp=sa.sum() / max(na, 1) * 1e4,
                all_t=an.series_t(sa), diff_bp=z.sum() * 1e4, diff_t=an.series_t(z))


G0 = np.load(f"{OUT}/grid_obs_pooled_D0_simple.npz")
GX = np.load(f"{OUT}/grid_obs_pooled_D0_simple_ex.npz")
cells = [("ALL", "open", h) for h in (1, 3, 5, 10, 20)]
for G, lab in ((G0, "zero"), (GX, "excess")):
    for ci in np.argsort(-G["t"].reshape(-1))[:3]:
        c, j = divmod(int(ci), core.NJ)
        cl = (core.COND_NAMES[c], core.J_LIST[j][0], core.J_LIST[j][1])
        if cl not in cells:
            cells.append(cl)
rows = []
for cname, mode, h in cells:
    c = core.COND_NAMES.index(cname)
    j = core.J_index(mode, h)
    for nm, y0, y1 in ERAS:
        m = (yrs >= y0) & (yrs <= y1)
        rows.append(dict(cell=f"{cname}|{mode}_h{h}", era=nm, **era_row(c, j, m)))
er = pd.DataFrame(rows)
er.to_csv(f"{OUT}/eras.csv", index=False, lineterminator="\n", float_format="%.5g")
P("\n## 2a. 時代別（プール D0・simple・10bp・現物）: 局面内の純 / 全日の純 / 差（bp/取引）と t")
P(er.round(2).to_string(index=False))

rows = []
for h in (1, 3, 5, 10, 20):
    j = core.J_index("open", h)
    for ck in range(0, 8):
        r = era_row(ck, j, np.ones(T, bool))
        rows.append(dict(k=core.COND_NAMES[ck], h=h, **r))
        for nm, y0, y1 in ERAS[:3]:
            m = (yrs >= y0) & (yrs <= y1)
            r2 = era_row(ck, j, m)
            rows.append(dict(k=core.COND_NAMES[ck], h=h, era=nm, **r2))
kr = pd.DataFrame(rows)
kr["era"] = kr["era"].fillna("all")
kr.to_csv(f"{OUT}/k_bins.csv", index=False, lineterminator="\n", float_format="%.5g")
P("\n## 2b. 経過日数 k 別（全期間、プール D0・始値・simple・10bp）")
P(kr[kr.era == "all"][["k", "h", "n", "net_bp", "t", "all_net_bp", "diff_bp", "diff_t"]].round(2).to_string(index=False))
P("\n## 2c. k × 時代（h=5, diff_bp と diff_t）")
P(kr[(kr.h == 5)].pivot_table(index="k", columns="era", values=["diff_bp", "diff_t", "n"], sort=False).round(2).to_string())


# ---------------------------------------------------------------- 3. X2 の鏡
def x2_trades(O, flag, cap=60):
    T = len(O)
    on = np.flatnonzero(flag)
    out = []
    for t in on:
        s = t + 1
        while s < T and flag[s] and s - t < cap:
            s += 1
        if s >= T:
            continue
        out.append((t, s))
    return out


def x2_daily(O, tr, T, c0):
    """日次損益列（1取引=1単位、simple）: 保有中の毎日の (O[d+1]−O[d])/O[t]、建玉日に −c0。"""
    x = np.zeros(T)
    dO = np.r_[O[1:] - O[:-1], 0.0]
    for t, s in tr:
        x[t:s] += dO[t:s] / O[t]
        x[t] -= c0
    return x


P("\n## 3. X2 の鏡: 局面日の寄りで買い、フラグが消えた最初の日の寄りで売る（上限60営業日）")
x2rows = []
eng = pd.read_csv(os.path.join(core.BASE, "out", "engine", "E_exit_rules.csv"))
eng = eng[eng.rule.str.startswith("X2")]
for rg in core.REGIMES:
    # プール（共通カレンダー、日付クラスタ）
    daily = np.zeros(T)
    dall = np.zeros(T)
    S, G, H = [], [], []
    for tk in panel.tks:
        tr = x2_trades(tk.O, tk.flags[rg])
        daily += x2_daily(tk.O, tr, T, C0)
        S += [tk.O[s] / tk.O[t] - 1 for t, s in tr]
        G += [np.log(tk.O[s] / tk.O[t]) for t, s in tr]
        H += [s - t for t, s in tr]
    S, G, H = map(np.array, (S, G, H))
    # 比較: 同じ保有日数を全日に（各取引と同じ h で全日に買った平均）
    m_h = {}
    for h in np.unique(H):
        v = []
        for tk in panel.tks:
            t0 = np.arange(70 if rg in ("D0", "D3", "D4") else 220, T - h)
            v.append(tk.O[t0 + h] / tk.O[t0] - 1)
        m_h[h] = np.concatenate(v).mean()
    alld = np.array([m_h[h] for h in H])
    x2rows.append(dict(panel="pooled", regime=rg, n=len(S), gross_bp=S.mean() * 1e4, net_bp=(S.mean() - C0) * 1e4,
                       t_cluster=an.series_t(daily), win=(S - C0 > 0).mean(), median_bp=np.median(S) * 1e4,
                       hold_mean=H.mean(), hold_median=np.median(H), share_cap=(H >= 60).mean(),
                       log_gross_bp=G.mean() * 1e4, same_hold_alldays_bp=alld.mean() * 1e4,
                       excess_vs_same_hold_bp=(S - alld).mean() * 1e4))
    # 単独（各 CSV 全行、エンジンの売り X2 と突き合わせ）
    for nm in ["8306.T", "8316.T", "8411.T", "1615.T"]:
        tk = core.load_panel([nm]).tks[0]
        tr = x2_trades(tk.O, tk.flags[rg])
        Ss = np.array([tk.O[s] / tk.O[t] - 1 for t, s in tr])
        Gs = np.array([np.log(tk.O[s] / tk.O[t]) for t, s in tr])
        Hs = np.array([s - t for t, s in tr])
        dly = x2_daily(tk.O, tr, len(tk.O), C0)
        e = eng[(eng.regime == rg) & (eng.ticker == nm)]
        x2rows.append(dict(panel=nm, regime=rg, n=len(Ss), gross_bp=Ss.mean() * 1e4, net_bp=(Ss.mean() - C0) * 1e4,
                           t_cluster=an.series_t(dly), win=(Ss - C0 > 0).mean(), median_bp=np.median(Ss) * 1e4,
                           hold_mean=Hs.mean(), hold_median=np.median(Hs), share_cap=(Hs >= 60).mean(),
                           log_gross_bp=Gs.mean() * 1e4,
                           engine_short_n=int(e.n.iloc[0]) if len(e) else np.nan,
                           engine_short_log_gross_bp=float(e.g_mean.iloc[0]) * 1e4 if len(e) else np.nan,
                           engine_hold_mean=float(e.hold_mean.iloc[0]) if len(e) else np.nan))
x2 = pd.DataFrame(x2rows)
x2.to_csv(f"{OUT}/x2_mirror.csv", index=False, lineterminator="\n", float_format="%.5g")
P(x2.round(3).to_string(index=False))

# ---------------------------------------------------------------- 4. 現在地
P("\n## 4. 現在地: 最終行（2026-11-24 の立会日、フラグは前日までの終値）と同型の過去の日から買った分布（各 CSV 全行、銀行3社）")
cur, dist = [], []
HS = (1, 3, 5, 10, 20)
pool = {k: [] for k in ("A", "B", "C", "D")}
for nm in ["8306.T", "8316.T", "8411.T", "1615.T"]:
    raw = core.load_csv(nm)
    tk = core.load_panel([nm]).tks[0]
    Lo = raw["low"].values.astype(float)
    Lo = np.minimum(Lo, np.minimum(tk.O, tk.C))
    c = pd.Series(tk.C)
    dd = (c / c.rolling(60).max() - 1).shift(1).values  # t−1 終値の 60 日高値比（判断時点で既知）
    f1 = tk.flags["D1"]
    _, k1, _ = core.episodes(f1, 3)
    eid, _, _ = core.episodes(f1, 3)
    last = len(f1) - 1
    # 11-24 の終値まで入れた「翌立会日（11-25）の判断」の状態も出す（依頼者の言う 2026-11-24 の状態はこちら）
    s20, s50, s200 = (c.rolling(n).mean() for n in (20, 50, 200))
    d0n = bool((c.iloc[-1] < s20.iloc[-1]) and (c.iloc[-1] < s50.iloc[-1]) and (s20.iloc[-1] < s20.iloc[-11]) and (s50.iloc[-1] < s50.iloc[-21]))
    d1n = d0n and bool(s200.iloc[-1] > s200.iloc[-21])
    on1 = np.flatnonzero(f1)
    k_next = (k1[last] + 1 if f1[last] else (len(f1) - on1[-1] + k1[on1[-1]] if len(on1) and len(f1) - on1[-1] - 1 <= 3 else 1)) if d1n else 0
    cur.append(dict(ticker=nm, row_date=str(pd.Timestamp(tk.dates[last]).date()), D0_row=bool(tk.flags["D0"][last]), D1_row=bool(f1[last]),
                    k_D1_row=int(k1[last]), dd60_row=float(dd[last]),
                    D0_next=d0n, D1_next=d1n, k_D1_next=int(k_next), dd60_at_1124_close=float(tk.C[-1] / tk.C[-60:].max() - 1)))
    if nm == "1615.T":
        continue
    A = f1 & (k1 >= 3) & (k1 <= 5)
    e0, k0, _ = core.episodes(tk.flags["D0"], 3)
    sets = {"A": A, "B": A & (dd <= -0.13) & (dd >= -0.16), "C": A & (dd <= -0.10) & (dd >= -0.20),
            "D": tk.flags["D0"] & (k0 >= 3) & (k0 <= 5)}
    for key, msk in sets.items():
        idx = np.flatnonzero(msk)
        idx = idx[idx < last]  # 最終行自身は除く
        for t in idx:
            for h in HS:
                if t + h > last:
                    continue
                pool[key].append(dict(ticker=nm, t=t, date=tk.dates[t], ep=(nm, int((eid if key != "D" else e0)[t])), h=h,
                                      s=tk.O[t + h] / tk.O[t] - 1, mae=Lo[t:t + h].min() / tk.O[t] - 1))
P(pd.DataFrame(cur).to_string(index=False))
LAB = {"A": "D1 & k=3〜5", "B": "D1 & k=3〜5 & 60日高値比 −13〜−16%", "C": "D1 & k=3〜5 & 60日高値比 −10〜−20%", "D": "D0 & k=3〜5（参考: 長期の向きを問わない）"}
for key in ("A", "B", "C", "D"):
    d = pd.DataFrame(pool[key])
    if not len(d):
        continue
    for h in HS:
        x = d[d.h == h]
        if not len(x):
            continue
        s = x.s.values - C0
        dist.append(dict(set=key, label=LAB[key], h=h, n=len(x), n_dates=x.date.nunique(), n_episodes=x.ep.nunique(),
                         first=str(pd.Timestamp(x.date.min()).date()), last=str(pd.Timestamp(x.date.max()).date()),
                         mean_net_bp=s.mean() * 1e4, median_net_bp=np.median(s) * 1e4,
                         q25_bp=np.percentile(s, 25) * 1e4, q75_bp=np.percentile(s, 75) * 1e4,
                         p05_bp=np.percentile(s, 5) * 1e4, win=(s > 0).mean(),
                         mae_median_bp=np.median(x.mae) * 1e4, mae_p10_bp=np.percentile(x.mae, 10) * 1e4,
                         ep_mean_net_bp=x.assign(s=s).groupby("ep").s.mean().mean() * 1e4))
dd_ = pd.DataFrame(dist)
dd_.to_csv(f"{OUT}/current_state_dist.csv", index=False, lineterminator="\n", float_format="%.5g")
P(dd_.round(2).to_string(index=False))
# 比較: 同じ h で全日に買った分布（銀行3社・各 CSV 全行）
ref = []
for nm in core.BANKS:
    tk = core.load_panel([nm]).tks[0]
    for h in HS:
        t0 = np.arange(220, len(tk.O) - h)
        ref.append(pd.DataFrame(dict(h=h, s=tk.O[t0 + h] / tk.O[t0] - 1 - C0)))
ref = pd.concat(ref)
P("\n比較: 全日に買った場合（銀行3社、純 bp）")
P(ref.groupby("h").s.agg(n="size", mean=lambda v: v.mean() * 1e4, median=lambda v: np.median(v) * 1e4,
                         q25=lambda v: np.percentile(v, 25) * 1e4, q75=lambda v: np.percentile(v, 75) * 1e4,
                         win=lambda v: (v > 0).mean()).round(2).to_string())

# ---------------------------------------------------------------- 5. log と simple
P("\n## 5. 買いの対数 g と実損益 s の差（プール D0・始値・粗、bp/取引）: 買いでは g < s")
for j, (m, h) in enumerate(core.J_LIST):
    if m != "open" or h not in (1, 5, 20, 60):
        continue
    gr = np.concatenate([tk.G[tk.flags["D0"] & np.isfinite(tk.G[:, j]), j] for tk in panel.tks])
    sr = np.concatenate([tk.S[tk.flags["D0"] & np.isfinite(tk.S[:, j]), j] for tk in panel.tks])
    P(f"h={h:>2}  g={gr.mean()*1e4:8.1f}  s={sr.mean()*1e4:8.1f}  g−s={(gr-sr).mean()*1e4:7.1f}")

open(f"{OUT}/extra_checks.txt", "w", encoding="utf-8", newline="\n").write("\n".join(lines) + "\n")
