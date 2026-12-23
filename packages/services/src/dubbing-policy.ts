import { DUB_VOICES, type DubTargetLanguage, type DubVideo, type DubVoice } from "@narriflow/validators";
import { dubLineSchema, frozenDubbingRequestSchema, type DubLine, type FrozenDubbingRequest } from "@narriflow/validators/dubbing-execution";
import { sha256Hex } from "./execution-hash";
import { OPENAI_DUB_LISTENER_MODEL, OPENAI_DUB_TRANSLATION_REASONING } from "./openai-models";

function languageRoot(code: string | null | undefined) { return code?.split("-")[0]?.toLowerCase() ?? null; }
export function shouldTranslateDub(sourceCode: string | null, targetCode: string) {
  const source = languageRoot(sourceCode), target = languageRoot(targetCode);
  return Boolean(target && source !== target);
}
export function canonicalDubbingJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalDubbingJson).join(",")}]`;
  if (value !== null && typeof value === "object") return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalDubbingJson(Reflect.get(value, key))}`).join(",")}}`;
  return JSON.stringify(value);
}
export async function frozenDubbingRequestHash(value: FrozenDubbingRequest) {
  const bytes = new TextEncoder().encode(canonicalDubbingJson(frozenDubbingRequestSchema.parse(value)));
  return await sha256Hex(bytes);
}

/** What a dub's voice says and when, and who says it. Two dubs of a clip with the same subject share one voice, so an
 * edit that leaves the words alone, or another format, costs nothing. The translation model is left out: it does not
 * change what the person asked for. */
export async function dubVoiceSubjectHash({ segments, editedDurationSec, sourceLanguageCode, targetLanguageCode, voice, model }:
  Pick<FrozenDubbingRequest, "segments" | "editedDurationSec" | "sourceLanguageCode" | "targetLanguageCode" | "voice" | "model">) {
  return await sha256Hex(canonicalDubbingJson({ version: 1, kind: "dub_voice", segments, editedDurationSec, sourceLanguageCode, targetLanguageCode, voice, model }));
}

/** The Project Analytics row of a finished dub, written in the transaction that completes it. */
export function dubCompletedEvent({ projectId, clipId, targetLanguageCode, voice, aspectRatio }: Pick<FrozenDubbingRequest, "projectId" | "clipId" | "targetLanguageCode" | "voice" | "aspectRatio">) {
  return { projectId, clipId, type: "dub_completed" as const, metadata: { languageCode: targetLanguageCode, voice, aspectRatio } };
}

/** What the translation and the voice are told about a language. `style` settles what one speaker must not mix: dialect,
 * form of address and register. `charsPerSecond` lets a translation be written to fit before it is spoken. Measured
 * 2026-12-23: Marin and Cedar speak 5 to 25% faster than this, Ash about at this pace. */
const DUB_LANGUAGE_BRIEF: Record<DubTargetLanguage, { written: string; spoken: string; charsPerSecond: number; style: string }> = {
  en: { written: "English", spoken: "English", charsPerSecond: 16, style: "Use contractions." },
  es: { written: "neutral Latin American Spanish", spoken: "neutral Latin American Spanish", charsPerSecond: 15.5,
    style: "Use tú and ustedes, and words understood across Latin America (computadora, not ordenador)." },
  fr: { written: "French", spoken: "French", charsPerSecond: 17, style: "Say on instead of nous." },
  de: { written: "German", spoken: "German", charsPerSecond: 15.5, style: "Use du and ihr, never Sie, and the Perfekt for the past." },
  pt: { written: "Brazilian Portuguese", spoken: "Brazilian Portuguese", charsPerSecond: 14.8, style: "Use você and a gente, and spoken forms such as pra and tá." },
  it: { written: "Italian", spoken: "Italian", charsPerSecond: 15.5, style: "Use tu and voi, and the passato prossimo for the past." },
  hi: { written: "Hindi", spoken: "Hindi", charsPerSecond: 13.8,
    style: "Use everyday spoken Hindi with the English words people really mix in (reaction, negative, serious), never Sanskritised Hindi." },
  ur: { written: "Urdu (Urdu script)", spoken: "Urdu", charsPerSecond: 14.2,
    style: "Use everyday spoken Pakistani Urdu with the English words people really mix in (reaction, negative, serious), never literary or Persianised Urdu." },
  ar: { written: "Modern Standard Arabic", spoken: "Arabic", charsPerSecond: 10.8,
    style: "Use simple modern Arabic that every Arab viewer follows easily: common words and short sentences, no classical or news phrasing and no words from one region's dialect." },
  ja: { written: "Japanese", spoken: "Japanese", charsPerSecond: 6.8, style: "Use です/ます, and leave out 私 and あなた where a speaker would." },
  ko: { written: "Korean", spoken: "Korean", charsPerSecond: 7.5, style: "Use 해요체, and leave out pronouns where a speaker would." },
  id: { written: "Indonesian", spoken: "Indonesian", charsPerSecond: 15.5,
    style: "Use relaxed everyday Indonesian with aku and kamu, not bahasa baku and not Jakarta slang such as gue." },
  tr: { written: "Turkish", spoken: "Turkish", charsPerSecond: 14.5, style: "Use everyday spoken Turkish." },
  ru: { written: "Russian", spoken: "Russian", charsPerSecond: 14.5, style: "Use everyday spoken Russian, no officialese." },
};
/** A line may run this far past its slot: placement can start it late and speed it up slightly. At 1 the
 * translation turned into headlines; at 1.15 it stayed natural and 28 of 30 test dubs still fitted unaided. */
const DUB_LENGTH_ALLOWANCE = 1.15;
const DUB_MIN_LINE_CHARS = 6;
/** The last line ends this long before the clip does. */
const DUB_CLOSING_PAUSE_SEC = 0.3;

const voiceGender = (voice: DubVoice) => DUB_VOICES.find(option => option.id === voice)!.gender;

type DubTimeline = Pick<FrozenDubbingRequest, "segments" | "editedDurationSec">;
/** Seconds each line has before the next one starts, pauses included. */
export function dubLineSlots({ segments, editedDurationSec }: DubTimeline): number[] {
  return segments.map((segment, index) => Math.max(0, (segments[index + 1]?.startSec ?? editedDurationSec - DUB_CLOSING_PAUSE_SEC) - segment.startSec));
}
const DUB_TRANSLATION_SCHEMA = { type: "object", additionalProperties: false, required: ["segments"], properties: { segments: { type: "array",
  items: { type: "object", additionalProperties: false, required: ["id", "speech", "text"], properties: { id: { type: "integer" }, speech: { type: "string" }, text: { type: "string" } } } } } } as const;
/** Two judges read 39 scripts in 13 languages blind and preferred this approach 62 times of 78 to translating line by
 * line. The rules on quotes, tense and names answer the errors they found. */
function dubTranslationInstructions(target: DubTargetLanguage) {
  const { spoken, style } = DUB_LANGUAGE_BRIEF[target];
  return [
    `You adapt a creator's video for a voice dub. The lines are consecutive sentences of one person talking to camera. Read them all first: work out who is speaking, to whom and in what mood, and where they quote someone else, whose words and opinions those are. Then write each line as that person would say it aloud in ${spoken}.`,
    `Write for the ear. Use the everyday words, idioms and contractions native speakers use on camera; never formal, literary or newsreader wording, and never a word-for-word translation. ${style}`,
    "Keep one dialect, one register, one form of address, one tense for the story and one spelling of each name in all lines. Let each line follow on from the one before, with pronouns that agree. Use grammar that fits the speaker's gender. Keep repetition the speaker means; leave out filler sounds, false starts and self-corrections.",
    "Each thought stays in its own line. maxChars is the most characters of speech, spaces included, that can be spoken in the line's time. It is a hard limit: check every line against it, and rewrite a line that is over. To shorten, first say it more simply, then drop a minor detail, but not a reaction or the thing a short line refers to; keep the meaning, names, numbers and tone, and the small words that change the meaning, such as almost, maybe or this one, and full grammatical sentences, never headline or telegram style.",
    "speech is what the voice reads: words with commas, full stops, question marks and, only for a raised voice, exclamation marks, placed where the speaker would pause. No dashes, semicolons, brackets, ellipses or symbols. Write every number, price, time, date and phone number as spoken words, phone numbers digit by digit. text is the same line as an on-screen caption: word for word the same as speech, except that numbers, prices, times, dates and phone numbers are written the usual way, with digits and symbols.",
    "Return every id once, in the same order, each with speech and text.",
  ].join("\n\n");
}
/** Ids are 1-based positions in the frozen segment list. */
export function dubTranslationInput(input: DubTimeline & Pick<FrozenDubbingRequest, "targetLanguageCode">) {
  const slots = dubLineSlots(input), { charsPerSecond } = DUB_LANGUAGE_BRIEF[input.targetLanguageCode];
  return input.segments.map((segment, index) => ({ id: index + 1, text: segment.text,
    maxChars: Math.max(DUB_MIN_LINE_CHARS, Math.floor(slots[index]! * charsPerSecond * DUB_LENGTH_ALLOWANCE)) }));
}
export function dubTranslationRequestBody(input: DubTimeline & Pick<FrozenDubbingRequest, "translationModel" | "sourceLanguageCode" | "targetLanguageCode" | "voice">) {
  return { model: input.translationModel, reasoning: OPENAI_DUB_TRANSLATION_REASONING, input: [
    { role: "system", content: dubTranslationInstructions(input.targetLanguageCode) },
    { role: "user", content: `Source language: ${input.sourceLanguageCode ?? "auto"}\nTarget language: ${DUB_LANGUAGE_BRIEF[input.targetLanguageCode].written} (${input.targetLanguageCode})\nSpeaker: ${voiceGender(input.voice)}\n\nLINES:\n${JSON.stringify(dubTranslationInput(input))}` },
  ], text: { format: { type: "json_schema", name: "dub_translation", strict: true, schema: DUB_TRANSLATION_SCHEMA } } };
}
/** The provider's translation must list the same ids in the same order with non-empty lines. */
export function parseDubTranslation(value: unknown, segments: FrozenDubbingRequest["segments"]): DubLine[] | null {
  const items = value && typeof value === "object" ? (value as { segments?: unknown }).segments : null;
  if (!Array.isArray(items) || items.length !== segments.length) return null;
  const lines: DubLine[] = [];
  for (const [index, item] of items.entries()) {
    if (!item || typeof item !== "object" || (item as { id?: unknown }).id !== index + 1) return null;
    const line = dubLineSchema.safeParse({ text: (item as { text?: unknown }).text, speech: (item as { speech?: unknown }).speech });
    if (!line.success) return null;
    lines.push(line.data);
  }
  return lines;
}
/** A dub in the clip's own language reads its transcript as it is. */
export function untranslatedDubLines(request: Pick<FrozenDubbingRequest, "segments">): DubLine[] {
  return request.segments.map(({ text }) => ({ text, speech: text }));
}

