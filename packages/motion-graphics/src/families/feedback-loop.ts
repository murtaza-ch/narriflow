import { arcPath, ellipsePath, type Measure, type PathCmd, type Piece } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import { arcStates, type Beat, contrastText, type GraphicFace, graphicFace, introSpan, mixColour, moveTrack, outroSpan, type Phases, phases, polar, popOpaque, shrinkOpaque, type TextBlock, textBlock } from "../kit";
import { arcBetweenRects, centredLines, centreOnRestBox, connector, type DiagramRect, type DiagramWindow, diagramTitle, nodeCard, rectAround, rectCentre, segmentBetweenRects } from "../kit/diagram";
import { wholeWordBlock } from "../kit/fit";

/**
 * feedback-loop: three stages where the last feeds back into the first (families-2.md §60). Every
 * stage carries its number (title face) beside or above its label (body face), so the order reads
 * without the arrows.
 *
 * - `feedback-loop-circle-arrows`: three numbered stage pills at 12, 4 and 8 o'clock pop in; three
 *   curved arrows along one circle draw clockwise in sequence (the returning one in the secondary
 *   colour); the optional centre label sits on a pill in the middle.
 * - `feedback-loop-triangle-cycle`: three rounded stage cards at the corners of a triangle; straight
 *   arrows along its edges draw in turn, the two forward edges secondary and the returning edge a
 *   heavier accent.
 * - `feedback-loop-flywheel`: a thick ring cut into three chevron arcs (accent, secondary and an
 *   accent tint) that sweep in one after another, each with its number on it; the stage labels sit
 *   in chips outside their arcs and the optional centre label on a disc inside the ring.
 *
 * Arrows and arcs are opaque (arrows chunk-drawn over a panel casing, arcs as at most 10 precomputed
 * sweep states each); text fades line by line on its opaque card. A blank stage keeps its numbered
 * card (on the flywheel, its numbered arc); a blank centre adds nothing. Every reveal finishes inside the intro, the hold is still.
 * Right-to-left text mirrors the layout (the loop then runs counter-clockwise, in reading order).
 *
 * Layout in design units, origin at the loop's centre.
 */

export const FEEDBACK_LOOP_TIMING = { introMs: 800, outroMs: 320 } as const;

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
  readonly steps: readonly [string, string, string];
  readonly titleText: string;
  readonly centre: string;
  readonly rtl: boolean;
  readonly textExit: Beat;
}

function context(input: GraphicBuildInput): Ctx {
  const { colours, fields } = input;
  const ph = phases(input.fromMs, input.toMs, FEEDBACK_LOOP_TIMING);
  const text = (key: string) => fields[key]?.text ?? "";
  const steps = [text("step1"), text("step2"), text("step3")] as const;
  const first = [...steps, text("center"), text("title")].find((value) => value.trim() !== "") ?? "";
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
    steps,
    titleText: text("title"),
    centre: text("center"),
    rtl: probe.direction === "rtl",
    textExit: outroSpan(ph, 0, 0.35),
  };
}

const end = (beat: Beat): number => beat.startMs + beat.durMs;
const has = (text: string): boolean => text.trim() !== "";

const centred = (c: Ctx, id: string, z: number, block: TextBlock, cx: number, cy: number, fill: string, fadeIn: Beat): Piece[] =>
  centredLines({ id, z, window: c.win, block, cx, cy, fill, fadeIn, fadeOut: c.textExit, language: c.input.language });

const titleChip = (c: Ctx, cx: number, above: number, z: number): Piece[] =>
  diagramTitle({ text: c.titleText, font: c.title, u: c.u, measure: c.measure, window: c.win, z, cx, above, panel: c.panel, ink: c.ink, enter: introSpan(c.ph, 0, 0.3), textIn: introSpan(c.ph, 0.26, 0.48), textOut: c.textExit, exit: outroSpan(c.ph, 0.4, 0.9), language: c.input.language });

const numberBlock = (c: Ctx, n: number, size = 28): TextBlock => textBlock({ text: String(n), font: c.title, sizePx: size * c.u, maxWidth: 1e6 }, c.measure);
const stepBlock = (c: Ctx, index: number, maxWidth: number, size = 32): TextBlock =>
  wholeWordBlock({ text: c.steps[index]!, font: c.body, sizePx: size * c.u, minSizePx: 24 * c.u, maxWidth, maxLines: 2, lineHeight: 1.12 }, c.measure);

