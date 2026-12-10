"""Drop and create an empty database for a test run: python scripts/fresh_db.py chipr_e2e_1 [--drop]
Only names starting with chipr_ (never the dev database `chipr`)."""
import asyncio
import re
import sys

import asyncpg

ADMIN = "postgresql://chipr:chipr@127.0.0.1:54329/chipr"


async def main(name: str, create: bool = True) -> None:
    if not re.fullmatch(r"chipr_\w+", name):
        raise SystemExit(f"refusing to recreate {name!r}: test databases are named chipr_<something>")
    conn = await asyncpg.connect(ADMIN)
    await conn.execute(f"DROP DATABASE IF EXISTS {name} WITH (FORCE)")
    if create:
        await conn.execute(f"CREATE DATABASE {name}")
    await conn.close()


if __name__ == "__main__":  # --drop: only drop it
    asyncio.run(main(sys.argv[1], create="--drop" not in sys.argv[2:]))
