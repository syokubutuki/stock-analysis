"""SPEC2 §A 突き合わせ用 checkpoint_long.csv。各銘柄は自分の CSV の全行をそのまま使う（共通カレンダーに揃えない）。

列: ticker,regime,n_h1,mean_s_long_open_h1,mean_s_long_open_h5,mean_s_long_open_h20
  mean_s_long_open_hN = 局面日すべてを始値で買い N 営業日後の始値で売る粗い実損益 P_exit/P_entry − 1 の単純平均
  （重なり可、返済日がデータ末尾を超える取引は除外）。n_h1 = h=1 の取引数。

core.py の行列（Tk.S）とは別に、CSV の生の始値で素朴なループでも計算して自己検算する。
1615.T の 2009-07-09 は始値 0（配信元の欠陥）。core は終値で代用しているので、その日が建値・返済値になる取引が
対象に含まれるかどうかを確認して出力する。
"""
import numpy as np
import pandas as pd

import core

TICKERS = ["8306.T", "8316.T", "8411.T", "1615.T"]


def naive_mean_s(O, flag, h):
    T = len(O)
    v = []
    for t in range(T):
        if flag[t] and t + h <= T - 1:
            v.append(O[t + h] / O[t] - 1)
    return (float(np.mean(v)) if v else np.nan), len(v)


def main():
    rows, aux = [], []
    for tkn in TICKERS:
        raw = core.load_csv(tkn)
        O_raw = raw["open"].values.astype(float)
        p = core.load_panel([tkn])
        tk = p.tks[0]
        assert len(O_raw) == len(tk.O)
        zero_open = np.flatnonzero(O_raw <= 0)
        for rg in core.REGIMES:
            flag = tk.flags[rg]
            m, n = {}, {}
            touch = 0
            for h in (1, 5, 20):
                j = core.J_index("open", h)
                s = tk.S[flag, j]
                m[h] = float(np.nanmean(s)) if np.isfinite(s).any() else np.nan
                n[h] = int(np.isfinite(s).sum())
                with np.errstate(divide="ignore", invalid="ignore"):
                    nv, cnt = naive_mean_s(O_raw, flag, h)
                assert cnt == n[h], (tkn, rg, h, cnt, n[h])
                on = np.flatnonzero(flag)
                on = on[on + h <= len(O_raw) - 1]
                th = int(np.isin(on, zero_open).sum() + np.isin(on + h, zero_open).sum())
                touch += th
                if th == 0:
                    assert abs(nv - m[h]) < 1e-12, (tkn, rg, h, nv, m[h])
                    # 売りとの恒等式: 買いの粗 simple = −売りの粗 simple（売り側は 1 − P_exit/P_entry）
                    short_s = 1 - O_raw[on + h] / O_raw[on]
                    assert abs(-short_s.mean() - m[h]) < 1e-12
            rows.append(dict(ticker=tkn, regime=rg, n_h1=n[1], mean_s_long_open_h1=m[1],
                             mean_s_long_open_h5=m[5], mean_s_long_open_h20=m[20]))
            aux.append(dict(ticker=tkn, regime=rg, n_regime_days=int(flag.sum()), n_h5=n[5], n_h20=n[20],
                            trades_touching_zero_open=touch,
                            mean_g_long_open_h1=float(np.nanmean(tk.G[flag, core.J_index("open", 1)])),
                            mean_g_long_open_h5=float(np.nanmean(tk.G[flag, core.J_index("open", 5)])),
                            mean_g_long_open_h20=float(np.nanmean(tk.G[flag, core.J_index("open", 20)])),
                            flag_on_last_row=bool(flag[-1])))
    df = pd.DataFrame(rows)
    df.to_csv(f"{core.OUT}/checkpoint_long.csv", index=False, float_format="%.10f", lineterminator="\n")
    pd.DataFrame(aux).to_csv(f"{core.OUT}/checkpoint_long_aux.csv", index=False, float_format="%.10f", lineterminator="\n")
    pd.set_option("display.width", 250)
    print(df.to_string())
    print(pd.DataFrame(aux).to_string())


if __name__ == "__main__":
    main()
