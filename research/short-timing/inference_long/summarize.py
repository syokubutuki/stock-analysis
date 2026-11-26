"""買い側: 各スクリプトの出力を読み、RESULTS.md に載せる表を out/inference_long/summary_tables.md にまとめる。"""
import glob
import os
import warnings

import numpy as np
import pandas as pd

import core

warnings.filterwarnings("ignore")
pd.set_option("display.width", 250)
pd.set_option("display.max_columns", 60)
OUT = core.OUT
L = []


def P(*a):
    s = " ".join(str(x) for x in a)
    print(s)
    L.append(s)


def md(df, floatfmt="%.2f"):
    df = df.copy()
    for c in df.columns:
        if df[c].dtype.kind == "f":
            df[c] = df[c].map(lambda x: "" if pd.isna(x) else floatfmt % x)
    head = "| " + " | ".join(map(str, df.columns)) + " |"
    sep = "|" + "|".join(["---"] * len(df.columns)) + "|"
    rows = ["| " + " | ".join(map(str, r)) + " |" for r in df.values]
    return "\n".join([head, sep] + rows)


def fam_slice(null):
    return slice(1, None) if null.startswith("a") else slice(0, None)


# ---------------------------------------------------------------- I1
i1 = pd.read_csv(f"{OUT}/i1_regime.csv")
P("# I1 局面の価値\n")
cols1 = ["h", "n_trades", "n_all", "gross_regime_bp", "gross_all_bp", "net_regime_bp", "net_t", "net_ci_lo_bp", "net_ci_hi_bp",
         "net_all_bp", "net_all_t", "diff_net_bp", "diff_net_t", "diff_net_ci_lo_bp", "diff_net_ci_hi_bp", "boot_p_net_gt0"]
for pn in ["pooled"]:
    for kind in ["simple", "log"]:
        for fr in (0.0, 0.028):
            d = i1[(i1.panel == pn) & (i1.regime == "D0") & (i1.kind == kind) & (i1.c0_bp == 10) & (i1["mode"] == "open") & (i1.fee_rate == fr)]
            P(f"\n## {pn} D0 {kind} 始値建て 費用10bp {'現物' if fr == 0 else '信用買い金利2.8%'}（bp/取引）\n")
            P(md(d[cols1], "%.1f"))
d = i1[(i1.panel == "pooled") & (i1.regime == "D0") & (i1.kind == "simple") & (i1.c0_bp == 10) & (i1["mode"] == "close") & (i1.fee_rate == 0)]
P("\n## pooled D0 simple 終値建て 10bp 現物\n")
P(md(d[cols1], "%.1f"))
P("\n## 局面定義・パネル別（始値建て、費用10bp、現物、h=1/5/20）\n")
d = i1[(i1.c0_bp == 10) & (i1["mode"] == "open") & (i1.h.isin([1, 5, 20])) & (i1.fee_rate == 0)]
P(md(d[["panel", "regime", "kind", "h", "n_trades", "gross_regime_bp", "gross_all_bp", "net_regime_bp", "net_t", "net_all_bp", "diff_net_bp", "diff_net_t", "net_ci_lo_bp", "net_ci_hi_bp"]], "%.1f"))
P("\n## パネル×定義のまとめ（10bp 現物、23 通りの (建て方,h)）\n")
d = i1[(i1.c0_bp == 10) & (i1.fee_rate == 0)]
g = d.groupby(["panel", "regime", "kind"]).agg(n_rows=("h", "size"), net_pos=("net_regime_bp", lambda v: int((v > 0).sum())),
                                              net_t_min=("net_t", "min"), net_t_max=("net_t", "max"),
                                              diff_t_min=("diff_net_t", "min"), diff_t_max=("diff_net_t", "max"),
                                              beats_all=("diff_net_bp", lambda v: int((v > 0).sum()))).reset_index()
