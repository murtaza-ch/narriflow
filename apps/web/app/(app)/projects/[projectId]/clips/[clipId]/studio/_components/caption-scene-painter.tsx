"use client";

/**
 * The Studio's Scene Style painter (ADR 0021, spec 3.3).
 *
 * The shared program (`@narriflow/caption-scene`) builds the Caption Scene of a target's cues from
 * Canvas `measureText` once the scene's faces have loaded; this file only paints. It paints what the export burns
 * (motion graphics ticket 11): the paint layers of the plan (`paintLayers`: each shadow, then the fill and the stroke)
 * are mounted in libass's order (`paintOrder`: z × 10 + sub-layer, then piece order), a piece's consecutive layers
 * sharing one element stack (`paintStacks`), so at equal z every shadow lies under every fill and every shape stroke
 * over them; a layer's blur is in screen space, as
 * libass blurs the rendered bitmap (on the posed content at sigma / scale for a similarity pose, which is the same
 * picture, else on the unposed wrapper); layer alphas, the drawn test and a text outline that
 * leaves the glyph's own area out follow the plan too. On each tick of the time source the pose comes from
 * `evaluatePiece`, the evaluator the worker's tags are written to agree with, and goes straight to
 * the elements' transform, opacity, filter, colour and clip: no React state per frame, so playback,
 * pause and scrubbing show what the export shows at that time.
 *
 * All colour values are USER caption colours (they feed the burn-in) and intentionally stay literal,
 * never theme tokens.
 */

