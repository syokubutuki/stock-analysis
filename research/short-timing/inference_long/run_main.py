"""買い側: I1 / I2(c) / I3 / I5 を全パネル・全局面定義・費用・リターン規約で実行。

simple（実損益 P_exit/P_entry − 1）が主、log は併記。
I2(c) と I3・I5 は「基準ゼロ」に加えて「全日・同じ J の買いの平均 m_J を引いた超過」でも見る。

出力（out/inference_long/）:
  i1_regime.csv, i2c_spa_summary.csv, i2c_top10.csv, i3_walkforward.csv, i3_picks.csv,
  i5_holdout_summary.csv, i5_holdout_top10.csv, grid_obs_<panel>_<regime>_<kind>[_ex].npz
"""
import json
import time
import warnings

import numpy as np
import pandas as pd

import analysis as an
import core

warnings.filterwarnings("ignore")

PANELS = ["pooled", "8306.T", "8316.T", "8411.T", "1615.T"]
B_SPA = 5000


def main():
    i1, spa_rows, top_rows, wf_rows, pick_rows, ho_rows, ho_top = [], [], [], [], [], [], []
    t0 = time.time()
    for pn in PANELS:
        panel = core.load_panel(core.BANKS if pn == "pooled" else [pn])
        mt = core.min_trades_for(panel)
        core.clear_counts()
        for rg in core.REGIMES:
            allm = an.all_mask(panel, rg)
            for kind in ("simple", "log"):
                for c0 in (0.0, 0.001, 0.003):
                    main_cfg = (c0 == 0.001)
                    if pn != "pooled" and not (kind == "simple" or main_cfg):
                        continue
                    if pn != "pooled" and rg != "D0" and not main_cfg:
                        continue
                    tab = an.i1_table(panel, rg, kind, c0, B=2000)
                    tab.insert(0, "panel", pn)
                    i1.append(tab)
                    if main_cfg:  # 感応度: 信用買い（買方金利 年2.8% × max(1,暦日数)/365）
                        tab = an.i1_table(panel, rg, kind, c0, B=2000, fee_rate=core.MARGIN_RATE)
                        tab.insert(0, "panel", pn)
                        i1.append(tab)
                    E, P, n, t, S1 = an.grid_observed(panel, rg, kind, c0)
                    mJ = an.all_days_mJ(panel, rg, kind, c0)
                    csts_ex = an.excess_csts(panel, kind, c0, mJ)
                    _, Px, _, tx, Sx = an.grid_observed(panel, rg, kind, c0, csts_ex)
                    for bench, PP, tt_, SS in (("zero", P, t, S1), ("excess", Px, tx, Sx)):
                        for L in ((20, 60) if main_cfg else (20,)):
                            spa = an.i2c_spa(PP, n, mt, B=B_SPA, L=L, seed=1)
                            ci = int(np.argmax(tt_))
                            c, j = divmod(ci, core.NJ)
                            spa_rows.append(dict(
                                panel=pn, regime=rg, kind=kind, c0_bp=c0 * 1e4, bench=bench, block_L=L, B=B_SPA,
                                n_cells=int(spa["ok"].sum()), n_cells_pos_mean=int((spa["dbar"] > 0).sum()),
                                best_cell=core.CELL_NAMES[ci], best_n=int(n[c, j]),
                                best_mean_net_bp=SS[c, j] / n[c, j] * 1e4, best_t=float(tt_[c, j]),
                                best_mean_raw_net_bp=S1[c, j] / n[c, j] * 1e4, best_mJ_bp=float(mJ[j] * 1e4),
                                T_spa=spa["T_obs"], p_spa_lower=spa["p_l"], p_spa_consistent=spa["p_c"], p_rc_upper=spa["p_u"],
                                null_max_q50=float(np.median(spa["null_max_u"])), null_max_q95=float(np.percentile(spa["null_max_u"], 95)),
                            ))
                            if L == 20:
                                tt = an.top_cells_table(tt_, SS, n, spa, 10)
                                tt["raw_mean_net_bp"] = [S1[core.COND_NAMES.index(r.cond), core.J_index(r["mode"], r.h)] / r.n_trades * 1e4 for _, r in tt.iterrows()]
                                tt["mJ_bp"] = [mJ[core.J_index(r["mode"], r.h)] * 1e4 for _, r in tt.iterrows()]
                                for col, v in (("bench", bench), ("panel", pn), ("regime", rg), ("kind", kind), ("c0_bp", c0 * 1e4)):
                                    tt.insert(0, col, v)
                                top_rows.append(tt)
                                if main_cfg:
                                    np.savez_compressed(
                                        f"{core.OUT}/grid_obs_{pn}_{rg}_{kind}{'' if bench == 'zero' else '_ex'}.npz",
                                        t=tt_, S1=SS, n=n, S1_raw=S1, mJ=mJ,
                                        t_spa=core.full(spa["t_spa"], spa["ok"]).reshape(core.NC, core.NJ),
                                        p_unadj=core.full(spa["p_unadj"], spa["ok"]).reshape(core.NC, core.NJ),
                                        p_adj=core.full(spa["p_adj"], spa["ok"]).reshape(core.NC, core.NJ),
                                        p_adj_c=core.full(spa["p_adj_c"], spa["ok"]).reshape(core.NC, core.NJ),
                                        null_max_u=spa["null_max_u"], null_max_c=spa["null_max_c"],
                                    )
                    # I3
                    cums = an.prep_cums(P, E)
                    cums_ex = an.prep_cums(Px, E)
                    variants = [("t", False, None, "t", None), ("mean", False, None, "mean", None), ("t", True, None, "t_gated", None)]
                    r_h = np.zeros((core.NC, core.NJ), bool)
                    r_h[0, :] = True
                    variants.append(("t", False, r_h, "t_h_only", None))
                    variants.append(("t", False, None, "t_excess", cums_ex))  # 超過損益の t で選ぶ（評価は生の純損益）
                    for crit, gate, restr, nm, selc in (variants if main_cfg else variants[:1] + variants[-1:]):
                        wf = an.walk_forward(panel, E, P, kind, c0, 5, crit, gate, restr, B=2000, cums=cums, sel_cums=selc, allm=allm)
                        if wf is None:
                            continue
                        picks = wf.pop("picks")
                        row = dict(panel=pn, regime=rg, kind=kind, c0_bp=c0 * 1e4, variant=nm)
                        row.update({k: (json.dumps([round(x, 6) for x in v]) if isinstance(v, tuple) else v) for k, v in wf.items()})
                        wf_rows.append(row)
                        for p in picks:
                            pick_rows.append(dict(panel=pn, regime=rg, kind=kind, c0_bp=c0 * 1e4, variant=nm, **p))
                    # I5
                    if main_cfg or pn == "pooled":
                        tab5, summ = an.holdout(panel, E, P, kind, c0, cums=cums, allm=allm, cums_ex=cums_ex, csts_ex=csts_ex)
                        best = summ.pop("best_design_cell")
                        r = dict(panel=pn, regime=rg, kind=kind, c0_bp=c0 * 1e4, **summ)
                        if best:
                            r.update({"best_" + k: v for k, v in best.items() if k not in ("rank", "bench")})
                        ho_rows.append(r)
                        for col, v in (("panel", pn), ("regime", rg), ("kind", kind), ("c0_bp", c0 * 1e4)):
                            tab5.insert(0, col, v)
                        ho_top.append(tab5)
                    del Px, cums_ex
                    print(pn, rg, kind, c0, round(time.time() - t0), flush=True)
    kw = dict(index=False, lineterminator="\n", float_format="%.6g")
    pd.concat(i1).to_csv(f"{core.OUT}/i1_regime.csv", **kw)
    pd.DataFrame(spa_rows).to_csv(f"{core.OUT}/i2c_spa_summary.csv", **kw)
    pd.concat(top_rows).to_csv(f"{core.OUT}/i2c_top10.csv", **kw)
    pd.DataFrame(wf_rows).to_csv(f"{core.OUT}/i3_walkforward.csv", **kw)
    pd.DataFrame(pick_rows).to_csv(f"{core.OUT}/i3_picks.csv", **kw)
    pd.DataFrame(ho_rows).to_csv(f"{core.OUT}/i5_holdout_summary.csv", **kw)
    pd.concat(ho_top).to_csv(f"{core.OUT}/i5_holdout_top10.csv", **kw)
    print("done", time.time() - t0)


if __name__ == "__main__":
    import sys
    if len(sys.argv) > 1 and sys.argv[1] == "quick":  # 動作確認: プール D0 simple 10bp のみ
        PANELS[:] = ["pooled"]
        core.REGIMES[:] = ["D0"]
        B_SPA = 300
        core.OUT = sys.argv[2]
        import os
        os.makedirs(core.OUT, exist_ok=True)
    main()
