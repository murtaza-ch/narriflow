import { describe, expect, test } from "bun:test";
import {
  buildSpeechCleanupProposal,
  finalizeSpeechCleanup,
  speechCleanupWords,
  type AiCleanupItem,
  type AnalyzeSpeechCleanupResponse,
  type ClipWindow,
  type TranscriptUtterance,
} from "@narriflow/validators";
import { auditionRange, auditionSchedule, auditionSegments, playedSeconds } from "./speech-cleanup-audition";
import {
  analysisCredits,
  analysisFreshness,
  appliedCategoryRows,
  appliedStands,
  categoryChoice,
  coversWindow,
  pollWhileInProgress,
  categoryRows,
  cleanupReviewReducer,
  cleanupSubjectKey,
  cleanupSummary,
  costChip,
  currentItem,
  emptyCleanupCopy,
  initialCleanupReview,
  pauseChipLabel,
  proposalInput,
  removedItemIds,
  reviewKeyAction,
  reviewParagraphs,
  stepCursor,
  summaryLine,
  type CleanupReviewAction,
  type CleanupReviewState,
} from "./speech-cleanup-review";

function utterance(index: number, words: [string, number, number][]): TranscriptUtterance {
  return {
    index,
    speaker: 0,
    speakerLabel: "Speaker 1",
    startSec: words[0]![1],
    endSec: words.at(-1)![2],
    text: words.map((w) => w[0]).join(" "),
    confidence: null,
    words: words.map(([word, startSec, endSec]) => ({ word, startSec, endSec, confidence: null })),
  };
}

// "So, um we went there. [1.5 s pause] I, I think, like, yes." (Packet 1's fixture, with "like" set off by commas.)
const WINDOW: ClipWindow = { startSec: 0, endSec: 10 };
const SPEECH = [
  utterance(0, [["So,", 0, 0.4], ["um", 0.7, 1.0], ["we", 1.3, 1.5], ["went", 1.5, 1.8], ["there.", 1.8, 2.2]]),
  utterance(1, [["I,", 3.7, 3.8], ["I", 3.85, 3.95], ["think,", 3.95, 4.3], ["like,", 4.4, 4.6], ["yes.", 4.7, 5.0]]),
];
const QUIET = [{ startSec: 0.4, endSec: 0.7 }, { startSec: 1.0, endSec: 1.3 }, { startSec: 2.2, endSec: 3.7 }, { startSec: 5.0, endSec: 10 }];
const EVIDENCE = { utterances: SPEECH, window: WINDOW, languageCode: "en", existingDeleted: [], pauseRanges: QUIET, audioEvents: [] };
const SUBJECT = cleanupSubjectKey(WINDOW, speechCleanupWords(SPEECH, WINDOW));

const run = (actions: CleanupReviewAction[], from: CleanupReviewState = initialCleanupReview()) => actions.reduce(cleanupReviewReducer, from);
const proposalOf = (state: CleanupReviewState, evidence = EVIDENCE, subject = SUBJECT) => buildSpeechCleanupProposal(proposalInput(state, evidence, subject));

const AI_ITEMS: AiCleanupItem[] = [
  { id: "ai:um", kind: "hesitation", fromWordId: 1, toWordId: 1, startSec: 0.7, endSec: 1.0, text: "um" },
  { id: "ai:I", kind: "repeat", fromWordId: 5, toWordId: 5, startSec: 3.7, endSec: 3.8, text: "I," },
  { id: "ai:like", kind: "discourse_filler", fromWordId: 8, toWordId: 8, startSec: 4.4, endSec: 4.6, text: "like," },
];
const answer = (over: Partial<AnalyzeSpeechCleanupResponse> = {}): AnalyzeSpeechCleanupResponse => ({
  analysisId: "analysis-1",
  status: "ok",
  charge: { credits: 1, cached: false },
  items: AI_ITEMS,
  ...over,
});
const rule: CleanupReviewAction = { type: "mode", mode: "rule" };

