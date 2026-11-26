"""I1 / I2(c) / I3 / I5 の本体（Panel を受け取る純粋な関数群）。I4 の合成データにも同じ関数を流す。"""
from __future__ import annotations

import numpy as np
import pandas as pd
from scipy.stats import spearmanr

import core
from core import J_LIST, NC, NJ


def _year_starts(dates):
    y = pd.DatetimeIndex(dates).year.values
    idx = np.flatnonzero(np.r_[True, y[1:] != y[:-1]])
    return idx, y[idx]


def series_t(x):
    """日次損益列の t = Σ / sqrt(Σ(x−x̄)²)。"""
    x = np.asarray(x, float)
    T = len(x)
    s = x.sum()
    v = (x * x).sum() - s * s / T
    return float(s / np.sqrt(v)) if v > 0 else np.nan


def series_t_nw(x, lags):
    """Newey–West (Bartlett) の t。"""
    x = np.asarray(x, float)
    T = len(x)
    xc = x - x.mean()
    v = (xc * xc).sum()
    for l in range(1, int(lags) + 1):
        v += 2 * (1 - l / (lags + 1)) * (xc[l:] * xc[:-l]).sum()
    return float(x.sum() / np.sqrt(v)) if v > 0 else np.nan


def sb_ci(x, n_div, B=2000, L=20, seed=11, q=(2.5, 97.5)):
    """日次列 x の合計 / n_div の定常ブートストラップ区間。"""
    x = np.asarray(x, np.float32)
    cnt = core.get_counts(len(x), B, L, seed)
    tot = cnt @ x
    lo, hi = np.percentile(tot / n_div, q)
    return float(lo), float(hi), float((tot <= 0).mean())


# ----------------------------------------------------------------------------
# I1
# ----------------------------------------------------------------------------
def i1_table(panel, regime, kind="log", c0=0.001, B=2000, L=20, seed=11):
    """h・建て方ごとに、局面内の売り vs 全日の売り、および局面内の純リターン。"""
    T = panel.T
    w0 = 70 if regime in ("D0", "D3", "D4") else 220
    flags = [tk.flags[regime] for tk in panel.tks]
    E_reg = [f[:, None].copy() for f in flags]
    allm = np.zeros(T, bool)
    allm[w0:] = True
    E_all = [allm[:, None].copy() for _ in panel.tks]
    csts0 = core.make_csts(panel, kind, 0.0)
    for c in csts0:
        c[:] = 0.0  # 粗いリターン（費用も貸株料も引かない）
    Pg_reg, n_reg = core.pooled_pnl(panel, E_reg, kind, 0.0, csts0)
    Pg_all, n_all = core.pooled_pnl(panel, E_all, kind, 0.0, csts0)
    Pn_reg, _ = core.pooled_pnl(panel, E_reg, kind, c0)
    ndates = np.zeros(T, bool)
    for f in flags:
        ndates |= f
    n_ep = sum(core.episodes(f, 3)[2] for f in flags)
    rows = []
    for j, (m, h) in enumerate(J_LIST):
        nr, na = int(n_reg[0, j]), int(n_all[0, j])
        if nr < 5:
            continue
        g_reg = Pg_reg[j, :, 0].astype(float)
        g_all = Pg_all[j, :, 0].astype(float)
        z = g_reg / nr - g_all / na
        net = Pn_reg[j, :, 0].astype(float)
        lo_d, hi_d, _ = sb_ci(z, 1.0, B, max(L, 2 * h), seed)
        lo_n, hi_n, p_le0 = sb_ci(net, nr, B, max(L, 2 * h), seed)
        rows.append(dict(
            regime=regime, kind=kind, c0_bp=c0 * 1e4, mode=m, h=h,
            n_trades=nr, n_entry_dates=int(ndates.sum()), n_episodes=n_ep,
            gross_regime_bp=g_reg.sum() / nr * 1e4, gross_all_bp=g_all.sum() / na * 1e4,
            diff_bp=z.sum() * 1e4, diff_t=series_t(z), diff_t_nw=series_t_nw(z, max(5, h)),
            diff_ci_lo_bp=lo_d * 1e4, diff_ci_hi_bp=hi_d * 1e4,
            net_regime_bp=net.sum() / nr * 1e4, net_t=series_t(net), net_t_nw=series_t_nw(net, max(5, h)),
            net_ci_lo_bp=lo_n * 1e4, net_ci_hi_bp=hi_n * 1e4, boot_p_net_gt0=1 - p_le0,
            net_per_day_bp=net.sum() / nr / max(h, 0.5) * 1e4,
        ))
    return pd.DataFrame(rows)


