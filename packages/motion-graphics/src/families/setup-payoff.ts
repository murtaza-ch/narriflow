import type { Clip, Measure, PathCmd, Piece, Track } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  arrowheadPath,
  type Beat,
  contrastText,
  drawnPath,
  fadeScale,
  type GraphicFace,
  graphicFace,
  introSpan,
  moveTrack,
  mutedText,
  outroSpan,
  type PathPoint,
  type Phases,
  phases,
  popOpaque,
  readableOn,
  shrink,
  shrinkOpaque,
  splitBeat,
  type TextBlock,
  textBlock,
  wholeWordBlock,
  wipeClip,
} from "../kit";
import { at, beatEnd, capOf, centreOn, clipped, fadeInTurn, filled, grouped, inkHeight, type Pt, rectAbout, shapePiece, still, textPieces } from "../kit/compose";

/**
 * setup-payoff: a two-beat hook (families-2.md §51). The `setup` line arrives first; the `payoff` is
 * revealed on a second beat that finishes inside the intro (≤ 800 ms), then everything holds still.
 * Optional `tag` is a small chip ("Part 1"). Setup copy is set in the body face, the payoff in the title
 * face, larger.
 *
 * - `setup-payoff-arrow-drop`: the setup on a dark slab; a short accent arrow draws down and the payoff slab
 *   slides up out of its own edge beneath it.
 * - `setup-payoff-cover-wipe`: the setup sits large on the panel; an accent bar sweeps across the payoff row
 *   and leaves the payoff in place while the setup shrinks to a smaller line above it.
 * - `setup-payoff-strike-swap`: the setup appears, a hand-drawn accent strike crosses each of its lines, and
 *   the payoff pops below on an accent plate, larger.
 * - `setup-payoff-split-pair`: two stacked panels, the setup's sliding in from the left, the payoff's accent
 *   panel from the right, joined by a small connector notch.
 *
 * Slid and wiped parts move inside fixed clips and never fade; copy fades only on an opaque, settled
 * panel, one piece at a time; chips and notches pop fully opaque. Layouts are drawn left to right,
 * centred on the placement by their rest box and reflected for right-to-left copy.
 */

export const SETUP_PAYOFF_TIMING = { introMs: 800, outroMs: 300 } as const;

const TEXT = { setup: 44, setupMin: 30, payoff: 56, payoffMin: 38, lineHeight: 1.14, tag: 24, tagMin: 18 } as const;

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
  readonly onAccent: string;
  readonly title: GraphicFace;
  readonly body: GraphicFace;
  readonly setup: string;
  readonly payoff: string;
  readonly tag: string;
  readonly rtl: boolean;
  readonly language: string | null;
}

function context(input: GraphicBuildInput): Ctx {
  const { colours, fields } = input;
  const setup = fields.setup?.text ?? "";
  const payoff = fields.payoff?.text ?? "";
  const tag = fields.tag?.text ?? "";
  const first = [setup, payoff, tag].find(filled) ?? "";
  const probe = textBlock({ text: first, font: graphicFace("Inter"), sizePx: 10, maxWidth: 1e9 }, input.measure);
  return {
    input,
    u: input.u,
    measure: input.measure,
    ph: phases(input.fromMs, input.toMs, SETUP_PAYOFF_TIMING),
    centre: input.centerPx,
    panel: colours.panel!,
    ink: colours.text!,
    accent: colours.accent!,
    muted: mutedText(colours.text!, colours.panel!, 0.22),
    onAccent: contrastText(colours.accent!),
    title: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    body: graphicFace(input.fonts.body ?? "Inter"),
    setup,
    payoff,
    tag,
    rtl: probe.direction === "rtl",
    language: input.language,
  };
}

const finish = (c: Ctx, pieces: Piece[]): GraphicBuildResult => centreOn(pieces, { measure: c.measure, ph: c.ph, centre: c.centre, rtl: c.rtl });

const setupBlock = (c: Ctx, maxWidth: number, scale = 1, lines = 2): TextBlock =>
  wholeWordBlock({ text: c.setup, font: c.body, sizePx: TEXT.setup * scale * c.u, minSizePx: TEXT.setupMin * scale * c.u, maxWidth, maxLines: lines, lineHeight: TEXT.lineHeight }, c.measure);

