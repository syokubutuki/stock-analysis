import csv, math, sys
D='data/'; OUT='out/check/'
def load(name):
    rows=[]
    with open(D+name+'.csv') as f:
        r=csv.DictReader(f)
        for x in r:
            rows.append((x['time'],float(x['open']),float(x['high']),float(x['low']),float(x['close'])))
    return rows

def sma(cl,n,i):
    # mean of cl[i-n+1..i]; None if unavailable
    if i-n+1<0: return None
    s=0.0
    for k in range(i-n+1,i+1): s+=cl[k]
    return s/n

def flags_at(cl,s):
    """flags using closes up to and including index s"""
    f={'D0':False,'D1':False,'D2':False,'D3':False}
    if s<0: return f
    C=cl[s]
    a20=sma(cl,20,s); a50=sma(cl,50,s); a20p=sma(cl,20,s-10) if s-10>=0 else None
    a50p=sma(cl,50,s-20) if s-20>=0 else None
    if a20 is not None and a50 is not None and a20p is not None and a50p is not None:
        d0 = C<a20 and C<a50 and a20<a20p and a50<a50p
        f['D0']=d0
        f['D3']= C<a50 and a50<a50p
        a200=sma(cl,200,s); a200p=sma(cl,200,s-20) if s-20>=0 else None
        if d0 and a200 is not None and a200p is not None:
            if a200>a200p: f['D1']=True
            else: f['D2']=True
    return f

def all_flags(rows):
    cl=[r[4] for r in rows]
    return [flags_at(cl,s) for s in range(len(rows))]   # flag at close of row s

n225=load('_N225'); n225_d0=[f['D0'] for f in all_flags(n225)]; n225_dates=[r[0] for r in n225]

def n225_d0_for(date):
    # latest N225 row with date strictly < date
    best=None
    for i in range(len(n225_dates)):
        if n225_dates[i]<date: best=i
        else: break
    return False if best is None else n225_d0[best]

import bisect
def n225_d0_fast(date):
    i=bisect.bisect_left(n225_dates,date)-1
    return False if i<0 else n225_d0[i]

def jp_flags(rows):
    fl=all_flags(rows); out=[]
    for t in range(len(rows)):
        if t==0:
            out.append({'D0':False,'D1':False,'D2':False,'D3':False,'D4':False}); continue
        f=dict(fl[t-1])
        f['D4']= f['D0'] and n225_d0_fast(rows[t][0])
        out.append(f)
    return out

REG=['D0','D1','D2','D3','D4']
TICK=['8306.T','8316.T','8411.T','1615.T']
data={}
for tk in TICK:
    rows=load(tk); data[tk]=(rows,jp_flags(rows))

# ---- long checkpoint
with open(OUT+'checkpoint_long.csv','w',newline='') as f, open(OUT+'checkpoint_long_extra.csv','w',newline='') as g:
    w=csv.writer(f); w.writerow(['ticker','regime','n_h1','mean_s_long_open_h1','mean_s_long_open_h5','mean_s_long_open_h20'])
    w2=csv.writer(g); w2.writerow(['ticker','regime','n_h1','n_h5','n_h20'])
    for tk in TICK:
        rows,fl=data[tk]; L=len(rows)
        for rg in REG:
            res={};ns={}
            for N in (1,5,20):
                s=0.0;n=0
                for t in range(L):
                    if not fl[t][rg]: continue
                    if t+N>=L: continue
                    o0=rows[t][1]; o1=rows[t+N][1]
                    if o0<=0 or o1<=0: continue
                    s+=o1/o0-1; n+=1
                res[N]=s/n if n else float('nan'); ns[N]=n
            w.writerow([tk,rg,ns[1],repr(res[1]),repr(res[5]),repr(res[20])])
            w2.writerow([tk,rg,ns[1],ns[5],ns[20]])

