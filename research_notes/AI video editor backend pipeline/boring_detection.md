# Detecting boring / low-engagement segments and highlight moments in raw video (talking-head, screen recording, vlog)

Research date: 2026-12-09. Scope: signals, algorithms, models, products, costs, published thresholds. Target content: Uzbek-language educational lessons, so language-agnostic signals are flagged where relevant.

## KQ1. What measurable signals correlate with viewer drop-off / boredom?

### Takeaway
The strongest *published* signals are: (a) the intro window (first 15–30 s loses 20–40 %+ of viewers; YouTube's own report defines "Intro" as retention at 30 s), (b) video length (engagement median ~6 min, drops after), (c) visual transitions (61 % of MOOC interaction peaks coincide with visual transitions), and (d) acoustic prosody (loudness, F0, speech rate, jitter/shimmer correlate with human "clear language / vocal diversity / speed" ratings at r≈0.4–0.6). A librosa-feature classifier reached F1=0.90 at labelling 1-minute lecture clips "boring" from audio alone. Nobody publishes a validated per-segment "boredom" threshold; the numbers below are the closest thing.

### Cited Findings

Retention / intro window (creator-education, mostly vendor sources):
- YouTube's audience-retention report defines "Intro" as the percentage of the audience still watching after the first 30 seconds, and advises experimenting with the first 30 s — [YouTube Help: Measure key moments for audience retention](https://support.google.com/youtube/answer/9314415?hl=en)
- YouTube Creator Playbook "first 15 seconds": tease what's coming, get the creator/content on screen early, avoid flashy intros; for how-to videos preview the finished result in the opening seconds (2011-era guidance) — [YouTube blog](https://blog.youtube/creator-and-artist-stories/youtube-creator-playbook-tips-first-15/); [Hypebot repost](https://www.hypebot.com/youtube-creator-playbook-on-the-first-15-seconds.md)
- vidIQ: ~60 % still watching at 30 s is "good" for long-form; use your own trailing average as the baseline; example videos kept 65–68 % at 30 s, one fell from 95 % to 65 % by 30 s — [vidIQ](https://vidiq.com/tr/blog/post/increase-audience-retention-youtube/)
- vidIQ (unsourced): creators typically lose ~20 % of viewers in the first 15 s; keep intros under ~10 s — [vidIQ intros](https://vidiq.com/blog/post/youtube-intros/)
- Uppbeat: 70 %+ at 30 s is strong for short videos; 40–50 % is a "solid" benchmark — [Uppbeat](https://uppbeat.io/blog/youtube-growth/youtube-analytics/youtube-audience-retention)
- Opus.pro: losing >40 % in the first 30 s means the intro needs work — [Opus blog](https://www.opus.pro/blog/youtube-retention-graphs-explained)
- Descript: nearly every video has a huge drop in the first 30 s; videos can lose 60–70 % of audience in that window — [Descript blog](https://www.descript.com/blog/article/audience-retention-on-youtube)
- These benchmarks conflict with each other and none are from YouTube; the only official number is the 30 s "Intro" definition — [YouTube Help](https://support.google.com/youtube/answer/9314415?hl=en)

MOOC / lecture research (peer-reviewed):
- Guo, Kim, Rubin (L@S 2014), 6.9 M edX watching sessions: median engagement ~6 min; recommend segmenting into <6 min chunks; instructors who speak fast and with enthusiasm are more engaging — [paper PDF](https://www.cs.rochester.edu/hci/pubs/pdfs/edX-MOOC-video-production-and-engagement_LAS-2014.pdf); [UBC summary](https://blogs.ubc.ca/videolearninghub/?p=569)
- Kim et al. (L@S 2014), 862 videos, 4 edX MOOCs: dropout higher for longer videos, for re-watching sessions, and for tutorials vs lectures; in an 80-video sample 61 % of interaction peaks coincided with visual transitions (e.g., slide→classroom); peaks mark points of interest or confusion — [Harvard PDF](https://iis.seas.harvard.edu/papers/kim14video.pdf); [MIT DSpace](https://dspace.mit.edu/handle/1721.1/90413)
- Latent-variable engagement model: more pauses/rewinds and fewer fast-forwards correlate with higher learner engagement — [Princeton](https://collaborate.princeton.edu/en/publications/behavior-based-latent-variable-model-for-learner-engagement/)
- Bulathwela et al. 2020 (VLEngagement): large lecture dataset for "context-agnostic engagement"; target = median normalised engagement time (% of video watched); cross-modal + modality-specific features — [arXiv 2006.00592](https://arxiv.org/abs/2006.00592)
- 2025 language-independent study: non-semantic features (teacher actions via OpenPose + optical flow, audio spectrograms, slide page progression) predict segment access frequency with Pearson r=0.5143 (7-fold CV), 69.32 % accuracy on 3-class engagement; explicitly chosen to work regardless of lecture language — [arXiv 2504.14927](https://arxiv.org/abs/2504.14927)
- Lecture-quality correlation study (22 software-engineering lecture videos, openSMILE audio + slide/transcript features, Spearman r_s): Clear Language ↔ F0 0.608 (α<0.005), Harmonicity 0.435, Loudness 0.430, Shimmer −0.623 (α<0.005); Vocal Diversity ↔ Speech Rate 0.525, F0 0.429, Shimmer −0.437; Overall Rating ↔ Speech Rate −0.455 (α<0.05); Speed of Presentation ↔ Jitter 0.423, Image Ratio Variance −0.561; Filler Words ↔ Articulation Rate 0.459. Pitch Variation Quotient = std(F0)/mean(F0) per 10 s window (after Hincks). Knowledge gain ↔ Modulated Loudness r_p=−0.357 — [arXiv 2005.13876](https://arxiv.org/pdf/2005.13876)
- Lecture voice "engaging vs boring" classifier (An et al. 2024): 3,025 one-minute clips train / 804 test; labels: boring = mumbling, monotone, low volume, too slow/fast, no breaks, little emphasis, unenthusiastic; engaging = clear articulation, pitch variation, deliberate pauses, keyword emphasis, questions. librosa features (ZCR, chroma, mel, MFCC, RMS, spectral centroid/bandwidth/contrast/flatness/rolloff, 209 dims, frame-averaged). Best = logistic regression (C=10) on zcrate + chroma_vqt + spectral centroid + spectral bandwidth: accuracy 0.87, F1(boring)=0.90, F1(engaging)=0.80; spectral bandwidth appeared in every top feature set; lecture-level rule: mean segment score >0.5 → engaging. Caveat: test set reused for feature selection — [arXiv 2408.10492](https://arxiv.org/html/2408.10492v2)
- Monotone-speech patent: "Pitch Variation Quotient" per pitch cluster averaged and compared against a threshold; "prolonged monotone speech causes disinterest and boredom" (patent claim, not validated research) — [US 11205418](https://image-ppubs.uspto.gov/dirsearch-public/print/downloadPdf/11205418)
- Perkoff et al. (EDM 2026, read-aloud, not lectures): acoustic temporal, pitch and voice-quality measures relate to engagement across groups — [PDF](https://learninganalytics.upenn.edu/ryanbaker/Perkoff_EDM_Updated_2026.pdf)

### Inferences
- Implementable per-segment boredom features with literature support: (1) seconds since last visual change, (2) F0 std/mean (PVQ) over 10 s windows, (3) loudness/RMS variance, (4) speech rate (syllables or words per second) and its *local* deviation from the speaker's own mean, (5) pause ratio / longest pause, (6) shimmer/jitter as voice-quality proxies, (7) position in video (intro window and >6 min region are high-risk).
- The lecture-voice classifier (F1 0.90 on audio only, 1-minute windows) is the most directly reusable recipe and is language-agnostic; re-label ~1–3 k Uzbek clips with the same rubric and retrain logistic regression on librosa spectral features.
- Interaction-peak evidence suggests visual transitions are "interest" anchors; long stretches with no transition are where speed-up/animation should be considered.

### Gaps
- No source gives a validated numeric threshold like "pause >X s = boring" or "speech rate <Y wpm = boring" for lecture audio. Creator benchmarks (~20 % loss in 15 s, 40–60 % at 30 s) are vendor claims.
- Guo/Kim/Rubin do not publish a words-per-minute figure in the sources found.
- No study found that jointly models speaking rate, pauses, visual change and per-second dropout.

## KQ2. Transcript-based LLM scoring in products (Opus Clip, Vizard, Munch, Gling, Descript Underlord, Wisecut, AutoPod, Riverside, CapCut, jumpcutter) and papers

### Takeaway
Commercial tools disclose only rubric *names* (Opus: Hook / Flow / Value / Trend, 0–99) and plan prices (~$15–30/mo, ~1 credit = 1 min). The best-documented LLM rubric is academic: a 0–100 per-scene score weighted 35 task-relevance / 20 action / 15 detail / 15 informational-uniqueness / 15 narrative-progression with ±5 context adjustment for redundancy vs neighbours (code public). RankCut (IUI 2026) uses an LLM to select transcript *sentences* as the editing unit inside Premiere.

### Cited Findings

Products:
- Opus Clip Virality Score: four factors — Hook (intro grabs attention, relates to topic), Flow (logical progression, satisfying end), Value (value, emotional resonance, personal connection), Trend (alignment with current trends); 0–99; per-clip; ClipAnything model adds prompt-relevance check; no weights or bands published; Starter and Pro only — [Opus help](https://help.opus.pro/docs/article/virality-score)
- Opus claims the virality model is trained on "hundreds of thousands of (clip, performance) pairs" (vendor claim) — [Opus blog](https://www.opus.pro/blog/viral-moment-detection-api)
- Opus pricing: Free $0 (no virality score, no speech cleanup); Starter $15/mo (virality score, pause/filler removal); Pro $29/mo (adds bad-take removal); Business custom; credits not defined on page — [Opus pricing](https://www.opus.pro/pricing)
- Opus speech cleanup detects filler words, pauses (0.5 s default, adjustable), retakes/restarts; nothing cut without approval (third-party guide) — [Opus blog](https://www.opus.pro/blog/best-ai-podcast-video-editors)
- Vizard: Creator from ~$14.50/mo annual (GetApp lists $29/user/mo monthly); free tier 60 credits/mo, 720p; "1 credit = 1 minute of video processed", shared between clipping and Agent; "viral scoring and prompt-based clip selection via Spark 1.0" — [Vizard pricing](https://vizard.ai/pricing); [VEED comparison](https://www.veed.io/learn/veed-vs-vizard); [creativeainews](https://www.creativeainews.com/articles/ai-clip-maker-pricing-compared-2026/); [GetApp](https://www.getapp.com/website-ecommerce-software/a/vizard-1)
- Munch Studio Essential: $68/mo monthly or $38/mo yearly, 260 min included (single aggregator source) — [creativeainews](https://www.creativeainews.com/articles/ai-clip-maker-pricing-compared-2026/)
- Wisecut: Free / Starter $15.75 / Starter+ $23.25 / Professional $75.67 per month (toolradar, Feb 2026); "Auto Cut Silences" identifies pauses in spoken words and deletes them, on by default for projects with voice, removed scenes recoverable; no threshold docs — [toolradar](https://toolradar.com/tools/wisecut/pricing); [Wisecut help](https://help.wisecut.video/article/how-to-cut-silence-automatically); [Wisecut help 2](https://help.wisecut.video/article/why-have-some-of-my-scenes-been-removed)
- Gling: sends video for AI transcription, then proposes cuts for bad takes, silences, filler words; user reviews and restores; free plan 1 hour/mo; third-party listings say it detects retakes, "repeated attempts, verbal stumbles, off-topic tangents"; no method published — [Gling](https://www.gling.ai/save-time); [SourceForge](https://www.sourceforge.net/software/product/Gling); [Freedom251](https://freedom251.com/apps/gling/)
- Descript Underlord: transcript-driven agent; filler removal, clip selection, show notes, bad-take detection; API beta (2026) to trigger Underlord programmatically; Free = 1 media hour/mo, 100 one-time AI credits, 720p watermarked; Creator ~$24/mo annual with 30 media hours and 800 AI credits (Sonix review, Aug 2026; Hobbyist $12–16 inconsistent) — [Descript Underlord](https://www.descript.com/underlord); [Season 6 post](https://www.descript.com/blog/article/descript-season-6-meet-underlord); [Sonix review](https://sonix.ai/resources/descript-review-pricing/)
- Riverside Magic Clips: "experimental"; typically ~2 clips per 5 min of conversation; clips 30–90 s; selections expandable; criteria undisclosed (support page returned 403 when fetched; figures via search snippet) — [Riverside support](https://support.riverside.com/hc/en-us/articles/12124048765981-AI-Magic-Clips); [Podnews press release](https://podnews.net/press-release/riverside-magic-clips)
- AutoPod: multi-camera auto-switching inside Premiere Pro, not a clip-picker or bad-take tool — [Opus blog](https://www.opus.pro/blog/best-ai-podcast-video-editors)
- auto-editor (open source, WyattBlue): `--edit audio:threshold=0.04` default (4 % of max volume), `--margin 0.2s` default (asymmetric allowed, e.g. `0.3s,1.5sec`), speed-up instead of cut via `--edit:2 audio:-12dB --when:2 speed:1.5`; discussion recommends `mincut` ≈0.5 s to drop short quiet bits — [auto-editor README](https://github.com/wyattblue/auto-editor); [discussion #438](https://www.github.com/WyattBlue/auto-editor/discussions/438)
- carykh jumpcutter: `silent_threshold` 0–1 of max volume, `sounded_speed` (typ. 1), `silent_speed` (999999 = cut), `frame_margin` (typ. 2 frames) — [TDS guide](https://towardsdatascience.com/edit-your-videos-automatically-with-this-python-code-c704cc413a1); [flaviocopes](https://flaviocopes.com/cut-silence-videos)
- `unsilence` is a maintained alternative in the same family — [GitHub](https://github.com/lagmoellertim/unsilence)
- FunClip (Alibaba modelscope, MIT, ~4–6 k stars): FunASR transcription + LLM returns timestamped segments which the app cuts; AutoClip (zhouxiaoka) extracts outlines, topic timelines, highlight scores and titles from transcripts; Prompt2Clip scores clips with an LLM from a natural-language instruction with min/max clip duration — [FunClip](https://github.com/Mu-L/FunClip); [AutoClip README](https://raw.githubusercontent.com/zhouxiaoka/autoclip/main/README-EN.md); [Prompt2Clip](https://github.com/Jit-Roy/Prompt2Clip)

Papers:
- Context-Aware Pseudo-Label Scoring (Wu et al., Oct 2025): LLM scores each scene 0–100 via a rubric; TVSum rubric weights task relevance 35, action/interaction 20, detail/visibility 15, informational uniqueness 15, narrative progression 15, with penalties for off-topic/redundant; intermediate scenes receive previous/next scene summaries and may adjust ±5 for new-vs-duplicate information; GPT-4o for reason mining, GPT-5 at inference; F1 SumMe 57.58, TVSum 63.05, QFVS 53.79 (vs Prompts-to-Summaries 56.73 / 62.21 / 53.42); full prompts released — [arXiv 2510.17501](https://arxiv.org/html/2510.17501v3); [code](https://github.com/wuyuanli60-svg/Context-Aware-Pseudo-Label-Scoring-for-Zero-Shot-Video-Summarization)
- Prompts to Summaries (Jun 2025): off-the-shelf VLM captions scenes, LLM scores them; text-queryable; beats prior unsupervised methods on SumMe/TVSum — [arXiv 2506.10807](https://arxiv.org/html/2506.10807v3)
- RankCut (IUI 2026): LLM explicitly selects transcript sentences as "visible, verifiable, controllable units of editing", integrated into Premiere Pro; authors say plain extractive summarization is insufficient for professional editing — [PDF](https://www2.informatik.uni-hamburg.de/wtm/publications/2026/SLCWBW26/iui26_Shah-et-al.pdf) (full PDF exceeded fetch size; details from abstract/snippet)
- Agent-based Video Trimming (Dec 2024): Video Structuring (captioning agent → structured text per slice) → Clip Filtering (discard low-quality footage from structured info) → Story Composition; superior mAP/precision on YouTube Highlights, TVSum and a user-video benchmark; code at ylingfeng.github.io/AVT — [arXiv 2412.09513](https://arxiv.org/abs/2412.09513)
- PRISM (Jan 2026): zero-shot summarization of procedural/instructional video; merges captions of similar segments to reduce repetition while keeping order — [arXiv 2601.12243](https://arxiv.org/html/2601.12243v1)

### Inferences
- For Uzbek content, transcript scoring is viable only if ASR is good; the rubric approach (relevance / uniqueness / progression with neighbour context) ports directly. Use the public Wu et al. prompts as a starting template and swap "task relevance" for "contributes to the lesson objective".
- Commercial "virality" scoring is a black box; nothing to copy beyond the Hook/Flow/Value/Trend taxonomy.
- Open-source silence tooling already encodes the practical constants: silence threshold ≈4 % (−28 dB) of peak, keep 0.2–0.3 s margin, drop quiet gaps <0.5 s from consideration, speed-up tier at 1.5×.

### Gaps
- No vendor publishes model, prompt, weights or accuracy for clip selection. Riverside support page was inaccessible (403).
- RankCut evaluation numbers not retrieved (PDF too large).

## KQ3. Multimodal / video-LLM approaches and cost per minute

### Takeaway
Gemini native video is the cheapest hosted path: ~100 tokens/s at low resolution (66 tok/frame at 1 fps + 32 tok/s audio) ⇒ roughly $0.001/min on 2.5 Flash-Lite, ~$0.004/min on 3 Flash, ~$0.012/min on 3.1 Pro (batch halves). Claude has no native video; sending one 1456×819 frame per 2 s costs 46.8 k tokens/min (≈$0.094/min Sonnet 5.5), but downsampled 512×288 frames cost ~209 tokens each (≈$0.0125/min Sonnet, ≈$0.0006/min Haiku 5.5). Open video-LLMs (Qwen3-VL 2B–235B, with explicit timestamp alignment) are runnable on vLLM but video preprocessing is CPU-bound; zero-shot video-LLM highlight detection on QVHighlights is weak (13–17 mAP) unless fine-tuned.

### Cited Findings

Gemini:
- Static video mode: ~100 tokens/s at default (low) media resolution, ~300 tokens/s at high; frames sampled at 1 FPS; 66 tokens/frame low, 258 tokens/frame otherwise; audio 32 tokens/s; custom `fps` in (0, 24] (e.g. 0.5); clipping with `start_offset`/`end_offset` ("1200s") bills only the clipped interval; 1M-context models handle up to 3 h at low res / 1 h at high; File API 20 GB paid / 2 GB free; inline <20 MB — [Gemini video understanding](https://aistudio.google.com/docs/video-understanding)
- Pricing (USD / 1M tokens, standard; batch = 50 %): gemini-2.5-flash-lite $0.10 text/image/video, $0.30 audio, $0.40 out; gemini-3.1-flash-lite $0.25 / $0.50 audio / $1.50 out; gemini-3-flash-preview $0.50 / $1.00 audio / $3.00 out; gemini-3.6-flash and 3.8-flash $0.75 in (all) / $3.75 out through 2026-12-31, doubling 2027-01-01; gemini-3.1-pro-preview $2.00 in (≤200k) / $12.00 out; gemini-4-hydrogen $1.50 / $7.50; gemini-4-neon $3 / $15; gemini-4-carbon $4 / $20 — [Gemini pricing](https://aistudio.google.com/docs/pricing)
- Older Vertex doc: 258 tokens/s of video at 1 fps; video with audio bills both — [Vertex pricing](https://cloud.google.com/vertex-ai/generative-ai/pricing)

Claude:
- Images cost ⌈w/28⌉×⌈h/28⌉ visual tokens; standard tier max 1,568 px long edge / 1,568 tokens (1920×1080 → 1456×819 = 1,560 tokens); high-res tier (Claude 4.7+) 2,576 px / 4,784 tokens (1920×1080 = 2,691 tokens); 1000×1000 = 1,296 tokens; up to 600 images/request (100 on 200k-context models), >20 images triggers stricter 3,000 px per-dimension cap; request limit 128 MB; animations unsupported (first frame only); no native video input — [Claude vision docs](https://platform.claude.com/docs/en/build-with-claude/vision)
- Prices (USD / MTok in/out): Haiku 5.5 $0.10/$0.50 (prompts ≤100k tokens; $0.50/$2.50 above 100k); Haiku 4.5 $1/$5; Sonnet 5.5 $2/$10; Sonnet 5 $2/$10; Opus 5.5 $4/$20; Fable 5.1 $10/$50; Batch API −50 %; cache read 0.05–0.1× — [Claude pricing](https://platform.claude.com/docs/en/about-claude/pricing)

Open video-LLMs:
- Qwen3-VL: dense 2B/4B/8B/32B + MoE 30B-A3B / 235B-A22B; "explicit textual timestamp alignment for more precise temporal grounding"; evals used 2 fps (4 fps Charades-STA), ≤2,048 frames, 640–768 tokens/frame, ~224K video-token ceiling — [arXiv 2511.21631](https://arxiv.org/pdf/2511.21631)
- Effective fps depends on the harness budget: a 1 FPS request on a 2 h movie was subsampled to 768 frames (~0.13 FPS), ~106–115K visual tokens — [NEST, arXiv 2606.19706](https://arxiv.org/pdf/2606.19706)
- vLLM Qwen3-VL recipe: set video limit to 0 for image-only serving; video reserves more memory — [vLLM recipe](https://docs.vllm.ai/projects/recipes/en/latest/Qwen/Qwen3-VL.html)
- vLLM video serving is CPU-bound (frame decode + vision preprocessing): Qwen2.5-VL-7B on one A100 hit 100 % CPU / ~20 % GPU, ~1,796 out tok/s at 5.19 req/s; Qwen3-VL-2B per-GPU QPS fell from 7.33 (1×A100) to 0.93 (8×A100 DP) — [vLLM issue 24728](https://github.com/vllm-project/vllm/issues/24728); [vLLM forum](https://discuss.vllm.ai/t/qps-doesnt-scale-with-multi-card-gpu/2603)
- VideoLLaMA3: vision-centric 4-stage training (encoder adaptation, alignment, multi-task FT, video-centric FT); no fps/token figures found — [arXiv 2501.13106](https://arxiv.org/pdf/2501.13106v1)
- InternVideo2.5: long-context memory ≥6× longer than original; ToMe-style token merging — [arXiv 2501.12386](https://arxiv.org/html/2501.12386v2)
- Zero-shot video-LLM highlight detection on QVHighlights is weak: VideoChat-7B 13.1 mAP / 18.1 HIT@1; TimeChat-7B 14.5 / 23.9; VTG-LLM-7B 16.5 / 33.5; NumPro-FT (fine-tuned) 25.0 / 37.2 — [arXiv 2611.06149 Table 5](https://arxiv.org/pdf/2611.06149)
- MLLM frame-segmentation approach (Dec 2025): model outputs a 0/1 string per frame, logits used as saliency; 25 frames sampled; QVHighlights 56.74 HIT@1, 35.28 mAP moment retrieval; MLLM and code not stated — [arXiv 2512.12246](https://arxiv.org/abs/2512.12246)

### Inferences (cost per minute, derived from the cited rates)
- Gemini low-res video (66 tok/frame @1 fps = 3,960 video tok/min + 1,920 audio tok/min): 2.5 Flash-Lite ≈ $0.0010/min ($0.06/h); 3-flash-preview ≈ $0.0039/min ($0.24/h); 3.6-flash ≈ $0.0044/min ($0.26/h); 3.1-pro ≈ $0.0118/min ($0.70/h). High-res roughly 2.5–3× these. Batch halves all. Plus output tokens (small if asking for JSON scores).
- Claude, 0.5 fps frames: at 1456×819 (1,560 tok) → 46,800 tok/min → Sonnet 5.5 $0.094/min ($5.6/h), Haiku 5.5 $0.0047/min but each request must stay ≤100k tokens (~2 min of frames) to keep the low rate. At 512×288 (19×11 = 209 tok) → 6,270 tok/min → Sonnet 5.5 $0.0125/min ($0.75/h), Haiku 5.5 $0.0006/min ($0.04/h). Caching the shared rubric/system prompt reduces further.
- Practical recommendation: Gemini Flash-Lite/Flash with `fps: 0.5` and clipping per segment for "is this 60 s chunk boring / what is visible", Claude Haiku/Sonnet with downsampled frames + transcript for rubric scoring; use open Qwen3-VL only if data residency forbids APIs, and expect to engineer CPU-side decoding.
- Don't rely on video-LLMs for frame-level saliency curves zero-shot (mAP ≈15); use them for chunk-level judgments (relevance, redundancy, visual staleness) and leave saliency to cheap classical signals.

### Gaps
- No published per-minute benchmark or accuracy for "is this segment boring" with any frontier VLM.
- No throughput/cost figure for Qwen3-VL video inference on vLLM; must be measured.
- Gemini pricing page was truncated (2.5 Flash / 2.5 Pro rows not read).

## KQ4. Classical video analysis (scene change, motion, face, slide-change)

### Takeaway
PySceneDetect's defaults (ContentDetector threshold 27, AdaptiveDetector ratio 3.0 with min_content_val 15, HistogramDetector 0.2, HashDetector 0.35, min_scene_len 15 frames/0.6 s) and ffmpeg `scdet` (threshold 10, good range 8–14, per-frame `lavfi.scd.score`) give per-frame change scores; invert "time since last cut" to get a staleness signal. Slide-transition detection on screen recordings is well served by frame differencing on a cropped slide region with a persistence check; learned models (SliTraNet) exist for camera-recorded slides.

### Cited Findings
- PySceneDetect detectors: ContentDetector (HSV weighted avg, `threshold` 27.0, `weights` hue/sat/luma/edges = 1,1,1,0, `min_scene_len` 15 frames in Python / 0.6 s CLI); AdaptiveDetector (rolling avg, `adaptive_threshold` 3.0, `window_width` 2, `min_content_val` 15.0); ThresholdDetector (fades, `threshold` 12.0, `fade_bias` 0); HashDetector (perceptual hash, `threshold` 0.35, size 8, lowpass 2); HistogramDetector (Y-channel histogram, `threshold` 0.2, 128 bins); `stats_file_path` saves per-frame metrics for tuning; backends OpenCV/PyAV/MoviePy — [PySceneDetect detectors](https://www.scenedetect.com/docs/latest/api/detectors.html); [API](https://www.scenedetect.com/docs/latest/api.html)
- ffmpeg `scdet`: option `t` threshold default 10, range 0–100 (patch author: "good values [8.0, 14.0]"); sets `lavfi.scd.score` metadata on every frame and `lavfi.scd.time` on detected changes; `sc_pass`/`s` passes only scene-change frames; comparison is `>=` in 8.0, `>` in older builds — [FFmpeg scdet source](https://ffmpeg.org/doxygen/8.0/vf__scdet_8c_source.html); [patch](https://lists.ffmpeg.org/pipermail/ffmpeg-devel/2019-October/251179.html)
- Slide-transition detection: frame differencing with thresholds is the baseline; colour-histogram χ² found most robust in one study; false positives from camera motion/people; locate slide region first (one 2014 method: ~87 % forward / 86 % backward accuracy); SliTraNet compares each slide-cropped frame to an anchor with a 2-D ResNet; SIFT features also used — [arXiv 2202.03540](https://arxiv.org/abs/2202.03540?context=cs); [SciTePress 2006](https://www.scitepress.org/PublishedPapers/2006/24473/24473.pdf); [MIT ICALT 2016](https://sls.csail.mit.edu/archives/root/publications/2016/DanielLi_ICALT_2016.pdf)
- Non-semantic lecture engagement features: OpenPose + optical flow for teacher motion, spectrograms, slide-page progression — [arXiv 2504.14927](https://arxiv.org/abs/2504.14927)
- 61 % of MOOC interaction peaks coincide with visual transitions — [Kim et al. 2014](https://iis.seas.harvard.edu/papers/kim14video.pdf)

### Inferences
- For talking-head video: run AdaptiveDetector (robust to lighting) at reduced resolution; compute per-second mean `lavfi.scd.score` or ContentDetector frame score as "motion energy"; staleness = seconds since last score above a low threshold (e.g. 5–8 on scdet scale, below the cut threshold).
- For screen recordings: pHash/HistogramDetector with lower thresholds (e.g. hash 0.1–0.2) plus a "persists ≥1 s" rule detects slide/window changes while ignoring cursor motion; cursor/typing motion can be measured separately from mean absolute frame difference in the content region.
- Face/attention: not covered by retrieved sources (see Gaps).

### Gaps
- No published thresholds specifically for screen-recording slide changes; the camera-slide literature does not transfer directly.
- Face/gaze "attention" signals were not researched (no sources retrieved).

## KQ5. Academic highlight-detection / summarization benchmarks and models

### Takeaway
Benchmarks: TVSum, SumMe (F-score, frame-level importance), QVHighlights (query-based mAP / HIT@1), Charades-STA, YouTube Highlights. UniVTG (ICCV 2023, MIT license) is the most practical off-the-shelf model: CLIP-B/16 features, single GPU <4 GB, grounds a 10-min video in <1 s, handles moment retrieval + highlight curves + summarization. 2025–26 SOTA (VideoLights, CoSTL, Keyword-DETR, UVCOM) improves margins but all are trained on short user-query videos, not lectures; zero-shot LLM pipelines reach TVSum F1≈63 / SumMe ≈58, approaching supervised.

### Cited Findings
- QVHighlights: moments + highlights via natural-language queries; Moment-DETR baseline — [arXiv 2107.09609](https://arxiv.org/pdf/2107.09609)
- UniVTG: unifies intervals (moment retrieval), curves (highlight), points (summarization); CLIP-B/16 checkpoints (4M pretrain; fine-tuned on QVHL, Charades, NLQ, TACoS, ActivityNet, DiDeMo); `main_gradio.py` demo; runs on a single GPU with <4 GB and grounds a 10-minute video in <1 s; MIT — [GitHub showlab/UniVTG](https://github.com/showlab/UniVTG)
- VideoLights (v2 Nov 2025): joint HD + MR, SOTA on QVHighlights, TVSum, Charades-STA — [arXiv 2412.01558](https://arxiv.org/abs/2412.01558v2)
- CoSTL (May 2026): SOTA on QVHighlights, Charades-STA, TACoS, TVSum; prior best UVCOM — [arXiv 2606.01149](https://arxiv.org/html/2606.01149)
- See-Rank-Filter (Nov 2025): beats Keyword-DETR, QD-DETR, UniVTG, TR-DETR, UVCOM on QVHighlights video-only — [arXiv 2511.22906](https://arxiv.org/pdf/2511.22906)
- Saliency-Guided DETR: zero-shot Moment-DETR-style on QVHighlights only 10.87 mAP@avg — [arXiv 2410.01615](https://arxiv.org/pdf/2410.01615)
- Unsupervised highlight detection from audio+visual recurrence (no labels) — [arXiv 2407.13933](https://arxiv.org/pdf/2407.13933)
- Zero-shot HD from text descriptions + synthetic images (Sep 2026) — [arXiv 2609.14790](https://arxiv.org/pdf/2609.14790)
- Zero-shot LLM summarization: TVSum 63.05 / SumMe 57.58 F1 (Wu et al.), 62.21 / 56.73 (Prompts-to-Summaries) — [arXiv 2510.17501](https://arxiv.org/html/2510.17501v3)
- Papers differ in features (SlowFast+CLIP vs VGG) so SOTA claims are not directly comparable — [arXiv 2511.22906](https://arxiv.org/pdf/2511.22906)

### Inferences
- UniVTG is the one benchmark model worth wiring in (cheap, MIT, exposes a saliency curve given a text query like "the teacher explains a key concept"); expect domain shift on static lecture footage — treat its curve as one feature, not the decision.
- TVSum/SumMe-style summarizers optimise for visual diversity and would mark lectures (visually static) uniformly low; they are better suited to vlogs.

### Gaps
- No benchmark or paper found that targets lecture / talking-head "boring segment" detection with a saliency curve; all datasets are consumer/user-query video.
- Benchmark numbers for UniVTG not retrieved (model zoo page not fetched).

## KQ6. Audio prosody and speech emotion as engagement proxies

### Takeaway
openSMILE eGeMAPS (88 features) packages exactly the prosody statistics the lecture literature found predictive: F0 and loudness percentiles 20/50/80 and 20–80 range, rising/falling slope mean/std, loudness-peak rate (pseudo syllable rate), voiced/unvoiced segment length stats (pauses), jitter, shimmer, HNR. Language-agnostic. For affect, wav2vec2-family models fine-tuned on MSP-Podcast give continuous arousal/valence (arousal is the engagement-relevant axis); emotion2vec gives categorical emotion across 10 languages.

### Cited Findings
- eGeMAPS = 88 features: mean + CV of 18 LLDs, 6 temporal, 8 functionals on loudness and pitch, 4 unvoiced-segment stats, 26 dynamic/cepstral; pitch/loudness functionals include percentiles 20/50/80, 20–80 range, mean/std of rising and falling slopes (pitch on voiced regions only); temporal: rate of loudness peaks per second, mean/std length of voiced and unvoiced segments, voiced-segment rate ≈ pseudo-syllable rate; expert-consensus compact set, standard SER baseline — [AVEC 2016](https://arxiv.org/pdf/1605.01600); [arXiv 2311.13678](https://arxiv.org/pdf/2311.13678); [speechmetryflow](https://lingualab.github.io/speechmetryflow/audio/opensmile)
- Reliability caveat for open-source speech feature tools — [arXiv 2506.11072](https://arxiv.org/pdf/2506.11072)
- Lecture study used openSMILE for all audio features except PVQ = std(F0)/mean(F0); correlations listed in KQ1 — [arXiv 2005.13876](https://arxiv.org/pdf/2005.13876)
- librosa spectral features (bandwidth, centroid, ZCR, chroma-VQT) separated engaging vs boring lecture voice at F1 0.90 — [arXiv 2408.10492](https://arxiv.org/html/2408.10492v2)
- Dimensional SER: wav2vec2/WavLM fine-tuned to output arousal/dominance/valence are SOTA on CCC; ≥12-layer models capture linguistic cues which helps valence; audEERING `wav2vec2-large-robust-12-ft-emotion-msp-dim` (MSP-Podcast, in-the-wild) is an open checkpoint; Wav2Small (72K params) follows teacher arousal/valence on an unseen language — [Wav2Small, arXiv 2408.13920](https://arxiv.org/pdf/2408.13920)
- emotion2vec: self-supervised online distillation on 262 h emotion data; linear probe beats specialist models on IEMOCAP; consistent gains across 10 languages — [ACL 2024 Findings](https://aclanthology.org/2024.findings-acl.931.pdf)
- 2025 Interspeech: acoustic+text fusion reached valence CCC 0.6953 (naturalistic SER challenge) — [arXiv 2508.07282](https://arxiv.org/html/2508.07282v2)
- WhisperX: VAD pre-segmentation, ~30 s chunks, phoneme forced alignment for word timestamps; 2026 fluency study found WhisperX word timestamps significantly more accurate than alternatives; Whisper natively only ~1 s segment-level timestamps; WhisperX may increase token omissions on disfluent speech — [WhisperX](https://arxiv.org/abs/2303.00747v1); [arXiv 2609.38203](https://arxiv.org/pdf/2609.38203); [whisper-timestamped](https://github.com/linto-ai/whisper-timestamped)

### Inferences
- Language-agnostic prosody stack: VAD (silero/pyannote) → pauses, speech ratio; eGeMAPS per 10 s window → F0 range/slope, loudness range, syllable rate, jitter/shimmer; z-score against the *speaker's own* distribution over the whole video (removes speaker/language bias); arousal from the audEERING model as an "energy" channel.
- Valence depends on language content, so for Uzbek prefer arousal (acoustic) and skip valence unless ASR quality is confirmed.

### Gaps
- No Uzbek WhisperX alignment model confirmed; word-level timing quality for Uzbek is unknown.
- No study directly tests eGeMAPS against viewer engagement; the link is via human quality ratings and the lecture-voice classifier.

## KQ7. Combining signals into a per-segment boredom score and choosing cut / speed-up / animation / keep

### Takeaway
No published end-to-end heuristic exists; the closest public recipes are (a) auto-editor's tiered edit (`silence → cut`, `quiet → 1.5×`, `loud → keep`) with 0.2–0.3 s margins, (b) Wu et al.'s 0–100 LLM rubric with ±5 neighbour-context adjustment, and (c) the lecture-voice classifier's 0.5 decision threshold on 1-minute windows. A weighted sum of z-scored channels with explicit decision tiers is an inference, not a cited design.

### Cited Findings
- auto-editor: three-tier logic in one command — cut below silence threshold, speed loud/quiet band differently (`--edit:2 audio:-12dB --when:2 speed:1.5`), default margin 0.2 s, asymmetric margins supported; mincut ≈0.5 s to ignore micro-gaps — [auto-editor README](https://github.com/wyattblue/auto-editor); [discussion #438](https://www.github.com/WyattBlue/auto-editor/discussions/438)
- Opus speech cleanup default pause threshold 0.5 s, adjustable, and human approval before cut — [Opus blog](https://www.opus.pro/blog/best-ai-podcast-video-editors)
- LLM rubric weights 35/20/15/15/15 with off-topic/redundant penalties and ±5 for neighbour redundancy; scene scores smoothed to frame scores — [arXiv 2510.17501](https://arxiv.org/html/2510.17501v3)
- Lecture-voice classifier: average segment score >0.5 → engaging — [arXiv 2408.10492](https://arxiv.org/html/2408.10492v2)
- Kim et al.: 61 % of interaction peaks at visual transitions; dropout rises with length — [Kim et al. 2014](https://iis.seas.harvard.edu/papers/kim14video.pdf)
- Guo et al.: <6 min segments; fast, enthusiastic speech more engaging — [Guo et al. 2014](https://www.cs.rochester.edu/hci/pubs/pdfs/edX-MOOC-video-production-and-engagement_LAS-2014.pdf)
- Riverside: ~2 highlight clips per 5 min, 30–90 s each (a density prior for "how many highlights to expect") — [Riverside support](https://support.riverside.com/hc/en-us/articles/12124048765981-AI-Magic-Clips)

### Inferences (proposed pipeline, grounded in the above)
- Segment unit: transcript sentences (RankCut) or fixed 10 s windows merged to sentence boundaries; score at 10 s granularity, decide at sentence granularity.
- Channels (each z-scored per video): `dead_air` (VAD silence length), `prosody_flat` (−F0 range, −loudness range, −syllable rate from eGeMAPS), `audio_boring_prob` (retrained An-et-al logistic model), `visual_stale` (seconds since last PySceneDetect/scdet event, capped), `llm_low_value` (100 − rubric score on relevance/uniqueness/progression), `llm_redundant` (neighbour-duplicate flag), `arousal_low` (audEERING arousal).
- Decision tiers (engineering defaults, to be tuned on labelled Uzbek lessons): silence ≥0.5 s with no speech → cut, keep 0.2–0.3 s margin; speech present but `llm_redundant` or `llm_low_value` high and `audio_boring_prob` >0.5 → cut if ≤ one sentence, else 1.5× speed-up; speech informative but `visual_stale` > ~20–30 s and prosody flat → keep audio, add B-roll/animation/zoom; `llm_value` high + arousal high + prosody peak → highlight candidate (expect ~2 per 5 min as sanity check); force a hook in the first 15–30 s and consider chaptering beyond 6 min.
- Validate against real YouTube retention curves of previously published lessons (YouTube Studio exports) rather than benchmarks — none of the academic datasets match lecture content.

### Gaps
- No peer-reviewed or vendor-published fusion formula, weights, or cut-vs-speed-vs-animation decision rule was found; the tiering above is inferred.
- No source quantifies the retention effect of adding animation/B-roll to a static segment.
