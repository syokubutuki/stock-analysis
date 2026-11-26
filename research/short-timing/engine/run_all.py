"""エンジン本体: 取引表の生成と記述的分析（SPEC §2〜§7, §9）。

実行: python research/short-timing/engine/run_all.py
出力: research/short-timing/out/engine/
"""
import os
import sys
import warnings
import numpy as np
import pandas as pd

import common as cm

warnings.filterwarnings("ignore")
OUT = cm.OUT
TR = os.path.join(OUT, "trades")
FIG = os.path.join(OUT, "fig")
for p in (TR, FIG):
    os.makedirs(p, exist_ok=True)

HSHOW = [0, 1, 2, 3, 5, 10, 20, 40, 60]
POOL = "POOL3"   # 3メガバンクの単純連結（同日の3行は独立でない）
SPEC_COLS = ["ticker", "regime", "entry_date", "entry_type", "h", "exit_date", "g", "n10", "n0", "n30", "days",
             "k", "T1_k", "weekday", "episode_id", "mae", "mfe", "days_to_mfe"] + \
    [c for c in cm.COND_COLS if c != "T2_wd"] + ["dd60", "sma200_up"]


def stats_frame(df, by, val_cols=("g", "n10")):
    rows = []
    for key, g in df.groupby(by, dropna=False, observed=True):
        key = key if isinstance(key, tuple) else (key,)
        rec = dict(zip(by, key))
        for v in val_cols:
            s = cm.summarize(g[v])
            for kk, vv in s.items():
                rec[f"{v}_{kk}" if kk != "n" else "n"] = vv
        rec["n_days_distinct"] = g.entry_date.nunique()
        if "episode_id" in g:
            key = "src" if "src" in g else "ticker"
            rec["n_episodes"] = g.loc[g.episode_id >= 0].groupby([key, "episode_id"]).ngroups
        rows.append(rec)
    return pd.DataFrame(rows)


def with_pool(df):
    df = df.copy()
    df["src"] = df["ticker"]          # プールでもエピソードは（元銘柄, ID）で数える
    b = df[df.ticker.isin(cm.BANKS)].copy()
    b["ticker"] = POOL
    return pd.concat([df, b], ignore_index=True)


# ============================================================ 1. 構築
print("load...", flush=True)
n225, gspc, kre = cm.load("^N225"), cm.load("^GSPC"), cm.load("KRE")
FEAT, TALL, TREG = {}, {}, {}
for tk in cm.TICKERS:
    F = cm.build_features(tk, n225, gspc, kre)
    T = cm.build_trades(F)
    FEAT[tk], TALL[tk] = F, T
    T.to_parquet(os.path.join(TR, f"{tk}_ALLDAYS.parquet"), index=False)
    for d in cm.REGIMES:
        X = cm.regime_view(T, d)
        TREG[(tk, d)] = X
        X[SPEC_COLS].to_parquet(os.path.join(TR, f"{tk}_{d}.parquet"), index=False)
    print(tk, len(F), F.index[0].date(), F.index[-1].date(), "trades", len(T), flush=True)

# ============================================================ 2. チェックポイント（§9）
cp, cpx = [], []
for tk in cm.TICKERS:
    F, T = FEAT[tk], TALL[tk]
    for d in cm.REGIMES:
        X = TREG[(tk, d)]
        rec = dict(ticker=tk, regime=d, n_days_total=len(F), n_regime_days=int(F[d].sum()),
                   n_episodes=int(F.loc[F[d], f"ep_{d}"].nunique()))
        for h in (1, 5, 20):
            rec[f"mean_g_open_h{h}"] = X[(X.entry_type == "open") & (X.h == h)].g.mean()
        rec["first_date"], rec["last_date"] = F.index[0].date(), F.index[-1].date()
        cp.append(rec)
        rd = F.index[F[d].values]
        cpx.append(dict(ticker=tk, regime=d, first_regime_date=rd.min().date() if len(rd) else None,
                        last_regime_date=rd.max().date() if len(rd) else None,
                        n_open_h1=int(((X.entry_type == "open") & (X.h == 1)).sum()),
                        n_open_h5=int(((X.entry_type == "open") & (X.h == 5)).sum()),
                        n_open_h20=int(((X.entry_type == "open") & (X.h == 20)).sum()),
                        first_sma200_flag_date=F.index[F.sma200_up.notna().values][0].date()))
CP = pd.DataFrame(cp)
CP.to_csv(os.path.join(OUT, "checkpoint.csv"), index=False)
pd.DataFrame(cpx).to_csv(os.path.join(OUT, "checkpoint_extra.csv"), index=False)
print(CP.to_string())

