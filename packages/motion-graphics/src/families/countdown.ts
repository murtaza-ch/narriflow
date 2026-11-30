import { type Clip, ellipsePath, type Frames, type Measure, type PathCmd, type Piece, polylinePath, roundedRectPath, type ShapePiece, type TextPiece, type Track } from "@narriflow/caption-scene";
import type { ParsedGraphicNumber, ResolvedGraphicField } from "@narriflow/validators";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  type Beat,
  blockTextPiece,
  capsuleArcPath,
  combine,
  contrastRatio,
  contrastText,
  drawableText,
  fadeFrames,
  fadeScale,
  formatGraphicNumber,
  type GraphicFace,
  graphicFace,
  introSpan,
  mirrorPieces,
  mixColour,
  moveTrack,
  mutedText,
  numberText,
  originFor,
  outroSpan,
  panel,
  type Phases,
  phases,
  polar,
  popOpaque,
  restBox,
  rise,
  ringPath,
  sequentialFades,
  shrink,
  shrinkOpaque,
  sink,
  slide,
  softShadow,
  type Step,
  type TextBlock,
  textBlock,
  wholeWordBlock,
} from "../kit";

/**
 * countdown: a bounded countdown with a final action and an optional work/rest handoff (families.md §40).
 *
 * - `countdown-quiet-ring-timer`: a disc pops in with a thin track ring; the accent arc shows the
 *   share of the phase left and shortens with every count; the rest phase draws its arc in the text
 *   colour; the end label lands in the centre.
 * - `countdown-tick-mark-timer`: a square panel holds 24 ticks around the readout; the ticks go dark
 *   one by one, clockwise from the top, as the phase runs out, relight for the rest phase and are
 *   all dark when the end label appears.
 * - `countdown-minutes-and-seconds`: a rounded tab slides in with a large MM:SS readout that swaps
 *   once per beat over the still context line.
 * - `countdown-fill-down-countdown`: a large outlined numeral on a plate; its solid accent duplicate
 *   drains downward through a clip over each beat. At the end the hollow 0 stays and the end label
 *   pops on a strip under the plate.
 * - `countdown-work-and-reset`: the phase label over the count and a shrinking underline; the
 *   main-to-rest handoff (and the end) replaces label and count with a short upward slide inside
 *   their rows.
 *
 * Timing (`countdownPlan`): seconds and rest seconds are whole, nonnegative and together at most 20.
 * The count starts when the intro ends, one beat per second, then the end label (or a 0 when the
 * end label is blank) holds until the outro. When the graphic is too short for real seconds, the
 * beats shrink to fit before a short end hold; below a readable beat the sequence is sampled (first
 * and last kept). A longer graphic holds the end state. Every readout state of one graphic is set at
 * one common size that fits the widest. Every geometry reads the value its readout prints: the arc,
 * the ticks, the drain and the underline show the time left in the phase, which is the printed value
 * at each beat. Both phase labels stay visible in a small context line (the active one in the accent).
 *
 * Text fades only on an opaque container and in turn; readouts after the first pop at full opacity;
 * containers pop and shrink opaque or fade alone. Layouts are drawn left to right, centred on the
 * placement by their rest box and reflected for right-to-left text (`mirrorPieces`).
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1).
 */

export const COUNTDOWN_TIMING = { introMs: 520, outroMs: 300 } as const;
/** Most seconds both phases count together (families.md §40). */
export const COUNTDOWN_MAX_SECONDS = 20;
/** A beat at real time. */
const BEAT_MS = 1000;
/** Shortest beat before the sequence is sampled instead. */
export const COUNTDOWN_MIN_BEAT_MS = 140;
/** Longest the end state is guaranteed before the outro (a fifth of a short graphic). */
const END_HOLD_MS = 700;
/** Longest change after a beat starts (a pop, a row slide). */
export const COUNTDOWN_TRANSITION_MS = 240;
const POP_MS = 180;

type Pt = { readonly x: number; readonly y: number };
export type CountPhase = "main" | "rest";

export interface CountBeat {
  readonly phase: CountPhase;
  /** The whole seconds left, as printed. */
  readonly value: number;
  /** The phase's whole seconds. */
  readonly total: number;
  readonly startMs: number;
  readonly endMs: number;
}

export interface CountdownPlan {
  readonly main: number;
  readonly rest: number;
  /** The beats shown, in order (sampled when the graphic is short). */
  readonly beats: readonly CountBeat[];
  /** When the first rest beat starts (the end, without one). */
  readonly handoffMs: number;
  /** When the end state starts; the graphic's start when nothing counts. */
  readonly endMs: number;
}

const wholeSeconds = (field: ResolvedGraphicField | undefined): number => {
  const value = field?.number?.value;
  return value === undefined || !Number.isFinite(value) ? 0 : Math.max(0, Math.floor(value));
};

/** The count sequence of a graphic: clamped phases and the beats that fit its window. */
export function countdownPlan(fields: Readonly<Record<string, ResolvedGraphicField>>, ph: Phases): CountdownPlan {
  const main = Math.min(COUNTDOWN_MAX_SECONDS, wholeSeconds(fields.seconds));
  const rest = Math.min(COUNTDOWN_MAX_SECONDS - main, wholeSeconds(fields.restSeconds));
  const all: { phase: CountPhase; value: number; total: number }[] = [
    ...Array.from({ length: main }, (_, index) => ({ phase: "main" as const, value: main - index, total: main })),
    ...Array.from({ length: rest }, (_, index) => ({ phase: "rest" as const, value: rest - index, total: rest })),
  ];
  const start = ph.introEnd;
  const endHold = Math.min(END_HOLD_MS, (ph.toMs - ph.fromMs) * 0.2);
  const available = Math.max(0, ph.outroStart - start - endHold);
  if (all.length === 0 || available < 1) return { main, rest, beats: [], handoffMs: ph.fromMs, endMs: ph.fromMs };
  let kept = all;
  let pace = Math.min(BEAT_MS, available / all.length);
  if (pace < COUNTDOWN_MIN_BEAT_MS) {
    const count = Math.max(1, Math.min(all.length, Math.floor(available / COUNTDOWN_MIN_BEAT_MS)));
    kept = count === 1 ? [all[0]!] : Array.from({ length: count }, (_, index) => all[Math.round((index * (all.length - 1)) / (count - 1))]!);
    pace = available / count;
  }
  const beats = kept.map((beat, index): CountBeat => ({ ...beat, startMs: start + pace * index, endMs: start + pace * (index + 1) }));
  const endMs = start + pace * kept.length;
  return { main, rest, beats, handoffMs: beats.find((beat) => beat.phase === "rest")?.startMs ?? endMs, endMs };
}

