import { describe, expect, test } from "bun:test";
import type { ClipLayoutEvidence, ClipLayoutEvidenceFailure } from "@narriflow/validators";
import { chooseRenderLayoutEvidence, shouldPublishLayoutEvidence } from "./clip-layout-evidence-choice";

const SOURCE = "source:abc";
const evidence = (rangeStartSec: number, rangeEndSec: number, overrides: Partial<ClipLayoutEvidence> = {}): ClipLayoutEvidence => ({
  version: 2, engine: "scene-evidence-v2", sourceIdentity: SOURCE, analyzedAtISO: "2026-12-04T00:00:00.000Z",
  rangeStartSec, rangeEndSec, sourceWidth: 1920, sourceHeight: 1080, facecam: null, contentMotion: null,
  scenes: [{ startSec: rangeStartSec, endSec: rangeEndSec, content: "camera", group: false, facecam: false, subjects: [] }], ...overrides,
});
const failure: ClipLayoutEvidenceFailure = { engine: "scene-evidence-v2", version: 2, sourceIdentity: SOURCE, analyzedAtISO: "2026-12-04T00:00:00.000Z", state: "failed", reason: "analysis_unavailable" };
const window = { startSec: 10, endSec: 30 };

describe("shouldPublishLayoutEvidence", () => {
  test("fills an empty slot even when the clip was edited since the preparation was admitted", () => {
    expect(shouldPublishLayoutEvidence({ stored: null, incoming: evidence(6, 34), window })).toBe(true);
  });
  test("a window that moved still publishes when the range reaches it", () => {
    expect(shouldPublishLayoutEvidence({ stored: null, incoming: evidence(6, 34), window: { startSec: 12, endSec: 20 } })).toBe(true);
    expect(shouldPublishLayoutEvidence({ stored: null, incoming: evidence(6, 34), window: { startSec: 34, endSec: 50 } })).toBe(false);
  });
  test("null never clears stored evidence", () => {
    expect(shouldPublishLayoutEvidence({ stored: evidence(6, 34), incoming: null, window })).toBe(false);
  });
  test("a stored v1 or malformed value reads as empty", () => {
    expect(shouldPublishLayoutEvidence({ stored: { version: 1 }, incoming: evidence(6, 34), window })).toBe(true);
  });
  test("better coverage replaces, worse coverage does not, equal ranges keep", () => {
    expect(shouldPublishLayoutEvidence({ stored: evidence(14, 34), incoming: evidence(6, 34), window })).toBe(true);
    expect(shouldPublishLayoutEvidence({ stored: evidence(6, 34), incoming: evidence(14, 34), window })).toBe(false);
    expect(shouldPublishLayoutEvidence({ stored: evidence(6, 34), incoming: evidence(6, 34), window })).toBe(false);
  });
  test("trim, export, un-trim: a tie at full coverage never narrows stored evidence", () => {
    const trimmed = { startSec: 20, endSec: 30 };
    // stored 6-54 (from the 10-50 clip), incoming 16-34 (from the trimmed export): both fully cover 20-30.
    expect(shouldPublishLayoutEvidence({ stored: evidence(6, 54), incoming: evidence(16, 34), window: trimmed })).toBe(false);
    // the other way round the wider range wins.
    expect(shouldPublishLayoutEvidence({ stored: evidence(16, 34), incoming: evidence(6, 54), window: trimmed })).toBe(true);
    // wider on one side only still contains the stored range.
    expect(shouldPublishLayoutEvidence({ stored: evidence(16, 34), incoming: evidence(16, 54), window: trimmed })).toBe(true);
    // overlapping but neither contains the other: keep what is stored.
    expect(shouldPublishLayoutEvidence({ stored: evidence(6, 34), incoming: evidence(16, 54), window: trimmed })).toBe(false);
  });
  test("strictly better coverage publishes even over a wider stored range", () => {
    expect(shouldPublishLayoutEvidence({ stored: evidence(0, 24), incoming: evidence(8, 34), window })).toBe(true);
  });
  test("partial replaces nothing better but fills a failure", () => {
    expect(shouldPublishLayoutEvidence({ stored: failure, incoming: evidence(14, 34), window })).toBe(true);
  });
  test("a failure fills empty or replaces a failure, never measured evidence", () => {
    expect(shouldPublishLayoutEvidence({ stored: null, incoming: failure, window })).toBe(true);
    expect(shouldPublishLayoutEvidence({ stored: failure, incoming: failure, window })).toBe(true);
    expect(shouldPublishLayoutEvidence({ stored: evidence(6, 34), incoming: failure, window })).toBe(false);
  });
  test("stored evidence of another source does not outrank the incoming one", () => {
    expect(shouldPublishLayoutEvidence({ stored: evidence(6, 34, { sourceIdentity: "source:other" }), incoming: evidence(14, 34), window })).toBe(true);
    expect(shouldPublishLayoutEvidence({ stored: evidence(0, 60, { sourceIdentity: "source:other" }), incoming: evidence(16, 34), window })).toBe(true);
  });
});

describe("chooseRenderLayoutEvidence", () => {
  const base = { window, sourceIdentity: SOURCE };
  test("the clip's evidence wins when it fully covers the window", () => {
    const clip = evidence(6, 34), prepared = evidence(8, 32);
    expect(chooseRenderLayoutEvidence({ ...base, clipEvidence: clip, prepared })).toEqual(clip);
  });
  test("the preparation's result fills in when the clip has none, partial, failed, v1 or another source's", () => {
    const prepared = evidence(8, 32);
    for (const clipEvidence of [null, evidence(14, 34), failure, { version: 1 }, evidence(6, 34, { sourceIdentity: "source:other" })])
      expect(chooseRenderLayoutEvidence({ ...base, clipEvidence, prepared })).toEqual(prepared);
  });
  test("with neither, the render carries null", () => {
    expect(chooseRenderLayoutEvidence({ ...base, clipEvidence: null, prepared: null })).toBeNull();
  });
});
