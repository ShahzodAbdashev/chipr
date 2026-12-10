"""ffmpeg / ffprobe helpers. Arguments are passed as lists, never through a shell."""
import asyncio
import json
import math
import re
from pathlib import Path


class MediaError(RuntimeError):
    pass


async def _run(*args: str) -> tuple[str, str]:
    proc = await asyncio.create_subprocess_exec(
        *args, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE
    )
    out, err = await proc.communicate()
    if proc.returncode != 0:
        raise MediaError(f"{args[0]} failed: {err.decode(errors='replace')[-400:]}")
    return out.decode(errors="replace"), err.decode(errors="replace")


async def probe(src: Path) -> dict:
    out, _ = await _run("ffprobe", "-v", "error", "-print_format", "json", "-show_format", "-show_streams", str(src))
    data = json.loads(out)
    video = next((s for s in data["streams"] if s["codec_type"] == "video"), None)
    if video is None:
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
    await _run("ffmpeg", "-y", "-v", "error", "-i", str(src), "-vf", "scale=-2:'min(720,ih)'",
               "-c:v", "libx264", "-preset", "veryfast", "-crf", "26",
               "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", str(dst))


async def extract_audio(src: Path, dst: Path, rate: int = 16000) -> None:
    await _run("ffmpeg", "-y", "-v", "error", "-i", str(src), "-vn", "-ac", "1", "-ar", str(rate), str(dst))


_SIL = re.compile(r"silence_(start|end): (-?[\d.]+)")


def parse_silences(stderr: str, duration: float) -> list[tuple[float, float]]:
    out: list[tuple[float, float]] = []
    start: float | None = None
    for kind, val in _SIL.findall(stderr):
        if kind == "start":
            start = max(0.0, float(val))
        elif start is not None:
            out.append((start, float(val)))
            start = None
    if start is not None:  # silence runs to the end of the file
        out.append((start, duration))
    return out


async def detect_silences(audio: Path, duration: float, noise_db: float, min_s: float) -> list[tuple[float, float]]:
    # ponytail: ffmpeg silencedetect is a loudness gate; swap to Silero VAD if it cuts quiet speech
    _, err = await _run("ffmpeg", "-v", "info", "-i", str(audio),
                        "-af", f"silencedetect=noise={noise_db}dB:d={min_s}", "-f", "null", "-")
    return parse_silences(err, duration)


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


async def visual_signals(proxy: Path) -> tuple[list[float], float | None]:
    """One pass at 2 small frames/s: motion per second + average brightness (0-255)."""
    # ponytail: scene score as motion; MediaPipe face presence when we add the vision step
    out, _ = await _run(
        "ffmpeg", "-v", "error", "-i", str(proxy), "-an",
        "-vf", "fps=2,scale=160:-2,signalstats,select='gte(scene,0)',metadata=print:file=-", "-f", "null", "-",
    )
    return parse_motion(out), parse_brightness(out)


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


async def measure_audio(audio: Path, silences: list[tuple[float, float]]) -> dict:
    """Loudness, clipping, noise floor and 50 Hz hum. Noise is measured in the longest pause."""
    _, err = await _run("ffmpeg", "-hide_banner", "-i", str(audio), "-af", "loudnorm=print_format=json", "-f", "null", "-")
    ln = json.loads(err[err.rfind("{"): err.rfind("}") + 1])
    whole = await _stats(audio, "")
    m: dict = {
        "lufs": _db(float(ln["input_i"])), "lra": _db(float(ln["input_lra"])), "true_peak": _db(float(ln["input_tp"])),
        "peak_db": _db(whole.get("Peak level dB")),
        # many samples at full scale = the recorder clipped
        "clipped": (whole.get("Peak level dB", -99) > -0.1 and whole.get("Peak count", 0) > 20)
        or whole.get("Flat factor", 0) > 5,
        "noise_db": None, "hum": False,
    }
    quiet = max(silences, key=lambda s: s[1] - s[0], default=None)
    if quiet and quiet[1] - quiet[0] >= 0.4:
        a, d = quiet[0] + 0.05, min(5.0, quiet[1] - quiet[0] - 0.1)
        noise = (await _stats(audio, "", a, d)).get("RMS level dB")
        hum = (await _stats(audio, "bandpass=f=50:width_type=q:w=4,", a, d)).get("RMS level dB")
        if noise is not None and noise > -99:
            m["noise_db"] = round(noise, 1)
            m["hum"] = bool(hum is not None and noise > -70 and hum > noise - 6)
    return m


async def filter_audio(src: Path, dst: Path, chain: list[str], rate: int = 48000) -> None:
    await _run("ffmpeg", "-y", "-v", "error", "-i", str(src), "-af", ",".join(chain), "-ac", "1", "-ar", str(rate), str(dst))
