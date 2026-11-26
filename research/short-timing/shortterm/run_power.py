"""B-3.3 検出できる大きさ（合成データ・縮小版）。

使い方: python run_power.py <delta_bp> <n_datasets> [seed]
  合成データ: 欠陥期間（2007-10-12〜2009-06-10）を除いたプール期間の「日」を定常ブートストラップ
  （平均ブロック長 10 日、3 銘柄は同じ日を一緒に引く）で引き直し、夜間リターンと日中の形（高値・安値・終値の
  始値比）から価格を作り直す。横断相関・日中の形・無条件ドリフトは残り、ブロックより長い依存は壊れる。
  植えるエッジ: その時点で実時間に立っている D0 フラグの日に、日中の終値・安値を δ、高値を δ/2 だけ引き下げる
  （フラグは植えた後の価格で決まるので 1 日ずつ逐次生成）。
  各合成データに実データと同じ模擬を流す（売り側 124 規則 × 条件 8 = 992 セル）。
出力: out/shortterm/power/delta<bp>.npz
"""
import os
import sys
import time

import numpy as np

import st_core as sc

SHORT_RULES = [r for r in sc.RULES if r.side == "short"]


def day_vectors():
    tks = sc.load_pool()
    d = tks[0].dates.astype("datetime64[D]")
    keep = ~((d >= sc.BLOCK[0]) & (d <= sc.BLOCK[1]))
    keep[0] = False
    vec = []
    for tk in tks:
        on = np.r_[0.0, np.log(tk.O[1:] / tk.C[:-1])]
        vec.append(np.column_stack([on, np.log(tk.H / tk.O), np.log(tk.L / tk.O), np.log(tk.C / tk.O)])[keep])
    return np.stack(vec)  # [3, Tc, 4]


def synth(vec, idx, delta):
    """idx: 引き直した日の番号 [T]。返り値: 銘柄ごとの (O, H, L, C) と D0 フラグ。"""
    out = []
    T = len(idx)
    for v in vec:
        x = v[idx]
        on, h, l, c = x[:, 0].copy(), x[:, 1].copy(), x[:, 2].copy(), x[:, 3].copy()
        if delta == 0.0:
            lc = np.log(1000.0) + np.cumsum(on + c)
            C = np.exp(lc)
            O = np.exp(lc - c)
        else:
            C = np.empty(T)
            O = np.empty(T)
            cs = np.zeros(T + 1)  # 終値の累積和
            prev = np.log(1000.0)
            for t in range(T):
                f = False
                if t >= 70:
                    c1 = C[t - 1]
                    s20 = (cs[t] - cs[t - 20]) / 20
                    if c1 < s20:
                        s50 = (cs[t] - cs[t - 50]) / 50
                        if c1 < s50 and s20 < (cs[t - 10] - cs[t - 30]) / 20 and s50 < (cs[t - 20] - cs[t - 70]) / 50:
                            f = True
                if f:
                    c[t] -= delta
                    l[t] -= delta
                    h[t] = max(h[t] - 0.5 * delta, 0.0, c[t])
                lo = prev + on[t]
                prev = lo + c[t]
                O[t] = np.exp(lo)
                C[t] = np.exp(prev)
                cs[t + 1] = cs[t] + C[t]
        out.append((O, O * np.exp(h), O * np.exp(l), C))
    return out


def main():
    delta_bp = float(sys.argv[1])
    nds = int(sys.argv[2])
    seed = int(sys.argv[3]) if len(sys.argv) > 3 else 4242
    out_dir = os.path.join(sc.OUT, "power")
    os.makedirs(out_dir, exist_ok=True)
    vec = day_vectors()
    Tc = vec.shape[1]
    rng = np.random.default_rng([seed, int(delta_bp * 10)])
    dates = (np.datetime64("2000-01-01") + np.arange(Tc)).astype("datetime64[ns]")
    nr = len(SHORT_RULES)
    r_n1 = [i for i, r in enumerate(SHORT_RULES) if r.name == "short|N1|none"][0]
    t_all = np.empty((nds, sc.NCOND, nr), np.float32)
    m_all = np.empty((nds, sc.NCOND, nr), np.float32)
    n_all = np.empty((nds, sc.NCOND, nr), np.int32)
    diff_t = np.empty(nds)
    share = np.empty(nds)
    t0 = time.time()
    for b in range(nds):
        idx = sc.sb_indices(Tc, 1, 10, rng)[0]
        data = synth(vec, idx, delta_bp / 1e4)
        tks = [sc.make_tk(n, dates, *d) for n, d in zip(sc.BANKS, data)]
        sims = [sc.simulate(tk, False, 0.5, SHORT_RULES) for tk in tks]
        incs = [sc.net_inc(s, 0.001, SHORT_RULES) for s in sims]
        valids = [s.valid for s in sims]
        flags = [tk.flags["D0"] for tk in tks]
        ks = [sc.episodes(f, 3)[1] for f in flags]
        Y, n = sc.daily_by_kbin(incs, flags, ks, Tc, valids)
        t, s1, _ = sc.tstat(Y)
        t_all[b], m_all[b], n_all[b] = t, s1 / np.maximum(n, 1), n
        am = []
        for tk in tks:
            m = np.ones(Tc, bool)
            m[:70] = False
            am.append(m)
        ya = np.zeros(Tc)
        na = 0
        for inc, m, va in zip(incs, am, valids):
            rows = np.flatnonzero(m)
            ya[rows] += inc[rows, r_n1, 0]
            na += int(va[rows, r_n1].sum())
        z = Y[:, 0, r_n1] / max(n[0, r_n1], 1) - ya / na
        diff_t[b] = sc.tstat(z)[0]
        share[b] = np.mean([f.mean() for f in flags])
        if (b + 1) % 10 == 0 or b + 1 == nds:
            with open(os.path.join(out_dir, f"delta{delta_bp:g}.progress"), "w") as fh:
                fh.write(f"{b+1}/{nds} elapsed {time.time()-t0:.0f}s\n")
    np.savez_compressed(os.path.join(out_dir, f"delta{delta_bp:g}.npz"), t=t_all, m=m_all, n=n_all, diff_t=diff_t, share=share,
                        rules=np.array([r.name for r in SHORT_RULES]))
    print("delta", delta_bp, "done", time.time() - t0)


if __name__ == "__main__":
    main()
