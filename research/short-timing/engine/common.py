"""売り建タイミング検証 エンジン共通部（SPEC.md §2〜§6）。

時刻規約（SPEC §2）:
  行 t = 日本の立会日 t。判断は t の寄り前。使えるのは
   - 日本側: t-1 までの確定値（終値・高安）。→ 日次で計算した生の量 x[i]（i の終値まで使用）を
     shift(1) して行 t に置く: X[t] = x[t-1]。
   - 米国: 日付が t より厳密に小さい最新行（asof_strict）。
  執行: 最速で t の始値。

売りの対数リターン: g = -ln(P_exit / P_entry)。
純: n = g + ln(1 - c0) - 0.0115 * max(1, 暦日数) / 365。
"""
from __future__ import annotations

import os
import numpy as np
import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
DATA = os.path.join(ROOT, "data")
OUT = os.path.join(ROOT, "out", "engine")
os.makedirs(OUT, exist_ok=True)

BANKS = ["8306.T", "8316.T", "8411.T"]
TICKERS = BANKS + ["1615.T"]
REGIMES = ["D0", "D1", "D2", "D3", "D4"]
HS = [0, 1, 2, 3, 5, 8, 10, 15, 20, 30, 40, 60]
COSTS = {"n0": 0.0, "n10": 0.0010, "n30": 0.0030}
BORROW = 0.0115
BRIDGE = 3          # 消灯が連続3営業日以内なら同じエピソード
MIN_EXPANDING = 500  # 拡張窓の分位点の最低標本
WEEKDAY_JA = ["月", "火", "水", "木", "金", "土", "日"]


def load(sym: str) -> pd.DataFrame:
    f = sym.replace("^", "_") + ".csv"
    d = pd.read_csv(os.path.join(DATA, f), parse_dates=["time"]).set_index("time").sort_index()
    d = d[~d.index.duplicated(keep="last")]
    # 価格 <= 0 は欠損扱い（1615.T 2009-07-09 の open=0 の1点。DATA_NOTES 問題点2 の一部）
    for c in ("open", "high", "low", "close"):
        d.loc[d[c] <= 0, c] = np.nan
    return d


def asof_strict(series: pd.Series, idx: pd.DatetimeIndex) -> pd.Series:
    """idx の各日 t について、series の日付 < t の最新値（米国系列の当て方）。"""
    s = series.dropna()
    pos = s.index.searchsorted(idx, side="left") - 1
    vals = np.where(pos >= 0, s.values[np.clip(pos, 0, None)], np.nan)
    return pd.Series(vals, index=idx)


# ---------------------------------------------------------------- 局面フラグ

def raw_d0(c: pd.Series) -> pd.Series:
    """i の終値までで判定した D0 条件（未シフト）。NaN 期間は False。"""
    s20 = c.rolling(20).mean()
    s50 = c.rolling(50).mean()
    f = (c < s20) & (c < s50) & (s20 < s20.shift(10)) & (s50 < s50.shift(20))
    return f.fillna(False).astype(bool)


def raw_flags(c: pd.Series, n225_raw_d0_asof: pd.Series | None) -> pd.DataFrame:
    s50 = c.rolling(50).mean()
    s200 = c.rolling(200).mean()
    d0 = raw_d0(c)
    up200 = s200 > s200.shift(20)            # NaN 比較は False
    dn200 = s200 <= s200.shift(20)
    F = pd.DataFrame(index=c.index)
    F["D0"] = d0
    F["D1"] = d0 & up200
    F["D2"] = d0 & dn200
    F["D3"] = ((c < s50) & (s50 < s50.shift(20))).fillna(False)
    if n225_raw_d0_asof is not None:
        F["D4"] = d0 & n225_raw_d0_asof.reindex(c.index).fillna(False).astype(bool)
    return F.astype(bool)


