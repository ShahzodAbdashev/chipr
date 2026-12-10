# What to learn to understand chipr

Ordered from "needed this week" to "needed later". Each topic: why it matters here, where it lives in the code, one exercise.

## Level 1 · Read the code you already have

### 1. How a video is built: codecs, containers, frames, audio
- **Why**: every step cuts, re-encodes or measures video. Without this, ffmpeg commands look like magic.
- **Learn**: container vs codec (MP4 vs H.264), frame rate, keyframes, bitrate, sample rate (16 kHz vs 48 kHz), mono vs stereo, why cutting between keyframes needs re-encoding.
- **Code**: `backend/app/services/media.py`
- **Exercise**: run `ffprobe -show_streams` on your own lesson and explain every field you see.
- **Read**: ffmpeg docs https://ffmpeg.org/ffmpeg.html, "FFmpeg for beginners" style tutorials, the `silencedetect` and `scale` filter pages.

### 2. ffmpeg as a tool
- **Why**: proxy, audio extraction, silence detection and later the whole render are ffmpeg.
- **Learn**: `-i`, `-vf` / `-af` filters, `-c:v libx264 -crf -preset`, trimming (`-ss -to`), `concat`, `setpts`/`atempo` for speed, `subtitles` for captions.
- **Exercise**: by hand, cut 0–2 s and 5–7 s out of a video and join the rest. That is exactly the render step we build next.

### 3. FastAPI + async Python
- **Why**: the whole backend.
- **Learn**: routes, Pydantic models, `Depends`, `BackgroundTasks`, `async/await`, `asyncio.create_subprocess_exec`, `StreamingResponse`.
- **Code**: `backend/app/routers/projects.py`, `backend/app/main.py`
- **Exercise**: add `GET /api/projects` that lists the last 20 projects.
- **Read**: https://fastapi.tiangolo.com/tutorial/

### 4. Postgres, SQLAlchemy 2, Alembic
- **Why**: projects, progress events, edits and every keep/undo decision live here.
- **Learn**: tables and foreign keys, SQLAlchemy `select()`, async sessions, `selectinload`, migrations.
- **Code**: `backend/app/db.py`, `backend/app/repo.py`, `backend/alembic/`
- **Exercise**: add a `created_at` column to `edit_op` with an Alembic migration.
- **Read**: https://docs.sqlalchemy.org/en/20/tutorial/ and https://alembic.sqlalchemy.org/en/latest/tutorial.html

### 5. Server-Sent Events (live progress)
- **Why**: the agents graph updates live through SSE.
- **Learn**: `text/event-stream` format, `id:` and `Last-Event-ID` for resuming, `EventSource` in the browser, SSE vs WebSocket.
- **Code**: `events()` in `projects.py`, `useLive()` in `frontend/src/screens/Analyzing.tsx`
- **Exercise**: `curl -N localhost:8000/api/projects/<id>/events` and watch the raw stream.
- **Read**: MDN "Using server-sent events"

### 6. React + TypeScript basics
- **Why**: the five screens.
- **Learn**: components, `useState`, `useEffect` with cleanup, context (`store.tsx`), react-router.
- **Code**: `frontend/src/store.tsx`, `frontend/src/api.ts`, `frontend/src/screens/*`
- **Exercise**: show the real video duration on the "Your video" card in Analyzing (it still shows mock 04:36).
- **Read**: https://react.dev/learn

### 7. Testing with pytest
- **Why**: rules that cut video must not silently break.
- **Learn**: pure functions are easy to test, fixtures, async tests, generating test media with ffmpeg `lavfi`.
- **Code**: `backend/tests/`
- **Exercise**: add a test: a filler word inside a long pause must still be cut.

## Level 2 · The AI parts (next milestones)

### 8. Speech-to-text and word timestamps
- **Why**: transcript quality decides captions, filler cuts and everything Claude understands. Uzbek is the main risk.
- **Learn**: WER/CER (word and character error rate), word timestamps and drift, why Whisper drops "umm", verbatim transcription, diarization.
- **Code**: `backend/app/services/scribe.py`
- **Exercise**: transcribe one real lesson, count wrong words in 1 minute by hand: that is your WER.
- **Read**: ElevenLabs speech-to-text docs; `research_notes/.../speech_transcription.md`

### 9. Audio signal basics
- **Why**: pauses, noise cleanup, "flat voice" detection.
- **Learn**: dB and loudness (LUFS), noise floor, VAD (voice activity detection), pitch and energy, why silencedetect is only a loudness gate.
- **Read**: `research_notes/.../boring_detection.md` (prosody section), Silero VAD README

### 10. Computer vision basics
- **Why**: detecting when you walk out of frame, scene changes, 9:16 reframing.
- **Learn**: sampling frames, face detection (MediaPipe), frame difference as motion, scene detection (PySceneDetect).
- **Exercise**: sample 1 frame/second with ffmpeg and count frames with a face.

### 11. LLM engineering with the Claude API
- **Why**: analysis report, AI edit plan, chat re-editing.
- **Learn**: prompts, structured outputs (JSON schema), tool use, prompt caching, token cost, models (Haiku 5.5 / Sonnet 5.5 / Opus 5.5), evaluating outputs against a test set.
- **Read**: https://platform.claude.com/docs , Anthropic "Building effective agents" https://www.anthropic.com/engineering/building-effective-agents
- **Exercise**: give Claude a transcript and ask for a JSON list of "boring" sentences with reasons. Compare with your own judgment.

### 12. Edit plans and versioning
- **Why**: keep/undo, Draft 1 → Draft 2, chat edits all modify one plan.
- **Learn**: edit decision lists (EDL), immutable snapshots, append-only operation logs, JSON Patch.
- **Read**: `reports/AI video editor backend pipeline.md`, section on the JSON edit plan

## Level 3 · Running it for real users

### 13. Job queues and reliability
- **Why**: today the pipeline dies if the server restarts.
- **Learn**: background workers, retries, idempotent steps, Temporal or Hatchet.

### 14. Storage and delivery
- **Why**: videos are big.
- **Learn**: S3-compatible storage (Cloudflare R2), pre-signed URLs, resumable uploads (tus), HTTP range requests for video seeking.

### 15. Product measurement
- **Why**: no published rule says what "boring" is for Uzbek lessons. Your users' keep/undo data will.
- **Learn**: precision vs recall for cuts, building an evaluation set, reading YouTube audience retention.

## Suggested order for the next 4 weeks

| Week | Learn | Build to practice |
|---|---|---|
| 1 | 1, 2, 3 | Render step: cuts applied with ffmpeg |
| 2 | 4, 5, 7 | Project list endpoint + tests |
| 3 | 8, 9 | Real Uzbek lessons through Scribe; measure WER |
| 4 | 10, 11 | Off-camera detection + first Claude analysis report |

Project docs to read first: `CLAUDE.md` (what and why), `WORKFLOW.md` (steps and checks), `reports/AI video editor backend pipeline.md` (research).
