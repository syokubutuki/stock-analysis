"""RESULTS.md 用の抜粋表（markdown）を out/engine/_excerpt.md に書き出す。"""
import os
import pandas as pd
import common as cm

O = cm.OUT
r = lambda f: pd.read_csv(os.path.join(O, f))
pct = lambda x: f"{x*100:+.2f}" if pd.notna(x) else "—"
pc = lambda x: f"{x*100:.1f}" if pd.notna(x) else "—"
out = []


def md(df):
    cols = list(df.columns)
    s = "| " + " | ".join(map(str, cols)) + " |\n|" + "---|" * len(cols) + "\n"
    for _, row in df.iterrows():
        s += "| " + " | ".join(map(str, row.values)) + " |\n"
    return s


A = r("A_baseline.csv")
for tk in ["POOL3", "8306.T", "8316.T", "8411.T", "1615.T"]:
    rows = []
    for h in [0, 1, 2, 3, 5, 10, 20, 40, 60]:
        rec = {"h": h}
        for side in ("in", "out", "all"):
            q = A[(A.regime == "D0") & (A.ticker == tk) & (A.side == side) & (A.entry_type == "open") & (A.h == h)].iloc[0]
            rec[f"{side} 平均g%"] = pct(q.g_mean)
            if side == "in":
                rec["in 中央値%"] = pct(q.g_median); rec["in 勝率%"] = pc(q.g_win); rec["in sd%"] = pc(q.g_sd)
                rec["in 純n10%"] = pct(q.n10_mean); rec["in n"] = int(q.n); rec["in t素朴"] = f"{q.g_t_naive:+.2f}"
        rows.append(rec)
    out.append(f"### A {tk} D0 始値売り\n\n" + md(pd.DataFrame(rows)))

A16 = r("A_1615_since2012-06.csv")
rows = []
for h in [1, 5, 20, 60]:
    q = A16[(A16.regime == "D0") & (A16.side == "in") & (A16.entry_type == "open") & (A16.h == h)].iloc[0]
    q2 = A16[(A16.regime == "D0") & (A16.side == "all") & (A16.entry_type == "open") & (A16.h == h)].iloc[0]
    rows.append({"h": h, "in n": int(q.n), "in 平均g%": pct(q.g_mean), "in 中央値%": pct(q.g_median), "all 平均g%": pct(q2.g_mean)})
out.append("### A 1615.T 2012-06以降\n\n" + md(pd.DataFrame(rows)))

rows = []
for d in cm.REGIMES:
    for h in [1, 5, 20, 60]:
        q = A[(A.regime == d) & (A.ticker == "POOL3") & (A.side == "in") & (A.entry_type == "open") & (A.h == h)].iloc[0]
        rows.append({"定義": d, "h": h, "n": int(q.n), "平均g%": pct(q.g_mean), "中央値%": pct(q.g_median),
                     "勝率%": pc(q.g_win), "純n10%": pct(q.n10_mean), "純n30%": pct(q.n30_mean)})
out.append("### A POOL3 定義別（局面内・始値売り）\n\n" + md(pd.DataFrame(rows)))

NO = r("A_nonoverlap.csv")
NA = r("A_nonoverlap_alldays.csv")
rows = []
for d in ["D0", "D1", "D2", "D4"]:
    for sch in ("first_per_episode", "greedy_nonoverlap"):
        for h in [1, 5, 10, 20]:
            q = NO[(NO.regime == d) & (NO.ticker == "POOL3") & (NO.scheme == sch) & (NO.entry_type == "open") & (NO.h == h)]
            if len(q) == 0:
                continue
            q = q.iloc[0]
            rows.append({"定義": d, "方式": sch, "h": h, "n": int(q.n), "平均g%": pct(q.g_mean), "中央値%": pct(q.g_median),
                         "勝率%": pc(q.g_win), "純n10%": pct(q.n10_mean), "t素朴": f"{q.g_t_naive:+.2f}"})
for h in [1, 5, 10, 20]:
    q = NA[(NA.ticker == "POOL3") & (NA.entry_type == "open") & (NA.h == h)].iloc[0]
    rows.append({"定義": "全日", "方式": "greedy_nonoverlap", "h": h, "n": int(q.n), "平均g%": pct(q.g_mean),
                 "中央値%": pct(q.g_median), "勝率%": pc(q.g_win), "純n10%": pct(q.n10_mean), "t素朴": f"{q.g_t_naive:+.2f}"})
out.append("### A 非重複列 POOL3\n\n" + md(pd.DataFrame(rows)))

