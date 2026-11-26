"""out/shortterm/*.csv から RESULTS.md 用の表（Markdown）を作る。出力: out/shortterm/tables.md
使い方: python tables.py"""
import os

import numpy as np
import pandas as pd

import st_core as sc

OUT = sc.OUT
MAIN_TPS = ["none", "tp1pct", "tp2pct", "tp3pct", "tp1sig"]
TPJ = {"none": "なし", "tp0.5pct": "0.5%", "tp1pct": "1%", "tp1.5pct": "1.5%", "tp2pct": "2%", "tp3pct": "3%", "tp5pct": "5%",
       "tp0.5sig": "0.5σ", "tp1sig": "1σ", "tp1.5sig": "1.5σ", "tp2sig": "2σ"}
SIDEJ = {"short": "売り", "long": "買い"}


def rd(name):
    return pd.read_csv(os.path.join(OUT, name))


def f(x, d=1, sign=True):
    if x is None or (isinstance(x, float) and np.isnan(x)):
        return "—"
    s = f"{x:+.{d}f}" if sign else f"{x:.{d}f}"
    return s.replace("-", "−")


def pct(x, d=0):
    return "—" if np.isnan(x) else f"{x*100:.{d}f}%"


def md(header, rows):
    out = ["| " + " | ".join(header) + " |", "|" + "---|" * len(header)]
    out += ["| " + " | ".join(str(c) for c in r) + " |" for r in rows]
    return "\n".join(out)


def sel(df, **kw):
    m = np.ones(len(df), bool)
    for k, v in kw.items():
        m &= (df[k] == v).values
    return df[m]


def t_main(R, sample, regime, fill="normal", c0=10.0, tps=MAIN_TPS):
    d = sel(R, sample=sample, regime=regime, fill=fill, c0_bp=c0, sl=0)
    rows = []
    for side in sc.SIDES:
        for N in sc.N_LIST:
            for tp in tps:
                x = sel(d, side=side, N=N, tp=tp)
                if x.empty:
                    continue
                x = x.iloc[0]
                rows.append([SIDEJ[side], N, TPJ[tp], f"{int(x.n):,}", pct(x.tp_rate) if tp != "none" else "—", f(x.mean_hold, 2, False),
                             f(x.gross_bp), f(x.net_bp), f"[{f(x.ci_lo_bp)}, {f(x.ci_hi_bp)}]", f(x.t, 2), pct(x.win),
                             f(x["median"], 2), f(x.p5, 2), f(x.worst, 1), f(x.net_per_expo_bp)])
    return md(["側", "N", "利確", "回数", "利確率", "平均保有日数", "粗bp", "純bp", "純の95%区間", "t", "勝率", "中央値%", "5%点%", "最悪%", "純bp/露出日"], rows)


def t_shape(R, sample, regime, N=3):
    d = sel(R, sample=sample, regime=regime, fill="normal", c0_bp=10.0, sl=0, N=N)
    rows = []
    for side in sc.SIDES:
        for tp in ["none", "tp0.5pct", "tp1pct", "tp2pct", "tp3pct", "tp5pct", "tp1sig", "tp2sig"]:
            x = sel(d, side=side, tp=tp).iloc[0]
            rows.append([SIDEJ[side], TPJ[tp], pct(x.tp_rate), pct(x.win), f(x.avg_win, 2), f(x.avg_loss, 2),
                         f(-x.avg_win / x.avg_loss, 2, False), f(x["median"], 2), f(x.q25, 2), f(x.p5, 2), f(x.p1, 2), f(x.worst, 1), f(x.net_bp)])
    return md(["側", "利確", "利確率", "勝率", "勝ちの平均%", "負けの平均%", "勝ち/負けの比", "中央値%", "25%点%", "5%点%", "1%点%", "最悪%", "純bp"], rows)


