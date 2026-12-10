"""Rule-based cuts (pipeline step 5a). Pure functions: no I/O, easy to test.

Every op stays its own reviewable item: overlaps are resolved once, in timeline.compile."""
import re
from dataclasses import dataclass, field, replace

from app.services.media import CAMERA

# Pure vocal fillers, any length ("eeee", "э-э", "hmm", "ммм"): safe to cut automatically. Never a real word:
# a lone "a"/"а"/"e" is a word in English, Russian and Uzbek, so vowels need two letters, and "a" three:
# Uzbek "a-a" / "aa" means "no" (#56), so it is a WORD_FILLER below.
_SOUND = re.compile(r"e{2,}|e+h+m*|e+m+|a{3,}|u+h*m+|u+h+|h+m+|m{2,}|э+|э+м+|м{2,}|а{3,}|ы{2,}")
# Real words that are often fillers: propose only, Claude judges the context. Apostrophe-less, Uzbek Cyrillic and
# new-alphabet spellings too; several words = a phrase matched in sequence.
WORD_FILLERS = {"ya'ni", "yani", "яъни", "xo'sh", "xosh", "xösh", "хўш", "anaqa", "анақа", "haligi", "ҳалиги", "халиги",
                "mana", "мана", "shunaqa", "aa", "аа", "ну", "вот", "короче", "значит", "типа", "like",
                "как бы", "в общем", "это самое", "так сказать", "you know"}
_PHRASES = sorted((tuple(f.split()) for f in WORD_FILLERS), key=len, reverse=True)
# Scribe audio events worth cutting (laughter, applause etc. are kept).
CUT_EVENTS = ("cough", "throat", "sneez", "sniff", "yawn")

_APOS = str.maketrans({"ʻ": "'", "ʼ": "'", "’": "'", "‘": "'", "`": "'"})
_PUNCT = re.compile(r"[^\w']+", re.UNICODE)


def norm(word: str) -> str:
    return _PUNCT.sub("", word.translate(_APOS).lower()).strip("'")


def sound_filler(word: str) -> bool:
    return bool(_SOUND.fullmatch(norm(word)))


@dataclass
class Op:
    kind: str
    start: float
    end: float
    why: str
    confidence: float
    mode: str
    agent: str = "cut"
    params: dict = field(default_factory=dict)
    signals: dict = field(default_factory=dict)  # what the op was based on: logged with the user's decision


def word_span(words: list[dict], i: int, j: int, pad: float = 0.08) -> tuple[float, float]:
    """Source range covering words i..j, padded into the gaps but never into a neighbour word."""
    start, end = words[i]["start"], words[j]["end"]
    prev_end = words[i - 1]["end"] if i > 0 else 0.0
    next_start = words[j + 1]["start"] if j + 1 < len(words) else end + pad
    return max(prev_end, start - pad), min(next_start, end + pad)


def filler_cuts(words: list[dict]) -> list[Op]:
    ops, i = [], 0
    norms = [norm(w["w"]) for w in words]
    while i < len(words):
        if sound_filler(words[i]["w"]):
            a, b = word_span(words, i, i, 0.04)
            ops.append(Op("cut", a, b, f"Filler sound '{words[i]['w']}'", 0.9, "auto",
                          signals={"rule": "filler", "word": norms[i], "i": i}))
            i += 1
            continue
        n = next((len(p) for p in _PHRASES if tuple(norms[i:i + len(p)]) == p), 0)
        if n:
            a, b = word_span(words, i, i + n - 1, 0.04)
            said = " ".join(w["w"] for w in words[i:i + n])
            ops.append(Op("cut", a, b, f"Possible filler word '{said}'", 0.6, "proposed",
                          signals={"rule": "filler_word", "word": " ".join(norms[i:i + n]), "i": i}))
        i += max(n, 1)
    return ops


def word_gaps(words: list[dict], events: list[dict], duration: float, min_s: float) -> list[tuple[float, float]]:
    """Pauses from the transcript (#26): no loudness threshold to get wrong. Filler sounds don't count as speech;
    kept sounds (laughter, applause) do."""
    busy = sorted([(w["start"], w["end"]) for w in words if not sound_filler(w["w"])]
                  + [(e["start"], e["end"]) for e in events if not any(k in e["w"].lower() for k in CUT_EVENTS)])
    out, t = [], 0.0
    for a, b in [*busy, (duration, duration)]:
        if a - t >= min_s:
            out.append((t, a))
        t = max(t, b)
    return out


