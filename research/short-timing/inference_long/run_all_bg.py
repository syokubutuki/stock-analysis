"""買い側の重い計算（run_main / I4 検出力 / I2 ヌル）を 1 つの待ち行列で並列実行する（最大 5 プロセス）。

使い方: python run_all_bg.py [workers=5]
ログ: out/inference_long/logs/<job>.log、全体の進行は標準出力。
"""
import os
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor

here = os.path.dirname(os.path.abspath(__file__))
out = os.path.join(os.path.dirname(here), "out", "inference_long", "logs")
os.makedirs(out, exist_ok=True)
py = [sys.executable, "-W", "ignore"]
jobs = [("main", py + [os.path.join(here, "run_main.py")])]
# I4: 5 シナリオ × 2 分割（各 100 本、種 4242 / 4343）= 各 200 本
for scen in ["null", "all10", "all20", "all5", "k2to5_30"]:
    for seed in (4242, 4343):
        jobs.append((f"power_{scen}_{seed}", py + [os.path.join(here, "i4_power.py"), scen, "100", str(seed)]))
# I2 (a')(b')
nl = []
for kind in ("simple", "simple_ex"):
    for null in ("a_shift", "b_shift"):
        nl.append(("pooled", "D0", kind, null, "2000"))
for null in ("a_shift", "b_shift"):
    nl.append(("pooled", "D0", "log", null, "1000"))
for rg in ("D1", "D2", "D3", "D4"):
    for null in ("a_shift", "b_shift"):
        nl.append(("pooled", rg, "simple", null, "1000"))
for tk in ("8306.T", "8316.T", "8411.T", "1615.T"):
    for null in ("a_shift", "b_shift"):
        nl.append((tk, "D0", "simple", null, "1000"))
for j in nl:
    jobs.append(("null_" + "_".join(j[:4]), py + [os.path.join(here, "i2_nulls.py"), *j]))

env = dict(os.environ, OMP_NUM_THREADS="1", OPENBLAS_NUM_THREADS="1", MKL_NUM_THREADS="1")


def run(job):
    name, cmd = job
    t0 = time.time()
    with open(os.path.join(out, name + ".log"), "w", encoding="utf-8") as f:
        r = subprocess.run(cmd, env=env, stdout=f, stderr=subprocess.STDOUT, cwd=here)
    return name, r.returncode, time.time() - t0


T0 = time.time()
with ThreadPoolExecutor(int(sys.argv[1]) if len(sys.argv) > 1 else 5) as ex:
    for name, rc, dt in ex.map(run, jobs):
        print(f"{name} rc={rc} {dt:.0f}s (wall {time.time() - T0:.0f}s)", flush=True)
print("ALL DONE", round(time.time() - T0), flush=True)
