"""Runs the pipeline for one project and writes progress events. Step names match the agents on the frontend.

ingest -> speech -> tone (pauses) -> sound (measure + clean voice) -> cut (rules, motion) -> Claude cleanup
-> Claude enhance + report -> captions -> save ops -> render Draft 1.
Re-renders (after keep/undo) and the export go through the same render_project()."""
import asyncio
import hashlib
import json
import logging
import re
import shutil
import weakref
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from fractions import Fraction
from pathlib import Path

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app import repo
from app.config import Settings
from app.db import EditOp, JobEvent, Project
from app.services import (
    calibration,
    llm,
    media,
    overlays,
    planner,
    proofread,
    quality,
    render,
    rules,
    scribe,
    timeline,
    whisper,
)
from app.services.rules import Op

log = logging.getLogger(__name__)
OVERLAY_KINDS = frozenset(overlays.TEMPLATES)
WORD_EDITS = "words_edits.json"
WORD_SUGGESTIONS = "word_suggestions.json"  # AI caption fixes the user has not accepted or rejected yet (#80)
# which -> (input, output, max height, crf, aspect: None keeps the source's)
RENDERS = {"draft": ("proxy.mp4", "draft.mp4", 720, 26, None), "export": ("source", "export.mp4", 1080, 20, None),
           "export_916": ("source", "export_916.mp4", 1920, 20, 9 / 16)}
# one render at a time per project; an entry lives only while someone holds or waits for it (#66)
# ponytail: in-process lock; a job queue owns this once workers are separate
_locks: weakref.WeakValueDictionary[str, asyncio.Lock] = weakref.WeakValueDictionary()
# ponytail: in-process job limit, jobs live only in this process (recover() fails them after a restart). Upgrade path
# (#42): a durable queue (arq on Redis, or Hatchet/Temporal) with N worker processes, job state in Postgres, a
# Postgres advisory lock per project instead of _locks; recover() then only re-queues instead of failing.
_slots: asyncio.Semaphore | None = None
QUEUED = "Waiting in line: other videos are being edited. Yours starts soon."
PROJECT_ID = re.compile(r"[0-9a-f]{32}")  # uuid4().hex
BAD_FILE = "This file could not be read as a video. Try another file."
FAILED = "Something went wrong while editing this video. Press Retry."
RESTARTED = "The server restarted while this video was being analyzed. Press Retry."
RENDER_FAILED = "The render failed. Press Update draft again."
RENDER_RESTARTED = "The server restarted during the render. Press Update draft again."
RUNNING = ("uploaded", "processing")


def project_dir(settings: Settings, project_id: str) -> Path:
    if not PROJECT_ID.fullmatch(project_id):  # never let an id walk out of the projects folder (#22)
        raise ValueError(f"bad project id: {project_id!r}")
    return settings.data_dir / "projects" / project_id


def frame_rate(meta: dict | None) -> str:
    """The fps the render uses (ffprobe's r_frame_rate, 25 when unknown)."""
    fps = (meta or {}).get("fps")
    return fps if fps not in (None, "0/0") else "25"


async def recover(sm: async_sessionmaker[AsyncSession]) -> None:
    """On startup: jobs that were running when the process died never finish, so mark them failed.
    ponytail: correct only with one API process (a second one would fail the first one's live jobs);
    a job queue that owns job state replaces this (#42)."""
    async with sm() as s:
        q = select(Project).where(Project.status.in_(["uploaded", "processing"]) | Project.renders.is_not(None))
        for p in (await s.execute(q)).scalars():
            if p.status in ("uploaded", "processing"):
                p.status = "failed"
                s.add(JobEvent(project_id=p.id, step="orchestrator", status="failed", pct=100, message=RESTARTED))
            stuck = {k: {**{a: b for a, b in v.items() if a != "pct"}, "state": "failed", "error": RENDER_RESTARTED}
                     for k, v in (p.renders or {}).items() if v.get("state") in ("queued", "rendering")}
            if stuck:
                p.renders = {**(p.renders or {}), **stuck}
        await s.commit()


