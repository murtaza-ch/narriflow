import { describe, expect, test } from "bun:test";
import {
  type ClipAspectRatio,
  LAYOUT_KINDS,
  LAYOUT_TILE_COUNTS,
  type LayoutEvidenceScene,
  type LayoutEvidenceSubject,
  type LayoutKind,
} from "@narriflow/validators";
import type { CompositionRect } from "./clip-composition-plan";
import {
  chooseSceneLayout,
  classifySceneForLayout,
  FACE_FRAME_MAX_ZOOM,
  FACE_FRAME_TARGET_FRACTION,
  frameFaceInCrop,
  LAYOUT_CAPTION_SEAM,
  primarySubject,
  SCENE_LAYOUT_RANKINGS,
  type SceneLayoutClass,
  sceneLayoutCaptionSeamY,
  sceneLayoutTileRects,
  sceneLayoutTiles,
} from "./scene-layout-plan";

const CANVASES: Record<ClipAspectRatio, { width: number; height: number }> = {
  "9:16": { width: 1080, height: 1920 },
  "16:9": { width: 1920, height: 1080 },
  "1:1": { width: 1080, height: 1080 },
  "4:5": { width: 1080, height: 1350 },
};
const LANDSCAPE = { width: 1920, height: 1080 };

function subject(
  id: string,
  cx: number,
  extra: Partial<LayoutEvidenceSubject> = {},
): LayoutEvidenceSubject {
  return { id, cx, cy: 0.4, h: 0.2, presence: 1, speechShare: null, track: [], ...extra };
}

function scene(extra: Partial<LayoutEvidenceScene> = {}): LayoutEvidenceScene {
  return {
    startSec: 0,
    endSec: 3,
    content: "camera",
    group: false,
    facecam: false,
    subjects: [],
    ...extra,
  };
}

const facts = (contentMotion: "static" | "moving" | null) => ({ contentMotion, sourceWidth: LANDSCAPE.width, sourceHeight: LANDSCAPE.height });
const moving = facts("moving");
const ALL = LAYOUT_KINDS;

/** One scene per class row, in the table's order. */
const CLASS_SCENES: Record<SceneLayoutClass, [LayoutEvidenceScene, "static" | "moving" | null]> = {
  "facecam-moving": [scene({ facecam: true, subjects: [subject("a", 0.8)] }), "moving"],
  "facecam-static": [scene({ facecam: true, subjects: [subject("a", 0.8)] }), "static"],
  group: [scene({ group: true, subjects: [subject("a", 0.2), subject("b", 0.8)] }), null],
  four: [
    scene({
      subjects: [subject("a", 0.1), subject("b", 0.4), subject("c", 0.7), subject("d", 0.99)],
    }),
    null,
  ],
  three: [
    scene({
      subjects: [subject("a", 0.1, { h: 0.1 }), subject("b", 0.5, { h: 0.1 }), subject("c", 0.9, { h: 0.1 })],
    }),
    null,
  ],
  two: [scene({ subjects: [subject("a", 0.25), subject("b", 0.75)] }), null],
  one: [scene({ subjects: [subject("a", 0.5)] }), null],
  graphics: [scene({ content: "graphics" }), null],
  footage: [scene(), null],
};

