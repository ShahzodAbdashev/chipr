# Captions

The Draft screen's `Transcript` tab (real projects; named `Captions` before #101) lists the caption lines of the draft: time (draft time) and words.
The user fixes a wrong word without retyping the line, so word timing stays exact.

## Sub-features

- `captions-list` one row per caption line; its time button `Play captions from mm:ss.s` plays the draft there.
- `captions-edit` `Edit caption: <text>` turns the line into one box per word (`Word N: <word>`). Enter saves, Esc
  cancels, focus goes back to `Edit`. An empty box hides that word from the captions.
- `captions-save` Save sends only the changed words: `PATCH /api/projects/{id}/words {"edits": [{i, w}]}`, then the
  timeline reloads and `Your changes are not in the video yet` shows until `Update draft`.
- `captions-ai-fix` (#80) The pipeline's caption check (Claude, after cleanup) proofreads the kept words. Safe fixes
  (apostrophes like the rest of the video, capital at a sentence start) are already applied; the rest are highlighted
  words `AI suggests <new> for <old>`: click -> group `AI fix for <old>` with "AI suggests X · why", `Accept`
  (= `PATCH /words`) / `Reject` (`POST /word-suggestions/reject {i}`). `Accept all (N)` above the lines. Every accept /
  reject / change is a `decision_log` row with kind `word_fix`, op_id `w<i>`.
- `captions-style` (#81) Group `Caption style`: `Caption highlight` Blue / Yellow / White / None, `Caption size` S / M / L,
  `Caption position` Bottom / Lower third / Top, with a preview line. Saved at once on the `captions` op params (only
  non-default values; all defaults = `{}` = not edited); the draft is stale until `Update draft`.
- `captions-hidden` (#79) A hidden word stays in its line, struck through (`Bring back hidden word: <word>`), and its
  editor box starts empty with the word as placeholder.
- `transcript-cut` (#101) Select words (mouse drag, click + Shift+click, Shift+arrows, or tap first then last on touch):
  toolbar `Selected words` below the list shows `N words · '…'` with `Cut` / `Fix text`. Cut = `POST /ops` (agent
  `user`, kept), card `You cut: '…'` in Edits; the words leave the transcript (not struck through).
- `captions-pro` In the Pro editor, a clip on the `Captions` track shows the same line editor in Properties
  (`Selected caption line`).

## Driving it with chipr-verify (Playwright)

Preconditions: a project with a transcript (seed lesson).

- **Fix a word (feature `captions`).** `Transcript` tab → first line `Edit caption` → first box → a new word → Enter;
  the line shows it. `Update draft` → `draft.srt` (`/media/draft.srt`) contains the new word.
- **Accept an AI fix (feature `captions`).** `Transcript` tab → first `AI suggests …` word → `Accept`; the highlight goes, a
  `word_fix` / `accept` row is in `decision_log`; `Update draft` → `draft.srt` has the suggested word. Needs AI; the
  seed lesson may have no mistakes: the user seed video (`video5429263700697591292.mp4`) gets "Westminster'da".
- **Highlight colour (feature `captions`).** `Caption highlight` → `Yellow`; the captions op has `highlight: yellow`;
  `Update draft` → `draft.ass` (`/media/draft.ass`, kept next to `draft.mp4`) colours the spoken word `&H0045D6FF&`.
  Back to `Blue` → the op is no longer `edited`.

## Gotchas

- Lines come from `GET /timeline` `lines[].words` (`i` = transcript word number). Without `words` (old backend) there
  is no Edit button.
- A hidden word is in `words` with `hidden: true` and its original text; it is not in `text`, the srt or the video.
- `draft.ass` is the exact subtitle file burned into `draft.mp4` (captions + animations); `export.ass` /
  `export_916.ass` sit next to the exports on disk.