def t_tp(TE, sample, regime, fill="normal", tps=("tp1pct", "tp2pct", "tp3pct", "tp1sig")):
    d = sel(TE, sample=sample, regime=regime, fill=fill, sl=0)
    rows = []
    for side in sc.SIDES:
        for N in sc.N_LIST:
            for tp in tps:
                x = sel(d, side=side, N=N, tp=tp).iloc[0]
                rows.append([SIDEJ[side], N, TPJ[tp], pct(x.tp_rate), f(x.none_gross_bp), f(x.gross_bp),
                             f"{f(x.diff_gross_bp)} [{f(x.diff_gross_lo)}, {f(x.diff_gross_hi)}]", f(x.diff_gross_t, 2),
                             f(x.cont_pred_bp), f"{f(x.cont_excess_bp)} [{f(x.cont_excess_lo)}, {f(x.cont_excess_hi)}]",
                             f"{f(x.diff_per_expo_bp)} [{f(x.diff_per_expo_lo)}, {f(x.diff_per_expo_hi)}]"])
    return md(["側", "N", "利確", "利確率", "なし: 粗bp", "あり: 粗bp", "対応差 bp [95%区間]", "差の t", "中立の予測 bp", "予測からの外れ bp [95%区間]", "1 露出日あたりの差 bp [95%区間]"], rows)


def t_cont(TE, sample, regime, fill="normal", tps=("tp1pct", "tp2pct", "tp3pct", "tp1sig")):
    d = sel(TE, sample=sample, regime=regime, fill=fill, sl=0)
    rows = []
    for side in sc.SIDES:
        for N in sc.N_LIST:
            for tp in tps:
                x = sel(d, side=side, N=N, tp=tp).iloc[0]
                rows.append([SIDEJ[side], N, TPJ[tp], f"{int(x.n_tp):,}", f"{f(x.A_given_tp_bp)} [{f(x.A_lo)}, {f(x.A_hi)}]",
                             (f"{f(x.B_given_tp_bp)} [{f(x.B_lo)}, {f(x.B_hi)}]" if N > 0 else "—"),
                             f"{f(x.D_given_tp_bp)} [{f(x.D_lo)}, {f(x.D_hi)}]", pct(x.share_helped), f(x.helped_mean_bp, 0), f(x.missed_mean_bp, 0)])
    return md(["側", "N", "利確", "利確した回数", "A: 約定→当日引け bp", "B: 当日引け→本来の返済 bp", "合計 D bp", "助かった割合", "助かった分の平均bp", "取り逃しの平均bp"], rows)


def t_rot(RO, sample, regime, c0=10.0, tps=MAIN_TPS):
    d = sel(RO, sample=sample, regime=regime, fill="normal", c0_bp=c0, sl=0)
    rows = []
    for side in sc.SIDES:
        for N in sc.N_LIST:
            for tp in tps:
                x = sel(d, side=side, N=N, tp=tp).iloc[0]
                rows.append([SIDEJ[side], N, TPJ[tp], f(x.trades_per_year_per_tk, 1, False), pct(x.tp_share) if tp != "none" else "—", f(x.mean_hold, 2, False),
                             f(x.net_per_trade_bp), f(x.t, 2), pct(x.win), f(x.gross_per_year_per_tk_pct, 2), f(-x.cost_per_year_per_tk_pct, 2),
                             f(x.net_per_year_per_tk_pct, 2), f"{int(x.years_pos)}/{int(x.years_total)}",
                             f(x.real_round_trips_per_year_per_tk, 1, False), f(x.mean_hold_noroll, 2, False), f(-x.cost_per_year_noroll_pct, 2), f(x.net_per_year_noroll_pct, 2)])
    return md(["側", "N", "利確", "年あたり回数（1銘柄）", "利確で終わる割合", "平均保有日数", "純bp/取引", "t", "勝率", "年あたり粗%", "年あたり費用%", "年あたり純%", "純が正の年",
               "持ち越し: 年あたり往復", "持ち越し: 1 往復の保有日数", "持ち越し: 年あたり費用%", "持ち越し: 年あたり純%"], rows)


def t_era(EK, sample, regime, split, levels, rules):
    d = sel(EK, sample=sample, regime=regime, split=split)
    rows = []
    for side, N, tp in rules:
        x = sel(d, side=side, N=N, tp=tp, sl=0)
        r = [SIDEJ[side], N, TPJ[tp]]
        for lv in levels:
            y = x[x.level == lv]
            if y.empty:
                r.append("—")
            else:
                y = y.iloc[0]
                s = f"{f(y.net_bp)} ({f(y.t, 2)}, n={int(y.n)}"
                if tp != "none":
                    s += f", 利確{pct(y.tp_rate)}, {y.mean_hold:.2f}日"
                r.append(s + ")")
        rows.append(r)
    return md(["側", "N", "利確"] + list(levels), rows)