const payoffBlock = (c: Ctx, maxWidth: number, scale = 1): TextBlock =>
  wholeWordBlock({ text: c.payoff, font: c.title, sizePx: TEXT.payoff * scale * c.u, minSizePx: TEXT.payoffMin * scale * c.u, maxWidth, maxLines: 2, lineHeight: 1.08 }, c.measure);

const tagBlock = (c: Ctx): TextBlock => textBlock({ text: c.tag, font: c.title, sizePx: TEXT.tag * c.u, minSizePx: TEXT.tagMin * c.u, maxWidth: 360 * c.u, maxLines: 1, letterSpacingEm: 0.04 }, c.measure);

/** Pieces popping about `pivot` fully opaque over `enter` and shrinking away over `exit`. */
function popGroup<T extends Piece>(pieces: readonly T[], pivot: Pt, enter: Beat, exit: Beat): T[] {
  return grouped(pieces, pivot, moveTrack(pivot, { move: popOpaque(0), beat: enter }, { move: shrinkOpaque(), beat: exit }));
}

const TAG_H = 44;

/** The tag chip with its bottom-left corner at `corner`, popping out of that corner. */
function tagChip(c: Ctx, corner: Pt, z: number, enter: Beat, exit: Beat, fill = c.accent, text = c.onAccent): Piece[] {
  const block = tagBlock(c);
  if (block.lines.length === 0) return [];
  const H = TAG_H * c.u;
  const padX = 18 * c.u;
  const width = block.width + 2 * padX;
  const plate = shapePiece(c.ph, { id: "tag", z, path: rectAbout(width, H, 10 * c.u), fill, track: at(c.ph, corner.x + width / 2, corner.y - H / 2) });
  const copy = textPieces(c.ph, block, { id: "tag:text", z: z + 1, x1: corner.x + padX, x2: corner.x + padX + block.width, top: corner.y - H + (H - inkHeight(block)) / 2, fill: text, language: c.language });
  return popGroup([plate, ...copy], corner, enter, exit);
}

/** A clip fixed on `box` for the whole graphic. */
function fixedClip(ph: Phases, box: { x1: number; y1: number; x2: number; y2: number }): Clip {
  return { x1: still(ph.fromMs, box.x1), y1: still(ph.fromMs, box.y1), x2: still(ph.fromMs, box.x2), y2: still(ph.fromMs, box.y2) };
}

/** Opaque pieces sliding by (`dx`, `dy`) into rest over `enter` and back out over `exit`, inside `clip`. */
function slideIn<T extends Piece>(pieces: readonly T[], pivot: Pt, dx: number, dy: number, enter: Beat, exit: Beat, clip: Clip): T[] {
  const geometry: Track = moveTrack(pivot, { move: { pose: { dx, dy, opacity: 1 }, ease: "outQuint", fadeShare: 1 }, beat: enter }, { move: { pose: { dx, dy, opacity: 1 }, ease: "in", fadeShare: 1 }, beat: exit });
  return clipped(grouped(pieces, pivot, geometry), clip);
}

// ─── setup-payoff-arrow-drop ───────────────────────────────────────────────

const DROP = { text: 760, padX: 40, padY: 24, radius: 22, minW: 280, arrow: 46, arrowGap: 8, head: 20 } as const;
const DROP_Z = { slab: 0, text: 1, arrow: 3, tag: 5 } as const;

