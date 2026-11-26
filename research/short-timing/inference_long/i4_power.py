"""I4 検出力（買い側）: ブロック再標本化した合成データに既知のエッジを植え、I1〜I3・I5 の手続きの検出率を測る。

売り側からの変更: エッジは局面日の日中リターンを +δ 引き上げる（買いに有利）。損益は simple（実損益）が主。
SPA は基準ゼロに加えて「全日・同じ J の買いの平均 m_J を引いた超過」でも回す。
ウォークフォワードは「全日・同じ J の買い」との 1 取引あたり平均の差も記録。

使い方: python i4_power.py <scenario> <n_sims> [seed]
  scenario: null | all5 | all10 | all20 | all40 | k2to5_30 | k2to5_60
    allX     … D0 局面日（そのとき実時間で立っているフラグ）の日中リターンを毎日 X bp 引き上げる
    k2to5_X  … 経過日数 k=2〜5 の局面日だけ X bp 引き上げる（特定の経過日数区分だけに効くエッジ）

合成データの作り方
  実データ（銀行3社の共通期間）の「日」を定常ブートストラップ（平均ブロック長 10 日）で引き直す。
  同じ日の 3 銘柄の夜間・日中リターンと、その日に対応する前夜の米国リターン (^GSPC, KRE) を一緒に動かす
  → 横断相関・ボラティリティの塊（ブロック内）・無条件ドリフト（株式プレミアム）・夜間/日中の非対称は保存。
  ブロックより長い依存（＝局面フラグと先行リターンの関係の大半）は壊れる。
  エッジは価格を 1 日ずつ積み上げながら植える（フラグは植えた後の価格から決まるので逐次計算）。

出力: out/inference/power/<scenario>.csv（1 行 = 1 合成データ。途中経過は逐次追記）
"""
import os
import sys
import time
import warnings

import numpy as np
import pandas as pd

import analysis as an
import core

warnings.filterwarnings("ignore")

SCEN = {
    "null": (0.0, None),
    "all5": (5.0, None),
    "all10": (10.0, None),
    "all20": (20.0, None),
    "all40": (40.0, None),
    "k2to5_30": (30.0, (2, 5)),
    "k2to5_60": (60.0, (2, 5)),
}
L_GEN = 10
B_SPA = 500
N_SHIFT = 100
N_SHIFT_K = 60


def gen_paths(base, S, delta_bp, kband, rng):
    N, T = len(base.tks), base.T
    on = np.zeros((N, T))
    idr = np.zeros((N, T))
    for i, tk in enumerate(base.tks):
        lo, lc = np.log(tk.O), np.log(tk.C)
        on[i, 1:] = lo[1:] - lc[:-1]
        idr[i] = lc - lo
    idx = np.empty((S, T), np.int64)
    idx[:, 0] = 0
    idx[:, 1:] = core.sb_indices(T - 1, S, L_GEN, rng) + 1
    ON = on[:, idx].transpose(1, 0, 2).copy()  # [S, N, T]
    ID = idr[:, idx].transpose(1, 0, 2).copy()
    ON[:, :, 0] = 0.0
    usg = base.us_g[idx]
    usk = base.us_k[idx]
    delta = delta_bp * 1e-4
    lc0 = np.log(np.array([tk.O[0] for tk in base.tks]))[None, :]
    C = np.empty((S, N, T))
    O = np.empty((S, N, T))
    csum = np.zeros((S, N, T + 1))
    flag = np.zeros((S, N, T), bool)
    last_on = np.full((S, N), -10**9)
    start = np.zeros((S, N), np.int64)
    prev = np.broadcast_to(lc0, (S, N)).copy()
    for t in range(T):
        if t >= 70:
            c1 = C[:, :, t - 1]
            s20 = (csum[:, :, t] - csum[:, :, t - 20]) / 20
            s50 = (csum[:, :, t] - csum[:, :, t - 50]) / 50
            s20b = (csum[:, :, t - 10] - csum[:, :, t - 30]) / 20
            s50b = (csum[:, :, t - 20] - csum[:, :, t - 70]) / 50
            f = (c1 < s20) & (c1 < s50) & (s20 < s20b) & (s50 < s50b)
        else:
            f = np.zeros((S, N), bool)
        newep = f & ((t - last_on - 1) > 3)
        start = np.where(newep, t, start)
        k = t - start + 1
        last_on = np.where(f, t, last_on)
        edge = f if kband is None else (f & (k >= kband[0]) & (k <= kband[1]))
        lo_t = prev + ON[:, :, t]
        lc_t = lo_t + ID[:, :, t] + delta * edge  # 買い側: 局面日の日中を +δ
        O[:, :, t] = np.exp(lo_t)
        C[:, :, t] = np.exp(lc_t)
        csum[:, :, t + 1] = csum[:, :, t] + C[:, :, t]
        flag[:, :, t] = f
        prev = lc_t
    return O, C, usg, usk, flag


