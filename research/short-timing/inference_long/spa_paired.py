"""仕様への批判 §(c) 超過 SPA の代替: m_J の推定誤差を無視しない「対応差」版。

仕様（SPEC2 §A）の超過 SPA は、各取引から全期間の定数 m_J を引いた損益を定常ブートストラップする（m_J は固定）。
代替: セルごとに I1 と同じ対応差の日次列 z_c[t] = P_c[t]/n_c − P_all,J[t]/n_all,J を作り、
同じ再標本化の中でセルと「全日・同じ J」を一緒に動かす（m_J の推定誤差とセルとの共分散が入る）。
統計量は 1 取引あたり平均の差、SPA は基準ゼロ（差 ≤ 0 が帰無）。

出力: out/inference_long/i2c_spa_paired.csv, i2c_spa_paired_top10.csv
"""
import warnings

import numpy as np
import pandas as pd

import analysis as an
import core

warnings.filterwarnings("ignore")
rows, tops = [], []
for pn in ["pooled", "8306.T", "8316.T", "8411.T", "1615.T"]:
    panel = core.load_panel(core.BANKS if pn == "pooled" else [pn])
    mt = core.min_trades_for(panel)
    core.clear_counts()
    for rg in core.REGIMES:
        for kind in ("simple",):
            c0 = 0.001
            E, P, n, t, S1 = an.grid_observed(panel, rg, kind, c0)
            allm = an.all_mask(panel, rg)
            Pa, na = core.pooled_pnl(panel, [allm[:, None].copy() for _ in panel.tks], kind, c0)
            Z = P / np.maximum(n.T[:, None, :], 1) - Pa / np.maximum(na[0][:, None, None], 1)  # [NJ, T, NC]
            Z2 = core.to_2d(Z.astype(np.float32))
            spa = core.spa_test(Z2, n.reshape(-1), B=5000, L=20, seed=1, min_trades=mt)
            tz, _ = core.tstats(Z.astype(np.float32), n, mt)
            ci = int(np.argmax(tz))
            c, j = divmod(ci, core.NJ)
            rows.append(dict(panel=pn, regime=rg, kind=kind, c0_bp=10, B=5000, block_L=20, n_cells=int(spa["ok"].sum()),
                             best_cell=core.CELL_NAMES[ci], best_n=int(n[c, j]), best_diff_bp=float(Z[j, :, c].sum() * 1e4),
                             best_t=float(tz[c, j]), p_spa_consistent=spa["p_c"], p_rc_upper=spa["p_u"],
                             null_max_q50=float(np.median(spa["null_max_c"])), null_max_q95=float(np.percentile(spa["null_max_c"], 95))))
            if pn == "pooled" and rg == "D0":
                pos = np.cumsum(spa["ok"]) - 1
                for r, ci in enumerate(np.argsort(-tz.reshape(-1))[:10]):
                    c, j = divmod(int(ci), core.NJ)
                    tops.append(dict(rank=r + 1, cell=core.CELL_NAMES[ci], n=int(n[c, j]), diff_bp=float(Z[j, :, c].sum() * 1e4),
                                     t=float(tz[c, j]), p_unadj=float(spa["p_unadj"][pos[ci]]), p_adj_consistent=float(spa["p_adj_c"][pos[ci]])))
            print(pn, rg, rows[-1]["best_cell"], round(rows[-1]["best_t"], 2), rows[-1]["p_spa_consistent"], flush=True)
kw = dict(index=False, lineterminator="\n", float_format="%.5g")
pd.DataFrame(rows).to_csv(f"{core.OUT}/i2c_spa_paired.csv", **kw)
pd.DataFrame(tops).to_csv(f"{core.OUT}/i2c_spa_paired_top10.csv", **kw)
