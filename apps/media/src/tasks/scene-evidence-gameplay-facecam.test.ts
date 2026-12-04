import { describe, expect, it } from "bun:test";
import { chooseSceneLayout } from "@narriflow/composition-plan";
import { clipLayoutEvidenceSchema, LAYOUT_KINDS } from "@narriflow/validators";
import {
  buildSceneEvidence,
  GAMEPLAY_FACECAM_MIN_PRESENCE,
  gameplayFacecam,
  type SceneEvidence,
  type ScenePipDetection,
} from "./scene-evidence";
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
    out.push({ t, faces: at(t, index) });
  }
  return out;
}

/** Movement that stays inside a corner but is larger than the facecam spread. */
const wander = (index: number) => 0.04 * Math.sin(index / 3);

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

  it("a face that moves is not a facecam", () => {
    const moving = samplesOver(20, (_, i) => [face(0.85 + wander(i), 0.55 + wander(i + 5))]);
    expect(gameplayFacecam(moving)).toBeNull();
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

  it("no samples or no faces give null", () => {
    expect(gameplayFacecam([])).toBeNull();
    expect(gameplayFacecam(samplesOver(10, () => []))).toBeNull();
  });
});

describe("buildSceneEvidence gameplay facecam", () => {
  const moving: ScenePipDetection = { movingPxFrac: 0.8, insufficientSamples: false, candidates: [] };
  const build = (samples: MultiFaceSample[], pip: ScenePipDetection | null = moving) => {
    const evidence = buildSceneEvidence({
      samples,
      sceneCuts: [],
      words: [],
      durationSec: 20,
      pip,
    });
    if (!evidence) throw new Error("expected evidence");
    return evidence;
  };
  const envelope = (evidence: SceneEvidence) =>
    clipLayoutEvidenceSchema.parse({
      version: 1,
      engine: "scene-evidence-v1",
      sourceIdentity: "source:test",
      analyzedAtISO: "2026-12-04T00:00:00.000Z",
      clipStartSec: 0,
      clipEndSec: 20,
      deletedRanges: [],
      editedDurationSec: 20,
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
