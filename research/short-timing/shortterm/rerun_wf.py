"""walkforward.csv / wf_picks.csv だけ作り直す（取引数が足りるセルが無い年に建ててしまう不具合の修正後）。"""
import os
import pandas as pd
import st_core as sc
import run_main as rm

pool = sc.build_pool(False)
WF, PK = [], []
for sample in sc.SAMPLES:
    for regime in ("D0", "D1"):
        tag = dict(sample=sample, regime=regime, fill="normal", c0_bp=10.0)
        Y, n, m_all, Ecnt, masks, ks, incs, valids = rm.cells(pool, regime, sample, 0.001)
        a, b = rm.walk_forward(pool, Y, n, Ecnt, masks, ks, incs, valids, tag)
        WF += a
        PK += b
pd.DataFrame(WF).to_csv(os.path.join(sc.OUT, "walkforward.csv"), index=False, float_format="%.6g")
pd.DataFrame(PK).to_csv(os.path.join(sc.OUT, "wf_picks.csv"), index=False, float_format="%.6g")
print(pd.DataFrame(WF).drop(columns=["fill", "c0_bp"]).round(2).to_string())
