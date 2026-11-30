import { type Clip, ellipsePath, type Frames, type Measure, type PathCmd, type Piece, roundedRectPath, type ShapePiece, type Track } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  type Beat,
  blockTextPiece,
  combine,
  contrastText,
  fade,
  fadeScale,
  type GraphicFace,
  graphicFace,
  introSpan,
  lineAnchor,
  mixColour,
  type Move,
  moveTrack,
  mutedText,
  neutralTrack,
  outroSpan,
  panelPath,
  type Phases,
  phases,
  popOpaque,
  restBox,
  rise,
  sequentialFades,
  shrinkOpaque,
  sink,
  slide,
  softShadow,
  splitBeat,
  type Tail,
  type TextBlock,
  type TextBlockLine,
  tailTip,
  textBlock,
  wholeWordBlock,
} from "../kit";
import { quoteMarkPath } from "./quote-type";

/**
 * quote-frame: one quote and its attribution inside a drawn frame or speech shape (families.md §36).
 * Every variant shows the quote (title font), the author and the role (body font).
 *
 * - `wavy-margin-quote` (S035): a card; a wavy outline draws around the quote in segments from two
 *   gaps, where corner quotation marks then land; the author line reveals last. The contour is still.
 * - `offset-reply-paper` (S043): an accent speech panel with a tail slides in sideways, the quote
 *   card lands above it offset, leaving the tail; an author footer behind a short rule.
 * - `open-line-thought` (S044): three ring dots rise toward a cloud whose scalloped outline draws in
 *   two clipped runs; the quote and attribution fade into its centre.
 * - `double-quote-frame` (S072): a plate; two thin rectangular frames draw from the bottom gap in
 *   opposite directions, offset in time; the attribution rises through that gap.
 * - `quote-punctuation` (S077): two large quotation marks travel in from opposite corners, a plate
 *   grows between them, then the centred quote and a small attribution.
 * - `margin-thought` (P024): an accent margin bracket draws beside a note that unfolds out of it; the
 *   author and source slide into a narrow lower margin under a hairline rule.
 * - `cloud-quote` (P026): three thought dots pop toward the cloud, a rounded cloud opens from them,
 *   the quote settles inside and an accent attribution pill pops below.
 * - `big-quote-burst` (P053): a broad speech block grows from its tail, the quote reveals in line
 *   groups, an accent attribution strip opens beneath two small stars.
 * - `quote-capsule` (P054): a large quotation mark scales in above a capsule that expands from its
 *   centre; the quote reveals inside while a small author tag rises underneath.
 *
 * Stacking (kit/stacking.ts): outlines, brackets, rules, strips and capsules reveal by clip at full
 * opacity; marks, dots, stars and opened shapes scale at full opacity; a plate or card fades before
 * any text lands on it and after its text has gone; neighbouring lines fade in turn.
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1).
 */

const Z = { back: 0, panel: 1, fill: 2, line: 3, text: 5, mark: 7, tag: 8, tagText: 9 } as const;
const TIMING = { introMs: 800, outroMs: 360 } as const;
export const QUOTE_FRAME_TIMING = TIMING;

type Pt = { readonly x: number; readonly y: number };
type Rect = { readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number };
type Side = "left" | "right" | "top" | "bottom";

interface Ctx {
  readonly input: GraphicBuildInput;
  readonly u: number;
  readonly measure: Measure;
  readonly ph: Phases;
  readonly centre: Pt;
  readonly panel: string;
  readonly ink: string;
  readonly accent: string;
  readonly muted: string;
  readonly serif: GraphicFace;
  readonly serifBold: GraphicFace;
  readonly body: GraphicFace;
  readonly bodyBold: GraphicFace;
  readonly quote: string;
  readonly author: string;
  readonly role: string;
  readonly rtl: boolean;
  readonly language: string | null;
}

const field = (input: GraphicBuildInput, key: string) => input.fields[key]?.text ?? "";

function context(input: GraphicBuildInput): Ctx {
  const panel = input.colours.panel!;
  const ink = input.colours.text!;
  const quote = field(input, "quote");
  const author = field(input, "author");
  const role = field(input, "role");
  const probe = textBlock({ text: [quote, author, role].find((text) => text.trim() !== "") ?? "", font: graphicFace("Inter"), sizePx: 10, maxWidth: 1e9 }, input.measure);
  return {
    input,
    u: input.u,
    measure: input.measure,
    ph: phases(input.fromMs, input.toMs, TIMING),
    centre: input.centerPx,
    panel,
    ink,
    accent: input.colours.accent!,
    muted: mutedText(ink, panel, 0.42),
    serif: graphicFace(input.fonts.title ?? "DM Serif Display"),
    serifBold: graphicFace(input.fonts.title ?? "DM Serif Display", "bold"),
    body: graphicFace(input.fonts.body ?? "Inter"),
    bodyBold: graphicFace(input.fonts.body ?? "Inter", "bold"),
    quote,
    author,
    role,
    rtl: probe.direction === "rtl",
    language: input.language,
  };
}

// ─── Small geometry and motion helpers ──────────────────────────────────────

const still = (x: number, y: number): Track => ({ x: [[0, x]], y: [[0, y]] });
const endOf = (beat: Beat) => beat.startMs + beat.durMs;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function shape(c: Ctx, id: string, z: number, path: PathCmd[], colour: string, track: Track, extra: Partial<ShapePiece> = {}): ShapePiece {
  return { id, kind: "shape", z, fromMs: c.input.fromMs, toMs: c.input.toMs, track, path, fill: { colour }, ...extra };
}

/** A rectangle path centred on (0, 0). */
const rectPath = (width: number, height: number, radius: number): PathCmd[] => roundedRectPath(-width / 2, -height / 2, width, height, Math.min(radius, width / 2, height / 2));

/** `path` with every point mapped by `f`. */
function mapPath(path: readonly PathCmd[], f: (x: number, y: number) => readonly [number, number]): PathCmd[] {
  return path.map((command): PathCmd => {
    if (command[0] === "Z") return command;
    if (command[0] === "C") {
      const [ax, ay] = f(command[1], command[2]);
      const [bx, by] = f(command[3], command[4]);
      const [ex, ey] = f(command[5], command[6]);
      return ["C", ax, ay, bx, by, ex, ey];
    }
    const [x, y] = f(command[1], command[2]);
    return [command[0], x, y];
  });
}

/** `path` moved by (dx, dy). */
const movePath = (path: readonly PathCmd[], dx: number, dy: number): PathCmd[] => mapPath(path, (x, y) => [x + dx, y + dy]);

/** `path` turned half a turn about (0, 0): an opening quotation mark becomes a closing one. */
const halfTurn = (path: readonly PathCmd[]): PathCmd[] => mapPath(path, (x, y) => [-x, -y]);

/** The drawn width of `quoteMarkPath(height)`: two drops of 2.3 radii each. */
const markWidth = (height: number) => 4.6 * (height / 3.6);

/** A four-point sparkle `radius` px from centre to tip, centred on (0, 0). */
function sparklePath(radius: number): PathCmd[] {
  const k = 0.16 * radius;
  return [
    ["M", 0, -radius],
    ["C", k, -k, k, -k, radius, 0],
    ["C", k, k, k, k, 0, radius],
    ["C", -k, k, -k, k, -radius, 0],
    ["C", -k, -k, -k, -k, 0, -radius],
    ["Z"],
  ];
}

// Right-to-left layouts mirror every asymmetric part about the graphic's centre line.
const mx = (c: Ctx, x: number) => (c.rtl ? 2 * c.centre.x - x : x);
const mdx = (c: Ctx, dx: number) => (c.rtl ? -dx : dx);
const mrect = (c: Ctx, box: Rect): Rect => (c.rtl ? { x1: 2 * c.centre.x - box.x2, y1: box.y1, x2: 2 * c.centre.x - box.x1, y2: box.y2 } : box);
const mpath = (c: Ctx, path: readonly PathCmd[]): PathCmd[] => (c.rtl ? mapPath(path, (x, y) => [2 * c.centre.x - x, y]) : [...path]);
const startSide = (c: Ctx): Side => (c.rtl ? "right" : "left");
const midOf = (box: Rect): Pt => ({ x: (box.x1 + box.x2) / 2, y: (box.y1 + box.y2) / 2 });

/**
 * A clip that grows `box` out of its `side` edge over `enter` and retracts into that same edge over
 * `exit`. Full opacity throughout, for a still piece.
 */
function sideClip(box: Rect, side: Side, enter: Beat, exit: Beat): Clip {
  const grow = (from: number, to: number): Frames => [[enter.startMs, from], [endOf(enter), to, "outQuint"], [exit.startMs, to], [endOf(exit), from, "in"]];
  const fixed = (value: number): Frames => [[enter.startMs, value]];
  switch (side) {
    case "left": return { x1: fixed(box.x1), y1: fixed(box.y1), x2: grow(box.x1, box.x2), y2: fixed(box.y2) };
    case "right": return { x1: grow(box.x2, box.x1), y1: fixed(box.y1), x2: fixed(box.x2), y2: fixed(box.y2) };
    case "top": return { x1: fixed(box.x1), y1: fixed(box.y1), x2: fixed(box.x2), y2: grow(box.y1, box.y2) };
    case "bottom": return { x1: fixed(box.x1), y1: grow(box.y2, box.y1), x2: fixed(box.x2), y2: fixed(box.y2) };
  }
}

