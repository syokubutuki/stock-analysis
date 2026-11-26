"""1〜3 日の短期売買＋利確（SPEC2.md §0・§B）の共通部品。自己完結。

inference/core.py から複製したのは: load_csv / regime_flags / episodes / 定常ブートストラップ / SPA。
import はしていない。inference_long/・check/ とその出力は読んでいない。

用語
- 規則 r = (側, N, 利確, 損切り)。2 × 4 × 31 = 248 通り（利確なしの行は損切りなし 1 通り）。
- 条件 c = ALL と経過日数 k の 7 区分（8 通り）。セル = (c, r)、1,984 通り。
- 日次損益列 Y[T, c, r]: 各取引を「1 取引 = 1 単位（建値比の実損益）」で建て、保有中の毎日の損益
  （寄り→翌寄り、返済日は寄り→約定値）を立会日に配分したもの。Σ_t Y = Σ_取引 純損益。
  銘柄プールは同じ日付で合算してから分散を取る（日付クラスタ）。重なる保有は建玉数として合算される。
"""
from __future__ import annotations

import os
from dataclasses import dataclass

import numpy as np
import pandas as pd

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(BASE, "data")
OUT = os.path.join(BASE, "out", "shortterm")
os.makedirs(OUT, exist_ok=True)

BANKS = ["8306.T", "8316.T", "8411.T"]
FEE_RATE = 0.0115
K_BINS = [(1, 1), (2, 3), (4, 5), (6, 10), (11, 20), (21, 40), (41, 10**9)]
K_NAMES = ["k=1", "k=2-3", "k=4-5", "k=6-10", "k=11-20", "k=21-40", "k=41+"]
COND_NAMES = ["ALL"] + K_NAMES
NCOND = len(COND_NAMES)
MIN_TRADES = 30
STRICT_PEN = 0.001

SIDES = ["short", "long"]
N_LIST = [0, 1, 2, 3]
TP_LIST = [("none", 0.0)] + [("fix", x) for x in (0.005, 0.01, 0.015, 0.02, 0.03, 0.05)] + [
    ("sig", m) for m in (0.5, 1.0, 1.5, 2.0)
]
SL_LIST = [0, 1, 2]


def tp_name(kind, v):
    if kind == "none":
        return "none"
    if kind == "fix":
        return f"tp{v*100:g}pct"
    return f"tp{v:g}sig"


@dataclass(frozen=True)
class Rule:
    side: str
    N: int
    tpk: str
    tpv: float
    lam: int

    @property
    def tp(self):
        return tp_name(self.tpk, self.tpv)

    @property
    def name(self):
        s = f"{self.side}|N{self.N}|{self.tp}"
        return s + (f"_sl{self.lam}" if self.lam else "")

    @property
    def short_name(self):
        return self.tp + (f"_sl{self.lam}" if self.lam else "")


RULES: list[Rule] = []
for _s in SIDES:
    for _n in N_LIST:
        for _k, _v in TP_LIST:
            for _l in SL_LIST:
                if _k == "none" and _l != 0:
                    continue
                RULES.append(Rule(_s, _n, _k, _v, _l))
NR = len(RULES)  # 248
RULE_NAMES = [r.name for r in RULES]
RULE_N = np.array([r.N for r in RULES])
RULE_SIDE = np.array([0 if r.side == "short" else 1 for r in RULES])
CELL_NAMES = [f"{c}|{r}" for c in COND_NAMES for r in RULE_NAMES]


def rule_index(side, N, tp="none", lam=0):
    return RULE_NAMES.index(f"{side}|N{N}|{tp}" + (f"_sl{lam}" if lam else ""))


def none_index(r: int) -> int:
    """同じ側・同じ N の「利確なし」規則。"""
    R = RULES[r]
    return rule_index(R.side, R.N)


# ----------------------------------------------------------------------------
# 読み込み・局面（inference/core.py から複製）
# ----------------------------------------------------------------------------
def load_csv(name: str) -> pd.DataFrame:
    df = pd.read_csv(os.path.join(DATA, name.replace("^", "_") + ".csv"))
    df["time"] = pd.to_datetime(df["time"])
    return df.sort_values("time").reset_index(drop=True)


