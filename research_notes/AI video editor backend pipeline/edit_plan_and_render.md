# AI edit plan -> render: EDL formats, LLM planning, render engines, captions, audio, music, B-roll, 9:16 reframing

Research date: 2026-12-09. Team context: Kubernetes cluster with GPUs, prefers self-hosted where quality is comparable. Licenses flagged throughout; Remotion is source-available, not OSS.

## Q1. Timeline / EDL formats and what AI-first editors use internally

### Takeaway
There is no de-facto "AI EDL" standard. OpenTimelineIO (Apache-2.0) is the interchange format for NLEs; Twick and OpenCut are the only open React editors with documented JSON timelines; the agent-first projects (video-use, CutAgent) converge on a tiny flat JSON of ranges with `reason` fields rendered by ffmpeg. Descript/Gling/Opus Clip publish no internal schema; they describe transcript-anchored editing.

### Cited Findings
- OpenTimelineIO file format is JSON; top-level `Timeline` holds a `tracks` Stack whose children are Tracks; Clips, Fillers (Gaps), Stacks and Tracks nest beneath. `Clip.1` has `effects`, `markers`, `media_reference`; Items have an `enabled` flag (false = muted/hidden). `Effect` base class with `FreezeFrame` and `LinearTimeWarp` subclasses — [OTIO File Format Spec](https://opentimelineio.readthedocs.io/en/v0.15/tutorials/otio-file-format-specification.html); [OTIO serialized schema](https://github.com/AcademySoftwareFoundation/OpenTimelineIO/blob/v0.16.0/docs/tutorials/otio-serialized-schema.md)
- OTIO license Apache-2.0, created at Pixar, hosted by Academy Software Foundation since July 2019 — [ASWF press release](https://www.linuxfoundation.org/press/press-release/opentimelineio-joins-aswf); [ecosyste.ms index of ASWF repo](https://awesome.ecosyste.ms/projects/github.com%2FAcademySoftwareFoundation%2FOpenTimelineIO)
- Twick timeline JSON: top-level `{ tracks: TrackJSON[]; version: number }`; each track has `id`, `name`, elements; each element has `id`, `type`, `timelineId`, `s` (start), `e` (end), `props`, optional `frame`. Element types: video, audio, image, text, caption, rect, circle, icon. Animations: blur, breathe, fade, rise, succession. Text effects: elastic, erase, stream-word, typewriter. Browser rendering via Fabric.js canvas; a `render-server` sample package depends on `@twick/ffmpeg` and `@twick/renderer` — [Twick architecture docs](https://ncounterspecialist.github.io/twick/docs/architecture)
- Twick packages: @twick/video-editor, @twick/timeline, @twick/live-player, @twick/canvas, @twick/media-utils, plus @twick/cloud-transcript (AI transcription to JSON captions); npm latest v0.15.31 — [Twick docs](https://ncounterspecialist.github.io/twick); [pkgstats](https://www.pkgstats.com/pkg:@twick/video-editor)
- OpenCut (new repo) is MIT, being rewritten from scratch with a Rust core (GPU compositor, effects, masks, WASM bindings), Bun + moonrepo; planned headless mode for batch rendering and an MCP server for AI agents; outside contributions not accepted during rewrite; no AI features built in yet. The prior `opencut-classic` (MIT, Next.js) is archived and export was being refactored to a "new binary rendering approach"; no timeline schema is documented in either README — [OpenCut README](https://github.com/OpenCut-app/OpenCut); [opencut-classic README](https://github.com/OpenCut-app/opencut-classic)
- video-use (browser-use) agent skill EDL: `{version, sources:{name:path}, ranges:[{source,start,end,beat,quote,reason}], grade, overlays:[{file,start_in_output,duration}], subtitles, total_duration_s}`; `beat` is a structural label (e.g. HOOK), `reason` records why the take was chosen — [video-use SKILL.md](https://cdn.jsdelivr.net/gh/browser-use/video-use@main/SKILL.md)
- CutAgent (MIT) EDL: `{version, inputs[], operations[], output:{path,codec}}`; ops run sequentially, `$N` references output of op N, `$input.N` an input file; ops: trim, split, concat, reorder, extract, fade, speed, crop, resize, mix_audio, volume, replace_audio, normalize (`target_lufs`), text, animate; `cutagent validate edit.json` dry-run with structured errors `{code,message,recovery,context}`; `dump_all_schemas()` emits JSON schemas for LLM tool registries; ffmpeg is the only subprocess — [CutAgent README](https://github.com/DaKev/cutagent)
- OpenChatCut is an AGPL open-source editor with agent + MCP support, word-level transcription and text-based cuts (delete words to cut video) — [OpenChatCut README](https://raw.githubusercontent.com/0xsline/OpenChatCut/main/README.md)
- Meta's LAVE (IUI 2024) is an LLM plan-and-execute video-editing agent; it cites text-based editing over time-aligned transcripts as the dominant approach — [LAVE paper](https://arxiv.org/html/2402.10294v1)
- Descript Underlord: "works on the transcript rather than the timeline"; can run multi-step workflows (rough cut, style visuals, add B-roll, apply Eye Contact/Studio Sound) from one prompt — [Descript Underlord primer](https://www.descript.com/blog/article/underlord-ai-video-editor-primer). Help center: beta; runs on models from several providers with a model picker ("Auto" lets Descript choose); each prompt charges credits for reasoning plus any tool/effect applied; cost varies between runs — [Descript help](https://help.descript.com/hc/en-us/articles/36803785502221-Underlord-beta-Your-AI-co-editor-in-Descript)
- Gling: transcribes talking-head footage, proposes cuts for bad takes, silences and filler words; user reviews proposed cuts; edits via transcript text; exports MP4 or NLE timelines (timelines need paid desktop plan) — [gling.ai](https://www.gling.ai); [Gling AI editor page](https://www.gling.ai/ai-video-editor)
- auto-editor (Unlicense / public domain): cuts by audio loudness (default `--edit audio:threshold=0.04`) or motion; margin padding default 0.2 s (`--margin 0.3s,1.5sec`); `--when:N speed:1.5` speeds up labelled sections; exports Premiere XML, Resolve, Final Cut Pro, ShotCut, Kdenlive, CMX3600 EDL, clip-sequence — [auto-editor README](https://github.com/WyattBlue/auto-editor)
- Remotion docs include a guide on building a timeline UI and a `@remotion/timeline` package — [Remotion building a timeline](https://remotion.dev/docs/building-a-timeline); [Remotion timeline usage](https://www.remotion.dev/docs/timeline/usage)

### Inferences
- A sensible minimal plan schema (design synthesis from the sources above; validate with Claude structured outputs, which forbid recursive schemas and `oneOf` — see Q3):
  ```json
  {
    "version": 1,
    "fps": 30, "width": 1920, "height": 1080,
    "sources": {"cam": "s3://.../raw.mp4"},
    "segments": [
      {"id":"s1","source":"cam","in":12.34,"out":18.90,"speed":1.0,
       "beat":"hook","why":"strongest opening line; drops 3.2s of silence before it"}
    ],
    "overlays": [
      {"id":"t1","type":"title","at":0.0,"dur":2.5,"text":"3 xato","preset":"pop","anchor":"top","why":"names the topic in first 3s"},
      {"id":"l1","type":"lower_third","at":1.0,"dur":4.0,"text":"Shahzod · Chipr","preset":"slide"},
      {"id":"b1","type":"broll","at":40.0,"dur":4.0,"query":"laptop keyboard typing","why":"covers jump cut"}
    ],
    "captions": {"style":"word_highlight","font":"Montserrat","words_per_page":4},
    "audio": {
      "music": {"query":"upbeat lo-fi","target_lufs":-18,"duck_db":-12},
      "sfx": [{"at":2.5,"name":"pop"}],
      "cleanup": {"denoise":"deepfilternet3","loudnorm":{"I":-16,"TP":-1.5,"LRA":11}}
    },
    "reels": {"layout":"face_track|split","safe_margins":true}
  }
  ```
  Keep times in source seconds (float) as video-use/CutAgent do; render service maps to output timeline. Keep `overlays` flat (no nesting) so the schema stays structured-outputs-compatible. Every segment/overlay carries `why`, matching the `reason` field pattern from video-use.
- OTIO is worth emitting as an *export* (for Resolve/Premiere handoff), not as the internal plan: its schema is NLE-centric, lacks captions/music/ducking semantics, and is too nested for LLM structured outputs.
- Twick is the closest existing open JSON that already carries animations + text effects + captions; its element shape (`s`,`e`,`props`,`frame`) is a reasonable borrowing if a browser preview editor is wanted later.

### Gaps
- No public documentation of the internal timeline/plan schema of Descript, Gling, Klippy or Opus Clip was found; Klippy turned up nothing at all in searches.
- Twick's license is not stated on its docs page (check repo LICENSE); Motion Canvas's license could not be fetched (GitHub and npm blocked) — believed MIT but unverified here.

## Q2. Rendering engines: ffmpeg, Remotion, Revideo, MoviePy, Motion Canvas, Lottie; speed and GPU

### Takeaway
ffmpeg filter graphs cover every effect in the plan (concat, setpts speed, libass captions, overlay, sidechaincompress ducking, loudnorm) with NVENC encoding at 200–900 fps/engine at 1080p; Remotion gives the best "designed" titles/captions but is source-available with a company license ($25/seat/mo or $0.01/render with $100/mo minimum for companies >3 people) and no GPU on Lambda; Revideo (MIT) is the open alternative with parallel ffmpeg workers but no published benchmarks.

### Cited Findings
**ffmpeg filters (official docs, ffmpeg-filters.html)**
- `sidechaincompress` defaults: level_in 1, mode downward, threshold 0.125 (range 0.00097563–1), ratio 2 (1–20), attack 20 ms (0.01–2000), release 250 ms (0.01–9000), makeup 1 (1–64), knee 2.82843, link average, detection rms, level_sc 1, mix 1 — [ffmpeg filters](https://ffmpeg.org/ffmpeg-filters.html)
- `loudnorm` defaults: I -24 (range -70..-5), LRA 7 (1..50), TP -2 (-9..0), linear true, dual_mono false, print_format none|summary|json, `measured_*` for two-pass — [ffmpeg filters](https://ffmpeg.org/ffmpeg-filters.html)
- `afftdn` defaults: nr 12 dB (0.01–97), nf -50 dB, noise type white|vinyl|shellac|custom, tn (track noise) off, residual floor -38 dB; `speechnorm` defaults peak 0.95, expansion 2.0, compression 2.0; `amix` options inputs (2), duration longest|shortest|first, dropout_transition 2 s, weights, normalize on by default; `atempo` 0.5–100 (above 2 skips samples; chain instances) — [ffmpeg filters](https://ffmpeg.org/ffmpeg-filters.html)
- `drawtext`: fontfile (mandatory without fontconfig), text/textfile, x/y expressions default 0, fontsize default 16, fontcolor default black, box 0/1, alpha 0–1, expansion none|normal — [ffmpeg filters](https://ffmpeg.org/ffmpeg-filters.html)
- Ducking recipe tested on FFmpeg 6.1: `[bg][voice]sidechaincompress=threshold=0.02:ratio=4:attack=200:release=1000[ducked]` then `amix` the voice back in — [ffmpeg cookbook: audio ducking](https://ffmpeg-cookbook.pages.dev/en/articles/audio-ducking/); ffmpeg-user list recommends sidechaincompress + amix — [ffmpeg-user Nov 2024](https://ffmpeg.org/pipermail/ffmpeg-user/2024-November/058872.html)
- video-use render notes: per-segment extract then lossless concat (`-c copy`) rather than one giant filtergraph; 30 ms `afade` at every segment boundary; overlays via `setpts=PTS-STARTPTS+T/TB`; subtitles applied last — [video-use SKILL.md](https://cdn.jsdelivr.net/gh/browser-use/video-use@main/SKILL.md)
- Burning ASS: `ffmpeg -i in.mp4 -vf "ass=karaoke.ass" -c:v libx264 -crf 18 -c:a copy out.mp4`; ffmpeg must be built with libass (Homebrew default build lacks it) — [n8n karaoke workflow](https://n8n.io/workflows/18486-burn-word-highlighted-karaoke-captions-onto-videos-with-ffmpeg-and-ffprobe/)

**NVENC**
- NVIDIA Video Codec SDK 13.0 app note, 1080p YUV420 8-bit per NVENC engine, H.264: P1 CBR 855/868/910/977 fps (Turing/Ampere/Ada/Blackwell); P5 VBR HQ 264/266/283/317; P7 VBR HQ 207/213/211/227. HEVC P5 VBR HQ 334/335/411/521. Some chips (e.g. GP104, AD104) carry 2–3 engines; a single session cannot exceed per-engine throughput unless Split Frame Encoding (Ada, HEVC/AV1, SDK 12+). Consumer GeForce cards: max 8 concurrent encode sessions per system; Quadro/datacenter unrestricted — [NVENC application note](https://docs.nvidia.com/video-technologies/video-codec-sdk/13.0/nvenc-application-note/index.html)
- AWS reported ~68% better price/performance for GPU (NVENC) vs x264 at 1080p on FFmpeg 6.0 — [AWS compute blog](https://aws.amazon.com/blogs/compute/optimizing-video-encoding-with-ffmpeg-using-nvidia-gpu-based-amazon-ec2-instances/)
- NVIDIA claims Turing NVENC at slow/veryslow presets matches or beats libx264 High profile quality — [NVIDIA Turing H.264 blog](https://developer.nvidia.com/blog/turing-h264-video-encoding-speed-and-quality/)

**Remotion**
- Free License: individuals, for-profit orgs "up to 3 employees", non-profits, evaluators; eligible users may modify source; "not allowed to copy or modify Remotion code for the purpose of selling" — [Remotion LICENSE.md](https://github.com/remotion-dev/remotion/blob/main/LICENSE.md)
- Company License (required otherwise): "Remotion for Creators" $25/month/seat; "Remotion for Automators" $0.01 per render billed in $10 blocks of 1,000 renders with $100 monthly minimum (automation devs don't need Creator seats); Enterprise from $500/month — [Remotion pricing](https://www.remotion.dev/docs/license/pricing)
- Remotion describes all its products as "source-available", free for individuals and small businesses — [remotion.dev/lambda](https://www.remotion.dev/lambda)
- SSR: `renderMedia()` Node/Bun API; Render Server template (`npx create-video@latest --render-server`); `ensureFfmpeg()/ensureFfprobe()`; Docker guide; Cloud Run package is alpha and "not actively being developed"; SSR sends telemetry only when `licenseKey` set — [Remotion SSR](https://www.remotion.dev/docs/ssr)
- Lambda: many functions render chunks in parallel, one stitches; 15-min AWS timeout; default 1000 concurrent functions/region; disk 512 MB–10240 MB (max ~32 min FHD at 2048 MB, ~2 h 40 min at 10240 MB); no AV1 — [Remotion Lambda](https://www.remotion.dev/docs/lambda)
- Lambda benchmarks: 80 s video in 15 s; 2-hour video in 12 min (`--frames-per-lambda=1080`, ARM64 2048 MB, warm, us-east-1); cost "from $0.01 per minute" (excl. S3/transfer) — [remotion.dev/lambda](https://www.remotion.dev/lambda)
- Performance: use `<Video>` from `@remotion/media`; `npx remotion benchmark` to tune `--concurrency` (default half of threads); GPU-dependent CSS (box-shadow, gradients, filter) bottlenecks on GPU-less cloud instances — replace with precomputed images; png slower than jpeg; vp8/vp9 slow — [Remotion performance](https://www.remotion.dev/docs/performance)
- GPU: headless Chromium disables GPU by default, "significantly" slowing WebGL/canvas/CSS effects; enable with `--gl`; Lambda has no GPU; cloud GPU example doc exists — [Remotion GPU](https://www.remotion.dev/docs/gpu)
- Parallel encoding (frame render overlapping encode) adds ~30–80 MB RAM for 1080p; on by default from v4.0.534 — [Remotion parallel encoding](https://www.remotion.dev/docs/parallel-encoding)
- Community server guide: 4 GB+ RAM recommended; bundling per request caused >5 min waits — bundle once — [DEV guide](https://dev.to/hearts_ms_dc3f0d7657c8da/automated-video-generation-with-n8n-and-remotion-server-setup-guide-3c9e)
- `@remotion/lottie` wraps lottie-web; frames seeked with `.goToAndStop()`; expressions may render non-deterministically causing flicker (upstream lottie-web issue) — [Remotion Lottie](https://www.remotion.dev/docs/lottie)

**Revideo / Motion Canvas / MoviePy / Lottie renderers**
- Revideo: MIT; "borrows concepts from Remotion and Rive"; scenes are generator functions (`makeScene2D`, `createRef`, `waitFor`); `<Video/>`/`<Audio/>` with frame-accurate sync; `renderVideo()` or CLI render endpoint; runs anywhere Node + headless browser run; `workers:` splits render across ffmpeg workers (memory-heavy); projects with `<Video/>` render much slower; no benchmark numbers — [revideo README](https://github.com/redotvideo/revideo); [Revideo slow rendering](https://docs.re.video/common-issues/slow-rendering)
- MoviePy 2.x: MIT (per PyPI); v2.0 broke the `moviepy.editor` namespace; ffmpeg auto-downloaded by imageio; "slower than using ffmpeg directly due to heavier data import/export" — [MoviePy PyPI](https://pypi.org/project/moviepy/); [MoviePy v2 upgrade guide](https://zulko.github.io/moviepy/getting_started/updating_to_v2.html)
- rlottie (Samsung, C++) is Expat/MIT — [Guix rlottie package](https://packages.guix.gnu.org/packages/rlottie/0.2); ThorVG is MIT and became the Lottie renderer for dotLottie players in 2024 — [ThorVG Wikipedia](https://en.wikipedia.org/wiki/Thor_Vector_Graphics); [dotlottie-rs](https://github.com/LottieFiles/dotlottie-rs)
- Shotstack publishes a "7.4x faster" render benchmark vs unnamed competitors — [Shotstack benchmark](https://shotstack.io/learn/rendering-speeds-benchmark/)

### Inferences
- For a K8s+GPU team: ffmpeg + libass + NVENC is the self-hosted default for cuts/speed/captions/mix; a 5-min 1080p30 output (9,000 frames) encodes in ~10–40 s on one NVENC engine at P5–P7 given the SDK table, so render time will be dominated by decode + filter CPU work and any browser-rendered overlay layers, not encoding.
- Remotion is only cost-free if the company has ≤3 employees; otherwise Automators ($0.01/render, $100/mo minimum) is cheap for an automated product, but the license forbids reselling modified Remotion code and headless Chrome without GPU is slow for CSS-heavy animations. Revideo (MIT) is the license-safe browser renderer; expect to self-benchmark.
- Hybrid architecture implied by the sources: render motion-graphic overlays (titles, pops, lower thirds, Lottie) as transparent clips (Remotion/Revideo/rlottie → ProRes 4444 or PNG sequence), then composite + captions + audio in one ffmpeg pass with NVENC. This mirrors video-use's `overlays[]` of pre-rendered `render.mp4` files.

### Gaps
- No independent x-realtime numbers for Remotion SSR or Revideo on fixed hardware; Remotion only says "aims to perform similarly to traditional editors" and Lambda-specific figures.
- ffmpeg docs sections for `subtitles/ass` options, `setpts`, `xfade`, `concat` could not be extracted from the very large filters page in this session (page is ~590 k chars); defaults above are for the filters that were reachable.
- Motion Canvas license/maintenance status not verified (fetch blocked).

## Q3. LLM edit plan with Claude: prompting, structured outputs, limits, cost

### Takeaway
Use Claude structured outputs (`output_config.format` with a JSON schema, no recursion/oneOf) over a packed word-timestamp transcript plus silence/scene signals, require a `why` per edit, snap cuts to word boundaries with 30–200 ms padding, and cap effects per minute in the prompt; a 5-min video costs roughly $0.05–0.15 on Opus 5.5 / Sonnet 5.5 and under a cent on Haiku 5.5 (estimate).

### Cited Findings
- Structured outputs: send schema in `output_config.format` `{type:"json_schema", schema}`; SDK `client.messages.parse()` helper; stable on Claude API, Bedrock, Claude Platform on AWS, Google Cloud, Foundry; supported on Opus 5.5, Sonnet 5.5, Haiku 5.5 (and others). Supported schema features: object/array/string/integer/number/boolean/null, `enum`, `const`, `anyOf`, `allOf` (with exceptions), `$ref/$defs`, `required`, `additionalProperties:false`, string formats (date-time, uuid, uri…), array `minItems` only 0 or 1. Not supported: recursive schemas, `oneOf` (use `anyOf`), `not`, `anyOf` alongside `type`/`properties`. First request with a new schema compiles a grammar (extra latency); compiled grammars cached 24 h; changing `output_config.format` invalidates prompt cache; an extra system prompt describing the format adds input tokens; strict tool use (`strict:true`) shares the pipeline — [Claude structured outputs docs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs)
- Model prices (first-party API): claude-opus-5-5 $4 in / $20 out per MTok (cache reads $0.20); claude-sonnet-5-5 $2 / $10 (cache reads $0.10); claude-haiku-5-5 $0.10 / $0.50 for prompts ≤100K tokens ($0.50/$2.50 beyond). Batch API runs at 50% cost. Prompt cache reads ~0.1x, writes ~1.25x. Opus 5.5 and Sonnet 5.5: thinking cannot be disabled (control via `output_config.effort`), forced `tool_choice: any/tool` returns 400 (use structured outputs or `auto`+`strict`), assistant prefill returns 400. Haiku 5.5 has no server-side refusal fallback — [claude-api skill, cached 2026-11-03; live pricing at platform.claude.com](https://platform.claude.com/docs/en/build-with-claude/structured-outputs)
- video-use prompting rules for the editor LLM: cut start/end must fall on transcript word boundaries; pad boundaries 30–200 ms because ASR timestamps drift 50–100 ms; prefer silences ≥400 ms as cut points, 150–400 ms only with visual check, avoid <150 ms; keep unavoidable slips when no better take exists and note in `reason`; if over budget drop a beat or trim tails and report the new total; return JSON only; read a packed transcript (`takes_packed.md`) not raw JSON; describe the plan in 4–8 sentences and wait for user approval before cutting. On SFX density: ~20 stock effects in 18 s "reads as generic" vs ~8 "reads as designed"; tie each effect to a visible event — [video-use SKILL.md](https://cdn.jsdelivr.net/gh/browser-use/video-use@main/SKILL.md)
- CutAgent exposes `dump_all_schemas()` JSON schemas for tool registries and a validate/dry-run step before execution — [CutAgent README](https://github.com/DaKev/cutagent)
- Descript Underlord charges credits for the "agent brain" reasoning plus each tool invoked; models selectable; output varies between runs — [Descript help](https://help.descript.com/hc/en-us/articles/36803785502221-Underlord-beta-Your-AI-co-editor-in-Descript)
- "Prompt-Driven Agentic Video Editing System" (arXiv 2509.16811) and LAVE (arXiv 2402.10294) are the academic references for LLM plan-and-execute editing — [arXiv 2509.16811](https://arxiv.org/html/2509.16811v1); [LAVE](https://arxiv.org/html/2402.10294v1)

### Inferences
- Token budget for a 5-minute talking-head video (estimate): ~750–850 spoken words. A packed transcript line format (`12.34 12.61 salom`) is ~8 tokens/word → ~7k tokens; full word-level JSON would be 2–3x that. Add ~2k system prompt + rules, ~1k for signals (silence runs, scene cuts, loudness, face-count per shot) → ~10k input. Plan output with `why` fields ≈ 2–4k tokens. Cost ≈ Opus 5.5: $0.04 + $0.06 ≈ $0.10; Sonnet 5.5: ≈ $0.05; Haiku 5.5: ≈ $0.003. Batch API halves these; caching the system prompt + schema preamble cuts input cost ~90% on repeat.
- Prompt pattern to adopt (synthesised from video-use + Descript + structured-outputs constraints): (1) system: role, hard rules (word-boundary cuts, padding, min silence, max densities), style presets available (enum), language/font notes; (2) user: packed transcript + signals + target duration/aspect + brand; (3) `output_config.format` = plan schema with `why` required on every segment/overlay; (4) deterministic post-validator (non-LLM) that checks times ∈ source range, no overlaps, densities, then a dry-run render of the EDL (CutAgent-style `validate`).
- Density caps are a product decision, not a published number: the only sourced datapoint is video-use's SFX guidance (~8 effects per 18 s already reads "designed"; 20 reads generic). A conservative starting cap: ≤1 title/pop animation per 10–15 s, ≤1 SFX per 5 s, 1 lower third per speaker intro, B-roll ≤30% of runtime. Treat as tunable.
- Prefer `anyOf` with a discriminator string (`type`) for overlay variants; avoid nested overlay-in-segment to keep the schema shallow and grammar compilation fast.

### Gaps
- No published prompt text from OpenCut, Descript Underlord, Gling, or any "Cursor for video" product; only video-use (browser-use) publishes a full editor brief.
- No published study on "animations per minute" vs retention; caps above are inferred.
- Structured-outputs doc excerpt was truncated before the full "not supported" list (max nesting depth / enum size limits unknown).

## Q4. Captions: styled word-highlighted captions, ASS/libass, Remotion, Uzbek Latin fonts

### Takeaway
Two production paths: libass karaoke tags (`\k`, `\kf`, `\t`, `\pos`, `\fad`) burned by ffmpeg's `ass=` filter (fully self-hosted, deterministic), or Remotion's `createTikTokStyleCaptions` + Word Highlight element (nicer typography, license cost). Uzbek Latin needs fonts that render U+02BB (ʻ) tightly after O/G; the alphabet is mid-reform (Oʻ→Ö, Gʻ→Ğ) so plan for both.

### Cited Findings
- ASS karaoke: durations in centiseconds (100 = 1 s); `\k` switches syllable from secondary to primary colour instantly at syllable start; `\K`/`\kf` sweep fill across the syllable; `\ko` like `\k` but hides border until start. `\t(t1,t2,accel,style)` animates overrides between ms offsets (accel 1 linear); `\fad(in,out)` ms; `\fade(a1,a2,a3,t1..t4)`; `\move`, `\pos(x,y)`, `\an` 1–9 numpad alignment, `\fs`, `\fscx/\fscy` %, `\bord`, `\shad`, `\frz`, colours `&H<bb><gg><rr>&` (BGR, opposite of HTML), `\p` drawing mode with `m n l b s p c` commands — [Aegisub ASS tags](https://aegisub.org/docs/latest/ass_tags/)
- ffmpeg `subtitles=`/`ass=` hands the .ass to libass which renders every `\kf`, `\an`, `\pos` onto frames; build must include libass — [n8n karaoke workflow](https://n8n.io/workflows/18486-burn-word-highlighted-karaoke-captions-onto-videos-with-ffmpeg-and-ffprobe/); [DEV: captions one word at a time](https://dev.to/danielrusnok/captions-that-read-along-one-word-at-a-time-3alg)
- Remotion `@remotion/captions`: `Caption {text (leading space as delimiter), startMs, endMs, timestampMs, confidence|null, pageBreakAfter?}`; `createTikTokStyleCaptions({captions, combineTokensWithinMilliseconds, breakOnSilenceAfterMilliseconds?})` returns `pages[{text,startMs,durationMs,tokens[{text,fromMs,toMs}]}]`; low combine value → word-by-word, example uses 1200 ms; works in browser/Node/Bun — [Remotion TikTok-style captions](https://www.remotion.dev/docs/captions/create-tiktok-style-captions)
- Remotion "Word Highlight Captions" element builds on createTikTokStyleCaptions, Montserrat via Google Fonts, `fitText` from @remotion/layout-utils; install via `npx remotion elements use`; highlight active token when current time ∈ [fromMs,toMs] (example colour #39E508) — [Remotion word highlight element](https://www.remotion.dev/elements/captions/word-highlight-captions/); [Remotion displaying captions](https://www.remotion.dev/docs/captions/displaying)
- OpusClip API: word timing drives word-by-word reveal for burned-in captions; sidecar SRT/VTT otherwise — [OpusClip add captions API](https://www.opus.pro/blog/add-captions-to-video-api)
- Forced alignment: WhisperX uses per-language phoneme wav2vec2 models; "if the detected language is not in this list, you need to find a phoneme-based ASR model from huggingface"; Whisper's own word timestamps are "too unreliable" per the WhisperX paper — [WhisperX README](https://github.com/m-bain/whisperx); [WhisperX paper](https://arxiv.org/html/2303.00747v2). Vendor pages report Whisper large-v3-turbo >25% WER on Uzbek, and a fine-tuned checkpoint BuzzASR/uzbek (whisper-large-v3) exists — [ElevenLabs Uzbek STT page](https://elevenlabs.io/speech-to-text/uzbek); [BuzzASR/uzbek](https://huggingface.co/BuzzASR/uzbek)
- Uzbek Latin: Oʻ/Gʻ are not precomposed; they are O/G + U+02BB MODIFIER LETTER TURNED COMMA — [Wikipedia Oʻ](https://en.wikipedia.org/wiki/O%CA%BB). Type-design guidance: keep spacing between O/G and the okina tight to avoid holes; users often type a straight quote or apostrophe instead, which is incorrect but common; in some fonts the okina differs in size from a quotation mark — [type.today Uzbek](https://type.today/en/journal/uzbek)
- Alphabet reform: a signed law updates the Latin alphabet replacing Oʻ with Ö and Gʻ with Ğ — [gov.uz notice](https://gov.uz/en/yoshlar/news/view/246056); reported Aug 2026 as a four-letter reform with "cautious support" — [Kursiv, 2026-08-25](https://uz.kursiv.media/en/2026-08-25/four-letter-reform-uzbekistans-new-latin-alphabet-wins-cautious-support/amp/)

### Inferences
- Self-hosted path: generate ASS from word timestamps — one Dialogue line per "page" (3–5 words), each word wrapped in `{\k<cs>}` for instant highlight or use `\t` on `\1c`/`\fscx` to animate a "pop" on the active word; `\an2`/`\an5` + `\pos` for placement; `\bord`/`\shad` for TikTok-style outline. Normalize Uzbek text before rendering: map `'`, `’`, `‘`, `ʼ` after o/g to U+02BB (or to Ö/Ğ if the new orthography is adopted), and pick a font tested for U+02BB (Montserrat/Inter-class Google Fonts generally include it, but verify cmap per family — not sourced).
- Word timestamps for Uzbek need a CTC alignment model; absent one, whisper-timestamped/stable-ts cross-attention timing or a fine-tuned Uzbek wav2vec2 would be the fallback — treat as a transcription-pipeline concern (other researcher).

### Gaps
- No source lists specific Google Fonts families verified for Uzbek Latin (the type.today article's list is in an image).
- Captions.ai publishes no engineering details on its caption renderer; only help docs on manual timing adjustment — [Captions help](https://captions.ai/help/docs/captions/adjust-timing).
- Whether WhisperX has a bundled `uz` alignment model was not confirmed.

## Q5. Audio cleanup: noise removal and leveling

### Takeaway
DeepFilterNet (MIT/Apache-2.0, 48 kHz, RTF ~0.1–0.2 single-thread CPU) plus ffmpeg `loudnorm` (two-pass) is the self-hosted default; hosted options are ElevenLabs Voice Isolator ($0.12/min), Auphonic (free 2 h/month, API on all tiers), and Adobe Enhance Speech (no public API confirmed).

### Cited Findings
- DeepFilterNet: dual-licensed MIT or Apache-2.0 (code and weights); DF1/DF2/DF3 models; full-band 48 kHz only (`deep-filter` CLI accepts 48 kHz WAV); Rust binary with no Python deps; `-D` compensates STFT+lookahead delay; `--pf` post-filter "slightly over-attenuates very noisy sections"; PyTorch backend can use GPU; LADSPA plugin for PipeWire — [DeepFilterNet README](https://github.com/Rikorose/DeepFilterNet)
- DeepFilterNet (v1) RTF 0.19 single-threaded notebook CPU — [arXiv 2110.05588 / abs 2305.08227 page](https://arxiv.org/abs/2305.08227); DeepFilterNet2 paper: on Core i5-8250U, RTF 0.03 for RNNoise vs 0.11 for DeepFilterNet(2), PESQ 2.81 vs 2.33, STOI 0.942 vs 0.922 — [DeepFilterNet2 paper](https://arxiv.org/pdf/2205.05474)
- RNNoise: BSD 3-Clause — [xiph rnnoise COPYING](https://gitlab.xiph.org/xiph/rnnoise/-/blob/master/COPYING); described as a stream-oriented C library needing a wrapper for file processing — [Cleanvoice RNNoise alternatives](https://cleanvoice.ai/blog/rnnoise-alternative/)
- ElevenLabs Voice Isolator: $0.12/min on the official API pricing page; 1,000 credits/min in help docs; fal.ai resells at $0.10/min — [ElevenLabs API pricing](https://elevenlabs.io/pricing/api); [ElevenLabs help](https://help.elevenlabs.io/hc/en-us/articles/26446706351377-How-much-does-Voice-Isolator-cost); [fal.ai](https://fal.ai/models/fal-ai/elevenlabs/audio-isolation/llms.txt)
- Auphonic: free 2 h processed audio/month (with jingle); recurring plans S 9 h, M 21 h, L 45 h, XL 100 h, XXL 250 h per month (yearly −20%); one-time packs 5–3,000 h never expire; API included on Free and paid tiers; >1,000 h/month contact sales — [Auphonic pricing](https://auphonic.com/pricing). Third-party guides put the entry plan at ~$11/month (unverified) — [toolradar](https://toolradar.com/tools/auphonic/pricing)
- Adobe Enhance Speech: Premium "Enhance up to 4 hours a day, files up to 1 GB", now sold via Adobe Firefly Pro; free tier 1 h/day, 500 MB; no API mentioned on plans page — [Adobe Podcast plans](https://podcast.adobe.com/en/plans). Competitor Cleanvoice states Adobe Podcast has no public API (not authoritative) and prices its own API from $0.01/min at enterprise volume — [Cleanvoice](https://cleanvoice.ai/blog/adobe-podcast-api-review/). Reviews: Enhance Speech v2 "mainly suitable for minor tasks in fairly quiet recordings", struggles at very low SNR — [ProVideo Coalition](https://www.provideocoalition.com/adobe-enhance-speech-v2-tested/)
- ffmpeg `loudnorm` defaults I -24 / LRA 7 / TP -2 with `measured_*` for linear two-pass; `afftdn` nr 12 dB default; `speechnorm` peak 0.95 — [ffmpeg filters](https://ffmpeg.org/ffmpeg-filters.html)
- Demucs weights licensing is disputed in a HF thread (model card says MIT; maintainer earlier said weights "for research purpose") — [HTDemucs discussion](https://huggingface.co/adefossez/HTDemucs/discussions/1)

### Inferences
- Pipeline: DeepFilterNet3 (resample to 48 kHz) → optional `afftdn` for residual hum → `loudnorm` two-pass to I=-16 LUFS / TP=-1.5 (platform-typical for social; ffmpeg default -24 is broadcast) → `speechnorm` only if dynamics still uneven. RTF ≈0.1 on CPU means a 5-min track denoises in ~30 s single-threaded; GPU PyTorch path faster.
- Demucs is a music source separator, not a speech denoiser; only relevant to strip background music from source audio, and its weight license is unclear — avoid for commercial use unless clarified.

### Gaps
- No controlled benchmark comparing DeepFilterNet3 vs ElevenLabs vs Adobe vs Auphonic on the same corpus.
- Auphonic exact USD prices per tier didn't render from the pricing page; Adobe Premium price not shown.
- Demucs code license not fetched (GitHub timed out).

## Q6. Music: royalty-free APIs, AI generation, mood matching, ducking

### Takeaway
Epidemic Sound (Partner API with free prototyping tier) and Artlist (Enterprise API, sales-gated) are the only licensed libraries with real APIs; Pixabay/FMA have no documented music endpoint; Uppbeat's API page is marketing only. AI music: Stable Audio 2.5 ≈ $0.20/generation via API; Suno has no official self-serve API; MusicGen weights are CC-BY-NC (no commercial use). Ducking is a one-line ffmpeg `sidechaincompress`.

### Cited Findings
- Epidemic Sound Partner API: platform gives users catalog + tools; partner holds the license so end users need no Epidemic account; access gated by partnership agreement; free prototyping tier with full catalog + all endpoints + one portal seat, no contract/credit card; auth via API key, partner token or OAuth 2.0; OpenAPI spec and Swagger at partner-content-api.epidemicsound.com/swagger — [Epidemic developers](https://developers.epidemicsound.com/docs/); [Epidemic API blog](https://www.epidemicsound.com/blog/epidemic-sound-api/)
- Artlist Enterprise API: browse, stream, search, download songs; access via sales/account manager; docs last updated Jan 2026; a separate "Music API" blog mentions usage analytics and a Clearlist API for clearance — [developer.artlist.io](https://developer.artlist.io/welcome); [Artlist blog](https://artlist.io/blog/your-fast-track-to-better-app-audio-with-the-artlist-music-api/)
- Uppbeat: API page presents an upcoming/new developer product with no endpoint docs (page rate-limited during fetch) — [uppbeat.io/api](https://uppbeat.io/api)
- Pixabay API: images `GET /api/` and videos `GET /api/videos/`; no audio/music endpoint; 100 requests/60 s per key; responses must be cached 24 h; no systematic mass downloads; Content License; attribution requested; no permanent hotlinking — [Pixabay API docs](https://pixabay.com/api/docs/)
- Free Music Archive: legacy endpoint `freemusicarchive.org/api/get/` listed on RapidAPI as not currently available; no official docs found — [RapidAPI FMA](https://rapidapi.com/blog/directory/free-music-archive)
- Stable Audio 2.5: fal.ai $0.20 per generation; Stability developer platform reportedly $0.20 regardless of duration; one source reports a later cut to $0.08 (uncorroborated) — [fal.ai Stable Audio 2.5](https://fal.ai/models/fal-ai/stable-audio-25/text-to-audio/llms.txt); [usagepricing price cut](https://www.usagepricing.com/blueprint/activity/stability-ai-2026-10-23-stable-audio-api-price-cut)
- MusicGen: code MIT, weights CC-BY-NC 4.0 (non-commercial) — [MusicGen model card](https://huggingface.co/spaces/CryptoThaler/melody/blob/main/model_cards/MUSICGEN_MODEL_CARD.md)
- Suno: no self-serve public API; third-party wrappers charge ~$0.11–0.25 per song; consumer paid plans grant commercial rights but cap downloads (Pro 20/month, Premier 60 per one source) — [diyai Suno pricing](https://diyai.io/ai-tools/audio-generation/suno-pricing/); [costbench Suno API](https://costbench.com/software/ai-music-apis/suno-api/)
- Ducking: `sidechaincompress` with music as main input and voice as sidechain; tested params threshold 0.02, ratio 4, attack 200, release 1000, then `amix` — [ffmpeg cookbook](https://ffmpeg-cookbook.pages.dev/en/articles/audio-ducking/); defaults in [ffmpeg filters](https://ffmpeg.org/ffmpeg-filters.html)

### Inferences
- Mood matching: have the LLM emit `music.query` (mood/genre/BPM tags from the plan schema) and resolve against Epidemic's search endpoint (tags/moods) or a self-hosted licensed library indexed with text embeddings; no source documents an off-the-shelf mood matcher.
- Ducking in-plan: expose `duck_db` and `release_ms` in the schema; map to `sidechaincompress=threshold≈0.02–0.05:ratio=4–8:attack=100–200:release=800–1200` and run `loudnorm` after the mix so final loudness is stable.
- For a self-host-preferring team, Epidemic's free prototyping tier is the cheapest way to validate before a partnership contract; Stable Audio 2.5 at $0.20/track is cheap enough for per-video generation if licensing of generated output is acceptable (not researched).

### Gaps
- No Epidemic/Artlist partner pricing found (contract-based).
- Suno official API terms not found; Stable Audio current official per-generation price conflicts across sources.
- LottieFiles API: no developer API docs surfaced (see Q7).

## Q7. Animations / B-roll: Lottie, hand-drawn style, AI video gen, stock APIs, embedding match

### Takeaway
Free LottieFiles animations are under the Lottie Simple License (commercial OK) and render self-hosted via rlottie/ThorVG (MIT) or lottie-web in Remotion (flicker caveat); stock B-roll via Pexels (200 req/h free) or Pixabay (100 req/min); AI B-roll costs $0.04–0.40 per second of video; CLIP/SigLIP + PySceneDetect is the open pattern for keyword→clip matching.

### Cited Findings
- LottieFiles free animations: Lottie Simple License — free commercial use in projects/websites/apps; redistributed or modified versions stay under the same license; premium animations need a paid plan — [LottieFiles licensing help](https://help.lottiefiles.com/animation-licensing-basics-); [LottieFiles commercial use](https://help.lottiefiles.com/hc/en-us/articles/900002438343-Can-I-use-a-free-animation-on-Lottiefiles-for-commercial-business-use). Pricing pages show Individual ≈ $9.99/month and Enterprise contact-sales; no API tier listed — [LottieFiles pricing](https://lottiefiles.com/pricing/)
- Lottie renderers: rlottie Expat/MIT — [Guix](https://packages.guix.gnu.org/packages/rlottie/0.2); ThorVG MIT, Lottie support since 2023 with LottieFiles contributions, used by dotLottie-rs — [Wikipedia ThorVG](https://en.wikipedia.org/wiki/Thor_Vector_Graphics); `@remotion/lottie` + lottie-web (expression nondeterminism may flicker) — [Remotion Lottie](https://www.remotion.dev/docs/lottie)
- Pexels API: default 200 requests/hour and 20,000/month; unlimited free if the platform credits Pexels/photographers (send a demo); rate-limit headers only on successful responses; content free to use within terms; must link back to Pexels; one localized page noted new API key issuance paused (date unknown) — [Pexels API docs](https://www.pexels.com/api/documentation/); [Pexels help](https://help.pexels.com/hc/en-us/articles/900005852323)
- Pixabay videos endpoint, 100 req/min, 24 h caching, Content License — [Pixabay API docs](https://pixabay.com/api/docs/)
- AI video per-second prices (json2video table verified 2026-12-06): Runway Gen-4.5 $0.12/s (official); Kling 3.0 $0.09 silent / $0.13 audio (Runway API), Kling 3.0 Turbo 720p $0.095, 1080p $0.119 (Atlas); Kling 4.0 720p $0.1256, 1080p $0.188 (promo); Veo 3.1 $0.40/s audio ($0.20 silent) 720p/1080p, $0.60 4K (Vertex official); Veo 3.1 Fast 720p from $0.096; Hailuo 2.3 768p $0.056; Wan 3.0 720p $0.07, 1080p $0.14; Seedance 2.0 720p $0.18, 2.0 Mini $0.041 — [json2video model pricing](https://json2video.com/video-models/). Runway bills credits at $0.01 each; Gen-4 Turbo 5 credits/s ($0.05), Gen-4.5 12 credits/s — [Runway API pricing](https://docs.dev.runwayml.com/guides/pricing/)
- Kling official developer pricing is unit-based ($0.14 list per unit) per third-party reports; 5-s clip estimates range $0.42–0.84 depending on model/resolution — [Atlas Cloud Kling pricing](https://www.atlascloud.ai/blog/tips/kling-ai-api-pricing); [DEV Kling cost breakdown](https://dev.to/evan-dong/kling-ai-video-generation-pricing-complete-cost-breakdown-for-developers-2026-3fnp)
- Keyword→B-roll matching: Elastic's "Omnishot" demo cuts clips at scene boundaries with PySceneDetect, embeds clips and text into one vector space, nearest-neighbour search in Elasticsearch; sample clips from the Pexels API — [Elastic Search Labs](https://www.elastic.co/search-labs/blog/ai-video-search-jina-embeddings). AWS sample uses CLIP/OpenCLIP/SigLIP from Hugging Face for semantic video search — [AWS ML blog](https://aws.amazon.com/blogs/machine-learning/implement-semantic-video-search-using-open-source-large-vision-models-on-amazon-sagemaker-and-amazon-opensearch-serverless/). Roboflow/Vultr tutorials: extract frames → CLIP embed → vector DB → cosine search — [Roboflow](https://blog.roboflow.com/search-video-frames/); [Vultr](https://docs.vultr.com/semantic-video-frame-search-using-openai-clip-and-vector-database)
- PySceneDetect: BSD 3-Clause — [scenedetect.com copyright](https://scenedetect.com/copyright)
- Twick ships built-in text effects/animations (typewriter, stream-word, elastic, erase; fade, rise, breathe, blur, succession) usable as "pop" presets — [Twick architecture](https://ncounterspecialist.github.io/twick/docs/architecture)

### Inferences
- For "hand-drawn/stickman" style, the sourced options are: curated Lottie packs (Simple License) rendered via rlottie/ThorVG to RGBA frames and overlaid in ffmpeg; or AI image generation per keyword (not priced here). rough.js/Manim/Excalidraw were not covered by any source in this session — see Gaps.
- Cost sanity for AI B-roll: a 5-min video with 6 clips × 4 s at Kling 3.0 Turbo 1080p ≈ 24 s × $0.119 ≈ $2.86 per video; at Veo 3.1 Fast 720p ≈ $2.30; at Wan 3.0 720p ≈ $1.68. Stock (Pexels/Pixabay) is $0 but needs a CLIP/SigLIP reranker over candidate clips.
- Self-hosted stack: SigLIP/OpenCLIP (Apache-style models — check each model card) + PySceneDetect (BSD) + a vector DB; cache Pixabay results 24 h to comply with its terms.

### Gaps
- No sources found this session for rough.js, Manim, or Excalidraw as video-overlay tooling, nor an "AI stickman" generator; their licenses weren't checked.
- LottieFiles public search API: no developer documentation surfaced; only pricing and license pages.
- Official Kling and Veo rate cards not fetched directly; all from aggregator tables.

## Q8. 9:16 reframing: face tracking, AutoFlip, Opus Clip approach, split layouts

### Takeaway
Google's AutoFlip (MediaPipe, open source) is the reference design: shot detection → face/object detection → choose stationary/pan/track camera → smooth polynomial path → letterbox with blur if needed; Opus Clip layers active-speaker diarization and switches to saliency tracking for screen recordings; a YOLOv8-face + smoothed virtual camera is the common DIY pattern.

### Cited Findings
- AutoFlip (Google, Feb 2020, MediaPipe): shot boundaries via colour-histogram change against a sliding window; buffers each scene to optimise the whole scene; TFLite face/object detectors on CPU with per-type weights; three camera modes — stationary (fixed viewport), panning (constant velocity), tracking (follows subjects); smooths jittery boxes with a low-degree polynomial camera path (Euclidean-norm optimisation); best-effort padding/letterbox with detected solid colour or blurred frame; any input→any target aspect — [Google Research blog: AutoFlip](https://research.google/blog/autoflip-an-open-source-framework-for-intelligent-video-reframing/)
- Opus Clip Auto Reframe tracks moving/active speakers automatically; cannot be manually enabled but framing can be refined afterwards; multi-person footage uses diarization-based speaker switching; for screen recordings it uses saliency tracking (cursor/active region) and warns talking-head-tuned reframers produce bad output on screen recordings; two people on opposite sides confuse face trackers — [Opus help: face tracking](https://help.opus.pro/docs/article/how-to-enable-face-tracking); [Opus help: subject tracking](https://help.opus.pro/docs/article/subject-tracking); [Opus screen-recording blog](https://www.opus.pro/blog/screen-recording-to-shorts-api); [Opus auto-resize API blog](https://www.opus.pro/blog/auto-resize-video-api)
- OpusClip API: 1 credit = 1 min processing; 10-credit minimum per API project; API on Pro (Beta)/Max/Business; 15 h API video/month on Pro/Max; 30 req/min; 4 parallel projects (50 on Business); webhooks; max 10 h / 30 GB input — [OpusClip API overview](https://help.opus.pro/api-reference/overview)
- DIY components: yolo-face provides YOLOv8 face detectors trained on WIDERFace — [akanametov/yolo-face](https://github.com/akanametov/yolo-face); AI-Youtube-Shorts-Generator uses static face-centred crop for faces and motion tracking for screen recordings, output width = height × 9/16 — [SamurAIGPT smart cropping](https://www.mintlify.com/SamurAIGPT/AI-Youtube-Shorts-Generator/features/smart-cropping); ComfyUI smart-portrait-crop reframes with a smoothed virtual camera — [comfyui-smart-portrait-crop](https://comfy.icu/extension/aihangar111__comfyui-smart-portrait-crop); AutoClip publishes ASD (active speaker detection) + face/person weights — [AutoClip weights](https://huggingface.co/shubhdotai/autoclip)
- PySceneDetect (BSD-3) for shot boundaries — [scenedetect.com](https://scenedetect.com/copyright)

### Inferences
- Self-hosted reframe service: PySceneDetect for shots → YOLOv8-face (or MediaPipe Face Detector) per frame at reduced fps → per-shot decision (stationary if subject bbox variance small, else track) → smooth crop path (polynomial/EMA, clamp velocity) → ffmpeg `crop` with per-frame expressions or a pre-computed crop keyframe file → scale to 1080×1920. Add ASD (AutoClip weights) for multi-speaker switching.
- "Split" layouts (speaker on top, screen/B-roll below) are a plan-level decision: expose `reels.layout ∈ {face_track, split_top_bottom, pip}` in the schema; render as two ffmpeg `crop`+`scale` streams stacked with `vstack`/`overlay` on a 1080×1920 canvas; captions re-laid at `\an5` centre or lower-middle to respect platform safe zones.
- Opus Clip's per-content-type switching (face vs saliency) suggests classifying each shot as talking-head / screen-recording / other before choosing a tracker.

### Gaps
- MediaPipe AutoFlip's current repo status (legacy or maintained) could not be confirmed — the docs URL now 404s; the 2020 blog is the authoritative description.
- Adobe Auto Reframe internals not researched (no primary source in results).
- No open-source project was found that combines ASD + face tracking + 9:16 crop under a verified permissive license; candidates above need license checks.
