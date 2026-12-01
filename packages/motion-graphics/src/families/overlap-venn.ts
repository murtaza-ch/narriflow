import { ellipsePath, type Measure, type Piece, polygonPath } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import { type Beat, contrastText, type GraphicFace, graphicFace, introSpan, mixColour, moveTrack, outroSpan, type Phases, phases, popOpaque, readableOn, shrinkOpaque, type TextBlock, textBlock, wipeClip } from "../kit";
import { centredLines, centreOnRestBox, connector, type DiagramRect, type DiagramWindow, diagramTitle, nodeCard, rectAround } from "../kit/diagram";
import { wholeWordBlock } from "../kit/fit";

/**
 * overlap-venn: two groups and what they share (families-2.md §58). Two circles of radius `R` whose
 * centres sit `D` either side of the middle; the lens between them holds the overlap label.
 *
 * - `overlap-venn-outline-rings`: two panel discs carry an accent ring and a secondary ring; each
 *   disc and its ring wipe in from its own outer side, the group labels sit in the outer parts and
 *   the overlap label lands in the lens under a popping accent dot.
 * - `overlap-venn-lens-highlight`: two opaque tint discs (accent and secondary mixed into the panel)
 *   fade in apart, then slide together; the lens fills upward with solid accent and its label appears
 *   on it in the accent's contrast colour.
 * - `overlap-venn-callout-lens`: two thick rings (on panel casings) pop in with their group labels in
 *   chips above them; a leader draws from a dot in the lens down to a callout pill with the overlap label
 *   (a blank label drops its chip, a blank overlap its leader and pill).
 *
 * Discs, rings, the lens, chips and leaders are opaque; only text fades, line by line on its opaque
 * backing. No two semi-transparent pieces ever overlap: the tint discs fade only while apart. Every
 * reveal finishes inside the intro; the hold is still. Right-to-left text mirrors the layout.
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1), origin at the lens.
 */

export const OVERLAP_VENN_TIMING = { introMs: 800, outroMs: 320 } as const;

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
  readonly texts: { readonly title: string; readonly left: string; readonly right: string; readonly both: string };
  readonly rtl: boolean;
  /** Text leaves over the first 35% of the outro. */
  readonly textExit: Beat;
}

function context(input: GraphicBuildInput): Ctx {
  const { colours, fields } = input;
  const ph = phases(input.fromMs, input.toMs, OVERLAP_VENN_TIMING);
  const texts = { title: fields.title?.text ?? "", left: fields.left?.text ?? "", right: fields.right?.text ?? "", both: fields.both?.text ?? "" };
  const first = [texts.left, texts.both, texts.right, texts.title].find((text) => text.trim() !== "") ?? "";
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
    texts,
    rtl: probe.direction === "rtl",
    textExit: outroSpan(ph, 0, 0.35),
  };
}

const end = (beat: Beat): number => beat.startMs + beat.durMs;

/** A centred block of text around (cx, cy). */
function centred(c: Ctx, id: string, z: number, block: TextBlock, cx: number, cy: number, fill: string, fadeIn: Beat): Piece[] {
  return centredLines({ id, z, window: c.win, block, cx, cy, fill, fadeIn, fadeOut: c.textExit, language: c.input.language });
}

/** The optional heading above `above`, centred on `cx`. */
function titleChip(c: Ctx, cx: number, above: number, z: number): Piece[] {
  const { ph } = c;
  return diagramTitle({ text: c.texts.title, font: c.title, u: c.u, measure: c.measure, window: c.win, z, cx, above, panel: c.panel, ink: c.ink, enter: introSpan(ph, 0, 0.32), textIn: introSpan(ph, 0.28, 0.5), textOut: c.textExit, exit: outroSpan(ph, 0.4, 0.9), language: c.input.language });
}

/** The lens of two circles of radius `r` centred at (±d, 0) about (cx, cy), as one polygon. */
function lensPath(r: number, d: number, steps = 24): ReturnType<typeof polygonPath> {
  const h = Math.sqrt(Math.max(0, r * r - d * d));
  const a = Math.atan2(h, d);
  const points: [number, number][] = [];
  // The left circle's right arc, top to bottom, then the right circle's left arc, bottom to top.
  for (let index = 0; index <= steps; index++) {
    const t = -a + (2 * a * index) / steps;
    points.push([-d + r * Math.cos(t), r * Math.sin(t)]);
  }
  for (let index = 1; index < steps; index++) {
    const t = Math.PI - a + (2 * a * index) / steps;
    points.push([d + r * Math.cos(t), r * Math.sin(t)]);
  }
  return polygonPath(points);
}

