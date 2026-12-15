import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { contentPackSchema, type ContentPack, type TranscriptUtterance } from "@narriflow/validators";
import { buildClipSelectionPlan, clipSelectionWindowPrompt, selectionPassCount, type ClipSelectionPlanInput } from "./clip-selection-plan";
import { CLIP_SELECTION_CANDIDATES_PER_WINDOW } from "./clip-selection-policy";
import { WorkflowFailure } from "./workflow-attempt-contract";

const pack = contentPackSchema.parse({ outputTypes: ["short_clip"], maxClips: 3, platformPlaybookVersion: "platform-playbook-v1" });
function utterances(seconds: number): TranscriptUtterance[] {
  return Array.from({ length: Math.ceil(seconds / 3) }, (_, index) => ({ index, speaker: 0, speakerLabel: "Speaker 1", startSec: index * 3,
    endSec: Math.min(seconds, index * 3 + 3), text: `A complete thought ${index}.`, confidence: null,
    words: [{ word: "thought.", startSec: index * 3, endSec: Math.min(seconds, index * 3 + 3), confidence: null }] }));
}
const input = (seconds: number): ClipSelectionPlanInput => ({ projectTitle: "Frozen source", contentPack: pack, sourceDurationSec: seconds, sourceProbeDurationSec: seconds,
  utterances: utterances(seconds), fullText: "A completed transcript", speakerCount: 1, sourceLanguageCode: "en", audienceDataLine: null });
/** The plan with each window's proposer prompt, which only the proposer step builds. */
function planned(value: ClipSelectionPlanInput) {
  const plan = buildClipSelectionPlan(value);
  if (plan.kind !== "selection") throw new Error("Expected selection windows");
  return { ...plan, windows: plan.windows.map(window => ({ ...window, userPrompt: clipSelectionWindowPrompt(value, plan, window) })) };
}

