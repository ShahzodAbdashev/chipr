import asyncio
import json
import re
import shutil
import time
import unicodedata
import uuid
from collections.abc import AsyncIterator
from fractions import Fraction
from pathlib import Path
from typing import Annotated, Any
from urllib.parse import quote

from fastapi import APIRouter, BackgroundTasks, Depends, Header, HTTPException, Request, Response
from fastapi.responses import FileResponse, StreamingResponse
from python_multipart.exceptions import MultipartParseError
from python_multipart.multipart import MultipartParser, parse_options_header
from sqlalchemy import func, update
from sqlalchemy.ext.asyncio import AsyncSession

from app import repo
from app.config import Settings
from app.db import DecisionLog, EditOp, Project, get_session
from app.schemas import OpRead, OpUpdate, ProjectRead, WordReject, WordsUpdate
from app.services import media, overlays, pipeline, planner, timeline


def valid_project_id(request: Request) -> None:
    """Every route: a project id is uuid4().hex, anything else (e.g. %2e%2e) is not found."""
    pid = request.path_params.get("project_id")
    if pid is not None and not pipeline.PROJECT_ID.fullmatch(pid):
        raise HTTPException(404, "Project not found")


router = APIRouter(prefix="/api/projects", tags=["projects"], dependencies=[Depends(valid_project_id)])

VIDEO_EXT = {".mp4", ".mov", ".webm", ".mkv", ".m4v"}
MEDIA_FILES = {"proxy.mp4": "video/mp4", "draft.mp4": "video/mp4", "export.mp4": "video/mp4",
               "export_916.mp4": "video/mp4", "draft.srt": "application/x-subrip",
               "export.srt": "application/x-subrip", "export_916.srt": "application/x-subrip",
               "draft.ass": "text/plain; charset=utf-8"}  # the burned-in captions + animations, as proof (#79)

Session = Annotated[AsyncSession, Depends(get_session)]


def get_settings(request: Request) -> Settings:
    return request.app.state.settings


Cfg = Annotated[Settings, Depends(get_settings)]


def _gb(n: int) -> str:
    return f"{n / 1024**3:g} GB"


NO_FILE = "Send the video as the form field 'file'"


TEXT_FIELDS = ("style", "goal", "caption")  # small form fields kept next to the file (#100, #102); any other part is dropped
TEXT_MAX = 2048  # bytes per text field: far above a 200-char goal, so too long is a 422 below, never memory


async def _receive(request: Request, dst: Path, limit: int, too_big: str) -> tuple[str, str, dict[str, bytes]]:
    """Stream the multipart body straight into dst, written once (no spooled temp copy, #66). Only the first part
    named "file" with a file name is kept, plus the small TEXT_FIELDS; other parts are read and dropped.
    Returns the file's name, its content type and the text fields."""
    ctype, opts = parse_options_header(request.headers.get("content-type"))
    if ctype != b"multipart/form-data" or not opts.get(b"boundary"):
        raise HTTPException(422, NO_FILE)
    hdr = {"field": b"", "value": b""}
    headers: dict[bytes, bytes] = {}
    part: dict[str, str] = {}  # the "file" part, once its headers are read
    writing = False
    fields: dict[str, bytes] = {}
    text: str | None = None  # name of the text field being read

    with dst.open("wb") as out:
        def header_end() -> None:
            headers[hdr["field"].lower()] = hdr["value"]
            hdr["field"] = hdr["value"] = b""

        def headers_done() -> None:
            nonlocal writing, text
            _, disp = parse_options_header(headers.get(b"content-disposition"))
            writing = not part and disp.get(b"name") == b"file" and b"filename" in disp
            if writing:
                part["name"] = disp[b"filename"].decode(errors="replace")
                part["type"] = headers.get(b"content-type", b"").decode(errors="replace")
            name = disp.get(b"name", b"").decode(errors="replace")
            text = name if b"filename" not in disp and name in TEXT_FIELDS and name not in fields else None
            if text:
                fields[text] = b""

        def data(b: bytes, s: int, e: int) -> None:
            if writing:
                out.write(b[s:e])
            elif text:
                fields[text] = (fields[text] + b[s:e])[:TEXT_MAX + 1]

        def part_end() -> None:
            nonlocal writing, text
            writing, text = False, None
            headers.clear()

        parser = MultipartParser(opts[b"boundary"], {
            "on_header_field": lambda b, s, e: hdr.__setitem__("field", hdr["field"] + b[s:e]),
            "on_header_value": lambda b, s, e: hdr.__setitem__("value", hdr["value"] + b[s:e]),
            "on_header_end": header_end, "on_headers_finished": headers_done, "on_part_data": data,
            "on_part_end": part_end})
        size = 0
        # ponytail: plain multipart; switch to tus resumable uploads for big files on bad networks
        try:
            async for chunk in request.stream():
                size += len(chunk)
                if size > limit + 64 * 1024 or out.tell() > limit:  # also bodies without (or with a low) Content-Length
                    raise HTTPException(413, too_big)
                parser.write(chunk)
            parser.finalize()
        except MultipartParseError:
            raise HTTPException(422, NO_FILE) from None
        if out.tell() > limit:
            raise HTTPException(413, too_big)
    if not part:
        raise HTTPException(422, NO_FILE)
    return part["name"], part["type"], fields


