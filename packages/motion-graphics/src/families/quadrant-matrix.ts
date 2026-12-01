import { arcPath, ellipsePath, type Measure, type PathCmd, type Piece, type ShapePiece } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import { type Beat, contrastText, type GraphicFace, graphicFace, introSpan, mixColour, moveTrack, mutedText, neutralTrack, outroSpan, type Phases, phases, popOpaque, readableOn, shrinkOpaque, type TextAlign, type TextBlock, textBlock } from "../kit";
import { blockLines, centreOnRestBox, connector, type DiagramRect, type DiagramWindow, diagramTitle, growRect, nodeCard, rectAround, rectExit } from "../kit/diagram";
import { clearestPlacement, physicalAlign } from "../kit/diagram-layout";
import { wholeWordBlock } from "../kit/fit";

/**
 * quadrant-matrix: two axes, four regions and one marked example (families-2.md §62). The marker sits
 * at (markerX, markerY), each clamped to 0–100 across and up the plot; `quadrant` labels the quadrant
 * that holds it. The marker's label and the quadrant label each take the first of their candidate
 * places that stays inside the plot and clears the axis labels and each other, so they flip side near
 * an edge and never cover the axis copy.
 *
 * - `quadrant-matrix-cross-axes`: a panel card; two axes (secondary) draw outward from the centre,
 *   with arrowheads at the right and top ends and the axis labels beside them; the marker dot pops
 *   with an accent label pill; the quadrant label sits faint in its quadrant.
 * - `quadrant-matrix-tile-grid`: four rounded tiles on a panel card; the marker's tile fills with an
 *   accent tint holding the quadrant label; an accent pin drops onto the marker; axis labels with
 *   short arrows run along the card's top and bottom margins.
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
 * The quadrant label in `region`: centred at the region's outer edge, its inner edge, its middle, or
 * a corner, the first that clears `obstacles`.
 */
function quadrantLabel(c: Ctx, region: DiagramRect, obstacles: readonly DiagramRect[], fill: string, z: number, fadeIn: Beat, size = 26): Placed {
  const { u } = c;
  if (c.texts.quadrant.trim() === "") return { pieces: [], rect: null };
  const block = wholeWordBlock({ text: c.texts.quadrant, font: c.body, sizePx: size * u, minSizePx: 20 * u, maxWidth: region.x2 - region.x1, maxLines: 2, lineHeight: 1.12 }, c.measure);
  const w = block.width;
  const h = block.height;
  const cx = (region.x1 + region.x2) / 2;
  const outerY = c.top ? region.y1 : region.y2 - h;
  const innerY = c.top ? region.y2 - h : region.y1;
  const outerX = c.right ? region.x2 - w : region.x1;
  const innerX = c.right ? region.x1 : region.x2 - w;
  const candidates = [
    blockRect(block, cx - w / 2, outerY),
    blockRect(block, cx - w / 2, innerY),
    blockRect(block, cx - w / 2, (region.y1 + region.y2) / 2 - h / 2),
    blockRect(block, outerX, outerY),
    blockRect(block, innerX, outerY),
    blockRect(block, outerX, innerY),
    blockRect(block, innerX, innerY),
  ];
  const rect = candidates[clearestPlacement(candidates, obstacles.map((o) => growRect(o, 18 * u)), region)]!;
  return { pieces: textIn(c, "quadrant:text", z, block, rect, "center", fill, fadeIn), rect };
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

const CROSS = { margin: 44, line: 6, dot: 17 } as const;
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
  const xBlock = axisBlock(c, c.texts.xAxis, half - 48 * u);
  const yBlock = axisBlock(c, c.texts.yAxis, half - 48 * u);
  const xRect = blockRect(xBlock, half - xBlock.width, -16 * u - xBlock.height);
  const yRect = blockRect(yBlock, 26 * u, -half + 2 * u);
  pieces.push(...textIn(c, "xAxis:text", CROSS_Z.label, xBlock, xRect, "end", c.ink, introSpan(ph, 0.46, 0.6)));
  pieces.push(...textIn(c, "yAxis:text", CROSS_Z.label, yBlock, yRect, "start", c.ink, introSpan(ph, 0.46, 0.6)));
  const heads = [rectAround(half - (HEAD / 2) * u, 0, (HEAD + 4) * u, (HEAD + 4) * u), rectAround(0, -half + (HEAD / 2) * u, (HEAD + 4) * u, (HEAD + 4) * u)];
  const axisCopy = [...(xBlock.lines.length ? [xRect] : []), ...(yBlock.lines.length ? [yRect] : []), ...heads];
  // The marker and its pill.
  const r = P.dot * u;
  pieces.push(markerDot(c, r, c.accent, c.panel, CROSS_Z.dot, introSpan(ph, 0.5, 0.68)));
  const dotRect = rectAround(c.marker.x, c.marker.y, 2 * r, 2 * r);
  const size = markerPillSize(c);
  let pillRect: DiagramRect | null = null;
  if (size) {
    const candidates = besideCandidates(dotRect, size.width, size.height, 12 * u, growRect(plot, 16 * u));
    pillRect = candidates[clearestPlacement(candidates, axisCopy, growRect(plot, 16 * u))]!;
    pieces.push(...markerPill(c, size, pillRect, { fill: c.accent, ink: contrastText(c.accent) }, CROSS_Z.pill, introSpan(ph, 0.6, 0.8), introSpan(ph, 0.8, 1)));
  }
  const quiet = mutedText(c.ink, c.panel);
  pieces.push(...quadrantLabel(c, markedQuadrant(c, 20 * u), [...axisCopy, dotRect, ...(pillRect ? [pillRect] : [])], quiet, CROSS_Z.label, introSpan(ph, 0.62, 0.8)).pieces);
  pieces.push(...titleChip(c, card.y1, CROSS_Z.title));
  return centreOnRestBox(pieces, c.measure, ph, c.input.centerPx, c.rtl);
}

