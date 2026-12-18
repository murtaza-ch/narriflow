import { describe, expect, it } from "bun:test";
import { chooseSceneLayout } from "@narriflow/composition-plan";
import { clipLayoutEvidenceSchema, DEFAULT_LAYOUT_PREFERENCES, LAYOUT_KINDS } from "@narriflow/validators";
import gameplayCutoutFacecam from "../__fixtures__/layout-samples/gameplay-cutout-facecam.json";
import gameplayFacecam from "../__fixtures__/layout-samples/gameplay-facecam.json";
import gameplayNoFacecam from "../__fixtures__/layout-samples/gameplay-no-facecam.json";
import groupOfFour from "../__fixtures__/layout-samples/group-of-four.json";
import panelTwoUp from "../__fixtures__/layout-samples/panel-two-up.json";
import screenRecordingFacecam from "../__fixtures__/layout-samples/screen-recording-facecam.json";
import screenRecording from "../__fixtures__/layout-samples/screen-recording.json";
import talkingHead from "../__fixtures__/layout-samples/talking-head.json";
import { buildSceneEvidence, type SceneEvidence } from "./scene-evidence";
import type { MultiFaceSample } from "./two-up";

/** The 16:9 source frame these fixtures were detected on: the layout rule frames faces in crops of the real source. */
const withSource = (evidence: SceneEvidence) => ({ ...evidence, sourceWidth: 1280, sourceHeight: 720 });

// Real detector output on short CC clips (see __fixtures__/layout-samples/README.md).

interface SampleFixture {
  durationSec: number;
  sceneCuts: number[];
  pip: { movingPxFrac: number | null; insufficientSamples: boolean; candidates: never[] };
  /** Recorded before the detector emitted seams; none of these sources is a composite. */
  samples: Omit<MultiFaceSample, "seams">[];
}

function evidenceOf(fixture: unknown): SceneEvidence {
  const f = fixture as SampleFixture;
  const evidence = buildSceneEvidence({
    samples: f.samples.map((sample) => ({ ...sample, seams: [] })),
    sceneCuts: f.sceneCuts,
    words: [],
    durationSec: f.durationSec,
    pip: f.pip,
  });
  if (!evidence) throw new Error("expected evidence");
  // Every real-footage result must satisfy the stored envelope's invariants.
  clipLayoutEvidenceSchema.parse({
    version: 2,
    engine: "scene-evidence-v3",
    sourceIdentity: "source:fixture",
    analyzedAtISO: "2026-12-04T00:00:00.000Z",
    rangeStartSec: 0,
    rangeEndSec: f.durationSec,
    sourceWidth: 1280,
    sourceHeight: 720,
    ...evidence,
  });
  return evidence;
}

const allKinds = [...LAYOUT_KINDS];
const layoutOf = (evidence: SceneEvidence, index: number) =>
  chooseSceneLayout(evidence.scenes[index]!, withSource(evidence), allKinds, "9:16");

describe("gameplay facecam on real footage", () => {
  const evidence = evidenceOf(gameplayFacecam);

  it("finds the facecam and shows it in every scene, even where the streamer looks down", () => {
    expect(evidence.contentMotion).toBe("moving");
    const rect = evidence.facecam!;
    expect(rect).not.toBeNull();
    // The measured face sits at about (0.86, 0.54).
    expect(rect.x).toBeLessThan(0.86);
    expect(rect.x + rect.w).toBeGreaterThan(0.86);
    expect(rect.y).toBeLessThan(0.54);
    expect(rect.y + rect.h).toBeGreaterThan(0.54);
    expect(evidence.scenes.length).toBeGreaterThan(5);
    expect(evidence.scenes.every((scene) => scene.facecam)).toBe(true);
  });

  it("AI picks Gameplay for every scene", () => {
    for (let index = 0; index < evidence.scenes.length; index++) {
      expect(layoutOf(evidence, index)).toBe("gameplay");
    }
  });

  it("a cut-out streamer drifting in the corner of a stream is the facecam, and every scene picks Gameplay", () => {
    const cutout = evidenceOf(gameplayCutoutFacecam);
    expect(cutout.contentMotion).toBe("moving");
    const rect = cutout.facecam!;
    expect(rect).not.toBeNull();
    // The streamer's face sits at about (0.20, 0.74), bottom left.
    expect(rect.x).toBeLessThan(0.2);
    expect(rect.x + rect.w).toBeGreaterThan(0.2);
    expect(rect.y).toBeLessThan(0.74);
    expect(rect.y + rect.h).toBeGreaterThan(0.74);
    expect(cutout.scenes.length).toBeGreaterThan(5);
    for (let index = 0; index < cutout.scenes.length; index++) {
      expect(layoutOf(cutout, index)).toBe("gameplay");
    }
  });

  it("without a facecam on moving content there is nothing to pin", () => {
    const none = evidenceOf(gameplayNoFacecam);
    expect(none.contentMotion).toBe("moving");
    expect(none.facecam).toBeNull();
    expect(none.scenes.every((scene) => !scene.facecam)).toBe(true);
  });
});

