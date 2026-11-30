import csv, math, bisect, os, itertools
import numpy as np

BASE = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
DATA = os.path.join(BASE, 'data')
OUT = os.path.join(BASE, 'out', 'check4')
os.makedirs(OUT, exist_ok=True)

def load(name):
    dates, O, C = [], [], []
    H, L = [], []
    with open(os.path.join(DATA, name), encoding='utf-8') as f:
        for r in csv.DictReader(f):
            dates.append(r['time'][:10]); O.append(float(r['open'])); C.append(float(r['close']))
    return dates, np.array(O), np.array(C)

def sma(C, s, n):
    # mean of C[s-n+1..s]; None if unavailable
    if s - n + 1 < 0 or s < 0: return None
    return float(np.mean(C[s - n + 1:s + 1]))

def d0_at(C, s):
    """D0 condition evaluated with closes up to row s. returns (d0, d1)"""
    if s < 0: return False, False
    a = sma(C, s, 20); b = sma(C, s, 50)
    a10 = sma(C, s - 10, 20); b20 = sma(C, s - 20, 50)
    if None in (a, b, a10, b20): return False, False
    d0 = bool(C[s] < a and C[s] < b and a < a10 and b < b20)
    s200 = sma(C, s, 200); s200p = sma(C, s - 20, 200)
    d1 = bool(d0 and s200 is not None and s200p is not None and s200 > s200p)
    return d0, d1

TICK = ['8306.T', '8316.T', '8411.T']
mk = {}
for nm, fn in [('n225', '_N225.csv'), ('vix', '_VIX.csv'), ('gspc', '_GSPC.csv'), ('kre', 'KRE.csv')]:
    mk[nm] = load(fn)

def mkrow(nm, d):
    dates = mk[nm][0]
    return bisect.bisect_left(dates, d) - 1  # latest strictly smaller date; -1 if none

NAN = None
IND = ['dd60', 'dd250', 'ret5', 'volr', 'vol20', 'above200', 'k', 'sync', 'n225_d0', 'n225_ret5', 'n225_dd60',
       'vix', 'vixr', 'gspc_ret5', 'gspc_dd60', 'kre_dd60', 'count']

# per-ticker data
data = {}
for tk in TICK:
    dates, O, C = load(tk + '.csv')
    T = len(dates)
    lr = [None] + [math.log(C[j] / C[j - 1]) for j in range(1, T)]
    d0 = [False] * T; d1 = [False] * T
    for t in range(1, T):
        d0[t], d1[t] = d0_at(C, t - 1)
    data[tk] = dict(dates=dates, O=O, C=C, T=T, lr=lr, d0=d0, d1=d1)

# sync: per date
d0count = {}
for tk in TICK:
    D = data[tk]
    for t in range(D['T']):
        if D['d0'][t]:
            d0count[D['dates'][t]] = d0count.get(D['dates'][t], 0) + 1

# n225 d0 by row
n225C = mk['n225'][2]
n225d0 = [d0_at(n225C, u)[0] for u in range(len(n225C))]

def sd(vals):
    return float(np.std(np.array(vals), ddof=1))