def _brief(fields: dict[str, bytes]) -> dict | None:
    """The optional edit style (one of planner.STYLES), goal (plain text, at most 200 characters) and caption style,
    or 422."""
    try:
        style = fields.get("style", b"").decode().strip()
        goal = " ".join(fields.get("goal", b"").decode().split())
    except UnicodeDecodeError:
        raise HTTPException(422, "Style and goal must be plain text") from None
    if style and style not in planner.STYLES:
        raise HTTPException(422, f"Unknown style. Pick one of: {', '.join(planner.STYLES)}")
    if len(goal) > planner.GOAL_MAX:
        raise HTTPException(422, f"The goal is too long: at most {planner.GOAL_MAX} characters")
    brief: dict[str, Any] = {k: v for k, v in (("style", style), ("goal", goal)) if v}
    if raw := fields.get("caption"):  # last caption style (#102): JSON {highlight, size, position}
        try:
            cap = json.loads(raw)
        except ValueError:
            cap = None
        if not (isinstance(cap, dict) and set(cap) <= set(overlays.CAPTION_STYLE)
                and all(isinstance(v, str) for v in cap.values())):
            raise HTTPException(422, "Caption style must be a JSON object of highlight, size and position")
        brief["caption"] = overlays.caption_style(cap)  # unknown values fall back to the defaults
    return brief or None


async def _save_upload(request: Request, cfg: Settings, too_big: str) -> tuple[str, str, dict | None]:
    """Write the upload into a new project folder and check it is a video we can edit. Nothing is left on failure."""
    project_id = uuid.uuid4().hex
    d = pipeline.project_dir(cfg, project_id)
    d.mkdir(parents=True)
    try:
        name, ctype, fields = await _receive(request, d / "source", cfg.max_upload_bytes, too_big)
        brief = _brief(fields)
        name = Path(name or "video").name
        if Path(name).suffix.lower() not in VIDEO_EXT and not ctype.startswith("video/"):
            raise HTTPException(415, "Upload an MP4, MOV or WEBM video")
        try:  # a real video of an allowed container, before any job starts
            meta = await media.probe(d / "source")
        except (media.MediaError, ValueError, KeyError):
            raise HTTPException(415, pipeline.BAD_FILE) from None
        if meta["duration"] > cfg.max_duration_s:
            raise HTTPException(413, f"The video is {meta['duration'] / 60:.0f} min long. "
                                     f"Videos up to {cfg.max_duration_s / 60:.0f} min can be edited.")
    except BaseException:
        await asyncio.to_thread(shutil.rmtree, d, True)
        raise
    return project_id, name, brief