describe("classifySceneForLayout", () => {
  for (const [expected, [input, motion]] of Object.entries(CLASS_SCENES)) {
    test(`classifies ${expected}`, () => {
      expect(classifySceneForLayout(input, facts(motion))).toBe(
        expected as SceneLayoutClass,
      );
    });
  }

  test("a facecam with unknown motion is treated as moving", () => {
    expect(classifySceneForLayout(scene({ facecam: true }), facts(null))).toBe(
      "facecam-moving",
    );
  });

  // The rule: each subject is framed as its tile frames it, and a layout fits when no other
  // face falls inside that crop. On a 16:9 source (face width = its height in pixels).
  const withFaces = (h: number, ...cx: number[]) =>
    scene({ subjects: cx.map((x, index) => subject(`p${index}`, x, { h })) });

  test("two subjects are a group when Split's crop around one shows the other", () => {
    // Faces 0.2 tall (zoom 1.3): a Split tile shows 0.38 of the width, and a face edge 0.056 from its centre.
    expect(classifySceneForLayout(withFaces(0.2, 0.4, 0.71), moving)).toBe("two");
    expect(classifySceneForLayout(withFaces(0.2, 0.4, 0.69), moving)).toBe("group");
    // Small faces are framed tighter, so they need less room.
    expect(classifySceneForLayout(withFaces(0.09, 0.4, 0.56), moving)).toBe("two");
    expect(classifySceneForLayout(withFaces(0.09, 0.4, 0.54), moving)).toBe("group");
  });

  test("a crop pushed against the frame edge shows what the clamp leaves, not the centred window", () => {
    // A face at x 0.02 gets a crop 0.253 wide, shifted in to start at 0 (a centred window would end at 0.147),
    // so a neighbour at 0.2 (left edge 0.175) is inside it; one at 0.3 is not.
    expect(classifySceneForLayout(withFaces(0.09, 0.02, 0.2), moving)).toBe("group");
    expect(classifySceneForLayout(withFaces(0.09, 0.02, 0.3), moving)).toBe("two");
  });

  test("four subjects get Four when no face falls in a neighbour's half-width crop", () => {
    const panel = (gap: number, h = 0.09) =>
      withFaces(h, ...[0, 1, 2, 3].map((i) => 0.2 + i * gap));
    // The real four-person shot: neighbours 0.124 apart, faces 0.09 tall.
    expect(classifySceneForLayout(panel(0.124), moving)).toBe("four");
    expect(classifySceneForLayout(panel(0.09), moving)).toBe("four");
    expect(classifySceneForLayout(panel(0.08), moving)).toBe("group");
    // Larger faces fill more of the crop: the same spacing fails at h 0.2.
    expect(classifySceneForLayout(panel(0.124, 0.2), moving)).toBe("group");
  });

  test("Three checks the primary's full-width tile and the half-width tiles below", () => {
    const loud = { speechShare: 0.8, h: 0.09 };
    // Primary in the middle: both neighbours sit outside its wide crop.
    const middle = (gap: number) =>
      scene({
        subjects: [
          subject("a", 0.5 - gap, { h: 0.09 }),
          subject("b", 0.5, loud),
          subject("c", 0.5 + gap, { h: 0.09 }),
        ],
      });
    expect(classifySceneForLayout(middle(0.16), moving)).toBe("three");
    expect(classifySceneForLayout(middle(0.14), moving)).toBe("group");
    // Primary on the left: the lower pair needs only a half-width crop of room.
    const left = (gap: number) =>
      scene({
        subjects: [
          subject("a", 0.2, loud),
          subject("b", 0.5, { h: 0.09 }),
          subject("c", 0.5 + gap, { h: 0.09 }),
        ],
      });
    expect(classifySceneForLayout(left(0.1), moving)).toBe("three");
    expect(classifySceneForLayout(left(0.08), moving)).toBe("group");
  });

  test("a dominant speaker in a long two-person shot is one", () => {
    const dominant = (extra: Partial<LayoutEvidenceScene>, share = 0.72, h = 0.28) =>
      scene({
        endSec: 5,
        subjects: [
          subject("a", 0.25, { speechShare: 1 - share, h: 0.2 }),
          subject("b", 0.75, { speechShare: share, h }),
        ],
        ...extra,
      });
    expect(classifySceneForLayout(dominant({}), moving)).toBe("one");
    expect(classifySceneForLayout(dominant({ endSec: 4.9 }), moving)).toBe("two");
    expect(classifySceneForLayout(dominant({}, 0.71), moving)).toBe("two");
    expect(classifySceneForLayout(dominant({}, 0.72, 0.27), moving)).toBe("two");
    const unknownSpeech = scene({
      endSec: 10,
      subjects: [subject("a", 0.25, { h: 0.1 }), subject("b", 0.75, { h: 0.4 })],
    });
    expect(classifySceneForLayout(unknownSpeech, moving)).toBe("two");
  });
});

