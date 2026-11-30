import type { CompositionCaptionVisualLayer } from "@narriflow/composition-plan";
import {
  type GraphicFontRole,
  type GraphicTemplateSpec,
  MOTION_GRAPHIC_FIELD_MAX_CHARS,
  MOTION_GRAPHIC_MIN_SEC,
  STUDIO_EDIT_LIMITS,
  type StudioMotionGraphic,
  type TextLayerFontFamily,
  findMotionGraphicTemplate,
  motionGraphicTemplateDurationSec,
} from "@narriflow/validators";

/**
 * Motion Graphic edits the Studio makes (motion-graphics spec 2.9), as pure functions of the graphic
 * list. Times are edited-timeline seconds; every result keeps a graphic inside the clip and at least
 * `MOTION_GRAPHIC_MIN_SEC` long (shorter only when the clip itself is).
 */

/** `studioEditsSchema.motionGraphics`'s cap; past it the document cannot save. */
export const MAX_MOTION_GRAPHICS = STUDIO_EDIT_LIMITS.motionGraphics;

/** The uniform scale range the schema accepts. */
export const MOTION_GRAPHIC_SCALE = { min: 0.3, max: 2.5 } as const;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** The shortest a graphic can be on a clip this long: 1 s, or the whole clip when it is shorter. */
function minDuration(clipDurationSec: number): number {
  return Math.min(MOTION_GRAPHIC_MIN_SEC, clipDurationSec);
}

/**
 * Where a new graphic goes: from the playhead for `durationSec`, cut at the clip's end. When less
 * than 1 s would remain, it starts earlier so its whole duration fits before the end. Null on a clip
 * with no duration.
 */
export function motionGraphicInsertTiming(playheadSec: number, durationSec: number, clipDurationSec: number): { startSec: number; endSec: number } | null {
  const clip = Math.max(0, clipDurationSec);
  if (!(clip > 0)) return null;
  const length = clamp(durationSec, minDuration(clip), clip);
  const start = clamp(Number.isFinite(playheadSec) ? playheadSec : 0, 0, clip);
  if (clip - start >= minDuration(clip)) return { startSec: start, endSec: Math.min(clip, start + length) };
  return { startSec: clip - length, endSec: clip };
}

/**
 * A new graphic of `template` at the playhead, placed where the template wants it. Fields, fonts and
 * colours start empty: `resolveMotionGraphic` fills every missing value from the template's defaults.
 */
export function newMotionGraphic(input: { id: string; template: GraphicTemplateSpec; playheadSec: number; clipDurationSec: number }): StudioMotionGraphic | null {
  const timing = motionGraphicInsertTiming(input.playheadSec, motionGraphicTemplateDurationSec(input.template), input.clipDurationSec);
  if (!timing) return null;
  const { defaults } = input.template;
  return {
    id: input.id,
    templateId: input.template.id,
    ...timing,
    centerX: clamp(defaults.centerX, 0, 100),
    centerY: clamp(defaults.centerY, 0, 100),
    scale: clamp(defaults.scale ?? 1, MOTION_GRAPHIC_SCALE.min, MOTION_GRAPHIC_SCALE.max),
    hideCaptions: false,
    fields: {},
    images: {},
    fonts: {},
    colours: {},
  };
}

/** A horizontal band of the canvas, percent of its height (0 = top). */
export interface CanvasBand {
  readonly top: number;
  readonly bottom: number;
}

/** What the caption band reads of a planned caption cue. */
export type CaptionBandLayer = Pick<CompositionCaptionVisualLayer, "activeRange" | "anchor" | "preset" | "block" | "scene">;

/**
 * Line height of one caption row in em of the preset's `fontSize`, with room for its entrance pop:
 * a classic line, a Dynamic Style row (hero rows are drawn larger) and a Scene Style row.
 */
const CAPTION_ROW_EM = { classic: 1.3, dynamic: 1.5, scene: 1.6 } as const;

/**
 * Where the captions are drawn while any of `ranges` (composition seconds) plays: the union of the
 * planned cues shown then, each estimated from its preset (rows × row height of `fontSize` canvas px,
 * plus its strokes and plate) about its anchor line. Null when no cue shows.
 */
