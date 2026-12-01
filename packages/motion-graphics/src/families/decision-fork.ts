import { type Measure, type Piece, polygonPath } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import { type Beat, contrastText, type GraphicFace, graphicFace, introSpan, mixColour, moveTrack, outroSpan, type Phases, phases, popOpaque, readableOn, shrinkOpaque, type TextBlock, textBlock } from "../kit";
import { centredLines, centreOnRestBox, connector, type DiagramRect, type DiagramWindow, diagramTitle, elbowPoints, nodeCard, rectAround } from "../kit/diagram";
import { wholeWordBlock } from "../kit/fit";

/**
 * decision-fork: one condition that branches into two outcomes (families-2.md §59).
 *
 * - `decision-fork-split-down`: the condition card pops at the top; a stem draws down and splits into
 *   two elbows (accent and secondary) whose arrowheads land on two outlined outcome cards; each
 *   branch label sits in a filled chip on its elbow's drop.
 * - `decision-fork-diamond-node`: an accent diamond holds the condition; arrows leave its left
 *   (accent) and right (secondary) points and turn down onto outcome cards, labels on the arrows.
 * - `decision-fork-path-taken`: the split-down layout with branch 1 drawn solid in accent onto a
 *   filled accent outcome, and branch 2 dashed in a neutral grey onto a grey-outlined card (its label
 *   in the secondary colour), still fully legible.
 *
 * Connectors draw on in opaque chunks over a panel casing (they read on dark and bright footage);
 * cards and chips are opaque; text fades line by line on its card. Required slots keep their card
 * when blank (the structure stays); a blank branch label drops its chip. Every reveal finishes inside
 * the intro, the hold is still. Right-to-left text mirrors the layout.
 *
 * Layout in design units, origin at the condition's centre.
 */

export const DECISION_FORK_TIMING = { introMs: 800, outroMs: 320 } as const;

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
  readonly texts: { readonly title: string; readonly question: string; readonly yesLabel: string; readonly yesOutcome: string; readonly noLabel: string; readonly noOutcome: string };
  readonly rtl: boolean;
  readonly textExit: Beat;
}

function context(input: GraphicBuildInput): Ctx {
  const { colours, fields } = input;
  const ph = phases(input.fromMs, input.toMs, DECISION_FORK_TIMING);
  const text = (key: string) => fields[key]?.text ?? "";
  const texts = { title: text("title"), question: text("question"), yesLabel: text("yesLabel"), yesOutcome: text("yesOutcome"), noLabel: text("noLabel"), noOutcome: text("noOutcome") };
  const first = [texts.question, texts.yesOutcome, texts.noOutcome, texts.yesLabel, texts.noLabel, texts.title].find((value) => value.trim() !== "") ?? "";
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
    texts,
    rtl: probe.direction === "rtl",
    textExit: outroSpan(ph, 0, 0.35),
  };
}

const centred = (c: Ctx, id: string, z: number, block: TextBlock, cx: number, cy: number, fill: string, fadeIn: Beat): Piece[] =>
  centredLines({ id, z, window: c.win, block, cx, cy, fill, fadeIn, fadeOut: c.textExit, language: c.input.language });

const titleChip = (c: Ctx, cx: number, above: number, z: number): Piece[] =>
  diagramTitle({ text: c.texts.title, font: c.title, u: c.u, measure: c.measure, window: c.win, z, cx, above, panel: c.panel, ink: c.ink, enter: introSpan(c.ph, 0, 0.3), textIn: introSpan(c.ph, 0.26, 0.48), textOut: c.textExit, exit: outroSpan(c.ph, 0.4, 0.9), language: c.input.language });

/** The two outcomes, wrapped to one shared card size. */
function outcomes(c: Ctx, maxCardW: number): { blocks: readonly [TextBlock, TextBlock]; width: number; height: number } {
  const { u } = c;
  const pad = { x: 30 * u, y: 26 * u };
  const make = (text: string) => wholeWordBlock({ text, font: c.body, sizePx: 32 * u, minSizePx: 24 * u, maxWidth: maxCardW - 2 * pad.x, maxLines: 3, lineHeight: 1.15 }, c.measure);
  const blocks = [make(c.texts.yesOutcome), make(c.texts.noOutcome)] as const;
  const width = Math.min(maxCardW, Math.max(230 * u, ...blocks.map((block) => block.width + 2 * pad.x)));
  const height = Math.max(96 * u, ...blocks.map((block) => block.height + 2 * pad.y));
  return { blocks, width, height };
}

