import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { buildGenerationContentPack, type ClipLengthRange, type ContentPack, type TranscriptUtterance } from "@narriflow/validators";
import { buildClipEditorRequest, buildSelectionAudit, clipEditorSystemPrompt, clipLengthMs, editedClipToDetectedClip, validateClipEditorResponse } from "./clip-editor-pass";
import { computePlatformScore } from "./clip-scoring";
import { buildClipSelectionPlan, clipSelectionSlots, clipSelectionWindowPrompt, searchedClipLengths, type ClipSelectionPlanInput } from "./clip-selection-plan";
import { proposerSystemPrompt } from "./clip-selection-policy";
import { plannedProposerRows } from "./clip-selection-preparation";
import { WorkflowFailure } from "./workflow-attempt-contract";

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const LONG: ClipLengthRange[] = ["3_to_5m", "5_to_10m", "10_to_15m"];

function utterance(index: number, startMs: number, endMs: number): TranscriptUtterance {
  const startSec = startMs / 1000, endSec = endMs / 1000, word = `Line${index}.`;
  return { index, speaker: 0, speakerLabel: "Speaker 1", startSec, endSec, text: word, confidence: null, words: [{ word, startSec, endSec, confidence: null }] };
}
/** Sentences of 9 s, one every 10 s. */
const transcript = (durationSec: number) => Array.from({ length: Math.floor(durationSec / 10) }, (_, index) => utterance(index, index * 10_000, index * 10_000 + 9_000));

function input(durationSec: number, contentPack: Partial<ContentPack>, over: Partial<ClipSelectionPlanInput> = {}): ClipSelectionPlanInput {
  return { projectTitle: "Long lengths", sourceDurationSec: Math.ceil(durationSec), sourceProbeDurationSec: durationSec, utterances: transcript(durationSec), fullText: "words", speakerCount: 1,
    sourceLanguageCode: "en", audienceDataLine: null, contentPack: { ...buildGenerationContentPack(), ...contentPack }, ...over };
}
function planOf(durationSec: number, contentPack: Partial<ContentPack>, over: Partial<ClipSelectionPlanInput> = {}) {
  const plan = buildClipSelectionPlan(input(durationSec, contentPack, over));
  if (plan.kind !== "selection") throw new Error("Expected a selection plan");
  return plan;
}
const searchesOf = (...args: Parameters<typeof planOf>) => planOf(...args).searches.map(({ family, firstPass, passes }) => [family, firstPass, passes]);

