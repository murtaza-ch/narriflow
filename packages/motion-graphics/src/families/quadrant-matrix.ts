import { arcPath, ellipsePath, type Measure, type PathCmd, type Piece, pieceBoundsSampler, type ShapePiece } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import { type Beat, contrastText, type GraphicFace, graphicFace, introSpan, mixColour, moveTrack, mutedText, neutralTrack, outroSpan, type Phases, phases, popOpaque, readableOn, shrinkOpaque, type TextAlign, type TextBlock, textBlock } from "../kit";
import { blockLines, centreOnRestBox, connector, type DiagramRect, type DiagramWindow, diagramTitle, growRect, nodeCard, rectAround, rectExit } from "../kit/diagram";
import { clearestPlacement, physicalAlign, rectInside } from "../kit/diagram-layout";
import { wholeWordBlock } from "../kit/fit";
import { blockInk, POP_PEAK } from "../kit/painted";
import { breaksWord } from "../kit/text";

/**
 * quadrant-matrix: two axes, four regions and one marked example (families-2.md §62). The marker sits
 * at (markerX, markerY), each clamped to 0–100 across and up the plot; `quadrant` labels the quadrant
 * that holds it. The marker's label and the quadrant label each take the first of their candidate
 * places that stays inside the plot and clears the axis labels and each other, so they flip side near
 * an edge and never cover the axis copy; an axis label steps aside from a marker that would cover it.
 *
 * - `quadrant-matrix-cross-axes`: a panel card; two axes (secondary) draw outward from the centre,
 *   with arrowheads at the right and top ends and the axis labels beside them; the marker dot pops
 *   with an accent label pill; the quadrant label sits faint in its quadrant.
 * - `quadrant-matrix-tile-grid`: four rounded tiles on a panel card; the marker's tile fills with an
 *   accent tint holding the quadrant label; an accent pin drops onto the marker (near the top edge it
 *   hangs from it instead, clear of the axis row); axis labels with short arrows run along the card's
 *   top and bottom margins.
 * - `quadrant-matrix-corner-axes`: L-shaped axes from the plot's bottom-left corner, light grid lines
 *   at the halves; the marker is an accent disc with a leader to an outlined label pill.
 *
 * Cards, tiles, pills, dots and pins are opaque (they pop or rise); connectors draw on in opaque
 * chunks; text fades on its card, each label in its own turn so no two fading labels overlap. Every
 * reveal finishes inside the intro, the hold is still. Right-to-left text mirrors the layout.
 *
 * Layout in design units, origin at the plot's centre.
 */

export const QUADRANT_MATRIX_TIMING = { introMs: 800, outroMs: 320 } as const;

/** The plot's side, u. */
const PLOT = 520;

interface Ctx {
  readonly input: GraphicBuildInput;
  readonly u: number;
  readonly measure: Measure;
  readonly ph: Phases;
  readonly win: DiagramWindow;
  readonly panel: string;
  readonly ink: string;
  readonly accent: string;
  readonly secondary: string;
  readonly title: GraphicFace;
  readonly body: GraphicFace;
  readonly bodyBold: GraphicFace;
  readonly texts: { readonly title: string; readonly xAxis: string; readonly yAxis: string; readonly marker: string; readonly quadrant: string };
  /** The plot, canvas px about the origin. */
  readonly plot: DiagramRect;
  /** The marker, canvas px. */
  readonly marker: { readonly x: number; readonly y: number };
  /** The marker's quadrant: right of the vertical half, above the horizontal half. */
  readonly right: boolean;
  readonly top: boolean;
  readonly rtl: boolean;
  readonly textExit: Beat;
}

/** A 0–100 field as a 0–1 share: clamped, the family default when blank. */
function share(input: GraphicBuildInput, key: string, fallback: number): number {
  const value = input.fields[key]?.number?.value ?? fallback;
  return Math.min(100, Math.max(0, value)) / 100;
}

function context(input: GraphicBuildInput): Ctx {
  const { colours, fields } = input;
  const ph = phases(input.fromMs, input.toMs, QUADRANT_MATRIX_TIMING);
  const text = (key: string) => fields[key]?.text ?? "";
  const texts = { title: text("title"), xAxis: text("xAxis"), yAxis: text("yAxis"), marker: text("marker"), quadrant: text("quadrant") };
  const first = [texts.marker, texts.quadrant, texts.xAxis, texts.yAxis, texts.title].find((value) => value.trim() !== "") ?? "";
  const probe = textBlock({ text: first, font: graphicFace("Inter"), sizePx: 10, maxWidth: 1e9 }, input.measure);
  const half = (PLOT * input.u) / 2;
  const across = share(input, "markerX", 25);
  const up = share(input, "markerY", 80);
  return {
    input,
    u: input.u,
    measure: input.measure,
    ph,
    win: { fromMs: ph.fromMs, toMs: ph.toMs },
    panel: colours.panel!,
    ink: colours.text!,
    accent: colours.accent!,
    secondary: colours.secondary!,
    title: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    body: graphicFace(input.fonts.body ?? "Inter"),
    bodyBold: graphicFace(input.fonts.body ?? "Inter", "bold"),
    texts,
    plot: { x1: -half, y1: -half, x2: half, y2: half },
    marker: { x: -half + across * 2 * half, y: half - up * 2 * half },
    right: across >= 0.5,
    top: up >= 0.5,
    rtl: probe.direction === "rtl",
    textExit: outroSpan(ph, 0, 0.35),
  };
}

/** A text block set in `rect` (its box), aligned, fading over `fadeIn`. */
const textIn = (c: Ctx, id: string, z: number, block: TextBlock, rect: DiagramRect, align: TextAlign, fill: string, fadeIn: Beat): Piece[] =>
  blockLines({ id, z, window: c.win, block, x1: rect.x1, x2: rect.x2, top: rect.y1, align: physicalAlign(block, align), fill, fadeIn, fadeOut: c.textExit, language: c.input.language });