/** Content's exit: a short sink while it fades. */
const exitMove = (u: number, dy = 8): Move => combine(sink(dy * u), fade());
/** A card's entrance: up from `distance` while settling from 95% and fading early. */
const lift = (u: number, distance: number): Move => ({ ...combine(rise(distance * u), fadeScale(0.95)), fadeShare: 0.35 });
/** Grows from nothing at full opacity, without overshoot. */
const growOpaque: Move = { pose: { scale: 0, opacity: 1 }, ease: "outQuint", fadeShare: 1 };

const result = (c: Ctx, pieces: Piece[]): GraphicBuildResult => ({ pieces, box: restBox(pieces, c.measure, c.ph, c.centre) });

// ─── Drawn outlines ─────────────────────────────────────────────────────────

/** Which way a run draws: its clip's moving edge travels this way. */
type Dir = "right" | "left" | "down" | "up";

/** One stroke of an outline, drawn by a clip sweeping along `dir`. Canvas px. */
interface Run {
  readonly path: PathCmd[];
  readonly dir: Dir;
}

function pathBox(path: readonly PathCmd[]): Rect {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const command of path) {
    if (command[0] === "M" || command[0] === "L") {
      xs.push(command[1]);
      ys.push(command[2]);
    } else if (command[0] === "C") {
      xs.push(command[1], command[3], command[5]);
      ys.push(command[2], command[4], command[6]);
    }
  }
  return { x1: Math.min(...xs), y1: Math.min(...ys), x2: Math.max(...xs), y2: Math.max(...ys) };
}

const runLength = (run: Run) => {
  const box = pathBox(run.path);
  return run.dir === "left" || run.dir === "right" ? box.x2 - box.x1 : box.y2 - box.y1;
};

const lineRun = (ax: number, ay: number, bx: number, by: number, dir: Dir): Run => ({ path: [["M", ax, ay], ["L", bx, by]], dir });

const mirrorDir = (dir: Dir): Dir => (dir === "left" ? "right" : dir === "right" ? "left" : dir);
const mrun = (c: Ctx, run: Run): Run => (c.rtl ? { path: mpath(c, run.path), dir: mirrorDir(run.dir) } : run);

/** The run's clip: its leading edge sweeps along `dir` over `enter` and back over `exit` (the run undraws). */
function runClip(box: Rect, dir: Dir, enter: Beat, exit: Beat): Clip {
  const sweep = (from: number, to: number): Frames => [[enter.startMs, from], [endOf(enter), to, "linear"], [exit.startMs, to], [endOf(exit), from, "linear"]];
  const fixed = (value: number): Frames => [[enter.startMs, value]];
  switch (dir) {
    case "right": return { x1: fixed(box.x1), y1: fixed(box.y1), x2: sweep(box.x1, box.x2), y2: fixed(box.y2) };
    case "left": return { x1: sweep(box.x2, box.x1), y1: fixed(box.y1), x2: fixed(box.x2), y2: fixed(box.y2) };
    case "down": return { x1: fixed(box.x1), y1: fixed(box.y1), x2: fixed(box.x2), y2: sweep(box.y1, box.y2) };
    case "up": return { x1: fixed(box.x1), y1: sweep(box.y2, box.y1), x2: fixed(box.x2), y2: fixed(box.y2) };
  }
}

/**
 * A chain of runs drawn one after another over `enter` (time shared by length) and undrawn in
 * reverse over `exit`: one opaque stroke piece per run, so it never fades.
 */
function drawChain(c: Ctx, id: string, runs: readonly Run[], stroke: { readonly width: number; readonly colour: string }, enter: Beat, exit: Beat, z = Z.line): ShapePiece[] {
  const drawn = runs.map((run) => mrun(c, run)).filter((run) => runLength(run) > 0.5 * c.u);
  const weights = drawn.map(runLength);
  const ins = splitBeat(enter, weights);
  const outs = splitBeat(exit, [...weights].reverse()).reverse();
  const pad = stroke.width / 2 + c.u;
  return drawn.map((run, index) => {
    const box = pathBox(run.path);
    const grown = { x1: box.x1 - pad, y1: box.y1 - pad, x2: box.x2 + pad, y2: box.y2 + pad };
    return {
      id: `${id}:${index}`,
      kind: "shape",
      z,
      fromMs: c.input.fromMs,
      toMs: c.input.toMs,
      track: still(0, 0),
      path: run.path,
      stroke: { widthPx: stroke.width, colour: stroke.colour },
      clip: runClip(grown, run.dir, ins[index]!, outs[index]!),
    };
  });
}

/** A wavy line from a to b: whole half-waves of about `half` px, `amp` px either side. Starts with `M`. */
function wavyPath(ax: number, ay: number, bx: number, by: number, amp: number, half: number): PathCmd[] {
  const length = Math.hypot(bx - ax, by - ay);
  const count = Math.max(1, Math.round(length / half));
  const step = length / count;
  const ux = length > 0 ? (bx - ax) / length : 1;
  const uy = length > 0 ? (by - ay) / length : 0;
  const lift = (amp * 4) / 3;
  const path: PathCmd[] = [["M", ax, ay]];
  for (let index = 0; index < count; index++) {
    const sign = index % 2 === 0 ? 1 : -1;
    const at = (share: number, up: number) => [ax + ux * step * (index + share) - uy * up * sign, ay + uy * step * (index + share) + ux * up * sign] as const;
    const [c1x, c1y] = at(0.25, lift);
    const [c2x, c2y] = at(0.75, lift);
    const [ex, ey] = at(1, 0);
    path.push(["C", c1x, c1y, c2x, c2y, ex, ey]);
  }
  return path;
}

/** Quarter-circle corner continuations (cubic), each from the end of one edge to the start of the next. */
const K = 0.5523;
const corner = {
  topRight: (box: Rect, r: number): PathCmd => ["C", box.x2 - r + K * r, box.y1, box.x2, box.y1 + r - K * r, box.x2, box.y1 + r],
  bottomRight: (box: Rect, r: number): PathCmd => ["C", box.x2, box.y2 - r + K * r, box.x2 - r + K * r, box.y2, box.x2 - r, box.y2],
  bottomLeft: (box: Rect, r: number): PathCmd => ["C", box.x1 + r - K * r, box.y2, box.x1, box.y2 - r + K * r, box.x1, box.y2 - r],
  topLeft: (box: Rect, r: number): PathCmd => ["C", box.x1, box.y1 + r - K * r, box.x1 + r - K * r, box.y1, box.x1 + r, box.y1],
};

/**
 * A rounded rectangle's wavy outline, open at a gap on the top edge ([gx1, gx2]) and one on the bottom
 * edge ([hx1, hx2]): two chains, each drawing clockwise away from one gap towards the other.
 */
function wavyFrameChains(box: Rect, r: number, amp: number, half: number, top: readonly [number, number], bottom: readonly [number, number]): Run[][] {
  const w = (ax: number, ay: number, bx: number, by: number) => wavyPath(ax, ay, bx, by, amp, half);
  return [
    [
      { path: [...w(top[1], box.y1, box.x2 - r, box.y1), corner.topRight(box, r)], dir: "right" },
      { path: [...w(box.x2, box.y1 + r, box.x2, box.y2 - r), corner.bottomRight(box, r)], dir: "down" },
      { path: w(box.x2 - r, box.y2, bottom[1], box.y2), dir: "left" },
    ],
    [
      { path: [...w(bottom[0], box.y2, box.x1 + r, box.y2), corner.bottomLeft(box, r)], dir: "left" },
      { path: [...w(box.x1, box.y2 - r, box.x1, box.y1 + r), corner.topLeft(box, r)], dir: "up" },
      { path: w(box.x1 + r, box.y1, top[0], box.y1), dir: "right" },
    ],
  ];
}

interface Cloud {
  /** The closed scalloped silhouette. */
  readonly fill: PathCmd[];
  /** Its outline as two chains: top then right side, bottom then left side (clockwise). */
  readonly chains: Run[][];
  /** How far the scallops reach outside `box`. */
  readonly reach: number;
}

/**
 * A cloud: scallops of about `bump` px chord bulging `bulge` × chord out of a rounded rectangle,
 * spaced evenly along its perimeter from the top-left corner's diagonal.
 */
