import { mixColour, type PathCmd, type Piece, type ShapePiece } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import { restBox } from "../kit";
import { decorativePhases, withHoldMotion } from "../kit/hold-motion";
import { introAt, outroAt } from "../kit/phases";
import { pixelGridSize, pixelPaths } from "../kit/pixel";
import { translatePath } from "../kit/sticker";

/**
 * doodle-pixel: small pixel icons on an integer design grid (doodles catalogue §4). Ink draws the contour and details, accent
 * the fill, and a lighter tint of the accent the shine and pale bodies. No text.
 *
 * Each icon is a character grid (`1` ink, `2` accent, `3` light, `.` empty) split into two or three regions. A region is one
 * compound path per colour (`kit/pixel.ts`), drawn back to front as an ink silhouette of the whole region, then its accent
 * cells, then its light cells, so a colour edge never shows the footage through an antialiased seam: accent and light
 * rectangles grow a pixel over the ink beneath (so a pixel the ink only partly covers is fully covered), and a region's ink
 * overlaps an earlier region's ink beside it by a cell. A cell a later region covers can be underpainted in an earlier one
 * (a bubble's dots, an envelope's flap), so an icon never shows holes while it assembles. The main silhouette is always a
 * fill (accent or light) inside an ink contour, never ink: an ink body vanishes on dark footage.
 *
 * Motion (recipe X): the regions switch on in two or three steps, about 90 ms apart, with no interpolation, and off in
 * reverse; regions that share a step (`steps`) differ only to twinkle apart. The hold is still, except the rows declared
 * decorative: the pixel sparkle's two glints, the pixel star's glint and two detached cells, and the pixel gem's two sparkle
 * cells twinkle about their own centres.
 */

/** Light: the accent's lighter tint. */
export const LIGHT_SHARE = 0.55;
/** Each accent and light rectangle grows by this many px per side, over the ink beneath (seams). */
const GROW_PX = 1;

interface PixelDesign {
  readonly grid: readonly string[];
  /** Cell size, units. */
  readonly cell: number;
  /** The region (1, 2, 3: arrival order) of a filled cell. */
  readonly region: (row: number, column: number, colour: string) => number;
  /** The colour a later region's cell shows in the first region, before its own region arrives. */
  readonly underpaint?: (row: number, column: number) => "1" | "2" | "3" | null;
  /** The reveal step (0, 1, 2) of each region, when regions share one: by default each region is its own step. */
  readonly steps?: Readonly<Record<number, number>>;
  /** Regions that twinkle during the hold about their own centres, with each one's delay, ms. */
  readonly twinkle?: Readonly<Record<number, number>>;
}