describe("the plan", () => {
  test("a long search runs 2 passes whatever the limit; beside it the short one runs at most 3", () => {
    for (const maxClips of [null, 3, 10, 30]) expect(searchesOf(3600, { clipLengthRanges: LONG, maxClips })).toEqual([["long", 0, 2]]);
    expect(searchesOf(3600, { clipLengthRanges: ["under_30s", ...LONG], maxClips: null })).toEqual([["short", 0, 3], ["long", 3, 2]]);
    expect(searchesOf(3600, { clipLengthRanges: ["90s_to_3m", "3_to_5m"], maxClips: 10 })).toEqual([["short", 0, 3], ["long", 3, 2]]);
    // Today's rule gives two passes at three clips or fewer.
    expect(searchesOf(3600, { clipLengthRanges: ["90s_to_3m", "3_to_5m"], maxClips: 3 })).toEqual([["short", 0, 2], ["long", 2, 2]]);
    expect(planOf(3600, { clipLengthRanges: ["90s_to_3m", "3_to_5m"], maxClips: 3 }).passes).toBe(4);
  });

  test("each family keeps its own lengths, so 90s-3m and 3-5m never become one interval", () => {
    expect(planOf(3600, { clipLengthRanges: ["90s_to_3m", "3_to_5m"] }).searches.map(({ lengthPolicy }) => lengthPolicy)).toEqual([
      { kind: "explicit", intervals: [{ startMs: 90_000, endMs: 180_000, endInclusive: true }] }, { kind: "explicit", intervals: [{ startMs: 180_000, endMs: 300_000, endInclusive: false }] }]);
  });

  test("a mixed run's rows are pass-major, and the pass tells the search", () => {
    const value = input(3600, { clipLengthRanges: ["30_to_59s", "5_to_10m"] }), plan = buildClipSelectionPlan(value);
    if (plan.kind !== "selection") throw new Error("Expected a selection plan");
    const slots = clipSelectionSlots(plan), rows = plannedProposerRows(value, plan);
    expect(slots.map(({ search, pass, planWindow }) => [pass, search.family, planWindow])).toEqual([
      [0, "short", 0], [0, "short", 1], [1, "short", 0], [1, "short", 1], [2, "short", 0], [2, "short", 1], [3, "long", 0], [3, "long", 1], [4, "long", 0], [4, "long", 1]]);
    expect(rows.map(({ windowIndex, startSec, endSec }) => [windowIndex, startSec, endSec])).toEqual(
      slots.map(({ search }, slot) => slot % 2 ? [slot, 1800, 3600] : [slot, 0, search.family === "short" ? 1920 : 2400]));
    for (const [slot, { search, window }] of slots.entries()) expect(rows[slot]!.userPrompt).toBe(clipSelectionWindowPrompt(value, plan, search, window));
    expect(rows[0]!.userPrompt).toContain("Allowed clip durations: at least 30 and under 60 seconds.");
    expect(rows[6]!.userPrompt).toContain("Allowed clip durations: at least 300 and under 600 seconds.");
  });

  test("the longest run has 30 rows: six windows and five passes", () => {
    expect(clipSelectionSlots(planOf(10_800, { clipLengthRanges: ["under_30s", "30_to_59s", "60_to_89s", "90s_to_3m", ...LONG], maxClips: null }))).toHaveLength(30);
  });

  test("a long window reads past its slice by the longest long length that is offered", () => {
    const ends = (durationSec: number, clipLengthRanges: ClipLengthRange[], range: Partial<ContentPack> = {}) => planOf(durationSec, { clipLengthRanges, ...range }).searches.at(-1)!.windows.map((window) => window.endSec);
    expect(ends(3600, ["3_to_5m"])).toEqual([1800 + 300, 3600]);
    expect(ends(3600, ["3_to_5m", "5_to_10m"])).toEqual([1800 + 600, 3600]);
    expect(ends(3600, LONG)).toEqual([1800 + 900, 3600]);
    // The window never reads past the range.
    expect(ends(2400, LONG)).toEqual([2100, 2400]);
    expect(ends(3600, LONG, { processingStartSec: 0, processingEndSec: 1199 })).toEqual([1199]);
  });

  test("a segment as long as the longest chosen length that starts just before a window's edge is whole in that window", () => {
    for (const [range, seconds] of [["3_to_5m", 299], ["5_to_10m", 599], ["10_to_15m", 899]] as const) {
      const { windows } = planOf(5400, { clipLengthRanges: [range] }).searches[0]!;
      expect(windows).toHaveLength(3);
      for (const [index, edgeSec] of [[0, 1800], [1, 3600]] as const) {
        // It starts with the last sentence of the slice, at 10 s before the edge.
        const first = (edgeSec - 10) / 10, last = Math.floor((edgeSec - 10 + seconds) / 10) - 1;
        const held = windows.map((window) => window.utterances.some((line) => line.index === first) && window.utterances.some((line) => line.index === last));
        expect(held, `${range} over ${edgeSec}`).toEqual([0, 1, 2].map((window) => window === index));
      }
    }
  });
});

