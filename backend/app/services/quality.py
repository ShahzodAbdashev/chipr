"""Sound agent decisions + quality scores. Pure: measurements in, filter chain and report out.

Measure first, fix only what is wrong: full-strength denoise on a clean voice makes it sound robotic."""
import math
from itertools import pairwise


def mmss(s: float) -> str:
    return f"{int(s) // 60:02d}:{int(s) % 60:02d}"


def _where(ranges: list) -> str:
    return ", ".join(f"{mmss(a)}–{mmss(b)}" for a, b in ranges[:3]) + (" and more" if len(ranges) > 3 else "")


def voice_chain(m: dict) -> tuple[list[str], list[str]]:
    """ffmpeg filters for the full-length voice track, and the reasons shown to the user."""
    chain, why = ["highpass=f=80"], []
    if m.get("hum"):
        chain += [f"equalizer=f={f}:t=q:w=8:g=-24" for f in (50, 100, 150)]
        why.append("electrical hum removed")
    if m.get("clipped"):
        chain.append("adeclip")
        why.append("distortion from loud peaks repaired")
    noise = m.get("noise_db")
    if noise is not None and noise > -60:
        strong = noise > -48
        chain.append(f"afftdn=nr={20 if strong else 12}:nf={max(-80.0, min(-20.0, round(noise, 1)))}")
        why.append("strong background noise reduced" if strong else "background noise reduced")
    # ponytail: always a gentle de-esser + compressor; measure sibilance if users undo it often
    chain += ["deesser=i=0.3", "acompressor=threshold=-20dB:ratio=3:attack=20:release=250:makeup=2"]
    why.append("voice leveled")
    return chain, why


def audio_score(m: dict) -> tuple[int, list[str]]:
    if (m.get("lufs") or 0) < -60:
        return 0, ["no sound in the recording"]
    score, issues = 100, []
    noise = m.get("noise_db")
    if noise is not None and noise > -48:
        score -= 25
        issues.append(f"loud background noise ({noise:.0f} dB)")
    elif noise is not None and noise > -60:
        score -= 10
        issues.append(f"some background noise ({noise:.0f} dB)")
    if m.get("hum"):
        score -= 15
        issues.append("electrical hum (50 Hz)")
    if m.get("clipped"):
        score -= 20
        issues.append("distorted, too-loud peaks" + (f" at {_where(m['clips'])}" if m.get("clips") else ""))
    lufs = m.get("lufs")
    if lufs is not None and lufs < -30:
        score -= 10
        issues.append(f"very quiet recording ({lufs:.0f} LUFS)")
    return max(0, score), issues


def video_score(meta: dict, picture: dict) -> tuple[int, list[str]]:
    score, issues = 100, []
    brightness = picture.get("brightness")
    if min(meta["width"], meta["height"]) < 540:
        score -= 25
        issues.append(f"low resolution ({meta['width']}×{meta['height']})")
    if brightness is not None and brightness < 60:
        score -= 20
        issues.append("picture is dark")
    elif brightness is not None and brightness > 200:
        score -= 10
        issues.append("picture is overexposed")
    elif picture.get("dark"):
        score -= 10
        issues.append(f"dark at {_where(picture['dark'])}")
    blur = picture.get("blur")
    if blur is not None and blur > 8:
        score -= 20
        issues.append("picture is out of focus or soft")
    elif picture.get("blurry"):
        score -= 10
        issues.append(f"out of focus at {_where(picture['blurry'])}")
    if picture.get("shaky"):
        score -= 10
        issues.append(f"shaky camera at {_where(picture['shaky'])}")
    # ponytail: no echo check (no cheap reliable signal: a reverb-time estimate from the pauses would be one)
    return max(0, score), issues


def suggestions(audio: dict | None, picture: dict) -> list[dict]:
    """Concrete, timed next steps from the measurements: what to re-record or fix, and where."""
    out = [{"at": a, "end": b, "text": f"Re-record {mmss(a)}–{mmss(b)}: the sound is distorted (too loud)"}
           for a, b in (audio or {}).get("clips", [])[:5]]
    out += [{"at": a, "end": b, "text": f"{mmss(a)}–{mmss(b)} is dark: brighten it, or add light when you re-record"}
            for a, b in picture.get("dark", [])[:3]]
    out += [{"at": a, "end": b, "text": f"{mmss(a)}–{mmss(b)} is out of focus: re-record it with the focus locked"}
            for a, b in picture.get("blurry", [])[:3]]
    out += [{"at": a, "end": b, "text": f"{mmss(a)}–{mmss(b)} the camera shakes: use a tripod or rest the phone"}
            for a, b in picture.get("shaky", [])[:3]]
    out += [{"at": a, "text": f"Camera was moved at {mmss(a)}, framing changed: keep it still while you talk"}
            for a in picture.get("reframed", [])[:3]]
    return sorted(out, key=lambda x: x["at"])


REELS_MAX, PART_S, LONG_S = 90, 600, 15 * 60


def recommended_length(draft: float, raw: float, main: str, chapters: list[dict]) -> dict:
    """Recommended length for the platform the report suggests, with the reason. A long lesson is split into
    parts of about 10 min, at the chapter starts nearest to equal shares (source time, like the chapters)."""
    if main == "reels" and draft > REELS_MAX:
        return {"recommended": 60.0, "why": "Reels and Shorts work best under 60–90 s: post the highlight clips"}
    if draft <= LONG_S:
        return {"recommended": round(draft, 2), "why": "Fits one video at this length"}
    n = math.ceil(draft / PART_S)
    starts = sorted({c["at"] for c in chapters if 0 < c["at"] < raw})
    edges = [0.0]
    for k in range(1, n):
        t = min(starts, key=lambda t: abs(t - raw * k / n), default=None)
        if t is not None and t > edges[-1]:
            edges.append(t)
    edges.append(raw)
    title = {c["at"]: c["title"] for c in chapters}
    parts = [{"start": a, "end": b, "title": title.get(a, f"Part {i}")} for i, (a, b) in enumerate(pairwise(edges), 1)]
    return {"recommended": round(draft / n, 2), "why": f"Long for one lesson: split it into {n} parts of about "
            f"{round(draft / n / 60)} min" + ("" if len(parts) > 1 else " (add chapters to see where)"),
            "parts": parts if len(parts) > 1 else []}


def quality_report(meta: dict, audio: dict | None, picture: dict) -> dict:
    v, v_issues = video_score(meta, picture)
    out: dict = {"video": {"score": v, "issues": v_issues}}
    if audio is not None:
        a, a_issues = audio_score(audio)
        out["audio"] = {"score": a, "issues": a_issues}
        out["overall"] = round(a * 0.6 + v * 0.4)  # people forgive bad video, not bad sound
    else:
        out["overall"] = v
    return out
