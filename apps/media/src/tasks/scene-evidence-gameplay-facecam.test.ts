import { describe, expect, it } from "bun:test";
import { chooseSceneLayout } from "@narriflow/composition-plan";
import { clipLayoutEvidenceSchema, LAYOUT_KINDS } from "@narriflow/validators";
import {
  buildSceneEvidence,
  GAMEPLAY_FACECAM_MAX_FACE_HEIGHT,
  GAMEPLAY_FACECAM_MAX_OTHER_FACE_SHARE,
  GAMEPLAY_FACECAM_MIN_PRESENCE,
  GAMEPLAY_FACECAM_OFF_MIN_SEC,
  gameplayFacecam,
  SCENE_SUBJECT_MIN_FACE_HEIGHT,
  type SceneEvidence,
  type ScenePipDetection,
} from "./scene-evidence";
import type { PipCandidate } from "./screen-layout";
import type { MultiFaceSample } from "./two-up";

/** The 16:9 source frame these fixtures were detected on: the layout rule frames faces in crops of the real source. */
const withSource = (evidence: SceneEvidence) => ({ ...evidence, sourceWidth: 1280, sourceHeight: 720 });

function face(cx: number, cy: number, h = 0.06) {
  return { cx, cy, w: h * 0.75, h, score: 0.9 };
}

function samplesOver(
  duration: number,
  at: (t: number, index: number) => ReturnType<typeof face>[],
  fps = 4,
): MultiFaceSample[] {
  const out: MultiFaceSample[] = [];
  for (let index = 0; index < duration * fps; index++) {
    const t = Math.round((index / fps) * 1000) / 1000;
    out.push({ t, faces: at(t, index), seams: [] });
  }
  return out;
}

/** Movement that stays inside a corner but travels more than one face size. */
const wander = (index: number) => 0.04 * Math.sin(index / 3);
/** The width of `face()` at its default height. */
const FACE_W = face(0, 0).w;

