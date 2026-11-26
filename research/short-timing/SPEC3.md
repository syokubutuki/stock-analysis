# 追加検証の仕様 3（買い持ちの人から見た下落局面）

作成 2026-11-26。`SPEC.md`・`SPEC2.md` の続き。データ（§1）・時刻の規約（§2）・局面の定義（§3）は `SPEC.md` のまま。

依頼者の問い: 下落局面で**買いの持ち高を持っている**とき、どう行動するかをどう考えればよいか。

これは検定ではなく、判断の材料になる 2 つの記述表を作る作業。最良の規則は探さない。

- H-1: 持ち続ける場合と、「下落局面の日は持たない」規則の、年率・最大下落・ボラの比較。
- H-2: ある日の寄りから持ち続けた場合の、h 日後の騰落と、途中の最安値の分布（全部の日／局面日）。

## 共通

- 銘柄: `8306.T`, `8316.T`, `8411.T`。各 CSV の**全行**（行番号 t = 0 … T−1）。O = open、C = close。高値・安値は使わない。
- フラグ（`SPEC.md` §3。日 t のフラグは行 t−1 までの終値で決める。t = 0 は False）:
  D0、D1 = D0 かつ SMA200 > SMA200(20 営業日前)、D2 = D0 かつ SMA200 ≤ SMA200(20 営業日前)。
  必要な SMA が作れない行は False（D1・D2 は SMA200 側が作れなければ False）。エピソードの連結はしない（フラグの立った日そのもの）。
- 時代（行 t の日付で分ける）: `e1` = 2012-12-31 まで、`e2` = 2013-01-01〜2019-12-31、`e3` = 2020-01-01 以降、`all` = 全部。
- 年換算は 245 営業日。
- 突き合わせの許容差は 1e-9（絶対値）。

## H-1. 持ち続ける vs 局面日は持たない

銘柄ごと、フラグ F ∈ {D0, D1, D2}、執行 ∈ {open, close}。

- 日次リターンの系列（長さ n = T−1、添字 t = 0 … T−2）:
  - open: `ret[t] = ln(O[t+1] / O[t])`
  - close: `ret[t] = ln(C[t+1] / C[t])`
- 持ち高: `pos[t] = 0`（F[t] が True）／`1`（False）。
  open は「日 t の寄りで判定どおりの持ち高にして翌日の寄りまで」。close は同じ判定を「日 t の引けで執行し翌日の引けまで」（1 場ぶん遅い執行。寄りの値が古い期間への感応度）。
- 切替: `sw[t] = |pos[t] − pos[t−1]|`（t ≥ 1）、`sw[0] = 0`。
- 規則の日次損益: `strat[t] = pos[t]·ret[t] + sw[t]·ln(1 − 0.0005)`（片道 5bp。税は入れない）。
- 持ち続ける: `hold[t] = ret[t]`。
- 系列 x（長さ m）の統計:
  - 年率（対数）`ann = sum(x) / (m / 245)`
  - ボラ `vol = std(x, ddof=1) · sqrt(245)`
  - 最大下落: `eq[−1] = 0`（開始前）、`eq[i] = x[0] + … + x[i]`。`dd = min_i ( eq[i] − max_{j ≤ i, j ≥ −1} eq[j] )`。報告値は `exp(dd) − 1`。
- 差 `d[t] = strat[t] − hold[t]`。`mean_diff_bp = mean(d) × 10000`。
  Newey–West の t: `γ_l = (1/m) Σ_{t=l}^{m−1} (d[t] − d̄)(d[t−l] − d̄)`、
  `V = ( γ_0 + 2 Σ_{l=1}^{20} (1 − l/21) γ_l ) / m`、`nw_t = d̄ / sqrt(V)`。
- 時代別は、全期間で作った `ret / pos / sw / strat / d` を行 t の日付で切り出して、その中だけで上の統計を取る（`eq` は時代の頭で 0 から。`sw` は切り出す前の値をそのまま使う）。
- `roundtrips_per_year = sum(sw) / 2 / (m / 245)`、`time_out = mean(F[t] が True, t = 0 … T−2 のうち切り出した範囲)`。

出力 `checkpoint_hold_rule.csv`（3 銘柄 × 3 フラグ × 2 執行 × 4 時代 = 72 行。該当行が 0 の組は n_days = 0・他は空欄）:

`ticker,flag,exec,era,n_days,ann_hold,ann_rule,dd_hold,dd_rule,vol_hold,vol_rule,roundtrips_per_year,time_out,mean_diff_bp,nw_t`

（`ann_*`・`vol_*` は小数。例 0.065 = 年 6.5%。`dd_*` は負の小数。）

## H-2. その日の寄りから持ち続けた場合の分布

建てる日 t の群 G ∈ {`all`, `D0`, `D1`, `D2`, `nonD0`}（`nonD0` = D0 が False の全部の日。t = 0 も含む）。h ∈ {5, 20, 60}。
t + h ≤ T−1 の行だけ使う。3 銘柄をプール（行を積む）。時代は建てる日 t の日付。

- `r = O[t+h] / O[t] − 1`
- `w = min( 0, min_{j = t … t+h−1} C[j] / O[t] − 1 )`（途中の最安の終値。建値より下がらなければ 0）
- 統計: `n`、`n_dates`（プールした行の日付の種類数）、`n_runs`（銘柄ごとに、その群・その時代・その h で有効な行について、行番号が連続する塊の数を数え、3 銘柄で合計）、
  `mean_r`、`med_r`、`q05_r`、`q25_r`（分位点は線形補間。numpy の既定）、`p_r_lt_m10` = P(r < −0.10)、
  `med_w`、`q05_w`、`p_w_le_m10` = P(w ≤ −0.10)、`p_w_le_m20` = P(w ≤ −0.20)。

出力 `checkpoint_hold_dist.csv`（5 群 × 4 時代 × 3 h = 60 行）:

`group,era,h,n,n_dates,n_runs,mean_r,med_r,q05_r,q25_r,p_r_lt_m10,med_w,q05_w,p_w_le_m10,p_w_le_m20`

### この先 20 日の値動きの荒さ

`lr[j] = ln(C[j] / C[j−1])`（j ≥ 1）。`vol20[t] = std( lr[t], …, lr[t+19], ddof=1 ) · sqrt(245)`。t ≥ 1 かつ t + 19 ≤ T−1 の行で有効。

出力 `checkpoint_hold_vol.csv`（5 群 × 4 時代 = 20 行）: `group,era,n,med_vol20,q90_vol20`

## 置き場所と約束

- 本体: `holder/`、出力 `out/holder/`。独立の突き合わせ: `check/check3.py`、出力 `out/check/`（同じ 3 つのファイル名）。
- 突き合わせ担当は `SPEC.md` §1〜§3 とこの文書だけを読む。`holder/`・`out/holder/`・他の担当のコードと出力は読まない。
- Python 3.14 + pandas/numpy。**git の commit / add / ブランチ操作はしない。** `app/` に触れない。データは取得し直さない。
- 仕様に誤り・曖昧さを見つけたら、仕様どおりの結果を出したうえで `out/check/NOTES3.md` に書く。