test("windows are equal slices of at most 30 minutes, each asking for 30 candidates whatever the pack's clip limit", () => {
  expect(CLIP_SELECTION_CANDIDATES_PER_WINDOW).toBe(30);
  const poolLine = "Search the whole window. Return 30 candidates when there are that many worthwhile moments.";
  for (const [minutes, count] of [[5, 1], [30, 1], [37, 2], [87, 3], [131, 5], [180, 6]] as const) {
    const seconds = minutes * 60, slice = seconds / count;
    for (const maxClips of [3, 30]) {
      const plan = planned({ ...input(seconds), contentPack: { ...pack, maxClips } });
      expect(plan.windows.length, `${minutes} min`).toBe(count);
      expect(slice).toBeLessThanOrEqual(1800);
      for (const window of plan.windows) {
        expect(window.startSec).toBeCloseTo(window.windowIndex * slice, 6);
        // Every window but the last reads 120 s past its slice.
        expect(window.endSec).toBeCloseTo(window.windowIndex === count - 1 ? seconds : (window.windowIndex + 1) * slice + 120, 6);
        expect(window.userPrompt).toContain(poolLine);
        // The a63 line R4 measured, byte for byte (`prompts/arms/proposer-a63.pool-line.md`).
        const rendered = window.userPrompt.split("\n").find(line => line.startsWith("Search the whole window."))!;
        expect(createHash("sha256").update(rendered).digest("hex")).toBe("4e9475ae0547bf1f87b44b7c45af5b02bc5dcf52ab3ed19188390a3b412843eb");
        expect(window.userPrompt).not.toContain("the system keeps the best");
      }
      expect(plan.windows.at(-1)!.endSec).toBe(seconds);
      // The plan carries no clip limit: the chosen one changes the pass count only.
      expect(Object.keys(plan).sort()).toEqual(["kind", "lengthPolicy", "passes", "sourceDurationSec", "sourceUtterances", "totalDurationSec", "utterances", "windows"]);
      // No step but the proposer builds a prompt.
      const bare = buildClipSelectionPlan(input(seconds));
      if (bare.kind === "selection") for (const window of bare.windows) expect(window).not.toHaveProperty("userPrompt");
    }
  }
});
test("a 31-minute source gets two equal windows, not a one-minute tail", () => {
  const plan = buildClipSelectionPlan(input(31 * 60));
  if (plan.kind !== "selection") throw new Error("Expected selection windows");
  expect(plan.windows.map(window => [window.startSec, window.endSec])).toEqual([[0, 930 + 120], [930, 1860]]);
});
test("one/two/three hour sources always plan two/four/six absolute half-hour windows with the existing overlap", () => {
  for (const [seconds, count] of [[3600, 2], [7200, 4], [10800, 6]]) {
    const plan = planned(input(seconds!));
    expect(plan.windows.length).toBe(count!);
    expect(plan.windows[0]).toMatchObject({ windowIndex: 0, startSec: 0, endSec: 1920 });
    expect(plan.windows.at(-1)).toMatchObject({ startSec: seconds! - 1800, endSec: seconds! });
    expect(plan.windows[1]!.utterances[0]!.startSec).toBe(1800);
    expect(plan.windows[1]!.userPrompt).toContain("start_sec=1800.000");
    expect(plan.windows[1]!.userPrompt).not.toContain("start_sec=0.000");
  }
});
test("deep processing windows preserve absolute times and frozen prompt guidance and skip empty provider calls", () => {
  const source = input(10800);
  const configured = { ...source, contentPack: { ...pack, processingStartSec: 7200, processingEndSec: 10800 }, audienceDataLine: "Audience data: frozen hint" };
  const plan = planned(configured);
  expect(plan.windows.map(window => [window.startSec, window.endSec])).toEqual([[7200, 9120], [9000, 10800]]);
  expect(plan.windows[0]!.userPrompt?.split("Audience data: frozen hint").length).toBe(2);
  expect(plan.windows[0]!.userPrompt).toContain("Processing window: 7200s to 10800s");
  const sparse = planned({ ...input(3600), utterances: utterances(60) });
  expect(sparse.windows[1]).toMatchObject({ userPrompt: null, utterances: [] });
});
test("caption-only mode uses the same whole-source policy without a model request", () => {
  const source = input(120);
  const plan = buildClipSelectionPlan({ ...source, contentPack: { ...pack, mode: "caption_only", processingStartSec: 5, processingEndSec: 65 } });
  expect(plan.kind).toBe("caption_only");
  if (plan.kind !== "caption_only") throw new Error("Expected caption-only clip");
  expect(plan.clips[0]).toMatchObject({ startSec: 5, endSec: 65, title: "Frozen source", reasoning: "Caption-only mode: full-length captioned render", storyCompletenessScore: 100 });
});
test("the first processing-window sentence keeps its original boundary timing", () => {
  const plan = planned({ ...input(60), contentPack: { ...pack, processingStartSec: 10, processingEndSec: 50 } });
  expect(plan.windows[0]!.utterances[0]!.startSec).toBe(9);
  expect(plan.windows[0]!.userPrompt).toContain("start_sec=9.000");
});

test("few clips or a short range need fewer passes: the first rule that matches wins", () => {
  for (const [maxClips, seconds, passes] of [[1, 3600, 2], [3, 3600, 2], [3, 60, 2], [4, 3600, 3], [10, 3600, 3], [11, 600, 3], [11, 601, 5], [100, 3600, 5], [null, 600, 3], [null, 601, 5], [null, 10800, 5]] as const) {
    expect(selectionPassCount({ maxClips }, seconds), `${maxClips} clips, ${seconds} s`).toBe(passes);
    const plan = buildClipSelectionPlan({ ...input(seconds), contentPack: { ...pack, maxClips } });
    expect(plan.kind === "selection" && plan.passes).toBe(passes);
  }
  // The range the run processes decides, not the source.
  const part = buildClipSelectionPlan({ ...input(3600), contentPack: { ...pack, maxClips: null, processingStartSec: 1000, processingEndSec: 1600 } });
  expect(part.kind === "selection" && part.passes).toBe(3);
  // A chosen end past the source adds no footage, so it adds no passes; the prompt still names the range as chosen.
  const past = buildClipSelectionPlan({ ...input(590), contentPack: { ...pack, maxClips: null, processingStartSec: 0, processingEndSec: 610 } });
  expect(past.kind === "selection" && [past.passes, past.totalDurationSec]).toEqual([3, 610]);
  expect(past.kind === "selection" && past.windows.map((window) => [window.startSec, window.endSec])).toEqual([[0, 590]]);
  // An end far past the source neither adds windows nor trips the window limit.
  const far = buildClipSelectionPlan({ ...input(590), contentPack: { ...pack, maxClips: null, processingStartSec: 0, processingEndSec: 10_801 } });
  expect(far.kind === "selection" && [far.passes, far.windows.length, far.totalDurationSec]).toEqual([3, 1, 10_801]);
  const long = buildClipSelectionPlan({ ...input(601), contentPack: { ...pack, maxClips: null, processingStartSec: 0, processingEndSec: 610 } });
  expect(long.kind === "selection" && long.passes).toBe(5);
});