import { memo, useDeferredValue, useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { flushSync } from "react-dom";
import {
  type CaptionScene,
  type Measure,
  type Piece,
  type PiecePose,
  type SceneCue,
  type ShapePiece,
  type TextMeasure,
  type TextPiece,
  type UploadedFace,
  SCENE_PERSPECTIVE_PX,
  buildSceneProgram,
  evaluatePiece,
  finishCaptionScene,
  memoMeasure,
  pathToSvg,
  type PaintLayer,
  paintDrawn,
  paintLayerAlphas,
  paintLayerBlur,
  paintLayerStrokes,
  paintLayers,
  paintOrder,
  pieceIndexesBetween,
  roundedClipPath,
  sceneBoundsAt,
  sceneBuildKey,
  sceneInputFromPreset,
  sceneLookBuildKey,
  uploadedFaceKey,
} from "@narriflow/caption-scene";
import { libassDrawnText } from "@narriflow/caption-fonts/libass-script-runs";
import { type CaptionFontName, type CaptionPreset, languageDirection, captionTextDirection } from "@narriflow/validators";
import { type BrandFontChoice, useLoadedBrandFonts } from "@/app/(app)/brand-kit/_components/brand-fonts";
import { CaptionText, hexToRgba } from "./caption-style-engine";
import {
  type CaptionTimeSource,
  type WordFace,
  baselineCache,
  baselineOffsetPx,
  facesLoaded,
  loadFaces,
  measureWord,
  probeBaselineOffsets,
  uploadWordFace,
  wordFace,
} from "./caption-block-painter";
import { ProgramIdleGate, programIsSlow, recordProgramBuild } from "./program-idle-gate";
import { createSceneBuildCache } from "./scene-build-cache";
import { SceneImageLayer, sceneImageKey } from "./scene-image-layer";

// ─── Building the scene ──────────────────────────────────────────────────────

export interface CaptionSceneBuildInput {
  readonly preset: CaptionPreset;
  readonly cues: readonly SceneCue[];
  readonly canvas: { readonly width: number; readonly height: number };
  readonly anchor?: { readonly xPct: number; readonly yPct: number };
  readonly language: string | null;
  /** The target's inserted scenes, composition seconds: no piece paints inside one. */
  readonly insertedScenes?: readonly { readonly startSec: number; readonly endSec: number }[];
  /** The clip's render rate (`ClipInfo.renderFrameRate`), so the scene is planned on the export's frame grid. */
  readonly fps?: number;
  /**
   * The loaded brand font the preset's `fontAsset` names, when it has loaded in the page (`withSceneUploads`). The scene's text
   * face is drawn in it; until it loads the build uses the fallback face, and the upload's arrival changes the build key.
   */
  readonly uploads?: readonly BrandFontChoice[];
}

/** The face an uploaded brand font draws in, with `fallback` for what it lacks; null when it cannot be drawn. */
export type UploadWordFace = (upload: UploadedFace, fallback: CaptionFontName, language: string | null) => WordFace | null;

/** The face a text piece is drawn in: its upload when the scene resolves it, else its catalog face. */
export function pieceWordFace(piece: TextPiece, language: string | null, uploadFace: UploadWordFace | null | undefined): WordFace | null {
  return (piece.upload && uploadFace?.(piece.upload, piece.face, language)) || wordFace("text", piece.face, null, language);
}

/** One key per drawn face: a catalog name keeps its own key. */
const pieceFaceKey = (piece: TextPiece) => (piece.upload ? `${piece.face}\0${uploadedFaceKey(piece.upload)}` : piece.face);

/** A scene with the measurement that built it (the selection box and the painter read the same). */
export interface MeasuredScene {
  readonly scene: CaptionScene;
  readonly measure: Measure;
  readonly language: string | null;
  /** Resolves the uploaded fonts of Text Layer and Scene Style pieces (absent: every piece draws its catalog face). */
  readonly uploadFace?: UploadWordFace;
  /** What the scene's program was built from (absent for a fixture): its cues, preset, canvas and anchor. */
  readonly input?: CaptionSceneBuildInput;
  /** `captionSceneInputKey` of the program build, computed once per build (absent for a fixture). */
  readonly programKey?: string;
  /** `captionSceneKey` of what is drawn: the program's key and the look's (absent for a fixture). */
  readonly key?: string;
}

type SceneResult =
  | { readonly status: "ready"; readonly built: MeasuredScene }
  | { readonly status: "pending"; readonly load: () => Promise<unknown> };

/**
 * Canvas `measureText` of scene text at 100 px, as `measureWord` does for Caption Blocks. A word whose faces have
 * loaded is cached (the browser-wide cache of `measureWord`); while faces are still loading (`wanted` collects them) the
 * answer comes from a fallback face and must not be remembered. The text is measured as the painter draws it
 * (`libassDrawnText`: an emoji-only piece's ZWJ sequences and keycaps as the separate pictures libass burns).
 */
export function canvasMeasure(language: string | null, wanted: Map<string, () => Promise<unknown>> | null, uploadFace: UploadWordFace | null = null): Measure {
  return (text, fontName, sizePx, letterSpacingEm, upload): TextMeasure => {
    const face = (upload && uploadFace?.(upload, fontName, language)) || wordFace("text", fontName, null, language);
    if (!face) return { advance: text.length * sizePx * 0.55, inkTop: -sizePx * 0.72, inkBottom: sizePx * 0.2, ascent: sizePx, descent: sizePx * 0.3 };
    const loaded = !wanted || facesLoaded(text, face, language);
    if (wanted && !loaded) wanted.set(`${upload ? face.requestedFamily : fontName}\0${text}`, () => loadFaces(text, face, language));
    const direction = captionTextDirection(text, language ? languageDirection(language) : undefined);
    const m = measureWord(libassDrawnText(text), face, letterSpacingEm, direction, language, loaded);
    return { advance: m.advanceEm * sizePx, inkTop: -m.inkTopEm * sizePx, inkBottom: m.inkBottomEm * sizePx, ascent: face.ascent * sizePx, descent: face.descent * sizePx };
  };
}

/** The Scene input of a build input (`sceneInputFromPreset`), with a measure; a loaded upload names its face (the collision rule). */
function sceneInputOf(input: CaptionSceneBuildInput, measure: Measure) {
  const uploads = input.uploads;
  const uploadName = uploads?.length ? (upload: UploadedFace) => uploads.find((font) => font.id === upload.id && font.fingerprint === upload.fingerprint)?.face?.assName ?? null : undefined;
  return sceneInputFromPreset(input.preset, {
    cues: input.cues,
    canvas: input.canvas,
    measure,
    ...(input.anchor ? { anchor: input.anchor } : {}),
    ...(input.insertedScenes ? { insertedScenes: input.insertedScenes } : {}),
    ...(input.fps ? { fps: input.fps } : {}),
    ...(uploadName ? { uploadName } : {}),
  });
}

/** The painter's view of the loaded uploads a scene draws. */
function sceneUploadFace(uploads: readonly BrandFontChoice[] | undefined): UploadWordFace | undefined {
  if (!uploads || uploads.length === 0) return undefined;
  return (upload, fallback, language) => {
    const font = uploads.find((candidate) => candidate.id === upload.id && candidate.fingerprint === upload.fingerprint && candidate.face);
    return font ? uploadWordFace(font, fallback, language) : null;
  };
}

/** `input` with the loaded upload its preset's `fontAsset` names, if that has loaded; the same object otherwise. */
export function withSceneUploads(input: CaptionSceneBuildInput, loaded: readonly BrandFontChoice[]): CaptionSceneBuildInput {
  const asset = input.preset.scene ? input.preset.fontAsset : null;
  const font = asset ? loaded.find((candidate) => candidate.id === asset.id && candidate.fingerprint === asset.fingerprint && candidate.face) : undefined;
  return font ? { ...input, uploads: [font] } : input;
}

/** The program stage of the scene (`buildSceneProgram`): what is cached per program key. The look and the cut come after. */
function buildScene(input: CaptionSceneBuildInput, force: boolean): SceneResult | null {
  const { preset } = input;
  if (!preset.scene || input.canvas.width <= 0 || input.canvas.height <= 0) return null;
  const wanted = force ? null : new Map<string, () => Promise<unknown>>();
  const uploadFace = sceneUploadFace(input.uploads);
  // Once the faces have loaded, one memo serves the build and then the selection box and the painter (every tick asks the
  // bounds of the live pieces, and each ask is a measurement).
  const measure = wanted ? canvasMeasure(input.language, wanted, uploadFace) : memoMeasure(canvasMeasure(input.language, null, uploadFace));
  const started = performance.now();
  const scene = buildSceneProgram(preset.scene, sceneInputOf(input, measure));
  recordProgramBuild(preset.scene, performance.now() - started);
  if (wanted && wanted.size > 0) return { status: "pending", load: () => Promise.all([...wanted.values()].map((load) => load())) };
  return {
    status: "ready",
    built: {
      scene,
      measure: wanted ? memoMeasure(canvasMeasure(input.language, null, uploadFace)) : measure,
      language: input.language,
      input,
      ...(uploadFace ? { uploadFace } : {}),
      programKey: captionSceneInputKey(input) ?? "",
    },
  };
}

/**
 * `buildScene`, once per canonical input and mode, shared by the preview's hook and `peekCaptionScene`
 * (`createSceneBuildCache`). React discards a deferred render that an urgent update interrupts, and the memo of a
 * discarded render with it, so a build cached only in `useMemo` ran again from scratch on every interruption (a playing
 * sample, a save badge): a heavy template rebuilt for seconds. Inputs resolve to one object per content key, so this
 * cache holds exactly one build per scene, whoever asks for it.
 */
const sceneBuilds = createSceneBuildCache<CaptionSceneBuildInput, MeasuredScene>({
  build: buildScene,
  keyOf: (input) => captionSceneInputKey(input),
});

/**
 * The scene the preview paints for `input` right now (pass it through `withSceneUploads` like the preview does), with its
 * look: for readers outside the paint, such as a new motion graphic's placement. The preview's ready build, else null
 * (also for a preset that is not a Scene Style). Synchronous: it never builds a scene (a long clip's build blocks the page
 * for seconds) and never waits for one.
 */
export function peekCaptionScene(input: CaptionSceneBuildInput): MeasuredScene | null {
  const program = sceneBuilds.peek(input);
  return program ? lookedScene(program, input) : null;
}

const unusedMeasure: Measure = () => {
  throw new Error("the build key never measures");
};

/**
 * What a scene's program is built from, as a string (`sceneBuildKey`): the cues, the canvas, the anchor, the colours and size the
 * template reads, the Scene Look's program inputs (faces, case, extra colours, hidden elements), the language, the frame rate, and
 * the upload that has loaded for its text face. Null for a preset that is not a Scene Style. Two inputs with the same key build the
 * same program.
 */
export function captionSceneInputKey(input: CaptionSceneBuildInput): string | null {
  const { preset } = input;
  if (!preset.scene) return null;
  const key = sceneBuildKey(preset.scene, sceneInputOf(input, unusedMeasure), input.language);
  const uploads = (input.uploads ?? []).map((font) => `${font.id}:${font.fingerprint}`);
  return uploads.length > 0 ? `${key}\u0001${uploads.join(",")}` : key;
}

/** The look stage's key of an input (`sceneLookBuildKey`): outline, shadow and hidden elements as the template accepts them. */
export function captionSceneLookKey(input: CaptionSceneBuildInput): string {
  return input.preset.scene ? sceneLookBuildKey(input.preset.scene, sceneInputOf(input, unusedMeasure)) : "";
}

/** What a drawn scene is: its program key and its look key. */
export function captionSceneKey(input: CaptionSceneBuildInput): string | null {
  const program = captionSceneInputKey(input);
  return program === null ? null : `${program}\u0002${captionSceneLookKey(input)}`;
}

/** The look stage over each program build: one entry per program (its latest look), so a slider drag never grows a cache. */
const looks = new WeakMap<MeasuredScene, { readonly key: string; readonly value: MeasuredScene }>();

/**
 * `program` finished with the look of `current` (`finishCaptionScene`): the same object while the look key holds, and untouched
 * pieces keep their objects. The look is `current`'s only while it is the program's Scene Style; after a switch whose program has
 * not built yet, the program keeps its own (one template's look is not another's: a look Hollow locks must not reach Signal, nor
 * the reverse). Hidden elements and inserted scenes are the program's own inputs, keyed as the program's template accepts them.
 */
export function lookedScene(program: MeasuredScene, current: CaptionSceneBuildInput): MeasuredScene {
  const built = program.input;
  const name = built?.preset.scene;
  if (!built || !name) return program;
  const own = sceneInputOf(built, unusedMeasure);
  const look = current.preset.scene === name && current !== built ? sceneInputOf(current, unusedMeasure).look : own.look;
  const input = { ...(look ? { look } : {}), ...(own.hidden ? { hidden: own.hidden } : {}), ...(own.insertedScenes ? { insertedScenes: own.insertedScenes } : {}) };
  const lookKey = sceneLookBuildKey(name, input);
  const cached = looks.get(program);
  if (cached?.key === lookKey) return cached.value;
  const value: MeasuredScene = { ...program, scene: finishCaptionScene(name, program.scene, input), key: `${program.programKey ?? captionSceneInputKey(built)}\u0002${lookKey}` };
  looks.set(program, { key: lookKey, value });
  return value;
}

/**
 * Hands back the same input object while `key` stays the same. The editor derives new layer objects on every document
 * change (a volume, a logo drag); the scene is rebuilt only when what it is built from changes.
 */
export function stableByKey<T>(previous: { readonly key: string; readonly value: T } | null, key: string | null, value: T | null): { readonly key: string; readonly value: T } | null {
  if (key === null || value === null) return null;
  return previous?.key === key ? previous : { key, value };
}

const subscribeNothing = () => () => undefined;

/**
 * Builds the scene of `input`'s cues on its canvas, once its faces have loaded. Null until then (and
 * during server rendering and hydration). It changes only when what the scene is built from changes (its
 * content key: cues, canvas, anchor, colours, size, language) or a face loads, never per frame and never because the
 * editor handed over equal inputs in new objects.
 *
 * A build is synchronous and a heavy template on a long clip takes a noticeable moment, so it runs in a deferred
 * render: the edit that asked for it (a template picked, a colour changed) paints first, and the previous scene stays
 * on screen until the new one is ready. A first build starts from null for the same reason. A template whose last program build
 * was slow builds a program edit only once the input has stood still for a moment (`ProgramIdleGate`), so a colour drag or size
 * steps queue one build, not one per step; the scene it has stays up meanwhile.
 */
export function useCaptionScene(rawInput: CaptionSceneBuildInput | null): MeasuredScene | null {
  const client = useSyncExternalStore(subscribeNothing, () => true, () => false);
  const loadedUploads = useLoadedBrandFonts();
  const withUploads = rawInput ? withSceneUploads(rawInput, loadedUploads) : null;
  const stable = useRef<{ readonly key: string; readonly value: CaptionSceneBuildInput } | null>(null);
  // The canonical input of its key: a reader with an equal input finds this build (`peekCaptionScene`).
  const key = withUploads ? captionSceneInputKey(withUploads) : null;
  stable.current = stableByKey(stable.current, key, withUploads && stable.current?.key !== key ? sceneBuilds.canonical(withUploads) : withUploads);
  const latest = stable.current?.value ?? null;
  const [, settle] = useReducer((count: number) => count + 1, 0);
  const gate = useRef<ProgramIdleGate<CaptionSceneBuildInput> | null>(null);
  gate.current ??= new ProgramIdleGate((candidate) => (candidate.preset.scene ? programIsSlow(candidate.preset.scene) : false), settle);
  const target = gate.current.target(latest);
  useEffect(() => gate.current?.offer(latest, target), [latest, target]);
  useEffect(() => () => gate.current?.cancel(), []);
  const input = useDeferredValue(target, null);
  const [settledFor, setSettledFor] = useState<CaptionSceneBuildInput | null>(null);
  const result = useMemo(() => (client && input ? sceneBuilds.once(input, settledFor === input) : null), [client, input, settledFor]);
  useEffect(() => {
    if (result?.status !== "pending" || !input) return;
    let live = true;
    void result.load().catch(() => undefined).then(() => {
      if (live) setSettledFor(input);
    });
    return () => {
      live = false;
    };
  }, [result, input]);
  // While a new input's faces load, the last scene stays up (a template swap shows the old look, not a blank frame).
  const last = useRef<MeasuredScene | null>(null);
  if (result?.status === "ready") last.current = result.built;
  else if (!input) last.current = null;
  const program = result?.status === "ready" ? result.built : last.current;
  // The look stage is not deferred: it is cheap and cached per program build, so an outline or shadow edit paints at once.
  return program && withUploads ? lookedScene(program, withUploads) : program;
}

/** A ready-made scene (a fixture) with its faces loaded: null until they have. For harnesses, not for plan cues. */
export function useFixtureScene(scene: CaptionScene): MeasuredScene | null {
  const client = useSyncExternalStore(subscribeNothing, () => true, () => false);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (!client) return;
    let live = true;
    const loads = scene.pieces.flatMap((piece) => {
      if (piece.kind !== "text") return [];
      const face = wordFace("text", piece.face, null, null);
      return face ? [loadFaces(piece.text, face, null)] : [];
    });
    void Promise.all(loads).catch(() => undefined).then(() => {
      if (live) setLoaded(true);
    });
    return () => {
      live = false;
    };
  }, [client, scene]);
  return useMemo(() => (loaded ? { scene, measure: canvasMeasure(null, null), language: null } : null), [loaded, scene]);
}