@router.post("", response_model=ProjectRead, status_code=201)
async def upload(request: Request, bg: BackgroundTasks, s: Session, cfg: Cfg) -> Project:
    """Multipart field "file", optional "style", "goal" (#100) and "caption" (#102). The body is parsed here, after the size check,
    not by FastAPI before it."""
    too_big = f"The file is larger than {_gb(cfg.max_upload_bytes)}"
    length = request.headers.get("content-length", "")
    if length.isdigit() and int(length) > cfg.max_upload_bytes + 64 * 1024:  # + multipart headers
        raise HTTPException(413, too_big)  # refused before a byte of the body is read
    project_id, name, brief = await _save_upload(request, cfg, too_big)

    p = Project(id=project_id, filename=name, status="uploaded", brief=brief)
    s.add(p)
    await s.commit()
    bg.add_task(pipeline.run, project_id, request.app.state.sessionmaker, cfg)
    return await repo.get_project(s, project_id)  # type: ignore[return-value]


@router.get("/{project_id}", response_model=ProjectRead)
async def get_project(project_id: str, s: Session) -> Project:
    p = await repo.get_project(s, project_id)
    if p is None:
        raise HTTPException(404, "Project not found")
    return p


@router.delete("/{project_id}", status_code=204)
async def delete_project(project_id: str, s: Session, cfg: Cfg) -> Response:
    """Delete my video: the upload, every render and every row of this project."""
    p = await repo.get_project(s, project_id)
    if p is None:
        raise HTTPException(404, "Project not found")
    if pipeline.is_busy(p):
        raise HTTPException(409, "The video is still being edited. Delete it when this step is done.")
    await pipeline.delete_project(s, cfg, p)
    return Response(status_code=204)


@router.post("/{project_id}/retry", response_model=ProjectRead, status_code=202)
async def retry(project_id: str, request: Request, bg: BackgroundTasks, s: Session, cfg: Cfg) -> Project:
    """Run the whole pipeline again on the same upload, after a failure or a server restart."""
    p = await repo.get_project(s, project_id)
    if p is None:
        raise HTTPException(404, "Project not found")
    if p.status != "failed":
        raise HTTPException(409, "Only a failed video can be retried")
    p.status = "uploaded"  # set before the response, so the events stream does not end on the old "failed"
    await repo.add_event(s, project_id, "orchestrator", "working", 0, "Retrying")
    bg.add_task(pipeline.run, project_id, request.app.state.sessionmaker, cfg)
    return p


@router.patch("/{project_id}/ops/{op_id}", response_model=OpRead)
async def decide(project_id: str, op_id: str, body: OpUpdate, s: Session, cfg: Cfg):
    """Keep/undo an edit, or change it (start/end in source seconds, template params): a changed edit is kept."""
    if not body.model_fields_set:
        raise HTTPException(422, "Nothing to change")
    op = await repo.get_op(s, project_id, op_id)
    if op is None:
        raise HTTPException(404, "Edit not found")
    if body.start is None and body.end is None and body.params is None:
        op.decision = body.decision
        # every decision is logged with the signals behind the op: training data for later tuning
        s.add(DecisionLog(project_id=project_id, op_id=op_id, kind=op.kind, mode=op.mode, confidence=op.confidence,
                          decision=body.decision, signals=op.signals))
        await s.execute(update(Project).where(Project.id == project_id).values(last_activity_at=func.now()))  # retention
        await s.commit()
        return op
    p = await s.get(Project, project_id)
    if p is None or p.duration is None:
        raise HTTPException(409, "The video is still being analyzed")
    before = {"start": op.start, "end": op.end, "params": op.params}
    start, end = _new_range(op, body, p.duration, pipeline.transcript_words(pipeline.project_dir(cfg, project_id)))
    params = op.params if body.params is None else _new_params(op.kind, op.params, body.params)
    op.start, op.end, op.params, op.decision = start, end, params, "keep"
    orig = op.signals.get("original", before)
    if abs(start - orig["start"]) <= 0.01 and abs(end - orig["end"]) <= 0.01 and params == orig["params"]:
        op.signals = {k: v for k, v in op.signals.items() if k not in ("original", "edited")}  # back to the AI's (#79)
    else:
        op.signals = {**op.signals, "original": orig, "edited": True}  # JSON column: reassign
    s.add(DecisionLog(project_id=project_id, op_id=op_id, kind=op.kind, mode=op.mode, confidence=op.confidence,
                      decision="change", signals={**op.signals, "before": before,
                                                  "after": {"start": start, "end": end, "params": params}}))
    await s.execute(update(Project).where(Project.id == project_id).values(last_activity_at=func.now()))  # retention
    await s.commit()
    return op


