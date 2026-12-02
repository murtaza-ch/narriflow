"use client";

/**
 * Motion Graphics in the Studio (motion-graphics spec 2.4, 2.9, ADR 0021). Each planned graphic of
 * the target is built by its family program (`buildMotionGraphic` in `@narriflow/motion-graphics`)
 * from Canvas measurement into one static Caption Scene, cut at the inserted scenes
 * (`cutAtInsertedScenes`), and painted by `CaptionSceneLayers` from the playback clock: the same
 * pieces the worker writes as ASS. Each graphic's rest `box` is its hit area and selection frame.
 *
 * The programs are loaded on demand (`import()`): the library grows to dozens of families, and a
 * clip without graphics never downloads them.
 *
 * Graphics have no caption language (literal text, like Text Layers), so `canvasMeasure(null, …)`.
 */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { type Box, type CaptionScene, cutAtInsertedScenes, memoMeasure, type Measure, type Piece, type SceneWindow } from "@narriflow/caption-scene";
import type { StudioMotionGraphic } from "@narriflow/validators";
import type { CompositionCaptionVisualLayer } from "@narriflow/composition-plan";
import type { BrandFontChoice } from "@/app/(app)/brand-kit/_components/brand-fonts";
import { captionBlockLayoutNow } from "./caption-block-painter";
import { type CanvasBand, captionReachBand, captionReachSceneInput } from "./caption-reach";
import { canvasMeasure, type MeasuredScene, peekCaptionScene, withSceneUploads } from "./caption-scene-painter";
import { type MotionGraphicHold, motionGraphicHold, type TimeRange } from "./motion-graphic-hold";

type MotionGraphicsModule = typeof import("@narriflow/motion-graphics");

/** Loads the family programs once: `peek` is the loaded module (null before), `load` the one load in flight. */
export interface MotionGraphicProgramsLoader {
  peek(): MotionGraphicsModule | null;
  load(): Promise<MotionGraphicsModule>;
}

/** A loader over `importer`; a failed load is forgotten, so the next `load` tries again. */
export function createMotionGraphicProgramsLoader(importer: () => Promise<MotionGraphicsModule>): MotionGraphicProgramsLoader {
  let loaded: MotionGraphicsModule | null = null;
  let inFlight: Promise<MotionGraphicsModule> | null = null;
  return {
    peek: () => loaded,
    load() {
      inFlight ??= importer().then(
        (module) => {
          loaded = module;
          return module;
        },
        (error: unknown) => {
          inFlight = null;
          throw error;
        },
      );
      return inFlight;
    },
  };
}

/** The page's loader: the programs download the first time a clip has graphics. */
export const motionGraphicPrograms = createMotionGraphicProgramsLoader(() => import("@narriflow/motion-graphics"));

export interface MotionGraphicSceneEntry {
  /** The plan layer's id (one layer per graphic and target). */
  readonly key: string;
  readonly graphic: StudioMotionGraphic;
  /** Clip ms the graphic is on screen (the plan's active range), from inclusive, to exclusive. */
  readonly window: { readonly fromMs: number; readonly toMs: number };
}

export interface MotionGraphicCanvasSize {
  readonly width: number;
  readonly height: number;
}

/** A built Motion Graphic scene: what the painter draws, and each graphic's rest box by graphic id. */
export interface BuiltMotionGraphics {
  readonly built: MeasuredScene;
  readonly boxes: ReadonlyMap<string, Box>;
}

type BuildResult =
  | { readonly status: "ready"; readonly value: BuiltMotionGraphics }
  | { readonly status: "pending"; readonly load: () => Promise<unknown> };

/** Inserted scene ranges (seconds, the composition clock) as scene windows (ms). */
export function motionGraphicSceneWindows(ranges: readonly { readonly startSec: number; readonly endSec: number }[]): SceneWindow[] {
  return ranges.map((range) => ({ fromMs: Math.round(range.startSec * 1000), toMs: Math.round(range.endSec * 1000) }));
}

