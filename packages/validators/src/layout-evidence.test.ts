import { describe, expect, test } from "bun:test";
import {
  clipLayoutEvidenceSchema,
  isClipLayoutEvidenceFailure,
  layoutEvidenceCoverage,
  parseClipLayoutEvidence,
} from "./layout-evidence";

const subject = (overrides: Record<string, unknown> = {}) => ({
  id: "face-a",
  cx: 0.3,
  cy: 0.4,
  h: 0.2,
  presence: 0.9,
  speechShare: 0.8,
  track: [
    { timeSec: 6, cx: 0.3, cy: 0.4 },
    { timeSec: 7.5, cx: 0.32, cy: 0.41 },
  ],
  ...overrides,
});

const scene = (startSec: number, endSec: number, overrides: Record<string, unknown> = {}) => ({
  startSec,
  endSec,
  group: false,
  facecam: false,
  subjects: [],
  dividers: [],
  ...overrides,
});

const evidence = (overrides: Record<string, unknown> = {}) => ({
  version: 2,
  engine: "scene-evidence-v3",
  sourceIdentity: "source:abc",
  analyzedAtISO: "2026-12-04T10:00:00.000Z",
  rangeStartSec: 6,
  rangeEndSec: 15,
  sourceWidth: 1920,
  sourceHeight: 1080,
  facecam: null,
  contentMotion: "moving",
  scenes: [scene(6, 10, { subjects: [subject()] }), scene(10, 15)],
  ...overrides,
});

const failure = {
  version: 2,
  engine: "scene-evidence-v3",
  state: "failed",
  reason: "detection_unavailable",
  sourceIdentity: "source:abc",
  analyzedAtISO: "2026-12-04T10:00:00.000Z",
};

describe("clipLayoutEvidenceSchema", () => {
  test("accepts contiguous scenes covering the analysed range", () => {
    expect(clipLayoutEvidenceSchema.safeParse(evidence()).success).toBe(true);
  });

  test("accepts a facecam rect and float slack at scene boundaries", () => {
    const value = evidence({
      facecam: { x: 0.7, y: 0.7, w: 0.25, h: 0.25 },
      scenes: [scene(6, 10.0004), scene(10.0002, 15.0005, { facecam: true })],
    });
    expect(clipLayoutEvidenceSchema.safeParse(value).success).toBe(true);
  });

  test("rejects a gap, an overlap, a late start or a short end", () => {
    for (const scenes of [
      [scene(6, 10), scene(10.5, 15)],
      [scene(6, 10), scene(9.5, 15)],
      [scene(6.5, 10), scene(10, 15)],
      [scene(6, 10), scene(10, 14)],
    ]) {
      expect(clipLayoutEvidenceSchema.safeParse(evidence({ scenes })).success).toBe(false);
    }
  });

  test("rejects an empty or reversed scene", () => {
    expect(clipLayoutEvidenceSchema.safeParse(evidence({ scenes: [] })).success).toBe(false);
    expect(
      clipLayoutEvidenceSchema.safeParse(evidence({ scenes: [scene(6, 6), scene(6, 15)] })).success,
    ).toBe(false);
  });

  test("rejects a range that ends before it starts", () => {
    expect(
      clipLayoutEvidenceSchema.safeParse(
        evidence({ rangeStartSec: 15, rangeEndSec: 6, scenes: [scene(15, 15.5)] }),
      ).success,
    ).toBe(false);
  });

  test("rejects the v1 clip-window fields", () => {
    expect(clipLayoutEvidenceSchema.safeParse(evidence({ clipStartSec: 10 })).success).toBe(false);
    expect(clipLayoutEvidenceSchema.safeParse(evidence({ deletedRanges: [] })).success).toBe(false);
  });

  test("holds at most 128 scenes", () => {
    const scenes = (count: number) =>
      Array.from({ length: count }, (_, index) => scene(6 + index * 0.05, 6 + (index + 1) * 0.05));
    expect(
      clipLayoutEvidenceSchema.safeParse(
        evidence({ rangeEndSec: 12.4, scenes: scenes(128) }),
      ).success,
    ).toBe(true);
    expect(
      clipLayoutEvidenceSchema.safeParse(
        evidence({ rangeEndSec: 12.45, scenes: scenes(129) }),
      ).success,
    ).toBe(false);
  });

  test("holds at most four subjects, unique and left to right", () => {
    const subjects = (count: number) =>
      Array.from({ length: count }, (_, index) =>
        subject({ id: `face-${index}`, cx: 0.1 + index * 0.15, track: [] }),
      );
    const withSubjects = (list: unknown[]) =>
      evidence({ scenes: [scene(6, 10, { subjects: list }), scene(10, 15)] });
    expect(clipLayoutEvidenceSchema.safeParse(withSubjects(subjects(4))).success).toBe(true);
    expect(clipLayoutEvidenceSchema.safeParse(withSubjects(subjects(5))).success).toBe(false);
    expect(
      clipLayoutEvidenceSchema.safeParse(withSubjects([...subjects(2)].reverse())).success,
    ).toBe(false);
    expect(
      clipLayoutEvidenceSchema.safeParse(
        withSubjects([subject({ track: [] }), subject({ cx: 0.6, track: [] })]),
      ).success,
    ).toBe(false);
  });

  test("holds at most 24 track keys, increasing in time inside the scene", () => {
    const keys = (count: number) =>
      Array.from({ length: count }, (_, index) => ({ timeSec: 6 + index * 0.1, cx: 0.3, cy: 0.4 }));
    const withTrack = (track: unknown[]) =>
      evidence({ scenes: [scene(6, 10, { subjects: [subject({ track })] }), scene(10, 15)] });
    expect(clipLayoutEvidenceSchema.safeParse(withTrack(keys(24))).success).toBe(true);
    expect(clipLayoutEvidenceSchema.safeParse(withTrack(keys(25))).success).toBe(false);
    expect(clipLayoutEvidenceSchema.safeParse(withTrack(keys(3).reverse())).success).toBe(false);
    expect(
      clipLayoutEvidenceSchema.safeParse(withTrack([{ timeSec: 12, cx: 0.3, cy: 0.4 }])).success,
    ).toBe(false);
  });

  test("requires each scene's dividers, in frame and left to right", () => {
    const { dividers: _, ...withoutDividers } = scene(6, 15);
    expect(clipLayoutEvidenceSchema.safeParse(evidence({ scenes: [withoutDividers] })).success).toBe(false);
    const withDividers = (dividers: unknown[]) => evidence({ scenes: [scene(6, 15, { dividers })] });
    expect(clipLayoutEvidenceSchema.safeParse(withDividers([{ x: 0.5, w: 0.01 }])).success).toBe(true);
    expect(clipLayoutEvidenceSchema.safeParse(withDividers([{ x: 1.2, w: 0.01 }])).success).toBe(false);
    expect(clipLayoutEvidenceSchema.safeParse(withDividers([{ x: 0.5 }])).success).toBe(false);
    expect(
      clipLayoutEvidenceSchema.safeParse(withDividers([{ x: 0.66, w: 0 }, { x: 0.33, w: 0 }])).success,
    ).toBe(false);
    const four = [0.2, 0.4, 0.6, 0.8].map((x) => ({ x, w: 0.01 }));
    expect(clipLayoutEvidenceSchema.safeParse(withDividers(four)).success).toBe(false);
  });

  test("rejects unknown fields and out-of-frame coordinates", () => {
    expect(clipLayoutEvidenceSchema.safeParse(evidence({ preferences: {} })).success).toBe(false);
    expect(
      clipLayoutEvidenceSchema.safeParse(
        evidence({ scenes: [scene(6, 10, { subjects: [subject({ cx: 1.2 })] }), scene(10, 15)] }),
      ).success,
    ).toBe(false);
  });
});