# 期間表
per = []
for tk in cm.TICKERS:
    F = FEAT[tk]
    per.append(dict(ticker=tk, first=F.index[0].date(), last=F.index[-1].date(), rows=len(F),
                    vol0_rows=int((F.volume == 0).sum()),
                    **{f"days_{d}": int(F[d].sum()) for d in cm.REGIMES},
                    **{f"share_{d}": F[d].mean() for d in cm.REGIMES}))
pd.DataFrame(per).to_csv(os.path.join(OUT, "periods.csv"), index=False)

# ============================================================ A. 基準（局面内/外/全日）
print("A...", flush=True)
A = []
for d in cm.REGIMES:
    for tk in cm.TICKERS:
        T = TALL[tk]
        for side, m in (("in", T[d]), ("out", ~T[d]), ("all", pd.Series(True, index=T.index))):
            X = T[m].copy()
            X["side"] = side
            X["regime"] = d
            A.append(X[["ticker", "regime", "side", "entry_type", "h", "entry_date", "g", "n0", "n10", "n30"]])
A = with_pool(pd.concat(A, ignore_index=True))
Atab = stats_frame(A, ["regime", "ticker", "side", "entry_type", "h"], ("g", "n10"))
Atab2 = A.groupby(["regime", "ticker", "side", "entry_type", "h"]).agg(n0_mean=("n0", "mean"), n30_mean=("n30", "mean")).reset_index()
Atab = Atab.merge(Atab2, on=["regime", "ticker", "side", "entry_type", "h"])
Atab.to_csv(os.path.join(OUT, "A_baseline.csv"), index=False)
# 1615.T は 2012-05 まで出来高0（値の据え置き）が多い → 2012-06 以降だけの感応度
A16 = A[(A.ticker == "1615.T") & (pd.to_datetime(A.entry_date) >= "2012-06-01")]
stats_frame(A16, ["regime", "ticker", "side", "entry_type", "h"], ("g", "n10")).to_csv(
    os.path.join(OUT, "A_1615_since2012-06.csv"), index=False)
del A

# 非重複
NO = []
for d in cm.REGIMES:
    for tk in cm.TICKERS:
        X = TREG[(tk, d)]
        a = cm.first_per_episode(X).copy(); a["scheme"] = "first_per_episode"
        b = cm.greedy_nonoverlap(X).copy(); b["scheme"] = "greedy_nonoverlap"
        NO += [a, b]
NO = with_pool(pd.concat(NO, ignore_index=True))
NOtab = stats_frame(NO, ["regime", "ticker", "scheme", "entry_type", "h"], ("g", "n10"))
NOtab.to_csv(os.path.join(OUT, "A_nonoverlap.csv"), index=False)
# 非重複列（全日・局面外）の対照: 全日を greedy で
NOall = []
for tk in cm.TICKERS:
    T = TALL[tk]
    T2 = T.assign(k=np.nan, episode_id=-1)
    b = cm.greedy_nonoverlap(T2).copy(); b["scheme"] = "greedy_nonoverlap_alldays"; NOall.append(b)
NOall = with_pool(pd.concat(NOall, ignore_index=True))
stats_frame(NOall, ["ticker", "scheme", "entry_type", "h"], ("g", "n10")).to_csv(
    os.path.join(OUT, "A_nonoverlap_alldays.csv"), index=False)

# ============================================================ B. 夜間/日中
print("B...", flush=True)
B, B2 = [], []
for tk in cm.TICKERS:
    F = FEAT[tk]
    on = np.log(F.open / F.close.shift(1))
    idr = np.log(F.close / F.open)
    for d in cm.REGIMES:
        for side, m in (("in", F[d]), ("out", ~F[d]), ("all", pd.Series(True, index=F.index))):
            m = m & on.notna()
            B.append(dict(ticker=tk, regime=d, side=side, n=int(m.sum()),
                          short_on_mean=-on[m].mean(), short_id_mean=-idr[m].mean(),
                          short_cc_mean=-(on[m] + idr[m]).mean(),
                          short_on_win=(-on[m] > 0).mean(), short_id_win=(-idr[m] > 0).mean(),
                          on_sd=on[m].std(), id_sd=idr[m].std()))
    # B2: 始値建て h 日の売りを、日中部分（t..t+h-1 の日中）と夜間部分（t+1..t+h の寄り前）に分解
    idv, onv = idr.values, on.values
    n = len(F)
    for h in [1, 2, 3, 5, 10, 20, 40, 60]:
        ids = pd.Series(idv).rolling(h).sum().shift(-(h - 1)).values         # sum id[t..t+h-1]
        ons = pd.Series(onv).rolling(h).sum().shift(-h).values               # sum on[t+1..t+h]
        for d in cm.REGIMES:
            for side, m in (("in", F[d].values), ("out", ~F[d].values)):
                ok = m & np.isfinite(ids) & np.isfinite(ons)
                B2.append(dict(ticker=tk, regime=d, side=side, h=h, n=int(ok.sum()),
                               short_intraday=-ids[ok].mean(), short_overnight=-ons[ok].mean(),
                               short_total=-(ids[ok] + ons[ok]).mean()))