describe("gameplayFacecam (pure rule over multi-face samples)", () => {
  it("finds a small face pinned beside the game and returns a rect around it", () => {
    const samples = samplesOver(20, (_, i) => [face(0.86 + 0.002 * (i % 3), 0.54)]);
    const rect = gameplayFacecam(samples);
    expect(rect).not.toBeNull();
    // The rect contains the face and lies inside the frame.
    expect(rect!.x).toBeLessThan(0.86);
    expect(rect!.x + rect!.w).toBeGreaterThan(0.86);
    expect(rect!.y).toBeLessThan(0.54);
    expect(rect!.y + rect!.h).toBeGreaterThan(0.54);
    expect(rect!.x + rect!.w).toBeLessThanOrEqual(1 + 1e-9);
    expect(rect!.y + rect!.h).toBeLessThanOrEqual(1 + 1e-9);
  });

  it("keeps the rect inside the frame for a face against the corner", () => {
    const rect = gameplayFacecam(samplesOver(10, () => [face(0.97, 0.96, 0.15)]));
    expect(rect).not.toBeNull();
    expect(rect!.x + rect!.w).toBeLessThanOrEqual(1 + 1e-9);
    expect(rect!.y + rect!.h).toBeLessThanOrEqual(1 + 1e-9);
  });

  it("a streamer leaning by most of a face width is still the facecam", () => {
    const leaning = samplesOver(20, (_, i) => [face(0.86 + 0.7 * FACE_W * Math.sin(i / 3), 0.54)]);
    const rect = gameplayFacecam(leaning);
    expect(rect).not.toBeNull();
    expect(rect!.x + rect!.w / 2).toBeCloseTo(0.86, 1);
  });

  it("a large cam drifting past one face width is still the facecam, not its own rival", () => {
    const camW = face(0, 0, 0.1).w;
    const drifting = samplesOver(20, (_, i) => [face(0.86 + 1.2 * camW * Math.sin(i / 3), 0.54, 0.1)]);
    expect(gameplayFacecam(drifting)).not.toBeNull();
  });

  it("a face alternating between two spots is the facecam only when they are within one face size", () => {
    const alternating = (offset: number) =>
      samplesOver(20, (_, i) => [face(0.86 + (i % 2) * offset * FACE_W, 0.54)]);
    expect(gameplayFacecam(alternating(0.98))).not.toBeNull();
    expect(gameplayFacecam(alternating(1.02))).toBeNull();
  });

  it("detector order does not decide between the cam and a HUD portrait seen in every sample", () => {
    const cam = face(0.86, 0.54, 0.09);
    const hud = face(0.1, 0.15, 0.05);
    const camFirst = gameplayFacecam(samplesOver(20, () => [cam, hud]));
    const hudFirst = gameplayFacecam(samplesOver(20, () => [hud, cam]));
    expect(camFirst).not.toBeNull();
    expect(hudFirst).toEqual(camFirst);
    expect(camFirst!.x + camFirst!.w / 2).toBeCloseTo(0.86, 2);
  });

  it("a face that travels more than one face size is not a facecam", () => {
    const travelling = samplesOver(20, (_, i) => [face(0.85 + 3 * FACE_W * Math.sin(i / 3), 0.55)]);
    expect(gameplayFacecam(travelling)).toBeNull();
  });

  it("a centred face is not a facecam", () => {
    expect(gameplayFacecam(samplesOver(20, () => [face(0.5, 0.5)]))).toBeNull();
    expect(gameplayFacecam(samplesOver(20, () => [face(0.5, 0.2, 0.15)]))).toBeNull();
  });

  it("a large face (a camera person) is not a facecam", () => {
    expect(gameplayFacecam(samplesOver(20, () => [face(0.85, 0.5, 0.45)]))).toBeNull();
  });

  it("needs the face in at least 60% of the clip's samples", () => {
    const share = (visible: number) =>
      samplesOver(20, (_, i) => (i < 80 * visible ? [face(0.86, 0.54)] : []));
    expect(GAMEPLAY_FACECAM_MIN_PRESENCE).toBe(0.6);
    expect(gameplayFacecam(share(0.65))).not.toBeNull();
    expect(gameplayFacecam(share(0.55))).toBeNull();
  });

  it("a face that holds still in one shot but jumps across a cut is not a facecam", () => {
    // Left corner for the first half, right corner for the second: neither
    // position is held for 60% of the clip.
    const jumping = samplesOver(20, (t) => [face(t < 10 ? 0.12 : 0.88, 0.7)]);
    expect(gameplayFacecam(jumping)).toBeNull();
  });

  it("ignores other detections (HUD portraits, a stray face) next to a pinned facecam", () => {
    const busy = samplesOver(20, (_, i) => [
      face(0.86, 0.54),
      ...(i % 7 === 0 ? [face(0.5, 0.3, 0.1)] : []),
      ...(i % 5 === 0 ? [face(0.63, 0.55, 0.05)] : []),
    ]);
    const rect = gameplayFacecam(busy);
    expect(rect).not.toBeNull();
    expect(rect!.x + rect!.w / 2).toBeCloseTo(0.86, 1);
  });

  it("a still two-shot is two people, not a facecam", () => {
    const twoShot = samplesOver(20, () => [face(0.22, 0.4, 0.12), face(0.78, 0.4, 0.12)]);
    expect(gameplayFacecam(twoShot)).toBeNull();
  });

  it("a poster beside a talking head is not a facecam", () => {
    const posterAndHost = samplesOver(20, (_, i) => [
      face(0.1, 0.3, 0.08),
      face(0.5 + wander(i) / 4, 0.4, 0.35),
    ]);
    expect(gameplayFacecam(posterAndHost)).toBeNull();
  });

  it("another person seen in a quarter of the samples rules the facecam out", () => {
    const withStrays = (share: number) =>
      samplesOver(20, (_, i) => [face(0.86, 0.54), ...(i % 10 < share * 10 ? [face(0.4, 0.4, 0.1)] : [])]);
    expect(GAMEPLAY_FACECAM_MAX_OTHER_FACE_SHARE).toBe(0.25);
    expect(gameplayFacecam(withStrays(0.2))).not.toBeNull();
    expect(gameplayFacecam(withStrays(0.3))).toBeNull();
  });

  it("a rival is a face at least 0.07 tall; a taller face than 0.2 only when seen with the cam", () => {
    /** The cam in every sample, or only where the stranger is absent. */
    const withStranger = (h: number, share = 0.3, camWithStranger = true) =>
      samplesOver(20, (_, i) =>
        i % 20 < share * 20
          ? [...(camWithStranger ? [face(0.86, 0.54)] : []), face(0.4, 0.4, h)]
          : [face(0.86, 0.54)],
      );
    expect(SCENE_SUBJECT_MIN_FACE_HEIGHT).toBe(0.07);
    expect(GAMEPLAY_FACECAM_MAX_FACE_HEIGHT).toBe(0.2);
    expect(gameplayFacecam(withStranger(0.07))).toBeNull();
    expect(gameplayFacecam(withStranger(0.069))).not.toBeNull();
    expect(gameplayFacecam(withStranger(0.2, 0.25))).toBeNull();
    expect(gameplayFacecam(withStranger(0.21))).toBeNull();
    // Alone, a close-up is the stream's full-screen switch, not another person.
    expect(gameplayFacecam(withStranger(0.21, 0.3, false))).not.toBeNull();
    // A subject-sized face is a rival with or without the cam.
    expect(gameplayFacecam(withStranger(0.15, 0.3, false))).toBeNull();
  });

  it("a poster beside a host walking across the frame is not a facecam", () => {
    // The host travels further than a face width, so the still poster has the most support and anchors the cam.
    const walk = (i: number) => 0.2 + 0.4 * Math.abs(((i % 40) / 20) - 1);
    const posterAndWalker = samplesOver(20, (_, i) => [face(0.08, 0.3, 0.08), face(walk(i), 0.45, 0.3)]);
    expect(gameplayFacecam(posterAndWalker)).toBeNull();
  });

  it("a poster beside a still host is not a facecam", () => {
    expect(gameplayFacecam(samplesOver(20, () => [face(0.08, 0.3, 0.08), face(0.5, 0.45, 0.3)]))).toBeNull();
  });

  it("no samples or no faces give null", () => {
    expect(gameplayFacecam([])).toBeNull();
    expect(gameplayFacecam(samplesOver(10, () => []))).toBeNull();
  });
});

