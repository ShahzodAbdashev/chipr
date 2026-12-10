"""Sound agent decisions + quality scores. Pure: measurements in, filter chain and report out.

Measure first, fix only what is wrong: full-strength denoise on a clean voice makes it sound robotic."""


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
        issues.append("distorted, too-loud peaks" + (f" near {m['clip_at']}" if m.get("clip_at") else ""))
    lufs = m.get("lufs")
    if lufs is not None and lufs < -30:
        score -= 10
        issues.append(f"very quiet recording ({lufs:.0f} LUFS)")
    return max(0, score), issues


def video_score(meta: dict, brightness: float | None) -> tuple[int, list[str]]:
    score, issues = 100, []
    if min(meta["width"], meta["height"]) < 540:
        score -= 25
        issues.append(f"low resolution ({meta['width']}×{meta['height']})")
    if brightness is not None and brightness < 60:
        score -= 20
        issues.append("picture is dark")
    elif brightness is not None and brightness > 200:
        score -= 10
        issues.append("picture is overexposed")
    # ponytail: no blur / shaky-camera check yet; add with the face-detection step
    return max(0, score), issues


def quality_report(meta: dict, audio: dict | None, brightness: float | None) -> dict:
    v, v_issues = video_score(meta, brightness)
    out: dict = {"video": {"score": v, "issues": v_issues}}
    if audio is not None:
        a, a_issues = audio_score(audio)
        out["audio"] = {"score": a, "issues": a_issues}
        out["overall"] = round(a * 0.6 + v * 0.4)  # people forgive bad video, not bad sound
    else:
        out["overall"] = v
    return out
