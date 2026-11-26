"""Post-process: drop unfinished bars. JP (.T,^N225): time>=2026-11-25. US: time>=2026-11-25."""
import pandas as pd, glob, os
D = os.path.join(os.path.dirname(__file__), "..", "data")
for f in sorted(glob.glob(D + "/*.csv")):
    df = pd.read_csv(f); n = len(df)
    df = df[df.time < "2026-11-25"]
    # keep original float formatting style
    df.to_csv(f, index=False, lineterminator="\n")
    print(os.path.basename(f), n, "->", len(df), df.time.iloc[-1])
