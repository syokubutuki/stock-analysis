"""買い側（局面内の買い）検証 — 推論側の共通部品。inference/core.py の複製を買い側に直したもの（SPEC2.md §A）。

売り側から変えた点（符号・費用）:
- 粗リターン: 買い g = ln(P_exit/P_entry)、s = P_exit/P_entry − 1（売りの符号を反転）。
- 費用: 現物買い。往復 c0 のみ、貸株料なし（FEE_RATE=0）。信用買い金利 MARGIN_RATE=2.8%/年 は I1 の感応度だけ。
- 日次損益行列 _cell_pnl_j / build_tk の G・S の符号を反転。

用語
- Panel: 共通カレンダー上の N 銘柄（プール分析は銀行3社の日付の積集合、単独分析は N=1）。
- cond (条件): §5 の区分 1 つ。0 番は「局面内すべて (ALL)」。
- J: (建て方, h) の 23 通り。open×12 (h=0 は日計り) + close×11。
- セル = (cond, J)。40 × 23 = 920 セル。
- 日次損益行列 P[T, cond, J]: 各取引を「1取引=1単位」で建て、保有中の毎日の損益を
  暦日に配分したもの（重なる保有期間は建玉数として合算される）。Σ_d P = Σ_取引 純リターン。
  銘柄プールは同じ日付で合算してから分散を取るので、横断相関は日付クラスタとして自動的に入る。
"""
from __future__ import annotations

import os
from dataclasses import dataclass, field

import numpy as np
import pandas as pd

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(BASE, "data")
OUT = os.path.join(BASE, "out", "inference_long")
os.makedirs(OUT, exist_ok=True)

BANKS = ["8306.T", "8316.T", "8411.T"]
H_LIST = [0, 1, 2, 3, 5, 8, 10, 15, 20, 30, 40, 60]
J_LIST = [("open", h) for h in H_LIST] + [("close", h) for h in H_LIST[1:]]
NJ = len(J_LIST)
J_NAMES = [f"{m}_h{h}" for m, h in J_LIST]
REGIMES = ["D0", "D1", "D2", "D3", "D4"]
FEE_RATE = 0.0  # 現物買い: 貸株料なし
MARGIN_RATE = 0.028  # 信用買いの買方金利（I1 の感応度だけ）
SIDE = +1  # 買い
K_BINS = [(1, 1), (2, 3), (4, 5), (6, 10), (11, 20), (21, 40), (41, 10**9)]
K_NAMES = ["k=1", "k=2-3", "k=4-5", "k=6-10", "k=11-20", "k=21-40", "k=41+"]
MIN_TRADES = 30


def J_index(mode: str, h: int) -> int:
    return J_LIST.index((mode, h))


# ----------------------------------------------------------------------------
# 読み込み
# ----------------------------------------------------------------------------
def load_csv(name: str, data_dir: str = DATA) -> pd.DataFrame:
    df = pd.read_csv(os.path.join(data_dir, name.replace("^", "_") + ".csv"))
    df["time"] = pd.to_datetime(df["time"])
    return df.sort_values("time").reset_index(drop=True)


def us_asof_return(us: pd.DataFrame, dates: np.ndarray) -> np.ndarray:
    """JP 立会日 t に対し、日付が t より厳密に小さい最新の米国行の前日比（対数）。"""
    ut = us["time"].values
    r = np.log(us["close"].values)
    r = np.r_[np.nan, np.diff(r)]
    pos = np.searchsorted(ut, dates, side="left") - 1
    out = np.where(pos >= 0, r[np.clip(pos, 0, None)], np.nan)
    return out


def d0_signal(close: np.ndarray) -> np.ndarray:
    """終値 t' 時点で評価した D0 条件（まだ 1 日ずらしていない）。"""
    c = pd.Series(close)
    s20 = c.rolling(20).mean()
    s50 = c.rolling(50).mean()
    sig = (c < s20) & (c < s50) & (s20 < s20.shift(10)) & (s50 < s50.shift(20))
    return sig.values.astype(bool)


def mkt_flag_asof(n225: pd.DataFrame, dates: np.ndarray) -> np.ndarray:
    """^N225 自身の行で D0 条件を評価し、日付 < t の最新行の値を t に割り当てる。"""
    sig = d0_signal(n225["close"].values)
    nt = n225["time"].values
    pos = np.searchsorted(nt, dates, side="left") - 1
    return np.where(pos >= 0, sig[np.clip(pos, 0, None)], False)