def regime_flags(close: np.ndarray) -> dict[str, np.ndarray]:
    """flag[t] = t−1 までの終値で決まる局面フラグ（t の寄り前に既知）。"""
    c = pd.Series(close)
    s20 = c.rolling(20).mean()
    s50 = c.rolling(50).mean()
    s200 = c.rolling(200).mean()
    d0 = (c < s20) & (c < s50) & (s20 < s20.shift(10)) & (s50 < s50.shift(20))
    up200 = s200 > s200.shift(20)

    def sh(x):
        return np.r_[False, x.values[:-1].astype(bool)]

    return {"D0": sh(d0), "D1": sh(d0 & up200), "D0_next": d0.values.astype(bool), "D1_next": (d0 & up200).values.astype(bool)}


def episodes(flag: np.ndarray, max_gap: int = 3):
    """エピソード ID と経過日数 k。消灯が連続 max_gap 営業日以内なら同じエピソード。"""
    T = len(flag)
    eid = np.full(T, -1, np.int32)
    k = np.zeros(T, np.int32)
    on = np.flatnonzero(flag)
    if len(on) == 0:
        return eid, k, 0
    new = np.r_[True, (np.diff(on) - 1) > max_gap]
    e = np.cumsum(new) - 1
    start = on[new][e]
    eid[on] = e
    k[on] = on - start + 1
    return eid, k, int(new.sum())


def kbin_of(k: np.ndarray) -> np.ndarray:
    """k → 区分番号 0..6（k<=0 は -1）。"""
    out = np.full(len(k), -1, np.int8)
    for i, (lo, hi) in enumerate(K_BINS):
        out[(k >= lo) & (k <= hi)] = i
    return out


# ----------------------------------------------------------------------------
# 銘柄データ
# ----------------------------------------------------------------------------
@dataclass
class Tk:
    name: str
    dates: np.ndarray
    O: np.ndarray
    H: np.ndarray  # O/C を含むよう広げた高値
    L: np.ndarray
    C: np.ndarray
    sig20: np.ndarray  # σ20[t] = t−1 までの日次対数リターン 20 日標準偏差（ddof=1）
    flags: dict

    @property
    def T(self):
        return len(self.O)


def make_tk(name, dates, o, h, l, c) -> Tk:
    o = np.asarray(o, float)
    c = np.asarray(c, float)
    h = np.maximum(np.asarray(h, float), np.maximum(o, c))
    l = np.minimum(np.asarray(l, float), np.minimum(o, c))
    lr = pd.Series(np.log(c)).diff()
    sig = lr.rolling(20).std().shift(1).values
    return Tk(name, np.asarray(dates), o, h, l, c, sig, regime_flags(c))


def load_single(name) -> Tk:
    d = load_csv(name)
    return make_tk(name, d["time"].values, d["open"].values, d["high"].values, d["low"].values, d["close"].values)


def load_pool(names=BANKS) -> list[Tk]:
    """共通カレンダー（日付の積集合）上の 3 銘柄。"""
    dfs = [load_csv(n) for n in names]
    common = None
    for d in dfs:
        s = set(d["time"])
        common = s if common is None else (common & s)
    idx = pd.DatetimeIndex(sorted(common))
    out = []
    for n, d in zip(names, dfs):
        d = d.set_index("time").loc[idx]
        out.append(make_tk(n, idx.values, d["open"].values, d["high"].values, d["low"].values, d["close"].values))
    return out


# ----------------------------------------------------------------------------
# 取引の模擬（SPEC2 §B-1）
# ----------------------------------------------------------------------------
# 返済の種類: 0 時間切れ / 1 利確（指値）/ 2 損切り（逆指値）/ 3 利確（寄りの窓）/ 4 損切り（寄りの窓）
TYP_TIME, TYP_TP, TYP_SL, TYP_TPGAP, TYP_SLGAP = 0, 1, 2, 3, 4


