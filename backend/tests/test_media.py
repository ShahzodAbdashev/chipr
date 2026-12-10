"""ffmpeg layer on generated media: measurements find what was planted, renders have the right length and sync."""
import json
import statistics
import subprocess
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest

from app.config import Settings
from app.services import llm, media, overlays, pipeline, quality, render, rules, scribe, timeline

FONTS = Settings().fonts_dir


def gen_audio(path: Path, expr: str, seconds: float = 4.0, rate: int = 48000) -> Path:
    """Mono WAV from an ffmpeg aevalsrc expression."""
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", f"aevalsrc={expr}:s={rate}:d={seconds}", str(path)],
                   check=True)
    return path


def gen_video(path: Path, seconds: float = 4.0, rate: str = "25") -> Path:
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", f"testsrc2=size=320x180:rate={rate}:duration={seconds}",
                    "-f", "lavfi", "-i", f"sine=f=300:d={seconds}", "-c:v", "libx264", "-pix_fmt", "yuv420p",
                    "-c:a", "aac", "-shortest", str(path)], check=True)
    return path


def probe_durations(path: Path) -> dict[str, float]:
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type,duration", "-of", "json", str(path)],
                         check=True, capture_output=True, text=True).stdout
    return {s["codec_type"]: float(s["duration"]) for s in json.loads(out)["streams"]}


def decoded_audio_s(path: Path) -> float:
    """Real audio length: the container's AAC duration includes encoder padding."""
    pcm = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-map", "0:a", "-ac", "1", "-f", "s16le", "-"],
                         check=True, capture_output=True).stdout
    return len(pcm) / 2 / 48000


# A tone for 0-2 s ("speech"), then a quiet 2-4 s pause holding the planted problem.
TONE = "if(lt(t\\,2)\\,0.3*sin(2*PI*220*t)\\,{pause})"


async def test_measure_clean_audio(tmp_path):
    a = gen_audio(tmp_path / "clean.wav", TONE.format(pause="0"))
    m = await media.measure_audio(a, [(2.0, 4.0)])
    assert m["noise_db"] is None and not m["hum"] and not m["clipped"]  # digital silence: nothing to fix
    chain, _ = quality.voice_chain(m)
    assert not any(f.startswith("afftdn") for f in chain)


async def test_measure_finds_noise(tmp_path):
    a = gen_audio(tmp_path / "noise.wav", TONE.format(pause="0.02*(random(0)*2-1)"))
    m = await media.measure_audio(a, [(2.0, 4.0)])
    assert m["noise_db"] is not None and -55 < m["noise_db"] < -30
    assert not m["hum"]
    assert any(f.startswith("afftdn") for f in quality.voice_chain(m)[0])


async def test_measure_finds_hum(tmp_path):
    a = gen_audio(tmp_path / "hum.wav", TONE.format(pause="0.02*sin(2*PI*50*t)"))
    m = await media.measure_audio(a, [(2.0, 4.0)])
    assert m["hum"] is True
    assert any("equalizer=f=50" in f for f in quality.voice_chain(m)[0])


async def test_measure_finds_clipping(tmp_path):
    a = gen_audio(tmp_path / "clip.wav", "clip(3*sin(2*PI*220*t)\\,-1\\,1)")
    m = await media.measure_audio(a, [])
    assert m["clipped"] is True and "adeclip" in quality.voice_chain(m)[0]
    assert m["clips"] == [[0.0, 4.0]]  # where: the report suggests re-recording it


async def test_clips_found_only_where_the_sound_clips(tmp_path):
    a = gen_audio(tmp_path / "clip2.wav", "if(between(t\\,3\\,5)\\,clip(3*sin(2*PI*220*t)\\,-1\\,1)\\,0.3*sin(2*PI*220*t))", 8)
    m = await media.measure_audio(a, [])
    assert m["clipped"] is True and m["clips"] == [[3.0, 5.0]]


async def test_filter_audio_keeps_length(tmp_path):
    a = gen_audio(tmp_path / "in.wav", TONE.format(pause="0.02*(random(0)*2-1)"))
    out = tmp_path / "clean.wav"
    await media.filter_audio(a, out, quality.voice_chain({"noise_db": -40, "hum": True, "clipped": True})[0])
    assert probe_durations(out)["audio"] == pytest.approx(4.0, abs=0.02)


