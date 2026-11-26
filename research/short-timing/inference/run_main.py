"""I1 / I2(c) / I3 / I5 を全パネル・全局面定義・費用・リターン規約で実行。

出力（out/inference/）:
  i1_regime.csv, i2c_spa_summary.csv, i2c_top10.csv, i3_walkforward.csv, i3_picks.csv,
  i5_holdout_summary.csv, i5_holdout_top10.csv, grid_obs_<panel>_<regime>_<kind>.npz
"""
import json
import sys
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
            for kind in ("log", "simple"):
                for c0 in (0.0, 0.001, 0.003):
                    main_cfg = (c0 == 0.001)
                    if pn != "pooled" and not (kind == "log" or main_cfg):
                        continue
                    if pn != "pooled" and rg != "D0" and not main_cfg:
                        continue
                    tab = an.i1_table(panel, rg, kind, c0, B=2000)
                    tab.insert(0, "panel", pn)
                    i1.append(tab)
                    E, P, n, t, S1 = an.grid_observed(panel, rg, kind, c0)
                    for L in ((20, 60) if main_cfg else (20,)):
                        spa = an.i2c_spa(P, n, mt, B=B_SPA, L=L, seed=1)
                        ci = int(np.argmax(t))
                        c, j = divmod(ci, core.NJ)
                        spa_rows.append(dict(
                            panel=pn, regime=rg, kind=kind, c0_bp=c0 * 1e4, block_L=L, B=B_SPA,
                            n_cells=int(spa["ok"].sum()), n_cells_pos_mean=int((spa["dbar"] > 0).sum()),
                            best_cell=core.CELL_NAMES[ci], best_n=int(n[c, j]),
                            best_mean_net_bp=S1[c, j] / n[c, j] * 1e4, best_t=float(t[c, j]),
                            T_spa=spa["T_obs"], p_spa_lower=spa["p_l"], p_spa_consistent=spa["p_c"], p_rc_upper=spa["p_u"],
                            null_max_q50=float(np.median(spa["null_max_u"])), null_max_q95=float(np.percentile(spa["null_max_u"], 95)),
                        ))
                        if L == 20:
                            tt = an.top_cells_table(t, S1, n, spa, 10)
                            for col, v in (("panel", pn), ("regime", rg), ("kind", kind), ("c0_bp", c0 * 1e4)):
                                tt.insert(0, col, v)
                            top_rows.append(tt)
                            if main_cfg:
                                np.savez_compressed(
                                    f"{core.OUT}/grid_obs_{pn}_{rg}_{kind}.npz", t=t, S1=S1, n=n,
                                    t_spa=core.full(spa["t_spa"], spa["ok"]).reshape(core.NC, core.NJ),
                                    p_unadj=core.full(spa["p_unadj"], spa["ok"]).reshape(core.NC, core.NJ),
                                    p_adj=core.full(spa["p_adj"], spa["ok"]).reshape(core.NC, core.NJ),
                                    null_max_u=spa["null_max_u"], null_max_c=spa["null_max_c"],
                                )
                    # I3
                    variants = [("t", False, None, "t"), ("mean", False, None, "mean"), ("t", True, None, "t_gated")]
                    r_h = np.zeros((core.NC, core.NJ), bool)
                    r_h[0, :] = True
                    variants.append(("t", False, r_h, "t_h_only"))
                    cums = an.prep_cums(P, E)
                    for crit, gate, restr, nm in (variants if main_cfg else variants[:1]):
                        wf = an.walk_forward(panel, E, P, kind, c0, 5, crit, gate, restr, B=2000, cums=cums)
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
                        tab5, summ = an.holdout(panel, E, P, kind, c0, cums=cums)
                        best = summ.pop("best_design_cell")
                        r = dict(panel=pn, regime=rg, kind=kind, c0_bp=c0 * 1e4, **summ)
                        if best:
                            r.update({"best_" + k: v for k, v in best.items() if k != "rank"})
                        ho_rows.append(r)
                        for col, v in (("panel", pn), ("regime", rg), ("kind", kind), ("c0_bp", c0 * 1e4)):
                            tab5.insert(0, col, v)
                        ho_top.append(tab5)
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
    main()
