import pandas as pd, numpy as np, os
D="research/short-timing/data"; O="research/bank-derisk/data_max"
names=["8306.T","8316.T","8411.T","1615.T","1306.T","_N225","_GSPC","KRE","_VIX"]
df={n:pd.read_csv(f"{D}/{n}.csv") for n in names}
for n,d in df.items():
    r=np.log(d.close).diff(); bad=d[(r.abs()>0.15)]
    ohlc=((d.high<d[["open","close"]].max(axis=1)*(1-1e-9))|(d.low>d[["open","close"]].min(axis=1)*(1+1e-9))).sum()
    print(n,len(d),d.time.iloc[0],d.time.iloc[-1],"nan",d.isna().sum().sum(),"vol0",(d.volume==0).sum(),"ohlcviol",ohlc,"dup",d.time.duplicated().sum())
    for i in bad.index: print("   big",d.time[i],round(r[i],4))
    # ohlc viol detail
    if ohlc: 
        v=d[((d.high<d[["open","close"]].max(axis=1)*(1-1e-9))|(d.low>d[["open","close"]].min(axis=1)*(1+1e-9)))]
        print("   viol dates",list(v.time[:8]))
jp=["8306.T","8316.T","8411.T","1615.T","1306.T","_N225"]
sets={n:set(df[n].time) for n in jp}
for n in jp:
    s=sets[n]; start=df[n].time.iloc[0]
    others=set().union(*[sets[m] for m in jp if m!=n])
    miss=sorted(d for d in others if d>=start and d not in s)
    print("missing in",n,len(miss),miss[:40])
print("N225 2026-11-24:", "2026-11-24" in sets["_N225"], "; last 3 N225", list(df["_N225"].time[-3:]))
for n in names:
    a=df[n]; 
    p=f"{O}/{n}.csv"
    if not os.path.exists(p): continue
    b=pd.read_csv(p); m=a.merge(b,on="time",suffixes=("","_o")); ra=m.close/m.close_o
    print("cmp",n,len(m),"ratio min/med/max",round(ra.min(),4),round(ra.median(),4),round(ra.max(),4),"yearly med:",
          {y:round(float(g.median()),4) for y,g in ra.groupby(m.time.str[:4]) if y in("2000","2005","2010","2015","2020","2025","2026")})
    print("   ndates new-only(<=2026-10-14):",len(set(a.time[a.time<="2026-10-14"])-set(b.time)),"old-only:",len(set(b.time)-set(a.time)))