def _shift(a, d):
    if d == 0:
        return a
    out = np.full(len(a), np.nan)
    out[:-d] = a[d:]
    return out


def sim_rule(tk: Tk, rule: Rule, strict: bool = False):
    """1 規則を全行について模擬。返り値: px（約定値）, off（返済行 − 建玉行）, typ, valid。
    約定の順序は仕様の文面どおり:
      建てた日: 損切りを先に判定 → 利確。
      翌日以降: 始値で損切り（窓）→ 始値で利確（窓）→ 高安で損切り → 利確。
      監視する日は t 〜 t+N−1（N=0 は t のみ）。どれにも当たらなければ時間切れ。
    strict=True: 利確（指値）は 10bp 突き抜けたときだけ約定（約定値は tp のまま）。窓の利確は変えない。"""
    T = tk.T
    e = tk.O
    short = rule.side == "short"
    if rule.tpk == "none":
        theta = None
    elif rule.tpk == "fix":
        theta = np.full(T, rule.tpv)
    else:
        theta = rule.tpv * tk.sig20
    if theta is None:
        tp = np.full(T, -np.inf if short else np.inf)
        sl = np.full(T, np.inf if short else -np.inf)
    else:
        tp = e * (1 - theta) if short else e * (1 + theta)
        if rule.lam:
            sl = e * (1 + rule.lam * theta) if short else e * (1 - rule.lam * theta)
        else:
            sl = np.full(T, np.inf if short else -np.inf)
    pen = STRICT_PEN if strict else 0.0
    alive = np.ones(T, bool)
    px = np.full(T, np.nan)
    off = np.zeros(T, np.int8)
    typ = np.zeros(T, np.int8)
    N = rule.N
    with np.errstate(invalid="ignore"):
        for d in range(max(N, 1)):
            Od, Hd, Ld = _shift(tk.O, d), _shift(tk.H, d), _shift(tk.L, d)
            if d >= 1:
                gsl = alive & ((Od >= sl) if short else (Od <= sl))
                gtp = alive & ~gsl & ((Od <= tp) if short else (Od >= tp))
                px[gsl] = Od[gsl]
                typ[gsl] = TYP_SLGAP
                off[gsl] = d
                px[gtp] = Od[gtp]
                typ[gtp] = TYP_TPGAP
                off[gtp] = d
                alive &= ~(gsl | gtp)
            hsl = alive & ((Hd >= sl) if short else (Ld <= sl))
            if short:
                htp = alive & ~hsl & (Ld <= tp * (1 - pen))
            else:
                htp = alive & ~hsl & (Hd >= tp * (1 + pen))
            px[hsl] = sl[hsl]
            typ[hsl] = TYP_SL
            off[hsl] = d
            px[htp] = tp[htp]
            typ[htp] = TYP_TP
            off[htp] = d
            alive &= ~(hsl | htp)
    if N == 0:
        px[alive] = tk.C[alive]
        off[alive] = 0
    else:
        xo = _shift(tk.O, N)
        px[alive] = xo[alive]
        off[alive] = N
    typ[alive] = TYP_TIME
    valid = np.arange(T) <= T - 1 - N
    if theta is not None and rule.tpk == "sig":
        pass
    return px, off, typ, valid


@dataclass
class Sim:
    """1 銘柄・全規則の模擬結果。配列は [T, NR]。"""
    gross: np.ndarray  # 粗の実損益（建値比）。無効な取引は NaN
    off: np.ndarray  # τ = 返済行 − 建玉行
    typ: np.ndarray
    days: np.ndarray  # 保有暦日数 max(1, ·)
    inc: np.ndarray  # 日次の粗損益 [T, NR, 3]（建玉行 t の d 日後の立会日に計上する分）
    expo: np.ndarray  # 露出（分散時間の日数）
    valid: np.ndarray  # [T, NR]


