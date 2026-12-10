# Speech-to-text and speech-analysis layer (Uzbek / Russian / English lesson videos)

Research date: 2026-12-09. Anything dated earlier than mid-2025 is flagged "(older)". Prices are vendor list prices as fetched on this date unless noted.

## Key Question 1: Which open-source ASR gives usable Uzbek (and Russian)? What WER is reported?

### Takeaway
Zero-shot Whisper (any size, incl. large-v3 / turbo) is NOT usable for Uzbek — roughly 28% CER / ~90%+ WER zero-shot. Usable Uzbek requires a Uzbek fine-tune: the strongest openly-licensed options are NVIDIA `stt_uz_fastconformer_hybrid_large_pc` (CC-BY-4.0, ~7–11% WER on Common Voice/FLEURS without punctuation), the Whisper-medium fine-tune `Uzbekswe/uzbek_stt_v1` (Apache-2.0, 16.7% WER on a mixed 8-set test incl. noisy/dialect audio), and `BuzzASR/uzbek` (MIT, Whisper-large-v3 fine-tune, 11.8% WER CV25 / 25.6% FLEURS). A GigaAM-based fine-tune reports the best spontaneous-speech number (8.1% WER) but is commercial-license-only. Russian is well covered by stock Whisper large-v3 and by NVIDIA Canary/Parakeet v3; Uzbek is not in Canary/Parakeet.

### Cited Findings

