import { expect, test } from "bun:test";
import documents from "../../../apps/media/src/__fixtures__/render-golden/documents.json";
import { resolveClipRenderTiming } from "@narriflow/validators";
import { clipPreparationTiming, clipPreparationPreviewWindow, clipPreparationSpeech } from "./clip-preparation-policy";
import type { ClipPreparationInput } from "@narriflow/validators/clip-preparation";

test("caption-only observations and proxy retain the exact whole-source render window beyond the clip compiler maximum", () => {
  const input = { llmModel: "caption-only", document: { ...documents.cases["solo-auto-vertical"].document, clipStartSec: 0, clipEndSec: 600 },
    sourceProbe: { durationSec: 600, video: null, audio: null, facts: { format: { name: "fixture", startTimeSec: 0, durationSec: 600, sizeBytes: 100, bitRate: null }, attachedPictureCount: 0, videos: [], audios: [] } } } satisfies Pick<ClipPreparationInput, "llmModel" | "document" | "sourceProbe">;
  expect(clipPreparationTiming(input)).toEqual(resolveClipRenderTiming({ llmModel: input.llmModel, startSec: 0, endSec: 600, utterances: input.document.transcriptSlice }));
  expect(clipPreparationTiming(input).durationSec).toBe(600);
  expect(clipPreparationPreviewWindow(input)).toEqual({ startSec: 0, endSec: 600, durationSec: 600 });
  const detected = { ...input, llmModel: "fixture" };
  expect(clipPreparationTiming(detected)).toEqual(resolveClipRenderTiming({ llmModel: detected.llmModel, startSec: 0, endSec: 600, utterances: detected.document.transcriptSlice }));
});

test("speech for the preparation is every source utterance touching the padded window, in order", () => {
  const said = (index: number, startSec: number, endSec: number) => ({ index, speaker: 0, speakerLabel: "A", startSec, endSec, text: "w", confidence: 1, words: [] });
  const utterances = [said(4, 25, 30), said(3, 23, 26), said(2, 8, 12), said(1, 4, 6), said(0, 0, 3)];
  // Clip 10..20, padding 6..24: the head and tail neighbours count, the utterances wholly outside do not.
  expect(clipPreparationSpeech(utterances, { startSec: 6, endSec: 24 }).map(utterance => utterance.index)).toEqual([2, 3]);
  expect(clipPreparationSpeech(utterances, { startSec: 3, endSec: 6 }).map(utterance => utterance.index)).toEqual([1]);
  expect(clipPreparationSpeech([], { startSec: 0, endSec: 10 })).toEqual([]);
});