function arrowDrop(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = DROP;
  const pieces: Piece[] = [];
  const setup = setupBlock(c, P.text * u);
  const payoff = payoffBlock(c, P.text * u);
  const r = P.radius * u;
  let y = 0;
  let setupBottom = 0;
  const cx = 0;
  const showSetup = setup.lines.length > 0 || payoff.lines.length === 0;

  if (showSetup) {
    const W = Math.max(P.minW * u, setup.width + 2 * P.padX * u);
    const H = setup.height + 2 * P.padY * u;
    const box = { x1: -W / 2 - 2 * u, y1: -2 * u, x2: W / 2 + 2 * u, y2: H + 2 * u };
    const clip = wipeClip(box, "left", introSpan(ph, 0, 0.36), outroSpan(ph, 0.4, 0.9), "out");
    const slab = shapePiece(ph, { id: "setup:slab", z: DROP_Z.slab, path: rectAbout(W, H, r), fill: c.panel, track: at(ph, cx, H / 2) });
    const copy = textPieces(ph, setup, { id: "setup", z: DROP_Z.text, x1: -setup.width / 2, x2: setup.width / 2, top: P.padY * u, fill: c.ink, align: "center", language: c.language });
    pieces.push(...clipped([slab, ...copy], clip));
    pieces.push(...tagChip(c, { x: -W / 2, y: -10 * u }, DROP_Z.tag, introSpan(ph, 0.24, 0.5), outroSpan(ph, 0.2, 0.5)));
    y = H;
    setupBottom = H;
  } else {
    pieces.push(...tagChip(c, { x: -120 * u, y: -10 * u }, DROP_Z.tag, introSpan(ph, 0.24, 0.5), outroSpan(ph, 0.2, 0.5)));
  }

  if (payoff.lines.length > 0) {
    // The arrow draws down from the setup slab; the payoff slab rises out of its own top edge under it.
    const arrowTop = setupBottom + P.arrowGap * u;
    const arrowBottom = arrowTop + P.arrow * u;
    if (showSetup) {
      const tip = { x: cx, y: arrowBottom };
      const shaftEnd = arrowBottom - P.head * u * 0.8;
      const points: PathPoint[] = [[cx, arrowTop], [cx, shaftEnd]];
      pieces.push(...drawnPath({ id: "arrow", z: DROP_Z.arrow, points, chunks: 6, width: 8 * u, colour: c.accent, reveal: introSpan(ph, 0.34, 0.54), conceal: outroSpan(ph, 0.25, 0.55) }));
      const head = shapePiece(ph, { id: "arrow:head", z: DROP_Z.arrow, path: arrowheadPath(P.head * u, P.head * u * 1.3, 0), fill: c.accent, track: { ...at(ph, tip.x, tip.y), rz: still(ph.fromMs, 90) } });
      pieces.push(...grouped([head], tip, { ...moveTrack(tip, { move: popOpaque(0), beat: introSpan(ph, 0.5, 0.64) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.2, 0.4) }), rz: still(ph.fromMs, 90) }));
      y = arrowBottom + P.arrowGap * u;
    }
    const W = Math.max(P.minW * u, payoff.width + 2 * P.padX * u);
    const H = payoff.height + 2 * P.padY * u;
    const top = y;
    const box = { x1: -W / 2 - 2 * u, y1: top - 2 * u, x2: W / 2 + 2 * u, y2: top + H + 2 * u };
    const slab = shapePiece(ph, { id: "payoff:slab", z: DROP_Z.slab, path: rectAbout(W, H, r), fill: c.accent, track: at(ph, cx, top + H / 2) });
    const copy = textPieces(ph, payoff, { id: "payoff", z: DROP_Z.text, x1: -payoff.width / 2, x2: payoff.width / 2, top: top + P.padY * u, fill: c.onAccent, align: "center", language: c.language });
    pieces.push(...slideIn([slab, ...copy], { x: cx, y: top + H / 2 }, 0, H + 4 * u, introSpan(ph, 0.56, 1), outroSpan(ph, 0, 0.5), fixedClip(ph, box)));
  }
  return finish(c, pieces);
}

// ─── setup-payoff-cover-wipe ───────────────────────────────────────────────

const COVER = { text: 760, padX: 44, padY: 34, radius: 26, minW: 320, gap: 18, bar: 14, big: 1.3 } as const;
const COVER_Z = { panel: 0, payoff: 1, bar: 2, setup: 3, tag: 5 } as const;