interface Ctx {
  readonly input: GraphicBuildInput;
  readonly u: number;
  readonly measure: Measure;
  readonly ph: Phases;
  readonly centre: Pt;
  readonly panel: string;
  readonly ink: string;
  readonly accent: string;
  /** The accent where it reads on the panel, else the accent pulled to the text colour. */
  readonly accentInk: string;
  readonly muted: string;
  /** A quiet track on the panel. */
  readonly idle: string;
  readonly title: GraphicFace;
  readonly body: GraphicFace;
  readonly bodyBold: GraphicFace;
  readonly label: string;
  readonly restLabel: string;
  readonly completed: string;
  readonly plan: CountdownPlan;
  readonly rtl: boolean;
}

const has = (text: string): boolean => drawableText(text).trim() !== "";

function context(input: GraphicBuildInput): Ctx {
  const { colours, fields } = input;
  const ph = phases(input.fromMs, input.toMs, COUNTDOWN_TIMING);
  const label = fields.label?.text ?? "";
  const restLabel = fields.restLabel?.text ?? "";
  const completed = fields.completed?.text ?? "";
  const first = [label, restLabel, completed].find(has) ?? "";
  const probe = textBlock({ text: first, font: graphicFace("Inter"), sizePx: 10, maxWidth: 1e9 }, input.measure);
  const panelColour = colours.panel!;
  const ink = colours.text!;
  const accent = colours.accent!;
  return {
    input,
    u: input.u,
    measure: input.measure,
    ph,
    centre: input.centerPx,
    panel: panelColour,
    ink,
    accent,
    accentInk: contrastRatio(accent, panelColour) >= 2.2 ? accent : mixColour(accent, ink, 0.6),
    muted: mutedText(ink, panelColour, 0.45),
    idle: mixColour(panelColour, ink, 0.12),
    title: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    body: graphicFace(input.fonts.body ?? "Space Mono"),
    bodyBold: graphicFace(input.fonts.body ?? "Space Mono", "bold"),
    label,
    restLabel,
    completed,
    plan: countdownPlan(fields, ph),
    rtl: probe.direction === "rtl",
  };
}

// ─── Shared parts ──────────────────────────────────────────────────────────

const end = (beat: Beat): number => beat.startMs + beat.durMs;
const at = (c: Ctx, x: number, y: number): Pt => ({ x: c.centre.x + x * c.u, y: c.centre.y + y * c.u });
const capOf = (font: GraphicFace, size: number): number => font.capHeight * size;
const still = (t: number, value: number): Frames => [[t, value]];

/** The parsed number of a phase's field, printed whole with its own prefix and suffix. */
function phaseNumber(c: Ctx, phase: CountPhase): ParsedGraphicNumber | null {
  const parsed = c.input.fields[phase === "main" ? "seconds" : "restSeconds"]?.number ?? null;
  return parsed ? { ...parsed, decimals: 0, grouping: false } : null;
}

const plainCount = (c: Ctx, phase: CountPhase, value: number): string => {
  const parsed = phaseNumber(c, phase);
  return parsed ? numberText(parsed, value) : formatGraphicNumber(value, 0, false);
};

const twoDigits = (value: number): string => formatGraphicNumber(value, 0, false).padStart(2, "0");
const clockCount = (value: number): string => `${twoDigits(Math.floor(value / 60))}:${twoDigits(value % 60)}`;

/** One readout state: a beat's count, or the end state (`beat` null). */
interface ReadState {
  readonly text: string;
  readonly beat: CountBeat | null;
  readonly fromMs: number;
  readonly toMs: number;
  /** Shown from the graphic's start: enters with the intro. */
  readonly first: boolean;
  /** Shown until the graphic's end: leaves with the outro. */
  readonly last: boolean;
}

/**
 * The readout states of the plan, `format` printing each beat: every beat until the next starts
 * (the first from the graphic's start), and the end state (its text from `endText`) until the end.
 * `overlapMs` keeps an outgoing state on for a slide.
 */
function readStates(c: Ctx, format: (beat: CountBeat) => string, endText: string, overlapMs = 0): ReadState[] {
  const { beats, endMs } = c.plan;
  const states: ReadState[] = beats.map((beat, index) => ({
    text: format(beat),
    beat,
    fromMs: index === 0 ? c.ph.fromMs : beat.startMs,
    toMs: Math.min(c.ph.toMs, beat.endMs + overlapMs),
    first: index === 0,
    last: false,
  }));
  states.push({ text: endText, beat: null, fromMs: beats.length === 0 ? c.ph.fromMs : endMs, toMs: c.ph.toMs, first: beats.length === 0, last: true });
  return states;
}

/** The end state's text when the end label is blank: the count at zero. */
const zeroText = (c: Ctx, format: (value: number, phase: CountPhase) => string): string => {
  const lastPhase: CountPhase = c.plan.rest > 0 ? "rest" : "main";
  return format(0, lastPhase);
};

/** The largest size, at most `sizePx`, at which every text fits `maxWidth` on one line. */
function commonSize(c: Ctx, texts: readonly string[], font: GraphicFace, sizePx: number, maxWidth: number): number {
  const widest = Math.max(1e-6, ...texts.map((text) => c.measure(text, font.face, sizePx, 0).advance));
  return widest <= maxWidth ? sizePx : ((sizePx * maxWidth) / widest) * (1 - 1e-6);
}

/** The end label laid out for the readout spot, or null when it is blank. */
function endBlock(c: Ctx, o: { size: number; min: number; maxWidth: number; maxLines: number }): TextBlock | null {
  if (!has(c.completed)) return null;
  // Shrinks before it would break a word mid-word across its lines.
  return wholeWordBlock({ text: c.completed, font: c.title, sizePx: o.size * c.u, minSizePx: o.min * c.u, maxWidth: o.maxWidth, maxLines: o.maxLines, lineHeight: 1.04 }, c.measure);
}

