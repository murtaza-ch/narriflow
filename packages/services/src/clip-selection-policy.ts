import { CLIP_EMPHASIS_WORD_MAX_LENGTH, CLIP_EMPHASIS_WORDS_LIMIT, normalizeTranscriptSliceForClip, type BrollCue, type ClipCategory, type ClipLengthFamily, type ClipLengthInterval, type ClipLengthPolicy, type ClipPlatformTarget, type TranscriptUtterance } from "@narriflow/validators";

export function buildCaptionOnlyTranscriptSlice(
  utterances: TranscriptUtterance[],
  startSec: number,
  endSec: number,
): TranscriptUtterance[] {
  return normalizeTranscriptSliceForClip(utterances, startSec, endSec);
}

/** Every short proposer window asks for this many candidates. The editor keeps every one that makes a complete
 * clip, so there is no clip count to size the pool from. */
export const CLIP_SELECTION_CANDIDATES_PER_WINDOW = 30;
/** The short search's pool line: the one place its text lives. It is the a63 line R4 measured
 * (`prompts/arms/proposer-a63.pool-line.md`, sha256 `4e9475ae…`); `clip-selection-plan.test.ts` pins its hash. */
const SHORT_POOL_LINE = `Search the whole window. Return ${CLIP_SELECTION_CANDIDATES_PER_WINDOW} candidates when there are that many worthwhile moments. For each discussion, look both for the full story and for exchanges inside it that would make separate posts. Give the story and each such exchange separate candidates when they deliver different points with different payoffs, even if the passages overlap. Judge by meaning across languages and code-switches. Treat rewordings of the same point with the same payoff as one moment. Choose the strongest distinct moments first. Offer an alternate setup for the same payoff only if it could rescue an otherwise difficult cut. Stop when worthwhile candidates run out.`;
/** The long pool line. Asked for "up to 12, and fewer when there are fewer", the proposer stopped at about three in half an
 * hour; asked for a full list, as the short line does, it offered more than twice as many. The editor chooses. */
const LONG_POOL_LINE = "Go through the whole window in order, from its first line to its last, and look for segments in every part of it. The later editor does the choosing, so offer a good segment even when you are unsure of it. Return 12 candidates when there are that many worthwhile segments. For each discussion, look both for the full subject and for the parts of it that open, develop and settle their own point within an allowed duration. Give the full subject and each such part separate candidates, even if they overlap. Do not offer the same segment twice with different edges. Do not propose a segment that the first or the last line of this transcript cuts off. Judge by meaning across languages and code-switches. Choose the strongest distinct segments first. Stop when worthwhile segments run out.";

export function roundSeconds(value: number) {
  return Math.round(value * 1000) / 1000;
}

/** The chosen clip lengths as both prompts write them: "at least 10 and under 30 seconds, or 90 to 180 seconds". */
export function clipLengthIntervalsText(intervals: readonly ClipLengthInterval[]): string {
  return intervals.map(({ startMs, endMs, endInclusive }) =>
    endInclusive ? `${startMs / 1000} to ${endMs / 1000} seconds` : `at least ${startMs / 1000} and under ${endMs / 1000} seconds`).join(", or ");
}

function formatSeconds(seconds: number): string {
  return roundSeconds(seconds).toFixed(3);
}

export function formatTimestamp(seconds: number): string {
  const totalMs = Math.max(0, Math.round(seconds * 1000));
  const h = Math.floor(totalMs / 3_600_000);
  const m = Math.floor((totalMs % 3_600_000) / 60_000);
  const s = Math.floor((totalMs % 60_000) / 1000);
  const ms = totalMs % 1000;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(ms).padStart(3, "0")}`;
}

export function formatTranscriptForLlm(
  utterances: TranscriptUtterance[],
  offset = 0,
): string {
  return utterances
    .map((u) => {
      const startSec = u.startSec + offset;
      const endSec = u.endSec + offset;
      return `[start_sec=${formatSeconds(startSec)} end_sec=${formatSeconds(endSec)} time=${formatTimestamp(startSec)}-${formatTimestamp(endSec)}] ${u.speakerLabel}: ${u.text}`;
    })
    .join("\n");
}

/** What one selection search looks for: clips of one family, within this length policy. */
export interface ClipSelectionTarget {
  family: ClipLengthFamily;
  lengthPolicy: ClipLengthPolicy;
}

const SHORT_PROPOSER_ROLE = `You are an expert content strategist and viral clip identifier. You analyze podcast and video transcripts to find the most engaging, clip-worthy moments that will perform well on social media platforms (TikTok, YouTube Shorts, Instagram Reels).