function coverWipe(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = COVER;
  const pieces: Piece[] = [];
  const setup = setupBlock(c, P.text * u, 0.82);
  const payoff = payoffBlock(c, P.text * u);
  const gap = setup.lines.length > 0 && payoff.lines.length > 0 ? P.gap * u : 0;
  const contentW = Math.max(setup.width, payoff.width);
  const W = Math.max(P.minW * u, contentW + 2 * P.padX * u);
  const H = Math.max(110 * u, setup.height + gap + payoff.height + 2 * P.padY * u);
  const x1 = P.padX * u;
  const top = (H - setup.height - gap - payoff.height) / 2;

  pieces.push(shapePiece(ph, {
    id: "panel",
    z: COVER_Z.panel,
    path: rectAbout(W, H, P.radius * u),
    fill: c.panel,
    shadowU: u,
    track: moveTrack({ x: W / 2, y: H / 2 }, { move: { ...fadeScale(0.94), fadeShare: 0.6 }, beat: introSpan(ph, 0, 0.26) }, { move: shrink(0.94), beat: outroSpan(ph, 0.45, 0.95) }),
  }));

  // Beat one: the setup fades in large, centred on the panel; beat two: it shrinks to its line above.
  if (setup.lines.length > 0) {
    const scale = payoff.lines.length > 0 ? Math.min(P.big, (W - 2 * P.padX * u) / Math.max(1, setup.width), (H - 2 * P.padY * u) / Math.max(1, setup.height)) : 1;
    const pivot = { x: x1, y: top };
    const bigAt = { x: W / 2 - (setup.width * scale) / 2, y: H / 2 - (setup.height * scale) / 2 };
    const shrinkBeat = introSpan(ph, 0.44, 0.78);
    const geometry: Track = scale === 1
      ? at(ph, pivot.x, pivot.y)
      : {
          x: [[shrinkBeat.startMs, bigAt.x], [beatEnd(shrinkBeat), pivot.x, "inOut"]],
          y: [[shrinkBeat.startMs, bigAt.y], [beatEnd(shrinkBeat), pivot.y, "inOut"]],
          sx: [[shrinkBeat.startMs, scale], [beatEnd(shrinkBeat), 1, "inOut"]],
          sy: [[shrinkBeat.startMs, scale], [beatEnd(shrinkBeat), 1, "inOut"]],
        };
    const copy = textPieces(ph, setup, { id: "setup", z: COVER_Z.setup, x1, x2: x1 + setup.width, top, fill: payoff.lines.length > 0 ? c.muted : c.ink, language: c.language });
    const turned = fadeInTurn(copy, introSpan(ph, 0.16, 0.42), outroSpan(ph, 0, 0.36));
    pieces.push(...turned.map((piece, index) => grouped([piece], pivot, geometry, turned[index]!.track.o)[0]!));
  }

  if (payoff.lines.length > 0) {
    // The bar covers the payoff row left to right, then uncovers it left to right, leaving the payoff.
    const rowTop = top + setup.height + gap;
    const box = { x1: x1 - P.bar * u, y1: rowTop - P.bar * u, x2: x1 + payoff.width + P.bar * u, y2: rowTop + payoff.height + P.bar * u * 0.4 };
    const [cover, uncover] = splitBeat(introSpan(ph, 0.44, 1), [1, 1.1]) as [Beat, Beat];
    const exit = outroSpan(ph, 0.1, 0.45);
    const barClip: Clip = {
      x1: [[uncover.startMs, box.x1], [beatEnd(uncover), box.x2, "inOut"]],
      y1: still(ph.fromMs, box.y1),
      x2: [[cover.startMs, box.x1], [beatEnd(cover), box.x2, "inOut"]],
      y2: still(ph.fromMs, box.y2),
    };
    const bar = shapePiece(ph, { id: "bar", z: COVER_Z.bar, path: rectAbout(box.x2 - box.x1, box.y2 - box.y1, 10 * u), fill: c.accent, track: at(ph, (box.x1 + box.x2) / 2, (box.y1 + box.y2) / 2), clip: barClip });
    pieces.push(bar);
    const payoffClip: Clip = {
      x1: still(ph.fromMs, box.x1),
      y1: still(ph.fromMs, box.y1),
      x2: [[uncover.startMs, box.x1], [beatEnd(uncover), box.x2, "inOut"], [exit.startMs, box.x2], [beatEnd(exit), box.x1, "in"]],
      y2: still(ph.fromMs, box.y2),
    };
    const copy = textPieces(ph, payoff, { id: "payoff", z: COVER_Z.payoff, x1, x2: x1 + payoff.width, top: rowTop, fill: readableOn(c.accent, c.panel, 3), language: c.language });
    pieces.push(...clipped(copy, payoffClip));
  }
  pieces.push(...tagChip(c, { x: x1, y: -8 * u }, COVER_Z.tag, introSpan(ph, 0.26, 0.5), outroSpan(ph, 0.2, 0.5)));
  return finish(c, pieces);
}

