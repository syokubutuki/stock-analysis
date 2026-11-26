"""SPEC2 §B-2〜B-3 の本体（(b') のヌルと合成データは別スクリプト）。

使い方: python run_main.py            … 全部（clean / all × D0 / D1 × 通常 / 厳しい約定 × 費用 0 / 10 / 30bp）
出力（out/shortterm/）:
  rules_table.csv   B-3.1 規則ごとの成績表 ＋ 全日との比較 ＋ 標準誤差・検出できる大きさ
  tp_effect.csv     B-3.2 利確あり − 利確なし の対応差と、利確後の値動きの分解
  rotation.csv      B-2 (ii) 1 玉の回転
  era_k.csv         B-3.4 時代・経過日数・暦年
  current.csv       B-3.5 現在の型
  spa.csv / top10.csv / walkforward.csv / wf_picks.csv / holdout.csv / holdout_top10.csv   B-3.3
"""
from __future__ import annotations

import os
import sys
import time

import numpy as np
import pandas as pd
from scipy.stats import spearmanr

import st_core as sc
from st_core import NR, RULES, RULE_N, RULE_NAMES, RULE_SIDE

OUT = sc.OUT
ERAS = [("2005-2012", "2005-01-01", "2012-12-31"), ("2013-2019", "2013-01-01", "2019-12-31"), ("2020-2026", "2020-01-01", "2026-12-31")]
NONE_IDX = np.array([sc.none_index(r) for r in range(NR)])
BP = 1e4


def rule_cols(r):
    R = RULES[r]
    return dict(side=R.side, N=R.N, tp=R.tp, sl=R.lam, rule=R.name)


def masks_for(pool, regime, sample):
    flags, ks = sc.regime_setup(pool, regime)
    el = [sc.elig_mask(tk, sample) for tk in pool.tks]
    return [f & e for f, e in zip(flags, el)], ks, el


def all_masks(pool, regime, el):
    w0 = sc.w0_of(regime)
    out = []
    for tk, e in zip(pool.tks, el):
        m = e.copy()
        m[:w0] = False
        m &= ~np.isnan(tk.sig20)
        out.append(m)
    return out


def stack(pool, masks, c0):
    """取引ごとの表（3 銘柄を縦に積む）。配列は [n, NR]。"""
    d = {k: [] for k in ("net", "gross", "off", "typ", "expo", "row", "tk")}
    for i, (sim, m) in enumerate(zip(pool.sims, masks)):
        rows = np.flatnonzero(m)
        g = sim.gross[rows]
        d["gross"].append(g)
        d["net"].append(g - sc.cost_matrix(sim, c0)[rows])
        d["off"].append(sim.off[rows])
        d["typ"].append(sim.typ[rows])
        d["expo"].append(sim.expo[rows])
        d["row"].append(rows)
        d["tk"].append(np.full(len(rows), i))
    return {k: np.concatenate(v) for k, v in d.items()}


def trade_stats(st):
    """規則ごとの取引統計（[NR] の配列の辞書）。"""
    net, gross = st["net"], st["gross"]
    ok = ~np.isnan(net)
    n = ok.sum(0)
    typ = st["typ"]
    tp = (np.isin(typ, (1, 3)) & ok).sum(0) / n
    sl = (np.isin(typ, (2, 4)) & ok).sum(0) / n
    gap = (np.isin(typ, (3, 4)) & ok).sum(0) / n
    hold = np.where(ok, st["off"], 0).sum(0) / n
    expo = np.where(ok, st["expo"], 0).sum(0)
    with np.errstate(invalid="ignore", divide="ignore"):
        win = ((net > 0) & ok).sum(0) / n
        q = np.nanpercentile(net, [1, 5, 25, 50, 75, 95], axis=0)
        avg_win = np.nansum(np.where(net > 0, net, 0), 0) / np.maximum(((net > 0) & ok).sum(0), 1)
        avg_loss = np.nansum(np.where(net <= 0, net, 0), 0) / np.maximum(((net <= 0) & ok).sum(0), 1)
    return dict(
        n=n, tp_rate=tp, sl_rate=sl, gap_rate=gap, mean_hold=hold, mean_expo=expo / n,
        gross_bp=np.nanmean(gross, 0) * BP, net_bp=np.nanmean(net, 0) * BP, win=win,
        p1=q[0] * 100, p5=q[1] * 100, q25=q[2] * 100, median=q[3] * 100, q75=q[4] * 100, p95=q[5] * 100,
        worst=np.nanmin(net, 0) * 100, best=np.nanmax(net, 0) * 100, avg_win=avg_win * 100, avg_loss=avg_loss * 100,
        net_per_expo_bp=np.nansum(net, 0) / expo * BP, sd_trade=np.nanstd(net, 0) * 100,
    )


