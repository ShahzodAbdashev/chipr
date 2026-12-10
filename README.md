# chipr · AI video editor for lessons

Upload one raw video. chipr listens and watches, cuts what should go, explains the important moments visually,
cleans the voice, and gives you a draft to review edit by edit. Then export.

Built for Uzbek-language lessons and talks (talking head, screen recording, or both); Russian and English also appear,
often mixed in one video.

## What it does

| Step | How |
|---|---|
| Transcript | ElevenLabs Scribe (words, timestamps, fillers kept, coughs as events) |
| Pauses, dead air, silent intro/ending | ffmpeg silence detection, snapped to word edges |
| Fillers (eee, ya'ni, xo'sh, вот) | word list; Claude decides from context for real words |
| Restarts, repeated takes, self-corrections, pre-roll talk, asides | Claude on a word-numbered transcript |
| Forgot to say something | report note + optional on-screen note card |
| Moving around, no speech | frame motion + no speech, proposed |
| Voice | measure noise, 50 Hz hum, clipping, loudness; fix only what was found; −16 LUFS |
| Visual explanations | 9 templates (title, term, steps, compare, number, flow, note, recap, emphasis zoom), max 2 per minute |
| Captions | burned in, spoken word highlighted, `.srt` export |
| Report | quality score, length, topic, title, description, chapters, format, suggestions |

Every edit has a reason and a confidence. Sure edits are applied, the rest are suggestions. The user keeps or undoes
each one, the draft re-renders, and every decision is logged as training data. The original file is never changed.

## Architecture

```
React (Vite) ── upload / SSE progress / keep-undo ──▶ FastAPI ──▶ Postgres
                                                       │
   ingest → speech → pauses → sound → rule cuts → Claude cleanup → Claude enhance + report → captions
   → timeline.build (one place resolves every edit) → ffmpeg render (pieces, fades, libass, loudnorm)
```

Details, decisions and conventions: [`CLAUDE.md`](CLAUDE.md). Build checklist: [`WORKFLOW.md`](WORKFLOW.md).
Research behind the choices: [`reports/`](reports), [`research_notes/`](research_notes).

## Run locally

Needs Python 3.12, [uv](https://docs.astral.sh/uv/), Node 18+, Docker, ffmpeg (with libass).

```bash
# backend
cd backend
cp .env.example .env              # keys: ELEVENLABS_API_KEY, ANTHROPIC_API_KEY (production)
docker compose up -d              # Postgres on 127.0.0.1:54329
uv sync && uv run alembic upgrade head
uv run uvicorn app.main:app --port 8000 --reload

# frontend
cd frontend
npm install && npm run dev        # http://localhost:5173
```

AI in development runs through the Claude Code CLI (`LLM_BACKEND=cli`); production uses the Claude API
(`APP_ENV=production`, `LLM_BACKEND=api`). Without a speech key, use a seed video:
`uv run python scripts/make_seed.py`, then upload `backend/data/seeds/lesson.mp4`.

## Tests

| Command | What it checks | Speed |
|---|---|---|
| `cd backend && uv run pytest` | unit (rules, timeline, planner, templates, voice chain), ffmpeg (measurements find planted noise/hum/clipping, renders stay in sync), API end-to-end (upload → draft → undo → re-render → export, decision log) | ~15 s |
| `cd backend && uv run pytest --cov` | same, with coverage | |
| `cd backend && uv run pytest -m eval` | **AI eval**: the real LLM must find every planted problem in the seed lesson and cut nothing good | ~30 s, calls Claude |
| `cd frontend && npm test` | frontend logic (API → screen data) | ~1 s |
| `cd frontend && npx playwright test` | real Chromium clicks through upload → analyzing → draft → undo → update → report → export → download, on its own servers and database | ~40 s |
| `cd frontend && npm run build`, `cd backend && uv run ruff check app tests scripts && uv run mypy` | types, lint | |
| `scripts/check.sh [--e2e]` | all of the above except the AI eval, in one command | ~2 min |

CI (`.github/workflows/ci.yml`) runs all of them except the AI eval on every push and pull request, plus a gitleaks
secrets scan.

## Fonts

UI and captions use [Manrope](https://github.com/googlefonts/manrope) (SIL Open Font License, `frontend/src/assets/fonts/OFL.txt`).