B = r("B_overnight_intraday_daily.csv")
rows = []
for tk in ["POOL3", "8306.T", "8316.T", "8411.T", "1615.T"]:
    for d in ["D0", "D1", "D2"]:
        for side in ("in", "out"):
            q = B[(B.ticker == tk) & (B.regime == d) & (B.side == side)].iloc[0]
            rows.append({"銘柄": tk, "定義": d, "側": side, "n日": int(q.n), "夜間売りbp": f"{q.short_on_mean*1e4:+.1f}",
                         "日中売りbp": f"{q.short_id_mean*1e4:+.1f}", "終値→終値売りbp": f"{q.short_cc_mean*1e4:+.1f}",
                         "夜間勝率%": pc(q.short_on_win), "日中勝率%": pc(q.short_id_win)})
out.append("### B 1日あたりの夜間/日中（行 t のフラグ）\n\n" + md(pd.DataFrame(rows)))
B2 = r("B_overnight_intraday_byh.csv")
rows = []
for side in ("in", "out"):
    for h in [1, 5, 10, 20, 60]:
        q = B2[(B2.ticker == "POOL3") & (B2.regime == "D0") & (B2.side == side) & (B2.h == h)].iloc[0]
        rows.append({"側": side, "h": h, "n": int(q.n), "日中部分%": pct(q.short_intraday), "夜間部分%": pct(q.short_overnight),
                     "合計%": pct(q.short_total)})
out.append("### B2 POOL3 D0 始値売り h日の分解\n\n" + md(pd.DataFrame(rows)))

C = r("C_conditions.csv")
for h in [1, 5, 20]:
    q = C[(C.regime == "D0") & (C.ticker == "POOL3") & (C.entry_type == "open") & (C.h == h)]
    q = q[["cond", "bin", "n", "n_episodes", "g_mean", "g_median", "g_win", "g_t_naive"]].copy()
    q = q[q.bin.notna()]
    for c in ("g_mean", "g_median"):
        q[c] = q[c].map(pct)
    q["g_win"] = q.g_win.map(pc); q["g_t_naive"] = q.g_t_naive.map(lambda x: f"{x:+.2f}")
    out.append(f"### C POOL3 D0 始値売り h={h}（条件区分別）\n\n" + md(q))

D = r("D_hcurve.csv"); M = r("D_mae.csv")
rows = []
for h in cm.HS:
    q = D[(D.regime == "D0") & (D.ticker == "POOL3") & (D.entry_type == "open") & (D.h == h)].iloc[0]
    m = M[(M.regime == "D0") & (M.ticker == "POOL3") & (M.entry_type == "open") & (M.h == h)].iloc[0]
    rows.append({"h": h, "n": int(q.n), "平均g%": pct(q.g_mean), "純n10%": pct(q.n10_mean), "sd%": pc(q.g_sd),
                 "平均/sd": f"{q.g_mean_over_sd:+.3f}", "日あたりg bp": f"{q.g_mean_per_day*1e4:+.1f}" if h > 0 else "—",
                 "MAE中央値%": pc(m.mae_median), "MAE90%点": pc(m.mae_p90), "MAE95%点": pc(m.mae_p95), "MAE最大%": pc(m.mae_max),
                 "P(MAE>5%)": pc(m.P_mae_gt_5pct), "P(MAE>10%)": pc(m.P_mae_gt_10pct), "P(MAE>20%)": pc(m.P_mae_gt_20pct),
                 "MFE中央値%": pc(m.mfe_median), "MFEまで日数中央値": m.days_to_mfe_median})
out.append("### D POOL3 D0 始値売り h曲線と踏み上げ\n\n" + md(pd.DataFrame(rows)))
MM = r("D_mae_in_vs_out.csv")
rows = []
for tk in cm.TICKERS:
    for h in [5, 20]:
        rec = {"銘柄": tk, "h": h}
        for side in ("in_D0", "out_D0"):
            q = MM[(MM.ticker == tk) & (MM.side == side) & (MM.h == h)].iloc[0]
            rec[f"{side} MAE中央値%"] = pc(q.mae_median); rec[f"{side} MAE95%"] = pc(q.mae_p95)
            rec[f"{side} P(>10%)"] = pc(q.P_mae_gt_10pct)
        rows.append(rec)
out.append("### D MAE 局面内 vs 局面外\n\n" + md(pd.DataFrame(rows)))

E = r("E_exit_rules.csv")
rows = []
for tk in ["POOL3", "8306.T", "8316.T", "8411.T", "1615.T"]:
    for _, q in E[(E.regime == "D0") & (E.ticker == tk)].iterrows():
        rows.append({"銘柄": tk, "規則": q.rule, "n": int(q.n), "平均g%": pct(q.g_mean), "純n10%": pct(q.n10_mean),
                     "勝率%": pc(q.g_win), "平均保有日": f"{q.hold_mean:.1f}",
                     "利確/損切/時間%": (f"{pc(q.share_tp)}/{pc(q.share_sl)}/{pc(q.share_time)}" if pd.notna(q.get("share_tp")) else "")})
out.append("### E D0 手仕舞い規則\n\n" + md(pd.DataFrame(rows)))

