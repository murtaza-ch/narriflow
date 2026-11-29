import { type PathCmd, roundedRectPath, type Shadow, type ShapePiece, type Track } from "@narriflow/caption-scene";

/**
 * Panels: rounded plates, speech tails and their soft shadow. A panel is always ONE path piece
 * (the engine has no group opacity, so a fading container must not be built from overlapping
 * translucent parts): a tail is wound the same way as the plate, so the union fills once.
 */

/** Which bottom corner a speech tail hangs from. */
export type TailSide = "bottom-left" | "bottom-right";

export interface Tail {
  readonly side: TailSide;
  /** From the plate's side edge to the tail's inner base corner, px. */
  readonly inset: number;
  readonly width: number;
  readonly height: number;
}

/**
 * A rounded plate `width` × `height` centred on (0, 0), with an optional tail under it. The tail is a
 * triangle whose base overlaps the plate by its corner radius; its tip points down and outwards.
 */
export function panelPath(width: number, height: number, radius: number, tail?: Tail): PathCmd[] {
  const plate = roundedRectPath(-width / 2, -height / 2, width, height, radius);
  if (!tail) return plate;
  const bottom = height / 2;
  const overlap = Math.min(radius, height / 2);
  const sign = tail.side === "bottom-left" ? 1 : -1;
  const edge = (sign * -width) / 2;
  const inner = edge + sign * (tail.inset + tail.width);
  const outer = edge + sign * tail.inset;
  // Both plate and tail run clockwise on screen (top-left, top-right, bottom-right, bottom-left).
  const points: [number, number][] = sign === 1
    ? [[outer, bottom - overlap], [inner, bottom - overlap], [outer - tail.width * 0.18, bottom + tail.height]]
    : [[inner, bottom - overlap], [outer, bottom - overlap], [outer + tail.width * 0.18, bottom + tail.height]];
  return [...plate, ["M", points[0]![0], points[0]![1]], ["L", points[1]![0], points[1]![1]], ["L", points[2]![0], points[2]![1]], ["Z"]];
}

/** The tip of a panel's tail, relative to the panel's centre. */
export function tailTip(width: number, height: number, tail: Tail): { x: number; y: number } {
  const sign = tail.side === "bottom-left" ? 1 : -1;
  const outer = (sign * -width) / 2 + sign * tail.inset;
  return { x: outer - sign * tail.width * 0.18, y: height / 2 + tail.height };
}

/** A soft, low shadow under a lifted card, in design units `u`. One blurred layer. */
export const softShadow = (u: number, alpha = 0.22, colour = "#000000"): Shadow => ({ dx: 0, dy: 14 * u, blur: 26 * u, colour, alpha });

export interface PanelOptions {
  readonly id: string;
  readonly z: number;
  readonly fromMs: number;
  readonly toMs: number;
  readonly width: number;
  readonly height: number;
  readonly radius: number;
  readonly fill: string;
  readonly tail?: Tail;
  readonly shadow?: Shadow;
  /** The panel's centre rests at the track's pivot unless `origin` moves the pivot. */
  readonly track: Track;
  readonly origin?: { dx: number; dy: number };
}

/** A panel piece: path centred on its anchor point. */
export function panel(options: PanelOptions): ShapePiece {
  return {
    id: options.id,
    kind: "shape",
    z: options.z,
    fromMs: options.fromMs,
    toMs: options.toMs,
    track: options.track,
    ...(options.origin ? { origin: options.origin } : {}),
    path: panelPath(options.width, options.height, options.radius, options.tail),
    fill: { colour: options.fill },
    ...(options.shadow ? { shadows: [options.shadow] } : {}),
  };
}