async def test_visual_signals(tmp_path):
    motion, pic = await media.visual_signals(gen_video(tmp_path / "v.mp4"))
    assert len(motion) == 4 and pic["brightness"] is not None and 0 < pic["brightness"] < 255
    assert pic["blur"] < media.BLUR and pic["blurry"] == [] and pic["dark"] == []


def gen_soft_dark_video(src: Path) -> Path:
    """0-4 s out of focus, 4-8 s dark."""
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=25:duration=8",
                    "-vf", "gblur=sigma=6:enable='between(t,0,4)',eq=brightness=-0.6:enable='gte(t,4)'",
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", str(src)], check=True)
    return src


async def test_visual_signals_find_blurry_and_dark_stretches(tmp_path):
    _, pic = await media.visual_signals(gen_soft_dark_video(tmp_path / "soft.mp4"))
    assert pic["blurry"] == [[0.0, 4.0]] and pic["dark"] == [[4.0, 8.0]]


def test_runs_bridge_short_gaps_and_drop_short_stretches():
    f, t = False, True
    assert media.runs([t, t, f, t, f, f, f, t, t]) == [[0.0, 4.0]]
    assert media.runs([t, t, f, t, f, f, f, t, t], min_s=1, gap=0) == [[0.0, 2.0], [3.0, 4.0], [7.0, 9.0]]


async def test_render_reports_progress_in_order_up_to_done(tmp_path):
    video = gen_video(tmp_path / "v.mp4", 6)
    audio = gen_audio(tmp_path / "a.wav", "0.3*sin(2*PI*220*t)", 6)
    tl = timeline.build([op("cut", 1, 2), op("cut", 3, 3.5)], 6)
    seen: list[float] = []

    async def progress(x: float) -> None:
        seen.append(x)

    await render.render(tl, [], video, audio, tmp_path / "out.mp4", 320, 180, "25", FONTS, progress=progress)
    assert seen == sorted(seen) and seen[0] == 0.0 and seen[-1] == pytest.approx(1.0, abs=0.02)
    assert seen[3] == pytest.approx(render.PIECES_SHARE)  # 3 pieces done, then the final pass


@pytest.mark.parametrize(("name", "speech", "pause"), [
    ("noisy room", "0.5*sin(2*PI*220*t)+0.05*(random(0)*2-1)", "0.05*(random(0)*2-1)"),  # pause noise -31 dB RMS
    ("quiet mic", "0.008*sin(2*PI*220*t)+0.0001*(random(0)*2-1)", "0.0001*(random(0)*2-1)"),  # speech -45 dB RMS
])
async def test_silences_follow_the_recording_level(tmp_path, name, speech, pause):
    # issue #26: fixed -35 dB -> noisy room: no pause found; quiet mic: all 6 s "silent"
    a = gen_audio(tmp_path / "a.wav", f"if(between(t\\,2\\,4)\\,{pause}\\,{speech})", 6, 16000)  # like audio16k.wav
    sil = await media.detect_silences(a, 6.0, 0.8)
    assert len(sil) == 1, (name, sil)
    assert sil[0][0] == pytest.approx(2.0, abs=0.06) and sil[0][1] == pytest.approx(4.0, abs=0.06)


async def test_noise_measured_without_any_pause(tmp_path):
    # issue #26: no pause found -> noise not measured -> no denoise and "audio is fine"
    a = gen_audio(tmp_path / "n.wav", "0.3*sin(2*PI*220*t)*gt(sin(2*PI*1.5*t)\\,0)+0.05*(random(0)*2-1)")
    m = await media.measure_audio(a, [])
    assert m["noise_db"] == pytest.approx(-31, abs=2)
    assert any(f.startswith("afftdn=nr=20") for f in quality.voice_chain(m)[0])


def op(kind, start, end, **params):
    return SimpleNamespace(kind=kind, start=start, end=end, mode="auto", decision=None, params=params)


async def test_render_cuts_speed_zoom_stay_in_sync(tmp_path):
    video = gen_video(tmp_path / "v.mp4", 6)
    audio = gen_audio(tmp_path / "a.wav", "0.3*sin(2*PI*220*t)", 6)
    tl = timeline.build([op("cut", 1, 2), op("speed", 3, 5, rate=2.0), op("reframe", 5, 6, zoom=1.3)], 6)
    dst = tmp_path / "out.mp4"
    dur = await render.render(tl, [], video, audio, dst, 320, 180, "25", FONTS)
    assert dur == pytest.approx(4.0)  # 1 + 1 + 2/2 + 1
    d = probe_durations(dst)
    assert d["video"] == pytest.approx(4.0, abs=0.08) and d["audio"] == pytest.approx(d["video"], abs=0.05)


