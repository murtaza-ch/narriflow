import { describe, expect, it } from "bun:test";
import { chooseSceneLayout, projectLayoutEvidence } from "@narriflow/composition-plan";
import {
  type ClipAspectRatio,
  clipLayoutEvidenceSchema,
  LAYOUT_EVIDENCE_ENGINE,
  LAYOUT_EVIDENCE_VERSION,
  LAYOUT_KINDS,
  type LayoutKind,
} from "@narriflow/validators";
import type { SpeechWord } from "./layout-engine";
import {
  type BuildSceneEvidenceParams,
  buildSceneEvidence,
  type SceneEvidence,
  type ScenePipDetection,
} from "./scene-evidence";
import PARITY_EXPECTED from "./scene-evidence.parity.json";
import type { MultiFaceSample } from "./two-up";

/** The 16:9 source frame these fixtures were detected on: the layout rule frames faces in crops of the real source. */
const withSource = (evidence: SceneEvidence) => ({ ...evidence, sourceWidth: 1280, sourceHeight: 720 });

// Fixture helpers mirror layout-engine.test.ts so the parity cases replay the
// old engine's fixtures exactly.

function face(cx: number, cy = 0.4, h = 0.2, m?: number, fm?: number) {
  return { cx, cy, w: h * 0.75, h, score: 0.9, m: m ?? null, fm: fm ?? null };
}
const talking = (cx: number) => face(cx, 0.4, 0.13, 0.08, 0.03);
const listening = (cx: number) => face(cx, 0.42, 0.13, 0.02, 0.03);

function samplesOver(
  duration: number,
  at: (t: number) => ReturnType<typeof face>[],
  fps = 4,
): MultiFaceSample[] {
  const out: MultiFaceSample[] = [];
  for (let t = 0; t < duration; t += 1 / fps) {
    out.push({ t: Math.round(t * 1000) / 1000, faces: at(t) });
  }
  return out;
}

const footage = { edge: 0.06, text: 0.001 };
const article = { edge: 0.45, text: 0.15 };
const withContent = (samples: MultiFaceSample[], at: (t: number) => MultiFaceSample["content"]) =>
  samples.map((sample) => ({ ...sample, content: at(sample.t) }));

type Fixture = Pick<BuildSceneEvidenceParams, "samples" | "sceneCuts" | "words" | "durationSec">;

const SPLIT_DEFAULTS: LayoutKind[] = ["fill", "fit", "split"];

function evidenceFor(fixture: Fixture, pip: ScenePipDetection | null = null): SceneEvidence {
  const evidence = buildSceneEvidence({ ...fixture, pip });
  if (!evidence) throw new Error("expected evidence");
  return evidence;
}

/**
 * Each scene's AI layout with the default checked layouts on one ratio, as the
 * plan chooses it: the uncut clip covers the whole range, and the plan joins a
 * sliver at either clip edge to its neighbour.
 */
function chosen(evidence: SceneEvidence, aspect: ClipAspectRatio, allowed = SPLIT_DEFAULTS) {
  const durationSec = evidence.scenes.at(-1)!.endSec;
  const projection = projectLayoutEvidence({
    evidence: { rangeStartSec: 0, rangeEndSec: durationSec, scenes: evidence.scenes },
    segments: [{ sourceStartSec: 0, sourceEndSec: durationSec, editedStartSec: 0 }],
    editedDurationSec: durationSec,
    window: { startSec: 0, endSec: durationSec },
  });
  return projection.scenes.map((scene) => ({
    startSec: scene.startSec,
    endSec: scene.endSec,
    layout: chooseSceneLayout(scene.scene, withSource(evidence), allowed, aspect),
  }));
}

/**
 * The deleted `buildAutoLayoutPlan`'s segments for each parity fixture, in the
 * new vocabulary (two-up = split, intent fit = fit, else fill), recorded
 * before ticket 06 removed it: "portrait" with two-up allowed, "square"
 * without.
 */