def episodes(flag: np.ndarray, bridge: int = BRIDGE):
    """flag（行 t の局面フラグ）から エピソードID・経過日数 k を作る。

    実時間で分かる: 行 t で flag が立ったとき、直前の点灯行が bridge+1 行以内なら継続、
    そうでなければ新エピソード（k=1）。k は開始行からの営業日数（消灯日も数える）。
    消灯日は episode_id だけ継続（局面外のまま）。k は点灯日にのみ付ける。
    """
    n = len(flag)
    ep = np.full(n, -1, dtype=int)
    k = np.full(n, np.nan)
    start = -1
    last = -10**9
    eid = -1
    for i in range(n):
        if flag[i]:
            if i - last - 1 <= bridge and eid >= 0:
                # 継続: 間の消灯日にも ID を付ける
                ep[last + 1:i] = eid
            else:
                eid += 1
                start = i
            ep[i] = eid
            k[i] = i - start + 1
            last = i
    return ep, k


# ---------------------------------------------------------------- 条件変数

def expanding_tercile(x: pd.Series, min_n: int = MIN_EXPANDING) -> pd.Series:
    """行 t の値を、行 < t の値の拡張窓三分位で 0/1/2 に分類（最低 min_n 標本）。"""
    lo = x.expanding(min_periods=min_n).quantile(1 / 3).shift(1)
    hi = x.expanding(min_periods=min_n).quantile(2 / 3).shift(1)
    b = pd.Series(np.nan, index=x.index)
    ok = lo.notna() & x.notna()
    b[ok & (x <= lo)] = 0
    b[ok & (x > lo) & (x <= hi)] = 1
    b[ok & (x > hi)] = 2
    return b


def rsi_wilder(c: pd.Series, n: int = 14) -> pd.Series:
    d = c.diff()
    up = d.clip(lower=0).ewm(alpha=1 / n, adjust=False, min_periods=n).mean()
    dn = (-d.clip(upper=0)).ewm(alpha=1 / n, adjust=False, min_periods=n).mean()
    rs = up / dn
    return 100 - 100 / (1 + rs)


def k_bin(k):
    edges = [(1, 1, "k1"), (2, 3, "k2-3"), (4, 5, "k4-5"), (6, 10, "k6-10"),
             (11, 20, "k11-20"), (21, 40, "k21-40"), (41, 10**9, "k41+")]
    out = np.full(len(k), None, dtype=object)
    for a, b, lab in edges:
        m = (k >= a) & (k <= b)
        out[m] = lab
    return out


K_ORDER = ["k1", "k2-3", "k4-5", "k6-10", "k11-20", "k21-40", "k41+"]


