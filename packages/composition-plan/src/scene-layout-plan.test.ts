import { describe, expect, test } from "bun:test";
import {
  type ClipAspectRatio,
  DEFAULT_LAYOUT_PREFERENCES,
  LAYOUT_KINDS,
  LAYOUT_TILE_COUNTS,
  type LayoutEvidenceScene,
  type LayoutEvidenceSubject,
  type LayoutKind,
  type NormalizedRect,
} from "@narriflow/validators";
import type { CompositionRect } from "./clip-composition-plan";
import {
  chooseSceneLayout,
  CORNER_SUBJECT_HIGH_CY,
  CORNER_SUBJECT_LOW_CY,
  CORNER_SUBJECT_MAX_FACE_HEIGHT,
  CORNER_SUBJECT_SIDE_ZONE,
  classifySceneForLayout,
  FACE_FRAME_MAX_ZOOM,
  FACE_FRAME_TARGET_FRACTION,
  frameFaceInCrop,
  holdShortLayoutDepartures,
  LANE_FACE_FRAME_HEIGHT_FRACTION,
  LANE_FACE_FRAME_WIDTH_FRACTION,
  LANE_FACE_MAX_FILL_FRACTION,
  LAYOUT_CAPTION_SEAM,
  primarySubject,
  SCENE_LAYOUT_MIN_AUTO_SEC,
  SCENE_LAYOUT_RANKINGS,
  type SceneLayoutClass,
  sceneLayoutCaptionSeamY,
  sceneLayoutTileRects,
  sceneLayoutTiles,
  sceneLayoutTitleSeamY,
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
    group: false,
    facecam: false,
    subjects: [],
    dividers: [],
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
      // Faces 0.15 tall: the right lane (296 even px) zooms its tile to 2.05, leaving the face 55% of the tile width.
      subjects: [0.1, 0.4, 0.7, 0.99].map((cx, index) => subject("abcd"[index]!, cx, { h: 0.15 })),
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
  corner: [scene({ subjects: [subject("a", 0.12, { cy: 0.73, h: 0.15 })] }), "moving"],
  one: [scene({ subjects: [subject("a", 0.5)] }), null],
  empty: [scene(), null],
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

  // The rule: subjects split the frame into lanes at the midpoint of their facing face-box edges, and a
  // layout fits when every tile's crop fits its subject's lane within the 2.5 zoom ceiling and no two faces
  // overlap side by side. On a 16:9 source (face width = its height in pixels).
  const withFaces = (h: number, ...cx: number[]) =>
    scene({ subjects: cx.map((x, index) => subject(`p${index}`, x, { h })) });

  test("two faces that overlap side by side are a group", () => {
    // Faces 0.2 tall are 0.1125 of the width, so their edges meet when the centres are 0.1125 apart.
    expect(classifySceneForLayout(withFaces(0.2, 0.4, 0.52), moving)).toBe("two");
    expect(classifySceneForLayout(withFaces(0.2, 0.4, 0.51), moving)).toBe("group");
  });

  test("a subject by the frame edge needs a lane as wide as Split's crop at full zoom", () => {
    // Split's crop is 0.633 of the width at zoom 1, 0.253 at 2.5; the left lane ends midway between the faces.
    expect(classifySceneForLayout(withFaces(0.09, 0.02, 0.49), moving)).toBe("two");
    expect(classifySceneForLayout(withFaces(0.09, 0.02, 0.48), moving)).toBe("group");
  });

  test("four subjects get Four when each lane fits a half-width tile at full zoom", () => {
    const panel = (gap: number, h = 0.09) =>
      withFaces(h, ...[0, 1, 2, 3].map((i) => 0.2 + i * gap));
    // Four's crop is 0.317 of the width at zoom 1, 0.127 at 2.5; equal faces make the inner lanes as wide as the gap.
    expect(classifySceneForLayout(panel(0.13), moving)).toBe("four");
    expect(classifySceneForLayout(panel(0.12), moving)).toBe("group");
    // Face size moves no boundary between equal faces, but an inner lane 0.13 wide (248 even px) zooms each tile to
    // 2.45 whatever the face: a face 0.14 tall fills 61% of the tile's width, one 0.2 tall would fill 87%.
    expect(classifySceneForLayout(panel(0.13, 0.14), moving)).toBe("four");
    expect(classifySceneForLayout(panel(0.13, 0.2), moving)).toBe("group");
    expect(classifySceneForLayout(panel(0.13, 0.25), moving)).toBe("group");
  });

  test("a tile whose lane zoom would fill it with the face past 65% is a group", () => {
    // Two faces 0.4 tall at cx 0.12 and 0.39: the left lane ends at 0.255, so its Split crop zooms to 2.48 and the
    // face would fill 99% of the tile's height.
    expect(classifySceneForLayout(withFaces(0.4, 0.12, 0.39), moving)).toBe("group");
    // The same faces further apart frame at half the tile.
    expect(classifySceneForLayout(withFaces(0.4, 0.25, 0.75), moving)).toBe("two");
  });

  test("Three checks the primary's full-width tile and the half-width tiles below", () => {
    const loud = { speechShare: 0.8, h: 0.09 };
    // Primary in the middle: its lane is as wide as the gap and must hold a full-width crop at 2.5 (0.253).
    const middle = (gap: number) =>
      scene({
        subjects: [
          subject("a", 0.5 - gap, { h: 0.09 }),
          subject("b", 0.5, loud),
          subject("c", 0.5 + gap, { h: 0.09 }),
        ],
      });
    expect(classifySceneForLayout(middle(0.26), moving)).toBe("three");
    expect(classifySceneForLayout(middle(0.25), moving)).toBe("group");
    // Primary on the left: the lower pair needs only a half-width lane (0.127).
    const lower = (b: number, c: number) =>
      scene({
        subjects: [subject("a", 0.2, loud), subject("b", b, { h: 0.09 }), subject("c", c, { h: 0.09 })],
      });
    expect(classifySceneForLayout(lower(0.7, 0.9), moving)).toBe("three");
    expect(classifySceneForLayout(lower(0.78, 1), moving)).toBe("group");
  });

  test("two subjects that are not a group are two, whatever their speech shares and face sizes", () => {
    // speechShare never chooses a layout kind (ADR 0027): a loud speaker with a much larger face still gets Split.
    const lopsided = scene({
      endSec: 30,
      subjects: [
        subject("a", 0.25, { speechShare: 0, h: 0.15 }),
        subject("b", 0.75, { speechShare: 1, h: 0.3 }),
      ],
    });
    expect(classifySceneForLayout(lopsided, moving)).toBe("two");
    expect(chooseSceneLayout(lopsided, moving, ["fill", "fit", "split"], "9:16")).toBe("split");
    expect(sceneLayoutTiles({
      kind: "split",
      aspect: "9:16",
      canvas: CANVASES["9:16"],
      source: LANDSCAPE,
      fitCrop: "original",
      scene: lopsided,
      facecam: null,
    }).map((tile) => tile.subjectId)).toEqual(["b", "a"]);
  });
});