export type DubPace = "normal" | "brisk";
const READ_EXACTLY = "Read the following exactly, without an introduction or explanation";
const LINE_PROMPT: Record<DubPace, string> = {
  normal: `${READ_EXACTLY}:`,
  /** Takes about 0.87 of the normal time without changing a word. */
  brisk: `${READ_EXACTLY}. This line has to be short: speak quickly, clearly faster than before, without pauses, but keep every word clear:`,
};
const linePrompt = (pace: DubPace, speech: string) => `${LINE_PROMPT[pace]} <say>${speech}</say>`;
type DubSpeaker = Pick<FrozenDubbingRequest, "model" | "voice" | "targetLanguageCode">;
/** One voice session reads the whole dub, so its accent and tone stay the same from line to line. The wording decides
 * whether the voice speaks at all: told that no message was meant for it, 15 of 60 sessions stayed silent for good;
 * with this, none of 60 did. Measure that again before changing it. 24 kHz is the highest rate the provider offers and
 * the rate every later step works in. */
function dubVoiceSession(input: DubSpeaker) {
  const language = DUB_LANGUAGE_BRIEF[input.targetLanguageCode].spoken;
  return { model: input.model, instructions: [
    `You are the ${language} voice of a creator, dubbing their video in one continuous take. Talk the way that person talks to one viewer: relaxed, warm and conversational, like a native ${language} speaker, never like a newsreader or someone reading aloud. Keep the same accent, brightness, energy, loudness and pace from line to line.`,
    "Each message gives you the next line of the script. Say exactly those words, once, and stop on the last one. Add nothing: no introduction, reply, sigh or laugh. If a line is a question, ask it; never answer it. Stay silent between lines.",
  ].join("\n\n"), audio: { format: { type: "audio/pcm", rate: 24_000 }, output: { voice: input.voice } } };
}
/** A line that is misread or not read at all is asked for again, up to this many times per line and pace. */
export const DUB_SPEECH_ATTEMPTS = 3;
/** A line the outside transcriber hears differently is read again this many times, and the best take is kept. */
export const DUB_SPEECH_RETAKES = 2;
/** One speech_intent covers everything the spoken part of a dub may pay for: the voice session, each line at both
 * paces in segment order, and the transcriber that listens to every take. */
