"""shift の向き・米国の当て方・売り符号・経路指標・エピソード結合を、手計算できる小例で検証する。

実行: python research/short-timing/engine/test_timing.py   （失敗すると AssertionError）
"""
import numpy as np
import pandas as pd
import common as cm

log = []

# --- 1) 局面フラグは t-1 の終値までで決まる（行 t に置く）
# 60日上昇のあと急落させ、D3 生条件（C<SMA50 かつ SMA50<SMA50(20前)）が初めて真になる終値の日 i* を探し、
# 行フラグが i*+1 で初めて立つことを確かめる。
idx = pd.bdate_range("2020-01-01", periods=120)
c = pd.Series(np.r_[np.linspace(100, 160, 60), np.linspace(160, 100, 60)], index=idx)
raw = ((c < c.rolling(50).mean()) & (c.rolling(50).mean() < c.rolling(50).mean().shift(20)))
i_star = int(np.argmax(raw.values))
row = raw.shift(1, fill_value=False).astype(bool)
assert raw.values[i_star] and not raw.values[:i_star].any()
assert int(np.argmax(row.values)) == i_star + 1
log.append(f"(1) 生条件が初めて真になる終値の日 = 行{i_star}（{idx[i_star].date()}）→ 行フラグの初点灯 = 行{i_star+1}"
           f"（{idx[i_star+1].date()}）。行 t のフラグは t-1 終値までの判定 = shift(+1)。")
# その日の値動き: 行 i*+1 の始値で建てると、i* の終値（判定に使った価格）は見えている・i*+1 の終値は見えていない。

# --- 2) 米国の当て方は「日付 < t」
us = pd.Series([1.0, 2.0, 3.0], index=pd.to_datetime(["2026-11-20", "2026-11-21", "2026-11-24"]))
jp = pd.to_datetime(["2026-11-21", "2026-11-24", "2026-11-25"])
v = cm.asof_strict(us, jp).values
assert list(v) == [1.0, 2.0, 3.0], v
log.append("(2) 米国 {11-20:1, 11-21:2, 11-24:3} を日本 {11-21, 11-24, 11-25} に当てると [1, 2, 3]。"
           "同じ日付（11-21→11-21 の 2）は使わない＝厳密に小さい日付。")

# --- 3) 売りの符号
assert np.isclose(-np.log(90 / 100), 0.10536, atol=1e-5)
log.append("(3) 100 で売り 90 で買い戻し → g = −ln(90/100) = +0.1054（利益が正）。")

# --- 4) 経路指標・取引表（合成 OHLC）
idx = pd.bdate_range("2021-01-04", periods=6)
F = pd.DataFrame({"open": [100, 102, 98, 95, 97, 99.], "high": [103, 104, 99, 97, 100, 101.],
                  "low": [99, 97, 94, 93, 96, 98.], "close": [101, 99, 96, 96, 98, 100.],
                  "volume": 1}, index=idx)
for col in cm.COND_COLS:
    F[col] = "x"
for d in cm.REGIMES:
    F[d] = True
    F[f"ep_{d}"] = 0
    F[f"k_{d}"] = np.arange(1, 7)
F["dd60"] = F["sig20"] = F["sma200_up"] = 0.0
F["ticker"] = "TEST"
T = cm.build_trades(F)
r = T[(T.entry_type == "open") & (T.h == 2)].iloc[0]   # 行0 始値100 → 行2 始値98
assert np.isclose(r.g, -np.log(98 / 100))
assert np.isclose(r.mae, np.log(104 / 100))              # 行0,1 の高値 max=104
assert np.isclose(r.mfe, np.log(100 / 97))               # 行0,1 の安値 min=97、返済始値98
assert r.days_to_mfe == 1
r0 = T[(T.entry_type == "open") & (T.h == 0)].iloc[0]
assert np.isclose(r0.g, -np.log(101 / 100))
rc = T[(T.entry_type == "close") & (T.h == 1)].iloc[0]   # 行0 終値101 → 行1 終値99、経路は行1の高安
assert np.isclose(rc.g, -np.log(99 / 101)) and np.isclose(rc.mae, np.log(104 / 101))
assert np.isclose(r.n10, r.g + np.log(1 - 0.001) - 0.0115 * 2 / 365)  # 月→水 = 暦2日
# 末尾超えは除外: 6行で open h=5 は行0のみ
assert (T[(T.entry_type == "open") & (T.h == 5)]).shape[0] == 1
log.append("(4) 合成OHLCで 始値100→2日後始値98: g=+0.0202、MAE=ln(104/100)、MFE=ln(100/97)（1日目安値）、"
           "純n10 = g + ln(0.999) − 0.0115×2/365。返済日が末尾を超える取引は表に入らない。")

# --- 5) エピソードの結合（消灯3日以内は同一）と k
f = np.array([1, 1, 0, 0, 0, 1, 0, 0, 0, 0, 1], bool)
ep, k = cm.episodes(f)
assert list(ep) == [0, 0, 0, 0, 0, 0, -1, -1, -1, -1, 1], ep
assert k[5] == 6 and k[10] == 1
log.append("(5) フラグ 1100010000 1: 消灯3日で再点灯→同じエピソード（行5の k=6）。消灯4日→新エピソード（k=1）。")

print("\n".join(log))
with open(cm.os.path.join(cm.OUT, "timing_checks.txt"), "w", encoding="utf-8") as fh:
    fh.write("\n".join(log) + "\nALL PASSED\n")
print("ALL PASSED")
