import type { Measure, Piece } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import { type Beat, contrastText, type GraphicFace, graphicFace, introSpan, moveTrack, outroSpan, type Phases, phases, roundedPolygonPath, type TextBlock, textBlock, wipeClip } from "../kit";
import { centredLines, centreOnRestBox, connector, type DiagramRect, type DiagramWindow, diagramTitle, nodeCard, rectAround } from "../kit/diagram";
import { chevronPoints } from "../kit/diagram-layout";
import { wholeWordBlock } from "../kit/fit";

/**
 * cause-chain: cause → mechanism → outcome (families-2.md §63). All three slots are required: a blank
 * one keeps its card, so the chain's structure stays.
 *
 * - `cause-chain-arrow-row`: three equal cards in a row, arrows (secondary) drawing between them in
 *   sequence; the outcome card is accent.
 * - `cause-chain-vertical-steps`: three pills stacked, joined by downward arrows; small "because" and
 *   "so" chips in the body font beside the arrows read the chain aloud ("Clear hook, because people
 *   stay, so more reach").
 * - `cause-chain-chevrons`: three interlocking chevron blocks (panel, secondary, accent) slide in from
 *   the left one after another inside a wipe, labels inside.
 *
 * Connectors draw on in opaque chunks over a panel casing; cards, pills and chevrons are opaque; text
 * fades line by line on its card. Every reveal finishes inside the intro, the hold is still.
 * Right-to-left text mirrors the layout, so the chain reads from the right.
 *
 * Layout in design units.
 */

export const CAUSE_CHAIN_TIMING = { introMs: 800, outroMs: 320 } as const;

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
  readonly titleText: string;
  /** Cause, mechanism, outcome. */
  readonly steps: readonly [string, string, string];
  readonly rtl: boolean;
  readonly textExit: Beat;
}

function context(input: GraphicBuildInput): Ctx {
  const { colours, fields } = input;
  const ph = phases(input.fromMs, input.toMs, CAUSE_CHAIN_TIMING);
  const text = (key: string) => fields[key]?.text ?? "";
  const steps = [text("cause"), text("mechanism"), text("outcome")] as const;
  const first = [...steps, text("title")].find((value) => value.trim() !== "") ?? "";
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
    bodyBold: graphicFace(input.fonts.body ?? "Inter", "bold"),
    titleText: text("title"),
    steps,
    rtl: probe.direction === "rtl",
    textExit: outroSpan(ph, 0, 0.35),
  };
}

const centred = (c: Ctx, id: string, z: number, block: TextBlock, cx: number, cy: number, fill: string, fadeIn: Beat): Piece[] =>
  centredLines({ id, z, window: c.win, block, cx, cy, fill, fadeIn, fadeOut: c.textExit, language: c.input.language });

const titleChip = (c: Ctx, cx: number, above: number, z: number): Piece[] =>
  diagramTitle({ text: c.titleText, font: c.title, u: c.u, measure: c.measure, window: c.win, z, cx, above, panel: c.panel, ink: c.ink, enter: introSpan(c.ph, 0, 0.3), textIn: introSpan(c.ph, 0.26, 0.46), textOut: c.textExit, exit: outroSpan(c.ph, 0.4, 0.9), language: c.input.language });

/** A step's text: the outcome in the title face, cause and mechanism in the body face (bold). */
const stepBlock = (c: Ctx, text: string, maxWidth: number, size = 32, font: GraphicFace = c.title): TextBlock => wholeWordBlock({ text, font, sizePx: size * c.u, minSizePx: 22 * c.u, maxWidth, maxLines: 3, lineHeight: 1.1 }, c.measure);
const stepFace = (c: Ctx, index: number): GraphicFace => (index === 2 ? c.title : c.bodyBold);

/** Step `index`'s card fill and its ink: the outcome in accent, the others on the panel. */
const stepColours = (c: Ctx, index: number): { fill: string; ink: string } => (index === 2 ? { fill: c.accent, ink: contrastText(c.accent) } : { fill: c.panel, ink: c.ink });

const HEAD = { length: 26, width: 26 } as const;

/**
 * The chain's beats: step i's card enters at `card[i]`, its text after it, and the arrow into step
 * i + 1 draws between them.
 */
const CARD_AT = [0, 0.38, 0.68] as const;
const cardBeat = (c: Ctx, index: number): Beat => introSpan(c.ph, CARD_AT[index]!, CARD_AT[index]! + 0.22);
const cardTextBeat = (c: Ctx, index: number): Beat => introSpan(c.ph, CARD_AT[index]! + 0.18, Math.min(1, CARD_AT[index]! + 0.32));
const arrowBeat = (c: Ctx, index: number): Beat => introSpan(c.ph, CARD_AT[index]! + 0.2, CARD_AT[index + 1]! + 0.02);
const headBeat = (c: Ctx, index: number): Beat => introSpan(c.ph, CARD_AT[index + 1]! - 0.04, CARD_AT[index + 1]! + 0.08);