describe("the offer rule", () => {
  const code = (durationSec: number, contentPack: Partial<ContentPack>) => {
    try { planOf(durationSec, contentPack); } catch (error) { return error instanceof WorkflowFailure ? `${error.code}:${error.disposition}` : "other"; }
    return null;
  };
  const refused = "clip_length_exceeds_source:permanent";

  test("a long length is planned from twice its minimum, to the millisecond", () => {
    for (const [range, seconds] of [["3_to_5m", 360], ["5_to_10m", 600], ["10_to_15m", 1200]] as const) {
      expect(code(seconds - 0.001, { clipLengthRanges: [range] }), range).toBe(refused);
      expect(code(seconds, { clipLengthRanges: [range] }), range).toBeNull();
      expect(code(seconds + 0.001, { clipLengthRanges: [range] }), range).toBeNull();
    }
  });

  test("it measures the processed range, not the source", () => {
    const clipLengthRanges = ["3_to_5m"] as ClipLengthRange[];
    expect(code(3600, { clipLengthRanges, processingStartSec: 100, processingEndSec: 459 })).toBe(refused);
    expect(code(3600, { clipLengthRanges, processingStartSec: 100, processingEndSec: 460 })).toBeNull();
  });

  test("lengths that are not offered leave the plan, and the rest is planned as if they were never chosen", () => {
    const policies = (durationSec: number, clipLengthRanges: ClipLengthRange[]) => planOf(durationSec, { clipLengthRanges, maxClips: null }).searches.map(({ family, lengthPolicy, passes, windows }) =>
      [family, lengthPolicy, passes, windows.map(({ startSec, endSec }) => [startSec, endSec])]);
    expect(policies(1199, LONG)).toEqual(policies(1199, ["3_to_5m", "5_to_10m"]));
    expect(policies(599, LONG)).toEqual(policies(599, ["3_to_5m"]));
    // With no long length left, the short search runs alone at today's pass count.
    expect(policies(359, ["30_to_59s", ...LONG])).toEqual(policies(359, ["30_to_59s"]));
    expect(searchesOf(1100, { clipLengthRanges: ["30_to_59s", "10_to_15m"], maxClips: null })).toEqual([["short", 0, 5]]);
    // Beside a long length a short one leaves too; short ones alone keep their request as chosen.
    expect(policies(60, ["under_30s", "90s_to_3m", "3_to_5m"])).toEqual(policies(60, ["under_30s"]));
    expect(policies(60, ["under_30s", "90s_to_3m"])).not.toEqual(policies(60, ["under_30s"]));
  });

  test("a run freezes the prompts of the lengths it searches for, and no others", () => {
    const searched = (durationSec: number, clipLengthRanges: ClipLengthRange[], over: Partial<ClipSelectionPlanInput> = {}) => searchedClipLengths(input(durationSec, { clipLengthRanges }, over));
    expect(searched(1100, ["30_to_59s", "10_to_15m"])).toEqual(["30_to_59s"]);
    expect(searched(1200, ["30_to_59s", "10_to_15m"])).toEqual(["30_to_59s", "10_to_15m"]);
    expect(searched(60, ["under_30s", "90s_to_3m"])).toEqual(["under_30s", "90s_to_3m"]);
    // Refused by the plan, whose capsule still needs a prompt set.
    expect(searched(100, LONG)).toEqual(LONG);
    // With no stored length the speech tells it, as it does for the plan.
    expect(searched(590, ["3_to_5m", "5_to_10m"], { sourceDurationSec: null, sourceProbeDurationSec: null })).toEqual(["3_to_5m"]);
  });
});