const DESIGNS: Readonly<Record<string, PixelDesign>> = {
  "doodle-pixel-heart": {
    cell: 12,
    grid: [
      "...111...111...",
      "..12221.12221..",
      ".1233221222221.",
      ".1232222222221.",
      ".1222222222221.",
      ".1222222222221.",
      "..12222222221..",
      "...122222221...",
      "....1222221....",
      ".....12221.....",
      "......121......",
      ".......1.......",
    ],
    // The lower point, then the lobes.
    region: (row) => (row >= 6 ? 1 : 2),
  },
  "doodle-pixel-cat": {
    cell: 12,
    grid: [
      "..1...............",
      "..11.......1111...",
      "..121.....122221..",
      "..1221...1222111..",
      "..122211112221....",
      "..122222222221....",
      "..122122221221....",
      "..122122221221....",
      "..122221122221....",
      "...1222222221.....",
      "..122233332221....",
      ".12223333332221111",
      ".12233333333221121",
      ".12233333333221121",
      ".12233333333221121",
      ".12223333332221121",
      ".12222222222222221",
      ".11111111111111111",
    ],
    // The body, then the head and the tail. An accent body in an ink contour, a light belly, ink eyes and nose.
    region: (row, column) => (row <= 9 || (column >= 15 && row <= 15) ? 2 : 1),
  },
  "doodle-pixel-mail": {
    cell: 12,
    grid: [
      "111111111111111111",
      "111333333333333111",
      "133113333333311331",
      "133331133331133331",
      "133333312213333331",
      "133333332233333331",
      "133333333333333331",
      "133333333333333331",
      "133333333333333331",
      "133333333333333331",
      "111111111111111111",
    ],
    // The envelope, then the stepped flap and its seal.
    region: (row, column, colour) => (colour !== "3" && row >= 1 && row <= 5 && column >= 3 && column <= 14 ? 2 : 1),
    underpaint: () => "3",
  },
  "doodle-pixel-sparkle": {
    cell: 12,
    grid: [
      ".............2...",
      "............222..",
      ".....1.......2...",
      "....121..........",
      "....121..........",
      "...12221.........",
      ".112232211.......",
      "12223332221......",
      ".112232211.......",
      "...12221.........",
      "....121..........",
      "....121......2...",
      ".....1......222..",
      ".............2...",
    ],
    // The diamond, then the upper glint, then the lower one.
    region: (row, column) => (column < 12 ? 1 : row < 5 ? 2 : 3),
    twinkle: { 2: 40, 3: 200 },
  },
  "doodle-pixel-coin": {
    cell: 12,
    grid: [
      "....1111111....",
      "..11222222211..",
      ".1122222222211.",
      ".1233222222221.",
      "122332222222221",
      "122222221222221",
      "122222221222221",
      "122222221222221",
      "122222221222221",
      "122222221222221",
      "122222222222221",
      ".1222222222221.",
      ".1122222222211.",
      "..11222222211..",
      "....1111111....",
    ],
    // The rim, then the face with its shine and notch.
    region: (row, column, colour) => (colour === "1" && !(column === 8 && row >= 5 && row <= 9) ? 1 : 2),
  },
  "doodle-pixel-bubble": {
    cell: 12,
    grid: [
      "..11111111111111..",
      ".1222222222222221.",
      "122222222222222221",
      "122222222222222221",
      "122211221122112221",
      "122211221122112221",
      "122222222222222221",
      ".1222222222222221.",
      "..11221111111111..",
      "..1221............",
      ".1221.............",
      ".121..............",
      ".11...............",
    ],
    // The box, then the tail, then the three dots.
    region: (row, column, colour) => (row >= 9 || (row === 8 && column >= 4 && column <= 5) ? 2 : row >= 4 && row <= 5 && colour === "1" && column >= 4 && column <= 13 ? 3 : 1),
    // The dots sit on the box; the box's contour stays closed until the tail opens it.
    underpaint: (row) => (row >= 4 && row <= 5 ? "2" : row === 8 ? "1" : null),
  },
  "doodle-pixel-pointer": {
    cell: 12,
    grid: [
      "...........11.......",
      "...........121......",
      "...........1321.....",
      "1111111111113221....",
      "12333333322222221...",
      ".12222222222222221..",
      "12222222222222221...",
      "1111111111112221....",
      "...........1221.....",
      "...........121......",
      "...........11.......",
    ],
    // The shaft, then the head: one accent arrow in an ink contour, light shine along its upper edge.
    region: (_row, column) => (column <= 10 ? 1 : 2),
  },
  "doodle-pixel-save-disc": {
    cell: 12,
    grid: [
      "1111111111111...",
      "13331111111331..",
      "133311113313331.",
      "1333111133133331",
      "1333111111133331",
      "1333333333333331",
      "1333333333333331",
      "1322222222222231",
      "1322222222222231",
      "1322111111112231",
      "1322222222222231",
      "1322111111222231",
      "1322222222222231",
      "1322222222222231",
      "1333333333333331",
      "1111111111111111",
    ],
    // The body, then the shutter and the label.
    region: (row, column) => ((row >= 1 && row <= 4 && column >= 4 && column <= 10) || (row >= 7 && row <= 13 && column >= 2 && column <= 13) ? 2 : 1),
    underpaint: () => "3",
  },
  "doodle-pixel-star": {
    cell: 11,
    grid: [
      "..............1....",
      ".............121...",
      ".......1......1....",
      "......121..........",
      "......121..........",
      ".....12321.........",
      ".1111122211111.....",
      "122222222222221....",
      ".1222222222221.....",
      "..12222222221......",
      "...122222221.....1.",
      "...122222221....121",
      "..12222122221....1.",
      ".122221.122221.....",
      ".12221...12221.....",
      "12211.....11221....",
      ".11.........11.....",
    ],
    // The star, then its glint and the two detached cells together; each of those three twinkles about its own centre.
    region: (row, column, colour) => (column >= 16 ? 4 : row <= 2 && column >= 13 ? 3 : colour === "3" ? 2 : 1),
    steps: { 1: 0, 2: 1, 3: 1, 4: 1 },
    underpaint: (row, column) => (row === 5 && column === 8 ? "2" : null),
    twinkle: { 2: 0, 3: 100, 4: 200 },
  },
  "doodle-pixel-bell": {
    cell: 10,
    grid: [
      "..........1..........",
      "11.......121.......11",
      "121.....12221.....121",
      ".121...1322221...121.",
      "..11..132222221..11..",
      "......132222221......",
      "......122222221......",
      "......122222221......",
      ".....12222222221.....",
      "....1222222222221....",
      "....1333333333331....",
      ".....11111111111.....",
      ".........121.........",
      "..........1..........",
    ],
    // The bell, then its clapper and the two ring ticks.
    region: (row, column) => (row >= 12 || column <= 3 || column >= 17 ? 2 : 1),
  },
  "doodle-pixel-bulb": {
    cell: 11,
    grid: [
      "........1........",
      ".......121.......",
      ".......121.......",
      "11......1......11",
      "121...........121",
      ".121.........121.",
      "..11..11111..11..",
      ".....1222221.....",
      "....122222221....",
      "...12322222221...",
      "...13222222221...",
      "...13221112221...",
      "...12221212221...",
      "....122121221....",
      ".....1212121.....",
      ".....1333331.....",
      "......11111......",
      ".....1333331.....",
      "......13331......",
      ".......111.......",
    ],
    // The bulb, then the three rays.
    region: (row, column) => (row <= 3 || (row <= 6 && (column <= 4 || column >= 12)) ? 2 : 1),
  },
  "doodle-pixel-trophy": {
    cell: 12,
    grid: [
      "...11111111111...",
      "11113333333331111",
      "12213222222221221",
      "12113222222221121",
      "12113222222221121",
      "12212222222221221",
      ".111222222222111.",
      "....122222221....",
      ".....1222221.....",
      "......12221......",
      ".......121.......",
      ".......121.......",
      ".....1111111.....",
      ".....1222221.....",
      "...11111111111...",
      "...13333333331...",
      "...11111111111...",
    ],
    // The two-step base and stem, then the cup with its handles.
    region: (row) => (row >= 10 ? 1 : 2),
  },
  "doodle-pixel-bolt": {
    cell: 13,
    grid: [
      ".......11111.",
      "......1322221",
      ".....1322221.",
      "....1322221..",
      "...132222111.",
      "..12222222221",
      "..12222222221",
      "...111122221.",
      ".....122221..",
      ".....12221...",
      "....12221....",
      "....1221.....",
      "...1221......",
      "...121.......",
      "....1........",
    ],
    // The upper band and jog, then the spike down to the tip.
    region: (row) => (row <= 6 ? 1 : 2),
  },
  "doodle-pixel-note": {
    cell: 13,
    grid: [
      ".........1111.",
      ".....111122221",
      "....1222222221",
      "....1222221121",
      "....121111.121",
      "....121....121",
      "....121....121",
      "....121...1121",
      "...1121..13221",
      "..13221.122221",
      ".122221.12221.",
      ".12221...111..",
      "..111.........",
    ],
    // The two heads, then the stems and the beam.
    region: (row) => (row >= 7 ? 1 : 2),
  },
  "doodle-pixel-gem": {
    cell: 11,
    grid: [
      ".1................",
      "121.............1.",
      ".1....1111111..121",
      ".....133222221..1.",
      "....13332222231...",
      "....11111111111...",
      "...1322222222221..",
      "....13222222221...",
      ".....132222221....",
      "......1322221.....",
      ".......13221......",
      "........121.......",
      ".........1........",
    ],
    // The pavilion, then the crown and girdle, then the two sparkle cells, which twinkle about their own centres.
    region: (row, column) => (column <= 2 && row <= 2 ? 3 : column >= 15 && row <= 3 ? 4 : row <= 5 ? 2 : 1),
    steps: { 1: 0, 2: 1, 3: 2, 4: 2 },
    twinkle: { 3: 0, 4: 160 },
  },
  "doodle-pixel-hourglass": {
    cell: 11,
    grid: [
      ".1111111111111.",
      "122222222222221",
      "122222222222221",
      ".1111111111111.",
      ".1333333333331.",
      ".1333333333331.",
      "..13333333331..",
      "...133333331...",
      "....1332331....",
      ".....13231.....",
      "....1332331....",
      "...133323331...",
      "..13332223331..",
      ".1332222222331.",
      ".1222222222221.",
      ".1111111111111.",
      "122222222222221",
      "122222222222221",
      ".1111111111111.",
    ],
    // The caps and glass, then the sand (empty glass until it arrives).
    region: (row, _column, colour) => (colour === "2" && row >= 4 && row <= 15 ? 2 : 1),
    underpaint: () => "3",
  },
  "doodle-pixel-battery": {
    cell: 10,
    grid: [
      ".1111111111111111....",
      "133333333333333331...",
      "13222232222322223111.",
      "132222322223222231221",
      "132222322223222231221",
      "132222322223222231221",
      "13222232222322223111.",
      "133333333333333331...",
      ".1111111111111111....",
    ],
    // The shell with its first charge bar, then the second bar, then the third (an empty slot until each lights).
    region: (_row, column, colour) => (colour !== "2" || column >= 17 ? 1 : column >= 12 ? 3 : column >= 7 ? 2 : 1),
    underpaint: () => "3",
  },
  "doodle-pixel-potion": {
    cell: 12,
    grid: [
      ".....11111.....",
      "....1333331....",
      "....1333331....",
      ".....11111.....",
      ".....13331.....",
      "....1133311....",
      "...133333331...",
      "..13333333331..",
      ".1332222222331.",
      ".1322222232221.",
      ".1222322222221.",
      ".1222222222221.",
      "..12222222221..",
      "...122222221...",
      "....1111111....",
    ],
    // The flask with its liquid, then the cork, then the two bubbles.
    region: (row, column, colour) => (row <= 2 ? 2 : colour === "3" && row >= 9 && column >= 4 && column <= 10 ? 3 : 1),
    underpaint: (row) => (row >= 9 ? "2" : null),
  },
  "doodle-pixel-sword": {
    cell: 11,
    grid: [
      "................111",
      "...............1321",
      "..............13221",
      ".............13221.",
      "............13221..",
      "...........13221...",
      "..........13221....",
      ".........13221.....",
      "....11..13221......",
      "...132113221.......",
      "....1321221........",
      ".....12211.........",
      "....131221.........",
      "...12211221........",
      "..1331..11.........",
      ".1221..............",
      "1331...............",
      "1221...............",
      ".11................",
    ],
    // The hilt (crossguard, wrapped grip and pommel), then the blade with its light edge, which runs under the guard.
    region: (row, column) => (column - row >= -2 && row + column >= 16 ? 2 : 1),
  },
  "doodle-pixel-key": {
    cell: 10,
    grid: [
      "...1111..............",
      ".11222211............",
      ".12332221............",
      "123211222111111111111",
      "1231..122233333333221",
      "1221..122222222222221",
      "122211222111122111221",
      ".12222221...1221.1221",
      ".11222211...1221.1111",
      "...1111.....1111.....",
    ],
    // The round bow with its hole, then the shaft and its two teeth.
    region: (_row, column) => (column <= 9 ? 1 : 2),
  },
  "doodle-pixel-clock": {
    cell: 13,
    grid: [
      ".....11111.....",
      "...112222211...",
      "..12223132221..",
      ".1223333333221.",
      ".1233331333321.",
      "122333313333221",
      "123333313333321",
      "121333321133121",
      "123333333333321",
      "122333333333221",
      ".1233333333321.",
      ".1223333333221.",
      "..12223132221..",
      "...112222211...",
      ".....11111.....",
    ],
    // The face with its four hour ticks, then the two hands about an accent pin (a plain face until they arrive).
    region: (row, column) => ((column === 7 && row >= 4 && row <= 7) || (row === 7 && column >= 7 && column <= 9) ? 2 : 1),
    underpaint: () => "3",
  },
  "doodle-pixel-flame": {
    cell: 11,
    grid: [
      ".............1.",
      "......1.....121",
      ".1...121.....1.",
      "121..1221......",
      ".1..12221......",
      "....122221.....",
      "...1222221..1..",
      "...12222221121.",
      "..1222322221221",
      ".12223332222221",
      ".12233333222221",
      ".12233333322221",
      ".12233333322221",
      ".12223333322221",
      "..122233332221.",
      "..122222222221.",
      "...1222222221..",
      "....11111111...",
    ],
    // The body with its light core, then the tongues, then the two detached embers, which twinkle about their own centres.
    region: (row, column) => (row <= 4 && column <= 2 ? 3 : row <= 2 && column >= 12 ? 4 : row <= 7 ? 2 : 1),
    steps: { 1: 0, 2: 1, 3: 2, 4: 2 },
    twinkle: { 3: 0, 4: 160 },
  },
  "doodle-pixel-crown": {
    cell: 11,
    grid: [
      ".1.......1.......1.",
      "121.....121.....121",
      "131.....131.....121",
      "1321...13221...1221",
      "1321...13221...1221",
      "13221.1322221.12221",
      "1322212222222122221",
      "1222222222222222221",
      "1111111111111111111",
      "1222122221222212221",
      "1221312213122131221",
      "1221312213122131221",
      "1222122221222212221",
      ".11111111111111111.",
    ],
    // The band, then the three points, then the band's three gems light up (empty accent slots until then).
    region: (row, _column, colour) => (row >= 8 ? (colour === "3" ? 3 : 1) : 2),
    underpaint: (row) => (row >= 8 ? "2" : null),
  },
};