S1 = r("S1_summary.csv")
out.append("### S1 要約\n\n" + md(S1.round(3)))
R = r("S1_remaining.csv")
for tk in cm.TICKERS:
    q = R[(R.regime == "D0") & (R.ticker == tk)].pivot(index="k", columns="n_more", values="P").round(2)
    nk = R[(R.regime == "D0") & (R.ticker == tk)].groupby("k").n_reach_k.first()
    q["到達本数"] = nk
    out.append(f"### S1 {tk} D0: 経過k日の時点であとn日以上続く確率\n\n" + md(q.reset_index()))

S2 = r("S2_k_by_h.csv")
q = S2[(S2.regime == "D0") & (S2.ticker == "POOL3") & (S2.entry_type == "open")]
pv = q.pivot(index="bin", columns="h", values="g_mean").reindex(cm.K_ORDER).map(pct)
nv = q[q.h == 5].set_index("bin").reindex(cm.K_ORDER)[["n", "n_episodes"]]
pv = pv.join(nv)
out.append("### S2 POOL3 D0 始値売り: k × h の平均g%\n\n" + md(pv.reset_index()))
S2b = r("S2_k_overnight_intraday.csv")
q = S2b[(S2b.regime == "D0") & (S2b.ticker == "POOL3")].set_index("bin").reindex(cm.K_ORDER).reset_index()
q["short_on_mean"] = q.short_on_mean.map(lambda x: f"{x*1e4:+.1f}"); q["short_id_mean"] = q.short_id_mean.map(lambda x: f"{x*1e4:+.1f}")
out.append("### S2 k別 当日の夜間/日中 売りbp\n\n" + md(q[["bin", "n", "short_on_mean", "short_id_mean"]]))
BB = r("S2_best_h_by_k.csv")
out.append("### S2 k別の最良h（純n10の平均が最大のh、重なりあり）\n\n" +
           md(BB[(BB.regime == "D0") & (BB.ticker == "POOL3")][["entry_type", "bin", "best_h_by_mean", "best_mean", "n_at_best"]].round(4)))

S3 = r("S3_eras.csv")
rows = []
for tk in ["POOL3", "8306.T", "8316.T", "8411.T", "1615.T"]:
    for h in [1, 5, 20]:
        rec = {"銘柄": tk, "h": h}
        for e in ["2000-2005", "2006-2012", "2013-2019", "2020-2026"]:
            q = S3[(S3.regime == "D0") & (S3.ticker == tk) & (S3.entry_type == "open") & (S3.h == h) & (S3.era == e)]
            rec[e] = f"{pct(q.g_mean.iloc[0])} (n={int(q.n.iloc[0])}, ep={int(q.n_episodes.iloc[0])})" if len(q) else "—"
        rows.append(rec)
out.append("### S3 D0 始値売り 時代別 平均g%\n\n" + md(pd.DataFrame(rows)))
S3c = r("S3_eras_in_vs_out_D0.csv")
rows = []
for h in [5, 20]:
    for side in ("in_D0", "out_D0"):
        rec = {"h": h, "側": side}
        for e in ["2000-2005", "2006-2012", "2013-2019", "2020-2026"]:
            q = S3c[(S3c.ticker == "POOL3") & (S3c.side == side) & (S3c.h == h) & (S3c.era == e)].iloc[0]
            rec[e] = f"{pct(q.g_mean)} (勝率{pc(q.g_win)})"
        rows.append(rec)
out.append("### S3 POOL3 時代別 局面内 vs 局面外\n\n" + md(pd.DataFrame(rows)))
SA = r("S3_sign_agreement.csv")
out.append("### S3 暦年の符号\n\n" + md(SA[(SA.regime == "D0") & (SA.entry_type == "open")].round(3)))
RL = r("S3_rolling5y.csv")
q = RL[(RL.regime == "D0") & (RL.ticker == "POOL3")].pivot(index="window_end_year", columns="h", values="g_mean").map(pct)
out.append("### S3 POOL3 D0 5年ローリング平均g%\n\n" + md(q.reset_index()))

S4 = r("S4_current_state.csv")
out.append("### S4 現在地\n\n" + md(S4.T.reset_index()))
S4c = r("S4_conditional.csv")
q = S4c[S4c.h.isin([1, 5, 10, 20])].copy()
for c in ("g_median", "g_q25", "g_q75", "g_mean", "n10_mean"):
    q[c] = q[c].map(pct)
for c in ("win", "mae_median", "mae_p90", "mae_p95", "mae_max"):
    q[c] = q[c].map(pc)
out.append("### S4 条件付き分布\n\n" + md(q[["ticker", "state", "h", "n", "n_D3_episodes", "n_distinct_years", "g_median", "g_q25",
                                         "g_q75", "g_mean", "n10_mean", "win", "mae_median", "mae_p90", "mae_max", "first", "last"]]))

with open(os.path.join(O, "_excerpt.md"), "w", encoding="utf-8") as f:
    f.write("\n\n".join(out))
print("ok")
