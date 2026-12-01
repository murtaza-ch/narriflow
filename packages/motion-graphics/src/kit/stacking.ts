import { comparePaintOrder, evaluatePiece, type Measure, paintDrawn, paintLayerAlphas, paintLayerBlur, paintLayers, paintOrderKey, type PathCmd, type Piece, type PiecePose, SCENE_PERSPECTIVE_PX } from "@narriflow/caption-scene";

/**
 * The no-stacked-translucency rule (spec 2.7: "no group opacity in the engine; never overlap
 * semi-transparent pieces"), in exact geometry that mirrors the two renderers (the worker's
 * `sceneEvents` in apps/media/src/caption-scene-ass.ts and the Studio's caption-scene-painter.tsx).
 * Every family is checked with it at every 60 fps instant (conformance.test.ts).
 *
 * PAINT LAYERS, ORDER AND ALPHA come from the shared paint plan (`@narriflow/caption-scene` paint-plan.ts), which
 * both renderers paint (the Studio mirrors libass since motion graphics ticket 11). A piece draws when `paintDrawn`
 * says so (opacity > 0.002, |sx|, |sy| ≥ 1e-4, no empty or reversed rectangular clip). It paints each shadow, then a
 * shape's fill and stroke, or a text piece's one main layer; layers are painted by `z × 10 + sub-layer` (shadow
 * 0..4, fill 5, stroke 6), then piece order, then layer order.
 *
 * A layer is PARTLY TRANSPARENT when any part of it (`paintLayerAlphas`: glyph or shape fill, outline) times the
 * piece's opacity is strictly between 0.02 and 0.98. A shape's shadow carries its fill's alpha (its stroke's without
 * a fill); a text shadow's glyphs carry `fillAlpha`.
 *
 * EXTENT, as convex polygons in canvas px. Local geometry, relative to the piece's anchor:
 * - shape fill: the convex hull of each subpath's control points (a Bézier lies inside its control
 *   hull);
 * - shape stroke (and the shadow of a shape with no fill): the stroke band, each line segment a
 *   rectangle grown by width/2 on every side, each curve its control hull grown by width/2;
 * - text: the measured advance widened by 0.35 em on each side, from the measured ink top to the
 *   ink bottom with 0.1 em more on each side, grown by the outline width (an em-based bound on
 *   italic and swash overhang and on marks with no advance);
 * - a shadow: the same as the layer it copies, moved by its offset in local px.
 * The pose then maps it exactly as both renderers do (scale, shear X, Z rotation about the pivot,
 * `origin` included). A piece turned in 3D (`rx`/`ry`) is bounded conservatively by a square about the
 * pivot reaching the farthest point magnified by the perspective. The polygon then grows by three
 * times the layer's blur sigma (`hypot(track blur, shadow blur)`, canvas px), and is finally cut by
 * the piece's clip when that clip is an axis-aligned canvas rectangle (a rounded or inverse clip is
 * ignored, which only enlarges the extent).
 *
 * THE RULE: two partly transparent layers of DIFFERENT pieces may not overlap, the overlap being the
 * exact intersection of their convex polygons with an area above 1 px² (so extents that only touch
 * pass), unless one OPAQUE COVER lies between them in the paint order and contains the whole
 * overlap. A cover is a shape's fill layer with `o × fill.alpha ≥ 0.98`, no blur, no clip and no 3D
 * turn; containment is exact against its path flattened at 24 chords per curve (nonzero rule, so
 * rounded corners and holes count): every vertex of the overlap, shrunk 0.25 px, lies inside the
 * fill and no edge of the fill crosses it. A piece's own layers never conflict with each other.
 *
 * In practice: fade a container in before anything lands on it and out after its content has gone;
 * fade a backing and its foreground in turn (`layeredTracks`); content may fade freely on top of an
 * opaque card, which covers the card's own shadow; a piece that crosses a card's edge (a badge on a
 * corner) must not fade while it overlaps the card's shadow (pop it by scale instead) and must not
 * cast a shadow of its own there.
 */

type Point = readonly [number, number];
type Polygon = readonly Point[];

const TRANSLUCENT = { low: 0.02, high: 0.98 } as const;
const OPAQUE = 0.98;
const TEXT_PAD = { x: 0.35, y: 0.1 } as const;
const COVER_CHORDS = 24;
const SHRINK = 0.25;

// ─── Convex geometry ────────────────────────────────────────────────────────

const cross = (o: Point, a: Point, b: Point) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

