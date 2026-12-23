/**
 * The OpenAI text model every generation job uses unless an environment
 * override names another: clip selection, titles, social copy, the content
 * suite and dubbing translation. Owner decision 2026-11-13: gpt-6-luna
 * ($0.10 / $0.50 per 1M tokens) replaces gpt-5.4-mini ($0.75 / $4.50).
 *
 * gpt-6-luna defaults to medium reasoning, gpt-5.4-mini defaulted to none
 * (measured 2026-11-13), so jobs that relied on that default send
 * `OPENAI_TEXT_REASONING` explicitly to keep their output budgets.
 * Other models worth testing per job: docs/ai-model-options.md.
 */
export const OPENAI_TEXT_MODEL = "gpt-6-luna";
export const OPENAI_TEXT_REASONING = { effort: "none" } as const;

/**
 * The clip selection editor pass, which reviews the proposer's candidates in one
 * call. It has no environment override.
 */
export const OPENAI_CLIP_EDITOR = { model: "gpt-6.1-terra", reasoningEffort: "low" } as const;

/**
 * AI speech cleanup: one call per clip tags every removable word span by kind
 * (`packages/validators/src/speech-cleanup-ai.ts`). Chosen 2026-12-22 on 62
 * clips in 10 languages: 96.9% precision against gpt-6-luna's 87.5%, about
 * $0.003 per clip-minute (`.scratch/cleanup-vs-opus/ai-eval-v2.md`). No
 * environment override; a model change bumps `SPEECH_CLEANUP_CONTRACT_VERSION`.
 *
 * Priority tier: on 2026-12-23 the default tier took 4-51 s for the same
 * 2k-token clip, past the 20 s call budget, and priority took 1.0-3.2 s.
 * It roughly doubles a cost that stays far below the 1 credit charged.
 */
export const SPEECH_CLEANUP_MODEL = { model: "gpt-6.1-terra", reasoningEffort: "low", serviceTier: "priority" } as const;

/**
 * Dubbing: the voice, the translation written for it, and the transcriber that
 * checks it. Owner decision 2026-12-23: gpt-live-1.2 replaces gpt-4o-mini-tts,
 * which OpenAI shuts down on 2027-01-06. Blind listening in 13 languages: it
 * won 22 of 26 pairs against gpt-audio-1.5. About $0.08 per spoken minute.
 * Tests and results: `docs/ai-model-options.md`. The voice has no environment
 * override: its prompts, timings and voices were measured on it.
 *
 * It is a conversation model, so now and then it adds a sound, cuts a line or
 * talks on. Its own transcript does not show that; the listener does.
 *
 * The translation must keep to a length limit per line. Over 312 lines in 13
 * languages low reasoning ran up to 65% past it, medium up to 26% and only on
 * very short lines, for about 7 s and $0.0004 more per dub.
 */
export const OPENAI_DUB_VOICE_MODEL = "gpt-live-1.2";
export const OPENAI_DUB_LISTENER_MODEL = "gpt-transcribe";
export const OPENAI_DUB_TRANSLATION_REASONING = { effort: "medium" } as const;

export type ContentSuiteModel = { model: string; reasoning: { effort: "none" | "low" | "medium" } };

/**
 * The content suite: an editor reads the whole transcript, one writer per
 * format works from the passages it was handed, and quotes are picked from the
 * whole transcript. Chosen 2026-12-24 by blind readers on 9 recordings; results
 * and cost per set are in `docs/ai-model-options.md`. No environment override.
 */
export const CONTENT_SUITE_MODELS = {
  editor: { model: "gpt-6-luna", reasoning: { effort: "low" } },
  blog_post: { model: "gpt-6.1-terra", reasoning: { effort: "low" } },
  x_thread: { model: "gpt-6.1-terra", reasoning: { effort: "low" } },
  linkedin_post: { model: "gpt-6.1-terra", reasoning: { effort: "low" } },
  newsletter: { model: "gpt-6.1-terra", reasoning: { effort: "low" } },
  show_notes: { model: "gpt-6-luna", reasoning: { effort: "low" } },
  quote_cards: { model: "gpt-6-luna", reasoning: { effort: "medium" } },
} as const satisfies Record<string, ContentSuiteModel>;