# ----------------------------------------------------------------------------
# I2 (c) SPA と上位セル表
# ----------------------------------------------------------------------------
def grid_observed(panel, regime, kind="log", c0=0.001):
    E = [core.entries_for(tk, regime) for tk in panel.tks]
    P, n = core.pooled_pnl(panel, E, kind, c0)
    mt = core.min_trades_for(panel)
    t, S1 = core.tstats(P, n, mt)
    return E, P, n, t, S1


def i2c_spa(P, n, mt, B=5000, L=20, seed=1):
    P2 = core.to_2d(P)
    res = core.spa_test(P2, n.reshape(-1), B=B, L=L, seed=seed, min_trades=mt)
    return res


def top_cells_table(t, S1, n, spa, k=10):
    flat_t = t.reshape(-1)
    order = np.argsort(-flat_t)[:k]
    ok = spa["ok"]
    pos_in_ok = np.cumsum(ok) - 1
    rows = []
    for r, ci in enumerate(order):
        c, j = divmod(ci, NJ)
        m, h = J_LIST[j]
        io = pos_in_ok[ci]
        rows.append(dict(
            rank=r + 1, cond=core.COND_NAMES[c], family=core.COND_FAMILY[c], mode=m, h=h,
            n_trades=int(n[c, j]), mean_net_bp=S1[c, j] / n[c, j] * 1e4,
            mean_net_per_day_bp=S1[c, j] / n[c, j] / max(h, 0.5) * 1e4,
            t=flat_t[ci], t_spa=spa["t_spa"][io],
            p_unadj_c=spa["p_unadj"][io], p_adj_c=spa["p_adj"][io], p_adj_c_consistent=spa["p_adj_c"][io],
        ))
    return pd.DataFrame(rows)


# ----------------------------------------------------------------------------
# I3 ウォークフォワード
# ----------------------------------------------------------------------------
def _trade_series(panel, E_list_1d, j, kind, c0):
    """1 次元の建玉指示（銘柄ごと bool [T]）から日次損益列 [T] と取引数。"""
    E2 = [e[:, None] for e in E_list_1d]
    T = panel.T
    out = np.zeros(T, np.float32)
    csts = core.make_csts(panel, kind, c0)
    m, h = J_LIST[j]
    for tk, E, cst in zip(panel.tks, E2, csts):
        if kind == "simple" and h == 0:
            out += core._cell_pnl_j(tk, E.astype(np.float32), None, j, kind, cst)[:, 0]
        else:
            Ef, cs0 = core._prep_E(tk, E, kind, m)
            out += core._cell_pnl_j(tk, Ef, cs0, j, kind, cst)[:, 0]
    n = sum(int(e[: max(T - h, 0)].sum()) for e in E_list_1d)
    return out.astype(float), n


def prep_cums(P, E):
    """ウォークフォワードとホールドアウトで共有する累積和。"""
    c1 = np.concatenate([np.zeros((NJ, 1, NC)), np.cumsum(P, axis=1, dtype=np.float64)], axis=1)
    c2 = np.concatenate([np.zeros((NJ, 1, NC)), np.cumsum(np.square(P, dtype=np.float64), axis=1)], axis=1)
    cE = np.concatenate([np.zeros((1, NC)), np.cumsum(sum(e.astype(np.int64) for e in E), axis=0)], axis=0)
    return c1, c2, cE