export function captionBandDuring(layers: readonly CaptionBandLayer[], ranges: readonly { readonly startSec: number; readonly endSec: number }[], canvasHeight: number): CanvasBand | null {
  let band: CanvasBand | null = null;
  for (const layer of layers) {
    if (!ranges.some((range) => layer.activeRange.startSec < range.endSec && range.startSec < layer.activeRange.endSec)) continue;
    const { preset } = layer;
    const kind = preset.scene ? "scene" : preset.dynamic ? "dynamic" : "classic";
    const rows = layer.block ? Math.max(1, layer.block.rows.length) : kind === "classic" ? 1 : 2;
    const strokes = preset.outlineWidth + (preset.outerOutlineWidth ?? 0);
    const plate = preset.backgroundColor ? 0.3 * preset.fontSize : 0;
    const half = (rows * CAPTION_ROW_EM[kind] * preset.fontSize) / 2 + strokes + plate;
    const centre = (layer.anchor.yPct / 100) * canvasHeight;
    const top = ((centre - half) / canvasHeight) * 100;
    const bottom = ((centre + half) / canvasHeight) * 100;
    band = band ? { top: Math.min(band.top, top), bottom: Math.max(band.bottom, bottom) } : { top, bottom };
  }
  return band;
}

/** Air between an inserted graphic and the caption band, percent of the canvas height. */
export const MOTION_GRAPHIC_CAPTION_GAP_PCT = 1.5;

/**
 * Where a new graphic's centre goes on the vertical axis (percent of the canvas height), given its
 * rest box at the template's default centre. The default when that box is inside the safe band and
 * clear of the captions (with `gapPct` of air); else the nearest centre that does both, sitting just
 * above or just below the captions (or pulled into the safe band where that clears them); else, when
 * nothing does both, the nearest centre inside the safe band. A box taller than the safe band is
 * centred on it. The user can drag the graphic anywhere afterwards.
 */
export function motionGraphicInsertPlacement(input: {
  readonly defaultCenterY: number;
  readonly box: CanvasBand;
  readonly captions: CanvasBand | null;
  readonly safe: CanvasBand;
  readonly gapPct?: number;
}): number {
  const { defaultCenterY, box, captions, safe } = input;
  const gap = input.gapPct ?? MOTION_GRAPHIC_CAPTION_GAP_PCT;
  const EPS = 1e-6;
  const height = box.bottom - box.top;
  const above = defaultCenterY - box.top;
  const topAt = (centerY: number) => centerY - above;
  const inSafe = (centerY: number) => topAt(centerY) >= safe.top - EPS && topAt(centerY) + height <= safe.bottom + EPS;
  const clear = (centerY: number) => !captions || topAt(centerY) + height <= captions.top - gap + EPS || topAt(centerY) >= captions.bottom + gap - EPS;
  const intoSafe = (centerY: number) => {
    const room = safe.bottom - safe.top - height;
    const top = room <= 0 ? safe.top + room / 2 : clamp(topAt(centerY), safe.top, safe.bottom - height);
    return top + above;
  };
  const settle = (centerY: number) => Math.round(clamp(centerY, 0, 100) * 100) / 100;
  if (inSafe(defaultCenterY) && clear(defaultCenterY)) return settle(defaultCenterY);
  const candidates = [intoSafe(defaultCenterY)];
  if (captions) candidates.push(captions.top - gap - height + above, captions.bottom + gap + above);
  const fits = candidates.filter((centerY) => inSafe(centerY) && clear(centerY));
  if (fits.length === 0) return settle(intoSafe(defaultCenterY));
  return settle(fits.reduce((best, centerY) => (Math.abs(centerY - defaultCenterY) < Math.abs(best - defaultCenterY) ? centerY : best)));
}

/**
 * A copy of `graphic`: right after it when its whole length fits before the clip's end, else at the
 * same time (the timeline stacks it on another row).
 */
export function duplicateMotionGraphic(graphic: StudioMotionGraphic, id: string, clipDurationSec: number): StudioMotionGraphic {
  const length = graphic.endSec - graphic.startSec;
  const fitsAfter = graphic.endSec + length <= clipDurationSec;
  return {
    ...graphic,
    id,
    startSec: fitsAfter ? graphic.endSec : graphic.startSec,
    endSec: fitsAfter ? graphic.endSec + length : graphic.endSec,
  };
}

/** Every graphic but `id`. */
export function removeMotionGraphic(graphics: readonly StudioMotionGraphic[], id: string): StudioMotionGraphic[] {
  return graphics.filter((graphic) => graphic.id !== id);
}

/** The selection after removing `removedId`: cleared when it was the selected graphic. */
export function selectionAfterRemove(selectedId: string | null, removedId: string): string | null {
  return selectedId === removedId ? null : selectedId;
}

/** A timeline gesture: move the whole block to start at `startSec`, or drag one end to `sec`. */
export type MotionGraphicRetime = { kind: "move"; startSec: number } | { kind: "start"; sec: number } | { kind: "end"; sec: number };

