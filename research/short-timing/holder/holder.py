"""SPEC3: 買い持ちの人から見た下落局面（H-1 規則の比較、H-2 分布）。本体（pandas のベクトル演算）。"""
import os
import numpy as np
import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
OUT = os.path.join(ROOT, "out", "holder")
os.makedirs(OUT, exist_ok=True)
TICKERS = ["8306.T", "8316.T", "8411.T"]
ERAS = {
    "all": (None, None),
    "e1": (None, "2012-12-31"),
    "e2": ("2013-01-01", "2019-12-31"),
    "e3": ("2020-01-01", None),
}
ANN = 245


def era_mask(dates: pd.Series, era: str) -> np.ndarray:
    lo, hi = ERAS[era]
    m = np.ones(len(dates), dtype=bool)
    if lo is not None:
        m &= (dates >= pd.Timestamp(lo)).to_numpy()
    if hi is not None:
        m &= (dates <= pd.Timestamp(hi)).to_numpy()
    return m


def load(tk: str) -> pd.DataFrame:
    p = pd.read_csv(os.path.join(ROOT, "data", f"{tk}.csv"), parse_dates=["time"])
    C = p["close"]
    s20, s50, s200 = C.rolling(20).mean(), C.rolling(50).mean(), C.rolling(200).mean()
    d0 = (C < s20) & (C < s50) & (s20 < s20.shift(10)) & (s50 < s50.shift(20))
    up = s200 > s200.shift(20)
    dn = s200 <= s200.shift(20)
    p["D0"] = d0.shift(1).fillna(False).astype(bool)
    p["D1"] = (d0 & up).shift(1).fillna(False).astype(bool)
    p["D2"] = (d0 & dn).shift(1).fillna(False).astype(bool)
    return p


def series_stats(x: np.ndarray):
    m = len(x)
    ann = x.sum() / (m / ANN)
    vol = x.std(ddof=1) * np.sqrt(ANN)
    eq = np.concatenate([[0.0], np.cumsum(x)])
    dd = (eq - np.maximum.accumulate(eq)).min()
    return ann, vol, np.exp(dd) - 1


def nw_t(d: np.ndarray, L: int = 20) -> float:
    m = len(d)
    e = d - d.mean()
    v = (e * e).sum() / m
    for l in range(1, L + 1):
        v += 2 * (1 - l / (L + 1)) * (e[l:] * e[:-l]).sum() / m
    v /= m
    return d.mean() / np.sqrt(v) if v > 0 else np.nan


def h1():
    rows = []
    for tk in TICKERS:
        p = load(tk)
        T = len(p)
        dates = p["time"].iloc[: T - 1].reset_index(drop=True)
        for ex, px in (("open", p["open"].to_numpy()), ("close", p["close"].to_numpy())):
            ret = np.log(px[1:] / px[:-1])
            for flag in ("D0", "D1", "D2"):
                F = p[flag].to_numpy()[: T - 1]
                pos = (~F).astype(float)
                sw = np.zeros(T - 1)
                sw[1:] = np.abs(np.diff(pos))
                strat = pos * ret + sw * np.log(1 - 0.0005)
                d = strat - ret
                for era in ERAS:
                    m = era_mask(dates, era)
                    n = int(m.sum())
                    if n == 0:
                        rows.append(dict(ticker=tk, flag=flag, exec=ex, era=era, n_days=0))
                        continue
                    ah, vh, dh = series_stats(ret[m])
                    ar, vr, dr = series_stats(strat[m])
                    rows.append(dict(
                        ticker=tk, flag=flag, exec=ex, era=era, n_days=n,
                        ann_hold=ah, ann_rule=ar, dd_hold=dh, dd_rule=dr, vol_hold=vh, vol_rule=vr,
                        roundtrips_per_year=sw[m].sum() / 2 / (n / ANN), time_out=F[m].mean(),
                        mean_diff_bp=d[m].mean() * 1e4, nw_t=nw_t(d[m]),
                    ))
    cols = ["ticker", "flag", "exec", "era", "n_days", "ann_hold", "ann_rule", "dd_hold", "dd_rule",
            "vol_hold", "vol_rule", "roundtrips_per_year", "time_out", "mean_diff_bp", "nw_t"]
    df = pd.DataFrame(rows)[cols]
    df.to_csv(os.path.join(OUT, "checkpoint_hold_rule.csv"), index=False)
    return df


