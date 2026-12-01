import type { PathCmd } from "@narriflow/caption-scene";

/**
 * Pixel art from a character grid (Doodles' pixel icons). Each row is a string, each character one cell: a digit is a colour
 * index, `.` (or a space) is empty. `pixelPaths` returns one compound, axis-aligned path per colour index, so an icon costs
 * one piece per colour rather than one per cell. Same-colour cells merge into horizontal runs, and a run directly below an
 * identical run extends it into one rectangle; the rectangles never overlap, so a compound path fills them exactly under
 * either fill rule and abutting cells paint without seams.
 *
 * Paths are local px with the grid's top-left corner at (0, 0): every vertex is a whole number of cells, so at rest a cell
 * edge lies on the integer grid. Place the piece's anchor at the grid's top-left (or pivot it with `originFor` about
 * `pixelGridSize(...) × cell / 2` to centre it). Any user scale still antialiases edges as every vector does; this is not a
 * nearest-neighbour raster.
 */

export interface PixelLayer {
  /** The colour index (the grid digit). */
  readonly colour: number;
  readonly path: PathCmd[];
}

/** Columns (the longest row) and rows of a grid. */
export function pixelGridSize(grid: readonly string[]): { readonly columns: number; readonly rows: number } {
  return { columns: Math.max(0, ...grid.map((row) => row.length)), rows: grid.length };
}

function colourAt(char: string, row: number, column: number): number | null {
  if (char === "." || char === " ") return null;
  if (!/^[0-9]$/.test(char)) throw new Error(`pixel grid row ${row} column ${column}: "${char}" is not a colour index (0-9) or "." for empty`);
  return Number(char);
}

/** One compound path per colour index present in `grid`, ascending by index, each cell `cell` px square. */
export function pixelPaths(grid: readonly string[], cell: number): PixelLayer[] {
  if (!(cell > 0)) throw new RangeError(`pixel cell ${cell} must be positive`);
  /** Rectangles in cells, keyed by colour; `open` ones may still grow downwards. */
  const done = new Map<number, { x1: number; x2: number; y1: number; y2: number }[]>();
  let open: { colour: number; x1: number; x2: number; y1: number; y2: number }[] = [];
  const close = (rect: (typeof open)[number]) => {
    const list = done.get(rect.colour) ?? [];
    list.push({ x1: rect.x1, x2: rect.x2, y1: rect.y1, y2: rect.y2 });
    done.set(rect.colour, list);
  };
  grid.forEach((line, row) => {
    const runs: { colour: number; x1: number; x2: number }[] = [];
    const chars = [...line];
    chars.forEach((char, column) => {
      const colour = colourAt(char, row, column);
      if (colour === null) return;
      const last = runs.at(-1);
      if (last && last.colour === colour && last.x2 === column) last.x2 = column + 1;
      else runs.push({ colour, x1: column, x2: column + 1 });
    });
    const next: typeof open = [];
    for (const run of runs) {
      const above = open.find((rect) => rect.colour === run.colour && rect.x1 === run.x1 && rect.x2 === run.x2);
      if (above) {
        above.y2 = row + 1;
        next.push(above);
        open = open.filter((rect) => rect !== above);
      } else next.push({ ...run, y1: row, y2: row + 1 });
    }
    for (const rect of open) close(rect);
    open = next;
  });
  for (const rect of open) close(rect);
  return [...done.keys()]
    .sort((a, b) => a - b)
    .map((colour) => ({
      colour,
      path: done
        .get(colour)!
        .sort((a, b) => a.y1 - b.y1 || a.x1 - b.x1)
        .flatMap((rect): PathCmd[] => [
          ["M", rect.x1 * cell, rect.y1 * cell],
          ["L", rect.x2 * cell, rect.y1 * cell],
          ["L", rect.x2 * cell, rect.y2 * cell],
          ["L", rect.x1 * cell, rect.y2 * cell],
          ["Z"],
        ]),
    }));
}