describe("a lone subject in a corner", () => {
  const lone = (cx: number, cy: number, h = 0.15) => scene({ subjects: [subject("a", cx, { cy, h })] });
  const defaults: LayoutKind[] = ["fill", "fit", "split"];

  test("is a face at most 0.2 tall, within 0.25 of a side, and at least 0.6 or at most 0.2 down the frame", () => {
    expect(CORNER_SUBJECT_MAX_FACE_HEIGHT).toBe(0.2);
    expect(CORNER_SUBJECT_SIDE_ZONE).toBe(0.25);
    expect(CORNER_SUBJECT_LOW_CY).toBe(0.6);
    expect(CORNER_SUBJECT_HIGH_CY).toBe(0.2);
    expect(SCENE_LAYOUT_RANKINGS.corner).toEqual(["fit", "fill"]);
  });

  test("a missed streamer cam low in a corner is Fit, then Fill", () => {
    expect(classifySceneForLayout(lone(0.12, 0.73), moving)).toBe("corner");
    expect(chooseSceneLayout(lone(0.12, 0.73), moving, defaults, "9:16")).toBe("fit");
    expect(chooseSceneLayout(lone(0.12, 0.73), moving, ["fill", "split"], "9:16")).toBe("fill");
  });

  test("a top corner is Fit too, on either side", () => {
    expect(chooseSceneLayout(lone(0.85, 0.15), moving, defaults, "9:16")).toBe("fit");
    expect(chooseSceneLayout(lone(0.15, 0.15), moving, defaults, "9:16")).toBe("fit");
  });

  test("the bounds are inclusive", () => {
    expect(classifySceneForLayout(lone(0.25, 0.6, 0.2), moving)).toBe("corner");
    expect(classifySceneForLayout(lone(0.75, 0.2, 0.2), moving)).toBe("corner");
  });

  test("a subject at mid height by a side stays Fill: a far stage speaker", () => {
    expect(classifySceneForLayout(lone(0.15, 0.45), moving)).toBe("one");
    expect(chooseSceneLayout(lone(0.15, 0.45), moving, defaults, "9:16")).toBe("fill");
  });

  test("a large face in a corner stays Fill", () => {
    expect(classifySceneForLayout(lone(0.15, 0.7, 0.3), moving)).toBe("one");
    expect(chooseSceneLayout(lone(0.15, 0.7, 0.3), moving, defaults, "9:16")).toBe("fill");
  });

  test("a centred face stays Fill, high, low or mid", () => {
    for (const cy of [0.15, 0.4, 0.73]) {
      expect(chooseSceneLayout(lone(0.5, cy), moving, defaults, "9:16")).toBe("fill");
    }
  });

  test("a facecam scene is unaffected", () => {
    const cam = scene({ facecam: true, subjects: [subject("a", 0.12, { cy: 0.73, h: 0.15 })] });
    expect(classifySceneForLayout(cam, moving)).toBe("facecam-moving");
    expect(chooseSceneLayout(cam, moving, ALL, "9:16")).toBe("gameplay");
  });

  test("only a lone subject: a corner face beside another person is two", () => {
    const pair = scene({ subjects: [subject("a", 0.12, { cy: 0.73, h: 0.15 }), subject("b", 0.6)] });
    expect(classifySceneForLayout(pair, moving)).toBe("two");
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

  test("Split unchecked: two-person scenes become Fit", () => {
    const [two] = CLASS_SCENES.two;
    expect(chooseSceneLayout(two, moving, ALL, "9:16")).toBe("split");
    const withoutSplit = ALL.filter((kind) => kind !== "split");
    expect(chooseSceneLayout(two, moving, withoutSplit, "9:16")).toBe("fit");
  });

  test("the default 9:16 preferences without Split put a two-person scene in Fit", () => {
    const [two] = CLASS_SCENES.two;
    const withoutSplit = DEFAULT_LAYOUT_PREFERENCES["9:16"].layouts.filter((kind) => kind !== "split");
    expect(chooseSceneLayout(two, moving, withoutSplit, "9:16")).toBe("fit");
  });

  test("allowing only Gameplay still gives Gameplay: row completion keeps a choice", () => {
    const [two] = CLASS_SCENES.two;
    expect(chooseSceneLayout(two, moving, ["gameplay"], "9:16")).toBe("gameplay");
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
      "fit",
      "fill",
      "fit",
    ]);
  });

  test("a measured scene with no subject is Fit where Fit is allowed, else Fill", () => {
    // Fill has nothing to aim at: a centre crop of 16:9 keeps about a third of the picture.
    expect(chooseSceneLayout(scene(), moving, ["fill", "fit", "split"], "9:16")).toBe("fit");
    expect(chooseSceneLayout(scene(), moving, ["fill", "fit"], "1:1")).toBe("fit");
    expect(chooseSceneLayout(scene(), moving, ["fill", "split"], "9:16")).toBe("fill");
  });
});