def walk_forward(panel, E, P, kind="log", c0=0.001, min_years=5, criterion="t", gate=False,
                 restrict=None, B=2000, seed=11, want_ci=True, cums=None):
    """毎年の最初の立会日 D に、D より前に決済済みの取引だけで最良セルを選び、その年の建玉に適用する。
    選択統計量: 日次損益の行 [0, D−h) の t（その範囲に現れる取引はすべて D−1 までに返済済み）。
    restrict: 選べるセルの bool [NC, NJ]（None なら全セル）。"""
    T = panel.T
    mt = core.min_trades_for(panel)
    ys, yv = _year_starts(panel.dates)
    first_flag = min(int(np.flatnonzero(e[:, 0])[0]) if e[:, 0].any() else T for e in E)
    y0 = pd.DatetimeIndex(panel.dates).year[min(first_flag, T - 1)]
    dec = [(int(d), int(y)) for d, y in zip(ys, yv) if y >= y0 + min_years]
    if not dec:
        return None
    c1, c2, cE = cums if cums is not None else prep_cums(P, E)
    hs = np.array([h for _, h in J_LIST])
    strat = np.zeros(T)
    picks = []
    n_str = 0
    for i, (D, y) in enumerate(dec):
        Dn = dec[i + 1][0] if i + 1 < len(dec) else T
        rows_end = np.maximum(D - hs, 0)  # [NJ]
        jj = np.arange(NJ)
        S1 = c1[jj, rows_end, :].T  # [NC, NJ]
        S2 = c2[jj, rows_end, :].T
        Tn = np.maximum(rows_end, 1)[None, :]
        nn = cE[rows_end, :].T
        var = np.maximum(S2 - S1 * S1 / Tn, 1e-30)
        if criterion == "t":
            stat = S1 / np.sqrt(var)
        else:
            stat = S1 / np.maximum(nn, 1)
        okm = nn >= mt
        if restrict is not None:
            okm = okm & restrict
        stat = np.where(okm, stat, -np.inf)
        ci = int(np.argmax(stat))
        c, j = divmod(ci, NJ)
        best = stat[c, j]
        traded = np.isfinite(best) and not (gate and best <= 0)
        nper = 0
        if traded:
            Es = []
            for e in E:
                v = np.zeros(T, bool)
                v[D:Dn] = e[D:Dn, c]
                Es.append(v)
            ser, nper = _trade_series(panel, Es, j, kind, c0)
            strat += ser
            n_str += nper
        picks.append(dict(year=y, cond=core.COND_NAMES[c], mode=J_LIST[j][0], h=J_LIST[j][1],
                          is_stat=float(best), traded=bool(traded), n_trades=nper, cell=ci))
    D0 = dec[0][0]
    jb = core.J_index("open", 5)
    Eb = []
    for e in E:
        v = np.zeros(T, bool)
        v[D0:] = e[D0:, 0]
        Eb.append(v)
    base, n_base = _trade_series(panel, Eb, jb, kind, c0)
    s, b = strat[D0:], base[D0:]
    d = s - b
    out = dict(
        oos_start=str(pd.Timestamp(panel.dates[D0]).date()), oos_end=str(pd.Timestamp(panel.dates[-1]).date()),
        oos_days=int(T - D0), n_periods=len(dec),
        strat_n=int(n_str), strat_total=float(s.sum()), strat_mean_bp=float(s.sum() / max(n_str, 1) * 1e4), strat_t=series_t(s),
        base_n=int(n_base), base_total=float(b.sum()), base_mean_bp=float(b.sum() / max(n_base, 1) * 1e4), base_t=series_t(b),
        diff_total=float(d.sum()), diff_t=series_t(d),
        diff_mean_bp=float((s.sum() / max(n_str, 1) - b.sum() / max(n_base, 1)) * 1e4),
    )
    if want_ci:
        lo, hi, _ = sb_ci(s, max(n_str, 1), B, 20, seed)
        out["strat_mean_ci_bp"] = (lo * 1e4, hi * 1e4)
        lo, hi, _ = sb_ci(b, max(n_base, 1), B, 20, seed)
        out["base_mean_ci_bp"] = (lo * 1e4, hi * 1e4)
        lo, hi, _ = sb_ci(d, 1.0, B, 20, seed)
        out["diff_total_ci"] = (lo, hi)
    cells = [p["cell"] for p in picks]
    out["n_switch"] = int(sum(1 for a, b_ in zip(cells[:-1], cells[1:]) if a != b_))
    out["n_distinct_cells"] = int(len(set(cells)))
    out["n_distinct_h"] = int(len({(p["mode"], p["h"]) for p in picks}))
    out["n_distinct_cond"] = int(len({p["cond"] for p in picks}))
    out["picks"] = picks
    return out