const blockRect = (block: TextBlock, x1: number, y1: number): DiagramRect => ({ x1, y1, x2: x1 + block.width, y2: y1 + block.height });

const overlaps = (a: DiagramRect, b: DiagramRect): boolean => a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2;

/** A block's box and its painted ink together (a fallback script can paint past the box), for obstacles. */
function paintedRect(c: Ctx, block: TextBlock, rect: DiagramRect): DiagramRect {
  const ink = blockInk(block, rect.x1, rect.y1, c.measure);
  return ink ? { x1: Math.min(rect.x1, ink.x1), y1: Math.min(rect.y1, ink.y1), x2: Math.max(rect.x2, ink.x2), y2: Math.max(rect.y2, ink.y2) } : rect;
}

/** Where a marker disc of radius `r` with a `ring`-wide outline paints at the peak of its pop, grown by `gap`: axis copy keeps out. */
const dotZone = (c: Ctx, r: number, ring: number, gap: number): DiagramRect => {
  const reach = (r + ring) * POP_PEAK + gap;
  return { x1: c.marker.x - reach, y1: c.marker.y - reach, x2: c.marker.x + reach, y2: c.marker.y + reach };
};

/**
 * The first of `candidates` whose painted ink keeps out of `zone`. The last candidate must be placed
 * past the zone by construction (`pastZone`), so it is the answer when no earlier one clears.
 */
function clearOf(c: Ctx, block: TextBlock, candidates: readonly DiagramRect[], zone: DiagramRect): DiagramRect {
  return candidates.find((rect) => !overlaps(paintedRect(c, block, rect), zone)) ?? candidates.at(-1)!;
}

/**
 * The clearance copy keeps past a mark's painted extent, u: a stepped-aside axis label past the dot zone
 * or an arrowhead, a quadrant label past what the marks sweep (no exact-edge placements, where the
 * antialiased edges would still touch).
 */
const ZONE_CLEAR = 2;

/**
 * Where `block` goes to paint just past `zone` on one side, by the same painted bounds `clearOf` tests
 * (box and ink together), `ZONE_CLEAR` beyond its edge: the box's top (y1) above or below it, or its
 * left (x1) right or left of it.
 */
function pastZone(c: Ctx, block: TextBlock, zone: DiagramRect, side: "above" | "below" | "right" | "left"): number {
  const at = paintedRect(c, block, blockRect(block, 0, 0));
  const clear = ZONE_CLEAR * c.u;
  switch (side) {
    case "above": return zone.y1 - clear - at.y2;
    case "below": return zone.y2 + clear - at.y1;
    case "right": return zone.x2 + clear - at.x1;
    case "left": return zone.x1 - clear - at.x2;
  }
}

/** `rect` moved up (`dir` -1) or down (1) until its pop's peak clears every obstacle by `gap`. */
function slidPast(rect: DiagramRect, dir: -1 | 1, obstacles: readonly DiagramRect[], gap: number): DiagramRect {
  let at = rect;
  for (let step = 0; step < obstacles.length; step++) {
    const hit = obstacles.find((obstacle) => overlaps(popPeak(at), obstacle));
    if (!hit) break;
    const grow = (popPeak(at).y2 - popPeak(at).y1 - (at.y2 - at.y1)) / 2;
    const dy = dir < 0 ? hit.y1 - gap - grow - at.y2 : hit.y2 + gap + grow - at.y1;
    at = { ...at, y1: at.y1 + dy, y2: at.y2 + dy };
  }
  return at;
}

/** A rect at the peak of a pop about its centre (`POP_PEAK`). */
function popPeak(rect: DiagramRect): DiagramRect {
  const dx = ((rect.x2 - rect.x1) * (POP_PEAK - 1)) / 2;
  const dy = ((rect.y2 - rect.y1) * (POP_PEAK - 1)) / 2;
  return { x1: rect.x1 - dx, y1: rect.y1 - dy, x2: rect.x2 + dx, y2: rect.y2 + dy };
}

/**
 * `clearestPlacement` for a pill that pops: the first candidate inside `bounds` that overlaps no
 * obstacle and, at the pop's peak (`POP_PEAK` about its centre), no copy; when none, `clearestPlacement`'s choice.
 */
function popClearPlacement(candidates: readonly DiagramRect[], obstacles: readonly DiagramRect[], copy: readonly DiagramRect[], bounds: DiagramRect): number {
  const clear = candidates.findIndex((rect) => rectInside(rect, bounds) && !obstacles.some((obstacle) => overlaps(rect, obstacle)) && !copy.some((text) => overlaps(popPeak(rect), text)));
  return clear >= 0 ? clear : clearestPlacement(candidates, obstacles, bounds);
}

/**
 * Where each of the `movers` paints from `fromMs` to the intro's end, one rect apiece: the union of
 * its painted bounds over that stretch, so a pop's overshoot, a drop's path and an outline all count
 * (after the intro a mover only holds or shrinks). Copy that shows from `fromMs` keeps clear of these,
 * not of the movers' rest boxes. A mover is named by its id, its drawn chunks (`leader:0`, …) included.
 * Sampled every millisecond (skipping stretches that hold still), both ends included.
 */
function moverRects(c: Ctx, pieces: readonly Piece[], movers: readonly string[], fromMs: number): DiagramRect[] {
  const end = c.ph.introEnd;
  return pieces
    .filter((piece) => movers.some((id) => piece.id === id || new RegExp(`^${id}:\\d+$`, "u").test(piece.id)))
    .flatMap((piece) => {
      const sampler = pieceBoundsSampler(piece, c.measure);
      let swept: DiagramRect | null = null;
      for (let t = fromMs; ; t = Math.min(end, Math.max(t + 1, sampler.steadyUntil))) {
        const at = sampler.at(t);
        if (at) swept = swept ? { x1: Math.min(swept.x1, at.x1), y1: Math.min(swept.y1, at.y1), x2: Math.max(swept.x2, at.x2), y2: Math.max(swept.y2, at.y2) } : at;
        if (t >= end) break;
      }
      return swept ? [swept] : [];
    });
}

