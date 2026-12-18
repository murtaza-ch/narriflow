import { describe, expect, test } from "bun:test";
import {
  type ClipAspectRatio,
  type LayoutEvidenceDivider,
  type LayoutEvidenceScene,
  type LayoutEvidenceSubject,
  type LayoutKind,
} from "@narriflow/validators";
import type { CompositionRect } from "./clip-composition-plan";
import { chooseSceneLayout, classifySceneForLayout, sceneLayoutTiles } from "./scene-layout-plan";

const SOURCE = { width: 1920, height: 1080 };
const CANVASES: Record<ClipAspectRatio, { width: number; height: number }> = {
  "9:16": { width: 1080, height: 1920 },
  "16:9": { width: 1920, height: 1080 },
  "1:1": { width: 1080, height: 1080 },
  "4:5": { width: 1080, height: 1350 },
};
const moving = { contentMotion: "moving" as const, sourceWidth: SOURCE.width, sourceHeight: SOURCE.height };
const DEFAULTS: LayoutKind[] = ["fill", "fit", "split"];
/** A bar at the middle of a two-camera composite, as the detector measures it. */
const MIDDLE_BAR: LayoutEvidenceDivider = { x: 0.5, w: 0.01 };

function subject(id: string, cx: number, extra: Partial<LayoutEvidenceSubject> = {}): LayoutEvidenceSubject {
  return { id, cx, cy: 0.4, h: 0.3, presence: 1, speechShare: null, track: [], ...extra };
}

function scene(subjects: LayoutEvidenceSubject[], dividers: LayoutEvidenceDivider[]): LayoutEvidenceScene {
  return { startSec: 0, endSec: 6, group: false, facecam: false, subjects, dividers };
}

function tiles(input: LayoutEvidenceScene, kind: LayoutKind, aspect: ClipAspectRatio = "9:16") {
  return sceneLayoutTiles({
    kind,
    aspect,
    canvas: CANVASES[aspect],
    source: SOURCE,
    fitCrop: "original",
    scene: input,
    facecam: null,
  });
}

/** Every crop a tile shows: its static crop and each track key. */
function cropsOf(tile: ReturnType<typeof tiles>[number]): CompositionRect[] {
  return [tile.sourceCrop, ...(tile.sourceCropTrack ?? [])];
}

/** The crop's source span as normalized x. */
const span = (crop: CompositionRect) => [crop.x / SOURCE.width, (crop.x + crop.width) / SOURCE.width] as const;

/** Whether a crop leaves the bar `[x − w/2, x + w/2]` wholly to one side. */
function clearOf(crop: CompositionRect, divider: LayoutEvidenceDivider): boolean {
  const [left, right] = span(crop);
  return right <= divider.x - divider.w / 2 || left >= divider.x + divider.w / 2;
}

/** Whether a face box (square in pixels) lies wholly inside a crop. */
function faceWhole(crop: CompositionRect, face: { cx: number; cy: number; h: number }): boolean {
  const half = (face.h * SOURCE.height) / 2;
  const x = face.cx * SOURCE.width;
  const y = face.cy * SOURCE.height;
  return x - half >= crop.x && x + half <= crop.x + crop.width && y - half >= crop.y && y + half <= crop.y + crop.height;
}