def event_cuts(events: list[dict]) -> list[Op]:
    return [Op("cut", e["start"], e["end"], f"Sound: {e['w']}", 0.7, "proposed", signals={"rule": "event", "event": e["w"]})
            for e in events if any(k in e["w"].lower() for k in CUT_EVENTS) and e["end"] - e["start"] >= 0.1]


def pause_cuts(silences: list[tuple[float, float]], duration: float, min_s: float, pad: float) -> list[Op]:
    ops = []
    for s, e in silences:
        if e - s < min_s:
            continue
        sig = {"rule": "pause", "silence": round(e - s, 2)}
        if s <= 0.05:  # silence at the very start: cut all of it up to the padding
            ops.append(Op("cut", 0.0, max(0.0, e - pad), f"Silent intro ({e:.1f} s)", 0.95, "auto", signals=sig))
        elif e >= duration - 0.05:
            ops.append(Op("cut", s + pad, duration, f"Silent ending ({e - s:.1f} s)", 0.95, "auto", signals=sig))
        else:
            ops.append(Op("cut", s + pad, e - pad, f"Long pause ({e - s:.1f} s)", 0.9, "auto", signals=sig))
    return ops


def snap_to_words(ops: list[Op], words: list[dict], min_s: float, pad: float) -> list[Op]:
    """Never cut into a word. The silence detector misses quiet words, so a pause cut is split around every real word
    (only filler sounds may go), keeping pad seconds from each; a piece stays if its gap is a long pause on its own.
    Event cuts (coughs) shrink out of the words they overlap."""
    speech = [(w["start"], w["end"]) for w in words if not sound_filler(w["w"])]
    out = []
    for op in ops:
        rule = op.signals.get("rule")
        if rule not in ("pause", "event"):
            out.append(op)
            continue
        p = pad if rule == "pause" else 0.0
        pieces = [(op.start, op.end)]
        for ws, we in speech:
            pieces = [(x, y) for s, e in pieces for x, y in ((s, min(e, ws - p)), (max(s, we + p), e)) if y > x]
        if rule == "event":
            pieces = [max(pieces, key=lambda r: r[1] - r[0])] if pieces else []
        for x, y in pieces:
            if y - x >= (0.1 if rule == "event" else max(0.15, min_s - 2 * pad)):
                out.append(replace(op, start=x, end=y, signals=dict(op.signals)))
    return out


def drop_contained(ops: list[Op]) -> list[Op]:
    """A cut fully inside an automatic cut adds nothing to review: drop it."""
    autos = [o for o in ops if o.kind == "cut" and o.mode == "auto"]
    return [o for o in ops if not any(a is not o and a.start <= o.start and o.end <= a.end for a in autos)]


def moving_cuts(motion: list[float], words: list[dict], faces: list | None = None,
                threshold: float = 0.08, min_s: int = 2) -> list[Op]:
    """Picture changing a lot while nobody speaks = walking around, fixing the camera. Propose, don't apply.
    No face in the whole stretch (but a face elsewhere in the video) = off camera: more sure."""
    spoken = {s for w in words for s in range(int(w["start"]), int(w["end"]) + 1)}
    faces = faces or []
    ops, run = [], []
    for sec, m in enumerate(motion + [0.0]):
        if m >= threshold and sec not in spoken:
            run.append(sec)
            continue
        if len(run) >= min_s:
            peak = max(motion[run[0]: run[-1] + 1])
            off = any(faces) and all(s < len(faces) and not faces[s] for s in run)
            what = "Off camera" if off else "Moving around"
            ops.append(Op("cut", float(run[0]), float(run[-1] + 1), f"{what}, no speech ({len(run)} s)", 0.8 if off else 0.7,
                          "proposed", signals={"rule": "motion", "seconds": len(run), "motion_max": round(peak, 3),
                                               "off_camera": off}))
        run = []
    return ops


REFRAME = 5.0  # % of the width the picture ended up shifted after a camera move: the framing changed


