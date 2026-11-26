"""§9 チェックポイント。各銘柄は自分の CSV の全行をそのまま使う（共通カレンダーに揃えない）。

core.py の行列機構とは別に、素朴なループでも同じ数字を計算して自己検算する。
"""
import numpy as np
import pandas as pd

import core

TICKERS = ["8306.T", "8316.T", "8411.T", "1615.T"]


def naive_mean_g(O, flag, h):
    T = len(O)
    v = []
    for t in range(T):
        if flag[t] and t + h <= T - 1:
            v.append(-np.log(O[t + h] / O[t]))
    return float(np.mean(v)) if v else np.nan, len(v)


def main():
    rows, aux = [], []
    for tkn in TICKERS:
        p = core.load_panel([tkn])
        tk = p.tks[0]
        for rg in core.REGIMES:
            flag = tk.flags[rg]
            _, k, nep = core.episodes(flag, 3)
            _, _, nep2 = core.episodes(flag, 2)
            _, _, nep0 = core.episodes(flag, 0)
            m = {}
            for h in (1, 5, 20):
                j = core.J_index("open", h)
                g = tk.G[flag, j]
                m[h] = float(np.nanmean(g)) if np.isfinite(g).any() else np.nan
                nv, cnt = naive_mean_g(tk.O, flag, h)
                assert (np.isnan(nv) and np.isnan(m[h])) or abs(nv - m[h]) < 1e-12, (tkn, rg, h, nv, m[h])
                assert cnt == int(np.isfinite(g).sum())
            d = pd.DatetimeIndex(tk.dates)
            rows.append(dict(
                ticker=tkn, regime=rg, n_days_total=len(flag), n_regime_days=int(flag.sum()), n_episodes=nep,
                mean_g_open_h1=m[1], mean_g_open_h5=m[5], mean_g_open_h20=m[20],
                first_date=d[0].strftime("%Y-%m-%d"), last_date=d[-1].strftime("%Y-%m-%d"),
            ))
            on = np.flatnonzero(flag)
            aux.append(dict(
                ticker=tkn, regime=rg, n_regime_days=int(flag.sum()),
                n_episodes_gap_le3=nep, n_episodes_gap_le2=nep2, n_episodes_nomerge=nep0,
                first_regime_day=d[on[0]].strftime("%Y-%m-%d") if len(on) else "",
                last_regime_day=d[on[-1]].strftime("%Y-%m-%d") if len(on) else "",
                n_trades_h1=int(np.isfinite(tk.G[flag, core.J_index("open", 1)]).sum()),
                n_trades_h5=int(np.isfinite(tk.G[flag, core.J_index("open", 5)]).sum()),
                n_trades_h20=int(np.isfinite(tk.G[flag, core.J_index("open", 20)]).sum()),
                max_k=int(k.max()),
                flag_on_last_row=bool(flag[-1]),
            ))
    df = pd.DataFrame(rows)
    df.to_csv(f"{core.OUT}/checkpoint.csv", index=False, float_format="%.10f", lineterminator="\n")
    pd.DataFrame(aux).to_csv(f"{core.OUT}/checkpoint_aux.csv", index=False, lineterminator="\n")
    pd.set_option("display.width", 250)
    print(df.to_string())
    print(pd.DataFrame(aux).to_string())


if __name__ == "__main__":
    main()