test("only a probed length cuts a chosen end, and rounding it up moves no window", () => {
  // Before the video is probed, 590 s is what a feed said.
  const unprobed = buildClipSelectionPlan({ ...input(590), sourceProbeDurationSec: null, contentPack: { ...pack, maxClips: null, processingStartSec: 0, processingEndSec: 2_400 } });
  expect(unprobed.kind === "selection" && [unprobed.windows.length, unprobed.windows.at(-1)!.endSec, unprobed.passes]).toEqual([2, 2_400, 5]);
  // The judged 87-minute run: stored as 5211 s, probed at 5210.96 s, its second window opening at exactly 1737 s.
  const judged = buildClipSelectionPlan({ ...input(5211), sourceProbeDurationSec: 5210.962721 });
  expect(judged.kind === "selection" && judged.windows.map(({ startSec, endSec }) => [startSec, endSec])).toEqual([[0, 1857], [1737, 3594], [3474, 5211]]);
});

describe("a source shorter than every chosen length", () => {
  const planFor = (contentPack: Partial<ContentPack>, over: Partial<ClipSelectionPlanInput> = {}) => buildClipSelectionPlan({ ...input(60), ...over, contentPack: { ...pack, ...contentPack } });
  const code = (contentPack: Partial<ContentPack>, over: Partial<ClipSelectionPlanInput> = {}) => {
    try { planFor(contentPack, over); } catch (error) { return error instanceof WorkflowFailure ? `${error.code}:${error.disposition}` : "other"; }
    return null;
  };
  const refused = "clip_length_exceeds_source:permanent";

  test("is refused at 29 999 ms and planned at 30 000 ms, by the exact probed length", () => {
    // The stored duration is whole seconds, so only the probe can tell these apart.
    expect(code({ clipLengthRanges: ["30_to_59s"] }, { sourceDurationSec: 30, sourceProbeDurationSec: 29.999 })).toBe(refused);
    expect(code({ clipLengthRanges: ["30_to_59s"] }, { sourceDurationSec: 30, sourceProbeDurationSec: 30 })).toBeNull();
    // Half a millisecond short is short: the edge rounds inward, as a cut's does.
    expect(code({ clipLengthRanges: ["30_to_59s"] }, { sourceDurationSec: 30, sourceProbeDurationSec: 29.9996 })).toBe(refused);
    // The smallest chosen length decides.
    expect(code({ clipLengthRanges: ["under_30s", "90s_to_3m"] }, { sourceDurationSec: 30, sourceProbeDurationSec: 29.999 })).toBeNull();
  });

  test("measures the processed range, cut where the source ends", () => {
    const clipLengthRanges: ContentPack["clipLengthRanges"] = ["30_to_59s"];
    expect(code({ clipLengthRanges, processingStartSec: 10, processingEndSec: 39 })).toBe(refused);
    expect(code({ clipLengthRanges, processingStartSec: 10, processingEndSec: 40 })).toBeNull();
    expect(code({ clipLengthRanges, processingStartSec: 31, processingEndSec: 90 })).toBe(refused);
    expect(code({ clipLengthRanges, processingStartSec: 30, processingEndSec: 90 })).toBeNull();
  });

  test("comes before the speech check, and never applies to Auto or to a caption-only run", () => {
    const silent = { utterances: [], fullText: "", sourceDurationSec: 20, sourceProbeDurationSec: 20 };
    expect(code({ clipLengthRanges: ["30_to_59s"] }, silent)).toBe(refused);
    expect(code({ clipLengthRanges: ["auto"] }, silent)).toBe("source_has_no_speech:permanent");
    expect(code({ clipLengthRanges: ["auto"] }, { sourceDurationSec: 5, sourceProbeDurationSec: 5 })).toBeNull();
    expect(planFor({ clipLengthRanges: ["90s_to_3m"], mode: "caption_only" }, { sourceDurationSec: 20, sourceProbeDurationSec: 20 }).kind).toBe("caption_only");
  });
});