# ----------------------------------------------------------------------------
# 局面・エピソード
# ----------------------------------------------------------------------------
def regime_flags(close: np.ndarray, mkt_flag: np.ndarray | None) -> dict[str, np.ndarray]:
    """flag[t] = t−1 までの終値で決まる局面フラグ（t の寄り前に既知）。"""
    c = pd.Series(close)
    s20 = c.rolling(20).mean()
    s50 = c.rolling(50).mean()
    s200 = c.rolling(200).mean()
    d0 = (c < s20) & (c < s50) & (s20 < s20.shift(10)) & (s50 < s50.shift(20))
    up200 = s200 > s200.shift(20)
    dn200 = s200 <= s200.shift(20)  # SMA200 が未定義の日は D1 にも D2 にも入らない
    d3 = (c < s50) & (s50 < s50.shift(20))

    def sh(x):
        return np.r_[False, x.values[:-1].astype(bool)]

    f = {"D0": sh(d0), "D1": sh(d0 & up200), "D2": sh(d0 & dn200), "D3": sh(d3)}
    if mkt_flag is not None:
        f["D4"] = f["D0"] & mkt_flag.astype(bool)
    else:
        f["D4"] = np.zeros(len(close), bool)
    return f


def episodes(flag: np.ndarray, max_gap: int = 3):
    """エピソード ID と経過日数 k（局面日のみ値を持つ。消灯日は -1 / 0）。
    消灯が連続 max_gap 営業日以内なら同じエピソード。k は開始日=1 の営業日数（消灯日も数える）。"""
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


# ----------------------------------------------------------------------------
# 条件（§5）
# ----------------------------------------------------------------------------
def _terc(x: pd.Series, min_n: int = 500):
    """拡張窓の三分位（その時点の値を含む、それ以前のデータだけで境界を決める）。"""
    q1 = x.expanding(min_periods=min_n).quantile(1 / 3)
    q2 = x.expanding(min_periods=min_n).quantile(2 / 3)
    ok = q1.notna() & x.notna()
    lo = ok & (x <= q1)
    hi = ok & (x > q2)
    mid = ok & ~lo & ~hi
    return lo.values, mid.values, hi.values


def rsi_wilder(close: np.ndarray, n: int = 14) -> np.ndarray:
    d = np.diff(close, prepend=np.nan)
    up = pd.Series(np.where(d > 0, d, 0.0))
    dn = pd.Series(np.where(d < 0, -d, 0.0))
    up.iloc[0] = np.nan
    dn.iloc[0] = np.nan
    au = up.ewm(alpha=1 / n, adjust=False, min_periods=n, ignore_na=True).mean()
    ad = dn.ewm(alpha=1 / n, adjust=False, min_periods=n, ignore_na=True).mean()
    return (100 - 100 / (1 + au / ad.replace(0, np.nan))).fillna(
        pd.Series(np.where(au.notna() & (ad == 0), 100.0, np.nan))
    ).values


DATE_COND_NAMES = (
    ["wd=Mon", "wd=Tue", "wd=Wed", "wd=Thu", "wd=Fri"]
    + ["prev1=down", "prev1=up"]
    + ["ret3=T1(low)", "ret3=T2", "ret3=T3(high)"]
    + ["z20=T1(low)", "z20=T2", "z20=T3(high)"]
    + ["rsi<30", "rsi30-50", "rsi>50"]
    + ["gspc=down", "gspc=up", "gspc=T1(low)", "gspc=T2", "gspc=T3(high)"]
    + ["kre=down", "kre=up", "kre=T1(low)", "kre=T2", "kre=T3(high)"]
    + ["dd60>-8%", "dd60-8~-15%", "dd60<-15%"]
    + ["volr=T1(low)", "volr=T2", "volr=T3(high)"]
)
COND_NAMES = ["ALL"] + K_NAMES + DATE_COND_NAMES
NC = len(COND_NAMES)  # 40
N_REG_COND = 1 + len(K_NAMES)  # 局面に付随する条件（ALL と k 区分）
COND_FAMILY = (
    ["ALL"] + ["T1"] * 7 + ["T2"] * 5 + ["T4"] * 11 + ["T5"] * 10 + ["T6"] * 6
)
CELL_NAMES = [f"{c}|{j}" for c in COND_NAMES for j in J_NAMES]