/** What a build is a function of: the graphics (content, place, scale), their windows, the canvas and the inserted scenes. */
export function motionGraphicSceneKey(entries: readonly MotionGraphicSceneEntry[], canvas: MotionGraphicCanvasSize, windows: readonly SceneWindow[]): string {
  return JSON.stringify([canvas.width, canvas.height, entries.map((entry) => [entry.graphic, entry.window.fromMs, entry.window.toMs]), windows.map((window) => [window.fromMs, window.toMs])]);
}

type MotionGraphicPrograms = Pick<MotionGraphicsModule, "buildMotionGraphic" | "MOTION_GRAPHIC_Z_BAND">;

/**
 * The target's graphics as one scene, measured by `measure`: graphic `i` draws in z band `i`
 * (document order: a later graphic covers an earlier one), and every piece is cut at the inserted
 * scenes. A graphic its program cannot build (an unknown template, an empty window) has no pieces
 * and no box.
 */
export function composeMotionGraphicScene(programs: MotionGraphicPrograms, entries: readonly MotionGraphicSceneEntry[], canvas: MotionGraphicCanvasSize, windows: readonly SceneWindow[], measure: Measure): { scene: CaptionScene; boxes: Map<string, Box> } {
  const pieces: Piece[] = [];
  const boxes = new Map<string, Box>();
  entries.forEach((entry, index) => {
    const result = programs.buildMotionGraphic(entry.graphic, { canvas, measure, fromMs: entry.window.fromMs, toMs: entry.window.toMs, zBase: index * programs.MOTION_GRAPHIC_Z_BAND, language: null });
    if (!result) return;
    pieces.push(...result.pieces);
    boxes.set(entry.graphic.id, result.box);
  });
  return { scene: { pieces: cutAtInsertedScenes(pieces, windows), ...(windows.length > 0 ? { insertedScenes: windows } : {}) }, boxes };
}

/**
 * Builds the scene from Canvas measurement. While a face is still loading (`force` false) the result
 * is `pending` with the loads to wait for; once they have settled the build is forced and measures
 * what loaded.
 */
function buildMotionGraphicScene(programs: MotionGraphicPrograms, entries: readonly MotionGraphicSceneEntry[], canvas: MotionGraphicCanvasSize, windows: readonly SceneWindow[], force: boolean): BuildResult {
  const wanted = force ? null : new Map<string, () => Promise<unknown>>();
  const measure: Measure = wanted ? canvasMeasure(null, wanted) : memoMeasure(canvasMeasure(null, null));
  const { scene, boxes } = composeMotionGraphicScene(programs, entries, canvas, windows, measure);
  if (wanted && wanted.size > 0) return { status: "pending", load: () => Promise.all([...wanted.values()].map((load) => load())) };
  return { status: "ready", value: { built: { scene, measure, language: null }, boxes } };
}

/**
 * The rest box of `graphic` on `canvas` (canvas px), right now: what the insert placement reads. Null when the family
 * programs have not loaded yet (the Graphics library starts loading them when it opens) or the template has no program.
 * Synchronous: it measures with the faces that have loaded, and never waits for one.
 */
export function motionGraphicRestBoxNow(graphic: StudioMotionGraphic, canvas: MotionGraphicCanvasSize, programs: MotionGraphicsModule | null = motionGraphicPrograms.peek()): Box | null {
  if (!programs) return null;
  const toMs = Math.max(1000, Math.round((graphic.endSec - graphic.startSec) * 1000));
  try {
    return programs.buildMotionGraphic(graphic, { canvas, measure: memoMeasure(canvasMeasure(null, null)), fromMs: 0, toMs, zBase: 0, language: null })?.box ?? null;
  } catch (error) {
    // Placement is a convenience: a graphic that cannot be measured is added at its default place.
    console.warn(JSON.stringify({ level: "warn", message: "motion graphic rest box failed", templateId: graphic.templateId, error: error instanceof Error ? error.message : String(error) }));
    return null;
  }
}

