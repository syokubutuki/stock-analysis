"""追加の確認（RESULTS.md の §3・§8・§9 用）。出力: out/shortterm/extra.txt, neutrality.csv, checkpoint_alt.csv"""
import os

import numpy as np
import pandas as pd

import st_core as sc
import run_main as rm

BP = 1e4
lines = []


def P(*a):
    s = " ".join(str(x) for x in a)
    print(s)
    lines.append(s)


def neutrality(pools):
    """ドリフトに依らない中立性の検定: 同じ建玉・同じ N・同じ利確幅で、売りの対応差 ＋ 買いの対応差。
    価格がマルチンゲール（＋一定のドリフト）なら和の期待値はほぼ 0（ドリフトは売りと買いで打ち消す）。"""
    rows = []
    for fill, pool in pools.items():
        T = pool.T
        valids = [s.valid for s in pool.sims]
        incg = [s.inc for s in pool.sims]
        el = [sc.elig_mask(tk, "clean") for tk in pool.tks]
        dates = pool.dates.astype("datetime64[D]")
        sets = {}
        for reg in ("D0", "D1"):
            fl, _ = sc.regime_setup(pool, reg)
            sets[reg] = [f & e for f, e in zip(fl, el)]
        sets["全日"] = rm.all_masks(pool, "D0", el)
        fl0, _ = sc.regime_setup(pool, "D0")
        sets["局面外"] = [m & ~f for m, f in zip(sets["全日"], fl0)]
        for nm, a, b in rm.ERAS:
            em = (dates >= np.datetime64(a)) & (dates <= np.datetime64(b))
            sets["全日 " + nm] = [m & em for m in sets["全日"]]
        cnt = sc.get_counts(T, 2000, 20, 11)
        for sname, masks in sets.items():
            Y, n = sc.daily_from_masks(incg, masks, T, valids)
            for N in sc.N_LIST:
                for tpk, tpv in sc.TP_LIST[1:]:
                    tp = sc.tp_name(tpk, tpv)
                    rs, rl = sc.rule_index("short", N, tp), sc.rule_index("long", N, tp)
                    r0s, r0l = sc.rule_index("short", N), sc.rule_index("long", N)
                    ds = Y[:, rs] - Y[:, r0s]
                    dl = Y[:, rl] - Y[:, r0l]
                    z = ds + dl
                    nn = n[rs]
                    t, s1, sd = sc.tstat(z)
                    lo, hi = np.percentile((cnt @ z.astype(np.float32)) / nn, [2.5, 97.5])
                    rows.append(dict(fill=fill, set=sname, N=N, tp=tp, n=int(nn),
                                     diff_short_bp=ds.sum() / nn * BP, t_short=sc.tstat(ds)[0],
                                     diff_long_bp=dl.sum() / nn * BP, t_long=sc.tstat(dl)[0],
                                     sum_bp=s1 / nn * BP, t_sum=t, sum_lo=lo * BP, sum_hi=hi * BP))
    df = pd.DataFrame(rows)
    df.to_csv(os.path.join(sc.OUT, "neutrality.csv"), index=False, float_format="%.5g")
    return df


