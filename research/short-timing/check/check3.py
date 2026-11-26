import csv, math
import numpy as np

TICKERS = ["8306.T", "8316.T", "8411.T"]
ERAS = ["e1", "e2", "e3", "all"]


def era_of(d):
    return {"e1": d <= "2012-12-31", "e2": "2013-01-01" <= d <= "2019-12-31", "e3": d >= "2020-01-01", "all": True}


def load(tk):
    D, O, C = [], [], []
    with open("data/%s.csv" % tk, encoding="utf-8") as f:
        r = csv.reader(f)
        next(r)
        for row in r:
            D.append(row[0])
            O.append(float(row[1]))
            C.append(float(row[4]))
    return D, O, C


def sma(C, i, n):  # mean of C[i-n+1..i]; None if unavailable
    if i - n + 1 < 0 or i < 0:
        return None
    s = 0.0
    for k in range(i - n + 1, i + 1):
        s += C[k]
    return s / n


def flags(C):
    T = len(C)
    D0 = [False] * T
    D1 = [False] * T
    D2 = [False] * T
    for t in range(1, T):
        i = t - 1
        s20 = sma(C, i, 20)
        s50 = sma(C, i, 50)
        s20b = sma(C, i - 10, 20)
        s50b = sma(C, i - 20, 50)
        if None in (s20, s50, s20b, s50b):
            continue
        if C[i] < s20 and C[i] < s50 and s20 < s20b and s50 < s50b:
            D0[t] = True
            s200 = sma(C, i, 200)
            s200b = sma(C, i - 20, 200)
            if s200 is None or s200b is None:
                continue
            if s200 > s200b:
                D1[t] = True
            else:
                D2[t] = True
    return {"D0": D0, "D1": D1, "D2": D2}


def maxdd(x):
    eq = 0.0
    peak = 0.0
    dd = 0.0
    for v in x:
        eq += v
        if eq > peak:
            peak = eq
        if eq - peak < dd:
            dd = eq - peak
    return math.exp(dd) - 1


def ann(x):
    return sum(x) / (len(x) / 245.0)


def vol(x):
    return float(np.std(np.array(x), ddof=1)) * math.sqrt(245)


def nw(d):
    m = len(d)
    if m < 2:
        return None
    dbar = sum(d) / m

    def g(l):
        s = 0.0
        for t in range(l, m):
            s += (d[t] - dbar) * (d[t - l] - dbar)
        return s / m
    v = g(0)
    for l in range(1, 21):
        v += 2 * (1 - l / 21.0) * g(l)
    V = v / m
    if V <= 0:
        return None
    return dbar / math.sqrt(V)


data = {tk: load(tk) for tk in TICKERS}
FL = {tk: flags(data[tk][2]) for tk in TICKERS}

# ---- H-1
rows = []
COST = math.log(1 - 0.0005)
for tk in TICKERS:
    D, O, C = data[tk]
    T = len(C)
    for fl in ["D0", "D1", "D2"]:
        F = FL[tk][fl]
        for ex in ["open", "close"]:
            P = O if ex == "open" else C
            n = T - 1
            ret = [math.log(P[t + 1] / P[t]) for t in range(n)]
            pos = [0 if F[t] else 1 for t in range(n)]
            sw = [0] * n
            for t in range(1, n):
                sw[t] = abs(pos[t] - pos[t - 1])
            strat = [pos[t] * ret[t] + sw[t] * COST for t in range(n)]
            dif = [strat[t] - ret[t] for t in range(n)]
            for era in ERAS:
                idx = [t for t in range(n) if era_of(D[t])[era]]
                m = len(idx)
                key = [tk, fl, ex, era, m]
                if m == 0:
                    rows.append(key + [""] * 10)
                    continue
                xh = [ret[t] for t in idx]
                xs = [strat[t] for t in idx]
                dd_ = [dif[t] for t in idx]
                swsum = sum(sw[t] for t in idx)
                tout = sum(1 for t in idx if F[t]) / m
                nwt = nw(dd_)
                if m >= 2:
                    vh, vs = vol(xh), vol(xs)
                else:
                    vh = vs = None
                rows.append(key + [repr(ann(xh)), repr(ann(xs)), repr(maxdd(xh)), repr(maxdd(xs)),
                                   "" if vh is None else repr(vh), "" if vs is None else repr(vs),
                                   repr(swsum / 2 / (m / 245.0)), repr(tout), repr(sum(dd_) / m * 10000),
                                   "" if nwt is None else repr(nwt)])