describe("starting state", () => {
  test("AI cleanup by default, Balanced pauses and fillers with bad takes; Rule-based keeps Packet 1's defaults", () => {
    const state = initialCleanupReview();
    expect(state.settings).toEqual({
      mode: "ai",
      ai: { pauses: "balanced", fillers: "balanced", badTakes: true },
      rule: { pauses: "balanced", fillers: ["hesitation", "stutter"] },
    });
  });

  test("before an analysis, AI mode proposes the measured pauses only (they need no AI)", () => {
    const proposal = proposalOf(initialCleanupReview());
    expect(proposal.items.map((item) => item.category)).toEqual(["pause", "pause"]);
  });
});

describe("selection", () => {
  test("Rule mode starts from each item's default; Keep and Remove override it, and back again drops the override", () => {
    let state = run([rule]);
    const proposal = proposalOf(state);
    const hesitation = proposal.items.find((item) => item.category === "hesitation")!;
    expect(removedItemIds(proposal, state.decisions).has(hesitation.id)).toBe(true);

    state = run([{ type: "decide", items: [{ id: hesitation.id, category: "hesitation", defaultRemove: true }], remove: false }], state);
    expect(removedItemIds(proposal, state.decisions).has(hesitation.id)).toBe(false);
    expect(Object.keys(state.decisions)).toEqual([hesitation.id]);

    state = run([{ type: "decide", items: [{ id: hesitation.id, category: "hesitation", defaultRemove: true }], remove: true }], state);
    expect(state.decisions).toEqual({});
  });

  test("off-by-default categories are offered unselected and can be removed one by one", () => {
    const state = run([rule]);
    const proposal = proposalOf(state);
    const like = proposal.items.find((item) => item.category === "like")!;
    expect(like.selected).toBe(false);
    const next = run([{ type: "decide", items: [{ id: like.id, category: "like", defaultRemove: false }], remove: true }], state);
    expect(removedItemIds(proposal, next.decisions).has(like.id)).toBe(true);
  });

  test("keep-all keeps every item of one category and leaves the others", () => {
    const state = run([rule]);
    const proposal = proposalOf(state);
    const pauses = proposal.items.filter((item) => item.category === "pause");
    const next = run([{ type: "decide", items: pauses.map((item) => ({ id: item.id, category: item.category, defaultRemove: item.selected })), remove: false }], state);
    const removed = removedItemIds(proposal, next.decisions);
    expect(categoryRows(proposal, removed).map((row) => [row.category, row.removed, row.total])).toEqual([
      ["pause", 0, 2],
      ["hesitation", 1, 1],
      ["stutter", 1, 1],
      ["like", 0, 1],
    ]);
  });

  test("the summary is the finalized plan: fewer choices, fewer seconds, and the line reads them", () => {
    const state = run([rule]);
    const proposal = proposalOf(state);
    const all = cleanupSummary(proposal, removedItemIds(proposal, state.decisions));
    expect(all.cuts).toEqual(proposal.cuts);
    expect(all.removedSec).toBe(7);
    expect(all.percent).toBe(70);
    expect(summaryLine(all)).toBe("−7.0 s (−70%) · 3 cuts");
    const none = cleanupSummary(proposal, new Set());
    expect([none.cuts.length, none.removedSec]).toEqual([0, 0]);
  });

  test("after Apply the applied items are cut and leave the review; what was kept stays kept", () => {
    let state = run([rule]);
    const proposal = proposalOf(state);
    const hesitation = proposal.items.find((item) => item.category === "hesitation")!;
    state = run([{ type: "decide", items: [{ id: hesitation.id, category: "hesitation", defaultRemove: true }], remove: false }], state);
    const summary = cleanupSummary(proposal, removedItemIds(proposal, state.decisions));
    state = run([{ type: "applied", cuts: summary.cuts, removedSec: summary.removedSec }], state);
    const after = proposalOf(state, { ...EVIDENCE, existingDeleted: [...summary.cuts] });
    expect(after.items.map((item) => item.category)).toEqual(["hesitation", "like"]);
    expect(cleanupSummary(after, removedItemIds(after, state.decisions)).cuts).toEqual([]);
    expect(state.applied).toEqual({ cuts: summary.cuts, removedSec: summary.removedSec });
  });

  // The panel said "Applied −0.6 s" over a clip whose cuts had been undone, so "Like" still played.
  test("an Apply stands only while the clip holds its cuts: Undo clears it, a neighbouring cut does not", () => {
    const applied = { cuts: [{ startSec: 8.17, endSec: 8.55 }, { startSec: 75.4, endSec: 75.7 }], removedSec: 0.68 };
    expect(appliedStands(applied, [...applied.cuts])).toBe(true);
    expect(appliedStands(applied, [{ startSec: 7, endSec: 9 }, applied.cuts[1]!])).toBe(true);
    expect(appliedStands(applied, [applied.cuts[0]!])).toBe(false);
    expect(appliedStands(applied, [])).toBe(false);
  });

  test("a type's box shows all, some or none of its items, and setting it again resets the ones chosen by hand", () => {
    expect(categoryChoice({ total: 2, removed: 2 })).toBe(true);
    expect(categoryChoice({ total: 2, removed: 1 })).toBe("mixed");
    expect(categoryChoice({ total: 2, removed: 0 })).toBe(false);
    const state = run([{ type: "decide", items: [{ id: "like:1", category: "like", defaultRemove: false }], remove: true }]);
    expect(Object.keys(state.decisions)).toEqual(["like:1"]);
    // "Like" is already off as a setting; unticking it still drops the item picked by hand.
    expect(run([{ type: "rule-category", category: "like", on: false }], state).decisions).toEqual({});
  });

  test("a settings change drops the choices it overrides, not the others", () => {
    const state = run([
      rule,
      { type: "decide", items: [{ id: "pause:2300", category: "pause", defaultRemove: true }], remove: false },
      { type: "decide", items: [{ id: "rule:x", category: "hesitation", defaultRemove: true }], remove: false },
      { type: "rule-pauses", pauses: { minPauseSec: 1.2 } },
    ]);
    expect(Object.keys(state.decisions)).toEqual(["rule:x"]);
    expect(run([{ type: "rule-category", category: "hesitation", on: false }], state).decisions).toEqual({});
  });
});

