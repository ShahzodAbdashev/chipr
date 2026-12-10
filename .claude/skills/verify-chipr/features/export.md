# Export

Full-quality render of the current decisions. YouTube = 16:9 with a `.srt`; Reels / Shorts = 9:16 cropped around the
speaker's face (centre when no face).

## Sub-features

- `export-16x9` YouTube target → `export.mp4`, `Download`, `Captions .srt`.
- `export-9x16` Reels target → `export_916.mp4`, face-centred crop.
- `export-1x1` not built (button disabled).

## How to get to it (user POV)

- `Export` button on the Draft screen or in the Pro editor header.

## Driving it with chipr-verify (Playwright)

Preconditions:

- A ready project.

- **YouTube.** Click target `YouTube`, then `Export for YouTube`; wait for `Exported …`. Download via link `Download`.
  ffprobe: wider than tall, duration = current draft. Fetch link `Captions .srt`: contains `-->` cues.
- **Reels.** Click `Export another`, target `Reels / Shorts`, `Export for Reels`; download. ffprobe: width/height ≈ 9/16.
- **Proof.** `export-16x9.mp4`, `export-16x9.srt`, `export-9x16.mp4` in the evidence folder.

## Other kinds

- `integration`: `renders.export` / `renders.export_916` files exist in the project folder; ffprobe duration =
  `renders[].duration` ± 0.5 s, audio stream present, export wide, export_916 9:16.
- `ui` screen `export`.

## Gotchas

- Output never upscales: a 720p source gives 1280x720 and 404x720, although the targets say `1080p`.
- The Reels target text promises `under 60 s highlights`; highlights are not built, the whole video is exported.
- Captions are burned in for both targets (the YouTube text says `captions as a file`; the .srt is extra).
