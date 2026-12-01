import type { Measure, Piece, TextPiece } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  type Beat,
  contrastText,
  type GraphicFace,
  graphicFace,
  introSpan,
  type Move,
  moveTrack,
  mutedText,
  outroSpan,
  type Phases,
  panelPath,
  phases,
  popOpaque,
  readableOn,
  shrink,
  shrinkOpaque,
  type TextBlock,
  textBlock,
  wholeWordBlock,
  wipeClip,
} from "../kit";
import { at, capOf, centreOn, clipped, fadeInTurn, filled, grouped, inkHeight, type Pt, rectAbout, shapePiece, textPieces } from "../kit/compose";
import { quoteMarkPath } from "./quote-type";

/**
 * question-opener: the interviewer's question shown above a guest at the start of their answer
 * (families-2.md §50). `eyebrow` labels it, `question` is the largest copy (three lines before it
 * shrinks), optional `asker` is a small attribution led by a short accent rule (a drawn dash, so no
 * dash character is invented for right-to-left copy).
 *
 * - `question-opener-q-tab`: a square accent "Q" tab pops, the panel extends right out of it, the eyebrow
 *   chip pops above the panel, the question rises line by line and the asker fades in last.
 * - `question-opener-host-bubble`: a speech bubble grows from its down-left tail; eyebrow inside its top
 *   edge, question below, the asker on a chip under the tail.
 * - `question-opener-quote-rail`: a tall accent rail draws down, a plain panel strip wipes in beside it and
 *   a drawn open quotation mark pops on the strip; the asker fades in last.
 * - `question-opener-asked-card`: a centred card drops 24u and settles; the eyebrow pill pops on its top
 *   edge, the question is centred and the asker sits at the bottom in small caps.
 *
 * Clip-revealed parts never fade; copy fades only on an opaque, settled backing, one piece at a time;
 * tabs, chips and the quotation mark pop fully opaque. Every reveal ends inside the intro and the hold is
 * still. Layouts are drawn left to right, centred on the placement by their rest box and reflected for
 * right-to-left copy.
 */

export const QUESTION_OPENER_TIMING = { introMs: 800, outroMs: 300 } as const;

const TEXT = {
  question: 50,
  questionMin: 30,
  questionLines: 3,
  lineHeight: 1.14,
  eyebrow: 26,
  eyebrowMin: 20,
  asker: 27,
  askerMin: 21,
  dash: 26,
  dashGap: 12,
  askerGap: 18,
} as const;

interface Ctx {
  readonly input: GraphicBuildInput;
  readonly u: number;
  readonly measure: Measure;
  readonly ph: Phases;
  readonly centre: Pt;
  readonly panel: string;
  readonly ink: string;
  readonly accent: string;
  readonly accentInk: string;
  readonly muted: string;
  readonly onAccent: string;
  readonly title: GraphicFace;
  readonly body: GraphicFace;
  readonly eyebrow: string;
  readonly question: string;
  readonly asker: string;
  readonly rtl: boolean;
  readonly language: string | null;
}

function context(input: GraphicBuildInput): Ctx {
  const { colours, fields } = input;
  const eyebrow = fields.eyebrow?.text ?? "";
  const question = fields.question?.text ?? "";
  const asker = fields.asker?.text ?? "";
  const first = [question, eyebrow, asker].find(filled) ?? "";
  const probe = textBlock({ text: first, font: graphicFace("Inter"), sizePx: 10, maxWidth: 1e9 }, input.measure);
  return {
    input,
    u: input.u,
    measure: input.measure,
    ph: phases(input.fromMs, input.toMs, QUESTION_OPENER_TIMING),
    centre: input.centerPx,
    panel: colours.panel!,
    ink: colours.text!,
    accent: colours.accent!,
    accentInk: readableOn(colours.accent!, colours.panel!),
    muted: mutedText(colours.text!, colours.panel!, 0.36),
    onAccent: contrastText(colours.accent!),
    title: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    body: graphicFace(input.fonts.body ?? "Inter"),
    eyebrow,
    question,
    asker,
    rtl: probe.direction === "rtl",
    language: input.language,
  };
}

const finish = (c: Ctx, pieces: Piece[]): GraphicBuildResult => centreOn(pieces, { measure: c.measure, ph: c.ph, centre: c.centre, rtl: c.rtl });

