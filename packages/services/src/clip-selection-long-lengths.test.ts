import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { buildGenerationContentPack, type ClipLengthRange, type ContentPack, type TranscriptUtterance } from "@narriflow/validators";
import { buildClipEditorRequest, buildSelectionAudit, clipEditorSystemPrompt, clipLengthMs, editedClipToDetectedClip, lastResortPrompt, validateClipEditorResponse } from "./clip-editor-pass";
import { computePlatformScore } from "./clip-scoring";
import { buildClipSelectionPlan, clipSelectionSlots, clipSelectionWindowPrompt, searchedClipLengths, type ClipSelectionPlanInput } from "./clip-selection-plan";
import { proposerSystemPrompt } from "./clip-selection-policy";
import { plannedProposerRows } from "./clip-selection-preparation";
import { WorkflowFailure } from "./workflow-attempt-contract";

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
/** Every length over three minutes: a long one, then chapters. */
const LONG: ClipLengthRange[] = ["3_to_5m", "5_to_10m", "10_to_15m"];
/** One length of each family, whichever of the two 5 to 10 minutes is in. */
const EACH: ClipLengthRange[] = ["30_to_59s", "3_to_5m", "10_to_15m"];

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
  test("a long and a chapter search run 2 passes each, and the short one what is left of five, at most its own count", () => {
    const [short, long, chapter] = EACH as [ClipLengthRange, ClipLengthRange, ClipLengthRange];
    // The columns are a limit of 3, a limit of 10 and no limit.
    const passes = (clipLengthRanges: ClipLengthRange[]) => [3, 10, null].map((maxClips) => planOf(3600, { clipLengthRanges, maxClips }).searches.map((search) => search.passes));
    expect(passes([short])).toEqual([[2], [3], [5]]);
    for (const alone of [long, chapter]) {
      expect(passes([alone])).toEqual([[2], [2], [2]]);
      expect(passes([short, alone])).toEqual([[2, 2], [3, 2], [3, 2]]);
    }
    expect(passes([long, chapter])).toEqual([[2, 2], [2, 2], [2, 2]]);
    expect(passes(EACH)).toEqual([[1, 2, 2], [1, 2, 2], [1, 2, 2]]);
    expect(searchesOf(3600, { clipLengthRanges: EACH })).toEqual([["short", 0, 1], ["long", 1, 2], ["chapter", 3, 2]]);
  });

  test("each family keeps its own lengths, so 90s-3m and 3-5m never become one interval", () => {
    expect(planOf(3600, { clipLengthRanges: ["90s_to_3m", "3_to_5m", "10_to_15m"] }).searches.map(({ lengthPolicy }) => lengthPolicy)).toEqual([
      { kind: "explicit", intervals: [{ startMs: 90_000, endMs: 180_000, endInclusive: true }] }, { kind: "explicit", intervals: [{ startMs: 180_000, endMs: 300_000, endInclusive: false }] },
      { kind: "explicit", intervals: [{ startMs: 600_000, endMs: 900_000, endInclusive: true }] }]);
  });

  test("a mixed run's rows are pass-major, and the pass tells the search", () => {
    const value = input(3600, { clipLengthRanges: ["30_to_59s", "3_to_5m"] }), plan = buildClipSelectionPlan(value);
    if (plan.kind !== "selection") throw new Error("Expected a selection plan");
    const slots = clipSelectionSlots(plan), rows = plannedProposerRows(value, plan);
    expect(slots.map(({ search, pass, planWindow }) => [pass, search.family, planWindow])).toEqual([
      [0, "short", 0], [0, "short", 1], [1, "short", 0], [1, "short", 1], [2, "short", 0], [2, "short", 1], [3, "long", 0], [3, "long", 1], [4, "long", 0], [4, "long", 1]]);
    expect(rows.map(({ windowIndex, startSec, endSec }) => [windowIndex, startSec, endSec])).toEqual(
      slots.map(({ search }, slot) => slot % 2 ? [slot, 1800, 3600] : [slot, 0, search.family === "short" ? 1920 : 2100]));
    for (const [slot, { search, window }] of slots.entries()) expect(rows[slot]!.userPrompt).toBe(clipSelectionWindowPrompt(value, plan, search, window));
    expect(rows[0]!.userPrompt).toContain("Allowed clip durations: at least 30 and under 60 seconds.");
    expect(rows[6]!.userPrompt).toContain("Allowed clip durations: at least 180 and under 300 seconds.");
  });

  test("each chapter length has a search of its own, and the two share the chapter passes only beside another family", () => {
    const searches = (durationSec: number, clipLengthRanges: ClipLengthRange[]) => planOf(durationSec, { clipLengthRanges, maxClips: null }).searches.map(({ family, ranges, firstPass, passes, windows }) =>
      [family, ranges, firstPass, passes, windows.map((window) => window.endSec)]);
    expect(searches(3600, ["5_to_10m", "10_to_15m"])).toEqual([["chapter", ["5_to_10m"], 0, 2, [2400, 3600]], ["chapter", ["10_to_15m"], 2, 2, [2700, 3600]]]);
    expect(searches(3600, ["3_to_5m", "5_to_10m", "10_to_15m"]).map((search) => search[3])).toEqual([2, 1, 1]);
    expect(searches(3600, ["5_to_10m"])).toEqual([["chapter", ["5_to_10m"], 0, 2, [2400, 3600]]]);
    expect(searches(3600, ["10_to_15m"])).toEqual([["chapter", ["10_to_15m"], 0, 2, [2700, 3600]]]);
    // 10 to 15 minutes has no room in a 19-minute video, so 5 to 10 keeps both passes.
    expect(searches(1140, ["5_to_10m", "10_to_15m"])).toEqual([["chapter", ["5_to_10m"], 0, 2, [1140]]]);
    expect(searches(3600, ["under_30s", "30_to_59s", "60_to_89s", "90s_to_3m", ...LONG])).toEqual([
      ["short", ["under_30s", "30_to_59s", "60_to_89s", "90s_to_3m"], 0, 1, [1920, 3600]], ["long", ["3_to_5m"], 1, 2, [2100, 3600]],
      ["chapter", ["5_to_10m"], 3, 1, [2400, 3600]], ["chapter", ["10_to_15m"], 4, 1, [2700, 3600]]]);
    const value = input(3600, { clipLengthRanges: ["5_to_10m", "10_to_15m"] }), prompts = plannedProposerRows(value, buildClipSelectionPlan(value)).map((proposer) => proposer.userPrompt!);
    expect(prompts.map((prompt) => prompt.split("\n").find((line) => line.startsWith("Allowed clip durations:")))).toEqual([
      ...Array(4).fill("Allowed clip durations: at least 300 and under 600 seconds."), ...Array(4).fill("Allowed clip durations: 600 to 900 seconds.")]);
  });

  test("the two chapter searches share one system prompt: it does not read the lengths", () => {
    const prompts = (clipLengthRanges: ClipLengthRange[]) => planOf(3600, { clipLengthRanges }).searches.map((search) => [proposerSystemPrompt(search), clipEditorSystemPrompt(search)]);
    const [first, second] = prompts(["5_to_10m", "10_to_15m"]);
    expect(second).toEqual(first!);
    expect(prompts(["5_to_10m"])).toEqual([first!]);
    expect(prompts(["10_to_15m"])).toEqual([first!]);
  });

  test("the plan carries the lengths that are owed a clip: the chosen ones the source has room for", () => {
    const offered = (durationSec: number, clipLengthRanges: ClipLengthRange[]) => planOf(durationSec, { clipLengthRanges }).offeredLengths;
    expect(offered(3600, EACH)).toEqual(EACH);
    expect(offered(1199, LONG)).toEqual(["3_to_5m", "5_to_10m"]);
    // The short request still names 90s-3m, which has no room in a minute.
    expect(offered(60, ["under_30s", "90s_to_3m"])).toEqual(["under_30s"]);
    expect(offered(3600, ["auto"])).toEqual(["auto"]);
  });

  test("the longest run has 30 rows: six windows and five passes", () => {
    expect(clipSelectionSlots(planOf(10_800, { clipLengthRanges: ["under_30s", "30_to_59s", "60_to_89s", "90s_to_3m", ...LONG], maxClips: null }))).toHaveLength(30);
  });

  test("a long or chapter window reads past its slice by its own search's longest length", () => {
    const ends = (durationSec: number, clipLengthRanges: ClipLengthRange[], range: Partial<ContentPack> = {}) => planOf(durationSec, { clipLengthRanges, ...range }).searches.map(({ windows }) => windows.map((window) => window.endSec));
    expect(ends(3600, EACH)).toEqual([[1800 + 120, 3600], [1800 + 300, 3600], [1800 + 900, 3600]]);
    expect(ends(3600, ["5_to_10m"])).toEqual([[1800 + 600, 3600]]);
    // The window never reads past the range.
    expect(ends(2400, ["10_to_15m"])).toEqual([[2100, 2400]]);
    expect(ends(3600, ["10_to_15m"], { processingStartSec: 0, processingEndSec: 1200 })).toEqual([[1200]]);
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

  test("a length over three minutes is planned from twice its minimum, to the millisecond", () => {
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

  test("a chapter with no room leaves the short request as it is without it", () => {
    const rows = (durationSec: number, clipLengthRanges: ClipLengthRange[]) => {
      const value = input(durationSec, { clipLengthRanges });
      return plannedProposerRows(value, buildClipSelectionPlan(value));
    };
    // 90s-3m has no room in 60 s either, and the request still names it.
    expect(rows(60, ["under_30s", "90s_to_3m", "10_to_15m"])).toEqual(rows(60, ["under_30s", "90s_to_3m"]));
    expect(rows(1199.999, ["under_30s", "10_to_15m"])).toEqual(rows(1199.999, ["under_30s"]));
    expect(code(9, { clipLengthRanges: ["under_30s", "10_to_15m"] })).toBe(refused);
  });

  test("a run freezes the prompts of the lengths it searches for, and no others", () => {
    const searched = (durationSec: number, clipLengthRanges: ClipLengthRange[], over: Partial<ClipSelectionPlanInput> = {}) => searchedClipLengths(input(durationSec, { clipLengthRanges }, over));
    expect(searched(1100, ["30_to_59s", "10_to_15m"])).toEqual(["30_to_59s"]);
    expect(searched(1200, ["30_to_59s", "10_to_15m"])).toEqual(["30_to_59s", "10_to_15m"]);
    for (const chapter of [[], ["10_to_15m"]] as ClipLengthRange[][]) expect(searched(60, ["under_30s", "90s_to_3m", ...chapter])).toEqual(["under_30s", "90s_to_3m"]);
    // Refused by the plan, whose capsule still needs a prompt set.
    expect(searched(100, LONG)).toEqual(LONG);
    // With no stored length the speech tells it, as it does for the plan.
    expect(searched(590, ["3_to_5m", "5_to_10m"], { sourceDurationSec: null, sourceProbeDurationSec: null })).toEqual(["3_to_5m"]);
  });
});

describe("the long and the chapter prompts", () => {
  /** The proposer's system prompt, and its request up to the title with each hook line: the parts the family words, hashed. */
  function worded(range: ClipLengthRange) {
    const plan = planOf(3600, { clipLengthRanges: [range] }), [search] = plan.searches;
    const requests = [true, false].map((autoHook) => clipSelectionWindowPrompt(input(3600, { clipLengthRanges: [range], autoHook }), plan, search!, search!.windows[0]!)!);
    return { hashes: [proposerSystemPrompt(search!), ...requests.map((request) => request.split("\nContent title:")[0]!)].map(sha256), request: requests[0]! };
  }

  test("the long proposer's prompts are the ones that were tested, byte for byte", () => {
    const { hashes, request } = worded("3_to_5m");
    expect(hashes).toEqual(["d94b7c76c311b50464ba26986cead4f061f9c65ddd3e28bc30874d0570a375e0", "ab0ae471aa4109d8ea61c252017e02d7c037176db7093a6906b6223989abbacc",
      "a2791a022e52382f35f40f6ab71216c25ac1edd84fd93dff422754131c8f295a"]);
    expect(request).toContain("Allowed clip durations: at least 180 and under 300 seconds.");
  });

  test("the chapter proposer's prompts are the ones that were tested, byte for byte", () => {
    const { hashes, request } = worded("10_to_15m");
    expect(hashes).toEqual(["4fb8d577e5af29dfbe7e24b6fdc55afb66d48a155a7a2f4ff8538b317a2dccd9", "909f78df5adc7ffd2a9d598f5b2646cd17cde6c0f04ffa07cb73b9cfec421f80",
      "127f9a3521c181a068a4dba555b41dd9119e0dd7957667a6db1aa6d84854cd13"]);
    expect(request).toContain("Allowed clip durations: 600 to 900 seconds.");
  });

  test("only an editor of a search over three minutes that picked nothing is asked again, with the same request and the last-resort rule after it", () => {
    const plan = planOf(3600, { clipLengthRanges: EACH }), empty = JSON.stringify({ candidates: [], clips: [] });
    const requests = plan.searches.map((search) => buildClipEditorRequest({ plan, search, rawClips: [], projectTitle: "Long", sourceLanguageCode: "en" }));
    expect(requests.map((request) => request.userPrompt.includes("Last resort: "))).toEqual([false, false, false]);
    expect(requests.map((request) => lastResortPrompt(request, empty)?.startsWith(`${request.userPrompt}\n\nLast resort: `) ?? null)).toEqual([null, true, true]);
    for (const other of [JSON.stringify({ candidates: [], clips: [{}] }), JSON.stringify({ candidates: [] }), "null", "not json"]) expect(lastResortPrompt(requests[1]!, other)).toBeNull();
  });

  test("the editor's request states the lengths of its own search", () => {
    const boundsOf = (ranges: ClipLengthRange[]) => {
      const plan = planOf(3600, { clipLengthRanges: ranges });
      return plan.searches.map((search) => buildClipEditorRequest({ plan, search, rawClips: [], projectTitle: "Long", sourceLanguageCode: "en" }).userPrompt.match(/Clip length: .*/)![0]);
    };
    const rest = " Choose the length the content needs.";
    expect(boundsOf(["5_to_10m"])).toEqual([`Clip length: Hard bounds: at least 300 and under 600 seconds. Any other length is invalid.${rest}`]);
    expect(boundsOf(["90s_to_3m", "3_to_5m", "10_to_15m"])).toEqual([`Clip length: Hard bounds: 90 to 180 seconds. Any other length is invalid.${rest}`,
      `Clip length: Hard bounds: at least 180 and under 300 seconds. Any other length is invalid.${rest}`, `Clip length: Hard bounds: 600 to 900 seconds. Any other length is invalid.${rest}`]);
  });
});

/** One cut of `lengthMs` from 1000 s, with 100 s of silence around it, judged by the last search of `clipLengthRanges`. */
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

describe("the long and the chapter editor", () => {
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

  test("they read 300 s around a candidate, and the audit records that and the family's prompt", () => {
    const plan = planOf(3600, { clipLengthRanges: EACH });
    const requests = plan.searches.map((search) => buildClipEditorRequest({ plan, search, projectTitle: "Long", sourceLanguageCode: "en", rawClips: [{ windowIndex: 0, clip: { startSec: 1000, endSec: 1199, title: "Proposed",
      hookText: "h", payoffText: "p", reasoning: "r", category: "story", platformFit: [], hookStrength: 60, emotionalIntensity: 50, storyCompleteness: 70 } }] }));
    // Lines 100..119, each 9 s long and 1 s apart.
    expect(requests.map(({ contextIds }) => [contextIds[0], contextIds.at(-1)])).toEqual([[88, 131], [70, 149], [70, 149]]);
    const audits = requests.map((request) => buildSelectionAudit({ request, clipLengthRanges: EACH, editor: { model: "e", reasoningEffort: "low" }, proposer: { model: "p", tokensUsed: 1 },
      result: { kind: "valid", outcome: "no_valid_cuts", clips: [], rejected: [], verdicts: [{ candidate_id: 1, point: "p", flaw: "none", duplicate_of: 0, score: 70 }] } }));
    expect(audits.map(({ promptVersion, contextSec }) => [promptVersion, contextSec])).toEqual([["v4.1-E", 120], ["long-v2", 300], ["chapter-v1", 300]]);
    expect(new Set(plan.searches.map(clipEditorSystemPrompt)).size).toBe(3);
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
