import { type Clip, type Measure, type Piece, roundedRectPath } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import { type Beat, contrastText, type GraphicFace, graphicFace, introSpan, outroSpan, type Phases, phases, readableOn, type TextBlock, textBlock } from "../kit";
import { blockLines, centredLines, centreOnRestBox, connector, type DiagramRect, type DiagramWindow, diagramTitle, elbowPoints, nodeCard, rectAround } from "../kit/diagram";
import { physicalAlign } from "../kit/diagram-layout";
import { wholeWordBlock } from "../kit/fit";

/**
 * hierarchy-tree: one parent with two or three children (families-2.md §61). `child3` is optional:
 * blank, the layout balances two children; the required parent and first two children keep their
 * cards when blank, so the structure stays.
 *
 * - `hierarchy-tree-top-down`: an accent parent card at the top; elbow connectors (secondary) draw
 *   down to a row of child cards, which pop in left to right.
 * - `hierarchy-tree-indented-list`: the parent as an accent header plate; the children as indented
 *   rows beneath it, each reached by an L-shaped connector drawn down a rail at the left before the
 *   row wipes open from it.
 * - `hierarchy-tree-nested-boxes`: a large panel container with the parent on an accent tab across
 *   its top edge; secondary child tiles scale in inside it.
 *
 * Connectors draw on in opaque chunks over a panel casing; cards, rows and tiles are opaque; text
 * fades line by line on its card (wiping rows carry their text inside the same clip, never fading).
 * Every reveal finishes inside the intro, the hold is still. Right-to-left text mirrors the layout.
 *
 * Layout in design units.
 */

export const HIERARCHY_TREE_TIMING = { introMs: 800, outroMs: 320 } as const;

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
  readonly titleText: string;
  readonly parent: string;
  /** The children drawn: the first two always, the third when filled. */
  readonly children: readonly string[];
  readonly rtl: boolean;
  readonly textExit: Beat;
}

function context(input: GraphicBuildInput): Ctx {
  const { colours, fields } = input;
  const ph = phases(input.fromMs, input.toMs, HIERARCHY_TREE_TIMING);
  const text = (key: string) => fields[key]?.text ?? "";
  const third = text("child3");
  const children = third.trim() === "" ? [text("child1"), text("child2")] : [text("child1"), text("child2"), third];
  const first = [text("parent"), ...children, text("title")].find((value) => value.trim() !== "") ?? "";
  const probe = textBlock({ text: first, font: graphicFace("Inter"), sizePx: 10, maxWidth: 1e9 }, input.measure);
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
    titleText: text("title"),
    parent: text("parent"),
    children,
    rtl: probe.direction === "rtl",
    textExit: outroSpan(ph, 0, 0.35),
  };
}

const end = (beat: Beat): number => beat.startMs + beat.durMs;

const centred = (c: Ctx, id: string, z: number, block: TextBlock, cx: number, cy: number, fill: string, fadeIn: Beat): Piece[] =>
  centredLines({ id, z, window: c.win, block, cx, cy, fill, fadeIn, fadeOut: c.textExit, language: c.input.language });

const titleChip = (c: Ctx, cx: number, above: number, z: number, x1?: number): Piece[] =>
  diagramTitle({ text: c.titleText, font: c.title, u: c.u, measure: c.measure, window: c.win, z, cx, ...(x1 === undefined ? {} : { x1 }), above, panel: c.panel, ink: c.ink, enter: introSpan(c.ph, 0, 0.3), textIn: introSpan(c.ph, 0.26, 0.48), textOut: c.textExit, exit: outroSpan(c.ph, 0.4, 0.9), language: c.input.language });

const parentBlock = (c: Ctx, maxWidth: number, size = 38): TextBlock => wholeWordBlock({ text: c.parent, font: c.title, sizePx: size * c.u, minSizePx: 26 * c.u, maxWidth, maxLines: 2, lineHeight: 1.1 }, c.measure);
const childBlock = (c: Ctx, text: string, maxWidth: number): TextBlock => wholeWordBlock({ text, font: c.body, sizePx: 34 * c.u, minSizePx: 22 * c.u, maxWidth, maxLines: 2, lineHeight: 1.12 }, c.measure);