describe("buildSceneEvidence gameplay facecam", () => {
  const moving: ScenePipDetection = { movingPxFrac: 0.8, insufficientSamples: false, candidates: [] };
  const build = (
    samples: MultiFaceSample[],
    pip: ScenePipDetection | null = moving,
    { durationSec = 20, sceneCuts = [] as number[] } = {},
  ) => {
    const evidence = buildSceneEvidence({
      samples,
      sceneCuts,
      words: [],
      durationSec,
      originSec: 0,
      pip,
    });
    if (!evidence) throw new Error("expected evidence");
    return evidence;
  };
  const envelope = (evidence: SceneEvidence) =>
    clipLayoutEvidenceSchema.parse({
      version: 2,
      engine: "scene-evidence-v3",
      sourceIdentity: "source:test",
      analyzedAtISO: "2026-12-04T00:00:00.000Z",
      rangeStartSec: 0,
      rangeEndSec: 20,
      sourceWidth: 1280,
      sourceHeight: 720,
      ...evidence,
    });

  it("moving content with a pinned face has a facecam and picks Gameplay", () => {
    const evidence = build(samplesOver(20, () => [face(0.86, 0.54)]));
    expect(evidence.contentMotion).toBe("moving");
    expect(evidence.facecam).not.toBeNull();
    expect(evidence.scenes[0]!.facecam).toBe(true);
    expect(() => envelope(evidence)).not.toThrow();
    expect(chooseSceneLayout(evidence.scenes[0]!, withSource(evidence), [...LAYOUT_KINDS], "9:16")).toBe(
      "gameplay",
    );
  });

  it("moving content without a pinned face has no facecam", () => {
    const evidence = build(samplesOver(20, (_, i) => [face(0.5 + wander(i), 0.4, 0.3)]));
    expect(evidence.facecam).toBeNull();
    expect(evidence.scenes.every((scene) => !scene.facecam)).toBe(true);
  });

  it("a poster beside a walking host on moving content has no facecam", () => {
    const walk = (i: number) => 0.2 + 0.4 * Math.abs(((i % 40) / 20) - 1);
    const evidence = build(samplesOver(20, (_, i) => [face(0.08, 0.3, 0.08), face(walk(i), 0.45, 0.3)]));
    expect(evidence.facecam).toBeNull();
    expect(evidence.scenes.every((scene) => !scene.facecam)).toBe(true);
  });

  it("a still two-shot on moving content has no facecam and picks Split", () => {
    const evidence = build(samplesOver(20, () => [face(0.22, 0.4, 0.12), face(0.78, 0.4, 0.12)]));
    expect(evidence.facecam).toBeNull();
    expect(chooseSceneLayout(evidence.scenes[0]!, withSource(evidence), [...LAYOUT_KINDS], "9:16")).toBe(
      "split",
    );
  });

  describe("a pinned facecam is off only during a long loss", () => {
    // Scenes [0,10), [10,20), [20,30), [30,40): the cuts do not line up with the loss.
    const options = { durationSec: 40, sceneCuts: [10, 20, 30] };
    const camLost = (fromSec: number, toSec: number) =>
      samplesOver(40, (t) => (t >= fromSec && t < toSec ? [] : [face(0.86, 0.54)]));

    it(`a ${GAMEPLAY_FACECAM_OFF_MIN_SEC}+ s loss unflags the scenes it covers`, () => {
      const evidence = build(camLost(12, 27), moving, options);
      expect(evidence.facecam).not.toBeNull();
      expect(evidence.scenes.map((scene) => scene.facecam)).toEqual([true, false, false, true]);
    });

    it("a 6 s loss keeps every scene flagged", () => {
      const evidence = build(camLost(17, 23), moving, options);
      expect(evidence.facecam).not.toBeNull();
      expect(evidence.scenes.every((scene) => scene.facecam)).toBe(true);
    });

    it("the loss is measured between the cam faces on either side: 10 s is off, 9.75 s is on", () => {
      // Samples every 0.25 s; the cam is seen at 10 s and again at 20 s (or 19.75 s).
      const tenSec = build(camLost(10.25, 20), moving, options);
      expect(tenSec.scenes.map((scene) => scene.facecam)).toEqual([true, false, true, true]);
      const underTen = build(camLost(10.25, 19.75), moving, options);
      expect(underTen.scenes.every((scene) => scene.facecam)).toBe(true);
    });

    it("a loss at either end of the range is measured from the range bound", () => {
      expect(build(camLost(0, 10), moving, options).scenes.map((scene) => scene.facecam)).toEqual([
        false,
        true,
        true,
        true,
      ]);
      expect(build(camLost(0, 9.75), moving, options).scenes.every((scene) => scene.facecam)).toBe(true);
      expect(build(camLost(30.25, 40), moving, options).scenes.map((scene) => scene.facecam)).toEqual([
        true,
        true,
        true,
        false,
      ]);
    });
  });

  describe("a full-screen streamer close-up turns the cam off at once", () => {
    const cam = face(0.86, 0.54, 0.09);
    const closeUp = face(0.5, 0.4, 0.3);
    /** The cam until `camSec`, then the streamer full screen (0.3 tall, centred) until 40 s, cut at `camSec`. */
    const fullCamAfter = (camSec: number) =>
      build(
        samplesOver(40, (t) => (t < camSec ? [cam] : [closeUp])),
        moving,
        { durationSec: 40, sceneCuts: [camSec] },
      );

    it("70/30: the close-up is not a rival, so the cam is found, and the full-cam scene is unflagged", () => {
      const evidence = fullCamAfter(28);
      expect(evidence.facecam).not.toBeNull();
      expect(evidence.scenes.map((scene) => scene.facecam)).toEqual([true, false]);
    });

    it("80/20: an 8 s full-cam scene is unflagged and picks Fill", () => {
      const evidence = fullCamAfter(32);
      expect(evidence.facecam).not.toBeNull();
      expect(evidence.scenes.map((scene) => scene.facecam)).toEqual([true, false]);
      const layouts = evidence.scenes.map((scene) =>
        chooseSceneLayout(scene, withSource(evidence), [...LAYOUT_KINDS], "9:16"),
      );
      expect(layouts).toEqual(["gameplay", "fill"]);
    });

    it("a close-up alone in 40% of the samples keeps the cam, and those scenes are unflagged", () => {
      const evidence = fullCamAfter(24);
      expect(evidence.facecam).not.toBeNull();
      expect(evidence.scenes.map((scene) => scene.facecam)).toEqual([true, false]);
    });

    it("a close-up seen with the cam in under a quarter of the samples keeps the cam on everywhere", () => {
      const evidence = build(
        samplesOver(40, (_, i) => (i % 10 < 2 ? [cam, closeUp] : [cam])),
        moving,
        { durationSec: 40, sceneCuts: [10, 20, 30] },
      );
      expect(evidence.facecam).not.toBeNull();
      expect(evidence.scenes.every((scene) => scene.facecam)).toBe(true);
    });

    it("a close-up seen with the cam in a quarter of the samples or more rules the cam out", () => {
      const evidence = build(
        samplesOver(40, (_, i) => (i % 20 < 5 ? [cam, closeUp] : [cam])),
        moving,
        { durationSec: 40 },
      );
      expect(evidence.facecam).toBeNull();
    });

    it("a cutscene mix: close-ups alone in under half of a scene keep it flagged", () => {
      // Scenes [0,10), [10,20), [20,30), [30,40); the second shows the close-up alone in `share` of its samples.
      const mix = (share: number) =>
        build(
          samplesOver(40, (t, i) => (t >= 10 && t < 20 && i % 10 < share * 10 ? [closeUp] : [cam])),
          moving,
          { durationSec: 40, sceneCuts: [10, 20, 30] },
        );
      expect(mix(0.4).scenes.map((scene) => scene.facecam)).toEqual([true, true, true, true]);
      expect(mix(0.6).scenes.map((scene) => scene.facecam)).toEqual([true, false, true, true]);
    });

    it("a plain miss of the same 8 s keeps the cam on", () => {
      const evidence = build(
        samplesOver(40, (t) => (t < 32 ? [cam] : [])),
        moving,
        { durationSec: 40, sceneCuts: [32] },
      );
      expect(evidence.scenes.map((scene) => scene.facecam)).toEqual([true, true]);
    });
  });

  it("a pinned face never becomes a facecam when motion is unknown or the content is static", () => {
    const samples = samplesOver(20, () => [face(0.86, 0.54)]);
    expect(build(samples, null).facecam).toBeNull();
    expect(
      build(samples, { movingPxFrac: null, insufficientSamples: true, candidates: [] }).facecam,
    ).toBeNull();
    // Static content goes through the PiP rect, which has no candidates here.
    expect(
      build(samples, { movingPxFrac: 0.02, insufficientSamples: false, candidates: [] }).facecam,
    ).toBeNull();
  });
});