describe("the long prompts", () => {
  const target = { family: "long", lengthPolicy: { kind: "explicit", intervals: [{ startMs: 180_000, endMs: 900_000, endInclusive: true }] } } as const;

  test("the proposer's system prompt is the one that was tested, byte for byte", () => {
    expect(sha256(proposerSystemPrompt(target))).toBe("d94b7c76c311b50464ba26986cead4f061f9c65ddd3e28bc30874d0570a375e0");
  });

  test("the proposer's request has the long guidance, hook line and pool line", () => {
    const value = input(3600, { clipLengthRanges: LONG, autoHook: true }), plan = planOf(3600, { clipLengthRanges: LONG }), [search] = plan.searches;
    const prompt = clipSelectionWindowPrompt(value, plan, search!, search!.windows[0]!)!;
    const manual = clipSelectionWindowPrompt(input(3600, { clipLengthRanges: LONG, autoHook: false }), plan, search!, search!.windows[0]!)!;
    expect(sha256(prompt.split("\nContent title:")[0]!)).toBe("ab0ae471aa4109d8ea61c252017e02d7c037176db7093a6906b6223989abbacc");
    expect(sha256(manual.split("\nContent title:")[0]!)).toBe("a2791a022e52382f35f40f6ab71216c25ac1edd84fd93dff422754131c8f295a");
    expect(prompt).toContain("Return 12 candidates when there are that many worthwhile segments.");
    expect(prompt).toContain("Allowed clip durations: 180 to 900 seconds.");
    expect(prompt).not.toContain("Return 30 candidates");
  });

  test("the editor's request states the lengths of its own search", () => {
    const boundsOf = (ranges: ClipLengthRange[]) => {
      const plan = planOf(3600, { clipLengthRanges: ranges });
      return plan.searches.map((search) => buildClipEditorRequest({ plan, search, rawClips: [], projectTitle: "Long", sourceLanguageCode: "en" }).userPrompt.match(/Clip length: .*/)![0]);
    };
    const rest = " Choose the length the content needs.";
    expect(boundsOf(["5_to_10m"])).toEqual([`Clip length: Hard bounds: at least 300 and under 600 seconds. Any other length is invalid.${rest}`]);
    expect(boundsOf(LONG)).toEqual([`Clip length: Hard bounds: 180 to 900 seconds. Any other length is invalid.${rest}`]);
    expect(boundsOf(["90s_to_3m", "3_to_5m"])).toEqual([`Clip length: Hard bounds: 90 to 180 seconds. Any other length is invalid.${rest}`,
      `Clip length: Hard bounds: at least 180 and under 300 seconds. Any other length is invalid.${rest}`]);
  });
});

/** One cut of `lengthMs` from 1000 s, with 100 s of silence around it, judged by the long editor of `clipLengthRanges`. */
function cutOf(lengthMs: number, clipLengthRanges: ClipLengthRange[]) {
  const utterances = [utterance(0, 100_000, 109_000), utterance(1, 1_000_000, 1_000_000 + lengthMs - 5_000), utterance(2, 1_000_000 + lengthMs - 4_000, 1_000_000 + lengthMs), utterance(3, 3_000_000, 3_009_000)];
  const plan = planOf(3600, { clipLengthRanges }, { utterances }), search = plan.searches.at(-1)!;
  const request = buildClipEditorRequest({ plan, search, projectTitle: "Long", sourceLanguageCode: "en", rawClips: [{ windowIndex: 0, clip: { startSec: 1000, endSec: 1000 + lengthMs / 1000, title: "Proposed", hookText: "h",
    payoffText: "p", reasoning: "r", category: "story", platformFit: ["tiktok", "youtube", "instagram"], hookStrength: 60, emotionalIntensity: 50, storyCompleteness: 70 } }] });
  const result = validateClipEditorResponse(JSON.stringify({ candidates: [{ candidate_id: 1, point: "p", flaw: "none", duplicate_of: 0, score: 70 }],
    clips: [{ rank: 1, candidate_id: 1, start_sentence: 1, end_sentence: 2, payoff_sentence: 2, hook_line: "Line1.", why: "w", title: "T", hook_score: 80, completeness_score: 80, moment_score: 80, overall_score: 78 }] }),
  request, plan, { sourceUtterances: plan.sourceUtterances, processingStartSec: null, processingEndSec: null, sourceEdgeSec: 3600 });
  return { plan, request, result };
}

