import { buildClipCutPlan, normalizeDeletedRanges, type ClipWindow, type SourceRange } from "./edit-ranges";
import {
  resolveAiCleanupItems,
  speechCleanupWords,
  type AiCleanupItem,
  type AiCleanupItemRejection,
  type AiCleanupKind,
  type CleanupWord,
  type RuleFillerCategory,
  type SpeechCleanupSettings,
} from "./speech-cleanup";
import { aiKindSelected, badTakeIsSaidAgain, repeatCopyIds, SPEECH_CLEANUP_AI_MAX_REMOVED_SHARE } from "./speech-cleanup-ai";
import {
  detectPauseCuts,
  finalizeCleanupCuts,
  paddedAudioEvents,
  pauseLevelConfig,
  SPEECH_CLEANUP_PAUSE_LEVEL_CONFIG,
  WORD_CUT_MAX_GAP_SEC,
  type PauseLevelConfig,
} from "./speech-cleanup-pauses";
import { detectRuleCleanupItems } from "./speech-cleanup-rules";
import { buildCoverageSpans, punctuationAfterRemovedWords, removableWords, removedWordSpans, wordCutRanges } from "./speech-cleanup-word-cuts";
import type { AudioEvent, TranscriptUtterance, TranscriptWord } from "./transcript";

// The one entry point generation and the Studio share: a proposal of
// reviewable items (pauses and words, by category) with the cuts for their
// default selection, and a pure finalize for any other selection.

export type SpeechCleanupCategory = RuleFillerCategory | AiCleanupKind | "pause";

export interface SpeechCleanupInput {
  utterances: readonly TranscriptUtterance[];
  window: ClipWindow;
  languageCode: string | null;
  /** The clip's deletions now; never changed. */
  existingDeleted: readonly SourceRange[];
  /** Stored Pause Ranges; null when not measured (no pause cuts). */
  pauseRanges: readonly SourceRange[] | null;
  /** Tagged audio events; null when not measured. */
  audioEvents: readonly AudioEvent[] | null;
  settings: SpeechCleanupSettings;
  /** Guarded AI items for this window (AI mode). Omitted before analysis.
   *  Applied through `resolveAiCleanupItems` on the window's source words. */
  aiItems?: readonly AiCleanupItem[] | null;
}

/** Why an AI item is not offered: it does not match the clip's source words
 *  (`resolveAiCleanupItems`), or it is a bad take or repeat whose later take
 *  or copy the clip's deletions already remove. */
export type SpeechCleanupDroppedAiReason = AiCleanupItemRejection | "missing_retake";

export interface SpeechCleanupFinalCuts {
  /** Cuts of the selected items, to union with the existing deletions. */
  cuts: SourceRange[];
  /** Seconds the cuts take off the clip's edited duration. */
  removedSec: number;
  /** The union would pass the editor's cut limit; the shortest pause cuts went. */
  truncated: boolean;
  /** The selected AI items' own finalized cuts would take more than 30% of
   *  the clip's edited duration: the AI result is rejected for this clip and
   *  `cuts` leave every AI item out. Generation then falls back to
   *  Rule-based cleanup (`ruleFallbackForAi`) and charges nothing. */
  aiOverLimit: boolean;
  /** Selected items left out of `cuts`: bad takes, repeats and stutters
   *  whose later take or copy the clip's deletions or the other selected
   *  items remove. */
  skippedItemIds: string[];
}

export interface SpeechCleanupProposalItem {
  id: string;
  category: SpeechCleanupCategory;
  source: "rule" | "ai" | "pause";
  /** Window word ids removed; empty for pauses. */
  wordIds: number[];
  /** The words' span, or the cut for a pause. */
  startSec: number;
  endSec: number;
  text: string;
  /** Selected by the settings (the review's starting state). */
  selected: boolean;
  /** Pauses: the transcript gap the cut sits in. */
  gapSec?: number;
}

