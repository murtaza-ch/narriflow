import { type Box, evaluatePiece, type Measure, type PathCmd, type Piece, pieceBounds } from "@narriflow/caption-scene";

/**
 * The no-stacked-translucency rule (spec 2.7: "no group opacity in the engine; never overlap
 * semi-transparent pieces"), as one function every family is checked with.
 *
 * At an instant, every visible piece paints layers, bottom to top: each shadow, then its stroke, then
 * its fill (a text piece's fill is its glyphs). A layer is PARTLY TRANSPARENT when its effective alpha,
 * the piece's opacity track times the layer's own alpha (`shadow.alpha`, `stroke.alpha`, `fill.alpha`
 * or `fillAlpha`), is strictly between 0.02 and 0.98. A shadow with alpha below 1 is therefore always
 * partly transparent, and a piece with `fillAlpha: 0` has no fill layer.
 *
 * A layer's PAINTED EXTENT is the piece's posed bounds (`pieceBounds`: geometry, stroke width, scale,
 * Z rotation and clip), moved by the shadow offset for a shadow, then grown by three times every blur
 * sigma that applies (the shadow's blur and the track's `blur`), which is where a Gaussian's visible
 * reach ends.
 *
 * THE RULE: two partly transparent layers of DIFFERENT pieces may not overlap (intersection area
 * above 1 px², so extents that only touch pass), unless the whole intersection is covered by an
 * OPAQUE COVER painted between them: a fill layer of another shape piece that is at full opacity
 * (track opacity and fill alpha at least 0.98, no blur, no clip, no 3D turn or shear) and contains the
 * intersection (checked on a 7 × 7 grid with the path's own outline, rounded corners included). A
 * piece's own layers never conflict with each other.
 *
 * In practice: fade a container in before anything lands on it and out after its content has gone;
 * fade a backing and its foreground in turn (`layeredTracks`); content may fade freely on top of an
 * opaque card, which covers the card's own shadow; a piece that crosses a card's edge (a badge on a
 * corner) must not fade while it overlaps the card's shadow (pop it by scale instead) and must not
 * cast a shadow of its own there.
 */

const TRANSLUCENT = { low: 0.02, high: 0.98 } as const;
const OPAQUE = 0.98;
const GRID = 7;

interface Layer {
  readonly piece: number;
  /** Paint order: piece order (z, then array index) × 3 + 0 shadow, 1 stroke, 2 fill. */
  readonly order: number;
  readonly what: string;
  readonly alpha: number;
  readonly box: Box;
}

const grow = (box: Box, by: number): Box => ({ x1: box.x1 - by, y1: box.y1 - by, x2: box.x2 + by, y2: box.y2 + by });
const intersect = (a: Box, b: Box): Box | null => {
  const box = { x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1), x2: Math.min(a.x2, b.x2), y2: Math.min(a.y2, b.y2) };
  return (box.x2 - box.x1) * (box.y2 - box.y1) > 1 && box.x2 > box.x1 && box.y2 > box.y1 ? box : null;
};

/** The layers a piece paints at `t`, with their effective alpha and painted extent. */
function layersOf(piece: Piece, index: number, rank: number, t: number, measure: Measure): Layer[] {
  const pose = evaluatePiece(piece, t);
  if (!pose.visible || pose.o <= 0) return [];
  const bounds = pieceBounds(piece, t, measure);
  if (!bounds) return [];
  const blurReach = 3 * pose.blur;
  const layers: Layer[] = [];
  for (const [at, shadow] of (piece.shadows ?? []).entries()) {
    const moved = { x1: bounds.x1 + shadow.dx, y1: bounds.y1 + shadow.dy, x2: bounds.x2 + shadow.dx, y2: bounds.y2 + shadow.dy };
    layers.push({ piece: index, order: rank * 3, what: `shadow ${at}`, alpha: pose.o * shadow.alpha, box: grow(moved, 3 * shadow.blur + blurReach) });
  }
  if (piece.stroke && piece.stroke.widthPx > 0) layers.push({ piece: index, order: rank * 3 + 1, what: "stroke", alpha: pose.o * (piece.stroke.alpha ?? 1), box: grow(bounds, blurReach) });
  const fillAlpha = piece.kind === "text" ? (piece.fillAlpha ?? 1) : piece.fill ? (piece.fill.alpha ?? 1) : 0;
  if (fillAlpha > 0) layers.push({ piece: index, order: rank * 3 + 2, what: "fill", alpha: pose.o * fillAlpha, box: grow(bounds, blurReach) });
  return layers;
}

