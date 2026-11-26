"""out/shortterm/RESULTS.md を作る（本文は手書き、表は CSV から差し込む）。使い方: python make_results.py"""
import os

import numpy as np
import pandas as pd

import st_core as sc
import tables as tb
from tables import f, md, pct, sel

OUT = sc.OUT
R, TE, RO, EK, CU = tb.rd("rules_table.csv"), tb.rd("tp_effect.csv"), tb.rd("rotation.csv"), tb.rd("era_k.csv"), tb.rd("current.csv")
NT = tb.rd("neutrality.csv")
CK = tb.rd("checkpoint_st.csv")


def t_neutral(fill, sets, tps=("tp1pct", "tp2pct", "tp3pct", "tp1sig")):
    rows = []
    for s in sets:
        for N in sc.N_LIST:
            for tp in tps:
                x = NT[(NT.fill == fill) & (NT.set == s) & (NT.N == N) & (NT.tp == tp)].iloc[0]
                rows.append([s, N, tb.TPJ[tp], f"{int(x.n):,}", f"{f(x.diff_short_bp)} ({f(x.t_short, 2)})", f"{f(x.diff_long_bp)} ({f(x.t_long, 2)})",
                             f"{f(x.sum_bp)} [{f(x.sum_lo)}, {f(x.sum_hi)}]", f(x.t_sum, 2)])
    return md(["建玉日", "N", "利確", "組数", "売りの対応差 bp (t)", "買いの対応差 bp (t)", "和 bp [95%区間]", "和の t"], rows)


def t_neutral_era(fill="normal"):
    rows = []
    for N in (0, 1, 3):
        for tp in ("tp1pct", "tp2pct"):
            r = [N, tb.TPJ[tp]]
            for s in ("全日 2005-2012", "全日 2013-2019", "全日 2020-2026"):
                x = NT[(NT.fill == fill) & (NT.set == s) & (NT.N == N) & (NT.tp == tp)].iloc[0]
                r.append(f"{f(x.diff_short_bp)} / {f(x.diff_long_bp)} / {f(x.sum_bp)} ({f(x.t_sum, 2)})")
            rows.append(r)
    return md(["N", "利確", "2005–2012（欠陥期間を除く）", "2013–2019", "2020–2026"], rows)


def t_compare(regime="D0"):
    rows = []
    for side in sc.SIDES:
        for N in (0, 1, 3):
            for tp in ("none", "tp1pct", "tp2pct", "tp1sig"):
                a = sel(R, sample="all", regime=regime, fill="normal", c0_bp=10.0, sl=0, side=side, N=N, tp=tp).iloc[0]
                c = sel(R, sample="clean", regime=regime, fill="normal", c0_bp=10.0, sl=0, side=side, N=N, tp=tp).iloc[0]
                rows.append([tb.SIDEJ[side], N, tb.TPJ[tp], f"{int(a.n):,}", pct(a.tp_rate) if tp != "none" else "—", f"{f(a.net_bp)} ({f(a.t, 2)})",
                             f"{int(c.n):,}", pct(c.tp_rate) if tp != "none" else "—", f"{f(c.net_bp)} ({f(c.t, 2)})"])
    return md(["側", "N", "利確", "仕様どおり（全行）: 回数", "利確率", "純bp (t)", "欠陥期間を除く: 回数", "利確率", "純bp (t)"], rows)


def t_compare_tp():
    rows = []
    for side in sc.SIDES:
        for N in (0, 1, 3):
            for tp in ("tp1pct", "tp2pct"):
                r = [tb.SIDEJ[side], N, tb.TPJ[tp]]
                for smp in ("all", "clean", "clean_nw"):
                    x = sel(TE, sample=smp, regime="D0", fill="normal", sl=0, side=side, N=N, tp=tp).iloc[0]
                    r.append(f"{f(x.diff_gross_bp)} [{f(x.diff_gross_lo)}, {f(x.diff_gross_hi)}] ({f(x.diff_gross_t, 2)})")
                rows.append(r)
    return md(["側", "N", "利確", "仕様どおり（全行、n=2,877）", "欠陥期間を除く（n=2,383）", "さらにヒゲなしの日を除く（n=2,202）"], rows)


