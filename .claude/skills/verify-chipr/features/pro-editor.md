# Pro editor

`/editor` shows the same project on a timeline in draft time: Captions, Animations, Video (kept segments), Cuts · speed
and Voice tracks. Clicking a clip selects it, seeks the monitor, and shows why/confidence with Keep/Undo.

## Sub-features

- `pro-tracks` tracks built from the real project and its rendered draft.
- `pro-seek` click a clip or the ruler → video and timecode move.
- `pro-decide` Keep/Undo in `Selected edit`, `Update draft` re-renders.
- `pro-examples` Sound FX, Apps and chat are labeled examples (not real features).

## How to get to it (user POV)

- Draft screen → `Pro mode · timeline`.

## Driving it with chipr-verify (Playwright)

Preconditions:

- A ready project; Draft 2 rendered by the draft-review journey.

- **Open.** Click link `Pro mode · timeline`. The monitor `video` src is the current `draft.mp4?v=N`.
- **Tracks.** In region `Timeline`: a video segment button named like `00:01–00:07`, a `Voice …` clip, caption clips
  (`.ed-clip--cap`, seed: 15) and animation clips (`.ed-clip--anim`, seed: 2).
- **Seek.** Click the last animation or cut clip. `Selected edit` appears and testid `timecode` is not `00:00:00:00`.
- **Decide.** Click the middle applied cut mark (#52: 12 px hit area; skip marks another mark covers), `Undo` in `Selected edit`: the clip fades and the API op is
  `undo`. `Update draft` in the Timeline bar → monitor src `draft.mp4?v=3`.
- **Proof.** The per-check screenshots in the evidence folder.

## Gotchas

- Caption clips need a transcript (seed or Scribe key).
- Pin the clip by index: `.ed-clip--cut:not(.is-off)` jumps to the next clip once the first one fades.
- Clicking a `Captions` clip shows `Selected caption line` with the word editor (see captions.md). `Selected edit` has `Edit:` for ops with a range.
- `integration`: `GET /timeline` type-checks against `ApiTimeline` / `Seg` in `frontend/src/timeline.ts`. `ui` screen `editor`.