const titleChip = (c: Ctx, above: number, z: number): Piece[] =>
  diagramTitle({ text: c.texts.title, font: c.title, u: c.u, measure: c.measure, window: c.win, z, cx: 0, above, panel: c.panel, ink: c.ink, enter: introSpan(c.ph, 0, 0.3), textIn: introSpan(c.ph, 0.26, 0.46), textOut: c.textExit, exit: outroSpan(c.ph, 0.4, 0.9), language: c.input.language });

const axisBlock = (c: Ctx, text: string, maxWidth: number): TextBlock => textBlock({ text, font: c.bodyBold, sizePx: 26 * c.u, minSizePx: 20 * c.u, maxWidth, maxLines: 1 }, c.measure);

/** The quadrant holding the marker, as a rect inside the plot (`inset` in from its edges). */
function markedQuadrant(c: Ctx, inset: number): DiagramRect {
  const { plot } = c;
  return { x1: (c.right ? 0 : plot.x1) + inset, y1: (c.top ? plot.y1 : 0) + inset, x2: (c.right ? plot.x2 : 0) - inset, y2: (c.top ? 0 : plot.y2) - inset };
}

interface Placed {
  readonly pieces: Piece[];
  /** The space the label takes, canvas px (nothing when blank). */
  readonly rect: DiagramRect | null;
}

/**
 * What a quadrant label keeps clear of: `rest`, the boxes the copy and marks hold still in (its roomy
 * margin is kept from these, as the hold shows them), and `swept`, all the marks paint while the label
 * shows (`moverRects`): its ink never meets either, in any frame, and keeps `ZONE_CLEAR` from the sweep.
 */
interface Obstacles {
  readonly rest: readonly DiagramRect[];
  readonly swept: readonly DiagramRect[];
}

/**
 * The quadrant label in `region`: centred at the region's outer edge, its inner edge, its middle, or
 * a corner, the roomiest from the rest obstacles if its ink meets no obstacle, else the first that
 * clears them all. When no place clears them at full size, the label fits the space left: smaller,
 * then narrower over more whole-word lines, and only then cut to one line with an ellipsis; with no
 * room at all it is left out rather than painted over the copy.
 */
function quadrantLabel(c: Ctx, region: DiagramRect, { rest, swept }: Obstacles, fill: string, z: number, fadeIn: Beat, size = 26): Placed {
  const { u } = c;
  if (c.texts.quadrant.trim() === "") return { pieces: [], rect: null };
  const regionWidth = region.x2 - region.x1;
  const fit = (sizePx: number, minSizePx: number, maxWidth: number, maxLines: number) => wholeWordBlock({ text: c.texts.quadrant, font: c.body, sizePx, minSizePx, maxWidth, maxLines, lineHeight: 1.12 }, c.measure);
  const block = fit(size * u, 20 * u, regionWidth, 2);
  const cx = (region.x1 + region.x2) / 2;
  /** The preferred places for `b`, then every height from the outer edge inward, each inside the region. */
  const placesFor = (b: TextBlock) => {
    const { width: w, height: h } = b;
    const outerY = c.top ? region.y1 : region.y2 - h;
    const innerY = c.top ? region.y2 - h : region.y1;
    const outerX = c.right ? region.x2 - w : region.x1;
    const innerX = c.right ? region.x1 : region.x2 - w;
    const candidates = [
      blockRect(b, cx - w / 2, outerY),
      blockRect(b, cx - w / 2, innerY),
      blockRect(b, cx - w / 2, (region.y1 + region.y2) / 2 - h / 2),
      blockRect(b, outerX, outerY),
      blockRect(b, innerX, outerY),
      blockRect(b, outerX, innerY),
      blockRect(b, innerX, innerY),
    ];
    const heights: number[] = [];
    for (let y = region.y1; y <= region.y2 - h; y += 2 * u) heights.push(y);
    if (!c.top) heights.reverse();
    const scan = () => [...candidates, ...heights.flatMap((y) => [cx - w / 2, outerX, innerX].map((x) => blockRect(b, x, y)))].filter((place) => rectInside(place, region));
    return { candidates, scan };
  };
  const obstacles = [...rest, ...swept.map((o) => growRect(o, ZONE_CLEAR * u))];
  const clashes = (b: TextBlock, rect: DiagramRect, margin: number) => obstacles.some((o) => overlaps(paintedRect(c, b, rect), growRect(o, margin)));
  /** The first place whose ink keeps `margin` from every obstacle; null when none does. */
  const clearPlace = (b: TextBlock, margin: number): DiagramRect | null => placesFor(b).scan().find((place) => !clashes(b, place, margin)) ?? null;
  const { candidates } = placesFor(block);
  const roomy = clearestPlacement(candidates, rest.map((o) => growRect(o, 18 * u)), region);
  // In a crowded quadrant no place keeps the roomy margin: then the first whose ink keeps a narrow one
  // (else merely clears), trying the places above, then every height from the outer edge inward.
  let rect = candidates[roomy]!;
  if (clashes(block, rect, 0)) {
    const placed = clearPlace(block, 4 * u) ?? clearPlace(block, 0);
    if (placed) rect = placed;
    else {
      const fitted = fittedLabel(c, block, regionWidth, size, fit, clearPlace);
      if (!fitted) return { pieces: [], rect: null };
      return { pieces: textIn(c, "quadrant:text", z, fitted.block, fitted.rect, "center", fill, fadeIn), rect: fitted.rect };
    }
  }
  return { pieces: textIn(c, "quadrant:text", z, block, rect, "center", fill, fadeIn), rect };
}

/** The smallest a crowded quadrant label shrinks to, u. */
const QUADRANT_FLOOR = 16;

