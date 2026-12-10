"""Edit ops -> the edited video. The only place that resolves overlaps and maps source time to output time.

Pure: the renderer, the API and the tests all go through build()."""
from collections.abc import Sequence
from dataclasses import dataclass, field
from itertools import pairwise
from typing import Protocol

MIN_SEG = 0.04  # one frame at 25 fps


class OpLike(Protocol):
    kind: str
    start: float
    end: float
    params: dict
    mode: str
    decision: str | None


def active(op: OpLike) -> bool:
    return op.decision == "keep" or (op.mode == "auto" and op.decision != "undo")


@dataclass
class Seg:
    start: float  # source seconds
    end: float
    rate: float = 1.0
    zoom: float = 1.0
    fps: float = 0.0  # > 0: the render makes whole frames, so the output length is rounded to them too
    stab: bool = False  # stabilize this piece (shaky camera)

    @property
    def out_len(self) -> float:
        d = (self.end - self.start) / self.rate
        return round(d * self.fps) / self.fps if self.fps else d


@dataclass
class Timeline:
    segs: list[Seg]
    overlays: list[OpLike] = field(default_factory=list)  # active template ops, still in source time
    voice: dict | None = None  # params of the active voice cleanup op
    captions: bool = False
    caption_style: dict = field(default_factory=dict)  # params of the captions op: highlight, size, position (#81)
    emphasis: list[tuple[float, float, list[str]]] = field(default_factory=list)  # source range + words to highlight

    @property
    def duration(self) -> float:
        return sum(s.out_len for s in self.segs)

    def to_out(self, t: float, snap: str = "next") -> float | None:
        """Source second -> output second. Inside a cut: jump to the next kept frame (or the previous one)."""
        acc = 0.0
        prev_end = None
        for s in self.segs:
            if t < s.start:
                if snap == "next":
                    return acc
                return prev_end
            if t < s.end:
                return acc + min((t - s.start) / s.rate, s.out_len)
            acc += s.out_len
            prev_end = acc
        return prev_end if snap == "prev" else None

    def to_src(self, t: float) -> float | None:
        """Output second -> source second, None past the end."""
        acc = 0.0
        for s in self.segs:
            if t <= acc + s.out_len:
                return min(s.end, s.start + (t - acc) * s.rate)
            acc += s.out_len
        return None

    def span(self, a: float, b: float) -> tuple[float, float] | None:
        """Output range for source range a..b, or None if all of it was cut."""
        oa, ob = self.to_out(a, "next"), self.to_out(b, "prev")
        if oa is None or ob is None or ob - oa < MIN_SEG:
            return None
        return oa, ob


def _union(ranges: list[tuple[float, float]]) -> list[tuple[float, float]]:
    out: list[tuple[float, float]] = []
    for a, b in sorted(ranges):
        if out and a <= out[-1][1]:
            out[-1] = (out[-1][0], max(out[-1][1], b))
        else:
            out.append((a, b))
    return out


def build(ops: Sequence[OpLike], duration: float, overlay_kinds: frozenset[str] = frozenset(), fps: float = 0.0) -> Timeline:
    """fps: the frame rate the render will use. Each piece is whole frames there, so output times count them the same way."""
    on = [o for o in ops if active(o)]
    cuts = _union([(max(0.0, o.start), min(duration, o.end)) for o in on if o.kind == "cut"])
    speeds = [(o.start, o.end, float(o.params.get("rate", 1.0))) for o in on if o.kind == "speed"]
    zooms = [(o.start, o.end, float(o.params.get("zoom", 1.0))) for o in on if o.kind in ("reframe", "emphasis")]
    stabs = [(o.start, o.end, 1.0) for o in on if o.kind == "stabilize"]

    kept, t = [], 0.0
    for a, b in cuts:
        if a > t:
            kept.append((t, a))
        t = max(t, b)
    if t < duration:
        kept.append((t, duration))

    marks = sorted({x for a, b, _ in speeds + zooms + stabs for x in (a, b)})
    segs: list[Seg] = []
    for a, b in kept:
        cuts_at = [a] + [m for m in marks if a < m < b] + [b]
        for x, y in pairwise(cuts_at):
            if y - x < MIN_SEG:
                continue
            mid = (x + y) / 2
            rate = max([r for s, e, r in speeds if s <= mid < e], default=1.0)
            zoom = max([z for s, e, z in zooms if s <= mid < e], default=1.0)
            seg = Seg(x, y, min(2.0, max(1.0, rate)), min(1.5, max(1.0, zoom)), fps, any(s <= mid < e for s, e, _ in stabs))
            if seg.out_len > 0:
                segs.append(seg)

    voice = next((o.params for o in on if o.kind == "voice"), None)
    return Timeline(
        segs=segs,
        overlays=sorted([o for o in on if o.kind in overlay_kinds], key=lambda o: o.start),
        voice=voice,
        captions=any(o.kind == "captions" for o in on),
        caption_style=next((dict(o.params) for o in on if o.kind == "captions"), {}),
        emphasis=[(o.start, o.end, list(o.params.get("words", []))) for o in on if o.kind == "emphasis"],
    )