/**
 * The settled hold of `graphic` (`motionGraphicHold`), right now: built as the canvas builds it, over its plan window on
 * the composition clock (`visible` runs from its first range to its last; the gaps between them are its inserted
 * scenes, where nothing is drawn). Null when the family programs have not loaded yet, the template has no program, or
 * nothing is ever drawn. Synchronous: it measures with the faces that have loaded, and never waits for one.
 */
export function motionGraphicHoldNow(graphic: StudioMotionGraphic, visible: readonly TimeRange[], canvas: MotionGraphicCanvasSize, programs: MotionGraphicsModule | null = motionGraphicPrograms.peek()): MotionGraphicHold | null {
  const first = visible[0];
  const last = visible.at(-1);
  if (!programs || !first || !last) return null;
  const fromMs = Math.round(first.startSec * 1000);
  const toMs = Math.round(last.endSec * 1000);
  try {
    const built = programs.buildMotionGraphic(graphic, { canvas, measure: memoMeasure(canvasMeasure(null, null)), fromMs, toMs, zBase: 0, language: null });
    return built ? motionGraphicHold(built.pieces, { startSec: fromMs / 1000, endSec: toMs / 1000 }, visible) : null;
  } catch (error) {
    // Showing the settled pose is a convenience: a graphic that cannot be built is shown from its first visible frame.
    console.warn(JSON.stringify({ level: "warn", message: "motion graphic hold failed", templateId: graphic.templateId, error: error instanceof Error ? error.message : String(error) }));
    return null;
  }
}

/**
 * Where the target's captions paint during `ranges` (composition seconds), right now, measured from what the Studio
 * paints (`captionReachBand`): the Scene Style scene the preview has built (`peekCaptionScene`, cut at `cuts`,
 * `captionSceneCutRanges`), each Dynamic Style cue's block as the painter lays it out with its loaded faces, and each
 * classic line's box. `uploads` are the brand fonts loaded in the page (`useLoadedBrandFonts`), so a preset's `fontAsset`
 * is measured in the face the preview draws. Null when nothing paints then, and also when the captions cannot be measured
 * at this instant (no preview build of the Scene Style yet, a cue's face still loading): placement then only keeps the
 * graphic in the safe band. Synchronous: it never builds a scene and never waits.
 */
export function captionReachNow(input: {
  readonly layers: readonly CompositionCaptionVisualLayer[];
  readonly cuts: readonly { readonly startSec: number; readonly endSec: number }[];
  readonly ranges: readonly { readonly startSec: number; readonly endSec: number }[];
  readonly canvas: MotionGraphicCanvasSize;
  readonly fps: number;
  readonly uploads: readonly BrandFontChoice[];
}): CanvasBand | null {
  const uploadOf = (layer: CompositionCaptionVisualLayer) => {
    const asset = layer.preset.fontAsset;
    return (asset && input.uploads.find((font) => font.id === asset.id && font.fingerprint === asset.fingerprint)) || null;
  };
  try {
    const sceneInput = captionReachSceneInput(input.layers, input.cuts, input.fps);
    const built = sceneInput ? peekCaptionScene(withSceneUploads(sceneInput, input.uploads)) : null;
    if (sceneInput && !built) return null;
    const blocks = new Map<CompositionCaptionVisualLayer, Box>();
    const overlaps = (layer: CompositionCaptionVisualLayer) => input.ranges.some((range) => layer.activeRange.startSec < range.endSec && range.startSec < layer.activeRange.endSec);
    for (const layer of input.layers) {
      if (layer.scene !== undefined || !layer.block || !overlaps(layer)) continue;
      const layout = captionBlockLayoutNow({ ...layer, block: layer.block }, { width: layer.destination.width, height: layer.destination.height }, uploadOf(layer));
      if (!layout) return null;
      blocks.set(layer, { x1: layout.bounds.x, y1: layout.bounds.y, x2: layout.bounds.x + layout.bounds.width, y2: layout.bounds.y + layout.bounds.height });
    }
    return captionReachBand(input, {
      scene: () => built,
      block: (layer) => blocks.get(layer) ?? null,
      classicLineEm: (layer) => {
        const face = uploadOf(layer)?.face;
        return face ? face.ascent + face.descent : null;
      },
    });
  } catch (error) {
    console.warn(JSON.stringify({ level: "warn", message: "caption reach could not be measured", error: error instanceof Error ? error.message : String(error) }));
    return null;
  }
}