describe("AI levels", () => {
  test("switching level after an analysis filters the same items, with no new request", () => {
    const analysed = run([{ type: "analyze-saving" }, { type: "analyze-running" }, { type: "analyze-done", response: answer(), subject: SUBJECT }]);
    expect(analysed.request).toEqual({ status: "idle" });
    const selected = (state: CleanupReviewState) => proposalOf(state).items.filter((item) => item.source === "ai" && item.selected).map((item) => item.id);
    expect(selected(analysed)).toEqual(["ai:um", "ai:I", "ai:like"]);
    const light = run([{ type: "ai", patch: { fillers: "light" } }], analysed);
    expect(selected(light)).toEqual(["ai:um", "ai:I"]);
    // Every item is still offered; only the starting choice changed.
    expect(proposalOf(light).items.filter((item) => item.source === "ai")).toHaveLength(3);
    expect(light.analysis).toBe(analysed.analysis);
    expect(costChip(light, SUBJECT, WINDOW)).toEqual({ kind: "cached" });
  });

  test("a fallback answer switches to Rule-based with the reason and charges nothing", () => {
    const state = run([{ type: "analyze-done", response: answer({ status: "fallback", fallbackReason: "timeout", charge: { credits: 0, cached: false }, items: [] }), subject: SUBJECT }]);
    expect(state.settings.mode).toBe("rule");
    expect(state.settings.rule).toEqual({ pauses: "balanced", fillers: ["hesitation", "stutter"] });
    expect(state.fallback).toBe("timeout");
    expect(analysisFreshness(state.analysis, SUBJECT)).toBe("none");
    // Back to AI clears the notice.
    expect(run([{ type: "mode", mode: "ai" }], state).fallback).toBeNull();
  });

  test("a refusal for credits shows on the chip; pauses alone are free and need no analysis", () => {
    const refused = run([{ type: "analyze-failed", failure: { reason: "credits", message: "Not enough credits" } }]);
    expect(costChip(refused, SUBJECT, WINDOW)).toEqual({ kind: "refused" });
    const pausesOnly = run([{ type: "ai", patch: { fillers: "off", badTakes: false } }]);
    expect(costChip(pausesOnly, SUBJECT, WINDOW)).toEqual({ kind: "free" });
    expect(costChip(initialCleanupReview(), SUBJECT, WINDOW)).toEqual({ kind: "credits", credits: 1 });
  });

  test("nothing at the chosen level names the level and where the analysis did find something", () => {
    const ai = (fillers: "off" | "light" | "balanced", badTakes: boolean) => ({ ...initialCleanupReview().settings, ai: { pauses: "balanced" as const, fillers, badTakes } });
    const like = AI_ITEMS.filter((item) => item.kind === "discourse_filler");
    const take: AiCleanupItem = { id: "ai:take", kind: "bad_take", fromWordId: 0, toWordId: 4, startSec: 0, endSec: 2.2, text: "So, um we went there." };
    expect(emptyCleanupCopy(ai("light", true), like)).toEqual({ title: "Nothing to clean at Light", detail: "1 suggestion at Balanced." });
    expect(emptyCleanupCopy(ai("off", false), AI_ITEMS)).toEqual({ title: "Nothing to clean at these settings", detail: "2 suggestions at Light." });
    expect(emptyCleanupCopy(ai("balanced", false), [take, take])).toEqual({ title: "Nothing to clean at Balanced", detail: "2 suggestions with bad takes on." });
    expect(emptyCleanupCopy(ai("balanced", true), [])).toEqual({ title: "Nothing to clean at Balanced", detail: "The analysis found no fillers, false starts or bad takes in this clip." });
    // Without a fresh analysis there is nothing to point to.
    expect(emptyCleanupCopy(ai("balanced", true), null).title).toBe("Nothing to clean");
    expect(emptyCleanupCopy(run([rule]).settings, AI_ITEMS).detail).toBe("Nothing matches these settings. Try a shorter pause or more filler words.");
  });

  test("credits are whole started minutes of the clip window", () => {
    expect(analysisCredits({ startSec: 10, endSec: 70 })).toBe(1);
    expect(analysisCredits({ startSec: 10, endSec: 70.001 })).toBe(2);
    expect(analysisCredits({ startSec: 0, endSec: 0 })).toBe(0);
  });
});