def t_sl(regime="D0"):
    d = sel(R, sample="clean", regime=regime, fill="normal", c0_bp=10.0)
    rows = []
    for side in sc.SIDES:
        for N in (1, 3):
            for tp in ("tp1pct", "tp2pct", "tp1sig"):
                for lam in (0, 1, 2):
                    x = sel(d, side=side, N=N, tp=tp, sl=lam).iloc[0]
                    rows.append([tb.SIDEJ[side], N, tb.TPJ[tp], ["なし", "同じ幅", "2 倍"][lam], pct(x.tp_rate), pct(x.sl_rate), f(x.mean_hold, 2, False),
                                 f(x.net_bp), f(x.t, 2), pct(x.win), f(x.p5, 2), f(x.p1, 2), f(x.worst, 1)])
    return md(["側", "N", "利確", "損切り", "利確率", "損切り率", "平均保有日数", "純bp", "t", "勝率", "5%点%", "1%点%", "最悪%"], rows)


def t_ck():
    d = CK[CK.ticker == "8306.T"]
    rows = [[x.ticker, x.side, x.N, x.rule, x.n_trades, f"{x.mean_gross_simple:.6f}", f"{x.tp_rate:.4f}", f"{x.sl_rate:.4f}", f"{x.mean_hold:.4f}"] for x in d.itertuples()]
    return md(["ticker", "side", "N", "rule", "n_trades", "mean_gross_simple", "tp_rate", "sl_rate", "mean_hold"], rows)


def t_mde():
    rows = []
    for regime in ("D0", "D1"):
        for side in ("short",):
            for N in sc.N_LIST:
                for tp in ("none", "tp2pct"):
                    x = sel(R, sample="clean", regime=regime, fill="normal", c0_bp=10.0, sl=0, side=side, N=N, tp=tp).iloc[0]
                    rows.append([regime, N, tb.TPJ[tp], f"{int(x.n):,}", f(x.se_bp, 1, False), f(1.645 * x.se_bp, 1, False), f(x.mde80_bp, 1, False),
                                 f(x.mde80_bp / max(x.mean_expo, 1e-9), 1, False)])
    return md(["局面", "N", "利確", "回数", "1 取引あたり平均の標準誤差 bp", "検出力 50% に要る純bp/取引", "検出力 80% に要る純bp/取引", "同、1 露出日あたり"], rows)


T = dict(
    main_d0=tb.t_main(R, "clean", "D0"), main_d1=tb.t_main(R, "clean", "D1"),
    tp_d0=tb.t_tp(TE, "clean", "D0"), cont_d0=tb.t_cont(TE, "clean", "D0"), tp_d1=tb.t_tp(TE, "clean", "D1"),
    tp_d0_strict=tb.t_tp(TE, "clean", "D0", "strict", tps=("tp1pct", "tp2pct")),
    shape3=tb.t_shape(R, "clean", "D0", 3), shape1=tb.t_shape(R, "clean", "D0", 1),
    rot_d0=tb.t_rot(RO, "clean", "D0"), rot_d1=tb.t_rot(RO, "clean", "D1"),
    era_d0=tb.t_era(EK, "clean", "D0", "era", ["2005-2012", "2013-2019", "2020-2026", "2019-"],
                    [(s, N, tp) for s in sc.SIDES for N in (0, 1, 3) for tp in ("none", "tp1pct", "tp2pct")]),
    era_d1=tb.t_era(EK, "clean", "D1", "era", ["2005-2012", "2013-2019", "2020-2026"],
                    [(s, N, tp) for s in sc.SIDES for N in (0, 1, 3) for tp in ("none", "tp2pct")]),
    k_d0=tb.t_era(EK, "clean", "D0", "k", sc.K_NAMES, [(s, N, tp) for s in sc.SIDES for N in (0, 1, 3) for tp in ("none", "tp2pct")]),
    cur=tb.t_cur(CU, "clean", "D1,k(D1)=3-5"), cur_dd=tb.t_cur(CU, "clean", "D1,k(D1)=3-5,dd60<=-10%", tps=["none", "tp2pct"]),
    sens_d0=tb.t_sens(R, "clean", "D0"), sens_d1=tb.t_sens(R, "clean", "D1"),
    neutral=t_neutral("normal", ["全日", "D0", "D1"]), neutral_strict=t_neutral("strict", ["全日"], tps=("tp1pct", "tp2pct")),
    neutral_era=t_neutral_era(), compare=t_compare(), compare_tp=t_compare_tp(), sl=t_sl(), ck=t_ck(), mde=t_mde(),
    power=tb.power_summary(),
)

body = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "RESULTS_template.md"), encoding="utf-8").read()
for k, v in T.items():
    key = "{{" + k + "}}"
    assert key in body, key
    body = body.replace(key, v)
assert "{{" not in body, body[body.index("{{"): body.index("{{") + 40]
with open(os.path.join(OUT, "RESULTS.md"), "w", encoding="utf-8") as fh:
    fh.write(body)
print("RESULTS.md written", len(body))