// ─── setup-payoff-strike-swap ──────────────────────────────────────────────

const STRIKE = { text: 760, padX: 40, padY: 30, radius: 22, minW: 280, gap: 18, stroke: 7 } as const;
const STRIKE_Z = { slab: 0, text: 1, strike: 2, payoff: 4, tag: 7 } as const;

/** A slightly rising, gently bowed strike from `a` to `b`, as points for a drawn path. */
function strikePoints(a: PathPoint, b: PathPoint, bow: number): PathPoint[] {
  return Array.from({ length: 9 }, (_, index) => {
    const t = index / 8;
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t - Math.sin(Math.PI * t) * bow] as PathPoint;
  });
}

function strikeSwap(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = STRIKE;
  const pieces: Piece[] = [];
  const setup = setupBlock(c, P.text * u);
  const payoff = payoffBlock(c, P.text * u, 1.08);
  let y = 0;
  if (setup.lines.length > 0 || payoff.lines.length === 0) {
    const W = Math.max(P.minW * u, setup.width + 2 * P.padX * u);
    const H = setup.height + 2 * P.padY * u;
    pieces.push(shapePiece(ph, {
      id: "setup:slab",
      z: STRIKE_Z.slab,
      path: rectAbout(W, H, P.radius * u),
      fill: c.panel,
      shadowU: u,
      track: moveTrack({ x: 0, y: H / 2 }, { move: { ...fadeScale(0.94), fadeShare: 0.6 }, beat: introSpan(ph, 0, 0.24) }, { move: shrink(0.94), beat: outroSpan(ph, 0.45, 0.95) }),
    }));
    const x1 = -setup.width / 2;
    const top = P.padY * u;
    pieces.push(...fadeInTurn(textPieces(ph, setup, { id: "setup", z: STRIKE_Z.text, x1, x2: -x1, top, fill: c.ink, align: "center", language: c.language }), introSpan(ph, 0.14, 0.38), outroSpan(ph, 0.15, 0.42)));
    // One drawn strike per setup line, through the middle of its lowercase letters (only when a payoff replaces it).
    const struck = payoff.lines.length > 0 ? setup.lines : [];
    const beats = splitBeat(introSpan(ph, 0.38, 0.62), struck.map((line) => line.width));
    struck.forEach((line, index) => {
      const mid = top + line.baseline - capOf(setup) * 0.36;
      const a: PathPoint = [-line.width / 2 - 10 * u, mid + 4 * u];
      const b: PathPoint = [line.width / 2 + 10 * u, mid - 4 * u];
      const chunks = Math.max(4, Math.min(12, Math.round(line.width / (50 * u))));
      pieces.push(...drawnPath({ id: `strike${index + 1}`, z: STRIKE_Z.strike, points: strikePoints(a, b, 3 * u), chunks, width: P.stroke * u, colour: c.accent, reveal: beats[index]!, conceal: outroSpan(ph, 0, 0.2) }));
    });
    pieces.push(...tagChip(c, { x: -W / 2, y: -10 * u }, STRIKE_Z.tag, introSpan(ph, 0.22, 0.46), outroSpan(ph, 0.2, 0.5)));
    y = H + P.gap * u;
  } else {
    pieces.push(...tagChip(c, { x: -120 * u, y: -10 * u }, STRIKE_Z.tag, introSpan(ph, 0.22, 0.46), outroSpan(ph, 0.2, 0.5)));
  }
  if (payoff.lines.length > 0) {
    const W = Math.max(P.minW * u, payoff.width + 2 * P.padX * u);
    const H = payoff.height + 2 * P.padY * u;
    const centre = { x: 0, y: y + H / 2 };
    const plate = shapePiece(ph, { id: "payoff:slab", z: STRIKE_Z.payoff, path: rectAbout(W, H, P.radius * u), fill: c.accent, track: at(ph, centre.x, centre.y) });
    const copy = textPieces(ph, payoff, { id: "payoff", z: STRIKE_Z.payoff + 1, x1: -payoff.width / 2, x2: payoff.width / 2, top: y + P.padY * u, fill: c.onAccent, align: "center", language: c.language });
    pieces.push(...popGroup([plate, ...copy], centre, introSpan(ph, 0.62, 1), outroSpan(ph, 0, 0.4)));
  }
  return finish(c, pieces);
}

