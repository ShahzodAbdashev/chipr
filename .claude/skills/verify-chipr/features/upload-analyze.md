# Upload and analyze

The user drops one video; chipr shows each pipeline step working (Sound, Speech, Cut, Animation...) and opens the Draft
by itself when the first draft is rendered.

## Sub-features

- `upload-pick` choose a file from the upload screen (button or drag and drop).
- `analyze-progress` live progress over SSE on /analyzing.
- `analyze-finish` pipeline ends with status `ready` and Draft 1 rendered.

## How to get to it (user POV)

- Open the app at `/`, use the drop zone `Drag a video here or press Enter to choose a file`.
- Drag a file onto the drop zone.

## Driving it with chipr-verify (Playwright)

Preconditions:

- Baseline from the README. Seed lesson present.

- **Upload.** Set the file on `input[type=file]`. The URL becomes `/analyzing` and step cards start working.
- **Finish.** Wait up to 10 min for `/draft`. Seed lesson with AI: about 1 min.
- **Proof.** `GET /api/projects/<id>` (id from the draft video src) returns `status: "ready"` and the ops (seed: 14 ops).
  Screenshot `analyzing.png`.

## Other kinds

- `resilience`: corrupt `.mp4` → plain error + a way out (#19); `.txt` → 415 with a plain alert; SSE resume with
  `Last-Event-ID` sends only newer events, then `end`.
- `regression` #19: kill -9 during analysis → `failed` within 10 s of the restart, Retry on Analyzing, retry → `ready`.
- `ui` screens `upload`, `analyzing`.

## Gotchas

- Any video that is not a seed has no transcript without `ELEVENLABS_API_KEY`: only pause/silence cuts, no captions,
  no AI suggestions. That is expected, not a pass of the AI features.
- Drag and drop is not covered by the journey (file input only).
