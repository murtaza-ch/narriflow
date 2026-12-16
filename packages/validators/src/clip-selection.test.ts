import { describe, expect, test } from "bun:test";
import { CLIP_EDITOR_MAX_CANDIDATES, clipEditorRejectReasonSchema, clipSelectionAuditSchema, clipSelectionEditorResultSchema, clipSelectionSummarySchema } from "./clip-selection";

const candidate = (id: number) => ({ id, windowIndex: 0, rawStartSec: id, rawEndSec: id + 40, startSentence: id, endSentence: id + 5, title: "A story", category: "story" as const,
  hookStrength: 80, emotionalIntensity: 70, storyCompleteness: 90, reasoning: "Complete" });
const clip = (rank: number) => ({ rank, editorRank: rank, candidateId: rank, startSentence: rank, endSentence: rank + 5, payoffSentence: rank + 4, startSec: rank, endSec: rank + 40,
  title: "A story", why: "Why", hookScore: 80, completenessScore: 90, momentScore: 70, overallScore: 40, hookMatchesOpening: true, scoreInversion: false });
const audit = (candidates: number, clips: number) => ({ version: 2, promptVersion: "v4", editor: { model: "gpt-6.1-terra", reasoningEffort: "low" },
  proposer: { model: "gpt-6-luna", tokensUsed: 100 }, clipLengthRanges: ["auto"], contextSec: 120,
  delivered: clips, outcome: clips ? "delivered" : "no_valid_cuts",
  candidates: Array.from({ length: candidates }, (_, i) => candidate(i + 1)), droppedCandidates: [], verdicts: [],
  clips: Array.from({ length: clips }, (_, i) => clip(i + 1)), rejected: [], rejectedTotal: 0 });

describe("the editor row's audit", () => {
  test("has no requested count or score floor, and keeps every valid cut up to its candidates", () => {
    expect(clipSelectionAuditSchema.safeParse(audit(CLIP_EDITOR_MAX_CANDIDATES, CLIP_EDITOR_MAX_CANDIDATES)).success).toBe(true);
    expect(clipSelectionAuditSchema.safeParse(audit(3, 0)).success).toBe(true);
    expect(clipSelectionAuditSchema.safeParse({ ...audit(3, 1), requested: 1 }).success).toBe(false);
    // A row rejects a pick only for what is wrong with it; count and score are the merge's business.
    expect(clipEditorRejectReasonSchema.options).toEqual(["invalid_item", "invalid_span", "invalid_rank_or_payoff", "crosses_unseen_transcript", "same_candidate",
      "duration_out_of_bounds", "empty_title", "invalid_scores", "outside_source_window", "stored_window_invalid"]);
  });

  test("refuses more clips than candidates, a delivered count that disagrees, or an outcome that disagrees", () => {
    expect(clipSelectionAuditSchema.safeParse(audit(2, 3)).success).toBe(false);
    expect(clipSelectionAuditSchema.safeParse({ ...audit(3, 2), delivered: 3 }).success).toBe(false);
    expect(clipSelectionAuditSchema.safeParse({ ...audit(3, 2), outcome: "no_valid_cuts" }).success).toBe(false);
    expect(clipSelectionAuditSchema.safeParse({ ...audit(3, 0), outcome: "delivered" }).success).toBe(false);
    expect(clipSelectionAuditSchema.safeParse({ ...audit(3, 1), outcome: "short_delivery" }).success).toBe(false);
  });
});

test("an editor result names its own slot and the one proposer result it read", () => {
  const result = { version: 1, parentId: "00000000-0000-4000-8000-000000000001", parentGeneration: 1, selectionHash: "a".repeat(64), windowIndex: 7, proposerResultHash: "b".repeat(64),
    requestVersion: 3, inputTokens: 1, outputTokens: 1, tokensUsed: 2, providerRequestId: null, audit: audit(1, 1) };
  expect(clipSelectionEditorResultSchema.safeParse(result).success).toBe(true);
  // Five passes over at most six plan windows: 30 proposer slots, so editor slots run 1..59.
  expect(clipSelectionEditorResultSchema.safeParse({ ...result, windowIndex: 59 }).success).toBe(true);
  for (const windowIndex of [0, 60]) expect(clipSelectionEditorResultSchema.safeParse({ ...result, windowIndex }).success).toBe(false);
  expect(clipSelectionEditorResultSchema.safeParse({ ...result, proposerResultHashes: ["b".repeat(64)] }).success).toBe(false);
});

test("a run's summary is six facts and nothing else", () => {
  const summary = { deliveredClipIds: ["00000000-0000-4000-8000-000000000001"], clipsDelivered: 1, spareMoments: 4, belowFloor: false, uncheckedWindows: 0,
    emptyLengths: [{ range: "5_to_10m", reason: "no_cut" }, { range: "10_to_15m", reason: "search_failed" }] };
  expect(clipSelectionSummarySchema.parse(summary)).toEqual(summary as never);
  for (const change of [{ spareMoments: -1 }, { uncheckedWindows: undefined }, { deliveredClipIds: ["clip"] }, { requested: 10 }, { emptyLengths: [{ range: "auto", reason: "no_cut" }] },
    { emptyLengths: [{ range: "5_to_10m", reason: "unknown" }] }])
    expect(clipSelectionSummarySchema.safeParse({ ...summary, ...change }).success).toBe(false);
  // Runs finished before 2026-12-16 did not record it.
  expect(clipSelectionSummarySchema.parse({ ...summary, emptyLengths: undefined }).emptyLengths).toEqual([]);
});
