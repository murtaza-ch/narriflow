import { cutAtInsertedScenes } from "@narriflow/caption-scene";
import { type ClipCompositionPlan, type CompositionMotionGraphicVisualLayer, insertedSceneRanges } from "@narriflow/composition-plan";
import { buildMotionGraphic, MOTION_GRAPHIC_Z_BAND } from "@narriflow/motion-graphics";
import { DEFAULT_CAPTION_PRESET, type FrameRate } from "@narriflow/validators";
import type { AssEvent } from "./ass-format";
import { assScript } from "./caption-ass";
import type { CaptionGlyphNotice } from "./caption-glyphs";
import { SceneMeasurer, sceneEvents } from "./caption-scene-ass";

/**
 * Motion Graphic burn-in (motion-graphics spec 2.5). Each graphic of a target is built by its family
 * program (`buildMotionGraphic`) from HarfBuzz measurement, once over its whole output span, cut at the
 * target's inserted scenes, and written with the Scene Style writer into one ASS script, burned by one
 * `ass=` stage above the Text Layers and under the captions. The Studio paints the same pieces.
 *
 * Graphics draw vendored faces only, so the script's fonts directory is the vendored caption faces.
 */

/** A code point left out of a graphic because no pinned face draws it. */
export interface MotionGraphicOmittedGlyph {
  readonly graphicId: string;
  readonly codePoint: string;
}

export interface MotionGraphicTrack {
  /** The script; empty only when the target has no graphics. */
  readonly ass: string;
  readonly notices: CaptionGlyphNotice[];
  readonly omitted: MotionGraphicOmittedGlyph[];
}

// Whole microseconds: 0.7 s is 700.0000000000001 ms in floating point, which would miss the 700 ms frame.
const ms = (sec: number) => Math.round(sec * 1_000_000) / 1000;

/** The ASS script of a target's graphics, in document order (a later graphic draws over an earlier one). */
export function renderMotionGraphicTrack(input: {
  readonly layers: readonly CompositionMotionGraphicVisualLayer[];
  readonly canvas: { readonly width: number; readonly height: number };
  /** The target's inserted scenes (`insertedSceneRanges`), output seconds: nothing paints inside them. */
  readonly insertedScenes?: readonly { readonly startSec: number; readonly endSec: number }[];
  /** Code points to leave out (libass reported no glyph for them). */
  readonly omitCodePoints?: ReadonlySet<number>;
  /** The exact rate of the frames the `ass` filter sees: events start and end on them (default 30/1). */
  readonly frameRate?: FrameRate;
}): MotionGraphicTrack {
  if (input.layers.length === 0) return { ass: "", notices: [], omitted: [] };
  const forced = input.omitCodePoints ?? new Set<number>();
  const frameRate = input.frameRate ?? { numerator: 30, denominator: 1 };
  const windows = (input.insertedScenes ?? []).map((range) => ({ fromMs: ms(range.startSec), toMs: ms(range.endSec) }));
  const events: AssEvent[] = [];
  const notices = new Map<string, CaptionGlyphNotice>();
  const omitted: MotionGraphicOmittedGlyph[] = [];
  input.layers.forEach((layer, index) => {
    // One measurer per graphic, so an omitted code point is reported by the graphic it was left out of.
    // Text is user text drawn as typed; its paragraph direction comes from the text itself.
    const report = { notices, omitted: new Map<string, { codePoint: string; cueIndex: number }>() };
    const measurer = new SceneMeasurer(report, forced, null, true);
    const built = buildMotionGraphic(layer.value, {
      canvas: input.canvas,
      measure: measurer.measure,
      fromMs: ms(layer.activeRange.startSec),
      toMs: ms(layer.activeRange.endSec),
      zBase: index * MOTION_GRAPHIC_Z_BAND,
    });
    // The plan already skipped unknown templates; a graphic with no program draws nothing.
    if (!built) return;
    // z bands rise with the index, so appending keeps the script in paint order.
    events.push(...sceneEvents({ pieces: cutAtInsertedScenes(built.pieces, windows) }, measurer, { canvas: input.canvas, frameRate }));
    for (const glyph of report.omitted.values()) omitted.push({ graphicId: layer.value.id, codePoint: glyph.codePoint });
  });
  // A target with graphics always gets a script (its `ass=` stage is planned), even one that draws nothing.
  return { ass: assScript(events, input.canvas, DEFAULT_CAPTION_PRESET), notices: [...notices.values()], omitted };
}

/** The Motion Graphic track of one plan target, on frames of `frameRate` (`compositionFrameRate`). */
export function compileCompositionPlanMotionGraphics(plan: ClipCompositionPlan, targetId: string, omitCodePoints?: ReadonlySet<number>, frameRate?: FrameRate): MotionGraphicTrack {
  const target = plan.targets.find((candidate) => candidate.id === targetId);
  if (!target) throw new Error("clip_composition_target_missing");
  return renderMotionGraphicTrack({
    layers: target.visualLayers.filter((layer): layer is CompositionMotionGraphicVisualLayer => layer.kind === "motion_graphic"),
    canvas: target.canvas,
    insertedScenes: insertedSceneRanges(target),
    ...(omitCodePoints ? { omitCodePoints } : {}),
    ...(frameRate ? { frameRate } : {}),
  });
}