def build_features(ticker: str, n225: pd.DataFrame, gspc: pd.DataFrame, kre: pd.DataFrame) -> pd.DataFrame:
    a = load(ticker)
    idx = a.index
    o, h, l, c = a.open, a.high, a.low, a.close
    # OHLC 不整合（DATA_NOTES 問題点2）対策: 経路用の高安は O/C を包含させる
    hh = pd.concat([h, o, c], axis=1).max(axis=1)
    ll = pd.concat([l, o, c], axis=1).min(axis=1)
    lc = np.log(c)
    r = lc.diff()

    F = pd.DataFrame(index=idx)
    F["open"], F["high"], F["low"], F["close"], F["volume"] = o, hh, ll, c, a.volume

    # N225 の生 D0（N225 自身の暦で i の終値まで）を「日付 < t」で当てる → 行 t の D4 用
    n225_raw = raw_d0(n225.close).astype(float)
    n225_for_t = asof_strict(n225_raw, idx)          # これはすでに t-1 以前の情報
    raw = raw_flags(c, None)
    for d in ["D0", "D1", "D2", "D3"]:
        F[d] = raw[d].shift(1, fill_value=False).astype(bool)     # 行 t = t-1 終値までの判定
    F["D4"] = F["D0"] & (n225_for_t.fillna(0) > 0.5)
    for d in REGIMES:
        ep, k = episodes(F[d].values)
        F[f"ep_{d}"] = ep
        F[f"k_{d}"] = k

    # --- 日本側の条件（すべて t-1 まで → shift(1)）
    s20 = c.rolling(20).mean()
    s200 = c.rolling(200).mean()
    F["sma200_up"] = (s200 > s200.shift(20)).where(s200.shift(20).notna()).shift(1)
    F["r1"] = r.shift(1)
    F["r3"] = (lc - lc.shift(3)).shift(1)
    F["z20"] = ((c - s20) / c.rolling(20).std()).shift(1)        # ボリンジャー型 z（価格の標準偏差）
    F["rsi14"] = rsi_wilder(c).shift(1)
    F["dd60"] = (c / hh.rolling(60).max() - 1).shift(1)           # 60日高値（日中高値）からの下落率
    F["sig20"] = r.rolling(20).std().shift(1)                      # X3 用: 日次対数リターンσ
    F["vol5"] = r.rolling(5).std().shift(1)
    F["vol60"] = r.rolling(60).std().shift(1)
    F["vratio"] = F.vol5 / F.vol60
    # --- 米国（日付 < t の最新行の日次リターン）
    for name, df in (("spx", gspc), ("kre", kre)):
        ur = np.log(df.close).diff()
        F[f"{name}_r1"] = asof_strict(ur, idx)

    # --- 区分
    F["T2_wd"] = [WEEKDAY_JA[d.weekday()] for d in idx]
    F["T4_r1sign"] = np.where(F.r1.isna(), None, np.where(F.r1 > 0, "up", "down_or_flat"))
    F["T4_r3ter"] = expanding_tercile(F.r3)
    F["T4_z20ter"] = expanding_tercile(F.z20)
    F["T4_rsi"] = pd.cut(F.rsi14, [-1, 30, 50, 101], labels=["<30", "30-50", ">50"], right=False).astype(object)
    F["T5_spx_sign"] = np.where(F.spx_r1.isna(), None, np.where(F.spx_r1 > 0, "up", "down_or_flat"))
    F["T5_kre_sign"] = np.where(F.kre_r1.isna(), None, np.where(F.kre_r1 > 0, "up", "down_or_flat"))
    F["T5_spx_ter"] = expanding_tercile(F.spx_r1)
    F["T5_kre_ter"] = expanding_tercile(F.kre_r1)
    dd = F.dd60
    F["T6_dd60"] = np.select([dd.isna(), dd > -0.08, dd > -0.15], [None, "0~-8%", "-8~-15%"], "<-15%")
    F["T6_vratio_ter"] = expanding_tercile(F.vratio)
    for col in ["T4_r3ter", "T4_z20ter", "T5_spx_ter", "T5_kre_ter", "T6_vratio_ter"]:
        F[col] = F[col].map({0.0: "T1_low", 1.0: "T2_mid", 2.0: "T3_high"}).astype(object)
    F["ticker"] = ticker
    return F


COND_COLS = ["T2_wd", "T4_r1sign", "T4_r3ter", "T4_z20ter", "T4_rsi",
             "T5_spx_sign", "T5_kre_sign", "T5_spx_ter", "T5_kre_ter", "T6_dd60", "T6_vratio_ter"]


# ---------------------------------------------------------------- 取引表

def _fwd_window_ext(arr: np.ndarray, start_off: int, length: int, fn):
    """各 t について arr[t+start_off : t+start_off+length] に fn(max/min) を当てる。足りなければ NaN。"""
    n = len(arr)
    out = np.full(n, np.nan)
    if length <= 0:
        return out
    from numpy.lib.stride_tricks import sliding_window_view
    if n < length:
        return out
    w = sliding_window_view(arr, length)       # w[j] = arr[j:j+length]
    v = fn(w, axis=1)
    for t in range(n):
        j = t + start_off
        if 0 <= j < len(v):
            out[t] = v[j]
    return out


def _fwd_argext(arr: np.ndarray, start_off: int, length: int, fn):
    n = len(arr)
    out = np.full(n, np.nan)
    from numpy.lib.stride_tricks import sliding_window_view
    if n < length or length <= 0:
        return out
    w = sliding_window_view(arr, length)
    v = fn(w, axis=1)
    for t in range(n):
        j = t + start_off
        if 0 <= j < len(v):
            out[t] = v[j]
    return out


def net(g, days, c0):
    return g + np.log(1 - c0) - BORROW * np.maximum(1, days) / 365.0


