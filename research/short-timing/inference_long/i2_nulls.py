"""I2 (a)(b): 格子の最良セルに対する並べ替えヌル（買い側。kind に simple_ex / log_ex を渡すと、
各取引から「全日・同じ J の買いの平均 m_J」を引いた超過損益で回す）。

使い方: python i2_nulls.py <panel> <regime> <kind> <null> <reps> [seed]
  panel : pooled | 8306.T | 8316.T | 8411.T | 1615.T
  null  : a_iid   … (a) 仕様どおり。局面日の中で条件ラベルを無作為に並べ替える（銘柄ごとに独立）。
          a_shift … (a') 局面日の並びの中で条件ラベル列を巡回シフト（ラベルの系列クラスタを保存、銘柄共通の割合）。
          b_shuf  … (b) 仕様どおり。エピソード塊と局面外の塊をそれぞれ並べ替えて再配置（銘柄ごとに独立）。
          b_shift … (b') 局面フラグと k を全銘柄共通の日数だけ巡回シフト（長さ分布・間隔・銘柄間の同期を保存）。

何を固定し何を壊すか
  (a)/(a'): 局面日の集合・各日の先行リターン・(建て方, h) の探索は固定。
            「どの局面日にどの条件が付いていたか」だけを壊す → タイミング条件の価値。
            ALL セルは並べ替えで不変なので最大統計量から除く。
  (b)/(b'): 価格系列と日付に付随する条件（曜日・T4〜T6）は固定。
            局面フラグ（と k）の時間上の位置を壊す → 局面定義そのものの価値。全 920 セルで最大を取る。
出力: out/inference/nulls/<panel>_<regime>_<kind>_<null>.npz
"""
import os
import sys
import time

import numpy as np

import analysis as an
import core


def get_panel(name):
    if name == "pooled":
        return core.load_panel(core.BANKS)
    return core.load_panel([name])


def shuffle_blocks(flag, k, rng, w0):
    """[w0, T) の範囲で、エピソード塊（内部の消灯を含む）と局面外の塊をそれぞれ並べ替えて交互に並べ直す。"""
    T = len(flag)
    eid, kk, nep = core.episodes(flag, 3)
    f2 = np.zeros(T, bool)
    k2 = np.zeros(T, np.int32)
    on = np.flatnonzero(flag)
    if nep == 0:
        return f2, k2
    # エピソード区間 [s, e]
    starts = np.array([on[eid[on] == e][0] for e in range(nep)])
    ends = np.array([on[eid[on] == e][-1] for e in range(nep)])
    ep_blocks = [(flag[s : e + 1].copy(), kk[s : e + 1].copy()) for s, e in zip(starts, ends)]
    gaps = [starts[0] - w0] + [starts[i + 1] - ends[i] - 1 for i in range(nep - 1)] + [T - 1 - ends[-1]]
    gaps = np.array(gaps)
    order = rng.permutation(nep)
    gperm = rng.permutation(len(gaps))
    g = gaps[gperm]
    pos = w0
    for i, e in enumerate(order):
        pos += g[i]
        fb, kb = ep_blocks[e]
        f2[pos : pos + len(fb)] = fb
        k2[pos : pos + len(fb)] = kb
        pos += len(fb)
    return f2, k2


def main():
    pname, regime, kind, null, reps = sys.argv[1:6]
    reps = int(reps)
    seed = int(sys.argv[6]) if len(sys.argv) > 6 else 20261125
    c0 = 0.001
    out_dir = os.path.join(core.OUT, "nulls")
    os.makedirs(out_dir, exist_ok=True)
    tag = f"{pname}_{regime}_{kind}_{null}"
    panel = get_panel(pname)
    tag_kind = kind
    excess = kind.endswith("_ex")
    kind = kind[:-3] if excess else kind
    if excess:
        mJ = an.all_days_mJ(panel, regime, kind, c0)
        csts = an.excess_csts(panel, kind, c0, mJ)
    else:
        csts = core.make_csts(panel, kind, c0)
    rng = np.random.default_rng(seed)
    T = panel.T
    E_obs = [core.entries_for(tk, regime) for tk in panel.tks]
    mt = core.min_trades_for(panel)
    t_obs, S_obs, n_obs = core.cell_stats(panel, E_obs, kind, c0, csts, mt)
    flags = [tk.flags[regime] for tk in panel.tks]
    ks = [core.episodes(f, 3)[1] for f in flags]
    regs = [np.flatnonzero(f) for f in flags]
    w0 = 70 if regime in ("D0", "D3", "D4") else 220
    t_null = np.empty((reps, core.NC, core.NJ), np.float32)
    m_null = np.empty((reps, core.NC, core.NJ), np.float32)  # 1 取引あたり平均純リターン
    t_start = time.time()
    for b in range(reps):
        E_list = []
        if null in ("a_iid", "a_shift"):
            u = rng.random()
            for tk, E0, reg in zip(panel.tks, E_obs, regs):
                E = E0.copy()
                lab = E0[reg][:, 1:]
                if null == "a_iid":
                    perm = rng.permutation(len(reg))
                else:
                    off = 1 + int(u * (len(reg) - 2))
                    perm = np.roll(np.arange(len(reg)), off)
                E[reg, 1:] = lab[perm]
                E_list.append(E)
        elif null in ("b_shuf", "b_shift"):
            off = int(rng.integers(60, T - w0 - 60))
            for tk, f, k in zip(panel.tks, flags, ks):
                if null == "b_shuf":
                    f2, k2 = shuffle_blocks(f, k, rng, w0)
                else:
                    f2 = f.copy()
                    k2 = k.copy()
                    f2[w0:] = np.roll(f[w0:], off)
                    k2[w0:] = np.roll(k[w0:], off)
                E_list.append(np.column_stack([core.regime_conditions(f2, k2), tk.L_date & f2[:, None]]))
        else:
            raise SystemExit("unknown null")
        t, S, n = core.cell_stats(panel, E_list, kind, c0, csts, mt)
        t_null[b] = t
        m_null[b] = np.where(n >= mt, S / np.maximum(n, 1), -np.inf)
        if (b + 1) % 100 == 0 or b + 1 == reps:
            with open(os.path.join(out_dir, tag + ".progress"), "w") as f:
                f.write(f"{b+1}/{reps} elapsed {time.time()-t_start:.0f}s\n")
    np.savez_compressed(
        os.path.join(out_dir, tag + ".npz"),
        t_obs=t_obs, S_obs=S_obs, n_obs=n_obs, t_null=t_null, m_null=m_null,
        meta=np.array([pname, regime, tag_kind, null, str(reps), str(seed), str(c0)]),
    )
    print(tag, "done", time.time() - t_start)


if __name__ == "__main__":
    main()