interface ReadoutOptions {
  readonly id: string;
  readonly z: number;
  /** Centre of the readout's cap band. */
  readonly centre: Pt;
  readonly states: readonly ReadState[];
  /** The count states' common size, px. */
  readonly sizePx: number;
  readonly fill: (state: ReadState) => string;
  /** The end label's block (null: the end state is a count, drawn like the others). */
  readonly end: TextBlock | null;
  readonly endFill: string;
  /** Fade-in of the first state and fade-out of the last. */
  readonly enter: Beat;
  readonly exit: Beat;
  /** How a later state arrives: a pop at full opacity (default) or a hard swap. */
  readonly arrive?: "pop" | "swap";
  /** Extra per-piece fields (a hollow outline, a clip). */
  readonly decorate?: (piece: TextPiece, state: ReadState) => TextPiece;
}

/**
 * The text pieces of a readout: each state one piece (the end label one piece per line), centred on
 * `centre`. The first fades and rises in with the intro, later states pop opaque about their centre
 * (or swap), and the last fades out with the outro.
 */
function readout(c: Ctx, o: ReadoutOptions): TextPiece[] {
  const pieces: TextPiece[] = [];
  const countFont = { font: c.title, sizePx: o.sizePx, letterSpacingEm: 0 };
  o.states.forEach((state, index) => {
    const lines = state.beat === null && o.end ? o.end.lines.map((line) => ({ text: line.text, baseline: line.baseline })) : [{ text: state.text, baseline: capOf(c.title, o.sizePx) }];
    const block = state.beat === null && o.end ? o.end : countFont;
    const span = lines[lines.length - 1]!.baseline;
    const top = o.centre.y - span / 2;
    const enterIn = state.first ? sequentialFades(o.enter, o.exit, lines.length) : null;
    const exitTurns = sequentialFades(o.enter, o.exit, lines.length);
    lines.forEach((line, lineIndex) => {
      const anchor = { x: o.centre.x, y: top + line.baseline };
      const enter: Step | null = state.first
        ? { move: rise(12 * c.u), beat: o.enter }
        : (o.arrive ?? "pop") === "pop"
          ? { move: popOpaque(0.84), beat: { startMs: state.fromMs, durMs: Math.min(POP_MS, (state.toMs - state.fromMs) * 0.5) } }
          : null;
      const track: Track = { ...moveTrack(o.centre, enter, null) };
      const fadeIn = enterIn?.[lineIndex]?.fadeIn ?? null;
      const fadeOut = state.last ? exitTurns[lineIndex]!.fadeOut : null;
      if (fadeIn || fadeOut) {
        const frames: [number, number][] = [];
        if (fadeIn) frames.push([fadeIn.startMs, 0], [end(fadeIn), 1]);
        if (fadeOut) frames.push([fadeOut.startMs, 1], [end(fadeOut), 0]);
        track.o = frames;
      }
      const piece = blockTextPiece(block, {
        id: lines.length === 1 ? `${o.id}:${index}` : `${o.id}:${index}:${lineIndex}`,
        z: o.z,
        fromMs: state.fromMs,
        toMs: state.toMs,
        text: line.text,
        fill: state.beat === null && o.end ? o.endFill : o.fill(state),
        anchor: "baseline-center",
        track,
        origin: originFor(o.centre, anchor),
        language: c.input.language,
      });
      pieces.push(o.decorate ? o.decorate(piece, state) : piece);
    });
  });
  return pieces;
}

/** The active label's windows: the main label until the handoff, the rest label until the end. */
function activeWindows(c: Ctx, phase: CountPhase): { fromMs: number; toMs: number } | null {
  const { beats, handoffMs, endMs } = c.plan;
  const mains = beats.some((beat) => beat.phase === "main");
  if (phase === "main") return mains ? { fromMs: c.ph.fromMs, toMs: handoffMs } : null;
  return beats.some((beat) => beat.phase === "rest") ? { fromMs: mains ? handoffMs : c.ph.fromMs, toMs: endMs } : null;
}

interface ContextLine {
  readonly pieces: Piece[];
  readonly width: number;
  readonly cap: number;
}

/**
 * The context line: the main and rest labels side by side with a small dot between them, the
 * active phase's label in the accent and the other muted (both muted once the end state holds).
 * Labels share one size (down to 80%) and are cut with an ellipsis to their share of `maxWidth`.
 * The items fade in and out in turn.
 */
function contextLine(c: Ctx, o: { z: number; cx: number; baseline: number; size: number; maxWidth: number; enter: Beat; exit: Beat; onDark?: boolean }): ContextLine {
  const { u } = c;
  const items = ([["label", c.label, "main"], ["restLabel", c.restLabel, "rest"]] as const).filter(([, text]) => has(text));
  if (items.length === 0) return { pieces: [], width: 0, cap: 0 };
  const natural = items.map(([, text]) => textBlock({ text, font: c.body, sizePx: o.size * u, maxWidth: 1e9 }, c.measure).width);
  const gapAt = (size: number) => (items.length > 1 ? size * 1.1 : 0);
  const sum = natural.reduce((a, b) => a + b, 0);
  const scale = Math.max(0.8, Math.min(1, o.maxWidth / Math.max(1e-6, sum + gapAt(o.size * u))));
  const size = o.size * u * scale;
  const room = o.maxWidth - gapAt(size);
  const over = sum * scale > room;
  const blocks = items.map(([, text], index) => textBlock({ text, font: c.body, sizePx: size, maxWidth: over ? (room * natural[index]!) / sum : 1e9, maxLines: 1 }, c.measure));
  const width = blocks.reduce((total, block) => total + block.width, 0) + gapAt(size);
  const turns = sequentialFades(o.enter, o.exit, items.length * 2 - 1);
  const pieces: Piece[] = [];
  let x = o.cx - width / 2;
  blocks.forEach((block, index) => {
    const [key, , phase] = items[index]!;
    const line = block.lines[0];
    const turn = turns[index * 2]!;
    if (line) {
      const window = activeWindows(c, phase);
      // Colour runs over the graphic's window: muted, then the accent while the phase runs, then muted.
      const cuts = window ? [c.ph.fromMs, window.fromMs, window.toMs, c.ph.toMs] : [c.ph.fromMs, c.ph.toMs];
      const runs = cuts.slice(1).map((toMs, run) => ({ fromMs: cuts[run]!, toMs, active: window !== null && run === 1 })).filter((run) => run.toMs > run.fromMs);
      runs.forEach((run, runIndex) => {
        const frames: [number, number][] = [];
        if (runIndex === 0) frames.push([turn.fadeIn.startMs, 0], [end(turn.fadeIn), 1]);
        if (runIndex === runs.length - 1) frames.push([turn.fadeOut.startMs, 1], [end(turn.fadeOut), 0]);
        pieces.push(blockTextPiece(block, {
          id: `ctx:${key}:${runIndex}`,
          z: o.z,
          fromMs: run.fromMs,
          toMs: run.toMs,
          text: line.text,
          fill: run.active ? c.accentInk : c.muted,
          anchor: "baseline-left",
          track: { x: still(run.fromMs, x), y: still(run.fromMs, o.baseline), ...(frames.length > 0 ? { o: frames } : {}) },
          language: c.input.language,
        }));
      });
    }
    x += block.width;
    if (index === 0 && items.length > 1) {
      const dot = turns[1]!;
      pieces.push({
        id: "ctx:dot",
        kind: "shape",
        z: o.z,
        fromMs: c.ph.fromMs,
        toMs: c.ph.toMs,
        track: { x: still(c.ph.fromMs, x + gapAt(size) / 2), y: still(c.ph.fromMs, o.baseline - capOf(c.body, size) / 2), o: fadeFrames(dot.fadeIn, dot.fadeOut) },
        path: ellipsePath(0, 0, 0.11 * size),
        fill: { colour: c.muted },
      });
      x += gapAt(size);
    }
  });
  return { pieces, width, cap: capOf(c.body, size) };
}