def _snap(t: float, words: list[dict]) -> float:
    """A time inside a word moves to that word's nearest edge."""
    for w in words:
        if w["start"] < t < w["end"]:
            return w["start"] if t - w["start"] <= w["end"] - t else w["end"]
    return t


def _new_range(op: EditOp, body: OpUpdate, duration: float, words: list[dict]) -> tuple[float, float]:
    start = op.start if body.start is None else body.start
    end = min(op.end, duration) if body.end is None else body.end  # stored ends are rounded to 1 ms, maybe past it
    if not 0 <= start < end <= duration:
        raise HTTPException(422, f"The start must be before the end, both between 0 and {duration:.2f} s")
    if op.kind == "cut" or op.signals.get("rule") in ("pause", "filler", "filler_word", "event", "motion"):
        a, b = _snap(start, words), _snap(end, words)
        if a >= b:  # both inside one word: cut the whole word
            a, b = next((w["start"], w["end"]) for w in words if w["start"] < start < w["end"])
        start, end = a, b
    if op.kind in overlays.TEMPLATES:  # clamped, not refused: an animation's length stays in its template's limits
        t = overlays.TEMPLATES[op.kind]
        n = min(t.max_s, max(t.min_s, end - start), duration)
        start = min(start, duration - n)
        end = start + n
    return round(start, 3), round(end, 3)


def _new_params(kind: str, old: dict, new: dict) -> dict:
    """Merged into the old params; every slot checked against the template, nothing shortened silently."""
    if kind == "captions":  # caption style (#81): the whole style is sent, {} = the default look
        for k, v in new.items():
            if v not in overlays.CAPTION_STYLE.get(k, ()):
                raise HTTPException(422, f"Caption style: '{k}' must be one of "
                                         f"{', '.join(overlays.CAPTION_STYLE.get(k, ())) or 'nothing'}")
        return dict(new)
    t = overlays.TEMPLATES.get(kind)
    if t is None:
        raise HTTPException(422, "This edit has no text to change")
    if unknown := set(new) - set(t.slots):
        raise HTTPException(422, f"Unknown field: {', '.join(sorted(unknown))}")
    merged = {**old, **new}
    out = overlays.clean_params(kind, merged)
    if out is None:
        raise HTTPException(422, "Fill in every field")
    for name, spec in t.slots.items():  # clean_params cuts too-long text: here that is an error
        v = merged[name]
        given = (v.strip() if spec[0] == "str" else float(v) if spec[0] == "num"
                 else [str(x).strip() for x in v if str(x).strip()])
        if out[name] != given:
            limit = (f"at most {spec[1]} characters" if spec[0] == "str" else f"between {spec[1]:g} and {spec[2]:g}"
                     if spec[0] == "num" else f"{spec[1]}-{spec[2]} items of at most {spec[3]} characters")
            raise HTTPException(422, f"'{name}' must be {limit}")
    return out


