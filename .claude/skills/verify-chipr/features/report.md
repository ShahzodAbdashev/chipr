# Report

The Report tab on the Draft screen: quality score with reasons, current vs edited length, and from Claude a topic,
title, description, chapters, suggested format and concrete next steps.

## Sub-features

- `report-quality` `Quality · N/100` with audio/video notes.
- `report-length` `… s shorter` from the edits.
- `report-topic` AI title, description, chapters, format, suggestions.

## How to get to it (user POV)

- Draft screen → tab `Report`.

## Driving it with chipr-verify (Playwright)

Preconditions:

- A ready project with AI on.

- **Open.** Click tab `Report`. `Quality · N/100` and `s shorter` are visible.
- **Proof.** `GET /api/projects/<id>` → `report.title` is non-empty (seed: a Go REST API lesson title in Uzbek).
  Screenshot `report.png`.

## Other kinds

- `regression` #21: the Report text has no `word N`, `#N` or raw note keys (`move ·`); blocked without AI notes.
- `integration`: `report` fields type-check against `Report` in `frontend/src/api.ts`.
- `ui` screen `report`.

## Gotchas

- With `--no-ai` there is no title/topic: the step must fail with that reason.
- The seed is synthetic (TTS voice), so its quality score is near 100; real recordings score lower.
