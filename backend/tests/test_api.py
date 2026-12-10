import json
import os
import subprocess
from pathlib import Path

import asyncpg
import httpx
import pytest

from app.config import Settings
from app.db import Base, make_sessionmaker
from app.main import create_app

ADMIN = "postgresql://chipr:chipr@127.0.0.1:54329/chipr"
TEST_DB = os.environ.get("CHIPR_TEST_DB", "chipr_test")  # separate DB per parallel worktree


@pytest.fixture(scope="session")
async def client(tmp_path_factory):
    conn = await asyncpg.connect(ADMIN)
    await conn.execute(f"DROP DATABASE IF EXISTS {TEST_DB} WITH (FORCE)")
    await conn.execute(f"CREATE DATABASE {TEST_DB}")
    await conn.close()
    settings = Settings(
        database_url=f"postgresql+asyncpg://chipr:chipr@127.0.0.1:54329/{TEST_DB}",
        data_dir=tmp_path_factory.mktemp("data"),
        elevenlabs_api_key="",
    )
    sm = make_sessionmaker(settings.database_url)
    async with sm.kw["bind"].begin() as c:
        await c.run_sync(Base.metadata.create_all)
    app = create_app(settings)
    async with (app.router.lifespan_context(app),
                httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as c):
        c.app = app
        yield c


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


async def test_upload_runs_pipeline_and_makes_cuts(client, sample_video):
    # Arrange / Act
    with sample_video.open("rb") as f:
        r = await client.post("/api/projects", files={"file": ("lesson.mp4", f, "video/mp4")})
    assert r.status_code == 201
    pid = r.json()["id"]

    p = (await client.get(f"/api/projects/{pid}")).json()

    # Assert: background pipeline finished, intro and ending silences cut, voice cleaned, Draft 1 rendered
    assert p["status"] == "ready", p
    assert p["meta"]["width"] == 640
    cuts = [(o["start"], o["end"]) for o in p["ops"] if o["kind"] == "cut"]
    assert len(cuts) == 2
    assert cuts[0][0] == 0.0 and 1.7 < cuts[0][1] < 1.9
    assert 4.1 < cuts[1][0] < 4.3 and cuts[1][1] == pytest.approx(6.0, abs=0.1)
    assert next(o["kind"] for o in p["ops"]) == "voice"
    draft = p["renders"]["draft"]
    assert draft["state"] == "ready" and draft["version"] == 1
    assert draft["duration"] == pytest.approx(2.4, abs=0.15)
    assert p["report"]["length"]["saved"] == pytest.approx(3.6, abs=0.15)
    assert "audio" in p["report"]["quality"]
    assert duration_of(client.app, pid, "draft.mp4") == pytest.approx(2.4, abs=0.15)

    tl = (await client.get(f"/api/projects/{pid}/timeline")).json()  # the kept tone, in output time
    assert len(tl["segs"]) == 1 and tl["segs"][0]["out_start"] == 0 and 1.7 < tl["segs"][0]["start"] < 1.9
    assert tl["duration"] == pytest.approx(2.4, abs=0.15) and tl["lines"] == []

    ev = await client.get(f"/api/projects/{pid}/events")
    assert "Draft 1 ready" in ev.text and "event: end" in ev.text

    # undo the intro cut -> re-render -> longer draft; the decision is logged
    intro = next(o["op_id"] for o in p["ops"] if o["kind"] == "cut")
    r = await client.patch(f"/api/projects/{pid}/ops/{intro}", json={"decision": "undo"})
    assert r.json()["decision"] == "undo"
    r = await client.post(f"/api/projects/{pid}/render/draft")
    assert r.status_code == 202
    p = (await client.get(f"/api/projects/{pid}")).json()
    assert p["renders"]["draft"]["version"] == 2
    assert p["renders"]["draft"]["duration"] == pytest.approx(4.2, abs=0.15)
    assert (await client.get(f"/api/projects/{pid}/timeline")).json()["duration"] == pytest.approx(4.2, abs=0.15)
    assert (await client.get(f"/api/projects/{pid}/media/draft.mp4")).status_code == 200
    assert (await client.get(f"/api/projects/{pid}/media/proxy.mp4")).status_code == 200
    assert (await client.get(f"/api/projects/{pid}/media/source")).status_code == 404  # original is never served

    # 9:16: test pattern has no face -> centre crop, full height of the 360p source
    assert json.loads((client.app.state.settings.data_dir / "projects" / pid / "faces.json").read_text()) == [None] * 6
    assert (await client.post(f"/api/projects/{pid}/render/export_916")).status_code == 202
    p = (await client.get(f"/api/projects/{pid}")).json()
    assert p["renders"]["export_916"]["state"] == "ready", p["renders"]
    r = await client.get(f"/api/projects/{pid}/media/export_916.mp4")
    assert r.status_code == 200 and "export_916.mp4" in r.headers["content-disposition"]
    assert duration_of(client.app, pid, "export_916.mp4") == pytest.approx(4.2, abs=0.15)


def duration_of(app, pid: str, name: str) -> float:
    path = app.state.settings.data_dir / "projects" / pid / name
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)],
                         capture_output=True, text=True, check=True)
    return float(out.stdout)


