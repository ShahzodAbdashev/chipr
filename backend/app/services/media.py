"""ffmpeg / ffprobe helpers. Arguments are passed as lists, never through a shell."""
import asyncio
import itertools
import json
import math
import re
import statistics
import subprocess
import tempfile
import threading
from pathlib import Path

# MediaPipe BlazeFace full range (Apache-2.0): short range misses a speaker sitting 2 m+ from the camera
FACE_MODEL = Path(__file__).resolve().parents[1] / "assets" / "blaze_face_full_range.tflite"


# Uploads are read only as local files of these containers: no network protocols, no HLS/concat playlists that
# point at other files or URLs.
SAFE_INPUT = ("-protocol_whitelist", "file", "-format_whitelist", "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm")
TIMEOUT_S = 3 * 3600  # one ffmpeg run; a 2 h video at full quality stays well under this
PROBE_TIMEOUT_S = 60


class MediaError(RuntimeError):
    pass


async def _run(*args: str, timeout: float = TIMEOUT_S) -> tuple[str, str]:
    proc = await asyncio.create_subprocess_exec(
        *args, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE
    )
    try:
        out, err = await asyncio.wait_for(proc.communicate(), timeout)
    except BaseException as e:  # timeout or the job was cancelled: never leave ffmpeg running
        proc.kill()
        await proc.wait()
        if isinstance(e, TimeoutError):
            raise MediaError(f"{args[0]} timed out after {timeout:.0f} s") from None
        raise
    if proc.returncode != 0:
        raise MediaError(f"{args[0]} failed: {err.decode(errors='replace')[-400:]}")
    return out.decode(errors="replace"), err.decode(errors="replace")


async def probe(src: Path) -> dict:
    out, _ = await _run("ffprobe", "-v", "error", *SAFE_INPUT, "-print_format", "json", "-show_format",
                        "-show_streams", str(src), timeout=PROBE_TIMEOUT_S)
    data = json.loads(out)
    video = next((s for s in data.get("streams", []) if s["codec_type"] == "video"), None)
    if video is None or "duration" not in data.get("format", {}):
        raise MediaError("no video stream")
    return {
        "duration": float(data["format"]["duration"]),
        "width": video["width"],
        "height": video["height"],
        "fps": video.get("avg_frame_rate", "0/1"),
        "has_audio": any(s["codec_type"] == "audio" for s in data["streams"]),
        "size_bytes": int(data["format"].get("size", 0)),
    }


async def make_proxy(src: Path, dst: Path) -> None:
    await _run("ffmpeg", "-y", "-v", "error", *SAFE_INPUT, "-i", str(src), "-vf", "scale=-2:'min(720,ih)'",
               "-c:v", "libx264", "-preset", "veryfast", "-crf", "26",
               "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", str(dst))


async def extract_audio(src: Path, dst: Path, rate: int = 16000) -> None:
    await _run("ffmpeg", "-y", "-v", "error", *SAFE_INPUT, "-i", str(src), "-vn", "-ac", "1", "-ar", str(rate), str(dst))


LEVEL_STEP = 0.05  # seconds per loudness window


def silence_threshold(levels: list[float]) -> float | None:
    """dB below which a window counts as silence, from this recording's own levels (#26): a fixed -35 dB found
    no pause in a noisy room and called a quiet mic's whole speech silent. Between the noise floor (10th percentile)
    and the speech level (95th): a third of the way up, at least 6 dB over the noise, at most 25 dB under speech.
    None when speech is under 10 dB over the noise: pauses can't be told apart by level."""
    if len(levels) < 2:
        return None
    q = statistics.quantiles(levels, n=20, method="inclusive")
    noise, speech = q[1], q[-1]
    if speech - noise < 10:
        return None
    return round(max(noise + max(6.0, (speech - noise) / 3), speech - 25), 1)


def silences_from_levels(levels: list[float], threshold: float | None, min_s: float, duration: float,
                         step: float = LEVEL_STEP) -> list[tuple[float, float]]:
    """Runs of windows under the threshold lasting min_s or more."""
    if threshold is None:
        return []
    out: list[tuple[float, float]] = []
    start = None
    for k, db in enumerate([*levels, 99.0]):
        if db < threshold:
            start = k if start is None else start
        elif start is not None:
            a, b = start * step, min(duration, k * step)
            if b - a >= min_s:
                out.append((round(a, 3), round(b, 3)))
            start = None
    return out