describe("buildSceneEvidence static facecam", () => {
  /** A dense motion blob in the bottom-right corner, as `pip_detect.py` reports an inset. */
  const inset: PipCandidate = {
    x: 0.7,
    y: 0.6,
    w: 0.3,
    h: 0.4,
    areaFrac: 0.12,
    fillFrac: 0.8,
    cornerAdjacent: true,
    medianDiffMean: 20,
  };
  const staticPip = (candidates: PipCandidate[]): ScenePipDetection => ({
    movingPxFrac: 0.02,
    insufficientSamples: false,
    candidates,
  });
  const build = (
    samples: MultiFaceSample[],
    pip: ScenePipDetection,
    { durationSec = 20, sceneCuts = [] as number[] } = {},
  ) => {
    const evidence = buildSceneEvidence({ samples, sceneCuts, words: [], durationSec, originSec: 0, pip });
    if (!evidence) throw new Error("expected evidence");
    return evidence;
  };

  it("a confirmed PiP rect with the pinned face inside frames the face, and picks ScreenShare", () => {
    const samples = samplesOver(20, () => [face(0.86, 0.8, 0.1)]);
    const evidence = build(samples, staticPip([inset]));
    expect(evidence.contentMotion).toBe("static");
    expect(evidence.facecam).toEqual(gameplayFacecam(samples));
    expect(evidence.facecam).not.toEqual({ x: 0.7, y: 0.6, w: 0.3, h: 0.4 });
    expect(evidence.scenes[0]!.facecam).toBe(true);
    expect(chooseSceneLayout(evidence.scenes[0]!, withSource(evidence), [...LAYOUT_KINDS], "9:16")).toBe(
      "screenshare",
    );
  });

  it("a static cam framed from the face is off only during a long loss", () => {
    const samples = samplesOver(40, (t) => (t >= 12 && t < 27 ? [] : [face(0.86, 0.8, 0.1)]));
    const evidence = build(samples, staticPip([inset]), { durationSec: 40, sceneCuts: [10, 20, 30] });
    expect(evidence.facecam).toEqual(gameplayFacecam(samples));
    expect(evidence.scenes.map((scene) => scene.facecam)).toEqual([true, false, false, true]);
  });

  it("a confirmed PiP rect keeps the blob rect when the pinned face sits outside it", () => {
    // The face rule passes, and the face's x confirms the inset, but its centre is above the inset.
    const samples = samplesOver(20, () => [face(0.86, 0.45, 0.1)]);
    expect(gameplayFacecam(samples)).not.toBeNull();
    const evidence = build(samples, staticPip([inset]));
    expect(evidence.facecam).toEqual({ x: 0.7, y: 0.6, w: 0.3, h: 0.4 });
  });

  it("a confirmed PiP rect keeps the blob rect when the face rule fails", () => {
    // Another person in half the samples rules the pinned face out.
    const samples = samplesOver(20, (_, i) => [face(0.86, 0.8, 0.1), ...(i % 2 ? [face(0.3, 0.4, 0.1)] : [])]);
    expect(gameplayFacecam(samples)).toBeNull();
    const evidence = build(samples, staticPip([inset]));
    expect(evidence.facecam).toEqual({ x: 0.7, y: 0.6, w: 0.3, h: 0.4 });
  });

  it("a still speaker at the side of a static shot, with no PiP rect, is no facecam", () => {
    // A TEDx speaker small at the side of a wide stage shot: the face rule alone would fire.
    const samples = samplesOver(20, () => [face(0.79, 0.48, 0.056)]);
    expect(gameplayFacecam(samples)).not.toBeNull();
    const evidence = build(samples, staticPip([]));
    expect(evidence.facecam).toBeNull();
    expect(evidence.scenes.every((scene) => !scene.facecam)).toBe(true);
  });
});