async def test_render_many_off_frame_cuts_keeps_timeline_length(tmp_path):
    # issue #17: every piece is whole frames; the timeline (captions, editor) must count the same frames
    fps = "30000/1001"
    video = gen_video(tmp_path / "v.mp4", 20, fps)
    audio = gen_audio(tmp_path / "a.wav", "0.3*sin(2*PI*220*t)", 20)
    ops = [op("cut", i * 0.5 + 0.213, i * 0.5 + 0.351) for i in range(39)] + [op("speed", 10.05, 14.1, rate=1.25)]
    tl = timeline.build(ops, 20, fps=30000 / 1001)
    dst = tmp_path / "out.mp4"
    dur = await render.render(tl, [], video, audio, dst, 320, 180, fps, FONTS)
    frame = 1001 / 30000
    assert probe_durations(dst)["video"] == pytest.approx(dur, abs=frame)  # was 0.28 s longer at 59 cuts / 60 s
    assert decoded_audio_s(dst) == pytest.approx(dur, abs=frame)


async def test_render_without_audio_track(tmp_path):
    video = gen_video(tmp_path / "v.mp4", 3)
    dst = tmp_path / "out.mp4"
    await render.render(timeline.build([op("cut", 0, 1)], 3), [], video, None, dst, 320, 180, "25", FONTS)
    assert probe_durations(dst)["video"] == pytest.approx(2.0, abs=0.08)


async def test_render_reads_the_source_only_as_an_allowed_container(tmp_path):
    """A playlist swapped in for the source (ffconcat pointing at another file) is refused by render too (#66)."""
    gen_video(tmp_path / "other.mp4", 3)
    src = tmp_path / "source"
    src.write_text("ffconcat version 1.0\nfile 'other.mp4'\n")
    with pytest.raises(media.MediaError):
        await render.render(timeline.build([], 3), [], src, None, tmp_path / "o.mp4", 320, 180, "25", FONTS)


def gen_shaky_video(src: Path, shake: float) -> Path:
    """A handheld-like clip: the frame jumps back and forth by up to `shake` px every frame (0 = tripod)."""
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=25:duration=6",
                    "-vf", f"crop=560:315:40+{shake}*sin(n*2.1)+{shake * 0.6}*sin(n*3.7):22+{shake * 0.75}*sin(n*2.9+1)",
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", str(src)], check=True)
    return src


@pytest.mark.parametrize(("shake", "shaky"), [(0, False), (3, False), (20, True)])
async def test_shaky_camera_found_by_global_motion(tmp_path, shake, shaky):
    pic = (await media.visual_signals(gen_shaky_video(tmp_path / "s.mp4", shake)))[1]
    assert (pic["shaky"] == [[0.0, 6.0]]) is shaky and bool(pic["shaky"]) is shaky


async def test_shaky_camera_ignores_a_smooth_pan(tmp_path):
    src = tmp_path / "pan.mp4"
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=25:duration=6",
                    "-vf", "crop=480:270:10+n*1.2:40", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(src)], check=True)
    assert (await media.visual_signals(src))[1]["shaky"] == []


# camera cases on a still textured background (testsrc2 itself animates): x/y of a 560x314 window of a 640x360 frame
CAMERA_CLIPS = {
    "steady": ("crop=560:314:40:22", False),
    "bump": ("crop=560:314:'40+50*clip((t-2)/0.4,0,1)':'22+20*clip((t-2)/0.4,0,1)'", True),  # moved, then stays
    "pan": ("crop=480:270:10+n*1.2:40", True),
    "zoom": ("scale=w='2*trunc(320*(1+0.4*clip((t-2)/0.6,0,1)))':h=-2:eval=frame,crop=560:314", True),
    # hand-held: 3-6 Hz wobble of 10-25 px
    "shake": ("crop=560:314:'40+16*sin(t*2*PI*3)+10*sin(t*2*PI*5.3+1)':'22+12*sin(t*2*PI*3.7+2)+6*sin(t*2*PI*6.1)'", True),
    # a person-sized block walking back and forth in front of a still camera
    "person": ("crop=560:314:40:22[b];color=c=0x996644:size=140x220:rate=25:duration=6[p];"
               "[b][p]overlay=x='60+300*abs(sin(t*1.3))':y='60+20*sin(t*3)'", False),
}