// ─── Painting ────────────────────────────────────────────────────────────────

/** One paint layer of a piece (the plan's), with the opacity its element has at piece opacity 1. */
export interface LayerSpec {
  readonly layer: PaintLayer;
  readonly kind: "shadow" | "main" | "stroke";
  readonly shadowIndex?: number;
  readonly alpha: number;
}

export function layersOf(piece: Piece): LayerSpec[] {
  return paintLayers(piece).map((layer) => {
    const kind = layer.kind === "fill" ? "main" : layer.kind;
    // A shape layer is one colour at its plan alpha; a text layer's glyph and outline colours carry their own alphas,
    // so its element fades only by the shadow's alpha.
    const alphas = paintLayerAlphas(piece, layer);
    const alpha = piece.kind === "shape" ? (alphas.fill ?? alphas.outline ?? 1) : layer.kind === "shadow" ? piece.shadows![layer.shadowIndex!]!.alpha : 1;
    return { layer, kind, ...(layer.shadowIndex !== undefined ? { shadowIndex: layer.shadowIndex } : {}), alpha };
  });
}

const px = (value: number) => `${Math.round(value * 1000) / 1000}px`;

/** The CSS transform of a pose about the pivot (the element's origin): the sample player's `pose()` order. */
export function sceneTransform(pose: Pick<PiecePose, "x" | "y" | "sx" | "sy" | "rz" | "rx" | "ry" | "skx">, scale: number): string {
  let transform = `translate(${px(pose.x * scale)}, ${px(pose.y * scale)})`;
  if (pose.rx !== 0 || pose.ry !== 0) transform += ` perspective(${px(SCENE_PERSPECTIVE_PX * scale)})`;
  if (pose.rx !== 0) transform += ` rotateX(${pose.rx}deg)`;
  if (pose.ry !== 0) transform += ` rotateY(${pose.ry}deg)`;
  if (pose.rz !== 0) transform += ` rotate(${pose.rz}deg)`;
  if (pose.skx !== 0) transform += ` skewX(${pose.skx}deg)`;
  if (pose.sx !== 1 || pose.sy !== 1) transform += ` scale(${pose.sx}, ${pose.sy})`;
  return transform;
}

