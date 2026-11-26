"""格子の上位セルの中身（時代・銘柄・厳しい約定）。出力: out/shortterm/extra2.txt"""
import os
import numpy as np
import st_core as sc
import run_main as rm

BP = 1e4
out = []
pools = {"normal": sc.build_pool(False), "strict": sc.build_pool(True)}
CELLS = [("k=6-10", "short", 0, "tp1.5pct"), ("k=6-10", "short", 0, "none"), ("k=6-10", "short", 1, "none"), ("k=1", "long", 0, "tp0.5pct"),
         ("k=1", "long", 0, "none"), ("k=21-40", "long", 3, "none"), ("k=21-40", "short", 3, "none"), ("k=21-40", "short", 3, "tp1pct")]
for fill, pool in pools.items():
    T = pool.T
    masks, ks, el = rm.masks_for(pool, "D0", "clean")
    valids = [s.valid for s in pool.sims]
    incs = [sc.net_inc(s, 0.001) for s in pool.sims]
    dates = pool.dates.astype("datetime64[D]")
    am = rm.all_masks(pool, "D0", el)
    for cond, side, N, tp in CELLS:
        ci = sc.K_NAMES.index(cond)
        r = sc.rule_index(side, N, tp)
        base = [m & (sc.kbin_of(k) == ci) for m, k in zip(masks, ks)]
        splits = [("全期間", np.ones(T, bool))] + [(e[0], (dates >= np.datetime64(e[1])) & (dates <= np.datetime64(e[2]))) for e in rm.ERAS] + [
            ("〜2018", dates < np.datetime64("2019-01-01")), ("2019〜", dates >= np.datetime64("2019-01-01"))]
        for nm, em in splits:
            sub = [m & em for m in base]
            Y, n = sc.daily_from_masks(incs, sub, T, valids)
            Ya, na = sc.daily_from_masks(incs, [m & em for m in am], T, valids)
            z = Y[:, r] / max(n[r], 1) - Ya[:, r] / max(na[r], 1)
            nd = int(np.any(np.column_stack(sub), axis=1).sum())
            out.append(f"{fill:6s} {cond:8s} {side:5s} N{N} {tp:9s} {nm:10s} n={n[r]:4d} 建玉日={nd:4d} 純={Y[:, r].sum()/max(n[r],1)*BP:+7.1f}bp t={sc.tstat(Y[:, r])[0]:+5.2f} | 全日・同じ規則との差 {z.sum()*BP:+6.1f}bp t={sc.tstat(z)[0]:+5.2f}")
        for i, tk in enumerate(pool.tks):
            sub = [m if j == i else np.zeros(T, bool) for j, m in enumerate(base)]
            Y, n = sc.daily_from_masks(incs, sub, T, valids)
            out.append(f"{fill:6s} {cond:8s} {side:5s} N{N} {tp:9s} {tk.name:10s} n={n[r]:4d} 純={Y[:, r].sum()/max(n[r],1)*BP:+7.1f}bp t={sc.tstat(Y[:, r])[0]:+5.2f}")
open(os.path.join(sc.OUT, "extra2.txt"), "w", encoding="utf-8").write("\n".join(out) + "\n")
print("\n".join(out))