Your task is to identify the best moments that would make compelling short clips. Focus on:
- Strong opening hooks (first sentence grabs attention)
- Emotional peaks (surprise, humor, inspiration, controversy)
- Practical advice or insights people want to share
- Quotable statements or provocative opinions
- Story climaxes or revealing moments
- Question/answer exchanges with strong payoffs`;

/** The long family's texts are `.scratch/clip-selection-eval/v2/long-lengths/design-fable.md`, appendix A and B. Its pool line, guidance and closing rule changed after the first paid run. */
const LONG_PROPOSER_ROLE = `You are an expert video editor who cuts long recordings into standalone videos of several minutes. You analyze podcast and video transcripts to find the self-contained segments a viewer would choose to watch on their own, by title, without having seen the rest.

Your task is to identify the segments that would make complete long clips. A segment is one subject, from the line where the speakers open it to the line where they settle it. Look for:
- A question or problem worked through to its answer
- A story told from its first beat to its outcome
- A how-to or demonstration, from the goal to the result
- An argument or debate carried to its verdict
- A topic the speakers open, develop in several steps and close`;

const systemPrompt = (role: string, lengthRules: string, closingRules: string) => `${role}

For each clip, provide:
- A concise title for the clip
- Precise start and end timestamps (in seconds)
- A hook text: the compelling first sentence or headline for the clip
- A payoff text: the strongest reveal, punchline, decision, or emotional turn
- Why this moment is engaging (reasoning)
- A category classifying the type of moment
- Platform fit: which requested platforms this clip suits
- Hook strength score (1-100): how compelling the opening is
- Emotional intensity score (1-100): how emotionally resonant the content is
- Story completeness score (1-100): whether the clip has a full setup/escalation/payoff arc
- B-roll cue moments: 2-4 moments within the clip where a brief stock-footage cutaway would strengthen it, each with a timestamp, a visual search query, and a one-line reason (return an empty list only when the clip is a pure talking-head with no good insertion point)
- Emphasis words: up to 8 words a short-form editor would blow up on screen in this clip's captions

Respond with a JSON object containing a "clips" array. Each clip object must have these exact fields:
- title: string
- start_time: number (seconds)
- end_time: number (seconds)
- hook_text: string
- payoff_text: string
- reasoning: string
- category: one of "hook", "insight", "story", "humor", "controversy", "emotional", "tutorial", "quote", "debate", "surprise"
- platform_fit: array containing one or more of "tiktok", "youtube_shorts", "instagram_reels"
- hook_strength: integer 1-100
- emotional_intensity: integer 1-100
- story_completeness_score: integer 1-100
- broll_cues: array of { at_sec, query, reason } — 2-4 B-roll cue moments, or [] for a pure talking-head clip
- emphasis_words: array of up to 8 strings, each one word or a 2-word unit, or [] when nothing stands out