def _camera_runs(camera: list[list[float]], keep) -> list[list[int]]:
    """Runs of consecutive seconds where the camera moved and keep(second) holds."""
    out: list[list[int]] = []
    for sec, c in enumerate(camera):
        if c[0] > CAMERA and keep(sec):
            if out and out[-1][-1] == sec - 1:
                out[-1].append(sec)
            else:
                out.append([sec])
    return out


def camera_cuts(camera: list[list[float]], words: list[dict], ops: list[Op]) -> list[Op]:
    """The whole picture moved (camera bumped, panned, reframed) while nobody speaks: propose a cut, surer the bigger
    the move. A 'moving around' proposal it overlaps becomes this one (one card, the better reason); if automatic
    cuts (a silent intro, a long pause) already remove all but 0.5 s of it, neither card is added."""
    spoken = {s for w in words for s in range(int(w["start"]), int(w["end"]) + 1)}
    autos: list[list[float]] = []  # automatic cuts, overlaps merged
    for x, y in sorted((o.start, o.end) for o in ops if o.kind == "cut" and o.mode == "auto"):
        if autos and x <= autos[-1][1]:
            autos[-1][1] = max(autos[-1][1], y)
        else:
            autos.append([x, y])
    out = list(ops)
    for run in _camera_runs(camera, lambda s: s not in spoken):
        a, b = float(run[0]), float(run[-1] + 1)
        peak = max(camera[s][0] for s in run)
        same = [o for o in out if o.signals.get("rule") == "motion" and o.start < b and a < o.end]
        a, b = min([a, *(o.start for o in same)]), max([b, *(o.end for o in same)])
        out = [o for o in out if o not in same]
        if b - a - sum(max(0.0, min(b, y) - max(a, x)) for x, y in autos) < 0.5:
            continue
        conf = 0.85 if peak >= 4 * CAMERA else 0.75 if peak >= 2 * CAMERA else 0.65
        out.append(Op("cut", a, b, f"Camera moved, no speech ({b - a:.0f} s)", conf, "proposed",
                      signals={"rule": "camera", "seconds": len(run), "camera_max": peak}))
    return out


def reframes(camera: list[list[float]], words: list[dict]) -> list[float]:
    """Seconds where the camera was moved during speech and the framing changed (the picture ended up shifted):
    not cut (the words matter), told in the report."""
    spoken = {s for w in words for s in range(int(w["start"]), int(w["end"]) + 1)}
    return [float(run[0]) for run in _camera_runs(camera, lambda s: True)
            if spoken & set(run) and abs(sum(camera[s][1] for s in run)) + abs(sum(camera[s][2] for s in run)) >= REFRAME]


def stabilize_ops(shaky: list[list[float]], shake: list[float]) -> list[Op]:
    """Shaky hand-held stretches: propose a stabilized render of just those parts (slight zoom hides the borders)."""
    ops = []
    for a, b in shaky:
        peak = max(shake[int(a):int(b)], default=0.0)
        ops.append(Op("stabilize", a, b, f"Stabilize shaky camera (it jumps {peak:.0f}% of the width per frame)", 0.7,
                      "proposed", signals={"rule": "shake", "shake_max": peak}))
    return ops


def plan_rule_cuts(
    silences: list[tuple[float, float]], words: list[dict], duration: float, min_s: float, pad: float,
    motion: list[float] | None = None, events: list[dict] | None = None, faces: list | None = None,
    picture: dict | None = None,
) -> list[Op]:
    """With a transcript, pauses come from word gaps; without one, from the audio's silences."""
    if words:
        silences = word_gaps(words, events or [], duration, min_s)
    ops = pause_cuts(silences, duration, min_s, pad)
    if not words and sum(o.end - o.start for o in ops) > 0.8 * duration:
        ops = []  # "silent" almost everywhere = the level gate misread quiet speech: don't cut the whole video
    if words:
        ops = snap_to_words(ops + event_cuts(events or []), words, min_s, pad) + filler_cuts(words)
        # without a transcript we can't tell "moving" from "talking while gesturing"
        ops = camera_cuts((picture or {}).get("camera", []), words, ops + moving_cuts(motion or [], words, faces))
    ops += stabilize_ops((picture or {}).get("shaky", []), (picture or {}).get("shake", []))
    return sorted(drop_contained(ops), key=lambda o: o.start)
