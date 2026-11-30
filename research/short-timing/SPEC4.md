# 追加検証の仕様 4（急落の入口になる回を、事前に見分けられるか）

作成 2026-11-26。`SPEC3.md` の続き。データ（`SPEC.md` §1）・時刻の規約（§2）・局面の定義（§3）はそのまま。

問い: 下落局面（とくに D1 = 長期は上向き）の塊のうち、20 日以内に大きく下げる回（2016-01、2020-02）を、
**その時点で分かる情報だけで**見分けられるか。

急落は 2 回しか無い。だから「見分ける指標を探す」のではなく、次の順で測る。

1. 候補の指標と向きを**先に全部決める**（下の 17 個 × 2 方向）。入口の日の値で、急落の塊がどれだけ上位に来るかを数え、
   「でたらめに 2 つの塊を急落と呼んだとき、34 通りのうち最良がどこまで行くか」と比べる。
2. 先行研究（`docs/bank-derisk-research.md` §4）の 4 指標・閾値をそのまま使った警報を毎日数え、
   急落の塊で点いたか、点いた時点でどれだけ下げが残っていたか、急落しなかった塊でどれだけ点いたか（空振り）を数える。
3. 標本を D0 全体に広げて同じことをする（急落の塊が増える）。

## 1. 行ごとの量

銀行 3 社 `8306.T`, `8316.T`, `8411.T`。各 CSV の全行、行番号 t = 0 … T−1、日付 d(t)。O = open、C = close。
`lr[j] = ln(C[j]/C[j−1])`（j ≥ 1）。年換算は 245。標準偏差はすべて ddof=1。

フラグ（`SPEC.md` §3。日 t のフラグは行 t−1 までの終値で決まる）: D0、D1 = D0 かつ SMA200 > SMA200(20 営業日前)。作れない行は False。

### 自分の銘柄の指標（行 t−1 までの終値だけ。必要な行が無ければ欠損）