/**
 * A quadrant label that no full-size place clears: the first block that `clearPlace` finds room for.
 * Whole text first: smaller at each step across the region, then in narrower columns over up to three
 * lines, words kept whole (unless the full-size label already had to break one); then one line at the
 * floor size cut with an ellipsis, in narrower widths, never down to the bare ellipsis. Each kind keeps
 * a narrow margin from the obstacles before it merely clears them. Null when nothing fits.
 */
function fittedLabel(
  c: Ctx,
  full: TextBlock,
  regionWidth: number,
  size: number,
  fit: (sizePx: number, minSizePx: number, maxWidth: number, maxLines: number) => TextBlock,
  clearPlace: (block: TextBlock, margin: number) => DiagramRect | null,
): { block: TextBlock; rect: DiagramRect } | null {
  const { u } = c;
  const floor = QUADRANT_FLOOR * u;
  const sizes = [0.92, 0.84, 0.76, 0.68].map((share) => share * size * u).filter((px) => px < full.sizePx && px > floor);
  sizes.push(floor);
  const distinct = (blocks: TextBlock[]) => {
    const seen = new Set<string>();
    return blocks.filter((block) => {
      const key = `${block.sizePx}|${block.lines.map((line) => line.text).join("\n")}`;
      if (block.lines.length === 0 || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  };
  const keepsWords = (block: TextBlock) => !block.truncated && (breaksWord(full) || !breaksWord(block));
  const shrunk = distinct(sizes.map((px) => fit(px, px, regionWidth, 3)).filter(keepsWords));
  const narrowed = distinct([0.75, 0.5].flatMap((width) => sizes.map((px) => fit(px, px, regionWidth * width, 3))).filter(keepsWords));
  const cut = distinct([1, 0.75, 0.5, 0.35].map((width) => fit(floor, floor, regionWidth * width, 1)).filter((block) => block.lines[0]?.text.trim() !== "…"));
  for (const blocks of [shrunk, narrowed, cut]) {
    for (const margin of [4 * u, 0]) {
      for (const block of blocks) {
        const rect = clearPlace(block, margin);
        if (rect) return { block, rect };
      }
    }
  }
  return null;
}

interface PillStyle {
  readonly fill: string;
  readonly ink: string;
  readonly stroke?: string;
}

/** The marker label's block and pill size. */
function markerPillSize(c: Ctx): { block: TextBlock; width: number; height: number } | null {
  const { u } = c;
  if (c.texts.marker.trim() === "") return null;
  const block = textBlock({ text: c.texts.marker, font: c.title, sizePx: 30 * u, minSizePx: 22 * u, maxWidth: 340 * u, maxLines: 1 }, c.measure);
  return { block, width: block.width + 44 * u, height: Math.max(56 * u, block.height + 26 * u) };
}

/** The marker label pill in `rect`, popping over `enter`, its text fading in over `textIn`. */
function markerPill(c: Ctx, size: { block: TextBlock; width: number; height: number }, rect: DiagramRect, style: PillStyle, z: number, enter: Beat, textFade: Beat): Piece[] {
  const { u } = c;
  return [
    nodeCard({ id: "marker:pill", z, window: c.win, rect, radius: size.height / 2, fill: style.fill, ...(style.stroke ? { stroke: { widthPx: 4 * u, colour: style.stroke } } : {}), enter, exit: outroSpan(c.ph, 0.3, 0.62), motion: "pop" }),
    ...textIn(c, "marker:text", z + 1, size.block, rectAround((rect.x1 + rect.x2) / 2, (rect.y1 + rect.y2) / 2, size.block.width, size.block.height), "center", style.ink, textFade),
  ];
}

/** Pill places beside `around` (the marker's own box): above, below, right, left. */
function besideCandidates(around: DiagramRect, width: number, height: number, gap: number, bounds: DiagramRect): DiagramRect[] {
  const cx = (around.x1 + around.x2) / 2;
  const cy = (around.y1 + around.y2) / 2;
  const clampX = (x: number) => Math.min(bounds.x2 - width / 2, Math.max(bounds.x1 + width / 2, x));
  const clampY = (y: number) => Math.min(bounds.y2 - height / 2, Math.max(bounds.y1 + height / 2, y));
  return [
    rectAround(clampX(cx), around.y1 - gap - height / 2, width, height),
    rectAround(clampX(cx), around.y2 + gap + height / 2, width, height),
    rectAround(around.x2 + gap + width / 2, clampY(cy), width, height),
    rectAround(around.x1 - gap - width / 2, clampY(cy), width, height),
  ];
}

/** An opaque disc of radius `r` at the marker, popping over `enter`. */
function markerDot(c: Ctx, r: number, fill: string, ring: string, z: number, enter: Beat): ShapePiece {
  return {
    id: "marker:dot",
    kind: "shape",
    z,
    fromMs: c.ph.fromMs,
    toMs: c.ph.toMs,
    track: moveTrack(c.marker, { move: popOpaque(0), beat: enter }, { move: shrinkOpaque(), beat: outroSpan(c.ph, 0.35, 0.7) }),
    path: ellipsePath(0, 0, r),
    fill: { colour: fill },
    stroke: { widthPx: 5 * c.u, colour: ring },
  };
}

const HEAD = 24;

// ─── quadrant-matrix-cross-axes ─────────────────────────────────────────────

const CROSS = { margin: 44, line: 6, dot: 17, ring: 5, labelGap: 8 } as const;
const CROSS_Z = { card: 0, axis: 1, label: 3, dot: 5, pill: 6, title: 9 } as const;

function crossAxes(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph, plot } = c;
  const P = CROSS;
  const half = plot.x2;
  const pieces: Piece[] = [];
  const card = growRect(plot, P.margin * u);
  pieces.push(nodeCard({ id: "card", z: CROSS_Z.card, window: c.win, rect: card, radius: 34 * u, fill: c.panel, enter: introSpan(ph, 0, 0.28), exit: outroSpan(ph, 0.5, 0.95), motion: "rise", riseBy: 20 * u }));
  // Four arms from the centre: right and up carry the arrowheads.
  const arms: { id: string; to: [number, number]; head: boolean }[] = [
    { id: "axis:right", to: [half, 0], head: true },
    { id: "axis:left", to: [-half, 0], head: false },
    { id: "axis:up", to: [0, -half], head: true },
    { id: "axis:down", to: [0, half], head: false },
  ];
  for (const arm of arms) {
    pieces.push(
      ...connector({
        id: arm.id,
        z: CROSS_Z.axis,
        window: c.win,
        points: [[0, 0], arm.to],
        colour: c.secondary,
        width: P.line * u,
        chunks: 8,
        reveal: introSpan(ph, 0.2, 0.46),
        conceal: outroSpan(ph, 0.1, 0.45),
        ...(arm.head ? { head: { length: HEAD * u, width: HEAD * u, enter: introSpan(ph, 0.4, 0.54), exit: outroSpan(ph, 0.05, 0.3) } } : {}),
      }),
    );
  }
  // Axis labels: the horizontal one above the right arm's end, the vertical one beside the top arrow.
  // Where the marker dot would cover one, it moves: the vertical label to the arrow's other side, past
  // the dot, else below it; the horizontal one below the arm, else above or below the dot.
  const r = P.dot * u;
  const zone = dotZone(c, r, P.ring * u, P.labelGap * u);
  const xBlock = axisBlock(c, c.texts.xAxis, half - 48 * u);
  const yBlock = axisBlock(c, c.texts.yAxis, half - 48 * u);
  // Each label's ink also clears all its arrowhead paints while the label shows (the heads still pop
  // then): the horizontal label above or below the right head, the vertical one either side of the top head.
  const axisIn = introSpan(ph, 0.46, 0.6);
  const rightHead = moverRects(c, pieces, ["axis:right:head"], axisIn.startMs)[0]!;
  const upHead = moverRects(c, pieces, ["axis:up:head"], axisIn.startMs)[0]!;
  const aboveArm = Math.min(-16 * u - xBlock.height, pastZone(c, xBlock, rightHead, "above"));
  const belowArm = Math.max(16 * u, pastZone(c, xBlock, rightHead, "below"));
  const rightOfHead = Math.max(26 * u, pastZone(c, yBlock, upHead, "right"));
  const leftOfHead = Math.min(-26 * u - yBlock.width, pastZone(c, yBlock, upHead, "left"));
  // The last of each list clears the zone by construction, so neither label falls back onto the dot.
  const xRect = clearOf(c, xBlock, [
    blockRect(xBlock, half - xBlock.width, aboveArm),
    blockRect(xBlock, half - xBlock.width, belowArm),
    blockRect(xBlock, half - xBlock.width, Math.min(aboveArm, pastZone(c, xBlock, zone, "above"))),
    blockRect(xBlock, half - xBlock.width, Math.max(belowArm, pastZone(c, xBlock, zone, "below"))),
  ], zone);
  const yRight = Math.max(rightOfHead, pastZone(c, yBlock, zone, "right"));
  const yLeft = Math.min(leftOfHead, pastZone(c, yBlock, zone, "left"));
  const yRect = clearOf(c, yBlock, [
    blockRect(yBlock, rightOfHead, -half + 2 * u),
    blockRect(yBlock, leftOfHead, -half + 2 * u),
    ...(yRight + yBlock.width <= half ? [blockRect(yBlock, yRight, -half + 2 * u)] : []),
    ...(yLeft >= -half ? [blockRect(yBlock, yLeft, -half + 2 * u)] : []),
    blockRect(yBlock, rightOfHead, Math.max(-half + 2 * u, pastZone(c, yBlock, zone, "below"))),
  ], zone);
  pieces.push(...textIn(c, "xAxis:text", CROSS_Z.label, xBlock, xRect, "end", c.ink, axisIn));
  pieces.push(...textIn(c, "yAxis:text", CROSS_Z.label, yBlock, yRect, "start", c.ink, axisIn));
  const heads = [rectAround(half - (HEAD / 2) * u, 0, (HEAD + 4) * u, (HEAD + 4) * u), rectAround(0, -half + (HEAD / 2) * u, (HEAD + 4) * u, (HEAD + 4) * u)];
  const labels = [...(xBlock.lines.length ? [paintedRect(c, xBlock, xRect)] : []), ...(yBlock.lines.length ? [paintedRect(c, yBlock, yRect)] : [])];
  const axisCopy = [...labels, ...heads];
  // The marker and its pill.
  pieces.push(markerDot(c, r, c.accent, c.panel, CROSS_Z.dot, introSpan(ph, 0.5, 0.68)));
  const dotRect = rectAround(c.marker.x, c.marker.y, 2 * r, 2 * r);
  const size = markerPillSize(c);
  let pillRect: DiagramRect | null = null;
  if (size) {
    const beside = besideCandidates(dotRect, size.width, size.height, 12 * u, growRect(plot, 16 * u));
    // Above and below once more, slid on past any axis label they would pop over.
    const candidates = [...beside, slidPast(beside[0]!, -1, labels, 8 * u), slidPast(beside[1]!, 1, labels, 8 * u)];
    pillRect = candidates[popClearPlacement(candidates, axisCopy, labels, growRect(plot, 16 * u))]!;
    pieces.push(...markerPill(c, size, pillRect, { fill: c.accent, ink: contrastText(c.accent) }, CROSS_Z.pill, introSpan(ph, 0.6, 0.8), introSpan(ph, 0.8, 1)));
  }
  // The quadrant label shows while the dot and pill still pop: it keeps clear of all they paint from then.
  const quadrantIn = introSpan(ph, 0.62, 0.8);
  const quiet = mutedText(c.ink, c.panel);
  const swept = moverRects(c, pieces, ["marker:dot", "marker:pill"], quadrantIn.startMs);
  pieces.push(...quadrantLabel(c, markedQuadrant(c, 20 * u), { rest: [...axisCopy, dotRect, ...(pillRect ? [pillRect] : [])], swept }, quiet, CROSS_Z.label, quadrantIn).pieces);
  pieces.push(...titleChip(c, card.y1, CROSS_Z.title));
  return centreOnRestBox(pieces, c.measure, ph, c.input.centerPx, c.rtl);
}

// ─── quadrant-matrix-tile-grid ──────────────────────────────────────────────

const TILES = { gap: 16, side: 36, row: 70, pin: 20, arrow: 34, drop: 80, pinStroke: 4 } as const;
const TILES_Z = { card: 0, tile: 1, tint: 2, label: 3, axis: 3, pin: 5, pinDot: 6, pill: 7, title: 9 } as const;

/** A map pin with its tip at (0, 0): a head of radius `r` centred 2r above the tip (`down` 1), or below it hanging (-1). */
function pinPath(r: number, down: 1 | -1): PathCmd[] {
  // The tangents from the tip touch the head 30° below its horizontal on each side.
  const path: PathCmd[] = [["M", 0, 0], ["L", r * Math.cos(Math.PI / 6), -2 * r + r * Math.sin(Math.PI / 6)], ...arcPath(0, -2 * r, r, 30, -210).slice(1), ["Z"]];
  if (down === 1) return path;
  return path.map((command): PathCmd => {
    switch (command[0]) {
      case "Z": return command;
      case "C": return ["C", command[1], -command[2], command[3], -command[4], command[5], -command[6]];
      default: return [command[0], command[1], -command[2]];
    }
  });
}

function tileGrid(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph, plot } = c;
  const P = TILES;
  const pieces: Piece[] = [];
  const card: DiagramRect = { x1: plot.x1 - P.side * u, y1: plot.y1 - P.row * u, x2: plot.x2 + P.side * u, y2: plot.y2 + P.row * u };
  pieces.push(nodeCard({ id: "card", z: TILES_Z.card, window: c.win, rect: card, radius: 34 * u, fill: c.panel, enter: introSpan(ph, 0, 0.26), exit: outroSpan(ph, 0.5, 0.95), motion: "rise", riseBy: 20 * u }));
  // Four tiles, popping in reading order; the marked one gets a tint card over it.
  const gap = P.gap * u;
  const tile = (PLOT * u - gap) / 2;
  const tileFill = neutralTrack(c.panel, c.ink, 0.08);
  const tint = mixColour(c.panel, c.accent, 0.3);
  const rects: DiagramRect[] = [];
  for (let index = 0; index < 4; index++) {
    const col = index % 2;
    const row = Math.floor(index / 2);
    const x1 = plot.x1 + col * (tile + gap);
    const y1 = plot.y1 + row * (tile + gap);
    const rect = { x1, y1, x2: x1 + tile, y2: y1 + tile };
    rects.push(rect);
    pieces.push(nodeCard({ id: `tile${index + 1}`, z: TILES_Z.tile, window: c.win, rect, radius: 24 * u, fill: tileFill, enter: introSpan(ph, 0.14 + 0.05 * index, 0.36 + 0.05 * index), exit: outroSpan(ph, 0.4, 0.9), motion: "pop" }));
  }
  const marked = rects[(c.top ? 0 : 2) + (c.right ? 1 : 0)]!;
  pieces.push(nodeCard({ id: "tint", z: TILES_Z.tint, window: c.win, rect: marked, radius: 24 * u, fill: tint, enter: introSpan(ph, 0.44, 0.62), exit: outroSpan(ph, 0.3, 0.7), motion: "pop" }));
  // Axis rows in the card's margins: an up arrow and the vertical label above, the horizontal label
  // and a right arrow below.
  const topY = plot.y1 - (P.row / 2) * u;
  const bottomY = plot.y2 + (P.row / 2) * u;
  const arrow = P.arrow * u;
  const arrowHead = { length: 18 * u, width: 18 * u, enter: introSpan(ph, 0.4, 0.52), exit: outroSpan(ph, 0.05, 0.3) };
  pieces.push(...connector({ id: "axis:up", z: TILES_Z.axis, window: c.win, points: [[plot.x1 + 10 * u, topY + arrow / 2], [plot.x1 + 10 * u, topY - arrow / 2]], colour: c.secondary, width: 5 * u, chunks: 3, reveal: introSpan(ph, 0.26, 0.42), conceal: outroSpan(ph, 0.1, 0.4), head: arrowHead }));
  pieces.push(...connector({ id: "axis:right", z: TILES_Z.axis, window: c.win, points: [[plot.x2 - arrow - 4 * u, bottomY], [plot.x2 - 4 * u, bottomY]], colour: c.secondary, width: 5 * u, chunks: 3, reveal: introSpan(ph, 0.26, 0.42), conceal: outroSpan(ph, 0.1, 0.4), head: arrowHead }));
  const yBlock = axisBlock(c, c.texts.yAxis, PLOT * u - 60 * u);
  const xBlock = axisBlock(c, c.texts.xAxis, PLOT * u - 60 * u);
  pieces.push(...textIn(c, "yAxis:text", TILES_Z.axis, yBlock, blockRect(yBlock, plot.x1 + 36 * u, topY - yBlock.height / 2), "start", c.ink, introSpan(ph, 0.44, 0.58)));
  pieces.push(...textIn(c, "xAxis:text", TILES_Z.axis, xBlock, blockRect(xBlock, plot.x2 - arrow - 18 * u - xBlock.width, bottomY - xBlock.height / 2), "end", c.ink, introSpan(ph, 0.44, 0.58)));
  // The pin drops onto the marker, its tip on the point. Upright, its drop starts `P.drop` above the
  // point; within that of the plot's top it would sweep the axis row and the title, so there it hangs
  // from the point (head below, rising onto it without overshooting past the plot's top), the tip still
  // on the typed coordinate.
  const r = P.pin * u;
  const down: 1 | -1 = c.marker.y - (P.drop + P.pinStroke) * u >= plot.y1 ? 1 : -1;
  pieces.push({
    id: "pin",
    kind: "shape",
    z: TILES_Z.pin,
    fromMs: ph.fromMs,
    toMs: ph.toMs,
    track: moveTrack(c.marker, { move: { pose: { dy: -down * P.drop * u, scale: 0, opacity: 1 }, ease: down === 1 ? "outBack" : "outQuint", fadeShare: 1 }, beat: introSpan(ph, 0.52, 0.76) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.35, 0.7) }),
    path: pinPath(r, down),
    fill: { colour: c.accent },
    stroke: { widthPx: P.pinStroke * u, colour: c.panel },
  });
  pieces.push({
    id: "pin:dot",
    kind: "shape",
    z: TILES_Z.pinDot,
    fromMs: ph.fromMs,
    toMs: ph.toMs,
    track: moveTrack({ x: c.marker.x, y: c.marker.y - down * 2 * r }, { move: popOpaque(0), beat: introSpan(ph, 0.72, 0.86) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.2, 0.4) }),
    path: ellipsePath(0, 0, 0.42 * r),
    fill: { colour: c.panel },
  });
  const pinRect: DiagramRect = down === 1 ? { x1: c.marker.x - r - 2 * u, y1: c.marker.y - 3 * r - 2 * u, x2: c.marker.x + r + 2 * u, y2: c.marker.y + 2 * u } : { x1: c.marker.x - r - 2 * u, y1: c.marker.y - 2 * u, x2: c.marker.x + r + 2 * u, y2: c.marker.y + 3 * r + 2 * u };
  const size = markerPillSize(c);
  let pillRect: DiagramRect | null = null;
  if (size) {
    const bounds = growRect(plot, 12 * u);
    const candidates = besideCandidates(pinRect, size.width, size.height, 10 * u, bounds);
    pillRect = candidates[clearestPlacement(candidates, [], bounds)]!;
    pieces.push(...markerPill(c, size, pillRect, { fill: c.ink, ink: contrastText(c.ink) }, TILES_Z.pill, introSpan(ph, 0.64, 0.82), introSpan(ph, 0.82, 1)));
  }
  // The quadrant label shows while the pin still drops and the pill pops: it keeps clear of all they paint from then.
  const quadrantIn = introSpan(ph, 0.62, 0.8);
  const swept = moverRects(c, pieces, ["pin", "pin:dot", "marker:pill"], quadrantIn.startMs);
  pieces.push(...quadrantLabel(c, growRect(marked, -22 * u), { rest: [pinRect, ...(pillRect ? [pillRect] : [])], swept }, readableOn(c.ink, tint, 7), TILES_Z.label, quadrantIn, 28).pieces);
  pieces.push(...titleChip(c, card.y1, TILES_Z.title));
  return centreOnRestBox(pieces, c.measure, ph, c.input.centerPx, c.rtl);
}