def date_conditions(dates: np.ndarray, close: np.ndarray, us_g: np.ndarray, us_k: np.ndarray) -> np.ndarray:
    """日付に付随する条件（局面フラグに依らない）。すべて t−1 までの情報。bool [T, 32]"""
    T = len(close)
    c = pd.Series(close)
    lr = np.log(c).diff()
    cols = []
    wd = pd.DatetimeIndex(dates).weekday.values
    for w in range(5):
        cols.append(wd == w)
    p1 = lr.shift(1)
    cols += [(p1 < 0).values, (p1 > 0).values]
    r3 = np.log(c / c.shift(3)).shift(1)
    cols += list(_terc(r3))
    s20 = c.rolling(20).mean()
    sd20 = lr.rolling(20).std()
    z = ((c / s20 - 1) / sd20).shift(1)
    cols += list(_terc(z))
    rsi = pd.Series(rsi_wilder(close)).shift(1)
    cols += [(rsi < 30).values, ((rsi >= 30) & (rsi < 50)).values, (rsi >= 50).values]
    for u in (us_g, us_k):
        s = pd.Series(u)
        cols += [(s < 0).values, (s > 0).values]
        cols += list(_terc(s))
    dd = (c / c.rolling(60).max() - 1).shift(1)
    cols += [(dd > -0.08).values, ((dd <= -0.08) & (dd > -0.15)).values, (dd <= -0.15).values]
    vr = (lr.rolling(5).std() / lr.rolling(60).std()).shift(1)
    cols += list(_terc(vr))
    return np.column_stack(cols).astype(bool)


def regime_conditions(flag: np.ndarray, k: np.ndarray) -> np.ndarray:
    """局面に付随する条件 bool [T, 8]: ALL, k 区分×7（局面日以外は False）。"""
    cols = [flag]
    for lo, hi in K_BINS:
        cols.append(flag & (k >= lo) & (k <= hi))
    return np.column_stack(cols).astype(bool)


# ----------------------------------------------------------------------------
# 銘柄ごとの素材
# ----------------------------------------------------------------------------
@dataclass
class Tk:
    name: str
    dates: np.ndarray
    O: np.ndarray
    C: np.ndarray
    flags: dict
    L_date: np.ndarray  # [T, 32]
    r: dict = field(default_factory=dict)  # 日次区間リターン（log / simple）
    cst: dict = field(default_factory=dict)  # 建玉日に計上する費用 [T, NJ]
    G: np.ndarray | None = None  # 取引ごとの粗い買い対数リターン ln(P_exit/P_entry) [T, NJ]（返済が末尾を超える分は NaN）
    S: np.ndarray | None = None  # 同、実損益 P_exit/P_entry − 1
    days: np.ndarray | None = None  # 保有暦日数 [T, NJ]


def build_tk(name, dates, O, C, us_g, us_k, mkt_flag) -> Tk:
    T = len(C)
    flags = regime_flags(C, mkt_flag)
    L_date = date_conditions(dates, C, us_g, us_k)
    tk = Tk(name, dates, O, C, flags, L_date)
    lo, lc = np.log(O), np.log(C)
    z = np.zeros(1)
    tk.r["log"] = dict(
        oo=np.r_[lo[1:] - lo[:-1], z], id=lc - lo, cc=np.r_[lc[1:] - lc[:-1], z]
    )
    tk.r["simple"] = dict(
        oo=np.r_[O[1:] / O[:-1] - 1, z], id=C / O - 1, cc=np.r_[C[1:] / C[:-1] - 1, z]
    )
    G = np.full((T, NJ), np.nan)
    S = np.full((T, NJ), np.nan)
    days = np.full((T, NJ), np.nan)
    dnum = dates.astype("datetime64[D]").astype(np.int64)
    for j, (m, h) in enumerate(J_LIST):
        if m == "open" and h == 0:
            G[:, j] = lc - lo
            S[:, j] = C / O - 1
            days[:, j] = 1
        else:
            p = lo if m == "open" else lc
            P = O if m == "open" else C
            G[: T - h, j] = p[h:] - p[: T - h]
            S[: T - h, j] = P[h:] / P[: T - h] - 1
            days[: T - h, j] = np.maximum(1, dnum[h:] - dnum[: T - h])
    tk.G, tk.S, tk.days = G, S, days
    return tk


