"""Show what the logged keep/undo decisions do to new ops (#39): per key, counts (explicit + implicit keeps of
exported projects, #68), undo rate, the Wilson lower bounds and the mode an op of that key gets now.
Run from backend/: PYTHONPATH=. .venv/bin/python scripts/calibration_stats.py [--since 2026-12-10]
--since defaults to CALIBRATION_SINCE, the same cut-off the pipeline uses."""
import argparse
import asyncio
from datetime import datetime

from app.config import Settings
from app.db import make_sessionmaker
from app.services import calibration as c


async def main() -> None:
    cfg = Settings()
    ap = argparse.ArgumentParser()
    ap.add_argument("--since", type=datetime.fromisoformat, default=cfg.calibration_since,
                    help="count only decisions and projects from this date (ISO)")
    since = ap.parse_args().since
    sm = make_sessionmaker(cfg.database_url)
    async with sm() as s:
        st = await c.load(s, since)
    await sm.kw["bind"].dispose()
    if not cfg.calibration_enabled:
        print("CALIBRATION_ENABLED=false: the pipeline ignores these numbers")
    print(f"since {since or 'the start'} · auto -> proposed if undo_low > {c.DEMOTE} · proposed -> auto if keep_low > {c.PROMOTE}")
    print(f"{'key':34} {'n':>5} {'keep':>5} {'undo':>5} {'undo%':>6} {'u_low':>6} {'k_low':>6} {'conf':>5} {'->':>5}  "
          "auto op / proposed op")
    for k, v in st.items():
        if v["n"] >= c.MIN_N:
            modes = f"{c.mode('auto', v)} / {c.mode('proposed', v)}"
            conf = c.blend(v["confidence"], v)
        else:
            modes, conf = f"unchanged (needs {c.MIN_N})", v["confidence"]
        print(f"{k:34} {v['n']:5} {v['keep']:5} {v['undo']:5} {v['undo_rate']:6.0%} {v['undo_low']:6.2f} "
              f"{v['keep_low']:6.2f} {v['confidence']:5.2f} {conf:5.2f}  {modes}")
    if not st:
        print("no decisions logged yet")


if __name__ == "__main__":
    asyncio.run(main())
