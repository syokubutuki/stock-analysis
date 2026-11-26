"""I2 (a)(b) の全ジョブを並列実行（バックグラウンド用）。"""
import os, subprocess, sys, time
from concurrent.futures import ThreadPoolExecutor
here = os.path.dirname(os.path.abspath(__file__))
jobs = []
for kind in ("log", "simple"):
    for nl in ("a_iid", "a_shift", "b_shuf", "b_shift"):
        jobs.append(("pooled", "D0", kind, nl, "2000"))
for rg in ("D1", "D2", "D3", "D4"):
    for nl in ("a_shift", "b_shift"):
        jobs.append(("pooled", rg, "log", nl, "1000"))
for tk in ("8306.T", "8316.T", "8411.T", "1615.T"):
    for nl in ("a_shift", "b_shift"):
        jobs.append((tk, "D0", "log", nl, "1000"))
env = dict(os.environ, OMP_NUM_THREADS="1", OPENBLAS_NUM_THREADS="1", MKL_NUM_THREADS="1")
def run(j):
    t0 = time.time()
    r = subprocess.run([sys.executable, "-W", "ignore", os.path.join(here, "i2_nulls.py"), *j], env=env, capture_output=True, text=True)
    return j, r.returncode, time.time() - t0, r.stderr[-300:]
with ThreadPoolExecutor(int(sys.argv[1]) if len(sys.argv) > 1 else 6) as ex:
    for j, rc, dt, err in ex.map(run, jobs):
        print(j, rc, round(dt), err, flush=True)