def job_slots(settings: Settings) -> asyncio.Semaphore:
    """At most settings.max_jobs pipeline runs + renders at once in this process; the rest wait."""
    global _slots
    if _slots is None:
        _slots = asyncio.Semaphore(settings.max_jobs)
    return _slots


def is_busy(p: Project) -> bool:
    """Analyzing, or a render queued/running: files are being written."""
    return p.status in RUNNING or any(v.get("state") in ("queued", "rendering") for v in (p.renders or {}).values())


async def delete_project(s: AsyncSession, settings: Settings, p: Project) -> None:
    """Files and rows go. decision_log stays (training data: op kinds, confidences, keep/undo; no files, no
    transcript) with a project_id that no longer points anywhere."""
    await asyncio.to_thread(shutil.rmtree, project_dir(settings, p.id), True)
    await s.delete(p)
    await s.commit()


async def cleanup_old(sm: async_sessionmaker[AsyncSession], settings: Settings) -> int:
    """Retention: delete projects untouched (no edit, decision or render) for settings.retention_days, never one
    that is still working."""
    if settings.retention_days <= 0:
        return 0
    cutoff = datetime.now(UTC) - timedelta(days=settings.retention_days)
    n = 0
    async with sm() as s:
        for p in (await s.execute(select(Project).where(Project.last_activity_at < cutoff))).scalars().all():
            if not is_busy(p):
                await delete_project(s, settings, p)
                n += 1
    if n:
        log.info("retention: deleted %d projects idle for %d days", n, settings.retention_days)
    return n


def seed_transcript(settings: Settings, source: Path) -> Path | None:
    seeds = settings.data_dir / "seeds"
    if not seeds.is_dir():
        return None
    h = hashlib.sha256()
    with source.open("rb") as f:
        while chunk := f.read(1 << 20):
            h.update(chunk)
    path = seeds / f"{h.hexdigest()}.transcript.json"
    return path if path.is_file() else None


def transcript_words(d: Path) -> list[dict]:
    """The words as transcribed: timing for cuts. User fixes are not applied."""
    f = d / "transcript.json"
    return json.loads(f.read_text())["words"] if f.is_file() else []


def load_word_edits(d: Path) -> dict:
    """User fixes to caption words: {"<i>": {"w": new, "orig": original}}; "" hides the word."""
    f = d / WORD_EDITS
    return json.loads(f.read_text()) if f.is_file() else {}


def load_word_suggestions(d: Path) -> dict:
    """{"<i>": {"w", "orig", "why", "confidence"}}"""
    f = d / WORD_SUGGESTIONS
    return json.loads(f.read_text()) if f.is_file() else {}


def write_json(path: Path, obj: object) -> None:
    """Atomic: a reader never sees half a file."""
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(obj, ensure_ascii=False))
    tmp.replace(path)


def save_word_fixes(d: Path, auto: dict[int, dict], suggest: dict[int, dict]) -> None:
    """Safe fixes go into the caption edits (a word the user already fixed stays theirs), the rest are suggestions."""
    edits = load_word_edits(d)
    for i, f in auto.items():
        edits.setdefault(str(i), {**f, "auto": True})
    write_json(d / WORD_EDITS, edits)
    write_json(d / WORD_SUGGESTIONS, {str(i): f for i, f in suggest.items() if str(i) not in edits})


def load_words(d: Path) -> list[dict]:
    """Caption words: user fixes applied, hidden words left out, "i" = index in the transcript.
    Cuts and Claude ran on transcript_words; only captions/srt see these."""
    edits = load_word_edits(d)
    out = []
    for i, w in enumerate(transcript_words(d)):
        text = edits.get(str(i), {}).get("w", w["w"])
        if text:
            out.append({**w, "w": text, "i": i})
    return out


def load_faces(d: Path) -> list:
    f = d / "faces.json"
    return json.loads(f.read_text()) if f.is_file() else []