describe("chooseSceneLayout", () => {
  for (const [klass, ranking] of Object.entries(SCENE_LAYOUT_RANKINGS)) {
    test(`walks the ${klass} ranking, then canonical order`, () => {
      const [input, motion] = CLASS_SCENES[klass as SceneLayoutClass];
      const expected = [...ranking, ...ALL.filter((kind) => !ranking.includes(kind))];
      const allowed: LayoutKind[] = [...ALL];
      for (const kind of expected) {
        expect(chooseSceneLayout(input, facts(motion), allowed, "9:16")).toBe(kind);
        if (allowed.length > 1) allowed.splice(allowed.indexOf(kind), 1);
      }
    });
  }

  test("only Fill and Fit exist on the other ratios", () => {
    for (const aspect of ["16:9", "1:1", "4:5"] as const) {
      const [two] = CLASS_SCENES.two;
      const [one] = CLASS_SCENES.one;
      expect(chooseSceneLayout(two, moving, ALL, aspect)).toBe("fit");
      expect(chooseSceneLayout(one, moving, ALL, aspect)).toBe("fill");
      expect(chooseSceneLayout(two, moving, ["split", "fill"], aspect)).toBe("fill");
    }
  });

  // OpusClip, observed live (opus-findings.md "Observed global behavior").
  const clip = Object.values(CLASS_SCENES);
  const choose = (allowed: readonly LayoutKind[]) =>
    clip.map(([input, motion]) => chooseSceneLayout(input, facts(motion), allowed, "9:16"));

  test("Fill only: every scene is Fill", () => {
    expect(new Set(choose(["fill"]))).toEqual(new Set(["fill"]));
  });

  test("Split unchecked: two-person scenes become Gameplay", () => {
    const [two] = CLASS_SCENES.two;
    expect(chooseSceneLayout(two, moving, ALL, "9:16")).toBe("split");
    const withoutSplit = ALL.filter((kind) => kind !== "split");
    expect(chooseSceneLayout(two, moving, withoutSplit, "9:16")).toBe("gameplay");
  });

  test("re-checking every layout restores the same mixture", () => {
    const before = choose(ALL);
    choose(["fill"]);
    choose(ALL.filter((kind) => kind !== "split"));
    expect(choose(ALL)).toEqual(before);
    expect(before).toEqual([
      "gameplay",
      "screenshare",
      "fit",
      "four",
      "three",
      "split",
      "fill",
      "fit",
      "fill",
    ]);
  });
});

describe("frameFaceInCrop", () => {
  test("zooms a small face toward 26% of the crop, capped at 2.5", () => {
    const framed = frameFaceInCrop({ cx: 0.3, cy: 0.4, h: 0.13 }, 1);
    expect(framed.zoom).toBeCloseTo(FACE_FRAME_TARGET_FRACTION / 0.13);
    expect(frameFaceInCrop({ cx: 0.3, cy: 0.4, h: 0.05 }, 1).zoom).toBe(FACE_FRAME_MAX_ZOOM);
    expect(frameFaceInCrop({ cx: 0.3, cy: 0.4, h: 0.5 }, 1).zoom).toBe(1);
    // Headroom: the crop centre sits below the face.
    expect(framed.cyNorm).toBeCloseTo(0.4 + 0.08 / framed.zoom);
    expect(framed.cxNorm).toBe(0.3);
  });

  test("a face without size keeps the centre", () => {
    expect(frameFaceInCrop({ cx: 0.7, cy: 0.2, h: 0 }, 1)).toEqual({
      cxNorm: 0.7,
      cyNorm: 0.5,
      zoom: 1,
    });
  });
});

