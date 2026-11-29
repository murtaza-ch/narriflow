import type { Box, Measure, Piece } from "@narriflow/caption-scene";
import type { ResolvedGraphicField, TextLayerFontFamily, VisualAssetReference } from "@narriflow/validators";

/**
 * The program contract (motion graphics spec 2.2). A family program turns one resolved graphic into
 * Caption Scene pieces in canvas px and clip ms; the Studio paints them with the caption painter and
 * the worker writes them with `sceneEvents`, so preview and export agree (ADR 0021).
 *
 * Programs work in local ids and local z: `buildMotionGraphic` prefixes every id with
 * `mg:<graphicId>:` and lifts every z into the graphic's band, so a program never has to know where it
 * sits in the document.
 */

/** An uploaded image for an image slot. Ticket 10 draws it; until then programs draw the slot's placeholder. */
export type ImageSlotSource = VisualAssetReference;

export interface GraphicBuildInput {
  readonly canvas: { readonly width: number; readonly height: number };
  /** The graphic's centre, canvas px. */
  readonly centerPx: { readonly x: number; readonly y: number };
  /** One design unit, canvas px: `min(width, height) / 1080 × scale`. Programs draw in units of it. */
  readonly u: number;
  /** The graphic's window, clip ms: from inclusive, to exclusive. Every piece stays inside it. */
  readonly fromMs: number;
  readonly toMs: number;
  /** The template's variant: the layout and motion branch inside the family program. */
  readonly variant: string;
  /** Every non-image field of the family, resolved (defaults filled, cut to length, numbers parsed). */
  readonly fields: Readonly<Record<string, ResolvedGraphicField>>;
  /** Every font slot the family declares, resolved. */
  readonly fonts: { readonly title?: TextLayerFontFamily; readonly body?: TextLayerFontFamily };
  /** Every colour slot of the family, `#RRGGBB`. */
  readonly colours: Readonly<Record<string, string>>;
  /** Every image slot of the family; null when nothing is uploaded. */
  readonly images: Readonly<Record<string, ImageSlotSource | null>>;
  readonly measure: Measure;
  /** The clip's language, for the fallback face of a script the requested face lacks. */
  readonly language: string | null;
}

export interface GraphicBuildResult {
  readonly pieces: Piece[];
  /** The graphic's rest bounding box, canvas px: hit area, selection frame and resize handles. */
  readonly box: Box;
}

export interface GraphicProgram {
  readonly family: string;
  /** Local ids, unique within the graphic; local z in `[0, MOTION_GRAPHIC_Z_BAND)`. */
  build(input: GraphicBuildInput): GraphicBuildResult;
}