**Zero-shot multilingual models on Uzbek**
- Whisper-large-v3 zero-shot on Uzbek: CER 28.4 (FLEURS), 28.55 (Common Voice 25), 28.45 combined — i.e. more than a quarter of characters wrong. Reported on the BuzzASR card as the baseline. — [BuzzASR/uzbek model card](https://huggingface.co/BuzzASR/uzbek)
- ElevenLabs' Uzbek marketing page lists 96.7% WER for Whisper Large v3 on Uzbek FLEURS (vendor claim, methodology not shown). — [ElevenLabs Uzbek STT page](https://elevenlabs.io/speech-to-text/uzbek)
- NVIDIA Canary-1B-v2 and Parakeet-TDT-0.6B-v3 cover 25 European languages; Russian and Ukrainian are included, Uzbek is not. The paper describes the set as EU languages plus Russian and Ukrainian. — [arXiv 2509.14128 Canary-1B-v2 & Parakeet-TDT-0.6B-v3](https://arxiv.org/html/2509.14128v2); [NVIDIA blog Aug 2025](https://blogs.nvidia.com/blog/speech-ai-dataset-models); [NVIDIA forum, 2026, Parakeet TDT 600M languages incl. ru](https://forums.developer.nvidia.com/t/nvidia-riva-parakeet-tdt-600m-asr-supported-languages/371548.md)
- Meta MMS-1B-all is fine-tuned on 1,162 languages (Uzbek included as `uzb`). — [facebook/mms-1b-all README](https://huggingface.co/facebook/mms-1b-all/blob/913e9470563b886b0952a9d075ab152c0e352f39/README.md). The WorldSpeech paper lists `facebook/mms-1b-all (uzb)` as its alignment model for Uzbek. — [WorldSpeech arXiv 2605.09167](https://arxiv.org/pdf/2605.09167)
- Whisper large-v3 announcement claims 10–20% error reduction vs large-v2, but per-language Common Voice 15 / FLEURS numbers are only in a chart image (not text-extractable); the chart only includes languages with <60% error. — [openai/whisper discussion #1762](https://github.com/openai/whisper/discussions/1762)

**Uzbek fine-tunes / dedicated models (all self-reported WER; test sets differ, not directly comparable)**
- `nvidia/stt_uz_fastconformer_hybrid_large_pc`: FastConformer hybrid Transducer+CTC, ~115M params, trained on ~1,000 h (Common Voice 17 ~90 h, UzbekVoice ~900 h, FLEURS ~10 h). WER (greedy, Transducer): FLEURS dev 17.52 (with punct+caps) / 10.73 (no punct, no caps); MCV test 16.46 / 7.18. Outputs punctuation (comma, ?, dash) and case. License CC-BY-4.0. Non-streaming. — [HF model card](https://huggingface.co/nvidia/stt_uz_fastconformer_hybrid_large_pc/raw/main/README.md)
- `Uzbekswe/uzbek_stt_v1` (a.k.a. Kotibai/Rubai team): Whisper-medium (769M) fine-tuned on ~1,600 h Uzbek (725 h foundation + 394 h robustness + 474 h domain adaptation). Overall WER 16.7% / CER 7.0% on 1,864 samples across 8 test sets; clean speech ~6–11% WER, noisy ~12–24%, dialects ~16–25%. Latin script; handles Russian loanwords in Latin ("brat", "davay", "prosto"). Apache-2.0. Limitations: heavy code-switching, very noisy audio. — [HF model card](https://huggingface.co/Uzbekswe/uzbek_stt_v1)
- `BuzzASR/uzbek`: Whisper-large-v3 fine-tune (2B params F16 on disk), trained on FLEURS + Common Voice 25 (Mar 2025). Normalized WER 25.64 (FLEURS), 11.84 (CV25), 16.0 combined; CER 6.6 / 2.68 / 3.86. MIT license. Paper arXiv:2609.09554 (Sep 2026). — [HF model card](https://huggingface.co/BuzzASR/uzbek)
- `rustam1221/uzbek-asr-gigaam`: fine-tune of GigaAM-Multilingual (MIT base), ~1.6k h total (916 h public corpora + ~660 h LLM-transcribed YouTube + ~250 h cross-checked YouTube). FLEURS: untuned GigaAM-large 600M 6.7% WER; fine-tuned 220M 9.4%; `whisper-large-v3-turbo-uzbek` (809M) 19.6% WER. Spontaneous-speech benchmark v3 (311 YouTube clips, updated 2026-10-28): shipped 600M + KenLM 8.1% WER / 2.5% CER; untuned GigaAM-large 14.4%; whisper-large-v3-turbo-uzbek 38.6% WER / 18.5% CER. Author says FLEURS (read speech) does not measure spontaneous speech well. License: "Uzbek ASR Commercial License" — free for eval/non-commercial, commercial requires written license. — [HF model card](https://huggingface.co/rustam1221/uzbek-asr-gigaam)
- Other HF Whisper fine-tunes (older, smaller, self-reported): `aisha-org/Whisper-Uzbek` Whisper-medium WER 31.78 on CV17; `mustafoyev202/whisper-uz` WER 38.2; `shivkumarganesh/whisper-small-uz-v1` WER 25.79 on CV11; `mirodil/whisper-small-uzbek` WER 34.85 on CV13; `ZaaX19/whisper-small-uzbek-1h` WER 58.6; `jamshidahmadov/whisper-uz` (base) claims 10.6 WER with unspecified test set (treat with caution); `OvozifyLabs/whisper-small-uz-v1` multilingual uz/en/ru 34.5% WER. — [aisha-org](https://huggingface.co/aisha-org/Whisper-Uzbek); [mustafoyev202](https://huggingface.co/mustafoyev202/whisper-uz); [shivkumarganesh](https://huggingface.co/shivkumarganesh/whisper-small-uz-v1); [mirodil](https://huggingface.co/mirodil/whisper-small-uzbek); [ZaaX19](https://huggingface.co/ZaaX19/whisper-small-uzbek-1h); [jamshidahmadov](https://huggingface.co/jamshidahmadov/whisper-uz); [OvozifyLabs](https://huggingface.co/OvozifyLabs/whisper-small-uz-v1)
- Additional Uzbek Whisper checkpoints exist from `alphaedge-ai` (whisper-medium-uzs-32768 / -16384, whisper-base-uzs-16384), `rifkat/uzbek-stt-v2`, `oyqiz/uzbek_stt_2_version` — no WER retrieved. — [alphaedge-ai/whisper-medium-uzs-32768](https://huggingface.co/alphaedge-ai/whisper-medium-uzs-32768); [rifkat/uzbek-stt-v2](https://huggingface.co/rifkat/uzbek-stt-v2)
- wav2vec2/XLS-R Uzbek CTC models (useful as alignment candidates, see Q6): `rifkat/wav2vec2-large-xls-r-300m-uz` (used in GptUZ project), `lucio/xls-r-uzbek-cv8` (XLS-R 300m on CV8). — [rifkat wav2vec2 uz](https://huggingface.co/tensorboard/rifkat/wav2vec2-large-xls-r-300m-uz); [lucio/xls-r-uzbek-cv8](https://huggingface.co:443/lucio/xls-r-uzbek-cv8/blob/main/README.md)

**Uzbek datasets (for evaluation / fine-tuning)**
- UzbekVoice.ai: ~1,400 h audio with transcripts, public on Google Drive (undated Mozilla Discourse post). — [Mozilla Discourse](https://discourse.mozilla.org/t/creating-open-and-accessible-resources-for-uzbek-the-uzbekvoice-ai-project/112634)
- Common Voice Uzbek: ~265–266 h from >2,000 speakers; Uzbek ranks second among Turkic languages for ASR resources (survey cutoff Nov 2024). — [LoResLM 2025 survey](https://aclanthology.org/2025.loreslm-1.25.pdf); [MDPI Applied Sciences 2025](https://doi.org/10.3390/app152412880)
- USC (ISSAI Uzbek Speech Corpus): ~105 h, 958 speakers; E2E WER 18.1% val / 17.4% test (older, 2021). — [arXiv 2107.14419](https://arxiv.org/pdf/2107.14419); [HF dataset](https://huggingface.co/datasets/issai/Uzbek_Speech_Corpus)
- FeruzaSpeech: 60 h single-speaker read Uzbek with punctuation/casing (older, Oct 2024). — [arXiv 2410.00035](https://arxiv.org/pdf/2410.00035)

**Whisper speed / resources (faster-whisper benchmark, large-v2, 13-min audio, RTX 3070 Ti 8 GB, beam 5)**
- faster-whisper fp16 1m03s / 4,525 MB VRAM; batch_size=8 fp16 17 s / 6,090 MB; int8 59 s / 2,926 MB; int8 batch 8 16 s / 4,500 MB. openai/whisper fp16 2m23s. whisper.cpp FA 1m05s. CPU (i7-12700K, small model): faster-whisper int8 batch 8 = 51 s. MIT license. `word_timestamps=True` supported; `vad_filter=True` uses Silero and by default only removes silence >2 s. — [SYSTRAN/faster-whisper README](https://github.com/SYSTRAN/faster-whisper)
- WhisperX claims 70x realtime with large-v2 via batched inference (no hardware stated). BSD-2-Clause. — [m-bain/whisperX README](https://github.com/m-bain/whisperX)

### Inferences
- A 13-min lesson on an 8 GB consumer GPU transcribes in ~17–60 s with faster-whisper; a fine-tuned Whisper-medium/large-v3 Uzbek checkpoint converts to CTranslate2 and gets the same speedup (README says Transformers-compatible fine-tunes can be converted).
- FastConformer at 115M params will be several times faster and cheaper than a 1.5–2B Whisper fine-tune and has the lowest Common Voice WER (7.2% no-punct) of any openly licensed Uzbek model found; the trade-off is NeMo tooling (no faster-whisper/WhisperX ecosystem, timestamps come from the CTC/RNNT decoder rather than Whisper DTW).
- Lesson videos are spontaneous speech, so expect WER near the "spontaneous"/"noisy"/"dialect" numbers (15–25% for Whisper fine-tunes; ~8–14% for GigaAM-class) rather than FLEURS/CV read-speech numbers. Build an internal 1–2 h test set from your own lesson recordings before choosing.
- Russian: WhisperX has a default Russian alignment model and Deepgram/Canary/Parakeet all list Russian; Russian is a solved problem relative to Uzbek.

### Gaps
- No independent, like-for-like benchmark of all Uzbek models on one test set exists; every number above is self-reported by the model author.
- Exact zero-shot Whisper large-v3 Uzbek WER (not CER) from a neutral source was not found (Whisper paper appendix tables could not be extracted; only the chart image).
- No numeric Uzbek/Russian WER found for MMS-1B-all or SeamlessM4T v2; SeamlessM4T v2 Uzbek support not confirmed.
- Mohirdev / TAIS datasets: no public references found in searches.
- Aisha AI (Uzbek commercial STT) API pricing/WER not found (only a DEV.to promotional post surfaced).
- `whisper-large-v3-turbo-uzbek` (cited in the GigaAM card as a comparison) author/repo not identified.

## Key Question 2: Hosted alternatives — Uzbek support, word timestamps, price per audio minute

### Takeaway
Of the hosted APIs, Deepgram Nova-3 (monolingual `uz`, $0.0043/min batch), ElevenLabs Scribe v2/v3 ($0.0033/min; Uzbek "Good" tier 10–20% WER, word timestamps + verbatim fillers), Google Chirp 3 (uz-UZ, eu region, word timestamps in batch), and AssemblyAI Universal-2 ($0.0025/min, 99 languages incl. Uzbek page) all accept Uzbek. OpenAI's gpt-4o-transcribe family does not expose word timestamps (only whisper-1 does) and does not list Uzbek. Hosted Uzbek costs roughly $0.15–0.26 per audio hour — i.e. ~$0.0025–0.0045/min; a 1-hour lesson costs well under $0.30 anywhere.

### Cited Findings

**Deepgram**
- Nova-3 monolingual language list includes "Uzbek: `uz`, `uz-UZ`"; Russian is in both Nova-3 multilingual and monolingual lists. Nova-2 does not list Uzbek. — [Deepgram models & languages overview](https://developers.deepgram.com/docs/models-languages-overview)
- Pay-as-you-go: Nova-3 monolingual $0.0043/min pre-recorded, $0.0048/min streaming (promo; "was $0.0077"); Nova-3 multilingual $0.0052 batch / $0.0058 streaming. Diarization included in batch, $0.0020/min streaming add-on. Growth tier: $0.0036 batch monolingual. — [deepgram.com/pricing.md](https://deepgram.com/pricing.md)
- Third-party aggregators report conflicting "regular" rates ($0.0077–0.0092/min streaming); Deepgram's page is authoritative. — [Cloudflare Workers AI Nova-3 listing $0.0052 / $0.0092 websocket](https://developers.cloudflare.com/workers-ai/models/nova-3)

**ElevenLabs Scribe**
- Scribe v2 language tiers: Russian (rus) "Excellent" ≤5% WER; Uzbek (uzb) "Good" >10% to ≤20% WER. Features: per-word `start`/`end`, `speaker_id` per word, `audio_event` type (laughter, applause), optional "no verbatim mode" that removes filler words, false starts and disfluencies (i.e. verbatim with fillers is the default). File limit 5 GB / 15 h. Billed per second, silence counts. — [ElevenLabs STT docs](https://elevenlabs.io/docs/overview/capabilities/speech-to-text)
- Pricing: Scribe v3 and Scribe v2 batch $0.20/hour (= $0.0033/min); realtime $0.22/h; keyterm prompting +$0.05/h; transcript editing +$0.066/h; same dollar price on every plan. — [elevenlabs.io/pricing/api](https://elevenlabs.io/pricing/api)
- Marketing page claims for Scribe on Uzbek FLEURS vary across localized pages (3.1% on one, 15.9% on another) — unreliable; use the docs tier (10–20%). — [ElevenLabs Uzbek page](https://elevenlabs.io/speech-to-text/uzbek); [hi locale page](https://elevenlabs.io/hi/speech-to-text/uzbek)

**AssemblyAI**
- Pre-recorded: AssemblyAI-STT-3.7 $0.21/h (32 languages, current); Universal-3.5 Pro $0.21/h (deprecated, routes to STT-3.7); Universal-2 $0.15/h (= $0.0025/min), recommended for languages outside STT-3.7's 32. Speaker labels +$0.02/h. $50 free credit. — [assemblyai.com/llms/pricing.md](https://www.assemblyai.com/llms/pricing.md)
- AssemblyAI has an Uzbek language page with automatic language detection; Universal-2 supports 99 languages. — [AssemblyAI Uzbek page](https://www.assemblyai.com/languages/uzbek); [Universal-2 announcement](https://assemblyai.com/universal-2)

**OpenAI**
- Per-minute estimates: gpt-transcribe $0.0045; gpt-4o-transcribe $0.006 ($2.50/$10 per 1M in/out tokens); gpt-4o-mini-transcribe $0.003; gpt-4o-transcribe-diarize $0.006; Whisper $0.006; gpt-live-transcribe / gpt-realtime-whisper $0.017. — [OpenAI API pricing](https://developers.openai.com/api/docs/pricing)
- `timestamp_granularities[]` (word/segment) is supported only for `whisper-1`; gpt-4o-transcribe-diarize returns segment-level start/end with `diarized_json`. 25 MB file limit. Uzbek not in the listed language examples (whisper-1 defers to the Whisper language list). — [OpenAI speech-to-text guide](https://developers.openai.com/api/docs/guides/speech-to-text)
- The gpt-4o-transcribe-diarize model page shows "Deprecated" status per the search snippet, while the pricing page still lists it. Conflict — verify before use. — [model page](https://developers.openai.com/api/docs/models/gpt-4o-transcribe-diarize)

**Google Cloud Speech-to-Text v2 (Chirp 3)**
- Supported-languages table: `uz-UZ` on `chirp_3` in region `eu`, on `chirp_2` in asia-southeast1/europe-west4, on `chirp` in those regions; `ru-RU` on chirp_3 (eu), chirp_2, chirp, long, short. Diarization column is empty (not supported) for both uz-UZ and ru-RU rows; automatic punctuation Yes. — [Google STT v2 supported languages](https://docs.cloud.google.com/speech-to-text/v2/docs/speech-to-text-supported-languages)
- Chirp 3 features: word-level timestamps GA in Recognize/BatchRecognize (not streaming), noted to "slightly reduce transcription accuracy"; BatchRecognize limit 1 h, drops to 20 min with word timestamps on; requires regional endpoint. — [Chirp 3 model doc](https://docs.cloud.google.com/speech-to-text/v2/docs/chirp_3-model)
- Price: a Gladia competitor comparison cites Google Chirp 3 Dynamic Batch at $0.24/h; Google's own pricing page did not render in fetch. Unverified. — [Gladia blog](https://www.gladia.io/blog/best-whisper-alternatives-2026)

**Gladia**
- Async pricing (EUR, 500 h tier): Solaria-3 €0.15/h, Solaria-1 €0.26/h, realtime €0.68/h; word-level timestamps included at every tier. Pricing page says Solaria-1 = 100+ languages, Solaria-3 = 5 languages (an older page says 29 — conflict). Gladia has a dedicated Uzbek page (code-switching claim) but does not say which model. — [gladia.io/pricing.md](https://www.gladia.io/pricing.md); [Gladia Uzbek page](https://www.gladia.io/product/languages/uzbek)

**Others**
- Soniox ~ $0.10/h async, $0.12/h streaming (60+ languages, diarization included); Speechmatics ~$0.24–0.56/h (52 languages). Neither confirmed Uzbek. — [Soniox pricing comparison](https://soniox.com/compare/stt/pricing); [Speechmatics vs Soniox](https://www.speechmatics.com/how-we-compare/soniox-alternative.md)
- pyannoteAI hosted: community-1 offered "at cost", precision-2 premium; no prices on page. — [pyannote.ai community-1 blog](https://pyannote.ai/blog/community-1)

### Inferences
- Per-minute cost ranking for Uzbek batch (cheapest first): AssemblyAI Universal-2 $0.0025 → Gladia Solaria-1 ~€0.0043 → Deepgram Nova-3 $0.0043 → ElevenLabs Scribe $0.0033 → Google Chirp 3 ~$0.004 (unverified) → OpenAI $0.0045–0.006 (but no Uzbek guarantee, no word timestamps except whisper-1).
- For a filler-aware editor, ElevenLabs Scribe is the only hosted API found that documents verbatim disfluency output for non-English languages with per-word timestamps and audio events; Deepgram's filler feature is English-only (see Q3).
- Self-hosting break-even: at ~$0.004/min hosted, 1,000 h/month of lessons = ~$240/month; a single A10/L4-class GPU node costs more than that, so hosted wins on pure cost at low volume. Self-hosting is justified by control (fine-tuned Uzbek checkpoint, data residency, verbatim output), not price.

### Gaps
- Google STT pricing page could not be fetched (truncated); the $0.24/h Chirp 3 dynamic-batch figure is a competitor's citation.
- Deepgram's Uzbek accuracy is undocumented (no WER published for `uz`).
- Scribe v3 language list / Uzbek tier not retrieved (only v2 tiers were visible).
- AssemblyAI STT-3.7 32-language list not retrieved; whether Russian is in it is unknown.
- No hosted vendor publishes Uzbek WER except ElevenLabs' tier band.

## Key Question 3: Filler-word / disfluency detection — does Whisper keep or drop "um", "ehh", "ya'ni", "anaqa", "xo'sh"?

### Takeaway
Stock Whisper deliberately produces an "intended" transcript and drops filled pauses ("um/uh"), repetitions and false starts; a 2025 clinical study and the CrisperWhisper paper both document this. Verbatim options: CrisperWhisper 2.x (bracketed `[um]`, `[uh]`, cut-off word markers; best disfluency F1 but non-commercial weights), ElevenLabs Scribe (verbatim by default, 79.2 F1 in CrisperWhisper's benchmark), Deepgram `filler_words=true` (English only). Lexical Uzbek fillers ("ya'ni", "xo'sh", "anaqa") are real words, so any ASR that transcribes Uzbek will usually emit them — detection is a post-ASR text/timing rule, not an ASR feature.

### Cited Findings
- Whisper "eliminates many filler words, recurring utterances and other artifacts", which prior work (Lea et al.) calls an "intended transcription style"; CrisperWhisper fine-tunes to verbatim. On AMI IHM, filler segmentation F1: CrisperWhisper 0.79 vs Whisper large-v2 0.63 vs large-v3 0.66 (older, Aug 2024 paper). — [CrisperWhisper arXiv 2408.16589](https://arxiv.org/html/2408.16589v1)
- CrisperWhisper 2.0 (2026, PyPI v2.1.0): `mode="verbatim"` keeps fillers as `[um]`/`[uh]`, marks cut-off words, tags `[laughter]`; `mode="intended"` gives clean text. Disfluency F1 averaged over 10 languages: CW 2.0 Pro 93.5, CW 2.0 87.8, ElevenLabs Scribe v2 79.2, CW 1.0 (en/de only) 64.8. Word-boundary error 29.6 ms (TIMIT read) / 41 ms (conversational). Both modes "work across most languages Whisper supports"; forced aligner is English-only. Backends: CTranslate2 on NVIDIA GPU (speculative decoding), or PyTorch on CPU/mac. License: code MIT, standard weights "Nyra Health Non-Commercial Research License", Pro models commercial-only. — [nyrahealth/CrisperWhisper GitHub](https://github.com/nyrahealth/CrisperWhisper); [HF card (cc-by-nc-4.0 on 1.0)](https://huggingface.co/nyrahealth/CrisperWhisper); [faster_CrisperWhisper CT2 weights](https://huggingface.co/nyralabs/faster_CrisperWhisper)
- Deepgram `filler_words=true`: Nova/Nova-2/Nova-3 general models, English only; detects uh, um, mhmm, mm-mm, uh-uh, uh-huh, nuh-uh with fixed spellings ("uhhhh" → "uh"); when off, only "uh"/"um" are removed. — [Deepgram filler words docs](https://developers.deepgram.com/docs/filler-words)
- ElevenLabs Scribe v2: "No verbatim mode" option removes filler words, false starts and disfluencies when enabled — implying fillers are kept by default. — [ElevenLabs STT docs](https://elevenlabs.io/docs/overview/capabilities/speech-to-text)
- 2025 study of psychiatric consultation transcripts: Whisper-type systems often omit filled pauses (umm, uhh). — [ICNLSP 2025 paper](https://aclanthology.org/2025.icnlsp-1.36.pdf)
- Interspeech 2025: fine-tuning Whisper with explicit um/uh hesitation tags on L2 English improved recognition (5.81% WER, 3rd in challenge). — [Sridhar et al. Interspeech 2025](https://www.isca-archive.org/interspeech_2025/sridhar25_interspeech.pdf)
- Sound repetitions (stuttering) trigger Whisper hallucination >20% of the time (arXiv 2506.04076, 2025). — [arXiv 2506.04076](https://arxiv.org/html/2506.04076v1)
- "Careless Whisper" (older, 2023 experiments): 1.4% of audio segments produced hallucinated sequences in Whisper. — [arXiv 2402.08021](https://arxiv.org/html/2402.08021)
- Uzbek lexical fillers: "ya'ni", "masalan", "shekilli", "birinchidan" listed as Uzbek kiritma (parenthetical/modal) words that have lost original meaning; "xo'sh" (from Persian) studied as a modal word in everyday Uzbek conversation; 2026 spoken-Uzbek corpus paper on discourse functions of "aha"/"xo'p". — [DergiPark kiritma paper](https://dergipark.org.tr/tr/download/article-file/3965320); [DergiPark "Hosh" paper](https://dergipark.org.tr/en/download/article-file/3504299); [ANLP 2026 Q2-17](https://www.anlp.jp/proceedings/annual_meeting/2026/pdf_dir/Q2-17.pdf)
- `Uzbekswe/uzbek_stt_v1` is trained on Russian loanwords in Latin script, relevant for code-switched fillers like "davay"/"prosto". — [HF model card](https://huggingface.co/Uzbekswe/uzbek_stt_v1)

### Inferences
- Two classes of fillers need two mechanisms: (a) non-lexical filled pauses (um/eh/mmm) — need a verbatim model (CrisperWhisper, Scribe) or an acoustic fallback: treat short VAD-speech islands (<400 ms) with no ASR word, or low-confidence single-token words, as "um" candidates; (b) lexical fillers (ya'ni, anaqa, xo'sh, demak, endi, shunaqa, Russian "nu", "tipa", "koroche", "eto") — a configurable word list applied to word-timestamped transcript, flag only when word-level confidence/pitch suggests filler use (e.g. ya'ni at sentence start followed by a pause).
- Restarts/stumbles: detect repeated n-grams within a 2–3 s window (e.g. "men men", "bu bu narsa") and cut-off words (CrisperWhisper marks these explicitly); for stock Whisper, repeated-word detection on word timestamps is the practical route.
- CrisperWhisper's non-commercial license blocks production use without a paid license; its commercial contact is required for a product.

### Gaps
- No Uzbek-specific measurement of whether Whisper fine-tunes keep "eee/mmm" style filled pauses; the Uzbek fine-tune training data (Common Voice/FLEURS = read speech) almost certainly contains no filled-pause tokens, so dropping is expected but unmeasured.
- No corpus-based list of Uzbek filler words ("anaqa", "haligi", "narsa") in academic sources found; the list must be curated by native speakers.
- CrisperWhisper 2.0's 10-language benchmark languages are not enumerated on the README; Uzbek is likely not among them.
- CrisperWhisper commercial license price not published.

## Key Question 4: Silence / pause detection and speech-rate (WPM) measurement — tools and thresholds

### Takeaway
Silero VAD (MIT, ~2 MB, <1 ms per 30 ms chunk on one CPU thread, trained on 6,000+ languages) is the default choice; its `get_speech_timestamps` defaults (threshold 0.5, min_silence 100 ms, min_speech 250 ms, pad 30 ms) are tuned for streaming, not editing, so raise min_silence to ~500–1,000 ms for "long pause" cuts and keep 150–300 ms padding. Editor tools converge on "cut pauses > 0.5–1.0 s, leave ~0.2 s margin" (auto-editor default margin 0.2 s; Clipchamp cuts only >3 s; guides say 0.3–0.5 s aggressive, 0.5–1.0 s natural).

### Cited Findings
- Silero VAD: JIT model ~2 MB; one 30+ ms chunk takes <1 ms on a single CPU thread; training corpora cover 6,000+ languages; MIT license. — [snakers4/silero-vad README](https://github.com/snakers4/silero-vad)
- `get_speech_timestamps` defaults: `threshold=0.5`, `neg_threshold=max(threshold-0.15, 0.01)`, `min_speech_duration_ms=250`, `max_speech_duration_s=inf` (splits at last >100 ms silence), `min_silence_duration_ms=100`, `speech_pad_ms=30`, 512-sample windows at 16 kHz (32 ms). — [silero_vad utils_vad.py](https://raw.githubusercontent.com/snakers4/silero-vad/master/src/silero_vad/utils_vad.py)
- NVIDIA NeMo Curator's Silero defaults: threshold 0.5, 300 ms padding each side. — [NeMo Curator VAD docs](https://docs.nvidia.com/nemo/curator/curate-audio/process-data/quality-filtering/vad)
- Other wrappers' min-silence defaults: 100 ms (VADIterator), 550 ms (LiveKit), 750 ms (VideoSDK), 2,000 ms + 400 ms pad in one HF utility. — [LiveKit silero plugin](https://docs.livekit.io/python/livekit/plugins/silero/index.html); [VideoSDK silero plugin](https://docs.videosdk.live/agent-sdk-reference/plugins-silero/)
- faster-whisper `vad_filter=True` (Silero) default "only removes silence longer than 2 seconds"; override via `vad_parameters=dict(min_silence_duration_ms=500)`. — [faster-whisper README](https://github.com/SYSTRAN/faster-whisper)
- auto-editor: default `--edit audio:threshold=0.04,stream=all` (loudness, 4% of full scale), default `--margin 0.2s` padding before/after each cut; motion and dB methods also available; no Silero/VAD. License: Unlicense (public domain). — [WyattBlue/auto-editor](https://github.com/WyattBlue/auto-editor)
- WhisperX uses pyannote VAD; Silero as an alternative VAD is an unchecked TODO. — [m-bain/whisperX README](https://github.com/m-bain/whisperX)
- stable-ts: `suppress_silence=True` default adjusts word timestamps using silence; `vad=True` switches to Silero with `vad_threshold=0.35`. — [jianfch/stable-ts](https://github.com/jianfch/stable-ts)
- Editor thresholds in the wild: Wireflow default min pause 150 ms; a Notion tool default 0.5 s (range 0.1–3 s); a guide recommends 0.3–0.5 s aggressive, 0.5–1.0 s balanced/natural; Clipchamp removes only pauses >3 s and leaves a small pause to avoid jarring cuts; typical loudness threshold −40 to −50 dB (one tool defaults −35 dB); "too tight sounds breathless, the speaker's head jumps at every cut". — [Wireflow remove_pauses](https://www.wireflow.ai/docs/nodes/utility--remove_pauses.md); [Clipchamp silence removal](https://support.microsoft.com/en-US/Clipchamp/how-to-use-silence-removal); [nemovideo guide](https://www.nemovideo.com/blog/ai-video-editing/remove-silence-from-audio); [Rendi ffmpeg silence docs](https://www.rendi.dev/docs/silence-detection-removal)

### Inferences
- Recommended pipeline: ffmpeg → 16 kHz mono WAV → Silero VAD (threshold 0.5, min_silence 400–600 ms, min_speech 250 ms, pad 150–250 ms) → merge with ASR word timestamps: a gap between consecutive words > N s AND VAD-silent = "long pause" candidate; N≈0.8–1.0 s for lesson videos (lecturers pause deliberately; cutting 0.3 s gaps makes a teacher sound breathless). Make N and the margin user-tunable knobs.
- Speech rate: WPM = words in window / window duration from ASR word timestamps; use VAD-speech-only time (articulation rate) to avoid pause bias. No tool is needed beyond the word timestamps already produced.
- ffmpeg `silencedetect` is adequate for a first pass but loudness-only; it misclassifies quiet speech and keyboard/mouse noise in screen recordings; VAD is more robust for screencasts.
- auto-editor is the lazy MVP for a "remove dead air" feature (public domain, CLI, exports to DaVinci/Premiere/FCP XML) but is loudness-based and cannot distinguish breath/keyboard from speech.

### Gaps
- ffmpeg `silencedetect` option defaults could not be extracted from the (very long) filters page in this session; from prior knowledge they are `noise=-60dB`, `duration=2` — verify at https://ffmpeg.org/ffmpeg-filters.html#silencedetect.
- No published study on optimal pause-cut threshold for educational talking-head video; all numbers are tool defaults/blog advice.
- webrtcvad: not researched this session (legacy GMM VAD, 10/20/30 ms frames, no neural model); Silero supersedes it.
- Uzbek-specific speech-rate norms (WPM) not found.

## Key Question 5: Speaker diarization and emotion/energy ("tone") from voice — worth it?

### Takeaway
Diarization: pyannote `speaker-diarization-community-1` (CC-BY-4.0, gated HF download, ships with pyannote.audio 4.0, VBx clustering, "exclusive" mode built to align with STT word timestamps) is the standard open choice and is what WhisperX uses; for single-speaker lesson videos it is mostly unnecessary except to separate a guest/Q&A. Emotion: emotion2vec+ large (~300M params, 9 classes, trained on ~42.5k h pseudo-labeled data, runs via FunASR) is the most-downloaded open SER model but its license is a custom "model-license" and it has no documented language coverage; simpler energy/pitch features (RMS, F0 via librosa/pyworld) deliver most of the "tone/energy" signal an editor needs.

### Cited Findings
- pyannote community-1: released with pyannote.audio 4.0; replaces agglomerative clustering with VBx; CC-BY-4.0; gated on HF (must accept conditions, needs HF token); 16 kHz mono input. — [HF model card](https://huggingface.co/pyannote/speaker-diarization-community-1); [pyannote.ai blog](https://pyannote.ai/blog/community-1)
- Community-1 "outperforms 3.1 across all key metrics" (no DER numbers on page), keeps 3.1's segmentation; new `exclusive_speaker_diarization` output gives one active speaker at a time, designed to simplify reconciling STT word timestamps with speaker labels; hosted community-1 "at cost", precision-2 premium (one-line switch). — [pyannote.ai blog](https://pyannote.ai/blog/community-1)
- Third-party summary: community-1 identifies speakers ~12% more accurately than 3.1. — [AlphaSignal](https://alphasignal.ai/model/pyannote-ships-community-1-to-identify-speakers-12-more-accurately)
- pyannote.audio code is MIT. — [pyannote.audio README](https://cdn.jsdelivr.net/gh/pyannote/pyannote-audio@main/README.md)
- WhisperX diarization backend = pyannote speaker-diarization-community-1 (requires HF token + agreement). — [m-bain/whisperX](https://github.com/m-bain/whisperX)
- Hosted diarization pricing: Deepgram included in batch / +$0.002/min streaming; AssemblyAI +$0.02/h; ElevenLabs per-word `speaker_id` with no separate add-on price, Scribe v3 up to 32 speakers; OpenAI gpt-4o-transcribe-diarize $0.006/min; Google Chirp 3 diarization not available for uz-UZ / ru-RU rows. — [Deepgram pricing](https://deepgram.com/pricing.md); [AssemblyAI pricing](https://www.assemblyai.com/llms/pricing.md); [ElevenLabs docs](https://elevenlabs.io/docs/overview/capabilities/speech-to-text); [Google languages](https://docs.cloud.google.com/speech-to-text/v2/docs/speech-to-text-supported-languages)
- emotion2vec+ large: SER foundation model ("a whisper for emotion"), classes angry/disgusted/fearful/happy/neutral/other/sad/surprised/unknown; ~300M params; fine-tuned on ~42,526 h filtered pseudo-labeled data from a 160k h pool; run via `funasr` `AutoModel(model="iic/emotion2vec_plus_large")`, utterance- or 50 Hz frame-level; license listed only as "model-license" (terms not on page); languages not listed; no benchmark numbers in text (radar chart only). — [HF model card](https://huggingface.co/emotion2vec/emotion2vec_plus_large)

### Inferences
- For a one-teacher lesson, skip diarization by default; enable it only when VAD/ASR shows overlapping or multiple voices. If enabled, use pyannote community-1 exclusive mode and assign each ASR word to the speaker whose turn contains its midpoint (this is precisely what the exclusive mode is designed for).
- "Tone/energy" for an editor (find low-energy stretches, highlight emphatic moments) is better served by cheap acoustic features (RMS loudness, pitch range, speech rate from Q4) than by a categorical emotion classifier trained on acted/pseudo-labeled data with unknown Uzbek behavior; emotion2vec can be an optional later add-on. Verdict: not worth it for v1.
- SpeechBrain emotion models were not researched; given emotion2vec+'s larger training scale they are unlikely to be preferable.

### Gaps
- No DER numbers for community-1 vs 3.1 from the primary source; no inference speed (RTF) figures.
- emotion2vec+ license terms and language coverage unknown; no Uzbek evaluation of any SER model found.
- SpeechBrain emotion-recognition models not evaluated this session.

## Key Question 6: Caption generation (SRT/VTT/ASS karaoke) and forced alignment for Uzbek Latin script

### Takeaway
WhisperX has no default alignment model for Uzbek (`uz` absent from both its torch and HF default dicts; it raises `ValueError`), so Uzbek word timestamps must come from (a) Whisper's own DTW cross-attention word timestamps (faster-whisper `word_timestamps=True`, optionally refined with stable-ts), (b) a custom CTC aligner passed via `--align_model` (Uzbek XLS-R checkpoints exist; MMS-1B-all `uzb` adapter is what WorldSpeech used), or (c) the NVIDIA FastConformer's native CTC timestamps. Russian is covered by WhisperX's default `jonatasgrosman/wav2vec2-large-xlsr-53-russian`. For output, stable-ts (MIT, archived May 2026 but functional) writes SRT/VTT/ASS with a `karaoke` word-highlight option; otherwise generate ASS `\k` tags yourself from word timestamps.

### Cited Findings
- WhisperX default alignment: torchaudio models for en/fr/de/es/it; HF wav2vec2 models for 36 more languages incl. `ru` (jonatasgrosman/wav2vec2-large-xlsr-53-russian) and `tr`; `uz` and `kk` absent. For a missing language, `load_align_model` logs "No default alignment model for language: {code}" and raises `ValueError`; the fix is `--align_model <HF wav2vec2 CTC model>`. — [whisperx/alignment.py](https://raw.githubusercontent.com/m-bain/whisperX/main/whisperx/alignment.py); [README](https://github.com/m-bain/whisperX)
- WhisperX alignment is forced phoneme/character alignment using a character-based wav2vec 2.0 CTC model via dynamic programming (older comparison paper, 2024). — [arXiv 2406.19363](https://arxiv.org/pdf/2406.19363)
- Candidate Uzbek CTC aligners: `rifkat/wav2vec2-large-xls-r-300m-uz`, `lucio/xls-r-uzbek-cv8` (XLS-R 300m fine-tuned on Common Voice 8), `facebook/mms-1b-all` with `uzb` adapter (used as the Uzbek aligner in WorldSpeech). — [rifkat](https://huggingface.co/tensorboard/rifkat/wav2vec2-large-xls-r-300m-uz); [lucio](https://huggingface.co:443/lucio/xls-r-uzbek-cv8/blob/main/README.md); [WorldSpeech arXiv 2605.09167](https://arxiv.org/pdf/2605.09167)
- faster-whisper: `word_timestamps=True` returns `segment.words` with start/end/probability. — [faster-whisper README](https://github.com/SYSTRAN/faster-whisper)
- CrisperWhisper 2.0 word-boundary error 29.6 ms (TIMIT) / 41 ms conversational, best of nine systems benchmarked; English-only forced aligner. — [nyrahealth/CrisperWhisper](https://github.com/nyrahealth/CrisperWhisper)
- stable-ts: word-level timestamps, `refine()` tightens boundaries by muting audio and watching token probabilities, `align()`/`align_words()` force-align given text, `suppress_silence` + optional Silero VAD, regrouping by punctuation/gap/length; outputs SRT, VTT, ASS (with `karaoke=True` progressive highlight and `highlight_color`), TSV, TXT, JSON; works with faster-whisper (`pip install stable-ts[fw]`), Transformers, MLX; MIT. Repo archived/read-only as of May 30, 2026 ("development indefinitely paused"). — [jianfch/stable-ts](https://github.com/jianfch/stable-ts)
- Hosted word timestamps: ElevenLabs Scribe (per-word start/end, spacing tokens, audio events), Deepgram (word timestamps standard), Google Chirp 3 (word timestamps GA batch only, cuts batch limit to 20 min), OpenAI only `whisper-1` has `timestamp_granularities`. — [ElevenLabs docs](https://elevenlabs.io/docs/overview/capabilities/speech-to-text); [Chirp 3 doc](https://docs.cloud.google.com/speech-to-text/v2/docs/chirp_3-model); [OpenAI STT guide](https://developers.openai.com/api/docs/guides/speech-to-text)
- Uzbek Latin orthography uses apostrophe letters (oʻ, gʻ, ʼ); the `Uzbekswe/uzbek_stt_v1` model outputs Latin script; NVIDIA FastConformer outputs upper/lower case Latin with comma/question mark/dash. — [Uzbekswe card](https://huggingface.co/Uzbekswe/uzbek_stt_v1); [NVIDIA card](https://huggingface.co/nvidia/stt_uz_fastconformer_hybrid_large_pc/raw/main/README.md)

### Inferences
- Practical Uzbek word-timestamp path with the least new code: faster-whisper (Uzbek fine-tune converted to CT2) with `word_timestamps=True` → stable-ts `refine()`/`suppress_silence` → stable-ts `to_ass(karaoke=True)` / `to_srt_vtt()`. This avoids training or vetting a wav2vec2 aligner. Accept ~50–100 ms word-boundary error (Whisper DTW) versus ~30–40 ms for a CTC aligner.
- If tighter cuts are needed, try WhisperX with `--align_model lucio/xls-r-uzbek-cv8` (or MMS `uzb`); the aligner's vocab must contain Uzbek Latin apostrophe characters — normalize ʻ/ʼ/'/’ to one form before alignment and map back for display, otherwise characters are dropped by the aligner and timing degrades.
- Apply the same normalization to filler-word matching (ya'ni / yaʼni / ya’ni are the same token).
- Because stable-ts is archived, treat it as frozen vendored code (MIT) or copy the ASS karaoke writer (~small) into the project rather than depending on future updates.

### Gaps
- No measured word-timestamp accuracy for any Uzbek model (Whisper DTW or CTC) was found.
- Whether `lucio/xls-r-uzbek-cv8` / `rifkat` vocabularies include Uzbek apostrophe characters and work with WhisperX's character-level aligner is untested in any source.
- No Uzbek Cyrillic→Latin considerations found for ASR output (all surveyed Uzbek models output Latin).