| 名前 | 定義 |
|---|---|
| `dd60` | `C[t−1] / max(C[t−60 … t−1]) − 1` |
| `dd250` | `C[t−1] / max(C[t−250 … t−1]) − 1` |
| `ret5` | `C[t−1] / C[t−6] − 1` |
| `volr` | `std(lr[t−5 … t−1]) / std(lr[t−60 … t−1])` |
| `vol20` | `std(lr[t−20 … t−1]) · sqrt(245)` |
| `above200` | `C[t−1] / SMA200[t−1] − 1`（SMA200[s] = C[s−199 … s] の平均） |
| `k` | D0 エピソードの経過日数。D0 の立った行だけ定義（他は欠損）。D0 の立った行 t について、直前の D0 行 t' があり、その間の D0 でない行の数 `t − t' − 1` が 3 以下なら同じエピソード、そうでなければ t が新しいエピソードの開始。`k = t − 開始行 + 1` |
| `sync` | 日付 d(t) に D0 が立っている銀行の数（0〜3。その日付の行が無い銀行は 0） |

### 市場の指標（日付が d(t) より**厳密に小さい**最新の行 u。その系列の行番号で数える。必要な行が無ければ欠損）

| 名前 | 系列 | 定義 |
|---|---|---|
| `n225_d0` | `_N225.csv` | 行 u の終値までで評価した D0 の条件（C[u] < SMA20[u] かつ C[u] < SMA50[u] かつ SMA20[u] < SMA20[u−10] かつ SMA50[u] < SMA50[u−20]）。1 / 0。作れなければ 0 |
| `n225_ret5` | `_N225.csv` | `C[u] / C[u−5] − 1` |
| `n225_dd60` | `_N225.csv` | `C[u] / max(C[u−59 … u]) − 1` |
| `vix` | `_VIX.csv` | `C[u]` |
| `vixr` | `_VIX.csv` | `C[u] / mean(C[u−19 … u])` |
| `gspc_ret5` | `_GSPC.csv` | `C[u] / C[u−5] − 1` |
| `gspc_dd60` | `_GSPC.csv` | `C[u] / max(C[u−59 … u]) − 1` |
| `kre_dd60` | `KRE.csv` | `C[u] / max(C[u−59 … u]) − 1` |

### 警報（先行研究の閾値のまま。欠損は False）

`s1 = vixr > 1.25`、`s2 = volr > 1.8`、`s3 = dd60 < −0.12`、`s4 = kre_dd60 < −0.12`。
`count = s1 + s2 + s3 + s4`（17 個目の指標）。`alarm = count ≥ 2`。
（先行研究の規則は復帰にヒステリシスが付くが、ここでは付けない。その日の点灯数だけを見る。）

### 結果（事後。評価にだけ使う）

`r20 = O[t+20]/O[t] − 1`、`w20 = min(0, min_{j=t…t+19} C[j]/O[t] − 1)`。t + 20 ≤ T−1 の行で有効。

## 2. 塊（3 社をまとめた単位）

母集団 X ∈ {D1, D0}。暦 = 3 社の日付の和集合（昇順）。`A[d]` = その日付に X の立っている銀行が 1 社以上ある。
A が True の日付の連なりを塊とし、間の A が False の日付が 3 個以下なら同じ塊に繋ぐ。番号は開始日の順に 1 から。

- 塊の行 = X が立っていて、日付が塊の開始日〜終了日に入る（銘柄, t）。`n_rows`。
- `n_valid_w20` = そのうち w20 が有効な行の数。0 なら `crash20`・`crash10`・`min_w20` は欠損（評価から外す）。
- `crash20` = 有効な行に w20 ≤ −0.20 が 1 つでもあれば 1。`crash10` は −0.10。`min_w20` = 有効な行の w20 の最小。
- 入口の値 `entry_<指標>` = 開始日の行（X の立っている銀行）について、欠損でない値の平均。全部欠損なら欠損。
- `n_alarm_rows` = 塊の行のうち alarm が True の数。`first_alarm_date` = その最初の日付（無ければ空）。

出力 `checkpoint_clusters.csv`:
`universe,cluster_no,start,end,n_rows,n_valid_w20,crash20,crash10,min_w20,entry_dd60,entry_dd250,entry_ret5,entry_volr,entry_vol20,entry_above200,entry_k,entry_sync,entry_n225_d0,entry_n225_ret5,entry_n225_dd60,entry_vix,entry_vixr,entry_gspc_ret5,entry_gspc_dd60,entry_kre_dd60,entry_count,n_alarm_rows,first_alarm_date`

## 3. 入口の日の値で並べる（塊が単位）

母集団 × 標的（crash20 / crash10）× 指標 17 × 向き（`hi` = 値が大きいほど警戒、`lo` = 小さいほど警戒）。評価できる塊（標的が欠損でない）M 個。
警戒度 `s` = 入口の値（hi）または その符号反転（lo）。欠損は −∞（いちばん警戒が低い）。

- `fa_all` = 急落でない塊のうち、`s ≥ 急落の塊の s の最小値` のものの数（急落を全部拾う閾値で一緒に拾う空振りの数）。
- `auc` = （急落の塊, 急落でない塊）の全ペアで `s_急落 > s_非急落` を 1、等しければ 0.5 として平均。

出力 `checkpoint_rank.csv`: `universe,target,indicator,direction,M,n_crash,fa_all,auc`（2 × 2 × 17 × 2 = 136 行）

偶然との比較（D1・crash20 だけ突き合わせる。急落の塊は 2 個）:
M 個から 2 個を選ぶ全通りについて、その 2 個を急落と呼んだときの「34 通りの最小 fa_all」「34 通りの最大 auc」を出す。
`p_min_fa` = 最小 fa_all が実際の値以下になった組の割合、`p_max_auc` = 最大 auc が実際の値 − 1e−12 以上になった組の割合（実際の組も数える）。

出力 `checkpoint_null.csv`（D1・crash20 の 1 行でよい）: `universe,target,M,n_crash,n_subsets,obs_min_fa,p_min_fa,obs_max_auc,p_max_auc`

## 4. 警報を毎日数える

### 4-1. 行ごと

母集団の行のうち r20 が有効なもの。群: `all`、`alarm1`、`alarm0`、`s1_on`〜`s4_on`。
出力 `checkpoint_alarm.csv`: `universe,group,n,n_dates,mean_r20,med_r20,p_w10,p_w20`
（`p_w10` = P(w20 ≤ −0.10)、`p_w20` = P(w20 ≤ −0.20)。2 × 7 = 14 行）

### 4-2. 規則ごと・塊ごと

規則 ∈ {`s1`, `s2`, `s3`, `s4`, `count1`, `count2`, `count3`, `count4`}（`countm` = count ≥ m）。
評価できる塊 M 個（crash20 が欠損でない）について、塊の行に規則が True の行が 1 つでもあれば「点いた塊」。

- `n_rule_clusters` = 点いた塊の数 K、`crash_caught` = そのうち標的の塊の数 x、`false_alarm_clusters` = K − x。
- `hyper_p` = M 個のうち K 個が点いているとき、標的の n 個のうち x 個以上が点いた塊に入る超幾何確率。
- 行ごと（母集団の行で r20 が有効なもの。評価できない塊の行も含む）: `n_rows_on`・`n_rows_off`、
  `p_on`・`p_off` = 規則が True / False の行での P(w20 ≤ 閾値)（標的が crash20 なら −0.20、crash10 なら −0.10）、
  `mean_r20_on`・`mean_r20_off`。

出力 `checkpoint_sweep.csv`: `universe,target,rule,M,n_crash,n_rule_clusters,crash_caught,false_alarm_clusters,hyper_p,n_rows_on,n_rows_off,p_on,p_off,mean_r20_on,mean_r20_off`（2 × 2 × 8 = 32 行）

### 4-3. 点いた後

m ∈ {2, 3}（count ≥ m）。母集団の塊ごと（評価できない塊も含む）に、銘柄ごとの「塊の行のうち count ≥ m の最初の行」を取る。
その行（1〜3 行）について、`dd60`（点いた時点までの下げ）・`r20`・`w20` を、欠損を除いて平均する（全部欠損なら欠損）。`n_tk` = 行数。
1 行も無い塊は出力しない。

出力 `checkpoint_after_alarm.csv`: `universe,m,cluster_no,start,first_date,crash20,crash10,n_tk,dd60_at,r20,w20`
（`first_date` = その塊で count ≥ m が最初に立った日付）

## 5. 行の突き合わせ

出力 `checkpoint_rows.csv`: `ticker,universe,indicator,n_rows,n_valid,sum`
（3 銘柄 × 2 母集団 × {17 指標, s1, s2, s3, s4, alarm} = 132 行。母集団の行について、欠損でない数とその合計。真偽は 1/0。）

## 6. 置き場所と約束

- 本体: `crash/`、出力 `out/crash/`。独立の突き合わせ: `check/check4.py`、出力 `out/check4/`（同じファイル名）。
- 突き合わせ担当は `SPEC.md` §1〜§3 とこの文書だけを読む。`crash/`・`out/crash/`・他の担当のコードと出力は読まない。
- 許容差は 1e-9（絶対値）。Python 3.14 + pandas/numpy。
- **git の commit / add / ブランチ操作はしない。** `app/` に触れない。データは取得し直さない。
- 仕様に誤り・曖昧さを見つけたら、仕様どおりの結果を出したうえで `out/check4/NOTES4.md` に書く。