function cloudShape(box: Rect, radius: number, bump: number, bulge: number): Cloud {
  const r = Math.min(radius, (box.x2 - box.x1) / 2, (box.y2 - box.y1) / 2);
  // The rounded rectangle as a dense clockwise polyline from the top-left corner's diagonal.
  const dense: [number, number][] = [];
  const arc = (cx: number, cy: number, fromDeg: number, toDeg: number) => {
    for (let step = 0; step <= 12; step++) {
      const deg = fromDeg + ((toDeg - fromDeg) * step) / 12;
      dense.push([cx + r * Math.cos((deg * Math.PI) / 180), cy + r * Math.sin((deg * Math.PI) / 180)]);
    }
  };
  arc(box.x1 + r, box.y1 + r, 225, 270);
  arc(box.x2 - r, box.y1 + r, 270, 360);
  arc(box.x2 - r, box.y2 - r, 0, 90);
  arc(box.x1 + r, box.y2 - r, 90, 180);
  arc(box.x1 + r, box.y1 + r, 180, 225);
  const lengths = [0];
  for (let at = 1; at < dense.length; at++) lengths.push(lengths[at - 1]! + Math.hypot(dense[at]![0] - dense[at - 1]![0], dense[at]![1] - dense[at - 1]![1]));
  const total = lengths[lengths.length - 1]!;
  const count = Math.max(10, Math.round(total / bump));
  const pointAt = (s: number): [number, number] => {
    let at = 1;
    while (at < lengths.length - 1 && lengths[at]! < s) at++;
    const span = lengths[at]! - lengths[at - 1]!;
    const t = span > 0 ? (s - lengths[at - 1]!) / span : 0;
    return [dense[at - 1]![0] + (dense[at]![0] - dense[at - 1]![0]) * t, dense[at - 1]![1] + (dense[at]![1] - dense[at - 1]![1]) * t];
  };
  const points = Array.from({ length: count + 1 }, (_, index) => pointAt((total * index) / count));
  type Bump = { cmd: PathCmd; side: "top" | "right" | "bottom" | "left"; from: [number, number] };
  const bumps: Bump[] = [];
  let reach = 0;
  for (let index = 0; index < count; index++) {
    const [ax, ay] = points[index]!;
    const [bx, by] = points[index + 1]!;
    const chord = Math.hypot(bx - ax, by - ay);
    const tx = (bx - ax) / chord;
    const ty = (by - ay) / chord;
    // Clockwise on screen (y down): the outward normal is the chord turned a quarter anticlockwise.
    const nx = ty;
    const ny = -tx;
    const k = (bulge * chord) / 0.75;
    const spread = 0.14 * chord;
    reach = Math.max(reach, bulge * chord);
    const side = Math.abs(nx) > Math.abs(ny) ? (nx > 0 ? "right" : "left") : ny < 0 ? "top" : "bottom";
    bumps.push({ cmd: ["C", ax + nx * k - tx * spread, ay + ny * k - ty * spread, bx + nx * k + tx * spread, by + ny * k + ty * spread, bx, by], side, from: [ax, ay] });
  }
  const fill: PathCmd[] = [["M", points[0]![0], points[0]![1]], ...bumps.map((bump) => bump.cmd), ["Z"]];
  const run = (side: Bump["side"], dir: Dir): Run | null => {
    const own = bumps.filter((bump) => bump.side === side);
    if (own.length === 0) return null;
    return { path: [["M", own[0]!.from[0], own[0]!.from[1]], ...own.map((bump) => bump.cmd)], dir };
  };
  const keep = (runs: (Run | null)[]) => runs.filter((one): one is Run => one !== null);
  return { fill, chains: [keep([run("top", "right"), run("right", "down")]), keep([run("bottom", "left"), run("left", "up")])], reach: reach + 0.02 * bump };
}

// ─── Text ───────────────────────────────────────────────────────────────────

interface TextSpec {
  readonly size: number;
  readonly min: number;
  readonly lines: number;
  readonly lineHeight: number;
}

/**
 * The quote fitted to `maxWidth` (shrunk before any word breaks), then balanced: the narrowest width
 * that keeps the same lines at the same size, so no lone last word hangs under a long line.
 */
function quoteBlock(c: Ctx, maxWidth: number, spec: TextSpec, face = c.serif): TextBlock {
  const at = (width: number, sizePx = spec.size * c.u) => wholeWordBlock({ text: c.quote, font: face, sizePx, minSizePx: Math.min(sizePx, spec.min * c.u), maxWidth: width, maxLines: spec.lines, lineHeight: spec.lineHeight }, c.measure);
  const fitted = at(maxWidth);
  if (fitted.lines.length < 2 || fitted.truncated) return fitted;
  const same = (block: TextBlock) => block.lines.length === fitted.lines.length && !block.truncated && block.sizePx === fitted.sizePx;
  let lo = fitted.width / fitted.lines.length;
  let hi = fitted.width;
  for (let step = 0; step < 10; step++) {
    const mid = (lo + hi) / 2;
    if (same(at(mid, fitted.sizePx))) hi = mid;
    else lo = mid;
  }
  const balanced = at(hi, fitted.sizePx);
  return same(balanced) ? balanced : fitted;
}

const blockHeight = (block: TextBlock) => (block.lines.length > 0 ? block.height : 0);

interface PlacedLine {
  readonly line: TextBlockLine;
  readonly index: number;
  readonly baseline: number;
  readonly anchorX: number;
  readonly anchor: "baseline-left" | "baseline-center";
}

function placeLines(block: TextBlock, x1: number, x2: number, top: number, align: "start" | "center"): PlacedLine[] {
  return block.lines.map((line, index) => {
    const at = lineAnchor(line, align, x1, x2);
    return { line, index, baseline: top + line.baseline, anchorX: at.x, anchor: at.anchor as PlacedLine["anchor"] };
  });
}

/** The quote's lines, each entering with `move` in its turn of `fadeIn` and leaving in reverse over `fadeOut`. */
function quoteLines(c: Ctx, block: TextBlock, placed: readonly PlacedLine[], colour: string, fadeIn: Beat, fadeOut: Beat, move: Move, leave: Move): Piece[] {
  const windows = sequentialFades(fadeIn, fadeOut, placed.length);
  return placed.map((at, index) =>
    blockTextPiece(block, {
      id: `quote:${at.index}`,
      z: Z.text,
      fromMs: c.input.fromMs,
      toMs: c.input.toMs,
      text: at.line.text,
      fill: colour,
      anchor: at.anchor,
      track: moveTrack({ x: at.anchorX, y: at.baseline }, { move, beat: windows[index]!.fadeIn }, { move: leave, beat: windows[index]!.fadeOut }),
      language: c.language,
    }),
  );
}

// ─── Attribution ────────────────────────────────────────────────────────────

interface AttrSpec {
  readonly name: number;
  readonly role: number;
  /** `stack`: author over role; `inline`: author then role on one baseline; `split`: author at the start edge, role at the end. */
  readonly layout: "stack" | "inline" | "split";
}

interface Attr {
  readonly spec: AttrSpec;
  readonly name: TextBlock;
  readonly role: TextBlock;
  readonly nameCap: number;
  readonly roleCap: number;
  readonly pairGap: number;
  readonly width: number;
  /** Cap top to the last baseline. */
  readonly caps: number;
  /** Cap top to the last line's descender; 0 when both are blank. */
  readonly height: number;
}

/** Between author and role on one line, u. */
const INLINE_GAP = 16;

function attribution(c: Ctx, maxWidth: number, spec: AttrSpec): Attr {
  const { u, measure } = c;
  const oneLine = spec.layout !== "stack";
  const gap = INLINE_GAP * u;
  // On one line the author comes first: the role keeps its natural width up to 30% of the line.
  const roleNatural = c.role.trim() === "" ? 0 : textBlock({ text: c.role, font: c.body, sizePx: spec.role * u, maxWidth: 1e9 }, measure).width;
  const nameMax = oneLine && roleNatural > 0 ? maxWidth - gap - Math.min(roleNatural, 0.3 * maxWidth) : maxWidth;
  const name = textBlock({ text: c.author, font: c.bodyBold, sizePx: spec.name * u, minSizePx: spec.name * 0.78 * u, maxWidth: nameMax }, measure);
  const roleMax = oneLine && name.lines.length > 0 ? Math.max(40 * u, maxWidth - name.width - gap) : maxWidth;
  const role = textBlock({ text: c.role, font: c.body, sizePx: spec.role * u, minSizePx: spec.role * 0.8 * u, maxWidth: roleMax }, measure);
  const hasName = name.lines.length > 0;
  const roleShown = role.lines.length > 0;
  const nameCap = hasName ? c.bodyBold.capHeight * name.sizePx : 0;
  const roleCap = roleShown ? c.body.capHeight * role.sizePx : 0;
  const both = hasName && roleShown;
  const descent = roleShown ? 0.24 * role.sizePx : hasName ? 0.24 * name.sizePx : 0;
  if (oneLine) {
    const caps = Math.max(nameCap, roleCap);
    return { spec, name, role, nameCap, roleCap, pairGap: 0, width: name.width + role.width + (both ? gap : 0), caps, height: caps > 0 ? caps + descent : 0 };
  }
  const pairGap = both ? 0.5 * spec.name * u : 0;
  const caps = nameCap + pairGap + roleCap;
  return { spec, name, role, nameCap, roleCap, pairGap, width: Math.max(name.width, role.width), caps, height: caps > 0 ? caps + descent : 0 };
}

interface AttrDraw {
  /** The slot the attribution sits in (already mirrored), and its cap top. */
  readonly x1: number;
  readonly x2: number;
  readonly top: number;
  readonly align: "start" | "center";
  readonly fadeIn: Beat;
  readonly fadeOut: Beat;
  readonly enter: Move;
  readonly leave: Move;
  readonly nameColour: string;
  readonly roleColour: string;
}