def cost_matrix(tk: Tk, kind: str, c0: float, fee_rate: float = FEE_RATE) -> np.ndarray:
    fee = fee_rate * np.nan_to_num(tk.days, nan=0.0) / 365.0
    base = np.log(1 - c0) if kind == "log" else -c0
    return (base - fee).astype(np.float32)


@dataclass
class Panel:
    names: list
    dates: np.ndarray
    tks: list  # list[Tk]

    @property
    def T(self):
        return len(self.dates)


def load_panel(names=BANKS, start=None, data_dir=DATA) -> Panel:
    """共通カレンダー（日付の積集合）上のパネル。N=1 ならその銘柄の全行。"""
    dfs = [load_csv(n, data_dir) for n in names]
    common = None
    for d in dfs:
        s = set(d["time"])
        common = s if common is None else (common & s)
    if start is not None:
        common = {x for x in common if x >= pd.Timestamp(start)}
    common = sorted(common)
    idx = pd.DatetimeIndex(common)
    dates = idx.values
    gs = load_csv("^GSPC", data_dir)
    kre = load_csv("KRE", data_dir)
    n225 = load_csv("^N225", data_dir)
    us_g = us_asof_return(gs, dates)
    us_k = us_asof_return(kre, dates)
    mk = mkt_flag_asof(n225, dates)
    tks = []
    for n, d in zip(names, dfs):
        d = d.set_index("time").loc[idx]
        o = d["open"].values.astype(float)
        c = d["close"].values.astype(float)
        o = np.where(o > 0, o, c)  # 1615.T 2009-07-09 の始値 0（配信元の欠陥）だけ終値で代用
        tks.append(build_tk(n, dates, o, c, us_g, us_k, mk))
    p = Panel(list(names), dates, tks)
    p.us_g, p.us_k, p.mkt = us_g, us_k, mk
    return p


# ----------------------------------------------------------------------------
# 建玉行列と日次損益行列
# ----------------------------------------------------------------------------
def entries_for(tk: Tk, regime: str, max_gap: int = 3):
    """bool [T, NC]: 各条件で建てる日。"""
    flag = tk.flags[regime]
    _, k, _ = episodes(flag, max_gap)
    Lr = regime_conditions(flag, k)
    return np.column_stack([Lr, tk.L_date & flag[:, None]])


def make_csts(panel, kind, c0, fee_rate=FEE_RATE):
    return [cost_matrix(tk, kind, c0, fee_rate) for tk in panel.tks]


def _cell_pnl_j(tk: Tk, Ef, cs0, j, kind, cst):
    """1 つの J について日次損益 float32 [T, nc] を返す。
    kind='log'   : 保有中の日次対数リターンの和（買い: = ln(P_exit/P_entry)）。
    kind='simple': 株数固定の買いの実損益（建値比）。Σ_d (P[d+1]−P[d])/P_entry = P_exit/P_entry − 1。
                   Ef / cs0 は 1/P_entry で重み付けしたものを渡す。"""
    m, h = J_LIST[j]
    T = Ef.shape[0]
    if h == 0:
        if kind == "log":
            return Ef * (tk.r["log"]["id"].astype(np.float32) + cst[:, j])[:, None]
        return Ef * (tk.r["simple"]["id"].astype(np.float32) + cst[:, j])[:, None]
    last = T - 1 - h
    pos = np.empty_like(Ef)
    pos[: last + 1] = cs0[1 : last + 2]
    pos[last + 1 :] = cs0[last + 1]
    pos[h - 1 :] -= cs0[0 : T - h + 1]
    if kind == "log":
        inc = tk.r["log"]["oo" if m == "open" else "cc"].astype(np.float32)
        out = pos * inc[:, None]
        e = Ef[: last + 1] * cst[: last + 1, j][:, None]
    else:
        P = tk.O if m == "open" else tk.C
        dP = np.r_[P[1:] - P[:-1], 0.0].astype(np.float32)
        out = pos * dP[:, None]
        e = (Ef[: last + 1] * P[: last + 1, None].astype(np.float32)) * cst[: last + 1, j][:, None]
    out[: last + 1] += e
    return out