B = pd.DataFrame(B)
B2 = pd.DataFrame(B2)
# プール（件数加重）
def pool_w(df, keys, cols):
    b = df[df.ticker.isin(cm.BANKS)]
    out = []
    for key, g in b.groupby(keys):
        rec = dict(zip(keys, key if isinstance(key, tuple) else (key,)))
        rec["ticker"] = POOL
        rec["n"] = g.n.sum()
        for c in cols:
            rec[c] = np.average(g[c], weights=g.n)
        out.append(rec)
    return pd.concat([df, pd.DataFrame(out)], ignore_index=True)
B = pool_w(B, ["regime", "side"], ["short_on_mean", "short_id_mean", "short_cc_mean", "short_on_win", "short_id_win"])
B2 = pool_w(B2, ["regime", "side", "h"], ["short_intraday", "short_overnight", "short_total"])
B.to_csv(os.path.join(OUT, "B_overnight_intraday_daily.csv"), index=False)
B2.to_csv(os.path.join(OUT, "B_overnight_intraday_byh.csv"), index=False)

# ============================================================ C. 建玉タイミング
print("C...", flush=True)
REGALL = with_pool(pd.concat([TREG[(tk, d)] for tk in cm.TICKERS for d in cm.REGIMES], ignore_index=True))
CONDS = ["T1_k", "T2_wd"] + [c for c in cm.COND_COLS if c != "T2_wd"]
C = []
for cond in CONDS:
    t = stats_frame(REGALL, ["regime", "ticker", "entry_type", "h", cond], ("g", "n10"))
    t = t.rename(columns={cond: "bin"})
    t.insert(4, "cond", cond)
    C.append(t)
C = pd.concat(C, ignore_index=True)
C.to_csv(os.path.join(OUT, "C_conditions.csv"), index=False)
# 条件ごとの区分間の幅（最大−最小）: 読み取り用
Cs = C[C.n >= 30].groupby(["regime", "ticker", "entry_type", "h", "cond"]).agg(
    bins=("bin", "count"), g_mean_min=("g_mean", "min"), g_mean_max=("g_mean", "max"),
    n_min=("n", "min")).reset_index()
Cs["g_mean_range"] = Cs.g_mean_max - Cs.g_mean_min
Cs.to_csv(os.path.join(OUT, "C_condition_ranges.csv"), index=False)
# T3: 始値建て vs 終値建て（同じ h）
T3 = stats_frame(REGALL[REGALL.h >= 1], ["regime", "ticker", "h", "entry_type"], ("g", "n10"))
T3.to_csv(os.path.join(OUT, "C_T3_open_vs_close.csv"), index=False)

# ============================================================ D. 保有期間・MAE
print("D...", flush=True)
D = stats_frame(REGALL, ["regime", "ticker", "entry_type", "h"], ("g", "n10"))
D["g_mean_per_day"] = D.g_mean / D.h.where(D.h > 0)
D["n10_mean_per_day"] = D.n10_mean / D.h.where(D.h > 0)
D["g_mean_over_sd"] = D.g_mean / D.g_sd
D.to_csv(os.path.join(OUT, "D_hcurve.csv"), index=False)
mae_rows = []
for key, g in REGALL.groupby(["regime", "ticker", "entry_type", "h"]):
    mp = np.expm1(g.mae)   # 算術%: 建値から最大何%上がったか
    fp = -np.expm1(-g.mfe)  # 建値から最大何%下がったか
    rec = dict(zip(["regime", "ticker", "entry_type", "h"], key), n=len(g),
               mae_median=mp.median(), mae_p75=mp.quantile(.75), mae_p90=mp.quantile(.9),
               mae_p95=mp.quantile(.95), mae_p99=mp.quantile(.99), mae_max=mp.max(),
               mfe_median=fp.median(), mfe_p90=fp.quantile(.9),
               days_to_mfe_median=g.days_to_mfe.median())
    for th in (0.03, 0.05, 0.10, 0.20):
        rec[f"P_mae_gt_{int(th*100)}pct"] = (mp > th).mean()
    # 逆行の後で勝った割合（踏み上げを耐えた売りの結果）
    rec["P_win_given_mae_gt5"] = (g.g[mp > 0.05] > 0).mean() if (mp > 0.05).any() else np.nan
    mae_rows.append(rec)