/** The author and role pieces, entering in turn (author first) and leaving in reverse. */
function drawAttribution(c: Ctx, a: Attr, o: AttrDraw): Piece[] {
  type Run = { id: string; block: TextBlock; line: TextBlockLine; x: number; anchor: "baseline-left" | "baseline-center"; baseline: number; colour: string };
  const runs: Run[] = [];
  const nameLine = a.name.lines[0];
  const roleLine = a.role.lines[0];
  if (a.spec.layout === "stack") {
    const nameBaseline = o.top + a.nameCap;
    const roleBaseline = (nameLine ? nameBaseline + a.pairGap : o.top) + a.roleCap;
    if (nameLine) {
      const at = lineAnchor(nameLine, o.align, o.x1, o.x2);
      runs.push({ id: "author", block: a.name, line: nameLine, x: at.x, anchor: at.anchor as Run["anchor"], baseline: nameBaseline, colour: o.nameColour });
    }
    if (roleLine) {
      const at = lineAnchor(roleLine, o.align, o.x1, o.x2);
      runs.push({ id: "role", block: a.role, line: roleLine, x: at.x, anchor: at.anchor as Run["anchor"], baseline: roleBaseline, colour: o.roleColour });
    }
  } else {
    const baseline = o.top + a.caps;
    const nameW = nameLine?.width ?? 0;
    const roleW = roleLine?.width ?? 0;
    // Reading order: the author first, from the start edge (the right in a right-to-left layout).
    let nameX: number;
    let roleX: number;
    if (a.spec.layout === "split") {
      nameX = c.rtl ? o.x2 - nameW : o.x1;
      roleX = c.rtl ? o.x1 : o.x2 - roleW;
    } else {
      const left = o.align === "center" ? (o.x1 + o.x2) / 2 - a.width / 2 : c.rtl ? o.x2 - a.width : o.x1;
      nameX = c.rtl ? left + a.width - nameW : left;
      roleX = c.rtl ? left : left + a.width - roleW;
      if (!nameLine || !roleLine) {
        nameX = left;
        roleX = left;
      }
    }
    if (nameLine) runs.push({ id: "author", block: a.name, line: nameLine, x: nameX, anchor: "baseline-left", baseline, colour: o.nameColour });
    if (roleLine) runs.push({ id: "role", block: a.role, line: roleLine, x: roleX, anchor: "baseline-left", baseline, colour: o.roleColour });
  }
  const windows = sequentialFades(o.fadeIn, o.fadeOut, runs.length);
  return runs.map((run, index) =>
    blockTextPiece(run.block, {
      id: run.id,
      z: Z.text,
      fromMs: c.input.fromMs,
      toMs: c.input.toMs,
      text: run.line.text,
      fill: run.colour,
      anchor: run.anchor,
      track: moveTrack({ x: run.x, y: run.baseline }, { move: o.enter, beat: windows[index]!.fadeIn }, { move: o.leave, beat: windows[index]!.fadeOut }),
      language: c.language,
    }),
  );
}

/** The quote and the attribution under it, `gap` apart when both show. */
function textStack(quote: TextBlock, attr: Attr, gap: number): { attrTop: number; height: number } {
  const q = blockHeight(quote);
  const attrTop = q > 0 && attr.height > 0 ? q + gap : q;
  return { attrTop, height: attr.height > 0 ? attrTop + attr.height : q };
}

// ─── Wavy margin quote ──────────────────────────────────────────────────────

const WAVY = {
  card: { max: 800, min: 520, radius: 34, minHeight: 250 },
  inset: 28,
  frameRadius: 22,
  pad: { x: 46, top: 56, bottom: 46 },
  wave: { amp: 4, half: 12, stroke: 4.5 },
  mark: { height: 50, pad: 12, lead: 22 },
  quote: { size: 50, min: 34, lines: 5, lineHeight: 1.24 },
  attrGap: 34,
  attr: { name: 27, role: 23, layout: "inline" },
} as const;

function wavyMarginQuote(input: GraphicBuildInput): GraphicBuildResult {
  const L = WAVY;
  const c = context(input);
  const { u, ph, centre } = c;
  const edge = (L.inset + L.pad.x) * u;
  const inner = L.card.max * u - 2 * edge;
  const quote = quoteBlock(c, inner, L.quote);
  const attr = attribution(c, inner, L.attr);
  const stack = textStack(quote, attr, L.attrGap * u);
  const cardW = clamp(Math.max(quote.width, attr.width) + 2 * edge, L.card.min * u, L.card.max * u);
  const padY = (2 * L.inset + L.pad.top + L.pad.bottom) * u;
  const cardH = Math.max(L.card.minHeight * u, stack.height + padY);
  const card: Rect = { x1: centre.x - cardW / 2, y1: centre.y - cardH / 2, x2: centre.x + cardW / 2, y2: centre.y + cardH / 2 };
  const frame: Rect = { x1: card.x1 + L.inset * u, y1: card.y1 + L.inset * u, x2: card.x2 - L.inset * u, y2: card.y2 - L.inset * u };
  const r = L.frameRadius * u;
  const markH = L.mark.height * u;
  const gapW = markWidth(markH) + 2 * L.mark.pad * u;
  const gx1 = frame.x1 + r + L.mark.lead * u;
  const hx2 = frame.x2 - r - L.mark.lead * u;
  const top: [number, number] = [gx1, gx1 + gapW];
  const bottom: [number, number] = [hx2 - gapW, hx2];
  const pieces: Piece[] = [];

  pieces.push(shape(c, "card", Z.panel, rectPath(cardW, cardH, L.card.radius * u), c.panel, moveTrack(centre, { move: lift(u, 30), beat: introSpan(ph, 0, 0.3) }, { move: combine(sink(20 * u), fade()), beat: outroSpan(ph, 0.72, 1) }), { shadows: [softShadow(u, 0.26)] }));
  const chains = wavyFrameChains(frame, r, L.wave.amp * u, L.wave.half * u, top, bottom);
  for (const [index, chain] of chains.entries()) pieces.push(...drawChain(c, `outline:${index}`, chain, { width: L.wave.stroke * u, colour: c.accent }, introSpan(ph, 0.12, 0.62), outroSpan(ph, 0.3, 0.7)));

  const openAt = { x: mx(c, (top[0] + top[1]) / 2), y: frame.y1 };
  const closeAt = { x: mx(c, (bottom[0] + bottom[1]) / 2), y: frame.y2 };
  pieces.push(shape(c, "mark-open", Z.mark, quoteMarkPath(markH), c.accent, moveTrack(openAt, { move: popOpaque(0), beat: introSpan(ph, 0.46, 0.74) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.22, 0.45) })));
  pieces.push(shape(c, "mark-close", Z.mark, halfTurn(quoteMarkPath(markH)), c.accent, moveTrack(closeAt, { move: popOpaque(0), beat: introSpan(ph, 0.54, 0.82) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.26, 0.5) })));

  const slot = { x1: frame.x1 + L.pad.x * u, x2: frame.x2 - L.pad.x * u };
  const textTop = card.y1 + (cardH - stack.height) / 2 + ((L.pad.top - L.pad.bottom) * u) / 2;
  pieces.push(...quoteLines(c, quote, placeLines(quote, slot.x1, slot.x2, textTop, "start"), c.ink, introSpan(ph, 0.36, 0.8), outroSpan(ph, 0.12, 0.42), rise(12 * u), exitMove(u)));
  pieces.push(...drawAttribution(c, attr, { ...slot, top: textTop + stack.attrTop, align: "start", fadeIn: introSpan(ph, 0.7, 1), fadeOut: outroSpan(ph, 0, 0.14), enter: rise(10 * u), leave: fade(), nameColour: c.ink, roleColour: c.muted }));
  return result(c, pieces);
}

// ─── Offset reply paper ─────────────────────────────────────────────────────

const OFFSET = {
  card: { max: 780, min: 480, padX: 50, padTop: 48, padBottom: 46, radius: 22, minHeight: 200 },
  offset: 24,
  tail: { inset: 56, width: 60, height: 46 },
  quote: { size: 50, min: 34, lines: 5, lineHeight: 1.2 },
  footerGap: 32,
  rule: { width: 34, height: 5, gap: 16 },
  attr: { name: 27, role: 23, layout: "stack" },
} as const;

