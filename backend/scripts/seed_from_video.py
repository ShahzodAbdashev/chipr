"""Development seed from a real video: transcribe it once with local Whisper (CPU), save it next to a copy.

    .venv/bin/python scripts/seed_from_video.py ~/Downloads/lesson.mp4 [--model large-v3] [--lang uz]

Writes data/seeds/<name>.mp4 + data/seeds/<sha256>.transcript.json (Scribe's shape). Upload the copy in the UI: with no
ELEVENLABS_API_KEY the pipeline finds the transcript by file hash. Whisper is weak on Uzbek: read the printed
transcript and fix words in the JSON by hand if needed (keep start/end).

    --fix-only   skip Whisper, only let Claude (LLM_BACKEND, cli in dev) rewrite the saved transcript phrase by phrase.
                 Same word count keeps Whisper's timings; otherwise the phrase's span is shared by word length.
                 Whisper's text is kept as "asr" for review. Run it on a fresh Whisper transcript."""
import argparse
import asyncio
import hashlib
import json
import shutil
import subprocess
from pathlib import Path

import numpy as np
from faster_whisper import WhisperModel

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


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("video", type=Path)
    ap.add_argument("--model", default="large-v3")
    ap.add_argument("--lang", default="uz")
    ap.add_argument("--out", type=Path, default=Path("data/seeds"))
    ap.add_argument("--fix-only", action="store_true")
    a = ap.parse_args()
    if a.fix_only:
        fix(a.out / f"{sha256(a.video)}.transcript.json")
        return

    a.out.mkdir(parents=True, exist_ok=True)
    copy = a.out / a.video.name
    if copy.resolve() != a.video.resolve():
        shutil.copyfile(a.video, copy)
    sha = sha256(copy)

    model = WhisperModel(a.model, device="cpu", compute_type="int8")
    # decode with ffmpeg (faster-whisper's own PyAV loader breaks on newer av releases)
    pcm = subprocess.run(["ffmpeg", "-v", "error", "-i", str(copy), "-f", "s16le", "-ac", "1", "-ar", "16000", "-"],
                         check=True, capture_output=True).stdout
    audio = np.frombuffer(pcm, np.int16).astype(np.float32) / 32768.0
    segments, info = model.transcribe(audio, language=a.lang, word_timestamps=True, initial_prompt=PROMPT,
                                      vad_filter=False, condition_on_previous_text=False)
    words, lines = [], []
    for seg in segments:
        lines.append(f"[{seg.start:6.1f}-{seg.end:6.1f}] {seg.text.strip()}")
        print(lines[-1], flush=True)
        words += [{"w": w.word.strip(), "start": round(w.start, 3), "end": round(w.end, 3)} for w in seg.words or [] if w.word.strip()]

    transcript = {"language": info.language, "text": " ".join(w["w"] for w in words), "words": words, "events": [],
                  "source": f"faster-whisper {a.model} (dev seed)"}
    path = a.out / f"{sha}.transcript.json"
    path.write_text(json.dumps(transcript, ensure_ascii=False, indent=1))
    (a.out / f"{copy.stem}.txt").write_text("\n".join(lines) + "\n")
    fix(path)
    print(f"\n{copy} · {len(words)} words · {info.language} ({info.language_probability:.2f}) · {path.name}")


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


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


def fix(path: Path) -> None:
    t = json.loads(path.read_text())
    words = t["words"]
    answer = asyncio.run(llm.ask_json(FIX.format(transcript=planner.packed(words)), Settings()))
    fixed = {int(k): v for k, v in (answer.get("lines") or {}).items() if str(k).isdigit() and isinstance(v, str) and v.strip()}
    out, changed = [], 0
    for ln in lines(words):
        old = [words[i] for i in ln]
        if ln[0] in fixed and fixed[ln[0]].split() != [w["w"] for w in old]:
            out += respace(old, fixed[ln[0]])
            changed += 1
        else:
            out += old
    t["words"], t["text"] = out, " ".join(w["w"] for w in out)
    t["source"] = t.get("source", "").split(" + ")[0] + " + Claude spelling fix"
    path.write_text(json.dumps(t, ensure_ascii=False, indent=1))
    print(f"Claude rewrote {changed}/{len(lines(words))} phrases:")
    for ln in lines(out):
        print(f"[{out[ln[0]]['start']:5.1f}] " + " ".join(out[i]["w"] for i in ln))


if __name__ == "__main__":
    main()