# ----------------------------------------------------------------------------
# B-3.1 成績表
# ----------------------------------------------------------------------------
def rules_table(pool, regime, sample, c0, fill, want_ci=True):
    T = pool.T
    masks, ks, el = masks_for(pool, regime, sample)
    valids = [s.valid for s in pool.sims]
    incs = [sc.net_inc(s, c0) for s in pool.sims]
    Y, n = sc.daily_from_masks(incs, masks, T, valids)
    t, s1, sd = sc.tstat(Y)
    am = all_masks(pool, regime, el)
    Ya, na = sc.daily_from_masks(incs, am, T, valids)
    ta, s1a, _ = sc.tstat(Ya)
    Z = Y / n[None, :] - Ya / na[None, :]
    tz, sz, _ = sc.tstat(Z)
    st = trade_stats(stack(pool, masks, c0))
    if want_ci:
        cnt = sc.get_counts(T, 2000, 20, 11)
        tot = cnt @ Y.astype(np.float32)
        lo, hi = np.percentile(tot / n[None, :], [2.5, 97.5], axis=0)
        totz = cnt @ Z.astype(np.float32)
        zlo, zhi = np.percentile(totz, [2.5, 97.5], axis=0)
    rows = []
    for r in range(NR):
        rec = dict(sample=sample, regime=regime, fill=fill, c0_bp=c0 * BP, **rule_cols(r))
        for k, v in st.items():
            rec[k] = v[r]
        rec.update(t=t[r], t_nw5=sc.tstat_nw(Y[:, r], 5), se_bp=sd[r] / n[r] * BP,
                   mde80_bp=(1.645 + 0.842) * sd[r] / n[r] * BP,
                   all_n=na[r], all_net_bp=s1a[r] / na[r] * BP, all_t=ta[r],
                   diff_vs_all_bp=sz[r] * BP, diff_vs_all_t=tz[r])
        if want_ci:
            rec.update(ci_lo_bp=lo[r] * BP, ci_hi_bp=hi[r] * BP, diff_ci_lo_bp=zlo[r] * BP, diff_ci_hi_bp=zhi[r] * BP)
        rows.append(rec)
    return pd.DataFrame(rows), (Y, n)


# ----------------------------------------------------------------------------
# B-3.2 利確の効果
# ----------------------------------------------------------------------------
def tp_effect(pool, regime, sample, c0, fill, B=2000, L=20, seed=11):
    """同じ建玉・同じ N で「利確あり − 利確なし」。
    D = 利確した取引の、利確の後から本来の返済までの値動き（利確側に有利な向きを正）
      = A（利確の約定から当日の引けまで）＋ B（その引けから本来の返済まで）。
    対応差の平均 = P(利確) × E[D | 利確]。
    中立の予測 = 利確で手放した時間ぶんの、利確なし規則の平均的な値動き（符号つき）。
      指値で返した日の日中は半分（約定の時刻が日足では分からないため）と置く。"""
    T = pool.T
    masks, ks, el = masks_for(pool, regime, sample)
    valids = [s.valid for s in pool.sims]
    incs_g = [s.inc for s in pool.sims]
    incs = [sc.net_inc(s, c0) for s in pool.sims]
    Yg, n = sc.daily_from_masks([np.where(v[:, :, None], i, 0) for i, v in zip(incs_g, valids)], masks, T, valids)
    Yn, _ = sc.daily_from_masks(incs, masks, T, valids)
    Dg = Yg - Yg[:, NONE_IDX]
    Dn = Yn - Yn[:, NONE_IDX]
    tg, sg, _ = sc.tstat(Dg)
    tn, sn, _ = sc.tstat(Dn)
    cnt = sc.get_counts(T, B, L, seed)
    glo, ghi = np.percentile((cnt @ Dg.astype(np.float32)) / n[None, :], [2.5, 97.5], axis=0)
    st = stack(pool, masks, c0)
    ts = trade_stats(st)
    # 1 露出日あたり（比の差）を入口日に寄せた列でブートストラップ
    rows_all = st["row"]
    ok = ~np.isnan(st["net"])
    netE = np.zeros((T, NR))
    expE = np.zeros((T, NR))
    np.add.at(netE, rows_all, np.where(ok, st["net"], 0))
    np.add.at(expE, rows_all, np.where(ok, st["expo"], 0))
    bn = cnt @ netE.astype(np.float32)
    be = cnt @ expE.astype(np.float32)
    with np.errstate(invalid="ignore", divide="ignore"):
        perday = netE.sum(0) / expE.sum(0)
        bper = bn / be
        dper = perday - perday[NONE_IDX]
        dlo, dhi = np.nanpercentile(bper - bper[:, NONE_IDX], [2.5, 97.5], axis=0)
    out = []
    for r in range(NR):
        R = RULES[r]
        if R.tpk == "none":
            continue
        rec = dict(sample=sample, regime=regime, fill=fill, c0_bp=c0 * BP, **rule_cols(r), n=int(n[r]),
                   tp_rate=ts["tp_rate"][r], sl_rate=ts["sl_rate"][r], mean_hold=ts["mean_hold"][r],
                   none_gross_bp=ts["gross_bp"][NONE_IDX[r]], gross_bp=ts["gross_bp"][r],
                   diff_gross_bp=sg[r] / n[r] * BP, diff_gross_t=tg[r], diff_gross_lo=glo[r] * BP, diff_gross_hi=ghi[r] * BP,
                   diff_net_bp=sn[r] / n[r] * BP, diff_net_t=tn[r],
                   none_per_expo_bp=perday[NONE_IDX[r]] * BP, per_expo_bp=perday[r] * BP,
                   diff_per_expo_bp=dper[r] * BP, diff_per_expo_lo=dlo[r] * BP, diff_per_expo_hi=dhi[r] * BP,
                   win=ts["win"][r], none_win=ts["win"][NONE_IDX[r]], p5=ts["p5"][r], none_p5=ts["p5"][NONE_IDX[r]],
                   median=ts["median"][r], none_median=ts["median"][NONE_IDX[r]])
        if R.lam == 0:
            rec.update(continuation(pool, masks, r, cnt))
        out.append(rec)
    return pd.DataFrame(out)


