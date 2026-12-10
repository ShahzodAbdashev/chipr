# Redesign brief · 2026-12-11

Reference: cardboard.ai (an AI video editor: prompt-first start, agent chat beside the timeline, review comments that
go to the AI). We borrow **ideas and layout patterns only**. No copying of their name, logo, copy, illustrations or
colors. chipr keeps its own identity: black background, `#3F9CFB` accent, Manrope, the tokens in `frontend/src/index.css`.

chipr's flow stays the same: **one raw video in → AI draft → review every edit → export**. The redesign makes that flow
feel like working *with* an editor agent rather than filling a form.

## Patterns to adopt

| Pattern (seen on the reference) | chipr version |
|---|---|
| Prompt composer as the hero, preset chips under it | Upload: drop zone *is* the composer. Optional one-line goal ("make it a 60 s Reel", "lesson for YouTube") + chips: Lesson, Talk, Screen recording, Short clip, Podcast. Goal is sent with the upload only if the backend accepts it; until then it is kept in the store and shown on the report (label it "not used by the AI yet"). |
| Three steps: describe → direct → share | Upload page explainer: **Drop it · Direct it · Ship it**, each with a small mock of the real screen (CSS only, no images). |
| App shell with a project list | Left rail on Draft / Editor / Export: logo, current project, list of recent projects (needs `GET /api/projects`), "New video". Collapses to icons under 1100 px; hidden on phones. |
| Agent progress "Ran 5 commands" | Analyzing: one vertical activity feed per pipeline step (Sound, Speech, Tone, Cut, Animation…) with collapsible "what I did" lines from `job_event` messages; current step pulses. |
| Agent chat panel next to the timeline | Right-side "Director" panel on Draft and Editor: shows the AI's report as the first message (topic, suggestions), then a composer. Chat re-edit backend is not built (#3): sending shows a clear "coming soon" reply, never fakes an edit. |
| Comments on a moment, "send to the director" | Draft: click a moment on the player → "Note" at that time, stored locally; button "Send to Director" disabled with tooltip until #3. |
| Clean pricing-style cards | Export: format cards (16:9, 9:16, captions .srt) with the AI's recommendation marked "Recommended". |

## Rules

- Every existing behavior and test keeps working: keep/undo, Update draft, exports, Pro editor tracks, SSE progress,
  retry, demo mode. Change look and layout, not data flow.
- Plain CSS, no new frontend dependencies. Reuse `.btn`, `.card`, `.tag`, `ui.tsx` icons.
- Accessible: keyboard reachable, visible focus, `aria-live` for progress, contrast AA on black.
- Works at 375 px, 1280 px, 1920 px wide.
- Every task ends with a Playwright spec in `frontend/e2e/` for what the user sees, and a verify-chipr run (UI kind at
  least) with screenshots attached to the PR.