def stacked_max_p(panel, E_obs, E_stack, R, csts, mt, js=None, kind="log", c0=0.001):
    """E_stack: 銘柄ごと bool [T, R*nc]（R 通りのずらしを列方向に並べたもの）。最大 t の帰無分布から p を返す。"""
    t_obs, _, _ = core.cell_stats(panel, E_obs, kind, c0, csts, mt, js)
    obs = float(np.max(t_obs))
    t, _, _ = core.cell_stats(panel, E_stack, kind, c0, csts, mt, js)
    nullmax = t.reshape(R, -1).max(1)
    return obs, float((1 + (nullmax >= obs).sum()) / (1 + R))


def eval_sim(base, O, C, usg, usk, rng, kind="simple", c0=0.001):
    names, dates = base.names, base.dates
    tks = [core.build_tk(nm, dates, O[i], C[i], usg, usk, None) for i, nm in enumerate(names)]
    panel = core.Panel(names, dates, tks)
    T = panel.T
    mt = core.min_trades_for(panel)
    E, P, n, t, S1 = an.grid_observed(panel, "D0", kind, c0)
    csts = core.make_csts(panel, kind, c0)
    out = {}
    flags = [tk.flags["D0"] for tk in tks]
    out["regime_share"] = float(np.mean([f.mean() for f in flags]))
    for h in (1, 5, 20):
        j = core.J_index("open", h)
        out[f"t_all_o{h}"] = float(t[0, j])
        out[f"net_all_o{h}_bp"] = float(S1[0, j] / max(n[0, j], 1) * 1e4)
    # 局面内 vs 全日（粗、h=5 始値）
    j5 = core.J_index("open", 5)
    z0 = [np.zeros_like(c) for c in csts]
    allm = np.zeros(T, bool)
    allm[70:] = True
    Pr, nr = core.pooled_pnl(panel, [f[:, None] for f in flags], kind, 0.0, z0, js=[j5])
    Pa, na = core.pooled_pnl(panel, [allm[:, None] for _ in tks], kind, 0.0, z0, js=[j5])
    z = Pr[j5, :, 0].astype(float) / max(nr[0, j5], 1) - Pa[j5, :, 0].astype(float) / max(na[0, j5], 1)
    out["diff_o5_bp"] = float(z.sum() * 1e4)
    out["t_diff_o5"] = an.series_t(z)
    # I2 (c) SPA（基準ゼロ）
    spa = an.i2c_spa(P, n, mt, B=B_SPA, L=20, seed=77)
    # I2 (c) SPA（超過: 全日・同じ J の平均 m_J を各取引から引く）
    mJ = an.all_days_mJ(panel, "D0", kind, c0)
    csts_ex = an.excess_csts(panel, kind, c0, mJ)
    P_ex, _ = core.pooled_pnl(panel, E, kind, c0, csts_ex)
    t_ex, S_ex = core.tstats(P_ex, n, mt)
    spa_ex = an.i2c_spa(P_ex, n, mt, B=B_SPA, L=20, seed=77)
    cx, jx = divmod(int(np.argmax(t_ex)), core.NJ)
    out.update(spa_ex_T=spa_ex["T_obs"], spa_ex_p_c=spa_ex["p_c"], spa_ex_p_u=spa_ex["p_u"],
               ex_best_cond=core.COND_NAMES[cx], ex_best_mode=core.J_LIST[jx][0], ex_best_h=core.J_LIST[jx][1],
               ex_best_t=float(t_ex[cx, jx]), ex_best_mean_bp=float(S_ex[cx, jx] / max(n[cx, jx], 1) * 1e4),
               mJ_o5_bp=float(mJ[j5] * 1e4), t_ex_all_o5=float(t_ex[0, j5]))
    del P_ex
    ci = int(np.argmax(t))
    c, j = divmod(ci, core.NJ)
    out.update(spa_T=spa["T_obs"], spa_p_l=spa["p_l"], spa_p_c=spa["p_c"], spa_p_u=spa["p_u"],
               best_cond=core.COND_NAMES[c], best_mode=core.J_LIST[j][0], best_h=core.J_LIST[j][1],
               best_t=float(t[c, j]), best_mean_bp=float(S1[c, j] / max(n[c, j], 1) * 1e4), best_n=int(n[c, j]))
    # I2 (b') ALL セル 23 個の最大 t（局面フラグを全銘柄共通に巡回シフト、N_SHIFT 通り）
    W = 70
    offs = rng.integers(60, T - W - 60, size=N_SHIFT)
    idx = (np.arange(T - W)[:, None] - offs[None, :]) % (T - W)
    Eb = []
    for f in flags:
        e = np.zeros((T, N_SHIFT), bool)
        e[W:] = f[W:][idx]
        Eb.append(e)
    out["bshift_all_maxt"], out["bshift_all_p"] = stacked_max_p(panel, [f[:, None] for f in flags], Eb, N_SHIFT, csts, mt)
    # I2 (a') k 区分 7 × 始値建て 12 セルの最大 t（局面日の並びの中で k ラベルを巡回シフト、N_SHIFT_K 通り）
    js_open = list(range(len(core.H_LIST)))
    us = rng.random(N_SHIFT_K)
    Ek = [e[:, 1:8] for e in E]
    Ea = []
    for e, f in zip(Ek, flags):
        reg = np.flatnonzero(f)
        nr = len(reg)
        offk = 1 + (us * (nr - 2)).astype(np.int64)
        ii = (np.arange(nr)[:, None] - offk[None, :]) % nr  # [nr, R]
        lab = e[reg]  # [nr, 7]
        st = np.zeros((T, N_SHIFT_K * 7), bool)
        st[reg] = lab[ii].reshape(nr, N_SHIFT_K * 7)
        Ea.append(st)
    out["ashift_k_maxt"], out["ashift_k_p"] = stacked_max_p(panel, Ek, Ea, N_SHIFT_K, csts, mt, js_open)
    tk_ = t[1:8, : len(core.H_LIST)]
    ck, jk = divmod(int(np.argmax(tk_)), len(core.H_LIST))
    out["best_k_cond"] = core.K_NAMES[ck]
    # I3
    cums = an.prep_cums(P, E)
    for nm, crit, gate in (("wf", "t", False), ("wfg", "t", True)):
        wf = an.walk_forward(panel, E, P, kind, c0, 5, crit, gate, None, want_ci=False, cums=cums, allm=allm)
        out[f"{nm}_vsall_t"] = wf["vsall_t"]
        out[f"{nm}_vsall_mean_bp"] = wf["vsall_mean_bp"]
        out[f"{nm}_t"] = wf["strat_t"]
        out[f"{nm}_mean_bp"] = wf["strat_mean_bp"]
        out[f"{nm}_n"] = wf["strat_n"]
        out[f"{nm}_diff_t"] = wf["diff_t"]
        out[f"{nm}_base_t"] = wf["base_t"]
        out[f"{nm}_n_distinct"] = wf["n_distinct_cells"]
        out[f"{nm}_share_k2to5"] = float(np.mean([p["cond"] in ("k=2-3", "k=4-5") for p in wf["picks"]]))
    # I5
    _, summ = an.holdout(panel, E, P, kind, c0, cums=cums, allm=allm)
    b = summ["best_design_cell"]
    out["ho_best_valid_excess_bp"] = b["valid_excess_bp"] if b else np.nan
    out["ho_best_valid_t"] = b["valid_t"] if b else np.nan
    out["ho_best_valid_bp"] = b["valid_mean_bp"] if b else np.nan
    out["ho_spearman"] = summ["spearman_t"]
    return out