DM = pd.DataFrame(mae_rows)
DM.to_csv(os.path.join(OUT, "D_mae.csv"), index=False)
# 局面外・全日の MAE（比較用、D0 のみ）
mm = []
for tk in cm.TICKERS:
    T = TALL[tk]
    for side, m in (("in_D0", T.D0), ("out_D0", ~T.D0), ("all", pd.Series(True, index=T.index))):
        X = T[m & (T.entry_type == "open")]
        for h, g in X.groupby("h"):
            mp = np.expm1(g.mae)
            mm.append(dict(ticker=tk, side=side, h=h, n=len(g), mae_median=mp.median(), mae_p90=mp.quantile(.9),
                           mae_p95=mp.quantile(.95), P_mae_gt_10pct=(mp > .1).mean()))
pd.DataFrame(mm).to_csv(os.path.join(OUT, "D_mae_in_vs_out.csv"), index=False)

# ============================================================ E. 手仕舞い規則
print("E...", flush=True)
E = []
for d in cm.REGIMES:
    for tk in cm.TICKERS:
        F = FEAT[tk]
        x2 = cm.exit_x2(F, d)
        s = cm.summarize(x2.g); s10 = cm.summarize(x2.n10)
        E.append(dict(regime=d, ticker=tk, rule="X2_flag_off(cap60)", n=s["n"], g_mean=s["mean"], g_median=s["median"],
                      g_win=s["win"], g_sd=s["sd"], n10_mean=s10["mean"], n10_win=s10["win"],
                      hold_mean=x2.hold.mean(), hold_median=x2.hold.median(),
                      mae_p90=np.expm1(x2.mae).quantile(.9) if len(x2) else np.nan,
                      share_cap=(x2.hold == 60).mean() if len(x2) else np.nan))
        x2.assign(ticker=tk, regime=d).to_csv(os.path.join(TR, f"X2_{tk}_{d}.csv"), index=False)
        for m in (1, 2):
            for hc in (5, 20):
                x3 = cm.exit_x3(F, d, m, hc)
                s = cm.summarize(x3.g); s10 = cm.summarize(x3.n10)
                E.append(dict(regime=d, ticker=tk, rule=f"X3_m{m}_cap{hc}", n=s["n"], g_mean=s["mean"],
                              g_median=s["median"], g_win=s["win"], g_sd=s["sd"], n10_mean=s10["mean"],
                              n10_win=s10["win"], hold_mean=x3.hold.mean(), hold_median=x3.hold.median(),
                              share_tp=(x3.result == "tp").mean(), share_sl=(x3.result == "sl").mean(),
                              share_time=(x3.result == "time").mean()))
        X = TREG[(tk, d)]
        for h in (5, 10, 20, 60):
            g = X[(X.entry_type == "open") & (X.h == h)]
            s = cm.summarize(g.g); s10 = cm.summarize(g.n10)
            E.append(dict(regime=d, ticker=tk, rule=f"fixed_h{h}", n=s["n"], g_mean=s["mean"], g_median=s["median"],
                          g_win=s["win"], g_sd=s["sd"], n10_mean=s10["mean"], n10_win=s10["win"],
                          hold_mean=h, hold_median=h, mae_p90=np.expm1(g.mae).quantile(.9)))
E = pd.DataFrame(E)
# プール（件数加重平均）
b = E[E.ticker.isin(cm.BANKS)]
pe = []
for (d, rule), g in b.groupby(["regime", "rule"]):
    rec = dict(regime=d, ticker=POOL, rule=rule, n=g.n.sum())
    for c in ["g_mean", "g_win", "n10_mean", "n10_win", "hold_mean", "share_tp", "share_sl", "share_time", "share_cap"]:
        if c in g and g[c].notna().any():
            rec[c] = np.average(g[c].fillna(0), weights=g.n)
    pe.append(rec)
E = pd.concat([E, pd.DataFrame(pe)], ignore_index=True)
E.to_csv(os.path.join(OUT, "E_exit_rules.csv"), index=False)