P(md(g, "%.2f"))
P("\n## 費用感応度（pooled D0 始値建て、純 bp/取引 と t）\n")
d = i1[(i1.panel == "pooled") & (i1.regime == "D0") & (i1["mode"] == "open") & (i1.h.isin([0, 1, 3, 5, 10, 20, 60]))]
pv = d.pivot_table(index=["kind", "h"], columns=["fee_rate", "c0_bp"], values=["net_regime_bp", "net_t"])
P(pv.round(2).to_string())
P("\n## 全 i1 行: net_regime_bp>0:", int((i1.net_regime_bp > 0).sum()), "/", len(i1),
  " ; net_t>1.645:", int((i1.net_t > 1.645).sum()), " ; diff_net_t>1.645:", int((i1.diff_net_t > 1.645).sum()), " ; diff_net_t<-1.645:", int((i1.diff_net_t < -1.645).sum()))
x = i1[(i1.fee_rate == 0) & (i1.c0_bp == 10)]
P("  （10bp 現物のみ）行数", len(x), " net_t>1.645:", int((x.net_t > 1.645).sum()), " diff_net_t>1.645:", int((x.diff_net_t > 1.645).sum()), " diff_net_t<-1.645:", int((x.diff_net_t < -1.645).sum()))

# ---------------------------------------------------------------- I2 (c)
spa = pd.read_csv(f"{OUT}/i2c_spa_summary.csv")
P("\n# I2 (c) SPA / Reality Check\n")
P(md(spa[["panel", "regime", "kind", "c0_bp", "bench", "block_L", "n_cells", "n_cells_pos_mean", "best_cell", "best_n", "best_mean_net_bp", "best_t",
          "best_mean_raw_net_bp", "best_mJ_bp", "T_spa", "p_spa_lower", "p_spa_consistent", "p_rc_upper", "null_max_q50", "null_max_q95"]], "%.3f"))
for b in ("zero", "excess"):
    x = spa[(spa.bench == b) & (spa.block_L == 20)]
    P(f"\nSPA({b}, L=20) の p_c 最小: 全構成 {x.p_spa_consistent.min():.3f}; 10bp {x[x.c0_bp == 10].p_spa_consistent.min():.3f}; 0bp {x[x.c0_bp == 0].p_spa_consistent.min():.3f}; 30bp {x[x.c0_bp == 30].p_spa_consistent.min():.3f}")

# ---------------------------------------------------------------- I2 (a)(b)
P("\n# I2 (a)(b) 並べ替えヌル\n")
rows = []
nulls = {}
for f in sorted(glob.glob(f"{OUT}/nulls/*.npz")):
    z = np.load(f)
    pn, rg, kind, null, reps, seed, c0 = z["meta"]
    tn = z["t_null"]
    if len(tn) < 500:
        continue  # 動作確認用の短い実行は使わない
    t = z["t_obs"]
    n = z["n_obs"]
    S = z["S_obs"]
    sl = fam_slice(null)
    nullmax = tn[:, sl].reshape(len(tn), -1).max(1)
    obs = t[sl].max()
    ci = int(np.argmax(np.where(np.arange(core.NC)[:, None] >= sl.start, t, -np.inf)))
    c, j = divmod(ci, core.NJ)
    mt = 30 * (3 if pn == "pooled" else 1)
    m_obs = np.where(n >= mt, S / np.maximum(n, 1), -np.inf)
    mn = z["m_null"][:, sl].reshape(len(tn), -1).max(1)
    rows.append(dict(panel=pn, regime=rg, kind=kind, null=null, reps=len(tn),
                     obs_max_t=obs, best_cell=core.CELL_NAMES[ci],
                     null_q50=np.median(nullmax), null_q90=np.percentile(nullmax, 90), null_q95=np.percentile(nullmax, 95), null_q99=np.percentile(nullmax, 99),
                     p_max=(1 + (nullmax >= obs).sum()) / (1 + len(tn)),
                     obs_best_mean_bp=m_obs[sl].max() * 1e4, null_best_mean_bp_q50=np.median(mn) * 1e4, null_best_mean_bp_q95=np.percentile(mn, 95) * 1e4,
                     p_best_mean=(1 + (mn >= m_obs[sl].max()).sum()) / (1 + len(tn))))
    nulls[(pn, rg, kind, null)] = (t, n, S, tn, nullmax)