def panel() -> pd.DataFrame:
    """建てる日ごとの r_h, w_h, vol20 を 3 銘柄ぶん積む。"""
    parts = []
    for tk in TICKERS:
        p = load(tk)
        O, C = p["open"], p["close"]
        d = pd.DataFrame({"ticker": tk, "row": np.arange(len(p)), "time": p["time"],
                          "D0": p["D0"], "D1": p["D1"], "D2": p["D2"]})
        for h in (5, 20, 60):
            d[f"r{h}"] = O.shift(-h) / O - 1
            mn = C[::-1].rolling(h).min()[::-1]  # min C[t..t+h-1]
            w = (mn / O - 1).clip(upper=0)
            d[f"w{h}"] = w.where(d[f"r{h}"].notna())
        lr = np.log(C / C.shift(1))
        v = lr[::-1].rolling(20).std(ddof=1)[::-1] * np.sqrt(ANN)  # lr[t..t+19]
        v.iloc[0] = np.nan
        d["vol20"] = v
        parts.append(d)
    return pd.concat(parts, ignore_index=True)


def groups(D: pd.DataFrame):
    return {"all": np.ones(len(D), dtype=bool), "D0": D["D0"].to_numpy(), "D1": D["D1"].to_numpy(),
            "D2": D["D2"].to_numpy(), "nonD0": ~D["D0"].to_numpy()}


def n_runs(S: pd.DataFrame) -> int:
    k = 0
    for _, g in S.groupby("ticker"):
        r = np.sort(g["row"].to_numpy())
        if len(r):
            k += 1 + int((np.diff(r) != 1).sum())
    return k


def h2(D: pd.DataFrame):
    G = groups(D)
    rows, vrows = [], []
    for gname, gm in G.items():
        for era in ERAS:
            em = era_mask(D["time"], era)
            for h in (5, 20, 60):
                S = D[gm & em & D[f"r{h}"].notna().to_numpy()]
                r, w = S[f"r{h}"].to_numpy(), S[f"w{h}"].to_numpy()
                if len(S) == 0:
                    rows.append(dict(group=gname, era=era, h=h, n=0))
                    continue
                rows.append(dict(
                    group=gname, era=era, h=h, n=len(S), n_dates=S["time"].nunique(), n_runs=n_runs(S),
                    mean_r=r.mean(), med_r=np.median(r), q05_r=np.quantile(r, .05), q25_r=np.quantile(r, .25),
                    p_r_lt_m10=(r < -0.10).mean(), med_w=np.median(w), q05_w=np.quantile(w, .05),
                    p_w_le_m10=(w <= -0.10).mean(), p_w_le_m20=(w <= -0.20).mean(),
                ))
            V = D[gm & em & D["vol20"].notna().to_numpy()]["vol20"].to_numpy()
            vrows.append(dict(group=gname, era=era, n=len(V),
                              med_vol20=np.median(V) if len(V) else np.nan,
                              q90_vol20=np.quantile(V, .9) if len(V) else np.nan))
    cols = ["group", "era", "h", "n", "n_dates", "n_runs", "mean_r", "med_r", "q05_r", "q25_r", "p_r_lt_m10",
            "med_w", "q05_w", "p_w_le_m10", "p_w_le_m20"]
    df = pd.DataFrame(rows)[cols]
    df.to_csv(os.path.join(OUT, "checkpoint_hold_dist.csv"), index=False)
    vf = pd.DataFrame(vrows)
    vf.to_csv(os.path.join(OUT, "checkpoint_hold_vol.csv"), index=False)
    return df, vf


if __name__ == "__main__":
    pd.set_option("display.width", 250, "display.max_columns", 30, "display.max_rows", 200)
    a = h1()
    D = panel()
    D.to_pickle(os.path.join(OUT, "panel.pkl"))
    b, c = h2(D)
    print(a.round(4).to_string())
    print(b.round(4).to_string())
    print(c.round(4).to_string())