# ============================================================ S1. エピソード目録・生存
print("S1...", flush=True)
EP = []
for tk in cm.TICKERS:
    F = FEAT[tk]
    C_ = F.close.values
    for d in cm.REGIMES:
        ep = F[f"ep_{d}"].values
        flag = F[d].values
        n = len(F)
        for e in np.unique(ep[ep >= 0]):
            ii = np.where((ep == e) & flag)[0]
            s, t_end = ii[0], ii[-1]
            ref = C_[s - 1]                       # 点灯を決めた終値
            seg = C_[s:t_end + 1]
            EP.append(dict(ticker=tk, regime=d, episode_id=int(e), start=F.index[s].date(), end=F.index[t_end].date(),
                           length=int(t_end - s + 1), n_flag_days=len(ii),
                           max_drop_from_start=np.log(seg.min() / ref),
                           ret_at_end=np.log(C_[t_end] / ref),
                           max_rise_from_start=np.log(seg.max() / ref),
                           ongoing=bool(t_end >= n - 1 - cm.BRIDGE)))
EP = pd.DataFrame(EP)
EP.to_csv(os.path.join(OUT, "S1_episodes.csv"), index=False)


def km(lengths, censored):
    """Kaplan-Meier: S(L) = P(長さ >= L)。"""
    L = np.asarray(lengths); c = np.asarray(censored)
    grid = np.arange(1, max(L.max(), 1) + 2)
    S, s = [], 1.0
    for x in grid:
        at_risk = (L >= x).sum()
        # x-1 で終わった（長さ = x-1）イベント
        ev = ((L == x - 1) & ~c).sum() if x > 1 else 0
        at_risk_prev = (L >= x - 1).sum() if x > 1 else len(L)
        if x > 1 and at_risk_prev > 0:
            s *= 1 - ev / at_risk_prev
        S.append(s)
    return grid, np.array(S)


SV, REM = [], []
for (tk, d), g in EP.groupby(["ticker", "regime"]):
    grid, S = km(g.length.values, g.ongoing.values)
    for x, s in zip(grid, S):
        SV.append(dict(ticker=tk, regime=d, L=int(x), S=s))
    Sd = dict(zip(grid, S))
    for k in (1, 5, 10, 20, 40, 60):
        for nn in (1, 5, 10, 20, 40):
            if k in Sd and Sd[k] > 0:
                REM.append(dict(ticker=tk, regime=d, k=k, n_more=nn, P=Sd.get(k + nn, 0.0) / Sd[k],
                                n_reach_k=int((g.length >= k).sum())))
    # 長さの要約
pd.DataFrame(SV).to_csv(os.path.join(OUT, "S1_survival.csv"), index=False)
REM = pd.DataFrame(REM)
REM.to_csv(os.path.join(OUT, "S1_remaining.csv"), index=False)
S1sum = EP.groupby(["ticker", "regime"]).agg(n_episodes=("length", "size"), len_median=("length", "median"),
                                              len_mean=("length", "mean"), len_p75=("length", lambda x: x.quantile(.75)),
                                              len_p90=("length", lambda x: x.quantile(.9)), len_max=("length", "max"),
                                              share_len_le5=("length", lambda x: (x <= 5).mean()),
                                              drop_median=("max_drop_from_start", "median"),
                                              ret_end_median=("ret_at_end", "median"),
                                              share_end_above_start=("ret_at_end", lambda x: (x > 0).mean())).reset_index()
S1sum.to_csv(os.path.join(OUT, "S1_summary.csv"), index=False)

# ============================================================ S2. 局面内の推移（k）
print("S2...", flush=True)
S2 = C[(C.cond == "T1_k")].copy()
S2.to_csv(os.path.join(OUT, "S2_k_by_h.csv"), index=False)
best = []
for key, g in S2[(S2.n >= 30)].groupby(["regime", "ticker", "entry_type", "bin"]):
    gg = g[g.h >= 1]
    if len(gg) == 0:
        continue
    i1 = gg.n10_mean.idxmax(); i2 = (gg.n10_mean / gg.h).idxmax()
    best.append(dict(zip(["regime", "ticker", "entry_type", "bin"], key), best_h_by_mean=gg.loc[i1, "h"],
                     best_mean=gg.loc[i1, "n10_mean"], best_h_by_perday=gg.loc[i2, "h"] if gg.loc[i2, "n10_mean"] > 0 else np.nan,
                     n_at_best=gg.loc[i1, "n"]))
