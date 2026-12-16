import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  clampClipTitle,
  clipSelectionEditorResultSchema,
  clipViewSchema,
  contentPackSchema,
  DEFAULT_CAPTION_PRESET,
  EDITOR_DOCUMENT_VERSION,
  normalizeTranscriptSliceForClip,
  studioEditsSchema,
  type ContentPack,
  type TranscriptUtterance,
} from "@narriflow/validators";
import { decodeClipEditorDocumentFromStorage } from "./clip-editor-document-codec";
import { encodeClipEditorDocumentForStorage } from "./clip-editor-document-persistence";
import {
  AUDIT_TEXT_MAX_BYTES,
  buildClipEditorRequest,
  buildSelectionAudit,
  clampAuditText,
  CLIP_EDITOR_REQUEST_VERSION,
  CLIP_SELECTION_SAFETY_CAP,
  ClipEditorRequestTooLarge,
  deliverMergedClips,
  editedClipToDetectedClip,
  CLIP_EDITOR_MERGE_POLICY,
  clipPassesDeliveryScreen,
  mergeEditedClips as mergeClips,
  validateClipEditorResponse,
  type ClipEditorAuditClip,
  type ClipEditorRawClip,
  type ClipEditorRequest,
  type ClipEditorStoredWindow,
} from "./clip-editor-pass";
import { buildClipSelectionPlan, type ParallelClipSelectionPlan } from "./clip-selection-plan";
import type { RawDetectedClip } from "./clip-selection-policy";
import { clipView } from "./integration-commands";

const pack = contentPackSchema.parse({ outputTypes: ["short_clip"], platformPlaybookVersion: "platform-playbook-v1" });

type Word = [word: string, startSec: number, endSec: number];

function utterance(index: number, words: Word[]): TranscriptUtterance {
  return {
    index,
    speaker: 0,
    speakerLabel: "Speaker 1",
    startSec: words[0]![1],
    endSec: words.at(-1)![2],
    text: words.map(([word]) => word).join(" "),
    confidence: null,
    words: words.map(([word, startSec, endSec]) => ({ word, startSec, endSec, confidence: null })),
  };
}

/** Sentence i speaks from 10i to 10i+9, so lines a..b last 10(b-a)+9 seconds with 1 s of silence around. */
function transcript(count: number): TranscriptUtterance[] {
  return Array.from({ length: count }, (_, i) => utterance(i, [[`Line${i}`, i * 10, i * 10 + 4], [`ends${i}.`, i * 10 + 5, i * 10 + 9]]));
}

function planOf(utterances = transcript(40), overrides: Partial<ContentPack> = {}): ParallelClipSelectionPlan {
  const sourceDurationSec = Math.ceil(utterances.at(-1)!.endSec) + 1;
  const plan = buildClipSelectionPlan({
    projectTitle: "Editor fixture",
    contentPack: { ...pack, ...overrides },
    sourceDurationSec,
    sourceProbeDurationSec: sourceDurationSec,
    utterances,
    fullText: "transcript",
    speakerCount: 1,
    sourceLanguageCode: "en",
    audienceDataLine: null,
  });
  if (plan.kind !== "selection") throw new Error("Expected a selection plan");
  return plan;
}

function seed(startSec: number, endSec: number, extra: Partial<RawDetectedClip> = {}): RawDetectedClip {
  return {
    startSec,
    endSec,
    title: "Proposed",
    hookText: "hook",
    payoffText: "payoff",
    reasoning: "Proposer reasoning",
    category: "insight",
    platformFit: ["tiktok"],
    hookStrength: 61,
    emotionalIntensity: 47,
    storyCompleteness: 73,
    ...extra,
  };
}

/** One raw candidate per [first line, last line] pair of the 40-line transcript. */
const lines = (...spans: [number, number][]): ClipEditorRawClip[] => spans.map(([a, b]) => ({ windowIndex: 0, clip: seed(a * 10, b * 10 + 9) }));

function requestFor(plan: ParallelClipSelectionPlan, rawClips: ClipEditorRawClip[]) {
  return buildClipEditorRequest({ plan, search: plan.searches[0]!, rawClips, projectTitle: "Editor fixture", sourceLanguageCode: "en" });
}

function pick(rank: number, candidateId: number, start: number, end: number, extra: Record<string, unknown> = {}) {
  return {
    rank,
    candidate_id: candidateId,
    start_sentence: start,
    end_sentence: end,
    payoff_sentence: end,
    hook_line: "hook line",
    why: "Why it works",
    title: "A title",
    hook_score: 80,
    completeness_score: 85,
    moment_score: 70,
    overall_score: 78,
    ...extra,
  };
}

function answer(request: ReturnType<typeof requestFor>, clips: unknown[], text = "A point") {
  return JSON.stringify({
    candidates: request.candidates.map(({ id }) => ({ candidate_id: id, point: text, flaw: "none", duplicate_of: 0, score: 70 })),
    clips,
  });
}

function windowFor(plan: ParallelClipSelectionPlan, overrides: Partial<ClipEditorStoredWindow> = {}): ClipEditorStoredWindow {
  return { sourceUtterances: plan.sourceUtterances, processingStartSec: null, processingEndSec: null, sourceEdgeSec: plan.sourceDurationSec, ...overrides };
}

/** Candidates 1..6 sit at lines 0-2, 4-6, 8-10, 12-14, 16-18 and 20-22. */
function standard(overrides: Partial<ContentPack> = {}) {
  const plan = planOf(transcript(40), overrides);
  const request = requestFor(plan, lines([0, 2], [4, 6], [8, 10], [12, 14], [16, 18], [20, 22]));
  return { plan, request };
}

function validated(plan: ParallelClipSelectionPlan, request: ReturnType<typeof requestFor>, clips: unknown[], overrides: Partial<ClipEditorStoredWindow> = {}) {
  const result = validateClipEditorResponse(answer(request, clips), request, plan, windowFor(plan, overrides));
  if (result.kind !== "valid") throw new Error(`Expected a valid answer, got ${result.reason}`);
  return result;
}

function audited(request: ReturnType<typeof requestFor>, result: ReturnType<typeof validated>) {
  return buildSelectionAudit({ request, result, clipLengthRanges: ["auto"], editor: { model: "editor-model", reasoningEffort: "low" }, proposer: { model: "proposer-model", tokensUsed: 10 } });
}

/** One row's accepted picks as clips, in its rank order. */
function mapped(audit: { clips: ClipEditorAuditClip[] }, request: ClipEditorRequest, plan: ParallelClipSelectionPlan) {
  return audit.clips.map((clip) => editedClipToDetectedClip(clip, request, plan));
}

describe("request", () => {
  test("writes each line with unrounded times and a short speaker label", () => {
    const utterances = transcript(40);
    utterances[1] = utterance(1, [["Precise", 10.1234567, 14], ["line.", 15, 19.7654321]]);
    const request = requestFor(planOf(utterances), lines([0, 2]));
    expect(request.userPrompt).toContain("#1 10.1234567-19.7654321 S1: Precise line.\n");
    expect(request.userPrompt).toContain("C1 | #0-#2 | 29 s | proposer scores: hook 61, story 73, emotion 47\nnote: Proposer reasoning\nopens: Line0 ends0.\nends: Line2 ends2.");
    expect(request.userPrompt).toContain("Video title: Editor fixture\nTitle language: en\nClips: Return the best valid cut for every distinct point that can coexist under What ships, regardless of score. The publication decision happens later.\n");
  });

  test("shows 120 s around each candidate, leaving a gap in ids between distant ones", () => {
    const request = requestFor(planOf(), lines([0, 2], [30, 32]));
    expect(request.contextIds).toEqual([...Array.from({ length: 15 }, (_, i) => i), ...Array.from({ length: 22 }, (_, i) => i + 18)]);
    expect(request.userPrompt).toContain("#14 140-149");
    expect(request.userPrompt).not.toContain("#15 150-159");
    expect(request.userPrompt).toContain("#18 180-189");
  });

  test("sorts candidates by time, numbers them and keeps each proposer window", () => {
    const request = requestFor(planOf(), [
      { windowIndex: 0, clip: seed(200, 229) },
      { windowIndex: 1, clip: seed(40, 69) },
      { windowIndex: 2, clip: seed(40, 59) },
    ]);
    expect(request.candidates.map((c) => [c.id, c.windowIndex, c.startSentence, c.endSentence])).toEqual([[1, 2, 4, 5], [2, 1, 4, 6], [3, 0, 20, 22]]);
  });

  test("states the length policy for Auto and for chosen lengths", () => {
    expect(requestFor(planOf(), lines([0, 2])).userPrompt).toContain("Clip length: Hard bounds 25–180 seconds. Choose the length the content needs.");
    expect(requestFor(planOf(transcript(40), { clipLengthRanges: ["30_to_59s"] }), lines([0, 2])).userPrompt)
      .toContain("Clip length: Hard bounds: at least 30 and under 60 seconds. Any other length is invalid. Choose the length the content needs.\n");
  });

  test("budgets output tokens from the candidates alone", () => {
    expect(requestFor(planOf(), lines([0, 2])).maxOutputTokens).toBe(6500);
    expect(requestFor(planOf(), lines([0, 2], [4, 6], [8, 10], [12, 14])).maxOutputTokens).toBe(7000);
    expect(requestFor(planOf(), Array.from({ length: 30 }, () => lines([0, 2])[0]!)).maxOutputTokens).toBe(20_000);
  });

  test("caps raw candidates at 200, counting the ones that would be dropped", () => {
    const plan = planOf();
    // Starts nearest line 6 and ends nearest line 5, so no sentence span is left.
    const inverted = { windowIndex: 0, clip: seed(59.6, 59.7) };
    const good = { windowIndex: 0, clip: seed(0, 29) };
    const request = requestFor(plan, [...Array(150).fill(good), ...Array(50).fill(inverted)]);
    expect(request.candidates).toHaveLength(150);
    expect(request.dropped).toHaveLength(50);
    expect(request.dropped[0]).toEqual({ rawStartSec: 59.6, rawEndSec: 59.7, reason: "invalid_span" });
    expect(() => requestFor(plan, [...Array(141).fill(good), ...Array(60).fill(inverted)])).toThrow(ClipEditorRequestTooLarge);
  });

  test("golden: the user prompt bytes are pinned for each request version", () => {
    const golden: Record<number, string> = {
      1: "19bd2913941345501536d8f86eef87b3f4a42d76bcba8c61f097e0f38e68ab44",
      2: "19bd2913941345501536d8f86eef87b3f4a42d76bcba8c61f097e0f38e68ab44",
      // v4.1-E changed only the template's "Clips:" line, so no sentence or candidate id changed meaning and the version
      // stayed 3; a capsule frozen under the v4.1 template fails `clipSelectionContractMatches` instead.
      3: "f65be326a5324634da3bb287305409a5ed718775dbec55ab9582a195952698db",
      // Version 4 changed only the length line of chosen clip lengths. Auto's bytes, pinned here, did not move.
      4: "f65be326a5324634da3bb287305409a5ed718775dbec55ab9582a195952698db",
      // Version 5 gave each family of lengths its own request. Auto's bytes did not move.
      5: "f65be326a5324634da3bb287305409a5ed718775dbec55ab9582a195952698db",
      // Version 6 gave chapters their own request. Auto's bytes did not move.
      6: "f65be326a5324634da3bb287305409a5ed718775dbec55ab9582a195952698db",
      // Version 7 gave each chapter length its own request. Auto's bytes did not move.
      7: "f65be326a5324634da3bb287305409a5ed718775dbec55ab9582a195952698db",
    };
    // One speaker turn, so the sentence splitter is part of what the golden pins.
    const turn = utterance(0, transcript(40).flatMap((u) => u.words.map((w): Word => [w.word, w.startSec, w.endSec])));
    const request = requestFor(planOf([turn]), lines([0, 2], [30, 32]));
    expect(
      createHash("sha256").update(request.userPrompt).digest("hex"),
      "The editor user prompt changed. Bump CLIP_EDITOR_REQUEST_VERSION if the request builder or the sentence splitter changed; for a template-only change, update this version's hash",
    ).toBe(golden[CLIP_EDITOR_REQUEST_VERSION]!);
  });
});

