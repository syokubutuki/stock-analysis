"""SPEC4: 下落局面のうち「急落の入口」になる回を、事前に分かる指標で見分けられるか。本体。"""
import itertools
import os
import numpy as np
import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
OUT = os.path.join(ROOT, "out", "crash")
os.makedirs(OUT, exist_ok=True)
BANKS = ["8306.T", "8316.T", "8411.T"]
ANN = 245
INDS = ["dd60", "dd250", "ret5", "volr", "vol20", "above200", "k", "sync",
        "n225_d0", "n225_ret5", "n225_dd60", "vix", "vixr", "gspc_ret5", "gspc_dd60", "kre_dd60", "count"]


def read(name):
    p = pd.read_csv(os.path.join(ROOT, "data", f"{name}.csv"), parse_dates=["time"])
    return p


def d0_flags(C: pd.Series):
    """行 s の終値までで決まる D0 / D1（シフト前）。"""
    s20, s50, s200 = C.rolling(20).mean(), C.rolling(50).mean(), C.rolling(200).mean()
    d0 = (C < s20) & (C < s50) & (s20 < s20.shift(10)) & (s50 < s50.shift(20))
    d1 = d0 & (s200 > s200.shift(20))
    return d0.fillna(False), d1.fillna(False), s200


def asof_prev(dates: pd.Series, ref: pd.DataFrame, cols):
    """日付 d より厳密に小さい最新の ref 行の値を付ける。"""
    left = pd.DataFrame({"time": dates.to_numpy()})
    r = ref[["time"] + cols].sort_values("time")
    m = pd.merge_asof(left, r, on="time", allow_exact_matches=False, direction="backward")
    return m[cols]


def market_tables():
    n = read("_N225")
    C = n["close"]
    d0, _, _ = d0_flags(C)
    n225 = pd.DataFrame({"time": n["time"], "n225_d0": d0.astype(float),
                         "n225_ret5": C / C.shift(5) - 1,
                         "n225_dd60": C / C.rolling(60).max() - 1})
    v = read("_VIX")
    V = v["close"]
    vix = pd.DataFrame({"time": v["time"], "vix": V, "vixr": V / V.rolling(20).mean()})
    g = read("_GSPC")
    G = g["close"]
    gs = pd.DataFrame({"time": g["time"], "gspc_ret5": G / G.shift(5) - 1, "gspc_dd60": G / G.rolling(60).max() - 1})
    k = read("KRE")
    K = k["close"]
    kre = pd.DataFrame({"time": k["time"], "kre_dd60": K / K.rolling(60).max() - 1})
    return n225, vix, gs, kre


def episode_k(flag: np.ndarray) -> np.ndarray:
    """D0 エピソードの経過日数（消灯 3 営業日以内の再点灯は同じエピソード）。フラグの立っていない日は NaN。"""
    T = len(flag)
    k = np.full(T, np.nan)
    start, last_on = None, None
    for t in range(T):
        if flag[t]:
            if start is None or (t - last_on - 1) > 3:
                start = t
            last_on = t
            k[t] = t - start + 1
    return k


