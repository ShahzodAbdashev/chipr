# chipr verification map

The maintained source for verifying what a chipr user can do. Read this index, then the feature file.

## Baseline preconditions

- `chipr-verify launch` succeeded and `chipr-verify doctor` exits 0 (isolated instance: web :5175, API :8002, DB `chipr_verify`).
- The seed lesson `backend/data/seeds/lesson.mp4` exists with its transcript (`<sha256>.transcript.json`) next to it.
- AI on (`LLM_BACKEND='cli'` in doctor) for any step that needs suggestions, a title or animations.
- Never drive the user's own servers on :5173 / :8000.

## Driving conventions

- One project per journey: the app keeps the project in page memory, so reach later screens through the UI links
  (`Pro mode · timeline`, `Export`), never by typing a URL.
- Prefer roles and accessible names; card states are the visible words `Applied`, `To review`, `Kept`, `Undone`.
- Pin edit cards by position (`article` nth), not by state text: a state filter jumps to another card after a click.

## Proof and skip reporting

- Proof = screenshot + `results.json` step + the side effect (DB row, downloaded file, ffprobe numbers).
- A step that cannot run (no AI, no transcript) is a FAIL with the reason, never a pass via another path.

## Features

- [Upload and analyze](./upload-analyze.md): upload, live progress, the pipeline finishes into a draft.
- [Draft review](./draft-review.md): AI edits with reasons, before/after, keep/undo, Update draft.
- [Report](./report.md): quality score, length saved, AI title/topic/chapters/suggestions.
- [Pro editor](./pro-editor.md): timeline of the real project, click-to-seek, keep/undo there.
- [Export](./export.md): 16:9 and 9:16 (face-centred) mp4 downloads and the .srt.
