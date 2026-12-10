"""Animation templates + captions, rendered as one ASS subtitle file (burned in by ffmpeg/libass).

TEMPLATES is the only list of animation kinds: the planner prompt, the validator and the renderer all read it.
Claude picks a template and fills its slots; it never designs the animation itself."""
from dataclasses import dataclass
from itertools import pairwise

from app.services.rules import norm, sound_filler
from app.services.timeline import Timeline

ACCENT = "&H00FB9C3F&"  # #3F9CFB (ASS colours are BGR)
YELLOW = "&H0045D6FF&"  # #FFD645
WHITE = "&H00FFFFFF&"
# caption style (#81), the captions op's params; the first value of each is the default (today's look)
CAPTION_STYLE = {"highlight": ("blue", "yellow", "white", "none"), "size": ("m", "s", "l"),
                 "position": ("bottom", "lower", "top")}
HIGHLIGHT = {"blue": ACCENT, "yellow": YELLOW, "white": WHITE, "none": WHITE}
GREY = "&H00A0A0A0&"  # highlight "white": the other words of the line are grey, the spoken one white
CAP_SIZE = {"s": .045, "m": .055, "l": .068}  # share of the frame height


@dataclass(frozen=True)
class Template:
    when: str
    slots: dict  # name -> ("str", max_len) | ("list", min_n, max_n, max_len) | ("num", lo, hi)
    min_s: float
    max_s: float


TEMPLATES: dict[str, Template] = {
    "title": Template("the main topic or a new chapter starts", {"text": ("str", 32)}, 1.5, 4),
    "term": Template("a new term is introduced and explained", {"term": ("str", 30), "definition": ("str", 80)}, 3, 6),
    "steps": Template("the speaker lists steps or several points",
                      {"heading": ("str", 32), "items": ("list", 2, 5, 42)}, 4, 12),
    "compare": Template("two things are compared", {"a": ("str", 22), "b": ("str", 22),
                        "a_items": ("list", 1, 3, 30), "b_items": ("list", 1, 3, 30)}, 4, 10),
    "number": Template("an important number or statistic is said", {"value": ("str", 12), "label": ("str", 40)}, 2, 4),
    "flow": Template("a process, or a cause -> effect chain", {"nodes": ("list", 2, 4, 18)}, 3, 8),
    "note": Template("the speaker forgot or skipped something (see NOTES), or an important warning",
                     {"text": ("str", 90)}, 3, 6),
    "recap": Template("the end of the lesson: the key takeaways", {"heading": ("str", 32), "points": ("list", 2, 4, 50)}, 5, 10),
    "emphasis": Template("a strong or key statement: punch-in zoom + highlighted caption words",
                         {"zoom": ("num", 1.05, 1.2), "words": ("list", 1, 3, 20)}, 1, 5),
}


def clean_params(kind: str, params: dict) -> dict | None:
    """Template params checked against the slots; None if anything required is missing."""
    out: dict = {}
    for name, spec in TEMPLATES[kind].slots.items():
        v = params.get(name)
        if spec[0] == "str":
            if not isinstance(v, str) or not v.strip():
                return None
            out[name] = v.strip()[: spec[1]]
        elif spec[0] == "list":
            if not isinstance(v, list):
                return None
            items = [str(x).strip()[: spec[3]] for x in v if str(x).strip()][: spec[2]]
            if len(items) < spec[1]:
                return None
            out[name] = items
        else:
            try:
                out[name] = min(spec[2], max(spec[1], float(v)))  # type: ignore[arg-type]  # None: TypeError below
            except (TypeError, ValueError):
                return None
    return out


def prompt_catalogue() -> str:
    def slot(spec: tuple) -> str:
        return {"str": lambda: f"text<={spec[1]}", "list": lambda: f"[{spec[1]}-{spec[2]} texts<={spec[3]}]",
                "num": lambda: f"{spec[1]}-{spec[2]}"}[spec[0]]()
    return "\n".join(
        f'- "{k}": {t.when}. params {{{", ".join(f"{n}: {slot(s)}" for n, s in t.slots.items())}}}; {t.min_s:g}-{t.max_s:g} s'
        for k, t in TEMPLATES.items()
    )


# ---------- ASS ----------

def _ts(t: float) -> str:
    cs = max(0, round(t * 100))
    return f"{cs // 360000}:{cs // 6000 % 60:02d}:{cs // 100 % 60:02d}.{cs % 100:02d}"


def text(s: str) -> str:
    """Display text: Manrope has no ʻ/ʼ (U+02BB/02BC), so use ‘ ’; braces and backslashes would start ASS tags."""
    return s.replace("ʻ", "‘").replace("ʼ", "’").replace("{", "(").replace("}", ")").replace("\\", "/")


def _ev(t0: float, t1: float, style: str, body: str, layer: int = 1) -> str:
    return f"Dialogue: {layer},{_ts(t0)},{_ts(t1)},{style},,0,0,0,,{body}"