def t_cur(CU, sample, state, fill="normal", tps=MAIN_TPS):
    d = sel(CU, sample=sample, state=state, fill=fill, sl=0)
    rows = []
    for side in sc.SIDES:
        for N in sc.N_LIST:
            for tp in tps:
                x = sel(d, side=side, N=N, tp=tp).iloc[0]
                rows.append([SIDEJ[side], N, TPJ[tp], int(x.n), pct(x.tp_rate) if tp != "none" else "—", f(x.mean_hold, 2, False), f(x.net_bp), f(x.t, 2),
                             pct(x.win), f(x.q25, 2), f(x["median"], 2), f(x.q75, 2), f(x.p5, 2), f(x.worst, 1)])
    return md(["側", "N", "利確", "回数", "利確率", "平均保有日数", "純bp", "t", "勝率", "25%点%", "中央値%", "75%点%", "5%点%", "最悪%"], rows)


def t_sens(R, sample, regime, tps=("none", "tp1pct", "tp2pct", "tp1sig")):
    rows = []
    for side in sc.SIDES:
        for N in (0, 1, 3):
            for tp in tps:
                r = [SIDEJ[side], N, TPJ[tp]]
                for fill, c0 in (("normal", 10.0), ("strict", 10.0), ("normal", 0.0), ("normal", 30.0)):
                    x = sel(R, sample=sample, regime=regime, fill=fill, c0_bp=c0, sl=0, side=side, N=N, tp=tp).iloc[0]
                    if (fill, c0) in (("normal", 10.0), ("strict", 10.0)):
                        r += [pct(x.tp_rate, 1) if tp != "none" else "—", f"{f(x.net_bp)} ({f(x.t, 2)})"]
                    else:
                        r += [f"{f(x.net_bp)} ({f(x.t, 2)})"]
                rows.append(r)
    return md(["側", "N", "利確", "通常: 利確率", "通常・10bp: 純bp (t)", "厳しい約定: 利確率", "厳しい約定・10bp", "費用 0bp", "費用 30bp"], rows)