def gen_camera_video(tmp: Path, name: str) -> Path:
    bg, src = tmp / "bg.png", tmp / f"{name}.mp4"
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=640x360", "-frames:v", "1", str(bg)],
                   check=True)
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-loop", "1", "-framerate", "25", "-t", "6", "-i", str(bg),
                    "-filter_complex", f"[0:v]{CAMERA_CLIPS[name][0]}", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(src)],
                   check=True)
    return src


@pytest.mark.parametrize("name", CAMERA_CLIPS)
async def test_camera_movement_found_only_when_the_whole_picture_moves(tmp_path, name):
    """#84: camera bumped, panned, zoomed or shaken = camera moved; a person walking in front of it is not."""
    pic = (await media.visual_signals(gen_camera_video(tmp_path, name)))[1]
    assert bool(pic["camera_moved"]) is CAMERA_CLIPS[name][1], pic["camera"]
    if name == "bump":
        assert pic["camera_moved"] == [[2.0, 3.0]]
        assert rules.reframes(pic["camera"], [{"w": "gap", "start": 1.5, "end": 3.5}]) == [2.0]  # framing changed
    assert bool(pic["shaky"]) is (name == "shake")


async def test_stabilized_piece_keeps_its_frames_and_shakes_less(tmp_path):
    """#84: a kept stabilize op runs vidstab on its piece only; same frame count, much less shake."""
    src = gen_camera_video(tmp_path, "shake")
    before = (await media.visual_signals(src))[1]["shake"]
    stab = SimpleNamespace(kind="stabilize", start=1.0, end=5.0, mode="proposed", decision="keep", params={})
    tl = timeline.build([stab], 6, fps=25)
    assert [s.stab for s in tl.segs] == [False, True, False]
    dst = tmp_path / "out.mp4"
    await render.render(tl, [], src, None, dst, 560, 314, "25", FONTS)
    frames = subprocess.run(["ffprobe", "-v", "error", "-count_frames", "-select_streams", "v", "-show_entries",
                             "stream=nb_read_frames", "-of", "csv=p=0", str(dst)], check=True, capture_output=True, text=True)
    assert int(frames.stdout) == 150
    after = (await media.visual_signals(dst))[1]["shake"]
    assert statistics.mean(after[1:5]) < 0.5 * statistics.mean(before[1:5]), (before, after)


async def test_render_refuses_everything_cut(tmp_path):
    with pytest.raises(ValueError):
        await render.render(timeline.build([op("cut", 0, 3)], 3), [], tmp_path / "x", None, tmp_path / "o.mp4",
                            320, 180, "25", FONTS)


def test_out_size_keeps_aspect_and_even():
    assert render.out_size(1920, 1080, 720) == (1280, 720)
    assert render.out_size(848, 464, 720) == (848, 464)
    assert render.out_size(1081, 1921, 1080) == (606, 1080)


def test_face_track_median_and_clamped_crop():
    frames = [(0.4, 0.5, 0.1), None, None, None, (0.9, 0.2, 0.1), (0.7, 0.4, 0.3)]
    assert media.per_second(frames) == [(0.4, 0.5, 0.1), None, (0.8, 0.3, 0.2)]
    faces = [[0.2, 0.5, 0.1], None, [0.3, 0.4, 0.1], [0.9, 0.4, 0.1], None]
    assert render.face_at(faces, 0, 3.5) == pytest.approx((0.3, 0.4))  # median: the 0.9 outlier is ignored
    assert render.face_at(faces, 1.2, 1.8) == (0.5, 0.5)  # no face: frame centre
    assert render.face_at([], 0, 10) == (0.5, 0.5)        # screen recording
    # 16:9 -> 9:16 keeps the full height, the window centred on the face ...
    fw, fh, x, y = render.crop_box(16 / 9, 9 / 16, 1.0, 0.5, 0.5)
    assert (fw, fh, y) == (pytest.approx(0.3164, abs=1e-4), 1.0, 0.0) and x == pytest.approx(0.5 - fw / 2)
    # ... and never leaves the frame
    assert render.crop_box(16 / 9, 9 / 16, 1.0, 0.95, 0.5)[2] == pytest.approx(1 - fw)
    assert render.crop_box(16 / 9, 9 / 16, 1.0, 0.0, 0.5)[2] == 0.0
    # a 16:9 zoom centres on the face, clamped at the edges; no zoom = whole frame
    assert render.crop_box(16 / 9, 16 / 9, 1.25, 0.3, 0.5) == pytest.approx((0.8, 0.8, 0.0, 0.1))
    assert render.crop_box(16 / 9, 16 / 9, 1.25, 0.55, 0.45) == pytest.approx((0.8, 0.8, 0.15, 0.05))
    assert render.crop_box(16 / 9, 16 / 9, 1.0, 0.3, 0.5) == (1.0, 1.0, 0.0, 0.0)