async def detect_silences(audio: Path, duration: float, min_s: float) -> list[tuple[float, float]]:
    """audio: the 16 kHz mono extract. RMS per 50 ms window, then a threshold from those levels."""
    # ponytail: a loudness gate with a per-video threshold; swap to Silero VAD if it cuts quiet speech
    out, _ = await _run("ffmpeg", "-v", "error", "-i", str(audio), "-af",
                        f"asetnsamples=n={round(16000 * LEVEL_STEP)}:p=0,astats=metadata=1:reset=1:measure_perchannel=none,"
                        "ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-", "-f", "null", "-")
    levels = [max(-99.0, kv["astats.Overall.RMS_level"]) for _, kv in _frames(out) if "astats.Overall.RMS_level" in kv]
    return silences_from_levels(levels, silence_threshold(levels), min_s, duration)


def _frames(text: str) -> list[tuple[float, dict[str, float]]]:
    """ffmpeg metadata=print output -> [(pts_time, {key: value})]."""
    out: list[tuple[float, dict[str, float]]] = []
    for line in text.splitlines():
        if line.startswith("frame:"):
            m = re.search(r"pts_time:([\d.]+)", line)
            out.append((float(m.group(1)) if m else 0.0, {}))
        elif "=" in line and out:
            k, _, v = line.partition("=")
            try:
                out[-1][1][k.strip().removeprefix("lavfi.")] = float(v)
            except ValueError:
                pass
    return out


def parse_motion(text: str) -> list[float]:
    """Max frame-change score per whole second (0 = still, 1 = totally different picture)."""
    per_sec: dict[int, float] = {}
    for t, kv in _frames(text):
        if "scene_score" in kv:
            sec = int(t)
            per_sec[sec] = max(per_sec.get(sec, 0.0), kv["scene_score"])
    return [per_sec.get(i, 0.0) for i in range(max(per_sec, default=-1) + 1)]


def parse_brightness(text: str) -> float | None:
    ys = [kv["signalstats.YAVG"] for _, kv in _frames(text) if "signalstats.YAVG" in kv]
    return sum(ys) / len(ys) if ys else None


def per_sec_mean(text: str, key: str) -> list[float | None]:
    """Mean of one metadata value per whole second (None for a second without frames)."""
    per: dict[int, list[float]] = {}
    for t, kv in _frames(text):
        if key in kv:
            per.setdefault(int(t), []).append(kv[key])
    return [sum(v) / len(v) if (v := per.get(i)) else None for i in range(max(per, default=-1) + 1)]


def runs(flags: list[bool], min_s: int = 3, gap: int = 2) -> list[list[float]]:
    """Seconds where flag is set -> [[start, end]] ranges at least min_s long; gaps up to `gap` s are bridged."""
    out: list[list[float]] = []
    for i, f in enumerate(flags):
        if not f:
            continue
        if out and i - out[-1][1] <= gap:
            out[-1][1] = i + 1
        else:
            out.append([i, i + 1])
    return [[float(a), float(b)] for a, b in out if b - a >= min_s]


# ponytail: absolute thresholds checked on a few videos only (blurdetect: sharp lesson ~5, gblur sigma 4 ~9).
# SHAKE (% of the width per frame at 10 fps) from synthetic clips: tripod <1.2, 3 px jitter 1.5, smooth pan 2,
# 20 px hand-held shake 7; a real talking head 0. Tune all three on the Uzbek test set (#6).
DARK_Y, BLUR, SHAKE = 60, 8.0, 4.0
# CAMERA (% of the width the whole picture moves per second, #84), synthetic clips on a still background: tripod 0,
# person-sized block walking across 0-3, smooth pan 6-12, 50 px bump 12, zoom-in 42, hand-held shake 45-75; the
# 98 s seed (person walks in, touches the camera, camera never moves) 0, one second at 4.2. Tune on #6.
CAMERA = 5.0


def global_motion(trf: str) -> list[tuple[float, float, float]]:
    """vidstabdetect's local motions -> per frame: the whole picture's motion (median dx, dy, px) and how much the
    local motions disagree with it (median distance, px: zoom or rotation). A person moving in front of a still
    camera moves less than half the fields, so neither median follows them."""
    out = []
    for line in trf.splitlines():
        if line.startswith("Frame"):
            lm = [(int(a), int(b)) for a, b in re.findall(r"\(LM (-?\d+) (-?\d+)", line)]
            if not lm:
                out.append((0.0, 0.0, 0.0))
                continue
            mx, my = statistics.median(a for a, _ in lm), statistics.median(b for _, b in lm)
            out.append((mx, my, statistics.median(abs(a - mx) + abs(b - my) for a, b in lm)))
    return out


