"""データの欠陥の記録: 日足の高安が潰れている期間（ヒゲなしの日 = 高値 = max(始値, 終値) かつ 安値 = min(始値, 終値)）。
出力: out/shortterm/data_defect_quarterly.csv / data_defect_summary.txt"""
import os

import numpy as np
import pandas as pd

import st_core as sc


def main():
    rows = []
    lines = []
    for name in sc.BANKS:
        tk = sc.load_single(name)
        d = pd.DatetimeIndex(tk.dates)
        nw = sc.nowick(tk)
        prevc = np.r_[np.nan, tk.C[:-1]]
        on0 = np.abs(tk.O / prevc - 1) < 2e-4
        q = d.to_period("Q")
        df = pd.DataFrame(dict(q=q, nowick=nw, on0=on0, both=nw & on0, d0=tk.flags["D0"], d0_nowick=tk.flags["D0"] & nw))
        g = df.groupby("q").agg(n=("nowick", "size"), nowick_share=("nowick", "mean"), open_eq_prevclose_share=("on0", "mean"),
                                both_share=("both", "mean"), d0_days=("d0", "sum"), d0_nowick_days=("d0_nowick", "sum")).reset_index()
        g.insert(0, "ticker", name)
        rows.append(g)
        blk = (tk.dates.astype("datetime64[D]") >= sc.BLOCK[0]) & (tk.dates.astype("datetime64[D]") <= sc.BLOCK[1])
        f = tk.flags["D0"]
        # 欠陥期間の内外で、日中の高安の幅が「始値→終値」の何倍か
        rng = (tk.H - tk.L) / tk.O
        body = np.abs(tk.C - tk.O) / tk.O
        lines.append(
            f"{name}: 行数 {tk.T}、欠陥期間 {sc.BLOCK[0]}〜{sc.BLOCK[1]} の行 {int(blk.sum())}、"
            f"うちヒゲなし {nw[blk].mean():.1%}、始値=前日終値 {on0[blk].mean():.1%}。"
            f"期間外（2010 年以降）のヒゲなし {nw[(d.year >= 2010)].mean():.2%}、始値=前日終値 {on0[(d.year >= 2010)].mean():.1%}。"
            f"D0 局面日 {int(f.sum())} のうち欠陥期間 {int((f & blk).sum())}、D1 局面日 {int(tk.flags['D1'].sum())} のうち欠陥期間 {int((tk.flags['D1'] & blk).sum())}。"
            f"Σ|終値−始値| / Σ(高値−安値): 期間内 {body[blk].sum() / rng[blk].sum():.3f}、期間外 {body[~blk].sum() / rng[~blk].sum():.3f}。"
        )
        # 期間内で、安値が始値の 2% 下に届いた日の「引け − 利確値」（売りの利確が必ず取り逃しに見える仕組み）
        for lab, m in (("期間内", blk), ("期間外", ~blk)):
            hit = m & (tk.L <= tk.O * 0.98)
            a = (tk.C[hit] - tk.O[hit] * 0.98) / tk.O[hit]
            lines.append(f"    {lab}: 安値が始値−2% に届いた日 {int(hit.sum())}、引けが利確値より上だった割合 {np.mean(a > 0):.1%}、(引け − 利確値)/始値 の平均 {a.mean()*1e4:+.1f}bp")
    pd.concat(rows).to_csv(os.path.join(sc.OUT, "data_defect_quarterly.csv"), index=False, float_format="%.4f")
    with open(os.path.join(sc.OUT, "data_defect_summary.txt"), "w", encoding="utf-8") as fh:
        fh.write("\n".join(lines) + "\n")
    print("\n".join(lines))


if __name__ == "__main__":
    main()
