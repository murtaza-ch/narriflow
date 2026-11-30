import { describe, expect, mock, test } from "bun:test";
import type { CompositionCaptionVisualLayer } from "@narriflow/composition-plan";
import { CAPTION_FONT_FACES, captionPresetSchema } from "@narriflow/validators";
import type { BrandFontChoice } from "@/app/(app)/brand-kit/_components/brand-fonts";
import { platformSafeBand } from "@/lib/platform-safe-zones";

/**
 * `measureCaptionReach` measures captions in the faces the preview draws them in (wave 2 re-review F1c): a Dynamic Style
 * cue whose preset names an uploaded brand font is laid out in that loaded font, and a Scene Style is read in the upload
 * the preview's build used.
 *
 * The painters need a browser to measure, so their layouts are stood in for by the shared block geometry the review
 * measured with HarfBuzz from real font bytes: Headline at 160 px, anchor 72%, "we go big and stay up" with "big" as the
 * hero, on a 1080 x 1920 frame. In its built-in Montserrat fallback the block starts at 825.27 px; in the uploaded Anton
 * it starts at 745.72 px, so a graphic placed against the built-in block overlaps the Anton one.
 */

const BUILT_IN = { x: 64.8, y: 825.2650172117038, width: 950.4, height: 749.134982788296 };
const ANTON = { x: 148.1871875, y: 745.7249999999999, width: 794.1, height: 828.675 };

const blockFonts: (BrandFontChoice | null)[] = [];
mock.module("./caption-block-painter", () => ({
  loadCaptionBlockLayout: async (_cue: unknown, _canvas: unknown, font: BrandFontChoice | null) => {
    blockFonts.push(font);
    return { bounds: font ? ANTON : BUILT_IN };
  },
}));
const sceneUploads: unknown[] = [];
mock.module("./caption-scene-painter", () => ({
  canvasMeasure: () => () => ({ advance: 0, inkTop: 0, inkBottom: 0, ascent: 0, descent: 0 }),
  withSceneUploads: (input: { preset: { fontAsset?: { id: string } } }, loaded: readonly BrandFontChoice[]) => {
    const font = loaded.find((candidate) => candidate.id === input.preset.fontAsset?.id);
    return font ? { ...input, uploads: [font] } : input;
  },
  loadCaptionScene: async (input: { uploads?: unknown }) => {
    sceneUploads.push(input.uploads ?? null);
    return null;
  },
}));

const { measureCaptionReach } = await import("./motion-graphic-scene");
const { motionGraphicInsertPlacement } = await import("./motion-graphic-commands");

const canvas = { width: 1080, height: 1920 };
const fontAsset = { kind: "brand_font" as const, id: "review-upload", fingerprint: "a".repeat(64) };
const anton: BrandFontChoice = { id: fontAsset.id, fingerprint: fontAsset.fingerprint, face: CAPTION_FONT_FACES.find((face) => face.name === "Anton")! } as unknown as BrandFontChoice;
const texts = ["we", "go", "big", "and", "stay", "up"];

const headline = {
  id: "cue",
  kind: "caption",
  activeRange: { startSec: 0, endSec: 4 },
  anchor: { xPct: 50, yPct: 72 },
  destination: { x: 0, y: 0, ...canvas },
  rotationDeg: 0,
  opacity: 1,
  zIndex: 40,
  cueIndex: 0,
  words: texts.map((text, index) => ({ text, startSec: index * 0.35, endSec: index * 0.35 + 0.3 })),
  emojis: [],
  preset: { ...captionPresetSchema.parse({}), dynamic: "headline", fontName: "Montserrat", fontSize: 160, fontAsset, positionY: 72 },
  language: "en",
  block: { style: "headline", roles: ["body", "body", "hero", "body", "body", "body"], texts, keys: texts.map(() => null), rows: [[0, 1], [2], [3, 4, 5]], seed: 0 },
} as unknown as CompositionCaptionVisualLayer;

/** Selected Speaker's rest box (the review's real build): 214.735 px tall about its centre. */
const SPEAKER_HEIGHT = 214.735;
const place = (captions: { top: number; bottom: number } | null) => {
  const half = (SPEAKER_HEIGHT / 2 / canvas.height) * 100;
  const safe = platformSafeBand("9:16");
  const centerY = motionGraphicInsertPlacement({ defaultCenterY: 68, box: { top: 68 - half, bottom: 68 + half }, captions, safe: { top: safe.top * 100, bottom: safe.bottom * 100 } });
  return { top: centerY - half, bottom: centerY + half };
};

describe("caption reach in uploaded brand fonts", () => {
  test("a Dynamic Style cue in an uploaded font is laid out in it, and the graphic clears that block", async () => {
    const ranges = [{ startSec: 0, endSec: 4 }];
    const measured = await measureCaptionReach({ layers: [headline], cuts: [], ranges, canvas, fps: 30, uploads: [anton] });
    expect(blockFonts.at(-1)).toBe(anton);
    expect(measured!.top).toBeCloseTo((ANTON.y / canvas.height) * 100, 6);
    const antonTop = (ANTON.y / canvas.height) * 100;
    expect(place(measured).bottom).toBeLessThanOrEqual(antonTop);

    // The upload not loaded (or ignored, as before): the built-in block, against which the graphic lands on the Anton row.
    const fallback = await measureCaptionReach({ layers: [headline], cuts: [], ranges, canvas, fps: 30, uploads: [] });
    expect(blockFonts.at(-1)).toBeNull();
    expect(place(fallback).bottom).toBeGreaterThan(antonTop);
  });

  test("a Scene Style is read in the upload the preview's build uses; a classic line in its upload's line box", async () => {
    const scene = { ...headline, block: undefined, scene: { roles: texts.map(() => "body"), keys: texts.map(() => null), speaker: 0 }, preset: { ...headline.preset, dynamic: undefined, scene: "bulletin" } } as unknown as CompositionCaptionVisualLayer;
    await measureCaptionReach({ layers: [scene], cuts: [], ranges: [{ startSec: 0, endSec: 4 }], canvas, fps: 30, uploads: [anton] });
    expect(sceneUploads.at(-1)).toEqual([anton]);

    const classic = { ...headline, block: undefined, preset: { ...headline.preset, dynamic: undefined, fontSize: 84 } } as unknown as CompositionCaptionVisualLayer;
    const inAnton = await measureCaptionReach({ layers: [classic], cuts: [], ranges: [{ startSec: 0, endSec: 4 }], canvas, fps: 30, uploads: [anton] });
    const inMontserrat = await measureCaptionReach({ layers: [classic], cuts: [], ranges: [{ startSec: 0, endSec: 4 }], canvas, fps: 30, uploads: [] });
    const face = anton.face!;
    expect(inAnton!.bottom - inAnton!.top).toBeCloseTo(((face.ascent + face.descent) * 84 + 2 * classic.preset.outlineWidth) / canvas.height * 100, 4);
    expect(inAnton!.bottom - inAnton!.top).not.toBeCloseTo(inMontserrat!.bottom - inMontserrat!.top, 4);
  });
});