/** `clip-path` of a clip rectangle in canvas px on a wrapper that covers the canvas at `scale`. */
export function sceneClipPath(clip: NonNullable<PiecePose["clip"]>, canvas: { width: number; height: number }, scale: number): string {
  const x1 = Math.min(clip.x1, clip.x2) * scale;
  const x2 = Math.max(clip.x1, clip.x2) * scale;
  const y1 = Math.min(clip.y1, clip.y2) * scale;
  const y2 = Math.max(clip.y1, clip.y2) * scale;
  if (!clip.inverse) return `inset(${px(y1)} ${px(canvas.width * scale - x2)} ${px(canvas.height * scale - y2)} ${px(x1)})`;
  const w = canvas.width * scale;
  const h = canvas.height * scale;
  return `polygon(evenodd, 0 0, ${px(w)} 0, ${px(w)} ${px(h)}, 0 ${px(h)}, 0 0, ${px(x1)} ${px(y1)}, ${px(x2)} ${px(y1)}, ${px(x2)} ${px(y2)}, ${px(x1)} ${px(y2)}, ${px(x1)} ${px(y1)})`;
}

interface TextLayerProps {
  readonly piece: TextPiece;
  readonly layer: LayerSpec;
  readonly face: WordFace;
  readonly advance: number;
  readonly scale: number;
  readonly language: string | null;
  readonly direction: "ltr" | "rtl";
  readonly layerIndex: number;
}

/** One paint layer of a text piece, positioned from the pivot (the container's origin). */
function TextLayer({ piece, layer, face, advance, scale, language, direction, layerIndex }: TextLayerProps) {
  const origin = piece.origin ?? { dx: 0, dy: 0 };
  const fontPx = piece.sizePx * scale;
  const shadow = layer.kind === "shadow" ? piece.shadows![layer.shadowIndex!]! : null;
  const stroke = piece.stroke;
  // The anchor point relative to the pivot, then the span's top-left from the baseline.
  const baselineX = -origin.dx * scale - (piece.anchor === "baseline-center" ? (advance * scale) / 2 : 0) + (shadow ? shadow.dx * scale : 0);
  const baselineY = -origin.dy * scale + (shadow ? shadow.dy * scale : 0);
  const top = baselineY - (baselineOffsetPx(face, fontPx) ?? face.ascent * fontPx);
  const colour = shadow ? shadow.colour : piece.fill;
  const fillAlpha = piece.fillAlpha ?? 1;
  const strokeColour = shadow ? shadow.colour : stroke?.colour;
  const style: CSSProperties = {
    position: "absolute",
    left: px(baselineX),
    top: px(top),
    whiteSpace: "pre",
    lineHeight: face.ascent + face.descent,
    fontSize: px(fontPx),
    letterSpacing: `${piece.letterSpacingEm}em`,
    ...face.css,
    // The app's body sets `cv11` (single-storey a); libass draws the face's default glyphs.
    fontFeatureSettings: "normal",
    color: fillAlpha <= 0 ? "transparent" : fillAlpha < 1 ? hexToRgba(colour, fillAlpha) : colour,
    paintOrder: "stroke fill",
    pointerEvents: "none",
    ...(stroke && strokeColour ? { WebkitTextStroke: `${px(stroke.widthPx * 2 * scale)} ${hexToRgba(strokeColour, shadow ? 1 : (stroke.alpha ?? 1))}` } : {}),
  };
  return (
    <span aria-hidden data-scene-layer={layerIndex} dir={direction} lang={language ?? undefined} style={style}>
      <CaptionText text={libassDrawnText(piece.text)} />
    </span>
  );
}