async def run(project_id: str, sm: async_sessionmaker[AsyncSession], settings: Settings) -> None:
    slots = job_slots(settings)
    if slots.locked():
        async with sm() as s:
            await repo.add_event(s, project_id, "orchestrator", "working", 0, QUEUED)
    async with slots:
        await _run_pipeline(project_id, sm, settings)


async def _run_pipeline(project_id: str, sm: async_sessionmaker[AsyncSession], settings: Settings) -> None:
    d = project_dir(settings, project_id)
    async with sm() as s:
        p = await repo.get_project(s, project_id)
        if p is None:
            return

        async def emit(step: str, status: str, pct: int, msg: str = "") -> None:
            await repo.add_event(s, project_id, step, status, pct, msg)

        user_msg = BAD_FILE
        spend: dict[str, list[dict]] = {"cleanup": [], "correct": [], "enhance": []}  # Claude usage per step (#44)
        scribe_s = 0.0
        costed = False  # this attempt's cost is in p.costs
        try:
            # a retry starts clean: ops, report and renders of the failed attempt go away
            await s.execute(delete(EditOp).where(EditOp.project_id == project_id))
            p.status, p.report, p.renders = "processing", None, None
            await s.commit()
            s.expire(p, ["ops"])

            # 1 · ingest
            await emit("orchestrator", "working", 10, "Reading your video")
            meta = await media.probe(d / "source")
            p.meta, p.duration = meta, meta["duration"]
            dur = meta["duration"]
            await s.commit()
            await emit("orchestrator", "working", 40, "Making a light preview copy")
            await media.make_proxy(d / "source", d / "proxy.mp4")
            if meta["has_audio"]:
                await media.extract_audio(d / "source", d / "audio16k.wav")
                await media.extract_audio(d / "source", d / "audio48k.wav", 48000)
            await emit("orchestrator", "done", 100, f"{meta['width']}×{meta['height']} · {dur:.0f} s")
            user_msg = FAILED

            words: list[dict] = []
            events: list[dict] = []
            silences: list[tuple[float, float]] = []
            ops: list[Op] = []
            audio_m: dict | None = None
            degraded: list[str] = []  # steps that failed: the draft is rule cuts only there, and the user is told
            if not meta["has_audio"]:
                for step in ("speech", "sound", "tone"):
                    await emit(step, "skipped", 100, "Video has no sound")
            else:
                # 2a · speech
                if settings.elevenlabs_api_key:
                    await emit("speech", "working", 20, "Writing the transcript")
                    try:
                        t = await scribe.transcribe(d / "audio16k.wav", settings.elevenlabs_api_key, settings.scribe_model)
                        scribe_s = dur  # billed per audio second
                        (d / "transcript.json").write_text(json.dumps(t, ensure_ascii=False))
                        words, events = t["words"], t.get("events", [])
                        await emit("speech", "done", 100, f"{len(words)} words · {t['language'] or '?'}")
                    except Exception as e:  # speech is optional: keep going with silence cuts
                        log.exception("scribe failed")
                        await emit("speech", "failed", 100, f"Transcript failed: {type(e).__name__}")
                        degraded.append("transcript")
                elif (seed := await asyncio.to_thread(seed_transcript, settings, d / "source")) is not None:
                    # development without Scribe: a known video (scripts/make_seed.py) brings its own transcript
                    (d / "transcript.json").write_text(seed.read_text())
                    t = json.loads(seed.read_text())
                    words, events = t["words"], t.get("events", [])
                    await emit("speech", "done", 100, f"{len(words)} words · seed transcript (dev)")
                elif settings.whisper_model:
                    await emit("speech", "working", 20, f"Writing the transcript locally (Whisper {settings.whisper_model}, dev)")
                    try:
                        t = await asyncio.to_thread(whisper.transcribe, d / "audio16k.wav", settings.whisper_model,
                                                    settings.whisper_lang)
                        if settings.llm_backend and t["words"]:
                            await emit("speech", "working", 80, "Fixing Uzbek spelling")
                            try:
                                t, _ = await whisper.spell_fix(t, settings)
                            except Exception:  # Whisper's own words are still usable
                                log.exception("whisper spelling fix failed")
                        (d / "transcript.json").write_text(json.dumps(t, ensure_ascii=False))
                        words, events = t["words"], []
                        await emit("speech", "done", 100, f"{len(words)} words · {t['language'] or '?'} · local Whisper (dev)")
                    except Exception as e:
                        log.exception("whisper failed")
                        await emit("speech", "failed", 100, f"Transcript failed: {type(e).__name__}")
                        degraded.append("transcript")
                else:
                    await emit("speech", "skipped", 100, "No ELEVENLABS_API_KEY or WHISPER_MODEL set")

                # 3 · pauses
                await emit("tone", "working", 30, "Listening for pauses")
                silences = await media.detect_silences(d / "audio16k.wav", dur, settings.min_pause_s)
                await emit("tone", "done", 100, f"{len(silences)} long pauses")

                # 2b · sound: measure, then fix only what is wrong
                await emit("sound", "working", 30, "Measuring noise, hum and loudness")
                audio_m = await media.measure_audio(d / "audio48k.wav", silences)
                chain, why = quality.voice_chain(audio_m)
                await emit("sound", "working", 60, "Cleaning your voice")
                await media.filter_audio(d / "audio48k.wav", d / "clean.wav", chain)
                ops.append(Op("voice", 0.0, dur, "Cleaned your voice: " + ", ".join(why), 0.9, "auto", "sound",
                              {"chain": chain}, {"audio": audio_m}))
                await emit("sound", "done", 100, why[0].capitalize() if len(why) == 1 else f"{len(why)} fixes · {why[0]}")

            # 5a · rule cuts
            await emit("cut", "working", 20, "Watching the picture for movement")
            motion, picture = await media.visual_signals(d / "proxy.mp4")
            await emit("cut", "working", 35, "Finding your face for zooms and 9:16")
            try:
                faces = await media.face_track(d / "proxy.mp4")
            except Exception:  # no face track = centred crops, the draft still renders
                log.exception("face detection failed")
                faces = []
            (d / "faces.json").write_text(json.dumps(faces))
            await emit("cut", "working", 50, "Finding pauses, filler words and moving-around parts")
            cuts = rules.plan_rule_cuts(silences, words, dur, settings.min_pause_s, settings.pause_pad_s, motion, events,
                                         faces, picture)
            picture["reframed"] = rules.reframes(picture["camera"], words)  # camera moved while talking: a note (#84)
            await emit("cut", "done", 100, f"{len(cuts)} rule cuts")

            # 5b · Claude: cleanup, then enhance + report on what is left
            ai_report: dict = {}
            notes: list[dict] = []
            summary = ""
            if words and settings.llm_backend:
                await emit("cut", "working", 60, "AI cleanup: restarts, repeats, mistakes, forgotten points")
                try:
                    ans = await llm.ask_json(planner.cleanup_prompt(words, motion, cuts, dur), settings,
                                             usage=spend["cleanup"])
                    cuts = planner.apply_verdicts(ans, cuts)
                    ai = planner.cleanup_ops(ans, words, dur)
                    notes = planner.cleanup_notes(ans, words)
                    summary = planner.times(str(ans.get("summary", "")), words)[:300]
                    cuts = sorted(cuts + ai, key=lambda o: o.start)
                    await emit("cut", "done", 100, f"{len(cuts)} cuts · {len(ai)} from AI · {len(notes)} notes")
                except Exception as e:  # AI is a bonus: rule cuts still make a draft
                    log.exception("cleanup failed")
                    await emit("cut", "failed", 100, f"AI cleanup failed: {type(e).__name__}")
                    degraded.append("AI cleanup")
                # 5c · captions: safe fixes by code, then Claude proofreads the kept words (#80)
                await emit("speech", "working", 60, "AI: checking caption spelling and misheard words")
                keep = planner.kept_words(words, [o for o in cuts if o.kind == "cut" and o.mode == "auto"])
                safe = proofread.safe_fixes(words, keep)
                save_word_fixes(d, safe, {})
                try:
                    ans = await llm.ask_json(proofread.prompt(words, keep), settings, usage=spend["correct"])
                    auto, sug = proofread.fixes(ans, words, keep)
                    save_word_fixes(d, auto, sug)
                    await emit("speech", "done", 100, f"Captions: {len(safe) + len(auto)} fixed · {len(sug)} suggested")
                except Exception as e:  # captions keep the transcript's words
                    log.exception("caption check failed")
                    await emit("speech", "failed", 100, f"AI caption check failed: {type(e).__name__}")
                    degraded.append("AI caption check")
                await emit("animation", "working", 40, "AI: picking moments to explain visually, writing the report")
                try:
                    ans = await llm.ask_json(planner.enhance_prompt(words, cuts, notes, dur), settings,
                                             usage=spend["enhance"])
                    anims = planner.enhance_ops(ans, words, cuts, dur)
                    ai_report = planner.report(ans, words)
                    cuts += anims
                    await emit("animation", "done", 100, f"{len(anims)} animations suggested")
                except Exception as e:  # AI is a bonus: the draft still renders
                    log.exception("enhance failed")
                    await emit("animation", "failed", 100, f"AI enhance failed: {type(e).__name__}")
                    degraded.append("AI animations and report")
            else:
                await emit("animation", "skipped", 100, "Needs a transcript and LLM_BACKEND")
            ops += cuts
            if words:
                ops.append(Op("captions", 0.0, dur, "Captions with the spoken word highlighted · most people watch muted",
                              0.9, "auto", "captions", {}, {"words": len(words)}))
            await emit("music", "skipped", 100, "Not built yet")

            # confidences and modes from past keep/undo decisions (#39)
            calib = await calibration.load(s, settings.calibration_since) if settings.calibration_enabled else {}
            ops = planner.tidy([calibration.adjust(op, calib) for op in ops], words)  # #82: no duplicate, no clash
            for i, op in enumerate(ops, 1):
                s.add(EditOp(project_id=project_id, op_id=f"op{i}", agent=op.agent, kind=op.kind,
                             start=round(op.start, 3), end=round(op.end, 3), params=op.params, why=op.why,
                             confidence=op.confidence, mode=op.mode, signals=op.signals))
            cost = cost_report(spend, scribe_s, settings)
            p.costs = [*(p.costs or []), cost]  # the ledger outlives a Retry, the report does not (#65)
            p.report = {**ai_report, "summary": summary, "notes": notes, "degraded": degraded,
                        "cost": {**cost, "total_usd": round(sum(c["usd"] for c in p.costs), 4), "runs": len(p.costs)},
                        "quality": quality.quality_report(meta, audio_m, picture),
                        "suggestions": quality.suggestions(audio_m, picture) + ai_report.get("suggestions", [])}
            await s.commit()
            costed = True
            s.expire(p, ["ops"])
            fresh = await repo.get_project(s, project_id)
            assert fresh is not None
            p = fresh

            # 6 · Draft 1
            await emit("draft", "working", 0, f"{len(ops)} edits · rendering Draft 1")
            shown = [0]

            async def draft_pct(pct: int) -> None:  # the progress screen follows the render, every 10 %
                if pct // 10 > shown[0] and pct < 100:
                    shown[0] = pct // 10
                    await emit("draft", "working", pct, f"Rendering Draft 1 · {pct}%")

            await render_project(s, p, settings, "draft", draft_pct)
            draft = (p.renders or {}).get("draft", {})
            if draft.get("state") == "failed":
                raise RuntimeError("Draft 1 render failed")  # details were logged by render_project
            p.status = "ready"
            await s.commit()
            await emit("draft", "done", 100, f"Draft 1 ready · {draft['duration']:.0f} s")
            (d / "audio16k.wav").unlink(missing_ok=True)  # transcript + pauses only; renders use audio48k/clean (#65)
        except Exception:  # details go to the log; the user gets a plain message without server paths
            log.exception("pipeline failed for %s", project_id)
            await s.rollback()
            p.status = "failed"
            if not costed and (any(spend.values()) or scribe_s):  # paid calls of a failed run count
                await s.refresh(p, ["costs"])
                p.costs = [*(p.costs or []), cost_report(spend, scribe_s, settings)]
            await s.commit()
            await emit("orchestrator", "failed", 100, user_msg)


