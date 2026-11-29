import type { ShapePiece, Track } from "@narriflow/caption-scene";
import type { ResolvedGraphicField } from "@narriflow/validators";
import { icon } from "./icons";
import { type Beat, fadeFrames, wipeClip } from "./motion";
import { formatGraphicNumber } from "./number";

/**
 * Star ratings: a row of stars whose fill follows a score, partial stars clipped at the score's
 * fraction. The empty stars are the row's backing; each filled star wipes in over its empty one once
 * that is opaque, and leaves before it, so no two translucent stars ever stack (the engine has no
 * group opacity). The score is authored (a creator's typed rating), never a verified review count.
 */

/** The top of the usual five-star scale. */
export const RATING_MAX = 5;

/** Half the ink width of `icon("star", size)`, as a share of `size`. */
const STAR_HALF_INK = 10 / 24;

/**
 * The score a rating field draws, clamped to `0..max`. A blank field is unset (null: draw no stars);
 * text with no number in it falls back to `fallback`.
 */
export function ratingValue(field: ResolvedGraphicField | undefined, fallback = RATING_MAX, max = RATING_MAX): number | null {
  if (!field || field.text.trim() === "") return null;
  const value = field.number?.value ?? fallback;
  return Math.min(max, Math.max(0, value));
}

/**
 * The readout printed beside the stars. A plain score inside `0..max` reads with at least one decimal
 * ("5" → "5.0", "4.75" stays "4.75"); anything else ("987", "5/5", "4.8 stars") is printed as typed,
 * so a readout never shows a number the creator did not write. Blank or numberless text: "".
 */
export function ratingReadout(field: ResolvedGraphicField | undefined, max = RATING_MAX): string {
  const parsed = field?.number;
  if (!field || !parsed) return "";
  const plain = parsed.prefix.trim() === "" && parsed.suffix.trim() === "";
  if (plain && parsed.value >= 0 && parsed.value <= max) return formatGraphicNumber(parsed.value, Math.min(2, Math.max(1, parsed.decimals)), false);
  return field.text.trim();
}

/** Centres of `count` stars `size` px apart by `gap`, the row starting at `x1`, and the row's width. */
export function starRowLayout(count: number, size: number, gap: number, x1: number, y: number): { centres: { x: number; y: number }[]; width: number } {
  const centres = Array.from({ length: count }, (_, index) => ({ x: x1 + size / 2 + index * (size + gap), y }));
  return { centres, width: count * size + Math.max(0, count - 1) * gap };
}

export interface StarRatingOptions {
  readonly id: string;
  /** z of the empty stars; filled stars draw at `z + 1`. */
  readonly z: number;
  readonly fromMs: number;
  readonly toMs: number;
  /** Rest centres, canvas px, in reading order. */
  readonly centres: readonly { readonly x: number; readonly y: number }[];
  /** Star size, px. */
  readonly size: number;
  /** Score, `0..centres.length`. */
  readonly value: number;
  readonly fill: string;
  readonly empty: string;
  /** Fill from the right (right-to-left layouts): the first centre is then the rightmost star. */
  readonly fromRight?: boolean;
  /** Each star's geometry (pivot at its centre); its opacity is replaced. */
  readonly geometry: (index: number) => Track;
  /** When each empty star fades in. */
  readonly fadeIn: (index: number) => Beat;
  /** When each filled star wipes in; it never starts before its empty star is opaque. */
  readonly fillBeat: (index: number) => Beat;
  /** The way out: filled stars fade over its first half, empty stars over its second. */
  readonly fadeOut: Beat;
  /**
   * Never fade: every star keeps full opacity and enters and leaves by `geometry` alone (`popOpaque`,
   * `shrinkOpaque`), filled stars by their wipe. For a row on a translucent plate, where any fading
   * layer would stack translucency (stacking.ts). `fadeIn` is then unused; fills start before `fadeOut`.
   */
  readonly opaque?: boolean;
}

/** The row's pieces: every empty star, then a filled star (clipped when partial) per scored star. */
export function starRating(options: StarRatingOptions): ShapePiece[] {
  const { size } = options;
  const path = icon("star", size).body;
  const half = STAR_HALF_INK * size;
  const firstHalf: Beat = { startMs: options.fadeOut.startMs, durMs: options.fadeOut.durMs / 2 };
  const secondHalf: Beat = { startMs: options.fadeOut.startMs + options.fadeOut.durMs / 2, durMs: options.fadeOut.durMs / 2 };
  const pieces: ShapePiece[] = [];
  options.centres.forEach((centre, index) => {
    const { o: _o, ...geometry } = options.geometry(index);
    const fadeIn = options.opaque ? { startMs: options.fromMs, durMs: 0 } : options.fadeIn(index);
    pieces.push({
      id: `${options.id}:${index}`,
      kind: "shape",
      z: options.z,
      fromMs: options.fromMs,
      toMs: options.toMs,
      track: options.opaque ? geometry : { ...geometry, o: fadeFrames(fadeIn, secondHalf) },
      path,
      fill: { colour: options.empty },
    });
    const fraction = Math.min(1, Math.max(0, options.value - index));
    if (fraction <= 0) return;
    const wanted = options.fillBeat(index);
    const startMs = Math.max(wanted.startMs, fadeIn.startMs + fadeIn.durMs);
    if (startMs >= firstHalf.startMs) return;
    const beat: Beat = { startMs, durMs: Math.max(1, Math.min(wanted.durMs, firstHalf.startMs - startMs)) };
    // The clip spans the star's ink (and a little more when whole) across, and room to move in y.
    const pad = fraction >= 1 ? size * 0.12 : 0;
    const edge = options.fromRight ? { x1: centre.x + half - fraction * 2 * half - pad, x2: centre.x + half + size * 0.12 } : { x1: centre.x - half - size * 0.12, x2: centre.x - half + fraction * 2 * half + pad };
    const box = { ...edge, y1: centre.y - size * 1.5, y2: centre.y + size * 1.5 };
    pieces.push({
      id: `${options.id}:${index}:fill`,
      kind: "shape",
      z: options.z + 1,
      fromMs: startMs,
      toMs: options.toMs,
      track: options.opaque ? geometry : { ...geometry, o: [[startMs, 1], [firstHalf.startMs, 1], [firstHalf.startMs + firstHalf.durMs, 0]] },
      clip: wipeClip(box, options.fromRight ? "right" : "left", beat, null, "out"),
      path,
      fill: { colour: options.fill },
    });
  });
  return pieces;
}