describe("sceneLayoutTileRects", () => {
  const rects = (kind: LayoutKind, aspect: ClipAspectRatio = "9:16", extra = {}) =>
    sceneLayoutTileRects({
      kind,
      aspect,
      canvas: CANVASES[aspect],
      source: LANDSCAPE,
      fitCrop: "original",
      ...extra,
    });

  test("9:16 tiles match the OpusClip geometry", () => {
    expect(rects("fill")).toEqual([{ x: 0, y: 0, width: 1080, height: 1920 }]);
    expect(rects("fit")).toEqual([{ x: 0, y: 656, width: 1080, height: 608 }]);
    expect(rects("fit", "9:16", { fitCrop: "4:3" })).toEqual([
      { x: 0, y: 556, width: 1080, height: 810 },
    ]);
    expect(rects("fit", "9:16", { fitCrop: "1:1" })).toEqual([
      { x: 0, y: 420, width: 1080, height: 1080 },
    ]);
    const stacked = [
      { x: 0, y: 0, width: 1080, height: 960 },
      { x: 0, y: 960, width: 1080, height: 960 },
    ];
    expect(rects("split")).toEqual(stacked);
    expect(rects("screenshare")).toEqual(stacked);
    expect(rects("three")).toEqual([
      { x: 0, y: 0, width: 1080, height: 960 },
      { x: 0, y: 960, width: 540, height: 960 },
      { x: 540, y: 960, width: 540, height: 960 },
    ]);
    expect(rects("four")).toEqual([
      { x: 0, y: 0, width: 540, height: 960 },
      { x: 540, y: 0, width: 540, height: 960 },
      { x: 0, y: 960, width: 540, height: 960 },
      { x: 540, y: 960, width: 540, height: 960 },
    ]);
    expect(rects("gameplay")).toEqual([
      { x: 0, y: 0, width: 1080, height: 576 },
      { x: 0, y: 576, width: 1080, height: 1344 },
    ]);
  });

  test("other ratios offer Fill and Fit only", () => {
    expect(rects("fill", "16:9")).toEqual([{ x: 0, y: 0, width: 1920, height: 1080 }]);
    expect(rects("fit", "16:9")).toEqual([{ x: 0, y: 0, width: 1920, height: 1080 }]);
    expect(rects("fit", "16:9", { fitCrop: "4:3" })).toEqual([
      { x: 240, y: 0, width: 1440, height: 1080 },
    ]);
    expect(rects("fit", "1:1")).toEqual([{ x: 0, y: 236, width: 1080, height: 608 }]);
    expect(rects("fit", "1:1", { fitCrop: "4:3" })).toEqual([
      { x: 0, y: 136, width: 1080, height: 810 },
    ]);
    expect(rects("fit", "4:5")).toEqual([{ x: 0, y: 372, width: 1080, height: 608 }]);
    expect(rects("fill", "4:5")).toEqual([{ x: 0, y: 0, width: 1080, height: 1350 }]);
    for (const aspect of ["16:9", "1:1", "4:5"] as const) {
      expect(() => rects("split", aspect)).toThrow("scene_layout_unavailable_for_aspect");
    }
  });

  test("padding insets outer edges and keeps the same gap between tiles", () => {
    // 5% of 1080 = 54 px, rounded to 56 so both halves stay equal.
    expect(rects("split", "9:16", { paddingPct: 5 })).toEqual([
      { x: 56, y: 56, width: 968, height: 876 },
      { x: 56, y: 988, width: 968, height: 876 },
    ]);
    expect(rects("four", "9:16", { paddingPct: 5 })[1]).toEqual({
      x: 568,
      y: 56,
      width: 456,
      height: 876,
    });
    expect(rects("fit", "9:16", { paddingPct: 5 })).toEqual([
      { x: 56, y: 688, width: 968, height: 544 },
    ]);
  });

  test("every rect is even, inside the canvas and has the layout's tile count", () => {
    for (const aspect of Object.keys(CANVASES) as ClipAspectRatio[]) {
      const kinds: readonly LayoutKind[] = aspect === "9:16" ? LAYOUT_KINDS : ["fill", "fit"];
      for (const kind of kinds) {
        for (const paddingPct of [0, 3, 7.5, 20]) {
          for (const fitCrop of ["original", "4:3", "1:1"] as const) {
            const tiles = rects(kind, aspect, { paddingPct, fitCrop });
            expect(tiles).toHaveLength(LAYOUT_TILE_COUNTS[kind]);
            for (const tile of tiles) {
              for (const value of Object.values(tile)) expect(value % 2).toBe(0);
              expect(tile.width).toBeGreaterThan(0);
              expect(tile.height).toBeGreaterThan(0);
              expect(tile.x + tile.width).toBeLessThanOrEqual(CANVASES[aspect].width);
              expect(tile.y + tile.height).toBeLessThanOrEqual(CANVASES[aspect].height);
            }
          }
        }
      }
    }
  });
});

describe("sceneLayoutCaptionSeamY", () => {
  const seam = (kind: LayoutKind, paddingPct = 0) =>
    sceneLayoutCaptionSeamY(
      kind,
      sceneLayoutTileRects({
        kind,
        aspect: "9:16",
        canvas: CANVASES["9:16"],
        source: LANDSCAPE,
        fitCrop: "original",
        paddingPct,
      }),
    );

  test("seam layouts put captions at 50%", () => {
    for (const kind of LAYOUT_KINDS) {
      expect(seam(kind)).toBe(LAYOUT_CAPTION_SEAM[kind] ? 960 : null);
    }
    expect(seam("split", 5)).toBe(960);
  });
});