function oldLayouts(name: string, allowTwoUp: boolean) {
  const expected = (PARITY_EXPECTED as Record<string, { portrait: unknown; square: unknown }>)[name];
  if (!expected) throw new Error(`no recorded parity for ${name}`);
  return allowTwoUp ? expected.portrait : expected.square;
}

/** Wraps evidence in the stored envelope, so the schema's invariants run. */
function envelope(evidence: SceneEvidence, durationSec: number) {
  return clipLayoutEvidenceSchema.parse({
    version: LAYOUT_EVIDENCE_VERSION,
    engine: LAYOUT_EVIDENCE_ENGINE,
    sourceIdentity: "source",
    analyzedAtISO: new Date(0).toISOString(),
    rangeStartSec: 0,
    rangeEndSec: durationSec,
    sourceWidth: 1920,
    sourceHeight: 1080,
    ...evidence,
  });
}

// ---------------------------------------------------------------------------
// Parity with the old engine's default output
// ---------------------------------------------------------------------------

const wideAt = (leftScore: number, rightScore: number) => [
  { ...face(0.17, 0.23, 0.11), score: leftScore },
  { ...face(0.81, 0.22, 0.12), score: rightScore },
];
const multicamSamples = samplesOver(24, (t) =>
  t < 8
    ? [face(0.5, 0.42, 0.28)]
    : t < 16
      ? [face(0.25, 0.4, 0.12), face(0.7, 0.42, 0.12)]
      : [face(0.48, 0.44, 0.3)],
);
const wordsAlternating: SpeechWord[] = [
  { startSec: 0, endSec: 7.5, speaker: "A" },
  { startSec: 8, endSec: 11, speaker: "B" },
  { startSec: 11.2, endSec: 14, speaker: "A" },
  { startSec: 14.2, endSec: 16, speaker: "B" },
  { startSec: 16.2, endSec: 24, speaker: "B" },
];
const turnsAB: SpeechWord[] = [
  { startSec: 0, endSec: 9, speaker: "A" },
  { startSec: 9.4, endSec: 20, speaker: "B" },
];