def continuation(pool, masks, r, cnt):
    """利確のみの規則 r について、利確後の値動き（A, B）と中立の予測を入口日に寄せて集計。"""
    R = RULES[r]
    N = R.N
    T = pool.T
    sgn = 1.0 if R.side == "short" else -1.0  # 利確側に有利 = 売りなら利確後に上がる、買いなら下がる
    cols = np.zeros((T, 4 + 12))  # S_D, S_A, S_B, n_tp, touch_d×3, gap_d×3, S_id_d×3, S_U_d×3
    ntot = np.zeros(T)
    allD = []
    for tk, sim, m in zip(pool.tks, pool.sims, masks):
        rows = np.flatnonzero(m & sim.valid[:, r])
        e = tk.O[rows]
        off = sim.off[rows, r].astype(int)
        typ = sim.typ[rows, r]
        tp = np.isin(typ, (1, 3))
        px = (1 - sim.gross[rows, r]) * e if R.side == "short" else (1 + sim.gross[rows, r]) * e
        xend = tk.C[rows] if N == 0 else tk.O[np.minimum(rows + N, T - 1)]
        chit = tk.C[np.minimum(rows + off, T - 1)]
        A = sgn * (chit - px) / e
        Bv = sgn * (xend - chit) / e
        D = A + Bv
        np.add.at(cols[:, 0], rows, np.where(tp, D, 0))
        np.add.at(cols[:, 1], rows, np.where(tp, A, 0))
        np.add.at(cols[:, 2], rows, np.where(tp, Bv, 0))
        np.add.at(cols[:, 3], rows, tp.astype(float))
        np.add.at(ntot, rows, 1.0)
        for d in range(max(N, 1)):
            rd = np.minimum(rows + d, T - 1)
            np.add.at(cols[:, 4 + d], rows, ((typ == 1) & (off == d)).astype(float))
            np.add.at(cols[:, 7 + d], rows, ((typ == 3) & (off == d)).astype(float))
            np.add.at(cols[:, 10 + d], rows, sgn * (tk.C[rd] - tk.O[rd]) / e)
            np.add.at(cols[:, 13 + d], rows, sgn * (xend - tk.C[rd]) / e)
        allD.append(D[tp])
    allD = np.concatenate(allD) if allD else np.zeros(0)

    def stat(S, nn):
        # S [.., 16], nn [..]
        mu_id = S[..., 10:13] / nn[..., None]
        mu_U = S[..., 13:16] / nn[..., None]
        pred = (S[..., 4:7] * (0.5 * mu_id + mu_U) + S[..., 7:10] * (mu_id + mu_U)).sum(-1) / nn
        diff = S[..., 0] / nn
        ntp = np.maximum(S[..., 3], 1)
        return diff, pred, diff - pred, S[..., 1] / ntp, S[..., 2] / ntp, S[..., 0] / ntp

    S0 = cols.sum(0)
    n0 = ntot.sum()
    o = stat(S0, np.asarray(n0))
    bS = cnt @ cols.astype(np.float32)
    bn = cnt @ ntot.astype(np.float32)
    b = stat(bS, bn)
    ci = [np.percentile(x, [2.5, 97.5]) for x in b]
    pos = allD > 0
    return dict(
        n_tp=int(S0[3]), cont_pred_bp=float(o[1]) * BP, cont_pred_lo=ci[1][0] * BP, cont_pred_hi=ci[1][1] * BP,
        cont_excess_bp=float(o[2]) * BP, cont_excess_lo=ci[2][0] * BP, cont_excess_hi=ci[2][1] * BP,
        A_given_tp_bp=float(o[3]) * BP, A_lo=ci[3][0] * BP, A_hi=ci[3][1] * BP,
        B_given_tp_bp=float(o[4]) * BP, B_lo=ci[4][0] * BP, B_hi=ci[4][1] * BP,
        D_given_tp_bp=float(o[5]) * BP, D_lo=ci[5][0] * BP, D_hi=ci[5][1] * BP,
        share_helped=float(pos.mean()) if len(allD) else np.nan,
        helped_mean_bp=float(allD[pos].mean() * BP) if pos.any() else np.nan,
        missed_mean_bp=float(allD[~pos].mean() * BP) if (~pos).any() else np.nan,
        D_median_bp=float(np.median(allD) * BP) if len(allD) else np.nan,
    )