/** A shape piece. */
const shape = (c: Ctx, id: string, z: number, track: Track, path: PathCmd[], colour: string, extra: Partial<ShapePiece> = {}, fromMs = c.ph.fromMs, toMs = c.ph.toMs): ShapePiece => ({
  id,
  kind: "shape",
  z,
  fromMs,
  toMs,
  track,
  path,
  fill: { colour },
  ...extra,
});

const shiftFrames = (frames: Frames | undefined, offset: number): Frames | undefined => frames?.map(([t, value, e]) => (e ? [t, value + offset, e] : [t, value + offset]));

/** Every piece moved by (dx, dy): positions and canvas-px clips (a rounded clip is relative to the pivot). */
function shifted(pieces: readonly Piece[], dx: number, dy: number): Piece[] {
  return pieces.map((piece) => {
    const track: Track = { ...piece.track, ...(piece.track.x ? { x: shiftFrames(piece.track.x, dx)! } : {}), ...(piece.track.y ? { y: shiftFrames(piece.track.y, dy)! } : {}) };
    const clip: Clip | undefined = piece.clip && piece.clip.radius === undefined ? { ...piece.clip, x1: shiftFrames(piece.clip.x1, dx)!, x2: shiftFrames(piece.clip.x2, dx)!, y1: shiftFrames(piece.clip.y1, dy)!, y2: shiftFrames(piece.clip.y2, dy)! } : piece.clip;
    return { ...piece, track, ...(clip ? { clip } : {}) } as Piece;
  });
}

/** The pieces centred on the placement by their rest box, reflected for right-to-left text, and that box. */
function finish(c: Ctx, pieces: Piece[]): GraphicBuildResult {
  const box = restBox(pieces, c.measure, c.ph, c.centre);
  const moved = shifted(pieces, c.centre.x - (box.x1 + box.x2) / 2, c.centre.y - (box.y1 + box.y2) / 2);
  const out = c.rtl ? mirrorPieces(moved, c.centre.x, c.measure) : moved;
  return { pieces: out, box: restBox(out, c.measure, c.ph, c.centre) };
}

/** A group pivoting on `pivot` that pops in opaque over `enter` and collapses opaque over the outro's end. */
const groupTrack = (c: Ctx, pivot: Pt, enter: Beat): Track => moveTrack(pivot, { move: popOpaque(0), beat: enter }, { move: shrinkOpaque(), beat: outroSpan(c.ph, 0.4, 0.92) });

const phaseColour = (c: Ctx, phase: CountPhase): string => (phase === "main" ? c.accent : c.ink);

// ─── countdown-quiet-ring-timer ─────────────────────────────────────────────

const RING = { radius: 270, inset: 26, band: 18, count: 220, countMaxW: 330, countY: -24, end: 116, endMin: 40, endMaxW: 350, ctx: 26, ctxBaseline: 140, ctxMaxW: 320 } as const;
const RING_Z = { disc: 0, track: 1, arc: 2, text: 3 } as const;

function quietRingTimer(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph, plan } = c;
  const P = RING;
  const pieces: Piece[] = [];
  const pivot = at(c, 0, 0);
  const track = groupTrack(c, pivot, introSpan(ph, 0, 0.5));
  const outer = (P.radius - P.inset) * u;
  const inner = outer - P.band * u;
  pieces.push(panel({ id: "disc", z: RING_Z.disc, fromMs: ph.fromMs, toMs: ph.toMs, width: 2 * P.radius * u, height: 2 * P.radius * u, radius: P.radius * u, fill: c.panel, shadow: softShadow(u, 0.22), track }));
  pieces.push(shape(c, "track", RING_Z.track, track, ringPath(0, 0, outer, inner), c.idle));
  // The arc of each beat: the share of its phase left, from the top, clockwise.
  plan.beats.forEach((beat, index) => {
    const share = beat.value / Math.max(1, beat.total);
    pieces.push(shape(c, `arc:${index}`, RING_Z.arc, track, capsuleArcPath(0, 0, outer, inner, 270, 270 + 360 * share), phaseColour(c, beat.phase), {}, index === 0 ? ph.fromMs : beat.startMs, beat.endMs));
  });

  const format = (beat: CountBeat) => plainCount(c, beat.phase, beat.value);
  const endB = endBlock(c, { size: P.end, min: P.endMin, maxWidth: P.endMaxW * u, maxLines: 2 });
  const states = readStates(c, format, endB ? "" : zeroText(c, (value, phase) => plainCount(c, phase, value)));
  const size = commonSize(c, states.filter((state) => state.beat !== null || !endB).map((state) => state.text), c.title, P.count * u, P.countMaxW * u);
  pieces.push(...readout(c, { id: "count", z: RING_Z.text, centre: at(c, 0, P.countY), states, sizePx: size, fill: () => c.ink, end: endB, endFill: c.accentInk, enter: introSpan(ph, 0.4, 0.72), exit: outroSpan(ph, 0.2, 0.4) }));
  pieces.push(...contextLine(c, { z: RING_Z.text, cx: pivot.x, baseline: pivot.y + P.ctxBaseline * u, size: P.ctx, maxWidth: P.ctxMaxW * u, enter: introSpan(ph, 0.72, 1), exit: outroSpan(ph, 0, 0.2) }).pieces);
  return finish(c, pieces);
}