/** Every default-path fixture the old `buildAutoLayoutPlan` tests used. */
const PARITY_FIXTURES: Record<string, Fixture> = {
  "camera cut rounded to detector milliseconds": {
    samples: [
      { t: 0, faces: [face(0.54, 0.35, 0.4)] },
      { t: 0.667, faces: [face(0.54, 0.35, 0.4)] },
      { t: 0.933, faces: wideAt(0.849, 0.853) },
      { t: 1.2, faces: wideAt(0.836, 0.849) },
      { t: 1.467, faces: wideAt(0.868, 0.849) },
      ...samplesOver(4, () => wideAt(0.87, 0.86)).map((sample) => ({
        ...sample,
        t: sample.t + 1.733,
      })),
    ],
    sceneCuts: [0.933333],
    words: [],
    durationSec: 5.733,
  },
  "four co-occurring subjects merged by seat clustering": {
    samples: samplesOver(10, () => [face(0.35), face(0.45), face(0.55), face(0.65)]),
    sceneCuts: [],
    words: [],
    durationSec: 10,
  },
  "multicam solo / two-shot / solo": {
    samples: multicamSamples,
    sceneCuts: [8, 16],
    words: wordsAlternating,
    durationSec: 24,
  },
  "single-camera talking head": {
    samples: samplesOver(24, () => [face(0.5, 0.42, 0.25)]),
    sceneCuts: [],
    words: [{ startSec: 0, endSec: 24, speaker: "A" }],
    durationSec: 24,
  },
  "moving subject in one shot": {
    samples: samplesOver(8, (t) => [face(0.25 + t * 0.05, 0.42, 0.24)]),
    sceneCuts: [],
    words: [],
    durationSec: 8,
  },
  "long track decimated with only the last frame moving": {
    samples: samplesOver(8, (t) => [face(t >= 7.75 ? 0.45 : 0.3, 0.42, 0.24)]),
    sceneCuts: [],
    words: [],
    durationSec: 8,
  },
  "fast camera pan": {
    samples: samplesOver(4, (t) => [face(0.76 - t * 0.15, 0.42, 0.3)]),
    sceneCuts: [],
    words: [],
    durationSec: 4,
  },
  "crowd collapsing to two lateral clusters": {
    samples: samplesOver(8, () => [
      face(0.14, 0.4, 0.13),
      face(0.25, 0.42, 0.13),
      face(0.66, 0.4, 0.13),
      face(0.77, 0.42, 0.13),
    ]),
    sceneCuts: [],
    words: [],
    durationSec: 8,
  },
  "no faces at all": {
    samples: samplesOver(20, () => []),
    sceneCuts: [5, 10],
    words: [],
    durationSec: 20,
  },
  "balanced two-person shot across speaker turns": {
    samples: samplesOver(20, (t) =>
      t < 9 ? [talking(0.25), listening(0.75)] : [listening(0.25), talking(0.75)],
    ),
    sceneCuts: [],
    words: turnsAB,
    durationSec: 20,
  },
  "rapid exchange in a balanced wide shot": {
    samples: samplesOver(12, () => [face(0.3, 0.4, 0.13), face(0.7, 0.42, 0.13)]),
    sceneCuts: [6],
    words: [
      { startSec: 0, endSec: 2, speaker: "A" },
      { startSec: 2.2, endSec: 4, speaker: "B" },
      { startSec: 4.2, endSec: 6, speaker: "A" },
      { startSec: 6.2, endSec: 8, speaker: "B" },
      { startSec: 8.2, endSec: 12, speaker: "A" },
    ],
    durationSec: 12,
  },
  "consecutive source cuts with matching framing": {
    samples: samplesOver(20, () => [face(0.5, 0.42, 0.28)]),
    sceneCuts: [10],
    words: [{ startSec: 0, endSec: 20, speaker: "A" }],
    durationSec: 20,
  },
  "rapid source cuts": {
    samples: samplesOver(14, (t) =>
      Math.floor(t / 0.7) % 2 === 0 ? [face(0.25, 0.4, 0.25)] : [face(0.75, 0.42, 0.25)],
    ),
    sceneCuts: Array.from({ length: 19 }, (_, i) => (i + 1) * 0.7),
    words: [],
    durationSec: 14,
  },
  "faceless shot between person shots": {
    samples: samplesOver(24, (t) =>
      t < 8 ? [face(0.3, 0.4, 0.28)] : t < 16 ? [] : [face(0.72, 0.42, 0.28)],
    ),
    sceneCuts: [8, 16],
    words: [],
    durationSec: 24,
  },
  "faceless footage between person shots": {
    samples: withContent(
      samplesOver(24, (t) =>
        t < 8 ? [face(0.3, 0.4, 0.28)] : t < 16 ? [] : [face(0.72, 0.42, 0.28)],
      ),
      () => footage,
    ),
    sceneCuts: [8, 16],
    words: [],
    durationSec: 24,
  },
  "faceless article after a person": {
    samples: withContent(
      samplesOver(16, (t) => (t < 8 ? [face(0.3, 0.4, 0.28)] : [])),
      (t) => (t < 8 ? footage : article),
    ),
    sceneCuts: [8],
    words: [],
    durationSec: 16,
  },
  "faceless clip with footage then article": {
    samples: withContent(samplesOver(20, () => []), (t) => (t < 10 ? footage : article)),
    sceneCuts: [10],
    words: [],
    durationSec: 20,
  },
  "source cuts a few frames inside the clip edges": {
    samples: withContent(
      samplesOver(12, (t) => (t < 11.9 ? [face(0.3 + t * 0.01, 0.4, 0.28)] : [])),
      () => article,
    ),
    sceneCuts: [0.08, 11.92],
    words: [],
    durationSec: 12,
  },
  "repeated edge cuts around a two-shot": {
    samples: withContent(
      samplesOver(10, (t) =>
        t >= 0.12 && t < 9.88 ? [face(0.25, 0.4, 0.2), face(0.75, 0.42, 0.2)] : [],
      ),
      () => article,
    ),
    sceneCuts: [0.04, 0.12, 9.88, 9.96],
    words: [],
    durationSec: 10,
  },
  "runaway source cuts": {
    samples: samplesOver(60, (t) =>
      Math.floor(t) % 2 === 0 ? [face(0.3, 0.4, 0.25)] : [face(0.7, 0.42, 0.25)],
    ),
    sceneCuts: Array.from({ length: 59 }, (_, i) => i + 1),
    words: [],
    durationSec: 60,
  },
};