@router.patch("/{project_id}/words")
async def edit_words(project_id: str, body: WordsUpdate, s: Session, cfg: Cfg) -> dict:
    """Fix caption words: {"i": transcript index, "w": new text}, "" hides the word. Only captions change."""
    p = await s.get(Project, project_id)
    if p is None:
        raise HTTPException(404, "Project not found")
    if p.status != "ready":
        raise HTTPException(409, "The video is still being analyzed")
    d = pipeline.project_dir(cfg, project_id)
    words = pipeline.transcript_words(d)
    edits = pipeline.load_word_edits(d)
    sug = pipeline.load_word_suggestions(d)
    for e in body.edits:
        if not 0 <= e.i < len(words):
            raise HTTPException(422, f"There is no word number {e.i}")
        if e.w == words[e.i]["w"]:
            edits.pop(str(e.i), None)
        else:
            edits[str(e.i)] = {"w": e.w, "orig": words[e.i]["w"]}
        if (f := sug.pop(str(e.i), None)) is not None:  # an AI caption fix answered by this edit (#80)
            s.add(_word_fix_log(project_id, e.i, f, "accept" if e.w == f["w"] else "change", e.w))
    # ponytail: two saves at once = last write wins; a per-project lock if that ever matters
    pipeline.write_json(d / pipeline.WORD_EDITS, edits)
    pipeline.write_json(d / pipeline.WORD_SUGGESTIONS, sug)
    await s.execute(update(Project).where(Project.id == project_id).values(last_activity_at=func.now()))  # retention
    await s.commit()
    return {"changed": len(edits)}


def _word_fix_log(project_id: str, i: int, f: dict, decision: str, w: str = "") -> DecisionLog:
    """Accept / reject / change of an AI caption fix, for tuning the proofreading (#80)."""
    return DecisionLog(project_id=project_id, op_id=f"w{i}", kind="word_fix", mode="proposed",
                       confidence=float(f.get("confidence", 0.5)), decision=decision,
                       signals={"orig": f["orig"], "suggested": f["w"], "why": f.get("why", ""),
                                **({"user": w} if decision == "change" else {})})


@router.post("/{project_id}/word-suggestions/reject")
async def reject_word_fix(project_id: str, body: WordReject, s: Session, cfg: Cfg) -> dict:
    """The user said no to an AI caption fix: it goes, the word stays as it is."""
    if await s.get(Project, project_id) is None:
        raise HTTPException(404, "Project not found")
    d = pipeline.project_dir(cfg, project_id)
    sug = pipeline.load_word_suggestions(d)
    if (f := sug.pop(str(body.i), None)) is None:
        raise HTTPException(404, "No AI suggestion for this word")
    pipeline.write_json(d / pipeline.WORD_SUGGESTIONS, sug)
    s.add(_word_fix_log(project_id, body.i, f, "reject"))
    await s.execute(update(Project).where(Project.id == project_id).values(last_activity_at=func.now()))  # retention
    await s.commit()
    return {"left": len(sug)}


@router.get("/{project_id}/timeline")
async def get_timeline(project_id: str, s: Session, cfg: Cfg) -> dict:
    """The edited video in output time, from the current decisions: kept segments and caption lines."""
    p = await repo.get_project(s, project_id)
    if p is None:
        raise HTTPException(404, "Project not found")
    if p.duration is None:
        raise HTTPException(409, "The video is still being analyzed")
    tl = timeline.build(p.ops, p.duration, pipeline.OVERLAY_KINDS, float(Fraction(pipeline.frame_rate(p.meta))))  # same frames as the render
    segs, t = [], 0.0
    for g in tl.segs:
        segs.append({"start": g.start, "end": g.end, "rate": g.rate, "zoom": g.zoom, "out_start": round(t, 3)})
        t += g.out_len
    d = pipeline.project_dir(cfg, project_id)
    sug = pipeline.load_word_suggestions(d)

    def word(x: tuple) -> dict:
        f = sug.get(str(x[3]))
        return {"i": x[3], "w": x[0], **({"suggest": {"w": f["w"], "why": f["why"]}} if f else {})}

    out: list[dict[str, Any]] = [{"text": " ".join(x[0] for x in ln), "start": ln[0][1], "end": ln[-1][2], "words": [word(x) for x in ln]}
           for ln in overlays.caption_lines(tl, pipeline.load_words(d))]
    # hidden words (""), with their original text, in the line they were said in: the user can bring them back (#79)
    words = pipeline.transcript_words(d)
    hidden = [{**words[int(i)], "i": int(i)} for i, e in pipeline.load_word_edits(d).items()
              if not e["w"] and int(i) < len(words)]
    for ln_h in overlays.caption_lines(tl, hidden):
        for w, a, _, i in ln_h:
            ln = next((x for x in reversed(out) if x["start"] <= a), out[0] if out else None)
            if ln is None:
                out.append(ln := {"text": "", "start": a, "end": a, "words": []})
            ln["words"] = sorted([*ln["words"], {"i": i, "w": w, "hidden": True}], key=lambda v: v["i"])
    return {"duration": round(tl.duration, 3), "segs": segs, "lines": out}