/** A group label for an outer part of a circle: up to three lines, whole words first. */
const sideBlock = (c: Ctx, text: string, maxWidth: number, font: GraphicFace = c.body, size = 36): TextBlock =>
  wholeWordBlock({ text, font, sizePx: size * c.u, minSizePx: 24 * c.u, maxWidth, maxLines: 3, lineHeight: 1.12 }, c.measure);

const lensBlock = (c: Ctx, maxWidth: number, maxLines = 3): TextBlock =>
  wholeWordBlock({ text: c.texts.both, font: c.title, sizePx: 36 * c.u, minSizePx: 22 * c.u, maxWidth, maxLines, lineHeight: 1.08 }, c.measure);

// ─── overlap-venn-outline-rings ────────────────────────────────────────────

const RINGS = { r: 230, d: 125, ring: 12, sideW: 190, lensW: 160 } as const;
const RINGS_Z = { disc: 0, ring: 1, dot: 2, text: 3, title: 4 } as const;

function outlineRings(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = RINGS;
  const r = P.r * u;
  const d = P.d * u;
  const pieces: Piece[] = [];
  // Each circle (its panel disc and its ring) wipes in from its own outer side and out towards it.
  const circles = [
    { side: -1, colour: c.accent, enter: introSpan(ph, 0, 0.46), exit: outroSpan(ph, 0.4, 0.95) },
    { side: 1, colour: c.secondary, enter: introSpan(ph, 0.08, 0.54), exit: outroSpan(ph, 0.4, 0.95) },
  ] as const;
  for (const circle of circles) {
    const cx = circle.side * d;
    const box = { x1: cx - r - 2 * P.ring * u, y1: -r - 2 * P.ring * u, x2: cx + r + 2 * P.ring * u, y2: r + 2 * P.ring * u };
    const clip = wipeClip(box, circle.side < 0 ? "left" : "right", circle.enter, circle.exit, "out");
    const name = circle.side < 0 ? "left" : "right";
    const track = { x: [[ph.fromMs, cx]] as [number, number][], y: [[ph.fromMs, 0]] as [number, number][] };
    pieces.push({ id: `${name}:disc`, kind: "shape", z: RINGS_Z.disc, fromMs: ph.fromMs, toMs: ph.toMs, track, path: ellipsePath(0, 0, r), fill: { colour: c.panel }, clip });
    pieces.push({ id: `${name}:ring`, kind: "shape", z: RINGS_Z.ring, fromMs: ph.fromMs, toMs: ph.toMs, track, path: ellipsePath(0, 0, r), stroke: { widthPx: P.ring * u, colour: circle.colour }, clip });
  }
  // Group labels in the outer parts (centred between the outer edge and the lens), the overlap in the lens.
  const sideX = r;
  const left = sideBlock(c, c.texts.left, P.sideW * u);
  const right = sideBlock(c, c.texts.right, P.sideW * u);
  pieces.push(...centred(c, "left:text", RINGS_Z.text, left, -sideX, 0, c.ink, introSpan(ph, 0.46, 0.76)));
  pieces.push(...centred(c, "right:text", RINGS_Z.text, right, sideX, 0, c.ink, introSpan(ph, 0.54, 0.84)));
  const both = lensBlock(c, P.lensW * u);
  const dotR = 11 * u;
  const dotGap = 22 * u;
  const groupH = both.lines.length > 0 ? 2 * dotR + dotGap + both.height : 2 * dotR;
  const dotY = -groupH / 2 + dotR;
  pieces.push({
    id: "dot",
    kind: "shape",
    z: RINGS_Z.dot,
    fromMs: ph.fromMs,
    toMs: ph.toMs,
    track: moveTrack({ x: 0, y: dotY }, { move: popOpaque(0), beat: introSpan(ph, 0.5, 0.74) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.25, 0.6) }),
    path: ellipsePath(0, 0, dotR),
    fill: { colour: c.accent },
  });
  pieces.push(...centred(c, "both:text", RINGS_Z.text, both, 0, dotY + dotR + dotGap + both.height / 2, c.ink, introSpan(ph, 0.66, 1)));
  pieces.push(...titleChip(c, 0, -r - P.ring * u, RINGS_Z.title));
  return centreOnRestBox(pieces, c.measure, ph, c.input.centerPx, c.rtl);
}

// ─── overlap-venn-lens-highlight ───────────────────────────────────────────