describe("buildSceneEvidence parity with the old engine", () => {
  for (const [name, fixture] of Object.entries(PARITY_FIXTURES)) {
    it(`9:16 with Fill, Fit, Split = the old two-up plan: ${name}`, () => {
      expect(chosen(evidenceFor(fixture), "9:16")).toEqual(oldLayouts(name, true));
    });
    it(`1:1 (Fill, Fit only) = the old no-split plan: ${name}`, () => {
      expect(chosen(evidenceFor(fixture), "1:1", ["fill", "fit"])).toEqual(oldLayouts(name, false));
    });
    it(`satisfies the stored envelope's invariants: ${name}`, () => {
      expect(() => envelope(evidenceFor(fixture), fixture.durationSec)).not.toThrow();
    });
  }

  it("a dominant speaker the face map can attribute keeps the old single crop", () => {
    // The old dominant fixture, with the mouth signal the detector emits:
    // speaker A maps to the large left face, so A's share drives the demotion.
    const fixture: Fixture = {
      samples: samplesOver(20, () => [
        face(0.35, 0.4, 0.3, 0.08, 0.03),
        face(0.75, 0.45, 0.1, 0.02, 0.03),
      ]),
      sceneCuts: [10],
      words: [
        { startSec: 0, endSec: 9, speaker: "A" },
        { startSec: 10.5, endSec: 19, speaker: "A" },
      ],
      durationSec: 20,
    };
    const evidence = evidenceFor(fixture);
    expect(evidence.scenes.map((scene) => scene.subjects.map((s) => s.speechShare))).toEqual([
      [1, 0],
      [1, 0],
    ]);
    expect(chosen(evidence, "9:16").map((scene) => scene.layout)).toEqual(["fill", "fill"]);
  });

  it("returns null where the old engine returned no segments (truncated detection)", () => {
    const fixture: Fixture = {
      samples: samplesOver(15, () => [face(0.3, 0.4, 0.25)]),
      sceneCuts: [10, 20],
      words: [],
      durationSec: 30,
    };
    expect(buildSceneEvidence({ ...fixture, pip: null })).toBeNull();
    expect(buildSceneEvidence({ ...fixture, samples: [], pip: null })).toBeNull();
  });
});