/** A filled number disc that pops about its centre, its numeral fading in after. */
function numberDisc(c: Ctx, o: { id: string; z: number; n: number; cx: number; cy: number; radius: number; fill: string; enter: Beat; textIn: Beat; exit: Beat; size?: number }): Piece[] {
  return [
    { id: o.id, kind: "shape", z: o.z, fromMs: c.ph.fromMs, toMs: c.ph.toMs, track: moveTrack({ x: o.cx, y: o.cy }, { move: popOpaque(0), beat: o.enter }, { move: shrinkOpaque(), beat: o.exit }), path: ellipsePath(0, 0, o.radius), fill: { colour: o.fill } },
    ...centred(c, `${o.id}:text`, o.z + 1, numberBlock(c, o.n, o.size), o.cx, o.cy, contrastText(o.fill), o.textIn),
  ];
}

/** The optional centre label on a panel pill at (cx, cy). */
function centrePill(c: Ctx, cx: number, cy: number, z: number, maxWidth: number, enter: Beat, textIn: Beat): Piece[] {
  const { u, ph } = c;
  if (!has(c.centre)) return [];
  const block = wholeWordBlock({ text: c.centre, font: c.bodyBold, sizePx: 30 * u, minSizePx: 22 * u, maxWidth, maxLines: 2, lineHeight: 1.1 }, c.measure);
  const height = Math.max(64 * u, block.height + 28 * u);
  const rect = rectAround(cx, cy, Math.max(120 * u, block.width + 48 * u), height);
  return [
    nodeCard({ id: "centre", z, window: c.win, rect, radius: Math.min(height / 2, 32 * u), fill: c.panel, enter, exit: outroSpan(ph, 0.4, 0.9), motion: "pop" }),
    ...centred(c, "centre:text", z + 1, block, cx, cy, c.ink, textIn),
  ];
}

const HEAD = { length: 26, width: 26 } as const;

// ─── feedback-loop-circle-arrows ───────────────────────────────────────────

const CIRCLE = { r: 250, labelW: 240, disc: 25, padL: 13, gap: 14, padR: 26, minH: 76, line: 8, casing: 5, arcGap: 14, centreW: 220 } as const;
const CIRCLE_Z = { arrow: 0, pill: 2, disc: 3, centre: 5, title: 7 } as const;

function circleArrows(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = CIRCLE;
  const r = P.r * u;
  const pieces: Piece[] = [];
  const angles = [270, 30, 150] as const;
  const rects: DiagramRect[] = [];
  angles.forEach((deg, index) => {
    const at = polar(0, 0, r, deg);
    const block = stepBlock(c, index, P.labelW * u);
    const height = Math.max(P.minH * u, block.height + 30 * u);
    const textW = block.lines.length > 0 ? P.gap * u + block.width : 0;
    const width = (P.padL + 2 * P.disc) * u + textW + P.padR * u;
    const rect = rectAround(at.x, at.y, width, height);
    rects.push(rect);
    const enter = introSpan(ph, 0.08 * index, 0.26 + 0.08 * index);
    const textIn = introSpan(ph, 0.26 + 0.08 * index, 0.46 + 0.08 * index);
    pieces.push(nodeCard({ id: `stage${index + 1}`, z: CIRCLE_Z.pill, window: c.win, rect, radius: Math.min(height / 2, 38 * u), fill: c.panel, enter, exit: outroSpan(ph, 0.45, 0.95), motion: "pop" }));
    const discX = rect.x1 + (P.padL + P.disc) * u;
    pieces.push(...numberDisc(c, { id: `stage${index + 1}:n`, z: CIRCLE_Z.disc, n: index + 1, cx: discX, cy: at.y, radius: P.disc * u, fill: index === 2 ? c.secondary : c.accent, enter, textIn, exit: outroSpan(ph, 0.4, 0.9) }));
    const textX1 = discX + P.disc * u + P.gap * u;
    pieces.push(...centred(c, `stage${index + 1}:text`, CIRCLE_Z.pill + 1, block, textX1 + block.width / 2, at.y, c.ink, textIn));
  });
  // Clockwise arcs between neighbours along the same circle, clear of every pill.
  angles.forEach((deg, index) => {
    const points = arcBetweenRects(0, 0, r, deg, deg + 120, rects, P.arcGap * u);
    if (!points) return;
    const draw = introSpan(ph, 0.32 + 0.16 * index, 0.52 + 0.16 * index);
    pieces.push(
      ...connector({
        id: `arrow${index + 1}`,
        z: CIRCLE_Z.arrow,
        window: c.win,
        points,
        colour: index === 2 ? c.secondary : c.accent,
        width: P.line * u,
        casing: P.casing * u,
        casingColour: c.panel,
        chunks: 12,
        reveal: draw,
        conceal: outroSpan(ph, 0.15, 0.6),
        head: { length: HEAD.length * u, width: HEAD.width * u, enter: { startMs: end(draw) - draw.durMs * 0.2, durMs: draw.durMs * 0.6 }, exit: outroSpan(ph, 0.1, 0.4) },
      }),
    );
  });
  pieces.push(...centrePill(c, 0, 0, CIRCLE_Z.centre, P.centreW * u, introSpan(ph, 0.5, 0.72), introSpan(ph, 0.72, 0.92)));
  pieces.push(...titleChip(c, 0, rects[0]!.y1, CIRCLE_Z.title));
  return centreOnRestBox(pieces, c.measure, ph, c.input.centerPx, c.rtl);
}

