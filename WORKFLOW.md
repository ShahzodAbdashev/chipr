# Workflow · from raw video to edited draft

How one video moves through the system, what each step must produce, and how we check it works.
Product rules and stack live in `CLAUDE.md`. This file is the build checklist.

> **Status: plan.** The pass checks and the worked example below are targets, not a description of the code.
> What is built, and how it really works, is in `CLAUDE.md` ("Context so far", "Architecture") and
> `backend/app/services/pipeline.py`. Where the code differs today, the step says so in *Now:*.

## 0. Before writing backend code

- [ ] Claude Console account, $20 credits, auto-reload on, API key in `.env`
- [ ] ElevenLabs account, plan allows API + commercial use, API key in `.env`
- [ ] Cloudflare R2 bucket `chipr-media`, access keys in `.env`
- [ ] Epidemic Sound free developer key (prototype only)
- [ ] **Test set**: 10 real lessons (short, ~10 min, ~30 min), with hand-checked transcripts and a list of "should cut" moments
- [ ] Postgres running (local Docker is fine)

Check: one script sends a 1-minute Uzbek clip to Scribe and prints words with timestamps.

## Pipeline steps

Every step: reads from storage + Postgres, writes its result as JSON to storage, writes progress to `job_event`.
A step can be re-run alone without redoing earlier steps.

### Step 0 · Upload
| | |
|---|---|
| Input | Video file from the browser (MP4, MOV, WEBM, up to 2 GB) |
| Does | Resumable upload (tus) to R2, create `project` + `job` |
| Output | `projects/{id}/source.mp4`, job id returned to browser |
| Now | One multipart POST to local disk (`data/projects/{id}/source`); the project id is the job id |
| Check | Kill the network at 50%, resume, file hash matches |

### Step 1 · Ingest
| | |
|---|---|
| Input | `source.mp4` |
| Does | ffprobe metadata, 720p proxy, thumbnail sprite, waveform, audio WAV (16 kHz mono for analysis, 48 kHz for cleanup) |
| Output | `meta.json`, `proxy.mp4`, `sprite.jpg`, `waveform.json`, `audio16k.wav`, `audio48k.wav` |
| Now | `project.meta`, `proxy.mp4`, `audio16k.wav`, `audio48k.wav`; no sprite or waveform yet |
| Check | Proxy plays in Chrome and Safari; duration matches source within 0.1 s |

### Step 2a · Speech (Speech agent)
| | |
|---|---|
| Input | `audio16k.wav` |
| Does | ElevenLabs Scribe, verbatim, word timestamps, language detection |
| Output | `transcript.json`: words `{w, start, end, lang}` |
| Check | On test set: word error rate noted per video; fillers like "ya'ni", "eee" present; timestamps drift under 100 ms |

### Step 2b · Sound (Sound agent)
| | |
|---|---|
| Input | `audio48k.wav` |
| Does | Measure noise, hum, loudness, clipping; fix only what was found; loudnorm to -16 LUFS |
| Now | ffmpeg highpass, hum notches and `afftdn` (`quality.voice_chain`); DeepFilterNet after a comparison on the test set |
| Output | `clean.wav`, `audio_quality.json` |
| Check | Clean file same length as source; noisy test clip sounds clearly better; no voice cut-off |

### Step 2c · Visual
| | |
|---|---|
| Input | `proxy.mp4` |
| Does | 2 frames/s: face present + position, motion amount, scene change, blur, brightness; classify video type (talking head / screen / mixed) |
| Output | `visual.json` per frame |
| Now | Motion + brightness (`media.visual_signals`) and per-second `faces.json` (MediaPipe); no blur or video-type classification |
| Check | On a clip where the teacher walks away: face=false for those seconds |