/**
 * The graphic's times after a move or trim. A move keeps its length and stays inside the clip; a
 * trim keeps the other end and at least 1 s (the clip's length when shorter).
 */
export function retimeMotionGraphic(graphic: Pick<StudioMotionGraphic, "startSec" | "endSec">, change: MotionGraphicRetime, clipDurationSec: number): { startSec: number; endSec: number } {
  const clip = Math.max(0, clipDurationSec);
  const min = minDuration(clip);
  const length = clamp(graphic.endSec - graphic.startSec, min, clip);
  switch (change.kind) {
    case "move": {
      const startSec = clamp(change.startSec, 0, clip - length);
      return { startSec, endSec: startSec + length };
    }
    case "start": {
      const endSec = clamp(graphic.endSec, min, clip);
      return { startSec: clamp(change.sec, 0, endSec - min), endSec };
    }
    case "end": {
      const startSec = clamp(graphic.startSec, 0, clip - min);
      return { startSec, endSec: clamp(change.sec, startSec + min, clip) };
    }
  }
}

/** What the settings and canvas change on one graphic. Times go through `retimeMotionGraphic`. */
export type MotionGraphicPatch = Partial<Pick<StudioMotionGraphic, "centerX" | "centerY" | "scale" | "hideCaptions">>;

/** The graphics with one changed; position and scale are kept in the schema's range. */
export function patchMotionGraphic(graphics: readonly StudioMotionGraphic[], id: string, patch: MotionGraphicPatch): StudioMotionGraphic[] {
  const bounded: MotionGraphicPatch = { ...patch };
  if (bounded.centerX !== undefined) bounded.centerX = clamp(bounded.centerX, 0, 100);
  if (bounded.centerY !== undefined) bounded.centerY = clamp(bounded.centerY, 0, 100);
  if (bounded.scale !== undefined) bounded.scale = clamp(bounded.scale, MOTION_GRAPHIC_SCALE.min, MOTION_GRAPHIC_SCALE.max);
  return graphics.map((graphic) => (graphic.id === id ? { ...graphic, ...bounded } : graphic));
}