const questionBlock = (c: Ctx, maxWidth: number): TextBlock =>
  wholeWordBlock({ text: c.question, font: c.title, sizePx: TEXT.question * c.u, minSizePx: TEXT.questionMin * c.u, maxWidth, maxLines: TEXT.questionLines, lineHeight: TEXT.lineHeight }, c.measure);

const eyebrowBlock = (c: Ctx, maxWidth: number): TextBlock =>
  textBlock({ text: c.eyebrow, font: c.body, sizePx: TEXT.eyebrow * c.u, minSizePx: TEXT.eyebrowMin * c.u, maxWidth, maxLines: 1, letterSpacingEm: 0.05 }, c.measure);

const askerBlock = (c: Ctx, maxWidth: number, smallCaps = false): TextBlock =>
  textBlock(
    { text: smallCaps ? c.asker.toUpperCase() : c.asker, font: c.body, sizePx: (smallCaps ? 23 : TEXT.asker) * c.u, minSizePx: TEXT.askerMin * 0.85 * c.u, maxWidth: maxWidth - (TEXT.dash + TEXT.dashGap) * c.u, maxLines: 1, letterSpacingEm: smallCaps ? 0.09 : 0 },
    c.measure,
  );

/** The asker row's width: the accent dash, its gap, then the name. */
const askerWidth = (c: Ctx, block: TextBlock): number => (block.lines.length === 0 ? 0 : (TEXT.dash + TEXT.dashGap) * c.u + block.width);

/** The asker row (dash then name) with its left edge at `x1` and its cap top at `top`. */
function askerRow(c: Ctx, block: TextBlock, x1: number, top: number, z: number, fill: string): Piece[] {
  if (block.lines.length === 0) return [];
  const capH = capOf(block);
  const dash = shapePiece(c.ph, { id: "asker:dash", z, path: rectAbout(TEXT.dash * c.u, 4 * c.u, 2 * c.u), fill: c.accent, track: at(c.ph, x1 + (TEXT.dash * c.u) / 2, top + capH / 2) });
  const text = textPieces(c.ph, block, { id: "asker", z, x1: x1 + (TEXT.dash + TEXT.dashGap) * c.u, x2: x1 + askerWidth(c, block), top, fill, language: c.language });
  return [dash, ...text];
}

/** A chip: a plate `height` tall with `block` inside, its left edge at `x1` and top at `top`. */
function chip(c: Ctx, o: { id: string; z: number; block: TextBlock; x1: number; top: number; height: number; padX: number; fill: string; text: string }): { plate: Piece; text: TextPiece[]; width: number } {
  const width = o.block.width + 2 * o.padX;
  const plate = shapePiece(c.ph, { id: o.id, z: o.z, path: rectAbout(width, o.height, o.height / 2), fill: o.fill, track: at(c.ph, o.x1 + width / 2, o.top + o.height / 2) });
  const text = textPieces(c.ph, o.block, { id: `${o.id}:text`, z: o.z + 1, x1: o.x1 + o.padX, x2: o.x1 + o.padX + o.block.width, top: o.top + (o.height - inkHeight(o.block)) / 2, fill: o.text, language: c.language });
  return { plate, text, width };
}

/** Pieces popping about `pivot` fully opaque over `enter` and shrinking away over `exit`. */
function popGroup<T extends Piece>(pieces: readonly T[], pivot: Pt, enter: Beat, exit: Beat, from = 0): T[] {
  return grouped(pieces, pivot, moveTrack(pivot, { move: popOpaque(from), beat: enter }, { move: shrinkOpaque(), beat: exit }));
}

// ─── question-opener-q-tab ─────────────────────────────────────────────────

const QTAB = { tab: 116, radius: 22, padX: 36, padY: 30, text: 640, minW: 300, q: 74, chipH: 46, chipGap: 12 } as const;
const QTAB_Z = { panel: 0, tab: 1, q: 2, text: 3, chip: 4 } as const;