def _dim(t0: float, t1: float, w: int, h: int, right: int | None = None) -> list[str]:
    """Darken the frame so the card reads on any picture. With `right`: only the left part, fading out to `right`."""
    def box(x0: int, x1: int, alpha: int) -> str:
        return _ev(t0, t1, "Card", rf"{{\an7\pos(0,0)\p1\bord0\shad0\1c&H000000&\1a&H{alpha:02X}&\fad(200,200)}}"
                   rf"m {x0} 0 l {x1} 0 {x1} {h} {x0} {h}", 0)
    if right is None:
        return [box(0, w, 0x50)]
    solid, steps = int(right * .7), 8
    edges = [solid + (right - solid) * k // steps for k in range(steps + 1)]
    return [box(0, solid, 0x50)] + [box(a, b, 0x50 + (0xFF - 0x50) * (k + 1) // (steps + 1))
                                     for k, (a, b) in enumerate(pairwise(edges))]


def _list(t0, t1, w, h, heading, items, numbered=True) -> list[str]:
    # 16:9: left half next to a centred speaker. 9:16 has no free side: dim the whole frame, the list is a slide.
    x = int(w * .05)
    evs = [*_dim(t0, t1, w, h, None if h > w else int(w * .5)),
           _ev(t0, t1, "Accent", rf"{{\an4\move({x - 30},{int(h * .2)},{x},{int(h * .2)},0,200)\fad(150,200)}}{text(heading)}")]
    step = (t1 - t0) * 0.7 / len(items)
    for k, it in enumerate(items):
        y = int(h * (.34 + k * .1))
        a = t0 + 0.3 + k * step
        lead = f"{k + 1}.  " if numbered else "•  "
        evs.append(_ev(a, t1, "Card", rf"{{\an4\move({x - 30},{y},{x},{y},0,200)\fs{int(h * .042)}\fad(200,200)}}{lead}{text(it)}"))
    return evs


def _render(kind: str, p: dict, t0: float, t1: float, w: int, h: int) -> list[str]:
    cx = w // 2
    pop = r"\fscx70\fscy70\t(0,180,\fscx100\fscy100)\fad(120,250)"
    if kind == "title":
        return [_ev(t0, t1, "Accent", rf"{{\an5\pos({cx},{int(h * .3)}){pop}}}{text(p['text'])}")]
    if kind == "term":
        x = int(w * .05)
        return [_ev(t0, t1, "Accent", rf"{{\an1\move({x - 40},{int(h * .66)},{x},{int(h * .66)},0,200)\fad(150,250)}}{text(p['term'])}"),
                _ev(t0 + .25, t1, "Card", rf"{{\an7\pos({x},{int(h * .69)})\fs{int(h * .04)}\fad(200,250)}}{text(p['definition'])}")]
    if kind in ("steps", "recap"):
        return _list(t0, t1, w, h, p["heading"], p["items" if kind == "steps" else "points"], kind == "steps")
    if kind == "compare":
        evs = _dim(t0, t1, w, h)
        for col, x in (("a", int(w * .3)), ("b", int(w * .7))):
            evs.append(_ev(t0, t1, "Accent", rf"{{\an5\pos({x},{int(h * .25)})\fad(150,200)}}{text(p[col])}"))
            for k, it in enumerate(p[f"{col}_items"]):
                a = t0 + 0.4 + k * 0.5 + (0.25 if col == "b" else 0)
                evs.append(_ev(a, t1, "Card", rf"{{\an5\pos({x},{int(h * (.4 + k * .11))})\fad(200,200)}}{text(it)}"))
        evs.append(_ev(t0, t1, "Card", rf"{{\an5\pos({cx},{int(h * .25)})\bord0\fad(150,200)}}vs"))
        return evs
    if kind == "number":
        return [_ev(t0, t1, "Big", rf"{{\an5\pos({cx},{int(h * .38)}){pop}}}{text(p['value'])}"),
                _ev(t0 + .2, t1, "Card", rf"{{\an5\pos({cx},{int(h * .52)})\fad(200,250)}}{text(p['label'])}")]
    if kind == "flow":
        n = len(p["nodes"])
        evs = _dim(t0, t1, w, h)
        step = (t1 - t0) * 0.6 / n
        for k, node in enumerate(p["nodes"]):
            x = int(w * (k + .5) / n)
            a = t0 + 0.2 + k * step
            evs.append(_ev(a, t1, "Card", rf"{{\an5\pos({x},{h // 2}){pop}}}{text(node)}"))
            if k:
                evs.append(_ev(a, t1, "Arrow", rf"{{\an5\pos({int(w * k / n)},{h // 2})\fad(150,200)}}→"))
        return evs
    if kind == "note":
        return [_ev(t0, t1, "Card", rf"{{\an8\move({cx},{int(h * .02)},{cx},{int(h * .06)},0,200)\fad(200,250)\3c{ACCENT}}}{text(p['text'])}")]
    return []  # emphasis: zoom is in the timeline, highlighted words in the captions


def caption_style(params: dict) -> dict:
    """Highlight / size / position with the defaults filled in; unknown values fall back to the default."""
    return {k: params.get(k) if params.get(k) in vals else vals[0] for k, vals in CAPTION_STYLE.items()}


def _header(w: int, h: int, cap: dict | None = None) -> str:
    cap = caption_style(cap or {})
    def style(name, size, colour, outline_colour, border_style, outline, align=5, margin_v=0):
        return (f"Style: {name},Manrope,{size},{colour},{colour},{outline_colour},&H00000000,-1,0,0,0,100,100,0,0,"
                f"{border_style},{outline},0,{align},{int(w * .06)},{int(w * .06)},{margin_v},1")
    return "\n".join([
        "[Script Info]", "ScriptType: v4.00+", f"PlayResX: {w}", f"PlayResY: {h}", "WrapStyle: 0",
        "ScaledBorderAndShadow: yes", "", "[V4+ Styles]",
        ("Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, "
         "Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, "
         "MarginR, MarginV, Encoding"),
        style("Cap", int(h * CAP_SIZE[cap["size"]]), WHITE, "&H00141414&", 1, max(3, h // 150),
              8 if cap["position"] == "top" else 2, int(h * (.2 if cap["position"] == "lower" else .07))),
        style("Card", int(h * .05), WHITE, "&H30141414&", 3, max(6, h // 70)),
        style("Accent", int(h * .065), WHITE, f"&H00{ACCENT[4:10]}&", 3, max(8, h // 60)),
        style("Big", int(h * .16), ACCENT, "&H00141414&", 1, max(3, h // 180)),
        style("Arrow", int(h * .07), ACCENT, "&H00141414&", 1, 0),
        "", "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ])


def caption_lines(tl: Timeline, words: list[dict]) -> list[list[tuple[str, float, float, int]]]:
    """Kept words in output time, grouped into short caption lines. The last item: the word's transcript index."""
    kept = []
    for n, w in enumerate(words):
        if sound_filler(w["w"]):
            continue
        mid = (w["start"] + w["end"]) / 2
        if not any(s.start <= mid < s.end for s in tl.segs):
            continue  # this word was cut
        span = tl.span(w["start"], w["end"])
        if span:
            kept.append((w["w"], span[0], span[1], w.get("i", n)))
    lines: list[list[tuple[str, float, float, int]]] = []
    for wd in kept:
        cur = lines[-1] if lines else None
        if (cur is None or len(cur) >= 7 or wd[1] - cur[-1][2] > 0.5 or wd[2] - cur[0][1] > 3.0
                or sum(len(x[0]) + 1 for x in cur) + len(wd[0]) > 42):
            lines.append([wd])
        else:
            cur.append(wd)
    return lines


def build_ass(tl: Timeline, words: list[dict], w: int, h: int) -> str:
    evs: list[str] = []
    for o in tl.overlays:
        span = tl.span(o.start, o.end)
        if span:
            evs += _render(o.kind, o.params, span[0], span[1], w, h)
    if tl.captions:
        cap = caption_style(tl.caption_style)
        current = HIGHLIGHT[cap["highlight"]]
        strong_c = ACCENT if cap["highlight"] == "yellow" else YELLOW  # emphasis words stay apart from the current one
        rest = GREY if cap["highlight"] == "white" else WHITE
        emph = [(tl.span(a, b), {norm(x) for x in ws}) for a, b, ws in tl.emphasis]
        lines = caption_lines(tl, words)
        for n, line in enumerate(lines):
            # the last word lingers 0.15 s, but never into the next line: two lines would stack on screen (#27)
            last = min(line[-1][2] + 0.15, lines[n + 1][0][1] if n + 1 < len(lines) else float("inf"))
            for k, (_, a, *_) in enumerate(line):
                b = line[k + 1][1] if k + 1 < len(line) else last
                parts = []
                for j, (word, wa, *_) in enumerate(line):
                    strong = any(s and s[0] <= wa < s[1] and norm(word) in ws for s, ws in emph)
                    colour = current if j == k else strong_c if strong else rest
                    parts.append(rf"{{\1c{colour}}}{text(word)}")
                evs.append(_ev(a, b, "Cap", " ".join(parts), 2))
    return _header(w, h, tl.caption_style) + "\n" + "\n".join(evs) + "\n"


def build_srt(tl: Timeline, words: list[dict]) -> str:
    def ts(t: float) -> str:
        ms = round(t * 1000)
        return f"{ms // 3600000:02d}:{ms // 60000 % 60:02d}:{ms // 1000 % 60:02d},{ms % 1000:03d}"
    return "\n".join(f"{i}\n{ts(line[0][1])} --> {ts(line[-1][2])}\n{' '.join(x[0] for x in line)}\n"
                     for i, line in enumerate(caption_lines(tl, words), 1))