def build_trades(F: pd.DataFrame) -> pd.DataFrame:
    """全日（局面に関係なく）× 建て方 × h の取引表。局面列は後で付け、フィルタする。"""
    O, H, L, C = (F[x].values for x in ("open", "high", "low", "close"))
    dates = F.index.values
    n = len(F)
    rows = []
    base_cols = ["ticker"] + COND_COLS + [f"{d}" for d in REGIMES] + [f"ep_{d}" for d in REGIMES] + \
        [f"k_{d}" for d in REGIMES] + ["dd60", "sig20", "sma200_up"]
    base = F[base_cols].reset_index(drop=True)
    base.insert(0, "entry_date", F.index.values)
    for etype in ("open", "close"):
        for h in HS:
            if etype == "close" and h == 0:
                continue
            ent = O if etype == "open" else C
            exit_idx = np.arange(n) + h
            valid = exit_idx < n
            ex_i = np.clip(exit_idx, 0, n - 1)
            if etype == "open":
                ex = C[ex_i] if h == 0 else O[ex_i]
                # 経路: 高安は t..t+h-1 の日中（h=0 は t の日中のみ）、最後に返済の始値
                if h == 0:
                    pmax, pmin = H.copy(), L.copy()
                    amin = np.zeros(n)
                else:
                    hm = _fwd_window_ext(H, 0, h, np.max)
                    lm = _fwd_window_ext(L, 0, h, np.min)
                    am = _fwd_argext(L, 0, h, np.argmin)
                    pmax = np.fmax(hm, ex)
                    pmin = np.fmin(lm, ex)
                    amin = np.where(ex < lm, h, am)
            else:
                ex = C[ex_i]
                hm = _fwd_window_ext(H, 1, h, np.max)
                lm = _fwd_window_ext(L, 1, h, np.min)
                am = _fwd_argext(L, 1, h, np.argmin) + 1
                pmax, pmin, amin = hm, lm, am
            g = -np.log(ex / ent)
            days = (dates[ex_i] - dates).astype("timedelta64[D]").astype(float)
            mae = np.maximum(0, np.log(pmax / ent))     # 売りの逆行（上昇）
            mfe = np.maximum(0, np.log(ent / pmin))     # 売りの順行（下落）
            df = base.copy()
            df["entry_type"] = etype
            df["h"] = h
            df["exit_date"] = dates[ex_i]
            df["g"] = g
            df["days"] = days
            for cn, c0 in COSTS.items():
                df[cn] = net(g, days, c0)
            df["mae"] = mae
            df["mfe"] = mfe
            df["days_to_mfe"] = amin
            rows.append(df[valid])
    T = pd.concat(rows, ignore_index=True)
    T["year"] = pd.to_datetime(T.entry_date).dt.year
    return T


def regime_view(T: pd.DataFrame, d: str) -> pd.DataFrame:
    """定義 d の局面日の取引だけを、仕様の列名で返す。"""
    X = T[T[d]].copy()
    X["regime"] = d
    X["k"] = X[f"k_{d}"]
    X["episode_id"] = X[f"ep_{d}"]
    X["T1_k"] = k_bin(X["k"].values)
    X["weekday"] = X["T2_wd"]
    return X


# ---------------------------------------------------------------- 手仕舞い規則

def exit_x2(F: pd.DataFrame, d: str, cap: int = 60) -> pd.DataFrame:
    """X2: 局面日 t の始値で建て、フラグが消えた最初の行 s(>t) の始値で返済（上限 t+cap の始値）。

    解釈: 行 s のフラグは s-1 の終値で決まり寄り前に分かるので、消灯を知って最速で執行できるのは s の始値。
    """
    O, H, L = F.open.values, F.high.values, F.low.values
    f = F[d].values
    dates = F.index.values
    n = len(F)
    out = []
    for t in np.where(f)[0]:
        s = None
        for j in range(t + 1, min(n, t + cap + 1)):
            if not f[j]:
                s = j
                break
        if s is None:
            if t + cap < n:
                s = t + cap
            else:
                continue  # 返済日がデータ末尾を超える
        g = -np.log(O[s] / O[t])
        days = (dates[s] - dates[t]).astype("timedelta64[D]").astype(float)
        mae = max(0.0, np.log(max(H[t:s].max(), O[s]) / O[t]))
        out.append((dates[t], dates[s], s - t, g, days, mae, F[f"k_{d}"].values[t]))
    X = pd.DataFrame(out, columns=["entry_date", "exit_date", "hold", "g", "days", "mae", "k"])
    for cn, c0 in COSTS.items():
        X[cn] = net(X.g.values, X.days.values, c0)
    return X