describe("envelope", () => {
  const { plan, request } = standard();
  const verdicts = request.candidates.map(({ id }) => ({ candidate_id: id, point: "p", flaw: "none", duplicate_of: 0, score: 70 }));
  const reasonFor = (content: string) => {
    const result = validateClipEditorResponse(content, request, plan, windowFor(plan));
    return result.kind === "invalid" ? result.reason : "valid";
  };

  test("rejects the whole answer when the verdicts or the shape are wrong", () => {
    expect(reasonFor("not json")).toBe("not_json");
    expect(reasonFor(JSON.stringify({ candidates: verdicts }))).toBe("invalid_envelope");
    expect(reasonFor(JSON.stringify([]))).toBe("invalid_envelope");
    expect(reasonFor(JSON.stringify({ candidates: verdicts.slice(1), clips: [] }))).toBe("invalid_verdicts");
    expect(reasonFor(JSON.stringify({ candidates: [verdicts[1], verdicts[0], ...verdicts.slice(2)], clips: [] }))).toBe("invalid_verdicts");
    expect(reasonFor(JSON.stringify({ candidates: [{ ...verdicts[0], flaw: "boring" }, ...verdicts.slice(1)], clips: [] }))).toBe("invalid_verdicts");
    expect(reasonFor(JSON.stringify({ candidates: verdicts, clips: [] }))).toBe("valid");
  });
});

