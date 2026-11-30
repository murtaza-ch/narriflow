import { describe, expect, test } from "bun:test";
import { type Box, buildCaptionScene, captionSceneDemo, classicLineReachBox, type Measure, type Piece, pieceBounds, sceneInputFromPreset } from "@narriflow/caption-scene";
import type { CompositionCaptionVisualLayer } from "@narriflow/composition-plan";
import { buildMotionGraphic } from "@narriflow/motion-graphics";
import { CAPTION_PRESETS, type CaptionPreset, type CaptionSceneName, captionFontFace, captionPresetSchema, studioMotionGraphicSchema } from "@narriflow/validators";
import { platformSafeBand } from "@/lib/platform-safe-zones";
import { type CaptionReachGeometry, type CaptionReachSceneInput, captionReachBand, captionReachInstants } from "./caption-reach";
import { motionGraphicInsertPlacement } from "./motion-graphic-commands";

/**
 * The caption band a new motion graphic is placed against is what the captions actually paint
 * (wave 2 re-review F1a, F1b): a Scene Style's built scene, plates and heroes included, through the
 * tail it keeps after its speech, cut where Hide captions cuts it.
 */

const measure: Measure = (text, _face, sizePx, letterSpacingEm) => ({
  advance: [...text].length * (0.55 + letterSpacingEm) * sizePx,
  inkTop: -0.72 * sizePx,
  inkBottom: 0.2 * sizePx,
  ascent: 1.1 * sizePx,
  descent: 0.3 * sizePx,
});

/** The painter's build (`buildScene` in caption-scene-painter): the template's program on the scene input. */
const built: { scene: Piece[] | null } = { scene: null };
const geometry: CaptionReachGeometry = {
  scene: (input: CaptionReachSceneInput) => {
    const scene = buildCaptionScene(input.preset.scene!, sceneInputFromPreset(input.preset, { cues: input.cues, canvas: input.canvas, measure, anchor: input.anchor, insertedScenes: input.insertedScenes, fps: input.fps }));
    built.scene = scene.pieces;
    return { scene, measure };
  },
  block: () => null,
};

const PORTRAIT = { width: 1080, height: 1920 };
const SQUARE = { width: 1080, height: 1080 };

/** A Scene Style cue as the plan makes it: the template's own sample cue, at `yPct`, one cue of all its words. */
function sceneCue(name: CaptionSceneName, canvas: { width: number; height: number }, yPct: number, dropWord?: number): CompositionCaptionVisualLayer {
  const raw = captionSceneDemo(name).cues[0]!;
  const words = raw.words.filter((_, index) => index !== dropWord);
  const preset: CaptionPreset = { ...CAPTION_PRESETS.find((candidate) => candidate.id === name)!.preset, positionY: yPct, wordsPerCue: words.length };
  return {
    id: "cue",
    kind: "caption",
    activeRange: { startSec: raw.startMs / 1000, endSec: words.at(-1)!.endMs / 1000 },
    anchor: { xPct: 50, yPct },
    destination: { x: 0, y: 0, ...canvas },
    rotationDeg: 0,
    opacity: 1,
    zIndex: 40,
    cueIndex: 0,
    words: words.map((word) => ({ text: word.text, startSec: word.startMs / 1000, endSec: word.endMs / 1000 })),
    emojis: [],
    preset,
    language: "en",
    scene: { roles: words.map((word) => word.role), keys: words.map((word) => word.key), speaker: 0 },
  } as CompositionCaptionVisualLayer;
}

/** Every caption piece box painted at the span's frames, glow orbs and tapes included (an independent pass over the pieces). */
function paintedBoxes(pieces: readonly Piece[], ranges: readonly { startSec: number; endSec: number }[]): Box[] {
  const boxes: Box[] = [];
  for (const t of captionReachInstants(ranges, 30)) for (const piece of pieces) {
    const box = pieceBounds(piece, t, measure);
    if (box) boxes.push(box);
  }
  return boxes;
}

const overlaps = (a: Box, b: Box) => a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2;

/** Selected Speaker inserted over `layer` for `[startSec, startSec + 4)`, placed against the measured band. */
function insertSpeaker(layer: CompositionCaptionVisualLayer, canvas: { width: number; height: number }, aspect: string, startSec: number, cuts: { startSec: number; endSec: number }[] = []) {
  const ranges = [{ startSec, endSec: startSec + 4 }];
  const captions = captionReachBand({ layers: [layer], cuts, ranges, canvas, fps: 30 }, geometry);
  const graphic = studioMotionGraphicSchema.parse({ id: "g", templateId: "identity-label-selected-speaker", startSec, endSec: startSec + 4, centerX: 50, centerY: 68 });
  const restBox = (centerY: number) => buildMotionGraphic({ ...graphic, centerY }, { canvas, measure, fromMs: startSec * 1000, toMs: (startSec + 4) * 1000, zBase: 0 })!.box;
  const box = restBox(68);
  const safe = platformSafeBand(aspect);
  const centerY = motionGraphicInsertPlacement({ defaultCenterY: 68, box: { top: (box.y1 / canvas.height) * 100, bottom: (box.y2 / canvas.height) * 100 }, captions, safe: { top: safe.top * 100, bottom: safe.bottom * 100 } });
  return { captions, ranges, placed: restBox(centerY), centerY };
}