/** `cuts` and the other final fields are for the default selection. */
export interface SpeechCleanupProposal extends SpeechCleanupFinalCuts {
  /** off: cleanup is off. nothing: no item. */
  status: "off" | "ok" | "nothing";
  /** unmeasured: the source has no Pause Ranges, so no pause is cut. */
  pauseStatus: "off" | "ok" | "unmeasured";
  items: SpeechCleanupProposalItem[];
  /** AI items not offered, with why. */
  droppedAiItems: { id: string; reason: SpeechCleanupDroppedAiReason }[];
  /** What finalize needs; not for display. */
  context: SpeechCleanupContext;
}

export interface SpeechCleanupContext {
  input: SpeechCleanupInput;
  words: CleanupWord[];
  /** Utterances without punctuation-only tokens of no duration (no audio). */
  audible: TranscriptUtterance[];
  existing: SourceRange[];
  paddedEvents: SourceRange[];
  level: PauseLevelConfig | null;
}

/** Word cuts keep Balanced pause padding at every level, and close up a gap
 *  only when it is shorter than WORD_CUT_MAX_GAP_SEC, whatever the pause
 *  setting: a longer gap is pause removal's to judge, so keeping more pauses
 *  never removes more audio. */
const WORD_CUT_PAD = SPEECH_CLEANUP_PAUSE_LEVEL_CONFIG.balanced;
/** False starts and repeats start this much earlier, when the gap allows:
 *  word timings drift late (Spike 0 listening, one audible "the" sliver). */
const RESTART_LEAD_SEC = 0.04;
const EPS = 1e-6;

const isAudible = (word: TranscriptWord) => word.endSec > word.startSec || /[\p{L}\p{N}]/u.test(word.word);
const inRanges = (ranges: readonly SourceRange[], word: CleanupWord) =>
  ranges.some((range) => range.startSec <= word.startSec + EPS && range.endSec >= word.endSec - EPS);
const r3 = (value: number) => Math.round(value * 1000) / 1000;
const REPEAT_CATEGORIES: ReadonlySet<SpeechCleanupCategory> = new Set(["repeat", "stutter", "stutter_content"]);
const isRepeat = (item: SpeechCleanupProposalItem) => REPEAT_CATEGORIES.has(item.category);

/** Whether cutting `item` leaves what justifies it: a bad take's later take,
 *  or a repeat's or stutter's copy, in words `isRemoved` keeps. Other items
 *  pass. Without this, "So we never we never lost money" with the second
 *  "we never" deleted would lose the first one too. */
function keepsItsCopy(window: ClipWindow, words: readonly CleanupWord[], item: SpeechCleanupProposalItem, isRemoved: (wordId: number) => boolean): boolean {
  const from = item.wordIds[0]!;
  const to = item.wordIds.at(-1)!;
  if (item.category === "bad_take") return badTakeIsSaidAgain(window, words, from, to, isRemoved);
  if (isRepeat(item)) return !repeatCopyIds(words, from, to).some(isRemoved);
  return true;
}