# ----------------------------------------------------------------------------
# B-2 (ii) 1 玉の回転
# ----------------------------------------------------------------------------
def rotation(pool, regime, sample, c0, fill):
    T = pool.T
    masks, ks, el = masks_for(pool, regime, sample)
    dates = pd.DatetimeIndex(pool.dates)
    years_span = (dates[-1] - dates[0]).days / 365.25
    if sample.startswith("clean"):
        years_span -= (pd.Timestamp(sc.BLOCK[1]) - pd.Timestamp(sc.BLOCK[0])).days / 365.25
    yr = dates.year.values
    out = []
    costs = [sc.cost_matrix(sim, c0) for sim in pool.sims]
    # 行 p 以降で最初に建てられる局面日の位置（銘柄 × N ごとに 1 度だけ作る）
    nxt = {}
    for i, (sim, m) in enumerate(zip(pool.sims, masks)):
        for N in sc.N_LIST:
            rN = sc.rule_index("short", N)
            rows = np.flatnonzero(m & sim.valid[:, rN])
            nxt[(i, N)] = (rows.tolist(), np.searchsorted(rows, np.arange(T + 8), side="left").tolist())
    for r in range(NR):
        R = RULES[r]
        N = R.N
        ent = np.zeros(T)
        agg = dict(n=0, tp=0, sl=0, hold=0.0, net=0.0, gross=0.0, cost=0.0, wins=0, rolls=0)
        ysum = {}
        for i, (tk, sim, m) in enumerate(zip(pool.tks, pool.sims, masks)):
            rows, pos = nxt[(i, N)]
            cost = costs[i][:, r]
            off = sim.off[:, r]
            typ = sim.typ[:, r]
            g = sim.gross[:, r]
            offl = off.tolist()
            typl = typ.tolist()
            taken = []
            j = 0
            nrows = len(rows)
            while j < nrows:
                t = rows[j]
                taken.append(t)
                if typl[t] == 0 and N >= 1:
                    j = pos[t + N]  # 時間切れの朝がまだ局面日なら同じ寄りで建て直す
                else:
                    j = pos[t + offl[t] + 1]  # 当日返済（日計りの引け、利確・損切り）は翌立会日以降
            tt = np.array(taken, dtype=int)
            net = g[tt] - cost[tt]
            ent[tt] += net
            agg["n"] += len(tt)
            if N >= 1 and len(tt) > 1:
                # 時間切れの朝に同じ寄りで建て直した回数（返して建てる＝往復費用だけ払って同じ玉を持ち続ける）
                agg["rolls"] += int(((typ[tt[:-1]] == 0) & (tt[1:] == tt[:-1] + N)).sum())
            agg["tp"] += int(np.isin(typ[tt], (1, 3)).sum())
            agg["sl"] += int(np.isin(typ[tt], (2, 4)).sum())
            agg["hold"] += float(off[tt].sum())
            agg["net"] += float(net.sum())
            agg["gross"] += float(g[tt].sum())
            agg["cost"] += float(cost[tt].sum())
            agg["wins"] += int((net > 0).sum())
            for y_, v_ in zip(yr[tt], net):
                ysum[y_] = ysum.get(y_, 0.0) + v_
        n = agg["n"]
        t_, s1, sd = sc.tstat(ent)
        ys = np.array(list(ysum.values()))
        out.append(dict(
            sample=sample, regime=regime, fill=fill, c0_bp=c0 * BP, **rule_cols(r),
            n_trades_3tk=n, years=years_span, trades_per_year_per_tk=n / 3 / years_span,
            tp_share=agg["tp"] / n, sl_share=agg["sl"] / n, mean_hold=agg["hold"] / n,
            gross_per_trade_bp=agg["gross"] / n * BP, net_per_trade_bp=agg["net"] / n * BP, win=agg["wins"] / n,
            net_per_year_per_tk_pct=agg["net"] / 3 / years_span * 100,
            cost_per_year_per_tk_pct=agg["cost"] / 3 / years_span * 100,
            gross_per_year_per_tk_pct=agg["gross"] / 3 / years_span * 100,
            t=float(t_), se_per_trade_bp=float(sd) / n * BP,
            years_pos=int((ys > 0).sum()), years_total=len(ys),
            # 別案: 時間切れの朝に建て直す分は売買しない（持ち越す）。損益は同じで往復費用 c0 だけ浮く
            rolls_share=agg["rolls"] / n, real_round_trips_per_year_per_tk=(n - agg["rolls"]) / 3 / years_span,
            cost_per_year_noroll_pct=(agg["cost"] - c0 * agg["rolls"]) / 3 / years_span * 100,
            net_per_year_noroll_pct=(agg["net"] + c0 * agg["rolls"]) / 3 / years_span * 100,
            net_per_round_trip_noroll_bp=(agg["net"] + c0 * agg["rolls"]) / max(n - agg["rolls"], 1) * BP,
            mean_hold_noroll=agg["hold"] / max(n - agg["rolls"], 1),
        ))
    return pd.DataFrame(out)