describe("Dividers bound lanes and crops", () => {
  test("a Split over a middle bar keeps both tiles off it and both faces whole", () => {
    // The midpoint of the facing face edges is 0.58, so without the bar the host's crop runs across it.
    const two = [subject("host", 0.36), subject("guest", 0.8)];
    const divided = scene(two, [MIDDLE_BAR]);
    expect(chooseSceneLayout(divided, moving, DEFAULTS, "9:16")).toBe("split");
    for (const tile of tiles(divided, "split")) {
      const owner = two.find((candidate) => candidate.id === tile.subjectId)!;
      for (const crop of cropsOf(tile)) {
        expect(clearOf(crop, MIDDLE_BAR)).toBe(true);
        expect(faceWhole(crop, owner)).toBe(true);
      }
    }
    const undivided = tiles(scene(two, []), "split");
    expect(undivided.some((tile) => !clearOf(tile.sourceCrop, MIDDLE_BAR))).toBe(true);
  });

  test("a Divider off the faces' midpoint replaces it as the lane boundary", () => {
    const bar = { x: 0.4, w: 0.01 };
    const two = [subject("left", 0.2, { h: 0.15 }), subject("right", 0.45, { h: 0.15 })];
    const rightTile = (dividers: LayoutEvidenceDivider[]) =>
      tiles(scene(two, dividers), "split").find((tile) => tile.subjectId === "right")!.sourceCrop;
    const leftTile = tiles(scene(two, [bar]), "split").find((tile) => tile.subjectId === "left")!.sourceCrop;
    // The right face's crop is wider than the space left of it in its panel, so it slides to the lane's left edge.
    expect(rightTile([bar]).x).toBe(Math.ceil(((bar.x + bar.w / 2) * SOURCE.width) / 2) * 2);
    expect(span(leftTile)[1]).toBeLessThanOrEqual(bar.x - bar.w / 2);
    // Without the bar that edge is the midpoint of the facing face edges, left of the bar.
    const halfFace = (0.15 * SOURCE.height) / SOURCE.width / 2;
    const midpoint = (0.2 + halfFace + 0.45 - halfFace) / 2;
    expect(rightTile([]).x).toBe(Math.ceil((midpoint * SOURCE.width) / 2) * 2);
  });

  test("a single Fill of the right-panel subject never shows the bar", () => {
    const guest = subject("guest", 0.6, { h: 0.2 });
    const alone = scene([guest], [MIDDLE_BAR]);
    expect(classifySceneForLayout(alone, moving)).toBe("one");
    for (const aspect of ["9:16", "4:5", "1:1"] as const) {
      const [tile] = tiles(alone, "fill", aspect);
      expect(span(tile!.sourceCrop)[0]).toBeGreaterThanOrEqual(MIDDLE_BAR.x + MIDDLE_BAR.w / 2);
      expect(faceWhole(tile!.sourceCrop, guest)).toBe(true);
    }
    // A Fill on the primary of a two-person scene (held or chosen) stays in that subject's panel too.
    const two = scene([subject("host", 0.25), subject("guest", 0.6, { h: 0.2, speechShare: 0.9 })], [MIDDLE_BAR]);
    const [held] = tiles(two, "fill");
    expect(held!.subjectId).toBe("guest");
    expect(clearOf(held!.sourceCrop, MIDDLE_BAR)).toBe(true);
  });

  test("track keys that move towards the bar are clamped at it", () => {
    const track = [0, 1, 2, 3, 4, 5].map((step) => ({ timeSec: step, cx: 0.3 + step * 0.03, cy: 0.4 }));
    const walker = subject("host", 0.3, { track });
    const divided = scene([walker, subject("guest", 0.8)], [MIDDLE_BAR]);
    const host = tiles(divided, "split").find((tile) => tile.subjectId === "host")!;
    expect(host.sourceCropTrack?.length ?? 0).toBeGreaterThan(0);
    for (const crop of cropsOf(host)) expect(clearOf(crop, MIDDLE_BAR)).toBe(true);
    // The last keys sit against the bar's left edge.
    expect(span(host.sourceCropTrack!.at(-1)!)[1]).toBeCloseTo(MIDDLE_BAR.x - MIDDLE_BAR.w / 2, 2);

    const lone = scene([subject("host", 0.3, { h: 0.2, track })], [MIDDLE_BAR]);
    const [fill] = tiles(lone, "fill");
    expect(fill!.sourceCropTrack?.length ?? 0).toBeGreaterThan(0);
    for (const crop of cropsOf(fill!)) expect(clearOf(crop, MIDDLE_BAR)).toBe(true);
  });

  test("a panel too narrow for its subject's crop falls back instead of cutting the face", () => {
    // The left panel is 374 px: Split's tile would need a 3.25 zoom, past the 2.5 ceiling.
    const two = [subject("host", 0.1, { h: 0.15 }), subject("guest", 0.6)];
    expect(chooseSceneLayout(scene(two, []), moving, DEFAULTS, "9:16")).toBe("split");
    expect(classifySceneForLayout(scene(two, [{ x: 0.2, w: 0.01 }]), moving)).toBe("group");
    expect(chooseSceneLayout(scene(two, [{ x: 0.2, w: 0.01 }]), moving, DEFAULTS, "9:16")).toBe("fit");
  });

  test("a lone face too big for its panel at the tile ratio falls back to Fit", () => {
    // At 16:9 the panel takes a 2.02 zoom, which leaves a 0.4 face 81% of the crop; at 9:16 it adds no zoom.
    const big = scene([subject("guest", 0.75, { h: 0.4 })], [MIDDLE_BAR]);
    expect(chooseSceneLayout(big, moving, ["fill", "fit"], "16:9")).toBe("fit");
    expect(chooseSceneLayout(big, moving, ["fill", "fit"], "9:16")).toBe("fill");
    // A face the bar runs through has no panel that holds it.
    const straddling = scene([subject("guest", 0.48, { h: 0.2 })], [MIDDLE_BAR]);
    expect(chooseSceneLayout(straddling, moving, ["fill", "fit"], "9:16")).toBe("fit");
  });
});