pd.DataFrame(best).to_csv(os.path.join(OUT, "S2_best_h_by_k.csv"), index=False)
# k ごとの当日の夜間/日中
S2b = []
for tk in cm.TICKERS:
    F = FEAT[tk]
    on = np.log(F.open / F.close.shift(1)); idr = np.log(F.close / F.open)
    for d in cm.REGIMES:
        m = F[d].values
        kb = cm.k_bin(F[f"k_{d}"].values)
        df = pd.DataFrame({"kb": kb[m], "on": -on.values[m], "id": -idr.values[m]})
        for b_, g in df.groupby("kb"):
            S2b.append(dict(ticker=tk, regime=d, bin=b_, n=len(g), short_on_mean=g.on.mean(), short_id_mean=g.id.mean()))
S2b = pool_w(pd.DataFrame(S2b), ["regime", "bin"], ["short_on_mean", "short_id_mean"])
S2b.to_csv(os.path.join(OUT, "S2_k_overnight_intraday.csv"), index=False)

# ============================================================ S3. 時代の推移
print("S3...", flush=True)
def era(y):
    return np.select([y <= 2005, y <= 2012, y <= 2019], ["2000-2005", "2006-2012", "2013-2019"], "2020-2026")
REGALL["era"] = era(REGALL.year.values)
S3e = stats_frame(REGALL, ["regime", "ticker", "entry_type", "h", "era"], ("g", "n10"))
S3e.to_csv(os.path.join(OUT, "S3_eras.csv"), index=False)
# 局面外・全日の時代別（対照）
ctrl = []
for tk in cm.TICKERS:
    T = TALL[tk]
    X = T[T.entry_type == "open"].copy(); X["era"] = era(X.year.values)
    X["side"] = np.where(X.D0, "in_D0", "out_D0")
    ctrl.append(X[["ticker", "side", "h", "era", "g", "n10", "entry_date"]])
ctrl = with_pool(pd.concat(ctrl, ignore_index=True))
stats_frame(ctrl, ["ticker", "side", "h", "era"], ("g",)).to_csv(os.path.join(OUT, "S3_eras_in_vs_out_D0.csv"), index=False)
del ctrl
S3y = stats_frame(REGALL[REGALL.h.isin([1, 5, 20])], ["regime", "ticker", "entry_type", "h", "year"], ("g", "n10"))
S3y.to_csv(os.path.join(OUT, "S3_years.csv"), index=False)
sa = []
for key, g in S3y[S3y.n >= 20].groupby(["regime", "ticker", "entry_type", "h"]):
    full = REGALL[(REGALL.regime == key[0]) & (REGALL.ticker == key[1]) & (REGALL.entry_type == key[2]) & (REGALL.h == key[3])].g.mean()
    sa.append(dict(zip(["regime", "ticker", "entry_type", "h"], key), n_years=len(g), full_mean=full,
                   share_years_positive=(g.g_mean > 0).mean(),
                   share_years_same_sign_as_full=(np.sign(g.g_mean) == np.sign(full)).mean()))
pd.DataFrame(sa).to_csv(os.path.join(OUT, "S3_sign_agreement.csv"), index=False)
# 5年ローリング（年末ごと、直近5暦年の局面内取引）
roll = []
for key, g in REGALL[REGALL.h.isin([1, 5, 20]) & (REGALL.entry_type == "open")].groupby(["regime", "ticker", "h"]):
    for y in range(g.year.min() + 4, g.year.max() + 1):
        w = g[(g.year > y - 5) & (g.year <= y)]
        s = cm.summarize(w.g)
        roll.append(dict(zip(["regime", "ticker", "h"], key), window_end_year=y, n=s["n"], g_mean=s["mean"],
                         g_median=s["median"], g_win=s["win"]))
pd.DataFrame(roll).to_csv(os.path.join(OUT, "S3_rolling5y.csv"), index=False)