// ─── quadrant-matrix-corner-axes ────────────────────────────────────────────

const CORNER = { left: 40, right: 54, row: 66, line: 6, grid: 3, dot: 18, leader: 4, ring: 5, labelGap: 8, cardPad: 14 } as const;
const CORNER_Z = { card: 0, grid: 1, axis: 2, label: 4, leader: 5, dot: 7, pill: 8, title: 10 } as const;

function cornerAxes(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph, plot } = c;
  const P = CORNER;
  const pieces: Piece[] = [];
  // The vertical label beside the top arrow, the horizontal one under the right arrow's end. A marker
  // dot near the top or bottom edge would cover one: that label then moves up or down clear of the dot
  // (the card grows only if the moved ink would leave its margin).
  const reach = 22 * u;
  const r = P.dot * u;
  const zone = dotZone(c, r, P.ring * u, P.labelGap * u);
  const yBlock = axisBlock(c, c.texts.yAxis, PLOT * u - 60 * u);
  const xBlock = axisBlock(c, c.texts.xAxis, PLOT * u - 60 * u);
  const topY = plot.y1 - reach - (HEAD / 2) * u;
  const bottomY = plot.y2 + (P.row / 2) * u;
  // The L from the bottom-left corner: up and right, each with an arrowhead past the plot. Each label's
  // ink also clears all its arrowhead paints while the label shows (the heads still pop then).
  const head = { length: HEAD * u, width: HEAD * u, enter: introSpan(ph, 0.4, 0.54), exit: outroSpan(ph, 0.05, 0.3) };
  const axes = [
    ...connector({ id: "axis:up", z: CORNER_Z.axis, window: c.win, points: [[plot.x1, plot.y2], [plot.x1, plot.y1 - reach]], colour: c.secondary, width: P.line * u, chunks: 8, reveal: introSpan(ph, 0.18, 0.44), conceal: outroSpan(ph, 0.1, 0.45), head }),
    ...connector({ id: "axis:right", z: CORNER_Z.axis, window: c.win, points: [[plot.x1, plot.y2], [plot.x2 + reach, plot.y2]], colour: c.secondary, width: P.line * u, chunks: 8, reveal: introSpan(ph, 0.18, 0.44), conceal: outroSpan(ph, 0.1, 0.45), head }),
  ];
  const axisIn = introSpan(ph, 0.46, 0.6);
  const upHead = moverRects(c, axes, ["axis:up:head"], axisIn.startMs)[0]!;
  const rightHead = moverRects(c, axes, ["axis:right:head"], axisIn.startMs)[0]!;
  const yAt = blockRect(yBlock, Math.max(plot.x1 + 26 * u, pastZone(c, yBlock, upHead, "right")), topY - yBlock.height / 2);
  const yPainted = paintedRect(c, yBlock, yAt);
  const yRect = yBlock.lines.length > 0 && overlaps(yPainted, zone) ? blockRect(yBlock, yAt.x1, yAt.y1 - (yPainted.y2 - zone.y1)) : yAt;
  const xAt = blockRect(xBlock, plot.x2 + reach - xBlock.width, Math.max(bottomY - xBlock.height / 2 + 4 * u, pastZone(c, xBlock, rightHead, "below")));
  const xPainted = paintedRect(c, xBlock, xAt);
  const xRect = xBlock.lines.length > 0 && overlaps(xPainted, zone) ? blockRect(xBlock, xAt.x1, xAt.y1 + (zone.y2 - xPainted.y1)) : xAt;
  const margin = P.cardPad * u;
  const card: DiagramRect = {
    x1: plot.x1 - P.left * u,
    y1: Math.min(plot.y1 - P.row * u, yRect !== yAt ? paintedRect(c, yBlock, yRect).y1 - margin : Number.POSITIVE_INFINITY),
    x2: plot.x2 + P.right * u,
    y2: Math.max(plot.y2 + P.row * u, xRect !== xAt ? paintedRect(c, xBlock, xRect).y2 + margin : Number.NEGATIVE_INFINITY),
  };
  pieces.push(nodeCard({ id: "card", z: CORNER_Z.card, window: c.win, rect: card, radius: 34 * u, fill: c.panel, enter: introSpan(ph, 0, 0.26), exit: outroSpan(ph, 0.5, 0.95), motion: "rise", riseBy: 20 * u }));
  // Light grid lines at the halves.
  const gridColour = neutralTrack(c.panel, c.ink, 0.16);
  pieces.push(...connector({ id: "grid:v", z: CORNER_Z.grid, window: c.win, points: [[0, plot.y2], [0, plot.y1]], colour: gridColour, width: P.grid * u, chunks: 6, reveal: introSpan(ph, 0.34, 0.54), conceal: outroSpan(ph, 0.1, 0.4) }));
  pieces.push(...connector({ id: "grid:h", z: CORNER_Z.grid, window: c.win, points: [[plot.x1, 0], [plot.x2, 0]], colour: gridColour, width: P.grid * u, chunks: 6, reveal: introSpan(ph, 0.34, 0.54), conceal: outroSpan(ph, 0.1, 0.4) }));
  pieces.push(...axes);
  pieces.push(...textIn(c, "yAxis:text", CORNER_Z.label, yBlock, yRect, "start", c.ink, axisIn));
  pieces.push(...textIn(c, "xAxis:text", CORNER_Z.label, xBlock, xRect, "end", c.ink, axisIn));
  // The marker disc, a leader to its outlined pill.
  pieces.push(markerDot(c, r, c.accent, c.panel, CORNER_Z.dot, introSpan(ph, 0.5, 0.66)));
  const dotRect = rectAround(c.marker.x, c.marker.y, 2 * r, 2 * r);
  const size = markerPillSize(c);
  let pillRect: DiagramRect | null = null;
  if (size) {
    const bounds = growRect(plot, 8 * u);
    const dx = r + 30 * u;
    const dy = r + 26 * u;
    const { x, y } = c.marker;
    const { width: w, height: h } = size;
    const candidates = [
      { x1: x + dx, y1: y - dy - h, x2: x + dx + w, y2: y - dy },
      { x1: x - dx - w, y1: y - dy - h, x2: x - dx, y2: y - dy },
      { x1: x + dx, y1: y + dy, x2: x + dx + w, y2: y + dy + h },
      { x1: x - dx - w, y1: y + dy, x2: x - dx, y2: y + dy + h },
      ...besideCandidates(dotRect, w, h, 40 * u, bounds),
    ];
    pillRect = candidates[clearestPlacement(candidates, [], bounds)]!;
    const centre = { x: (pillRect.x1 + pillRect.x2) / 2, y: (pillRect.y1 + pillRect.y2) / 2 };
    const angle = Math.atan2(centre.y - y, centre.x - x);
    const from: [number, number] = [x + Math.cos(angle) * (r + 4 * u), y + Math.sin(angle) * (r + 4 * u)];
    const to = rectExit(pillRect, [x, y], 0);
    pieces.push(...connector({ id: "leader", z: CORNER_Z.leader, window: c.win, points: [from, to], colour: c.accent, width: P.leader * u, chunks: 4, reveal: introSpan(ph, 0.6, 0.72), conceal: outroSpan(ph, 0.2, 0.45) }));
    pieces.push(...markerPill(c, size, pillRect, { fill: c.panel, ink: c.ink, stroke: c.accent }, CORNER_Z.pill, introSpan(ph, 0.66, 0.84), introSpan(ph, 0.84, 1)));
  }
  // The quadrant label shows while the dot, leader and pill still enter: it keeps clear of all they paint
  // from then; its roomy margin is kept from the dot, the pill and the space between them.
  const quadrantIn = introSpan(ph, 0.62, 0.8);
  const rest = [dotRect, ...(pillRect ? [pillRect, { x1: Math.min(pillRect.x1, dotRect.x1), y1: Math.min(pillRect.y1, dotRect.y1), x2: Math.max(pillRect.x2, dotRect.x2), y2: Math.max(pillRect.y2, dotRect.y2) }] : [])];
  const swept = moverRects(c, pieces, ["marker:dot", "leader", "marker:pill"], quadrantIn.startMs);
  pieces.push(...quadrantLabel(c, markedQuadrant(c, 18 * u), { rest, swept }, mutedText(c.ink, c.panel), CORNER_Z.label, quadrantIn).pieces);
  pieces.push(...titleChip(c, card.y1, CORNER_Z.title));
  return centreOnRestBox(pieces, c.measure, ph, c.input.centerPx, c.rtl);
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "quadrant-matrix-cross-axes": crossAxes,
  "quadrant-matrix-tile-grid": tileGrid,
  "quadrant-matrix-corner-axes": cornerAxes,
};

export const quadrantMatrixProgram: GraphicProgram = {
  family: "quadrant-matrix",
  build: (input) => (VARIANTS[input.variant] ?? crossAxes)(input),
};