describe("buildSceneEvidence intentional differences from the old engine", () => {
  it("without a face map, speech no longer demotes a two-shot: both people stay in Split", () => {
    // The old engine demoted on unattributed speech plus the larger face. The
    // evidence never guesses whose voice it is, so speechShare is null.
    const fixture: Fixture = {
      samples: samplesOver(20, () => [face(0.35, 0.4, 0.3), face(0.75, 0.45, 0.1)]),
      sceneCuts: [10],
      words: [
        { startSec: 0, endSec: 9, speaker: "A" },
        { startSec: 10.5, endSec: 19, speaker: "A" },
      ],
      durationSec: 20,
    };
    // The old engine gave ["fill", "fill"] here.
    const evidence = evidenceFor(fixture);
    expect(evidence.scenes.every((scene) => scene.subjects.every((s) => s.speechShare === null))).toBe(true);
    expect(chosen(evidence, "9:16").map((scene) => scene.layout)).toEqual(["split", "split"]);
  });

  it("only more than four faces make a crowd: two faces before a third joins get Split", () => {
    const fixture: Fixture = {
      samples: samplesOver(4, (t) =>
        t < 2
          ? [face(0.25, 0.4, 0.13), face(0.75, 0.42, 0.13)]
          : [face(0.35, 0.4, 0.13), face(0.44, 0.42, 0.13), face(0.53, 0.4, 0.13)],
      ),
      sceneCuts: [],
      words: [],
      durationSec: 4,
    };
    // The old engine gave ["fit", "fit"] here.
    const evidence = evidenceFor(fixture);
    expect(evidence.scenes.map((scene) => scene.subjects.length)).toEqual([2, 3]);
    // The three faces 0.09 apart cannot each get a Three tile: group → Fit.
    expect(chosen(evidence, "9:16", [...LAYOUT_KINDS]).map((scene) => scene.layout)).toEqual([
      "split",
      "fit",
    ]);
  });
});

// ---------------------------------------------------------------------------
// Evidence content
// ---------------------------------------------------------------------------

describe("buildSceneEvidence source time", () => {
  it("shifts scene bounds and track keys by the range's start, and nothing else", () => {
    const fixture: Fixture = {
      samples: samplesOver(12, (t) => (t < 6 ? [face(0.3 + t * 0.01, 0.4, 0.28)] : [face(0.7, 0.4, 0.28)])),
      sceneCuts: [6],
      words: [],
      durationSec: 12,
    };
    const relative = evidenceFor(fixture);
    const shifted = buildSceneEvidence({ ...fixture, pip: null, originSec: 100 })!;
    expect(shifted.scenes.map((scene) => [scene.startSec, scene.endSec])).toEqual([[100, 106], [106, 112]]);
    expect(relative.scenes.some((scene) => scene.subjects.some((subject) => subject.track.length > 0))).toBe(true);
    for (const [index, scene] of shifted.scenes.entries()) {
      expect(scene.subjects.map((subject) => subject.track.map((key) => key.timeSec - 100))).toEqual(
        relative.scenes[index]!.subjects.map((subject) => subject.track.map((key) => key.timeSec)),
      );
      expect(scene.subjects.map(({ track: _track, id: _id, ...rest }) => rest)).toEqual(
        relative.scenes[index]!.subjects.map(({ track: _track, id: _id, ...rest }) => rest),
      );
    }
  });
});