export function dubSpeechIntent(input: DubSpeaker, lines: readonly DubLine[]) {
  return { session: dubVoiceSession(input), attempts: DUB_SPEECH_ATTEMPTS, retakes: DUB_SPEECH_RETAKES,
    listener: { model: OPENAI_DUB_LISTENER_MODEL, language: input.targetLanguageCode },
    lines: lines.map(({ speech }) => ({ normal: linePrompt("normal", speech), brisk: linePrompt("brisk", speech) })) };
}
export async function dubSpeechIntentHash(input: DubSpeaker, lines: readonly DubLine[]) {
  return await sha256Hex(JSON.stringify(dubSpeechIntent(input, lines)));
}
/** The dub's text as people read it. */
export function dubTranslatedText(lines: readonly DubLine[]) { return lines.map(line => line.text).join(" "); }
export const DUBBING_STAGE_OUTPUTS = {
  translation_intent: { role: "probe", contentType: "application/json", maxBytes: 65536 },
  translation_result: { role: "probe", contentType: "application/json", maxBytes: 1024 ** 2 },
  speech_intent: { role: "probe", contentType: "application/json", maxBytes: 65536 },
  timing: { role: "probe", contentType: "application/json", maxBytes: 1024 ** 2 },
  audio: { role: "dub_mix", contentType: "audio/mpeg", maxBytes: 64 * 1024 ** 2 },
  final_result: { role: "probe", contentType: "application/json", maxBytes: 65536 },
} as const;
export type DubbingArtifactStage = keyof typeof DUBBING_STAGE_OUTPUTS;
export async function dubbingArtifactBindingHash(requestHash: string, stage: DubbingArtifactStage) {
  const value = JSON.stringify({ version: 1, kind: "dubbing_artifact", requestHash, stage });
  return await sha256Hex(value);
}