// ─── feedback-loop-triangle-cycle ──────────────────────────────────────────

const TRI = { topY: -230, baseY: 160, baseX: 270, labelW: 236, minW: 200, maxW: 296, disc: 24, padTop: 22, gap: 12, padBottom: 24, edgeGap: 16, line: 8, returnLine: 11, casing: 5, centreW: 200 } as const;
const TRI_Z = { arrow: 0, card: 2, disc: 3, centre: 5, title: 7 } as const;

function triangleCycle(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = TRI;
  const pieces: Piece[] = [];
  const blocks = [0, 1, 2].map((index) => stepBlock(c, index, P.labelW * u));
  // One card size for all three corners.
  const width = Math.min(P.maxW * u, Math.max(P.minW * u, ...blocks.map((block) => block.width + 56 * u)));
  const labelH = Math.max(...blocks.map((block) => block.height));
  const height = (P.padTop + 2 * P.disc) * u + (labelH > 0 ? P.gap * u + labelH : 0) + P.padBottom * u;
  const centres = [
    { x: 0, y: P.topY * u },
    { x: P.baseX * u, y: P.baseY * u },
    { x: -P.baseX * u, y: P.baseY * u },
  ];
  const rects = centres.map((centre) => rectAround(centre.x, centre.y, width, height));
  rects.forEach((rect, index) => {
    const enter = introSpan(ph, 0.08 * index, 0.28 + 0.08 * index);
    const textIn = introSpan(ph, 0.28 + 0.08 * index, 0.48 + 0.08 * index);
    const cx = rectCentre(rect).x;
    pieces.push(nodeCard({ id: `stage${index + 1}`, z: TRI_Z.card, window: c.win, rect, radius: 26 * u, fill: c.panel, enter, exit: outroSpan(ph, 0.45, 0.95), motion: "pop" }));
    const discY = rect.y1 + (P.padTop + P.disc) * u;
    pieces.push(...numberDisc(c, { id: `stage${index + 1}:n`, z: TRI_Z.disc, n: index + 1, cx, cy: discY, radius: P.disc * u, fill: c.accent, enter, textIn, exit: outroSpan(ph, 0.4, 0.9) }));
    const block = blocks[index]!;
    pieces.push(...centred(c, `stage${index + 1}:text`, TRI_Z.card + 1, block, cx, discY + P.disc * u + P.gap * u + labelH / 2, c.ink, textIn));
  });
  // Edges 1→2, 2→3 (secondary) and the returning 3→1 (accent, heavier), drawn in turn.
  [0, 1, 2].forEach((index) => {
    const [from, to] = segmentBetweenRects(rects[index]!, rects[(index + 1) % 3]!, P.edgeGap * u);
    const back = index === 2;
    const draw = introSpan(ph, 0.34 + 0.16 * index, 0.54 + 0.16 * index);
    pieces.push(
      ...connector({
        id: `edge${index + 1}`,
        z: TRI_Z.arrow,
        window: c.win,
        points: [from, to],
        colour: back ? c.accent : c.secondary,
        width: (back ? P.returnLine : P.line) * u,
        casing: P.casing * u,
        casingColour: c.panel,
        chunks: 10,
        reveal: draw,
        conceal: outroSpan(ph, 0.15, 0.6),
        head: { length: (back ? 32 : HEAD.length) * u, width: (back ? 32 : HEAD.width) * u, enter: { startMs: end(draw) - draw.durMs * 0.2, durMs: draw.durMs * 0.6 }, exit: outroSpan(ph, 0.1, 0.4) },
      }),
    );
  });
  const centroidY = (centres[0]!.y + centres[1]!.y + centres[2]!.y) / 3;
  pieces.push(...centrePill(c, 0, centroidY, TRI_Z.centre, P.centreW * u, introSpan(ph, 0.5, 0.72), introSpan(ph, 0.72, 0.92)));
  pieces.push(...titleChip(c, 0, rects[0]!.y1, TRI_Z.title));
  return centreOnRestBox(pieces, c.measure, ph, c.input.centerPx, c.rtl);
}

