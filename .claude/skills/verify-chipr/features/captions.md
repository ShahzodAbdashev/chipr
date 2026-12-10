# Captions

The Draft screen's `Captions` tab (real projects) lists the caption lines of the draft: time (draft time) and words.
The user fixes a wrong word without retyping the line, so word timing stays exact.

## Sub-features

- `captions-list` one row per caption line; its time button `Play captions from mm:ss.s` plays the draft there.
- `captions-edit` `Edit caption: <text>` turns the line into one box per word (`Word N: <word>`). Enter saves, Esc
  cancels, focus goes back to `Edit`. An empty box hides that word from the captions.
- `captions-save` Save sends only the changed words: `PATCH /api/projects/{id}/words {"edits": [{i, w}]}`, then the
  timeline reloads and `Your changes are not in the video yet` shows until `Update draft`.
- `captions-pro` In the Pro editor, a clip on the `Captions` track shows the same line editor in Properties
  (`Selected caption line`).

## Driving it with chipr-verify (Playwright)

Preconditions: a project with a transcript (seed lesson).

- **Fix a word (feature `captions`).** `Captions` tab → first line `Edit caption` → first box → a new word → Enter;
  the line shows it. `Update draft` → `draft.srt` (`/media/draft.srt`) contains the new word.

## Gotchas

- Lines come from `GET /timeline` `lines[].words` (`i` = transcript word number). Without `words` (old backend) there
  is no Edit button.
- A hidden word is left out of `words`, so it cannot be brought back from this list yet.
