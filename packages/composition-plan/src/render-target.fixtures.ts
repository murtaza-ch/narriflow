import { captionPresetSchema, type CaptionPreset, type ClipExportResolution, DEFAULT_BACKGROUND_LOOK, DEFAULT_LAYOUT_PREFERENCES, editorDocumentSchema, studioEditsSchema } from "@narriflow/validators";
import { type ClipCompositionPlanInput, compositionAssetRef, type CompositionTargetPlan } from "./clip-composition-plan";
import { layoutEvidenceFixture } from "./layout-evidence.fixtures";
import type { CompositionMotionState } from "./motion-plan";

// ─── Every number of a target ──────────────────────────────────────────────

/** Fields only the ASS writers and the Studio read, always from the unscaled plan. */
type ScriptField = "value" | "preset" | "words" | "emojis" | "block" | "scene";
/** Numbers whose name says they are not pixels. */
type UnitlessField = `${string}Sec` | `${string}Pct` | "opacity" | "rotationDeg" | "zIndex";
type NumberPath<T, Path extends string = ""> = T extends number
  ? Path
  : T extends CompositionMotionState
    ? Path extends "motionState" ? { [K in keyof T & string]: NumberFieldPath<T, K, Path> }[keyof T & string] : NumberPath<T, "motionState">
    : T extends readonly (infer Item)[]
      ? NumberPath<Item, `${Path}[]`>
      : T extends object
        ? { [K in keyof T & string]-?: NumberFieldPath<T, K, Path> }[keyof T & string]
        : never;
type NumberFieldPath<T, K extends keyof T & string, Path extends string> = K extends ScriptField | UnitlessField
  ? never
  : NumberPath<NonNullable<T[K]>, Path extends "" ? K : `${Path}.${K}`>;

type Rule = "double" | "keep";
const size = <P extends string, R extends Rule>(path: P, rule: R) =>
  ({ [`${path}.width`]: rule, [`${path}.height`]: rule }) as Record<`${P}.${"width" | "height"}`, R>;
const rect = <P extends string, R extends Rule>(path: P, rule: R) =>
  ({ ...size(path, rule), [`${path}.x`]: rule, [`${path}.y`]: rule }) as Record<`${P}.${"width" | "height" | "x" | "y"}`, R>;

/**
 * What a 4K render does to every number the FFmpeg graph reads from a target: `double` for canvas pixels, `keep` for
 * the rest. A new number does not compile until it is listed here, and `render-target.test.ts` then holds
 * `compositionRenderTarget` to it.
 */
export const RENDER_TARGET_NUMBERS: Readonly<Record<NumberPath<Omit<CompositionTargetPlan, "planCanvas">>, Rule>> = {
  ...size("canvas", "double"),
  "canvas.divisibleBy": "keep",
  ...rect("scenes[].layers[].destination", "double"),
  "scenes[].layers[].mask.radiusPx": "double",
  "scenes[].layers[].fill.sigmaPx": "double",
  "scenes[].layers[].textRender.fontSizePx": "double",
  "scenes[].layers[].textRender.lineHeightPx": "double",
  "scenes[].layers[].textRender.maxWidthPx": "double",
  ...rect("motionState.clip", "double"),
  ...rect("motionState.crop", "double"),
  "motionState.transform.translateX": "double",
  "motionState.transform.translateY": "double",
  "motionState.transform.scale": "keep",
  "scenes[].layers[].motion.version": "keep",
  // The source file's own pixels.
  ...rect("scenes[].layers[].sourceCrop", "keep"),
  ...rect("scenes[].layers[].sourceCropTrack[]", "keep"),
  "scenes[].layers[].tile.index": "keep",
  "scenes[].layers[].content.volume": "keep",
  "scenes[].layers[].waveformHeightRatio": "keep",
  ...rect("visualLayers[].destination", "double"),
  ...size("visualLayers[].geometry.size", "double"),
  ...rect("visualLayers[].geometry.box", "double"),
  // The overlay file's own pixels.
  ...size("visualLayers[].geometry.source", "keep"),
  ...rect("visualLayers[].geometry.crop", "keep"),
  "visualLayers[].widthPx": "double",
  "visualLayers[].margin.xPx": "double",
  "visualLayers[].margin.yPx": "double",
  "visualLayers[].cueIndex": "keep",
  "visualLayers[].lookIndex": "keep",
  "visualLayers[].windows[].pStart": "keep",
  "visualLayers[].windows[].pEnd": "keep",
  "visualLayers[].scale.numerator": "keep",
  "visualLayers[].scale.denominator": "keep",
  // Already in delivered pixels.
  ...size("visualLayers[].watermark.outputPx", "keep"),
  ...rect("visualLayers[].watermark.rectPx", "keep"),
};