describe("stale detection", () => {
  const analysed = run([{ type: "analyze-done", response: answer(), subject: SUBJECT }]);

  test("a trim or a corrected word makes the analysis stale and hides its items; a new cut does not", () => {
    const trimmed = { ...WINDOW, endSec: 9 };
    const trimmedSubject = cleanupSubjectKey(trimmed, speechCleanupWords(SPEECH, trimmed));
    expect(analysisFreshness(analysed.analysis, trimmedSubject)).toBe("stale");
    expect(proposalOf(analysed, { ...EVIDENCE, window: trimmed }, trimmedSubject).items.some((item) => item.source === "ai")).toBe(false);

    const corrected = [utterance(0, [["So,", 0, 0.4], ["um", 0.7, 1.0], ["we", 1.3, 1.5], ["want", 1.5, 1.8], ["there.", 1.8, 2.2]]), SPEECH[1]!];
    expect(analysisFreshness(analysed.analysis, cleanupSubjectKey(WINDOW, speechCleanupWords(corrected, WINDOW)))).toBe("stale");

    const cut = { ...EVIDENCE, existingDeleted: [{ startSec: 1.3, endSec: 1.8 }] };
    expect(analysisFreshness(analysed.analysis, cleanupSubjectKey(WINDOW, speechCleanupWords(cut.utterances, WINDOW)))).toBe("fresh");
    expect(costChip(analysed, trimmedSubject, trimmed)).toEqual({ kind: "credits", credits: 1 });
  });
});

describe("navigation and keys", () => {
  const proposal = proposalOf(run([rule]));
  const ids = proposal.items.map((item) => item.id);

  test("the first item is current until the cursor moves; J and K wrap", () => {
    expect(currentItem(proposal, null)?.index).toBe(0);
    expect(stepCursor(proposal, null, 1)).toBe(ids[0]!);
    expect(stepCursor(proposal, null, -1)).toBe(ids.at(-1)!);
    expect(stepCursor(proposal, ids[0]!, 1)).toBe(ids[1]!);
    expect(stepCursor(proposal, ids.at(-1)!, 1)).toBe(ids[0]!);
    expect(stepCursor(proposal, ids[0]!, -1)).toBe(ids.at(-1)!);
    expect(stepCursor({ items: [] }, null, 1)).toBeNull();
  });

  test("Enter keeps, X removes, J/K move; Space and modified keys are not the review's", () => {
    const key = (k: string, mods: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean }> = {}) =>
      reviewKeyAction({ key: k, metaKey: false, ctrlKey: false, altKey: false, ...mods });
    expect([key("j"), key("K"), key("Enter"), key("x")]).toEqual(["next", "previous", "keep", "remove"]);
    expect(key(" ")).toBeNull();
    expect(key("x", { metaKey: true })).toBeNull();
    expect(key("d")).toBeNull();
  });
});

