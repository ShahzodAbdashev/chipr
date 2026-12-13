"""Local speech-to-text for development: faster-whisper on CPU, then Claude rewrites the phrases into proper Uzbek.
Returns Scribe's shape. Needs the `seed` dependency group (installed by default with `uv sync`)."""
import wave
from functools import cache
from pathlib import Path

import numpy as np

from app.config import Settings
from app.services import llm, planner

FIX = """This is a speech-to-text transcript of an Uzbek video (sometimes mixed with Russian/English). The recognizer is
weak on Uzbek and wrote many phrases phonetically wrong. Each line starts with [time] and numbered words: 12:salom.
Rewrite every line as the speaker most likely said it, in proper Uzbek Latin (oʻ gʻ with ʻ, ʼ for the tutuq belgisi),
English/Russian words as normally written in Uzbek text. Keep fillers (eee, xo'sh, ya'ni), restarts and mistakes:
this is a verbatim transcript, not a cleaned one. Keep about the same length as the original line.
Answer ONLY JSON: {{"lines": {{"<number of the line's first word>": "<rewritten line>"}}}}

{transcript}
"""

# Nudges Whisper to keep fillers verbatim instead of cleaning them away.
PROMPT = "Eee, xo'sh, ya'ni, mana, anaqa... Salom, bugun dars boshlaymiz."


@cache
def _model(name: str):
    from faster_whisper import WhisperModel  # dev-only dependency: production installs without it

    return WhisperModel(name, device="cpu", compute_type="int8")


def transcribe(audio: Path, model: str, lang: str) -> dict:
    """audio: 16 kHz mono 16-bit wav (ingest's audio16k.wav). Blocking, minutes on CPU: run it in a thread."""
    with wave.open(str(audio)) as f:
        pcm = np.frombuffer(f.readframes(f.getnframes()), np.int16).astype(np.float32) / 32768.0
    segments, info = _model(model).transcribe(pcm, language=lang or None, word_timestamps=True, initial_prompt=PROMPT,
                                              vad_filter=False, condition_on_previous_text=False)
    words = [{"w": w.word.strip(), "start": round(w.start, 3), "end": round(w.end, 3)}
             for seg in segments for w in seg.words or [] if w.word.strip()]
    return {"language": info.language, "text": " ".join(w["w"] for w in words), "words": words, "events": [],
            "source": f"faster-whisper {model} (dev)"}


def lines(words: list[dict]) -> list[list[int]]:
    """Same phrase grouping as planner.packed(), as word-number lists."""
    out: list[list[int]] = []
    for i, w in enumerate(words):
        if out and (w["start"] - words[out[-1][-1]]["end"] <= 0.6 and len(out[-1]) < 18):
            out[-1].append(i)
        else:
            out.append([i])
    return out


def respace(old: list[dict], new_text: str) -> list[dict]:
    """New words for one phrase: same count keeps the old timings, else spread by length over the phrase."""
    new = new_text.split()
    if len(new) == len(old):
        return [{**o, "w": n, "asr": o.get("asr", o["w"])} for o, n in zip(old, new, strict=True)]
    a, b = old[0]["start"], old[-1]["end"]
    total = sum(len(n) + 1 for n in new)
    out, t = [], a
    for n in new:
        d = (b - a) * (len(n) + 1) / total
        out.append({"w": n, "start": round(t, 3), "end": round(t + d * 0.92, 3)})
        t += d
    out[0]["asr"] = " ".join(o.get("asr", o["w"]) for o in old)
    return out


async def spell_fix(t: dict, settings: Settings) -> tuple[dict, int]:
    """Claude rewrites Whisper's phrases; Whisper's text stays in "asr". Returns the transcript and phrases changed."""
    words = t["words"]
    answer = await llm.ask_json(FIX.format(transcript=planner.packed(words)), settings)
    fixed = {int(k): v for k, v in (answer.get("lines") or {}).items() if str(k).isdigit() and isinstance(v, str) and v.strip()}
    out, changed = [], 0
    for ln in lines(words):
        old = [words[i] for i in ln]
        if ln[0] in fixed and fixed[ln[0]].split() != [w["w"] for w in old]:
            out += respace(old, fixed[ln[0]])
            changed += 1
        else:
            out += old
    source = t.get("source", "").split(" + ")[0] + " + Claude spelling fix"
    return {**t, "words": out, "text": " ".join(w["w"] for w in out), "source": source}, changed