# ============================================================ S4. 現在地（2026-11-24 終値時点 → 2026-11-25 寄り前の判断）
print("S4...", flush=True)
cur, cond_rows = [], []
for tk in cm.TICKERS:
    F = FEAT[tk]
    last = F.index[-1]
    # 2026-11-25 の仮想行を付けて同じ関数で特徴量を作る（価格は NaN、使うのは shift 後の値だけ）
    a = cm.load(tk)
    nxt = pd.Timestamp("2026-11-25")
    a2 = pd.concat([a, pd.DataFrame({c: [np.nan] for c in a.columns}, index=[nxt])])
    a2.index.name = "time"
    tmp = os.path.join(OUT, "_tmp_ext")
    os.makedirs(tmp, exist_ok=True)
    a2.reset_index().to_csv(os.path.join(tmp, tk.replace("^", "_") + ".csv"), index=False)
    old = cm.DATA
    cm.DATA = tmp
    try:
        Fx = cm.build_features(tk, n225, gspc, kre)
    finally:
        cm.DATA = old
    r = Fx.iloc[-1]
    rec = dict(ticker=tk, decision_for=nxt.date(), last_close_date=last.date(), last_close=F.close.iloc[-1])
    for d in cm.REGIMES:
        rec[d] = bool(r[d]); rec[f"k_{d}"] = r[f"k_{d}"]
    for c in ["sma200_up", "dd60", "vratio", "rsi14", "z20", "r1", "r3", "spx_r1", "kre_r1",
              "T6_dd60", "T6_vratio_ter", "T4_rsi", "T4_z20ter", "T4_r3ter", "T5_spx_ter", "T5_kre_ter"]:
        rec[c] = r[c]
    # トリガーまでの距離（D0 各条件、t-1=11-24 の終値で）
    c_ = a.close
    s20, s50, s200 = c_.rolling(20).mean(), c_.rolling(50).mean(), c_.rolling(200).mean()
    rec.update(C_over_SMA20=c_.iloc[-1] / s20.iloc[-1] - 1, C_over_SMA50=c_.iloc[-1] / s50.iloc[-1] - 1,
               SMA20_vs_10ago=s20.iloc[-1] / s20.iloc[-11] - 1, SMA50_vs_20ago=s50.iloc[-1] / s50.iloc[-21] - 1,
               SMA200_vs_20ago=s200.iloc[-1] / s200.iloc[-21] - 1)
    # 直近のエピソード
    for d in ("D0", "D3"):
        rd = Fx.index[Fx[d].values]
        rec[f"last_{d}_day"] = rd.max().date() if len(rd) else None
    cur.append(rec)

    # 条件付き分布: 同型状態の過去局面日
    T = TALL[tk]
    O = T[T.entry_type == "open"]
    states = []
    if r["D0"]:
        sub = "D1" if r["D1"] else "D2"
        kb = cm.k_bin(np.array([r["k_D0"]]))[0]
        states.append((f"{sub}&{kb}&dd{r['T6_dd60']}", (O[sub]) & (cm.k_bin(O.k_D0.values) == kb) & (O.T6_dd60 == r["T6_dd60"])))
        states.append((f"{sub}&{kb}", (O[sub]) & (cm.k_bin(O.k_D0.values) == kb)))
        states.append((f"{sub}", O[sub]))
    if r["D3"]:
        up = r["sma200_up"] == 1.0
        states.append((f"D3&SMA200{'up' if up else 'down'}&dd{r['T6_dd60']}",
                       O.D3 & (O.sma200_up == (1.0 if up else 0.0)) & (O.T6_dd60 == r["T6_dd60"])))
        kb3 = cm.k_bin(np.array([r["k_D3"]]))[0]
        states.append((f"D3&SMA200{'up' if up else 'down'}&{kb3}",
                       O.D3 & (O.sma200_up == (1.0 if up else 0.0)) & (cm.k_bin(O.k_D3.values) == kb3)))
    # 局面外でも参考に: SMA200 上向き × 60日高値からの深さが同じ（局面フラグなし）
    states.append((f"noD0&SMA200{'up' if r['sma200_up']==1.0 else 'down'}&dd{r['T6_dd60']}",
                   (~O.D0) & (O.sma200_up == r["sma200_up"]) & (O.T6_dd60 == r["T6_dd60"])))
    if r["D0"]:
        sub = "D1" if r["D1"] else "D2"
        sg = "up" if r["r1"] > 0 else "down_or_flat"
        states.append((f"{sub}&r1{sg}", O[sub] & (O.T4_r1sign == sg)))
        states.append((f"{sub}&vratio{r['T6_vratio_ter']}", O[sub] & (O.T6_vratio_ter == r["T6_vratio_ter"])))
    states.append(("all_days", pd.Series(True, index=O.index)))
    for name, m in states:
        X = O[m]
        for h, g in X.groupby("h"):
            if h not in HSHOW:
                continue
            mp = np.expm1(g.mae)
            cond_rows.append(dict(ticker=tk, state=name, h=h, n=len(g), n_distinct_years=g.year.nunique(),
                                  n_D3_episodes=g.loc[g.D3, "ep_D3"].nunique(),
                                  g_median=g.g.median(), g_q25=g.g.quantile(.25), g_q75=g.g.quantile(.75),
                                  g_mean=g.g.mean(), n10_mean=g.n10.mean(), win=(g.g > 0).mean(),
                                  n10_win=(g.n10 > 0).mean(),
                                  mae_median=mp.median(), mae_p90=mp.quantile(.9), mae_p95=mp.quantile(.95),
                                  mae_max=mp.max(), first=g.entry_date.min().date(), last=g.entry_date.max().date()))