for tk in TICK:
    D = data[tk]; C = D['C']; O = D['O']; lr = D['lr']; T = D['T']; dates = D['dates']
    rows = []
    # episode k
    kk = [None] * T
    prev = None; start = None
    for t in range(T):
        if D['d0'][t]:
            if prev is not None and t - prev - 1 <= 3:
                pass
            else:
                start = t
            kk[t] = t - start + 1
            prev = t
    for t in range(T):
        r = {k: None for k in IND}
        if t >= 1:
            if t - 60 >= 0:
                r['dd60'] = float(C[t - 1] / np.max(C[t - 60:t]) - 1)
            if t - 250 >= 0:
                r['dd250'] = float(C[t - 1] / np.max(C[t - 250:t]) - 1)
            if t - 6 >= 0:
                r['ret5'] = float(C[t - 1] / C[t - 6] - 1)
            if t - 60 >= 1:
                r['volr'] = sd(lr[t - 5:t]) / sd(lr[t - 60:t])
            if t - 20 >= 1:
                r['vol20'] = sd(lr[t - 20:t]) * math.sqrt(245)
            if t - 1 >= 199:
                r['above200'] = float(C[t - 1] / np.mean(C[t - 200:t]) - 1)
        r['k'] = kk[t]
        r['sync'] = d0count.get(dates[t], 0)
        d = dates[t]
        u = mkrow('n225', d)
        if u >= 0:
            c = mk['n225'][2]
            r['n225_d0'] = 1 if n225d0[u] else 0
            if u - 5 >= 0: r['n225_ret5'] = float(c[u] / c[u - 5] - 1)
            if u - 59 >= 0: r['n225_dd60'] = float(c[u] / np.max(c[u - 59:u + 1]) - 1)
        else:
            r['n225_d0'] = 0
        u = mkrow('vix', d)
        if u >= 0:
            c = mk['vix'][2]
            r['vix'] = float(c[u])
            if u - 19 >= 0: r['vixr'] = float(c[u] / np.mean(c[u - 19:u + 1]))
        u = mkrow('gspc', d)
        if u >= 0:
            c = mk['gspc'][2]
            if u - 5 >= 0: r['gspc_ret5'] = float(c[u] / c[u - 5] - 1)
            if u - 59 >= 0: r['gspc_dd60'] = float(c[u] / np.max(c[u - 59:u + 1]) - 1)
        u = mkrow('kre', d)
        if u >= 0:
            c = mk['kre'][2]
            if u - 59 >= 0: r['kre_dd60'] = float(c[u] / np.max(c[u - 59:u + 1]) - 1)
        s1 = r['vixr'] is not None and r['vixr'] > 1.25
        s2 = r['volr'] is not None and r['volr'] > 1.8
        s3 = r['dd60'] is not None and r['dd60'] < -0.12
        s4 = r['kre_dd60'] is not None and r['kre_dd60'] < -0.12
        r['s1'], r['s2'], r['s3'], r['s4'] = s1, s2, s3, s4
        r['count'] = int(s1) + int(s2) + int(s3) + int(s4)
        r['alarm'] = r['count'] >= 2
        r['date'] = d; r['t'] = t; r['tk'] = tk
        if t + 20 <= T - 1:
            r['r20'] = float(O[t + 20] / O[t] - 1)
            r['w20'] = float(min(0.0, min(C[t:t + 20] / O[t] - 1)))
        else:
            r['r20'] = None; r['w20'] = None
        rows.append(r)
    D['rows'] = rows

def fmt(v):
    if v is None: return ''
    if isinstance(v, (bool, np.bool_)): return '1' if v else '0'
    if isinstance(v, (int, np.integer)): return str(int(v))
    if isinstance(v, str): return v
    return repr(float(v))

def write(name, header, recs):
    with open(os.path.join(OUT, name), 'w', encoding='utf-8', newline='') as f:
        f.write(','.join(header) + chr(10))
        for rec in recs:
            f.write(','.join(fmt(x) for x in rec) + chr(10))
    return len(recs)

counts = {}
UNIS = ['D1', 'D0']
FLAGKEY = {'D1': 'd1', 'D0': 'd0'}

# ---- rows
recs = []
for tk in TICK:
    D = data[tk]
    for u in UNIS:
        pop = [D['rows'][t] for t in range(D['T']) if D[FLAGKEY[u]][t]]
        for ind in IND + ['s1', 's2', 's3', 's4', 'alarm']:
            vals = [r[ind] for r in pop if r[ind] is not None]
            recs.append([tk, u, ind, len(pop), len(vals), sum(float(v) if not isinstance(v, bool) else int(v) for v in vals)])
counts['checkpoint_rows.csv'] = write('checkpoint_rows.csv', ['ticker', 'universe', 'indicator', 'n_rows', 'n_valid', 'sum'], recs)

# ---- clusters
caldates = sorted(set(d for tk in TICK for d in data[tk]['dates']))
clusters = {}
for u in UNIS:
    flagdates = set()
    for tk in TICK:
        D = data[tk]
        for t in range(D['T']):
            if D[FLAGKEY[u]][t]: flagdates.add(D['dates'][t])
    A = [d in flagdates for d in caldates]
    runs = []
    cs = None; ce = None
    for i in range(len(caldates)):
        if A[i]:
            if cs is None:
                cs = i; ce = i
            elif i - ce - 1 <= 3:
                ce = i
            else:
                runs.append((cs, ce)); cs = i; ce = i
    if cs is not None: runs.append((cs, ce))
    cl = []
    for no, (a, b) in enumerate(runs, 1):
        sd_, ed_ = caldates[a], caldates[b]
        rws = []
        for tk in TICK:
            D = data[tk]
            for t in range(D['T']):
                if D[FLAGKEY[u]][t] and sd_ <= D['dates'][t] <= ed_:
                    rws.append(D['rows'][t])
        valid = [r for r in rws if r['w20'] is not None]
        c = dict(no=no, start=sd_, end=ed_, rows=rws, n_rows=len(rws), n_valid=len(valid))
        if valid:
            c['crash20'] = 1 if any(r['w20'] <= -0.2 for r in valid) else 0
            c['crash10'] = 1 if any(r['w20'] <= -0.1 for r in valid) else 0
            c['min_w20'] = min(r['w20'] for r in valid)
        else:
            c['crash20'] = c['crash10'] = c['min_w20'] = None
        srows = [r for r in rws if r['date'] == sd_]
        for ind in IND:
            vs = [float(r[ind]) for r in srows if r[ind] is not None]
            c['entry_' + ind] = float(np.mean(vs)) if vs else None
        al = [r for r in rws if r['alarm']]
        c['n_alarm_rows'] = len(al)
        c['first_alarm_date'] = min(r['date'] for r in al) if al else ''
        cl.append(c)
    clusters[u] = cl