describe("holdShortLayoutDepartures", () => {
  // Automatic scenes that can keep anything: the plan's class rows and preferences are tested in scene-layout-short.
  const auto = (own: LayoutKind, durationSec: number, keeps: (kind: LayoutKind) => boolean = () => true) => ({
    own,
    durationSec,
    keeps,
  });
  const pin = (own: LayoutKind, durationSec: number) => ({ own, durationSec, keeps: null });
  const gap = (durationSec: number) => ({ own: null, durationSec, keeps: null });

  test("the limit is one second", () => {
    expect(SCENE_LAYOUT_MIN_AUTO_SEC).toBe(1);
  });

  test("holds a departure that returns in under the limit, and no other", () => {
    expect(holdShortLayoutDepartures([auto("fill", 2), auto("fit", 0.9), auto("fill", 2)])).toEqual([
      "fill",
      "fill",
      "fill",
    ]);
    expect(holdShortLayoutDepartures([auto("fill", 2), auto("fit", 1), auto("fill", 2)])).toEqual([
      "fill",
      "fit",
      "fill",
    ]);
    // No return: the tail shows its own layout.
    expect(holdShortLayoutDepartures([auto("fill", 2), auto("fit", 0.5)])).toEqual(["fill", "fit"]);
  });

  test("holds all of a stretch or none of it", () => {
    const noSplit = (kind: LayoutKind) => kind !== "split";
    expect(
      holdShortLayoutDepartures([auto("split", 2), auto("fill", 0.4, noSplit), auto("split", 0.4), auto("split", 2)]),
    ).toEqual(["split", "fill", "split", "split"]);
  });

  test("a pin is a return, never held, and blocks a hold of another layout", () => {
    expect(holdShortLayoutDepartures([auto("fill", 2), auto("fit", 0.5), pin("fill", 2)])).toEqual([
      "fill",
      "fill",
      "fill",
    ]);
    expect(holdShortLayoutDepartures([auto("fill", 2), pin("fit", 0.5), auto("fill", 2)])).toEqual([
      "fill",
      "fit",
      "fill",
    ]);
  });

  test("a gap is neither the layout on screen nor a return", () => {
    expect(holdShortLayoutDepartures([gap(1), auto("fit", 0.5), auto("fill", 2)])).toEqual([null, "fit", "fill"]);
    expect(holdShortLayoutDepartures([auto("fill", 2), auto("fit", 0.5), gap(1), auto("fill", 2)])).toEqual([
      "fill",
      "fit",
      null,
      "fill",
    ]);
  });
});