describe("picks", () => {
  const good = pick(1, 1, 0, 2);

  /** A good first pick beside one bad second pick. */
  function second(bad: unknown, overrides: Partial<ClipEditorStoredWindow> = {}) {
    const { plan, request } = standard();
    const result = validated(plan, request, [good, bad], overrides);
    expect(result.clips.map((clip) => clip.candidateId)).toEqual([1]);
    expect(result.rejected).toHaveLength(1);
    return result.rejected[0]!;
  }

  test.each([
    ["invalid_item", "not an object"],
    ["invalid_span", pick(2, 99, 4, 6)],
    ["invalid_span", pick(2, 2, 6, 4)],
    ["invalid_span", pick(2, 2, 10, 12)],
    ["invalid_span", pick(2, 2, 4, 99)],
    ["invalid_rank_or_payoff", pick(2, 2, 4, 6, { payoff_sentence: undefined })],
    ["invalid_rank_or_payoff", pick(2, 2, 4, 6, { payoff_sentence: 7 })],
    ["same_candidate", pick(2, 1, 2, 5)],
    ["duration_out_of_bounds", pick(2, 2, 4, 5)],
    ["empty_title", pick(2, 2, 4, 6, { title: "   " })],
    ["empty_title", pick(2, 2, 4, 6, { title: undefined })],
    ["invalid_scores", pick(2, 2, 4, 6, { overall_score: 0 })],
    ["invalid_scores", pick(2, 2, 4, 6, { moment_score: 70.5 })],
  ])("drops a %s pick and ships its neighbour", (reason, bad) => {
    expect(second(bad).reason).toBe(reason as never);
  });

  test("drops a pick outside the source", () => {
    expect(second(pick(2, 6, 20, 22), { sourceEdgeSec: 200 }).reason).toBe("outside_source_window");
  });

  test("records what a rejected pick carried, and null for what it did not", () => {
    expect(second(null)).toEqual({ position: 2, editorRank: null, candidateId: null, reason: "invalid_item", durationSec: null });
    expect(second(pick(2, 2, 4, 5))).toEqual({ position: 2, editorRank: 2, candidateId: 2, reason: "duration_out_of_bounds", durationSec: 19 });
  });

  test("rejects a line range that no part of the editor saw", () => {
    const plan = planOf();
    const request = requestFor(plan, lines([0, 2], [30, 32]));
    const result = validated(plan, request, [good, pick(2, 2, 12, 30)]);
    expect(result.rejected.map((r) => r.reason)).toEqual(["crosses_unseen_transcript"]);
  });

  test("compares rank with the position in the answer, never with the sorted rank", () => {
    const { plan, request } = standard();
    const result = validated(plan, request, [good, pick(3, 2, 4, 6), pick(2, 3, 8, 10)]);
    expect(result.clips).toHaveLength(1);
    expect(result.rejected.map((r) => [r.position, r.editorRank, r.reason])).toEqual([[2, 3, "invalid_rank_or_payoff"], [3, 2, "invalid_rank_or_payoff"]]);
  });

  test("shortens a long title and keeps the pick", () => {
    const { plan, request } = standard();
    const result = validated(plan, request, [pick(1, 1, 0, 2, { title: "t".repeat(300) })]);
    expect(result.clips[0]!.title).toBe(`${"t".repeat(119)}…`);
    expect(clampClipTitle(`${"t".repeat(118)}😀tail`)).toBe(`${"t".repeat(118)}…`);
  });

  test("keeps overlapping alternates in the row and leaves their dedupe to the merge", () => {
    const { plan, request } = standard();
    // A shared payoff line, then 8 shared lines of 13.
    const samePayoff = validated(plan, request, [pick(1, 1, 0, 3), pick(2, 2, 3, 6, { payoff_sentence: 3 })]);
    expect(samePayoff.clips.map((clip) => clip.payoffSentence)).toEqual([3, 3]);
    const overlapping = validated(plan, request, [pick(1, 1, 0, 9), pick(2, 2, 2, 12)]);
    expect(overlapping.clips).toHaveLength(2);
    expect([...samePayoff.rejected, ...overlapping.rejected]).toEqual([]);
  });

  test("holds the hard duration bounds at both ends", () => {
    const { plan, request } = standard();
    const result = validated(plan, request, [good, pick(2, 4, 13, 14), pick(3, 3, 0, 19)]);
    expect(result.rejected.map((r) => [r.reason, r.durationSec])).toEqual([["duration_out_of_bounds", 19], ["duration_out_of_bounds", 199]]);
  });

  test("ships every valid pick: no count and no score floor in the row", () => {
    const { plan, request } = standard();
    const weak = (rank: number, candidate: number, start: number, end: number) => pick(rank, candidate, start, end, { overall_score: 20 });
    const result = validated(plan, request, [weak(1, 1, 0, 2), weak(2, 2, 4, 6), weak(3, 3, 8, 10), weak(4, 4, 12, 14), weak(5, 5, 16, 18), weak(6, 6, 20, 22)]);
    expect(result.clips.map((clip) => clip.candidateId)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(result.rejected).toEqual([]);
    expect(result.outcome).toBe("delivered");
  });

  test("ships two overlapping cuts that have their own payoffs", () => {
    const { plan, request } = standard();
    const result = validated(plan, request, [pick(1, 1, 0, 5), pick(2, 2, 3, 8)]);
    expect(result.clips).toHaveLength(2);
    expect(result.outcome).toBe("delivered");
  });

  test("tells an empty answer from one with no usable pick", () => {
    const { plan, request } = standard();
    expect(validateClipEditorResponse(answer(request, [pick(1, 99, 0, 2)]), request, plan, windowFor(plan))).toEqual({ kind: "invalid", reason: "no_valid_picks" });
    expect(validated(plan, request, [])).toMatchObject({ outcome: "no_valid_cuts", clips: [], rejected: [] });
  });

  test("renumbers after a reject and records a score inversion without dropping the pick", () => {
    const { plan, request } = standard();
    const result = validated(plan, request, [pick(1, 1, 0, 2, { overall_score: 70 }), pick(2, 99, 4, 6), pick(3, 3, 8, 10, { overall_score: 82 })]);
    expect(result.clips.map((c) => [c.rank, c.editorRank, c.scoreInversion])).toEqual([[1, 1, false], [2, 3, true]]);
  });

  test("falls back to the proposer reasoning and compares the hook line loosely", () => {
    const { plan, request } = standard();
    const result = validated(plan, request, [pick(1, 1, 0, 2, { why: "  ", hook_line: "line0, ENDS0" })]);
    expect(result.clips[0]).toMatchObject({ why: "Proposer reasoning", hookMatchesOpening: true });
  });
});

describe("stored window", () => {
  test("pads the judged amounts around free space", () => {
    const { plan, request } = standard();
    const result = validated(plan, request, [pick(1, 2, 4, 6)]);
    expect(result.clips[0]).toMatchObject({ startSec: 39.85, endSec: 69.25 });
  });

  test("hides ids outside a processing range and rejects them", () => {
    const plan = planOf(transcript(40), { processingStartSec: 100, processingEndSec: 300 });
    const request = requestFor(plan, lines([10, 12], [15, 17]));
    expect(request.userPrompt).not.toContain("#9 90-99");
    expect(request.userPrompt).not.toContain("#30 300-309");
    const window = { processingStartSec: 100, processingEndSec: 300 };
    expect(validated(plan, request, [pick(1, 1, 10, 12), pick(2, 2, 9, 17)], window).rejected.map((r) => r.reason)).toEqual(["invalid_span"]);
  });

  test("clamps a sentence 0.3 s over the range edge and rejects one 0.8 s over", () => {
    for (const [edge, kept] of [[100.3, true], [100.8, false]] as const) {
      const plan = planOf(transcript(40), { processingStartSec: edge });
      const request = requestFor(plan, lines([10, 12], [15, 17]));
      const result = validated(plan, request, [pick(1, 1, 10, 12), pick(2, 2, 15, 17)], { processingStartSec: edge });
      expect(result.clips.map((c) => c.candidateId)).toEqual(kept ? [1, 2] : [2]);
      if (kept) expect(result.clips[0]!.startSec).toBe(edge);
      else expect(result.rejected[0]!.reason).toBe("outside_source_window");
    }
  });

  test("does the same at the source edge", () => {
    for (const [edge, kept] of [[208.7, true], [208.2, false]] as const) {
      const { plan, request } = standard();
      const result = validated(plan, request, [pick(1, 6, 18, 20), pick(2, 2, 4, 6)], { sourceEdgeSec: edge });
      expect(result.clips.map((c) => c.candidateId)).toEqual(kept ? [6, 2] : [2]);
      if (kept) expect(result.clips[0]!.endSec).toBe(edge);
      else expect(result.rejected[0]!.reason).toBe("outside_source_window");
    }
  });

  /** A 28 s opener, two middle lines, then a closing sentence around the 100 s mark. */
  function closing(...closingWords: Word[]) {
    const plan = planOf([
      utterance(0, [["Opening", 0, 4], ["line.", 5, 28]]),
      utterance(1, [["Setup", 30, 40], ["here.", 41, 59]]),
      utterance(2, [["Middle", 60, 70], ["part.", 71, 89]]),
      utterance(3, closingWords),
    ]);
    const request = requestFor(plan, [{ windowIndex: 0, clip: seed(0, 28) }, { windowIndex: 0, clip: seed(30, closingWords.at(-1)![2]) }]);
    return { plan, request };
  }
  const survivor = (rank: number) => pick(rank, 1, 0, 0);

  test("rejects a pick that the source clamp takes below the minimum", () => {
    const plan = planOf([utterance(0, [["Opening", 0, 4], ["line.", 5, 28]]), utterance(1, [["Whole", 75.4, 80], ["story.", 81, 100.4]])]);
    const request = requestFor(plan, [{ windowIndex: 0, clip: seed(0, 28) }, { windowIndex: 0, clip: seed(75.4, 100.4) }]);
    const result = validated(plan, request, [pick(1, 2, 1, 1), survivor(2)], { sourceEdgeSec: 100 });
    expect(result.clips.map((c) => c.candidateId)).toEqual([1]);
    expect(result.rejected[0]).toMatchObject({ reason: "duration_out_of_bounds", durationSec: 24.6 });
  });

  test("rejects a payoff wholly past the edge, and keeps the same cut with an earlier payoff", () => {
    const { plan, request } = closing(["Done.", 100.05, 100.4]);
    const clipped = validated(plan, request, [pick(1, 2, 1, 3), survivor(2)], { sourceEdgeSec: 100 });
    expect(clipped.clips.map((c) => c.candidateId)).toEqual([1]);
    expect(clipped.rejected[0]!.reason).toBe("outside_source_window");
    const earlier = validated(plan, request, [pick(1, 2, 1, 3, { payoff_sentence: 2 }), survivor(2)], { sourceEdgeSec: 100 });
    expect(earlier.clips.map((c) => c.candidateId)).toEqual([2, 1]);
  });

  test("rejects a payoff clipped to a sliver although it overlaps the cut", () => {
    const sliver = closing(["Done.", 99.996, 100.3]);
    const result = validated(sliver.plan, sliver.request, [pick(1, 2, 1, 3), survivor(2)], { sourceEdgeSec: 100.0006 });
    expect(result.clips.map((c) => c.candidateId)).toEqual([1]);
    expect(result.rejected[0]!.reason).toBe("outside_source_window");

    const kept = closing(["Done.", 99.9, 100.3]);
    const accepted = validated(kept.plan, kept.request, [pick(1, 2, 1, 3)], { sourceEdgeSec: 100.0006 });
    expect(accepted.clips[0]!.endSec).toBe(100);
    expect(mapped(accepted, kept.request, kept.plan)[0]!.payoffText).toBe("Done.");
  });

  test("stores only the part of a payoff that the cut keeps", () => {
    const { plan, request } = closing(["All", 99.2, 99.9], ["done.", 99.996, 100.3]);
    const result = validated(plan, request, [pick(1, 2, 1, 3)], { sourceEdgeSec: 100.0006 });
    expect(mapped(result, request, plan)[0]!.payoffText).toBe("All");
  });

  function document(clip: { startSec: number; endSec: number; transcriptSlice: TranscriptUtterance[] }) {
    return {
      version: EDITOR_DOCUMENT_VERSION,
      clipStartSec: clip.startSec,
      clipEndSec: clip.endSec,
      captionPreset: DEFAULT_CAPTION_PRESET,
      transcriptSlice: clip.transcriptSlice,
      studioEdits: studioEditsSchema.parse(undefined),
      brollUrl: null,
      deletedRanges: [],
      sceneBlocks: [],
      censorSegments: [],
    };
  }

  test("rounds inward at a fractional probe edge, and the document codec accepts the cut", () => {
    const { plan, request } = closing(["Done.", 99.5, 100.3]);
    const result = validated(plan, request, [pick(1, 2, 1, 3)], { sourceEdgeSec: 100.0006 });
    expect(result.clips[0]!.endSec).toBe(100);
    const source = { durationSec: 100.0006, wholeSource: false };
    const [clip] = mapped(result, request, plan);
    expect(encodeClipEditorDocumentForStorage(document(clip!), source).endSec).toBe(100);
  });

  test("a payoff token that rounds onto the exclusive end is not in the slice, before or after storage", () => {
    const payoff = utterance(1, [["tail", 49.9996, 49.9996]]);
    const earlier = utterance(0, [["Kept", 0, 20], ["payoff.", 21, 49]]);
    expect(normalizeTranscriptSliceForClip([payoff], 0, 50)).toEqual([]);

    const slice = normalizeTranscriptSliceForClip([earlier, payoff], 0, 50);
    expect(slice.map((u) => u.text)).toEqual(["Kept payoff."]);
    const source = { durationSec: 60, wholeSource: false };
    const stored = encodeClipEditorDocumentForStorage(document({ startSec: 0, endSec: 50, transcriptSlice: slice }), source);
    expect(decodeClipEditorDocumentFromStorage(stored, source).transcriptSlice).toEqual(slice);
  });
});

describe("a closing line whose last words have no time", () => {
  /** Line 2 (20-29 s) ends on `lost` words at 29 s, and line 3 starts at that instant. */
  function cut(payoff: number, options: { lost?: string[]; after?: string; overrides?: Partial<ContentPack> } = {}) {
    const utterances = transcript(40), { lost = ["to", "be."], after = "ends3." } = options;
    utterances[2] = utterance(2, [["Line2", 20, 24], ["wherever", 25, 29], ...lost.map((word): Word => [word, 29, 29])]);
    utterances[3] = utterance(3, [["Line3", 29, 31], [after, 32, 34]]);
    const plan = planOf(utterances, options.overrides), request = requestFor(plan, lines([0, 2]));
    const clip = validated(plan, request, [pick(1, 1, 0, 2, { payoff_sentence: payoff })]).clips[0]!;
    return [clip.endSentence, clip.endSec, editedClipToDetectedClip(clip, request, plan).transcriptSlice.at(-1)!.text];
  }

  test("ends on the line before when that keeps the payoff", () => {
    expect(cut(1, { overrides: { clipLengthRanges: ["under_30s"] } })).toEqual([1, 19.25, "Line1 ends1."]);
  });

  test("ends on the next finished line when the payoff is the closing line", () => {
    expect(cut(2)).toEqual([3, 34.25, "Line3 ends3."]);
  });

  test("stays where the editor put it when no line close by ends whole", () => {
    // The next line is a question, and the one after it ends more than 10 s on.
    expect(cut(2, { after: "ends3?" })).toEqual([2, 29, "Line2 wherever"]);
    // 34 s is over the one chosen length.
    expect(cut(2, { overrides: { clipLengthRanges: ["under_30s"] } })).toEqual([2, 29, "Line2 wherever"]);
  });

  test("never ends on a broken-off line, or on one an edge would cut", () => {
    const utterances = transcript(40);
    utterances[1] = utterance(1, [["Line1", 10, 14], ["虽然成功了，", 15, 19]]);
    utterances[2] = utterance(2, [["Line2", 20, 24], ["wherever", 25, 29], ["be.", 29, 29]]);
    utterances[3] = utterance(3, [["Line3", 29, 31], ["「成功です．」", 32, 34]]);
    const plan = planOf(utterances), request = requestFor(plan, lines([0, 2])), picks = [pick(1, 1, 0, 2, { payoff_sentence: 1 })];
    expect(validated(plan, request, picks).clips[0]).toMatchObject({ endSentence: 3, endSec: 34.25 });
    expect(validated(plan, request, picks, { processingEndSec: 33.8 }).clips[0]).toMatchObject({ endSentence: 2, endSec: 29 });
    // Trailing off in full-width dots is no ending either.
    utterances[3] = utterance(3, [["Line3", 29, 31], ["「成功です．．．」", 32, 34]]);
    const trailing = planOf(utterances);
    expect(validated(trailing, requestFor(trailing, lines([0, 2])), picks).clips[0]).toMatchObject({ endSentence: 2, endSec: 29 });
  });

  test("never leaves its candidate behind", () => {
    const utterances = transcript(40);
    utterances[3] = utterance(3, [["Line3", 30, 34], ["wherever", 35, 39], ["be.", 39, 39]]);
    utterances[4] = utterance(4, [["Line4", 39, 41], ["ends4.", 42, 44]]);
    const plan = planOf(utterances), request = requestFor(plan, lines([3, 5]));
    // Line 2 would keep the payoff, but no line of the candidate.
    expect(validated(plan, request, [pick(1, 1, 0, 3, { payoff_sentence: 2 })]).clips[0]).toMatchObject({ endSentence: 4, endSec: 44.25 });
  });

  test("a closing word with no time is kept at the length limit, and the pre-roll makes room", () => {
    const last = (overrides: Partial<ContentPack>, from: number, to: number, endSec: number) => {
      const utterances = transcript(52);
      utterances[to] = utterance(to, [["At", to * 10, to * 10 + 4], ["last", to * 10 + 5, endSec], ["free.", endSec, endSec]]);
      utterances[to + 1] = utterance(to + 1, [[`Line${to + 1}`, endSec + 2, endSec + 4], ["on.", endSec + 5, endSec + 6]]);
      const plan = planOf(utterances, overrides), request = requestFor(plan, lines([from, to]));
      const clip = validated(plan, request, [pick(1, 1, from, to)]).clips[0]!;
      return [clip.startSec, clip.endSec, editedClipToDetectedClip(clip, request, plan).transcriptSlice.at(-1)!.text];
    };
    expect(last({ clipLengthRanges: ["3_to_5m"] }, 1, 30, 309.87)).toEqual([10, 309.999, "At last free."]);
    expect(last({ clipLengthRanges: ["under_30s"] }, 1, 3, 39.87)).toEqual([10, 39.999, "At last free."]);
    expect(last({}, 1, 18, 189.87)).toEqual([10, 190, "At last free."]);
  });

  test("never moves to a line that ends while someone else is talking", () => {
    const utterances = transcript(40);
    utterances[1] = utterance(1, [["It", 10, 14], ["worked.", 15, 27.5]]);
    utterances[2] = utterance(2, [["Then", 27, 27.8], ["we", 27.9, 29], ["left.", 29, 29]]);
    utterances[3] = utterance(3, [["That", 29, 31], ["worked.", 32, 34]]);
    const plan = planOf(utterances), request = requestFor(plan, lines([0, 2])), picks = [pick(1, 1, 0, 2, { payoff_sentence: 1 })];
    expect(validated(plan, request, picks).clips[0]).toMatchObject({ endSentence: 3, endSec: 34.25 });
  });

  test("never ends at the instant that silences the payoff's last word", () => {
    const ending = (overrides: Partial<ContentPack>, from: number, at: number, end = at + 3) => {
      const utterances = transcript(60), t = at * 10 + 10;
      utterances[at] = utterance(at, [["The", t, t + 1], ["verdict", t + 1, t + 3], ["was", t + 3, t + 6.5], ["guilty.", t + 6.5, t + 6.5]]);
      utterances[at + 1] = utterance(at + 1, [["Right.", t + 6, t + 6.5]]);
      utterances[at + 2] = utterance(at + 2, [["Exactly.", t + 6.8, t + 7.5]]);
      utterances[at + 3] = utterance(at + 3, [["Then", t + 7, t + 7.8], ["we", t + 7.9, t + 9], ["left.", t + 9, t + 9]]);
      utterances[at + 4] = utterance(at + 4, [["That", t + 9, t + 11], ["worked.", t + 12, t + 14]]);
      const plan = planOf(utterances, overrides), request = requestFor(plan, lines([from, at + 3]));
      const clip = validated(plan, request, [pick(1, 1, from, end, { payoff_sentence: at })]).clips[0]!;
      const slice = editedClipToDetectedClip(clip, request, plan).transcriptSlice;
      return [clip.endSentence, slice.some((line) => line.text === "The verdict was guilty.")];
    };
    expect(ending({ clipLengthRanges: ["3_to_5m"] }, 0, 17)).toEqual([17, true]);
    expect(ending({}, 0, 3)).toEqual([3, true]);
    // The editor can also choose that end itself.
    expect(ending({}, 0, 3, 4)).toEqual([3, true]);
  });

  test("refuses a cut whose payoff loses a word at the end of the processed part", () => {
    const ends = (lastWordSec: number, overrides = {}, words: Word[] = [["Nobody", 126, 127], ["survived.", lastWordSec, 129.35]]) => {
      const utterances = transcript(40);
      utterances[12] = utterance(12, words);
      const plan = planOf(utterances), request = requestFor(plan, lines([4, 6], [10, 12]));
      return validated(plan, request, [pick(1, 1, 4, 6), pick(2, 2, 10, 12)], { processingEndSec: 129, ...overrides });
    };
    expect(ends(129.05).rejected).toMatchObject([{ candidateId: 2, reason: "outside_source_window" }]);
    // The same when the video itself ends a moment later, inside that word.
    expect(ends(129.05, { sourceEdgeSec: 129.3 }).rejected).toMatchObject([{ candidateId: 2, reason: "outside_source_window" }]);
    // A full stop with a time of its own is never heard.
    expect(ends(0, {}, [["Nobody", 126, 127], ["survived", 127.2, 128.95], [".", 129.05, 129.35]]).clips).toHaveLength(2);
    // A word that is only shaved still tells the viewer the answer.
    expect(ends(128.5).clips.map((clip) => clip.endSec)).toEqual([69.25, 129]);
  });

  test("a tail of exactly a tenth of a second is enough, wherever the cut is in the video", () => {
    for (const first of [0, 4]) {
      const utterances = transcript(40), at = first * 10 + 29, to = first + 2;
      utterances[to] = utterance(to, [["They", at - 9, at], ["left.", at, at]]);
      utterances[to + 1] = utterance(to + 1, [["That", at + 0.14, at + 2], ["worked.", at + 3, at + 5]]);
      const plan = planOf(utterances), request = requestFor(plan, lines([first, to]));
      expect(validated(plan, request, [pick(1, 1, first, to)]).clips[0]).toMatchObject({ endSentence: to, endSec: at + 0.1 });
    }
  });

  test("a mark alone is never a lost word", () => {
    expect(cut(1, { lost: ["。"] })).toEqual([2, 29, "Line2 wherever"]);
  });
});

describe("chosen clip lengths", () => {
  type Ranges = ContentPack["clipLengthRanges"];
  /** One sentence over these seconds, with a second one long after it, picked whole. */
  function cut(clipLengthRanges: Ranges, startSec: number, endSec: number, overrides: Partial<ClipEditorStoredWindow> = {}) {
    const plan = planOf([utterance(0, [["Whole", startSec, startSec + 1], ["story.", startSec + 2, endSec]]), utterance(1, [["Later", 700, 710], ["on.", 711, 720]])], { clipLengthRanges });
    const request = requestFor(plan, [{ windowIndex: 0, clip: seed(startSec, endSec) }, { windowIndex: 0, clip: seed(700, 720) }]);
    const result = validateClipEditorResponse(answer(request, [pick(1, 1, 0, 0)]), request, plan, windowFor(plan, overrides));
    if (result.kind === "invalid") {
      expect(result.reason).toBe("no_valid_picks");
      return null;
    }
    const { startSec: from, endSec: to } = result.clips[0]!;
    return { startMs: Math.round(from * 1000), endMs: Math.round(to * 1000), lengthMs: Math.round(to * 1000) - Math.round(from * 1000) };
  }

  test.each([
    ["under_30s", 10_000, 29_999],
    ["30_to_59s", 30_000, 59_999],
    ["60_to_89s", 60_000, 89_999],
    ["90s_to_3m", 90_000, 180_000],
  ] as const)("%s takes %i to %i ms of speech, and its padding stays inside", (range, shortest, longest) => {
    for (const lengthMs of [shortest, shortest + 1, longest - 1, longest]) {
      const stored = cut([range], 100, (100_000 + lengthMs) / 1000)!;
      expect(stored.lengthMs).toBeGreaterThanOrEqual(lengthMs);
      expect(stored.lengthMs).toBeLessThanOrEqual(longest);
      // The speech itself is never cut.
      expect(stored.startMs).toBeLessThanOrEqual(100_000);
      expect(stored.endMs).toBeGreaterThanOrEqual(100_000 + lengthMs);
    }
    for (const lengthMs of [shortest - 1, longest + 1]) expect(cut([range], 100, (100_000 + lengthMs) / 1000)).toBeNull();
  });

  test("Auto refuses a cut that rounding takes past its limit, and keeps one at the limit", () => {
    expect(cut(["auto"], 64.0674996, 244.0675004)).toBeNull();
    expect(cut(["auto"], 64, 244)?.lengthMs).toBe(180_000);
  });

  test("a length is a difference of whole milliseconds, never a rounded difference of seconds", () => {
    // 10.00049 to 39.99951 is 29.99902 s, but the stored edges are 10.000 and 40.000: 30 s.
    expect(cut(["under_30s"], 10.00049, 39.99951)).toBeNull();
    expect(cut(["30_to_59s"], 10.00049, 39.99951)!.lengthMs).toBe(30_400);
    // 32.001 - 2.001 is a hair under 30 in floating point.
    expect(32.001 - 2.001).toBeLessThan(30);
    expect(cut(["under_30s"], 2.001, 32.001)).toBeNull();
    expect(cut(["30_to_59s"], 2.001, 32.001)!.lengthMs).toBe(30_400);
  });

  test("a span is measured after it is clamped to the source edge, rounded inward", () => {
    // 30.2 s of speech, of which 29.9 s exist.
    expect(cut(["under_30s"], 100, 130.2, { sourceEdgeSec: 129.9 })).toMatchObject({ endMs: 129_900 });
    expect(cut(["30_to_59s"], 100, 130.2, { sourceEdgeSec: 129.9 })).toBeNull();
    expect(cut(["under_30s"], 100, 130.2, { sourceEdgeSec: 129.9996 })).toMatchObject({ endMs: 129_999 });
    expect(cut(["under_30s"], 100, 130.2, { processingStartSec: 100.4 })).toMatchObject({ startMs: 100_400, lengthMs: 29_999 });
    // The tolerance past the edge is the one Auto has.
    expect(cut(["under_30s"], 100, 130.6, { sourceEdgeSec: 130 })).toBeNull();
  });

  test("a length in the gap between two chosen ranges is refused, and each range still takes its own", () => {
    const ranges: Ranges = ["under_30s", "60_to_89s"];
    expect(cut(ranges, 100, 120)).not.toBeNull();
    expect(cut(ranges, 100, 145)).toBeNull();
    expect(cut(ranges, 100, 170)).not.toBeNull();
    // Padding stops at the end of the speech's own interval, so it cannot leave it for the gap.
    expect(cut(ranges, 100, 129.9)!.lengthMs).toBe(29_999);
  });

  test("padding crosses the edge between two touching ranges, and stops at the edge when only one is chosen", () => {
    // 29.9 s of speech, 0.15 s of pre-roll and 0.25 s of tail.
    expect(cut(["under_30s", "30_to_59s"], 100, 129.9)).toEqual({ startMs: 99_850, endMs: 130_150, lengthMs: 30_300 });
    expect(cut(["under_30s", "30_to_59s"], 100, 130)!.lengthMs).toBe(30_400);
    // Over by 301 ms: all 250 ms of the tail go first, then 51 ms of the pre-roll.
    expect(cut(["under_30s"], 100, 129.9)).toEqual({ startMs: 99_901, endMs: 129_900, lengthMs: 29_999 });
    expect(cut(["under_30s"], 100, 129.7)).toEqual({ startMs: 99_850, endMs: 129_849, lengthMs: 29_999 });
  });

  test("rounding an edge never makes the cut's own first or last word look like a neighbour", () => {
    // The start rounds up past its own word and the end rounds down: the full padding is still there.
    expect(cut(["under_30s"], 100.0006, 120.0004)).toMatchObject({ startMs: 99_851, endMs: 120_250 });
  });

  test("any length the user chose scores 100 for duration; Auto keeps its curve", () => {
    const score = (clipLengthRanges: Ranges) => {
      const plan = planOf([utterance(0, [["Whole", 100, 101], ["story.", 102, 126]])], { clipLengthRanges });
      const request = requestFor(plan, [{ windowIndex: 0, clip: seed(100, 126) }]);
      return mapped(validated(plan, request, [pick(1, 1, 0, 0)]), request, plan)[0]!.durationOptimalityScore;
    };
    expect(score(["under_30s"])).toBe(100);
    expect(score(["auto"])).toBeLessThan(100);
  });
});

describe("audit", () => {
  test("clamps text by escaped bytes, not characters", () => {
    expect(clampAuditText("a".repeat(800))).toBe("a".repeat(800));
    expect(clampAuditText("经".repeat(400))).toBe("经".repeat(266));
    expect(clampAuditText("\u0001".repeat(200))).toBe("\u0001".repeat(133));
    expect(clampAuditText(`  ${"a".repeat(798)}😀  `)).toBe("a".repeat(798));
    for (const text of ["经".repeat(400), "\u0001".repeat(200), "😀".repeat(500), "\n\"\\".repeat(500), "\ud800".repeat(300)]) {
      const escaped = JSON.stringify(clampAuditText(text)).slice(1, -1);
      expect(new TextEncoder().encode(escaped).byteLength).toBeLessThanOrEqual(AUDIT_TEXT_MAX_BYTES);
    }
  });

  test.each([
    ["control characters", "\u0001"],
    ["CJK text", "经"],
  ])("stays under 1 MiB at every limit, filled with %s", (_, character) => {
    const text = character.repeat(2000);
    // 200 sentences of 29 s each, one candidate and one pick per sentence.
    const utterances = Array.from({ length: 200 }, (_, i) => utterance(i, [["Long", i * 30, i * 30 + 10], ["line.", i * 30 + 11, i * 30 + 29]]));
    const plan = planOf(utterances);
    const request = requestFor(plan, utterances.map((u) => ({ windowIndex: 0, clip: seed(u.startSec, u.endSec, { title: text, reasoning: text }) })));
    // A row ships at most one clip per candidate: every one of them here.
    const accepted = Array.from({ length: 200 }, (_, i) => pick(i + 1, i + 1, i, i, { title: text, why: text }));
    const invalid = Array.from({ length: 100 }, (_, i) => pick(i + 201, 999_999, 0, 0, { title: text, why: text }));
    const result = validateClipEditorResponse(answer(request, [...accepted, ...invalid], text), request, plan, windowFor(plan));
    if (result.kind !== "valid") throw new Error(result.reason);
    const audit = audited(request, result);
    expect([audit.candidates.length, audit.verdicts.length, audit.clips.length, audit.rejected.length]).toEqual([200, 200, 200, 100]);
    const object = clipSelectionEditorResultSchema.parse({
      version: 1,
      parentId: "00000000-0000-4000-8000-000000000000",
      parentGeneration: 1,
      selectionHash: "a".repeat(64),
      windowIndex: 11,
      proposerResultHash: "b".repeat(64),
      requestVersion: CLIP_EDITOR_REQUEST_VERSION,
      inputTokens: 1,
      outputTokens: 1,
      tokensUsed: 2,
      providerRequestId: "r".repeat(160),
      audit,
    });
    expect(new TextEncoder().encode(JSON.stringify(object)).byteLength).toBeLessThan(1_048_576);
  });

  test("truncates only the reject list", () => {
    const { plan, request } = standard();
    const result = validated(plan, request, [pick(1, 1, 0, 2), ...Array.from({ length: 150 }, (_, i) => pick(i + 2, 99, 0, 2))]);
    const audit = audited(request, result);
    expect(audit.clips).toHaveLength(1);
    expect(audit.delivered).toBe(1);
    expect(audit.rejected).toHaveLength(100);
    expect(audit.rejected.at(-1)!.position).toBe(101);
    expect(audit.rejectedTotal).toBe(150);
    expect(audit.verdicts.map((v) => v.candidateId)).toEqual(request.candidates.map((c) => c.id));
    expect(audit).toMatchObject({ promptVersion: "v4.1-E", outcome: "delivered", contextSec: 120, clipLengthRanges: ["auto"] });
    expect(audit).not.toHaveProperty("requested");
  });
});

describe("mapping", () => {
  const enriched: ClipEditorRawClip[] = [
    {
      windowIndex: 0,
      clip: seed(0, 29, {
        brollCues: [
          { atSec: 5, query: "before the cut", reason: "r" },
          { atSec: 25, query: "inside the cut", reason: "r" },
        ],
        emphasisWords: ["Line1"],
      }),
    },
    ...lines([4, 6]),
  ];

  test("puts editor scores, seed facts and rebased cues on the clip, in rank order", () => {
    const plan = planOf();
    const request = requestFor(plan, enriched);
    const result = validated(plan, request, [pick(1, 2, 4, 6, { overall_score: 83 }), pick(2, 1, 1, 3, { title: "Second", why: "Because" })]);
    const clips = mapped(audited(request, result), request, plan);
    expect(clips.map((c) => c.viralityScore)).toEqual([83, 78]);
    expect(clips[1]).toMatchObject({
      startSec: 9.85,
      endSec: 39.25,
      title: "Second",
      reasoning: "Because",
      hookText: "Line1 ends1.",
      payoffText: "Line3 ends3.",
      hookStrengthScore: 80,
      storyCompletenessScore: 85,
      emotionalIntensityScore: 47,
      durationOptimalityScore: 95,
      tiktokScore: 88,
      youtubeScore: 78,
      instagramScore: 88,
      category: "insight",
      platformFit: ["tiktok"],
      emphasisWords: ["Line1"],
    });
    // The start moved 9.85 s past the seed's: the 5 s cue is gone, the 25 s one moves with the footage.
    expect(clips[1]!.brollCues).toHaveLength(1);
    expect(clips[1]!.brollCues![0]).toMatchObject({ query: "inside the cut", reason: "r" });
    expect(clips[1]!.brollCues![0]!.atSec).toBeCloseTo(15.15, 9);
    expect(clips[1]!.transcriptSlice).toEqual(normalizeTranscriptSliceForClip(plan.sourceUtterances, 9.85, 39.25));
    expect(clips[1]!.payoffText).toBe(clips[1]!.transcriptSlice.at(-1)!.text);
    expect(clips[1]!.hookText).toBe(clips[1]!.transcriptSlice[0]!.text);
  });

  test("gives a clip view that parses, with the editor's scores beside the computed ones", () => {
    const plan = planOf();
    const request = requestFor(plan, enriched);
    const result = validated(plan, request, [pick(1, 2, 4, 6, { overall_score: 83 })]);
    const [clip] = mapped(audited(request, result), request, plan);
    const id = "00000000-0000-4000-8000-0000000000c1";
    const facts = {
      ...clip!, id, projectId: id, editorRevision: 0, status: "detected" as const, durationSec: clip!.endSec - clip!.startSec,
      hasPreview: false, transcriptExcerpt: undefined,
    };
    const view = clipViewSchema.parse(clipView(facts as unknown as Parameters<typeof clipView>[0], "https://app.narriflow.example"));
    expect(view.scores).toEqual({
      virality: 83,
      hookStrength: clip!.hookStrengthScore,
      emotionalIntensity: clip!.emotionalIntensityScore,
      storyCompleteness: clip!.storyCompletenessScore,
      pacing: clip!.pacingScore,
      durationOptimality: clip!.durationOptimalityScore,
    });
  });

  test("tests cue edges on unrounded source time", () => {
    // The pick below is stored as [9.85, 39.25); its seed starts at 0.
    const cue = (atSec: number) => ({ atSec, query: String(atSec), reason: "r" });
    const edges: ClipEditorRawClip[] = [
      { windowIndex: 0, clip: seed(0, 29, { brollCues: [cue(9.8496), cue(9.85), cue(39.2496), cue(39.25)] }) },
      ...lines([4, 6]),
    ];
    const plan = planOf();
    const request = requestFor(plan, edges);
    const result = validated(plan, request, [pick(1, 1, 1, 3)]);
    const [clip] = mapped(audited(request, result), request, plan);
    expect(clip).toMatchObject({ startSec: 9.85, endSec: 39.25 });
    expect(clip!.brollCues!.map((c) => c.query)).toEqual(["9.85", "39.2496"]);
    expect(clip!.brollCues![1]!.atSec).toBeLessThan(clip!.endSec - clip!.startSec);
  });

  test("reads the hook from the stored slice when the first sentence is clipped away", () => {
    const plan = planOf([utterance(0, [["Sliver.", 9.7, 10.005]]), utterance(1, [["Real", 11, 20], ["opening.", 21, 45]])], { processingStartSec: 10 });
    const request = requestFor(plan, [{ windowIndex: 0, clip: seed(10, 45) }]);
    const result = validated(plan, request, [pick(1, 1, 0, 1)], { processingStartSec: 10 });
    expect(mapped(result, request, plan)[0]!.hookText).toBe("Real opening.");
  });

  test("throws on an audit that does not match the request", () => {
    const { plan, request } = standard();
    const [clip] = validated(plan, request, [pick(1, 1, 0, 2)]).clips;
    expect(() => editedClipToDetectedClip({ ...clip!, candidateId: 99 }, request, plan)).toThrow("does not have");
    expect(() => editedClipToDetectedClip({ ...clip!, payoffSentence: 99 }, request, plan)).toThrow("does not have");
    expect(() => editedClipToDetectedClip({ ...clip!, endSec: 15 }, request, plan)).toThrow("no payoff text");
  });
});

describe("merge", () => {
  const mergeEditedClips = (rows: Parameters<typeof mergeClips>[0], clipLengthRanges: ContentPack["clipLengthRanges"] = ["auto"]) => mergeClips(rows, { clipLengthRanges });
  /** A row's accepted clip over lines a..b, stored as 10a .. 10b+9: lines 0..2 run 29 s, 0..3 run 39 s. */
  function kept(rank: number, overallScore: number, [start, end]: [number, number], extra: Partial<ClipEditorAuditClip> = {}): ClipEditorAuditClip {
    return { rank, editorRank: rank, candidateId: rank, startSentence: start, endSentence: end, payoffSentence: end, startSec: start * 10, endSec: end * 10 + 9,
      title: `Clip ${rank}`, why: "Why", hookScore: 80, completenessScore: 80, momentScore: 80, overallScore, hookMatchesOpening: true, scoreInversion: false, ...extra };
  }
  const row = (windowIndex: number, ...clips: ClipEditorAuditClip[]) => ({ windowIndex, pass: 0, audit: { clips } });
  const passRow = (pass: number, windowIndex: number, ...clips: ClipEditorAuditClip[]) => ({ windowIndex, pass, audit: { clips } });
  const shape = (merge: ReturnType<typeof mergeEditedClips>) => merge.clips.map((item) => [item.rank, item.windowIndex, item.clip.rank, item.clip.overallScore]);

  test("sorts by score, then window, then the row's rank, and renumbers 1..n", () => {
    const merge = mergeEditedClips([
      row(1, kept(1, 80, [40, 43]), kept(2, 90, [50, 53])),
      row(0, kept(1, 80, [0, 3]), kept(2, 80, [10, 13]), kept(3, 85, [20, 23])),
    ]);
    expect(shape(merge)).toEqual([[1, 1, 2, 90], [2, 0, 3, 85], [3, 0, 1, 80], [4, 0, 2, 80], [5, 1, 1, 80]]);
    expect(merge.rejected).toEqual([]);
  });

  test("equal long cuts go by completeness, and short ones keep their order", () => {
    // Lines 0..19 store as 199 s, 1..20 too; lines 30..33 as 39 s.
    const long = mergeEditedClips([passRow(0, 0, kept(1, 88, [0, 19], { completenessScore: 88 })), passRow(1, 0, kept(1, 88, [1, 20], { completenessScore: 90 }))]);
    expect(long.clips.map(({ pass }) => pass)).toEqual([1]);
    expect(long.rejected.map(({ pass, reason }) => [pass, reason])).toEqual([[0, "near_duplicate"]]);
    // The score still comes first.
    expect(mergeEditedClips([passRow(0, 0, kept(1, 89, [0, 19], { completenessScore: 70 })), passRow(1, 0, kept(1, 88, [1, 20], { completenessScore: 90 }))]).clips.map(({ pass }) => pass)).toEqual([0]);
    const short = mergeEditedClips([passRow(0, 0, kept(1, 88, [30, 33], { completenessScore: 70 })), passRow(1, 0, kept(1, 88, [40, 43], { completenessScore: 90 }))]);
    expect(short.clips.map(({ pass }) => pass)).toEqual([0, 1]);
  });

  test("a single row passes through the same merge", () => {
    const merge = mergeEditedClips([row(0, kept(1, 88, [0, 3]), kept(2, 92, [10, 13]))]);
    expect(shape(merge)).toEqual([[1, 0, 2, 92], [2, 0, 1, 88]]);
    expect(mergeEditedClips([])).toEqual({ clips: [], rejected: [], screened: 0 });
    expect(mergeEditedClips([row(0), row(1)])).toEqual({ clips: [], rejected: [], screened: 0 });
  });

  test("drops a cross-window repeat of a kept clip's payoff line or lines, and keeps the higher-scored one", () => {
    // Lines 60..64 sit in the 120 s both windows read. Candidate ids are per row, so equal ids are not a repeat.
    const merge = mergeEditedClips([
      row(0, kept(1, 85, [60, 64])),
      row(1, kept(1, 90, [58, 64]), kept(2, 80, [59, 65]), kept(3, 78, [62, 67]), kept(4, 76, [80, 83], { candidateId: 1 })),
    ]);
    expect(shape(merge)).toEqual([[1, 1, 1, 90], [2, 1, 3, 78], [3, 1, 4, 76]]);
    expect(merge.rejected.map((r) => [r.windowIndex, r.rank, r.reason])).toEqual([[0, 1, "same_payoff_line"], [1, 2, "near_duplicate"]]);
  });

  test("keeps an IoU of 0.60 across windows and drops one above it", () => {
    const atLimit = mergeEditedClips([row(0, kept(1, 90, [0, 3])), row(1, kept(1, 80, [1, 4]))]);
    expect(atLimit.clips).toHaveLength(2);
    const above = mergeEditedClips([row(0, kept(1, 90, [0, 9])), row(1, kept(1, 80, [2, 12]))]);
    expect(above.rejected.map((r) => r.reason)).toEqual(["near_duplicate"]);
  });

  test("60 is kept and 59 is dropped at any rank and length", () => {
    expect(CLIP_EDITOR_MERGE_POLICY).toEqual({ floorAfter: 0, scoreFloor: 60 });
    // Lines a..a+2 store as 29 s, a..a+3 as 39 s.
    const merge = mergeEditedClips([row(0, kept(1, 90, [0, 3]), kept(2, 60, [30, 32]), kept(3, 59, [40, 43]))]);
    expect(shape(merge)).toEqual([[1, 0, 1, 90], [2, 0, 2, 60]]);
    expect(merge.rejected.map((r) => [r.overallScore, r.reason])).toEqual([[59, "below_score_floor"]]);
  });

  test("Auto: when the floor drops everything, the best screened cut ships alone and is not counted as rejected", () => {
    const merge = mergeEditedClips([
      row(0, kept(1, 50, [0, 3]), kept(2, 59, [10, 13], { hookScore: 39 })),
      row(1, kept(1, 55, [40, 43]), kept(2, 55, [50, 53])),
    ]);
    expect(merge.screened).toBe(1);
    expect(shape(merge)).toEqual([[1, 1, 1, 55]]);
    expect(merge.rejected.map((r) => [r.overallScore, r.reason])).toEqual([[55, "below_score_floor"], [50, "below_score_floor"]]);
    // It has nothing to spare, whatever the limit.
    expect(deliverMergedClips(merge.clips, { maxClips: 10, clipLengthRanges: ["auto"] })).toEqual({ delivered: merge.clips, spares: [] });
    // Nothing passes the screen: no clip at all.
    expect(mergeEditedClips([row(0, kept(1, 90, [0, 3], { hookScore: 39 }))])).toEqual({ clips: [], rejected: [], screened: 1 });
  });

  test("the floor applies to every clip under the default policy", () => {
    const rows = [row(0, kept(1, 72, [0, 3]), kept(2, 61, [10, 13])), row(1, kept(1, 59, [40, 43]), kept(2, 66, [50, 53]))];
    const merge = mergeEditedClips(rows);
    expect(merge.clips.map((item) => item.clip.overallScore)).toEqual([72, 66, 61]);
    expect(merge.rejected.map((r) => [r.overallScore, r.reason])).toEqual([[59, "below_score_floor"]]);
  });

  test("a full list still reports a repeat and a below-floor cut by their own reasons", () => {
    const full = Array.from({ length: CLIP_SELECTION_SAFETY_CAP }, (_, i) => kept(i + 1, 90, [i * 5, i * 5 + 3]));
    const merge = mergeEditedClips([row(0, ...full), row(1, kept(1, 89, [1, 3]), kept(2, 59, [600, 603]), kept(3, 90, [700, 703]))]);
    expect(merge.clips).toHaveLength(CLIP_SELECTION_SAFETY_CAP);
    expect(merge.rejected.map((r) => [r.windowIndex, r.rank, r.reason])).toEqual([[1, 3, "over_safety_cap"], [1, 1, "same_payoff_line"], [1, 2, "below_score_floor"]]);
  });

  test("across passes, equal score and window fall to the row's rank, then to the earlier pass", () => {
    const merge = mergeEditedClips([
      passRow(2, 0, kept(1, 80, [0, 3]), kept(2, 80, [10, 13])),
      passRow(0, 0, kept(1, 80, [20, 23]), kept(2, 80, [30, 33])),
      passRow(1, 0, kept(1, 80, [40, 43])),
    ]);
    expect(merge.clips.map((item) => [item.pass, item.clip.rank, item.clip.startSentence])).toEqual([[0, 1, 20], [1, 1, 40], [2, 1, 0], [0, 2, 30], [2, 2, 10]]);
  });

  test("dedupes across passes by payoff line and by more than 60% overlap, keeping the higher-scored or earlier pass", () => {
    const merge = mergeEditedClips([
      passRow(1, 0, kept(1, 80, [0, 4]), kept(2, 75, [20, 29])),
      passRow(0, 0, kept(1, 80, [1, 4]), kept(2, 70, [21, 30])),
      passRow(3, 0, kept(1, 90, [40, 44])),
      passRow(4, 0, kept(1, 85, [41, 45], { payoffSentence: 44 })),
    ]);
    // Pass 0's 1..4 and pass 1's 0..4 share payoff 4 at an equal score and rank: pass 0 wins. 21..30 and 20..29 share 9 of 11 lines.
    expect(merge.clips.map((item) => [item.pass, item.clip.startSentence])).toEqual([[3, 40], [0, 1], [1, 20]]);
    expect(merge.rejected.map((r) => [r.pass, r.reason])).toEqual([[4, "same_payoff_line"], [1, "same_payoff_line"], [0, "near_duplicate"]]);
  });

  test(`five passes share the cap of ${CLIP_SELECTION_SAFETY_CAP}`, () => {
    const rows = Array.from({ length: 5 }, (_, pass) => passRow(pass, 0, ...Array.from({ length: 25 }, (_, i) => kept(i + 1, 90, [(pass * 25 + i) * 5, (pass * 25 + i) * 5 + 3]))));
    const merge = mergeEditedClips(rows);
    expect(merge.clips).toHaveLength(CLIP_SELECTION_SAFETY_CAP);
    expect(merge.rejected.map((r) => r.reason)).toEqual(Array(25).fill("over_safety_cap"));
    // Equal scores in one window sort by row rank before pass, so every pass loses its ranks 21..25.
    expect(merge.rejected.map((r) => [r.rank, r.pass])).toEqual([21, 22, 23, 24, 25].flatMap((rank) => [0, 1, 2, 3, 4].map((pass) => [rank, pass])));
  });

  describe("E's delivery screen", () => {
    test("a cut whose hook scored under 40 or whose completeness scored under 60 never ships, whatever its overall score", () => {
      const merge = mergeEditedClips([row(0,
        kept(1, 90, [0, 3], { hookScore: 39 }), kept(2, 90, [10, 13], { hookScore: 40 }),
        kept(3, 90, [20, 23], { completenessScore: 59 }), kept(4, 90, [30, 33], { completenessScore: 60 }))]);
      expect(merge.clips.map((item) => item.clip.rank)).toEqual([2, 4]);
      expect(merge.screened).toBe(2);
      expect(merge.rejected).toEqual([]);
      expect([clipPassesDeliveryScreen({ hookScore: 40, completenessScore: 60 }), clipPassesDeliveryScreen({ hookScore: 39, completenessScore: 100 }),
        clipPassesDeliveryScreen({ hookScore: 100, completenessScore: 59 })]).toEqual([true, false, false]);
    });

    test("a screened cut never suppresses an alternate, and the kept cuts keep their row ranks", () => {
      // Rank 1 scores higher and shares rank 2's payoff line, but its completeness is 59.
      const merge = mergeEditedClips([row(0, kept(1, 95, [0, 4], { completenessScore: 59 }), kept(2, 70, [2, 4]))]);
      expect(merge.clips.map((item) => [item.rank, item.clip.rank, item.clip.overallScore])).toEqual([[1, 2, 70]]);
      expect(merge.rejected).toEqual([]);
      const weakHook = mergeEditedClips([row(0, kept(1, 95, [0, 9], { hookScore: 39 }), kept(2, 61, [1, 9]))]);
      expect(weakHook.clips.map((item) => item.clip.rank)).toEqual([2]);
    });
  });

  describe("a pair with a cut over three minutes", () => {
    /** A cut of these stored milliseconds. Its lines are its own, so nothing but time can make it a repeat. */
    const cut = (rank: number, startMs: number, lengthMs: number, extra: Partial<ClipEditorAuditClip> = {}) =>
      kept(rank, 100 - rank, [rank * 1000, rank * 1000], { startSec: startMs / 1000, endSec: (startMs + lengthMs) / 1000, ...extra });
    /** Whether the second, lower-scored cut ships beside the first, whichever of the two is longer. */
    const both = (left: [number, number], right: [number, number]) => {
      const merges = [mergeEditedClips([row(0, cut(1, ...left)), row(1, cut(2, ...right))]), mergeEditedClips([row(0, cut(1, ...right)), row(1, cut(2, ...left))])];
      for (const { clips, rejected } of merges) expect(rejected.map((item) => item.reason)).toEqual(clips.length === 2 ? [] : ["near_duplicate"]);
      expect(merges[0]!.clips.length).toBe(merges[1]!.clips.length);
      return merges[0]!.clips.length === 2;
    };

    test("a cut wholly inside another ships up to half its length, and not 1 ms over", () => {
      expect(both([1_000_000, 600_000], [1_100_000, 300_000])).toBe(true);
      expect(both([1_000_000, 600_000], [1_100_000, 300_001])).toBe(false);
      expect(both([1_000_000, 599_999], [1_100_000, 300_000])).toBe(false);
      // On a shared edge it is still inside; 1 ms outside it is not.
      expect(both([1_000_000, 600_000], [1_000_000, 300_000])).toBe(true);
      expect(both([1_000_000, 600_000], [1_300_000, 300_000])).toBe(true);
      expect(both([1_000_000, 600_000], [1_300_001, 300_000])).toBe(false);
      // A short clip inside a long one follows the same rule.
      expect(both([1_000_000, 200_000], [1_050_000, 100_000])).toBe(true);
      expect(both([1_000_000, 200_000], [1_050_000, 100_001])).toBe(false);
      expect(both([1_000_000, 300_000], [1_000_000, 300_000])).toBe(false);
    });

    test("cuts that cross may share a quarter of the shorter one, and not 1 ms over", () => {
      expect(both([1_000_000, 600_000], [1_500_000, 400_000])).toBe(true);
      expect(both([1_000_000, 600_000], [1_499_999, 400_000])).toBe(false);
      expect(both([1_000_000, 300_000], [1_275_000, 100_000])).toBe(true);
      expect(both([1_000_000, 300_000], [1_274_999, 100_000])).toBe(false);
      expect(both([1_000_000, 600_000], [1_600_000, 600_000])).toBe(true);
    });

    test("a chapter follows the same rule against a short clip and a long one", () => {
      // A short clip inside a chapter ships beside it, whichever scores higher.
      expect(both([1_000_000, 900_000], [1_400_000, 45_000])).toBe(true);
      // A long cut of 4:10 inside a chapter, at half its length and 1 ms over.
      expect(both([1_000_000, 500_000], [1_100_000, 250_000])).toBe(true);
      expect(both([1_000_000, 499_999], [1_100_000, 250_000])).toBe(false);
      // A long cut of 4:00 across a chapter's end, sharing a quarter of itself and 1 ms over.
      expect(both([1_000_000, 900_000], [1_840_000, 240_000])).toBe(true);
      expect(both([1_000_000, 900_000], [1_839_999, 240_000])).toBe(false);
    });

    test("payoff lines are not compared, and shared lines decide only between two cuts of three minutes or less", () => {
      const shared = { startSentence: 10, endSentence: 40, payoffSentence: 40 };
      const clips = (left: [number, number], right: [number, number]) => mergeEditedClips([row(0, cut(1, ...left, shared), cut(2, ...right, shared))]).rejected.map((item) => item.reason);
      // The same payoff line, but the short one is half of the long one and inside it.
      expect(clips([1_000_000, 360_000], [1_180_000, 180_000])).toEqual([]);
      // At exactly three minutes both are short, so the payoff line decides.
      expect(clips([1_000_000, 180_000], [1_170_000, 180_000])).toEqual(["same_payoff_line"]);
      // Auto's limit is checked before rounding, so it can store a millisecond more. Such a clip keeps the short rule.
      expect(clips([10_000, 180_001], [99_850, 59_400])).toEqual(["same_payoff_line"]);
      expect(clips([1_000_000, 180_002], [1_170_000, 180_000])).toEqual([]);
      expect(clips([1_000_000, 185_000], [1_010_000, 170_000])).toEqual(["near_duplicate"]);
    });

    test("one kept clip of each family is enough to reject: every kept clip is compared by its own pair", () => {
      const merge = mergeEditedClips([row(0, cut(1, 1_000_000, 600_000), cut(2, 1_100_000, 100_000, { payoffSentence: 7 }), cut(3, 1_150_000, 100_000, { payoffSentence: 7 }), cut(4, 1_550_000, 100_000))]);
      expect(merge.clips.map((item) => item.clip.rank)).toEqual([1, 2]);
      expect(merge.rejected.map((item) => [item.rank, item.reason])).toEqual([[3, "same_payoff_line"], [4, "near_duplicate"]]);
    });
  });

  describe("every chosen length gets a clip", () => {
    /** A cut on lines of its own, so only its time can make it a repeat. Times in seconds. */
    const cut = (rank: number, overallScore: number, startSec: number, lengthSec: number, extra: Partial<ClipEditorAuditClip> = {}) =>
      kept(rank, overallScore, [rank * 1000, rank * 1000], { startSec, endSec: startSec + lengthSec, ...extra });
    const failed = { completenessScore: 59 };
    /** The row ranks kept, in merged order, then the rejected ones with their reasons, then how many the screen removed. */
    const run = (ranges: ContentPack["clipLengthRanges"], ...clips: ClipEditorAuditClip[]) => {
      const merge = mergeEditedClips([row(0, ...clips)], ranges);
      expect(merge.clips.map((item) => item.rank)).toEqual(merge.clips.map((_, index) => index + 1));
      return [merge.clips.map((item) => item.clip.rank), merge.rejected.map((item) => [item.rank, item.reason]), merge.screened];
    };
    const both: ContentPack["clipLengthRanges"] = ["5_to_10m", "10_to_15m"];
    // The live run of 2026-12-16: the only clip of 10 to 15 minutes overlapped a better one of 5 to 10.
    const live = [cut(1, 84, 83, 433), cut(2, 78, 1735, 377), cut(3, 75, 1735, 655)];

    test("the only clip of a length ships beside the better one it overlaps, and nothing kept is dropped for it", () => {
      expect(run(both, ...live)).toEqual([[1, 2, 3], [], 0]);
      expect(run(both, live[1]!, live[2]!)).toEqual([[2, 3], [], 0]);
      // Its place is by score, not at the end.
      expect(run(both, ...live, cut(4, 70, 3000, 400))).toEqual([[1, 2, 3, 4], [], 0]);
    });

    test("a length that has a clip gets no second one past the normal rules", () => {
      expect(run(both, ...live, cut(4, 60, 3000, 700))).toEqual([[1, 2, 4], [[3, "near_duplicate"]], 0]);
      expect(run(["5_to_10m"], ...live)).toEqual([[1, 2], [[3, "near_duplicate"]], 0]);
    });

    test("of cuts at 60 that all repeat kept ones, the best is taken", () => {
      expect(run(both, cut(1, 90, 1000, 400), cut(2, 85, 3000, 400), cut(3, 70, 1000, 700), cut(4, 80, 3000, 700))).toEqual([[1, 2, 4], [[3, "near_duplicate"]], 0]);
    });

    test("a cut at 60 that overlaps comes before a weaker one that does not", () => {
      expect(run(both, cut(1, 90, 1000, 400), cut(2, 60, 1000, 700), cut(3, 59, 3000, 700))).toEqual([[1, 2], [[3, "below_score_floor"]], 0]);
    });

    test("with nothing at 60 the best weak cut ships, one that repeats nothing first", () => {
      expect(run(both, cut(1, 90, 1000, 400), cut(2, 59, 3000, 700), cut(3, 40, 5000, 700))).toEqual([[1, 2], [[3, "below_score_floor"]], 0]);
      expect(run(both, cut(1, 90, 1000, 400), cut(2, 59, 1000, 700), cut(3, 40, 5000, 700))).toEqual([[1, 3], [[2, "near_duplicate"]], 0]);
      expect(run(both, cut(1, 90, 1000, 400), cut(2, 59, 1000, 700), cut(3, 40, 1010, 700))).toEqual([[1, 2], [[3, "near_duplicate"]], 0]);
    });

    test("a cut that fails the delivery screen is the last resort, and then is not counted as screened", () => {
      expect(run(both, cut(1, 90, 1000, 400), cut(2, 70, 3000, 700, failed), cut(3, 30, 5000, 700))).toEqual([[1, 3], [], 1]);
      expect(run(both, cut(1, 90, 1000, 400), cut(2, 70, 3000, 700, failed), cut(3, 65, 5000, 700, { hookScore: 39 }))).toEqual([[1, 2], [], 1]);
    });

    test("a length with no valid cut stays empty", () => {
      expect(run(both, cut(1, 90, 1000, 400))).toEqual([[1], [], 0]);
      expect(run(both)).toEqual([[], [], 0]);
    });

    test("two empty lengths get one cut each, and the second avoids the first", () => {
      expect(run(["3_to_5m", ...both], cut(1, 90, 1000, 400), cut(2, 80, 1000, 240), cut(3, 75, 1000, 700))).toEqual([[1, 2, 3], [], 0]);
      // 5 to 10 minutes takes clip 2 first, so clip 3 would repeat it and clip 4 does not.
      expect(run(["3_to_5m", ...both], cut(1, 90, 1000, 240), cut(2, 50, 3000, 400), cut(3, 45, 3000, 700), cut(4, 40, 6000, 700))).toEqual([[1, 2, 4], [[3, "below_score_floor"]], 0]);
    });

    test("a cut of exactly three minutes fills both lengths it is in, once", () => {
      const ranges: ContentPack["clipLengthRanges"] = ["30_to_59s", "90s_to_3m", "3_to_5m"];
      expect(run(ranges, cut(1, 90, 0, 40), cut(2, 55, 1000, 180), cut(3, 50, 3000, 200), cut(4, 45, 5000, 100))).toEqual([[1, 2], [[3, "below_score_floor"], [4, "below_score_floor"]], 0]);
    });

    test("each length gets its own cut when the one of exactly three minutes is the worse one", () => {
      expect(run(["90s_to_3m", "3_to_5m"], cut(1, 55, 0, 150), cut(2, 50, 1000, 180))).toEqual([[1, 2], [], 0]);
    });

    test("when every cut is weak, each length still gets its best and the rest are dropped", () => {
      expect(run(["30_to_59s", ...both], cut(1, 50, 0, 40), cut(2, 45, 100, 40), cut(3, 40, 1000, 400), cut(4, 30, 3000, 700), cut(5, 20, 5000, 700)))
        .toEqual([[1, 3, 4], [[2, "below_score_floor"], [5, "below_score_floor"]], 0]);
      expect(run(["30_to_59s"], cut(1, 50, 0, 40), cut(2, 45, 100, 40))).toEqual([[1], [[2, "below_score_floor"]], 0]);
    });

    test("a length that is not offered is owed nothing", () => {
      expect(run(["30_to_59s"], cut(1, 90, 0, 40), cut(2, 55, 1000, 700))).toEqual([[1], [[2, "below_score_floor"]], 0]);
    });

    test("Auto is owed no length: a repeat stays dropped, and a cut that fails the screen never ships", () => {
      expect(run(["auto"], ...live)).toEqual([[1, 2], [[3, "near_duplicate"]], 0]);
      expect(run(["auto"], cut(1, 50, 0, 40), cut(2, 40, 1000, 100))).toEqual([[1], [[2, "below_score_floor"]], 0]);
      expect(run(["auto"], cut(1, 90, 0, 40, failed))).toEqual([[], [], 1]);
    });

    test("short lengths follow the same rule on a shared payoff line", () => {
      const pair = [cut(1, 90, 100, 45, { payoffSentence: 7 }), cut(2, 80, 110, 70, { payoffSentence: 7 }), cut(3, 70, 900, 40)];
      expect(run(["30_to_59s", "60_to_89s"], ...pair)).toEqual([[1, 2, 3], [], 0]);
      expect(run(["30_to_59s"], ...pair)).toEqual([[1, 3], [[2, "same_payoff_line"]], 0]);
    });

    test("a full list still makes room for a length that has none", () => {
      const many = Array.from({ length: CLIP_SELECTION_SAFETY_CAP }, (_, i) => cut(i + 1, 90, i * 100, 40));
      const merge = mergeEditedClips([row(0, ...many, cut(200, 80, 20_000, 75), cut(201, 70, 21_000, 80))], ["30_to_59s", "60_to_89s"]);
      expect(merge.clips).toHaveLength(CLIP_SELECTION_SAFETY_CAP + 1);
      expect(merge.clips.at(-1)!.clip.rank).toBe(200);
      expect(merge.rejected.map((item) => [item.rank, item.reason])).toEqual([[201, "over_safety_cap"]]);
    });
  });

  test(`stops at ${CLIP_SELECTION_SAFETY_CAP} clips`, () => {
    const many = Array.from({ length: CLIP_SELECTION_SAFETY_CAP + 5 }, (_, i) => kept(i + 1, 90, [i * 5, i * 5 + 3]));
    const merge = mergeEditedClips([row(0, ...many.slice(0, 50)), row(1, ...many.slice(50))]);
    expect(merge.clips).toHaveLength(CLIP_SELECTION_SAFETY_CAP);
    expect(merge.clips.map((item) => item.rank)).toEqual(Array.from({ length: CLIP_SELECTION_SAFETY_CAP }, (_, i) => i + 1));
    expect(merge.rejected.map((r) => [r.windowIndex, r.rank, r.reason])).toEqual([101, 102, 103, 104, 105].map((rank) => [1, rank, "over_safety_cap"]));
  });
});

describe("delivery", () => {
  /** Merged clips in rank order, each `[stored length in ms]`, spread over the source. */
  const merged = (...lengths: number[]) => lengths.map((lengthMs, index) => ({ rank: index + 1, windowIndex: 0, pass: 0, clip: {
    rank: index + 1, editorRank: index + 1, candidateId: index + 1, startSentence: index, endSentence: index, payoffSentence: index, startSec: index * 200 + 0.001, endSec: (index * 200_000 + 1 + lengthMs) / 1000,
    title: "Clip", why: "Why", hookScore: 80, completenessScore: 80, momentScore: 80, overallScore: 100 - index, hookMatchesOpening: true, scoreInversion: false } satisfies ClipEditorAuditClip }));
  const ranks = (lengths: number[], maxClips: number | null, clipLengthRanges: ContentPack["clipLengthRanges"] = ["auto"]) => {
    const { delivered, spares } = deliverMergedClips(merged(...lengths), { maxClips, clipLengthRanges });
    return [delivered.map((item) => item.rank), spares.map((item) => item.rank)];
  };
  /** The same clips with these scores, best first. */
  const scored = (lengths: number[], scores: number[]) => merged(...lengths).map((item, index) => ({ ...item, clip: { ...item.clip, overallScore: scores[index]! } }));
  const all: ContentPack["clipLengthRanges"] = ["under_30s", "30_to_59s", "60_to_89s", "90s_to_3m"];

  test("no limit delivers everything, and a limit delivers the best and spares the rest", () => {
    expect(ranks([40_000, 20_000, 70_000], null)).toEqual([[1, 2, 3], []]);
    expect(ranks([40_000, 20_000, 70_000], 2)).toEqual([[1, 2], [3]]);
    expect(ranks([40_000, 20_000, 70_000], 10)).toEqual([[1, 2, 3], []]);
    expect(ranks([], 3)).toEqual([[], []]);
    // One chosen length has nothing to reserve.
    expect(ranks([20_000, 21_000, 22_000], 2, ["under_30s"])).toEqual([[1, 2], [3]]);
  });

  test("with two or more lengths, the best clip of each has a place before the list fills by rank", () => {
    const lengths = [40_000, 41_000, 42_000, 20_000, 21_000, 100_000];
    expect(ranks(lengths, 3, ["under_30s", "30_to_59s"])).toEqual([[1, 2, 4], [3, 5, 6]]);
    expect(ranks(lengths, 4, ["under_30s", "30_to_59s", "90s_to_3m"])).toEqual([[1, 2, 4, 6], [3, 5]]);
    // Auto never reserves.
    expect(ranks(lengths, 3)).toEqual([[1, 2, 3], [4, 5, 6]]);
    // A length with no clip is skipped.
    expect(ranks([40_000, 41_000, 42_000], 2, ["under_30s", "30_to_59s"])).toEqual([[1, 2], [3]]);
  });

  test("a limit below the number of lengths keeps the best-ranked of the reserved clips", () => {
    const lengths = [40_000, 41_000, 100_000, 20_000, 70_000];
    expect(ranks(lengths, 2, all)).toEqual([[1, 3], [2, 4, 5]]);
    expect(ranks(lengths, 1, all)).toEqual([[1], [2, 3, 4, 5]]);
    expect(ranks(lengths, 4, all)).toEqual([[1, 3, 4, 5], [2]]);
  });

  test("long lengths reserve their best clip beside short ones, by the stored millisecond", () => {
    const ranges: ContentPack["clipLengthRanges"] = ["under_30s", "3_to_5m", "5_to_10m", "10_to_15m"];
    const lengths = [299_999, 298_000, 20_000, 600_000, 300_000, 599_999];
    expect(ranks(lengths, 4, ranges)).toEqual([[1, 3, 4, 5], [2, 6]]);
    expect(ranks(lengths, 2, ranges)).toEqual([[1, 3], [2, 4, 5, 6]]);
    expect(ranks([300_000, 299_000, 900_000], 2, ["3_to_5m", "10_to_15m"])).toEqual([[2, 3], [1]]);
    // A clip of exactly three minutes is the best of both lengths it fits, and takes one place.
    expect(ranks([180_000, 100_000, 200_000], 2, ["90s_to_3m", "3_to_5m"])).toEqual([[1, 2], [3]]);
    expect(ranks([180_000, 100_000, 200_000], 1, ["90s_to_3m", "3_to_5m"])).toEqual([[1], [2, 3]]);
  });

  test("a clip belongs to the original range that holds its stored length, though touching ranges share one interval", () => {
    // 30 000 ms is in 30-59s, 29 999 ms in <30s.
    expect(ranks([30_000, 45_000, 29_999], 2, ["under_30s", "30_to_59s"])).toEqual([[1, 3], [2]]);
    expect(ranks([30_000, 45_000, 30_000], 2, ["under_30s", "30_to_59s"])).toEqual([[1, 2], [3]]);
    expect(ranks([180_000, 120_000, 89_999], 2, ["60_to_89s", "90s_to_3m"])).toEqual([[1, 3], [2]]);
  });

  test("a weak clip has its length's place when the limit has room for every length", () => {
    const weak = scored([40_000, 41_000, 20_000, 100_000], [90, 80, 50, 40]), ranges: ContentPack["clipLengthRanges"] = ["under_30s", "30_to_59s", "90s_to_3m"];
    const ranksAt = (maxClips: number | null) => {
      const { delivered, spares } = deliverMergedClips(weak, { maxClips, clipLengthRanges: ranges });
      return [delivered.map((item) => item.rank), spares.map((item) => item.rank)];
    };
    expect(ranksAt(null)).toEqual([[1, 2, 3, 4], []]);
    // The limit equals the lengths: the second good clip is spared.
    expect(ranksAt(3)).toEqual([[1, 3, 4], [2]]);
    // Fewer places than lengths: the best-ranked lengths win, and a weak clip that lost is dropped, not spared.
    expect(ranksAt(2)).toEqual([[1, 3], [2]]);
    expect(ranksAt(1)).toEqual([[1], [2]]);
  });

  test("a clip kept although it failed the delivery screen is never spared", () => {
    const [good, failed] = merged(40_000, 100_000);
    const clips = [good!, { ...failed!, clip: { ...failed!.clip, completenessScore: 59 } }];
    expect(deliverMergedClips(clips, { maxClips: 1, clipLengthRanges: ["30_to_59s", "90s_to_3m"] })).toEqual({ delivered: [clips[0]!], spares: [] });
  });
});
