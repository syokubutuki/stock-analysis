"""rotation.csv だけ作り直す（run_main.py の rotation() に「持ち越し」の列を足した後の再計算）。"""
import os
import pandas as pd
import st_core as sc
import run_main as rm

pools = {"normal": sc.build_pool(False), "strict": sc.build_pool(True)}
RO = []
for sample in sc.SAMPLES + ["clean_nw"]:
    for regime in ("D0", "D1"):
        for fill in ("normal", "strict"):
            for c0 in (0.001, 0.0, 0.003):
                main_cfg = fill == "normal" and c0 == 0.001
                if sample == "clean_nw" and not main_cfg:
                    continue
                if c0 == 0.001 or fill == "normal":
                    RO.append(rm.rotation(pools[fill], regime, sample, c0, fill))
df = pd.concat(RO, ignore_index=True)
df.to_csv(os.path.join(sc.OUT, "rotation.csv"), index=False, float_format="%.6g")
print("rotation.csv", len(df))