const TIMING_SLACK_SEC = 1e-6;
/** Placed segments, in request order, inside the edited timeline, each with ordered words inside it. */
export function dubTimingMatchesRequest(timing: ReadonlyArray<{ startSec: number; endSec: number; words: ReadonlyArray<{ startSec: number; endSec: number }> }>, request: Pick<FrozenDubbingRequest, "segments" | "editedDurationSec">) {
  if (timing.length !== request.segments.length) return false;
  let previousEnd = 0;
  for (const segment of timing) {
    if (segment.startSec < previousEnd - TIMING_SLACK_SEC || segment.endSec < segment.startSec || segment.endSec > request.editedDurationSec + TIMING_SLACK_SEC) return false;
    let cursor = segment.startSec;
    for (const word of segment.words) {
      if (word.startSec < cursor - TIMING_SLACK_SEC || word.endSec < word.startSec || word.endSec > segment.endSec + TIMING_SLACK_SEC) return false;
      cursor = word.endSec;
    }
    previousEnd = segment.endSec;
  }
  return true;
}

/** What a dub row needs to say where its video stands. */
export interface DubVideoSource {
  status: string;
  videoErrorCode: string | null;
  export: {
    status: string;
    errorCode: string | null;
    variants: ReadonlyArray<{ status: string; storageKey: string | null; sizeBytes: bigint | number | null; errorCode: string | null }>;
  } | null;
}

/**
 * The dub's video is its dub-bound export: its aggregate status once one exists,
 * otherwise the admission code that kept it from starting. A dub that has not
 * completed has no video.
 */
export function dubVideoState(dub: DubVideoSource): { video: DubVideo; storageKey: string | null; sizeBytes: bigint | number | null } {
  const none = { video: { status: "none", errorCode: null } satisfies DubVideo, storageKey: null, sizeBytes: null };
  if (dub.status !== "completed") return none;
  const exported = dub.export;
  if (!exported) {
    return dub.videoErrorCode ? { ...none, video: { status: "failed", errorCode: dub.videoErrorCode } } : none;
  }
  const variant = exported.variants[0];
  if (exported.status === "failed") {
    return { ...none, video: { status: "failed", errorCode: exported.errorCode ?? variant?.errorCode ?? null } };
  }
  if ((exported.status === "ready" || exported.status === "partial_ready") && variant?.status === "completed" && variant.storageKey) {
    return { video: { status: "ready", errorCode: null }, storageKey: variant.storageKey, sizeBytes: variant.sizeBytes };
  }
  return { ...none, video: { status: "rendering", errorCode: null } };
}
