import { arcPath, ellipsePath, type PathCmd, polygonPath, roundedRectPath } from "@narriflow/caption-scene";

/**
 * Platform marks and social action glyphs: original simplified vectors (never a platform's own
 * artwork), drawn on a 24-unit grid centred on (0, 0) and scaled to `size` px, like `icons.ts`.
 *
 * Every drawing is ONE filled path in one colour. Details are holes cut with reversed contours,
 * which both renderers fill with the non-zero rule, so a mark fades as one piece (no group opacity)
 * and the surface under it shows through its details: a YouTube badge on a card shows the card in
 * its play triangle.
 */

export type PlatformMark = "youtube" | "x" | "instagram" | "tiktok" | "google" | "linkedin";

export type ActionGlyph = "bell" | "thumb" | "plus" | "repost" | "bookmark" | "play";

const scale = (path: readonly PathCmd[], k: number): PathCmd[] =>
  path.map((command): PathCmd => {
    switch (command[0]) {
      case "Z": return command;
      case "C": return ["C", command[1] * k, command[2] * k, command[3] * k, command[4] * k, command[5] * k, command[6] * k];
      default: return [command[0], command[1] * k, command[2] * k];
    }
  });

/**
 * `path` with every closed contour drawn the other way round: under the non-zero rule a reversed
 * contour inside a filled one is a hole. Open contours are reversed too.
 */
export function reversedPath(path: readonly PathCmd[]): PathCmd[] {
  const out: PathCmd[] = [];
  let contour: PathCmd[] = [];
  const flush = () => {
    if (contour.length === 0) return;
    const closed = contour[contour.length - 1]![0] === "Z";
    const body = closed ? contour.slice(0, -1) : contour;
    // Points in order, each with the command that reached it.
    const points: [number, number][] = [];
    for (const command of body) {
      if (command[0] === "M" || command[0] === "L") points.push([command[1], command[2]]);
      else if (command[0] === "C") points.push([command[5], command[6]]);
    }
    const last = points[points.length - 1]!;
    out.push(["M", last[0], last[1]]);
    for (let index = body.length - 1; index >= 1; index--) {
      const command = body[index]!;
      const previous = points[index - 1]!;
      if (command[0] === "C") out.push(["C", command[3], command[4], command[1], command[2], previous[0], previous[1]]);
      else out.push(["L", previous[0], previous[1]]);
    }
    if (closed) out.push(["Z"]);
    contour = [];
  };
  for (const command of path) {
    if (command[0] === "M") flush();
    contour.push(command);
  }
  flush();
  return out;
}

/** An annulus sector from `fromDeg` to `toDeg` (clockwise on screen, 0 = right). */
function ringSector(outer: number, inner: number, fromDeg: number, toDeg: number): PathCmd[] {
  const outside = arcPath(0, 0, outer, fromDeg, toDeg);
  const inside = arcPath(0, 0, inner, toDeg, fromDeg);
  const [, ix, iy] = inside[0] as readonly ["M", number, number];
  return [...outside, ["L", ix, iy], ...inside.slice(1), ["Z"]];
}

/** A ring: `outer` filled, `inner` cut out (both centred on (cx, cy)). */
const ring = (cx: number, cy: number, outer: number, inner: number): PathCmd[] => [...ellipsePath(cx, cy, outer), ...reversedPath(ellipsePath(cx, cy, inner))];