/**
 * Outlined text whose fill is not opaque (`fillAlpha` below 1, hollow at 0): libass leaves the glyph's own area out of
 * `\bord`, so the outline is the band outside the glyph only and a translucent fill shows what is behind it. A
 * centred stroke of twice the width with the glyphs masked out of it (which also removes the stroke's overlaps inside
 * a glyph), then the fill, drawn as SVG text so the baseline is exact.
 */
function HollowTextLayer({ piece, layer, face, advance, scale, language, direction, layerIndex }: TextLayerProps) {
  const id = useId();
  const origin = piece.origin ?? { dx: 0, dy: 0 };
  const fontPx = piece.sizePx * scale;
  const stroke = piece.stroke!;
  const shadow = layer.kind === "shadow" ? piece.shadows![layer.shadowIndex!]! : null;
  const baselineX = -origin.dx * scale - (piece.anchor === "baseline-center" ? (advance * scale) / 2 : 0) + (shadow ? shadow.dx * scale : 0);
  const baselineY = -origin.dy * scale + (shadow ? shadow.dy * scale : 0);
  const colour = shadow ? shadow.colour : stroke.colour;
  const strokeOpacity = shadow ? 1 : (stroke.alpha ?? 1);
  const fillAlpha = piece.fillAlpha ?? 1;
  const fillColour = shadow ? shadow.colour : piece.fill;
  const font: CSSProperties = {
    ...face.css,
    fontSize: px(fontPx),
    letterSpacing: `${piece.letterSpacingEm}em`,
    whiteSpace: "pre",
    fontFeatureSettings: "normal",
    direction,
  };
  // SVG text starts at its anchor and a right-to-left run starts at its right edge: put that edge at the end of the advance.
  const textX = direction === "rtl" ? advance * scale : 0;
  const drawn = libassDrawnText(piece.text);
  const reach = stroke.widthPx * 2 * scale + fontPx;
  const box = { x: -reach, y: -fontPx * 1.6 - reach, width: advance * scale + 2 * reach, height: fontPx * 2.6 + 2 * reach };
  return (
    <svg
      aria-hidden="true"
      data-scene-layer={layerIndex}
      width={1}
      height={1}
      // Chrome paints nothing for an SVG mask under an ancestor's `clip-path` (the wrapper's clip) unless the
      // masked layer is composited on its own: Hollow's clipped echoes vanished without this.
      style={{ position: "absolute", left: px(baselineX), top: px(baselineY), overflow: "visible", pointerEvents: "none", ...(piece.clip ? { willChange: "transform" } : {}) }}
    >
      <defs>
        <mask id={id} maskUnits="userSpaceOnUse" {...box}>
          <rect {...box} fill="white" />
          <text x={textX} y={0} fill="black" style={font} lang={language ?? undefined}>{drawn}</text>
        </mask>
      </defs>
      <text x={textX} y={0} fill="none" stroke={colour} strokeOpacity={strokeOpacity} strokeWidth={stroke.widthPx * 2 * scale} strokeLinejoin="round" mask={`url(#${id})`} style={font} lang={language ?? undefined}>
        {drawn}
      </text>
      {fillAlpha > 0 ? (
        <text data-scene-fill x={textX} y={0} fill={fillColour} fillOpacity={fillAlpha} style={font} lang={language ?? undefined}>
          {drawn}
        </text>
      ) : null}
    </svg>
  );
}

function ShapeLayer({ piece, layer, scale, layerIndex }: { piece: ShapePiece; layer: LayerSpec; scale: number; layerIndex: number }) {
  const origin = piece.origin ?? { dx: 0, dy: 0 };
  const shadow = layer.kind === "shadow" ? piece.shadows![layer.shadowIndex!]! : null;
  // A shape's fill and its stroke are separate layers; a shadow follows the fill, or the stroke of a shape that has no fill.
  const stroking = paintLayerStrokes(piece, layer.layer);
  const colour = shadow ? shadow.colour : stroking ? piece.stroke!.colour : (piece.fill?.colour ?? "#FFFFFF");
  return (
    <svg
      aria-hidden="true"
      data-scene-layer={layerIndex}
      width={1}
      height={1}
      style={{ position: "absolute", left: px((-origin.dx + (shadow?.dx ?? 0)) * scale), top: px((-origin.dy + (shadow?.dy ?? 0)) * scale), overflow: "visible", pointerEvents: "none" }}
    >
      <g transform={`scale(${scale})`}>
        <path
          d={pathToSvg(piece.path)}
          fill={stroking ? "none" : colour}
          {...(stroking ? { stroke: colour, strokeWidth: piece.stroke!.widthPx, strokeLinecap: "round" as const, strokeLinejoin: "round" as const } : {})}
        />
      </g>
    </svg>
  );
}

/** One layer element in a stack: its opacity and (for a similarity pose) its blur are its own. */
interface LayerEntry {
  readonly element: HTMLElement;
  readonly spec: LayerSpec;
  readonly last: { opacity: string; innerBlur: string; colour: string };
}

/** One stack: the wrapper (canvas space: clip, and a screen-space blur when its one layer needs it) and the posed container. */
interface StackHandle {
  readonly wrapper: HTMLElement;
  readonly container: HTMLElement;
  readonly layers: LayerEntry[];
  readonly last: { visibility: string; clip: string; transform: string; outerBlur: string };
}

interface PieceHandle {
  readonly piece: Piece;
  readonly stacks: StackHandle[];
  written: string;
}

/**
 * The scale a posed blur divides by, in 2% logarithmic steps: the on-screen sigma stays within 1% of libass's (0.1 px
 * at sigma 10, the writer's own blur tolerance), and a piece whose scale animates rewrites its filter, and so
 * re-rasterises its blur, only when the scale crosses a step instead of on every frame.
 */
export function blurScale(sx: number): number {
  return Math.exp(Math.round(Math.log(Math.abs(sx)) / 0.02) * 0.02);
}

