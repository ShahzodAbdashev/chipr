"""Rule-based cuts (pipeline step 5a). Pure functions: no I/O, easy to test.

Every op stays its own reviewable item: overlaps are resolved once, in timeline.compile."""
import re
from dataclasses import dataclass, field, replace

# Pure vocal fillers: safe to cut automatically.
SOUND_FILLERS = {"eee", "ee", "eh", "ehh", "ehm", "em", "mmm", "mm", "umm", "um", "uh", "uhm", "aaa", "aa", "ээ", "эээ", "ммм", "мм"}
# Real words that are often fillers: propose only, Claude judges the context.
WORD_FILLERS = {"ya'ni", "xo'sh", "anaqa", "mana", "shunaqa", "ну", "вот", "короче", "значит", "типа", "like"}
# Scribe audio events worth cutting (laughter, applause etc. are kept).
CUT_EVENTS = ("cough", "throat", "sneez", "sniff", "yawn")

_APOS = str.maketrans({"ʻ": "'", "ʼ": "'", "’": "'", "‘": "'", "`": "'"})
_PUNCT = re.compile(r"[^\w']+", re.UNICODE)


def norm(word: str) -> str:
    return _PUNCT.sub("", word.translate(_APOS).lower()).strip("'")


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
    ops = []
    for i, w in enumerate(words):
        n = norm(w["w"])
        if n in SOUND_FILLERS:
            a, b = word_span(words, i, i, 0.04)
            ops.append(Op("cut", a, b, f"Filler sound '{w['w']}'", 0.9, "auto", signals={"rule": "filler", "word": n, "i": i}))
        elif n in WORD_FILLERS:
            a, b = word_span(words, i, i, 0.04)
            ops.append(Op("cut", a, b, f"Possible filler word '{w['w']}'", 0.6, "proposed",
                          signals={"rule": "filler_word", "word": n, "i": i}))
    return ops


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
    speech = [(w["start"], w["end"]) for w in words if norm(w["w"]) not in SOUND_FILLERS]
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


def plan_rule_cuts(
    silences: list[tuple[float, float]], words: list[dict], duration: float, min_s: float, pad: float,
    motion: list[float] | None = None, events: list[dict] | None = None, faces: list | None = None,
) -> list[Op]:
    ops = pause_cuts(silences, duration, min_s, pad)
    if words:
        ops = snap_to_words(ops + event_cuts(events or []), words, min_s, pad) + filler_cuts(words)
        # without a transcript we can't tell "moving" from "talking while gesturing"
        ops += moving_cuts(motion or [], words, faces)
    return sorted(drop_contained(ops), key=lambda o: o.start)