/** A branch label chip (one line) centred on (cx, cy), or nothing when blank. */
function labelChip(c: Ctx, o: { id: string; z: number; text: string; cx: number; cy: number; fill: string; ink: string; stroke?: string; enter: Beat; textIn: Beat }): Piece[] {
  const { u, ph } = c;
  if (o.text.trim() === "") return [];
  const block = textBlock({ text: o.text, font: c.bodyBold, sizePx: 28 * u, minSizePx: 20 * u, maxWidth: 190 * u, maxLines: 1 }, c.measure);
  const height = Math.max(block.height + 24 * u, 54 * u);
  const width = Math.max(block.width + 44 * u, 80 * u);
  const rect = rectAround(o.cx, o.cy, width, height);
  return [
    nodeCard({ id: o.id, z: o.z, window: c.win, rect, radius: height / 2, fill: o.fill, ...(o.stroke ? { stroke: { widthPx: 4 * u, colour: o.stroke } } : {}), enter: o.enter, exit: outroSpan(ph, 0.3, 0.62), motion: "pop" }),
    ...centred(c, `${o.id}:text`, o.z + 1, block, o.cx, o.cy, o.ink, o.textIn),
  ];
}

const HEAD = { length: 28, width: 28 } as const;

// ─── decision-fork-split-down and decision-fork-path-taken ────────────────

const SPLIT = { condW: 460, padX: 40, padY: 28, minCondW: 300, minCondH: 96, branchX: 215, junction: 54, drop: 156, maxCardW: 350, line: 8, casing: 5 } as const;
const SPLIT_Z = { line: 0, card: 2, chip: 4, title: 6 } as const;