export function buildSpeechCleanupProposal(input: SpeechCleanupInput): SpeechCleanupProposal {
  const { window, settings } = input;
  const existing = normalizeDeletedRanges([...input.existingDeleted], window);
  const context: SpeechCleanupContext = {
    input,
    words: speechCleanupWords(input.utterances, window),
    audible: input.utterances.map((utterance) => ({ ...utterance, words: utterance.words.filter(isAudible) })),
    existing,
    paddedEvents: paddedAudioEvents(input.audioEvents),
    level: settings.mode === "off" ? null : pauseLevelConfig(settings.pauses),
  };
  if (settings.mode === "off") {
    return { status: "off", pauseStatus: "off", items: [], droppedAiItems: [], cuts: [], removedSec: 0, truncated: false, aiOverLimit: false, skippedItemIds: [], context };
  }

  const items: SpeechCleanupProposalItem[] = [];
  let pauseStatus: SpeechCleanupProposal["pauseStatus"] = "off";
  if (context.level) {
    const pauses = detectPauseCuts({
      utterances: context.audible,
      window,
      level: context.level,
      pauseRanges: input.pauseRanges,
      paddedEvents: context.paddedEvents,
      existingDeleted: existing,
    });
    pauseStatus = pauses.status;
    for (const cut of pauses.cuts) {
      items.push({ id: `pause:${Math.round(cut.startSec * 1000)}`, category: "pause", source: "pause", wordIds: [], startSec: cut.startSec, endSec: cut.endSec, text: "", selected: true, gapSec: cut.gapSec });
    }
  }

  const words = context.words;
  const droppedAiItems: SpeechCleanupProposal["droppedAiItems"] = [];
  let wordItems: SpeechCleanupProposalItem[];
  if (settings.mode === "rule") {
    wordItems = detectRuleCleanupItems(words, input.languageCode).map((item) => ({ ...item, source: "rule" as const, selected: settings.fillers.includes(item.category) }));
  } else {
    // By time and text on the source words: a stale or shifted analysis is never applied to other words.
    const { resolved, rejected } = resolveAiCleanupItems(words, input.aiItems ?? []);
    for (const { item, reason } of rejected) droppedAiItems.push({ id: item.id, reason });
    wordItems = resolved.map(({ item, wordIds }) => ({
      id: item.id, category: item.kind, source: "ai" as const, wordIds, startSec: item.startSec, endSec: item.endSec,
      text: item.text, selected: aiKindSelected(item.kind, settings),
    }));
  }
  const inExisting = (word: CleanupWord) => inRanges(existing, word);
  for (const item of wordItems) {
    const span = item.wordIds.map((id) => words[id]!);
    const speaker = span[0]!.speaker;
    // Another speaker talking over it, or nothing left to remove: not offered.
    if (words.some((word) => word.speaker !== speaker && word.startSec < item.endSec && item.startSec < word.endSec)) continue;
    if (span.every((word) => inExisting(word) || !(word.endSec > word.startSec))) continue;
    // A bad take or repeat whose later take or copy the person already removed would leave neither.
    if (!keepsItsCopy(window, words, item, (id) => inExisting(words[id]!))) {
      if (item.source === "ai") droppedAiItems.push({ id: item.id, reason: "missing_retake" });
      continue;
    }
    items.push(item);
  }
  items.sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);

  const proposal = { status: items.length === 0 ? "nothing" as const : "ok" as const, pauseStatus, items, droppedAiItems, context };
  return { ...proposal, ...finalizeSpeechCleanup(proposal, items.filter((item) => item.selected).map((item) => item.id)) };
}

/** Final cuts for the items chosen for removal (`selectedItemIds`), through
 *  the shared finalizer: union with the existing deletions keeps every word
 *  that is not selected. Pure: the Studio calls it on every toggle, and
 *  generation through `buildSpeechCleanupProposal`. Re-checks what depends
 *  on the selection: a bad take needs its later take to stay, and a repeat
 *  or stutter its copy (else it is skipped; a copy another chosen repeat
 *  removes counts as staying, since that repeat's own copy stays), and the
 *  AI cuts together stay within 30% of the clip (else `aiOverLimit`). */