function qTab(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = QTAB;
  const pieces: Piece[] = [];
  const T = P.tab * u;
  const r = P.radius * u;
  const question = questionBlock(c, P.text * u);
  const asker = askerBlock(c, P.text * u);
  const hasPanel = question.lines.length > 0 || asker.lines.length > 0;
  const askerGap = question.lines.length > 0 && asker.lines.length > 0 ? TEXT.askerGap * u : 0;
  const contentH = question.height + askerGap + asker.height;
  const panelH = Math.max(T, contentH + 2 * P.padY * u);
  const panelW = Math.max(P.minW * u, Math.max(question.width, askerWidth(c, asker)) + 2 * P.padX * u);

  // The tab: a square accent plate with a "Q" in the title face, popping from nothing.
  const tabCentre = { x: T / 2, y: T / 2 };
  const tab = shapePiece(ph, { id: "tab", z: QTAB_Z.tab, path: rectAbout(T, T, hasPanel ? [r, 0, 0, r] : r), fill: c.accent, track: at(ph, tabCentre.x, tabCentre.y) });
  const qGlyph = textBlock({ text: "Q", font: c.title, sizePx: P.q * u, maxWidth: T }, c.measure);
  const q = textPieces(ph, qGlyph, { id: "tab:q", z: QTAB_Z.q, x1: 0, x2: T, top: (T - capOf(qGlyph)) / 2, fill: c.onAccent, align: "center", language: null });
  pieces.push(...popGroup([tab, ...q], tabCentre, introSpan(ph, 0, 0.3), outroSpan(ph, 0.55, 0.95)));

  if (hasPanel) {
    const box = { x1: T, y1: -2 * u, x2: T + panelW + 2 * u, y2: panelH + 2 * u };
    const clip = wipeClip(box, "left", introSpan(ph, 0.22, 0.56), outroSpan(ph, 0.3, 0.75), "out");
    pieces.push({ ...shapePiece(ph, { id: "panel", z: QTAB_Z.panel, path: rectAbout(panelW, panelH, [0, r, r, r]), fill: c.panel, track: at(ph, T + panelW / 2, panelH / 2) }), clip });
    const x1 = T + P.padX * u;
    const top = (panelH - contentH) / 2;
    const copy = [
      ...textPieces(ph, question, { id: "question", z: QTAB_Z.text, x1, x2: x1 + question.width, top, fill: c.ink, language: c.language }),
      ...askerRow(c, asker, x1, top + question.height + askerGap, QTAB_Z.text, c.muted),
    ];
    pieces.push(...fadeInTurn(copy, introSpan(ph, 0.56, 1), outroSpan(ph, 0, 0.3), 10 * u));
  }

  const eyebrow = eyebrowBlock(c, P.text * u);
  if (eyebrow.lines.length > 0) {
    const H = P.chipH * u;
    const top = -P.chipGap * u - H;
    const x1 = hasPanel ? T : 0;
    const k = chip(c, { id: "eyebrow", z: QTAB_Z.chip, block: eyebrow, x1, top, height: H, padX: 20 * u, fill: c.panel, text: c.accentInk });
    pieces.push(...popGroup([k.plate, ...k.text], { x: x1, y: top + H }, introSpan(ph, 0.3, 0.58), outroSpan(ph, 0.15, 0.5)));
  }
  return finish(c, pieces);
}

// ─── question-opener-host-bubble ───────────────────────────────────────────

const BUBBLE = { padX: 42, padY: 32, text: 700, minW: 320, minH: 120, radius: 34, tailInset: 54, tailW: 58, tailH: 46, eyebrowGap: 16, chipH: 48, chipGap: 14, chipX: 28 } as const;
const BUBBLE_Z = { bubble: 0, text: 1, chip: 3 } as const;