// ─── setup-payoff-split-pair ───────────────────────────────────────────────

const SPLIT = { text: 660, padX: 40, padY: 28, radius: 22, minW: 300, gap: 14, offset: 40, notch: 20 } as const;
const SPLIT_Z = { panel: 0, text: 1, notch: 3, tag: 5 } as const;

function splitPair(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = SPLIT;
  const pieces: Piece[] = [];
  const setup = setupBlock(c, P.text * u);
  const payoff = payoffBlock(c, P.text * u, 0.94);
  const both = setup.lines.length > 0 && payoff.lines.length > 0;
  const off = both ? P.offset * u : 0;
  const panels = [
    { id: "setup", block: setup, fill: c.panel, text: c.ink, dx: -1, x1: -off, enter: introSpan(ph, 0, 0.44) },
    { id: "payoff", block: payoff, fill: c.accent, text: c.onAccent, dx: 1, x1: off, enter: introSpan(ph, 0.46, 1) },
  ];
  let y = 0;
  const placed: { x1: number; x2: number; top: number; bottom: number }[] = [];
  for (const p of panels) {
    if (p.block.lines.length === 0 && !(p.id === "setup" && payoff.lines.length === 0)) continue;
    const W = Math.max(P.minW * u, p.block.width + 2 * P.padX * u);
    const H = p.block.height + 2 * P.padY * u;
    const x1 = p.x1 - W / 2;
    const box = { x1: x1 - 2 * u, y1: y - 2 * u, x2: x1 + W + 2 * u, y2: y + H + 2 * u };
    const plate = shapePiece(ph, { id: `${p.id}:panel`, z: SPLIT_Z.panel, path: rectAbout(W, H, P.radius * u), fill: p.fill, track: at(ph, x1 + W / 2, y + H / 2) });
    const copy = textPieces(ph, p.block, { id: p.id, z: SPLIT_Z.text, x1: x1 + P.padX * u, x2: x1 + P.padX * u + p.block.width, top: y + P.padY * u, fill: p.text, language: c.language });
    pieces.push(...slideIn([plate, ...copy], { x: x1 + W / 2, y: y + H / 2 }, p.dx * (W + 6 * u), 0, p.enter, outroSpan(ph, p.id === "setup" ? 0.35 : 0.1, p.id === "setup" ? 0.9 : 0.65), fixedClip(ph, box)));
    placed.push({ x1, x2: x1 + W, top: y, bottom: y + H });
    y += H + P.gap * u;
  }
  if (placed.length === 2) {
    // The notch: a small accent diamond bridging the two panels where they overlap.
    const [a, b] = placed as [(typeof placed)[0], (typeof placed)[0]];
    const x = Math.max(Math.max(a.x1, b.x1) + 40 * u, Math.min(a.x2, b.x2) - 48 * u);
    const centre = { x, y: (a.bottom + b.top) / 2 };
    const s = P.notch * u;
    const path: PathCmd[] = [["M", 0, -s], ["L", s, 0], ["L", 0, s], ["L", -s, 0], ["Z"]];
    const notch = shapePiece(ph, { id: "notch", z: SPLIT_Z.notch, path, fill: c.accent, stroke: { widthPx: 6 * u, colour: c.panel }, track: at(ph, centre.x, centre.y) });
    pieces.push(...popGroup([notch], centre, introSpan(ph, 0.8, 1), outroSpan(ph, 0, 0.3)));
  }
  const first = placed[0];
  pieces.push(...tagChip(c, { x: first ? first.x1 : -120 * u, y: -10 * u }, SPLIT_Z.tag, introSpan(ph, 0.3, 0.56), outroSpan(ph, 0.2, 0.5)));
  return finish(c, pieces);
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "setup-payoff-arrow-drop": arrowDrop,
  "setup-payoff-cover-wipe": coverWipe,
  "setup-payoff-strike-swap": strikeSwap,
  "setup-payoff-split-pair": splitPair,
};

export const setupPayoffProgram: GraphicProgram = {
  family: "setup-payoff",
  build: (input) => (VARIANTS[input.variant] ?? arrowDrop)(input),
};

