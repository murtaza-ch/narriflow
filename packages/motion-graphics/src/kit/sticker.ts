import type { PathCmd, ShapePiece, Track } from "@narriflow/caption-scene";

/**
 * A die-cut sticker (Doodles' cutouts): authored interior layers on an authored outer silhouette, drawn back to front as an
 * optional hard offset (the silhouette moved by a fixed offset), the opaque paper border (the silhouette filled in `paper`),
 * then each interior layer. The silhouette is authored with its border margin already around the art; nothing is offset or
 * unioned at runtime.
 *
 * Every piece shares one track and one pivot: paths are local px about the sticker's pivot (0, 0), and the track's `x`/`y`
 * place that pivot. So a pop, a slap or a rock (`withHoldMotion` "rock") moves the whole drawing as one, without group
 * opacity: the track must keep every piece fully opaque (pop and shrink by scale, as `popOpaque`/`shrinkOpaque` do).
 * Each piece takes its own z, `z` upwards, so a layer's stroke always paints over the layers below it.
 */

export interface StickerLayer {
  /** Local px about the sticker's pivot. */
  readonly path: readonly PathCmd[];
  readonly fill?: string;
  readonly stroke?: { readonly widthPx: number; readonly colour: string };
}

export interface StickerInput {
  /** Id prefix: pieces are `<id>:offset`, `<id>:paper`, `<id>:0`, `<id>:1`, … */
  readonly id: string;
  /** The offset's z (or the paper's, without one); each later piece takes the next z. */
  readonly z: number;
  readonly fromMs: number;
  readonly toMs: number;
  /** The shared track: `x`/`y` are the pivot in canvas px; scale and rotation act about it. Opacity, if any, stays 1. */
  readonly track: Track;
  /** The outer outline, border margin included, local px about the pivot. */
  readonly silhouette: readonly PathCmd[];
  /** The border colour (white paper by default in the catalogue). */
  readonly paper: string;
  /** A hard offset copy of the silhouette behind the paper, local px. */
  readonly offset?: { readonly dx: number; readonly dy: number; readonly colour: string };
  /** The art, back to front. */
  readonly layers: readonly StickerLayer[];
}

/** Moves a path by (dx, dy). */
export function translatePath(path: readonly PathCmd[], dx: number, dy: number): PathCmd[] {
  return path.map((command): PathCmd => {
    switch (command[0]) {
      case "Z":
        return command;
      case "C":
        return ["C", command[1] + dx, command[2] + dy, command[3] + dx, command[4] + dy, command[5] + dx, command[6] + dy];
      default:
        return [command[0], command[1] + dx, command[2] + dy];
    }
  });
}

/** The sticker's pieces, back to front: offset (if any), paper, then each layer. */
export function stickerPieces(input: StickerInput): ShapePiece[] {
  if (input.track.o?.some((frame) => frame[1] !== 1)) throw new Error(`sticker ${input.id}: its layers overlap, so it never fades; pop and shrink it by scale`);
  const base = { fromMs: input.fromMs, toMs: input.toMs, track: input.track } as const;
  const pieces: ShapePiece[] = [];
  const add = (id: string, path: readonly PathCmd[], fill?: string, stroke?: StickerLayer["stroke"]) => {
    pieces.push({
      kind: "shape",
      id: `${input.id}:${id}`,
      z: input.z + pieces.length,
      ...base,
      path,
      ...(fill !== undefined ? { fill: { colour: fill } } : {}),
      ...(stroke ? { stroke: { widthPx: stroke.widthPx, colour: stroke.colour } } : {}),
    });
  };
  if (input.offset) add("offset", translatePath(input.silhouette, input.offset.dx, input.offset.dy), input.offset.colour);
  add("paper", input.silhouette, input.paper);
  for (const [index, layer] of input.layers.entries()) add(String(index), layer.path, layer.fill, layer.stroke);
  return pieces;
}