describe("the long editor", () => {
  test("a cut is valid from the minimum to the end of its length, to the millisecond, and is stored inside it", () => {
    for (const [range, minMs, lastMs] of [["3_to_5m", 180_000, 299_999], ["5_to_10m", 300_000, 599_999], ["10_to_15m", 600_000, 900_000]] as const) {
      for (const lengthMs of [minMs, minMs + 1, lastMs - 1, lastMs]) {
        const { result } = cutOf(lengthMs, [range]);
        expect(result.kind === "valid" && result.clips.map(({ startSec, endSec }) => {
          const stored = clipLengthMs({ startSec, endSec });
          return stored >= lengthMs && stored <= lastMs;
        }), `${range} ${lengthMs}`).toEqual([true]);
      }
      for (const lengthMs of [minMs - 1, lastMs + 1]) expect(cutOf(lengthMs, [range]).result, `${range} ${lengthMs}`).toEqual({ kind: "invalid", reason: "no_valid_picks" });
    }
  });

  test("a chosen gap stays a gap: 5-10m is refused between 3-5m and 10-15m", () => {
    const ranges: ClipLengthRange[] = ["3_to_5m", "10_to_15m"];
    expect([299_999, 300_000, 599_999, 600_000].map((lengthMs) => cutOf(lengthMs, ranges).result.kind)).toEqual(["valid", "invalid", "invalid", "valid"]);
  });

  test("it reads 300 s around a candidate, and the audit records that and the long prompt", () => {
    const plan = planOf(3600, { clipLengthRanges: ["90s_to_3m", "3_to_5m"] });
    const requests = plan.searches.map((search) => buildClipEditorRequest({ plan, search, projectTitle: "Long", sourceLanguageCode: "en", rawClips: [{ windowIndex: 0, clip: { startSec: 1000, endSec: 1199, title: "Proposed",
      hookText: "h", payoffText: "p", reasoning: "r", category: "story", platformFit: [], hookStrength: 60, emotionalIntensity: 50, storyCompleteness: 70 } }] }));
    // Lines 100..119, each 9 s long and 1 s apart.
    expect(requests.map(({ contextIds }) => [contextIds[0], contextIds.at(-1)])).toEqual([[88, 131], [70, 149]]);
    const audits = requests.map((request) => buildSelectionAudit({ request, clipLengthRanges: ["90s_to_3m", "3_to_5m"], editor: { model: "e", reasoningEffort: "low" }, proposer: { model: "p", tokensUsed: 1 },
      result: { kind: "valid", outcome: "no_valid_cuts", clips: [], rejected: [], verdicts: [{ candidate_id: 1, point: "p", flaw: "none", duplicate_of: 0, score: 70 }] } }));
    expect(audits.map(({ promptVersion, contextSec }) => [promptVersion, contextSec])).toEqual([["v4.1-E", 120], ["long-v2", 300]]);
    expect(clipEditorSystemPrompt(plan.searches[1]!)).not.toBe(clipEditorSystemPrompt(plan.searches[0]!));
  });

  test("a long clip's length scores 100, and its platform scores are its own score", () => {
    const { plan, request, result } = cutOf(400_000, ["5_to_10m"]);
    if (result.kind !== "valid") throw new Error(result.reason);
    expect(editedClipToDetectedClip(result.clips[0]!, request, plan)).toMatchObject({ durationOptimalityScore: 100, viralityScore: 78, tiktokScore: 78, youtubeScore: 78, instagramScore: 78 });
    // Up to three minutes the platforms' ideal lengths still count.
    // Auto may store one a millisecond longer.
    expect([180, 180.001].map((seconds) => computePlatformScore(78, seconds, "tiktok") < 78)).toEqual([true, true]);
    expect(computePlatformScore(78, 180.002, "tiktok")).toBe(78);
  });
});