# ----------------------------------------------------------------------------
# B-3.4 時代・経過日数・暦年
# ----------------------------------------------------------------------------
def era_k(pool, regime, sample, c0, fill, Yk=None):
    T = pool.T
    masks, ks, el = masks_for(pool, regime, sample)
    dates = pool.dates.astype("datetime64[D]")
    valids = [s.valid for s in pool.sims]
    incs = [sc.net_inc(s, c0) for s in pool.sims]
    rows = []

    def emit(kind, label, sub):
        if sum(int(m.sum()) for m in sub) < 5:
            return
        Y, n = sc.daily_from_masks(incs, sub, T, valids)
        t, s1, sd = sc.tstat(Y)
        st = trade_stats(stack(pool, sub, c0))
        for r in range(NR):
            if n[r] < 5:
                continue
            rows.append(dict(sample=sample, regime=regime, fill=fill, c0_bp=c0 * BP, split=kind, level=label, **rule_cols(r),
                             n=int(n[r]), net_bp=s1[r] / n[r] * BP, t=t[r], gross_bp=st["gross_bp"][r],
                             tp_rate=st["tp_rate"][r], sl_rate=st["sl_rate"][r], mean_hold=st["mean_hold"][r],
                             win=st["win"][r], p5=st["p5"][r], median=st["median"][r]))

    for name, a, b in ERAS:
        em = (dates >= np.datetime64(a)) & (dates <= np.datetime64(b))
        emit("era", name, [m & em for m in masks])
    em = dates >= np.datetime64("2019-01-01")
    emit("era", "2019-", [m & em for m in masks])
    for i, kn in enumerate(sc.K_NAMES):
        emit("k", kn, [m & (sc.kbin_of(k) == i) for m, k in zip(masks, ks)])
    emit("k", "k=3-5", [m & (k >= 3) & (k <= 5) for m, k in zip(masks, ks)])
    for i, tk in enumerate(pool.tks):
        emit("ticker", tk.name, [m if j == i else np.zeros(T, bool) for j, m in enumerate(masks)])
    df = pd.DataFrame(rows)
    # 暦年（入口日の年で集計）
    st = stack(pool, masks, c0)
    yr = pd.DatetimeIndex(pool.dates).year.values[st["row"]]
    ok = ~np.isnan(st["net"])
    yrs = np.unique(yr)
    ysum = np.array([np.where(ok[yr == y], st["net"][yr == y], 0).sum(0) for y in yrs])  # [ny, NR]
    ycnt = np.array([ok[yr == y].sum(0) for y in yrs])
    tot = ysum.sum(0)
    yrows = []
    for r in range(NR):
        act = ycnt[:, r] > 0
        yrows.append(dict(sample=sample, regime=regime, fill=fill, c0_bp=c0 * BP, **rule_cols(r),
                          n_years=int(act.sum()), years_pos=int((ysum[act, r] > 0).sum()),
                          sign_agree=float((np.sign(ysum[act, r]) == np.sign(tot[r])).mean())))
    yd = pd.DataFrame(yrows)
    ylong = []
    for mi, r in enumerate(MAIN_RULES):
        for yi, y in enumerate(yrs):
            if ycnt[yi, r] > 0:
                ylong.append(dict(sample=sample, regime=regime, fill=fill, c0_bp=c0 * BP, rule=RULE_NAMES[r], year=int(y),
                                  n=int(ycnt[yi, r]), net_bp=ysum[yi, r] / ycnt[yi, r] * BP))
    return df, yd, pd.DataFrame(ylong)


MAIN_TPS = ["none", "tp1pct", "tp2pct", "tp3pct", "tp1sig"]
MAIN_RULES = [sc.rule_index(s, N, tp) for s in sc.SIDES for N in sc.N_LIST for tp in MAIN_TPS]


# ----------------------------------------------------------------------------
# B-3.5 現在の型
# ----------------------------------------------------------------------------
def current(pool, sample, c0, fill):
    T = pool.T
    out = []
    flags1, ks1 = sc.regime_setup(pool, "D1")
    flags0, ks0 = sc.regime_setup(pool, "D0")
    el = [sc.elig_mask(tk, sample) for tk in pool.tks]
    dd = []
    for tk in pool.tks:
        c = pd.Series(tk.C)
        dd.append((c / c.rolling(60).max() - 1).shift(1).values)
    variants = {
        "D1,k(D1)=3-5": [f & e & (k >= 3) & (k <= 5) for f, e, k in zip(flags1, el, ks1)],
        "D1,k(D0)=3-5": [f & e & (k >= 3) & (k <= 5) for f, e, k in zip(flags1, el, ks0)],
        "D1,k(D1)=3-5,dd60<=-10%": [f & e & (k >= 3) & (k <= 5) & (d <= -0.10) for f, e, k, d in zip(flags1, el, ks1, dd)],
        "D1,k(D1)=2-5": [f & e & (k >= 2) & (k <= 5) for f, e, k in zip(flags1, el, ks1)],
    }
    valids = [s.valid for s in pool.sims]
    incs = [sc.net_inc(s, c0) for s in pool.sims]
    for name, masks in variants.items():
        Y, n = sc.daily_from_masks(incs, masks, T, valids)
        t, s1, sd = sc.tstat(Y)
        st = stack(pool, masks, c0)
        ts = trade_stats(st)
        ndates = len(np.unique(st["row"]))
        neps = 0
        for f, k, m in zip(flags1, ks1, masks):
            eid = sc.episodes(f, 3)[0]
            neps += len(np.unique(eid[m]))
        for r in range(NR):
            rec = dict(sample=sample, fill=fill, c0_bp=c0 * BP, state=name, **rule_cols(r), n_dates=ndates, n_episodes=neps)
            for k_, v in ts.items():
                rec[k_] = v[r]
            rec.update(t=t[r], se_bp=sd[r] / max(n[r], 1) * BP)
            out.append(rec)
    return pd.DataFrame(out)