// ─── feedback-loop-flywheel ────────────────────────────────────────────────

const WHEEL = { outer: 168, inner: 106, gapDeg: 10, tipDeg: 16, states: 10, labelW: 190, dot: 8, chipGap: 18, sideX: 138, sideY: 104, hole: 14 } as const;
const WHEEL_Z = { hole: 0, arc: 1, number: 2, chip: 4, title: 7 } as const;

/**
 * A chevron band between `inner` and `outer` from `startDeg` to `endDeg` (clockwise on screen): its
 * end comes to a point `tipDeg` further on at mid radius, its start is notched as deep, so neighbours
 * nest like arrows round a wheel.
 */
function chevronArcPath(outer: number, inner: number, startDeg: number, endDeg: number, tipDeg: number): PathCmd[] {
  const mid = (outer + inner) / 2;
  const tip = polar(0, 0, mid, endDeg + tipDeg);
  const notch = polar(0, 0, mid, startDeg + tipDeg);
  const outerArc = arcPath(0, 0, outer, startDeg, endDeg);
  const innerArc = arcPath(0, 0, inner, endDeg, startDeg).slice(1);
  const innerEnd = polar(0, 0, inner, endDeg);
  return [...outerArc, ["L", tip.x, tip.y], ["L", innerEnd.x, innerEnd.y], ...innerArc, ["L", notch.x, notch.y], ["Z"]];
}