/** Every rectangle of a `pixelPaths` path grown by `by` px per side (they then overlap, which a nonzero fill paints once). */
function grow(path: readonly PathCmd[], by: number): PathCmd[] {
  const out: PathCmd[] = [];
  for (let index = 0; index + 4 < path.length; index += 5) {
    const [, x1, y1] = path[index] as readonly ["M", number, number];
    const [, x2, y2] = path[index + 2] as readonly ["L", number, number];
    out.push(["M", x1 - by, y1 - by], ["L", x2 + by, y1 - by], ["L", x2 + by, y2 + by], ["L", x1 - by, y2 + by], ["Z"]);
  }
  return out;
}

interface Layer {
  readonly colour: "ink" | "accent" | "light";
  /** Grid of the cells this layer fills (`1`) or not (`.`). */
  readonly cells: string[];
}

/** A region's layers back to front: the ink silhouette (when the region has ink), accent cells, light cells. */
function regionLayers(design: PixelDesign, region: number): Layer[] {
  const colourOf = (row: number, column: number, char: string): string | null => {
    if (char === ".") return null;
    const own = design.region(row, column, char);
    if (own === region) return char;
    if (region === 1 && own > 1) return design.underpaint?.(row, column) ?? null;
    return null;
  };
  const cells = (keep: (colour: string) => boolean) => design.grid.map((line, row) => [...line].map((char, column) => (keep(colourOf(row, column, char) ?? "") ? "1" : ".")).join(""));
  const hasInk = design.grid.some((line, row) => [...line].some((char, column) => colourOf(row, column, char) === "1"));
  // The ink silhouette also covers an earlier region's ink cells beside it (same colour, so the overlap never shows): two ink
  // regions then abut without a seam.
  const own = (row: number, column: number) => {
    const char = design.grid[row]?.[column];
    return char !== undefined && colourOf(row, column, char) !== null;
  };
  const earlierInkBeside = (row: number, column: number, char: string) =>
    char === "1" &&
    region > 1 &&
    design.region(row, column, char) < region &&
    [[0, 1], [0, -1], [1, 0], [-1, 0]].some(([dr, dc]) => own(row + dr!, column + dc!));
  const layers: Layer[] = [];
  if (hasInk) {
    const ink = design.grid.map((line, row) => [...line].map((char, column) => (own(row, column) || earlierInkBeside(row, column, char) ? "1" : ".")).join(""));
    layers.push({ colour: "ink", cells: ink });
  }
  layers.push({ colour: "accent", cells: cells((colour) => colour === "2") }, { colour: "light", cells: cells((colour) => colour === "3") });
  return layers.filter((layer) => layer.cells.some((line) => line.includes("1")));
}