def cost_report(spend: dict[str, list[dict]], scribe_s: float, settings: Settings) -> dict:
    """What this run cost: Claude tokens per step, Scribe audio seconds, USD estimate from config prices."""
    steps: dict[str, dict] = {k: v[-1] for k, v in spend.items() if v}  # one Claude call per step
    if scribe_s:
        steps["speech"] = {"model": settings.scribe_model, "audio_s": round(scribe_s, 1),
                           "usd": round(scribe_s / 3600 * settings.scribe_usd_per_hour, 4)}
    return {"steps": steps, "usd": round(sum(x["usd"] for x in steps.values()), 4)}


async def render_project(s: AsyncSession, p: Project, settings: Settings, which: str,
                         on_pct: Callable[[int], Awaitable[None]] | None = None) -> None:
    """Render the current ops (with the user's decisions) to draft.mp4, export.mp4 or export_916.mp4.
    State lives in p.renders, with pct (0-100) committed whenever it grows by a whole percent."""
    src, out, max_h, crf, aspect = RENDERS[which]
    d = project_dir(settings, p.id)
    lock = _locks.setdefault(p.id, asyncio.Lock())
    async with lock:
        prev = (p.renders or {}).get(which, {})
        version = int(prev.get("version", 0)) + 1
        p.renders = {**(p.renders or {}), which: {**prev, "state": "rendering", "pct": 0}}
        await s.commit()
        last = 0

        async def progress(x: float) -> None:
            nonlocal last
            if (pct := int(x * 100)) > last:
                last = pct
                p.renders = {**(p.renders or {}), which: {**(p.renders or {})[which], "pct": pct}}
                await s.commit()
                if on_pct:
                    await on_pct(pct)

        try:
            assert p.meta is not None and p.duration is not None
            fps = frame_rate(p.meta)
            ops, dropped = planner.fit_animations(p.ops, p.duration, float(Fraction(fps)))  # #57
            tl = timeline.build(ops, p.duration, OVERLAY_KINDS, float(Fraction(fps)))
            audio = d / ("clean.wav" if tl.voice and (d / "clean.wav").is_file() else "audio48k.wav")
            measured: dict = next((o.signals.get("audio", {}) for o in p.ops if o.kind == "voice"), {})
            if measured.get("lufs", 0) < -60:  # muted mic: treat as no sound
                audio = d / "missing"
            dur = await render.render(tl, load_words(d), d / src, audio if audio.is_file() else None, d / out,
                                      p.meta["width"], p.meta["height"], fps, settings.fonts_dir, max_h, crf,
                                      load_faces(d), aspect, progress)
            state = {"state": "ready", "version": version, "duration": round(dur, 2), "file": out,
                     "animations_dropped": dropped}  # [{op_id, kind, why}]: the UI says how many and why
            if which == "draft":
                report = dict(p.report or {})
                report["length"] = {"raw": round(p.duration, 2), "draft": round(dur, 2), "saved": round(p.duration - dur, 2),
                                    **quality.recommended_length(dur, p.duration, (report.get("format") or {}).get("main", ""),
                                                                 report.get("chapters", []))}
                p.report = report
        except Exception:  # keep the previous file and tell the user; details in the log
            log.exception("render %s failed for %s", which, p.id)
            state = {**prev, "state": "failed", "error": RENDER_FAILED}
        p.renders = {**(p.renders or {}), which: state}
        await s.commit()


async def rerender(project_id: str, sm: async_sessionmaker[AsyncSession], settings: Settings, which: str) -> None:
    async with job_slots(settings), sm() as s:  # renders[which].state stays "queued" while it waits
        p = await repo.get_project(s, project_id)
        if p is not None:
            await render_project(s, p, settings, which)