# ---- short-term checkpoint
def sigma20(rows,t):
    # t-1までの日次対数リターン20個 (returns ending at t-1): needs closes t-21..t-1
    if t-21<0: return None
    r=[]
    for k in range(t-20,t):
        r.append(math.log(rows[k][4]/rows[k-1][4]))
    m=sum(r)/20
    v=sum((x-m)**2 for x in r)/19
    return math.sqrt(v)

def run(side,N,rule,t,rows,variant):
    """returns (pnl, kind, tau); kind in 'tp','sl','time'"""
    sig=sigma20(rows,t)
    e=rows[t][1]
    if rule=='none': th=None; lam=None
    elif rule=='tp2pct': th=0.02; lam=None
    elif rule=='tp1sig': th=sig; lam=None
    elif rule=='tp2pct_sl1': th=0.02; lam=1
    short= side=='short'
    if th is not None:
        if short:
            tp=e*(1-th); sl=e*(1+lam*th) if lam is not None else None
        else:
            tp=e*(1+th); sl=e*(1-lam*th) if lam is not None else None
    def pnl(x): return (1-x/e) if short else (x/e-1)
    if th is not None:
        for j in range(t,t+N):   # monitored days t..t+N-1  (N=0: only t, handled below)
            pass
    days=list(range(t,t+N)) if N>=1 else [t]
    for j in days:
        O,H,L,C=rows[j][1],rows[j][2],rows[j][3],rows[j][4]
        H=max(H,O,C); L=min(L,O,C)
        if th is None: break
        if j==t:
            if short:
                if sl is not None and H>=sl: return pnl(sl),'sl',0
                if L<=tp: return pnl(tp),'tp',0
            else:
                if sl is not None and L<=sl: return pnl(sl),'sl',0
                if H>=tp: return pnl(tp),'tp',0
        else:
            if short:
                if sl is not None and O>=sl: return pnl(O),'sl',j-t
                if O<=tp: return pnl(O),'tp',j-t
                if sl is not None and H>=sl: return pnl(sl),'sl',j-t
                if L<=tp: return pnl(tp),'tp',j-t
            else:
                if sl is not None and O<=sl: return pnl(O),'sl',j-t
                if O>=tp: return pnl(O),'tp',j-t
                if sl is not None and L<=sl: return pnl(sl),'sl',j-t
                if H>=tp: return pnl(tp),'tp',j-t
    # time exit
    if N==0: return pnl(rows[t][4]),'time',0
    x=rows[t+N][1]
    kind='time'
    if variant=='B' and th is not None:
        # exit open at t+N classified as tp/sl if it is beyond a barrier
        if short:
            if sl is not None and x>=sl: kind='sl'
            elif x<=tp: kind='tp'
        else:
            if sl is not None and x<=sl: kind='sl'
            elif x>=tp: kind='tp'
    return pnl(x),kind,N

for variant,fn in (('A','checkpoint_st.csv'),('B','checkpoint_st_altB.csv')):
    with open(OUT+fn,'w',newline='') as f:
        w=csv.writer(f); w.writerow(['ticker','side','N','rule','n_trades','mean_gross_simple','tp_rate','sl_rate','mean_hold'])
        for tk in TICK[:3]:
            rows,fl=data[tk]; L=len(rows)
            for side in ('short','long'):
                for N in (0,1,3):
                    for rule in ('none','tp2pct','tp1sig','tp2pct_sl1'):
                        n=0;sp=0.0;ntp=0;nsl=0;sh=0
                        for t in range(L):
                            if not fl[t]['D0']: continue
                            if t+N>=L: continue
                            if sigma20(rows,t) is None: continue
                            p,k,tau=run(side,N,rule,t,rows,variant)
                            n+=1;sp+=p;sh+=tau
                            if k=='tp': ntp+=1
                            elif k=='sl': nsl+=1
                        w.writerow([tk,side,N,rule,n,repr(sp/n),repr(ntp/n),repr(nsl/n),repr(sh/n)])
print('done')