# ----------------------------------------------------------------------------
# B-3.3 推論: SPA / ウォークフォワード / ホールドアウト
# ----------------------------------------------------------------------------
def cells(pool, regime, sample, c0):
    T = pool.T
    masks, ks, el = masks_for(pool, regime, sample)
    valids = [s.valid for s in pool.sims]
    incs = [sc.net_inc(s, c0) for s in pool.sims]
    Y, n = sc.daily_by_kbin(incs, masks, ks, T, valids)
    # 全日・同じ規則の 1 取引あたり平均（買いの超過用）
    am = all_masks(pool, regime, el)
    Ya, na = sc.daily_from_masks(incs, am, T, valids)
    m_all = Ya.sum(0) / na
    # 入口日ごとの建玉数 [T, 8]
    Ecnt = np.zeros((T, sc.NCOND), np.float32)
    for m, k in zip(masks, ks):
        rows = np.flatnonzero(m)
        np.add.at(Ecnt, (rows, sc.kbin_of(k[rows]).astype(int) + 1), 1.0)
    Ecnt[:, 0] = Ecnt[:, 1:].sum(1)
    return Y, n, m_all, Ecnt, masks, ks, incs, valids


def universe_mask(kind):
    """セル [8, NR] の選択。short / long / both、tponly = 損切りなしに限る。"""
    lam = np.array([R.lam for R in RULES])
    m = np.ones((sc.NCOND, NR), bool)
    if kind.startswith("short"):
        m &= (RULE_SIDE == 0)[None, :]
    elif kind.startswith("long"):
        m &= (RULE_SIDE == 1)[None, :]
    if kind.endswith("tponly"):
        m &= (lam == 0)[None, :]
    return m


def run_spa(Y, n, m_all, Ecnt, tag, mt=90, B=5000, L=20):
    T = Y.shape[0]
    t, s1, sd = sc.tstat(Y)
    tfull = np.where(n >= mt, t, -np.inf)
    rows, tops = [], []
    Yex = Y - Ecnt[:, :, None] * m_all[None, None, :].astype(np.float32)
    tex, s1ex, _ = sc.tstat(Yex)
    for uni, bench in (("short", "zero"), ("long", "zero"), ("both", "zero"), ("long", "all-days"), ("short", "all-days"),
                       ("short_tponly", "zero"), ("long_tponly", "all-days")):
        um = universe_mask(uni) & (n >= mt)
        X = (Y if bench == "zero" else Yex)[:, um]
        tt = (t if bench == "zero" else tex)
        ss = (s1 if bench == "zero" else s1ex)
        res = sc.spa_test(X, np.full(X.shape[1], mt), B=B, L=L, seed=1, min_trades=mt)
        idx = np.argwhere(um)
        tv = tt[um]
        bi = int(np.argmax(tv))
        c, r = idx[bi]
        rows.append(dict(**tag, universe=uni, benchmark=bench, n_cells=int(um.sum()), best_cell=f"{sc.COND_NAMES[c]}|{RULE_NAMES[r]}",
                         best_n=int(n[c, r]), best_mean_bp=ss[c, r] / n[c, r] * BP, best_t=float(tv[bi]),
                         spa_p_consistent=res["p_c"], spa_p_lower=res["p_l"], rc_p_upper=res["p_u"],
                         null_max_c_median=float(np.median(res["null_max_c"])), null_max_c_95=float(np.percentile(res["null_max_c"], 95)),
                         share_t_gt_1645=float((tv > 1.645).mean()), share_t_lt_m1645=float((tv < -1.645).mean())))
        order = np.argsort(-tv)[:10]
        for rank, oi in enumerate(order):
            c, r = idx[oi]
            tops.append(dict(**tag, universe=uni, benchmark=bench, rank=rank + 1, cond=sc.COND_NAMES[c], **rule_cols(r),
                             n=int(n[c, r]), mean_bp=ss[c, r] / n[c, r] * BP, t=float(tv[oi]),
                             p_unadj=float(res["p_unadj"][oi]), p_adj_rc=float(res["p_adj"][oi]), p_adj_spa_c=float(res["p_adj_c"][oi])))
    return rows, tops


def _year_starts(dates):
    y = pd.DatetimeIndex(dates).year.values
    idx = np.flatnonzero(np.r_[True, y[1:] != y[:-1]])
    return idx, y[idx]


def single_series(incs, masks, ks, c, r, lo, hi, T, valids):
    """セル (c, r) を行 [lo, hi) に建てた取引だけの日次損益列と取引数。"""
    y = np.zeros(T)
    n = 0
    for inc, m, k, va in zip(incs, masks, ks, valids):
        mm = m.copy()
        mm[:lo] = False
        mm[hi:] = False
        if c > 0:
            mm &= sc.kbin_of(k) == c - 1
        rows = np.flatnonzero(mm)
        for d in range(3):
            ok = rows + d < T
            np.add.at(y, rows[ok] + d, inc[rows[ok], r, d])
        n += int(va[rows, r].sum())
    return y, n