const LENS = { r: 230, d: 125, apart: 150, sideW: 190, lensW: 156 } as const;
const LENS_Z = { left: 0, right: 1, lens: 2, text: 3, title: 4 } as const;

function lensHighlight(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = LENS;
  const r = P.r * u;
  const d = P.d * u;
  const pieces: Piece[] = [];
  const tints = [mixColour(c.accent, c.panel, 0.74), mixColour(c.secondary, c.panel, 0.74)] as const;
  // Each disc fades in while the two are apart (they never overlap translucently), then slides in.
  const fadeIn = introSpan(ph, 0, 0.2);
  const slideIn = introSpan(ph, 0.2, 0.56);
  const exit = outroSpan(ph, 0.45, 0.95);
  ([-1, 1] as const).forEach((side, index) => {
    const rest = side * d;
    const from = side * (d + P.apart * u);
    pieces.push({
      id: index === 0 ? "left:disc" : "right:disc",
      kind: "shape",
      z: index === 0 ? LENS_Z.left : LENS_Z.right,
      fromMs: ph.fromMs,
      toMs: ph.toMs,
      track: {
        x: [[slideIn.startMs, from], [end(slideIn), rest, "outQuint"]],
        y: [[ph.fromMs, 0]],
        sx: [[exit.startMs, 1], [end(exit), 0, "in"]],
        sy: [[exit.startMs, 1], [end(exit), 0, "in"]],
        o: [[fadeIn.startMs, 0], [end(fadeIn), 1]],
      },
      path: ellipsePath(0, 0, r),
      fill: { colour: tints[index]! },
    });
  });
  // The lens fills upward with solid accent once the discs have met, and drains down on the way out.
  const h = Math.sqrt(r * r - d * d);
  pieces.push({
    id: "lens",
    kind: "shape",
    z: LENS_Z.lens,
    fromMs: ph.fromMs,
    toMs: ph.toMs,
    track: { x: [[ph.fromMs, 0]], y: [[ph.fromMs, 0]] },
    path: lensPath(r, d),
    fill: { colour: c.accent },
    clip: wipeClip({ x1: -(r - d) - 4 * u, y1: -h - 4 * u, x2: r - d + 4 * u, y2: h + 4 * u }, "bottom", introSpan(ph, 0.5, 0.76), outroSpan(ph, 0.25, 0.5), "out"),
  });
  const sideX = r;
  const left = sideBlock(c, c.texts.left, P.sideW * u);
  const right = sideBlock(c, c.texts.right, P.sideW * u);
  pieces.push(...centred(c, "left:text", LENS_Z.text, left, -sideX, 0, readableOn(c.ink, tints[0]), introSpan(ph, 0.56, 0.82)));
  pieces.push(...centred(c, "right:text", LENS_Z.text, right, sideX, 0, readableOn(c.ink, tints[1]), introSpan(ph, 0.6, 0.86)));
  const both = lensBlock(c, P.lensW * u);
  pieces.push(...centred(c, "both:text", LENS_Z.text, both, 0, 0, contrastText(c.accent), introSpan(ph, 0.74, 1)));
  pieces.push(...titleChip(c, 0, -r, LENS_Z.title));
  return centreOnRestBox(pieces, c.measure, ph, c.input.centerPx, c.rtl);
}

// ─── overlap-venn-callout-lens ─────────────────────────────────────────────

const CALLOUT = { r: 205, d: 112, ring: 14, casing: 6, chipW: 300, pillW: 560, leader: 64 } as const;
const CALLOUT_Z = { casing: 0, ring: 1, leader: 2, dot: 4, chip: 5, title: 7 } as const;

