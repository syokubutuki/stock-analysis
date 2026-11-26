"""SPEC2 §B-4 突き合わせ用 checkpoint_st.csv（72 行）。各銘柄の CSV 全行・局面 D0・通常の約定。
ベクトル化した模擬（st_core.sim_rule）を、同じファイル内の素朴なループで全 72 行について検算する。"""
import os

import numpy as np
import pandas as pd

import st_core as sc


def naive(tk, side, N, kind, val, lam):
    """素朴なループ。仕様の文面を 1 行ずつ写したもの。"""
    T = tk.T
    out = []
    for t in range(T):
        if not tk.flags["D0"][t]:
            continue
        if N >= 1 and t + N > T - 1:
            continue
        if np.isnan(tk.sig20[t]):
            continue
        e = tk.O[t]
        if kind == "none":
            th = None
        elif kind == "fix":
            th = val
        else:
            th = val * tk.sig20[t]
        res = None
        last = t if N == 0 else t + N - 1
        for j in range(t, last + 1):
            if th is None:
                break
            if side == "short":
                tp, sl = e * (1 - th), (e * (1 + lam * th) if lam else np.inf)
                if j > t:
                    if tk.O[j] >= sl:
                        res = (tk.O[j], j - t, "sl")
                        break
                    if tk.O[j] <= tp:
                        res = (tk.O[j], j - t, "tp")
                        break
                if tk.H[j] >= sl:
                    res = (sl, j - t, "sl")
                    break
                if tk.L[j] <= tp:
                    res = (tp, j - t, "tp")
                    break
            else:
                tp, sl = e * (1 + th), (e * (1 - lam * th) if lam else -np.inf)
                if j > t:
                    if tk.O[j] <= sl:
                        res = (tk.O[j], j - t, "sl")
                        break
                    if tk.O[j] >= tp:
                        res = (tk.O[j], j - t, "tp")
                        break
                if tk.L[j] <= sl:
                    res = (sl, j - t, "sl")
                    break
                if tk.H[j] >= tp:
                    res = (tp, j - t, "tp")
                    break
        if res is None:
            res = (tk.C[t], 0, "time") if N == 0 else (tk.O[t + N], N, "time")
        x, tau, ty = res
        g = (1 - x / e) if side == "short" else (x / e - 1)
        out.append((g, tau, ty))
    g = np.array([o[0] for o in out])
    tau = np.array([o[1] for o in out])
    ty = np.array([o[2] for o in out])
    return len(out), g.mean(), (ty == "tp").mean(), (ty == "sl").mean(), tau.mean()


CK_RULES = [("none", "none", 0.0, 0), ("tp2pct", "fix", 0.02, 0), ("tp1sig", "sig", 1.0, 0), ("tp2pct_sl1", "fix", 0.02, 1)]


def main():
    rows = []
    maxdiff = 0.0
    for name in sc.BANKS:
        tk = sc.load_single(name)
        f = tk.flags["D0"]
        for side in sc.SIDES:
            for N in (0, 1, 3):
                for label, kind, val, lam in CK_RULES:
                    rule = sc.Rule(side, N, kind, val, lam)
                    px, off, typ, valid = sc.sim_rule(tk, rule)
                    m = f & valid & ~np.isnan(tk.sig20)
                    sgn = 1.0 if side == "short" else -1.0
                    g = sgn * (tk.O - px) / tk.O
                    rec = dict(
                        ticker=name, side=side, N=N, rule=label, n_trades=int(m.sum()),
                        mean_gross_simple=float(g[m].mean()),
                        tp_rate=float(np.isin(typ[m], (sc.TYP_TP, sc.TYP_TPGAP)).mean()),
                        sl_rate=float(np.isin(typ[m], (sc.TYP_SL, sc.TYP_SLGAP)).mean()),
                        mean_hold=float(off[m].mean()),
                    )
                    nv = naive(tk, side, N, kind, val, lam)
                    d = max(abs(nv[0] - rec["n_trades"]), abs(nv[1] - rec["mean_gross_simple"]),
                            abs(nv[2] - rec["tp_rate"]), abs(nv[3] - rec["sl_rate"]), abs(nv[4] - rec["mean_hold"]))
                    maxdiff = max(maxdiff, d)
                    rows.append(rec)
    df = pd.DataFrame(rows)
    df.to_csv(os.path.join(sc.OUT, "checkpoint_st.csv"), index=False, float_format="%.10g")
    print(df.to_string())
    print("rows", len(df), "max |vectorized − naive| =", maxdiff)
    with open(os.path.join(sc.OUT, "checkpoint_st_selfcheck.txt"), "w", encoding="utf-8") as fh:
        fh.write(f"rows {len(df)}; max |vectorized - naive loop| over n/mean/tp_rate/sl_rate/mean_hold = {maxdiff:.3e}\n")


if __name__ == "__main__":
    main()