/** Sets a style only when it changes (playback writes every frame; an unchanged value is not written again). */
function setStyle<K extends string>(element: HTMLElement | SVGElement, last: Record<K, string>, key: K, property: "visibility" | "clipPath" | "transform" | "opacity" | "filter", value: string): void {
  if (last[key] === value) return;
  last[key] = value;
  element.style[property] = value;
}

/**
 * Whether a piece can be blurred under a pose that is not a similarity (a shear, a 3D turn, unequal scales): such a
 * blur must be applied outside the pose, per layer, so each of its layers gets its own stack.
 */
export function blursOutsideSimilarity(piece: Piece): boolean {
  let known = outsideSimilarity.get(piece);
  if (known === undefined) {
    known = computeBlursOutsideSimilarity(piece);
    outsideSimilarity.set(piece, known);
  }
  return known;
}

// Asked for every mounted layer at every window step: a piece's tracks can hold hundreds of sampled keyframes.
const outsideSimilarity = new WeakMap<Piece, boolean>();

type Keyframes = readonly (readonly [number, number, unknown?])[] | undefined;
const anyNonZero = (frames: Keyframes) => {
  if (!frames) return false;
  for (let at = 0; at < frames.length; at++) if (frames[at]![1] !== 0) return true;
  return false;
};
const sameFrames = (a: Keyframes, b: Keyframes) => {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let at = 0; at < a.length; at++) {
    const x = a[at]!;
    const y = b[at]!;
    if (x[0] !== y[0] || x[1] !== y[1] || x[2] !== y[2]) return false;
  }
  return true;
};

function computeBlursOutsideSimilarity(piece: Piece): boolean {
  const { track } = piece;
  const blurred = anyNonZero(track.blur) || (piece.shadows ?? []).some((shadow) => shadow.blur > 0);
  if (!blurred) return false;
  return anyNonZero(track.skx) || anyNonZero(track.rx) || anyNonZero(track.ry) || !sameFrames(track.sx, track.sy);
}

/**
 * Whether a piece's stacks need the canvas-sized wrapper: for a clip, or for a blur that must be applied outside a
 * non-similarity pose. Otherwise a stack is just its posed container (`StackView`).
 */
export function stackNeedsWrapper(piece: Piece): boolean {
  return piece.clip !== undefined || blursOutsideSimilarity(piece);
}

/**
 * The element stacks of layers in paint order: consecutive layers of one piece share a stack (one pose, one clip, as
 * the piece's layers did before ticket 11), so a stack is split only where another piece's layer comes between
 * (equal-z shadows and strokes) or where the piece needs a screen-space blur per layer.
 */
export function paintStacks(pieces: readonly Piece[], order: readonly { readonly pieceIndex: number; readonly layerIndex: number }[]): { pieceIndex: number; layerIndexes: number[] }[] {
  const stacks: { pieceIndex: number; layerIndexes: number[] }[] = [];
  for (const { pieceIndex, layerIndex } of order) {
    const last = stacks[stacks.length - 1];
    if (last && last.pieceIndex === pieceIndex && !blursOutsideSimilarity(pieces[pieceIndex]!)) last.layerIndexes.push(layerIndex);
    else stacks.push({ pieceIndex, layerIndexes: [layerIndex] });
  }
  return stacks;
}

export interface CaptionSceneLayersProps {
  readonly built: MeasuredScene;
  readonly canvas: { readonly width: number; readonly height: number };
  /** Display px per canvas px. */
  readonly scale: number;
  readonly timeSource: CaptionTimeSource;
  /** Picture URLs of the scene's image pieces, by `imageSourceKey` (Motion Graphic uploads). */
  readonly imageUrls?: ReadonlyMap<string, string>;
}

// A 3-minute clip is thousands of pieces (Wordform: 5 300), almost all of them nowhere near the playhead. Only the pieces
// that touch a window around it have elements; the window moves in steps and is rebuilt at once when time leaves it (a seek,
// a scrub, a loop), so the frame at the playhead is always drawn in full.
const MOUNT_STEP_MS = 2000;
const MOUNT_BEHIND_MS = 2000;
// A prefetch only (every piece live in the current step is mounted anyway); mounted hidden elements still cost style work.
const MOUNT_AHEAD_MS = 2000;

/** Start (ms) of the mounting window that `ms` falls in. */
export function mountWindowStart(ms: number): number {
  return Math.floor(ms / MOUNT_STEP_MS) * MOUNT_STEP_MS;
}

/**
 * Positions in `pieces` of the pieces mounted while the playhead is in the window that starts at `start`: every piece whose
 * visible window touches `[start - 2 s, start + 4 s)`, so every piece live at any time in `[start, start + 2 s)` is among them.
 */
export function mountedPieceIndexes(pieces: readonly Piece[], start: number): number[] {
  return pieceIndexesBetween(pieces, start - MOUNT_BEHIND_MS, start + MOUNT_STEP_MS + MOUNT_AHEAD_MS);
}

interface StackViewProps {
  readonly piece: Piece;
  readonly index: number;
  /** The stack's layer indexes, comma-joined: a string, so `memo` sees an unchanged stack as unchanged across window steps. */
  readonly layers: string;
  readonly face: WordFace | undefined;
  readonly measure: Measure;
  readonly scale: number;
  readonly language: string | null;
  /** Counts the baseline probes: a piece draws from the probed baseline, so a new probe must re-render it despite the memo. */
  readonly probes: number;
  /** An image piece's picture URL. */
  readonly imageUrl?: string | undefined;
}

/**
 * One stack of a piece's consecutive paint layers, memoised (a window step re-renders only the stacks that entered
 * it). For a piece with a clip or a possible screen-space blur, a wrapper covers the canvas, is never transformed and
 * carries the clip, and for a stack whose one layer is blurred under a non-similarity pose, the blur (CSS applies an element's filter before its clip-path, so the blur is
 * in screen space and comes before the clip, as libass does); any other stack is just the posed container. The
 * container carries the pose; each layer
 * element carries its own opacity and, under a similarity pose, its blur at sigma / scale (the same picture).
 */