function calloutLens(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = CALLOUT;
  const r = P.r * u;
  const d = P.d * u;
  const pieces: Piece[] = [];
  // The two rings, each on a panel casing, pop in one after the other.
  ([-1, 1] as const).forEach((side, index) => {
    const name = index === 0 ? "left" : "right";
    const track = moveTrack({ x: side * d, y: 0 }, { move: popOpaque(0), beat: introSpan(ph, 0.08 * index, 0.34 + 0.08 * index) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.5, 0.95) });
    const common = { kind: "shape" as const, fromMs: ph.fromMs, toMs: ph.toMs, track, path: ellipsePath(0, 0, r) };
    pieces.push({ ...common, id: `${name}:case`, z: CALLOUT_Z.casing, stroke: { widthPx: (P.ring + 2 * P.casing) * u, colour: c.panel } });
    pieces.push({ ...common, id: `${name}:ring`, z: CALLOUT_Z.ring, stroke: { widthPx: P.ring * u, colour: index === 0 ? c.accent : c.secondary } });
  });
  // Group labels in chips above each ring, kept to their own side of the middle.
  const chipH = (block: TextBlock) => block.height + 28 * u;
  const chipBlock = (text: string) => textBlock({ text, font: c.body, sizePx: 32 * u, minSizePx: 22 * u, maxWidth: P.chipW * u, maxLines: 1 }, c.measure);
  const chips = [chipBlock(c.texts.left), chipBlock(c.texts.right)] as const;
  const chipBottom = -r - (P.ring / 2 + P.casing + 14) * u;
  chips.forEach((block, index) => {
    // A blank group drops its chip; the rings carry the structure.
    if (block.lines.length === 0) return;
    const side = index === 0 ? -1 : 1;
    const width = Math.max(block.width + 48 * u, 120 * u);
    const height = Math.max(chipH(block), 62 * u);
    const cx = side * Math.max(d, 20 * u + width / 2);
    const rect: DiagramRect = rectAround(cx, chipBottom - height / 2, width, height);
    const name = index === 0 ? "left" : "right";
    pieces.push(nodeCard({ id: `${name}:chip`, z: CALLOUT_Z.chip, window: c.win, rect, radius: height / 2, fill: c.panel, stroke: { widthPx: 4 * u, colour: index === 0 ? c.accent : c.secondary }, enter: introSpan(ph, 0.22 + 0.08 * index, 0.5 + 0.08 * index), exit: outroSpan(ph, 0.3, 0.7), motion: "pop" }));
    pieces.push(...centred(c, `${name}:text`, CALLOUT_Z.chip + 1, block, cx, chipBottom - height / 2, c.ink, introSpan(ph, 0.5 + 0.08 * index, 0.7 + 0.08 * index)));
  });
  // A dot in the lens and a leader from it down to the callout pill below the rings.
  const dotR = 13 * u;
  pieces.push({
    id: "dot",
    kind: "shape",
    z: CALLOUT_Z.dot,
    fromMs: ph.fromMs,
    toMs: ph.toMs,
    track: moveTrack({ x: 0, y: 0 }, { move: popOpaque(0), beat: introSpan(ph, 0.34, 0.54) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.55, 0.9) }),
    path: ellipsePath(0, 0, dotR),
    fill: { colour: c.accent },
    stroke: { widthPx: 6 * u, colour: c.panel },
  });
  const both = textBlock({ text: c.texts.both, font: c.title, sizePx: 36 * u, minSizePx: 24 * u, maxWidth: P.pillW * u, maxLines: 1 }, c.measure);
  const pillH = Math.max(both.height + 34 * u, 70 * u);
  const pillW = Math.max(both.width + 60 * u, 180 * u);
  const pillTop = r + P.leader * u;
  if (both.lines.length > 0) pieces.push(...connector({ id: "leader", z: CALLOUT_Z.leader, window: c.win, points: [[0, dotR + 4 * u], [0, pillTop + 4 * u]], colour: c.accent, width: 7 * u, casing: 4 * u, casingColour: c.panel, chunks: 12, reveal: introSpan(ph, 0.44, 0.68), conceal: outroSpan(ph, 0.2, 0.55) }));
  const pill = rectAround(0, pillTop + pillH / 2, pillW, pillH);
  if (both.lines.length > 0) pieces.push(nodeCard({ id: "pill", z: CALLOUT_Z.chip, window: c.win, rect: pill, radius: pillH / 2, fill: c.accent, enter: introSpan(ph, 0.6, 0.84), exit: outroSpan(ph, 0.35, 0.75), motion: "pop" }));
  pieces.push(...centred(c, "both:text", CALLOUT_Z.chip + 1, both, 0, pillTop + pillH / 2, contrastText(c.accent), introSpan(ph, 0.8, 1)));
  const top = Math.min(chipBottom - Math.max(chipH(chips[0]), chipH(chips[1]), 62 * u), -r);
  pieces.push(...titleChip(c, 0, top, CALLOUT_Z.title));
  return centreOnRestBox(pieces, c.measure, ph, c.input.centerPx, c.rtl);
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "overlap-venn-outline-rings": outlineRings,
  "overlap-venn-lens-highlight": lensHighlight,
  "overlap-venn-callout-lens": calloutLens,
};

export const overlapVennProgram: GraphicProgram = {
  family: "overlap-venn",
  build: (input) => (VARIANTS[input.variant] ?? outlineRings)(input),
};