async def test_face_track_sees_no_face_in_a_test_pattern(tmp_path):
    assert await media.face_track(gen_video(tmp_path / "v.mp4", 2)) == [None, None]  # -> centre crops


async def test_render_916_crops_around_the_face(tmp_path):
    video = gen_video(tmp_path / "v.mp4", 4)
    tl = timeline.build([op("cut", 1, 2), op("emphasis", 3, 4, zoom=1.2)], 4)
    dst = tmp_path / "out.mp4"
    faces = [[0.9, 0.5, 0.1], None, None, [0.2, 0.4, 0.1]]
    dur = await render.render(tl, [], video, None, dst, 320, 180, "25", FONTS, 1920, 20, faces, 9 / 16)
    meta = await media.probe(dst)
    assert (meta["width"], meta["height"]) == (100, 180)  # 180 * 9/16 rounded to even, no upscaling
    assert dur == pytest.approx(3.0) and probe_durations(dst)["video"] == pytest.approx(3.0, abs=0.08)


def test_caption_font_is_shipped_and_named_in_styles():
    assert (FONTS / "Manrope-Bold.ttf").is_file() and (FONTS / "OFL.txt").is_file()
    assert "Style: Cap,Manrope," in overlays.build_ass(timeline.build([], 1), [], 1280, 720)


def test_parse_astats_and_brightness():
    err = "[Parsed_astats_0 @ 0x1] Overall\n[Parsed_astats_0 @ 0x1] Peak level dB: -0.05\n" \
          "[Parsed_astats_0 @ 0x1] RMS level dB: -inf\n[Parsed_astats_0 @ 0x1] Peak count: 40.000000\n"
    s = media._astats(err)
    assert s["Peak level dB"] == -0.05 and s["RMS level dB"] == float("-inf") and s["Peak count"] == 40
    text = "frame:0 pts:0 pts_time:0\nlavfi.signalstats.YAVG=100\nlavfi.scene_score=0.5\n" \
           "frame:1 pts:1 pts_time:0.5\nlavfi.signalstats.YAVG=50\nlavfi.scene_score=0.1\n"
    assert media.parse_brightness(text) == 75 and media.parse_motion(text) == [0.5]


def test_scribe_parse_splits_words_and_events():
    body = {"language_code": "uzb", "text": "salom", "words": [
        {"text": "salom", "start": 0.1, "end": 0.5, "type": "word"}, {"text": " ", "start": 0.5, "end": 0.6, "type": "spacing"},
        {"text": "(cough)", "start": 0.6, "end": 0.9, "type": "audio_event"}]}
    t = scribe.parse(body)
    assert t["words"] == [{"w": "salom", "start": 0.1, "end": 0.5}]
    assert t["events"] == [{"w": "(cough)", "start": 0.6, "end": 0.9}] and t["language"] == "uzb"


def test_llm_extract_json():
    assert llm.extract_json('Sure! ```json\n{"a": {"b": 1}}\n``` done') == {"a": {"b": 1}}
    with pytest.raises(llm.LLMError):
        llm.extract_json("no json here")


async def test_llm_api_cut_off_answer_is_a_clear_error(monkeypatch):
    import anthropic

    seen = {}

    class FakeClient:
        def __init__(self, **kw):
            seen.update(kw)
            self.messages = self

        async def create(self, **_):
            return SimpleNamespace(stop_reason="max_tokens", content=[SimpleNamespace(type="text", text='{"a": [1,')])

    monkeypatch.setattr(anthropic, "AsyncAnthropic", FakeClient)
    with pytest.raises(llm.LLMError, match="max_tokens"):
        await llm.ask_json("hi", Settings(_env_file=None, llm_backend="api", anthropic_api_key="k"))
    assert seen["timeout"] == 180 and seen["max_retries"] == 1