describe("display", () => {
  test("a pause chip reads its gap and what the cut leaves", () => {
    expect(pauseChipLabel({ startSec: 2.3, endSec: 3.5, gapSec: 1.5 })).toBe("1.5 s → 0.3 s");
  });

  test("the review transcript groups each item's words and places pauses before the next word", () => {
    const proposal = proposalOf(run([rule]));
    const shape = reviewParagraphs(proposal).map((paragraph) =>
      paragraph.tokens.map((token) => (token.kind === "word" ? token.word.word : token.kind === "pause" ? "[pause]" : `<${token.item.category}:${token.words.map((w) => w.word).join(" ")}>`)),
    );
    expect(shape).toEqual([
      ["So,", "<hesitation:um>", "we", "went", "there."],
      ["[pause]", "<stutter:I,>", "I", "think,", "<like:like,>", "yes.", "[pause]"],
    ]);
  });
});

describe("audition", () => {
  test("an item plays from 1.5 s before to 1.5 s after it, a bad take 4 s after for its retake, inside the clip", () => {
    expect(auditionRange({ startSec: 3, endSec: 4, category: "hesitation" }, WINDOW)).toEqual({ startSec: 1.5, endSec: 5.5 });
    expect(auditionRange({ startSec: 0.5, endSec: 8, category: "bad_take" }, WINDOW)).toEqual({ startSec: 0, endSec: 10 });
  });

  test("After skips the planned cuts; Before only the clip's own", () => {
    const segments = auditionSegments({ startSec: 1, endSec: 5 }, [{ startSec: 2, endSec: 3 }, { startSec: 2.5, endSec: 3.5 }, { startSec: 4.98, endSec: 6 }], WINDOW);
    expect(segments).toEqual([{ startSec: 1, endSec: 2 }, { startSec: 3.5, endSec: 4.98 }]);
    expect(playedSeconds(segments)).toBeCloseTo(2.48, 6);
    expect(auditionSegments({ startSec: 1, endSec: 2 }, [], WINDOW)).toEqual([{ startSec: 1, endSec: 2 }]);
  });

  // S5 (review-final-sol 11, astra 12): two manual cuts leave a 60 ms island. Export's cut plan
  // drops kept pieces under 100 ms, so the preview must not play it either.
  test("a kept island the render drops is not played", () => {
    const skip = [{ startSec: 2, endSec: 3 }, { startSec: 3.06, endSec: 4 }];
    expect(auditionSegments({ startSec: 1, endSec: 5 }, skip, WINDOW)).toEqual([{ startSec: 1, endSec: 2 }, { startSec: 4, endSec: 5 }]);
  });

  // A cut "Like," (live clip a140e490, 380.52–380.90) was still heard: a media element seek leaves the
  // output device holding audio past the cut. Kept pieces are scheduled back to back on the audio clock.
  test("kept pieces play back to back in media time, the cut never scheduled", () => {
    const pieces = auditionSchedule([{ startSec: 379, endSec: 380.52 }, { startSec: 380.9, endSec: 382 }], 368.35, 10);
    expect(pieces).toHaveLength(2);
    expect(pieces[0]!.when).toBe(10);
    expect(pieces[0]!.offset).toBeCloseTo(10.65, 9);
    expect(pieces[0]!.duration).toBeCloseTo(1.52, 9);
    expect(pieces[1]!.when).toBeCloseTo(11.52, 9);
    expect(pieces[1]!.offset).toBeCloseTo(12.55, 9);
    expect(pieces[1]!.duration).toBeCloseTo(1.1, 9);
  });

  test("a piece before the media starts is cropped to it", () => {
    expect(auditionSchedule([{ startSec: 0, endSec: 1 }, { startSec: 2, endSec: 3 }], 1.5, 0)).toEqual([{ when: 0, offset: 0.5, duration: 1 }]);
  });
});