describe("sceneLayoutTiles", () => {
  const tiles = (
    kind: LayoutKind,
    input: LayoutEvidenceScene | null,
    extra: Partial<Parameters<typeof sceneLayoutTiles>[0]> = {},
  ) =>
    sceneLayoutTiles({
      kind,
      aspect: "9:16",
      canvas: CANVASES["9:16"],
      source: LANDSCAPE,
      fitCrop: "original",
      scene: input,
      facecam: null,
      ...extra,
    });
  const centreX = (rect: CompositionRect) => (rect.x + rect.width / 2) / LANDSCAPE.width;

  test("Fill frames the primary subject by speech share, then face size", () => {
    const input = scene({
      subjects: [
        subject("a", 0.2, { speechShare: 0.3, h: 0.3 }),
        subject("b", 0.8, { speechShare: 0.7 }),
      ],
    });
    const [tile] = tiles("fill", input);
    expect(tile!.subjectId).toBe("b");
    expect(centreX(tile!.sourceCrop)).toBeCloseTo(0.8, 2);
    expect(primarySubject([subject("a", 0.2, { h: 0.1 }), subject("b", 0.8, { h: 0.3 })])?.id).toBe(
      "b",
    );
  });

  test("Fill shows the frame centre with no subject or in a facecam scene", () => {
    const expected = { x: 656, y: 0, width: 608, height: 1080 };
    expect(tiles("fill", null)[0]!.sourceCrop).toEqual(expected);
    const facecamScene = scene({ facecam: true, subjects: [subject("a", 0.9)] });
    expect(tiles("fill", facecamScene)[0]!.sourceCrop).toEqual(expected);
  });

  test("Fit is the whole crop ratio centred on the subjects' mean cx, static", () => {
    const input = scene({
      subjects: [subject("a", 0.5, { track: [{ timeSec: 1, cx: 0.6, cy: 0.4 }] })],
    });
    const [original] = tiles("fit", input);
    expect(original!.sourceCrop).toEqual({ x: 2, y: 0, width: 1918, height: 1080 });
    expect(original!.sourceCropTrack).toBeUndefined();
    const twoPeople = scene({ subjects: [subject("a", 0.6), subject("b", 0.9)] });
    const [square] = tiles("fit", twoPeople, { fitCrop: "1:1" });
    expect(square!.sourceCrop).toEqual({ x: 840, y: 0, width: 1080, height: 1080 });
  });

  test("Split and Four take subjects left to right; Three puts the primary on top", () => {
    const four = scene({
      subjects: [subject("a", 0.1), subject("b", 0.4), subject("c", 0.7), subject("d", 0.95)],
    });
    expect(tiles("four", four).map((tile) => tile.subjectId)).toEqual(["a", "b", "c", "d"]);
    expect(tiles("split", four).map((tile) => tile.subjectId)).toEqual(["a", "b"]);
    const three = scene({
      subjects: [subject("a", 0.1), subject("b", 0.5, { speechShare: 0.8 }), subject("c", 0.9)],
    });
    expect(tiles("three", three).map((tile) => tile.subjectId)).toEqual(["b", "a", "c"]);
  });

  test("fewer subjects than tiles reuse the primary", () => {
    const one = scene({ subjects: [subject("a", 0.3)] });
    expect(tiles("four", one).map((tile) => tile.subjectId)).toEqual(["a", "a", "a", "a"]);
    expect(tiles("three", one).map((tile) => tile.subjectId)).toEqual(["a", "a", "a"]);
    const two = scene({ subjects: [subject("a", 0.2), subject("b", 0.8, { speechShare: 0.9 })] });
    expect(tiles("three", two).map((tile) => tile.subjectId)).toEqual(["b", "a", "b"]);
    expect(tiles("four", two).map((tile) => tile.subjectId)).toEqual(["a", "b", "b", "b"]);
    expect(tiles("split", scene()).map((tile) => tile.subjectId)).toEqual([null, null]);
  });

  test("ScreenShare and Gameplay frame tile 0 tight and show the whole frame below", () => {
    const input = scene({ subjects: [subject("a", 0.8, { h: 0.1 })] });
    const [face, screen] = tiles("screenshare", input);
    const [fill] = tiles("fill", input);
    expect(face!.subjectId).toBe("a");
    expect(face!.sourceCrop.height).toBeLessThan(fill!.sourceCrop.height);
    expect(screen!.subjectId).toBeNull();
    expect(screen!.sourceCrop).toEqual({ x: 352, y: 0, width: 1216, height: 1080 });
  });

  test("a facecam scene frames tile 0 from the facecam rect", () => {
    const facecam = { x: 0.75, y: 0.05, w: 0.2, h: 0.25 };
    const input = scene({ facecam: true, subjects: [subject("a", 0.85)] });
    const [face, game] = tiles("gameplay", input, { facecam });
    // 384×270 px rect; the 1080:576 tile ratio fits 384×205 inside it, centred, on the even grid.
    expect(face!.sourceCrop).toEqual({ x: 1440, y: 86, width: 384, height: 206 });
    expect(face!.subjectId).toBeNull();
    expect(game!.sourceCrop).toEqual({ x: 526, y: 0, width: 868, height: 1080 });
    // Without the scene flag the rect is ignored and the face is framed.
    expect(tiles("gameplay", scene({ subjects: [subject("a", 0.85)] }), { facecam })[0]!.subjectId).toBe(
      "a",
    );
  });

  test("AI tiles track their subject at a fixed zoom; manual crops are static", () => {
    const track = [
      { timeSec: 0, cx: 0.3, cy: 0.4 },
      { timeSec: 2, cx: 0.4, cy: 0.45 },
    ];
    const input = scene({ subjects: [subject("a", 0.3, { track }), subject("b", 0.8)] });
    const [tracked, still] = tiles("split", input);
    expect(tracked!.sourceCropTrack).toHaveLength(2);
    expect(tracked!.sourceCropTrack!.map((key) => key.timeSec)).toEqual([0, 2]);
    expect(tracked!.sourceCropTrack![1]!.width).toBe(tracked!.sourceCrop.width);
    expect(centreX(tracked!.sourceCropTrack![1]!)).toBeCloseTo(0.4, 2);
    expect(still!.sourceCropTrack).toBeUndefined();

    const manual = tiles("split", input, { crops: [{ x: 0, y: 0, w: 0.5, h: 1 }, null] });
    expect(manual[0]!.manualCrop).toBe(true);
    expect(manual[0]!.sourceCropTrack).toBeUndefined();
    // 960×1080 px crop; the 1080:960 tile ratio fits 960×853 inside it, centred, on the even grid.
    expect(manual[0]!.sourceCrop).toEqual({ x: 0, y: 114, width: 960, height: 854 });
    expect(manual[1]!.manualCrop).toBe(false);
    expect(manual[1]!.subjectId).toBe("b");
  });

  test("corner radius is a share of each tile's shorter side", () => {
    const [top] = tiles("split", null, { cornerPct: 10 });
    expect(top!.cornerRadiusPx).toBe(96);
    expect(tiles("split", null)[0]!.cornerRadiusPx).toBe(0);
  });

  test("every crop and track key stays inside the source, on the even grid, and keeps the tile ratio", () => {
    const sources = [LANDSCAPE, { width: 1080, height: 1920 }, { width: 1440, height: 1080 }];
    const positions = [0, 0.02, 0.3, 0.5, 0.71, 0.98, 1];
    for (const source of sources) {
      for (const kind of LAYOUT_KINDS) {
        for (const cx of positions) {
          for (const cy of positions) {
            const input = scene({
              facecam: kind === "gameplay",
              subjects: [
                subject("a", Math.min(cx, 0.5), { cy, h: 0.04, track: [{ timeSec: 1, cx, cy }] }),
                subject("b", Math.max(cx, 0.5), { cy: 1 - cy, h: 0.6 }),
              ],
            });
            const result = sceneLayoutTiles({
              kind,
              aspect: "9:16",
              canvas: CANVASES["9:16"],
              source,
              fitCrop: "4:3",
              scene: input,
              facecam: { x: 0.9, y: 0, w: 0.1, h: 0.1 },
              crops: cx === 1 ? [{ x: 0.9, y: 0.9, w: 0.1, h: 0.1 }] : undefined,
            });
            for (const tile of result) {
              for (const crop of [tile.sourceCrop, ...(tile.sourceCropTrack ?? [])]) {
                expect(crop.x).toBeGreaterThanOrEqual(0);
                expect(crop.y).toBeGreaterThanOrEqual(0);
                expect(crop.width).toBeGreaterThanOrEqual(2);
                expect(crop.height).toBeGreaterThanOrEqual(2);
                expect(crop.x + crop.width).toBeLessThanOrEqual(source.width);
                expect(crop.y + crop.height).toBeLessThanOrEqual(source.height);
                // FFmpeg crops 4:2:0 frames on the even grid; the Studio must draw that same rect.
                for (const value of [crop.x, crop.y, crop.width, crop.height]) expect(value % 2).toBe(0);
                // The tile ratio within the grid's rounding: at most one pixel off each side.
                const tileRatio = tile.destination.width / tile.destination.height;
                expect(Math.abs(crop.width - crop.height * tileRatio)).toBeLessThanOrEqual(1 + tileRatio);
              }
            }
          }
        }
      }
    }
  });
});