const StackView = memo(function StackView({ piece, index, layers, face, measure, scale, language, imageUrl }: StackViewProps) {
  const specs = layersOf(piece);
  const layerIndexes = layers.split(",").map(Number);
  const text = piece.kind === "text" ? piece : null;
  if (text && !face) return null;
  let content: ReactNode;
  if (text) {
    const advance = (text.upload ? measure(text.text, text.face, text.sizePx, text.letterSpacingEm, text.upload) : measure(text.text, text.face, text.sizePx, text.letterSpacingEm)).advance;
    const direction = captionTextDirection(text.text, language ? languageDirection(language) : undefined);
    const Layer = (text.fillAlpha ?? 1) < 1 && text.stroke ? HollowTextLayer : TextLayer;
    content = layerIndexes.map((at) => <Layer key={at} piece={text} layer={specs[at]!} face={face!} advance={advance} scale={scale} language={language} direction={direction} layerIndex={at} />);
  } else if (piece.kind === "image") {
    // An image is one layer (the paint plan's sub-layer 7): the picture inside the pose container; its element takes the
    // layer opacity like every other layer's, and it never blurs or clips.
    content = <SceneImageLayer piece={piece} url={imageUrl} scale={scale} layerIndex={0} />;
  } else {
    content = layerIndexes.map((at) => <ShapeLayer key={at} piece={piece as ShapePiece} layer={specs[at]!} scale={scale} layerIndex={at} />);
  }
  // The canvas-sized wrapper exists only for a clip or a screen-space blur; otherwise the posed container is the stack.
  if (!stackNeedsWrapper(piece)) {
    return (
      <div data-scene-piece={index} data-scene-container style={{ position: "absolute", left: 0, top: 0, width: 0, height: 0, transformOrigin: "0 0", visibility: "hidden" }}>
        {content}
      </div>
    );
  }
  return (
    <div data-scene-piece={index} style={{ position: "absolute", left: 0, top: 0, width: "100%", height: "100%", visibility: "hidden" }}>
      <div style={{ position: "absolute", left: 0, top: 0, width: 0, height: 0, transformOrigin: "0 0" }}>{content}</div>
    </div>
  );
});

/**
 * Draws a built scene over a box of the canvas's size at `scale`: one element per piece near the playhead, all
 * written from `timeSource` (seconds on the clip's edited timeline, as the plan's layers are). A tick looks only at
 * the mounted pieces, and evaluates only those whose window holds the time.
 */