def intraday_weight(tks) -> float:
    """日中の分散の割合 w_id = Var(ln C/O) / (Var(ln C/O) + Var(ln O/C_prev))。プール平均。"""
    vi = vo = 0.0
    for tk in tks:
        vi += np.nanvar(np.log(tk.C / tk.O))
        vo += np.nanvar(np.log(tk.O[1:] / tk.C[:-1]))
    return float(vi / (vi + vo))


def simulate(tk: Tk, strict: bool = False, w_id: float = 0.5, rules=None) -> Sim:
    T = tk.T
    rules = RULES if rules is None else rules
    nr = len(rules)
    gross = np.full((T, nr), np.nan)
    off = np.zeros((T, nr), np.int8)
    typ = np.zeros((T, nr), np.int8)
    days = np.ones((T, nr), np.float32)
    inc = np.zeros((T, nr, 3), np.float32)
    expo = np.zeros((T, nr), np.float32)
    valid = np.zeros((T, nr), bool)
    dnum = tk.dates.astype("datetime64[D]").astype(np.int64)
    e = tk.O
    rows = np.arange(T)
    sig_ok = ~np.isnan(tk.sig20)
    for r, rule in enumerate(rules):
        px, of, ty, va = sim_rule(tk, rule, strict)
        va = va & sig_ok  # σ20 が欠損の取引は全規則から除外
        sgn = 1.0 if rule.side == "short" else -1.0
        g = sgn * (e - px) / e
        g[~va] = np.nan
        gross[:, r] = g
        off[:, r] = of
        typ[:, r] = ty
        valid[:, r] = va
        xr = np.minimum(rows + of, T - 1)
        days[:, r] = np.maximum(1, dnum[xr] - dnum)
        intr = (ty == TYP_TP) | (ty == TYP_SL)
        N = rule.N
        if N == 0:
            inc[:, r, 0] = np.where(va, g, 0.0)
            expo[:, r] = np.where(intr, 0.5 * w_id, w_id)
        else:
            for d in range(N):
                alive = (of > d) | ((of == d) & intr)
                start = _shift(tk.O, d)
                nxt = _shift(tk.O, d + 1)
                end = np.where((of == d) & intr, px, nxt)
                x = sgn * (start - end) / e
                inc[:, r, d] = np.where(va & alive, x, 0.0)
            # 露出: 夜間 of 回、日中の全日 of 回、指値・逆指値で返した日は日中の半分
            expo[:, r] = of * 1.0 + np.where(intr, 0.5 * w_id, 0.0)
    return Sim(gross, off, typ, days, inc, expo, valid)


def cost_matrix(sim: Sim, c0: float, rules=None) -> np.ndarray:
    """1 取引あたりの費用 [T, NR]。売りは往復 c0 ＋ 貸株料、買いは往復 c0（現物）。"""
    rules = RULES if rules is None else rules
    side = np.array([0 if r.side == "short" else 1 for r in rules])
    fee = FEE_RATE * sim.days / 365.0
    return (c0 + np.where(side[None, :] == 0, fee, 0.0)).astype(np.float64)


def net_inc(sim: Sim, c0: float, rules=None) -> np.ndarray:
    """純の日次損益 [T, NR, 3]（費用は建玉日に計上、無効な取引は 0）。"""
    x = sim.inc.copy()
    x[:, :, 0] -= np.where(sim.valid, cost_matrix(sim, c0, rules), 0.0).astype(np.float32)
    return x


# ----------------------------------------------------------------------------
# 日次損益列
# ----------------------------------------------------------------------------
def daily_by_kbin(incs, flags, ks, T, valids):
    """Y [T, 8, NR]（0 番は ALL）と取引数 n [8, NR]。incs: 銘柄ごとの純 inc [T, NR, 3]。"""
    nr = incs[0].shape[1]
    Y = np.zeros((T, NCOND, nr), np.float32)
    n = np.zeros((NCOND, nr), np.int64)
    for inc, f, k, va in zip(incs, flags, ks, valids):
        rows = np.flatnonzero(f)
        kb = kbin_of(k[rows]).astype(np.int64) + 1
        for d in range(3):
            ok = rows + d < T
            Y[rows[ok] + d, kb[ok], :] += inc[rows[ok], :, d]
        v = va[rows]
        for b in range(1, NCOND):
            n[b] += v[kb == b].sum(0)
    Y[:, 0, :] = Y[:, 1:, :].sum(1)
    n[0] = n[1:].sum(0)
    return Y, n