function flywheel(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = WHEEL;
  const outer = P.outer * u;
  const inner = P.inner * u;
  const pieces: Piece[] = [];
  const colours = [c.accent, c.secondary, mixColour(c.accent, c.panel, 0.45)] as const;
  const sweeps = [introSpan(ph, 0.1, 0.36), introSpan(ph, 0.32, 0.58), introSpan(ph, 0.54, 0.8)];
  const exit = outroSpan(ph, 0.45, 0.95);
  [270, 30, 150].forEach((centreDeg, index) => {
    const start = centreDeg - 60 + P.gapDeg / 2;
    const span = 120 - P.gapDeg;
    const sweep = sweeps[index]!;
    // The arc sweeps on in at most 10 states; the last one holds and shrinks into the hub on the way out.
    const states = arcStates({ startMs: sweep.startMs, durMs: sweep.durMs, endMs: ph.toMs, maxStates: P.states });
    states.forEach((state, k) => {
      const last = k === states.length - 1;
      pieces.push({
        id: `arc${index + 1}:${k}`,
        kind: "shape",
        z: WHEEL_Z.arc,
        fromMs: state.fromMs,
        toMs: state.toMs,
        track: last ? { x: [[state.fromMs, 0]], y: [[state.fromMs, 0]], sx: [[exit.startMs, 1], [end(exit), 0, "in"]], sy: [[exit.startMs, 1], [end(exit), 0, "in"]] } : { x: [[state.fromMs, 0]], y: [[state.fromMs, 0]] },
        path: chevronArcPath(outer, inner, start, start + span * state.progress, P.tipDeg),
        fill: { colour: colours[index]! },
      });
    });
    // The stage number on its arc, after the sweep.
    const at = polar(0, 0, (P.outer + P.inner) / 2 * u, centreDeg + P.tipDeg / 2);
    pieces.push(...centred(c, `arc${index + 1}:n`, WHEEL_Z.number, numberBlock(c, index + 1, 30), at.x, at.y, contrastText(colours[index]!), { startMs: end(sweep), durMs: ph.introMs * 0.16 }));
    // The label chip outside its arc: above the top arc, below and outside each lower one.
    const block = stepBlock(c, index, P.labelW * u, 30);
    // A blank stage keeps its numbered arc and drops its chip.
    if (block.lines.length === 0) return;
    const textW = block.lines.length > 0 ? 12 * u + block.width : 0;
    const width = 44 * u + 2 * P.dot * u + textW;
    const height = Math.max(62 * u, block.height + 28 * u);
    const rect =
      index === 0
        ? rectAround(0, -outer - P.chipGap * u - height / 2, width, height)
        : index === 1
          ? { x1: P.sideX * u, y1: P.sideY * u, x2: P.sideX * u + width, y2: P.sideY * u + height }
          : { x1: -P.sideX * u - width, y1: P.sideY * u, x2: -P.sideX * u, y2: P.sideY * u + height };
    const enter = { startMs: end(sweep) - sweep.durMs * 0.3, durMs: ph.introMs * 0.2 };
    const textIn = { startMs: end(enter), durMs: Math.max(1, Math.min(ph.introMs * 0.18, ph.introEnd - end(enter))) };
    const cy = (rect.y1 + rect.y2) / 2;
    pieces.push(nodeCard({ id: `chip${index + 1}`, z: WHEEL_Z.chip, window: c.win, rect, radius: Math.min(height / 2, 31 * u), fill: c.panel, enter, exit: outroSpan(ph, 0.3, 0.7), motion: "pop" }));
    const dotX = rect.x1 + 22 * u + P.dot * u;
    pieces.push({ id: `chip${index + 1}:dot`, kind: "shape", z: WHEEL_Z.chip + 1, fromMs: ph.fromMs, toMs: ph.toMs, track: moveTrack({ x: dotX, y: cy }, { move: popOpaque(0), beat: enter }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.3, 0.7) }), path: ellipsePath(0, 0, P.dot * u), fill: { colour: colours[index]! } });
    pieces.push(...centred(c, `chip${index + 1}:text`, WHEEL_Z.chip + 1, block, dotX + P.dot * u + 12 * u + block.width / 2, cy, c.ink, textIn));
  });
  // The optional centre label on a panel disc in the hub.
  if (has(c.centre)) {
    const hole = inner - P.hole * u;
    pieces.push({ id: "hub", kind: "shape", z: WHEEL_Z.hole, fromMs: ph.fromMs, toMs: ph.toMs, track: moveTrack({ x: 0, y: 0 }, { move: popOpaque(0), beat: introSpan(ph, 0, 0.26) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.4, 0.9) }), path: ellipsePath(0, 0, hole), fill: { colour: c.panel } });
    const block = wholeWordBlock({ text: c.centre, font: c.bodyBold, sizePx: 28 * u, minSizePx: 20 * u, maxWidth: hole * 1.5, maxLines: 2, lineHeight: 1.08 }, c.measure);
    pieces.push(...centred(c, "hub:text", WHEEL_Z.hole + 1, block, 0, 0, c.ink, introSpan(ph, 0.26, 0.46)));
  }
  const topChip = -outer - P.chipGap * u - Math.max(62 * u, stepBlock(c, 0, P.labelW * u, 30).height + 28 * u);
  pieces.push(...titleChip(c, 0, topChip, WHEEL_Z.title));
  return centreOnRestBox(pieces, c.measure, ph, c.input.centerPx, c.rtl);
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "feedback-loop-circle-arrows": circleArrows,
  "feedback-loop-triangle-cycle": triangleCycle,
  "feedback-loop-flywheel": flywheel,
};

export const feedbackLoopProgram: GraphicProgram = {
  family: "feedback-loop",
  build: (input) => (VARIANTS[input.variant] ?? circleArrows)(input),
};