/** The centre of a region's cells, in cells from the grid's top-left. */
function regionCentre(design: PixelDesign, region: number): { x: number; y: number } {
  let x1 = Number.POSITIVE_INFINITY;
  let y1 = Number.POSITIVE_INFINITY;
  let x2 = Number.NEGATIVE_INFINITY;
  let y2 = Number.NEGATIVE_INFINITY;
  design.grid.forEach((line, row) => {
    [...line].forEach((char, column) => {
      if (char === "." || design.region(row, column, char) !== region) return;
      x1 = Math.min(x1, column);
      y1 = Math.min(y1, row);
      x2 = Math.max(x2, column + 1);
      y2 = Math.max(y2, row + 1);
    });
  });
  return { x: (x1 + x2) / 2, y: (y1 + y2) / 2 };
}

/** The regions a design uses, in arrival order. */
const regionsOf = (design: PixelDesign): number[] =>
  [...new Set(design.grid.flatMap((line, row) => [...line].flatMap((char, column) => (char === "." ? [] : [design.region(row, column, char)]))))].sort((a, b) => a - b);

function build(input: GraphicBuildInput): GraphicBuildResult {
  const design = DESIGNS[input.variant] ?? DESIGNS["doodle-pixel-heart"]!;
  const ph = decorativePhases(input.fromMs, input.toMs);
  const cell = design.cell * input.u;
  const { columns, rows } = pixelGridSize(design.grid);
  const colours = { ink: input.colours.ink!, accent: input.colours.accent!, light: mixColour(input.colours.accent!, "#FFFFFF", LIGHT_SHARE) };
  const Z = { ink: 0, accent: 1, light: 2 } as const;
  const regions = regionsOf(design);
  const pieces: ShapePiece[] = [];
  const twinkling: { ids: Set<string>; delayMs: number }[] = [];
  const stepOf = (region: number) => design.steps?.[region] ?? regions.indexOf(region);
  const lastStep = Math.max(...regions.map(stepOf));
  regions.forEach((region, order) => {
    const step = stepOf(region);
    const fromMs = introAt(ph, 0.25 + 0.22 * step);
    const toMs = outroAt(ph, 0.2 + 0.3 * (lastStep - step));
    const twinkle = design.twinkle?.[region];
    // A twinkling region pivots on its own centre; the rest on the icon's.
    const pivot = twinkle !== undefined ? regionCentre(design, region) : { x: columns / 2, y: rows / 2 };
    const x = input.centerPx.x + (pivot.x - columns / 2) * cell;
    const y = input.centerPx.y + (pivot.y - rows / 2) * cell;
    const ids = new Set<string>();
    for (const layer of regionLayers(design, region)) {
      const path = pixelPaths(layer.cells, cell)[0]?.path;
      if (!path) continue;
      const id = `r${region}:${layer.colour}`;
      ids.add(id);
      pieces.push({
        kind: "shape",
        id,
        // Region-major: a later region paints over an earlier one's underpaint.
        z: order * 3 + Z[layer.colour],
        fromMs,
        toMs,
        track: { x: [[fromMs, x]], y: [[fromMs, y]] },
        path: translatePath(layer.colour === "ink" ? path : grow(path, GROW_PX), -pivot.x * cell, -pivot.y * cell),
        fill: { colour: colours[layer.colour] },
      });
    }
    if (twinkle !== undefined) twinkling.push({ ids, delayMs: twinkle });
  });
  const box = restBox(pieces, input.measure, ph, input.centerPx);
  let out: Piece[] = pieces;
  for (const { ids, delayMs } of twinkling) {
    const moved = new Map(withHoldMotion(pieces.filter((piece) => ids.has(piece.id)), { kind: "twinkle", delayMs }, ph).map((piece) => [piece.id, piece]));
    out = out.map((piece) => moved.get(piece.id) ?? piece);
  }
  return { pieces: out, box };
}

export const doodlePixelProgram: GraphicProgram = { family: "doodle-pixel", build };

/** The designs, for the family test. */
export const DOODLE_PIXEL_DESIGNS = DESIGNS;