function offsetReplyPaper(input: GraphicBuildInput): GraphicBuildResult {
  const L = OFFSET;
  const c = context(input);
  const { u, ph, centre } = c;
  const inner = (L.card.max - 2 * L.card.padX) * u;
  const ruleW = (L.rule.width + L.rule.gap) * u;
  const quote = quoteBlock(c, inner, L.quote);
  const attr = attribution(c, inner - ruleW, L.attr);
  const footerW = attr.height > 0 ? attr.width + ruleW : 0;
  const stack = textStack(quote, attr, L.footerGap * u);
  const cardW = clamp(Math.max(quote.width, footerW) + 2 * L.card.padX * u, L.card.min * u, L.card.max * u);
  const cardH = Math.max(L.card.minHeight * u, stack.height + (L.card.padTop + L.card.padBottom) * u);
  const off = L.offset * u;
  const tail: Tail = { side: c.rtl ? "bottom-right" : "bottom-left", inset: L.tail.inset * u, width: L.tail.width * u, height: L.tail.height * u };
  // The front card and the rear panel (with its tail) together are centred.
  const front = { x: mx(c, centre.x + off / 2), y: centre.y - off / 2 - tail.height / 2 };
  const rear = { x: front.x + mdx(c, -off), y: front.y + off };
  const pieces: Piece[] = [];

  pieces.push(shape(c, "rear", Z.back, panelPath(cardW, cardH, L.card.radius * u, tail), c.accent, moveTrack(rear, { move: slide(mdx(c, -70 * u), 0), beat: introSpan(ph, 0, 0.34) }, { move: fade(), beat: outroSpan(ph, 0.8, 1) })));
  const land: Move = { pose: { dy: -44 * u, scale: 1.04 }, ease: "outQuint", fadeShare: 0.4 };
  const settle: Move = { pose: { dx: mdx(c, -off), dy: off }, ease: "inOut", fadeShare: 0.4 };
  pieces.push(shape(c, "card", Z.panel, rectPath(cardW, cardH, L.card.radius * u), c.panel, moveTrack(front, { move: land, beat: introSpan(ph, 0.2, 0.56) }, { move: settle, beat: outroSpan(ph, 0.4, 0.8) }), { shadows: [softShadow(u, 0.22)] }));

  const left = front.x - cardW / 2 + L.card.padX * u;
  const slot = { x1: left, x2: front.x + cardW / 2 - L.card.padX * u };
  const textTop = front.y - cardH / 2 + (cardH - stack.height) / 2 + ((L.card.padTop - L.card.padBottom) * u) / 2;
  pieces.push(...quoteLines(c, quote, placeLines(quote, slot.x1, slot.x2, textTop, "start"), c.ink, introSpan(ph, 0.46, 0.82), outroSpan(ph, 0.12, 0.38), rise(12 * u), exitMove(u)));
  if (attr.height > 0) {
    const footerTop = textTop + stack.attrTop;
    const ruleY = footerTop + (attr.nameCap > 0 ? attr.nameCap : attr.roleCap) / 2;
    const ruleX1 = c.rtl ? slot.x2 - L.rule.width * u : slot.x1;
    const ruleBox = { x1: ruleX1, y1: ruleY - (L.rule.height / 2) * u, x2: ruleX1 + L.rule.width * u, y2: ruleY + (L.rule.height / 2) * u };
    const ruleAt = midOf(ruleBox);
    pieces.push(shape(c, "rule", Z.line, rectPath(L.rule.width * u, L.rule.height * u, (L.rule.height / 2) * u), c.accent, still(ruleAt.x, ruleAt.y), { clip: sideClip(ruleBox, startSide(c), introSpan(ph, 0.62, 0.84), outroSpan(ph, 0.04, 0.24)) }));
    const attrSlot = c.rtl ? { x1: slot.x1, x2: slot.x2 - ruleW } : { x1: slot.x1 + ruleW, x2: slot.x2 };
    pieces.push(...drawAttribution(c, attr, { ...attrSlot, top: footerTop, align: "start", fadeIn: introSpan(ph, 0.72, 1), fadeOut: outroSpan(ph, 0, 0.16), enter: rise(10 * u), leave: fade(), nameColour: c.ink, roleColour: c.muted }));
  }
  return result(c, pieces);
}

// ─── Open line thought ──────────────────────────────────────────────────────

const OPEN = {
  base: { max: 720, min: 420, radius: 80, minHeight: 190 },
  pad: { x: 46, y: 40 },
  bump: 64,
  bulge: 0.34,
  stroke: 5,
  quote: { size: 46, min: 32, lines: 5, lineHeight: 1.22 },
  attrGap: 24,
  attr: { name: 25, role: 21, layout: "stack" },
  /** Thought rings, relative to the base's bottom-left corner: nearest the cloud first. */
  dots: [{ r: 19, x: 34, y: 70 }, { r: 13, x: -6, y: 116 }, { r: 8, x: -36, y: 150 }],
  ring: 4.5,
} as const;

function openLineThought(input: GraphicBuildInput): GraphicBuildResult {
  const L = OPEN;
  const c = context(input);
  const { u, ph, centre } = c;
  const inner = (L.base.max - 2 * L.pad.x) * u;
  const quote = quoteBlock(c, inner, L.quote);
  const attr = attribution(c, inner, L.attr);
  const stack = textStack(quote, attr, L.attrGap * u);
  const baseW = clamp(Math.max(quote.width, attr.width) + 2 * L.pad.x * u, L.base.min * u, L.base.max * u);
  const baseH = Math.max(L.base.minHeight * u, stack.height + 2 * L.pad.y * u);
  const probe = cloudShape({ x1: 0, y1: 0, x2: baseW, y2: baseH }, L.base.radius * u, L.bump * u, L.bulge);
  const lastDot = L.dots[L.dots.length - 1]!;
  const below = (lastDot.y + lastDot.r) * u;
  const groupH = probe.reach + baseH + below;
  const base: Rect = { x1: centre.x - baseW / 2, y1: centre.y - groupH / 2 + probe.reach, x2: centre.x + baseW / 2, y2: centre.y - groupH / 2 + probe.reach + baseH };
  const cloud = cloudShape(base, L.base.radius * u, L.bump * u, L.bulge);
  const pieces: Piece[] = [];

  pieces.push(shape(c, "cloud", Z.fill, mpath(c, cloud.fill), c.panel, moveTrack({ x: 0, y: 0 }, { move: fade(), beat: introSpan(ph, 0.28, 0.52) }, { move: fade(), beat: outroSpan(ph, 0.42, 0.66) })));
  pieces.push(...drawChain(c, "outline:0", cloud.chains[0]!, { width: L.stroke * u, colour: c.accent }, introSpan(ph, 0.22, 0.7), outroSpan(ph, 0.36, 0.84)));
  pieces.push(...drawChain(c, "outline:1", cloud.chains[1]!, { width: L.stroke * u, colour: c.accent }, introSpan(ph, 0.22, 0.7), outroSpan(ph, 0.36, 0.84)));
  // The rings rise from the farthest towards the cloud and leave top to bottom.
  L.dots.forEach((dot, index) => {
    const at = { x: mx(c, base.x1 + dot.x * u), y: base.y2 + dot.y * u };
    const turn = L.dots.length - 1 - index;
    const track = moveTrack(at, { move: popOpaque(0), beat: introSpan(ph, 0.08 * turn, 0.08 * turn + 0.2) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.6 + 0.1 * index, 0.8 + 0.1 * index) });
    pieces.push({ id: `dot:${index}`, kind: "shape", z: Z.line, fromMs: input.fromMs, toMs: input.toMs, track, path: ellipsePath(0, 0, dot.r * u), stroke: { widthPx: L.ring * u, colour: c.accent } });
  });

  const textTop = base.y1 + (baseH - stack.height) / 2;
  const slot = { x1: base.x1 + L.pad.x * u, x2: base.x2 - L.pad.x * u };
  pieces.push(...quoteLines(c, quote, placeLines(quote, slot.x1, slot.x2, textTop, "center"), c.ink, introSpan(ph, 0.5, 0.84), outroSpan(ph, 0.1, 0.4), fadeScale(0.94), fade()));
  pieces.push(...drawAttribution(c, attr, { ...slot, top: textTop + stack.attrTop, align: "center", fadeIn: introSpan(ph, 0.72, 1), fadeOut: outroSpan(ph, 0, 0.12), enter: fadeScale(0.94), leave: fade(), nameColour: c.ink, roleColour: c.muted }));
  return result(c, pieces);
}

// ─── Double quote frame ─────────────────────────────────────────────────────

const DOUBLE = {
  plate: { max: 800, min: 500, radius: 8, minHeight: 230 },
  outer: 20,
  inner: 34,
  stroke: 3,
  pad: { x: 42, top: 46, bottom: 52 },
  quote: { size: 48, min: 32, lines: 5, lineHeight: 1.26 },
  attr: { name: 25, role: 21, layout: "inline" },
  gapPad: 16,
} as const;

