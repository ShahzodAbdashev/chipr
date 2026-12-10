import hashlib
import logging
import os
import subprocess
from pathlib import Path

import httpx
import pytest

from app.config import Settings
from app.db import Base, make_sessionmaker
from app.main import create_app
from scripts.fresh_db import main as fresh_db


def pytest_configure(config):
    config.addinivalue_line("markers", "logged_errors(*prefixes): the test expects ERROR logs starting with these")


@pytest.fixture(autouse=True)
def no_swallowed_errors(request, caplog):
    """The pipeline catches step failures and logs them (the draft still renders), so a broken step would pass
    every test. Any ERROR log from app code fails the test unless @pytest.mark.logged_errors names it."""
    caplog.set_level(logging.ERROR, logger="app")
    yield
    marker = request.node.get_closest_marker("logged_errors")
    allowed = marker.args if marker else ()
    bad = [r for r in caplog.get_records("call")
           if r.levelno >= logging.ERROR and r.name.startswith("app") and not r.getMessage().startswith(allowed)]
    if bad:
        pytest.fail("unexpected ERROR log: " + "; ".join(f"{r.name}: {r.getMessage()}" for r in bad), pytrace=False)


# one DB per checkout (worktrees run in parallel), dropped at the end; CHIPR_TEST_DB overrides
TEST_DB = os.environ.get("CHIPR_TEST_DB") or "chipr_test_" + hashlib.sha1(str(Path(__file__).resolve()).encode()).hexdigest()[:8]


@pytest.fixture(scope="session")
async def client(tmp_path_factory):
    await fresh_db(TEST_DB)
    settings = Settings(
        database_url=f"postgresql+asyncpg://chipr:chipr@127.0.0.1:54329/{TEST_DB}",
        data_dir=tmp_path_factory.mktemp("data"),
        elevenlabs_api_key="",
        _env_file=None,  # never the developer's backend/.env keys
    )
    sm = make_sessionmaker(settings.database_url)
    async with sm.kw["bind"].begin() as c:
        await c.run_sync(Base.metadata.create_all)
    app = create_app(settings)
    async with (app.router.lifespan_context(app),
                httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as c):
        c.app = app
        yield c
    await sm.kw["bind"].dispose()
    await fresh_db(TEST_DB, create=False)


@pytest.fixture(scope="session")
def sample_video(tmp_path_factory) -> Path:
    # 6 s: silent 0-2 s, tone 2-4 s, silent 4-6 s
    out = tmp_path_factory.mktemp("v") / "lesson.mp4"
    subprocess.run(
        ["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=640x360:rate=25:duration=6",
         "-f", "lavfi", "-i", "aevalsrc=if(between(t\\,2\\,4)\\,0.5*sin(2*PI*440*t)\\,0):s=16000:d=6",
         "-shortest", "-c:v", "libx264", "-c:a", "aac", str(out)],
        check=True,
    )
    return out
