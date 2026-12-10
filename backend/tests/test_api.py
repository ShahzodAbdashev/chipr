import hashlib
import json
import os
import subprocess
from pathlib import Path

import httpx
import pytest

from app.config import Settings
from app.db import Base, make_sessionmaker
from app.main import create_app
from scripts.fresh_db import main as fresh_db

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
    # download name from the title, any script (#35); RFC 5987 filename* for non-ASCII, nothing unsafe gets through
    r = await client.get(f"/api/projects/{pid}/media/export_916.srt", params={"dl": "Урок 1: «основы»/../x"})
    assert r.headers["content-disposition"] == ('attachment; filename="export_916.srt"; '  # ASCII fallback (#61)
                                                "filename*=utf-8''%D0%A3%D1%80%D0%BE%D0%BA-1-%D0%BE%D1%81%D0%BD%D0%BE%D0%B2%D1%8B-x.srt")
    r = await client.get(f"/api/projects/{pid}/media/export_916.srt", params={"dl": "Café dars"})
    assert r.headers["content-disposition"] == 'attachment; filename="Cafe-dars.srt"; filename*=utf-8\'\'Caf%C3%A9-dars.srt'
    r = await client.get(f"/api/projects/{pid}/media/export_916.mp4", params={"dl": "???"})
    assert r.headers["content-disposition"] == 'attachment; filename="export_916.mp4"'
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
        return {"language": "uzb", "text": "", "words": words, "events": [{"w": "(cough)", "start": 3.95, "end": 4.2}]}

    prompts = []

    async def fake_ask(prompt, _settings, usage=None):
        prompts.append(prompt)
        usage.append({"model": "opus", "input_tokens": 1000, "output_tokens": 200, "usd": 0.008})
        if "clean up a raw" in prompt:
            return {"summary": "Short intro, repeat at words 2-3.", "verdicts": {"r1": "cut"},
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
    assert p["report"]["summary"] == "Short intro, repeat at 00:02–00:02." and p["report"]["degraded"] == []
    assert p["renders"]["draft"]["state"] == "ready"
    cost = p["report"]["cost"]  # #44: Claude tokens per step + Scribe audio seconds, USD from config prices
    assert cost["steps"]["cleanup"]["input_tokens"] == 1000 and cost["steps"]["enhance"]["usd"] == 0.008
    assert cost["steps"]["speech"]["audio_s"] == pytest.approx(6.0, abs=0.1)
    assert cost["usd"] == pytest.approx(0.016 + 6 / 3600 * 0.40, abs=1e-4)

    # keep the proposed title -> it is in the next render's subtitles
    await client.patch(f"/api/projects/{pid}/ops/{by_kind['title'][0]['op_id']}", json={"decision": "keep"})
    await client.post(f"/api/projects/{pid}/render/draft")
    srt = await client.get(f"/api/projects/{pid}/media/draft.srt")
    assert srt.status_code == 200 and "REST API" in srt.text and "eee" not in srt.text
    await client.post(f"/api/projects/{pid}/render/export")
    p = (await client.get(f"/api/projects/{pid}")).json()
    assert p["renders"]["export"]["state"] == "ready"


@pytest.mark.logged_errors("cleanup failed", "enhance failed")
async def test_failed_ai_steps_are_listed_in_the_report(client, sample_video, monkeypatch):
    """Claude down: the draft still renders from rule cuts, and the report says what is missing (#19)."""
    from app.services import llm, scribe

    async def fake_transcribe(*_):
        return {"language": "uzb", "text": "", "words": [{"w": "Salom", "start": 2.0, "end": 2.4}], "events": []}

    async def down(*_, **_k):
        raise TimeoutError

    monkeypatch.setattr(scribe, "transcribe", fake_transcribe)
    monkeypatch.setattr(llm, "ask_json", down)
    cfg = client.app.state.settings
    monkeypatch.setattr(cfg, "elevenlabs_api_key", "fake")
    monkeypatch.setattr(cfg, "llm_backend", "cli")
    with sample_video.open("rb") as f:
        pid = (await client.post("/api/projects", files={"file": ("l.mp4", f, "video/mp4")})).json()["id"]
    p = (await client.get(f"/api/projects/{pid}")).json()
    assert p["status"] == "ready" and p["renders"]["draft"]["state"] == "ready"
    assert p["report"]["degraded"] == ["AI cleanup", "AI animations and report"]


async def test_upload_is_streamed_into_the_project_once(client, sample_video):
    """#66: the "file" part goes straight to project/source; other parts are dropped, a missing one is a 422."""
    body = sample_video.read_bytes()
    r = await client.post("/api/projects", data={"note": "x" * 5000},
                          files=[("other", ("a.mp4", b"not this", "video/mp4")), ("file", ("Dars 1.mp4", body, "video/mp4"))])
    assert r.status_code == 201 and r.json()["filename"] == "Dars 1.mp4"
    assert (client.app.state.settings.data_dir / "projects" / r.json()["id"] / "source").read_bytes() == body
    before = project_dirs(client)
    r = await client.post("/api/projects", files={"video": ("l.mp4", b"x", "video/mp4")})
    assert r.status_code == 422 and r.json()["detail"] == "Send the video as the form field 'file'"
    assert (await client.post("/api/projects", json={"file": "x"})).status_code == 422
    assert project_dirs(client) == before


async def test_rejects_non_video(client):
    r = await client.post("/api/projects", files={"file": ("notes.txt", b"hi", "text/plain")})
    assert r.status_code == 415


@pytest.mark.parametrize("audio", ["none", "silent"])
async def test_videos_without_sound_still_make_a_draft(client, tmp_path, audio):
    src = tmp_path / f"{audio}.mp4"
    extra = [] if audio == "none" else ["-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono", "-shortest", "-c:a", "aac"]
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=25:duration=3",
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


@pytest.mark.parametrize("pid", ["%2e%2e", "..%2f..", "nope", "ABCDEF0123456789ABCDEF0123456789", "0" * 31])
async def test_project_id_must_be_uuid_hex(client, pid):
    (client.app.state.settings.data_dir / "proxy.mp4").write_bytes(b"x")  # what %2e%2e used to serve
    for path in ("", "/media/proxy.mp4", "/timeline", "/events"):
        assert (await client.get(f"/api/projects/{pid}{path}")).status_code == 404, path
    assert (await client.post(f"/api/projects/{pid}/retry")).status_code == 404


def project_dirs(client) -> set[str]:
    d = client.app.state.settings.data_dir / "projects"
    return {p.name for p in d.iterdir()} if d.is_dir() else set()


# not a video; an HLS playlist named .mp4 that would make ffmpeg fetch a URL / read a local file (#41)
@pytest.mark.parametrize("body", [b"not a video at all", b"#EXTM3U\n#EXTINF:1,\nhttp://169.254.169.254/x.ts\n",
                                  b"#EXTM3U\n#EXTINF:1,\nfile:///etc/passwd\n"])
async def test_non_video_upload_is_refused_with_plain_message(client, body):
    before = project_dirs(client)
    r = await client.post("/api/projects", files={"file": ("broken.mp4", body, "video/mp4")})
    assert r.status_code == 415 and r.json()["detail"] == "This file could not be read as a video. Try another file."
    assert project_dirs(client) == before  # nothing left on disk, no project row, no job


async def test_oversize_upload_is_refused_before_reading(client, monkeypatch):
    before = project_dirs(client)
    # Content-Length says 1 TB; the body is garbage that would fail to parse if it were read
    r = await client.post("/api/projects", content=b"garbage", headers={
        "content-length": str(10**12), "content-type": "multipart/form-data; boundary=x"})
    assert r.status_code == 413 and r.json()["detail"] == "The file is larger than 2 GB"
    # no Content-Length to go by (or it lies low): the copy stops at the limit
    monkeypatch.setattr(client.app.state.settings, "max_upload_bytes", 10)
    r = await client.post("/api/projects", files={"file": ("big.mp4", b"x" * 1000, "video/mp4")})
    assert r.status_code == 413
    assert project_dirs(client) == before


async def test_too_long_video_is_refused(client, sample_video, monkeypatch):
    monkeypatch.setattr(client.app.state.settings, "max_duration_s", 3.0)  # the sample is 6 s
    before = project_dirs(client)
    with sample_video.open("rb") as f:
        r = await client.post("/api/projects", files={"file": ("l.mp4", f, "video/mp4")})
    assert r.status_code == 413 and "can be edited" in r.json()["detail"]
    assert project_dirs(client) == before


@pytest.mark.logged_errors("pipeline failed")
async def test_failed_pipeline_has_plain_message_and_retry(client, sample_video, monkeypatch):
    from app.services import media

    async def broken(*_a, **_k):
        raise media.MediaError("ffmpeg failed: /secret/path")

    with sample_video.open("rb") as f:
        monkeypatch.setattr(media, "make_proxy", broken)
        pid = (await client.post("/api/projects", files={"file": ("l.mp4", f, "video/mp4")})).json()["id"]
    assert (await client.get(f"/api/projects/{pid}")).json()["status"] == "failed"
    ev = (await client.get(f"/api/projects/{pid}/events")).text
    assert "This file could not be read as a video. Try another file." in ev
    assert "/secret" not in ev and str(client.app.state.settings.data_dir) not in ev  # no server details

    r = await client.post(f"/api/projects/{pid}/retry")
    assert r.status_code == 202 and r.json()["id"] == pid
    ev = (await client.get(f"/api/projects/{pid}/events")).text
    assert '"message": "Retrying"' in ev and ev.count("could not be read") == 2  # ran again, failed again


async def test_retry_reruns_pipeline_without_duplicate_ops(client, sample_video):
    from app import repo

    with sample_video.open("rb") as f:
        pid = (await client.post("/api/projects", files={"file": ("l.mp4", f, "video/mp4")})).json()["id"]
    r = await client.post(f"/api/projects/{pid}/retry")
    assert r.status_code == 409 and r.json()["detail"] == "Only a failed video can be retried"
    ops = (await client.get(f"/api/projects/{pid}")).json()["ops"]
    async with client.app.state.sessionmaker() as s:  # e.g. Draft 1 render failed after the ops were saved
        p = await repo.get_project(s, pid)
        p.status = "failed"
        await s.commit()
    assert (await client.post(f"/api/projects/{pid}/retry")).status_code == 202
    p = (await client.get(f"/api/projects/{pid}")).json()
    assert p["status"] == "ready" and len(p["ops"]) == len(ops)
    assert p["renders"]["draft"] == {**p["renders"]["draft"], "state": "ready", "version": 1}


@pytest.mark.logged_errors("pipeline failed")
async def test_cost_ledger_keeps_failed_runs_and_cleanup_after_success(client, sample_video, monkeypatch):
    """#65: a run that fails after paid steps still counts, Retry adds to the total; #65/#66: the 16 kHz copy and
    the render lock go once the job is done."""
    from app.db import Project
    from app.services import media, pipeline, scribe

    async def fake_transcribe(*_):
        return {"language": "uzb", "text": "", "words": [{"w": "Salom", "start": 2.0, "end": 2.4}], "events": []}

    async def broken(*_a, **_k):
        raise media.MediaError("after the transcript")

    monkeypatch.setattr(scribe, "transcribe", fake_transcribe)
    monkeypatch.setattr(client.app.state.settings, "elevenlabs_api_key", "fake")
    monkeypatch.setattr(client.app.state.settings, "llm_backend", "")  # Scribe is the only paid step here
    real = media.visual_signals
    monkeypatch.setattr(media, "visual_signals", broken)
    with sample_video.open("rb") as f:
        pid = (await client.post("/api/projects", files={"file": ("l.mp4", f, "video/mp4")})).json()["id"]
    one = 6 / 3600 * 0.40  # Scribe, 6 s of audio
    async with client.app.state.sessionmaker() as s:
        p = await s.get(Project, pid)
        assert p.status == "failed" and [c["usd"] for c in p.costs] == [pytest.approx(one, abs=1e-4)]

    monkeypatch.setattr(media, "visual_signals", real)
    assert (await client.post(f"/api/projects/{pid}/retry")).status_code == 202
    p = (await client.get(f"/api/projects/{pid}")).json()
    assert p["status"] == "ready" and p["report"]["cost"]["runs"] == 2
    assert p["report"]["cost"]["usd"] == pytest.approx(one, abs=1e-4)  # this run
    assert p["report"]["cost"]["total_usd"] == pytest.approx(2 * one, abs=1e-4)  # every run of this project
    d = pipeline.project_dir(client.app.state.settings, pid)
    assert not (d / "audio16k.wav").exists() and (d / "audio48k.wav").is_file() and (d / "clean.wav").is_file()
    assert (await client.post(f"/api/projects/{pid}/render/draft")).status_code == 202  # re-render still works
    assert (await client.get(f"/api/projects/{pid}")).json()["renders"]["draft"]["version"] == 2
    assert pid not in pipeline._locks


@pytest.mark.logged_errors("render draft failed")
async def test_render_failure_has_plain_message(client, sample_video, monkeypatch):
    from app.services import render as render_mod

    with sample_video.open("rb") as f:
        pid = (await client.post("/api/projects", files={"file": ("l.mp4", f, "video/mp4")})).json()["id"]

    async def boom(*_a, **_k):
        raise RuntimeError("ffmpeg failed: /secret/path/draft.mp4")

    monkeypatch.setattr(render_mod, "render", boom)
    await client.post(f"/api/projects/{pid}/render/draft")
    draft = (await client.get(f"/api/projects/{pid}")).json()["renders"]["draft"]
    assert draft["state"] == "failed" and draft["error"] and "/secret" not in draft["error"]


async def test_startup_marks_crashed_jobs_failed(client):
    from sqlalchemy import select

    from app.db import JobEvent, Project

    ids = {k: k * 32 for k in "abc"}
    sm = client.app.state.sessionmaker
    async with sm() as s:
        s.add_all([Project(id=ids["a"], filename="a.mp4", status="processing"),
                   Project(id=ids["b"], filename="b.mp4", status="uploaded"),
                   Project(id=ids["c"], filename="c.mp4", status="ready",
                           renders={"draft": {"state": "rendering", "version": 1, "duration": 3.0, "pct": 40},
                                    "export": {"state": "queued"}, "export_916": {"state": "ready", "version": 1}})])
        await s.commit()
    app = create_app(client.app.state.settings)
    async with app.router.lifespan_context(app):  # a restart after a crash
        pass
    async with sm() as s:
        ps = {p.id[0]: p for p in (await s.execute(select(Project).where(Project.id.in_(ids.values())))).scalars()}
        evs = (await s.execute(select(JobEvent).where(JobEvent.project_id == ids["a"]))).scalars().all()
    assert ps["a"].status == ps["b"].status == "failed" and ps["c"].status == "ready"
    assert [(e.step, e.status, e.message) for e in evs] == [
        ("orchestrator", "failed", "The server restarted while this video was being analyzed. Press Retry.")]
    msg = "The server restarted during the render. Press Update draft again."
    assert ps["c"].renders["draft"] == {"state": "failed", "version": 1, "duration": 3.0, "error": msg}
    assert ps["c"].renders["export"] == {"state": "failed", "error": msg}
    assert ps["c"].renders["export_916"]["state"] == "ready"


async def test_render_progress_is_saved_while_rendering(client, sample_video, monkeypatch):
    """#36: the UI polls renders[which].pct; it is committed as the render goes, once per whole percent."""
    from app import repo
    from app.services import render as render_mod

    with sample_video.open("rb") as f:
        pid = (await client.post("/api/projects", files={"file": ("l.mp4", f, "video/mp4")})).json()["id"]
    seen = []

    async def fake(*args):
        progress = args[-1]
        for x in (0.0, 0.25, 0.257, 0.6, 1.0):
            await progress(x)
            async with client.app.state.sessionmaker() as s:  # what GET /projects/{id} sees meanwhile
                seen.append((await repo.get_project(s, pid)).renders["export"].get("pct"))
        return 3.0

    monkeypatch.setattr(render_mod, "render", fake)
    await client.post(f"/api/projects/{pid}/render/export")
    assert seen == [0, 25, 25, 60, 100]
    export = (await client.get(f"/api/projects/{pid}")).json()["renders"]["export"]
    assert export["state"] == "ready" and "pct" not in export


async def test_new_ops_follow_logged_decisions(client, sample_video):
    """#39: users undid most pause cuts -> the next video only suggests them (earlier tests add a few decisions)."""
    from sqlalchemy import delete

    from app.db import DecisionLog
    from app.services import calibration

    with sample_video.open("rb") as f:
        old = (await client.post("/api/projects", files={"file": ("l.mp4", f, "video/mp4")})).json()["id"]
    sm = client.app.state.sessionmaker
    async with sm() as s:
        s.add_all(DecisionLog(project_id=old, op_id=f"x{i}", kind="cut", mode="auto", confidence=0.95,
                              decision="undo" if i < 15 else "keep", signals={"rule": "pause"})
                  for i in range(calibration.MIN_N))
        await s.commit()
    try:
        with sample_video.open("rb") as f:
            p = (await client.post("/api/projects", files={"file": ("l.mp4", f, "video/mp4")})).json()
        p = (await client.get(f"/api/projects/{p['id']}")).json()
        pauses = [o for o in p["ops"] if o["kind"] == "cut"]
        assert pauses and all(o["mode"] == "proposed" and "only suggested: users undid" in o["why"] for o in pauses)
    finally:  # the log is shared by the whole test session
        async with sm() as s:
            await s.execute(delete(DecisionLog).where(DecisionLog.op_id.like("x%")))
            await s.commit()


async def test_untouched_applied_ops_of_exported_projects_count_as_kept(client):
    """#68: an exported project's applied ops the user left alone are keeps; undone ones stay undos; proposals,
    and projects never exported, count nothing. calibration_since drops older projects and decisions."""
    from datetime import UTC, datetime, timedelta

    from sqlalchemy import delete

    from app.db import DecisionLog, EditOp, Project
    from app.services import calibration

    sig = {"rule": "implicit68"}
    sm = client.app.state.sessionmaker

    def ops(pid, n_auto, n_undo=0, n_proposed=0):
        modes = [("auto", None)] * n_auto + [("auto", "undo")] * n_undo + [("proposed", None)] * n_proposed
        return [EditOp(project_id=pid, op_id=f"op{i}", agent="cut", kind="cut", start=i, end=i + 0.5, why="p",
                       confidence=0.9, mode=m, decision=d, signals=sig) for i, (m, d) in enumerate(modes)]

    async with sm() as s:
        s.add_all([Project(id="imp68a", filename="a.mp4", renders={"export_916": {"state": "ready"}}),
                   Project(id="imp68b", filename="b.mp4", renders={"export": {"state": "failed"}, "draft": {"state": "ready"}})])
        await s.flush()
        s.add_all(ops("imp68a", 5, n_undo=2, n_proposed=3) + ops("imp68b", 4))
        # the user undid op5 and op6; op0 was undone, then the undo was taken back: it shipped applied
        s.add_all(DecisionLog(project_id="imp68a", op_id=f"op{i}", kind="cut", mode="auto", confidence=0.9,
                              decision=d, signals=sig) for i, d in ((5, "undo"), (6, "undo"), (0, "undo"), (0, None)))
        await s.commit()
    try:
        async with sm() as s:
            st = (await calibration.load(s))["rule:implicit68"]
            assert (st["n"], st["keep"], st["undo"]) == (7, 5, 2)
            assert "rule:implicit68" not in await calibration.load(s, datetime.now(UTC) + timedelta(minutes=1))
    finally:
        async with sm() as s:
            await s.execute(delete(DecisionLog).where(DecisionLog.project_id.like("imp68%")))
            await s.execute(delete(Project).where(Project.id.like("imp68%")))
            await s.commit()


async def test_job_limit_queues_the_second_job(client, monkeypatch):
    import asyncio

    from sqlalchemy import select

    from app.db import JobEvent, Project
    from app.services import pipeline

    running, peak = 0, 0

    async def fake_pipeline(*_):
        nonlocal running, peak
        running += 1
        peak = max(peak, running)
        await asyncio.sleep(0.2)
        running -= 1

    monkeypatch.setattr(pipeline, "_slots", asyncio.Semaphore(1))
    monkeypatch.setattr(pipeline, "_run_pipeline", fake_pipeline)
    ids = ["d" * 32, "e" * 32]
    sm = client.app.state.sessionmaker
    async with sm() as s:
        s.add_all([Project(id=i, filename="x.mp4", status="uploaded") for i in ids])
        await s.commit()
    cfg = client.app.state.settings
    await asyncio.gather(*(pipeline.run(i, sm, cfg) for i in ids))
    assert peak == 1
    async with sm() as s:
        evs = (await s.execute(select(JobEvent).where(JobEvent.project_id.in_(ids)))).scalars().all()
        for i in ids:
            await s.delete(await s.get(Project, i))
        await s.commit()
    assert [(e.project_id, e.message) for e in evs] == [(ids[1], pipeline.QUEUED)]  # the second one says it waits


async def test_events_stream_ends_after_max_lifetime(client, monkeypatch):
    from app.db import Project

    pid = "f" * 32
    async with client.app.state.sessionmaker() as s:
        s.add(Project(id=pid, filename="x.mp4", status="processing"))  # stuck: never ready, never failed
        await s.commit()
    monkeypatch.setattr(client.app.state.settings, "sse_max_s", 0.5)
    r = await client.get(f"/api/projects/{pid}/events", headers={"Last-Event-ID": "junk"})
    assert r.status_code == 200 and "event: end" not in r.text  # closed; the browser reconnects
    assert (await client.delete(f"/api/projects/{pid}")).status_code == 409  # still "processing": not deleted


async def test_delete_removes_files_and_rows_keeps_decision_log(client, sample_video):
    from sqlalchemy import func, select

    from app.db import DecisionLog, EditOp, JobEvent

    with sample_video.open("rb") as f:
        pid = (await client.post("/api/projects", files={"file": ("l.mp4", f, "video/mp4")})).json()["id"]
    await client.patch(f"/api/projects/{pid}/ops/op2", json={"decision": "undo"})
    d = client.app.state.settings.data_dir / "projects" / pid
    assert (d / "draft.mp4").is_file()

    assert (await client.delete(f"/api/projects/{pid}")).status_code == 204
    assert not d.exists()
    assert (await client.get(f"/api/projects/{pid}")).status_code == 404
    assert (await client.get(f"/api/projects/{pid}/media/draft.mp4")).status_code == 404
    assert (await client.delete(f"/api/projects/{pid}")).status_code == 404
    async with client.app.state.sessionmaker() as s:
        n = {m.__name__: (await s.execute(select(func.count()).select_from(m).where(m.project_id == pid))).scalar()
             for m in (EditOp, JobEvent, DecisionLog)}
    assert n == {"EditOp": 0, "JobEvent": 0, "DecisionLog": 1}  # training data stays, without any file


async def test_retention_deletes_old_projects_but_never_running_ones(client, monkeypatch):
    from datetime import UTC, datetime, timedelta

    from app.db import EditOp, Project
    from app.services import pipeline

    cfg = client.app.state.settings
    old = datetime.now(UTC) - timedelta(days=40)
    # 4 and 5 were uploaded long ago but touched lately (#65); 5 by a keep/undo, below
    rows = {"1" * 32: ("ready", None, old), "2" * 32: ("processing", None, old),
            "3" * 32: ("ready", {"export": {"state": "rendering"}}, old), "4" * 32: ("ready", None, datetime.now(UTC)),
            "5" * 32: ("ready", None, old)}
    sm = client.app.state.sessionmaker
    async with sm() as s:
        for i, (st, renders, at) in rows.items():
            s.add(Project(id=i, filename="x.mp4", status=st, renders=renders, created_at=old, last_activity_at=at))
            if i == "5" * 32:
                s.add(EditOp(project_id=i, op_id="op1", agent="cut", kind="cut", start=0, end=1, why="", confidence=0.9,
                             mode="auto"))
            (cfg.data_dir / "projects" / i).mkdir(parents=True)
        await s.commit()
    assert (await client.patch(f"/api/projects/{'5' * 32}/ops/op1", json={"decision": "keep"})).status_code == 200
    monkeypatch.setattr(cfg, "retention_days", 0)
    assert await pipeline.cleanup_old(sm, cfg) == 0  # 0 = keep forever
    monkeypatch.setattr(cfg, "retention_days", 30)
    assert await pipeline.cleanup_old(sm, cfg) == 1
    async with sm() as s:
        left = {i for i in rows if await s.get(Project, i) is not None}
        for i in left:
            await s.delete(await s.get(Project, i))
        await s.commit()
    assert left == {"2" * 32, "3" * 32, "4" * 32, "5" * 32}
    assert not (cfg.data_dir / "projects" / ("1" * 32)).exists() and (cfg.data_dir / "projects" / ("2" * 32)).is_dir()


async def _project_with_words(client, sample_video, monkeypatch) -> tuple[str, list[dict]]:
    """Ready project: fake speech (words 0.3 s apart from 2.0 s) and a fake Claude that proposes one title."""
    from app.services import llm, scribe

    words = [{"w": w, "start": 2.0 + i * 0.3, "end": 2.25 + i * 0.3} for i, w in enumerate(
        ["Salom", "eee", "bugun", "REST", "API", "yozamiz"])]

    async def fake_transcribe(*_):
        return {"language": "uzb", "text": "", "words": words, "events": []}

    async def fake_ask(prompt, _settings, usage=None):
        if "clean up a raw" in prompt:
            return {"summary": "", "verdicts": {}, "edits": [], "notes": []}
        return {"topic": "t", "title": "t", "description": "d", "chapters": [], "format": {}, "suggestions": [],
                "edits": [{"kind": "title", "from": 3, "to": 4, "params": {"text": "REST API"}, "why": "topic",
                           "confidence": 0.9}]}

    monkeypatch.setattr(scribe, "transcribe", fake_transcribe)
    monkeypatch.setattr(llm, "ask_json", fake_ask)
    cfg = client.app.state.settings
    monkeypatch.setattr(cfg, "elevenlabs_api_key", "fake")
    monkeypatch.setattr(cfg, "llm_backend", "cli")
    with sample_video.open("rb") as f:
        pid = (await client.post("/api/projects", files={"file": ("l.mp4", f, "video/mp4")})).json()["id"]
    return pid, words


async def test_user_changes_a_cut_and_an_animation(client, sample_video, monkeypatch):
    from sqlalchemy import select

    from app.db import DecisionLog

    pid, _ = await _project_with_words(client, sample_video, monkeypatch)
    p = (await client.get(f"/api/projects/{pid}")).json()
    assert p["status"] == "ready", p
    cut = next(o for o in p["ops"] if o["kind"] == "cut" and o["start"] == 0)
    title = next(o for o in p["ops"] if o["kind"] == "title")
    assert cut["edited"] is False and cut["original"] is None and cut["inside"] is None and cut["conflicts_with"] is None and "signals" not in cut
    url = f"/api/projects/{pid}/ops/{cut['op_id']}"

    # inside "Salom" (2.0-2.25) and "bugun" (2.6-2.85): snapped to the nearest word edges
    r = await client.patch(url, json={"start": 2.1, "end": 2.7})
    assert r.status_code == 200, r.text
    o = r.json()
    assert (o["start"], o["end"], o["decision"], o["edited"]) == (2.0, 2.6, "keep", True)
    assert o["original"] == {"start": cut["start"], "end": cut["end"], "params": {}}
    # both ends inside one word: the whole word; the original stays the AI's
    o = (await client.patch(url, json={"start": 3.25, "end": 3.3})).json()
    assert (o["start"], o["end"]) == (3.2, 3.45) and o["original"]["end"] == cut["end"]

    for bad in ({"start": 3, "end": 2}, {"start": -1}, {"end": 7}, {}):
        assert (await client.patch(url, json=bad)).status_code == 422, bad

    turl = f"/api/projects/{pid}/ops/{title['op_id']}"
    o = (await client.patch(turl, json={"params": {"text": " Yangi mavzu "}, "start": 1.0, "end": 1.2})).json()
    assert o["params"] == {"text": "Yangi mavzu"} and (o["start"], o["end"]) == (1.0, 2.5)  # clamped to the 1.5 s minimum
    assert o["original"]["params"] == {"text": "REST API"} and o["decision"] == "keep"
    for bad in ({"text": "x" * 33}, {"bogus": "x"}, {"text": " "}):
        r = await client.patch(turl, json={"params": bad})
        assert r.status_code == 422 and isinstance(r.json()["detail"], str), bad
    assert (await client.patch(url, json={"params": {"text": "x"}})).status_code == 422  # a cut has no text

    async with client.app.state.sessionmaker() as s:
        rows = (await s.execute(select(DecisionLog).where(DecisionLog.project_id == pid)
                                .order_by(DecisionLog.id))).scalars().all()
    assert [r.decision for r in rows] == ["change", "change", "change"]
    assert rows[0].signals["before"]["end"] == cut["end"]
    assert rows[0].signals["after"] == {"start": 2.0, "end": 2.6, "params": {}}
    assert rows[0].signals["rule"] == "pause" and rows[0].signals["edited"] is True

    # "Update draft" builds from the edited ops: the cut now removes 2.0-2.6, so the draft is shorter than the source
    await client.post(f"/api/projects/{pid}/render/draft")
    assert (await client.get(f"/api/projects/{pid}")).json()["renders"]["draft"]["state"] == "ready"
    segs = (await client.get(f"/api/projects/{pid}/timeline")).json()["segs"]
    assert any(g["end"] == 3.2 for g in segs) and any(g["start"] == 3.45 for g in segs)


async def test_user_fixes_caption_words(client, sample_video, monkeypatch):
    from app.db import Project

    pid, _ = await _project_with_words(client, sample_video, monkeypatch)
    url = f"/api/projects/{pid}/words"
    r = await client.patch(url, json={"edits": [{"i": 2, "w": " Bugun! "}, {"i": 4, "w": ""}]})
    assert r.json() == {"changed": 2}
    lines = (await client.get(f"/api/projects/{pid}/timeline")).json()["lines"]
    said = [w for ln in lines for w in ln["words"]]
    assert {"i": 2, "w": "Bugun!"} in said and all(w["i"] != 4 for w in said)
    text = " ".join(ln["text"] for ln in lines)
    assert "Bugun!" in text and "API" not in text and "REST" in text

    await client.post(f"/api/projects/{pid}/render/draft")
    srt = (await client.get(f"/api/projects/{pid}/media/draft.srt")).text
    assert "Bugun!" in srt and "API" not in srt

    # back to the original: the entry goes
    assert (await client.patch(url, json={"edits": [{"i": 2, "w": "bugun"}]})).json() == {"changed": 1}
    saved = json.loads((client.app.state.settings.data_dir / "projects" / pid / "words_edits.json").read_text())
    assert saved == {"4": {"w": "", "orig": "API"}}

    for bad in ({"i": 6, "w": "x"}, {"i": -1, "w": "x"}, {"i": 0, "w": "x" * 121}):
        assert (await client.patch(url, json={"edits": [bad]})).status_code == 422, bad
    async with client.app.state.sessionmaker() as s:
        (await s.get(Project, pid)).status = "rendering"
        await s.commit()
    assert (await client.patch(url, json={"edits": [{"i": 0, "w": "x"}]})).status_code == 409


async def test_edits_count_as_activity_for_retention(client, sample_video, monkeypatch):
    """Changing an AI edit or a caption word keeps the project alive (#65): last_activity_at moves."""
    from datetime import UTC, datetime, timedelta

    from sqlalchemy import update

    from app.db import Project

    pid, _ = await _project_with_words(client, sample_video, monkeypatch)
    sm = client.app.state.sessionmaker
    old = datetime.now(UTC) - timedelta(days=40)

    async def age() -> timedelta:
        async with sm() as s:
            p = await s.get(Project, pid)
            assert p is not None
            return datetime.now(UTC) - p.last_activity_at

    async def make_old() -> None:
        async with sm() as s:
            await s.execute(update(Project).where(Project.id == pid).values(last_activity_at=old))
            await s.commit()

    await make_old()
    assert (await client.patch(f"/api/projects/{pid}/words", json={"edits": [{"i": 0, "w": "Assalom"}]})).status_code == 200
    assert await age() < timedelta(minutes=5)
    await make_old()
    op = next(o for o in (await client.get(f"/api/projects/{pid}")).json()["ops"] if o["kind"] == "title")
    r = await client.patch(f"/api/projects/{pid}/ops/{op['op_id']}", json={"params": {"text": "REST"}})
    assert r.status_code == 200, r.text
    assert await age() < timedelta(minutes=5)