function doubleQuoteFrame(input: GraphicBuildInput): GraphicBuildResult {
  const L = DOUBLE;
  const c = context(input);
  const { u, ph, centre } = c;
  const quoteMax = (L.plate.max - 2 * (L.inner + L.pad.x)) * u;
  const quote = quoteBlock(c, quoteMax, L.quote);
  const attr = attribution(c, (L.plate.max - 2 * (L.inner + L.gapPad + 24)) * u, L.attr);
  const plateW = clamp(Math.max(quote.width + 2 * (L.inner + L.pad.x) * u, attr.width + 2 * (L.inner + L.gapPad + 24) * u), L.plate.min * u, L.plate.max * u);
  const plateH = Math.max(L.plate.minHeight * u, blockHeight(quote) + (2 * L.inner + L.pad.top + L.pad.bottom) * u);
  const plate: Rect = { x1: centre.x - plateW / 2, y1: centre.y - plateH / 2, x2: centre.x + plateW / 2, y2: centre.y + plateH / 2 };
  const inset = (by: number): Rect => ({ x1: plate.x1 + by * u, y1: plate.y1 + by * u, x2: plate.x2 - by * u, y2: plate.y2 - by * u });
  const O = inset(L.outer);
  const I = inset(L.inner);
  const half = attr.height > 0 ? attr.width / 2 + L.gapPad * u : 0;
  const gx1 = centre.x - half;
  const gx2 = centre.x + half;
  const pieces: Piece[] = [];

  pieces.push(shape(c, "plate", Z.panel, rectPath(plateW, plateH, L.plate.radius * u), c.panel, moveTrack(centre, { move: fadeScale(0.96), beat: introSpan(ph, 0, 0.3) }, { move: fade(), beat: outroSpan(ph, 0.76, 1) }), { shadows: [softShadow(u, 0.24)] }));
  // The outer frame draws anticlockwise from the gap's start, the inner one clockwise from its end.
  const outer: Run[] = [lineRun(gx1, O.y2, O.x1, O.y2, "left"), lineRun(O.x1, O.y2, O.x1, O.y1, "up"), lineRun(O.x1, O.y1, O.x2, O.y1, "right"), lineRun(O.x2, O.y1, O.x2, O.y2, "down"), lineRun(O.x2, O.y2, gx2, O.y2, "left")];
  const innerRuns: Run[] = [lineRun(gx2, I.y2, I.x2, I.y2, "right"), lineRun(I.x2, I.y2, I.x2, I.y1, "up"), lineRun(I.x2, I.y1, I.x1, I.y1, "left"), lineRun(I.x1, I.y1, I.x1, I.y2, "down"), lineRun(I.x1, I.y2, gx1, I.y2, "right")];
  const stroke = { width: L.stroke * u, colour: c.accent };
  pieces.push(...drawChain(c, "frame-outer", outer, stroke, introSpan(ph, 0.14, 0.6), outroSpan(ph, 0.36, 0.78)));
  pieces.push(...drawChain(c, "frame-inner", innerRuns, stroke, introSpan(ph, 0.26, 0.72), outroSpan(ph, 0.32, 0.74)));

  const textTop = I.y1 + L.pad.top * u + (I.y2 - I.y1 - (L.pad.top + L.pad.bottom) * u - blockHeight(quote)) / 2;
  pieces.push(...quoteLines(c, quote, placeLines(quote, I.x1 + L.pad.x * u, I.x2 - L.pad.x * u, textTop, "center"), c.ink, introSpan(ph, 0.5, 0.84), outroSpan(ph, 0.1, 0.42), rise(10 * u), exitMove(u)));
  const rowY = (O.y2 + I.y2) / 2;
  pieces.push(...drawAttribution(c, attr, { x1: gx1, x2: gx2, top: rowY - attr.caps / 2, align: "center", fadeIn: introSpan(ph, 0.74, 1), fadeOut: outroSpan(ph, 0, 0.2), enter: rise(6 * u), leave: fade(), nameColour: c.ink, roleColour: c.muted }));
  return result(c, pieces);
}

// ─── Quote punctuation ──────────────────────────────────────────────────────

const PUNCT = {
  plate: { max: 700, min: 440, padX: 74, padY: 68, radius: 26, minHeight: 230 },
  mark: 112,
  travel: 40,
  quote: { size: 50, min: 32, lines: 6, lineHeight: 1.22 },
  attrGap: 28,
  attr: { name: 25, role: 21, layout: "inline" },
} as const;

function quotePunctuation(input: GraphicBuildInput): GraphicBuildResult {
  const L = PUNCT;
  const c = context(input);
  const { u, ph, centre } = c;
  const inner = (L.plate.max - 2 * L.plate.padX) * u;
  const quote = quoteBlock(c, inner, L.quote);
  const attr = attribution(c, inner, L.attr);
  const stack = textStack(quote, attr, L.attrGap * u);
  const plateW = clamp(Math.max(quote.width, attr.width) + 2 * L.plate.padX * u, L.plate.min * u, L.plate.max * u);
  const plateH = Math.max(L.plate.minHeight * u, stack.height + 2 * L.plate.padY * u);
  const plate: Rect = { x1: centre.x - plateW / 2, y1: centre.y - plateH / 2, x2: centre.x + plateW / 2, y2: centre.y + plateH / 2 };
  const markH = L.mark * u;
  const travel = L.travel * u;
  const pieces: Piece[] = [];

  // The marks travel in from opposite corners; the plate grows between them.
  const markMove = (sx: number, sy: number, ease: "outQuint" | "in", fadeShare: number): Move => ({ pose: { dx: sx * travel, dy: sy * travel, scale: 0.6 }, ease, fadeShare });
  const openAt = { x: mx(c, plate.x1), y: plate.y1 };
  const closeAt = { x: mx(c, plate.x2), y: plate.y2 };
  const s = c.rtl ? -1 : 1;
  pieces.push(shape(c, "mark-open", Z.mark, quoteMarkPath(markH), c.accent, moveTrack(openAt, { move: markMove(-s, -1, "outQuint", 0.5), beat: introSpan(ph, 0, 0.34) }, { move: markMove(-s, -1, "in", 1), beat: outroSpan(ph, 0.58, 1) })));
  pieces.push(shape(c, "mark-close", Z.mark, halfTurn(quoteMarkPath(markH)), c.accent, moveTrack(closeAt, { move: markMove(s, 1, "outQuint", 0.5), beat: introSpan(ph, 0.06, 0.4) }, { move: markMove(s, 1, "in", 1), beat: outroSpan(ph, 0.58, 1) })));
  pieces.push(shape(c, "plate", Z.panel, rectPath(plateW, plateH, L.plate.radius * u), c.panel, moveTrack(centre, { move: growOpaque, beat: introSpan(ph, 0.2, 0.56) }, { move: { pose: { scale: 0, opacity: 1 }, ease: "in", fadeShare: 1 }, beat: outroSpan(ph, 0.4, 0.78) })));

  const textTop = plate.y1 + (plateH - stack.height) / 2;
  const slot = { x1: plate.x1 + L.plate.padX * u, x2: plate.x2 - L.plate.padX * u };
  pieces.push(...quoteLines(c, quote, placeLines(quote, slot.x1, slot.x2, textTop, "center"), c.ink, introSpan(ph, 0.46, 0.84), outroSpan(ph, 0.08, 0.4), rise(12 * u), exitMove(u)));
  pieces.push(...drawAttribution(c, attr, { ...slot, top: textTop + stack.attrTop, align: "center", fadeIn: introSpan(ph, 0.74, 1), fadeOut: outroSpan(ph, 0, 0.14), enter: rise(8 * u), leave: fade(), nameColour: c.accent, roleColour: c.muted }));
  return result(c, pieces);
}

// ─── Margin thought ─────────────────────────────────────────────────────────

const MARGIN = {
  card: { max: 740, min: 460, padX: 44, padTop: 46, radius: 14, minHeight: 210 },
  bracket: { gap: 30, serif: 20, stroke: 8 },
  quote: { size: 48, min: 32, lines: 5, lineHeight: 1.24 },
  margin: { gap: 30, height: 72, rule: 2 },
  attr: { name: 24, role: 21, layout: "split" },
} as const;