// ─── cause-chain-arrow-row ─────────────────────────────────────────────────

const ROW = { span: 860, gap: 76, padX: 26, padY: 30, minW: 200, minH: 124, line: 7, casing: 5 } as const;
const ROW_Z = { line: 0, card: 2, title: 5 } as const;

function arrowRow(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = ROW;
  const pieces: Piece[] = [];
  const maxW = (P.span * u - 2 * P.gap * u) / 3;
  const blocks = c.steps.map((text, index) => stepBlock(c, text, maxW - 2 * P.padX * u, 32, stepFace(c, index)));
  const width = Math.min(maxW, Math.max(P.minW * u, ...blocks.map((block) => block.width + 2 * P.padX * u)));
  const height = Math.max(P.minH * u, ...blocks.map((block) => block.height + 2 * P.padY * u));
  const pitch = width + P.gap * u;
  blocks.forEach((block, index) => {
    const cx = (index - 1) * pitch;
    const { fill, ink } = stepColours(c, index);
    pieces.push(nodeCard({ id: `step${index + 1}`, z: ROW_Z.card, window: c.win, rect: rectAround(cx, 0, width, height), radius: 24 * u, fill, enter: cardBeat(c, index), exit: outroSpan(ph, 0.45, 0.95), motion: "pop" }));
    pieces.push(...centred(c, `step${index + 1}:text`, ROW_Z.card + 1, block, cx, 0, ink, cardTextBeat(c, index)));
    if (index < 2) {
      const x1 = cx + width / 2 + 10 * u;
      const x2 = cx + pitch - width / 2 - 6 * u;
      pieces.push(...connector({ id: `arrow${index + 1}`, z: ROW_Z.line, window: c.win, points: [[x1, 0], [x2, 0]], colour: c.secondary, width: P.line * u, casing: P.casing * u, casingColour: c.panel, chunks: 6, reveal: arrowBeat(c, index), conceal: outroSpan(ph, 0.15, 0.5), head: { length: HEAD.length * u, width: HEAD.width * u, enter: headBeat(c, index), exit: outroSpan(ph, 0.05, 0.3) } }));
    }
  });
  pieces.push(...titleChip(c, 0, -height / 2, ROW_Z.title));
  return centreOnRestBox(pieces, c.measure, ph, c.input.centerPx, c.rtl);
}

// ─── cause-chain-vertical-steps ────────────────────────────────────────────

const STACK = { maxW: 600, minW: 320, padX: 40, padY: 22, minH: 88, gap: 100, line: 7, casing: 5, wordGap: 26 } as const;
const STACK_Z = { line: 0, pill: 2, word: 3, title: 6 } as const;
/** The words read beside the two arrows: into the mechanism, into the outcome. */
const CONNECTOR_WORDS = ["because", "so"] as const;

function verticalSteps(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = STACK;
  const pieces: Piece[] = [];
  const blocks = c.steps.map((text, index) => stepBlock(c, text, P.maxW * u - 2 * P.padX * u, 34, stepFace(c, index)));
  const width = Math.max(P.minW * u, ...blocks.map((block) => block.width + 2 * P.padX * u));
  const heights = blocks.map((block) => Math.max(P.minH * u, block.height + 2 * P.padY * u));
  let top = 0;
  const rects: DiagramRect[] = heights.map((height) => {
    const rect = { x1: -width / 2, y1: top, x2: width / 2, y2: top + height };
    top += height + P.gap * u;
    return rect;
  });
  blocks.forEach((block, index) => {
    const rect = rects[index]!;
    const cy = (rect.y1 + rect.y2) / 2;
    const { fill, ink } = stepColours(c, index);
    pieces.push(nodeCard({ id: `step${index + 1}`, z: STACK_Z.pill, window: c.win, rect, radius: (rect.y2 - rect.y1) / 2, fill, enter: cardBeat(c, index), exit: outroSpan(ph, 0.45, 0.95), motion: "pop" }));
    pieces.push(...centred(c, `step${index + 1}:text`, STACK_Z.pill + 1, block, 0, cy, ink, cardTextBeat(c, index)));
    if (index < 2) {
      const next = rects[index + 1]!;
      const y1 = rect.y2 + 8 * u;
      const y2 = next.y1 - 6 * u;
      pieces.push(...connector({ id: `arrow${index + 1}`, z: STACK_Z.line, window: c.win, points: [[0, y1], [0, y2]], colour: c.secondary, width: P.line * u, casing: P.casing * u, casingColour: c.panel, chunks: 6, reveal: arrowBeat(c, index), conceal: outroSpan(ph, 0.15, 0.5), head: { length: HEAD.length * u, width: HEAD.width * u, enter: headBeat(c, index), exit: outroSpan(ph, 0.05, 0.3) } }));
      // The connector word in a small chip right of the arrow.
      const word = textBlock({ text: CONNECTOR_WORDS[index]!, font: c.body, sizePx: 24 * u, maxWidth: 300 * u }, c.measure);
      const chipH = word.height + 20 * u;
      const chipW = word.width + 32 * u;
      const chip = rectAround(P.wordGap * u + chipW / 2, (y1 + y2) / 2, chipW, chipH);
      const at = CARD_AT[index]! + 0.2;
      pieces.push(nodeCard({ id: `word${index + 1}`, z: STACK_Z.word, window: c.win, rect: chip, radius: chipH / 2, fill: c.panel, enter: introSpan(ph, at, at + 0.16), exit: outroSpan(ph, 0.3, 0.6), motion: "pop" }));
      pieces.push(...centred(c, `word${index + 1}:text`, STACK_Z.word + 1, word, (chip.x1 + chip.x2) / 2, (chip.y1 + chip.y2) / 2, c.secondary, introSpan(ph, at + 0.14, at + 0.28)));
    }
  });
  pieces.push(...titleChip(c, 0, 0, STACK_Z.title));
  return centreOnRestBox(pieces, c.measure, ph, c.input.centerPx, c.rtl);
}