pd.DataFrame(cur).to_csv(os.path.join(OUT, "S4_current_state.csv"), index=False)
pd.DataFrame(cond_rows).to_csv(os.path.join(OUT, "S4_conditional.csv"), index=False)
import shutil
shutil.rmtree(os.path.join(OUT, "_tmp_ext"), ignore_errors=True)

# ============================================================ 図
print("fig...", flush=True)
try:
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    plt.rcParams["font.family"] = ["Yu Gothic", "MS Gothic", "Meiryo", "DejaVu Sans"]
    plt.rcParams["axes.unicode_minus"] = False
    At = pd.read_csv(os.path.join(OUT, "A_baseline.csv"))
    fig, axes = plt.subplots(1, 2, figsize=(12, 4.5))
    for ax, tk in zip(axes, [POOL, "1615.T"]):
        for side, col in (("in", "C3"), ("out", "C0"), ("all", "C7")):
            q = At[(At.regime == "D0") & (At.ticker == tk) & (At.side == side) & (At.entry_type == "open")]
            ax.plot(q.h, q.g_mean * 100, "o-", color=col, label=f"{side} 粗")
            ax.plot(q.h, q.n10_mean * 100, "x--", color=col, alpha=.6, label=f"{side} 純10bp")
        ax.axhline(0, color="k", lw=.6)
        ax.set_title(f"{tk}: D0 始値売り h日の平均対数リターン(%)")
        ax.set_xlabel("h (営業日)"); ax.legend(fontsize=8)
    fig.tight_layout(); fig.savefig(os.path.join(FIG, "A_hcurve_D0.png"), dpi=110); plt.close(fig)

    q = DM[(DM.regime == "D0") & (DM.ticker == POOL) & (DM.entry_type == "open")]
    fig, ax = plt.subplots(figsize=(7, 4.5))
    for c, lab in (("mae_median", "中央値"), ("mae_p90", "90%点"), ("mae_p95", "95%点"), ("mae_max", "最大")):
        ax.plot(q.h, q[c] * 100, "o-", label=lab)
    ax.set_yscale("symlog", linthresh=5)
    ax.set_title("POOL3 D0 始値売り: 保有中の最大逆行 MAE(%)"); ax.set_xlabel("h"); ax.legend()
    fig.tight_layout(); fig.savefig(os.path.join(FIG, "D_mae_D0.png"), dpi=110); plt.close(fig)

    SVd = pd.read_csv(os.path.join(OUT, "S1_survival.csv"))
    fig, ax = plt.subplots(figsize=(7, 4.5))
    for tk in cm.TICKERS:
        q = SVd[(SVd.ticker == tk) & (SVd.regime == "D0")]
        ax.step(q.L, q.S, where="post", label=tk)
    ax.set_xlim(0, 120); ax.set_title("D0 エピソード長の生存曲線 P(長さ≥L)"); ax.set_xlabel("L (営業日)"); ax.legend()
    fig.tight_layout(); fig.savefig(os.path.join(FIG, "S1_survival_D0.png"), dpi=110); plt.close(fig)

    q = S2[(S2.regime == "D0") & (S2.ticker == POOL) & (S2.entry_type == "open")]
    pv = q.pivot(index="bin", columns="h", values="g_mean").reindex(cm.K_ORDER) * 100
    fig, ax = plt.subplots(figsize=(9, 4))
    v = np.nanmax(np.abs(pv.values))
    im = ax.imshow(pv.values, cmap="RdBu", vmin=-v, vmax=v, aspect="auto")
    ax.set_xticks(range(len(pv.columns)), pv.columns); ax.set_yticks(range(len(pv.index)), pv.index)
    for i in range(pv.shape[0]):
        for j in range(pv.shape[1]):
            ax.text(j, i, f"{pv.values[i, j]:.1f}", ha="center", va="center", fontsize=7)
    ax.set_title("POOL3 D0 始値売り: 経過日数k × h の平均売りリターン(%) 青=売り有利")
    fig.colorbar(im); fig.tight_layout(); fig.savefig(os.path.join(FIG, "S2_k_h_heatmap_D0.png"), dpi=110); plt.close(fig)
    print("figs ok")
except Exception as e:  # 図は付随物
    print("fig failed:", e)

print("done")
