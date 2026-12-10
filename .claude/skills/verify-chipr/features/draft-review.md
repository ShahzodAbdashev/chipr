# Draft review

The Draft screen plays the rendered draft and lists every AI edit with its kind, time range, reason and confidence.
Sure edits are already `Applied`; suggestions (animations) are `To review` until the user keeps them.
Keep/Undo is saved, and `Update draft` renders the next draft with the decisions.

## Sub-features

- `draft-list` heading `AI made N edits` and the counter `N kept · N undone · N to review`.
- `draft-play` the `video` plays `draft.mp4?v=N`.
- `draft-compare` `Before` shows the upload (`proxy.mp4`), `After` the draft.
- `draft-decide` Keep / Undo per card; every decision appends a row to `decision_log`.
- `draft-update` `Update draft` renders Draft N+1 that reflects the decisions.
- `draft-bulk` `Keep applied edits` keeps the AI's applied edits nobody decided yet, never a suggestion.
  `Accept suggestions…` opens an inline confirm (`group` "Accept suggestions"): `Keep N suggestions · the draft loses
  X s`, only those ≥ 70% sure unless `Include N less sure (under 70%)` is checked; `Keep N` saves, `Cancel` saves nothing.
- `draft-ideas` suggestions under 50% sure fold into a closed `More ideas` group (no bulk Keep/Undo there, Y/U skip it).
- `draft-linked` a smaller cut suggestion inside a larger one sits under it (`.dr-sub`) tagged `Smaller option`; an
  animation on a suggested cut says `dropped if you keep the cut at mm:ss`. Every cut card says `removes X s`.
- `draft-group` 3+ sure cuts of one kind (e.g. `Long pause · 38 cuts · 46 s`) fold into one row with `Keep all` /
  `Undo all`; its toggle (`.dr-group__toggle`, `aria-expanded`) shows the cards. Groups are not `article`s.
- `draft-order` `To review first` (on by default): suggestions, then applied edits under 80% sure, then the rest.
- `draft-seek` clicking a card (or its time) jumps the player to 2 s before the edit, in draft time.
- `draft-keys` `J`/`K` next/previous card, `Y` keep, `U` undo (not while typing).
- `draft-edit` `Edit: <title>` on a real card opens an inline form: `Start` / `End` (mm:ss.s, source time, −/+ 0.1 s,
  `Play from here`), and for animations one box per text slot (list items one each). Enter saves, Esc cancels.
  Saved = `PATCH /ops/{id}` with start/end/params: the server snaps cuts to word edges, keeps the AI original, sets
  `Kept`; the card shows `Edited`, `Reset to AI` puts the original back. 422 detail shows inline (role=alert).

## How to get to it (user POV)

- Automatically after analysis; from Pro mode via `Pro mode · back to simple`.

## Driving it with chipr-verify (Playwright)

Preconditions:

- A project that just finished analysis with AI on (at least one `To review` card).

- **List.** Heading `AI made N edits` is visible and the video src ends with `draft.mp4?v=1`.
- **Compare.** Click `Before` → src ends `proxy.mp4`; click `After` → back to `draft.mp4`.
- **Undo a cut.** Find the first card whose text starts with `Cut` and contains `Applied`, click its `Undo`; the card
  says `Undone`. Keep the first `To review` card; it says `Kept`. `Your changes are not in the video yet` appears.
- **Side effect.** `select count(*) from decision_log` grows by one per click.
- **Edit a cut (feature `user-edits`).** On an applied cut card `Edit:` → `End` +1.5 s → Enter; the card says `Edited`,
  `edit_op` has `edited` and the moved (snapped) end; `Update draft` → the draft duration changes. `Reset to AI` →
  `Edited` gone, op start/end equal `original` (the API keeps `edited`/`original` after a reset).
- **Edit an animation text.** `Edit:` on an animation card, change its first text box, `Save` → `Edited` + `Kept`,
  the op params have the text; after `Update draft` it is in the draft ASS unless `animations_dropped` names it.
- **Update.** Click `Update draft`; src becomes `draft.mp4?v=2` and the duration is longer than Draft 1 by the undone
  cut (seed: undo the 1.8 s silent intro, 40.6 s → 42.4 s).

## Other kinds

- `integration`: after Undo / Undo / Keep clicks, every card's state equals `edit_op.decision`, the latest
  `decision_log` row per op equals it, and the log's kind/mode/confidence equal the op's. The Draft plays
  `draft.mp4?v=<renders.draft.version>`; ffprobe duration = `renders.draft.duration` ± 0.5 s.
- `regression` #18 reload keeps the project; #15 applied pause cuts hold no word and keep ≥100 ms padding;
  #19 kill -9 during Update draft → render `failed` within 10 s and the Draft says `Render failed`.
- `ui` screen `draft`.

## Gotchas

- `article` filtered by `hasText: 'Applied'` re-resolves to the next card after Undo: pin by index.
- Card buttons are named `Keep: <title>` / `Undo: <title>`: match with `/^Keep/`, `/^Undo/` (a title may contain "keep").
- Open every group before matching cards to ops.
- Keeping only an animation does not change duration; prove the render with an undone cut.
- The demo `Change` button (mock project only) and the `Tell the AI what to change` chat are not wired (issue #3); `Edit` is the real one.
- Pin a card for an op with `article[data-nav="<op_id>"]`.