// ─── quadrant-matrix-tile-grid ──────────────────────────────────────────────

const TILES = { gap: 16, side: 36, row: 70, pin: 20, arrow: 34 } as const;
const TILES_Z = { card: 0, tile: 1, tint: 2, label: 3, axis: 3, pin: 5, pinDot: 6, pill: 7, title: 9 } as const;

/** A map pin with its tip at (0, 0): a head of radius `r` centred 2r above the tip. */
function pinPath(r: number): PathCmd[] {
  // The tangents from the tip touch the head 30° below its horizontal on each side.
  return [["M", 0, 0], ["L", r * Math.cos(Math.PI / 6), -2 * r + r * Math.sin(Math.PI / 6)], ...arcPath(0, -2 * r, r, 30, -210).slice(1), ["Z"]];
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
  // The pin drops onto the marker, its tip on the point.
  const r = P.pin * u;
  pieces.push({
    id: "pin",
    kind: "shape",
    z: TILES_Z.pin,
    fromMs: ph.fromMs,
    toMs: ph.toMs,
    track: moveTrack(c.marker, { move: { pose: { dy: -80 * u, scale: 0, opacity: 1 }, ease: "outBack", fadeShare: 1 }, beat: introSpan(ph, 0.52, 0.76) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.35, 0.7) }),
    path: pinPath(r),
    fill: { colour: c.accent },
    stroke: { widthPx: 4 * u, colour: c.panel },
  });
  pieces.push({
    id: "pin:dot",
    kind: "shape",
    z: TILES_Z.pinDot,
    fromMs: ph.fromMs,
    toMs: ph.toMs,
    track: moveTrack({ x: c.marker.x, y: c.marker.y - 2 * r }, { move: popOpaque(0), beat: introSpan(ph, 0.72, 0.86) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.2, 0.4) }),
    path: ellipsePath(0, 0, 0.42 * r),
    fill: { colour: c.panel },
  });
  const pinRect: DiagramRect = { x1: c.marker.x - r - 2 * u, y1: c.marker.y - 3 * r - 2 * u, x2: c.marker.x + r + 2 * u, y2: c.marker.y + 2 * u };
  const size = markerPillSize(c);
  let pillRect: DiagramRect | null = null;
  if (size) {
    const bounds = growRect(plot, 12 * u);
    const candidates = besideCandidates(pinRect, size.width, size.height, 10 * u, bounds);
    pillRect = candidates[clearestPlacement(candidates, [], bounds)]!;
    pieces.push(...markerPill(c, size, pillRect, { fill: c.ink, ink: contrastText(c.ink) }, TILES_Z.pill, introSpan(ph, 0.64, 0.82), introSpan(ph, 0.82, 1)));
  }
  pieces.push(...quadrantLabel(c, growRect(marked, -22 * u), [pinRect, ...(pillRect ? [pillRect] : [])], readableOn(c.ink, tint, 7), TILES_Z.label, introSpan(ph, 0.62, 0.8), 28).pieces);
  pieces.push(...titleChip(c, card.y1, TILES_Z.title));
  return centreOnRestBox(pieces, c.measure, ph, c.input.centerPx, c.rtl);
}

