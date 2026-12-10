"""Timeline -> mp4. Each kept piece is encoded on its own (exact cuts, speed, zoom, 15 ms audio fades), then the
pieces are joined, captions + animations burned in and loudness normalized in one final pass."""
import asyncio
import math
import os
import shutil
import statistics
from collections.abc import Awaitable, Callable
from fractions import Fraction
from pathlib import Path

from app.services import overlays
from app.services.media import SAFE_INPUT, TIMEOUT_S, MediaError, _run
from app.services.timeline import Seg, Timeline

FADE = 0.015
# ponytail: share of the work in the pieces vs the final pass (captions, loudnorm, x264 veryfast); measure on long videos
PIECES_SHARE = 0.6
Progress = Callable[[float], Awaitable[None]]


async def _run_progress(args: list[str], total_s: float, on: Progress) -> None:
    """ffmpeg with -progress on stdout: on(0-1) as the written output time grows."""
    proc = await asyncio.create_subprocess_exec(args[0], "-progress", "pipe:1", "-nostats", *args[1:],
                                                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
    assert proc.stdout is not None and proc.stderr is not None
    err = asyncio.create_task(proc.stderr.read())  # read both pipes: a full stderr pipe would block ffmpeg

    async def watch() -> int:
        assert proc.stdout is not None
        async for line in proc.stdout:
            key, _, val = line.decode(errors="replace").strip().partition("=")
            if key == "out_time_us" and val.lstrip("-").isdigit():
                await on(min(1.0, max(0.0, int(val) / 1e6 / max(total_s, 1e-3))))
        return await proc.wait()

    try:
        code = await asyncio.wait_for(watch(), TIMEOUT_S)
    except BaseException as e:  # timeout or cancelled: never leave ffmpeg running (#41)
        proc.kill()
        await proc.wait()
        err.cancel()
        if isinstance(e, TimeoutError):
            raise MediaError(f"ffmpeg timed out after {TIMEOUT_S:.0f} s") from None
        raise
    if code != 0:
        raise MediaError(f"ffmpeg failed: {(await err).decode(errors='replace')[-400:]}")


def _even(x: float) -> int:
    return max(2, int(x) // 2 * 2)


def out_size(width: float, height: float, max_h: int) -> tuple[int, int]:
    if height <= max_h:
        return _even(width), _even(height)
    return _even(width * max_h / height), _even(max_h)


def face_at(faces: list, a: float, b: float) -> tuple[float, float]:
    """Median face centre over source seconds a..b (0-1 of the frame); the frame centre when no face was seen."""
    seen = [f for f in faces[int(a): max(int(a) + 1, math.ceil(b))] if f]
    if not seen:
        return 0.5, 0.5
    return statistics.median(f[0] for f in seen), statistics.median(f[1] for f in seen)


def crop_box(src_aspect: float, out_aspect: float, zoom: float, cx: float, cy: float) -> tuple[float, float, float, float]:
    """Largest out_aspect window, shrunk by zoom, centred on (cx, cy) but kept inside the frame. All 0-1: w, h, x, y."""
    fw, fh = (out_aspect / src_aspect, 1.0) if src_aspect > out_aspect else (1.0, src_aspect / out_aspect)
    fw, fh = fw / zoom, fh / zoom
    return fw, fh, min(max(cx - fw / 2, 0.0), 1 - fw), min(max(cy - fh / 2, 0.0), 1 - fh)


async def _piece(seg: Seg, box: tuple[float, float, float, float], video: Path, audio: Path | None, dst: Path,
                 w: int, h: int, fps: str, fade_in: bool, fade_out: bool) -> None:
    d = seg.end - seg.start
    fw, fh, x, y = box
    # whole frames and the same length of audio, exactly what timeline.Seg.out_len counts: no drift per cut
    frames = max(1, round(d / seg.rate * float(Fraction(fps))))
    out_d = frames / float(Fraction(fps))
    samples = round(out_d * 48000)
    crop = f"crop=iw*{fw:.4f}:ih*{fh:.4f}:iw*{x:.4f}:ih*{y:.4f}," if fw < 0.999 or fh < 0.999 else ""
    src_in = [*SAFE_INPUT, "-ss", f"{seg.start:.3f}", "-t", f"{d:.3f}", "-i", str(video)]
    if seg.stab:  # two passes on this piece only: measure the camera's motion, then smooth it out (#84)
        trf = dst.with_suffix(".trf")
        # ponytail: detect at full resolution (the transforms are in its pixels); slow on long 4K stretches
        await _run("ffmpeg", "-y", "-v", "error", *src_in, "-vf", f"vidstabdetect=shakiness=8:result={trf}", "-f", "null", "-")
        # optzoom=1: the smallest still zoom that hides the moved borders
        crop = f"vidstabtransform=input={trf}:smoothing=10:optzoom=1," + crop
    vf = crop + f"scale={w}:{h},setsar=1,setpts=(PTS-STARTPTS)/{seg.rate},fps={fps},tpad=stop_mode=clone:stop=2,trim=end_frame={frames}"
    af = ["asetpts=PTS-STARTPTS"] + ([f"atempo={seg.rate}"] if seg.rate != 1.0 else [])
    if fade_in:
        af.append(f"afade=t=in:d={FADE}")
    if fade_out:
        af.append(f"afade=t=out:st={max(0.0, out_d - FADE):.3f}:d={FADE}")
    af += ["aresample=48000", f"apad=whole_len={samples}", f"atrim=end_sample={samples}"]
    a_in = ["-ss", f"{seg.start:.3f}", "-t", f"{d:.3f}", "-i", str(audio)] if audio else \
        ["-f", "lavfi", "-t", f"{d:.3f}", "-i", "anullsrc=r=48000:cl=mono"]
    # the source was probed at upload; the whitelist again here in case a file changed since (defense in depth, #66)
    await _run("ffmpeg", "-y", "-v", "error", *src_in, *a_in,
               "-filter_complex", f"[0:v]{vf}[v];[1:a]{','.join(af)}[a]",
               "-map", "[v]", "-map", "[a]",
               "-c:v", "libx264", "-preset", "ultrafast", "-crf", "16", "-pix_fmt", "yuv420p",
               "-c:a", "pcm_s16le", "-ac", "1", str(dst))


async def render(tl: Timeline, words: list[dict], video: Path, audio: Path | None, dst: Path,
                 width: int, height: int, fps: str, fonts_dir: Path, max_h: int = 720, crf: int = 23,
                 faces: list | None = None, aspect: float | None = None, progress: Progress | None = None) -> float:
    """Render the timeline to dst (mp4) + sibling .srt and .ass (the burned-in subtitles). Returns the output duration.

    aspect (e.g. 9/16) crops every piece around the speaker's face; zoomed pieces also centre on the face.
    progress(0-1) is awaited one call at a time: pieces done by output length, then the final pass by ffmpeg's out_time."""
    async def step(x: float) -> None:
        if progress:
            await progress(x)

    if not tl.segs:
        raise ValueError("every part of the video is cut")
    src_aspect = width / height
    aspect = aspect or src_aspect
    fw, fh, _, _ = crop_box(src_aspect, aspect, 1.0, 0.5, 0.5)
    w, h = out_size(width * fw, height * fh, max_h)
    work = dst.parent / f".{dst.stem}-work"
    shutil.rmtree(work, ignore_errors=True)
    work.mkdir(parents=True)
    try:
        sem = asyncio.Semaphore(max(1, (os.cpu_count() or 2) // 2))
        segs = tl.segs
        pieces = [work / f"{i:05d}.mkv" for i in range(len(segs))]

        async def one(i: int) -> float:
            p = pieces[i]
            joined_prev = i > 0 and abs(segs[i - 1].end - segs[i].start) < 1e-6  # no cut between: no fade
            joined_next = i + 1 < len(segs) and abs(segs[i].end - segs[i + 1].start) < 1e-6
            async with sem:
                # ponytail: one still crop per piece; smooth panning when the speaker walks within a piece
                box = crop_box(src_aspect, aspect, segs[i].zoom, *face_at(faces or [], segs[i].start, segs[i].end))
                await _piece(segs[i], box, video, audio, p, w, h, fps, not joined_prev, not joined_next)
            return segs[i].out_len

        # ponytail: re-encodes every piece on each render; cache pieces by hash(range, rate, zoom) for fast chat edits
        await step(0.0)
        tasks = [asyncio.create_task(one(i)) for i in range(len(segs))]
        done, total = 0.0, tl.duration or 1.0
        try:
            for t in asyncio.as_completed(tasks):
                done += await t
                await step(PIECES_SHARE * done / total)
        finally:  # one piece failed: stop the others before the work folder goes
            for t in tasks:
                t.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
        (work / "list.txt").write_text("".join(f"file '{p.name}'\n" for p in pieces))
        (work / "subs.ass").write_text(overlays.build_ass(tl, words, w, h), encoding="utf-8")
        dst.with_suffix(".srt").write_text(overlays.build_srt(tl, words), encoding="utf-8")
        tmp = dst.with_name(f".{dst.name}")
        await _run_progress(["ffmpeg", "-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", str(work / "list.txt"),
                             "-vf", f"ass={work / 'subs.ass'}:fontsdir={fonts_dir}",
                             # loudnorm on digital silence yields NaN: only normalize real sound
                             "-af", "loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000" if audio else "aresample=48000",
                             "-c:v", "libx264", "-preset", "veryfast", "-crf", str(crf), "-pix_fmt", "yuv420p",
                             "-c:a", "aac", "-b:a", "160k", "-ac", "2", "-movflags", "+faststart", "-f", "mp4", str(tmp)],
                             tl.duration, lambda x: step(PIECES_SHARE + (1 - PIECES_SHARE) * x))
        tmp.replace(dst)  # the old draft stays playable until the new one is complete
        shutil.copyfile(work / "subs.ass", dst.with_suffix(".ass"))  # what was burned in, e.g. draft.ass (#79)
        return tl.duration
    finally:
        shutil.rmtree(work, ignore_errors=True)