function marginThought(input: GraphicBuildInput): GraphicBuildResult {
  const L = MARGIN;
  const c = context(input);
  const { u, ph, centre } = c;
  const inner = (L.card.max - 2 * L.card.padX) * u;
  const quote = quoteBlock(c, inner, L.quote);
  const attr = attribution(c, inner, L.attr);
  const cardW = clamp(Math.max(quote.width, attr.width) + 2 * L.card.padX * u, L.card.min * u, L.card.max * u);
  const quoteH = blockHeight(quote);
  // The lower margin (rule and attribution) only when there is an attribution.
  const band = attr.height > 0 ? (L.margin.gap + L.margin.height) * u : L.card.padTop * u;
  const cardH = Math.max(L.card.minHeight * u, L.card.padTop * u + quoteH + band);
  const B = L.bracket;
  const lead = (B.stroke / 2 + B.gap) * u;
  const groupW = lead + cardW;
  const left = centre.x - groupW / 2;
  const card: Rect = { x1: left + lead, y1: centre.y - cardH / 2, x2: left + groupW, y2: centre.y + cardH / 2 };
  const pieces: Piece[] = [];

  // The bracket draws first: top serif in, down the margin, bottom serif out.
  const bx = left + (B.stroke / 2) * u;
  const serif = B.serif * u;
  const bracket: Run[] = [lineRun(bx + serif, card.y1, bx, card.y1, "left"), lineRun(bx, card.y1, bx, card.y2, "down"), lineRun(bx, card.y2, bx + serif, card.y2, "right")];
  pieces.push(...drawChain(c, "bracket", bracket, { width: B.stroke * u, colour: c.accent }, introSpan(ph, 0, 0.4), outroSpan(ph, 0.6, 0.96)));
  // The note unfolds out of the bracket.
  const cardBox = mrect(c, card);
  const cardAt = midOf(cardBox);
  pieces.push(shape(c, "card", Z.panel, rectPath(cardW, cardH, L.card.radius * u), c.panel, still(cardAt.x, cardAt.y), { clip: sideClip(cardBox, startSide(c), introSpan(ph, 0.2, 0.56), outroSpan(ph, 0.44, 0.78)) }));

  const slot = { x1: card.x1 + L.card.padX * u, x2: card.x2 - L.card.padX * u };
  const mslot = mrect(c, { x1: slot.x1, y1: 0, x2: slot.x2, y2: 0 });
  const quoteTop = card.y1 + L.card.padTop * u + (cardH - L.card.padTop * u - band - quoteH) / 2;
  pieces.push(...quoteLines(c, quote, placeLines(quote, mslot.x1, mslot.x2, quoteTop, "start"), c.ink, introSpan(ph, 0.4, 0.78), outroSpan(ph, 0.1, 0.42), rise(12 * u), exitMove(u)));

  if (attr.height === 0) return result(c, pieces);
  const bandTop = card.y2 - L.margin.height * u;
  const ruleBox = { x1: mslot.x1, y1: bandTop - (L.margin.rule / 2) * u, x2: mslot.x2, y2: bandTop + (L.margin.rule / 2) * u };
  const ruleAt = midOf(ruleBox);
  pieces.push(shape(c, "rule", Z.line, rectPath(ruleBox.x2 - ruleBox.x1, ruleBox.y2 - ruleBox.y1, 0), neutralTrack(c.panel, c.ink, 0.18), still(ruleAt.x, ruleAt.y), { clip: sideClip(ruleBox, startSide(c), introSpan(ph, 0.56, 0.82), outroSpan(ph, 0.2, 0.42)) }));
  const bandMid = bandTop + (L.margin.height * u) / 2;
  pieces.push(...drawAttribution(c, attr, { x1: mslot.x1, x2: mslot.x2, top: bandMid - attr.caps / 2, align: "start", fadeIn: introSpan(ph, 0.7, 1), fadeOut: outroSpan(ph, 0, 0.2), enter: slide(mdx(c, -24 * u), 0), leave: fade(), nameColour: c.ink, roleColour: c.muted }));
  return result(c, pieces);
}

// ─── Cloud quote ────────────────────────────────────────────────────────────

const CLOUD = {
  base: { max: 700, min: 420, radius: 100, minHeight: 190 },
  pad: { x: 56, y: 44 },
  bump: 118,
  bulge: 0.27,
  quote: { size: 50, min: 32, lines: 5, lineHeight: 1.18 },
  pill: { gap: 30, height: 60, padX: 26, inset: 14 },
  attr: { name: 25, role: 21, layout: "inline" },
  /** Thought dots, relative to the base's bottom-right corner: nearest the cloud first. */
  dots: [{ r: 22, x: -34, y: 66 }, { r: 14, x: 6, y: 108 }, { r: 9, x: 36, y: 138 }],
} as const;

function cloudQuote(input: GraphicBuildInput): GraphicBuildResult {
  const L = CLOUD;
  const c = context(input);
  const { u, ph, centre } = c;
  const inner = (L.base.max - 2 * L.pad.x) * u;
  const quote = quoteBlock(c, inner, L.quote);
  const attr = attribution(c, (L.base.max - 160 - 2 * L.pill.padX) * u, L.attr);
  const baseW = clamp(Math.max(quote.width + 2 * L.pad.x * u, attr.width + (2 * L.pill.padX + 160) * u), L.base.min * u, L.base.max * u);
  const baseH = Math.max(L.base.minHeight * u, blockHeight(quote) + 2 * L.pad.y * u);
  const probe = cloudShape({ x1: 0, y1: 0, x2: baseW, y2: baseH }, L.base.radius * u, L.bump * u, L.bulge);
  const pillH = attr.height > 0 ? L.pill.height * u : 0;
  const pillTopOff = probe.reach + L.pill.gap * u;
  const lastDot = L.dots[L.dots.length - 1]!;
  const below = Math.max(pillH > 0 ? pillTopOff + pillH : 0, (lastDot.y + lastDot.r) * u);
  const groupH = probe.reach + baseH + below;
  const baseTop = centre.y - groupH / 2 + probe.reach;
  const base: Rect = { x1: centre.x - baseW / 2, y1: baseTop, x2: centre.x + baseW / 2, y2: baseTop + baseH };
  const cloud = cloudShape(base, L.base.radius * u, L.bump * u, L.bulge);
  const pieces: Piece[] = [];

  // The dots pop from the farthest towards the cloud, which then opens out of the corner they lead to.
  L.dots.forEach((dot, index) => {
    const at = { x: mx(c, base.x2 + dot.x * u), y: base.y2 + dot.y * u };
    const turn = L.dots.length - 1 - index;
    pieces.push(shape(c, `dot:${index}`, Z.panel, ellipsePath(0, 0, dot.r * u), c.panel, moveTrack(at, { move: popOpaque(0), beat: introSpan(ph, 0.07 * turn, 0.07 * turn + 0.22) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.56 + 0.1 * index, 0.8 + 0.1 * index) })));
  });
  const pivot = { x: mx(c, base.x2 - 0.2 * baseW), y: base.y2 };
  pieces.push(shape(c, "cloud", Z.panel, movePath(mpath(c, cloud.fill), -pivot.x, -pivot.y), c.panel, moveTrack(pivot, { move: popOpaque(0), beat: introSpan(ph, 0.18, 0.56) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.42, 0.8) }), { shadows: [softShadow(u, 0.24)] }));

  const textTop = base.y1 + (baseH - blockHeight(quote)) / 2;
  pieces.push(...quoteLines(c, quote, placeLines(quote, base.x1 + L.pad.x * u, base.x2 - L.pad.x * u, textTop, "center"), c.ink, introSpan(ph, 0.46, 0.82), outroSpan(ph, 0.06, 0.4), rise(12 * u), exitMove(u)));

  if (attr.height > 0) {
    const pillW = attr.width + 2 * L.pill.padX * u;
    const pillBox = mrect(c, { x1: base.x1 + L.pill.inset * u, y1: base.y2 + pillTopOff, x2: base.x1 + L.pill.inset * u + pillW, y2: base.y2 + pillTopOff + pillH });
    const pillAt = midOf(pillBox);
    pieces.push(shape(c, "pill", Z.tag, rectPath(pillW, pillH, pillH / 2), c.accent, moveTrack(pillAt, { move: popOpaque(0), beat: introSpan(ph, 0.6, 0.84) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.22, 0.48) })));
    const ink = contrastText(c.accent);
    pieces.push(...drawAttribution(c, attr, { x1: pillBox.x1 + L.pill.padX * u, x2: pillBox.x2 - L.pill.padX * u, top: pillAt.y - attr.caps / 2, align: "center", fadeIn: introSpan(ph, 0.76, 1), fadeOut: outroSpan(ph, 0, 0.2), enter: fade(), leave: fade(), nameColour: ink, roleColour: mixColour(ink, c.accent, 0.2) }).map((piece) => ({ ...piece, z: Z.tagText })));
  }
  return result(c, pieces);
}

// ─── Big quote burst ────────────────────────────────────────────────────────

const BURST = {
  block: { max: 840, min: 540, padX: 56, padTop: 50, padBottom: 52, radius: 36, minHeight: 180 },
  tail: { inset: 64, width: 74, height: 60 },
  quote: { size: 58, min: 36, lines: 5, lineHeight: 1.12 },
  strip: { gap: 54, height: 58, padX: 24, radius: 10, clear: 24, edge: 12 },
  attr: { name: 25, role: 21, layout: "inline" },
  stars: { big: 21, small: 13 },
} as const;

