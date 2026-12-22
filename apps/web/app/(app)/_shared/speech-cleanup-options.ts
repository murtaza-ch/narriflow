import {
  type AiSpeechCleanupFillers,
  CLIP_LENGTH_INTERVALS,
  type ContentPack,
  defaultAiSpeechCleanup,
  defaultRuleSpeechCleanup,
  EXPLICIT_CLIP_LENGTH_RANGES,
  MAX_CLIPS_LIMIT,
  type RuleFillerCategory,
  type RuleSpeechCleanupPauses,
  SPEECH_CLEANUP_PAUSE_LEVEL_CONFIG,
  type SpeechCleanupPauses,
  type SpeechCleanupSettings,
  speechCleanupAsksModel,
  speechCleanupDebitSeconds,
} from "@narriflow/validators";

/** Speech cleanup's words and rules, shared by every settings form and the Studio panel (plan D1, D2). */

export type SpeechCleanupMode = SpeechCleanupSettings["mode"];

export const SPEECH_CLEANUP_MODES: readonly { value: SpeechCleanupMode; label: string; title: string }[] = [
  { value: "off", label: "Off", title: "Keep the audio as recorded" },
  { value: "ai", label: "AI cleanup", title: "AI finds fillers, false starts and bad takes. 1 credit per clip minute" },
  { value: "rule", label: "Rule-based", title: "Free: pauses and the filler words a list knows" },
];

export const PAUSE_LEVELS: readonly { value: SpeechCleanupPauses; label: string; title: string }[] = [
  { value: "off", label: "Off", title: "Keep every pause" },
  { value: "light", label: "Light", title: "Pauses over 1 s, with room to breathe" },
  { value: "balanced", label: "Balanced", title: "Pauses over 0.5 s" },
  { value: "aggressive", label: "Tight", title: "Pauses over 0.35 s, almost no breath left" },
];

export const FILLER_LEVELS: readonly { value: AiSpeechCleanupFillers; label: string }[] = [
  { value: "off", label: "Off" },
  { value: "light", label: "Light" },
  { value: "balanced", label: "Balanced" },
];

export const FILLER_HINT: Readonly<Record<AiSpeechCleanupFillers, string>> = {
  off: "Words stay as spoken.",
  light: "Ums, uhs and repeated words.",
  balanced: "Also false starts and filler phrases like “you know”.",
};

export const BAD_TAKES_HINT = "A line said again: the earlier take goes, the last one stays.";

/** Rule-based word categories in the order the checklist shows them, with an example of each. */
export const RULE_FILLER_OPTIONS: readonly { value: RuleFillerCategory; label: string; hint: string }[] = [
  { value: "hesitation", label: "Hesitation", hint: "um, uh, er" },
  { value: "stutter", label: "Stutter", hint: "“I, I think”" },
  { value: "stutter_content", label: "Repeated word", hint: "“very, very”" },
  { value: "you_know", label: "You know", hint: "English only" },
  { value: "i_mean", label: "I mean", hint: "English only" },
  { value: "kind_of_sort_of", label: "Kind of / sort of", hint: "English only" },
  { value: "like", label: "Like", hint: "English only" },
  { value: "yeah", label: "Yeah", hint: "English only" },
];

/** The settings a mode starts from when a person picks it. */
export function speechCleanupForMode(mode: SpeechCleanupMode): SpeechCleanupSettings {
  if (mode === "ai") return defaultAiSpeechCleanup();
  if (mode === "rule") return defaultRuleSpeechCleanup();
  return { mode: "off" };
}

/** The Rule-based slider's value in seconds; with pauses off it rests on Balanced's. */
export function rulePauseSeconds(pauses: RuleSpeechCleanupPauses): number {
  if (pauses === "off") return SPEECH_CLEANUP_PAUSE_LEVEL_CONFIG.balanced.minGapSec;
  return typeof pauses === "string" ? SPEECH_CLEANUP_PAUSE_LEVEL_CONFIG[pauses].minGapSec : pauses.minPauseSec;
}

/** A slider value as a Rule-based setting: Balanced's threshold is Balanced itself. */
export function rulePausesAt(seconds: number): RuleSpeechCleanupPauses {
  const rounded = Math.round(seconds * 10) / 10;
  return rounded === SPEECH_CLEANUP_PAUSE_LEVEL_CONFIG.balanced.minGapSec ? "balanced" : { minPauseSec: rounded };
}

const pauseLevelLabel = (pauses: SpeechCleanupPauses) => PAUSE_LEVELS.find((level) => level.value === pauses)!.label;
const fillerLevelLabel = (fillers: AiSpeechCleanupFillers) => FILLER_LEVELS.find((level) => level.value === fillers)!.label;