def build_panel() -> pd.DataFrame:
    n225, vix, gs, kre = market_tables()
    raw = {tk: read(tk) for tk in BANKS}
    flags = {}
    for tk, p in raw.items():
        d0, d1, s200 = d0_flags(p["close"])
        p["D0"] = d0.shift(1).fillna(False).astype(bool)
        p["D1"] = d1.shift(1).fillna(False).astype(bool)
        p["s200"] = s200
        flags[tk] = p.set_index("time")["D0"]
    sync = pd.concat(flags, axis=1).fillna(False).astype(int).sum(axis=1)
    parts = []
    for tk, p in raw.items():
        O, C = p["open"], p["close"]
        lr = np.log(C / C.shift(1))
        d = pd.DataFrame({"ticker": tk, "row": np.arange(len(p)), "time": p["time"], "D0": p["D0"], "D1": p["D1"]})
        Cp = C.shift(1)  # C[t-1]
        d["dd60"] = Cp / C.rolling(60).max().shift(1) - 1
        d["dd250"] = Cp / C.rolling(250).max().shift(1) - 1
        d["ret5"] = Cp / C.shift(6) - 1
        d["volr"] = lr.rolling(5).std(ddof=1).shift(1) / lr.rolling(60).std(ddof=1).shift(1)
        d["vol20"] = lr.rolling(20).std(ddof=1).shift(1) * np.sqrt(ANN)
        d["above200"] = Cp / p["s200"].shift(1) - 1
        d["k"] = episode_k(p["D0"].to_numpy())
        d["sync"] = sync.reindex(p["time"]).to_numpy().astype(float)
        for ref, cols in ((n225, ["n225_d0", "n225_ret5", "n225_dd60"]), (vix, ["vix", "vixr"]),
                          (gs, ["gspc_ret5", "gspc_dd60"]), (kre, ["kre_dd60"])):
            a = asof_prev(p["time"], ref, cols)
            for c in cols:
                d[c] = a[c].to_numpy()
        d["s1"] = d["vixr"] > 1.25
        d["s2"] = d["volr"] > 1.8
        d["s3"] = d["dd60"] < -0.12
        d["s4"] = d["kre_dd60"] < -0.12
        d["count"] = d[["s1", "s2", "s3", "s4"]].sum(axis=1).astype(float)
        d["alarm"] = d["count"] >= 2
        d["r20"] = O.shift(-20) / O - 1
        mn = C[::-1].rolling(20).min()[::-1]
        d["w20"] = (mn / O - 1).clip(upper=0).where(d["r20"].notna())
        parts.append(d)
    return pd.concat(parts, ignore_index=True)


def clusters(D: pd.DataFrame, uni: str) -> pd.DataFrame:
    cal = np.sort(D["time"].unique())
    on_dates = set(D.loc[D[uni], "time"].unique())
    A = np.array([d in on_dates for d in cal])
    spans, start, last = [], None, None
    for i, a in enumerate(A):
        if a:
            if start is None:
                start = i
            elif i - last - 1 > 3:
                spans.append((start, last))
                start = i
            last = i
    if start is not None:
        spans.append((start, last))
    rows = []
    U = D[D[uni]]
    for no, (a, b) in enumerate(spans, 1):
        S = U[(U["time"] >= cal[a]) & (U["time"] <= cal[b])]
        v = S[S["w20"].notna()]
        E = S[S["time"] == cal[a]]
        al = S[S["alarm"]]
        r = dict(universe=uni, cluster_no=no, start=pd.Timestamp(cal[a]).date().isoformat(),
                 end=pd.Timestamp(cal[b]).date().isoformat(), n_rows=len(S), n_valid_w20=len(v),
                 crash20=int((v["w20"] <= -0.20).any()) if len(v) else np.nan,
                 crash10=int((v["w20"] <= -0.10).any()) if len(v) else np.nan,
                 min_w20=v["w20"].min() if len(v) else np.nan)
        for c in INDS:
            r["entry_" + c] = E[c].mean()  # NaN は除いて平均、全部 NaN なら NaN
        r["n_alarm_rows"] = len(al)
        r["first_alarm_date"] = al["time"].min().date().isoformat() if len(al) else ""
        rows.append(r)
    return pd.DataFrame(rows)


def stress_vec(x: np.ndarray, direction: str) -> np.ndarray:
    s = x if direction == "hi" else -x
    return np.where(np.isnan(s), -np.inf, s)


def fa_auc(s: np.ndarray, pos: np.ndarray):
    """s: 高いほど警戒。pos: 急落の塊。fa = 急落の塊を全部拾う閾値で一緒に拾う非急落の塊の数。"""
    sp, sn = s[pos], s[~pos]
    fa = int((sn >= sp.min()).sum())
    gt = (sp[:, None] > sn[None, :]).sum()
    eq = (sp[:, None] == sn[None, :]).sum()
    return fa, (gt + 0.5 * eq) / (len(sp) * len(sn))