describe("screen recordings on real footage", () => {
  it("a static recording with a camera inset has a PiP facecam and picks ScreenShare", () => {
    const evidence = evidenceOf(screenRecordingFacecam);
    expect(evidence.contentMotion).toBe("static");
    expect(evidence.facecam).not.toBeNull();
    const long = evidence.scenes.findIndex((scene) => scene.facecam && scene.endSec - scene.startSec > 30);
    expect(long).toBeGreaterThanOrEqual(0);
    expect(layoutOf(evidence, long)).toBe("screenshare");
  });

  it("a static recording without a face has no facecam and no subjects", () => {
    const evidence = evidenceOf(screenRecording);
    expect(evidence.contentMotion).toBe("static");
    expect(evidence.facecam).toBeNull();
    expect(evidence.scenes.every((scene) => scene.subjects.length === 0 && !scene.facecam)).toBe(true);
  });
});

describe("camera footage is never mistaken for a facecam", () => {
  it("a large talking head: one subject, Fill", () => {
    const evidence = evidenceOf(talkingHead);
    expect(evidence.facecam).toBeNull();
    expect(evidence.scenes[0]!.subjects).toHaveLength(1);
    expect(layoutOf(evidence, 0)).toBe("fill");
  });

  it("two panelists: two subjects, Split", () => {
    const evidence = evidenceOf(panelTwoUp);
    expect(evidence.facecam).toBeNull();
    expect(evidence.scenes.every((scene) => scene.subjects.length === 2)).toBe(true);
    expect(layoutOf(evidence, 0)).toBe("split");
  });

  it("four seated people sit still, but static camera footage has no pinned-face facecam", () => {
    const evidence = evidenceOf(groupOfFour);
    expect(evidence.contentMotion).toBe("static");
    expect(evidence.facecam).toBeNull();
    expect(evidence.scenes.every((scene) => !scene.facecam)).toBe(true);
  });
});

describe("3–4 subject recall on a real four-person wide shot", () => {
  const samples = (groupOfFour as unknown as SampleFixture).samples;

  it("the detector fixture sees all four faces in nearly every sample", () => {
    const withFour = samples.filter((sample) => sample.faces.length >= 4).length;
    expect(withFour / samples.length).toBeGreaterThan(0.9);
  });

  it("every scene keeps four trusted subjects, left to right, and none is a group", () => {
    const evidence = evidenceOf(groupOfFour);
    for (const scene of evidence.scenes) {
      expect(scene.group).toBe(false);
      expect(scene.subjects).toHaveLength(4);
      const centres = scene.subjects.map((subject) => subject.cx);
      expect(centres).toEqual([...centres].sort((a, b) => a - b));
    }
  });

  it("the neighbours are 0.12-0.15 apart in x, the spacing the selector's Four rule must accept", () => {
    const evidence = evidenceOf(groupOfFour);
    for (const scene of evidence.scenes) {
      const gaps = scene.subjects.slice(1).map((subject, i) => subject.cx - scene.subjects[i]!.cx);
      expect(Math.min(...gaps)).toBeGreaterThan(0.12);
      expect(Math.min(...gaps)).toBeLessThan(0.15);
    }
  });

  it("AI picks Fit or Fill when Four is unchecked", () => {
    const evidence = evidenceOf(groupOfFour);
    for (let index = 0; index < evidence.scenes.length; index++) {
      expect(
        chooseSceneLayout(evidence.scenes[index]!, withSource(evidence), DEFAULT_LAYOUT_PREFERENCES["9:16"].layouts, "9:16"),
      ).toBe("fit");
    }
  });

  // Neighbours are 0.124-0.149 apart, but each face is framed at zoom 2.5 (h 0.09), so a half-width
  // tile shows only about 0.063 either side of it and no neighbour's face is in it.
  it("AI picks Four for the whole clip", () => {
    const evidence = evidenceOf(groupOfFour);
    // One wide shot with no source cut is one scene.
    expect(evidence.scenes).toHaveLength(1);
    for (let index = 0; index < evidence.scenes.length; index++) {
      expect(layoutOf(evidence, index)).toBe("four");
    }
  });
});