/** What the setting removes, in a line: "AI cleanup · Balanced pauses, Balanced fillers, bad takes". */
export function speechCleanupSummary(settings: SpeechCleanupSettings): string {
  if (settings.mode === "off") return "Keeps the audio as recorded";
  if (settings.mode === "ai") {
    const parts = [
      settings.pauses === "off" ? null : `${pauseLevelLabel(settings.pauses)} pauses`,
      settings.fillers === "off" ? null : `${fillerLevelLabel(settings.fillers)} fillers`,
      settings.badTakes ? "bad takes" : null,
    ].filter((part): part is string => part !== null);
    return `AI cleanup · ${parts.length ? parts.join(", ") : "nothing selected"}`;
  }
  const words = RULE_FILLER_OPTIONS.filter((option) => settings.fillers.includes(option.value)).map((option) => option.label.toLowerCase());
  const parts = [settings.pauses === "off" ? null : `pauses over ${rulePauseSeconds(settings.pauses).toFixed(1)} s`, ...words].filter(
    (part): part is string => part !== null,
  );
  return `Rule-based · ${parts.length ? parts.join(", ") : "nothing selected"}`;
}

/** The longest clip these lengths allow, in whole milliseconds. Auto's limit is 3 minutes. */
function longestClipMs(ranges: ContentPack["clipLengthRanges"]): number {
  if (ranges.includes("auto")) return 180_000;
  return Math.max(
    ...EXPLICIT_CLIP_LENGTH_RANGES.filter((range) => ranges.includes(range)).map((range) => {
      const { endMs, endInclusive } = CLIP_LENGTH_INTERVALS[range];
      return endInclusive ? endMs : endMs - 1;
    }),
  );
}

export interface SpeechCleanupEstimate {
  credits: number;
  /** The clip count is Auto, so the count is a guess from the video's length. */
  estimate: boolean;
}

/**
 * What AI cleanup costs, at 1 credit per started clip minute. With a set clip count it is the most it can
 * cost: each delivered clip at its longest allowed length. With an Auto count it is a guess (`estimate`):
 * the video's length in clips of the longest allowed length, which shorter clips can exceed. Null when it
 * costs nothing (cleanup off, Rule-based, or AI with only pauses) or when the clip count is Auto and the
 * video's length is not known yet.
 */
export function speechCleanupCreditEstimate(
  settings: SpeechCleanupSettings,
  pack: Pick<ContentPack, "maxClips" | "clipLengthRanges">,
  videoSec: number | null,
): SpeechCleanupEstimate | null {
  if (!speechCleanupAsksModel(settings)) return null;
  const videoMs = videoSec === null ? null : Math.ceil(videoSec * 1000);
  const clipMs = Math.min(longestClipMs(pack.clipLengthRanges), videoMs ?? Number.POSITIVE_INFINITY);
  const perClip = speechCleanupDebitSeconds(Math.max(clipMs, 1)) / 60;
  if (pack.maxClips !== null) return { credits: pack.maxClips * perClip, estimate: false };
  if (videoMs === null) return null;
  const clips = Math.min(MAX_CLIPS_LIMIT, Math.max(1, Math.floor(videoMs / Math.max(clipMs, 1))));
  return { credits: clips * perClip, estimate: true };
}

/** The line beside Create: "AI cleanup: up to 6 credits" for a set clip count, "about 6 credits" for an
 *  Auto count (a guess, not a maximum), or the rate when there is no number yet. */
export function speechCleanupCreditLine(estimate: SpeechCleanupEstimate | null, settings: SpeechCleanupSettings): string | null {
  if (!speechCleanupAsksModel(settings)) return null;
  if (!estimate) return "AI cleanup: 1 credit per clip minute";
  const credits = `${estimate.credits.toLocaleString("en-US")} ${estimate.credits === 1 ? "credit" : "credits"}`;
  return estimate.estimate ? `AI cleanup: about ${credits}` : `AI cleanup: up to ${credits}`;
}

/** What the setting removes, in plain words for a sentence: ["pauses", "filler words", "bad takes"]. */
export function speechCleanupRemovals(settings: SpeechCleanupSettings): string[] {
  if (settings.mode === "off") return [];
  const fillers = settings.mode === "ai" ? settings.fillers !== "off" : settings.fillers.length > 0;
  return [settings.pauses === "off" ? null : "pauses", fillers ? "filler words" : null, settings.mode === "ai" && settings.badTakes ? "bad takes" : null].filter(
    (part): part is string => part !== null,
  );
}