/** Child `index` of `count`: its card or tile enters `step` apart, and its text after it. */
function childBeats(c: Ctx, index: number, count: number, first: number): { card: Beat; text: Beat } {
  const step = count === 3 ? 0.08 : 0.1;
  const start = first + step * index;
  return { card: introSpan(c.ph, start, start + 0.22), text: introSpan(c.ph, start + 0.22, Math.min(1, start + 0.4)) };
}

// ─── hierarchy-tree-top-down ───────────────────────────────────────────────

const TREE = { parentW: 460, minParentW: 260, minParentH: 96, bus: 56, drop: 70, line: 7, casing: 5, minChildW: 220, minChildH: 96, gap2: 80, gap3: 36, span: 860 } as const;
const TREE_Z = { line: 0, card: 2, title: 5 } as const;

function topDown(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = TREE;
  const pieces: Piece[] = [];
  const parent = parentBlock(c, P.parentW * u);
  const parentRect = rectAround(0, 0, Math.max(P.minParentW * u, parent.width + 80 * u), Math.max(P.minParentH * u, parent.height + 56 * u));
  pieces.push(nodeCard({ id: "parent", z: TREE_Z.card, window: c.win, rect: parentRect, radius: 26 * u, fill: c.accent, enter: introSpan(ph, 0, 0.3), exit: outroSpan(ph, 0.5, 0.95), motion: "rise", riseBy: 20 * u }));
  pieces.push(...centred(c, "parent:text", TREE_Z.card + 1, parent, 0, 0, contrastText(c.accent), introSpan(ph, 0.26, 0.46)));
  const count = c.children.length;
  const gap = (count === 3 ? P.gap3 : P.gap2) * u;
  const maxW = (P.span * u - (count - 1) * gap) / count;
  const blocks = c.children.map((text) => childBlock(c, text, maxW - 56 * u));
  const width = Math.min(maxW, Math.max(P.minChildW * u, ...blocks.map((block) => block.width + 56 * u)));
  const pitch = width + gap;
  const height = Math.max(P.minChildH * u, ...blocks.map((block) => block.height + 48 * u));
  const busY = parentRect.y2 + P.bus * u;
  const top = busY + P.drop * u;
  blocks.forEach((block, index) => {
    const cx = (index - (count - 1) / 2) * pitch;
    pieces.push(...connector({ id: `link${index + 1}`, z: TREE_Z.line, window: c.win, points: elbowPoints([0, parentRect.y2 - 2 * u], [cx, top + 2 * u], busY), colour: c.secondary, width: P.line * u, casing: P.casing * u, casingColour: c.panel, chunks: 12, reveal: introSpan(ph, 0.3, 0.56), conceal: outroSpan(ph, 0.15, 0.6) }));
    const beats = childBeats(c, index, count, 0.46);
    pieces.push(nodeCard({ id: `child${index + 1}`, z: TREE_Z.card, window: c.win, rect: rectAround(cx, top + height / 2, width, height), radius: 22 * u, fill: c.panel, enter: beats.card, exit: outroSpan(ph, 0.45, 0.95), motion: "pop" }));
    pieces.push(...centred(c, `child${index + 1}:text`, TREE_Z.card + 1, block, cx, top + height / 2, c.ink, beats.text));
  });
  pieces.push(...titleChip(c, 0, parentRect.y1, TREE_Z.title));
  return centreOnRestBox(pieces, c.measure, ph, c.input.centerPx, c.rtl);
}

// ─── hierarchy-tree-indented-list ──────────────────────────────────────────

const OUTLINE = { parentW: 520, padX: 34, padY: 24, minPlateW: 280, minPlateH: 92, rail: 48, indent: 66, rowW: 460, rowPadX: 28, minRowW: 200, minRowH: 72, rowGap: 20, firstGap: 30, line: 7, casing: 5 } as const;
const OUTLINE_Z = { line: 0, plate: 2, row: 2, rowText: 3, title: 5 } as const;

