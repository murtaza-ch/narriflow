import { type Box, type CaptionScene, classicLineReachBox, type Measure, type Piece, pieceBounds, sceneCuesFromLayers, type SceneCue } from "@narriflow/caption-scene";
import type { CompositionCaptionVisualLayer } from "@narriflow/composition-plan";
import { type CaptionPreset, captionFontFace } from "@narriflow/validators";

/**
 * Where a target's captions paint while a span of the composition plays, from the geometry the
 * Studio paints them with (the inserted-graphic placement reads it, motion-graphics spec 5): a Scene
 * Style's built scene (its plates, heroes, rows, motion and safe-area shifts, and each cue's tail
 * after its speech, cut at the inserted scenes and Hide captions ranges like the painter's), a
 * Dynamic Style cue's laid-out block, and a classic line's box from its face's line metrics (the
 * shared `classicLineReachBox`). Pure: the measuring (faces, scene builds, block layouts) is passed in.
 */

/** A horizontal band of the canvas, percent of its height (0 = top). */
export interface CanvasBand {
  readonly top: number;
  readonly bottom: number;
}

type Range = { readonly startSec: number; readonly endSec: number };

/** What the Scene Style painter builds a target's scene from (`CaptionSceneBuildInput`). */
export interface CaptionReachSceneInput {
  readonly preset: CaptionPreset;
  readonly cues: readonly SceneCue[];
  readonly canvas: { readonly width: number; readonly height: number };
  readonly anchor: { readonly xPct: number; readonly yPct: number };
  readonly language: string | null;
  /** Where the scene is cut: the inserted scenes and the Hide captions ranges (`captionSceneCutRanges`). */
  readonly insertedScenes: readonly Range[];
  readonly fps: number;
}

/**
 * The Scene Style layers of a target as the painter builds them (`InteractiveSceneOverlay`): its
 * first layer's preset, anchor, language and canvas, every cue with its tail, and the cuts. Null
 * without Scene Style layers.
 */
export function captionReachSceneInput(layers: readonly CompositionCaptionVisualLayer[], cuts: readonly Range[], fps: number): CaptionReachSceneInput | null {
  const sceneLayers = layers.filter((layer) => layer.scene !== undefined);
  const first = sceneLayers[0];
  if (!first?.preset.scene) return null;
  return {
    preset: first.preset,
    cues: sceneCuesFromLayers(sceneLayers),
    canvas: { width: first.destination.width, height: first.destination.height },
    anchor: first.anchor,
    language: first.language,
    insertedScenes: cuts,
    fps,
  };
}

/** The measured geometry the band is made of. */
export interface CaptionReachGeometry {
  /** The Scene Style scene of `input` with the measure that built it; null when it cannot be built. */
  readonly scene: (input: CaptionReachSceneInput) => { readonly scene: CaptionScene; readonly measure: Measure } | null;
  /** A Dynamic Style cue's laid-out block (`CaptionBlockLayout.bounds`: ink, strokes, tiles, details, entrance travel), canvas px. */
  readonly block: (layer: CompositionCaptionVisualLayer) => Box | null;
  /** A classic line's box height in em when it is drawn in an uploaded brand font; null or absent: its built-in face's. */
  readonly classicLineEm?: (layer: CompositionCaptionVisualLayer) => number | null;
}

/** At most this many frames are sampled per span (a 30 s graphic at 60 fps). */
const MAX_INSTANTS = 1800;

/** The frames of `ranges` (ms) on the render's grid, each range's last moment included. */
export function captionReachInstants(ranges: readonly Range[], fps: number): number[] {
  const total = ranges.reduce((sum, range) => sum + Math.max(0, range.endSec - range.startSec), 0);
  const step = Math.max(1000 / Math.max(1, fps), (total * 1000) / MAX_INSTANTS);
  const instants: number[] = [];
  for (const range of ranges) {
    const from = range.startSec * 1000;
    const to = range.endSec * 1000;
    if (!(to > from)) continue;
    for (let t = from; t < to; t += step) instants.push(t);
    instants.push(to - 0.5);
  }
  return instants;
}

/**
 * The box of every piece painted at the span's frames. Unlike `sceneBoundsOver`, pieces that run off the canvas on
 * purpose (`bleed`: a tape, a glow orb) count too: they still paint where a graphic would sit.
 */
function paintedDuring(pieces: readonly Piece[], ranges: readonly Range[], fps: number, measure: Measure): Box[] {
  const live = pieces.filter((piece) => ranges.some((range) => piece.fromMs < range.endSec * 1000 && range.startSec * 1000 < piece.toMs));
  const boxes: Box[] = [];
  for (const t of captionReachInstants(ranges, fps)) {
    for (const piece of live) {
      const box = pieceBounds(piece, t, measure);
      if (box) boxes.push(box);
    }
  }
  return boxes;
}

/**
 * The union of everything the captions paint during `ranges` (composition seconds), as a band of the
 * canvas height; null when nothing paints then. A classic or Dynamic Style cue counts while its
 * active range overlaps (the plan has already cut its words out of Hide captions ranges); a Scene
 * Style counts what its built scene draws at the span's frames.
 */
export function captionReachBand(
  input: { readonly layers: readonly CompositionCaptionVisualLayer[]; readonly cuts: readonly Range[]; readonly ranges: readonly Range[]; readonly canvas: { readonly width: number; readonly height: number }; readonly fps: number },
  geometry: CaptionReachGeometry,
): CanvasBand | null {
  const boxes: Box[] = [];
  const sceneInput = captionReachSceneInput(input.layers, input.cuts, input.fps);
  if (sceneInput) {
    const built = geometry.scene(sceneInput);
    if (built) boxes.push(...paintedDuring(built.scene.pieces, input.ranges, input.fps, built.measure));
  }
  for (const layer of input.layers) {
    if (layer.scene !== undefined) continue;
    if (!input.ranges.some((range) => layer.activeRange.startSec < range.endSec && range.startSec < layer.activeRange.endSec)) continue;
    if (layer.block) {
      const box = geometry.block(layer);
      if (box) boxes.push(box);
      continue;
    }
    // The line box of the requested face (`ClassicLineMeasure.heightEm`), at the preset's size: the fit only shrinks it.
    const face = captionFontFace(layer.preset.fontName);
    boxes.push(classicLineReachBox(layer, geometry.classicLineEm?.(layer) ?? face.ascent + face.descent, input.canvas).box);
  }
  if (boxes.length === 0) return null;
  let top = Number.POSITIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const box of boxes) {
    top = Math.min(top, box.y1);
    bottom = Math.max(bottom, box.y2);
  }
  return { top: (top / input.canvas.height) * 100, bottom: (bottom / input.canvas.height) * 100 };
}