const MARKS: Readonly<Record<PlatformMark, () => PathCmd[]>> = {
  // A rounded play badge with its triangle cut out.
  youtube: () => [...roundedRectPath(-11.5, -8, 23, 16, 4.6), ...reversedPath(polygonPath([[-3, -4.4], [4.9, 0], [-3, 4.4]]))],
  // Two crossing bars: a broad one falling to the right and a hairline rising to the right.
  x: () => [
    ...polygonPath([[-9, -9.5], [-3.8, -9.5], [9, 9.5], [3.8, 9.5]]),
    ...polygonPath([[6.3, -9.5], [8.7, -9.5], [-6.3, 9.5], [-8.7, 9.5]]),
  ],
  // A rounded square frame, a lens ring and a corner dot.
  instagram: () => [
    ...roundedRectPath(-10, -10, 20, 20, 6),
    ...reversedPath(roundedRectPath(-8, -8, 16, 16, 4.4)),
    ...ring(0, 0, 4.9, 3.1),
    ...ellipsePath(5.1, -5.1, 1.25),
  ],
  // A music note: a hollow head, a stem and a swept flag.
  tiktok: () => [
    ...ring(-3, 4.8, 4.8, 2),
    ["M", 0.2, -10], ["L", 3.4, -10],
    ["C", 3.9, -7, 6, -5.2, 9, -5], ["L", 9, -1.9],
    ["C", 6.8, -1.9, 4.9, -2.6, 3.4, -3.8], ["L", 3.4, 4.8], ["L", 0.2, 4.8], ["Z"],
  ],
  // A thick open ring, its gap at the upper right, with a bar from the centre to the right edge.
  google: () => [...ringSector(10, 6.1, 0, 312), ...polygonPath([[0.4, -2], [9.8, -2], [9.6, 2.4], [0.4, 2.4]])],
  // A rounded square with "in" cut out.
  linkedin: () => [
    ...roundedRectPath(-10, -10, 20, 20, 3.6),
    ...reversedPath(ellipsePath(-5.3, -5.4, 1.75)),
    ...reversedPath(polygonPath([[-6.9, -2.4], [-3.7, -2.4], [-3.7, 6.8], [-6.9, 6.8]])),
    ...reversedPath([
      ["M", -1.7, -2.4], ["L", 1.2, -2.4], ["L", 1.2, -1.1],
      ["C", 1.9, -2.2, 3.1, -2.8, 4.6, -2.8],
      ["C", 6.8, -2.8, 7.6, -1.4, 7.6, 1.1], ["L", 7.6, 6.8], ["L", 4.5, 6.8], ["L", 4.5, 1.6],
      ["C", 4.5, 0.4, 4.1, -0.3, 3.1, -0.3],
      ["C", 2, -0.3, 1.4, 0.5, 1.4, 1.7], ["L", 1.4, 6.8], ["L", -1.7, 6.8], ["Z"],
    ]),
  ],
};