describe("buildSceneEvidence subjects", () => {
  const params = (samples: MultiFaceSample[], extra: Partial<BuildSceneEvidenceParams> = {}) => ({
    samples,
    sceneCuts: [],
    words: [],
    durationSec: 10,
    pip: null,
    ...extra,
  });

  it("emits up to four co-observed subjects left to right, and a 4-person panel gets Four", () => {
    const evidence = buildSceneEvidence(
      params(samplesOver(10, () => [face(0.8), face(0.2), face(0.6), face(0.4)])),
    )!;
    const [scene] = evidence.scenes;
    expect(scene!.group).toBe(false);
    expect(scene!.subjects.map((subject) => subject.cx)).toEqual([0.2, 0.4, 0.6, 0.8]);
    expect(scene!.subjects.map((subject) => subject.id)).toEqual([
      "scene:0:subject:0",
      "scene:0:subject:1",
      "scene:0:subject:2",
      "scene:0:subject:3",
    ]);
    expect(chooseSceneLayout(scene!, withSource(evidence), [...LAYOUT_KINDS], "9:16")).toBe("four");
  });

  it("a 3-person panel gets Three", () => {
    // Faces 0.1 tall: the primary's full-width Three tile (zoomed on the 0.2 face) then shows none of the others.
    // (At 0.2 tall it would show the middle face's left half, so the scene is a group and gets Fit.)
    const evidence = buildSceneEvidence(
      params(samplesOver(10, () => [face(0.2, 0.4, 0.1), face(0.5, 0.4, 0.1), face(0.8, 0.4, 0.1)])),
    )!;
    expect(evidence.scenes[0]!.subjects).toHaveLength(3);
    expect(chooseSceneLayout(evidence.scenes[0]!, withSource(evidence), [...LAYOUT_KINDS], "9:16")).toBe(
      "three",
    );
  });

  it("more than four faces is a group", () => {
    const evidence = buildSceneEvidence(
      params(samplesOver(10, () => [0.1, 0.3, 0.5, 0.7, 0.9].map((cx) => face(cx)))),
    )!;
    expect(evidence.scenes[0]!.group).toBe(true);
    expect(chooseSceneLayout(evidence.scenes[0]!, withSource(evidence), [...LAYOUT_KINDS], "9:16")).toBe("fit");
  });

  it("a small or brief second face makes the scene a group (keeps both in Fit)", () => {
    const small = buildSceneEvidence(
      params(samplesOver(10, () => [face(0.3, 0.4, 0.25), face(0.75, 0.4, 0.05)])),
    )!;
    expect(small.scenes[0]!.group).toBe(true);
    const brief = buildSceneEvidence(
      params(
        // Seen in every other sample: co-observed, but present only half the time.
        samplesOver(10, (t) =>
          Math.floor(t * 4) % 2 === 0
            ? [face(0.3, 0.4, 0.2), face(0.75, 0.4, 0.2)]
            : [face(0.3, 0.4, 0.2)],
        ),
      ),
    )!;
    expect(brief.scenes[0]!.subjects[0]!.presence).toBeLessThan(0.55);
    expect(brief.scenes[0]!.group).toBe(true);
  });

  it("a face position never seen with the others makes the scene a group", () => {
    // Two faces in every sample, but the second alternates between two seats
    // that are never on screen together: three positions, two co-observed.
    const evidence = buildSceneEvidence(
      params(
        samplesOver(10, (t) => [
          face(0.2, 0.4, 0.2),
          face(Math.floor(t * 4) % 2 === 0 ? 0.5 : 0.8, 0.4, 0.2),
        ]),
      ),
    )!;
    const [scene] = evidence.scenes;
    expect(scene!.subjects).toHaveLength(2);
    expect(scene!.subjects.every((subject) => subject.presence === 1)).toBe(true);
    expect(scene!.group).toBe(true);
  });

  it("maps speech to faces with the mouth signal, or leaves it null", () => {
    const samples = samplesOver(20, (t) =>
      t < 9 ? [talking(0.25), listening(0.75)] : [listening(0.25), talking(0.75)],
    );
    const mapped = buildSceneEvidence({ ...params(samples), durationSec: 20, words: turnsAB })!;
    const shares = mapped.scenes[0]!.subjects.map((subject) => subject.speechShare!);
    expect(shares[0]).toBeCloseTo(9 / 19.6, 5);
    expect(shares[1]).toBeCloseTo(10.6 / 19.6, 5);
    const silent = buildSceneEvidence({ ...params(samples), durationSec: 20 })!;
    expect(silent.scenes[0]!.subjects.map((subject) => subject.speechShare)).toEqual([null, null]);
  });

  it("tracks raw face centres within the scene, at most 24 keys", () => {
    const evidence = buildSceneEvidence(
      params(samplesOver(10, (t) => [face(0.25 + t * 0.05, 0.42, 0.24)])),
    )!;
    const { track } = evidence.scenes[0]!.subjects[0]!;
    expect(track.length).toBeLessThanOrEqual(24);
    expect(track[0]!.timeSec).toBe(0);
    expect(track.at(-1)!.timeSec).toBe(10);
    expect(track[0]!.cx).toBeLessThan(track.at(-1)!.cx);
    // Headroom is the plan's job: the track's cy is the face's own.
    expect(track.every((key) => key.cy === 0.42)).toBe(true);
  });

  it("scenes shorter than a second carry no tracks", () => {
    const evidence = buildSceneEvidence({
      ...params(samplesOver(4, () => [face(0.5, 0.42, 0.25)])),
      sceneCuts: [1.5, 2.3],
      durationSec: 4,
    })!;
    expect(evidence.scenes.map((scene) => scene.subjects[0]!.track.length > 0)).toEqual([
      true,
      false,
      true,
    ]);
  });

  it("caps scenes at 128 by merging the shortest into its shorter neighbour", () => {
    const durationSec = 200;
    const cuts = Array.from({ length: 199 }, (_, i) => i + 1 + (i % 2 === 0 ? 0.25 : 0));
    const evidence = buildSceneEvidence({
      ...params(samplesOver(durationSec, () => [face(0.5, 0.42, 0.25)])),
      sceneCuts: cuts,
      durationSec,
    })!;
    expect(evidence.scenes).toHaveLength(128);
    expect(() => envelope(evidence, durationSec)).not.toThrow();
  });

  it("marks graphics and camera content per scene", () => {
    const samples = withContent(samplesOver(20, () => []), (t) => (t < 10 ? footage : article));
    const evidence = buildSceneEvidence({ ...params(samples), sceneCuts: [10], durationSec: 20 })!;
    expect(evidence.scenes.map((scene) => scene.content)).toEqual(["camera", "graphics"]);
  });
});

