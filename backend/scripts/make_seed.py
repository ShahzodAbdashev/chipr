"""Development seed: a short synthetic Uzbek lesson + its exact transcript, so the AI steps run without Scribe.

    .venv/bin/python scripts/make_seed.py      # writes data/seeds/lesson.mp4 + data/seeds/<sha256>.transcript.json

Upload data/seeds/lesson.mp4 in the UI: with no ELEVENLABS_API_KEY the pipeline finds the transcript by file hash.
The voice is ffmpeg's English flite voice reading Uzbek words: it sounds robotic, but every word sits exactly
where the transcript says, because we place each word ourselves."""
import hashlib
import json
import subprocess
import sys
import tempfile
from pathlib import Path

# (text, pause after in seconds). Covers every case the cleanup + enhance steps handle.
SCRIPT = [
    ("Kamera yozyaptimi? Ha, yaxshi.", 0.9),                                    # pre-roll talk
    ("Salom do'stlar.", 0.3),
    ("eee", 0.3),                                                               # filler sound
    ("Bugun biz", 0.5),                                                         # restart...
    ("bugun biz Go tilida REST API yozamiz.", 1.6),                             # ...and the good take, long pause
    ("API bu dasturlar bir biri bilan gaplashadigan interfeys.", 0.4),          # term
    ("Buning uchun uchta qadam bor: birinchi router, ikkinchi handler, uchinchi server.", 0.4),  # steps
    ("ya'ni", 0.2),                                                             # filler word, context decides
    ("har bir so'rov avval routerga keladi, keyin handlerga, keyin javob qaytadi.", 0.4),  # flow
    ("Go bu ishni besh... yo'q, olti marta tezroq qiladi.", 1.2),               # correction + number
    ("Aytgancha, oldin aytishni unutdim: Go bir nuqta yigirma ikki versiyasi kerak.", 0.4),  # forgotten point
    ("Xullas, bugun router, handler va serverni o'rgandik.", 0.3),              # recap
    ("Ko'rganingiz uchun rahmat.", 0.0),
]
INTRO, OUTRO, WORD_GAP, RATE = 2.0, 2.0, 0.07, 48000


def run(*args: str) -> str:
    return subprocess.run(args, check=True, capture_output=True, text=True).stdout


def duration(path: Path) -> float:
    return float(run("ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)))


def main(out_dir: Path) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        t_dir, words, t = Path(tmp), [], INTRO
        parts: list[Path] = []

        def silence(sec: float) -> None:
            p = t_dir / f"{len(parts):04d}.wav"
            run("ffmpeg", "-v", "error", "-f", "lavfi", "-i", f"anullsrc=r={RATE}:cl=mono", "-t", f"{sec:.3f}", str(p))
            parts.append(p)

        silence(INTRO)
        for sentence, pause in SCRIPT:
            for w in sentence.split():
                txt = t_dir / "w.txt"
                txt.write_text(w.strip(".,:?!") or w)
                p = t_dir / f"{len(parts):04d}.wav"
                run("ffmpeg", "-v", "error", "-f", "lavfi", "-i", f"flite=textfile={txt}:voice=slt",
                    "-af", f"silenceremove=start_periods=1:start_threshold=-50dB,areverse,"
                    f"silenceremove=start_periods=1:start_threshold=-50dB,areverse,aresample={RATE}", "-ac", "1", str(p))
                d = duration(p)
                parts.append(p)
                words.append({"w": w, "start": round(t, 3), "end": round(t + d, 3)})
                t += d
                silence(WORD_GAP)
                t += WORD_GAP
            if pause:
                silence(pause)
                t += pause
        silence(OUTRO)
        t += OUTRO

        (t_dir / "list.txt").write_text("".join(f"file '{p.name}'\n" for p in parts))
        audio = t_dir / "voice.wav"
        run("ffmpeg", "-v", "error", "-f", "concat", "-safe", "0", "-i", str(t_dir / "list.txt"), "-c", "copy", str(audio))
        video = out_dir / "lesson.mp4"
        run("ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", f"testsrc2=size=1280x720:rate=25:duration={t:.3f}",
            "-i", str(audio), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(video))

    sha = hashlib.sha256(video.read_bytes()).hexdigest()
    transcript = {"language": "uzb", "text": " ".join(s for s, _ in SCRIPT), "words": words, "events": []}
    (out_dir / f"{sha}.transcript.json").write_text(json.dumps(transcript, ensure_ascii=False, indent=1))
    print(f"{video} · {t:.1f} s · {len(words)} words · seed {sha[:12]}")


if __name__ == "__main__":
    main(Path(sys.argv[1]) if len(sys.argv) > 1 else Path("data/seeds"))