def daily_from_masks(incs, masks, T, valids):
    """任意の建玉マスク（銘柄ごと bool [T]）での日次損益列 Y [T, NR] と取引数 [NR]。"""
    nr = incs[0].shape[1]
    Y = np.zeros((T, nr), np.float64)
    n = np.zeros(nr, np.int64)
    for inc, m, va in zip(incs, masks, valids):
        rows = np.flatnonzero(m)
        for d in range(3):
            ok = rows + d < T
            Y[rows[ok] + d] += inc[rows[ok], :, d]  # rows は銘柄内で重複しないので += で安全
        n += va[rows].sum(0)
    return Y, n


def tstat(Y, axis=0):
    """t = Σ / sqrt(Σ(x − x̄)²)（日付クラスタ。ゼロの日も含めた全 T 日）。"""
    Y = np.asarray(Y, np.float64)
    T = Y.shape[axis]
    s1 = Y.sum(axis)
    s2 = np.square(Y).sum(axis)
    var = np.maximum(s2 - s1 * s1 / T, 1e-30)
    return s1 / np.sqrt(var), s1, np.sqrt(var)


def tstat_nw(x, lags=5):
    x = np.asarray(x, float)
    xc = x - x.mean()
    v = (xc * xc).sum()
    for l in range(1, lags + 1):
        v += 2 * (1 - l / (lags + 1)) * (xc[l:] * xc[:-l]).sum()
    return float(x.sum() / np.sqrt(v)) if v > 0 else np.nan


# ----------------------------------------------------------------------------
# 定常ブートストラップ / SPA（inference/core.py から複製）
# ----------------------------------------------------------------------------
def sb_indices(T: int, B: int, L: float, rng) -> np.ndarray:
    restart = rng.random((B, T)) < (1.0 / L)
    restart[:, 0] = True
    starts = rng.integers(0, T, size=(B, T))
    t = np.arange(T)[None, :]
    last = np.maximum.accumulate(np.where(restart, t, 0), axis=1)
    s = np.take_along_axis(starts, last, axis=1)
    return ((s + (t - last)) % T).astype(np.int32)


def sb_counts(T: int, B: int, L: float, rng) -> np.ndarray:
    idx = sb_indices(T, B, L, rng)
    o = (np.arange(B, dtype=np.int64)[:, None] * T + idx).ravel()
    return np.bincount(o, minlength=B * T).reshape(B, T).astype(np.float32)


_COUNTS: dict = {}


def get_counts(T: int, B: int, L: float, seed: int) -> np.ndarray:
    key = (T, B, float(L), seed)
    if key not in _COUNTS:
        rng = np.random.default_rng([seed, int(L * 10), T])
        _COUNTS[key] = np.vstack([sb_counts(T, min(500, B - b0), L, rng) for b0 in range(0, B, 500)])
    return _COUNTS[key]


def sb_ci(x, n_div, B=2000, L=20, seed=11, q=(2.5, 97.5)):
    """日次列 x の合計 / n_div の定常ブートストラップ区間。"""
    x = np.asarray(x, np.float32)
    cnt = get_counts(len(x), B, L, seed)
    tot = cnt @ x
    lo, hi = np.percentile(tot / n_div, q)
    return float(lo), float(hi)