### Step 3 · Signals (Tone agent)
| | |
|---|---|
| Input | `transcript.json`, `visual.json`, `audio48k.wav` |
| Does | Group words into sentences; per sentence: pause before, words/min, pitch + loudness variation, filler count, face, motion, screen change |
| Output | `segments.json` (one row per sentence, plus "gap" rows for silence) |
| Now | Not built: pauses come from ffmpeg silencedetect, Claude reads a word-numbered transcript instead of segments |
| Check | Every second of the video belongs to exactly one row |

### Step 4 · Analyze
| | |
|---|---|
| Input | Packed transcript + `segments.json` summary + `audio_quality.json` + `meta.json` |
| Does | Claude call, JSON checked by code |
| Now | Part of the "enhance" call (Opus): one free-JSON answer gives animations and the report, validated in `planner.py`; quality and length are computed in code |
| Output | `report.json`: quality, length, topic, chapters, format, suggestions |
| Check | Valid JSON against schema; topic correct on all test videos; every suggestion has a timestamp or reason |

### Step 5 · Plan (Cut, Animation, Music agents)
| | |
|---|---|
| Input | `segments.json`, `report.json` |
| Does | 5a rules in code: pauses ≥ 0.8 s, fillers, silent intro, off-camera. 5b Claude: repeated takes, boring parts, key moments, music mood. 5c validator: snap to words, no overlaps, max 2 animations/min, set `auto` or `proposed` by confidence |
| Output | `edit_op` rows in Postgres, one per op |
| Now | 5b is the "cleanup" Claude call (restarts, repeats, verdicts on rule cuts); no boredom scoring, no music |
| Check | On test set: catches most hand-marked "should cut" moments; never cuts mid-word; no op without `why` |

### Step 6 · Render draft (Draft builder)
| | |
|---|---|
| Input | Edit plan, `proxy.mp4`, `clean.wav`, captions |
| Does | ffmpeg: apply cuts and speed, burn ASS captions, overlay animations, duck music under voice |
| Output | `draft.mp4` (720p), version 1 in `project.renders` |
| Check | Plays; audio stays in sync to the end; captions match speech; length = source minus cuts |

### Step 7 · Review, chat, export
| | |
|---|---|
| Input | User actions |
| Does | Keep/undo toggles an op → "Update draft" → new draft version. Chat → Claude tools → new ops. Export renders from original at full quality, 16:9 and/or 9:16 |
| Output | `draft.mp4` (version N), `export.mp4`, `export_916.mp4`, `.srt`; every decision logged in `decision_log` |
| Now | Every update re-renders the whole draft (no render-piece cache); chat re-edit and thumbnail not built |
| Check | Undo then keep returns the identical video; export 9:16 keeps the face in frame |

## Build order with done criteria

| # | Milestone | Done when |
|---|---|---|
| 1 | Accounts + test set | Section 0 checked |
| 2 | Upload + ingest | Steps 0–1 pass; progress shows in the existing Analyzing screen |
| 3 | Speech + sound + visual | Steps 2a–2c pass on all test videos |
| 4 | Rule cuts + render | Steps 3, 5a, 6 pass: first real rough cut with captions |
| 5 | Review screen live | Keep/undo works on real ops; decisions logged |
| 6 | Claude analysis + plan | Steps 4, 5b pass; report shown in UI |
| 7 | Animations, music, 9:16 | Draft looks finished on 3 test videos |
| 8 | Chat re-edit + export | Step 7 passes end to end |

## Example: one 10-minute lesson end to end

Video: `lesson-04-raw.mp4`, 10:12, 1080p, teacher talks to camera, then shares screen.

**After step 2a** (`transcript.json`, fragment):
```json
[
  {"w": "Salom",  "start": 6.12, "end": 6.48, "lang": "uz"},
  {"w": "bugun",  "start": 6.55, "end": 6.82, "lang": "uz"},
  {"w": "REST",   "start": 6.90, "end": 7.21, "lang": "en"},
  {"w": "API",    "start": 7.25, "end": 7.60, "lang": "uz"},
  {"w": "ya'ni",  "start": 80.40, "end": 80.71, "lang": "uz"},
  {"w": "eee",    "start": 81.90, "end": 82.30, "lang": "uz"}
]
```

