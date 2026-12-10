# chipr · AI video editor

The user uploads one ordinary raw video. AI analyzes it, recommends what to do with it, and returns an edited draft. The user reviews each edit (keep / undo / change by chat) and exports.

Primary content: Uzbek-language lessons and talks (talking head, screen recording, or both). Russian and English also appear, often mixed in one video.

## Context so far (2026-12-09)

- Frontend built from the Claude Design artifact "AI video editor" (5 screens, copy in `design/`). Runs on mock data unless a video goes through the backend.
- Backend research is in `reports/AI video editor backend pipeline.md`. Main finding: stock Whisper is unusable for Uzbek, so transcription is the biggest risk.
- Decided: hosted APIs for AI (ElevenLabs Scribe, Claude API), cheap steps on CPU, no GPUs in v1. Seedance AI B-roll is a later, optional, off-by-default add-on (about $1.16 per 5 s clip).
- Decided: **FastAPI** for the API and workers (one Python codebase). The earlier "Go API" plan is dropped.
- Built (milestone 2 + rule cuts): upload → ingest (ffprobe, 720p proxy, audio) → speech (Scribe, only if key set) → pauses (word gaps; without a transcript a loudness gate set from the noise floor and speech level) → rule cuts (pauses, silent intro/ending, filler words) → live progress over SSE → review screen with real cuts and keep/undo saved to Postgres.
- Built (full workflow, 2026-12-09): ingest → speech (Scribe words + audio events like coughs) → pauses → **sound** (measure loudness/noise/hum/clipping, then fix only what was found → `clean.wav`, one undoable `voice` op) → rule cuts → Claude **cleanup** (word-numbered transcript in and out; restarts, repeats, corrections, pre-roll, asides; verdicts on filler/motion/event rule cuts; notes for forgotten points) → Claude **enhance** (animation templates + report: topic, title, description, chapters, format, suggestions) → `captions` op → **render Draft 1** → review keep/undo → "Update draft" re-render → full-quality export (16:9) + `.srt`.
- Edit model: every op stays separate in `edit_op`; `services/timeline.py` `build()` is the only place that resolves overlaps (active = auto and not undone, or kept) and maps source → output time; with the render's fps every piece is counted in whole frames, exactly as `render.py` encodes it (captions stay in sync after hundreds of cuts). Claude refers to words by number, code turns them into word-edge times, so cuts never land mid-word. Pause and cough cuts are split/shrunk around every real word (only filler sounds may be inside), pauses keep `pause_pad_s` from each word. An AI cut over 20 s, or past 30% of the video in AI auto cuts, is only proposed. Word numbers left in user text become mm:ss (`planner.times`).
- Animations: `services/overlays.py` `TEMPLATES` is the single list (title, term, steps, compare, number, flow, note, recap, emphasis). Claude only picks a template and fills its slots; rendered as ASS through libass with Manrope (`ʻ` shown as `‘`, Manrope lacks U+02BB). Enhance edits are always proposals: they appear in the video after the user keeps them and updates the draft.
- Decisions: `decision_log` is append-only, with the op's `signals`. `LLM_BACKEND=cli` for development; production refuses to start unless `APP_ENV=production` + `LLM_BACKEND=api` + key.
- Pro editor (`/editor`) shows the real project: `GET /api/projects/{id}/timeline` (kept segments + caption lines in output time, built with `timeline.build`) → `frontend/src/timeline.ts` `buildTracks()` → Captions / Animations / Video / Cuts·speed / Voice tracks in draft time. Applied cuts are red points, undone or proposed ops are faded. The monitor plays `draft.mp4`, clicking a clip or the ruler seeks, the Properties panel has Keep/Undo and "Update draft". Sound FX, Apps and chat are labeled examples; no clip dragging or trimming yet.
- Built (face + 9:16, issue #1): MediaPipe BlazeFace full range (`backend/app/assets/`, Apache-2.0) on the proxy at 2 fps → per-second `faces.json` (`[x, y, width]` 0-1, or null). Zoom/reframe crops centre on the median face of each piece (clamped inside the frame, centre if no face). `export_916` render → `export_916.mp4` (1080×1920 max, no upscaling), one still crop per piece around the face. Moving + no speech + no face = "Off camera" proposal (0.8).
- Failures (#19, #22): on startup `pipeline.recover()` marks `uploaded`/`processing` projects and `queued`/`rendering` renders as failed (jobs die with the process; one API process only until a job queue, #42). `POST /api/projects/{id}/retry` (202, only from `failed`, else 409) re-runs the pipeline from a clean state. Users see fixed plain messages, details only in logs. Project ids must be `[0-9a-f]{32}` on every route (else 404) and in `project_dir()`.
- User edits (API): `PATCH /ops/{op_id}` with `start`/`end` (source s) and/or `params` changes an op: cuts snap to word edges, animation length is clamped to the template's min/max, params merge and must fit the slots exactly (too long/unknown = 422). The AI's values stay in `signals.original` (`edited`, `original` on OpRead), the op becomes `keep`, `decision_log` gets `change` with before/after. `PATCH /words` (`{"edits": [{"i", "w"}]}`, `""` hides) → `words_edits.json`; only `pipeline.load_words` (captions, srt, timeline `lines[].words`) applies it, cuts and Claude use `transcript_words`.
- Captions (#79-#81): `services/proofread.py` = Claude caption check after cleanup (word numbers in/out, strict validation). Safe fixes (apostrophes like the rest of the video, sentence-start capital) go into `words_edits.json`, the rest into `word_suggestions.json` → highlighted in the Captions tab, Accept (`PATCH /words`) / Reject, logged as `decision_log` kind `word_fix`. Caption style = `captions` op params `highlight`/`size`/`position` (`overlays.CAPTION_STYLE`). Every render keeps its subtitles as `<name>.ass` next to the mp4.
- Not built yet: DeepFilterNet (ffmpeg `afftdn` used now; compare on the test set first), smooth face panning inside a piece and screen + face split layout for 9:16, image template (needs an image source), 1:1 export, music, chat re-edit, render-piece cache, structured outputs on the API path.

## Product goal

1. **Upload** a video of any length. Typical: short (under 3 min), ~10 min, ~30 min. One file, no settings.
2. **Analyze**: AI watches and listens, then produces a report and recommendations.
3. **Auto-edit**: AI applies the edits it is confident about and proposes the rest.
4. **Review**: every edit is shown with a reason. User keeps, undoes or changes it.
5. **Export**: AI suggests the target format. One click.

## What the analysis must return

Shown to the user before or with the draft. Each item has a short reason.

- **Quality**: audio (noise, loudness, echo, clipping), video (resolution, blur, darkness, shaky camera), and a simple overall score.
- **Length**: current vs recommended length for the content and platform, and how much the edits save.
- **Topic**: what the video is about, key moments, chapter titles, a suggested title and description.
- **Format**: YouTube 16:9, Reels/Shorts 9:16, or both. For long videos, suggest splitting into parts and short highlight clips.
- **Suggestions**: concrete next steps, e.g. "re-record 02:10–02:40, audio clipped" or "add captions, most viewers watch muted".

## What the auto-edit must detect and fix

| Problem | How to detect | Default action |
|---|---|---|
| Long pauses, dead air | ffmpeg silencedetect, snapped to word edges (Silero VAD later). Long = 0.8 s or more | Cut, keep 200 ms padding |
| Filler words (umm, ehh, ya'ni, xo'sh, anaqa) | Word list on the transcript + Claude checks context | Cut |
| Restarts, repeated sentences, mistakes | Claude on the transcript, finds the repeated take | Keep the last good take, cut the rest |
| Person moving around, off camera, adjusting camera, walking to the board | Face missing or moving fast (MediaPipe) + high frame motion + no speech | Cut, or speed up 2x if something useful happens |
| Slow intro, nothing in the first seconds | First speech time + Claude judges the opening | Trim to the first real sentence |
| Boring, flat, repetitive stretch | Claude rubric score + flat pitch/loudness + nothing changes on screen | Speed up 1.25–1.5x, or add an animation |
| Key moment, main topic, strong statement | Claude on the transcript | Pop title, kinetic text, highlight |
| Noisy or uneven sound | Always measured (noise, hum, clipping, loudness) | Fix only what was found (ffmpeg highpass, hum notches, `afftdn`; DeepFilterNet later) + loudnorm |
| No captions | Always | Burned-in word-highlighted captions |
| No music | Optional | Calm track, ducked under voice |

Rules:
- Every edit has `kind`, `start`, `end`, `action`, `why`, and a `confidence`.
- Cuts land on word boundaries, never mid-word.
- At most 2 animations per minute by default. User can allow more.
- The original file is never changed.
- When unsure, propose the edit instead of applying it.

## Architecture (v1)

Hosted APIs for the AI parts, local CPU for the cheap parts. No GPUs needed in v1.

```
browser (React) ── upload ──▶ FastAPI ──▶ storage (local disk now, R2 later)
       ▲ SSE progress            │
       │                         ▼
       └──────────────── Postgres (projects, job events, edit ops, decisions)
                                 │
                                 ▼ background task now; Temporal/Hatchet later
   pipeline steps (Python, app/services/pipeline.py)
     1. ingest      ffprobe, 720p proxy, 16 kHz + 48 kHz audio
     2. speech      ElevenLabs Scribe: words + timestamps + fillers + audio events (or a seed transcript in dev)
     3. tone        pauses: ffmpeg silencedetect
     4. sound       measure noise/hum/clipping/loudness, fix only what was found -> clean.wav
     5. cut         rule cuts (pauses, intro/ending, fillers, events, motion + no speech + no face), face track
     6. cleanup     Claude call 1: restarts, repeats, verdicts on rule cuts, notes (free JSON, validated in planner.py)
     7. enhance     Claude call 2: animation templates + report (free JSON, validated in planner.py)
     8. render      timeline.build -> ffmpeg pieces + libass captions -> Draft 1 (NVENC later)
```

The frontend "agents" (Sound, Speech, Tone, Cut, Animation, Music) are steps of this pipeline, not free AI agents. Each step reports progress events. Only the chat re-edit uses a real tool-calling loop.

### Model and service choices

| Job | Choice | Notes |
|---|---|---|
| Transcription | ElevenLabs Scribe | Uzbek supported, keeps fillers, word timestamps. Compare with Deepgram Nova-3 on our own test set |
| Planning, analysis, chat | Claude API `claude-opus-5-5` (dev CLI: `opus`) | Two calls (cleanup, enhance), free JSON checked by `planner.py`; structured outputs not used yet. Switched from Sonnet 2026-12-10 |
| Chunk scoring, cheap checks | Claude API `claude-haiku-5-5` | Not used yet |
| Hard reasoning if needed | Claude API `claude-opus-5-5` | |
| Screen understanding (optional) | Downsampled frames to Claude, or Gemini Flash video | Only for screen recordings |
| Pauses | ffmpeg silencedetect now; Silero VAD (CPU) planned | |
| Noise cleanup | ffmpeg filters from measurements + loudnorm now; DeepFilterNet (CPU) after a test-set comparison | Hosted isolator is $0.12/min, too expensive by default |
| Person moving / off camera | MediaPipe face detection + frame difference (CPU) | |
| Scene change / motion | ffmpeg `scene` score at 2 fps (`media.visual_signals`) | |
| 9:16 reframe | One still crop per piece around the median face; smoothing and screen + face split layout not built | |
| Render | ffmpeg | Remotion needs a paid license above 3 people |
| Music | Epidemic Sound partner API (not built) | MusicGen weights are non-commercial |

A Claude Pro/Max subscription cannot power the backend. Use the Claude API (pay per token).

Target cost: under $1 per 10-minute video. Mostly Claude calls.

### Data model

Tables in `app/db.py` (schema changes only through Alembic):

- `project`: filename, status, duration, `meta` (ffprobe), `report` (analysis JSON), `renders` (draft / export / export_916: state, version, duration). There is no plan snapshot table: Draft N is version N of the draft render, built from the ops and decisions at that moment.
- `edit_op`: one row per op, written once by the pipeline (a retry replaces them all). Each op has `op_id`, `agent`, `kind`, range, `params`, `why`, `confidence`, `mode` (auto/proposed), `signals`, and `decision` (keep/undo/null, the latest one).
- `decision_log`: append-only, one row per keep/undo with the op's `signals`. **Log every decision with the signals behind the op.** This is training data for later tuning.
- Calibration (`services/calibration.py`) learns modes from `decision_log` + untouched applied ops of exported projects (implicit keeps): demote only if the undo rate's Wilson lower bound is above 40 %, promote only if the keep rate's is above 85 % (20+ decisions). e2e and verify-chipr run with `CALIBRATION_ENABLED=false`; `CALIBRATION_SINCE=<ISO date>` ignores older rows (never delete them); `scripts/calibration_stats.py [--since]` shows the effect.
- `job_event`: `{project_id, step, status, pct, message}` for the progress screen. Replayable after reconnect (SSE `Last-Event-ID`).

## Repo layout

```
design/        Claude Design source (5 screens), reference only
frontend/      Vite + React 18 + TS + react-router, plain CSS
  src/index.css    design tokens (black, #3F9CFB accent, Manrope: open font, Gilroy is licensed and kept out of git)
  src/api.ts       client for the backend (+ api.test.ts, Vitest)
  src/timeline.ts  Pro editor: API ops + timeline -> tracks in draft time (+ timeline.test.ts)
  src/review.ts    Draft review list: to-review-first order, grouped small cuts, card -> player time (+ review.test.ts)
  src/store.tsx    project state shared by screens; a real project lives in the URL (`?p=<id>`) and reloads from the API, mock data only with no project; keep/undo rolls back if not saved
  src/screens/     Upload, Analyzing, Draft, Editor, Export
  e2e/             Playwright: real browser through the whole flow against the real backend
backend/       FastAPI app
  app/main.py            app factory, CORS, lifespan
  app/config.py          settings from env / backend/.env (LLM_BACKEND checks)
  app/db.py              SQLAlchemy models: project, job_event, edit_op, decision_log
  app/repo.py            small shared queries (project with ops, events, op)
  app/routers/projects.py  upload, get, SSE events, keep/undo, timeline, media
  app/services/pipeline.py steps in order; step names = frontend agents
  app/services/llm.py      ask Claude for JSON: CLI (dev, isolated) or API (production)
  app/services/rules.py    pure cut rules (pauses, fillers, events, motion, snap to words)
  app/services/timeline.py ops + decisions -> kept segments (speed, zoom) + source->output time
  app/services/planner.py  Claude prompts (word numbers) + validation of every answer
  app/services/overlays.py animation templates, captions, ASS/SRT
  app/services/quality.py  voice filter chain from measurements, quality scores
  app/services/render.py   timeline -> mp4 (pieces, face-centred crops, fades, concat, burn-in, loudnorm)
  app/services/media.py    ffmpeg/ffprobe (no shell), MediaPipe face track
  app/services/scribe.py   ElevenLabs speech-to-text
  alembic/               migrations: every schema change goes here
  tests/                 pytest: unit, ffmpeg integration, API end-to-end, AI eval (-m eval); an unexpected
                         ERROR log from app code fails a test (conftest.py, opt out with @pytest.mark.logged_errors)
  scripts/               make_seed.py, seed_from_video.py: dev videos with known transcripts; fresh_db.py: test DBs
scripts/check.sh         every CI check in one command (--e2e adds Playwright)
.github/workflows/ci.yml  backend, frontend, e2e, secrets (gitleaks) on every push and PR; dependabot.yml weekly
.claude/skills/verify-chipr/  drive an isolated instance in Chromium and prove a feature works
research_notes/, reports/   backend research, read before backend work
```

## Run

```
# everything CI checks, from the repo root; must pass before a PR (exit code 0)
scripts/check.sh                          # ruff, mypy, alembic check, pytest, vitest, build
scripts/check.sh --e2e                    # + Playwright

# backend (from backend/); system: ffmpeg, libegl1, libgles2 (mediapipe)
docker compose up -d                      # Postgres on 127.0.0.1:54329
uv sync                                   # uv on PATH, or .venv/bin/uv in the main checkout
.venv/bin/alembic upgrade head
.venv/bin/uvicorn app.main:app --port 8000 --reload
.venv/bin/pytest -q                        # pytest -m eval: AI eval with the real LLM
.venv/bin/ruff check app tests scripts
.venv/bin/mypy                             # app + scripts (config in pyproject.toml)

# frontend (from frontend/)
npm run dev                                # http://localhost:5173, talks to :8000
npm run build                              # zero TS errors
npm test                                   # Vitest
npx playwright test                        # real browser e2e; needs Postgres, starts its own servers (below)
```

Parallel agents and worktrees: none of the checks touch the dev servers (:8000, :5173) or the `chipr` database.
- pytest: database `chipr_test_<hash of the checkout path>`, dropped at the end; `CHIPR_TEST_DB=name` overrides.
- Playwright: starts its own backend + Vite on `E2E_API_PORT` / `E2E_WEB_PORT` (default 8010 / 5180) with an empty
  database `CHIPR_TEST_DB` (default `chipr_e2e_<api port>`, recreated each run), data in `frontend/e2e/.tmp/`, no AI,
  no speech service. Give each agent its own ports and DB, e.g. `E2E_WEB_PORT=5194 E2E_API_PORT=8024 CHIPR_TEST_DB=chipr_test_g`.
  It refuses to start if a port is taken; `E2E_REUSE=1` reuses servers you started for e2e yourself.
- verify-chipr: `VERIFY_SLOT=2` (to 9) for a second instance (ports 8900+N / 5900+N, slot 2: 8902 / 5902, DB `chipr_verify_2`). Keep e2e ports below 8900 / 5900.
- A worktree has no `backend/.venv` or `frontend/node_modules`: symlink the main checkout's (gitignored), or create
  its own venv with `uv sync` when changing dependencies. Leftover test databases: `docker compose exec db psql -U chipr -l`,
  drop with `.venv/bin/python scripts/fresh_db.py <name> --drop` (refuses `chipr`).

Keys go in `backend/.env` (copy `.env.example`). Claude runs through the Claude Code CLI by default in development (`LLM_BACKEND=cli`).
Without `ELEVENLABS_API_KEY`: run `.venv/bin/python scripts/make_seed.py` once, then upload `backend/data/seeds/lesson.mp4`. The pipeline finds its exact transcript by file hash, so the AI steps, captions and animations run with no speech service. Any other video gets only pause cuts.
To seed a real video: `.venv/bin/uv sync --group seed` once, then `PYTHONPATH=. .venv/bin/python scripts/seed_from_video.py <video>` (local faster-whisper large-v3 on CPU for timings, a dev-only dependency, then Claude CLI rewrites the phrases into proper Uzbek; ~3 min for 100 s). Whisper's text stays in `asr` for review; fix wrong words in `data/seeds/<sha256>.transcript.json` by hand. Seed now: `data/seeds/video5429263700697591292.mp4` (98 s channel intro).
Frontend runs on Node 18, so stay on Vite 5.

## Build order

Step-by-step checklist, pass checks and a worked example: `WORKFLOW.md`.

1. **Uzbek test set**: about 3 hours of real lessons with correct transcripts. Pick the ASR by error rate, timestamp accuracy and filler recall.
2. **Rough cut MVP**: upload, transcription, pause + filler + off-camera cuts, cleaned audio, captions, render. Wire the progress screen (SSE) and review screen (keep/undo on ops).
3. **Analysis report**: quality, length, topic, format recommendations shown in the UI.
4. **AI planning**: boredom scoring, speed-ups, animations, music, 9:16 version.
5. **Chat re-edit and tuning** from logged keep/undo decisions.

## Conventions

- Smallest working change. No abstractions for one use.
- No new frontend dependencies without a reason.
- Uzbek text: normalize apostrophes (ʻ ʼ ' ’) before matching. Captions font must render Oʻ/Gʻ, and support the new Ö/Ğ spelling.
- Only commit fonts and assets whose license allows public redistribution (repo is public). Gilroy stays in `~/mywork/chipr-private/`.
- Never send customer video to a service not listed above without asking.
- Keep secrets in env vars, never in the repo.

## Open questions

- Analysis report: a separate screen before the draft, or a panel inside the draft screen?
- 30-minute videos: one draft, or split into parts automatically?
- Which animation style first: text pops only, or stickman / hand-drawn too?
- Music: licensed library now, or later?
- Data residency: are hosted US APIs acceptable for customers?