nd = pd.DataFrame(rows)
if len(nd):
    nd.to_csv(f"{OUT}/i2ab_summary.csv", index=False, lineterminator="\n", float_format="%.5g")
    P(md(nd, "%.3f"))

# 上位10セル: 未補正 p と補正後 p を 3 種のヌルで並べる
for kind, gsuf in (("simple", ""), ("log", ""), ("simple_ex", "_ex")):
    key = ("pooled", "D0", kind)
    g = f"{OUT}/grid_obs_pooled_D0_{kind.replace('_ex', '')}{gsuf}.npz"
    if not os.path.exists(g):
        continue
    G = np.load(g)
    t = G["t"]
    order = np.argsort(-t.reshape(-1))[:10]
    rows = []
    for r, ci in enumerate(order):
        c, j = divmod(ci, core.NJ)
        m, h = core.J_LIST[j]
        row = dict(rank=r + 1, cell=core.CELL_NAMES[ci], n=int(G["n"][c, j]), mean_net_bp=G["S1"][c, j] / G["n"][c, j] * 1e4, t=t[c, j],
                   p_normal=float(1 - __import__("scipy.stats").stats.norm.cdf(t[c, j])),
                   c_unadj=G["p_unadj"][c, j], c_adj=G["p_adj"][c, j], c_adj_consistent=G["p_adj_c"][c, j],
                   raw_mean_net_bp=G["S1_raw"][c, j] / G["n"][c, j] * 1e4, mJ_bp=G["mJ"][j] * 1e4)
        for null in ("a_iid", "a_shift", "b_shuf", "b_shift"):
            k = key + (null,)
            if k in nulls:
                t0, n0, S0, tn, nullmax = nulls[k]
                if null.startswith("a") and c == 0:
                    row[null + "_unadj"] = np.nan
                    row[null + "_adj"] = np.nan
                else:
                    row[null + "_unadj"] = (1 + (tn[:, c, j] >= t0[c, j]).sum()) / (1 + len(tn))
                    row[null + "_adj"] = (1 + (nullmax >= t0[c, j]).sum()) / (1 + len(tn))
        rows.append(row)
    tt = pd.DataFrame(rows)
    tt.to_csv(f"{OUT}/i2_top10_pooled_D0_{kind}.csv", index=False, lineterminator="\n", float_format="%.5g")
    P(f"\n## 上位10セル pooled D0 {kind}（費用10bp）: 未補正 p / 補正後 p\n")
    P(md(tt, "%.3f"))

# I1 用: ALL セルの (b') p（局面を無作為にずらしたときより良いか / 悪いか）
for kind in ("simple", "simple_ex", "log"):
    k = ("pooled", "D0", kind, "b_shift")
    if k in nulls:
        t0, n0, S0, tn, nullmax = nulls[k]
        rows = []
        for j, (m, h) in enumerate(core.J_LIST):
            if m != "open":
                continue
            rows.append(dict(h=h, t_obs=t0[0, j], null_q05=np.percentile(tn[:, 0, j], 5), null_q50=np.median(tn[:, 0, j]), null_q95=np.percentile(tn[:, 0, j], 95),
                             p_better=(1 + (tn[:, 0, j] >= t0[0, j]).sum()) / (1 + len(tn)), p_worse=(1 + (tn[:, 0, j] <= t0[0, j]).sum()) / (1 + len(tn))))
        P(f"\n## I1 補助: 局面内すべて(ALL)の t を、局面フラグを巡回シフトした帰無分布と比べる（pooled D0 {kind}、始値建て）\n")
        P(md(pd.DataFrame(rows), "%.3f"))