const GLYPHS: Readonly<Record<ActionGlyph, () => PathCmd[]>> = {
  // A dome with a flared rim, a knob on top and a clapper under it.
  bell: () => [
    ["M", -8.8, 5.4],
    ["C", -7.1, 3.9, -6.5, 2.3, -6.5, -1.1],
    ["C", -6.5, -5, -3.7, -7.9, 0, -7.9],
    ["C", 3.7, -7.9, 6.5, -5, 6.5, -1.1],
    ["C", 6.5, 2.3, 7.1, 3.9, 8.8, 5.4],
    ["L", 8.8, 6.8], ["L", -8.8, 6.8], ["Z"],
    ...ellipsePath(0, -8.4, 1.8),
    ...ellipsePath(0, 8.9, 2.3),
  ],
  // A thumb up: the cuff on the left, the hand with its raised thumb.
  thumb: () => [
    ...roundedRectPath(-10.4, -1.2, 4, 10.8, 1.2),
    ["M", -4.8, -1.2],
    ["L", -1.2, -8.6],
    ["C", -0.6, -9.9, 1.6, -10.1, 2.6, -8.9],
    ["C", 3.3, -8, 3.3, -6.9, 3, -5.9],
    ["L", 2.1, -2.6],
    ["L", 8.2, -2.6],
    ["C", 9.7, -2.6, 10.7, -1.2, 10.4, 0.2],
    ["L", 8.9, 7.4],
    ["C", 8.6, 8.7, 7.6, 9.6, 6.3, 9.6],
    ["L", -4.8, 9.6],
    ["Z"],
  ],
  plus: () => polygonPath([[-1.8, -9], [1.8, -9], [1.8, -1.8], [9, -1.8], [9, 1.8], [1.8, 1.8], [1.8, 9], [-1.8, 9], [-1.8, 1.8], [-9, 1.8], [-9, -1.8], [-1.8, -1.8]]),
  // Two arrows chasing each other round a rounded loop.
  repost: () => {
    const half: PathCmd[] = [
      ["M", -8.5, 1.5], ["L", -8.5, -2.6],
      ["C", -8.5, -4.8, -7.1, -6.2, -4.9, -6.2],
      ["L", 3.8, -6.2], ["L", 3.8, -9.6], ["L", 9.6, -4.6], ["L", 3.8, 0.4], ["L", 3.8, -3.1],
      ["L", -5.4, -3.1], ["L", -5.4, 1.5], ["Z"],
    ];
    const turned = half.map((command): PathCmd => (command[0] === "Z" ? command : command[0] === "C" ? ["C", -command[1], -command[2], -command[3], -command[4], -command[5], -command[6]] : [command[0], -command[1], -command[2]]));
    return [...half, ...turned];
  },
  bookmark: () => [
    ["M", -6.6, -7.6], ["C", -6.6, -9, -5.6, -10, -4.2, -10], ["L", 4.2, -10],
    ["C", 5.6, -10, 6.6, -9, 6.6, -7.6], ["L", 6.6, 10], ["L", 0, 5.3], ["L", -6.6, 10], ["Z"],
  ],
  play: () => polygonPath([[-6, -9], [9, 0], [-6, 9]]),
};

/** A platform mark `size` px tall (and wide), centred on (0, 0): one filled path with its details cut out. */
export function platformMark(name: PlatformMark, size: number): PathCmd[] {
  return scale(MARKS[name](), size / 24);
}

/** A social action glyph `size` px tall (and wide), centred on (0, 0): one filled path. */
export function actionGlyph(name: ActionGlyph, size: number): PathCmd[] {
  return scale(GLYPHS[name](), size / 24);
}

/** Two short ringing arcs on each side of a bell `size` px tall, centred on (0, 0): open paths to stroke. */
export function bellRingArcs(size: number): { left: PathCmd[]; right: PathCmd[] } {
  const k = size / 24;
  return { left: arcPath(0, -1.5 * k, 13 * k, 200, 240), right: arcPath(0, -1.5 * k, 13 * k, 300, 340) };
}

/** The four colour roles of the Google G (`googleMarkParts`), in the order they are drawn. */
export type GoogleMarkPart = "red" | "yellow" | "green" | "blue";

/** The G's own colours (a fixed mark, not an editable colour slot). */
export const GOOGLE_MARK_COLOURS: Readonly<Record<GoogleMarkPart, string>> = { red: "#EA4335", yellow: "#FBBC05", green: "#34A853", blue: "#4285F4" };

/**
 * The `google` mark split into its four colour runs, `size` px tall, centred on (0, 0): the same ring
 * and bar as `platformMark("google", size)`. The parts abut, so draw them at full opacity (pop and
 * leave by scale, all on one track): two partly transparent parts would overlap at their seams
 * (`stacking.ts`).
 */
export function googleMarkParts(size: number): { readonly part: GoogleMarkPart; readonly path: PathCmd[] }[] {
  const k = size / 24;
  const sector = (from: number, to: number) => scale(ringSector(10, 6.1, from, to), k);
  return [
    { part: "red", path: sector(198, 312) },
    { part: "yellow", path: sector(140, 198) },
    { part: "green", path: sector(42, 140) },
    { part: "blue", path: [...sector(0, 42), ...scale(polygonPath([[0.4, -2], [9.8, -2], [9.6, 2.4], [0.4, 2.4]]), k)] },
  ];
}
