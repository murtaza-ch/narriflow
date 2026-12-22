import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { buildGenerationContentPack, type ClipLengthRange, type TranscriptUtterance } from "@narriflow/validators";
import { buildClipEditorRequest, type ClipEditorRawClip } from "./clip-editor-pass";
import fixture from "./clip-selection-auto-prompts.fixture.json";
import { clipSelectionContract } from "./clip-selection-input";
import { buildClipSelectionPlan, clipSelectionWindowPrompt, type ClipSelectionPlanInput } from "./clip-selection-plan";
import { plannedProposerRows } from "./clip-selection-preparation";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** Every prompt the fixture's source gets under these clip lengths. */
async function promptsFor(clipLengthRanges: ClipLengthRange[]) {
  const { projectTitle, sourceDurationSec, sourceProbeDurationSec, fullText, speakerCount, sourceLanguageCode, audienceDataLine } = fixture.planning;
  const input: ClipSelectionPlanInput = { projectTitle, sourceDurationSec, sourceProbeDurationSec, fullText, speakerCount, sourceLanguageCode, audienceDataLine,
    contentPack: { ...buildGenerationContentPack(), clipLengthRanges }, utterances: fixture.planning.utterances as TranscriptUtterance[] };
  const plan = buildClipSelectionPlan(input);
  if (plan.kind !== "selection") throw new Error("Expected a selection plan");
  const { systemPrompts } = await clipSelectionContract(clipLengthRanges), search = plan.searches[0]!;
  expect(plan.searches).toHaveLength(1);
  expect(Object.keys(systemPrompts)).toEqual(["short"]);
  return { rows: plannedProposerRows(input, plan), proposerSystem: systemPrompts.short!.proposer, proposerUser: search.windows.map((window) => clipSelectionWindowPrompt(input, plan, search, window)),
    editorSystem: systemPrompts.short!.editor, editorUser: buildClipEditorRequest({ plan, search, rawClips: fixture.rawClips as ClipEditorRawClip[], projectTitle, sourceLanguageCode }).userPrompt };
}

/** The fixture was written by the build before clip limits and clip lengths, from the default Auto settings. Its tone line was removed with that setting. */
test("Auto with no limit sends the prompts the judged Auto sent, byte for byte, in five passes", async () => {
  const auto = await promptsFor(["auto"]);
  expect(sha256(auto.proposerSystem)).toBe(fixture.expected.proposerSystemSha256);
  expect(auto.proposerUser).toEqual(fixture.expected.proposerUser);
  expect(sha256(auto.editorSystem)).toBe(fixture.expected.editorSystemSha256);
  expect(auto.editorUser).toBe(fixture.expected.editorUser);
  // What is sent is the planned rows: the same window prompts, five times.
  expect(auto.rows.map((row) => [row.windowIndex, row.userPrompt])).toEqual(Array.from({ length: 5 }, () => fixture.expected.proposerUser).flat().map((prompt, slot) => [slot, prompt]));
});

test("chosen lengths change the length rules of the four prompts and nothing else: two ranges with a gap between them", async () => {
  const auto = await promptsFor(["auto"]), chosen = await promptsFor(["under_30s", "90s_to_3m"]);
  const swap = (text: string | null, from: string, to: string) => {
    expect(text!.split(from)).toHaveLength(2);
    return text!.replace(from, to);
  };
  expect(chosen.proposerSystem).toBe(swap(auto.proposerSystem, `- Each returned clip must stay within the request's required duration window.
- Prefer complete clips within the request's preferred duration window unless a longer story arc within the required window is clearly stronger.
`, "- The duration of each returned clip must be one of the request's allowed clip durations.\n"));
  expect(chosen.proposerUser).toEqual(auto.proposerUser.map((prompt) => swap(prompt, `Target clip duration: ~45 seconds
Required duration window: 25-180 seconds
Preferred duration window: 30-180 seconds
`, `Allowed clip durations: at least 10 and under 30 seconds, or 90 to 180 seconds.
Propose only moments whose natural length fits one of these. Do not stretch a short moment or cut a story short to fit.
`)));
  expect(chosen.editorSystem).toBe(swap(auto.editorSystem, "The hard bounds in the request are inclusive.", "Honour the hard bounds in the request exactly as they are written."));
  expect(chosen.editorUser).toBe(swap(auto.editorUser, "Hard bounds 25–180 seconds. Choose the length the content needs.",
    "Hard bounds: at least 10 and under 30 seconds, or 90 to 180 seconds. Any other length is invalid. Choose the length the content needs."));
});

test("ranges that touch are one interval in the prompts", async () => {
  expect((await promptsFor(["under_30s", "30_to_59s"])).editorUser).toContain("Hard bounds: at least 10 and under 60 seconds. Any other length");
  expect((await promptsFor(["60_to_89s", "90s_to_3m"])).proposerUser[0]).toContain("Allowed clip durations: 60 to 180 seconds.");
});