async def test_ai_path_with_fake_scribe_and_claude(client, sample_video, monkeypatch):
    """Speech + Claude faked: word-numbered cuts, verdicts, templates, captions and report reach the draft."""
    from app.services import llm, scribe

    words = [{"w": w, "start": 2.0 + i * 0.25, "end": 2.2 + i * 0.25} for i, w in enumerate(
        ["Salom", "eee", "bugun", "bugun", "REST", "API", "yozamiz", "birinchi"])]

    async def fake_transcribe(*_):
        return {"language": "uzb", "text": "", "words": words, "events": [{"w": "(cough)", "start": 3.05, "end": 3.2}]}

    prompts = []

    async def fake_ask(prompt, _settings):
        prompts.append(prompt)
        if "clean up a raw" in prompt:
            return {"summary": "Short intro.", "verdicts": {"r1": "cut"},
                    "edits": [{"kind": "cut", "from": 2, "to": 2, "reason": "repeat", "why": "said twice", "confidence": 0.9}],
                    "notes": [{"at": 7, "type": "forgot", "text": "Promised to show the router, never did"}]}
        return {"topic": "REST API", "title": "REST API", "description": "d", "chapters": [],
                "format": {"main": "youtube", "why": "tutorial", "clips": []},
                "suggestions": [{"at": 7, "text": "Show the router"}],
                "edits": [{"kind": "title", "from": 4, "to": 5, "params": {"text": "REST API"}, "why": "topic", "confidence": 0.9}]}

    monkeypatch.setattr(scribe, "transcribe", fake_transcribe)
    monkeypatch.setattr(llm, "ask_json", fake_ask)
    cfg = client.app.state.settings
    monkeypatch.setattr(cfg, "elevenlabs_api_key", "fake")
    monkeypatch.setattr(cfg, "llm_backend", "cli")

    with sample_video.open("rb") as f:
        pid = (await client.post("/api/projects", files={"file": ("l.mp4", f, "video/mp4")})).json()["id"]
    p = (await client.get(f"/api/projects/{pid}")).json()

    assert p["status"] == "ready", p
    by_kind = {}
    for o in p["ops"]:
        by_kind.setdefault(o["kind"], []).append(o)
    assert {"voice", "cut", "title", "captions"} <= set(by_kind)
    ai_cut = next(o for o in by_kind["cut"] if o["why"] == "said twice")
    assert ai_cut["mode"] == "auto" and words[1]["end"] <= ai_cut["start"] and ai_cut["end"] <= words[3]["start"]
    assert any("(cough)" in o["why"] for o in by_kind["cut"])
    assert by_kind["title"][0]["mode"] == "proposed"
    lines = (await client.get(f"/api/projects/{pid}/timeline")).json()["lines"]
    assert lines and "eee" not in " ".join(x["text"] for x in lines)  # filler is cut, not captioned
    assert "0:Salom" in prompts[0] and "2:bugun" not in prompts[1]  # enhance sees the cleaned transcript
    assert p["report"]["notes"][0]["type"] == "forgot" and p["report"]["topic"] == "REST API"
    assert p["renders"]["draft"]["state"] == "ready"

    # keep the proposed title -> it is in the next render's subtitles
    await client.patch(f"/api/projects/{pid}/ops/{by_kind['title'][0]['op_id']}", json={"decision": "keep"})
    await client.post(f"/api/projects/{pid}/render/draft")
    srt = await client.get(f"/api/projects/{pid}/media/draft.srt")
    assert srt.status_code == 200 and "REST API" in srt.text and "eee" not in srt.text
    await client.post(f"/api/projects/{pid}/render/export")
    p = (await client.get(f"/api/projects/{pid}")).json()
    assert p["renders"]["export"]["state"] == "ready"


async def test_rejects_non_video(client):
    r = await client.post("/api/projects", files={"file": ("notes.txt", b"hi", "text/plain")})
    assert r.status_code == 415


@pytest.mark.parametrize("audio", ["none", "silent"])
async def test_videos_without_sound_still_make_a_draft(client, tmp_path, audio):
    src = tmp_path / f"{audio}.mp4"
    extra = [] if audio == "none" else ["-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono", "-shortest", "-c:a", "aac"]
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=25:duration=3",  # noqa: ASYNC221
                    *extra, "-c:v", "libx264", "-pix_fmt", "yuv420p", str(src)], check=True)
    with src.open("rb") as f:
        pid = (await client.post("/api/projects", files={"file": (src.name, f, "video/mp4")})).json()["id"]
    p = (await client.get(f"/api/projects/{pid}")).json()
    assert p["status"] == "ready", p
    assert p["renders"]["draft"]["state"] == "ready"


async def test_api_errors_and_decision_log(client, sample_video):
    from sqlalchemy import select

    from app.db import DecisionLog

    assert (await client.get("/api/projects/nope")).status_code == 404
    assert (await client.get("/api/projects/nope/events")).status_code == 404
    assert (await client.get("/api/projects/nope/timeline")).status_code == 404
    with sample_video.open("rb") as f:
        pid = (await client.post("/api/projects", files={"file": ("l.mp4", f, "video/mp4")})).json()["id"]
    assert (await client.post(f"/api/projects/{pid}/render/gif")).status_code == 404
    assert (await client.patch(f"/api/projects/{pid}/ops/op999", json={"decision": "keep"})).status_code == 404
    assert (await client.patch(f"/api/projects/{pid}/ops/op2", json={"decision": "maybe"})).status_code == 422
    assert (await client.get(f"/api/projects/{pid}/media/../../etc/passwd")).status_code == 404
    for d in ("undo", "keep", None):
        await client.patch(f"/api/projects/{pid}/ops/op2", json={"decision": d})
    async with client.app.state.sessionmaker() as s:
        rows = (await s.execute(select(DecisionLog).where(DecisionLog.project_id == pid))).scalars().all()
    assert [r.decision for r in rows] == ["undo", "keep", None]  # append-only: every change, in order
    assert rows[0].signals.get("rule") in ("pause", "filler") and rows[0].kind == "cut"