hdr = ['universe', 'cluster_no', 'start', 'end', 'n_rows', 'n_valid_w20', 'crash20', 'crash10', 'min_w20'] + \
      ['entry_' + i for i in IND] + ['n_alarm_rows', 'first_alarm_date']
recs = []
for u in UNIS:
    for c in clusters[u]:
        recs.append([u, c['no'], c['start'], c['end'], c['n_rows'], c['n_valid'], c['crash20'], c['crash10'], c['min_w20']] +
                    [c['entry_' + i] for i in IND] + [c['n_alarm_rows'], c['first_alarm_date']])
counts['checkpoint_clusters.csv'] = write('checkpoint_clusters.csv', hdr, recs)

# ---- rank
NEG = -math.inf
def svals(cs, ind, direction):
    out = []
    for c in cs:
        v = c['entry_' + ind]
        if v is None: out.append(NEG)
        else: out.append(v if direction == 'hi' else -v)
    return out

def rank_stats(s, crash):
    cr = [s[i] for i in range(len(s)) if crash[i]]
    nc = [s[i] for i in range(len(s)) if not crash[i]]
    if not cr: return None, None
    mn = min(cr)
    fa = sum(1 for x in nc if x >= mn)
    if not nc: return fa, None
    tot = 0.0
    for a in cr:
        for b in nc:
            tot += 1.0 if a > b else (0.5 if a == b else 0.0)
    return fa, tot / (len(cr) * len(nc))

recs = []
TARGETS = ['crash20', 'crash10']
rankobs = {}
for u in UNIS:
    for tg in TARGETS:
        cs = [c for c in clusters[u] if c[tg] is not None]
        crash = [bool(c[tg]) for c in cs]
        for ind in IND:
            for dr in ['hi', 'lo']:
                s = svals(cs, ind, dr)
                fa, auc = rank_stats(s, crash)
                rankobs[(u, tg, ind, dr)] = (fa, auc)
                recs.append([u, tg, ind, dr, len(cs), sum(crash), fa, auc])
counts['checkpoint_rank.csv'] = write('checkpoint_rank.csv', ['universe', 'target', 'indicator', 'direction', 'M', 'n_crash', 'fa_all', 'auc'], recs)

# ---- null
u, tg = 'D1', 'crash20'
cs = [c for c in clusters[u] if c[tg] is not None]
M = len(cs); ncr = sum(1 for c in cs if c[tg])
S = [svals(cs, ind, dr) for ind in IND for dr in ['hi', 'lo']]
obs_fa = min(rankobs[(u, tg, ind, dr)][0] for ind in IND for dr in ['hi', 'lo'])
obs_auc = max(rankobs[(u, tg, ind, dr)][1] for ind in IND for dr in ['hi', 'lo'])
nsub = 0; cnt_fa = 0; cnt_auc = 0
for comb in itertools.combinations(range(M), ncr):
    cr = [False] * M
    for i in comb: cr[i] = True
    mfa = None; mauc = None
    for s in S:
        fa, auc = rank_stats(s, cr)
        if mfa is None or fa < mfa: mfa = fa
        if mauc is None or auc > mauc: mauc = auc
    nsub += 1
    if mfa <= obs_fa: cnt_fa += 1
    if mauc >= obs_auc - 1e-12: cnt_auc += 1
counts['checkpoint_null.csv'] = write('checkpoint_null.csv', ['universe', 'target', 'M', 'n_crash', 'n_subsets', 'obs_min_fa', 'p_min_fa', 'obs_max_auc', 'p_max_auc'],
                                      [[u, tg, M, ncr, nsub, obs_fa, cnt_fa / nsub, obs_auc, cnt_auc / nsub]])