// ─── quadrant-matrix-corner-axes ────────────────────────────────────────────

const CORNER = { left: 40, right: 54, row: 66, line: 6, grid: 3, dot: 18, leader: 4 } as const;
const CORNER_Z = { card: 0, grid: 1, axis: 2, label: 4, leader: 5, dot: 7, pill: 8, title: 10 } as const;

function cornerAxes(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph, plot } = c;
  const P = CORNER;
  const pieces: Piece[] = [];
  const card: DiagramRect = { x1: plot.x1 - P.left * u, y1: plot.y1 - P.row * u, x2: plot.x2 + P.right * u, y2: plot.y2 + P.row * u };
  pieces.push(nodeCard({ id: "card", z: CORNER_Z.card, window: c.win, rect: card, radius: 34 * u, fill: c.panel, enter: introSpan(ph, 0, 0.26), exit: outroSpan(ph, 0.5, 0.95), motion: "rise", riseBy: 20 * u }));
  // Light grid lines at the halves.
  const gridColour = neutralTrack(c.panel, c.ink, 0.16);
  pieces.push(...connector({ id: "grid:v", z: CORNER_Z.grid, window: c.win, points: [[0, plot.y2], [0, plot.y1]], colour: gridColour, width: P.grid * u, chunks: 6, reveal: introSpan(ph, 0.34, 0.54), conceal: outroSpan(ph, 0.1, 0.4) }));
  pieces.push(...connector({ id: "grid:h", z: CORNER_Z.grid, window: c.win, points: [[plot.x1, 0], [plot.x2, 0]], colour: gridColour, width: P.grid * u, chunks: 6, reveal: introSpan(ph, 0.34, 0.54), conceal: outroSpan(ph, 0.1, 0.4) }));
  // The L from the bottom-left corner: up and right, each with an arrowhead past the plot.
  const head = { length: HEAD * u, width: HEAD * u, enter: introSpan(ph, 0.4, 0.54), exit: outroSpan(ph, 0.05, 0.3) };
  const reach = 22 * u;
  pieces.push(...connector({ id: "axis:up", z: CORNER_Z.axis, window: c.win, points: [[plot.x1, plot.y2], [plot.x1, plot.y1 - reach]], colour: c.secondary, width: P.line * u, chunks: 8, reveal: introSpan(ph, 0.18, 0.44), conceal: outroSpan(ph, 0.1, 0.45), head }));
  pieces.push(...connector({ id: "axis:right", z: CORNER_Z.axis, window: c.win, points: [[plot.x1, plot.y2], [plot.x2 + reach, plot.y2]], colour: c.secondary, width: P.line * u, chunks: 8, reveal: introSpan(ph, 0.18, 0.44), conceal: outroSpan(ph, 0.1, 0.45), head }));
  // The vertical label beside the top arrow, the horizontal one under the right arrow's end.
  const yBlock = axisBlock(c, c.texts.yAxis, PLOT * u - 60 * u);
  const xBlock = axisBlock(c, c.texts.xAxis, PLOT * u - 60 * u);
  const topY = plot.y1 - reach - (HEAD / 2) * u;
  pieces.push(...textIn(c, "yAxis:text", CORNER_Z.label, yBlock, blockRect(yBlock, plot.x1 + 26 * u, topY - yBlock.height / 2), "start", c.ink, introSpan(ph, 0.46, 0.6)));
  const bottomY = plot.y2 + (P.row / 2) * u;
  pieces.push(...textIn(c, "xAxis:text", CORNER_Z.label, xBlock, blockRect(xBlock, plot.x2 + reach - xBlock.width, bottomY - xBlock.height / 2 + 4 * u), "end", c.ink, introSpan(ph, 0.46, 0.6)));
  // The marker disc, a leader to its outlined pill.
  const r = P.dot * u;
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
  pieces.push(...quadrantLabel(c, markedQuadrant(c, 18 * u), [dotRect, ...(pillRect ? [pillRect, { x1: Math.min(pillRect.x1, dotRect.x1), y1: Math.min(pillRect.y1, dotRect.y1), x2: Math.max(pillRect.x2, dotRect.x2), y2: Math.max(pillRect.y2, dotRect.y2) }] : [])], mutedText(c.ink, c.panel), CORNER_Z.label, introSpan(ph, 0.62, 0.8)).pieces);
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