def exit_x3(F: pd.DataFrame, d: str, m: float, hcap: int) -> pd.DataFrame:
    """X3: 始値建て、利確/損切りの幅 b = m·σ20·√hcap（σ20 は t-1 までの日次対数リターンσ）。

    t..t+hcap-1 の日足高安で判定。同日に両方触れたら損切り優先。約定は障壁価格、ただし
    その日の始値が障壁を越えて寄った場合は始値（窓）で約定。未到達なら t+hcap の始値で返済。
    """
    O, H, L = F.open.values, F.high.values, F.low.values
    sig = F.sig20.values
    f = F[d].values
    dates = F.index.values
    n = len(F)
    out = []
    for t in np.where(f)[0]:
        if t + hcap >= n or not np.isfinite(sig[t]):
            continue
        b = m * sig[t] * np.sqrt(hcap)
        e = O[t]
        sl, tp = e * np.exp(b), e * np.exp(-b)
        res, ex, j_ex = "time", O[t + hcap], t + hcap
        for j in range(t, t + hcap):
            hit_sl = H[j] >= sl
            hit_tp = L[j] <= tp
            if hit_sl:
                res, ex, j_ex = "sl", (max(O[j], sl) if j > t else sl), j
                break
            if hit_tp:
                res, ex, j_ex = "tp", (min(O[j], tp) if j > t else tp), j
                break
        g = -np.log(ex / e)
        days = (dates[j_ex] - dates[t]).astype("timedelta64[D]").astype(float)
        out.append((dates[t], dates[j_ex], j_ex - t, res, g, days))
    X = pd.DataFrame(out, columns=["entry_date", "exit_date", "hold", "result", "g", "days"])
    for cn, c0 in COSTS.items():
        X[cn] = net(X.g.values, X.days.values, c0)
    return X


# ---------------------------------------------------------------- 集計

def summarize(x: pd.Series) -> dict:
    x = pd.Series(x).dropna()
    nn = len(x)
    if nn == 0:
        return dict(n=0, mean=np.nan, median=np.nan, win=np.nan, sd=np.nan, t_naive=np.nan)
    sd = x.std(ddof=1) if nn > 1 else np.nan
    return dict(n=nn, mean=x.mean(), median=x.median(), win=(x > 0).mean(), sd=sd,
                t_naive=x.mean() / (sd / np.sqrt(nn)) if nn > 1 and sd > 0 else np.nan)


def first_per_episode(X: pd.DataFrame) -> pd.DataFrame:
    """各エピソードの最初の点灯日（k=1）の取引だけ。"""
    return X[X.k == 1]


def greedy_nonoverlap(X: pd.DataFrame) -> pd.DataFrame:
    """（銘柄・建て方・h ごとに）局面日を時系列に辿り、前の取引の返済日以降の最初の局面日で次を建てる。"""
    parts = []
    for (tk, et, h), g in X.sort_values("entry_date").groupby(["ticker", "entry_type", "h"]):
        ed = g.entry_date.values
        xd = g.exit_date.values
        keep = np.zeros(len(g), bool)
        nxt = np.datetime64("1900-01-01")
        for i in range(len(g)):
            if ed[i] >= nxt:
                keep[i] = True
                # 同日返済（h=0）の場合は翌日から
                nxt = xd[i] + np.timedelta64(1, "D") if h == 0 else xd[i]
        parts.append(g[keep])
    return pd.concat(parts) if parts else X.iloc[:0]