# ----------------------------------------------------------------------------
# I5 時代ホールドアウト
# ----------------------------------------------------------------------------
def holdout(panel, E, P, kind="log", c0=0.001, split="2019-01-01", topk=10, cums=None):
    T = panel.T
    mt = core.min_trades_for(panel)
    D = int(np.searchsorted(panel.dates, np.datetime64(split)))
    hs = np.array([h for _, h in J_LIST])
    c1, c2, cE = cums if cums is not None else prep_cums(P, E)
    rows_end = np.maximum(D - hs, 1)
    jj = np.arange(NJ)
    S1 = c1[jj, rows_end, :].T
    S2 = c2[jj, rows_end, :].T
    nd = cE[rows_end, :].T
    td = np.where(nd >= mt, S1 / np.sqrt(np.maximum(S2 - S1 * S1 / rows_end[None, :], 1e-30)), -np.inf)
    md = S1 / np.maximum(nd, 1)
    # 検証: D 以降に建てた取引だけ
    Ev = []
    for e in E:
        v = e.copy()
        v[:D] = False
        Ev.append(v)
    Pv, nv = core.pooled_pnl(panel, Ev, kind, c0)
    Pv = Pv[:, D:, :]
    Tv = T - D
    V1 = Pv.sum(1, dtype=np.float64).T
    V2 = np.einsum("jtc,jtc->cj", Pv, Pv, dtype=np.float64)
    mtv = max(mt // 3, 10)
    tv = np.where(nv >= mtv, V1 / np.sqrt(np.maximum(V2 - V1 * V1 / Tv, 1e-30)), np.nan)
    mv = V1 / np.maximum(nv, 1)
    order = np.argsort(-td.reshape(-1))[:topk]
    rows = []
    for r, ci in enumerate(order):
        c, j = divmod(ci, NJ)
        rows.append(dict(rank=r + 1, cond=core.COND_NAMES[c], mode=J_LIST[j][0], h=J_LIST[j][1],
                         design_n=int(nd[c, j]), design_mean_bp=md[c, j] * 1e4, design_t=td[c, j],
                         valid_n=int(nv[c, j]), valid_mean_bp=mv[c, j] * 1e4, valid_t=tv[c, j]))
    both = np.isfinite(td) & np.isfinite(tv)
    rho = spearmanr(td[both], tv[both]).statistic if both.sum() > 5 else np.nan
    # 条件を「ALL からの上乗せ」で見た順位相関（同じ J の ALL セルとの差）
    exd = (md - md[0:1, :])[1:]
    exv = (mv - mv[0:1, :])[1:]
    b2 = both[1:]
    rho_ex = spearmanr(exd[b2], exv[b2]).statistic if b2.sum() > 5 else np.nan
    top = td >= np.nanpercentile(td[both], 90) if both.any() else both
    summ = dict(
        split=split, design_end_row=int(D), valid_days=int(Tv), n_cells_both=int(both.sum()),
        spearman_t=float(rho), spearman_excess_mean=float(rho_ex),
        valid_all_cells_share_pos=float((tv[both] > 0).mean()) if both.any() else np.nan,
        top_decile_valid_share_pos=float((tv[both & top] > 0).mean()) if (both & top).any() else np.nan,
        top_decile_valid_mean_t=float(np.nanmean(tv[both & top])) if (both & top).any() else np.nan,
        valid_mean_t_all_cells=float(np.nanmean(tv[both])) if both.any() else np.nan,
        best_design_cell=rows[0] if rows else None,
        valid_ALL_open_h5_bp=float(mv[0, core.J_index("open", 5)] * 1e4), valid_ALL_open_h5_t=float(tv[0, core.J_index("open", 5)]),
        design_ALL_open_h5_bp=float(md[0, core.J_index("open", 5)] * 1e4), design_ALL_open_h5_t=float(td[0, core.J_index("open", 5)]),
    )
    return pd.DataFrame(rows), summ