// ─── cause-chain-chevrons ──────────────────────────────────────────────────

const CHEVRON = { body: 264, depth: 46, gap: 10, radius: 12, padY: 26, minH: 132, slide: 44 } as const;
/** Earlier blocks paint above later ones, so each block slides out from under its predecessor's point. */
const CHEVRON_Z = { block: [4, 3, 2], text: 6, title: 8 } as const;

function chevrons(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = CHEVRON;
  const pieces: Piece[] = [];
  const body = P.body * u;
  const depth = P.depth * u;
  const pitch = body + P.gap * u;
  // The text box of block i: past the notch (block 1 has none) to just into the point.
  const textBox = (index: number, x: number) => ({ x1: x + (index === 0 ? 26 * u : depth + 14 * u), x2: x + body + 4 * u });
  const blocks = c.steps.map((text, index) => {
    const box = textBox(index, 0);
    return stepBlock(c, text, box.x2 - box.x1, 30, stepFace(c, index));
  });
  const height = Math.max(P.minH * u, ...blocks.map((block) => block.height + 2 * P.padY * u));
  const left = -(3 * body + 2 * P.gap * u + depth) / 2;
  const colours = [
    { fill: c.panel, ink: c.ink },
    { fill: c.secondary, ink: contrastText(c.secondary) },
    { fill: c.accent, ink: contrastText(c.accent) },
  ];
  const enterAt = [0, 0.22, 0.44] as const;
  blocks.forEach((block, index) => {
    const x = left + index * pitch;
    const enter = introSpan(ph, enterAt[index]!, enterAt[index]! + 0.36);
    const exit = outroSpan(ph, 0.35 + 0.1 * (2 - index), 0.75 + 0.1 * (2 - index));
    const bounds = { x1: x, y1: -height / 2 - 2 * u, x2: x + body + depth + 2 * u, y2: height / 2 + 2 * u };
    const points = chevronPoints(0, -height / 2, body, height, depth, index > 0);
    const track = moveTrack({ x, y: 0 }, { move: { pose: { dx: -P.slide * u, opacity: 1 }, ease: "outQuint", fadeShare: 1 }, beat: enter }, null);
    pieces.push({ id: `step${index + 1}`, kind: "shape", z: CHEVRON_Z.block[index]!, fromMs: ph.fromMs, toMs: ph.toMs, track, path: roundedPolygonPath(points, P.radius * u), fill: { colour: colours[index]!.fill }, clip: wipeClip(bounds, "left", enter, exit) });
    const box = textBox(index, x);
    pieces.push(...centred(c, `step${index + 1}:text`, CHEVRON_Z.text, block, (box.x1 + box.x2) / 2, 0, colours[index]!.ink, introSpan(ph, enterAt[index]! + 0.3, Math.min(1, enterAt[index]! + 0.5))));
  });
  pieces.push(...titleChip(c, 0, -height / 2, CHEVRON_Z.title));
  return centreOnRestBox(pieces, c.measure, ph, c.input.centerPx, c.rtl);
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "cause-chain-arrow-row": arrowRow,
  "cause-chain-vertical-steps": verticalSteps,
  "cause-chain-chevrons": chevrons,
};

export const causeChainProgram: GraphicProgram = {
  family: "cause-chain",
  build: (input) => (VARIANTS[input.variant] ?? arrowRow)(input),
};
