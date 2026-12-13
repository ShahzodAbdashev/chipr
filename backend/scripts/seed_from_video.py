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

from app.config import Settings
from app.services import whisper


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

    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(copy), "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le",
                    str(wav := a.out / f"{copy.stem}.16k.wav")], check=True)
    transcript = whisper.transcribe(wav, a.model, a.lang)
    wav.unlink()
    words = transcript["words"]
    transcript["source"] = f"faster-whisper {a.model} (dev seed)"
    path = a.out / f"{sha}.transcript.json"
    path.write_text(json.dumps(transcript, ensure_ascii=False, indent=1))
    fix(path)
    print(f"\n{copy} · {len(words)} words · {transcript['language']} · {path.name}")


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def fix(path: Path) -> None:
    t, changed = asyncio.run(whisper.spell_fix(json.loads(path.read_text()), Settings()))
    path.write_text(json.dumps(t, ensure_ascii=False, indent=1))
    out = t["words"]
    print(f"Claude rewrote {changed}/{len(whisper.lines(out))} phrases:")
    for ln in whisper.lines(out):
        print(f"[{out[ln[0]]['start']:5.1f}] " + " ".join(out[i]["w"] for i in ln))


if __name__ == "__main__":
    main()