def walk_forward(pool, Y, n, Ecnt, masks, ks, incs, valids, tag, mt=90, min_years=5):
    T = pool.T
    c1 = np.concatenate([np.zeros((1,) + Y.shape[1:]), np.cumsum(Y, axis=0, dtype=np.float64)], 0)
    c2 = np.concatenate([np.zeros((1,) + Y.shape[1:]), np.cumsum(np.square(Y, dtype=np.float64), axis=0)], 0)
    cE = np.concatenate([np.zeros((1, sc.NCOND)), np.cumsum(Ecnt, axis=0, dtype=np.float64)], 0)
    ys, yv = _year_starts(pool.dates)
    first = min(int(np.flatnonzero(m)[0]) for m in masks)
    y0 = pd.DatetimeIndex(pool.dates).year[first]
    dec = [(int(d), int(y)) for d, y in zip(ys, yv) if y >= y0 + min_years]
    out, picks = [], []
    rr = np.arange(NR)
    for uni in ("short", "long", "both", "short_tponly", "long_tponly"):
        um = universe_mask(uni)
        strat = np.zeros(T)
        nstr = 0
        chosen = []
        for i, (D, y) in enumerate(dec):
            Dn = dec[i + 1][0] if i + 1 < len(dec) else T
            re = np.maximum(D - RULE_N, 1)
            S1 = c1[re, :, rr].T  # [8, NR]
            S2 = c2[re, :, rr].T
            nn = cE[re, :].T
            var = np.maximum(S2 - S1 * S1 / re[None, :], 1e-30)
            stat = np.where((nn >= mt) & um, S1 / np.sqrt(var), -np.inf)
            ci = int(np.argmax(stat))
            c, r = divmod(ci, NR)
            if not np.isfinite(stat[c, r]):
                # 取引数が足りるセルがまだ無い年は建てない
                chosen.append(-1)
                picks.append(dict(**tag, universe=uni, year=y, cond="(none)", rule="(none)", is_t=np.nan, n_trades=0, oos_mean_bp=0.0))
                continue
            yser, nper = single_series(incs, masks, ks, c, r, D, Dn, T, valids)
            strat += yser
            nstr += nper
            chosen.append(ci)
            picks.append(dict(**tag, universe=uni, year=y, cond=sc.COND_NAMES[c], rule=RULE_NAMES[r], is_t=float(stat[c, r]),
                              n_trades=nper, oos_mean_bp=yser.sum() / max(nper, 1) * BP))
        D0 = dec[0][0]
        s = strat[D0:]
        t_s, _, sd_s = sc.tstat(s)
        lo, hi = sc.sb_ci(s, max(nstr, 1), 2000, 20, 11)
        rec = dict(**tag, universe=uni, oos_start=str(pd.Timestamp(pool.dates[D0]).date()), n_periods=len(dec),
                   n_trades=nstr, mean_bp=s.sum() / max(nstr, 1) * BP, t=float(t_s), ci_lo_bp=lo * BP, ci_hi_bp=hi * BP,
                   n_switch=int(sum(a != b for a, b in zip(chosen[:-1], chosen[1:]))), n_distinct=len(set(chosen)))
        for side in ("short", "long"):
            if uni.startswith(side) or uni == "both":
                rb = sc.rule_index(side, 1)
                yb, nb = single_series(incs, masks, ks, 0, rb, D0, T, T, valids)
                tb, _, _ = sc.tstat(yb[D0:])
                rec[f"base_{side}_N1_none_n"] = nb
                rec[f"base_{side}_N1_none_bp"] = yb.sum() / max(nb, 1) * BP
                rec[f"base_{side}_N1_none_t"] = float(tb)
        out.append(rec)
    return out, picks