function bigQuoteBurst(input: GraphicBuildInput): GraphicBuildResult {
  const L = BURST;
  const c = context(input);
  const { u, ph, centre } = c;
  const S = L.strip;
  const tailSpan = (L.tail.inset + L.tail.width + S.clear + S.edge) * u;
  const quote = quoteBlock(c, (L.block.max - 2 * L.block.padX) * u, L.quote, c.serifBold);
  const attr = attribution(c, L.block.max * u - tailSpan - 2 * S.padX * u, L.attr);
  const blockW = clamp(Math.max(quote.width + 2 * L.block.padX * u, attr.width + 2 * S.padX * u + tailSpan), L.block.min * u, L.block.max * u);
  const blockH = Math.max(L.block.minHeight * u, blockHeight(quote) + (L.block.padTop + L.block.padBottom) * u);
  const tail: Tail = { side: c.rtl ? "bottom-right" : "bottom-left", inset: L.tail.inset * u, width: L.tail.width * u, height: L.tail.height * u };
  const stripH = attr.height > 0 ? S.height * u : 0;
  const below = Math.max(tail.height, stripH > 0 ? S.gap * u + stripH : 0);
  const blockAt = { x: centre.x, y: centre.y - below / 2 };
  const block: Rect = { x1: blockAt.x - blockW / 2, y1: blockAt.y - blockH / 2, x2: blockAt.x + blockW / 2, y2: blockAt.y + blockH / 2 };
  const pieces: Piece[] = [];

  // The block grows out of its tail's tip.
  const tip = tailTip(blockW, blockH, tail);
  const pivot = { x: blockAt.x + tip.x, y: blockAt.y + tip.y };
  pieces.push(shape(c, "block", Z.panel, movePath(panelPath(blockW, blockH, L.block.radius * u, tail), -tip.x, -tip.y), c.panel, moveTrack(pivot, { move: { pose: { scale: 0, opacity: 1 }, ease: "outBack", fadeShare: 1 }, beat: introSpan(ph, 0, 0.42) }, { move: { pose: { scale: 0, opacity: 1 }, ease: "in", fadeShare: 1 }, beat: outroSpan(ph, 0.5, 0.9) }), { shadows: [softShadow(u, 0.26)] }));

  const quoteSlot = { x1: block.x1 + L.block.padX * u, x2: block.x2 - L.block.padX * u };
  const quoteTop = block.y1 + (blockH - blockHeight(quote)) / 2 + ((L.block.padTop - L.block.padBottom) * u) / 2;
  pieces.push(...quoteLines(c, quote, placeLines(quote, quoteSlot.x1, quoteSlot.x2, quoteTop, "start"), c.ink, introSpan(ph, 0.34, 0.74), outroSpan(ph, 0.1, 0.4), rise(14 * u), exitMove(u)));

  if (attr.height > 0) {
    const stripW = attr.width + 2 * S.padX * u;
    const stripBox = mrect(c, { x1: block.x2 - S.edge * u - stripW, y1: block.y2 + S.gap * u, x2: block.x2 - S.edge * u, y2: block.y2 + S.gap * u + stripH });
    const stripAt = midOf(stripBox);
    const hinge = { x: c.rtl ? stripBox.x2 : stripBox.x1, y: stripAt.y };
    const open = introSpan(ph, 0.56, 0.8);
    const close = outroSpan(ph, 0.24, 0.48);
    const stripTrack: Track = { x: [[open.startMs, hinge.x]], y: [[open.startMs, hinge.y]], sx: [[open.startMs, 0], [endOf(open), 1, "outQuint"], [close.startMs, 1], [endOf(close), 0, "in"]], sy: [[open.startMs, 1]] };
    pieces.push(shape(c, "strip", Z.tag, movePath(rectPath(stripW, stripH, S.radius * u), stripAt.x - hinge.x, 0), c.accent, stripTrack));
    const ink = contrastText(c.accent);
    pieces.push(...drawAttribution(c, attr, { x1: stripBox.x1 + S.padX * u, x2: stripBox.x2 - S.padX * u, top: stripAt.y - attr.caps / 2, align: "center", fadeIn: introSpan(ph, 0.7, 1), fadeOut: outroSpan(ph, 0, 0.22), enter: fade(), leave: fade(), nameColour: ink, roleColour: mixColour(ink, c.accent, 0.2) }).map((piece) => ({ ...piece, z: Z.tagText })));
  }
  // Two small stars in the gap over the strip's far end (over the block's edge when there is no strip).
  const farX = block.x2 - S.edge * u;
  const starY = block.y2 + (stripH > 0 ? (S.gap / 2) * u : 0);
  const stars = [
    { id: "star:0", r: L.stars.big * u, x: farX - 26 * u, y: starY, beat: introSpan(ph, 0.64, 0.88), out: outroSpan(ph, 0, 0.22) },
    { id: "star:1", r: L.stars.small * u, x: farX - 64 * u, y: starY + 6 * u, beat: introSpan(ph, 0.72, 0.96), out: outroSpan(ph, 0.04, 0.26) },
  ];
  for (const star of stars) {
    pieces.push(shape(c, star.id, Z.mark, sparklePath(star.r), c.accent, moveTrack({ x: mx(c, star.x), y: star.y }, { move: popOpaque(0), beat: star.beat }, { move: shrinkOpaque(), beat: star.out })));
  }
  return result(c, pieces);
}

// ─── Quote capsule ──────────────────────────────────────────────────────────

const CAPSULE = {
  capsule: { max: 820, min: 460, padY: 50, minPadX: 52, minHeight: 140 },
  mark: { height: 96, sink: 0.2 },
  quote: { size: 46, min: 28, lines: 4, lineHeight: 1.18 },
  tag: { gap: 22, height: 56, padX: 26 },
  attr: { name: 25, role: 21, layout: "inline" },
} as const;

function quoteCapsule(input: GraphicBuildInput): GraphicBuildResult {
  const L = CAPSULE;
  const c = context(input);
  const { u, ph, centre } = c;
  // The round ends eat into the text: the side padding follows the capsule's height.
  const padFor = (block: TextBlock) => {
    const h = Math.max(L.capsule.minHeight * u, blockHeight(block) + 2 * L.capsule.padY * u);
    const r = h / 2;
    const dy = Math.max(0, r - L.capsule.padY * u);
    return { h, padX: Math.max(L.capsule.minPadX * u, r - Math.sqrt(Math.max(0, r * r - dy * dy)) + 34 * u) };
  };
  let quote = quoteBlock(c, (L.capsule.max - 2 * L.capsule.minPadX) * u, L.quote);
  let fit = padFor(quote);
  if (quote.width + 2 * fit.padX > L.capsule.max * u) {
    quote = quoteBlock(c, L.capsule.max * u - 2 * fit.padX, L.quote);
    fit = padFor(quote);
  }
  const attr = attribution(c, (L.capsule.max - 2 * L.tag.padX) * u, L.attr);
  const capW = clamp(quote.width + 2 * fit.padX, L.capsule.min * u, L.capsule.max * u);
  const capH = fit.h;
  const markH = L.mark.height * u;
  const above = markH * (1 - L.mark.sink);
  const tagH = attr.height > 0 ? L.tag.height * u : 0;
  const groupH = above + capH + (tagH > 0 ? L.tag.gap * u + tagH : 0);
  const capTop = centre.y - groupH / 2 + above;
  const capAt = { x: centre.x, y: capTop + capH / 2 };
  const pieces: Piece[] = [];

  pieces.push(shape(c, "mark", Z.mark, quoteMarkPath(markH), c.accent, moveTrack({ x: centre.x, y: capTop - markH / 2 + L.mark.sink * markH }, { move: popOpaque(0), beat: introSpan(ph, 0, 0.36) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.62, 0.96) })));
  // The capsule expands from its centre: a rounded clip about its pivot opens both ways.
  const m = 2 * u;
  const enter = introSpan(ph, 0.18, 0.56);
  const exit = outroSpan(ph, 0.4, 0.76);
  const open = (edge: number): Frames => [[enter.startMs, 0], [endOf(enter), edge, "outQuint"], [exit.startMs, edge], [endOf(exit), 0, "in"]];
  pieces.push(shape(c, "capsule", Z.panel, rectPath(capW, capH, capH / 2), c.panel, still(capAt.x, capAt.y), {
    clip: { x1: open(-capW / 2 - m), x2: open(capW / 2 + m), y1: [[enter.startMs, -capH / 2 - m]], y2: [[enter.startMs, capH / 2 + m]], radius: capH / 2 + m },
  }));

  const textTop = capTop + (capH - blockHeight(quote)) / 2;
  pieces.push(...quoteLines(c, quote, placeLines(quote, capAt.x - capW / 2 + fit.padX, capAt.x + capW / 2 - fit.padX, textTop, "center"), c.ink, introSpan(ph, 0.48, 0.82), outroSpan(ph, 0.06, 0.38), rise(10 * u), exitMove(u)));

  if (tagH > 0) {
    const tagW = attr.width + 2 * L.tag.padX * u;
    const tagAt = { x: centre.x, y: capTop + capH + L.tag.gap * u + tagH / 2 };
    pieces.push(shape(c, "tag", Z.tag, rectPath(tagW, tagH, tagH / 2), c.panel, moveTrack(tagAt, { move: rise(16 * u), beat: introSpan(ph, 0.62, 0.86) }, { move: fade(), beat: outroSpan(ph, 0.22, 0.46) })));
    pieces.push(...drawAttribution(c, attr, { x1: tagAt.x - tagW / 2 + L.tag.padX * u, x2: tagAt.x + tagW / 2 - L.tag.padX * u, top: tagAt.y - attr.caps / 2, align: "center", fadeIn: introSpan(ph, 0.8, 1), fadeOut: outroSpan(ph, 0, 0.2), enter: fade(), leave: fade(), nameColour: c.accent, roleColour: c.muted }).map((piece) => ({ ...piece, z: Z.tagText })));
  }
  return result(c, pieces);
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "quote-frame-wavy-margin-quote": wavyMarginQuote,
  "quote-frame-offset-reply-paper": offsetReplyPaper,
  "quote-frame-open-line-thought": openLineThought,
  "quote-frame-double-quote-frame": doubleQuoteFrame,
  "quote-frame-quote-punctuation": quotePunctuation,
  "quote-frame-margin-thought": marginThought,
  "quote-frame-cloud-quote": cloudQuote,
  "quote-frame-big-quote-burst": bigQuoteBurst,
  "quote-frame-quote-capsule": quoteCapsule,
};

export const quoteFrameProgram: GraphicProgram = {
  family: "quote-frame",
  build: (input) => (VARIANTS[input.variant] ?? wavyMarginQuote)(input),
};