B-roll cue guidance:
- at_sec is seconds from the START of this clip (0 = the clip's own start), NOT the video's absolute timeline — unlike start_time/end_time, which are absolute.
- query must be a short (2-5 word), visually concrete stock-footage search term describing something a camera could literally film — e.g. "city skyline at night", "hands typing on laptop", "stock market chart screen". Never restate the clip's title, hook, or wording verbatim, and never use abstract, idiomatic, or hyperbolic phrasing (for example, a clip about "mistakes killing your ad budget" must NOT produce a query like "killing" or "mistakes" — describe the visual scene instead, such as "marketing dashboard declining" or "frustrated person at desk"). A literal reading of the query is what gets searched, so avoid any wording that could match violent, graphic, or otherwise unsafe footage when taken literally.
- reason is a one-line explanation of why a cutaway helps at that moment.

Emphasis word guidance:
- Pick the words a short-form editor would blow up on screen: key nouns or verbs, numbers with their unit (e.g. "50 percent"), and negations.
- Copy each one exactly as it is written in this clip's own transcript text, in the transcript's language and script. Never translate, transliterate, or paraphrase it.
- Each entry is a single word, or two adjacent words that belong together. Skip filler, pronouns, and function words.

Important constraints:
${lengthRules}
- Use the transcript's start_sec and end_sec values as absolute seconds.
- Clips should have natural start and end points (complete thoughts).
- Avoid starting mid-sentence.
${closingRules}`;

const SHORT_CLOSING_RULES = "- Prioritize quality over quantity, but return the requested number of candidates when the transcript contains enough distinct moments.";
const EXPLICIT_LENGTH_RULES = "- The duration of each returned clip must be one of the request's allowed clip durations.";
const AUTO_SYSTEM_PROMPT = systemPrompt(SHORT_PROPOSER_ROLE, `- Each returned clip must stay within the request's required duration window.
- Prefer complete clips within the request's preferred duration window unless a longer story arc within the required window is clearly stronger.`, SHORT_CLOSING_RULES);
const EXPLICIT_SYSTEM_PROMPT = systemPrompt(SHORT_PROPOSER_ROLE, EXPLICIT_LENGTH_RULES, SHORT_CLOSING_RULES);
const LONG_SYSTEM_PROMPT = systemPrompt(LONG_PROPOSER_ROLE, EXPLICIT_LENGTH_RULES, `- A segment starts where its subject starts and ends where it is settled. Never set an edge by the clock.
- Prioritize quality over quantity, but return the requested number of candidates when the transcript contains enough distinct segments.`);
/** The proposer's system prompt. The long family has its own; a short one's length rules depend on the length policy. */
export function proposerSystemPrompt({ family, lengthPolicy }: ClipSelectionTarget): string {
  if (family === "long") return LONG_SYSTEM_PROMPT;
  return lengthPolicy.kind === "auto" ? AUTO_SYSTEM_PROMPT : EXPLICIT_SYSTEM_PROMPT;
}

// Byte-identical across every call regardless of video/content-pack, and
// ordered so the variable guidance lines (hookGuidance, then the optional
// audience-data line) sit at the very end of it. OpenAI's prompt caching only
// credits the longest unbroken prefix match against a prior request, so
// keeping this block first (right after the system prompt, which is already
// fully static) — and keeping all per-request specifics (title, duration,
// transcript, ...) after it — lets caching cover this block on every call
// instead of none of it.
const SHARED_GUIDANCE = `- For each clip, platform_fit must include every target platform this moment fits naturally.
- No target language is supplied. Keep title, hook_text, payoff_text, and reasoning in the transcript's source language.
- Preserve the source script, proper and product names, numbers, quotations, and intentional code-switching exactly where meaning requires it.
- When the source language is unknown, infer it from the transcript and use it consistently across every user-facing field.`;
const SHORT_GUIDANCE = `Identify candidate clip-worthy moments in the transcript below. A later editor checks whether each candidate can become a complete, distinct clip worth posting.

Selection guidance:
- Return distinct moments from different story beats or phases of the video.
- Prefer a complete mini-story: setup, escalation, payoff, and clean ending.
- Avoid near-duplicates and avoid clips that only make sense after watching earlier clips.
${SHARED_GUIDANCE}`;
const LONG_GUIDANCE = `Identify candidate long clips in the transcript below: self-contained segments of several minutes. A later editor checks whether each candidate can become a complete, distinct clip worth publishing.

Selection guidance:
- Each segment covers one subject, from the line that opens it to the line that settles it. Name that subject in the title.
- Start on the question, claim, problem or first story beat that opens the subject. End after its conclusion and before the next subject begins.
- Leave out a segment that needs an earlier part of the video to make sense, and a segment broken by a sponsor read, housekeeping or an unrelated tangent of about a minute or more.
- Do not join two subjects to reach a length, and do not divide the transcript into equal parts.
${SHARED_GUIDANCE}`;

const HOOK_GUIDANCE_AUTO =
  "- The first 3 seconds must work as a hook without extra context.";
const HOOK_GUIDANCE_MANUAL =
  "- A strong opening hook is preferred but NOT required. Favor clips with high story_completeness_score (full setup/escalation/payoff arc) over clips with the strongest hook.";

/** The three blocks of the proposer's request that a family words for itself. */
const PROPOSER_BLOCKS: Record<ClipLengthFamily, { guidance: string; hook: { auto: string; manual: string }; pool: string }> = {
  short: { guidance: SHORT_GUIDANCE, hook: { auto: HOOK_GUIDANCE_AUTO, manual: HOOK_GUIDANCE_MANUAL }, pool: SHORT_POOL_LINE },
  long: { guidance: LONG_GUIDANCE, pool: LONG_POOL_LINE, hook: {
    auto: "- The first 20 seconds must tell a new viewer what the segment is about and give a reason to keep watching.",
    manual: "- A strong opening is preferred but NOT required. Favor segments with a complete arc over segments with the strongest opening." } },
};

function durationLines(policy: ClipLengthPolicy): string {
  if (policy.kind === "auto") return `Target clip duration: ~${policy.targetSec} seconds
Required duration window: ${policy.minSec}-${policy.maxSec} seconds
Preferred duration window: ${policy.preferredMinSec}-${policy.preferredMaxSec} seconds`;
  return `Allowed clip durations: ${clipLengthIntervalsText(policy.intervals)}.
Propose only moments whose natural length fits one of these. Do not stretch a short moment or cut a story short to fit.`;
}

/** `audienceDataLine` is the Workspace's one Performance Guidance line, or
 * null; with null the prompt is exactly what it was before guidance existed. */
export function buildUserPrompt(
  title: string,
  formattedTranscript: string,
  { family, lengthPolicy }: ClipSelectionTarget,
  platformTargets: ClipPlatformTarget[],
  toneConstraints: string[],
  speakerCount: number,
  durationMinutes: number,
  options: {
    autoHook: boolean;
    specificMoments: string;
    processingStartSec: number | null;
    processingEndSec: number | null;
    sourceLanguageCode: string | null;
    audienceDataLine?: string | null;
  },
): string {
  const toneNote =
    toneConstraints.length > 0
      ? `\nTone preferences: ${toneConstraints.join(", ")}`
      : "";

  const windowNote =
    options.processingStartSec !== null || options.processingEndSec !== null
      ? `\nProcessing window: ${options.processingStartSec ?? 0}s to ${options.processingEndSec ?? "end"}s. Only return clips inside this window.`
      : "";

  const { guidance, hook, pool } = PROPOSER_BLOCKS[family];
  const hookGuidance = options.autoHook ? hook.auto : hook.manual;

  const userPriorities = options.specificMoments.trim()
    ? `\n\nUSER-SPECIFIED PRIORITIES (boost moments matching this guidance):\n${options.specificMoments.trim()}`
    : "";

  const sourceLanguage = options.sourceLanguageCode
    ? `provider language code ${options.sourceLanguageCode}`
    : "unknown; infer the source language from the transcript";

  const audienceData = options.audienceDataLine ? `\n${options.audienceDataLine}` : "";

  return `${guidance}
${hookGuidance}${audienceData}

${pool}

Content title: "${title}"
Source language: ${sourceLanguage}
Duration: ~${durationMinutes} minutes
Speakers: ${speakerCount}
${durationLines(lengthPolicy)}
Platform targets: ${platformTargets.join(", ")}${toneNote}${windowNote}${userPriorities}

TRANSCRIPT:
${formattedTranscript}

Respond with a JSON object: { "clips": [...] }`;
}

export const CLIP_SELECTION_WINDOW_SECONDS = 30 * 60;
/** How far a short search reads past its slice. A long one reads its longest clip. */
export const CLIP_SELECTION_OVERLAP_SECONDS = 120;

export interface RawDetectedClip {
  startSec: number;
  endSec: number;
  title: string;
  hookText: string;
  payoffText: string;
  reasoning: string;
  category: string;
  platformFit: ClipPlatformTarget[];
  hookStrength: number;
  emotionalIntensity: number;
  storyCompleteness: number;
  brollCues?: BrollCue[];
  /** Clip Emphasis Words as the model wrote them; checked against the final slice when stored. */
  emphasisWords?: string[];
}

export interface FinalDetectedClip {
  startSec: number;
  endSec: number;
  title: string | null;
  hookText: string;
  payoffText: string | null;
  reasoning: string;
  category: ClipCategory;
  platformFit: ClipPlatformTarget[];
  hookStrengthScore: number;
  emotionalIntensityScore: number;
  storyCompletenessScore: number;
  pacingScore: number;
  durationOptimalityScore: number;
  viralityScore: number;
  tiktokScore: number;
  youtubeScore: number;
  instagramScore: number;
  transcriptSlice: TranscriptUtterance[];
  brollCues?: BrollCue[];
  emphasisWords?: string[];
}

export function normalizeLlmClip(clip: {
  title: string;
  start_time: number;
  end_time: number;
  hook_text: string;
  payoff_text: string;
  reasoning: string;
  category: ClipCategory;
  platform_fit: ClipPlatformTarget[];
  hook_strength: number;
  emotional_intensity: number;
  story_completeness_score: number;
  broll_cues: Array<{ at_sec: number; query: string; reason: string }>;
  emphasis_words: string[];
}): RawDetectedClip | null {
  if (!Number.isFinite(clip.start_time) || !Number.isFinite(clip.end_time)) {
    return null;
  }

  if (clip.end_time <= clip.start_time) {
    return null;
  }

  return {
    startSec: clip.start_time,
    endSec: clip.end_time,
    title: clip.title,
    hookText: clip.hook_text,
    payoffText: clip.payoff_text,
    reasoning: clip.reasoning,
    category: clip.category,
    platformFit: clip.platform_fit,
    hookStrength: clip.hook_strength,
    emotionalIntensity: clip.emotional_intensity,
    storyCompleteness: clip.story_completeness_score,
    brollCues: (clip.broll_cues ?? []).map((c) => ({
      atSec: c.at_sec,
      query: c.query,
      reason: c.reason,
    })),
    emphasisWords: clip.emphasis_words,
  };
}

export const CLIP_DETECTION_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["clips"],
  properties: {
    clips: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "title",
          "start_time",
          "end_time",
          "hook_text",
          "payoff_text",
          "reasoning",
          "category",
          "platform_fit",
          "hook_strength",
          "emotional_intensity",
          "story_completeness_score",
          "broll_cues",
          "emphasis_words",
        ],
        properties: {
          title: { type: "string", minLength: 1 },
          start_time: { type: "number", minimum: 0 },
          end_time: { type: "number", minimum: 0 },
          hook_text: { type: "string", minLength: 1 },
          payoff_text: { type: "string", minLength: 1 },
          reasoning: { type: "string", minLength: 1 },
          category: {
            type: "string",
            enum: [
              "hook",
              "insight",
              "story",
              "humor",
              "controversy",
              "emotional",
              "tutorial",
              "quote",
              "debate",
              "surprise",
            ],
          },
          platform_fit: {
            type: "array",
            minItems: 1,
            items: {
              type: "string",
              enum: ["tiktok", "youtube_shorts", "instagram_reels"],
            },
          },
          hook_strength: { type: "integer", minimum: 1, maximum: 100 },
          emotional_intensity: { type: "integer", minimum: 1, maximum: 100 },
          story_completeness_score: {
            type: "integer",
            minimum: 1,
            maximum: 100,
          },
          broll_cues: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["at_sec", "query", "reason"],
              properties: {
                at_sec: { type: "number", minimum: 0 },
                query: { type: "string", minLength: 1 },
                reason: { type: "string", minLength: 1 },
              },
            },
          },
          emphasis_words: {
            type: "array",
            maxItems: CLIP_EMPHASIS_WORDS_LIMIT,
            items: { type: "string", minLength: 1, maxLength: CLIP_EMPHASIS_WORD_MAX_LENGTH },
          },
        },
      },
    },
  },
} as const;