def rank_table(CL: pd.DataFrame):
    rows, nulls = [], []
    rng = np.random.default_rng(20261126)
    for uni in ("D1", "D0"):
        for tgt in ("crash20", "crash10"):
            E = CL[(CL["universe"] == uni) & CL[tgt].notna()].reset_index(drop=True)
            pos = E[tgt].to_numpy() == 1
            M, c = len(E), int(pos.sum())
            S = {}
            for ind in INDS:
                for direction in ("hi", "lo"):
                    s = stress_vec(E["entry_" + ind].to_numpy(dtype=float), direction)
                    S[(ind, direction)] = s
                    fa, auc = fa_auc(s, pos)
                    rows.append(dict(universe=uni, target=tgt, indicator=ind, direction=direction,
                                     M=M, n_crash=c, fa_all=fa, auc=auc))
            obs = [r for r in rows if r["universe"] == uni and r["target"] == tgt]
            obs_fa = min(r["fa_all"] for r in obs)
            obs_auc = max(r["auc"] for r in obs)
            mats = list(S.values())
            if c == 2:
                subsets = list(itertools.combinations(range(M), 2))
                kind = "exact"
            else:
                subsets = [tuple(rng.choice(M, size=c, replace=False)) for _ in range(5000)]
                kind = "mc5000"
            n_fa = n_auc = 0
            for sub in subsets:
                pp = np.zeros(M, dtype=bool)
                pp[list(sub)] = True
                best_fa, best_auc = M, 0.0
                for s in mats:
                    fa, auc = fa_auc(s, pp)
                    best_fa = min(best_fa, fa)
                    best_auc = max(best_auc, auc)
                n_fa += best_fa <= obs_fa
                n_auc += best_auc >= obs_auc - 1e-12
            nulls.append(dict(universe=uni, target=tgt, M=M, n_crash=c, n_indicator_dirs=len(mats), null=kind,
                              n_subsets=len(subsets), obs_min_fa=obs_fa, p_min_fa=n_fa / len(subsets),
                              obs_max_auc=obs_auc, p_max_auc=n_auc / len(subsets)))
    return pd.DataFrame(rows), pd.DataFrame(nulls)


def alarm_table(D: pd.DataFrame):
    rows = []
    for uni in ("D1", "D0"):
        U = D[D[uni] & D["r20"].notna()]
        groups = {"all": np.ones(len(U), dtype=bool), "alarm1": U["alarm"].to_numpy(), "alarm0": ~U["alarm"].to_numpy()}
        for s in ("s1", "s2", "s3", "s4"):
            groups[s + "_on"] = U[s].to_numpy()
        for g, m in groups.items():
            S = U[m]
            rows.append(dict(universe=uni, group=g, n=len(S), n_dates=S["time"].nunique(),
                             mean_r20=S["r20"].mean(), med_r20=S["r20"].median(),
                             p_w10=(S["w20"] <= -0.10).mean(), p_w20=(S["w20"] <= -0.20).mean()))
    return pd.DataFrame(rows)


def row_checkpoint(D: pd.DataFrame):
    rows = []
    for tk in BANKS:
        for uni in ("D1", "D0"):
            S = D[(D["ticker"] == tk) & D[uni]]
            for c in INDS + ["s1", "s2", "s3", "s4", "alarm"]:
                x = S[c].astype(float)
                rows.append(dict(ticker=tk, universe=uni, indicator=c, n_rows=len(S), n_valid=int(x.notna().sum()), sum=x.sum()))
    return pd.DataFrame(rows)


def after_alarm(D: pd.DataFrame, CL: pd.DataFrame) -> pd.DataFrame:
    """count >= m の点いた塊ごとに、各銘柄の最初の点灯行から先の 20 日（銘柄平均）。"""
    rows = []
    for uni in ("D1", "D0"):
        U = D[D[uni]]
        for m in (2, 3):
            for _, c in CL[CL["universe"] == uni].iterrows():
                S = U[(U["time"] >= c["start"]) & (U["time"] <= c["end"]) & (U["count"] >= m)]
                if len(S) == 0:
                    continue
                f = S.sort_values("time").groupby("ticker").head(1)
                rows.append(dict(universe=uni, m=m, cluster_no=c["cluster_no"], start=c["start"],
                                 first_date=S["time"].min().date().isoformat(),
                                 crash20=c["crash20"], crash10=c["crash10"], n_tk=len(f),
                                 dd60_at=f["dd60"].mean(), r20=f["r20"].mean(), w20=f["w20"].mean()))
    return pd.DataFrame(rows)