def main():
    pools = {"normal": sc.build_pool(False), "strict": sc.build_pool(True)}
    pool = pools["normal"]
    T = pool.T
    dates = pd.DatetimeIndex(pool.dates)

    # 1. 中立性
    nt = neutrality(pools)
    P("## 1. 中立性（売りの対応差 ＋ 買いの対応差、粗、bp/組）")
    for fill in ("normal", "strict"):
        for s in ("D0", "D1", "全日", "局面外", "全日 2005-2012", "全日 2013-2019", "全日 2020-2026"):
            d = nt[(nt.fill == fill) & (nt.set == s) & nt.tp.isin(["tp1pct", "tp2pct", "tp3pct", "tp1sig"])]
            P(f"-- {fill} / {s}")
            P(d.drop(columns=["fill", "set"]).round(2).to_string(index=False))

    # 2. 標本の大きさ
    P("\n## 2. 標本")
    for sample in ("clean", "all"):
        for reg in ("D0", "D1"):
            masks, ks, el = rm.masks_for(pool, reg, sample)
            anyd = np.zeros(T, bool)
            alld = np.ones(T, bool)
            for m in masks:
                anyd |= m
                alld &= m
            neps = 0
            fl, _ = sc.regime_setup(pool, reg)
            for f, m in zip(fl, masks):
                eid = sc.episodes(f, 3)[0]
                neps += len(np.unique(eid[m]))
            P(sample, reg, "局面日", [int(m.sum()) for m in masks], "合計", sum(int(m.sum()) for m in masks), "建玉日（いずれか）", int(anyd.sum()),
              "3社同時", int(alld.sum()), "エピソード", neps, "期間", dates[np.flatnonzero(anyd)[0]].date(), "〜", dates[np.flatnonzero(anyd)[-1]].date())
    P("w_id（日中の分散の割合）", round(pool.w_id, 4))

    # 3. 最悪の取引
    P("\n## 3. clean D0 の最悪・最良の取引（売り N=1 利確なし、粗）")
    masks, ks, el = rm.masks_for(pool, "D0", "clean")
    r = sc.rule_index("short", 1)
    rec = []
    for tk, sim, m in zip(pool.tks, pool.sims, masks):
        rows = np.flatnonzero(m & sim.valid[:, r])
        for t in rows:
            rec.append((tk.name, str(dates[t].date()), sim.gross[t, r], tk.O[t], tk.O[t + 1]))
    rec = pd.DataFrame(rec, columns=["ticker", "date", "gross", "O_t", "O_t1"]).sort_values("gross")
    P(rec.head(8).to_string(index=False))
    P(rec.tail(5).to_string(index=False))

    # 4. k=1 の買い（日計り）の詳細
    P("\n## 4. k=1 の買い・日計り（clean D0）: 全日・同じ規則との比較")
    valids = [s.valid for s in pool.sims]
    incs = [sc.net_inc(s, 0.001) for s in pool.sims]
    am = rm.all_masks(pool, "D0", el)
    Ya, na = sc.daily_from_masks(incs, am, T, valids)
    k1 = [m & (k == 1) for m, k in zip(masks, ks)]
    for nm, sub, suba in [("全期間", k1, am)] + [
        (e[0], [m & (pool.dates >= np.datetime64(e[1])) & (pool.dates <= np.datetime64(e[2])) for m in k1],
         [m & (pool.dates >= np.datetime64(e[1])) & (pool.dates <= np.datetime64(e[2])) for m in am]) for e in rm.ERAS] + [
        ("2019-", [m & (pool.dates >= np.datetime64("2019-01-01")) for m in k1], [m & (pool.dates >= np.datetime64("2019-01-01")) for m in am])]:
        Y, n = sc.daily_from_masks(incs, sub, T, valids)
        Yb, nb = sc.daily_from_masks(incs, suba, T, valids)
        for tp in ("none", "tp0.5pct", "tp1pct", "tp1sig"):
            for side in ("long", "short"):
                rr = sc.rule_index(side, 0, tp)
                z = Y[:, rr] / max(n[rr], 1) - Yb[:, rr] / nb[rr]
                P(f"{nm:10s} {side:5s} N0 {tp:9s} n={n[rr]:4d} 純={Y[:, rr].sum()/max(n[rr],1)*BP:+7.1f}bp t={sc.tstat(Y[:, rr])[0]:+5.2f} | 全日 {Yb[:, rr].sum()/nb[rr]*BP:+6.1f}bp | 差 {z.sum()*BP:+6.1f}bp t={sc.tstat(z)[0]:+5.2f}")
    ndate = np.zeros(T, bool)
    for m in k1:
        ndate |= m
    P("k=1 の建玉日数", int(ndate.sum()))

    # 5. 仕様の曖昧さ: 時間切れの朝の始値が既に利確値を超えていた割合（仕様どおりだと「時間切れ」に数える）
    P("\n## 5. 時間切れで返した朝の始値が利確値を越えていた取引の割合（clean D0、通常の約定）")
    for side in sc.SIDES:
        for N in (1, 2, 3):
            for tp, th in (("tp1pct", 0.01), ("tp2pct", 0.02)):
                rr = sc.rule_index(side, N, tp)
                tot = cross = 0
                for tk, sim, m in zip(pool.tks, pool.sims, masks):
                    rows = np.flatnonzero(m & sim.valid[:, rr] & (sim.typ[:, rr] == 0))
                    g = sim.gross[rows, rr]
                    cross += int((g >= th).sum())
                    tot += int((m & sim.valid[:, rr]).sum())
                P(f"{side} N={N} {tp}: 全取引に対する割合 {cross/tot:.2%}")

    # 6. 出来高 0 の日に建てた取引
    P("\n## 6. 出来高 0 の局面日（D0、プール）")
    for name, m_all, m_cl in zip(sc.BANKS, rm.masks_for(pool, "D0", "all")[0], masks):
        d = sc.load_csv(name).set_index("time").loc[dates]
        v0 = (d["volume"].values == 0)
        P(name, "all:", int((m_all & v0).sum()), "clean:", int((m_cl & v0).sum()))

    # 7. チェックポイントの別解釈（σ20 を ddof=0 で計算 / 時間切れの朝に利確値を越えていたら利確に数える）
    P("\n## 7. checkpoint の別解釈")
    rows = []
    for name in sc.BANKS:
        tk = sc.load_single(name)
        lr = pd.Series(np.log(tk.C)).diff()
        sig0 = lr.rolling(20).std(ddof=0).shift(1).values
        f = tk.flags["D0"]
        for side in sc.SIDES:
            for N in (0, 1, 3):
                rule = sc.Rule(side, N, "sig", 1.0, 0)
                tk2 = sc.Tk(tk.name, tk.dates, tk.O, tk.H, tk.L, tk.C, sig0, tk.flags)
                px, off, typ, valid = sc.sim_rule(tk2, rule)
                m = f & valid & ~np.isnan(sig0)
                sgn = 1.0 if side == "short" else -1.0
                g = sgn * (tk.O - px) / tk.O
                rows.append(dict(ticker=name, side=side, N=N, rule="tp1sig", variant="sigma20 ddof=0", n_trades=int(m.sum()),
                                 mean_gross_simple=g[m].mean(), tp_rate=np.isin(typ[m], (1, 3)).mean(), sl_rate=0.0, mean_hold=off[m].mean()))
                for label, kind, val, lam in (("tp2pct", "fix", 0.02, 0), ("tp1sig", "sig", 1.0, 0), ("tp2pct_sl1", "fix", 0.02, 1)):
                    if N == 0:
                        continue
                    rule = sc.Rule(side, N, kind, val, lam)
                    px, off, typ, valid = sc.sim_rule(tk, rule)
                    m = f & valid & ~np.isnan(tk.sig20)
                    g = sgn * (tk.O - px) / tk.O
                    th = val if kind == "fix" else val * tk.sig20
                    tp_like = np.isin(typ, (1, 3)) | ((typ == 0) & (g >= th))
                    sl_like = np.isin(typ, (2, 4)) | ((typ == 0) & (lam > 0) & (g <= -lam * th))
                    rows.append(dict(ticker=name, side=side, N=N, rule=label, variant="time-exit beyond tp/sl counted as tp/sl", n_trades=int(m.sum()),
                                     mean_gross_simple=g[m].mean(), tp_rate=tp_like[m].mean(), sl_rate=sl_like[m].mean(), mean_hold=off[m].mean()))
    alt = pd.DataFrame(rows)
    alt.to_csv(os.path.join(sc.OUT, "checkpoint_alt.csv"), index=False, float_format="%.10g")
    P("checkpoint_alt.csv rows", len(alt))
    P(alt[alt.variant.str.startswith("sigma")].head(6).to_string(index=False))

    with open(os.path.join(sc.OUT, "extra.txt"), "w", encoding="utf-8") as fh:
        fh.write("\n".join(lines) + "\n")


if __name__ == "__main__":
    main()