def parse_shake(trf: str, width: int = 320, fps: int = 10) -> list[float]:
    """Camera shake per second: how much the whole picture's motion changes from frame to frame, as % of the
    width. A pan moves steadily (low), a hand-held camera jitters (high)."""
    v = global_motion(trf)
    jerk = [abs(a[0] - b[0]) + abs(a[1] - b[1]) for a, b in itertools.pairwise(v)]
    return [round(statistics.mean(jerk[i:i + fps]) / width * 100, 2) for i in range(0, len(jerk), fps)]


def parse_camera(trf: str, width: int = 320, fps: int = 10) -> list[list[float]]:
    """Camera movement per second, % of the width: [moved, net dx, net dy]. moved = how far the whole picture
    travelled (shift + zoom/rotation); net dx/dy = where it ended up (a bump that stays = the framing changed)."""
    v = global_motion(trf)
    pct = 100 / width
    return [[round(sum(abs(x) + abs(y) + z for x, y, z in v[i:i + fps]) * pct, 2),
             round(sum(x for x, _, _ in v[i:i + fps]) * pct, 2), round(sum(y for _, y, _ in v[i:i + fps]) * pct, 2)]
            for i in range(0, len(v), fps)]


async def visual_signals(proxy: Path) -> tuple[list[float], dict]:
    """One decode: at 2 frames/s motion per second and the picture: average brightness (0-255) and blur
    (ffmpeg blurdetect at up to 640 px wide; higher = softer), plus dark and blurry stretches; at 10 frames/s
    global motion (vidstabdetect at 320 px): camera shake and camera movement per second, and their stretches."""
    with tempfile.TemporaryDirectory() as tmp:
        trf = Path(tmp) / "shake.trf"
        out, _ = await _run(
            "ffmpeg", "-v", "error", "-i", str(proxy), "-filter_complex",
            "[0:v]split[a][b];[a]fps=2,scale='min(640,iw)':-2,blurdetect,scale=160:-2,signalstats,select='gte(scene,0)',"
            f"metadata=print:file=-[m];[b]fps=10,scale=320:-2,vidstabdetect=result={trf}[s]",
            "-map", "[m]", "-f", "null", "-", "-map", "[s]", "-f", "null", "-",
        )
        text = trf.read_text() if trf.is_file() else ""
    shake, camera = parse_shake(text), parse_camera(text)
    y, blur = per_sec_mean(out, "signalstats.YAVG"), per_sec_mean(out, "blur")
    seen = [b for b in blur if b is not None]
    return parse_motion(out), {
        "brightness": parse_brightness(out), "blur": round(sum(seen) / len(seen), 2) if seen else None,
        "dark": runs([v is not None and v < DARK_Y for v in y]),
        "blurry": runs([v is not None and v > BLUR for v in blur]),
        "shake": shake, "shaky": runs([v > SHAKE for v in shake]),
        "camera": camera, "camera_moved": runs([c[0] > CAMERA for c in camera], min_s=1, gap=1),
    }


Face = tuple[float, float, float] | None  # centre x, centre y, width; all 0-1 of the frame


