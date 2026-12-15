import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { buildGenerationContentPack, CLIP_SELECTION_PASSES, type TranscriptUtterance } from "@narriflow/validators";
import { buildClipEditorRequest, type ClipEditorRawClip } from "./clip-editor-pass";
import fixture from "./clip-selection-auto-prompts.fixture.json";
import { clipEditorContract } from "./clip-selection-input";
import { buildClipSelectionPlan, clipSelectionWindowPrompt, type ClipSelectionPlanInput } from "./clip-selection-plan";
import { SYSTEM_PROMPT } from "./clip-selection-policy";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** The fixture was written by the build before clip limits and clip lengths, from the default Auto settings. */
test("Auto with no limit sends the prompts the judged Auto sent, byte for byte, in five passes", async () => {
  const { projectTitle, sourceDurationSec, sourceProbeDurationSec, fullText, speakerCount, sourceLanguageCode, audienceDataLine } = fixture.planning;
  const contentPack = buildGenerationContentPack();
  const input: ClipSelectionPlanInput = { projectTitle, sourceDurationSec, sourceProbeDurationSec, fullText, speakerCount, sourceLanguageCode, audienceDataLine,
    contentPack, utterances: fixture.planning.utterances as TranscriptUtterance[] };
  const plan = buildClipSelectionPlan(input);
  if (plan.kind !== "selection") throw new Error("Expected a selection plan");

  expect(sha256(SYSTEM_PROMPT)).toBe(fixture.expected.proposerSystemSha256);
  expect(plan.windows.map((window) => clipSelectionWindowPrompt(input, plan, window))).toEqual(fixture.expected.proposerUser);

  expect(sha256((await clipEditorContract()).systemPrompt)).toBe(fixture.expected.editorSystemSha256);
  const request = buildClipEditorRequest({ plan, rawClips: fixture.rawClips as ClipEditorRawClip[], projectTitle, sourceLanguageCode, clipLengthRanges: contentPack.clipLengthRanges });
  expect(request.userPrompt).toBe(fixture.expected.editorUser);
  expect(CLIP_SELECTION_PASSES).toBe(5);
});