def null_summary():
    rows = []
    tops = []
    lam = np.array([r.lam for r in sc.RULES])
    side = sc.RULE_SIDE
    for sample in ("clean", "all"):
        for regime in ("D0", "D1"):
            p = os.path.join(OUT, "nulls", f"{sample}_{regime}.npz")
            if not os.path.exists(p):
                continue
            z = np.load(p)
            t_obs, m_obs, n_obs = z["t_obs"], z["m_obs"], z["n_obs"]
            t_null, m_null, n_null = z["t_null"], z["m_null"], z["n_null"]
            reps = t_null.shape[0]
            for uni, um in (("売り 992 セル", side == 0), ("買い 992 セル", side == 1), ("両側 1,984 セル", np.ones(sc.NR, bool)),
                            ("売り・損切りなし 352 セル", (side == 0) & (lam == 0)), ("買い・損切りなし 352 セル", (side == 1) & (lam == 0)),
                            ("売り・ALL のみ 124 セル", (side == 0)), ("買い・ALL のみ 124 セル", (side == 1))):
                cm = np.zeros((sc.NCOND, sc.NR), bool)
                if "ALL のみ" in uni:
                    cm[0, um] = True
                else:
                    cm[:, um] = True
                ok = cm & (n_obs >= 90)
                to = np.where(ok, t_obs, -np.inf)
                ci = int(np.argmax(to))
                c, r = divmod(ci, sc.NR)
                tn = np.where(cm[None] & (n_null >= 90), t_null, -np.inf).reshape(reps, -1).max(1)
                mo = np.where(ok, m_obs, -np.inf)
                mn = np.where(cm[None] & (n_null >= 90), m_null, -np.inf).reshape(reps, -1).max(1)
                rows.append([sample, regime, uni, f"{sc.COND_NAMES[c]}｜{sc.RULE_NAMES[r]}", int(n_obs[c, r]), f(m_obs[c, r] * 1e4), f(to.max(), 2),
                             f"{np.median(tn):.2f} / {np.percentile(tn, 95):.2f} / {np.percentile(tn, 99):.2f}", f"{(tn >= to.max()).mean():.3f}",
                             f(mo.max() * 1e4), f"{f(np.median(mn) * 1e4)} / {f(np.percentile(mn, 95) * 1e4)}", f"{(mn >= mo.max()).mean():.3f}", reps])
                if uni.startswith(("売り 992", "買い 992")):
                    order = np.argsort(-to.reshape(-1))[:10]
                    for rank, oi in enumerate(order):
                        c, r = divmod(int(oi), sc.NR)
                        pu = (t_null[:, c, r] >= t_obs[c, r]).mean()
                        pm = (m_null[:, c, r] >= m_obs[c, r]).mean()
                        tops.append([sample, regime, uni[:2], rank + 1, f"{sc.COND_NAMES[c]}｜{sc.RULE_NAMES[r]}", int(n_obs[c, r]), f(m_obs[c, r] * 1e4),
                                     f(t_obs[c, r], 2), f"{pu:.3f}", f"{pm:.3f}", f"{(tn >= t_obs[c, r]).mean():.3f}"])
            # ALL セルの主な規則: 局面で建てる vs 位置をずらす（平均の差）
            for sd in sc.SIDES:
                for N in sc.N_LIST:
                    for tp in ("none", "tp2pct"):
                        r = sc.rule_index(sd, N, tp)
                        rows.append([sample, regime, "単独セル（ALL）", f"ALL｜{sc.RULE_NAMES[r]}", int(n_obs[0, r]), f(m_obs[0, r] * 1e4), f(t_obs[0, r], 2),
                                     "—", f"{(t_null[:, 0, r] >= t_obs[0, r]).mean():.3f}", f(m_obs[0, r] * 1e4),
                                     f"{f(np.median(m_null[:, 0, r]) * 1e4)} / {f(np.percentile(m_null[:, 0, r], 95) * 1e4)}",
                                     f"{(m_null[:, 0, r] >= m_obs[0, r]).mean():.3f}", reps])
    a = md(["標本", "局面", "範囲", "実績の最良セル（t）", "n", "純bp", "最大 t", "ヌルの最大 t: 中央値 / 95% / 99%", "p（最大 t）",
            "最良セルの平均bp", "ヌルの最大平均: 中央値 / 95%", "p（最大平均）", "回数"], rows)
    b = md(["標本", "局面", "側", "順位", "セル", "n", "純bp", "t", "未補正 p（t）", "未補正 p（平均）", "補正後 p（最大 t）"], tops)
    return a, b


def power_summary():
    d = os.path.join(OUT, "power")
    if not os.path.exists(os.path.join(d, "delta0.npz")):
        return "（未実行）"
    z0 = np.load(os.path.join(d, "delta0.npz"))
    rules = list(z0["rules"])
    r1 = rules.index("short|N1|none")
    r3 = rules.index("short|N3|tp2pct")
    r0 = rules.index("short|N0|none")
    mx0 = np.where(z0["n"] >= 90, z0["t"], -np.inf).reshape(len(z0["t"]), -1).max(1)
    crit = np.percentile(mx0, 95)
    dcrit = np.percentile(z0["diff_t"], 95)
    rows = []
    for bp in (0, 5, 10, 20, 40):
        p = os.path.join(d, f"delta{bp:g}.npz")
        if not os.path.exists(p):
            continue
        z = np.load(p)
        mx = np.where(z["n"] >= 90, z["t"], -np.inf).reshape(len(z["t"]), -1).max(1)
        rows.append([f"{bp}bp" if bp else "0（ヌル）", len(mx), pct(z["share"].mean()), f(z["m"][:, 0, r1].mean() * 1e4), f(z["m"][:, 0, r0].mean() * 1e4),
                     pct((z["t"][:, 0, r1] > 1.645).mean()), pct((z["t"][:, 0, r0] > 1.645).mean()), pct((z["t"][:, 0, r3] > 1.645).mean()),
                     pct((z["diff_t"] > 1.645).mean()), pct((mx > crit).mean()), f(np.median(mx), 2)])
    out = md(["植えたエッジ（局面日の日中）", "本数", "局面日比率", "N=1・利確なしの真の純bp", "N=0・利確なしの真の純bp", "事前に決めた 1 本（N=1・利確なし 純>0）",
              "同（N=0 日計り）", "同（N=3・利確 2%）", "局面内 vs 全日（N=1）", "格子の最大 t（992 セル、ヌル合成の 95%点で較正）", "最大 t の中央値"], rows)
    return out + f"\n\n（格子の最大 t の臨界値 = ヌル合成 {len(mx0)} 本の 95%点 {crit:.2f}。ヌル合成での最大 t の中央値 {np.median(mx0):.2f}。）"