/** Convex hull, counter-clockwise in the maths sense (positive signed area). */
function hull(points: readonly Point[]): Polygon {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (sorted.length < 3) return sorted;
  const lower: Point[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Point[] = [];
  for (let at = sorted.length - 1; at >= 0; at--) {
    const p = sorted[at]!;
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) upper.pop();
    upper.push(p);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

function area(polygon: Polygon): number {
  let sum = 0;
  for (let at = 0; at < polygon.length; at++) {
    const a = polygon[at]!;
    const b = polygon[(at + 1) % polygon.length]!;
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return sum / 2;
}

/** `subject` clipped to the convex `clip` (both counter-clockwise): Sutherland–Hodgman. */
function intersectConvex(subject: Polygon, clip: Polygon): Polygon {
  let output: Point[] = [...subject];
  for (let at = 0; at < clip.length && output.length > 0; at++) {
    const a = clip[at]!;
    const b = clip[(at + 1) % clip.length]!;
    const input = output;
    output = [];
    const inside = (p: Point) => cross(a, b, p) >= 0;
    const meet = (p: Point, q: Point): Point => {
      const dp = cross(a, b, p);
      const dq = cross(a, b, q);
      const s = dp / (dp - dq);
      return [p[0] + (q[0] - p[0]) * s, p[1] + (q[1] - p[1]) * s];
    };
    for (let k = 0; k < input.length; k++) {
      const p = input[k]!;
      const q = input[(k + 1) % input.length]!;
      if (inside(q)) {
        if (!inside(p)) output.push(meet(p, q));
        output.push(q);
      } else if (inside(p)) output.push(meet(p, q));
    }
  }
  return output;
}

/** Minkowski sum with a square of half-side `r` (contains the disc of radius `r`). */
const grow = (polygon: Polygon, r: number): Polygon =>
  r <= 0 ? polygon : hull(polygon.flatMap(([x, y]) => [[x - r, y - r], [x + r, y - r], [x + r, y + r], [x - r, y + r]] as Point[]));

const rectangle = (x1: number, y1: number, x2: number, y2: number): Polygon => [[x1, y1], [x2, y1], [x2, y2], [x1, y2]];

// ─── Local layer geometry ───────────────────────────────────────────────────

/** Every subpath's control points (`M` starts a new one). */
function subpaths(path: readonly PathCmd[]): { points: Point[]; commands: PathCmd[] }[] {
  const out: { points: Point[]; commands: PathCmd[] }[] = [];
  for (const command of path) {
    if (command[0] === "M") out.push({ points: [[command[1], command[2]]], commands: [command] });
    else if (out.length > 0) {
      const current = out[out.length - 1]!;
      current.commands.push(command);
      if (command[0] === "L") current.points.push([command[1], command[2]]);
      else if (command[0] === "C") current.points.push([command[1], command[2]], [command[3], command[4]], [command[5], command[6]]);
    }
  }
  return out;
}

const fillPolygons = (path: readonly PathCmd[]): Polygon[] => subpaths(path).map((sub) => hull(sub.points)).filter((polygon) => polygon.length >= 3);

/** The stroke band: each segment (closing ones included) a capsule-bounding rectangle, each curve its grown control hull. */
function strokePolygons(path: readonly PathCmd[], width: number): Polygon[] {
  const half = width / 2;
  const out: Polygon[] = [];
  for (const sub of subpaths(path)) {
    const start = sub.points[0]!;
    let at: Point = start;
    for (const command of sub.commands.slice(1)) {
      if (command[0] === "C") {
        out.push(grow(hull([at, [command[1], command[2]], [command[3], command[4]], [command[5], command[6]]]), half));
        at = [command[5], command[6]];
        continue;
      }
      const to: Point = command[0] === "L" ? [command[1], command[2]] : start;
      const length = Math.hypot(to[0] - at[0], to[1] - at[1]);
      if (length === 0) out.push(rectangle(at[0] - half, at[1] - half, at[0] + half, at[1] + half));
      else {
        const ux = ((to[0] - at[0]) / length) * half;
        const uy = ((to[1] - at[1]) / length) * half;
        out.push(hull([[at[0] - ux - uy, at[1] - uy + ux], [at[0] - ux + uy, at[1] - uy - ux], [to[0] + ux + uy, to[1] + uy - ux], [to[0] + ux - uy, to[1] + uy + ux]]));
      }
      at = to;
    }
  }
  return out;
}

function textBox(piece: Extract<Piece, { kind: "text" }>, measure: Measure): Polygon {
  const m = piece.upload ? measure(piece.text, piece.face, piece.sizePx, piece.letterSpacingEm, piece.upload) : measure(piece.text, piece.face, piece.sizePx, piece.letterSpacingEm);
  const left = piece.anchor === "baseline-center" ? -m.advance / 2 : 0;
  const size = piece.sizePx;
  const outline = piece.stroke?.widthPx ?? 0;
  return rectangle(
    left - TEXT_PAD.x * size - outline,
    m.inkTop - TEXT_PAD.y * size - outline,
    left + m.advance + TEXT_PAD.x * size + outline,
    m.inkBottom + TEXT_PAD.y * size + outline,
  );
}

// ─── Pose ───────────────────────────────────────────────────────────────────

/** Local polygons to canvas px with the piece's pose (and the conservative 3D bound). */
function place(polygons: readonly Polygon[], piece: Piece, pose: PiecePose): Polygon[] {
  const origin = piece.origin ?? { dx: 0, dy: 0 };
  const shear = Math.tan((pose.skx * Math.PI) / 180);
  const angle = (pose.rz * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const relative = (p: Point): Point => {
    // CSS order: translate, rotate, skewX, scale (right to left on the point).
    const sx = (p[0] - origin.dx) * pose.sx;
    const sy = (p[1] - origin.dy) * pose.sy;
    const kx = sx + shear * sy;
    return [kx * cos - sy * sin, kx * sin + sy * cos];
  };
  if (pose.rx === 0 && pose.ry === 0) return polygons.map((polygon) => polygon.map((p) => { const [x, y] = relative(p); return [pose.x + x, pose.y + y] as Point; }));
  const reach = Math.max(0, ...polygons.flatMap((polygon) => polygon.map((p) => Math.hypot(...relative(p)))));
  const d = SCENE_PERSPECTIVE_PX;
  const r = reach < d * 0.95 ? (reach * d) / (d - reach) : 1e7;
  return [rectangle(pose.x - r, pose.y - r, pose.x + r, pose.y + r)];
}

// ─── Layers ─────────────────────────────────────────────────────────────────

interface Layer {
  readonly piece: number;
  readonly what: string;
  /** Effective alphas of its parts (glyph or shape fill, outline), times the piece's opacity. */
  readonly alphas: readonly number[];
  /** Its place in the paint order (`paintOrderKey`). */
  readonly order: readonly number[];
  readonly cover: boolean;
  polygons(): Polygon[];
}

const before = (a: readonly number[], b: readonly number[]) => comparePaintOrder(a, b) < 0;

function layersOf(piece: Piece, index: number, t: number, measure: Measure): Layer[] {
  const pose = evaluatePiece(piece, t);
  if (!paintDrawn(pose)) return [];
  const clip = pose.clip;
  const rectClip = clip && !clip.inverse && clip.radius === undefined ? rectangle(Math.min(clip.x1, clip.x2), Math.min(clip.y1, clip.y2), Math.max(clip.x1, clip.x2), Math.max(clip.y1, clip.y2)) : null;
  const shape = piece.kind === "shape" ? piece : null;
  const text = piece.kind === "text" ? piece : null;
  const own = (): Polygon[] => (text ? [textBox(text, measure)] : shape!.fill ? fillPolygons(shape!.path) : strokePolygons(shape!.path, shape!.stroke?.widthPx ?? 0));
  const finish = (local: () => Polygon[], sigma: number) => () => {
    const placed = place(local(), piece, pose).map((polygon) => grow(polygon, 3 * sigma));
    return (rectClip ? placed.map((polygon) => intersectConvex(polygon, rectClip)) : placed).filter((polygon) => polygon.length >= 3 && Math.abs(area(polygon)) > 0);
  };
  if (piece.kind === "image") {
    // One layer: the picture over its window, at the track's opacity (no shadow, stroke, clip or blur).
    const layer = paintLayers(piece)[0]!;
    const window = () => [rectangle(-piece.width / 2, -piece.height / 2, piece.width / 2, piece.height / 2)];
    return [{ piece: index, what: "image", alphas: [pose.o], order: paintOrderKey(piece, index, 0, layer), cover: false, polygons: finish(window, 0) }];
  }
  return paintLayers(piece).flatMap((layer, layerIndex): Layer[] => {
    const { fill, outline } = paintLayerAlphas(piece, layer);
    const alphas = [fill, outline].filter((alpha): alpha is number => alpha !== null).map((alpha) => alpha * pose.o);
    const order = paintOrderKey(piece, index, layerIndex, layer);
    const sigma = paintLayerBlur(piece, layer, pose);
    if (layer.kind === "shadow") {
      const shadow = piece.shadows![layer.shadowIndex!]!;
      const moved = () => own().map((polygon) => polygon.map(([x, y]) => [x + shadow.dx, y + shadow.dy] as Point));
      return [{ piece: index, what: `shadow ${layer.shadowIndex}`, alphas, order, cover: false, polygons: finish(moved, sigma) }];
    }
    if (text) return [{ piece: index, what: "text", alphas, order, cover: false, polygons: finish(own, sigma) }];
    if (layer.kind === "fill") {
      const cover = (alphas[0] ?? 0) >= OPAQUE && pose.blur === 0 && !clip && pose.rx === 0 && pose.ry === 0;
      return [{ piece: index, what: "fill", alphas, order, cover, polygons: finish(() => fillPolygons(shape!.path), sigma) }];
    }
    if (!shape!.stroke || shape!.stroke.widthPx <= 0) return [];
    return [{ piece: index, what: "stroke", alphas, order, cover: false, polygons: finish(() => strokePolygons(shape!.path, shape!.stroke!.widthPx), sigma) }];
  });
}

// ─── Cover containment ──────────────────────────────────────────────────────

/** A shape's fill outline in canvas px, curves flattened. */
function coverRings(piece: Extract<Piece, { kind: "shape" }>, pose: PiecePose): Polygon[] {
  const rings: Point[][] = [];
  for (const sub of subpaths(piece.path)) {
    const ring: Point[] = [];
    let at = sub.points[0]!;
    ring.push(at);
    for (const command of sub.commands.slice(1)) {
      if (command[0] === "L") {
        at = [command[1], command[2]];
        ring.push(at);
      } else if (command[0] === "C") {
        const [, x1, y1, x2, y2, x3, y3] = command;
        for (let step = 1; step <= COVER_CHORDS; step++) {
          const s = step / COVER_CHORDS;
          const r = 1 - s;
          ring.push([r * r * r * at[0] + 3 * r * r * s * x1 + 3 * r * s * s * x2 + s * s * s * x3, r * r * r * at[1] + 3 * r * r * s * y1 + 3 * r * s * s * y2 + s * s * s * y3]);
        }
        at = [x3, y3];
      }
    }
    if (ring.length >= 3) rings.push(ring);
  }
  return place(rings, piece, pose);
}

/**
 * Whether a shape's fill outline covers canvas point (`x`, `y`) at `t`, placed by its pose (clip, opacity
 * and visibility not considered). The text-contrast suite finds the backing behind a text piece with it.
 */
export function shapeOutlineCovers(piece: Extract<Piece, { kind: "shape" }>, t: number, x: number, y: number): boolean {
  return insideRings(coverRings(piece, evaluatePiece(piece, t)), x, y);
}

function insideRings(rings: readonly Polygon[], x: number, y: number): boolean {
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

const strictlyInsideConvex = (polygon: Polygon, p: Point) => polygon.every((a, at) => cross(a, polygon[(at + 1) % polygon.length]!, p) > 0);

/** Segments ab and cd cross at a point interior to both. */
function properCross(a: Point, b: Point, c: Point, d: Point): boolean {
  const d1 = cross(c, d, a);
  const d2 = cross(c, d, b);
  const d3 = cross(a, b, c);
  const d4 = cross(a, b, d);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/** The convex `overlap` lies entirely inside the fill `rings`. */
function contains(rings: readonly Polygon[], overlap: Polygon): boolean {
  const cx = overlap.reduce((sum, p) => sum + p[0], 0) / overlap.length;
  const cy = overlap.reduce((sum, p) => sum + p[1], 0) / overlap.length;
  const shrunk: Polygon = overlap.map(([x, y]) => {
    const length = Math.hypot(x - cx, y - cy);
    return length <= SHRINK ? [cx, cy] : [x - ((x - cx) / length) * SHRINK, y - ((y - cy) / length) * SHRINK];
  });
  if (!shrunk.every(([x, y]) => insideRings(rings, x, y))) return false;
  for (const ring of rings) {
    for (let at = 0; at < ring.length; at++) {
      const a = ring[at]!;
      const b = ring[(at + 1) % ring.length]!;
      if (strictlyInsideConvex(shrunk, a) || strictlyInsideConvex(shrunk, b)) return false;
      for (let k = 0; k < shrunk.length; k++) if (properCross(a, b, shrunk[k]!, shrunk[(k + 1) % shrunk.length]!)) return false;
    }
  }
  return true;
}

// ─── The rule ───────────────────────────────────────────────────────────────

const partlyTransparent = (layer: Layer) => layer.alphas.some((alpha) => alpha > TRANSLUCENT.low && alpha < TRANSLUCENT.high);

/** The first breach of the rule above at instant `t`, described, or null when the pieces comply. */
export function translucentStackAt(pieces: readonly Piece[], t: number, measure: Measure): string | null {
  const layers = pieces.flatMap((piece, index) => layersOf(piece, index, t, measure));
  const translucent = layers.filter(partlyTransparent);
  if (translucent.length < 2) return null;
  const polygons = new Map<Layer, Polygon[]>();
  const polygonsOf = (layer: Layer) => {
    let found = polygons.get(layer);
    if (!found) {
      // Counter-clockwise for the clipper.
      found = layer.polygons().map((polygon) => (area(polygon) < 0 ? [...polygon].reverse() : polygon));
      polygons.set(layer, found);
    }
    return found;
  };
  const rings = new Map<Layer, Polygon[]>();
  const ringsOf = (layer: Layer) => {
    let found = rings.get(layer);
    if (!found) {
      const piece = pieces[layer.piece]! as Extract<Piece, { kind: "shape" }>;
      found = coverRings(piece, evaluatePiece(piece, t));
      rings.set(layer, found);
    }
    return found;
  };
  const covers = layers.filter((layer) => layer.cover);
  for (let a = 0; a < translucent.length; a++) {
    for (let b = a + 1; b < translucent.length; b++) {
      const first = translucent[a]!;
      const second = translucent[b]!;
      if (first.piece === second.piece) continue;
      for (const p of polygonsOf(first)) {
        for (const q of polygonsOf(second)) {
          const overlap = intersectConvex(p, q);
          if (overlap.length < 3 || Math.abs(area(overlap)) <= 1) continue;
          const [lower, upper] = before(first.order, second.order) ? [first, second] : [second, first];
          const covered = covers.some((cover) => cover.piece !== upper.piece && before(lower.order, cover.order) && before(cover.order, upper.order) && contains(ringsOf(cover), overlap));
          if (!covered) {
            return `${pieces[lower.piece]!.id} ${lower.what} under ${pieces[upper.piece]!.id} ${upper.what}: both partly transparent over ${Math.round(Math.abs(area(overlap)))} px² with no opaque cover between`;
          }
        }
      }
    }
  }
  return null;
}

// ─── Images topmost ─────────────────────────────────────────────────────────

/**
 * The first vector layer at instant `t` that paints over an image of its graphic, described, or null (spec 2.6: images
 * are topmost within their graphic). The worker composites a graphic's images over every vector layer of it (FFmpeg
 * `overlay` after the graphic's `ass=` run); the Studio paints the shared paint plan, where an image is sub-layer 7 of
 * its z. They agree exactly when no vector layer later than an image in the paint order (`paintOrderKey`: a higher z,
 * whatever its sub-layer) overlaps it. Extents are the painted polygons above (shadows and blur included), overlap
 * > 1 px². Pass one graphic's pieces: a later graphic covers an earlier one's images in both renderers.
 */
export function imageOverdrawAt(pieces: readonly Piece[], t: number, measure: Measure): string | null {
  const layers = pieces.flatMap((piece, index) => layersOf(piece, index, t, measure));
  const normalised = new Map<Layer, Polygon[]>();
  const polygonsOf = (layer: Layer) => {
    let found = normalised.get(layer);
    if (!found) {
      found = layer.polygons().map((polygon) => (area(polygon) < 0 ? [...polygon].reverse() : polygon));
      normalised.set(layer, found);
    }
    return found;
  };
  for (const image of layers) {
    if (pieces[image.piece]!.kind !== "image") continue;
    for (const other of layers) {
      if (pieces[other.piece]!.kind === "image" || !before(image.order, other.order)) continue;
      const overlaps = polygonsOf(other).some((p) => polygonsOf(image).some((q) => {
        const overlap = intersectConvex(p, q);
        return overlap.length >= 3 && Math.abs(area(overlap)) > 1;
      }));
      if (overlaps) return `${pieces[other.piece]!.id} ${other.what} paints over the image ${pieces[image.piece]!.id}: images are topmost in their graphic (the export composites them over every vector layer)`;
    }
  }
  return null;
}

