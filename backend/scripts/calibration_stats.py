"""Show what the logged keep/undo decisions do to new ops (#39): per key, counts, undo rate, and the confidence
and mode an op of that key gets now. Run from backend/: PYTHONPATH=. .venv/bin/python scripts/calibration_stats.py"""
import asyncio

from app.config import Settings
from app.db import make_sessionmaker
from app.services import calibration


async def main() -> None:
    sm = make_sessionmaker(Settings().database_url)
    async with sm() as s:
        st = await calibration.load(s)
    await sm.kw["bind"].dispose()
    print(f"{'key':34} {'n':>5} {'keep':>5} {'undo':>5} {'undo%':>6} {'conf':>5} {'->':>5}  mode")
    for k, v in st.items():
        on = v["n"] >= calibration.MIN_N
        c = calibration.blend(v["confidence"], v) if on else v["confidence"]
        mode = ("auto" if c >= calibration.AUTO else "proposed") if on else f"unchanged (needs {calibration.MIN_N})"
        print(f"{k:34} {v['n']:5} {v['keep']:5} {v['undo']:5} {v['undo_rate']:6.0%} {v['confidence']:5.2f} {c:5.2f}  {mode}")
    if not st:
        print("no decisions logged yet")


if __name__ == "__main__":
    asyncio.run(main())