with open("out/check/checkpoint_hold_rule.csv", "w", encoding="utf-8", newline="") as f:
    w = csv.writer(f)
    w.writerow("ticker,flag,exec,era,n_days,ann_hold,ann_rule,dd_hold,dd_rule,vol_hold,vol_rule,roundtrips_per_year,time_out,mean_diff_bp,nw_t".split(","))
    w.writerows(rows)
print("rule", len(rows))

# ---- H-2
GROUPS = ["all", "D0", "D1", "D2", "nonD0"]


def ingroup(g, tk, t):
    if g == "all":
        return True
    if g == "nonD0":
        return not FL[tk]["D0"][t]
    return FL[tk][g][t]


def runs(rowsidx):
    rowsidx = sorted(rowsidx)
    c = 0
    prev = None
    for r in rowsidx:
        if prev is None or r != prev + 1:
            c += 1
        prev = r
    return c


def q(a, p):
    return float(np.quantile(np.array(a), p))


out = []
for g in GROUPS:
    for era in ERAS:
        for h in [5, 20, 60]:
            R = []
            W = []
            dates = set()
            nr = 0
            for tk in TICKERS:
                D, O, C = data[tk]
                T = len(C)
                ok = []
                for t in range(T):
                    if t + h > T - 1:
                        continue
                    if not ingroup(g, tk, t) or not era_of(D[t])[era]:
                        continue
                    ok.append(t)
                    dates.add(D[t])
                    R.append(O[t + h] / O[t] - 1)
                    lo = min(C[j] for j in range(t, t + h))
                    W.append(min(0.0, lo / O[t] - 1))
                nr += runs(ok)
            n = len(R)
            if n == 0:
                out.append([g, era, h, 0, 0, 0] + [""] * 9)
                continue
            out.append([g, era, h, n, len(dates), nr, repr(sum(R) / n), repr(q(R, .5)), repr(q(R, .05)), repr(q(R, .25)),
                        repr(sum(1 for r in R if r < -0.10) / n), repr(q(W, .5)), repr(q(W, .05)),
                        repr(sum(1 for w_ in W if w_ <= -0.10) / n), repr(sum(1 for w_ in W if w_ <= -0.20) / n)])
with open("out/check/checkpoint_hold_dist.csv", "w", encoding="utf-8", newline="") as f:
    w = csv.writer(f)
    w.writerow("group,era,h,n,n_dates,n_runs,mean_r,med_r,q05_r,q25_r,p_r_lt_m10,med_w,q05_w,p_w_le_m10,p_w_le_m20".split(","))
    w.writerows(out)
print("dist", len(out))

# ---- vol
out = []
for g in GROUPS:
    for era in ERAS:
        V = []
        for tk in TICKERS:
            D, O, C = data[tk]
            T = len(C)
            lr = [None] + [math.log(C[j] / C[j - 1]) for j in range(1, T)]
            for t in range(1, T):
                if t + 19 > T - 1:
                    continue
                if not ingroup(g, tk, t) or not era_of(D[t])[era]:
                    continue
                V.append(float(np.std(np.array(lr[t:t + 20]), ddof=1)) * math.sqrt(245))
        if not V:
            out.append([g, era, 0, "", ""])
        else:
            out.append([g, era, len(V), repr(q(V, .5)), repr(q(V, .9))])
with open("out/check/checkpoint_hold_vol.csv", "w", encoding="utf-8", newline="") as f:
    w = csv.writer(f)
    w.writerow("group,era,n,med_vol20,q90_vol20".split(","))
    w.writerows(out)
print("vol", len(out))