describe("multi-tile face target", () => {
  test("is 0.55 of the tile height and 0.49 of its width, under the 0.65 ceiling", () => {
    expect(LANE_FACE_FRAME_HEIGHT_FRACTION).toBe(0.55);
    expect(LANE_FACE_FRAME_WIDTH_FRACTION).toBe(0.49);
    expect(LANE_FACE_MAX_FILL_FRACTION).toBe(0.65);
  });

  const tileFor = (kind: LayoutKind, input: LayoutEvidenceScene) =>
    sceneLayoutTiles({
      kind,
      aspect: "9:16",
      canvas: CANVASES["9:16"],
      source: LANDSCAPE,
      fitCrop: "original",
      scene: input,
      facecam: null,
    })[0]!;

  test("a Split tile frames its face at 0.55 of the crop height", () => {
    // Split tiles are 1080x960: 0.49 of the width (0.551 of the height) is looser than 0.55 of the height.
    const tile = tileFor("split", scene({ subjects: [subject("a", 0.25, { h: 0.25 }), subject("b", 0.75, { h: 0.25 })] }));
    expect((0.25 * LANDSCAPE.height) / tile.sourceCrop.height).toBeCloseTo(0.55, 2);
  });

  test("a Four tile frames its face at 0.49 of the crop width", () => {
    const panel = scene({ subjects: [0.125, 0.375, 0.625, 0.875].map((cx, index) => subject(`p${index}`, cx, { h: 0.15 })) });
    const tile = tileFor("four", panel);
    expect((0.15 * LANDSCAPE.height) / tile.sourceCrop.width).toBeCloseTo(0.49, 2);
  });

  test("single Fill keeps its own 0.26 target", () => {
    const tile = tileFor("fill", scene({ subjects: [subject("a", 0.5, { h: 0.15 })] }));
    expect((0.15 * LANDSCAPE.height) / tile.sourceCrop.height).toBeCloseTo(FACE_FRAME_TARGET_FRACTION, 2);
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

  test("a zoom floor wins over the face target, the ceiling over both", () => {
    expect(frameFaceInCrop({ cx: 0.3, cy: 0.4, h: 0.5 }, 1, { minZoom: 1.4 }).zoom).toBe(1.4);
    expect(frameFaceInCrop({ cx: 0.3, cy: 0.4, h: 0.5 }, 1, { minZoom: 3 }).zoom).toBe(FACE_FRAME_MAX_ZOOM);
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

describe("sceneLayoutTitleSeamY", () => {
  const rects = (kind: LayoutKind, paddingPct = 0) =>
    sceneLayoutTileRects({ kind, aspect: "9:16", canvas: CANVASES["9:16"], source: LANDSCAPE, fitCrop: "original", paddingPct });

  test("Gameplay puts the title on the cam/game seam: 576 px of 1920 unpadded", () => {
    expect(sceneLayoutTitleSeamY("gameplay", rects("gameplay"))).toBe(576);
  });

  test("with padding, the middle of the gap between the cam tile and the game tile", () => {
    const [cam, game] = rects("gameplay", 5);
    const camBottom = cam!.y + cam!.height;
    expect(game!.y).toBeGreaterThan(camBottom);
    expect(sceneLayoutTitleSeamY("gameplay", rects("gameplay", 5))).toBe((camBottom + game!.y) / 2);
  });

  test("every other layout has none", () => {
    for (const kind of LAYOUT_KINDS.filter((kind) => kind !== "gameplay")) {
      expect(sceneLayoutTitleSeamY(kind, rects(kind))).toBeNull();
    }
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

  test("Split puts the speaker on top, else left to right; Four is left to right; Three puts the primary on top", () => {
    const four = scene({
      subjects: [subject("a", 0.1), subject("b", 0.4), subject("c", 0.7), subject("d", 0.95)],
    });
    expect(tiles("four", four).map((tile) => tile.subjectId)).toEqual(["a", "b", "c", "d"]);
    expect(tiles("split", four).map((tile) => tile.subjectId)).toEqual(["a", "b"]);
    const speaking = (left: number, right: number) =>
      scene({
        subjects: [
          subject("a", 0.25, { speechShare: left, h: 0.4 }),
          subject("b", 0.75, { speechShare: right, h: 0.2 }),
        ],
      });
    expect(tiles("split", speaking(0.1, 0.6)).map((tile) => tile.subjectId)).toEqual(["b", "a"]);
    // Below 0.6 nobody is the speaker: left to right, whatever the face sizes.
    expect(tiles("split", speaking(0.41, 0.59)).map((tile) => tile.subjectId)).toEqual(["a", "b"]);
    expect(tiles("four", speaking(0.1, 0.9)).map((tile) => tile.subjectId)).toEqual(["a", "b", "b", "b"]);
    const three = scene({
      subjects: [subject("a", 0.1), subject("b", 0.5, { speechShare: 0.8 }), subject("c", 0.9)],
    });
    expect(tiles("three", three).map((tile) => tile.subjectId)).toEqual(["b", "a", "c"]);
  });

  test("tile order sorts subjects by cx whatever the evidence order; Split takes the loudest speaker", () => {
    const shuffled = scene({
      subjects: [subject("d", 0.95), subject("b", 0.4), subject("a", 0.1), subject("c", 0.7)],
    });
    expect(tiles("four", shuffled).map((tile) => tile.subjectId)).toEqual(["a", "b", "c", "d"]);
    expect(tiles("split", scene({ subjects: [subject("b", 0.75), subject("a", 0.25)] })).map((tile) => tile.subjectId)).toEqual([
      "a",
      "b",
    ]);
    const three = scene({
      subjects: [subject("c", 0.9), subject("b", 0.5, { speechShare: 0.8 }), subject("a", 0.1)],
    });
    expect(tiles("three", three).map((tile) => tile.subjectId)).toEqual(["b", "a", "c"]);
    // Two shares at or above 0.6 (noisy diarization): the higher one is on top, not the first found.
    const both = scene({
      subjects: [subject("a", 0.25, { speechShare: 0.62 }), subject("b", 0.75, { speechShare: 0.7 })],
    });
    expect(tiles("split", both).map((tile) => tile.subjectId)).toEqual(["b", "a"]);
  });

  /** The lane bounds on the even grid, in source pixels: `[evenUp(left), evenDown(right)]`. */
  const evenLane = (left: number, right: number, width = LANDSCAPE.width) => [
    Math.ceil((left * width) / 2) * 2,
    Math.floor((right * width) / 2) * 2,
  ];
  const insideLane = (tile: ReturnType<typeof tiles>[number], [min, max]: number[]) => {
    for (const crop of [tile.sourceCrop, ...(tile.sourceCropTrack ?? [])]) {
      expect(crop.x).toBeGreaterThanOrEqual(min!);
      expect(crop.x + crop.width).toBeLessThanOrEqual(max!);
    }
  };

  test("a lane with an odd boundary keeps every crop and track key inside its even bounds", () => {
    // Equal faces split at the midpoint of their centres; faces 0.42 tall make the lane zoom, not the face, decide.
    const sway = (cx: number) => [
      { timeSec: 0, cx: cx - 0.05, cy: 0.4 },
      { timeSec: 1, cx: cx + 0.05, cy: 0.4 },
      { timeSec: 2, cx, cy: 0.4 },
    ];
    for (const boundaryPx of [961.5, 960.9, 959.1, 957.3, 1001.7]) {
      const boundary = boundaryPx / LANDSCAPE.width;
      const left = 0.25;
      const right = 2 * boundary - left;
      const split = tiles(
        "split",
        scene({
          subjects: [
            subject("a", left, { h: 0.42, track: sway(left) }),
            subject("b", right, { h: 0.42, track: sway(right) }),
          ],
        }),
      );
      insideLane(split[0]!, evenLane(0, boundary));
      insideLane(split[1]!, evenLane(boundary, 1));
    }
    // An inner lane [640.9, 1279.1] px: Three's full-width top tile on the primary in the middle.
    const three = tiles(
      "three",
      scene({
        subjects: [
          subject("a", 0.1, { h: 0.1 }),
          subject("b", 0.5, { h: 0.1, speechShare: 0.9, track: sway(0.5) }),
          subject("c", 0.9, { h: 0.1 }),
        ].map((face, index) =>
          index === 1 ? face : { ...face, cx: index === 0 ? (2 * 640.9) / LANDSCAPE.width - 0.5 : (2 * 1279.1) / LANDSCAPE.width - 0.5 },
        ),
      }),
    );
    expect(three[0]!.subjectId).toBe("b");
    insideLane(three[0]!, evenLane(640.9 / LANDSCAPE.width, 1279.1 / LANDSCAPE.width));
  });

  test("overlapping faces of unequal size pinned to Three never get inverted lanes", () => {
    // a's wide face pushes the a|b boundary (0.3955) right of the b|c boundary (0.375): b's lane collapses onto
    // 0.3955 and c's lane starts there, not at 0.375.
    const input = scene({
      subjects: [subject("a", 0.3, { h: 0.6 }), subject("b", 0.35, { h: 0.1 }), subject("c", 0.4, { h: 0.1 })],
    });
    const [top, middle, right] = tiles("three", input);
    expect([top!.subjectId, middle!.subjectId, right!.subjectId]).toEqual(["a", "b", "c"]);
    const halfFace = (h: number) => (h * LANDSCAPE.height) / LANDSCAPE.width / 2;
    const ab = (0.3 + halfFace(0.6) + 0.35 - halfFace(0.1)) / 2;
    insideLane(right!, evenLane(ab, 1));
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
    // The centred game crop (526–1394 px) already clears the cam (1440–1824 px), so it stays centred.
    expect(game!.sourceCrop).toEqual({ x: 526, y: 0, width: 868, height: 1080 });
    // Without the scene flag the rect is ignored and the face is framed.
    expect(tiles("gameplay", scene({ subjects: [subject("a", 0.85)] }), { facecam })[0]!.subjectId).toBe(
      "a",
    );
  });

  describe("the game tile slides off the facecam rect", () => {
    const flagged = scene({ facecam: true, subjects: [subject("a", 0.2, { h: 0.1 })] });
    const game = (
      facecam: NormalizedRect | null,
      input: LayoutEvidenceScene = flagged,
      extra: Partial<Parameters<typeof sceneLayoutTiles>[0]> = {},
    ) => tiles("gameplay", input, { facecam, ...extra })[1]!;
    const CENTRED = { x: 526, y: 0, width: 868, height: 1080 };

    test("a bottom-left cam pushes the crop right until it clears the rect, overlap exactly 0", () => {
      // Cam 96–633.6 px: the crop starts at the next even pixel past it.
      const crop = game({ x: 0.05, y: 0.5, w: 0.28, h: 0.45 }).sourceCrop;
      expect(crop).toEqual({ x: 634, y: 0, width: 868, height: 1080 });
      expect(crop.x).toBeGreaterThanOrEqual(0.33 * LANDSCAPE.width);
      // ScreenShare's wider screen tile slides the same way.
      const screen = tiles("screenshare", flagged, { facecam: { x: 0.05, y: 0.5, w: 0.28, h: 0.45 } })[1]!;
      expect(screen.sourceCrop).toEqual({ x: 634, y: 0, width: 1216, height: 1080 });
    });

    test("a right cam pushes the crop left (mirrored)", () => {
      // Cam 1286.4–1824 px: the crop ends at the even pixel before it.
      const crop = game({ x: 0.67, y: 0.5, w: 0.28, h: 0.45 }).sourceCrop;
      expect(crop).toEqual({ x: 418, y: 0, width: 868, height: 1080 });
      expect(crop.x + crop.width).toBeLessThanOrEqual(0.67 * LANDSCAPE.width);
    });

    test("a cam in a top corner slides the crop by its x-range alone", () => {
      expect(game({ x: 0.05, y: 0, w: 0.28, h: 0.3 }).sourceCrop).toEqual({ x: 634, y: 0, width: 868, height: 1080 });
    });

    test("a cam wider than the frame beside the crop leaves the crop on the far edge", () => {
      expect(game({ x: 0, y: 0.5, w: 0.6, h: 0.45 }).sourceCrop).toEqual({ x: 1052, y: 0, width: 868, height: 1080 });
      expect(game({ x: 0.4, y: 0.5, w: 0.6, h: 0.45 }).sourceCrop).toEqual({ x: 0, y: 0, width: 868, height: 1080 });
    });

    test("no rect, an unflagged scene, a manual crop or a source narrower than the tile keep the crop", () => {
      const cam = { x: 0.05, y: 0.5, w: 0.28, h: 0.45 };
      expect(game(null).sourceCrop).toEqual(CENTRED);
      expect(game(cam, scene({ subjects: [subject("a", 0.2, { h: 0.1 })] })).sourceCrop).toEqual(CENTRED);
      const crops = [null, { x: 0, y: 0, w: 0.5, h: 1 }];
      const manual = game(cam, flagged, { crops });
      expect(manual.manualCrop).toBe(true);
      expect(manual.sourceCrop).toEqual(game(null, flagged, { crops }).sourceCrop);
      const portrait = { width: 1080, height: 1920 };
      const narrow = (facecam: NormalizedRect | null) =>
        tiles("gameplay", flagged, { source: portrait, facecam })[1]!.sourceCrop;
      expect(narrow(cam)).toEqual(narrow(null));
    });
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

// The composite two-shot of "सम्राट अशोक के 9 'सीक्रेट' एजेंट…" (1920x1080): host camera left, guest camera right,
// a black divider at x 0.495. Face ranges from the stored evidence (.scratch/autoframing-vs-opus/report.md).
describe("composite two-shot from real evidence", () => {
  const allowed: readonly LayoutKind[] = ["fill", "fit", "split"];
  /** A face-centre track that wanders ±`wander` / 2 around (cx, cy) over the scene, 24 keys. */
  const wanderTrack = (cx: number, cy: number, wander: number, endSec: number) =>
    Array.from({ length: 24 }, (_, index) => ({
      timeSec: (index * endSec) / 23,
      cx: cx + (wander / 2) * Math.sin(index * 1.7),
      cy: cy + 0.005 * Math.cos(index * 1.3),
    }));
  const twoShots: LayoutEvidenceScene[] = [];
  for (const leftCx of [0.19, 0.23, 0.27, 0.32]) {
    for (const [leftH, rightH] of [
      [0.28, 0.37],
      [0.28, 0.38],
      [0.3, 0.37],
      [0.3, 0.38],
      [0.33, 0.37],
      [0.33, 0.38],
    ] as const) {
      for (const rightCx of [0.69, 0.73, 0.77]) {
        for (const share of [0.87, 1]) {
          twoShots.push(
            scene({
              endSec: 8,
              subjects: [
                subject("host", leftCx, { h: leftH, speechShare: 0, track: wanderTrack(leftCx, 0.4, 0.04, 8) }),
                subject("guest", rightCx, { h: rightH, speechShare: share, track: wanderTrack(rightCx, 0.4, 0.04, 8) }),
              ],
            }),
          );
        }
      }
    }
  }
  const splitTiles = (input: LayoutEvidenceScene) =>
    sceneLayoutTiles({
      kind: "split",
      aspect: "9:16",
      canvas: CANVASES["9:16"],
      source: LANDSCAPE,
      fitCrop: "original",
      scene: input,
      facecam: null,
    });
  /** Whether a source crop overlaps a face box (centre ± half its size; the box is square in pixels). */
  const overlapsFace = (crop: CompositionRect, cx: number, cy: number, h: number) => {
    const half = (h * LANDSCAPE.height) / 2;
    return (
      cx * LANDSCAPE.width + half > crop.x &&
      cx * LANDSCAPE.width - half < crop.x + crop.width &&
      cy * LANDSCAPE.height + half > crop.y &&
      cy * LANDSCAPE.height - half < crop.y + crop.height
    );
  };

  test("every composite two-shot chooses Split", () => {
    for (const input of twoShots) {
      expect(chooseSceneLayout(input, moving, allowed, "9:16")).toBe("split");
    }
  });

  test("faces 0.28 and 0.38 with the guest speaking are Split too", () => {
    const input = scene({
      endSec: 8,
      subjects: [
        subject("host", 0.27, { h: 0.28, speechShare: 0 }),
        subject("guest", 0.73, { h: 0.38, speechShare: 0.87 }),
      ],
    });
    expect(classifySceneForLayout(input, moving)).toBe("two");
    expect(chooseSceneLayout(input, moving, allowed, "9:16")).toBe("split");
  });

  test("the speaking guest is on top", () => {
    for (const input of twoShots) {
      expect(splitTiles(input).map((tile) => tile.subjectId)).toEqual(["guest", "host"]);
    }
  });

  test("no tile crop or track key reaches the neighbour's face, and each face is at most 0.55 of its tile", () => {
    for (const input of twoShots) {
      for (const tile of splitTiles(input)) {
        const own = input.subjects.find((candidate) => candidate.id === tile.subjectId)!;
        const other = input.subjects.find((candidate) => candidate !== own)!;
        for (const crop of [tile.sourceCrop, ...(tile.sourceCropTrack ?? [])]) {
          for (const position of [other, ...other.track]) {
            expect(overlapsFace(crop, position.cx, position.cy, other.h)).toBe(false);
          }
          // The face is at most 0.55 of the tile, unless the lane is narrower than that crop: then the crop fills it.
          const [host, guest] = input.subjects as [LayoutEvidenceSubject, LayoutEvidenceSubject];
          const halfFace = (face: LayoutEvidenceSubject) => (face.h * LANDSCAPE.height) / LANDSCAPE.width / 2;
          const boundary = (host.cx + halfFace(host) + guest.cx - halfFace(guest)) / 2;
          const laneWidth = (own === host ? boundary : 1 - boundary) * LANDSCAPE.width;
          if ((own.h * LANDSCAPE.height) / crop.height > LANE_FACE_FRAME_HEIGHT_FRACTION + 0.01) {
            expect(crop.width).toBeGreaterThanOrEqual(laneWidth - 4);
          }
          // Whatever the lane, the face never passes the ceiling that keeps a scene in its tiles.
          expect((own.h * LANDSCAPE.height) / crop.height).toBeLessThanOrEqual(LANE_FACE_MAX_FILL_FRACTION);
          expect((own.h * LANDSCAPE.height) / crop.width).toBeLessThanOrEqual(LANE_FACE_MAX_FILL_FRACTION);
        }
      }
    }
  });

  test("a Four tile's face is at most 0.49 of the tile width", () => {
    const panel = scene({
      subjects: [0.125, 0.375, 0.625, 0.875].map((cx, index) => subject(`p${index}`, cx, { h: 0.15 })),
    });
    expect(chooseSceneLayout(panel, moving, LAYOUT_KINDS, "9:16")).toBe("four");
    const result = sceneLayoutTiles({
      kind: "four",
      aspect: "9:16",
      canvas: CANVASES["9:16"],
      source: LANDSCAPE,
      fitCrop: "original",
      scene: panel,
      facecam: null,
    });
    for (const tile of result) {
      expect((0.15 * LANDSCAPE.height) / tile.sourceCrop.width).toBeLessThanOrEqual(LANE_FACE_FRAME_WIDTH_FRACTION + 0.01);
    }
  });

  describe("Fill hold", () => {
    const fill = (track: readonly { timeSec: number; cx: number; cy: number }[], cx: number) =>
      sceneLayoutTiles({
        kind: "fill",
        aspect: "9:16",
        canvas: CANVASES["9:16"],
        source: LANDSCAPE,
        fitCrop: "original",
        scene: scene({ endSec: 10, subjects: [subject("guest", cx, { h: 0.37, track })] }),
        facecam: null,
      })[0]!;
    const centreX = (rect: CompositionRect) => (rect.x + rect.width / 2) / LANDSCAPE.width;

    test("a static shot whose face wanders 0.02 of the width keeps one crop", () => {
      const tile = fill(wanderTrack(0.73, 0.4, 0.02, 10), 0.73);
      expect(tile.sourceCropTrack).toBeUndefined();
      expect(centreX(tile.sourceCrop)).toBeCloseTo(0.73, 2);
    });

    test("a real pan still tracks, holding between re-centres", () => {
      const pan = Array.from({ length: 24 }, (_, index) => ({
        timeSec: (index * 10) / 23,
        cx: 0.3 + (0.4 * index) / 23,
        cy: 0.4,
      }));
      const track = fill(pan, 0.5).sourceCropTrack!;
      expect(track.length).toBeGreaterThan(2);
      expect(centreX(track[0]!)).toBeCloseTo(0.3, 2);
      expect(centreX(track.at(-1)!)).toBeCloseTo(0.7, 1);
      for (let index = 1; index < track.length; index++) {
        expect(track[index]!.timeSec).toBeGreaterThan(track[index - 1]!.timeSec);
        expect(track[index]!.x).toBeGreaterThanOrEqual(track[index - 1]!.x);
      }
      // Fewer keys than samples: the crop holds while the face stays inside it.
      expect(track.length).toBeLessThan(pan.length);
    });

    test("a face that leaves after a hold keeps the crop until the previous key", () => {
      const step = [
        { timeSec: 0, cx: 0.5, cy: 0.4 },
        { timeSec: 1, cx: 0.505, cy: 0.4 },
        { timeSec: 2, cx: 0.6, cy: 0.4 },
      ];
      const tile = fill(step, 0.5);
      expect(tile.sourceCropTrack!.map((key) => key.timeSec)).toEqual([1, 2]);
      expect(tile.sourceCropTrack![0]!.x).toBe(tile.sourceCrop.x);
      expect(centreX(tile.sourceCropTrack![1]!)).toBeCloseTo(0.6, 2);
    });
  });
});