def _detect_faces(proxy: Path, w: int, h: int, timeout: float = TIMEOUT_S) -> list[Face]:
    """Biggest face per frame at 2 fps, read as raw RGB from ffmpeg one frame at a time (long videos stay small)."""
    import mediapipe as mp  # heavy import, only when a video is analyzed
    import numpy as np
    from mediapipe.tasks.python import BaseOptions, vision

    opts = vision.FaceDetectorOptions(base_options=BaseOptions(model_asset_path=str(FACE_MODEL)),
                                      min_detection_confidence=0.5)
    proc = subprocess.Popen(["ffmpeg", "-v", "error", "-i", str(proxy), "-an", "-vf", f"fps=2,scale={w}:{h}",
                             "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], stdout=subprocess.PIPE)
    out: list[Face] = []
    assert proc.stdout is not None
    killer = threading.Timer(timeout, proc.kill)  # stuck ffmpeg or a huge file: stop reading, fail the step
    killer.start()
    with vision.FaceDetector.create_from_options(opts) as det, proc:
        while len(buf := proc.stdout.read(w * h * 3)) == w * h * 3:
            img = mp.Image(image_format=mp.ImageFormat.SRGB, data=np.frombuffer(buf, np.uint8).reshape(h, w, 3))
            boxes = [d.bounding_box for d in det.detect(img).detections]
            b = max(boxes, key=lambda b: b.width * b.height, default=None)
            out.append(None if b is None else ((b.origin_x + b.width / 2) / w, (b.origin_y + b.height / 2) / h, b.width / w))
    killer.cancel()
    if proc.returncode != 0:
        raise MediaError(f"face detection ffmpeg failed or timed out (code {proc.returncode})")
    return out


def per_second(frames: list[Face], fps: int = 2) -> list[Face]:
    """2 fps detections -> one face per second (median of the frames that saw one) or None."""
    out: list[Face] = []
    for i in range(0, len(frames), fps):
        seen = [f for f in frames[i:i + fps] if f]
        out.append(tuple(round(statistics.median(v), 3) for v in zip(*seen, strict=True)) if seen else None)
    return out


async def face_track(proxy: Path) -> list[Face]:
    """Per-second face track of the proxy: [(x, y, size) or None]. Screen recordings give mostly None."""
    meta = await probe(proxy)
    w = 320
    h = max(2, round(meta["height"] * w / meta["width"] / 2) * 2)
    return per_second(await asyncio.to_thread(_detect_faces, proxy, w, h))


def _astats(stderr: str) -> dict[str, float]:
    tail = stderr[stderr.rfind("Overall"):]
    out = {}
    for k, v in re.findall(r"\] ([A-Za-z ]+): (-?[\d.]+|-?inf)", tail):
        out[k.strip()] = float(v)
    return out


async def _stats(audio: Path, af: str, ss: float | None = None, t: float | None = None) -> dict[str, float]:
    seek = ["-ss", f"{ss:.3f}", "-t", f"{t:.3f}"] if ss is not None and t is not None else []
    _, err = await _run("ffmpeg", "-hide_banner", *seek, "-i", str(audio),
                        "-af", f"{af}astats=measure_perchannel=none", "-f", "null", "-")
    return _astats(err)


def _db(x: float | None) -> float | None:
    """-inf (digital silence) -> -99 dB: JSON and Postgres can't store infinities."""
    if x is None or math.isnan(x):
        return None
    return max(-99.0, min(99.0, x))


async def clipped_seconds(audio: Path) -> list[bool]:
    """Per whole second: did the recorder clip (several samples at full scale)?"""
    out, _ = await _run("ffmpeg", "-v", "error", "-i", str(audio), "-af",
                        "asetnsamples=n=48000,astats=metadata=1:reset=1,ametadata=print:file=-", "-f", "null", "-")
    return [kv.get("astats.Overall.Peak_level", -99) > -0.1 and kv.get("astats.Overall.Peak_count", 0) > 4
            for _, kv in _frames(out)]


async def measure_audio(audio: Path, silences: list[tuple[float, float]]) -> dict:
    """Loudness, clipping (and where), noise floor and 50 Hz hum. Noise is measured in the longest pause."""
    _, err = await _run("ffmpeg", "-hide_banner", "-i", str(audio), "-af", "loudnorm=print_format=json", "-f", "null", "-")
    ln = json.loads(err[err.rfind("{"): err.rfind("}") + 1])
    whole = await _stats(audio, "")
    m: dict = {
        "lufs": _db(float(ln["input_i"])), "lra": _db(float(ln["input_lra"])), "true_peak": _db(float(ln["input_tp"])),
        "peak_db": _db(whole.get("Peak level dB")),
        # many samples at full scale = the recorder clipped
        "clipped": (whole.get("Peak level dB", -99) > -0.1 and whole.get("Peak count", 0) > 20)
        or whole.get("Flat factor", 0) > 5,
        "noise_db": None, "hum": False, "clips": [],
    }
    if m["clipped"]:
        m["clips"] = runs(await clipped_seconds(audio), min_s=1)
    quiet = max(silences, key=lambda s: s[1] - s[0], default=None)
    if quiet and quiet[1] - quiet[0] >= 0.4:
        a, d = quiet[0] + 0.05, min(5.0, quiet[1] - quiet[0] - 0.1)
        noise = (await _stats(audio, "", a, d)).get("RMS level dB")
        hum = (await _stats(audio, "bandpass=f=50:width_type=q:w=4,", a, d)).get("RMS level dB")
        if noise is not None and noise > -99:
            m["noise_db"] = round(noise, 1)
            m["hum"] = bool(hum is not None and noise > -70 and hum > noise - 6)
    elif (trough := whole.get("RMS trough dB", -99)) > -99:
        # no pause found (a noisy room): the quietest 50 ms is the noise floor, not "no noise" (#26)
        m["noise_db"] = round(trough, 1)
    return m


async def filter_audio(src: Path, dst: Path, chain: list[str], rate: int = 48000) -> None:
    await _run("ffmpeg", "-y", "-v", "error", "-i", str(src), "-af", ",".join(chain), "-ac", "1", "-ar", str(rate), str(dst))