def hyper_p(M, K, n, x):
    from math import comb
    return sum(comb(K, i) * comb(M - K, n - i) for i in range(x, min(n, K) + 1)) / comb(M, n)


def sweep(D: pd.DataFrame, CL: pd.DataFrame) -> pd.DataFrame:
    rules = {"s1": D["s1"], "s2": D["s2"], "s3": D["s3"], "s4": D["s4"]}
    for m in (1, 2, 3, 4):
        rules[f"count{m}"] = D["count"] >= m
    rows = []
    for uni in ("D1", "D0"):
        U = D[D[uni]]
        E = CL[(CL["universe"] == uni) & CL["crash20"].notna()]
        for name, on in rules.items():
            on_u = on[U.index].to_numpy()
            hit = []
            for _, c in E.iterrows():
                m = ((U["time"] >= c["start"]) & (U["time"] <= c["end"])).to_numpy()
                hit.append(bool((on_u & m).any()))
            hit = np.array(hit)
            V = U[U["r20"].notna().to_numpy()]
            von = on[V.index].to_numpy()
            for tgt in ("crash20", "crash10"):
                pos = E[tgt].to_numpy() == 1
                M, K, n, x = len(E), int(hit.sum()), int(pos.sum()), int((hit & pos).sum())
                thr = -0.20 if tgt == "crash20" else -0.10
                rows.append(dict(universe=uni, target=tgt, rule=name, M=M, n_crash=n, n_rule_clusters=K, crash_caught=x,
                                 false_alarm_clusters=K - x, hyper_p=hyper_p(M, K, n, x),
                                 n_rows_on=int(von.sum()), n_rows_off=int((~von).sum()),
                                 p_on=(V["w20"][von] <= thr).mean() if von.any() else np.nan,
                                 p_off=(V["w20"][~von] <= thr).mean() if (~von).any() else np.nan,
                                 mean_r20_on=V["r20"][von].mean() if von.any() else np.nan,
                                 mean_r20_off=V["r20"][~von].mean() if (~von).any() else np.nan))
    return pd.DataFrame(rows)


if __name__ == "__main__":
    pd.set_option("display.width", 250, "display.max_columns", 40, "display.max_rows", 300)
    D = build_panel()
    D.to_pickle(os.path.join(OUT, "panel.pkl"))
    CL = pd.concat([clusters(D, "D1"), clusters(D, "D0")], ignore_index=True)
    CL.to_csv(os.path.join(OUT, "checkpoint_clusters.csv"), index=False)
    RK, NU = rank_table(CL)
    RK.to_csv(os.path.join(OUT, "checkpoint_rank.csv"), index=False)
    NU.to_csv(os.path.join(OUT, "checkpoint_null.csv"), index=False)
    AL = alarm_table(D)
    AL.to_csv(os.path.join(OUT, "checkpoint_alarm.csv"), index=False)
    row_checkpoint(D).to_csv(os.path.join(OUT, "checkpoint_rows.csv"), index=False)
    AA = after_alarm(D, CL)
    AA.to_csv(os.path.join(OUT, "checkpoint_after_alarm.csv"), index=False)
    SW = sweep(D, CL)
    SW.to_csv(os.path.join(OUT, "checkpoint_sweep.csv"), index=False)
    print(SW.round(4).to_string())
    c1 = CL[CL.universe == "D1"]
    print(c1[["cluster_no", "start", "end", "n_rows", "n_valid_w20", "crash20", "crash10", "min_w20", "n_alarm_rows", "first_alarm_date"]].round(3).to_string())
    print(NU.round(4).to_string())
    print(RK[(RK.universe == "D1") & (RK.target == "crash20")].sort_values("fa_all").round(3).to_string())
    print(AL.round(4).to_string())