// ─── countdown-tick-mark-timer ──────────────────────────────────────────────

const TICK = { width: 580, height: 640, radius: 60, cy: -36, r1: 184, r2: 222, stroke: 12, ticks: 24, count: 200, countMaxW: 280, end: 104, endMin: 38, endMaxW: 290, ctx: 26, ctxBaseline: 264, ctxMaxW: 480 } as const;
const TICK_Z = { panel: 0, dim: 1, lit: 2, text: 3 } as const;

/**
 * When each of 24 ticks goes dark in one phase: the time left runs down linearly through every
 * beat (from its value to one less); tick `p` (0 at the top, clockwise) is lit while more than
 * (23 − p)/24 of the phase is left. A tick whose threshold falls in a sampled-out stretch goes dark
 * when the next shown beat starts; the rest at the phase's last beat end.
 */
export function tickDarkTimes(beats: readonly CountBeat[], ticks: number): number[] {
  if (beats.length === 0) return [];
  const total = beats[0]!.total;
  const last = beats[beats.length - 1]!;
  return Array.from({ length: ticks }, (_, position) => {
    const threshold = ((ticks - 1 - position) / ticks) * total;
    for (const beat of beats) {
      if (threshold >= beat.value) return beat.startMs;
      if (threshold >= beat.value - 1) return beat.startMs + (beat.value - threshold) * (beat.endMs - beat.startMs);
    }
    return last.endMs;
  });
}

function tickMarkTimer(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph, plan } = c;
  const P = TICK;
  const pieces: Piece[] = [];
  const pivot = at(c, 0, 0);
  const track = groupTrack(c, pivot, introSpan(ph, 0, 0.5));
  pieces.push(panel({ id: "panel", z: TICK_Z.panel, fromMs: ph.fromMs, toMs: ph.toMs, width: P.width * u, height: P.height * u, radius: P.radius * u, fill: c.panel, shadow: softShadow(u, 0.22), track }));
  const tickPath = (position: number): PathCmd[] => {
    const deg = 270 + (360 * position) / P.ticks;
    const a = polar(0, P.cy * u, P.r1 * u, deg);
    const b = polar(0, P.cy * u, P.r2 * u, deg);
    return polylinePath([[a.x, a.y], [b.x, b.y]]);
  };
  const tick = (id: string, z: number, position: number, colour: string, fromMs = ph.fromMs, toMs = ph.toMs): ShapePiece => ({ id, kind: "shape", z, fromMs, toMs, track, path: tickPath(position), stroke: { widthPx: P.stroke * u, colour } });
  for (let position = 0; position < P.ticks; position++) pieces.push(tick(`dim:${position}`, TICK_Z.dim, position, mixColour(c.panel, c.ink, 0.16)));
  // Lit ticks of each phase, on from the phase's start (the graphic's start for the first) until they go dark.
  for (const phase of ["main", "rest"] as const) {
    const beats = plan.beats.filter((beat) => beat.phase === phase);
    if (beats.length === 0) continue;
    const from = plan.beats[0]!.phase === phase ? ph.fromMs : beats[0]!.startMs;
    tickDarkTimes(beats, P.ticks).forEach((dark, position) => {
      if (dark > from) pieces.push(tick(`${phase}:${position}`, TICK_Z.lit, position, phaseColour(c, phase), from, dark));
    });
  }

  const format = (beat: CountBeat) => plainCount(c, beat.phase, beat.value);
  const endB = endBlock(c, { size: P.end, min: P.endMin, maxWidth: P.endMaxW * u, maxLines: 2 });
  const states = readStates(c, format, endB ? "" : zeroText(c, (value, phase) => plainCount(c, phase, value)));
  const size = commonSize(c, states.filter((state) => state.beat !== null || !endB).map((state) => state.text), c.title, P.count * u, P.countMaxW * u);
  pieces.push(...readout(c, { id: "count", z: TICK_Z.text, centre: at(c, 0, P.cy), states, sizePx: size, fill: () => c.ink, end: endB, endFill: c.accentInk, enter: introSpan(ph, 0.4, 0.72), exit: outroSpan(ph, 0.2, 0.4) }));
  pieces.push(...contextLine(c, { z: TICK_Z.text, cx: pivot.x, baseline: pivot.y + P.ctxBaseline * u, size: P.ctx, maxWidth: P.ctxMaxW * u, enter: introSpan(ph, 0.72, 1), exit: outroSpan(ph, 0, 0.2) }).pieces);
  return finish(c, pieces);
}

// ─── countdown-minutes-and-seconds ──────────────────────────────────────────

const TAB = { padX: 56, padTop: 66, padBottom: 52, radius: 40, read: 156, readMaxW: 560, gap: 40, ctx: 30, ctxMaxW: 520, minW: 440, end: 132, endMin: 52 } as const;
const TAB_Z = { tab: 0, text: 1 } as const;

function minutesAndSeconds(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = TAB;
  const pieces: Piece[] = [];
  const format = (beat: CountBeat) => clockCount(beat.value);
  const probeStates = readStates(c, format, clockCount(0));
  const size = commonSize(c, probeStates.map((state) => state.text), c.title, P.read * u, P.readMaxW * u);
  const readW = Math.max(...probeStates.map((state) => c.measure(state.text, c.title.face, size, 0).advance));
  // The context line's natural width decides the tab with the readout; it is laid out again inside it.
  const ctxProbe = contextLine(c, { z: TAB_Z.text, cx: 0, baseline: 0, size: P.ctx, maxWidth: P.ctxMaxW * u, enter: introSpan(ph, 0, 1), exit: outroSpan(ph, 0, 1) });
  // The readout's glyph box reaches 0.35 em past its advance: the tab clears it inside its rounded corners.
  const width = Math.max(P.minW * u, readW + 2 * P.padX * u + 0.5 * size, ctxProbe.width + 2 * P.padX * u);
  const inner = width - 2 * P.padX * u;
  const endB = endBlock(c, { size: P.end, min: P.endMin, maxWidth: inner, maxLines: 1 });
  const states = readStates(c, format, endB ? "" : clockCount(0));
  const readCap = capOf(c.title, size);
  const ctxCap = ctxProbe.cap;
  // Without a context line the readout's glyph box (0.3 em below its baseline) still clears the tab's bottom.
  const height = P.padTop * u + readCap + (ctxCap > 0 ? P.gap * u + ctxCap + P.padBottom * u : Math.max(P.padBottom * u, 0.42 * size));
  const top = -height / 2;
  const tabCentre = at(c, 0, 0);
  pieces.push(panel({
    id: "tab",
    z: TAB_Z.tab,
    fromMs: ph.fromMs,
    toMs: ph.toMs,
    width,
    height,
    radius: P.radius * u,
    fill: c.panel,
    shadow: softShadow(u, 0.22),
    track: moveTrack(tabCentre, { move: { ...combine(slide(-80 * u, 0), fadeScale(0.96)), fadeShare: 0.4 }, beat: introSpan(ph, 0, 0.5) }, { move: combine(sink(10 * u), shrink(0.96)), beat: outroSpan(ph, 0.4, 0.92) }),
  }));
  const readCentre = { x: tabCentre.x, y: tabCentre.y + top + P.padTop * u + readCap / 2 };
  pieces.push(...readout(c, { id: "count", z: TAB_Z.text, centre: readCentre, states, sizePx: size, fill: () => c.ink, end: endB, endFill: c.accentInk, enter: introSpan(ph, 0.45, 0.75), exit: outroSpan(ph, 0.2, 0.4), arrive: "swap" }));
  pieces.push(...contextLine(c, { z: TAB_Z.text, cx: tabCentre.x, baseline: readCentre.y + readCap / 2 + P.gap * u + ctxCap, size: P.ctx, maxWidth: inner, enter: introSpan(ph, 0.75, 1), exit: outroSpan(ph, 0, 0.2) }).pieces);
  return finish(c, pieces);
}

