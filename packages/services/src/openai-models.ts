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
