import asyncio
import json
import re
import uuid
from collections.abc import AsyncIterator
from fractions import Fraction
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, BackgroundTasks, Depends, File, Header, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app import repo
from app.config import Settings
from app.db import DecisionLog, Project, get_session
from app.schemas import OpRead, OpUpdate, ProjectRead
from app.services import overlays, pipeline, timeline


def valid_project_id(request: Request) -> None:
    """Every route: a project id is uuid4().hex, anything else (e.g. %2e%2e) is not found."""
    pid = request.path_params.get("project_id")
    if pid is not None and not pipeline.PROJECT_ID.fullmatch(pid):
        raise HTTPException(404, "Project not found")


router = APIRouter(prefix="/api/projects", tags=["projects"], dependencies=[Depends(valid_project_id)])

VIDEO_EXT = {".mp4", ".mov", ".webm", ".mkv", ".m4v"}
MEDIA_FILES = {"proxy.mp4": "video/mp4", "draft.mp4": "video/mp4", "export.mp4": "video/mp4",
               "export_916.mp4": "video/mp4", "draft.srt": "application/x-subrip",
               "export.srt": "application/x-subrip", "export_916.srt": "application/x-subrip"}

Session = Annotated[AsyncSession, Depends(get_session)]


def get_settings(request: Request) -> Settings:
    return request.app.state.settings


Cfg = Annotated[Settings, Depends(get_settings)]


@router.post("", response_model=ProjectRead, status_code=201)
async def upload(request: Request, bg: BackgroundTasks, s: Session, cfg: Cfg, file: Annotated[UploadFile, File()]) -> Project:
    name = Path(file.filename or "video").name
    if Path(name).suffix.lower() not in VIDEO_EXT and not (file.content_type or "").startswith("video/"):
        raise HTTPException(415, "Upload an MP4, MOV or WEBM video")

    project_id = uuid.uuid4().hex
    d = pipeline.project_dir(cfg, project_id)
    d.mkdir(parents=True)
    size = 0
    # ponytail: plain multipart; switch to tus resumable uploads for big files on bad networks
    with (d / "source").open("wb") as out:
        while chunk := await file.read(1024 * 1024):
            size += len(chunk)
            if size > cfg.max_upload_bytes:
                out.close()
                (d / "source").unlink()
                d.rmdir()
                raise HTTPException(413, "File is larger than 2 GB")
            out.write(chunk)

    p = Project(id=project_id, filename=name, status="uploaded")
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
async def decide(project_id: str, op_id: str, body: OpUpdate, s: Session):
    op = await repo.get_op(s, project_id, op_id)
    if op is None:
        raise HTTPException(404, "Edit not found")
    op.decision = body.decision
    # every decision is logged with the signals behind the op: training data for later tuning
    s.add(DecisionLog(project_id=project_id, op_id=op_id, kind=op.kind, mode=op.mode, confidence=op.confidence,
                      decision=body.decision, signals=op.signals))
    await s.commit()
    return op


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
    lines = overlays.caption_lines(tl, pipeline.load_words(pipeline.project_dir(cfg, project_id)))
    return {"duration": round(tl.duration, 3), "segs": segs,
            "lines": [{"text": " ".join(w for w, _, _ in ln), "start": ln[0][1], "end": ln[-1][2]} for ln in lines]}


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
    stem = re.sub(r"[^\w-]+", "-", dl).strip("-_")[:100]
    return FileResponse(path, media_type=MEDIA_FILES[name], filename=f"{stem}{path.suffix}" if stem else name)


@router.get("/{project_id}/events")
async def events(
    project_id: str, request: Request, last_event_id: Annotated[str | None, Header()] = None
) -> StreamingResponse:
    sm = request.app.state.sessionmaker
    async with sm() as s:
        if await repo.get_project(s, project_id) is None:
            raise HTTPException(404, "Project not found")

    async def stream() -> AsyncIterator[str]:
        last = int(last_event_id or 0)
        # ponytail: polls Postgres every 0.4 s; use LISTEN/NOTIFY if many viewers
        while not await request.is_disconnected():
            async with sm() as s:
                evs = await repo.events_after(s, project_id, last)
                p = await repo.get_project(s, project_id)
            for e in evs:
                last = e.id
                data = {"step": e.step, "status": e.status, "pct": e.pct, "message": e.message}
                yield f"id: {e.id}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"
            if not evs and p is not None and p.status in ("ready", "failed"):
                yield f"event: end\ndata: {json.dumps({'status': p.status})}\n\n"
                return
            await asyncio.sleep(0.4)

    return StreamingResponse(stream(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"})