function hostBubble(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = BUBBLE;
  const pieces: Piece[] = [];
  const eyebrow = eyebrowBlock(c, P.text * u);
  const question = questionBlock(c, P.text * u);
  const gap = eyebrow.lines.length > 0 && question.lines.length > 0 ? P.eyebrowGap * u : 0;
  const contentH = eyebrow.height + gap + question.height;
  const W = Math.max(P.minW * u, Math.max(eyebrow.width, question.width) + 2 * P.padX * u);
  const H = Math.max(P.minH * u, contentH + 2 * P.padY * u);
  const tail = { side: "bottom-left" as const, inset: P.tailInset * u, width: P.tailW * u, height: P.tailH * u };
  // The bubble grows out of its tail's tip, fully opaque, then copy fades onto it.
  const tip = { x: tail.inset - tail.width * 0.18, y: H + tail.height };
  const bubble = shapePiece(ph, { id: "bubble", z: BUBBLE_Z.bubble, path: panelPath(W, H, P.radius * u, tail), fill: c.panel, shadowU: u, track: at(ph, W / 2, H / 2) });
  pieces.push(...popGroup([bubble], tip, introSpan(ph, 0, 0.42), outroSpan(ph, 0.4, 0.95), 0));

  const x1 = P.padX * u;
  const top = (H - contentH) / 2;
  const copy = [
    ...textPieces(ph, eyebrow, { id: "eyebrow", z: BUBBLE_Z.text, x1, x2: x1 + eyebrow.width, top, fill: c.accentInk, language: c.language }),
    ...textPieces(ph, question, { id: "question", z: BUBBLE_Z.text, x1, x2: x1 + question.width, top: top + eyebrow.height + gap, fill: c.ink, language: c.language }),
  ];
  pieces.push(...fadeInTurn(copy, introSpan(ph, 0.42, 0.82), outroSpan(ph, 0, 0.35), 8 * u));

  const asker = askerBlock(c, P.text * u - P.chipX * u);
  if (asker.lines.length > 0) {
    // The asker's chip sits under the bubble, just right of the tail.
    const chipH = P.chipH * u;
    const chipX1 = tail.inset + tail.width + P.chipX * u;
    const chipTop = H + P.chipGap * u;
    const padX = 22 * u;
    const width = askerWidth(c, asker) + 2 * padX;
    const plate = shapePiece(ph, { id: "asker:chip", z: BUBBLE_Z.chip, path: rectAbout(width, chipH, chipH / 2), fill: c.panel, track: at(ph, chipX1 + width / 2, chipTop + chipH / 2) });
    const row = askerRow(c, asker, chipX1 + padX, chipTop + (chipH - capOf(asker)) / 2, BUBBLE_Z.chip + 1, c.ink);
    pieces.push(...popGroup([plate, ...row], { x: chipX1, y: chipTop + chipH / 2 }, introSpan(ph, 0.74, 1), outroSpan(ph, 0, 0.35)));
  }
  return finish(c, pieces);
}

// ─── question-opener-quote-rail ────────────────────────────────────────────

const RAIL = { rail: 10, railGap: 16, padL: 30, padR: 38, padY: 30, mark: 60, markGap: 22, text: 600, eyebrowGap: 12, minH: 120 } as const;
const RAIL_Z = { rail: 0, strip: 1, text: 2, mark: 3 } as const;

function quoteRail(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = RAIL;
  const pieces: Piece[] = [];
  const eyebrow = eyebrowBlock(c, P.text * u);
  const question = questionBlock(c, P.text * u);
  const asker = askerBlock(c, P.text * u);
  const blocks = [eyebrow, question, asker].filter((block) => block.lines.length > 0);
  const gaps = [eyebrow.lines.length > 0 && blocks.length > 1 ? P.eyebrowGap * u : 0, question.lines.length > 0 && asker.lines.length > 0 ? TEXT.askerGap * u : 0];
  const contentH = eyebrow.height + gaps[0]! + question.height + gaps[1]! + asker.height;
  const markH = P.mark * u;
  const markW = markH * 1.42;
  const H = Math.max(P.minH * u, contentH + 2 * P.padY * u);
  const stripX1 = P.rail * u + P.railGap * u;
  const textX1 = stripX1 + P.padL * u + markW + P.markGap * u;
  const textW = Math.max(question.width, eyebrow.width, askerWidth(c, asker));
  const hasStrip = blocks.length > 0;
  const W = hasStrip ? textX1 - stripX1 + textW + P.padR * u : P.padL * u + markW + P.padR * u;

  const railBox = { x1: -2 * u, y1: -2 * u, x2: P.rail * u + 2 * u, y2: H + 2 * u };
  pieces.push({
    ...shapePiece(ph, { id: "rail", z: RAIL_Z.rail, path: rectAbout(P.rail * u, H, (P.rail * u) / 2), fill: c.accent, track: at(ph, (P.rail * u) / 2, H / 2) }),
    clip: wipeClip(railBox, "top", introSpan(ph, 0, 0.36), outroSpan(ph, 0.5, 0.95), "out"),
  });

  if (hasStrip) {
    const box = { x1: stripX1, y1: -2 * u, x2: stripX1 + W + 2 * u, y2: H + 2 * u };
    const clip = wipeClip(box, "left", introSpan(ph, 0.2, 0.62), outroSpan(ph, 0.28, 0.72), "out");
    pieces.push({ ...shapePiece(ph, { id: "strip", z: RAIL_Z.strip, path: rectAbout(W, H, 18 * u), fill: c.panel, track: at(ph, stripX1 + W / 2, H / 2) }), clip });
    let top = (H - contentH) / 2;
    const eyebrowPieces = textPieces(ph, eyebrow, { id: "eyebrow", z: RAIL_Z.text, x1: textX1, x2: textX1 + eyebrow.width, top, fill: c.accentInk, language: c.language });
    top += eyebrow.height + gaps[0]!;
    const questionPieces = textPieces(ph, question, { id: "question", z: RAIL_Z.text, x1: textX1, x2: textX1 + question.width, top, fill: c.ink, language: c.language });
    top += question.height + gaps[1]!;
    pieces.push(...clipped([...eyebrowPieces, ...questionPieces], clip));
    // The asker fades in last, on the revealed strip.
    pieces.push(...fadeInTurn(askerRow(c, asker, textX1, top, RAIL_Z.text, c.muted), introSpan(ph, 0.7, 1), outroSpan(ph, 0, 0.26)));
  }

  // The drawn open quotation mark pops at the strip's top left.
  const markCentre = { x: stripX1 + P.padL * u + markW / 2, y: P.padY * u + markH / 2 };
  const mark = shapePiece(ph, { id: "mark", z: RAIL_Z.mark, path: quoteMarkPath(markH), fill: c.accent, track: at(ph, markCentre.x, markCentre.y) });
  pieces.push(...popGroup([mark], markCentre, introSpan(ph, 0.52, 0.84), outroSpan(ph, 0.1, 0.4)));
  return finish(c, pieces);
}