# ---- alarm 4-1
def pop_rows(u):
    return [data[tk]['rows'][t] for tk in TICK for t in range(data[tk]['T']) if data[tk][FLAGKEY[u]][t]]

GROUPS = [('all', lambda r: True), ('alarm1', lambda r: r['alarm']), ('alarm0', lambda r: not r['alarm']),
          ('s1_on', lambda r: r['s1']), ('s2_on', lambda r: r['s2']), ('s3_on', lambda r: r['s3']), ('s4_on', lambda r: r['s4'])]
recs = []
for u in UNIS:
    pv = [r for r in pop_rows(u) if r['r20'] is not None]
    for g, f in GROUPS:
        sel = [r for r in pv if f(r)]
        n = len(sel)
        if n:
            recs.append([u, g, n, len(set(r['date'] for r in sel)), float(np.mean([r['r20'] for r in sel])),
                         float(np.median([r['r20'] for r in sel])),
                         sum(1 for r in sel if r['w20'] <= -0.1) / n, sum(1 for r in sel if r['w20'] <= -0.2) / n])
        else:
            recs.append([u, g, 0, 0, None, None, None, None])
counts['checkpoint_alarm.csv'] = write('checkpoint_alarm.csv', ['universe', 'group', 'n', 'n_dates', 'mean_r20', 'med_r20', 'p_w10', 'p_w20'], recs)

# ---- sweep 4-2
RULES = {'s1': lambda r: r['s1'], 's2': lambda r: r['s2'], 's3': lambda r: r['s3'], 's4': lambda r: r['s4']}
for m in (1, 2, 3, 4):
    RULES['count%d' % m] = (lambda m: (lambda r: r['count'] >= m))(m)
def hyper_p(Mt, n, K, x):
    tot = math.comb(Mt, K)
    return sum(math.comb(n, i) * math.comb(Mt - n, K - i) for i in range(x, min(n, K) + 1)) / tot
recs = []
for u in UNIS:
    pv = [r for r in pop_rows(u) if r['r20'] is not None]
    for tg in TARGETS:
        thr = -0.2 if tg == 'crash20' else -0.1
        cs = [c for c in clusters[u] if c[tg] is not None]
        Mt = len(cs); n = sum(1 for c in cs if c[tg])
        for rn in ['s1', 's2', 's3', 's4', 'count1', 'count2', 'count3', 'count4']:
            f = RULES[rn]
            lit = [c for c in cs if any(f(r) for r in c['rows'])]
            K = len(lit); x = sum(1 for c in lit if c[tg])
            on = [r for r in pv if f(r)]; off = [r for r in pv if not f(r)]
            def pr(sel): return sum(1 for r in sel if r['w20'] <= thr) / len(sel) if sel else None
            def mr(sel): return float(np.mean([r['r20'] for r in sel])) if sel else None
            recs.append([u, tg, rn, Mt, n, K, x, K - x, hyper_p(Mt, n, K, x), len(on), len(off), pr(on), pr(off), mr(on), mr(off)])
counts['checkpoint_sweep.csv'] = write('checkpoint_sweep.csv', ['universe', 'target', 'rule', 'M', 'n_crash', 'n_rule_clusters', 'crash_caught', 'false_alarm_clusters', 'hyper_p', 'n_rows_on', 'n_rows_off', 'p_on', 'p_off', 'mean_r20_on', 'mean_r20_off'], recs)

# ---- after alarm 4-3
recs = []
for u in UNIS:
    for m in (2, 3):
        for c in clusters[u]:
            firsts = []
            for tk in TICK:
                cand = [r for r in c['rows'] if r['tk'] == tk and r['count'] >= m]
                if cand:
                    firsts.append(min(cand, key=lambda r: r['t']))
            if not firsts: continue
            def am(key):
                vs = [r[key] for r in firsts if r[key] is not None]
                return float(np.mean(vs)) if vs else None
            recs.append([u, m, c['no'], c['start'], min(r['date'] for r in firsts), c['crash20'], c['crash10'], len(firsts), am('dd60'), am('r20'), am('w20')])
counts['checkpoint_after_alarm.csv'] = write('checkpoint_after_alarm.csv', ['universe', 'm', 'cluster_no', 'start', 'first_date', 'crash20', 'crash10', 'n_tk', 'dd60_at', 'r20', 'w20'], recs)

for k, v in counts.items(): print(k, v)
for u in UNIS: print(u, 'clusters', len(clusters[u]))