# ---------------------------------------------------------------- I3
wf = pd.read_csv(f"{OUT}/i3_walkforward.csv")
P("\n# I3 ウォークフォワード\n")
cols = ["panel", "regime", "kind", "c0_bp", "variant", "oos_start", "n_periods", "strat_n", "strat_mean_bp", "strat_t", "strat_mean_ci_bp",
        "all_n", "all_mean_bp", "all_t", "vsall_mean_bp", "vsall_t", "vsall_ci_bp",
        "base_n", "base_mean_bp", "base_t", "diff_mean_bp", "n_switch", "n_distinct_cells", "n_distinct_h", "n_distinct_cond"]
P(md(wf[cols], "%.2f"))
pk = pd.read_csv(f"{OUT}/i3_picks.csv")
for vv in ("t", "t_excess"):
    d = pk[(pk.panel == "pooled") & (pk.regime == "D0") & (pk.kind == "simple") & (pk.c0_bp == 10) & (pk.variant == vv)]
    P(f"\n## 選ばれたセルの推移（pooled D0 simple 10bp, 変種 {vv}）\n")
    P(md(d[["year", "cond", "mode", "h", "is_stat", "n_trades"]], "%.2f"))
x = wf[(wf.c0_bp == 10)]
P("\nI3 全行（10bp）: strat_t>1.645:", int((x.strat_t > 1.645).sum()), "/", len(x), " max", round(x.strat_t.max(), 2),
  "; vsall_t>1.645:", int((x.vsall_t > 1.645).sum()), " max", round(x.vsall_t.max(), 2), "; vsall_mean>0:", int((x.vsall_mean_bp > 0).sum()))
P("I3 全行（全費用）: strat_t>1.645:", int((wf.strat_t > 1.645).sum()), "/", len(wf), "; vsall_t>1.645:", int((wf.vsall_t > 1.645).sum()), " max", round(wf.vsall_t.max(), 2))

# ---------------------------------------------------------------- I5
ho = pd.read_csv(f"{OUT}/i5_holdout_summary.csv")
P("\n# I5 時代ホールドアウト（〜2018 で設計、2019〜 で検証）\n")
cols = ["panel", "regime", "kind", "c0_bp", "n_cells_both", "spearman_t", "spearman_excess_mean", "valid_all_cells_share_pos", "top_decile_valid_share_pos",
        "top_decile_valid_mean_t", "valid_mean_t_all_cells", "best_cond", "best_mode", "best_h", "best_design_n", "best_design_mean_bp", "best_design_t",
        "best_valid_n", "best_valid_mean_bp", "best_valid_t", "best_valid_all_mean_bp", "best_valid_excess_bp",
        "design_ALL_open_h5_bp", "valid_ALL_open_h5_bp", "valid_ALL_open_h5_t", "valid_alldays_open_h5_bp",
        "spearman_vs_alldays_mean", "valid_share_beats_alldays", "top_decile_share_beats_alldays",
        "spearman_t_excess", "excess_top_decile_valid_share_pos", "excess_top_decile_valid_mean_t",
        "exbest_cond", "exbest_mode", "exbest_h", "exbest_design_excess_t", "exbest_valid_excess_bp", "exbest_valid_excess_t"]
P(md(ho[[c for c in cols if c in ho.columns]], "%.2f"))
t5 = pd.read_csv(f"{OUT}/i5_holdout_top10.csv")
for kind in ("simple", "log"):
    for b in ("zero", "excess"):
        d = t5[(t5.panel == "pooled") & (t5.regime == "D0") & (t5.kind == kind) & (t5.c0_bp == 10) & (t5.bench == b)]
        P(f"\n## 設計期間の上位10セル（順位: {b}）と検証期間の成績（pooled D0 {kind} 10bp）\n")
        P(md(d[["rank", "cond", "mode", "h", "design_n", "design_mean_bp", "design_t", "design_excess_bp", "design_excess_t",
                "valid_n", "valid_mean_bp", "valid_t", "valid_all_mean_bp", "valid_excess_bp", "valid_excess_t"]], "%.2f"))