def main():
    R, TE, RO, EK, CU = rd("rules_table.csv"), rd("tp_effect.csv"), rd("rotation.csv"), rd("era_k.csv"), rd("current.csv")
    SP, TOP, WF, HO, HT, YS = rd("spa.csv"), rd("top10.csv"), rd("walkforward.csv"), rd("holdout.csv"), rd("holdout_top10.csv"), rd("year_sign.csv")
    P = []

    def add(title, body):
        P.append(f"### {title}\n\n{body}\n")

    for sample in ("clean", "all"):
        for regime in ("D0", "D1"):
            add(f"MAIN {sample} {regime}", t_main(R, sample, regime))
    for sample in ("clean", "all"):
        for regime in ("D0", "D1"):
            add(f"TP {sample} {regime}", t_tp(TE, sample, regime))
            add(f"CONT {sample} {regime}", t_cont(TE, sample, regime))
    add("TP clean_nw D0", t_tp(TE, "clean_nw", "D0"))
    add("CONT clean_nw D0", t_cont(TE, "clean_nw", "D0"))
    add("TP clean D0 strict", t_tp(TE, "clean", "D0", "strict"))
    add("CONT clean D0 strict", t_cont(TE, "clean", "D0", "strict"))
    for N in (1, 3):
        add(f"SHAPE clean D0 N={N}", t_shape(R, "clean", "D0", N))
    add("SHAPE clean D1 N=3", t_shape(R, "clean", "D1", 3))
    for sample in ("clean", "all"):
        for regime in ("D0", "D1"):
            add(f"ROT {sample} {regime}", t_rot(RO, sample, regime))
    rules = [(s, N, tp) for s in sc.SIDES for N in (0, 1, 3) for tp in ("none", "tp1pct", "tp2pct", "tp1sig")]
    for sample in ("clean", "all"):
        add(f"ERA {sample} D0", t_era(EK, sample, "D0", "era", ["2005-2012", "2013-2019", "2020-2026", "2019-"], rules))
        add(f"K {sample} D0", t_era(EK, sample, "D0", "k", sc.K_NAMES, rules))
    add("ERA clean D1", t_era(EK, "clean", "D1", "era", ["2005-2012", "2013-2019", "2020-2026", "2019-"], rules))
    add("K clean D1", t_era(EK, "clean", "D1", "k", sc.K_NAMES + ["k=3-5"], rules))
    add("TICKER clean D0", t_era(EK, "clean", "D0", "ticker", sc.BANKS, rules))
    for state in CU.state.unique():
        add(f"CUR clean {state}", t_cur(CU, "clean", state))
    add("CUR strict D1,k(D1)=3-5", t_cur(CU, "clean", "D1,k(D1)=3-5", "strict"))
    for sample in ("clean", "all"):
        for regime in ("D0", "D1"):
            add(f"SENS {sample} {regime}", t_sens(R, sample, regime))
    add("SPA", SP.round(3).to_markdown(index=False))
    add("TOP10 clean D0", sel(TOP, sample="clean", regime="D0").round(3).to_markdown(index=False))
    add("WF", WF.round(2).to_markdown(index=False))
    add("HOLDOUT", HO.round(3).to_markdown(index=False))
    add("HOLDOUT TOP clean D0", sel(HT, sample="clean", regime="D0").round(2).to_markdown(index=False))
    ys = sel(YS, fill="normal", sl=0)
    ys = ys[ys.tp.isin(MAIN_TPS)]
    add("YEAR SIGN", ys.pivot_table(index=["side", "N", "tp"], columns=["sample", "regime"], values="years_pos").to_markdown())
    a, b = null_summary()
    add("NULL (b')", a)
    add("NULL top10", b)
    add("POWER", power_summary())
    with open(os.path.join(OUT, "tables.md"), "w", encoding="utf-8") as fh:
        fh.write("\n".join(P))
    print("tables.md written", len(P))


if __name__ == "__main__":
    main()