def _prep_E(tk: Tk, E, kind, mode):
    """建玉指示（simple は 1/P_entry 重み）と、その累積和 cs0[d+1] = Σ_{t<=d}。"""
    if kind == "log":
        Ef = E.astype(np.float32)
        cs0 = np.vstack([np.zeros((1, E.shape[1]), np.float32), np.cumsum(Ef, axis=0, dtype=np.float32)])
        return Ef, cs0
    P = tk.O if mode == "open" else tk.C
    Ew = E / P[:, None]
    cs0 = np.vstack([np.zeros((1, E.shape[1])), np.cumsum(Ew, axis=0)]).astype(np.float32)
    return Ew.astype(np.float32), cs0


def n_trades(E_list, T):
    """セルごとの取引数 [nc, NJ]（返済が末尾を超える分を除く）。"""
    nc = E_list[0].shape[1]
    n = np.zeros((nc, NJ), np.int64)
    for E in E_list:
        tot = E.sum(0)
        tail = {0: 0}
        for j, (m, h) in enumerate(J_LIST):
            if h not in tail:
                tail[h] = E[T - h :].sum(0)
            n[:, j] += tot - tail[h]
    return n


def pooled_pnl(panel: Panel, E_list, kind="log", c0=0.001, csts=None, js=None):
    """日次損益 float32 [NJ, T, nc]（銘柄を同じ日付で合算）と取引数 [nc, NJ]。"""
    if csts is None:
        csts = make_csts(panel, kind, c0)
    T, nc = E_list[0].shape
    js = range(NJ) if js is None else js
    P = np.zeros((NJ, T, nc), np.float32)
    for tk, E, cst in zip(panel.tks, E_list, csts):
        prep = {}
        for j in js:
            m = J_LIST[j][0] if kind == "simple" else "x"
            if m not in prep:
                prep[m] = _prep_E(tk, E, kind, m)
            Ef, cs0 = prep[m]
            if kind == "simple" and J_LIST[j][1] == 0:
                # 日計り: 建値で割った重みを戻す（Ef は 1/O 重みなので bool に戻す）
                P[j] += _cell_pnl_j(tk, E.astype(np.float32), None, j, kind, cst)
            else:
                P[j] += _cell_pnl_j(tk, Ef, cs0, j, kind, cst)
    return P, n_trades(E_list, T)


def cell_stats(panel: Panel, E_list, kind="log", c0=0.001, csts=None, min_trades=MIN_TRADES, js=None):
    """P を保持せずに、セルごとの (t, Σ, 取引数) [nc, NJ] だけ返す（ヌルの反復用）。"""
    if csts is None:
        csts = make_csts(panel, kind, c0)
    T, nc = E_list[0].shape
    S1 = np.zeros((nc, NJ))
    S2 = np.zeros((nc, NJ))
    preps = []
    for tk, E in zip(panel.tks, E_list):
        d = {}
        if kind == "log":
            d["x"] = _prep_E(tk, E, kind, "x")
        else:
            d["open"] = _prep_E(tk, E, kind, "open")
            d["close"] = _prep_E(tk, E, kind, "close")
            d["bool"] = E.astype(np.float32)
        preps.append(d)
    for j in (range(NJ) if js is None else js):
        acc = None
        for tk, d, cst in zip(panel.tks, preps, csts):
            if kind == "log":
                Ef, cs0 = d["x"]
            elif J_LIST[j][1] == 0:
                Ef, cs0 = d["bool"], None
            else:
                Ef, cs0 = d[J_LIST[j][0]]
            x = _cell_pnl_j(tk, Ef, cs0, j, kind, cst)
            acc = x if acc is None else acc + x
        S1[:, j] = acc.sum(0, dtype=np.float64)
        S2[:, j] = np.einsum("tc,tc->c", acc, acc, dtype=np.float64)
    n = n_trades(E_list, T)
    var = np.maximum(S2 - S1 * S1 / T, 1e-30)
    t = np.where(n >= min_trades, S1 / np.sqrt(var), -np.inf)
    if js is not None:
        mask = np.ones(NJ, bool)
        mask[list(js)] = False
        t[:, mask] = -np.inf
    return t, S1, n


