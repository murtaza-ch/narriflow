import { expect, test } from "bun:test";
import { CLIP_PREPARATION_POLICY, clipPreparationSpeech } from "./clip-preparation-policy";

test("speech for the preparation is every source utterance touching the padded window, in order", () => {
  const said = (index: number, startSec: number, endSec: number) => ({ index, speaker: 0, speakerLabel: "A", startSec, endSec, text: "w", confidence: 1, words: [] });
  const utterances = [said(4, 25, 30), said(3, 23, 26), said(2, 8, 12), said(1, 4, 6), said(0, 0, 3)];
  // Clip 10..20, padding 6..24: the head and tail neighbours count, the utterances wholly outside do not.
  expect(clipPreparationSpeech(utterances, { startSec: 6, endSec: 24 }).map(utterance => utterance.index)).toEqual([2, 3]);
  expect(clipPreparationSpeech(utterances, { startSec: 3, endSec: 6 }).map(utterance => utterance.index)).toEqual([1]);
  expect(clipPreparationSpeech([], { startSec: 0, endSec: 10 })).toEqual([]);
});

test("policy version 10 is part of the engine identity", () => {
  expect(CLIP_PREPARATION_POLICY.version).toBe(10);
});