**After step 3** (`segments.json`, fragment):
```json
[
  {"id": "g1", "type": "gap",  "start": 0.0,   "end": 6.1,   "face": false, "motion": "high"},
  {"id": "s1", "type": "sent", "start": 6.1,   "end": 11.4,  "text": "Salom, bugun REST API yozamiz", "wpm": 142, "energy": "high", "fillers": 0},
  {"id": "s14","type": "sent", "start": 80.2,  "end": 91.0,  "text": "ya'ni... eee... bu yerda handler", "wpm": 88, "energy": "flat", "fillers": 2, "pause_before": 1.4},
  {"id": "g9", "type": "gap",  "start": 125.0, "end": 139.0, "face": false, "motion": "high", "speech": false},
  {"id": "s40","type": "sent", "start": 260.0, "end": 330.0, "text": "…", "screen_change": false, "energy": "flat"}
]
```

**After step 4** (`report.json`):
```json
{
  "topic": "Building a REST API in Go: router, handlers, JSON",
  "quality": {
    "overall": 72,
    "audio": {"score": 65, "issues": ["background hum", "clipping at 02:10–02:40"]},
    "video": {"score": 80, "issues": ["dark first 30 s"]}
  },
  "length": {"current": "10:12", "recommended": "7:30–8:30", "after_edits": "8:04"},
  "chapters": [
    {"at": "00:00", "title": "What we build"},
    {"at": "01:05", "title": "Router"},
    {"at": "04:20", "title": "Handlers"},
    {"at": "07:10", "title": "JSON responses"}
  ],
  "format": {"main": "YouTube 16:9", "extra": "3 Reels clips: 00:06–00:52, 04:20–05:05, 07:10–07:55",
             "why": "Tutorial with screen recording reads best wide; three self-contained moments work as Reels"},
  "suggestions": [
    {"at": "02:10", "text": "Audio clipped for 30 s. Re-record or accept the cleaned version."},
    {"text": "Add captions. Most short-form viewers watch muted."}
  ]
}
```

**After step 5** (edit plan v1, fragment):
```json
[
  {"op_id": "op1", "agent": "cut",       "kind": "cut",       "start": 0.0,   "end": 6.1,   "mode": "auto",     "confidence": 0.97, "why": "Silent intro, teacher not in frame"},
  {"op_id": "op2", "agent": "cut",       "kind": "cut",       "start": 80.40, "end": 80.71, "mode": "auto",     "confidence": 0.90, "why": "Filler 'ya'ni'"},
  {"op_id": "op3", "agent": "cut",       "kind": "cut",       "start": 125.0, "end": 139.0, "mode": "auto",     "confidence": 0.93, "why": "Teacher walks to the board, no speech"},
  {"op_id": "op4", "agent": "cut",       "kind": "speed",     "start": 260.0, "end": 330.0, "rate": 1.4, "mode": "proposed", "confidence": 0.62, "why": "70 s of typing with no explanation and no screen change"},
  {"op_id": "op5", "agent": "animation", "kind": "pop_title", "start": 6.9,   "end": 9.0,   "text": "REST API", "mode": "auto", "confidence": 0.88, "why": "Main topic, first thing said"},
  {"op_id": "op6", "agent": "music",     "kind": "music",     "start": 0,     "end": "end", "mood": "calm tech", "duck_db": -18, "mode": "proposed", "confidence": 0.70, "why": "Tone is calm and technical"}
]
```

**What the user sees:** Draft 1 is 8:04. The review screen lists op1–op6 with their reasons. op4 and op6 are marked "to review". The user undoes op4 and types "make the intro faster". Claude adds op7, a cut of 11.4–14.0, and Draft 2 renders (planned: in a few seconds, re-rendering only the first minute).

**Logged for later tuning:**
```json
{"op_id": "op4", "decision": "undo", "signals": {"energy": "flat", "screen_change": false, "wpm": 0}}
```
