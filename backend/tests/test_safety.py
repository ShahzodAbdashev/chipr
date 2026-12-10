"""Subprocess limits: ffmpeg and the Claude CLI never outlive their timeout; CLI usage is recorded (#41, #44)."""
import json
import os

import pytest

from app.config import Settings
from app.services import llm, media


async def test_ffmpeg_timeout_kills_the_process(tmp_path):
    pidfile = tmp_path / "pid"
    with pytest.raises(media.MediaError, match="timed out"):
        await media._run("sh", "-c", f"echo $$ > {pidfile}; exec sleep 30", timeout=0.5)
    with pytest.raises(ProcessLookupError):  # killed and reaped, not left running
        os.kill(int(pidfile.read_text()), 0)


async def test_render_progress_ffmpeg_timeout_kills_the_process(tmp_path, monkeypatch):
    from app.services import render

    pidfile, fake = tmp_path / "pid", tmp_path / "fake-ffmpeg"
    fake.write_text(f"#!/bin/sh\necho $$ > {pidfile}\nexec sleep 30\n")
    fake.chmod(0o755)
    monkeypatch.setattr(render, "TIMEOUT_S", 0.5)

    async def on(_):
        pass

    with pytest.raises(media.MediaError, match="timed out"):
        await render._run_progress([str(fake)], 10.0, on)
    with pytest.raises(ProcessLookupError):
        os.kill(int(pidfile.read_text()), 0)


async def test_cli_usage_is_recorded(tmp_path, monkeypatch):
    fake = tmp_path / "claude"
    body = {"result": '{"ok": 1}', "usage": {"input_tokens": 2000, "output_tokens": 500,
                                            "cache_read_input_tokens": 10000, "cache_creation_input_tokens": 0}}
    fake.write_text(f"#!/bin/sh\ncat >/dev/null\necho '{json.dumps(body)}'\n")
    fake.chmod(0o755)
    monkeypatch.setenv("PATH", f"{tmp_path}:{os.environ['PATH']}")
    usage: list[dict] = []
    assert await llm.ask_json("hi", Settings(_env_file=None, llm_backend="cli"), usage) == {"ok": 1}
    assert usage == [{"model": "opus", "input_tokens": 2000, "output_tokens": 500, "cache_read_tokens": 10000,
                      "cache_write_tokens": 0, "usd": 0.02}]  # (2000*4 + 500*20 + 10000*0.2) / 1e6
