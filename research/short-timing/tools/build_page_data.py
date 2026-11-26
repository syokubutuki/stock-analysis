"""説明ページ（out/page/index.html）用のデータを書き出す。

- prices.json  : [ticker, date, open, high, low, close, flag] を1行1レコード
- runs.json    : 「判定が続いた区間」1本ごとの記録（エンジンの X2 取引表から作る）
- nightday.json: 夜間/日中/両方の売りの累積損益（3社平均、対数%、全部の日と下落局面の日だけ）
"""
import json
import numpy as np
import pandas as pd

B = "research/short-timing"
OUT = f"{B}/out/page"
TK = ["8306.T", "8316.T", "8411.T"]

price_rows, runs, nd = [], [], []
for tk in TK:
    p = pd.read_csv(f"{B}/data/{tk}.csv", parse_dates=["time"]).set_index("time")
    C = p.close
    s20, s50 = C.rolling(20).mean(), C.rolling(50).mean()
    c1, c2, c3, c4 = C < s20, C < s50, s20 < s20.shift(10), s50 < s50.shift(20)
    flag = (c1 & c2 & c3 & c4).shift(1).fillna(False).astype(bool)   # 行 t の判定は t-1 の終値で決まる

    x = pd.read_csv(f"{B}/out/engine/trades/X2_{tk}_D0.csv", parse_dates=["entry_date", "exit_date"])
    assert (x.hold < 60).all()
    x["s"] = 1 - np.exp(-x.g)
    # エンジンの局面日（決済できた分）は、ここで作り直した判定に含まれているはず
    missing = [d for d in x.entry_date if not flag[d]]
    print(tk, "flag days", int(flag.sum()), "engine entries", len(x), "engine entries not flagged here", len(missing))

    for d, r in p.iterrows():
        price_rows.append([tk, d.strftime("%Y-%m-%d"), round(r.open, 2), round(r.high, 2), round(r.low, 2), round(r.close, 2), int(flag[d])])

    idx = p.index
    for ex, t in x.groupby("exit_date"):
        a = t.entry_date.min()
        prev = idx[idx.get_loc(ex) - 1]
        seg = p.loc[a:prev]
        why = [name for name, c in [("c20", c1), ("c50", c2), ("s20", c3), ("s50", c4)] if not c[prev]]
        runs.append(dict(
            t=tk, s=a.strftime("%Y-%m-%d"), p=prev.strftime("%Y-%m-%d"), x=ex.strftime("%Y-%m-%d"), n=len(t),
            oin=round(p.open[a], 2), lc=round(seg.close.min(), 2), ld=seg.close.idxmin().strftime("%Y-%m-%d"),
            cp=round(C[prev], 2), s20=round(s20[prev], 2), s50=round(s50[prev], 2), why=why,
            oout=round(p.open[ex], 2), fs=round(100 * t.s.iloc[0], 2), ms=round(100 * t.s.mean(), 2), w=int((t.s > 0).sum()),
        ))

    d = pd.DataFrame({"on": -np.log(p.open / C.shift(1)), "id": -np.log(p.close / p.open), "f": flag}).dropna()
    d["tk"] = tk
    nd.append(d.reset_index())

D = pd.concat(nd)
D["cc"] = D.on + D["id"]
dates = D.groupby("time")["on"].mean().index
allm = D.groupby("time")[["on", "id", "cc"]].mean().reindex(dates).fillna(0).cumsum() * 100
regm = D[D.f].groupby("time")[["on", "id", "cc"]].mean().reindex(dates).fillna(0).cumsum() * 100
nd_rows = [[d.strftime("%Y-%m-%d")] + [round(v, 2) for v in list(allm.loc[d]) + list(regm.loc[d])] for d in dates]


def dump(name, rows):
    with open(f"{OUT}/{name}", "w", encoding="utf-8", newline="\n") as f:
        f.write("[\n" + ",\n".join(json.dumps(r, ensure_ascii=False, separators=(",", ":")) for r in rows) + "\n]\n")
    print(name, len(rows), "records")


import os
os.makedirs(OUT, exist_ok=True)
dump("prices.json", price_rows)
dump("runs.json", runs)
dump("nightday.json", nd_rows)

R = pd.DataFrame(runs)
print("runs", len(R), "c20 in why", R.why.apply(lambda w: "c20" in w).sum(), "mean of run means", R.ms.mean())
print("final all:", allm.iloc[-1].round(1).to_dict(), "regime:", regm.iloc[-1].round(1).to_dict())