// ─── question-opener-asked-card ────────────────────────────────────────────

const CARD = { padX: 48, padTop: 46, padTopPill: 58, padBottom: 40, text: 680, minW: 360, minH: 150, radius: 30, drop: 24, pillH: 48 } as const;
const CARD_Z = { card: 0, text: 1, pill: 3 } as const;

function askedCard(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = CARD;
  const pieces: Piece[] = [];
  const eyebrow = eyebrowBlock(c, P.text * u);
  const question = questionBlock(c, P.text * u);
  const asker = askerBlock(c, P.text * u, true);
  const gap = question.lines.length > 0 && asker.lines.length > 0 ? TEXT.askerGap * 1.2 * u : 0;
  const contentH = question.height + gap + asker.height;
  const padTop = (eyebrow.lines.length > 0 ? P.padTopPill : P.padTop) * u;
  const W = Math.max(P.minW * u, Math.max(question.width, askerWidth(c, asker), eyebrow.width + 80 * u) + 2 * P.padX * u);
  const H = Math.max(P.minH * u, padTop + contentH + P.padBottom * u);
  const cx = W / 2;
  const drop: Move = { pose: { dy: -P.drop * u }, ease: "outBack", fadeShare: 0.45 };
  pieces.push(shapePiece(ph, {
    id: "card",
    z: CARD_Z.card,
    path: rectAbout(W, H, P.radius * u),
    fill: c.panel,
    shadowU: u,
    track: moveTrack({ x: cx, y: H / 2 }, { move: drop, beat: introSpan(ph, 0, 0.36) }, { move: shrink(0.94), beat: outroSpan(ph, 0.4, 0.95) }),
  }));

  const top = padTop + (H - padTop - P.padBottom * u - contentH) / 2;
  const copy: Piece[] = textPieces(ph, question, { id: "question", z: CARD_Z.text, x1: cx - question.width / 2, x2: cx + question.width / 2, top, fill: c.ink, align: "center", language: c.language });
  const rowW = askerWidth(c, asker);
  copy.push(...askerRow(c, asker, cx - rowW / 2, top + question.height + gap, CARD_Z.text, c.muted));
  pieces.push(...fadeInTurn(copy, introSpan(ph, 0.4, 1), outroSpan(ph, 0, 0.35), 8 * u));

  if (eyebrow.lines.length > 0) {
    const H2 = P.pillH * u;
    const width = eyebrow.width + 44 * u;
    const k = chip(c, { id: "eyebrow", z: CARD_Z.pill, block: eyebrow, x1: cx - width / 2, top: -H2 / 2, height: H2, padX: 22 * u, fill: c.accent, text: c.onAccent });
    pieces.push(...popGroup([k.plate, ...k.text], { x: cx, y: 0 }, introSpan(ph, 0.3, 0.58), outroSpan(ph, 0.15, 0.45)));
  }
  return finish(c, pieces);
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "question-opener-q-tab": qTab,
  "question-opener-host-bubble": hostBubble,
  "question-opener-quote-rail": quoteRail,
  "question-opener-asked-card": askedCard,
};

export const questionOpenerProgram: GraphicProgram = {
  family: "question-opener",
  build: (input) => (VARIANTS[input.variant] ?? qTab)(input),
};