def spa_test(P2: np.ndarray, n: np.ndarray, B=5000, L=20, seed=1, min_trades=MIN_TRADES, chunk=500):
    """Hansen (2005) SPA。基準は 0。P2 [T, M]。"""
    T, M = P2.shape
    ok = n >= min_trades
    X = P2[:, ok].astype(np.float32)
    dbar = X.mean(0, dtype=np.float64)
    bm = np.empty((B, X.shape[1]), np.float64)
    cnt_all = get_counts(T, B, L, seed)
    for b0 in range(0, B, chunk):
        b1 = min(B, b0 + chunk)
        bm[b0:b1] = (cnt_all[b0:b1] @ X) / T
    omega = np.maximum(np.sqrt(T) * bm.std(0, ddof=1), 1e-12)
    tk = np.sqrt(T) * dbar / omega
    thr = -np.sqrt(2 * np.log(np.log(T)))
    res = {}
    T_obs = max(tk.max(), 0.0)
    for nm, g in (("l", np.maximum(dbar, 0)), ("c", np.where(tk >= thr, dbar, 0.0)), ("u", dbar)):
        Z = np.sqrt(T) * (bm - g[None, :]) / omega[None, :]
        Tb = np.maximum(Z.max(1), 0)
        res["p_" + nm] = float((Tb >= T_obs).mean())
        if nm == "u":
            res["null_max_u"] = Tb
            res["p_unadj"] = (Z >= tk[None, :]).mean(0)
            res["p_adj"] = (Tb[:, None] >= tk[None, :]).mean(0)
        if nm == "c":
            res["null_max_c"] = Tb
            res["p_adj_c"] = (Tb[:, None] >= tk[None, :]).mean(0)
    res["t_spa"] = tk
    res["ok"] = ok
    res["T_obs"] = float(T_obs)
    return res


# ----------------------------------------------------------------------------
# パネル一式
# ----------------------------------------------------------------------------
@dataclass
class Pool:
    tks: list
    sims: list
    w_id: float
    strict: bool

    @property
    def T(self):
        return self.tks[0].T

    @property
    def dates(self):
        return self.tks[0].dates


def build_pool(strict=False) -> Pool:
    tks = load_pool()
    w = intraday_weight(tks)
    sims = [simulate(tk, strict, w) for tk in tks]
    return Pool(tks, sims, w, strict)


def w0_of(regime):
    return 70 if regime == "D0" else 220


def regime_setup(pool: Pool, regime: str):
    flags = [tk.flags[regime] for tk in pool.tks]
    ks = [episodes(f, 3)[1] for f in flags]
    return flags, ks


# ----------------------------------------------------------------------------
# データの欠陥: 2007-10-12〜2009-06-10 は 3 銘柄とも日足の高安が潰れている
# （高値 = max(始値, 終値)、安値 = min(始値, 終値) の日が 6〜10 割。始値が前日終値と同じ日も約半分）。
# この期間は日中の利確・損切りを判定できない。標本 "clean" はこの期間に掛かる建玉を除く。
# ----------------------------------------------------------------------------
BLOCK = (np.datetime64("2007-10-12"), np.datetime64("2009-06-10"))
SAMPLES = ["clean", "all"]


def nowick(tk: Tk) -> np.ndarray:
    """高安が始値・終値の範囲から一歩も出ていない日（広げる前の高安で判定する必要は無い:
    広げた後の高安が max/min(O,C) に等しい ⇔ 元の高安がその内側）。"""
    return np.isclose(tk.H, np.maximum(tk.O, tk.C), rtol=1e-9) & np.isclose(tk.L, np.minimum(tk.O, tk.C), rtol=1e-9)


def elig_mask(tk: Tk, sample: str) -> np.ndarray:
    """建玉できる行。all = すべて（仕様どおり）。clean = t〜t+3 が欠陥期間に掛からない。
    clean_nw = clean に加えて t〜t+3 にヒゲなしの日が無い（感応度用）。"""
    T = tk.T
    if sample == "all":
        return np.ones(T, bool)
    d = tk.dates.astype("datetime64[D]")
    bad = (d >= BLOCK[0]) & (d <= BLOCK[1])
    if sample == "clean_nw":
        bad = bad | nowick(tk)
    win = bad.copy()
    for k in range(1, 4):
        win[: T - k] |= bad[k:]
    return ~win