/** The graphics with one's times set (already clamped by `retimeMotionGraphic`). */
export function setMotionGraphicTimes(graphics: readonly StudioMotionGraphic[], id: string, times: { startSec: number; endSec: number }): StudioMotionGraphic[] {
  return graphics.map((graphic) => (graphic.id === id ? { ...graphic, ...times } : graphic));
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * Field text as it can be stored: at most `maxGraphemes` graphemes (the field's `maxChars`, what the
 * panel counts) and at most `MOTION_GRAPHIC_FIELD_MAX_CHARS` UTF-16 units (the schema's bound, which a
 * joined emoji reaches long before its grapheme count does), never cut inside a grapheme. `cut` says
 * text was dropped, so the panel can say so instead of losing it silently.
 */
export function fitMotionGraphicFieldText(text: string, maxGraphemes: number = MOTION_GRAPHIC_FIELD_MAX_CHARS): { text: string; cut: boolean } {
  let count = 0;
  let end = 0;
  for (const { index, segment } of graphemes.segment(text)) {
    if (count === maxGraphemes || index + segment.length > MOTION_GRAPHIC_FIELD_MAX_CHARS) return { text: text.slice(0, end), cut: true };
    count += 1;
    end = index + segment.length;
  }
  return { text, cut: false };
}

/** Graphemes in `text`, as the panel's count shows them. */
export function graphemeCount(text: string): number {
  let count = 0;
  for (const _ of graphemes.segment(text)) count += 1;
  return count;
}

/** The graphics with one content field set. */
export function setMotionGraphicField(graphics: readonly StudioMotionGraphic[], id: string, key: string, value: string): StudioMotionGraphic[] {
  return graphics.map((graphic) => (graphic.id === id ? { ...graphic, fields: { ...graphic.fields, [key]: value } } : graphic));
}

/** The graphics with one font slot set. */
export function setMotionGraphicFont(graphics: readonly StudioMotionGraphic[], id: string, role: GraphicFontRole, family: TextLayerFontFamily): StudioMotionGraphic[] {
  return graphics.map((graphic) => (graphic.id === id ? { ...graphic, fonts: { ...graphic.fonts, [role]: family } } : graphic));
}

/** The graphics with one colour slot set (`#RRGGBB`, upper case like the catalogue's defaults). */
export function setMotionGraphicColour(graphics: readonly StudioMotionGraphic[], id: string, key: string, hex: string): StudioMotionGraphic[] {
  return graphics.map((graphic) => (graphic.id === id ? { ...graphic, colours: { ...graphic.colours, [key]: hex.toUpperCase() } } : graphic));
}

/** One arrow-key nudge, percent of the canvas; Shift moves ten times as far. */
export const MOTION_GRAPHIC_NUDGE_PCT = 0.5;

const NUDGE_ARROWS: Readonly<Record<string, readonly [number, number]>> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

/** How far an arrow key moves a graphic (`[dx, dy]`, percent of the canvas); null for any other key or a modified arrow. */
export function motionGraphicNudgeStep(event: Pick<KeyboardEvent, "key" | "shiftKey" | "ctrlKey" | "metaKey" | "altKey">): readonly [number, number] | null {
  const arrow = NUDGE_ARROWS[event.key];
  if (!arrow || event.ctrlKey || event.metaKey || event.altKey) return null;
  const step = MOTION_GRAPHIC_NUDGE_PCT * (event.shiftKey ? 10 : 1);
  return [arrow[0] * step, arrow[1] * step];
}

/** The graphics with one moved by `[dx, dy]` percent (kept on the canvas, rounded like a drag). */
export function nudgeMotionGraphic(graphics: readonly StudioMotionGraphic[], id: string, [dx, dy]: readonly [number, number]): StudioMotionGraphic[] {
  const graphic = graphics.find((candidate) => candidate.id === id);
  if (!graphic) return [...graphics];
  const round = (value: number) => Math.round(value * 100) / 100;
  return patchMotionGraphic(graphics, id, { centerX: round(graphic.centerX + dx), centerY: round(graphic.centerY + dy) });
}

/**
 * Whether a graphic is drawn at `playheadSec` (the composition clock), so the arrow keys move it: its
 * template is in the catalogue (the plan skips an unknown one, so nothing is drawn) and the playhead is
 * inside one of its composite ranges (`baseEditedRangeToComposite`, which leaves out inserted scenes).
 */
export function motionGraphicOnScreen(graphic: Pick<StudioMotionGraphic, "templateId"> | undefined, compositeRanges: readonly { readonly startSec: number; readonly endSec: number }[], playheadSec: number): boolean {
  if (!graphic || !findMotionGraphicTemplate(graphic.templateId)) return false;
  return compositeRanges.some((range) => playheadSec >= range.startSec && playheadSec < range.endSec);
}

/**
 * The open burst of arrow-key nudges: one undo step per burst. A burst belongs to one graphic and
 * ends (`endCoalesce`) when the arrow is released, the selection moves to another graphic or to
 * nothing, the window loses focus, or the Studio unmounts, so nudges of two graphics, or two bursts
 * of one graphic, never merge.
 */
export function createNudgeBurst(endCoalesce: () => void) {
  let open: string | null = null;
  const end = () => {
    if (open === null) return;
    open = null;
    endCoalesce();
  };
  return {
    /** Before a nudge of `id` is written: a burst of another graphic is closed first. */
    begin(id: string) {
      if (open !== null && open !== id) end();
      open = id;
    },
    end,
    /** The selection is now `selectedId`: a burst of any other graphic is closed. */
    follow(selectedId: string | null) {
      if (open !== null && open !== selectedId) end();
    },
  };
}

/**
 * What a Studio shortcut does while a graphic is selected: Delete/Backspace remove it, Escape
 * deselects it, the arrow keys nudge it while it is on screen (`onScreen`; off screen they keep
 * seeking), and D, S and Ctrl/⌘+B are swallowed so they never cut the video under it. Null: the
 * shortcut keeps its usual meaning (play, seek, undo, zoom, …).
 */
export function motionGraphicKeyAction(
  event: Pick<KeyboardEvent, "key" | "shiftKey" | "ctrlKey" | "metaKey" | "altKey">,
  options: { readonly onScreen?: boolean } = {},
): "remove" | "deselect" | "swallow" | "nudge" | null {
  const modified = event.ctrlKey || event.metaKey;
  if (NUDGE_ARROWS[event.key]) return options.onScreen && motionGraphicNudgeStep(event) ? "nudge" : null;
  switch (event.key) {
    case "Delete":
    case "Backspace":
      return "remove";
    case "Escape":
      return "deselect";
    case "d":
    case "D":
    case "s":
    case "S":
      return modified || event.altKey ? null : "swallow";
    case "b":
    case "B":
      return modified ? "swallow" : null;
    default:
      return null;
  }
}
