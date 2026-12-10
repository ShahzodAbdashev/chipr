"""Caption proofreading (#80): one Claude call over the KEPT words, word numbers in and out, like planner.py.

Safe fixes (apostrophes in the video's own style, a capital letter at a sentence start) are applied to the captions;
every other fix is a suggestion the user accepts or rejects in the Captions tab. Only captions change, never cuts."""
import difflib
import re
from collections import Counter

from app.services.planner import _conf, _idx, packed

APOS = "ʻʼ'’‘`"
_ANY_APOS = re.compile(f"[{APOS}]")
_FOLD = str.maketrans({c: "'" for c in APOS})
MAX_LEN = 40          # one caption word
MAX_SHARE = 0.1       # at most one suggestion per 10 kept words (at least 5)
FAR = 0.5             # similarity below this = a different word: only for a high-confidence "misheard" fix
SAFE_WHY = {"apos": "Apostrophe written like in the rest of the video", "cap": "Capital letter at the start of a sentence"}

PROMPT = """You proofread the captions of an educational video (mostly Uzbek Latin, sometimes Russian or English, often
mixed in one sentence). The transcript has a number before every word: 12:salom. Refer to words ONLY by these numbers.

Fix only clear speech-recognition mistakes, one word at a time:
- spelling and orthography (Uzbek Latin: oʻ/gʻ, suffixes like -da/-dagi/-ni on loan words: YouTube'da)
- a word that was clearly misheard, judged from the context: say "misheard" in why
- names and terms written the same way everywhere in the video
Never rewrite the speaker's style or grammar, never translate Russian or English words (they are said that way on
purpose), never join or split words, never fix punctuation alone. Keep the word's punctuation. When unsure, leave the
word out, or use a low confidence. Write why in short plain English (quote words, never cite numbers).

Answer ONLY JSON:
{{"fixes": [{{"i": <word>, "w": "<corrected word>", "why": "<short>", "confidence": 0-1}}]}}

TRANSCRIPT:
{transcript}
"""


def prompt(words: list[dict], keep: set[int]) -> str:
    return PROMPT.format(transcript=packed(words, keep))


def style(words: list[dict]) -> tuple[str, str]:
    """The apostrophe this video uses most after o/g (oʻ gʻ) and elsewhere (YouTube'da, ta'lim). Default '."""
    og: Counter[str] = Counter()
    other: Counter[str] = Counter()
    for w in words:
        for m in _ANY_APOS.finditer(w["w"]):
            (og if m.start() and w["w"][m.start() - 1] in "OoGg" else other)[m.group()] += 1
    return (og.most_common(1) or [("'", 0)])[0][0], (other.most_common(1) or [("'", 0)])[0][0]


def apos(text: str, st: tuple[str, str]) -> str:
    return _ANY_APOS.sub(lambda m: st[0] if m.start() and text[m.start() - 1] in "OoGg" else st[1], text)


def starts_sentence(words: list[dict], i: int) -> bool:
    return i == 0 or words[i - 1]["w"].rstrip()[-1:] in ".?!"


def _cap(s: str) -> str:
    return s[:1].upper() + s[1:]


def is_safe(orig: str, new: str, sentence_start: bool) -> bool:
    """Only apostrophes differ, or the first letter became a capital at a sentence start."""
    a, b = orig.translate(_FOLD), new.translate(_FOLD)
    return b == a or (sentence_start and b == _cap(a))


def safe_fixes(words: list[dict], keep: set[int]) -> dict[int, dict]:
    """Code-only fixes, no AI: apostrophes in the video's style, capital letter at a sentence start."""
    st, out = style(words), {}
    for i in sorted(keep):
        w = words[i]["w"]
        new = apos(w, st)
        why = SAFE_WHY["apos"] if new != w else ""
        if starts_sentence(words, i) and _cap(new) != new:
            new, why = _cap(new), SAFE_WHY["cap"]
        if new != w:
            out[i] = {"w": new, "orig": w, "why": why}
    return out


def fixes(answer: dict, words: list[dict], keep: set[int]) -> tuple[dict[int, dict], dict[int, dict]]:
    """Claude's fixes, validated: (safe ones to apply, suggestions {i: {w, orig, why, confidence}}).
    Refused: a word number that is out of range or cut, an empty / too long / multi-word answer, no change, and a
    different word (similarity < FAR) unless confidence >= 0.8 and why says it was misheard. Capped, most sure first."""
    st, n, out = style(words), len(words), {}
    items: list = answer["fixes"] if isinstance(answer.get("fixes"), list) else []
    for f in items:
        if not isinstance(f, dict) or not isinstance(f.get("w"), str):
            continue
        i = _idx(f.get("i"), n)
        if i is None or i not in keep or i in out:
            continue
        orig, w = words[i]["w"], apos(f["w"].strip(), st)
        if not w or len(w) > MAX_LEN or any(c.isspace() for c in w) or w == orig:
            continue
        conf, why = _conf(f), str(f.get("why", "")).strip()[:160]
        similar = difflib.SequenceMatcher(None, orig.translate(_FOLD).lower(), w.translate(_FOLD).lower()).ratio()
        if similar < FAR and not (conf >= 0.8 and "mishear" in why.lower()):
            continue
        out[i] = {"w": w, "orig": orig, "why": why or "AI proofreading", "confidence": conf}
    cap = max(5, int(len(keep) * MAX_SHARE))
    best = sorted(out, key=lambda i: -out[i]["confidence"])[:cap]
    safe = {i: {k: out[i][k] for k in ("w", "orig", "why")} for i in best
            if is_safe(out[i]["orig"], out[i]["w"], starts_sentence(words, i))}
    return safe, {i: out[i] for i in sorted(best) if i not in safe}