// ─── countdown-fill-down-countdown ──────────────────────────────────────────

const FILL = { width: 440, height: 510, radius: 52, numY: -34, num: 360, numMaxW: 330, outline: 7, ctx: 28, ctxBaseline: 200, ctxMaxW: 370, pillSize: 52, pillMin: 32, pillPadX: 36, pillPadY: 24, pillGap: 26, pillMax: 560 } as const;
const FILL_Z = { plate: 0, outline: 1, solid: 2, text: 3, pill: 4, pillText: 5 } as const;

function fillDownCountdown(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph, plan } = c;
  const P = FILL;
  const pieces: Piece[] = [];
  const pivot = at(c, 0, 0);
  const plateTrack = groupTrack(c, pivot, introSpan(ph, 0, 0.5));
  pieces.push(panel({ id: "plate", z: FILL_Z.plate, fromMs: ph.fromMs, toMs: ph.toMs, width: P.width * u, height: P.height * u, radius: P.radius * u, fill: c.panel, shadow: softShadow(u, 0.22), track: plateTrack }));

  const format = (beat: CountBeat) => plainCount(c, beat.phase, beat.value);
  // The end state is always the drained zero; the end label sits on its strip below the plate.
  const states = readStates(c, format, zeroText(c, (value, phase) => plainCount(c, phase, value)));
  const size = commonSize(c, states.map((state) => state.text), c.title, P.num * u, P.numMaxW * u);
  const numCentre = at(c, 0, P.numY);
  const cap = capOf(c.title, size);
  const drainTop = numCentre.y - cap / 2 - 0.12 * size;
  const drainBottom = numCentre.y + cap / 2 + 0.06 * size;
  const plateBox = { x1: pivot.x - (P.width / 2) * u, y1: pivot.y - (P.height / 2) * u, x2: pivot.x + (P.width / 2) * u, y2: pivot.y + (P.height / 2) * u };
  const outlineColour = c.ink;
  // Hollow outlines: every state; they pop opaque (the solid copy sits on top, so they never fade together).
  const enter = introSpan(ph, 0.36, 0.66);
  const outlines = readout(c, {
    id: "outline",
    z: FILL_Z.outline,
    centre: numCentre,
    states,
    sizePx: size,
    fill: () => outlineColour,
    end: null,
    endFill: outlineColour,
    enter,
    exit: outroSpan(ph, 0.2, 0.4),
    decorate: (piece) => ({ ...piece, fillAlpha: 0, stroke: { widthPx: P.outline * u, colour: outlineColour } }),
  });
  // Numerals never fade (the solid copy lies on the outline, and the large glyph box reaches past the
  // plate): the first pops in from nothing, the end state collapses opaque before the plate does.
  const numeralExit: Step = { move: shrinkOpaque(), beat: outroSpan(ph, 0.1, 0.45) };
  pieces.push(...outlines.map((piece, index) => {
    const state = states[index]!;
    if (!state.first && !state.last) return piece;
    const arrive: Step = state.first ? { move: popOpaque(0), beat: enter } : { move: popOpaque(0.84), beat: { startMs: state.fromMs, durMs: Math.min(POP_MS, (state.toMs - state.fromMs) * 0.5) } };
    return { ...piece, track: moveTrack(numCentre, arrive, state.last ? numeralExit : null) };
  }));
  // Solid copies of the beats, draining from the top over each beat.
  plan.beats.forEach((beat, index) => {
    const state = states[index]!;
    const anchor = { x: numCentre.x, y: numCentre.y + cap / 2 };
    const clip: Clip = {
      x1: still(state.fromMs, plateBox.x1),
      x2: still(state.fromMs, plateBox.x2),
      y1: [[state.fromMs, drainTop], [beat.startMs, drainTop], [beat.endMs, drainBottom, "linear"]],
      y2: still(state.fromMs, plateBox.y2),
    };
    const arrive: Step = index === 0 ? { move: popOpaque(0), beat: enter } : { move: popOpaque(0.84), beat: { startMs: beat.startMs, durMs: Math.min(POP_MS, (beat.endMs - beat.startMs) * 0.5) } };
    pieces.push({
      ...blockTextPiece({ font: c.title, sizePx: size, letterSpacingEm: 0 }, {
        id: `solid:${index}`,
        z: FILL_Z.solid,
        fromMs: state.fromMs,
        toMs: state.toMs,
        text: state.text,
        fill: phaseColour(c, beat.phase),
        anchor: "baseline-center",
        track: moveTrack(numCentre, arrive, null),
        origin: originFor(numCentre, anchor),
        language: c.input.language,
      }),
      clip,
    });
  });

  pieces.push(...contextLine(c, { z: FILL_Z.text, cx: pivot.x, baseline: pivot.y + P.ctxBaseline * u, size: P.ctx, maxWidth: P.ctxMaxW * u, enter: introSpan(ph, 0.7, 1), exit: outroSpan(ph, 0, 0.2) }).pieces);

  // The end label pops on an accent strip below the plate once the count is done.
  if (has(c.completed)) {
    const block = textBlock({ text: c.completed, font: c.title, sizePx: P.pillSize * u, minSizePx: P.pillMin * u, maxWidth: (P.pillMax - 2 * P.pillPadX) * u, maxLines: 1 }, c.measure);
    const line = block.lines[0];
    if (line) {
      const capH = capOf(c.title, block.sizePx);
      const width = block.width + 2 * P.pillPadX * u;
      const height = capH + 2 * P.pillPadY * u;
      const centre = { x: pivot.x, y: plateBox.y2 + P.pillGap * u + height / 2 };
      const startMs = plan.beats.length === 0 ? null : plan.endMs;
      const popIn: Beat = startMs === null ? introSpan(ph, 0.5, 0.9) : { startMs, durMs: Math.min(COUNTDOWN_TRANSITION_MS, ph.outroStart - startMs) };
      const pillTrack = moveTrack(centre, { move: popOpaque(0), beat: popIn }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.2, 0.6) });
      const fromMs = startMs ?? ph.fromMs;
      pieces.push(panel({ id: "pill", z: FILL_Z.pill, fromMs, toMs: ph.toMs, width, height, radius: height / 2, fill: c.accent, track: pillTrack }));
      pieces.push(blockTextPiece(block, { id: "pill:text", z: FILL_Z.pillText, fromMs, toMs: ph.toMs, text: line.text, fill: contrastText(c.accent), anchor: "baseline-center", track: pillTrack, origin: originFor(centre, { x: centre.x, y: centre.y + capH / 2 }), language: c.input.language }));
    }
  }
  return finish(c, pieces);
}

