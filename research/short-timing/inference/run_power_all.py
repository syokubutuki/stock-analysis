"""I4 の全シナリオを並列実行（バックグラウンド用）。"""
import os, subprocess, sys, time
from concurrent.futures import ThreadPoolExecutor
here = os.path.dirname(os.path.abspath(__file__))
scens = ["null", "all10", "all20", "all5", "all40", "k2to5_30", "k2to5_60"]
n = sys.argv[1] if len(sys.argv) > 1 else "200"
workers = int(sys.argv[2]) if len(sys.argv) > 2 else 5
env = dict(os.environ, OMP_NUM_THREADS="1", OPENBLAS_NUM_THREADS="1", MKL_NUM_THREADS="1")
def run(s):
    t0 = time.time()
    r = subprocess.run([sys.executable, "-W", "ignore", os.path.join(here, "i4_power.py"), s, n], env=env, capture_output=True, text=True)
    return s, r.returncode, time.time() - t0, r.stderr[-500:]
with ThreadPoolExecutor(workers) as ex:
    for s, rc, dt, err in ex.map(run, scens):
        print(s, rc, round(dt), err, flush=True)