function splitLayout(input: GraphicBuildInput, taken: boolean): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = SPLIT;
  const pieces: Piece[] = [];
  // The condition card.
  const cond = wholeWordBlock({ text: c.texts.question, font: c.title, sizePx: 38 * u, minSizePx: 26 * u, maxWidth: P.condW * u, maxLines: 2, lineHeight: 1.1 }, c.measure);
  const condRect = rectAround(0, 0, Math.max(P.minCondW * u, cond.width + 2 * P.padX * u), Math.max(P.minCondH * u, cond.height + 2 * P.padY * u));
  pieces.push(nodeCard({ id: "condition", z: SPLIT_Z.card, window: c.win, rect: condRect, radius: 26 * u, fill: c.panel, enter: introSpan(ph, 0, 0.3), exit: outroSpan(ph, 0.5, 0.95), motion: "rise", riseBy: 20 * u }));
  pieces.push(...centred(c, "condition:text", SPLIT_Z.card + 1, cond, 0, 0, c.ink, introSpan(ph, 0.22, 0.46)));
  // Two branches from the card's foot: down to the junction, out, and down onto the outcome cards.
  const out = outcomes(c, P.maxCardW * u);
  const jy = condRect.y2 + P.junction * u;
  const cardTop = jy + P.drop * u;
  const grey = mixColour(c.ink, c.panel, 0.5);
  // The stem, its own segment so the two branches never run side by side: the text colour, or the
  // taken branch's accent.
  const stemReveal = introSpan(ph, 0.26, 0.36);
  pieces.push(...connector({ id: "stem", z: SPLIT_Z.line, window: c.win, points: [[0, condRect.y2 - 2 * u], [0, jy]], colour: taken ? c.accent : c.ink, width: P.line * u, casing: P.casing * u, casingColour: c.panel, chunks: 4, reveal: stemReveal, conceal: outroSpan(ph, 0.12, 0.26) }));
  const branches = [
    { n: 1, side: -1, colour: c.accent, label: c.texts.yesLabel, block: out.blocks[0], delay: 0 },
    { n: 2, side: 1, colour: taken ? grey : c.secondary, label: c.texts.noLabel, block: out.blocks[1], delay: taken ? 0.08 : 0.04 },
  ] as const;
  for (const branch of branches) {
    const x = branch.side * P.branchX * u;
    const reveal = introSpan(ph, 0.36 + branch.delay, 0.6 + branch.delay);
    const dashed = taken && branch.n === 2;
    pieces.push(
      ...connector({
        id: `branch${branch.n}`,
        z: SPLIT_Z.line,
        window: c.win,
        points: elbowPoints([0, jy], [x, cardTop - 2 * u], jy).slice(1),
        colour: branch.colour,
        width: P.line * u,
        casing: P.casing * u,
        casingColour: c.panel,
        chunks: dashed ? 14 : 16,
        ...(dashed ? { gapShare: 0.42 } : {}),
        reveal,
        conceal: outroSpan(ph, 0.26, 0.6),
        head: { length: HEAD.length * u, width: HEAD.width * u, enter: introSpan(ph, 0.56 + branch.delay, 0.7 + branch.delay), exit: outroSpan(ph, 0.1, 0.4) },
      }),
    );
    const card = rectAround(x, cardTop + out.height / 2, out.width, out.height);
    const filled = taken && branch.n === 1;
    const outline = taken ? (branch.n === 1 ? undefined : grey) : branch.colour;
    pieces.push(nodeCard({ id: `outcome${branch.n}`, z: SPLIT_Z.card, window: c.win, rect: card, radius: 24 * u, fill: filled ? c.accent : c.panel, ...(outline ? { stroke: { widthPx: 5 * u, colour: outline } } : {}), enter: introSpan(ph, 0.56 + branch.delay, 0.8 + branch.delay), exit: outroSpan(ph, 0.45, 0.95), motion: "pop" }));
    pieces.push(...centred(c, `outcome${branch.n}:text`, SPLIT_Z.card + 1, branch.block, x, cardTop + out.height / 2, filled ? contrastText(c.accent) : c.ink, introSpan(ph, 0.8 + branch.delay, 1)));
    // The label chip on the elbow's drop, between the junction and the arrowhead.
    const chipY = (jy + cardTop - HEAD.length * u) / 2;
    const quiet = taken && branch.n === 2;
    pieces.push(...labelChip(c, { id: `label${branch.n}`, z: SPLIT_Z.chip, text: branch.label, cx: x, cy: chipY, fill: quiet ? c.panel : branch.colour, ink: quiet ? readableOn(c.secondary, c.panel) : contrastText(branch.colour), ...(quiet ? { stroke: grey } : {}), enter: introSpan(ph, 0.46 + branch.delay, 0.66 + branch.delay), textIn: introSpan(ph, 0.66 + branch.delay, 0.86 + branch.delay) }));
  }
  pieces.push(...titleChip(c, 0, condRect.y1, SPLIT_Z.title));
  return centreOnRestBox(pieces, c.measure, ph, c.input.centerPx, c.rtl);
}

const splitDown = (input: GraphicBuildInput) => splitLayout(input, false);
const pathTaken = (input: GraphicBuildInput) => splitLayout(input, true);

// ─── decision-fork-diamond-node ────────────────────────────────────────────

const DIAMOND = { textW: 210, minA: 175, maxA: 225, aspect: 1.5, round: 16, out: 52, minOutX: 255, below: 84, line: 8, casing: 5, edge: 430 } as const;
const DIAMOND_Z = { line: 0, diamond: 2, card: 2, chip: 4, title: 6 } as const;