// ─── countdown-work-and-reset ───────────────────────────────────────────────

const WORK = { width: 560, padX: 52, padTop: 52, padBottom: 46, radius: 40, label: 34, labelMin: 24, gapLabel: 50, count: 210, countMaxW: 440, end: 120, endMin: 48, gapBar: 48, bar: 14, barW: 320, gapCtx: 44, ctx: 24, slideMs: 240 } as const;
const WORK_Z = { card: 0, bar: 1, fill: 2, text: 3 } as const;

/** A row's vertical track about `y`: optionally rising in from `distance` below at `fromMs`, rising out by `distance` before `toMs`. */
function rowFrames(y: number, distance: number, fromMs: number, toMs: number, slideIn: boolean, slideOut: boolean): Frames {
  const dur = Math.min(WORK.slideMs, (toMs - fromMs) * 0.5);
  const frames: [number, number, "inOut"?][] = [];
  if (slideIn) frames.push([fromMs, y + distance], [fromMs + dur, y, "inOut"]);
  if (slideOut) frames.push([toMs - dur, y], [toMs, y - distance, "inOut"]);
  return frames.length > 0 ? frames : still(fromMs, y);
}

function workAndReset(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph, plan } = c;
  const P = WORK;
  const pieces: Piece[] = [];
  const inner = (P.width - 2 * P.padX) * u;
  const labelBlock = (text: string) => textBlock({ text, font: c.bodyBold, sizePx: P.label * u, minSizePx: P.labelMin * u, maxWidth: inner, maxLines: 1 }, c.measure);
  const labels = { main: labelBlock(c.label), rest: labelBlock(c.restLabel) };
  const labelSize = Math.min(labels.main.sizePx, labels.rest.sizePx);
  const labelCap = capOf(c.bodyBold, labelSize);
  const format = (beat: CountBeat) => plainCount(c, beat.phase, beat.value);
  const endB = endBlock(c, { size: P.end, min: P.endMin, maxWidth: inner, maxLines: 1 });
  const zero = zeroText(c, (value, phase) => plainCount(c, phase, value));
  // Outgoing states stay on through their slide; the row clip hides what has left.
  const states = readStates(c, format, endB ? "" : zero, P.slideMs);
  const size = commonSize(c, states.filter((state) => state.beat !== null || !endB).map((state) => state.text), c.title, P.count * u, P.countMaxW * u);
  const countCap = capOf(c.title, size);
  const ctxProbe = contextLine(c, { z: WORK_Z.text, cx: 0, baseline: 0, size: P.ctx, maxWidth: inner, enter: introSpan(ph, 0, 1), exit: outroSpan(ph, 0, 1) });

  // Rows, from the card's top.
  const labelBaseline = P.padTop * u + labelCap;
  const countTop = labelBaseline + P.gapLabel * u;
  const countBaseline = countTop + countCap;
  const barY = countBaseline + P.gapBar * u + (P.bar / 2) * u;
  const ctxBaseline = barY + (P.bar / 2) * u + (ctxProbe.cap > 0 ? P.gapCtx * u + ctxProbe.cap : 0);
  const height = ctxBaseline + (ctxProbe.cap > 0 ? 0.24 * P.ctx * u : 0) + P.padBottom * u;
  const cardCentre = at(c, 0, 0);
  const top = cardCentre.y - height / 2;
  const x1 = cardCentre.x - (P.width / 2) * u;
  const x2 = cardCentre.x + (P.width / 2) * u;
  pieces.push(panel({
    id: "card",
    z: WORK_Z.card,
    fromMs: ph.fromMs,
    toMs: ph.toMs,
    width: P.width * u,
    height,
    radius: P.radius * u,
    fill: c.panel,
    shadow: softShadow(u, 0.22),
    track: moveTrack(cardCentre, { move: { ...combine(rise(30 * u), fadeScale(0.94)), fadeShare: 0.35 }, beat: introSpan(ph, 0, 0.45) }, { move: shrink(0.94), beat: outroSpan(ph, 0.4, 0.85) }),
  }));
  const rowClip = (fromMs: number, y1: number, y2: number): Clip => ({ x1: still(fromMs, x1), y1: still(fromMs, y1), x2: still(fromMs, x2), y2: still(fromMs, y2) });

  // The label row: the main label until the handoff, the rest label until the end state; each rises out, the next rises in.
  const labelRow = { y1: top + labelBaseline - labelCap - 0.32 * labelSize, y2: top + labelBaseline + 0.3 * labelSize };
  const labelEnter = introSpan(ph, 0.34, 0.5);
  for (const phase of ["main", "rest"] as const) {
    const window = activeWindows(c, phase);
    const line = labels[phase].lines[0];
    if (!window || !line) continue;
    const toMs = Math.min(ph.outroStart, window.toMs + P.slideMs);
    const first = window.fromMs === ph.fromMs;
    const y = top + labelBaseline;
    const slideY = rowFrames(y, labelRow.y2 - labelRow.y1, window.fromMs, toMs, !first, true);
    const track: Track = first
      ? { x: still(ph.fromMs, cardCentre.x), y: [[labelEnter.startMs, y + 12 * u], [end(labelEnter), y, "outQuint"], ...slideY], o: [[labelEnter.startMs, 0], [end(labelEnter), 1]] }
      : { x: still(window.fromMs, cardCentre.x), y: slideY };
    pieces.push({
      ...blockTextPiece({ font: c.bodyBold, sizePx: labelSize, letterSpacingEm: 0 }, { id: `label:${phase}`, z: WORK_Z.text, fromMs: window.fromMs, toMs, text: line.text, fill: phase === "main" ? c.accentInk : c.ink, anchor: "baseline-center", track, language: c.input.language }),
      clip: rowClip(window.fromMs, labelRow.y1, labelRow.y2),
    });
  }

  // The count row: pops within a phase; slides at the handoff and into the end state.
  const countRow = { y1: top + countTop - 0.14 * size, y2: top + countBaseline + 0.22 * size };
  const countH = countRow.y2 - countRow.y1;
  const pivot = { x: cardCentre.x, y: top + countTop + countCap / 2 };
  const countEnter = introSpan(ph, 0.5, 0.7);
  const countExit = outroSpan(ph, 0.15, 0.3);
  states.forEach((state, index) => {
    const prev = states[index - 1];
    const next = states[index + 1];
    const changes = (a: ReadState, b: ReadState) => b.beat === null || a.beat?.phase !== b.beat.phase;
    const slideOut = next !== undefined && changes(state, next);
    const slideIn = prev !== undefined && changes(prev, state);
    const toMs = slideOut ? Math.min(ph.outroStart, state.toMs) : next ? next.fromMs : ph.toMs;
    const isEnd = state.beat === null && endB !== null;
    const block = isEnd ? endB : { font: c.title, sizePx: size, letterSpacingEm: 0 };
    const text = isEnd ? (endB.lines[0]?.text ?? "") : state.text;
    const anchor = { x: pivot.x, y: pivot.y + capOf(c.title, block.sizePx) / 2 };
    const slideY = rowFrames(pivot.y, countH, state.fromMs, toMs, slideIn, slideOut);
    let track: Track;
    if (state.first) {
      track = { x: still(ph.fromMs, pivot.x), y: [[countEnter.startMs, pivot.y + 12 * u], [end(countEnter), pivot.y, "outQuint"], ...(slideOut ? slideY : [])], o: [[countEnter.startMs, 0], [end(countEnter), 1]] };
    } else if (slideIn) {
      track = { x: still(state.fromMs, pivot.x), y: slideY };
    } else {
      const pop = moveTrack(pivot, { move: popOpaque(0.86), beat: { startMs: state.fromMs, durMs: Math.min(POP_MS, (toMs - state.fromMs) * 0.5) } }, null);
      track = slideOut ? { ...pop, y: slideY } : pop;
    }
    if (state.last) track.o = [...(track.o ?? []), [countExit.startMs, 1], [end(countExit), 0]];
    pieces.push({
      ...blockTextPiece(block, { id: `count:${index}`, z: WORK_Z.text, fromMs: state.fromMs, toMs, text, fill: isEnd ? c.accentInk : c.ink, anchor: "baseline-center", track, origin: originFor(pivot, anchor), language: c.input.language }),
      clip: rowClip(state.fromMs, countRow.y1, countRow.y2),
    });
  });

  // The underline: a quiet track and, per phase, a full rounded bar clipped at the time left.
  const barX1 = cardCentre.x - (P.barW / 2) * u;
  const barX2 = cardCentre.x + (P.barW / 2) * u;
  const barCy = top + barY;
  const barPath = roundedRectPath(-(P.barW / 2) * u, -(P.bar / 2) * u, P.barW * u, P.bar * u, (P.bar / 2) * u);
  pieces.push(shape(c, "bar", WORK_Z.bar, { x: still(ph.fromMs, cardCentre.x), y: still(ph.fromMs, barCy), o: fadeFrames(introSpan(ph, 0.3, 0.46), outroSpan(ph, 0.3, 0.4)) }, barPath, c.idle));
  const wipe = introSpan(ph, 0.55, 0.85);
  for (const phase of ["main", "rest"] as const) {
    const beats = plan.beats.filter((beat) => beat.phase === phase);
    if (beats.length === 0) continue;
    const firstPhase = plan.beats[0]!.phase === phase;
    const fromMs = firstPhase ? ph.fromMs : beats[0]!.startMs;
    const drainTo = beats[beats.length - 1]!.endMs;
    // The time left in the phase: the first shown value over the phase's seconds, running down linearly.
    const startX = barX1 + (barX2 - barX1) * (beats[0]!.value / beats[0]!.total);
    const right: Frames = firstPhase ? [[wipe.startMs, barX1], [end(wipe), startX, "inOut"], [beats[0]!.startMs, startX], [drainTo, barX1, "linear"]] : [[fromMs, startX], [drainTo, barX1, "linear"]];
    const clip: Clip = { x1: still(fromMs, barX1 - P.bar * u), y1: still(fromMs, barCy - P.bar * u), x2: right, y2: still(fromMs, barCy + P.bar * u) };
    pieces.push(shape(c, `fill:${phase}`, WORK_Z.fill, { x: still(fromMs, cardCentre.x), y: still(fromMs, barCy) }, barPath, phaseColour(c, phase), { clip }, fromMs, drainTo));
  }

  pieces.push(...contextLine(c, { z: WORK_Z.text, cx: cardCentre.x, baseline: top + ctxBaseline, size: P.ctx, maxWidth: inner, enter: introSpan(ph, 0.75, 1), exit: outroSpan(ph, 0, 0.15) }).pieces);
  return finish(c, pieces);
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "countdown-quiet-ring-timer": quietRingTimer,
  "countdown-tick-mark-timer": tickMarkTimer,
  "countdown-minutes-and-seconds": minutesAndSeconds,
  "countdown-fill-down-countdown": fillDownCountdown,
  "countdown-work-and-reset": workAndReset,
};

export const countdownProgram: GraphicProgram = {
  family: "countdown",
  build: (input) => (VARIANTS[input.variant] ?? quietRingTimer)(input),
};