function indentedList(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = OUTLINE;
  const pieces: Piece[] = [];
  const parent = parentBlock(c, P.parentW * u, 38);
  const plate: DiagramRect = { x1: 0, y1: 0, x2: Math.max(P.minPlateW * u, parent.width + 2 * P.padX * u), y2: Math.max(P.minPlateH * u, parent.height + 2 * P.padY * u) };
  pieces.push(nodeCard({ id: "parent", z: OUTLINE_Z.plate, window: c.win, rect: plate, radius: 24 * u, fill: c.accent, enter: introSpan(ph, 0, 0.28), exit: outroSpan(ph, 0.5, 0.95), motion: "rise", riseBy: 18 * u }));
  pieces.push(...blockLines({ id: "parent:text", z: OUTLINE_Z.plate + 1, window: c.win, block: parent, x1: plate.x1 + P.padX * u, x2: plate.x2 - P.padX * u, top: (plate.y1 + plate.y2) / 2 - parent.height / 2, align: physicalAlign(parent, "start"), fill: contrastText(c.accent), fadeIn: introSpan(ph, 0.24, 0.44), fadeOut: c.textExit, language: c.input.language }));
  const railX = plate.x1 + P.rail * u;
  const rowX1 = railX + P.indent * u;
  let y = plate.y2 + P.firstGap * u;
  // One row width for every child, so the outline reads as a column.
  const blocks = c.children.map((text) => childBlock(c, text, P.rowW * u - 2 * P.rowPadX * u));
  const width = Math.max(P.minRowW * u, ...blocks.map((block) => block.width + 2 * P.rowPadX * u));
  blocks.forEach((block, index) => {
    const height = Math.max(P.minRowH * u, block.height + 36 * u);
    const top = y;
    y += height + P.rowGap * u;
    const cy = top + height / 2;
    // The L: down the rail from the plate, then across to the row's start.
    const draw = introSpan(ph, 0.24 + 0.12 * index, 0.46 + 0.12 * index);
    pieces.push(...connector({ id: `link${index + 1}`, z: OUTLINE_Z.line, window: c.win, points: [[railX, plate.y2 - 2 * u], [railX, cy], [rowX1 + 2 * u, cy]], colour: c.secondary, width: P.line * u, casing: P.casing * u, casingColour: c.panel, chunks: 12, reveal: draw, conceal: outroSpan(ph, 0.35, 0.75) }));
    // The row wipes open from the connector's end, its text inside the same clip.
    const open = introSpan(ph, 0.42 + 0.12 * index, 0.64 + 0.12 * index);
    const close = outroSpan(ph, 0.1, 0.45);
    const x2 = rowX1 + width;
    const still = (value: number): [number, number][] => [[ph.fromMs, value]];
    const clip: Clip = { x1: still(rowX1 - 2 * u), y1: still(top - 20 * u), x2: [[open.startMs, rowX1 - 2 * u], [end(open), x2 + 4 * u, "inOut"], [close.startMs, x2 + 4 * u], [end(close), rowX1 - 2 * u, "in"]], y2: still(top + height + 20 * u) };
    pieces.push({ id: `child${index + 1}`, kind: "shape", z: OUTLINE_Z.row, fromMs: ph.fromMs, toMs: ph.toMs, track: { x: still(rowX1 + width / 2), y: still(cy) }, path: roundedRectPath(-width / 2, -height / 2, width, height, Math.min(height / 2, 24 * u)), fill: { colour: c.panel }, clip });
    pieces.push(...blockLines({ id: `child${index + 1}:text`, z: OUTLINE_Z.rowText, window: c.win, block, x1: rowX1 + P.rowPadX * u, x2: x2 - P.rowPadX * u, top: cy - block.height / 2, align: physicalAlign(block, "start"), fill: c.ink, fadeIn: open, fadeOut: close, language: c.input.language, clip }));
  });
  pieces.push(...titleChip(c, 0, plate.y1, OUTLINE_Z.title, plate.x1));
  return centreOnRestBox(pieces, c.measure, ph, c.input.centerPx, c.rtl);
}