def holdout(pool, Y, n, Ecnt, masks, ks, incs, valids, m_all, tag, mt=90, split="2019-01-01"):
    T = pool.T
    D = int(np.searchsorted(pool.dates, np.datetime64(split)))
    rr = np.arange(NR)
    re = np.maximum(D - RULE_N, 1)
    c1 = np.cumsum(Y, axis=0, dtype=np.float64)
    c2 = np.cumsum(np.square(Y, dtype=np.float64), axis=0)
    cE = np.cumsum(Ecnt, axis=0, dtype=np.float64)
    S1 = c1[re - 1, :, rr].T
    S2 = c2[re - 1, :, rr].T
    nd = cE[re - 1, :].T
    td = np.where(nd >= mt, S1 / np.sqrt(np.maximum(S2 - S1 * S1 / re[None, :], 1e-30)), -np.inf)
    md = S1 / np.maximum(nd, 1)
    mv_masks = []
    for m in masks:
        v = m.copy()
        v[:D] = False
        mv_masks.append(v)
    Yv, nv = sc.daily_by_kbin(incs, mv_masks, ks, T, valids)
    Yv = Yv[D:]
    tv, V1, _ = sc.tstat(Yv)
    tv = np.where(nv >= 30, tv, np.nan)
    mv = V1 / np.maximum(nv, 1)
    rows, tops = [], []
    for uni in ("short", "long", "both", "short_tponly", "long_tponly"):
        um = universe_mask(uni)
        both = np.isfinite(td) & np.isfinite(tv) & um
        rho = spearmanr(td[both], tv[both]).statistic
        # ALL セルからの上乗せ（同じ規則）
        exd = (md - md[0:1])[1:]
        exv = (mv - mv[0:1])[1:]
        b2 = both[1:]
        rho_ex = spearmanr(exd[b2], exv[b2]).statistic if b2.sum() > 5 else np.nan
        tdm = np.where(both, td, -np.inf)
        order = np.argsort(-tdm.reshape(-1))[:10]
        top = td >= np.percentile(td[both], 90)
        rec = dict(**tag, universe=uni, split=split, n_cells=int(both.sum()), spearman_t=float(rho), spearman_excess_over_ALL=float(rho_ex),
                   valid_share_pos=float((tv[both] > 0).mean()), top_decile_valid_share_pos=float((tv[both & top] > 0).mean()),
                   top_decile_valid_mean_t=float(np.nanmean(tv[both & top])), valid_mean_t=float(np.nanmean(tv[both])))
        for rank, ci in enumerate(order):
            c, r = divmod(int(ci), NR)
            tops.append(dict(**tag, universe=uni, rank=rank + 1, cond=sc.COND_NAMES[c], **rule_cols(r),
                             design_n=int(nd[c, r]), design_bp=md[c, r] * BP, design_t=float(td[c, r]),
                             valid_n=int(nv[c, r]), valid_bp=mv[c, r] * BP, valid_t=float(tv[c, r])))
            if rank == 0:
                rec.update(best_design=f"{sc.COND_NAMES[c]}|{RULE_NAMES[r]}", best_design_t=float(td[c, r]),
                           best_valid_n=int(nv[c, r]), best_valid_bp=mv[c, r] * BP, best_valid_t=float(tv[c, r]))
        rows.append(rec)
    return rows, tops


# ----------------------------------------------------------------------------
def main():
    t0 = time.time()
    pools = {"normal": sc.build_pool(False), "strict": sc.build_pool(True)}
    print("pools built", time.time() - t0, "w_id", pools["normal"].w_id, flush=True)
    R, TE, RO, EK, EY, EYL, CU = [], [], [], [], [], [], []
    SP, TOP, WF, PK, HO, HT = [], [], [], [], [], []
    for sample in sc.SAMPLES + ["clean_nw"]:
        for regime in ("D0", "D1"):
            for fill in ("normal", "strict"):
                pool = pools[fill]
                for c0 in (0.001, 0.0, 0.003):
                    main_cfg = fill == "normal" and c0 == 0.001
                    if sample == "clean_nw" and not main_cfg:
                        continue
                    df, _ = rules_table(pool, regime, sample, c0, fill, want_ci=True)
                    R.append(df)
                    if c0 == 0.001:
                        TE.append(tp_effect(pool, regime, sample, c0, fill))
                        RO.append(rotation(pool, regime, sample, c0, fill))
                    elif fill == "normal":
                        RO.append(rotation(pool, regime, sample, c0, fill))
                    if main_cfg and sample != "clean_nw":
                        a, b, c = era_k(pool, regime, sample, c0, fill)
                        EK.append(a)
                        EY.append(b)
                        EYL.append(c)
                    if c0 == 0.001 and sample != "clean_nw" and fill == "normal":
                        tag = dict(sample=sample, regime=regime, fill=fill, c0_bp=c0 * BP)
                        Y, n, m_all, Ecnt, masks, ks, incs, valids = cells(pool, regime, sample, c0)
                        np.savez_compressed(os.path.join(OUT, f"cells_obs_{sample}_{regime}.npz"), t=sc.tstat(Y)[0], s1=sc.tstat(Y)[1], n=n, m_all=m_all)
                        a, b = run_spa(Y, n, m_all, Ecnt, tag)
                        SP += a
                        TOP += b
                        a, b = walk_forward(pool, Y, n, Ecnt, masks, ks, incs, valids, tag)
                        WF += a
                        PK += b
                        a, b = holdout(pool, Y, n, Ecnt, masks, ks, incs, valids, m_all, tag)
                        HO += a
                        HT += b
                    print(sample, regime, fill, c0, "done", round(time.time() - t0), flush=True)
        if sample != "clean_nw":
            for fill in ("normal", "strict"):
                CU.append(current(pools[fill], sample, 0.001, fill))

    def save(lst, name):
        df = pd.concat(lst, ignore_index=True) if lst and isinstance(lst[0], pd.DataFrame) else pd.DataFrame(lst)
        df.to_csv(os.path.join(OUT, name), index=False, float_format="%.6g")
        print(name, len(df), flush=True)

    save(R, "rules_table.csv")
    save(TE, "tp_effect.csv")
    save(RO, "rotation.csv")
    save(EK, "era_k.csv")
    save(EY, "year_sign.csv")
    save(EYL, "year_main_rules.csv")
    save(CU, "current.csv")
    save(SP, "spa.csv")
    save(TOP, "top10.csv")
    save(WF, "walkforward.csv")
    save(PK, "wf_picks.csv")
    save(HO, "holdout.csv")
    save(HT, "holdout_top10.csv")
    print("all done", time.time() - t0)


if __name__ == "__main__":
    main()