async def test_llm_cli_runs_claude_isolated_and_reads_its_json(monkeypatch):
    # the real subprocess boundary: without these flags every call carried ~40k tokens of repo context
    seen = {}

    class FakeProc:
        returncode = 0

        async def communicate(self, data):
            seen["stdin"] = data
            return json.dumps({"result": 'Here: {"edits": []}'}).encode(), b""

    async def fake_exec(*args, **kw):
        seen["args"], seen["kw"] = args, kw
        return FakeProc()

    monkeypatch.setattr(llm.asyncio, "create_subprocess_exec", fake_exec)
    ans = await llm.ask_json("prompt ʻ", Settings(_env_file=None, llm_backend="cli", llm_model_cli="opus"))
    assert ans == {"edits": []} and seen["stdin"] == "prompt ʻ".encode()
    args = list(seen["args"])
    assert args[:2] == ["claude", "-p"] and args[args.index("--model") + 1] == "opus"
    assert args[args.index("--tools") + 1] == "" and args[args.index("--setting-sources") + 1] == ""
    repo_root = Path(__file__).resolve().parents[2]
    assert not Path(seen["kw"]["cwd"]).resolve().is_relative_to(repo_root)  # no CLAUDE.md picked up

    FakeProc.returncode = 1
    with pytest.raises(llm.LLMError, match="claude cli failed"):
        await llm.ask_json("p", Settings(_env_file=None, llm_backend="cli"))


# trimmed real Scribe v2 answer shape: words with spacing and audio events between them
SCRIBE_BODY = {"language_code": "uzb", "language_probability": 0.98, "text": "Salom (cough) bugun", "words": [
    {"text": "Salom", "start": 0.12, "end": 0.48, "type": "word", "speaker_id": "speaker_0"},
    {"text": " ", "start": 0.48, "end": 0.55, "type": "spacing", "speaker_id": "speaker_0"},
    {"text": "(cough)", "start": 0.55, "end": 0.9, "type": "audio_event", "speaker_id": "speaker_0"},
    {"text": "bugun", "start": 0.95, "end": 1.3, "type": "word", "speaker_id": "speaker_0"}]}


async def test_scribe_transcribe_sends_the_audio_and_parses_the_answer(tmp_path, monkeypatch):
    seen = {}

    def handler(req: httpx.Request) -> httpx.Response:
        seen["req"], seen["body"] = req, req.read()
        return httpx.Response(200, json=SCRIBE_BODY) if req.headers["xi-api-key"] == "k" else httpx.Response(401)

    real = httpx.AsyncClient
    monkeypatch.setattr(scribe.httpx, "AsyncClient", lambda **kw: real(transport=httpx.MockTransport(handler), **kw))
    audio = tmp_path / "a.wav"
    audio.write_bytes(b"RIFFfake")
    t = await scribe.transcribe(audio, "k", "scribe_v2")
    assert str(seen["req"].url) == scribe.URL and seen["req"].method == "POST"
    for part in (b'name="model_id"\r\n\r\nscribe_v2', b'name="timestamps_granularity"\r\n\r\nword',
                 b'name="tag_audio_events"\r\n\r\ntrue', b"RIFFfake"):
        assert part in seen["body"]
    assert t == {"language": "uzb", "text": "Salom (cough) bugun",
                 "words": [{"w": "Salom", "start": 0.12, "end": 0.48}, {"w": "bugun", "start": 0.95, "end": 1.3}],
                 "events": [{"w": "(cough)", "start": 0.55, "end": 0.9}]}
    with pytest.raises(httpx.HTTPStatusError):
        await scribe.transcribe(audio, "wrong", "scribe_v2")


def test_seed_transcript_found_by_file_hash(tmp_path):
    cfg = Settings(_env_file=None, data_dir=tmp_path)
    src = tmp_path / "source"
    src.write_bytes(b"video bytes")
    assert pipeline.seed_transcript(cfg, src) is None
    (tmp_path / "seeds").mkdir()
    import hashlib
    seed = tmp_path / "seeds" / f"{hashlib.sha256(b'video bytes').hexdigest()}.transcript.json"
    seed.write_text('{"words": []}')
    assert pipeline.seed_transcript(cfg, src) == seed


async def test_render_with_all_silent_audio(tmp_path):
    video = gen_video(tmp_path / "v.mp4", 3)
    audio = gen_audio(tmp_path / "a.wav", "0", 3)
    m = await media.measure_audio(audio, [(0.0, 3.0)])
    assert m["lufs"] < -60  # pipeline then renders without the track's (non-)sound
    dst = tmp_path / "out.mp4"
    await render.render(timeline.build([], 3), [], video, None, dst, 320, 180, "25", FONTS)
    assert probe_durations(dst)["audio"] == pytest.approx(3.0, abs=0.08)