describe("measured caption reach (wave 2 re-review F1)", () => {
  const cases = [
    { name: "bulletin", canvas: PORTRAIT, aspect: "9:16", yPct: 68.75, dropWord: 3 },
    { name: "bulletin", canvas: SQUARE, aspect: "1:1", yPct: 68.75, dropWord: 3 },
    { name: "receipt", canvas: PORTRAIT, aspect: "9:16", yPct: 72.4 },
  ] as const;
  const glow = { name: "aura", canvas: PORTRAIT, aspect: "9:16", yPct: 67.19 } as const;

  test.each(cases.map((entry) => [`${entry.name} ${entry.aspect}`, entry] as const))("%s: the band holds every painted piece, and Selected Speaker lands clear of all of them", (_label, entry) => {
    const layer = sceneCue(entry.name, entry.canvas, entry.yPct, "dropWord" in entry ? entry.dropWord : undefined);
    const { captions, ranges, placed } = insertSpeaker(layer, entry.canvas, entry.aspect, 0);
    expect(captions).not.toBeNull();
    const painted = paintedBoxes(built.scene!, ranges);
    expect(painted.length).toBeGreaterThan(0);
    const top = Math.min(...painted.map((box) => box.y1));
    const bottom = Math.max(...painted.map((box) => box.y2));
    expect(captions!.top).toBeCloseTo((top / entry.canvas.height) * 100, 6);
    expect(captions!.bottom).toBeCloseTo((bottom / entry.canvas.height) * 100, 6);
    // The plate or paper reaches well above the old two-row estimate's 1.6 em rows.
    const estimateTop = entry.yPct - ((2 * 1.6 * layer.preset.fontSize) / 2 / entry.canvas.height) * 100;
    expect(captions!.top).toBeLessThan(estimateTop);
    expect(painted.filter((box) => overlaps(box, placed))).toEqual([]);
  });

  test("Aura's glow orbs run off the canvas on purpose (bleed) but still paint: the band holds them", () => {
    const layer = sceneCue(glow.name, glow.canvas, glow.yPct);
    const { captions, ranges, placed } = insertSpeaker(layer, glow.canvas, glow.aspect, 2.3);
    const orbs = paintedBoxes(built.scene!.filter((piece) => piece.bleed), ranges);
    expect(orbs.length).toBeGreaterThan(0);
    expect(captions!.top).toBeLessThanOrEqual((Math.min(...orbs.map((box) => box.y1)) / glow.canvas.height) * 100 + 1e-9);
    expect(captions!.bottom).toBeGreaterThanOrEqual((Math.max(...orbs.map((box) => box.y2)) / glow.canvas.height) * 100 - 1e-9);
    expect(paintedBoxes(built.scene!, ranges).filter((box) => overlaps(box, placed))).toEqual([]);
  });

  test("a graphic inserted in a cue's tail after its speech still avoids it; a Hide captions cut over the tail frees the space", () => {
    const layer = sceneCue("bulletin", PORTRAIT, 68.75, 3);
    expect(layer.activeRange.endSec).toBeLessThan(2.6);
    const tail = insertSpeaker(layer, PORTRAIT, "9:16", 2.6);
    expect(tail.captions).not.toBeNull();
    const painted = paintedBoxes(built.scene!, tail.ranges);
    expect(painted.length).toBeGreaterThan(0);
    expect(painted.filter((box) => overlaps(box, tail.placed))).toEqual([]);

    const hidden = insertSpeaker(layer, PORTRAIT, "9:16", 2.6, [{ startSec: 2.6, endSec: 6.6 }]);
    expect(hidden.captions).toBeNull();
  });

  test("a classic line is its face's line box with its outline; a Dynamic Style cue its laid-out block; outside the span nothing counts", () => {
    const boldPop = captionPresetSchema.parse({});
    const classic = { ...sceneCue("bulletin", SQUARE, 72), scene: undefined, preset: boldPop, anchor: { xPct: 50, yPct: 72 } } as CompositionCaptionVisualLayer;
    const band = captionReachBand({ layers: [classic], cuts: [], ranges: [{ startSec: 0, endSec: 4 }], canvas: SQUARE, fps: 30 }, geometry)!;
    const face = captionFontFace(boldPop.fontName);
    const line = classicLineReachBox(classic, face.ascent + face.descent, SQUARE).box;
    expect(band.top).toBeCloseTo((line.y1 / 1080) * 100);
    expect(band.bottom).toBeCloseTo((line.y2 / 1080) * 100);
    expect(captionReachBand({ layers: [classic], cuts: [], ranges: [{ startSec: 10, endSec: 14 }], canvas: SQUARE, fps: 30 }, geometry)).toBeNull();

    const block = { ...classic, block: { style: "stack", roles: [], texts: [], keys: [], rows: [], seed: 0 } } as unknown as CompositionCaptionVisualLayer;
    const blockBand = captionReachBand({ layers: [block], cuts: [], ranges: [{ startSec: 0, endSec: 4 }], canvas: SQUARE, fps: 30 }, { ...geometry, block: () => ({ x1: 100, y1: 540, x2: 980, y2: 810 }) })!;
    expect(blockBand).toEqual({ top: 50, bottom: 75 });
  });
});