def main():
    scen = sys.argv[1]
    n_sims = int(sys.argv[2])
    seed = int(sys.argv[3]) if len(sys.argv) > 3 else 4242
    delta, kband = SCEN[scen]
    out_dir = os.path.join(core.OUT, "power")
    os.makedirs(out_dir, exist_ok=True)
    path = os.path.join(out_dir, scen + ("" if seed == 4242 else f"_s{seed}") + ".csv")  # 種を変えた分割実行は別ファイル
    lock = path + ".lock"
    if os.path.exists(lock):  # 同じシナリオが別プロセスで実行中／実行済み
        print(scen, "already claimed")
        return
    open(lock, "w").write(str(os.getpid()))
    base = core.load_panel(core.BANKS)
    rng = np.random.default_rng([seed, sum(map(ord, scen))])
    rows = []
    t0 = time.time()
    batch = 25
    done = 0
    while done < n_sims:
        S = min(batch, n_sims - done)
        O, C, usg, usk, flag = gen_paths(base, S, delta, kband, rng)
        for s in range(S):
            r = eval_sim(base, O[s], C[s], usg[s], usk[s], rng)
            r["sim"] = done + s
            r["scenario"] = scen
            r["delta_bp"] = delta
            rows.append(r)
        done += S
        pd.DataFrame(rows).to_csv(path, index=False, lineterminator="\n", float_format="%.6g")
        print(scen, done, round(time.time() - t0), flush=True)


if __name__ == "__main__":
    main()
