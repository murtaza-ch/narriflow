import { describe, expect, test } from "bun:test";
import type { TranscriptUtterance } from "@narriflow/validators";
import {
  FIT_WORD_TARGET_PX_PER_SEC,
  TIMELINE_BASE_PX_PER_SEC,
  TIMELINE_ZOOM_MAX,
  TIMELINE_ZOOM_MIN,
  zoomForFitToSentence,
  zoomForFitToWord,
} from "./timeline-zoom";

function utterance(
  index: number,
  startSec: number,
  words: { word: string; startSec: number; endSec: number }[],
): TranscriptUtterance {
  return {
    index,
    speaker: 0,
    speakerLabel: "Speaker 1",
    startSec,
    endSec: words.at(-1)?.endSec ?? startSec,
    text: words.map((w) => w.word).join(" ") || "x",
    confidence: 1,
    words: words.map((w) => ({ ...w, confidence: 1 })),
  };
}

describe("zoomForFitToWord / zoomForFitToSentence", () => {
  test("targets the fit constants and clamps to the timeline zoom range", () => {
    const utterances = [utterance(0, 0, [{ word: "hi", startSec: 0, endSec: 0.5 }])];
    const zoom = zoomForFitToWord(utterances);
    expect(zoom).toBeCloseTo(FIT_WORD_TARGET_PX_PER_SEC / TIMELINE_BASE_PX_PER_SEC);
    expect(zoom).toBeGreaterThanOrEqual(TIMELINE_ZOOM_MIN);
    expect(zoom).toBeLessThanOrEqual(TIMELINE_ZOOM_MAX);
    expect(zoomForFitToWord([])).toBe(1);
  });

  test("fit-to-sentence fits the full edited duration to the viewport and clamps", () => {
    expect(zoomForFitToSentence(10, 800)).toBe(1);
    expect(zoomForFitToSentence(60, 800)).toBeCloseTo(800 / (80 * 60));
    expect(zoomForFitToSentence(1, 10_000)).toBe(TIMELINE_ZOOM_MAX);
    expect(zoomForFitToSentence(0, 800)).toBe(1);
  });
});