// ─── Review findings (`.scratch/cleanup-vs-opus/review-final-fixes.md`, Track S) ───

describe("S1: the Studio numbers the same source words as the server", () => {
  // The clip starts just after a zero-duration token inside the server's 50 ms slack (review-final-opus56 2,
  // scenario A): the source words keep "you." as word 0, so "um" is word 1.
  const window: ClipWindow = { startSec: 10, endSec: 14 };
  const source = [
    utterance(0, [["you.", 9.98, 9.98]]),
    utterance(1, [["um", 10.1, 10.4], ["we", 10.6, 10.8], ["kind", 10.8, 11.0], ["of", 11.0, 11.1], ["ship.", 11.1, 11.5]]),
  ];
  const serverWords = speechCleanupWords(source, window);
  const um: AiCleanupItem = { id: "ai:1-1", kind: "hesitation", fromWordId: 1, toWordId: 1, startSec: 10.1, endSec: 10.4, text: "um" };
  const evidence = { ...EVIDENCE, utterances: source, window };
  const subject = cleanupSubjectKey(window, serverWords);
  const analysed = run([{ type: "analyze-done", response: answer({ items: [um] }), subject }]);

  test("an item at the server's ordinal is offered when the review reads the source utterances", () => {
    expect(serverWords[1]!.text).toBe("um");
    const proposal = proposalOf(analysed, evidence, subject);
    expect(proposal.items.filter((item) => item.source === "ai").map((item) => item.id)).toEqual(["ai:1-1"]);
    expect(proposal.droppedAiItems).toEqual([]);
  });

  test("an edited caption changes neither the words nor the subject (scenario B)", () => {
    // The person changed "kind of" to "kinda" in the captions; the cleanup review still reads the source.
    expect(cleanupSubjectKey(window, speechCleanupWords(evidence.utterances, window))).toBe(subject);
    expect(proposalOf(analysed, evidence, subject).items.some((item) => item.id === "ai:1-1")).toBe(true);
  });

  test("words that do not match are reported, never dropped silently", () => {
    // A list shifted by one word (the clamped caption slice): the item names a word whose text and time differ.
    const shifted = { ...um, fromWordId: 0, toWordId: 0, startSec: 10.6, endSec: 10.8 };
    const proposal = proposalOf(run([{ type: "analyze-done", response: answer({ items: [shifted] }), subject }]), evidence, subject);
    expect(proposal.items.some((item) => item.source === "ai")).toBe(false);
    expect(proposal.droppedAiItems).toEqual([{ id: "ai:1-1", reason: "text_mismatch" }]);
  });
});

describe("S2: a settled analysis is known when the Studio opens", () => {
  const seed = (current: boolean) => ({ analysisId: "settled-1", current, status: "ok" as const, items: AI_ITEMS });

  test("the current subject's analysis is the session's analysis: already analyzed, free", () => {
    const state = initialCleanupReview({ analysis: seed(true), subject: SUBJECT });
    expect(analysisFreshness(state.analysis, SUBJECT)).toBe("fresh");
    expect(state.analysis).toMatchObject({ analysisId: "settled-1", cached: true, credits: 0 });
    expect(costChip(state, SUBJECT, WINDOW)).toEqual({ kind: "cached" });
    expect(proposalOf(state).items.filter((item) => item.source === "ai")).toHaveLength(3);
  });

  test("an older window's analysis is not presented as free", () => {
    const state = initialCleanupReview({ analysis: seed(false), subject: SUBJECT });
    expect(state.analysis).toBeNull();
    expect(costChip(state, SUBJECT, WINDOW)).toEqual({ kind: "credits", credits: 1 });
  });

  /** Each item's own cut, as the finalizer makes it with no other deletion. */
  const ownCut = (id: string) => {
    const proposal = proposalOf(initialCleanupReview({ analysis: seed(true), subject: SUBJECT }), { ...EVIDENCE, pauseRanges: QUIET });
    return finalizeSpeechCleanup(proposal, [id]).cuts;
  };
  const applied = (existingDeleted: { startSec: number; endSec: number }[]) =>
    appliedCategoryRows(AI_ITEMS, proposalOf(initialCleanupReview(), { ...EVIDENCE, existingDeleted }).context);

  test("cuts it already made are listed by category, apart from the proposal", () => {
    // Generation cut "um" (0.7–1.0) and the repeated "I," (3.7–3.8), each with its own padding; "like," is still there.
    const [um] = ownCut("ai:um");
    const [i] = ownCut("ai:I");
    const existing = [{ startSec: um!.startSec - 0.03, endSec: um!.endSec + 0.03 }, i!];
    expect(applied(existing)).toEqual([
      { category: "hesitation", count: 1 },
      { category: "repeat", count: 1 },
    ]);
    // The same item from the seed and from a replay counts once; a partly cut item is not applied.
    const context = proposalOf(initialCleanupReview(), { ...EVIDENCE, existingDeleted: [um!, { startSec: 4.4, endSec: 4.5 }] }).context;
    expect(appliedCategoryRows([...AI_ITEMS, AI_ITEMS[0]!], context)).toEqual([{ category: "hesitation", count: 1 }]);
    const proposal = proposalOf(initialCleanupReview({ analysis: seed(true), subject: SUBJECT }), { ...EVIDENCE, existingDeleted: existing });
    expect(proposal.items.filter((item) => item.source === "ai").map((item) => item.id)).toEqual(["ai:like"]);
  });

  test("Astra 11: a cut made by hand is not counted as AI cleanup, even when it covers an item", () => {
    // The person deleted the whole first sentence, "um" inside it, and "like," with only its word bounds plus 60 ms.
    expect(applied([{ startSec: 0, endSec: 2.2 }])).toEqual([]);
    const [like] = ownCut("ai:like");
    expect(applied([{ startSec: like!.startSec - 0.06, endSec: like!.endSec }])).toEqual([]);
  });
});