/** The path's outline in canvas px at `t` (cubics flattened), or null when it cannot cover. */
function coverOutline(piece: Piece, t: number): (readonly [number, number])[][] | null {
  if (piece.kind !== "shape" || !piece.fill || (piece.fill.alpha ?? 1) < OPAQUE || piece.clip) return null;
  const pose = evaluatePiece(piece, t);
  if (!pose.visible || pose.o < OPAQUE || pose.blur > 0 || pose.rx !== 0 || pose.ry !== 0 || pose.skx !== 0) return null;
  const origin = piece.origin ?? { dx: 0, dy: 0 };
  const angle = (pose.rz * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const place = (x: number, y: number) => {
    const lx = (x - origin.dx) * pose.sx;
    const ly = (y - origin.dy) * pose.sy;
    return [pose.x + lx * cos - ly * sin, pose.y + lx * sin + ly * cos] as const;
  };
  const rings: (readonly [number, number])[][] = [];
  let ring: (readonly [number, number])[] = [];
  let last: readonly [number, number] = [0, 0];
  for (const command of piece.path as readonly PathCmd[]) {
    if (command[0] === "M") {
      if (ring.length > 2) rings.push(ring);
      last = [command[1], command[2]];
      ring = [place(...last)];
    } else if (command[0] === "L") {
      last = [command[1], command[2]];
      ring.push(place(...last));
    } else if (command[0] === "C") {
      const [, x1, y1, x2, y2, x3, y3] = command;
      for (let step = 1; step <= 8; step++) {
        const s = step / 8;
        const r = 1 - s;
        ring.push(place(r * r * r * last[0] + 3 * r * r * s * x1 + 3 * r * s * s * x2 + s * s * s * x3, r * r * r * last[1] + 3 * r * r * s * y1 + 3 * r * s * s * y2 + s * s * s * y3));
      }
      last = [x3, y3];
    }
  }
  if (ring.length > 2) rings.push(ring);
  return rings;
}

/** Nonzero winding over every ring (the renderers' fill rule). */
function inside(rings: readonly (readonly (readonly [number, number])[])[], x: number, y: number): boolean {
  let winding = 0;
  for (const ring of rings) {
    for (let at = 0; at < ring.length; at++) {
      const [ax, ay] = ring[at]!;
      const [bx, by] = ring[(at + 1) % ring.length]!;
      const side = (bx - ax) * (y - ay) - (x - ax) * (by - ay);
      if (ay <= y && by > y && side > 0) winding++;
      else if (ay > y && by <= y && side < 0) winding--;
    }
  }
  return winding !== 0;
}

function covers(rings: readonly (readonly (readonly [number, number])[])[], box: Box): boolean {
  for (let i = 0; i < GRID; i++) {
    for (let j = 0; j < GRID; j++) {
      const x = box.x1 + 0.25 + ((box.x2 - box.x1 - 0.5) * i) / (GRID - 1);
      const y = box.y1 + 0.25 + ((box.y2 - box.y1 - 0.5) * j) / (GRID - 1);
      if (!inside(rings, x, y)) return false;
    }
  }
  return true;
}

/**
 * The first breach of the rule above at instant `t`, described, or null when the pieces comply.
 */
export function translucentStackAt(pieces: readonly Piece[], t: number, measure: Measure): string | null {
  const ranks = pieces.map((_, index) => index).sort((a, b) => pieces[a]!.z - pieces[b]!.z || a - b);
  const rankOf = new Map(ranks.map((index, rank) => [index, rank]));
  const layers = pieces.flatMap((piece, index) => layersOf(piece, index, rankOf.get(index)!, t, measure));
  const translucent = layers.filter((layer) => layer.alpha > TRANSLUCENT.low && layer.alpha < TRANSLUCENT.high).sort((a, b) => a.order - b.order);
  if (translucent.length < 2) return null;
  const outlines = new Map<number, ReturnType<typeof coverOutline>>();
  const outline = (index: number) => {
    if (!outlines.has(index)) outlines.set(index, coverOutline(pieces[index]!, t));
    return outlines.get(index)!;
  };
  for (let a = 0; a < translucent.length; a++) {
    for (let b = a + 1; b < translucent.length; b++) {
      const lower = translucent[a]!;
      const upper = translucent[b]!;
      if (lower.piece === upper.piece) continue;
      const overlap = intersect(lower.box, upper.box);
      if (!overlap) continue;
      const covered = ranks.some((index) => {
        const order = rankOf.get(index)! * 3 + 2;
        if (index === upper.piece || order <= lower.order || order >= upper.order) return false;
        const rings = outline(index);
        return rings !== null && covers(rings, overlap);
      });
      if (!covered) return `${pieces[lower.piece]!.id} ${lower.what} (alpha ${lower.alpha.toFixed(2)}) under ${pieces[upper.piece]!.id} ${upper.what} (alpha ${upper.alpha.toFixed(2)})`;
    }
  }
  return null;
}