// ─── hierarchy-tree-nested-boxes ───────────────────────────────────────────

const NEST = { padX: 36, padTop: 70, padBottom: 36, gap: 22, minW: 480, minTileW: 200, minTileH: 124, tabInset: 36, tabW: 520 } as const;
const NEST_Z = { container: 0, tile: 1, tab: 3, title: 5 } as const;

function nestedBoxes(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = NEST;
  const pieces: Piece[] = [];
  const count = c.children.length;
  const maxTileW = (count === 3 ? 238 : 330) * u;
  const blocks = c.children.map((text) => childBlock(c, text, maxTileW - 48 * u));
  const tileW = Math.min(maxTileW, Math.max(P.minTileW * u, ...blocks.map((block) => block.width + 48 * u)));
  const tileH = Math.max(P.minTileH * u, ...blocks.map((block) => block.height + 60 * u));
  const rowW = count * tileW + (count - 1) * P.gap * u;
  const width = Math.max(P.minW * u, rowW + 2 * P.padX * u);
  const height = P.padTop * u + tileH + P.padBottom * u;
  const box = rectAround(0, 0, width, height);
  pieces.push(nodeCard({ id: "container", z: NEST_Z.container, window: c.win, rect: box, radius: 32 * u, fill: c.panel, enter: introSpan(ph, 0, 0.32), exit: outroSpan(ph, 0.5, 0.95), motion: "rise", riseBy: 22 * u }));
  // The parent on an accent tab across the container's top edge.
  const tabBlock = textBlock({ text: c.parent, font: c.title, sizePx: 34 * u, minSizePx: 24 * u, maxWidth: Math.min(P.tabW * u, width - 2 * P.tabInset * u - 52 * u), maxLines: 1 }, c.measure);
  const tabH = Math.max(62 * u, tabBlock.height + 28 * u);
  const tab = { x1: box.x1 + P.tabInset * u, y1: box.y1 - tabH / 2, x2: box.x1 + P.tabInset * u + Math.max(120 * u, tabBlock.width + 52 * u), y2: box.y1 + tabH / 2 };
  pieces.push(nodeCard({ id: "parent", z: NEST_Z.tab, window: c.win, rect: tab, radius: tabH / 2, fill: c.accent, enter: introSpan(ph, 0.22, 0.46), exit: outroSpan(ph, 0.3, 0.65), motion: "pop" }));
  pieces.push(...centred(c, "parent:text", NEST_Z.tab + 1, tabBlock, (tab.x1 + tab.x2) / 2, box.y1, contrastText(c.accent), introSpan(ph, 0.46, 0.64)));
  // Child tiles in a row inside, solid secondary (every palette's secondary reads on its panel); their
  // copy is the text colour moved just far enough to read on them.
  const tile = c.secondary;
  const tileInk = readableOn(c.ink, tile, 7);
  const tilesTop = box.y1 + P.padTop * u;
  blocks.forEach((block, index) => {
    const cx = -rowW / 2 + tileW / 2 + index * (tileW + P.gap * u);
    const cy = tilesTop + tileH / 2;
    const beats = childBeats(c, index, count, 0.4);
    pieces.push(nodeCard({ id: `child${index + 1}`, z: NEST_Z.tile, window: c.win, rect: rectAround(cx, cy, tileW, tileH), radius: 20 * u, fill: tile, enter: beats.card, exit: outroSpan(ph, 0.3, 0.65), motion: "pop" }));
    pieces.push(...centred(c, `child${index + 1}:text`, NEST_Z.tile + 1, block, cx, cy, tileInk, beats.text));
  });
  pieces.push(...titleChip(c, 0, tab.y1, NEST_Z.title));
  return centreOnRestBox(pieces, c.measure, ph, c.input.centerPx, c.rtl);
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "hierarchy-tree-top-down": topDown,
  "hierarchy-tree-indented-list": indentedList,
  "hierarchy-tree-nested-boxes": nestedBoxes,
};

export const hierarchyTreeProgram: GraphicProgram = {
  family: "hierarchy-tree",
  build: (input) => (VARIANTS[input.variant] ?? topDown)(input),
};