/** Where `value` holds numbers, by the paths of `RENDER_TARGET_NUMBERS`. */
export function targetNumbers(value: unknown, path = ""): { path: string; value: number }[] {
  if (typeof value === "number") return [{ path, value }];
  if (Array.isArray(value)) return value.flatMap((item) => targetNumbers(item, `${path}[]`));
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, field]) => {
    if (/(Sec|Pct)$|^(opacity|rotationDeg|zIndex|planCanvas|value|preset|words|emojis|block|scene)$/.test(key)) return [];
    const next = path === "" ? key : `${path}.${key}`;
    return targetNumbers(field, /\.motion\.(restingState|(entrance|exit)\.(from|to))$/.test(next) ? "motionState" : next);
  });
}

// ─── A clip that draws every layer kind ────────────────────────────────────

const SOURCE = { identity: "source:every-layer", kind: "video" as const, width: 1920, height: 1080 };
const asset = (digit: number) => ({ kind: "visual_asset" as const, id: `a0000000-0000-4000-8000-00000000000${digit}`, fingerprint: String(digit).repeat(64) });
const STILL = asset(1);
const VIDEO = asset(2);
const GIF = asset(3);
const key = (reference: typeof STILL) => `${reference.id}:${reference.fingerprint}`;
const available = (reference: typeof STILL) => ({ state: "available" as const, ref: compositionAssetRef("visual_asset", key(reference)) });

/** Asset refs of the fixture, for binding real files. */
export const EVERY_LAYER_ASSETS = { still: available(STILL).ref, video: available(VIDEO).ref, gif: available(GIF).ref, logo: compositionAssetRef("logo", "every-layer") } as const;

const WORDS = "Sharper clips keep every caption crisp on the largest screens your viewers own right now today".split(" ")
  .map((word, index) => ({ word, startSec: index * 0.7, endSec: index * 0.7 + 0.65, confidence: 1 }));

/**
 * One 9:16 clip that draws every layer kind the plan has, so a check of the 4K target covers all of them. By base
 * second: 0-2 Fill following a subject, 2-4 Split in rounded tiles on a colour, 4-6 Four tiles, 6-8 Fit in a rounded
 * tile on a blur, 8-10 Fill under a B-roll still. A text scene is inserted at 4 and an image scene at 8.
 */
