"""Timeline -> mp4. Each kept piece is encoded on its own (exact cuts, speed, zoom, 15 ms audio fades), then the
pieces are joined, captions + animations burned in and loudness normalized in one final pass."""
import asyncio
import os
import shutil
from pathlib import Path

from app.services import overlays
from app.services.media import _run
from app.services.timeline import Seg, Timeline

FADE = 0.015


def _even(x: float) -> int:
    return max(2, int(x) // 2 * 2)


def out_size(width: int, height: int, max_h: int) -> tuple[int, int]:
    if height <= max_h:
        return _even(width), _even(height)
    return _even(width * max_h / height), _even(max_h)


async def _piece(seg: Seg, video: Path, audio: Path | None, dst: Path, w: int, h: int, fps: str,
                 fade_in: bool, fade_out: bool) -> None:
    d = seg.end - seg.start
    z = seg.zoom
    vf = (f"crop=iw/{z}:ih/{z}," if z > 1.001 else "") + f"scale={w}:{h},setsar=1,setpts=(PTS-STARTPTS)/{seg.rate},fps={fps}"
    af = ["asetpts=PTS-STARTPTS"] + ([f"atempo={seg.rate}"] if seg.rate != 1.0 else [])
    out_d = d / seg.rate
    if fade_in:
        af.append(f"afade=t=in:d={FADE}")
    if fade_out:
        af.append(f"afade=t=out:st={max(0.0, out_d - FADE):.3f}:d={FADE}")
    a_in = ["-ss", f"{seg.start:.3f}", "-t", f"{d:.3f}", "-i", str(audio)] if audio else \
        ["-f", "lavfi", "-t", f"{d:.3f}", "-i", "anullsrc=r=48000:cl=mono"]
    await _run("ffmpeg", "-y", "-v", "error", "-ss", f"{seg.start:.3f}", "-t", f"{d:.3f}", "-i", str(video), *a_in,
               "-filter_complex", f"[0:v]{vf}[v];[1:a]{','.join(af)},aresample=48000[a]",
               "-map", "[v]", "-map", "[a]", "-t", f"{out_d:.3f}",
               "-c:v", "libx264", "-preset", "ultrafast", "-crf", "16", "-pix_fmt", "yuv420p",
               "-c:a", "pcm_s16le", "-ac", "1", str(dst))


async def render(tl: Timeline, words: list[dict], video: Path, audio: Path | None, dst: Path,
                 width: int, height: int, fps: str, fonts_dir: Path, max_h: int = 720, crf: int = 23) -> float:
    """Render the timeline to dst (mp4) + a sibling .srt. Returns the output duration."""
    if not tl.segs:
        raise ValueError("every part of the video is cut")
    w, h = out_size(width, height, max_h)
    work = dst.parent / f".{dst.stem}-work"
    shutil.rmtree(work, ignore_errors=True)
    work.mkdir(parents=True)
    try:
        sem = asyncio.Semaphore(max(1, (os.cpu_count() or 2) // 2))
        segs = tl.segs

        async def one(i: int) -> Path:
            p = work / f"{i:05d}.mkv"
            joined_prev = i > 0 and abs(segs[i - 1].end - segs[i].start) < 1e-6  # no cut between: no fade
            joined_next = i + 1 < len(segs) and abs(segs[i].end - segs[i + 1].start) < 1e-6
            async with sem:
                await _piece(segs[i], video, audio, p, w, h, fps, not joined_prev, not joined_next)
            return p

        # ponytail: re-encodes every piece on each render; cache pieces by hash(range, rate, zoom) for fast chat edits
        pieces = await asyncio.gather(*(one(i) for i in range(len(segs))))
        (work / "list.txt").write_text("".join(f"file '{p.name}'\n" for p in pieces))
        (work / "subs.ass").write_text(overlays.build_ass(tl, words, w, h), encoding="utf-8")
        dst.with_suffix(".srt").write_text(overlays.build_srt(tl, words), encoding="utf-8")
        tmp = dst.with_name(f".{dst.name}")
        await _run("ffmpeg", "-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", str(work / "list.txt"),
                   "-vf", f"ass={work / 'subs.ass'}:fontsdir={fonts_dir}",
                   # loudnorm on digital silence yields NaN: only normalize real sound
                   "-af", "loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000" if audio else "aresample=48000",
                   "-c:v", "libx264", "-preset", "veryfast", "-crf", str(crf), "-pix_fmt", "yuv420p",
                   "-c:a", "aac", "-b:a", "160k", "-ac", "2", "-movflags", "+faststart", "-f", "mp4", str(tmp))
        tmp.replace(dst)  # the old draft stays playable until the new one is complete
        return tl.duration
    finally:
        shutil.rmtree(work, ignore_errors=True)
