# ElevenLabs Scribe transcribes every Project (v3; Urdu on v2); the language is pinned from the user's choice or a probe

**Serverless amendment:** [ADR 0019](0019-serverless-execution.md) revises runtime ownership and scheduling below at the single integrated cutover. See the dated amendment at the end; contract acceptance does not mean deployment is complete.

Narriflow transcribes with ElevenLabs Scribe v2 (`scribe_v2`). AssemblyAI is removed in the same change (pre-production policy: no dual provider, no fallback to the old path). Stored transcripts stay readable because the normalized transcript model is provider-neutral; historical `provider="assemblyai"` rows and raw JSON are left as they are.

## Why

Measured 2026-10-29/30 (evidence: [spec](../../.scratch/elevenlabs-scribe/spec.md), [FLEURS benchmark](../../.scratch/elevenlabs-scribe/benchmark-fleurs.md), [vendor matrix](../../.scratch/elevenlabs-scribe/sol-scribe-vs-assemblyai.md), [spec review](../../.scratch/elevenlabs-scribe/sol-spec-review.md)):

- AssemblyAI auto-detect labelled an Urdu video Hindi and routed it to a model that mixed scripts and dropped 226 s of speech.
- On FLEURS (16 languages, language set) Scribe v2 had the lower error in 13 of 16, ties in two. Price is equal (about $0.22/h with diarization).
- Scribe's own auto mode on full files can also mix scripts or drop speech; pinned to the right language it was clean in every case.

## Decisions

- **One model, one language registry.** `packages/validators/src/language.ts` holds Scribe's published catalog plus Yoruba (101 languages). The stored code is ISO 639-1 where one exists, else ISO 639-3. Explicit forward (canonical to the 639-3 code Scribe takes) and reverse maps exist; the reverse map also accepts `cmn`. `normalizeProviderLanguageCode` maps provider results, `tl` to `fil`, `jw` to `jv`, and regional tags (`en_us` to `en`); a language outside the registry is null.
- **Probe, then pin.** A chosen language is sent as-is. On Auto the worker probes only when the source is at least 60 s: three non-overlapping 20 s windows centred at 20/50/80 %, read by FFmpeg range requests from the presigned URL, one synchronous Scribe call without diarization. It pins only when `language_probability >= 0.80`, the probe returned at least 15 words, and the code maps into the registry; otherwise the full run is unpinned. These thresholds are heuristics chosen from the benchmark, recorded in code with this rationale. A probe failure never fails the run, and usage is unchanged (ADR 0012). Script variants (Hindi/Urdu, Serbian Cyrillic/Latin) cannot be decided from audio; users who need one pick it in the picker.
- **Durable submission, accepted duplicate cost.** Before the full POST the worker records provider-wait intent on the current attempt through the lifecycle (run `waiting`, no provider id, a submission deadline). On 202 it records `request_id` and `transcription_id`; `providerJobId` is the `transcription_id`. A waiting run with no accepted id past its deadline fails the attempt as retryable, and the next attempt resubmits. A POST that timed out may already be billed, so a crash that loses both the 202 and the callback can cost one duplicate transcription. We accept that rather than build an idempotency lookup the vendor does not offer.
- **One finalizer, two triggers.** A service-owned `finalizeScribeTranscript` normalizes the result, stores the raw JSON under an attempt-and-provider-specific key, and completes the transcript fenced by run and attempt (and provider id when known). The signed webhook calls it with the callback payload; the worker's GET recovery calls the same function. Duplicate, stale, cancelled or terminal deliveries are acknowledged no-ops. `ownedAttemptWhere` is not loosened.
- **Text is script-aware.** `TranscriptWord.spaceBefore` records the provider's spacing (zh/ja arrive per character, Thai spaces phrases). `joinTranscriptWords` in `packages/validators/src/text-script.ts` is the only word joiner: explicit `spaceBefore` wins, else a script rule. Cue direction comes from the first strong character; casing is locale-aware and never produces Georgian Mtavruli.
- **Requested versus detected language.** `Project.languageCode` (requested, nullable) stays separate from `Transcript.languageCode` (detected). Captions, fonts, casing and direction use the effective language, transcript first.

## Consequences

Every later piece (worker adapter, webhook route, migration of stored codes, fonts, RTL rendering, picker) builds on these contracts. Thresholds in the probe may need tuning once real traffic exists. Free-form Roman-script captions and a re-transcribe action are out of scope.

## Amendment 2026-10-31: serverless execution

Scribe control moves into TypeScript service commands invoked by ImportPipeline steps. Native language-probe extraction runs in Modal only after Processing Usage admission against immutable whole-source Source Audio. Explicit language, supplied captions, no-STT and audio-only paths remain. Record provider intent before POST; accepted request ID stays distinct from transcription ID. Explicit provider-submission and result deadlines replace updatedAt timeout inference. Signed callback and targeted GET recovery use one fenced finalizer, and result plus wake commit together. No container or database connection waits for transcription, and no full-video STT fallback is retained. Admission weights duration at min(4, ceil(durationSeconds / 480)) concurrency units. Unknown acceptance retains the accepted duplicate-provider-bill risk from this decision; it never duplicates Processing Usage settlement.

The optional native WAV is prepared while the source-bound STT run is queued and unowned. Its fixed window ends ninety seconds after immutable Source Audio creation, clamped to the active Ingest absolute deadline. Assignment binds Source Audio, STT run/generation, exact windows and toolchain; the existing Ingest owner produces it. A committed matching probe remains readable when video completion ends that owner. Missing, late, short-source or otherwise unavailable probes preserve Auto. Only after this preparation does weighted admission record intent and count the full source weight. That same reservation covers the synchronous provider probe and the full asynchronous POST, with one charged control attempt. Probe 429/transport failure degrades to Auto; no transaction spans provider HTTP.

## Amendment 2026-11-13: Scribe v3, with Urdu on v2

Submissions use Scribe v3 (`scribe_v3`, released 2026-11-09, same $0.20/hour list price; the vendor reports 27% fewer word errors across 102 languages). Its request parameters and response shape are unchanged, and it accepted every registry code we tested, including Yoruba.

Urdu stays on Scribe v2, and so do unpinned audio and the language probe:
- **Measured 2026-11-13:** three Pakistani Urdu podcasts, `language_code=urd`.
  - Scribe v3 wrote two of the three entirely in Devanagari. On one of them v2 produced 94% Urdu script and v3 0%. The third came out in Devanagari from both models.
  - Pinning `ur`, adding `secondary_language_codes=eng`, or using Auto did not change v3's output. Auto labelled the audio Hindi.
- **Hindi and German were fine on v3.** v3 kept all 9 German hesitations that v2 kept, and slightly more Hindi ones.

`scribeModelForLanguage` in `packages/validators/src/language.ts` makes the choice, and the accepted submission records its model on the Transcript (`providerModel`).

Re-test Urdu on each new Scribe release and drop the exception once v3 or a successor writes Urdu script.

## Amendment 2026-12-17: generating again keeps the transcript

Generating a Project again used to send its whole audio to Scribe a second time, which cost money and 6 to 13 seconds for the same words. Admission now starts moment detection from the saved Transcript when nothing that shapes it changed: it is a completed Scribe Transcript of the current Source Audio, the generation asks for the Project's current source language, and its model is still one we would choose for that language. The speech-to-text Workflow Run is still written, already completed, because a generation's status, cancellation and Finishing all start from it. Any difference transcribes again, so changing the language is how a person asks for new words, and a change of Scribe model replaces old Transcripts the next time they are used.