// Builds by key and mode, the most recent few: a drag rebuilds per move and a discarded render must not build twice.
const builds = new Map<string, BuildResult>();
const BUILDS_KEPT = 48;

function buildOnce(programs: MotionGraphicsModule, key: string, entries: readonly MotionGraphicSceneEntry[], canvas: MotionGraphicCanvasSize, windows: readonly SceneWindow[], force: boolean): BuildResult {
  const cacheKey = `${force ? 1 : 0}${key}`;
  let result = builds.get(cacheKey);
  if (!result) {
    result = buildMotionGraphicScene(programs, entries, canvas, windows, force);
    builds.set(cacheKey, result);
    if (builds.size > BUILDS_KEPT) builds.delete(builds.keys().next().value!);
  }
  return result;
}

const subscribeNothing = () => () => undefined;

/**
 * Where the graphics are: `loading` until the programs (and the first build's faces) have loaded,
 * `failed` when the programs could not be downloaded (the canvas says so and offers `retry`), else
 * `ready`.
 */
export type MotionGraphicSceneStatus = "loading" | "failed" | "ready";

export interface MotionGraphicSceneState {
  readonly status: MotionGraphicSceneStatus;
  /** The built scene; while a new build waits for a face, the last one stays up, so a dragged graphic never blinks out. */
  readonly built: BuiltMotionGraphics | null;
  /** Loads the programs again after a failure. */
  readonly retry: () => void;
}

/**
 * The built scene of `entries` on `canvas`, once the programs and the faces they draw have loaded.
 * Nothing loads during server rendering or without graphics. A failed download is tried again on the
 * next need (the graphics change) or on `retry`.
 */
export function useMotionGraphicScene(entries: readonly MotionGraphicSceneEntry[], canvas: MotionGraphicCanvasSize, windows: readonly SceneWindow[], loader: MotionGraphicProgramsLoader = motionGraphicPrograms): MotionGraphicSceneState {
  const client = useSyncExternalStore(subscribeNothing, () => true, () => false);
  const [programs, setPrograms] = useState<MotionGraphicsModule | null>(() => loader.peek());
  const empty = entries.length === 0 || canvas.width <= 0 || canvas.height <= 0;
  const key = useMemo(() => motionGraphicSceneKey(entries, canvas, windows), [entries, canvas, windows]);
  // The build key a download failed for: the same graphics stay failed until `retry`; changed ones try again.
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const failed = !programs && failedKey === key;
  useEffect(() => {
    if (programs || empty || !client || failed) return;
    let live = true;
    loader.load().then(
      (module) => {
        if (live) setPrograms(module);
      },
      (error: unknown) => {
        console.warn(JSON.stringify({ level: "warn", message: "motion graphic programs failed to load", error: error instanceof Error ? error.message : String(error) }));
        if (live) setFailedKey(key);
      },
    );
    return () => {
      live = false;
    };
  }, [programs, empty, client, failed, loader, key]);
  const retry = useCallback(() => setFailedKey(null), []);
  const [settled, setSettled] = useState<string | null>(null);
  // `key` names everything the build reads; `entries`, `canvas` and `windows` are read through it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key covers entries, canvas and windows.
  const result = useMemo(() => (client && programs && !empty ? buildOnce(programs, key, entries, canvas, windows, settled === key) : null), [client, programs, empty, key, settled]);
  useEffect(() => {
    if (result?.status !== "pending") return;
    let live = true;
    void result.load().catch(() => undefined).then(() => {
      if (live) setSettled(key);
    });
    return () => {
      live = false;
    };
  }, [result, key]);
  const last = useRef<BuiltMotionGraphics | null>(null);
  if (result?.status === "ready") last.current = result.value;
  else if (empty) last.current = null;
  const built = result?.status === "ready" ? result.value : last.current;
  return { status: built ? "ready" : failed ? "failed" : "loading", built, retry };
}