export function everyLayerPlanInput(resolution: ClipExportResolution, options: { captionPreset?: Partial<CaptionPreset>; watermark?: boolean } = {}): ClipCompositionPlanInput {
  const range = (index: number) => ({ aspectRatio: "9:16" as const, startSec: index * 2, endSec: index * 2 + 2 });
  const inserted = (id: number, anchorSec: number, content: unknown, motion: unknown) => ({
    schemaVersion: 1, id: `b0000000-0000-4000-8000-00000000000${id}`, anchorSec, durationSec: 1, content, motion, templateSnapshot: null,
  });
  const document = editorDocumentSchema.parse({
    version: 1,
    clipStartSec: 0,
    clipEndSec: 10,
    brollUrl: null,
    deletedRanges: [],
    captionPreset: captionPresetSchema.parse({ emojis: true, ...options.captionPreset }),
    transcriptSlice: [{ index: 0, speaker: 0, speakerLabel: "Speaker 1", startSec: 0, endSec: 10, text: WORDS.map((word) => word.word).join(" "), confidence: 1, words: WORDS }],
    sceneBlocks: [
      inserted(1, 4, { kind: "text", text: "A text scene", fontFamily: "Arial", fontAsset: null, color: "#FFFFFF", backgroundColor: "#7C3AED" }, { entrance: "scale-in", exit: "pan-left" }),
      inserted(2, 8, { kind: "image", asset: STILL, fit: "contain", backgroundColor: "#0F766E" }, { entrance: "pan-up", exit: "ken-burns-out" }),
    ],
    studioEdits: studioEditsSchema.parse({
      layout: {
        preferences: DEFAULT_LAYOUT_PREFERENCES,
        scenes: (["fill", "split", "four", "fit", "fill"] as const).map((layout, index) => ({ id: `layout-${index}`, layout, ...range(index) })),
      },
      background: {
        imageUrl: null,
        scenes: [
          { ...DEFAULT_BACKGROUND_LOOK, id: "colour", ...range(1), style: "color", color: "#F59E0B", cornerPct: 40, paddingPct: 6 },
          { ...DEFAULT_BACKGROUND_LOOK, id: "blur", ...range(3), blur: 60, cornerPct: 50, paddingPct: 4 },
        ],
      },
      visualBroll: [{ id: "c0000000-0000-4000-8000-000000000009", asset: STILL, startSec: 8.5, endSec: 9.5, fit: "cover" }],
      textLayers: [{
        id: "title", role: "title", text: "Text Layer with a glow", startSec: 0, endSec: 10, positionY: 12,
        style: { fontSize: 64, stroke: { color: "#1D4ED8", width: 6 }, shadow: { color: "#FF0000", opacity: 0.8, blur: 16, offsetX: 6, offsetY: 8 } },
      }],
      motionGraphics: [
        { id: "post", templateId: "tweet-card-photo", startSec: 0.5, endSec: 3.5, centerY: 45, scale: 0.8, images: { avatar: STILL, photo: STILL } },
        { id: "number", templateId: "big-number-classic", startSec: 5, endSec: 8, centerY: 40 },
      ],
      mediaOverlays: [
        { id: "c0000000-0000-4000-8000-000000000001", asset: STILL, startSec: 0, endSec: 7, centerXPct: 25, centerYPct: 75, scale: 0.4, rotationDeg: 30, crop: { x: 0.1, y: 0.2, width: 0.6, height: 0.5 } },
        { id: "c0000000-0000-4000-8000-000000000002", asset: VIDEO, startSec: 2, endSec: 8, sourceStartSec: 0.5, centerXPct: 78, centerYPct: 30, scale: 0.4 },
        { id: "c0000000-0000-4000-8000-000000000003", asset: GIF, startSec: 0.5, endSec: 9, sourceStartSec: 0.2, centerXPct: 80, centerYPct: 82, scale: 0.3 },
      ],
      transitions: { auto: { enabled: false, type: "push-in" }, seams: [{ sourceMs: 2000, type: "push-in", durationSec: 0.6 }, { sourceMs: 6000, type: "stretch", durationSec: 0.6 }] },
      animations: { autoZoom: { enabled: false, style: "slow-push" }, blocks: [{ id: "d0000000-0000-4000-8000-000000000001", type: "slow-push", startSec: 0, endSec: 2 }, { id: "d0000000-0000-4000-8000-000000000002", type: "fade-out", startSec: 9.5, endSec: 10 }] },
      captionEmojis: { "0": { id: "fire" }, "2100": { id: "rocket" }, "4900": { id: "brain" } },
    }),
  });
  return {
    document,
    captionLanguage: "en",
    source: SOURCE,
    evidence: {
      layout: layoutEvidenceFixture({
        sourceIdentity: SOURCE.identity,
        document,
        source: SOURCE,
        scenes: [
          { startSec: 0, endSec: 2, subjects: [{ cx: 0.3, track: [{ timeSec: 0.2, cx: 0.3, cy: 0.4 }, { timeSec: 1.8, cx: 0.6, cy: 0.4 }] }] },
          { startSec: 2, endSec: 4, subjects: [{ cx: 0.25 }, { cx: 0.75 }] },
          { startSec: 4, endSec: 6, subjects: [{ cx: 0.2 }, { cx: 0.4 }, { cx: 0.6 }, { cx: 0.8 }] },
          { startSec: 6, endSec: 8 },
          { startSec: 8, endSec: 10, subjects: [{ cx: 0.5 }] },
        ],
      }),
    },
    assets: {
      backgroundImage: { state: "missing" },
      broll: { state: "available", placements: [{ id: "broll", ref: EVERY_LAYER_ASSETS.still, kind: "image", startSec: 8.5, endSec: 9.5 }] },
      logo: { state: "available", ref: EVERY_LAYER_ASSETS.logo, settings: { enabled: true, position: "top-right", opacity: 80, scalePct: 18, center: null } },
      sceneVisuals: { "b0000000-0000-4000-8000-000000000002": available(STILL) },
      motionGraphicImages: { [key(STILL)]: available(STILL) },
      mediaOverlays: {
        [key(STILL)]: { ...available(STILL), kind: "image", width: 1600, height: 1200, durationSec: null },
        [key(VIDEO)]: { ...available(VIDEO), kind: "video", width: 1280, height: 720, durationSec: 20 },
        [key(GIF)]: { ...available(GIF), kind: "animated-image", width: 480, height: 270, durationSec: 1.2 },
      },
    },
    targets: [{ id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920, outputTreatment: { resolution, watermark: options.watermark ?? true } }],
  };
}
