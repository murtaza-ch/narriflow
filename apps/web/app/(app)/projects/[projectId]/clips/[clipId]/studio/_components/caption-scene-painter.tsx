"use client";

/**
 * The Studio's Scene Style painter (ADR 0021, spec 3.3).
 *
 * The shared program (`@narriflow/caption-scene`) builds the Caption Scene of a target's cues from
 * Canvas `measureText` once the scene's faces have loaded; this file only paints. Every piece is a
 * transformed container at its pivot holding its paint layers (shadows, then the fill and outline),
 * the layers the worker writes as ASS events. On each tick of the time source the pose comes from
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
  pieceIndexesBetween,
  roundedClipPath,
  sceneBoundsAt,
  sceneBuildKey,
  sceneInputFromPreset,
  sceneLookBuildKey,
  uploadedFaceKey,
} from "@narriflow/caption-scene";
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
 * answer comes from a fallback face and must not be remembered.
 */
export function canvasMeasure(language: string | null, wanted: Map<string, () => Promise<unknown>> | null, uploadFace: UploadWordFace | null = null): Measure {
  return (text, fontName, sizePx, letterSpacingEm, upload): TextMeasure => {
    const face = (upload && uploadFace?.(upload, fontName, language)) || wordFace("text", fontName, null, language);
    if (!face) return { advance: text.length * sizePx * 0.55, inkTop: -sizePx * 0.72, inkBottom: sizePx * 0.2, ascent: sizePx, descent: sizePx * 0.3 };
    const loaded = !wanted || facesLoaded(text, face, language);
    if (wanted && !loaded) wanted.set(`${upload ? face.requestedFamily : fontName}\0${text}`, () => loadFaces(text, face, language));
    const direction = captionTextDirection(text, language ? languageDirection(language) : undefined);
    const m = measureWord(text, face, letterSpacingEm, direction, language, loaded);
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
 * `buildScene`, once per canonical input and mode, shared by the preview's hook and `loadCaptionScene`
 * (`createSceneBuildCache`). React discards a deferred render that an urgent update interrupts, and the memo of a
 * discarded render with it, so a build cached only in `useMemo` ran again from scratch on every interruption (a playing
 * sample, a save badge): a heavy template rebuilt for seconds. Inputs resolve to one object per content key, so this
 * cache holds exactly one build per scene, whoever asks for it.
 */
const sceneBuilds = createSceneBuildCache<CaptionSceneBuildInput, MeasuredScene>({
  build: buildScene,
  keyOf: (input) => captionSceneInputKey(input),
  // The preview builds a new key in a deferred render; a reader waits this long for it, then goes without.
  waitMs: 4000,
});

/**
 * The scene the preview paints for `input` (pass it through `withSceneUploads` like the preview does), with its look:
 * for readers outside the paint, such as a new motion graphic's placement. The preview's own build when it has one or is
 * making one (`sceneBuilds`); null when the preview has none (a reader never builds a scene: a build of a long clip blocks
 * the page for seconds) and for a preset that is not a Scene Style.
 */
export async function loadCaptionScene(input: CaptionSceneBuildInput): Promise<MeasuredScene | null> {
  const program = await sceneBuilds.load(input);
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
  // The canonical input of its key, claimed: a reader asking for the same scene waits for this build instead of making its own.
  const key = withUploads ? captionSceneInputKey(withUploads) : null;
  stable.current = stableByKey(stable.current, key, withUploads && stable.current?.key !== key ? sceneBuilds.canonical(withUploads, { claim: true }) : withUploads);
  const latest = stable.current?.value ?? null;
  const [, settle] = useReducer((count: number) => count + 1, 0);
  const gate = useRef<ProgramIdleGate<CaptionSceneBuildInput> | null>(null);
  gate.current ??= new ProgramIdleGate((candidate) => (candidate.preset.scene ? programIsSlow(candidate.preset.scene) : false), settle);
  useEffect(() => gate.current?.offer(latest), [latest]);
  useEffect(() => () => gate.current?.cancel(), []);
  const input = useDeferredValue(gate.current.target(latest), null);
  const [settledFor, setSettledFor] = useState<CaptionSceneBuildInput | null>(null);
  const result = useMemo(() => (client && input ? sceneBuilds.once(input, settledFor === input) : null), [client, input, settledFor]);
  useEffect(() => {
    if (result?.status === "ready" && input) sceneBuilds.ready(input);
  }, [result, input]);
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

/** One paint layer of a piece. */
interface LayerSpec {
  readonly kind: "shadow" | "main" | "stroke";
  readonly shadowIndex?: number;
  /** Opacity the layer has at piece opacity 1. */
  readonly alpha: number;
  /** The layer's own Gaussian sigma, canvas px. */
  readonly blur: number;
}

function layersOf(piece: Piece): LayerSpec[] {
  // An image is one layer: the picture (scene-image-layer.tsx).
  if (piece.kind === "image") return [{ kind: "main", alpha: 1, blur: 0 }];
  const layers: LayerSpec[] = (piece.shadows ?? []).map((shadow, shadowIndex) => ({ kind: "shadow", shadowIndex, alpha: shadow.alpha, blur: shadow.blur }));
  if (piece.kind === "shape") {
    if (piece.fill) layers.push({ kind: "main", alpha: piece.fill.alpha ?? 1, blur: 0 });
    if (piece.stroke) layers.push({ kind: "stroke", alpha: piece.stroke.alpha ?? 1, blur: 0 });
  } else layers.push({ kind: "main", alpha: 1, blur: 0 });
  return layers;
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
      <CaptionText text={piece.text} />
    </span>
  );
}

/**
 * Hollow text (`fillAlpha: 0`): the outline band outside the glyph only, as libass draws `\bord` around
 * transparent text. A centred stroke of twice the width, with the glyphs themselves masked out of it
 * (which also removes the stroke's overlaps inside a glyph), drawn as SVG text so the baseline is exact.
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
          <text x={textX} y={0} fill="black" style={font} lang={language ?? undefined}>{piece.text}</text>
        </mask>
      </defs>
      <text x={textX} y={0} fill="none" stroke={colour} strokeWidth={stroke.widthPx * 2 * scale} strokeLinejoin="round" mask={`url(#${id})`} style={font} lang={language ?? undefined}>
        {piece.text}
      </text>
    </svg>
  );
}

function ShapeLayer({ piece, layer, scale, layerIndex }: { piece: ShapePiece; layer: LayerSpec; scale: number; layerIndex: number }) {
  const origin = piece.origin ?? { dx: 0, dy: 0 };
  const shadow = layer.kind === "shadow" ? piece.shadows![layer.shadowIndex!]! : null;
  // A shape's fill and its stroke are separate layers; a shadow follows the fill, or the stroke of a shape that has no fill.
  const stroking = layer.kind === "stroke" || (shadow !== null && !piece.fill && piece.stroke !== undefined);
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

interface PieceHandle {
  readonly piece: Piece;
  readonly wrapper: HTMLElement;
  readonly container: HTMLElement;
  readonly layers: readonly { readonly element: HTMLElement; readonly spec: LayerSpec }[];
  written: string;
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
const MOUNT_AHEAD_MS = 8000;

/** Start (ms) of the mounting window that `ms` falls in. */
export function mountWindowStart(ms: number): number {
  return Math.floor(ms / MOUNT_STEP_MS) * MOUNT_STEP_MS;
}

/**
 * Positions in `pieces` of the pieces mounted while the playhead is in the window that starts at `start`: every piece whose
 * visible window touches `[start - 2 s, start + 10 s)`, so every piece live at any time in `[start, start + 2 s)` is among them.
 */
export function mountedPieceIndexes(pieces: readonly Piece[], start: number): number[] {
  return pieceIndexesBetween(pieces, start - MOUNT_BEHIND_MS, start + MOUNT_STEP_MS + MOUNT_AHEAD_MS);
}

interface PieceViewProps {
  readonly piece: Piece;
  readonly index: number;
  readonly face: WordFace | undefined;
  readonly measure: Measure;
  readonly scale: number;
  readonly language: string | null;
  /** Counts the baseline probes: a piece draws from the probed baseline, so a new probe must re-render it despite the memo. */
  readonly probes: number;
  /** An image piece's picture URL. */
  readonly imageUrl?: string | undefined;
}

/** One piece's elements. Memoised: a window step re-renders only the pieces that entered it. */
const PieceView = memo(function PieceView({ piece, index, face, measure, scale, language, imageUrl }: PieceViewProps) {
  const specs = layersOf(piece);
  if (piece.kind === "image") {
    return (
      <div data-scene-piece={index} style={{ position: "absolute", left: 0, top: 0, width: "100%", height: "100%", visibility: "hidden" }}>
        <div style={{ position: "absolute", left: 0, top: 0, width: 0, height: 0, transformOrigin: "0 0" }}>
          <SceneImageLayer piece={piece} url={imageUrl} scale={scale} layerIndex={0} />
        </div>
      </div>
    );
  }
  const text = piece.kind === "text" ? piece : null;
  if (text && !face) return null;
  const advance = text ? (text.upload ? measure(text.text, text.face, text.sizePx, text.letterSpacingEm, text.upload) : measure(text.text, text.face, text.sizePx, text.letterSpacingEm)).advance : 0;
  const direction = text ? captionTextDirection(text.text, language ? languageDirection(language) : undefined) : "ltr";
  let content: ReactNode;
  if (text) {
    const Layer = (text.fillAlpha ?? 1) <= 0 && text.stroke ? HollowTextLayer : TextLayer;
    content = specs.map((layer, at) => (
      <Layer key={at} piece={text} layer={layer} face={face!} advance={advance} scale={scale} language={language} direction={direction} layerIndex={at} />
    ));
  } else {
    content = specs.map((layer, at) => <ShapeLayer key={at} piece={piece as ShapePiece} layer={layer} scale={scale} layerIndex={at} />);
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

  // The mounted pieces, in paint order (`z`, then array order, as the worker's ASS layers are).
  const mounted = useMemo(() => mountedPieceIndexes(scene.pieces, windowStart).sort((a, b) => scene.pieces[a]!.z - scene.pieces[b]!.z || a - b), [scene, windowStart]);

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
    const handles: PieceHandle[] = [];
    root.querySelectorAll<HTMLElement>("[data-scene-piece]").forEach((wrapper) => {
      const piece = scene.pieces[Number(wrapper.dataset.scenePiece)]!;
      const container = wrapper.firstElementChild as HTMLElement;
      const specs = layersOf(piece);
      const layers = [...container.querySelectorAll<HTMLElement>("[data-scene-layer]")].map((element) => ({ element, spec: specs[Number(element.dataset.sceneLayer)]! }));
      handles.push({ piece, wrapper, container, layers, written: "" });
    });
    const hide = (handle: PieceHandle) => {
      if (handle.written === "hidden") return;
      handle.wrapper.style.visibility = "hidden";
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
        if (pose.o <= 0.002) {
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
        handle.wrapper.style.visibility = "visible";
        handle.wrapper.style.clipPath = clip;
        handle.container.style.transform = transform;
        for (const { element, spec } of handle.layers) {
          element.style.opacity = String(Math.min(1, spec.alpha * pose.o));
          const sigma = Math.hypot(pose.blur, spec.blur) * scale;
          element.style.filter = sigma > 0.01 ? `blur(${sigma}px)` : "none";
          if (spec.kind === "main" && piece.kind === "text" && (piece.fillAlpha ?? 1) > 0) element.style.color = hexToRgba(pose.colour, piece.fillAlpha ?? 1);
          if (spec.kind === "main" && piece.kind === "shape") element.querySelector("path")?.setAttribute("fill", pose.colour);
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
      {mounted.map((index) => {
        const piece = scene.pieces[index]!;
        return <PieceView key={piece.id} piece={piece} index={index} face={piece.kind === "text" ? faces.get(pieceFaceKey(piece)) : undefined} measure={measure} scale={scale} language={language} probes={probes} imageUrl={piece.kind === "image" ? imageUrls?.get(sceneImageKey(piece)) : undefined} />;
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