function diamondNode(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = DIAMOND;
  const pieces: Piece[] = [];
  // A short condition stays on one line (shrinking to 26 u) before it wraps, so no word or mark is left alone.
  const single = textBlock({ text: c.texts.question, font: c.title, sizePx: 34 * u, minSizePx: 26 * u, maxWidth: P.textW * u, maxLines: 1 }, c.measure);
  const cond = single.truncated ? wholeWordBlock({ text: c.texts.question, font: c.title, sizePx: 34 * u, minSizePx: 22 * u, maxWidth: P.textW * u, maxLines: 3, lineHeight: 1.08 }, c.measure) : single;
  // Half-width a, half-height b: the text's box fits inside the diamond (w/2a + h/2b ≤ 1) with room to spare.
  const a = Math.min(P.maxA * u, Math.max(P.minA * u, cond.width / 2 + (P.aspect * cond.height) / 2 + 34 * u));
  const b = a / P.aspect;
  // A filled diamond whose same-colour stroke rounds its corners; it pops with a quarter turn settle.
  const diamondTrack = { ...moveTrack({ x: 0, y: 0 }, { move: popOpaque(0), beat: introSpan(ph, 0, 0.32) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.5, 0.95) }), rz: [[introSpan(ph, 0, 0).startMs, -45], [introSpan(ph, 0.32, 0.32).startMs, 0, "outBack"]] as [number, number, ("outBack" | undefined)?][] };
  pieces.push({ id: "diamond", kind: "shape", z: DIAMOND_Z.diamond, fromMs: ph.fromMs, toMs: ph.toMs, track: diamondTrack, path: polygonPath([[0, -b], [a, 0], [0, b], [-a, 0]]), fill: { colour: c.accent }, stroke: { widthPx: P.round * u, colour: c.accent } });
  pieces.push(...centred(c, "condition:text", DIAMOND_Z.diamond + 1, cond, 0, 0, contrastText(c.accent), introSpan(ph, 0.32, 0.52)));
  // Arrows from the side points out and down onto the outcome cards.
  const outX = Math.max(P.minOutX * u, a + P.out * u);
  const out = outcomes(c, Math.min(350 * u, 2 * (P.edge * u - outX)));
  const cardTop = b + P.below * u;
  const branches = [
    { n: 1, side: -1, colour: c.accent, label: c.texts.yesLabel, block: out.blocks[0], delay: 0 },
    { n: 2, side: 1, colour: c.secondary, label: c.texts.noLabel, block: out.blocks[1], delay: 0.06 },
  ] as const;
  for (const branch of branches) {
    const x = branch.side * outX;
    const start: [number, number] = [branch.side * (a + (P.round / 2 + 2) * u), 0];
    pieces.push(
      ...connector({
        id: `branch${branch.n}`,
        z: DIAMOND_Z.line,
        window: c.win,
        points: [start, [x, 0], [x, cardTop - 2 * u]],
        colour: branch.colour,
        width: P.line * u,
        casing: P.casing * u,
        casingColour: c.panel,
        chunks: 14,
        reveal: introSpan(ph, 0.3 + branch.delay, 0.6 + branch.delay),
        conceal: outroSpan(ph, 0.15, 0.6),
        head: { length: HEAD.length * u, width: HEAD.width * u, enter: introSpan(ph, 0.56 + branch.delay, 0.7 + branch.delay), exit: outroSpan(ph, 0.1, 0.4) },
      }),
    );
    const card: DiagramRect = rectAround(x, cardTop + out.height / 2, out.width, out.height);
    pieces.push(nodeCard({ id: `outcome${branch.n}`, z: DIAMOND_Z.card, window: c.win, rect: card, radius: 22 * u, fill: c.panel, enter: introSpan(ph, 0.6 + branch.delay, 0.86 + branch.delay), exit: outroSpan(ph, 0.45, 0.95), motion: "rise", riseBy: 18 * u }));
    pieces.push(...centred(c, `outcome${branch.n}:text`, DIAMOND_Z.card + 1, branch.block, x, cardTop + out.height / 2, c.ink, introSpan(ph, 0.8, 1)));
    pieces.push(...labelChip(c, { id: `label${branch.n}`, z: DIAMOND_Z.chip, text: branch.label, cx: x, cy: (cardTop - HEAD.length * u) / 2 + 8 * u, fill: branch.colour, ink: contrastText(branch.colour), enter: introSpan(ph, 0.46 + branch.delay, 0.66 + branch.delay), textIn: introSpan(ph, 0.66 + branch.delay, 0.86 + branch.delay) }));
  }
  pieces.push(...titleChip(c, 0, -b - (P.round / 2) * u, DIAMOND_Z.title));
  return centreOnRestBox(pieces, c.measure, ph, c.input.centerPx, c.rtl);
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "decision-fork-split-down": splitDown,
  "decision-fork-diamond-node": diamondNode,
  "decision-fork-path-taken": pathTaken,
};

export const decisionForkProgram: GraphicProgram = {
  family: "decision-fork",
  build: (input) => (VARIANTS[input.variant] ?? splitDown)(input),
};