x = ho[ho.c0_bp == 10]
P("\nI5 全構成（10bp）: 設計最良の検証 t>1.645:", int((x.best_valid_t > 1.645).sum()), "/", len(x), " max", round(x.best_valid_t.max(), 2),
  "; 超過で選んだ最良の検証超過 t>1.645:", int((x.exbest_valid_excess_t > 1.645).sum()), " max", round(x.exbest_valid_excess_t.max(), 2),
  "; spearman_t 範囲", round(x.spearman_t.min(), 2), round(x.spearman_t.max(), 2), "; spearman_t_excess 範囲", round(x.spearman_t_excess.min(), 2), round(x.spearman_t_excess.max(), 2))

# ---------------------------------------------------------------- I4
P("\n# I4 検出力\n")
rows = []
allp = pd.concat([pd.read_csv(f, keep_default_na=False, na_values=[""]) for f in sorted(glob.glob(f"{OUT}/power/*.csv"))]) if glob.glob(f"{OUT}/power/*.csv") else pd.DataFrame()
for s, d in (allp.groupby("scenario") if len(allp) else []):
    s = "null0" if s == "null" else s  # "null" は CSV で欠損扱いになるため改名
    rows.append(dict(
        scenario=s, n_sims=len(d), regime_share=d.regime_share.mean(),
        net_o5_bp=d.net_all_o5_bp.mean(),
        pow_pre_o1=(d.t_all_o1 > 1.645).mean(), pow_pre_o5=(d.t_all_o5 > 1.645).mean(), pow_pre_o20=(d.t_all_o20 > 1.645).mean(),
        pow_diff_o5=(d.t_diff_o5 > 1.645).mean(),
        pow_spa_c_05=(d.spa_p_c < 0.05).mean(), pow_spa_c_10=(d.spa_p_c < 0.10).mean(), pow_rc_05=(d.spa_p_u < 0.05).mean(),
        pow_spa_ex_c_05=(d.spa_ex_p_c < 0.05).mean(), pow_spa_ex_c_10=(d.spa_ex_p_c < 0.10).mean(),
        mJ_o5_bp=d.mJ_o5_bp.mean(), pow_ex_all_o5=(d.t_ex_all_o5 > 1.645).mean(),
        pow_bshift_05=(d.bshift_all_p < 0.05).mean(), pow_ashift_k_05=(d.ashift_k_p < 0.05).mean(),
        pow_wf_vsall=(d.wf_vsall_t > 1.645).mean(), wf_vsall_mean_bp=d.wf_vsall_mean_bp.mean(),
        ho_best_valid_excess_bp=d.ho_best_valid_excess_bp.mean(), ex_best_is_k2to5=d.ex_best_cond.isin(["k=2-3", "k=4-5"]).mean(),
        pow_wf_t=(d.wf_t > 1.645).mean(), wf_t_mean=d.wf_t.mean(), wf_mean_bp=d.wf_mean_bp.mean(), pow_wf_beats_base=(d.wf_diff_t > 1.645).mean(),
        wf_gt0=(d.wf_mean_bp > 0).mean(),
        pow_ho=(d.ho_best_valid_t > 1.645).mean(), ho_spearman=d.ho_spearman.mean(),
        best_is_k2to5=d.best_cond.isin(["k=2-3", "k=4-5"]).mean(), bestk_is_k2to5=d.best_k_cond.isin(["k=2-3", "k=4-5"]).mean(),
        wf_share_k2to5=d.wf_share_k2to5.mean(), best_t_mean=d.best_t.mean(), best_mean_bp_median=d.best_mean_bp.median(),
    ))
if rows:
    pw = pd.DataFrame(rows)
    order = ["null0", "all5", "all10", "all20", "k2to5_30"]
    pw["o"] = pw.scenario.map({s: i for i, s in enumerate(order)})
    pw = pw.sort_values("o").drop(columns="o")
    pw.to_csv(f"{OUT}/i4_power_summary.csv", index=False, lineterminator="\n", float_format="%.4g")
    P(md(pw.T.reset_index().rename(columns={"index": "metric"}).pipe(lambda x: x.set_axis([str(c) for c in x.columns], axis=1)), "%.3f"))

open(f"{OUT}/summary_tables.md", "w", encoding="utf-8", newline="\n").write("\n".join(L) + "\n")