describe("parseClipLayoutEvidence", () => {
  test("reads evidence and failures", () => {
    const parsed = parseClipLayoutEvidence(evidence());
    expect(parsed).not.toBeNull();
    expect(parsed && isClipLayoutEvidenceFailure(parsed)).toBe(false);

    const failed = parseClipLayoutEvidence(failure);
    expect(failed && isClipLayoutEvidenceFailure(failed)).toBe(true);
  });

  test("reads absent, malformed and other versions as not analysed", () => {
    expect(parseClipLayoutEvidence(null)).toBeNull();
    expect(parseClipLayoutEvidence(undefined)).toBeNull();
    expect(parseClipLayoutEvidence({ scenes: [] })).toBeNull();
    expect(parseClipLayoutEvidence(evidence({ version: 1 }))).toBeNull();
    expect(parseClipLayoutEvidence({ ...evidence(), engine: "scene-evidence-v1" })).toBeNull();
    expect(parseClipLayoutEvidence({ ...failure, version: 1, engine: "scene-evidence-v1" })).toBeNull();
    expect(parseClipLayoutEvidence({ ...failure, engine: "screen-layout-v1" })).toBeNull();
    expect(parseClipLayoutEvidence({ ...failure, reason: "no_face_detected" })).toBeNull();
  });
});

describe("layoutEvidenceCoverage", () => {
  const range = { rangeStartSec: 6, rangeEndSec: 15 };

  test("a window inside the range is fully covered, whatever is cut or trimmed in it", () => {
    expect(layoutEvidenceCoverage(range, { startSec: 10, endSec: 11 })).toBe("full");
    expect(layoutEvidenceCoverage(range, { startSec: 6, endSec: 15 })).toBe("full");
    expect(layoutEvidenceCoverage(range, { startSec: 5.97, endSec: 15.03 })).toBe("full");
  });

  test("a window that reaches past either edge is partially covered", () => {
    expect(layoutEvidenceCoverage(range, { startSec: 10, endSec: 21 })).toBe("partial");
    expect(layoutEvidenceCoverage(range, { startSec: 2, endSec: 12 })).toBe("partial");
  });

  test("a window that shares nothing with the range is not covered", () => {
    expect(layoutEvidenceCoverage(range, { startSec: 20, endSec: 30 })).toBe("none");
    expect(layoutEvidenceCoverage(range, { startSec: 0, endSec: 6.02 })).toBe("none");
  });
});
