"""B-3.3 (b') 局面フラグの巡回シフト（局面の価値）。

使い方: python run_null.py <sample> <regime> <reps> [seed]
  局面フラグと経過日数 k を、全銘柄共通の日数だけ巡回シフトする（長さの分布・間隔・銘柄間の同期を保存）。
  価格・各日の取引結果（利確・損切り・保有日数）・建玉できる日（clean の欠陥期間）は固定。
  壊れるのは「局面の位置」だけ → 局面で建てることに価値があるか。全 1,984 セルで最大を取る。
出力: out/shortterm/nulls/<sample>_<regime>.npz
"""
import os
import sys
import time

import numpy as np

import st_core as sc


def main():
    sample, regime, reps = sys.argv[1], sys.argv[2], int(sys.argv[3])
    seed = int(sys.argv[4]) if len(sys.argv) > 4 else 20261126
    c0 = 0.001
    out_dir = os.path.join(sc.OUT, "nulls")
    os.makedirs(out_dir, exist_ok=True)
    tag = f"{sample}_{regime}"
    pool = sc.build_pool(False)
    T = pool.T
    flags, ks = sc.regime_setup(pool, regime)
    el = [sc.elig_mask(tk, sample) for tk in pool.tks]
    valids = [s.valid for s in pool.sims]
    incs = [sc.net_inc(s, c0) for s in pool.sims]
    w0 = sc.w0_of(regime)

    def stats(fl, kk):
        masks = [f & e for f, e in zip(fl, el)]
        Y, n = sc.daily_by_kbin(incs, masks, kk, T, valids)
        t, s1, _ = sc.tstat(Y)
        return t.astype(np.float32), (s1 / np.maximum(n, 1)).astype(np.float32), n

    t_obs, m_obs, n_obs = stats(flags, ks)
    rng = np.random.default_rng(seed)
    t_null = np.empty((reps,) + t_obs.shape, np.float32)
    m_null = np.empty((reps,) + t_obs.shape, np.float32)
    n_null = np.empty((reps,) + t_obs.shape, np.int32)
    offs = np.empty(reps, np.int64)
    t0 = time.time()
    for b in range(reps):
        off = int(rng.integers(60, T - w0 - 60))
        offs[b] = off
        f2, k2 = [], []
        for f, k in zip(flags, ks):
            ff, kk = f.copy(), k.copy()
            ff[w0:] = np.roll(f[w0:], off)
            kk[w0:] = np.roll(k[w0:], off)
            f2.append(ff)
            k2.append(kk)
        t_null[b], m_null[b], n_null[b] = stats(f2, k2)
        if (b + 1) % 100 == 0 or b + 1 == reps:
            with open(os.path.join(out_dir, tag + ".progress"), "w") as fh:
                fh.write(f"{b+1}/{reps} elapsed {time.time()-t0:.0f}s\n")
    np.savez_compressed(os.path.join(out_dir, tag + ".npz"), t_obs=t_obs, m_obs=m_obs, n_obs=n_obs,
                        t_null=t_null, m_null=m_null, n_null=n_null, offs=offs,
                        meta=np.array([sample, regime, str(reps), str(seed), str(c0)]))
    print(tag, "done", time.time() - t0)


if __name__ == "__main__":
    main()