def tstats(P: np.ndarray, n: np.ndarray, min_trades: int = MIN_TRADES):
    """P [NJ, T, nc] → t, Σ [nc, NJ]。t = Σ / sqrt(Σ² − (Σ)²/T)。取引数不足は −inf。"""
    T = P.shape[1]
    S1 = P.sum(1, dtype=np.float64).T
    S2 = np.einsum("jtc,jtc->cj", P, P, dtype=np.float64)
    var = np.maximum(S2 - S1 * S1 / T, 1e-30)
    t = np.where(n >= min_trades, S1 / np.sqrt(var), -np.inf)
    return t, S1


def min_trades_for(panel) -> int:
    """セルを採用する最小取引数。プール（3銘柄）は 90、単独は 30（建玉日が約 30 日以上）。"""
    return MIN_TRADES * len(panel.tks)


def to_2d(P):
    """[NJ, T, nc] → [T, nc*NJ]（列順は CELL_NAMES と同じ: cond が外側）。"""
    return np.ascontiguousarray(P.transpose(1, 2, 0).reshape(P.shape[1], -1))


# ----------------------------------------------------------------------------
# 定常ブートストラップ
# ----------------------------------------------------------------------------
def sb_indices(T: int, B: int, L: float, rng) -> np.ndarray:
    """Politis–Romano の定常ブートストラップ。int32 [B, T]"""
    restart = rng.random((B, T)) < (1.0 / L)
    restart[:, 0] = True
    starts = rng.integers(0, T, size=(B, T))
    t = np.arange(T)[None, :]
    last = np.maximum.accumulate(np.where(restart, t, 0), axis=1)
    s = np.take_along_axis(starts, last, axis=1)
    return ((s + (t - last)) % T).astype(np.int32)


def sb_counts(T: int, B: int, L: float, rng) -> np.ndarray:
    """各日が何回引かれたか float32 [B, T]。ブートストラップ平均 = counts @ X / T。"""
    idx = sb_indices(T, B, L, rng)
    off = (np.arange(B, dtype=np.int64)[:, None] * T + idx).ravel()
    return np.bincount(off, minlength=B * T).reshape(B, T).astype(np.float32)


_COUNTS_CACHE: dict = {}


def get_counts(T: int, B: int, L: float, seed: int) -> np.ndarray:
    """(T, B, L, seed) ごとに 1 度だけ作って使い回す（データに依らないので共通乱数として再利用してよい）。"""
    key = (T, B, float(L), seed)
    if key not in _COUNTS_CACHE:
        rng = np.random.default_rng([seed, int(L * 10), T])
        parts = [sb_counts(T, min(500, B - b0), L, rng) for b0 in range(0, B, 500)]
        _COUNTS_CACHE[key] = np.vstack(parts)
    return _COUNTS_CACHE[key]


def clear_counts():
    _COUNTS_CACHE.clear()


def spa_test(P2: np.ndarray, n: np.ndarray, B: int = 5000, L: float = 20, seed: int = 1, min_trades: int = MIN_TRADES, chunk: int = 500):
    """Hansen (2005) SPA。ベンチマークは「何もしない」(=0)。P2 [T, M]。
    返り値 dict: t (studentized), p_l/p_c/p_u, 各セルの未補正 p と一段階 maxT 補正 p。"""
    T, M = P2.shape
    ok = n >= min_trades
    X = P2[:, ok].astype(np.float32)
    dbar = X.mean(0, dtype=np.float64)
    bm = np.empty((B, X.shape[1]), np.float64)
    cnt_all = get_counts(T, B, L, seed)
    for b0 in range(0, B, chunk):
        b1 = min(B, b0 + chunk)
        bm[b0:b1] = (cnt_all[b0:b1] @ X) / T
    omega = np.sqrt(T) * bm.std(0, ddof=1)
    omega = np.maximum(omega, 1e-12)
    tk = np.sqrt(T) * dbar / omega
    thr = -np.sqrt(2 * np.log(np.log(T)))
    g_l = np.maximum(dbar, 0)
    g_c = np.where(tk >= thr, dbar, 0.0)
    g_u = dbar
    res = {}
    T_obs = max(tk.max(), 0.0)
    for nm, g in (("l", g_l), ("c", g_c), ("u", g_u)):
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
    res["dbar"] = dbar
    res["bm"] = bm
    return res


def full(arr_ok, ok, fill=np.nan):
    out = np.full(ok.shape, fill, float)
    out[ok] = arr_ok
    return out