@router.post("/{project_id}/render/{which}", response_model=ProjectRead, status_code=202)
async def render(project_id: str, which: str, request: Request, bg: BackgroundTasks, s: Session, cfg: Cfg) -> Project:
    """Re-render the draft with the current keep/undo decisions, or render the full-quality export."""
    if which not in pipeline.RENDERS:
        raise HTTPException(404, "Unknown render")
    p = await repo.get_project(s, project_id)
    if p is None:
        raise HTTPException(404, "Project not found")
    if p.status != "ready":
        raise HTTPException(409, "The video is still being analyzed")
    p.renders = {**(p.renders or {}), which: {**(p.renders or {}).get(which, {}), "state": "queued"}}
    await s.commit()
    bg.add_task(pipeline.rerender, project_id, request.app.state.sessionmaker, cfg, which)
    return p


@router.get("/{project_id}/media/{name}")
async def media_file(project_id: str, name: str, cfg: Cfg, dl: str = "") -> FileResponse:
    path = pipeline.project_dir(cfg, project_id) / name
    if name not in MEDIA_FILES or not path.is_file():
        raise HTTPException(404, "Not found")
    # previews play inline; the export and caption files download, named dl (letters/digits of any script) if given
    if name in ("proxy.mp4", "draft.mp4"):
        return FileResponse(path, media_type=MEDIA_FILES[name])
    stem = re.sub(r"[^\w-]+", "-", dl).strip("-_")[:100] or path.stem
    # plain filename= for clients without RFC 5987: accents dropped (Café -> Cafe), other scripts -> export.mp4
    plain = "".join(c for c in unicodedata.normalize("NFKD", stem) if not unicodedata.combining(c))
    plain = plain if plain.isascii() else path.stem
    disp = f'attachment; filename="{plain}{path.suffix}"'
    if plain != stem:
        disp += f"; filename*=utf-8''{quote(stem + path.suffix)}"
    return FileResponse(path, media_type=MEDIA_FILES[name], headers={"Content-Disposition": disp})


@router.get("/{project_id}/events")
async def events(
    project_id: str, request: Request, last_event_id: Annotated[str | None, Header()] = None
) -> StreamingResponse:
    sm = request.app.state.sessionmaker
    async with sm() as s:
        if await repo.get_project(s, project_id) is None:
            raise HTTPException(404, "Project not found")

    cfg: Settings = request.app.state.settings

    async def stream() -> AsyncIterator[str]:
        last = int(last_event_id) if last_event_id and last_event_id.isdigit() else 0
        until = time.monotonic() + cfg.sse_max_s  # then close; EventSource reconnects with Last-Event-ID
        # ponytail: polls Postgres every 0.4 s; use LISTEN/NOTIFY if many viewers
        while not await request.is_disconnected() and time.monotonic() < until:
            async with sm() as s:
                evs = await repo.events_after(s, project_id, last)
                p = await s.get(Project, project_id)  # status only, without loading every op
            if p is None:  # deleted meanwhile
                return
            for e in evs:
                last = e.id
                data = {"step": e.step, "status": e.status, "pct": e.pct, "message": e.message}
                yield f"id: {e.id}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"
            if not evs and p.status in ("ready", "failed"):
                yield f"event: end\ndata: {json.dumps({'status': p.status})}\n\n"
                return
            await asyncio.sleep(0.4)

    return StreamingResponse(stream(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"})
