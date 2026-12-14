import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { contentPackSchema, type TranscriptUtterance } from "@narriflow/validators";
import { buildClipSelectionPlan, clipSelectionWindowPrompt, type ClipSelectionPlanInput } from "./clip-selection-plan";
import { CLIP_SELECTION_CANDIDATES_PER_WINDOW } from "./clip-selection-policy";

const pack = contentPackSchema.parse({ outputTypes: ["short_clip"], clipCountTarget: 3, clipDurationSecTarget: 45, platformPlaybookVersion: "platform-playbook-v1" });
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

test("windows are equal slices of at most 30 minutes, each asking for 30 candidates whatever the pack's clip count", () => {
  expect(CLIP_SELECTION_CANDIDATES_PER_WINDOW).toBe(30);
  const poolLine = "Search the whole window. Return 30 candidates when there are that many worthwhile moments.";
  for (const [minutes, count] of [[5, 1], [30, 1], [37, 2], [87, 3], [131, 5], [180, 6]] as const) {
    const seconds = minutes * 60, slice = seconds / count;
    for (const clipCountTarget of [3, 30]) {
      const plan = planned({ ...input(seconds), contentPack: { ...pack, clipCountTarget } });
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
      // The plan carries no clip count: the requested count changes nothing.
      expect(Object.keys(plan).sort()).toEqual(["durationPolicy", "kind", "sourceDurationSec", "sourceUtterances", "totalDurationSec", "utterances", "windows"]);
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