describe("buildSceneEvidence facecam", () => {
  const facecamRect = { x: 0.75, y: 0.7, w: 0.2, h: 0.25 };
  const candidate = {
    ...facecamRect,
    areaFrac: 0.05,
    fillFrac: 0.8,
    cornerAdjacent: true,
    medianDiffMean: 10,
  };
  const screencast = (movingPxFrac: number | null): ScenePipDetection => ({
    movingPxFrac,
    insufficientSamples: movingPxFrac === null,
    candidates: [candidate],
  });
  // A screen recording: the facecam face sits in the corner for 0–10 s, then
  // the recording cuts to slides without the inset.
  const fixture: Fixture = {
    samples: samplesOver(20, (t) => (t < 10 ? [face(0.85, 0.8, 0.12)] : [])),
    sceneCuts: [10],
    words: [],
    durationSec: 20,
  };

  it("a static screen recording with a face inside the PiP has a facecam", () => {
    const evidence = evidenceFor(fixture, screencast(0.02));
    expect(evidence.contentMotion).toBe("static");
    expect(evidence.facecam).toEqual(facecamRect);
    expect(evidence.scenes.map((scene) => scene.facecam)).toEqual([true, false]);
    const all = [...LAYOUT_KINDS];
    expect(chooseSceneLayout(evidence.scenes[0]!, withSource(evidence), all, "9:16")).toBe("screenshare");
    expect(() => envelope(evidence, 20)).not.toThrow();
  });

  it("moving content has no PiP facecam; too few samples leave motion unknown", () => {
    expect(evidenceFor(fixture, screencast(0.3))).toMatchObject({
      facecam: null,
      contentMotion: "moving",
    });
    expect(evidenceFor(fixture, screencast(null))).toMatchObject({
      facecam: null,
      contentMotion: null,
    });
    expect(evidenceFor(fixture, null)).toMatchObject({ facecam: null, contentMotion: null });
  });

  it("a PiP rect without a face inside is not a facecam", () => {
    const elsewhere: Fixture = {
      ...fixture,
      samples: samplesOver(20, () => [face(0.3, 0.4, 0.2)]),
    };
    const evidence = evidenceFor(elsewhere, screencast(0.02));
    expect(evidence.contentMotion).toBe("static");
    expect(evidence.facecam).toBeNull();
    expect(evidence.scenes.every((scene) => !scene.facecam)).toBe(true);
  });
});