export const CaptionSceneLayers = memo(function CaptionSceneLayers({ built, canvas, scale, timeSource, imageUrls }: CaptionSceneLayersProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  // What each mounted element's styles were last set to, kept across window steps: a stack that survives a step keeps
  // its DOM, so its record must survive too (a fresh "hidden" record over a visible wrapper would skip the hide).
  const styleCaches = useRef(new WeakMap<Element, Record<string, string>>());
  const [probes, setProbes] = useState(0);
  const [windowStart, setWindowStart] = useState(() => mountWindowStart(timeSource.getSnapshot() * 1000));
  const { scene, measure, language, uploadFace } = built;

  const faces = useMemo(() => {
    const map = new Map<string, WordFace>();
    for (const piece of scene.pieces) {
      if (piece.kind !== "text" || map.has(pieceFaceKey(piece))) continue;
      const face = pieceWordFace(piece, language, uploadFace);
      if (face) map.set(pieceFaceKey(piece), face);
    }
    return map;
  }, [scene, language, uploadFace]);

  // The mounted pieces' layers, in libass's paint order (`paintOrder`).
  const mounted = useMemo(() => paintStacks(scene.pieces, paintOrder(scene.pieces, mountedPieceIndexes(scene.pieces, windowStart))), [scene, windowStart]);

  useLayoutEffect(() => {
    // Every size a face is drawn at, once each: a piece that enters the window later finds its baseline already probed.
    const sizes = new Map<string, { face: WordFace; fontPx: number }>();
    for (const piece of scene.pieces) {
      if (piece.kind !== "text") continue;
      const face = faces.get(pieceFaceKey(piece));
      if (face) sizes.set(`${pieceFaceKey(piece)}|${piece.sizePx}`, { face, fontPx: piece.sizePx * scale });
    }
    const requests = [...sizes.values()];
    if (probeBaselineOffsets(requests)) setProbes((count) => count + 1);
    // A face that loads after the probe (a script fallback) can move the baseline: probe again.
    const reprobe = () => {
      baselineCache.clear();
      probeBaselineOffsets(requests);
      setProbes((count) => count + 1);
    };
    document.fonts.addEventListener("loadingdone", reprobe);
    return () => document.fonts.removeEventListener("loadingdone", reprobe);
  }, [scene, scale, faces]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `imageUrls`: an image layer swaps its empty element for the <img> when its URL arrives, so the handles are re-read.
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const caches = styleCaches.current;
    const cached = <T extends Record<string, string>>(element: Element, initial: T): T => {
      let record = caches.get(element) as T | undefined;
      if (!record) {
        record = initial;
        caches.set(element, record);
      }
      return record;
    };
    // One handle per piece, holding its stacks (a piece's stacks sit apart in the paint order when another piece's layer comes between).
    const byPiece = new Map<number, PieceHandle>();
    root.querySelectorAll<HTMLElement>("[data-scene-piece]").forEach((wrapper) => {
      const index = Number(wrapper.dataset.scenePiece);
      const piece = scene.pieces[index]!;
      // A stack with no clip and no screen-space blur is its own container (`StackView`).
      const container = wrapper.dataset.sceneContainer !== undefined ? wrapper : (wrapper.firstElementChild as HTMLElement);
      const specs = layersOf(piece);
      const layers = [...container.children]
        .filter((element): element is HTMLElement => element instanceof HTMLElement || element instanceof SVGElement)
        .map((element): LayerEntry => ({ element: element as HTMLElement, spec: specs[Number((element as HTMLElement).dataset.sceneLayer)]!, last: cached(element, { opacity: "", innerBlur: "", colour: "" }) }));
      if (layers.length === 0) return;
      let handle = byPiece.get(index);
      if (!handle) {
        handle = { piece, stacks: [], written: "" };
        byPiece.set(index, handle);
      }
      // A new wrapper is what React rendered: hidden, no clip, no pose, no filter.
      handle.stacks.push({ wrapper, container, layers, last: cached(wrapper, { visibility: "hidden", clip: "", transform: "", outerBlur: "" }) });
    });
    const handles = [...byPiece.values()];
    const hide = (handle: PieceHandle) => {
      if (handle.written === "hidden") return;
      for (const stack of handle.stacks) setStyle(stack.wrapper, stack.last, "visibility", "visibility", "hidden");
      handle.written = "hidden";
    };
    // `inEffect`: called by React (this layout effect), where a synchronous re-render is not allowed; from a tick it is, and the frame must not wait.
    const paint = (inEffect: boolean) => {
      const ms = timeSource.getSnapshot() * 1000;
      const wanted = mountWindowStart(ms);
      if (wanted !== windowStart) {
        if (inEffect) setWindowStart(wanted);
        else flushSync(() => setWindowStart(wanted));
        return;
      }
      for (const handle of handles) {
        const { piece } = handle;
        // Most mounted pieces are not live now: check the window before evaluating anything.
        if (ms < piece.fromMs || ms >= piece.toMs) {
          hide(handle);
          continue;
        }
        const pose = evaluatePiece(piece, ms);
        // libass draws nothing for a frame like this (a faded or flattened piece, an empty or reversed clip).
        if (!paintDrawn(pose)) {
          hide(handle);
          continue;
        }
        const transform = sceneTransform(pose, scale);
        let clip = pose.clip ? sceneClipPath(pose.clip, canvas, scale) : "";
        if (pose.clip?.radius !== undefined) {
          const path = pathToSvg(roundedClipPath(pose, scale));
          if (pose.clip.inverse) {
            const outer = `M0 0H${canvas.width * scale}V${canvas.height * scale}H0Z`;
            clip = `path(evenodd, "${outer} ${path}")`;
          } else clip = path ? `path("${path}")` : "inset(50%)";
        }
        const key = `${transform}|${clip}|${pose.o}|${pose.blur}|${pose.colour}`;
        if (key === handle.written) continue;
        handle.written = key;
        // libass blurs in screen space. An isotropic blur is unchanged by a turn and only rescaled by a uniform scale, so
        // for such a pose the blur stays on the posed content at sigma / scale (the same picture, and the browser keeps
        // the blurred bitmap while the pose moves); a shear, a 3D turn or unequal scales blur on the unposed wrapper.
        const similar = pose.rx === 0 && pose.ry === 0 && pose.skx === 0 && Math.abs(Math.abs(pose.sx) - Math.abs(pose.sy)) < 1e-6;
        for (const stack of handle.stacks) {
          setStyle(stack.wrapper, stack.last, "visibility", "visibility", "visible");
          setStyle(stack.wrapper, stack.last, "clip", "clipPath", clip);
          setStyle(stack.container, stack.last, "transform", "transform", transform);
          let outer = "none";
          for (const { element, spec, last } of stack.layers) {
            setStyle(element, last, "opacity", "opacity", String(Math.min(1, spec.alpha * pose.o)));
            const sigma = paintLayerBlur(piece, spec.layer, pose) * scale;
            // A stack blurred outside the pose holds one layer (`paintStacks`).
            if (sigma > 0.01 && !similar) outer = `blur(${sigma}px)`;
            setStyle(element, last, "innerBlur", "filter", sigma > 0.01 && similar ? `blur(${sigma / blurScale(pose.sx)}px)` : "none");
            if (last.colour !== pose.colour) {
              last.colour = pose.colour;
              if (spec.kind === "main" && piece.kind === "text" && (piece.fillAlpha ?? 1) > 0) {
                const fill = element.querySelector<SVGElement>("[data-scene-fill]");
                if (fill) fill.setAttribute("fill", pose.colour);
                else element.style.color = hexToRgba(pose.colour, piece.fillAlpha ?? 1);
              }
              if (spec.kind === "main" && piece.kind === "shape") element.querySelector("path")?.setAttribute("fill", pose.colour);
            }
          }
          setStyle(stack.wrapper, stack.last, "outerBlur", "filter", outer);
        }
      }
    };
    paint(true);
    return timeSource.subscribe(() => paint(false));
  }, [scene, scale, canvas, timeSource, windowStart, imageUrls]);

  return (
    <div
      ref={rootRef}
      lang={language ?? undefined}
      style={{ position: "absolute", left: 0, top: 0, width: px(canvas.width * scale), height: px(canvas.height * scale), pointerEvents: "none", userSelect: "none" }}
    >
      {mounted.map(({ pieceIndex, layerIndexes }) => {
        const piece = scene.pieces[pieceIndex]!;
        return (
          <StackView
            // The wrapper mode is part of the stack's identity: a rebuilt piece that gains or loses a clip or a
            // screen-space blur switches DOM shape, so it remounts instead of keeping the other shape's root and styles.
            key={`${piece.id}\0${layerIndexes.join(",")}\0${stackNeedsWrapper(piece) ? "wrapped" : "compact"}`}
            piece={piece}
            index={pieceIndex}
            layers={layerIndexes.join(",")}
            face={piece.kind === "text" ? faces.get(pieceFaceKey(piece)) : undefined}
            measure={measure}
            scale={scale}
            language={language}
            probes={probes}
            imageUrl={piece.kind === "image" ? imageUrls?.get(sceneImageKey(piece)) : undefined}
          />
        );
      })}
    </div>
  );
});

// ─── Framed scenes ───────────────────────────────────────────────────────────

/** A scene over a frame whose top-left is canvas (0, 0): the parity harness and the preset thumbnails. */
export function CaptionSceneFrame({
  input,
  scale,
  timeSource,
  onBuilt,
}: {
  input: CaptionSceneBuildInput;
  /** Display px per canvas px. */
  scale: number;
  timeSource: CaptionTimeSource;
  onBuilt?: (built: MeasuredScene) => void;
}) {
  const built = useCaptionScene(input);
  useEffect(() => {
    if (built) onBuilt?.(built);
  }, [built, onBuilt]);
  if (!built) return null;
  return <CaptionSceneLayers built={built} canvas={input.canvas} scale={scale} timeSource={timeSource} />;
}

/** The box (canvas px) the selection frame and hit area cover at `ms`: what the scene draws then. */
export function captionSceneBoundsAt(built: MeasuredScene, ms: number) {
  return sceneBoundsAt(built.scene.pieces, ms, built.measure);
}