describe("S3: a second request waits for the running analysis", () => {
  const busy = { code: "speech_cleanup_in_progress" };
  const harness = (answers: unknown[]) => {
    let clock = 0;
    const waits: number[] = [];
    let calls = 0;
    const request = async () => {
      const next = answers[Math.min(calls++, answers.length - 1)];
      if (next === busy) throw busy;
      return next as string;
    };
    const options = {
      inProgress: (error: unknown) => error === busy,
      retryDelayMs: () => 3_000,
      budgetMs: 20_000,
      now: () => clock,
      sleep: async (ms: number) => {
        waits.push(ms);
        clock += ms;
      },
    };
    return { run: () => pollWhileInProgress(request, options), waits, calls: () => calls };
  };

  test("polls past a second in-progress answer until the replay arrives", async () => {
    const h = harness([busy, busy, busy, "replayed"]);
    expect(await h.run()).toBe("replayed");
    expect(h.waits).toEqual([3_000, 3_000, 3_000]);
  });

  test("gives up at the budget with the in-progress refusal", async () => {
    const h = harness([busy]);
    await expect(h.run()).rejects.toBe(busy);
    expect(h.waits.reduce((sum, ms) => sum + ms, 0)).toBe(20_000);
  });

  test("any other failure is not retried", async () => {
    const other = new Error("transcript_not_ready");
    const h = { run: () => pollWhileInProgress(async () => { throw other; }, { inProgress: () => false, retryDelayMs: () => 1, budgetMs: 20_000, now: () => 0, sleep: async () => undefined }) };
    await expect(h.run()).rejects.toBe(other);
  });

  test("in-progress and transcript refusals keep their own reasons", () => {
    expect(run([{ type: "analyze-failed", failure: { reason: "busy" } }]).request).toEqual({ status: "failed", failure: { reason: "busy" } });
    expect(run([{ type: "analyze-failed", failure: { reason: "transcript" } }]).request).toEqual({ status: "failed", failure: { reason: "transcript" } });
  });
});

describe("S4: the bootstrap's evidence covers the clip plus a margin", () => {
  const coverage = { startSec: 40, endSec: 160 };

  test("a trim inside the margin stays measured; one past it does not", () => {
    expect(coversWindow(coverage, { startSec: 100, endSec: 120 })).toBe(true);
    expect(coversWindow(coverage, { startSec: 40, endSec: 160 })).toBe(true);
    expect(coversWindow(coverage, { startSec: 100, endSec: 180 })).toBe(false);
    expect(coversWindow(coverage, { startSec: 30, endSec: 120 })).toBe(false);
  });
});