export function finalizeSpeechCleanup(
  proposal: Pick<SpeechCleanupProposal, "items" | "context">,
  selectedItemIds: Iterable<string>,
): SpeechCleanupFinalCuts {
  const { context } = proposal;
  const { window } = context.input;
  const chosen = new Set(selectedItemIds);
  let selected = proposal.items.filter((item) => chosen.has(item.id));

  const skippedItemIds: string[] = [];
  for (;;) {
    // Skipping an item only ever keeps more words, so this ends.
    const failing = selected.find((item) => {
      if (item.category !== "bad_take" && !isRepeat(item)) return false;
      const removed = new Set(selected.filter((other) => other !== item && !(isRepeat(item) && isRepeat(other))).flatMap((other) => other.wordIds));
      return !keepsItsCopy(window, context.words, item, (id) => removed.has(id) || inRanges(context.existing, context.words[id]!));
    });
    if (!failing) break;
    skippedItemIds.push(failing.id);
    selected = selected.filter((item) => item !== failing);
  }

  const all = finalCuts(context, selected);
  const ai = selected.filter((item) => item.source === "ai");
  if (ai.length > 0) {
    const aiOnly = ai.length === selected.length ? all : finalCuts(context, ai);
    const clipSec = buildClipCutPlan(context.existing, window).editedDurationSec;
    if (aiOnly.removedSec > clipSec * SPEECH_CLEANUP_AI_MAX_REMOVED_SHARE + EPS) {
      return { ...finalCuts(context, selected.filter((item) => item.source !== "ai")), aiOverLimit: true, skippedItemIds };
    }
  }
  return { ...all, aiOverLimit: false, skippedItemIds };
}

function finalCuts(context: SpeechCleanupContext, selected: readonly SpeechCleanupProposalItem[]): Pick<SpeechCleanupFinalCuts, "cuts" | "removedSec" | "truncated"> {
  const { window } = context.input;
  const chosenWords = new Set(selected.flatMap((item) => item.wordIds.map((id) => context.words[id]!.source)));
  // Exactly the words that are cut: one another word overlaps stays.
  const removable = chosenWords.size > 0 ? removableWords(context.audible, window, (word) => chosenWords.has(word)) : new Set<TranscriptWord>();
  // Marks are not audible; the cut takes one past its instant so captions drop it.
  for (const mark of punctuationAfterRemovedWords(context.input.utterances, window, removable)) removable.add(mark);
  const wordCuts = wordCutRanges(context.audible, window, removable, {
    padAfterSec: WORD_CUT_PAD.padAfterSec,
    padBeforeSec: WORD_CUT_PAD.padBeforeSec,
    minPauseSec: WORD_CUT_MAX_GAP_SEC,
  });
  const keptSpeech = buildCoverageSpans(context.audible, window, (word) => removable.has(word));
  const wordLeads: SourceRange[] = [];

  for (const item of selected) {
    if (item.source !== "ai" || (item.category !== "false_start" && item.category !== "repeat")) continue;
    const first = context.words[item.wordIds[0]!]!;
    if (!removable.has(first.source)) continue;
    const cut = wordCuts.find((c) => c.startSec <= first.startSec + EPS && c.endSec > first.startSec);
    if (!cut) continue;
    const previousEnd = keptSpeech.filter((span) => span.endSec <= first.startSec + EPS).at(-1)?.endSec ?? window.startSec;
    const lead = Math.max(previousEnd, first.startSec - RESTART_LEAD_SEC);
    cut.startSec = Math.min(cut.startSec, lead);
    // The lead is the word's own late-timed onset, cut like the word.
    if (lead < first.startSec) wordLeads.push({ startSec: lead, endSec: first.startSec });
  }

  const { cuts, truncated } = finalizeCleanupCuts(
    {
      wordCuts,
      removedWords: removedWordSpans(removable, keptSpeech, window),
      wordLeads,
      pauseCuts: selected.filter((item) => item.source === "pause").map((item) => ({ startSec: item.startSec, endSec: item.endSec })),
    },
    { window, existingDeleted: context.existing, keptSpeech, pauseRanges: context.input.pauseRanges, paddedEvents: context.paddedEvents },
  );
  const before = buildClipCutPlan(context.existing, window).editedDurationSec;
  const after = cuts.length > 0 ? buildClipCutPlan([...context.existing, ...cuts], window).editedDurationSec : before;
  return { cuts, removedSec: r3(before - after), truncated };
}
