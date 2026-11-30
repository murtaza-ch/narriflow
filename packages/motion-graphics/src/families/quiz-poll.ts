import { arcPath, ellipsePath, type Frames, type PathCmd, type Piece, roundedRectPath, type ShapePiece, type Track } from "@narriflow/caption-scene";
import type { ParsedGraphicNumber, ResolvedGraphicField } from "@narriflow/validators";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  arcBandPath,
  type Beat,
  blockTextPiece,
  capsulePath,
  combine,
  contrastRatio,
  contrastText,
  countUp,
  cursorPath,
  drawableText,
  fade,
  fadeFrames,
  fadeScale,
  type GraphicFace,
  graphicFace,
  growingBar,
  icon,
  introSpan,
  lineAnchor,
  mixColour,
  moveTrack,
  mutedText,
  needlePath,
  neutralTrack,
  numberText,
  originFor,
  outroSpan,
  panel,
  type Phases,
  phases,
  popOpaque,
  restBox,
  reversedPath,
  rise,
  sequentialFades,
  shiftFrames,
  shrink,
  shrinkOpaque,
  sink,
  softShadow,
  type Step,
  type TextAlign,
  type TextBlock,
  textBlock,
  wedgeSpans,
  wipeClip,
} from "../kit";

/**
 * quiz-poll: one question, four fixed answer slots with authored percentages, a selected answer and
 * a reveal label (families.md §29).
 *
 * The four label/value pairs are flat slots. A pair collapses only when both are empty; a label
 * without a value stays a label (no fill, no readout) and a value without a label gets a neutral
 * numbered caption. A percentage is clamped to 0..100 and never renormalised: a fill's length and
 * its printed readout (count-up included) read the one clamped value, with the typed decimals and a
 * `%` unless the value carries its own suffix. Selected is an authored slot number, rounded and
 * clamped to 1..4; a blank or a collapsed slot selects nothing.
 *
 * Every track settles by the intro's end (pointer, selection, tilt and colour changes included):
 * the reading hold is still. Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1).
 */

const TIMING = { introMs: 800, outroMs: 300 } as const;
/** States one percentage count-up draws: four rows stay well inside the piece budget. */
const COUNT_STATES = 12;
const LETTERS = ["A", "B", "C", "D"] as const;

type Pt = { readonly x: number; readonly y: number };
type Fields = Readonly<Record<string, ResolvedGraphicField>>;

// ─── Data ──────────────────────────────────────────────────────────────────

/** One entered answer pair. */
export interface PollAnswer {
  /** The pair's slot, 1..4. */
  readonly slot: number;
  /** The label as drawn: the typed label, or a neutral caption for a value without one. */
  readonly label: string;
  /** The clamped percentage as a 0..1 share; null without a value. */
  readonly ratio: number | null;
  /** The printed readout of the clamped value; null without a value. */
  readonly percent: string | null;
  /** The clamped value with its printed affixes, for the count-up. */
  readonly number: ParsedGraphicNumber | null;
}

/** The entered answer pairs in slot order (families.md §29: collapse only when both slots are empty). */
export function pollAnswers(fields: Fields): PollAnswer[] {
  const answers: PollAnswer[] = [];
  for (let slot = 1; slot <= 4; slot++) {
    const typed = drawableText(fields[`answer${slot}Label`]?.text ?? "").trim();
    const parsed = fields[`answer${slot}Value`]?.number ?? null;
    if (typed === "" && !parsed) continue;
    let number: ParsedGraphicNumber | null = null;
    if (parsed) {
      const value = Math.min(100, Math.max(0, parsed.value));
      number = { ...parsed, value, suffix: parsed.suffix.trim() === "" ? `${parsed.suffix}%` : parsed.suffix };
    }
    answers.push({
      slot,
      label: typed === "" ? `Answer ${slot}` : typed,
      ratio: number ? number.value / 100 : null,
      percent: number ? numberText(number, number.value) : null,
      number,
    });
  }
  return answers;
}

/** The selected slot: rounded and clamped to 1..4; 0 when blank. */
export function selectedSlot(fields: Fields): number {
  const parsed = fields.selected?.number;
  if (!parsed) return 0;
  return Math.min(4, Math.max(1, Math.round(parsed.value)));
}

// ─── Context and shared pieces ─────────────────────────────────────────────

interface Ctx {
  readonly input: GraphicBuildInput;
  readonly u: number;
  readonly ph: Phases;
  readonly centre: Pt;
  readonly fromMs: number;
  readonly toMs: number;
  readonly panel: string;
  readonly ink: string;
  readonly muted: string;
  readonly neutral: string;
  readonly accent: string;
  readonly onAccent: string;
  /** The accent where it reads on the panel, else the text colour. */
  readonly accentInk: string;
  readonly secondary: string;
  readonly onSecondary: string;
  readonly title: GraphicFace;
  readonly body: GraphicFace;
  readonly bodyBold: GraphicFace;
  readonly answers: readonly PollAnswer[];
  /** Index into `answers` of the selected answer, or -1. */
  readonly selected: number;
  readonly contentExit: Step;
  /** Fade in place: for text beside a track, which may not drift into it. */
  readonly fadeExit: Step;
  readonly cardExit: Step;
}

function context(input: GraphicBuildInput): Ctx {
  const { u, colours, fields } = input;
  const ph = phases(input.fromMs, input.toMs, TIMING);
  const panelColour = colours.panel!;
  const ink = colours.text!;
  const accent = colours.accent!;
  const secondary = colours.secondary!;
  const answers = pollAnswers(fields);
  const slot = selectedSlot(fields);
  return {
    input,
    u,
    ph,
    centre: input.centerPx,
    fromMs: input.fromMs,
    toMs: input.toMs,
    panel: panelColour,
    ink,
    muted: mutedText(ink, panelColour, 0.32),
    neutral: neutralTrack(panelColour, ink, 0.09),
    accent,
    onAccent: contrastText(accent),
    accentInk: contrastRatio(accent, panelColour) >= 3 ? accent : ink,
    secondary,
    onSecondary: contrastText(secondary),
    title: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    body: graphicFace(input.fonts.body ?? "Inter"),
    bodyBold: graphicFace(input.fonts.body ?? "Inter", "bold"),
    answers,
    selected: answers.findIndex((answer) => answer.slot === slot),
    contentExit: { move: combine(sink(10 * u), fade()), beat: outroSpan(ph, 0, 0.5) },
    fadeExit: { move: fade(), beat: outroSpan(ph, 0, 0.5) },
    cardExit: { move: shrink(0.95), beat: outroSpan(ph, 0.5, 1) },
  };
}

const endOf = (beat: Beat) => beat.startMs + beat.durMs;
const at = (c: Ctx, fraction: number) => c.ph.fromMs + c.ph.introMs * fraction;
const still = (c: Ctx, p: Pt): Track => ({ x: [[c.fromMs, p.x]], y: [[c.fromMs, p.y]] });

/** A text block, wrapped and fitted. */
function block(c: Ctx, text: string, face: GraphicFace, size: number, maxWidth: number, options: { min?: number; lines?: number; lineHeight?: number } = {}): TextBlock {
  return textBlock(
    { text, font: face, sizePx: size * c.u, minSizePx: (options.min ?? size) * c.u, maxWidth: Math.max(1, maxWidth), maxLines: options.lines ?? 1, lineHeight: options.lineHeight ?? 1.18 },
    c.input.measure,
  );
}

/** The question, in the title font. */
const questionBlock = (c: Ctx, maxWidth: number, size = 50, lines = 3) => block(c, c.input.fields.question?.text ?? "", c.title, size, maxWidth, { min: Math.round(size * 0.74), lines, lineHeight: 1.14 });

/** A pivot track for a piece riding a moving parent: the parent's frames shifted to the piece's rest. */
type Motion = (rest: Pt) => Track;

interface BlockPlacement {
  readonly id: string;
  readonly z: number;
  readonly x1: number;
  readonly x2: number;
  /** The block's top (its first cap top). */
  readonly top: number;
  readonly align: TextAlign;
  readonly fill: string;
  readonly enter: Beat;
  readonly exit?: Step;
  readonly rise?: number;
  /** Geometry from a moving parent instead of the default rise; opacity still fades line by line. */
  readonly motion?: Motion;
}

/** The lines of a block, rising together and fading one after another (their ink boxes may meet). */
function blockPieces(c: Ctx, text: TextBlock, o: BlockPlacement): Piece[] {
  const exit = o.exit ?? c.contentExit;
  const turns = sequentialFades(o.enter, exit.beat, text.lines.length);
  return text.lines.map((line, index) => {
    const anchor = lineAnchor(line, o.align, o.x1, o.x2);
    const rest = { x: anchor.x, y: o.top + line.baseline };
    const geometry = o.motion ? o.motion(rest) : moveTrack(rest, { move: rise((o.rise ?? 14) * c.u), beat: o.enter }, exit);
    return blockTextPiece(text, {
      id: `${o.id}:${index}`,
      z: o.z,
      fromMs: c.fromMs,
      toMs: c.toMs,
      text: line.text,
      fill: o.fill,
      anchor: anchor.anchor,
      track: { ...geometry, o: fadeFrames(turns[index]!.fadeIn, turns[index]!.fadeOut) },
      language: c.input.language,
    });
  });
}

/** Width of an answer's final readout. */
const percentWidth = (c: Ctx, answer: PollAnswer, face: GraphicFace, size: number) => (answer.percent ? c.input.measure(answer.percent, face.face, size * c.u, 0).advance : 0);

interface PercentPlacement {
  readonly id: string;
  readonly z: number;
  readonly face: GraphicFace;
  readonly size: number;
  readonly x1: number;
  readonly x2: number;
  readonly baseline: number;
  readonly align: "start" | "end" | "center";
  readonly rtl: boolean;
  readonly fill: string;
  readonly enter: Beat;
  /** The count-up's run, or null to show the final readout only. */
  readonly count: Beat | null;
  readonly exit?: Step;
  readonly motion?: Motion;
  /** Rise on entry, design units (default 0: readouts sit beside tracks and fade in place). */
  readonly rise?: number;
}

/** An answer's readout: a count-up to the clamped value (each state its own piece), aligned in its span. */
function percentPieces(c: Ctx, answer: PollAnswer, o: PercentPlacement): Piece[] {
  if (!answer.percent) return [];
  const exit = o.exit ?? c.fadeExit;
  const states = o.count && answer.number
    ? countUp(answer.percent, answer.number, { startMs: o.count.startMs, durMs: o.count.durMs, endMs: c.toMs, maxStates: COUNT_STATES })
    : [{ text: answer.percent, fromMs: o.enter.startMs, toMs: c.toMs }];
  const size = o.size * c.u;
  const right = o.align === "end" ? !o.rtl : o.align === "start" ? o.rtl : false;
  return states.map((state, index) => {
    const width = c.input.measure(state.text, o.face.face, size, 0).advance;
    const x = o.align === "center" ? (o.x1 + o.x2) / 2 : right ? o.x2 - width : o.x1;
    const rest = { x, y: o.baseline };
    const geometry = o.motion ? o.motion(rest) : moveTrack(rest, { move: { ...rise((o.rise ?? 0) * c.u), fadeShare: 1 }, beat: o.enter }, exit);
    return blockTextPiece({ font: o.face, sizePx: size, letterSpacingEm: 0 }, {
      id: `${o.id}:${index}`,
      z: o.z,
      fromMs: index === 0 ? Math.min(state.fromMs, o.enter.startMs) : state.fromMs,
      toMs: state.toMs,
      text: state.text,
      fill: o.fill,
      anchor: o.align === "center" ? "baseline-center" : "baseline-left",
      track: o.motion ? { ...geometry, o: fadeFrames(o.enter, exit.beat) } : geometry,
      language: c.input.language,
    });
  });
}

interface BarPlacement {
  readonly id: string;
  readonly z: number;
  readonly x1: number;
  readonly x2: number;
  readonly cy: number;
  readonly thickness: number;
  readonly ratio: number | null;
  readonly fill: string;
  readonly rtl: boolean;
  /** The empty track's colour, or null for no track. */
  readonly trackFill?: string | null;
  readonly trackIn: Beat;
  readonly grow: Beat;
  readonly trackExit?: Beat;
  readonly shrink?: Beat;
  /** The pivot's y frames of a moving parent (the fill rides it; its rounded clip follows the pivot). */
  readonly followY?: Frames;
}

/**
 * A share bar: a quiet full-length track and an opaque fill of exactly `ratio` of it, grown from the
 * start side (the right for right-to-left rows) by a rounded clip at the true endpoint and drained
 * back on the way out. A zero value draws the empty track; a blank value draws nothing.
 */
function barPieces(c: Ctx, o: BarPlacement): Piece[] {
  const pieces: Piece[] = [];
  const width = o.x2 - o.x1;
  // A label without a value draws no track: an empty track would read as 0%.
  if (o.ratio === null) return pieces;
  if (o.trackFill !== null) {
    pieces.push(panel({
      id: `${o.id}:track`,
      z: o.z,
      fromMs: c.fromMs,
      toMs: c.toMs,
      width,
      height: o.thickness,
      radius: o.thickness / 2,
      fill: o.trackFill ?? c.neutral,
      track: moveTrack({ x: (o.x1 + o.x2) / 2, y: o.cy }, { move: fade(), beat: o.trackIn }, { move: fade(), beat: o.trackExit ?? c.contentExit.beat }),
    }));
  }
  if (o.ratio !== null && o.ratio > 0) {
    const base = o.rtl ? o.x2 : o.x1;
    const length = width * o.ratio;
    const bar = growingBar({
      id: `${o.id}:fill`,
      z: o.z + 1,
      fromMs: o.grow.startMs,
      toMs: c.toMs,
      orientation: "horizontal",
      base,
      end: o.rtl ? base - length : base + length,
      cross: o.cy,
      thickness: o.thickness,
      radius: o.thickness / 2,
      fill: o.fill,
      grow: o.grow,
      shrink: o.shrink ?? outroSpan(c.ph, 0, 0.4),
    }).piece;
    pieces.push(o.followY ? { ...bar, track: { ...bar.track, y: o.followY } } : bar);
  }
  return pieces;
}

/** A check disc that pops in fully opaque and shrinks away (it may cross an edge). */
function checkBadge(c: Ctx, o: { id: string; z: number; centre: Pt; radius: number; beat: Beat; exit: Beat; fill?: string; mark?: string; rz?: Frames }): Piece[] {
  const fill = o.fill ?? c.accent;
  const track: Track = { ...moveTrack(o.centre, { move: popOpaque(), beat: o.beat }, { move: shrinkOpaque(), beat: o.exit }), ...(o.rz ? { rz: o.rz } : {}) };
  return [
    { id: o.id, kind: "shape", z: o.z, fromMs: o.beat.startMs, toMs: c.toMs, track, path: ellipsePath(0, 0, o.radius), fill: { colour: fill } },
    { id: `${o.id}:mark`, kind: "shape", z: o.z + 1, fromMs: o.beat.startMs, toMs: c.toMs, track, path: icon("check", o.radius * 1.25).body, fill: { colour: o.mark ?? contrastText(fill) } },
  ];
}

interface RevealLayout {
  readonly reveal: TextBlock;
  readonly choice: TextBlock;
  readonly gap: number;
  readonly width: number;
  readonly height: number;
  readonly cap: number;
}

/** The reveal label, optionally followed by the selected answer's label, on one line. */
function revealLayout(c: Ctx, maxWidth: number, withChoice: boolean, size = 30): RevealLayout {
  const text = c.input.fields.reveal?.text ?? "";
  const choiceText = withChoice && c.selected >= 0 ? c.answers[c.selected]!.label : "";
  const both = drawableText(text).trim() !== "" && drawableText(choiceText).trim() !== "";
  const gap = both ? 12 * c.u : 0;
  const reveal = block(c, text, c.body, size, both ? maxWidth * 0.56 : maxWidth, { min: size * 0.8 });
  const choice = block(c, choiceText, c.bodyBold, size, maxWidth - reveal.width - gap, { min: size * 0.8 });
  const height = Math.max(reveal.height, choice.height);
  const cap = Math.max(reveal.lines.length > 0 ? reveal.font.capHeight * reveal.sizePx : 0, choice.lines.length > 0 ? choice.font.capHeight * choice.sizePx : 0);
  return { reveal, choice, gap, width: reveal.width + gap + choice.width, height, cap };
}

function revealPieces(c: Ctx, layout: RevealLayout, o: { id: string; z: number; x1: number; x2: number; top: number; align: "center" | "start"; enter: Beat; exit?: Step; revealFill?: string; choiceFill?: string; motion?: Motion }): Piece[] {
  const { reveal, choice } = layout;
  const exit = o.exit ?? c.contentExit;
  const parts = [
    ...(reveal.lines.length > 0 ? [{ key: "reveal", block: reveal, fill: o.revealFill ?? c.muted }] : []),
    ...(choice.lines.length > 0 ? [{ key: "choice", block: choice, fill: o.choiceFill ?? c.accentInk }] : []),
  ];
  if (parts.length === 0) return [];
  const rtl = (reveal.lines.length > 0 ? reveal : choice).direction === "rtl";
  const visual = rtl ? [...parts].reverse() : parts;
  let x = o.align === "center" ? (o.x1 + o.x2) / 2 - layout.width / 2 : rtl ? o.x2 - layout.width : o.x1;
  const baseline = o.top + layout.cap;
  const turns = sequentialFades(o.enter, exit.beat, parts.length);
  const pieces: Piece[] = [];
  for (const part of visual) {
    const turn = turns[parts.indexOf(part)]!;
    const rest = { x, y: baseline };
    const geometry = o.motion ? o.motion(rest) : moveTrack(rest, { move: rise(10 * c.u), beat: o.enter }, exit);
    pieces.push(blockTextPiece(part.block, {
      id: `${o.id}:${part.key}`,
      z: o.z,
      fromMs: c.fromMs,
      toMs: c.toMs,
      text: part.block.lines[0]!.text,
      fill: part.fill,
      anchor: "baseline-left",
      track: { ...geometry, o: fadeFrames(turn.fadeIn, turn.fadeOut) },
      language: c.input.language,
    }));
    x += part.block.width + layout.gap;
  }
  return pieces;
}

/** Section tops for a vertical stack: a gap goes before a section only when something drawn precedes it; empty sections take no room. */
function stack(sections: readonly { readonly height: number; readonly gap: number }[]): { tops: number[]; total: number } {
  let y = 0;
  let any = false;
  const tops = sections.map((section) => {
    if (section.height <= 0) return y;
    if (any) y += section.gap;
    const top = y;
    y += section.height;
    any = true;
    return top;
  });
  return { tops, total: y };
}

/** The standard card: rises and settles, opaque by 16% of the intro (before content lands on it), leaves last. */
function card(c: Ctx, o: { width: number; height: number; centre: Pt; radius: number; id?: string }): ShapePiece {
  return panel({
    id: o.id ?? "card",
    z: 0,
    fromMs: c.fromMs,
    toMs: c.toMs,
    width: o.width,
    height: o.height,
    radius: o.radius,
    fill: c.panel,
    shadow: softShadow(c.u),
    track: moveTrack(o.centre, { move: { ...combine(rise(40 * c.u), fadeScale(0.94)), fadeShare: 0.35 }, beat: introSpan(c.ph, 0, 0.46) }, c.cardExit),
  });
}

/** Frame a content stack in a card: the card's height, top, and the content's top. */
function frame(c: Ctx, content: number, o: { padTop: number; padBottom: number; minHeight: number }): { height: number; top: number; contentTop: number } {
  const pads = (o.padTop + o.padBottom) * c.u;
  const height = Math.max(o.minHeight * c.u, content + pads);
  const top = c.centre.y - height / 2;
  return { height, top, contentTop: top + o.padTop * c.u + (height - pads - content) / 2 };
}

const capOf = (text: TextBlock) => (text.lines.length > 0 ? text.font.capHeight * text.sizePx : 0);
const rtlOf = (text: TextBlock) => text.direction === "rtl";

// ─── quiz-poll-audience-poll-results ───────────────────────────────────────

/**
 * Audience poll results (S100): a card with the question, then one row per answer (label at the
 * start, readout at the end, a share bar beneath). Every label arrives first, then the bars grow to
 * their shares while the readouts count up; the selected row's check pops and the reveal line settles.
 */
const RESULTS = { width: 760, padX: 52, padTop: 56, padBottom: 52, radius: 36, minHeight: 220, label: 36, labelMin: 28, bar: 20, labelToBar: 20, rowGap: 32, check: 17 } as const;

function audiencePollResults(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u } = c;
  const inner = (RESULTS.width - 2 * RESULTS.padX) * u;
  const x1 = c.centre.x - inner / 2;
  const x2 = x1 + inner;
  const question = questionBlock(c, inner);
  const rows = c.answers.map((answer, index) => {
    const chosen = index === c.selected;
    const pctW = percentWidth(c, answer, c.title, RESULTS.label);
    const badge = chosen ? (2 * RESULTS.check + 14) * u : 0;
    const reserve = pctW + badge + (pctW + badge > 0 ? 28 * u : 0);
    const label = block(c, answer.label, chosen ? c.bodyBold : c.body, RESULTS.label, inner - reserve, { min: RESULTS.labelMin });
    const cap = c.body.capHeight * RESULTS.label * u;
    return { answer, index, chosen, pctW, reserve, label, cap, height: cap + (RESULTS.labelToBar + RESULTS.bar) * u };
  });
  const reveal = revealLayout(c, inner, true);
  const rowStack = stack(rows.map((row) => ({ height: row.height, gap: RESULTS.rowGap * u })));
  const layout = stack([
    { height: question.height, gap: 0 },
    { height: rowStack.total, gap: 44 * u },
    { height: reveal.height, gap: 40 * u },
  ]);
  const box = frame(c, layout.total, { padTop: RESULTS.padTop, padBottom: RESULTS.padBottom, minHeight: RESULTS.minHeight });
  const top = box.contentTop;
  const pieces: Piece[] = [card(c, { width: RESULTS.width * u, height: box.height, centre: c.centre, radius: RESULTS.radius * u })];
  pieces.push(...blockPieces(c, question, { id: "question", z: 2, x1, x2, top: top + layout.tops[0]!, align: "start", fill: c.ink, enter: introSpan(c.ph, 0.2, 0.44) }));
  for (const row of rows) {
    const i = row.index;
    const rowTop = top + layout.tops[1]! + rowStack.tops[i]!;
    const rtl = rtlOf(row.label);
    const baseline = rowTop + row.cap;
    const grow = introSpan(c.ph, 0.42 + 0.05 * i, Math.min(1, 0.84 + 0.04 * i));
    const slot = row.answer.slot;
    pieces.push(...blockPieces(c, row.label, { id: `label${slot}`, z: 2, x1: rtl ? x1 + row.reserve : x1, x2: rtl ? x2 : x2 - row.reserve, top: rowTop, align: "start", fill: c.ink, enter: introSpan(c.ph, 0.22 + 0.06 * i, 0.44 + 0.06 * i), rise: 0, exit: c.fadeExit }));
    pieces.push(...percentPieces(c, row.answer, { id: `pct${slot}`, z: 2, face: c.title, size: RESULTS.label, x1, x2, baseline, align: "end", rtl, fill: row.chosen ? c.accentInk : c.ink, enter: { startMs: grow.startMs, durMs: grow.durMs * 0.4 }, count: grow }));
    pieces.push(...barPieces(c, { id: `bar${slot}`, z: 1, x1, x2, cy: rowTop + row.cap + (RESULTS.labelToBar + RESULTS.bar / 2) * u, thickness: RESULTS.bar * u, ratio: row.answer.ratio, fill: row.chosen ? c.accent : c.secondary, rtl, trackIn: introSpan(c.ph, 0.24 + 0.06 * i, 0.44 + 0.06 * i), grow }));
    if (row.chosen) {
      const offset = row.pctW + (row.pctW > 0 ? 14 * u : 0) + RESULTS.check * u;
      pieces.push(...checkBadge(c, { id: "check", z: 3, centre: { x: rtl ? x1 + offset : x2 - offset, y: baseline - row.cap / 2 }, radius: RESULTS.check * u, beat: introSpan(c.ph, 0.84, 1), exit: outroSpan(c.ph, 0, 0.35) }));
    }
  }
  pieces.push(...revealPieces(c, reveal, { id: "reveal", z: 2, x1, x2, top: top + layout.tops[2]!, align: "start", enter: introSpan(c.ph, 0.8, 1) }));
  return { pieces, box: restBox(pieces, c.input.measure, c.ph, c.centre) };
}

// ─── quiz-poll-audience-vote ───────────────────────────────────────────────

/**
 * Audience vote (D063): broad answer pills in a two-column grid, each above its big readout and
 * share track. The pills pop in turn, the tracks fill as the readouts count up, and the selected
 * pill (the accent one) tilts once and settles level before the hold.
 */
const VOTE = { width: 800, padX: 48, padTop: 56, padBottom: 52, radius: 38, minHeight: 240, gap: 28, rowGap: 40, pill: 96, label: 36, labelMin: 24, readout: 54, readoutGap: 26, trackGap: 20, track: 16 } as const;

function audienceVote(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u } = c;
  const inner = (VOTE.width - 2 * VOTE.padX) * u;
  const n = c.answers.length;
  const cols = n >= 2 ? 2 : 1;
  const cellW = cols === 2 ? (inner - VOTE.gap * u) / 2 : Math.min(inner, 440 * u);
  const question = questionBlock(c, inner);
  const readoutCap = c.title.capHeight * VOTE.readout * u;
  const cellH = (VOTE.pill + VOTE.readoutGap) * u + readoutCap + (VOTE.trackGap + VOTE.track) * u;
  const gridRows = Math.ceil(n / 2);
  const gridH = gridRows > 0 ? gridRows * cellH + (gridRows - 1) * VOTE.rowGap * u : 0;
  const reveal = revealLayout(c, inner, true);
  const layout = stack([
    { height: question.height, gap: 0 },
    { height: gridH, gap: 44 * u },
    { height: reveal.height, gap: 40 * u },
  ]);
  const box = frame(c, layout.total, { padTop: VOTE.padTop, padBottom: VOTE.padBottom, minHeight: VOTE.minHeight });
  const top = box.contentTop;
  const left = c.centre.x - inner / 2;
  const pieces: Piece[] = [card(c, { width: VOTE.width * u, height: box.height, centre: c.centre, radius: VOTE.radius * u })];
  pieces.push(...blockPieces(c, question, { id: "question", z: 3, x1: left, x2: left + inner, top: top + layout.tops[0]!, align: "center", fill: c.ink, enter: introSpan(c.ph, 0.2, 0.44) }));

  c.answers.forEach((answer, k) => {
    const chosen = k === c.selected;
    const row = Math.floor(k / 2);
    const lone = cols === 1 || (k === n - 1 && n % 2 === 1);
    const cx = lone ? c.centre.x : left + cellW / 2 + (k % 2) * (cellW + VOTE.gap * u);
    const cellTop = top + layout.tops[1]! + row * (cellH + VOTE.rowGap * u);
    const pc = { x: cx, y: cellTop + (VOTE.pill / 2) * u };
    const slot = answer.slot;
    const popIn = introSpan(c.ph, 0.2 + 0.07 * k, 0.48 + 0.07 * k);
    const tilt: Frames | null = chosen ? [[at(c, 0.74), 0], [at(c, 0.86), -5, "out"], [at(c, 1), 0, "inOut"]] : null;
    const pillTrack: Track = { ...moveTrack(pc, { move: popOpaque(), beat: popIn }, { move: shrinkOpaque(), beat: outroSpan(c.ph, 0.2, 0.5) }), ...(tilt ? { rz: tilt } : {}) };
    const fill = chosen ? c.accent : c.neutral;
    pieces.push(panel({ id: `pill${slot}`, z: 1, fromMs: popIn.startMs, toMs: c.toMs, width: cellW, height: VOTE.pill * u, radius: (VOTE.pill / 2) * u, fill, track: pillTrack }));
    // Up to two lines, centred on the pill; every line pops, tilts and shrinks with it (pivot at its centre).
    const label = block(c, answer.label, c.bodyBold, VOTE.label, cellW - 56 * u, { min: VOTE.labelMin, lines: 2, lineHeight: 1.06 });
    const inked = capOf(label) + (label.lines.length - 1) * 1.06 * label.sizePx;
    const turns = sequentialFades(introSpan(c.ph, 0.34 + 0.07 * k, 0.56 + 0.07 * k), outroSpan(c.ph, 0, 0.25), label.lines.length);
    label.lines.forEach((line, index) => {
      const baseline = pc.y - inked / 2 + line.baseline;
      pieces.push(blockTextPiece(label, {
        id: `pill${slot}:label:${index}`,
        z: 2,
        fromMs: popIn.startMs,
        toMs: c.toMs,
        text: line.text,
        fill: chosen ? c.onAccent : c.ink,
        anchor: "baseline-center",
        track: { ...pillTrack, o: fadeFrames(turns[index]!.fadeIn, turns[index]!.fadeOut) },
        origin: originFor(pc, { x: pc.x, y: baseline }),
        language: c.input.language,
      }));
    });
    const x1 = cx - cellW / 2;
    const x2 = cx + cellW / 2;
    const readoutBaseline = cellTop + (VOTE.pill + VOTE.readoutGap) * u + readoutCap;
    const grow = introSpan(c.ph, 0.44 + 0.04 * k, Math.min(1, 0.86 + 0.04 * k));
    pieces.push(...percentPieces(c, answer, { id: `pct${slot}`, z: 2, face: c.title, size: VOTE.readout, x1, x2, baseline: readoutBaseline, align: "center", rtl: false, fill: chosen ? c.accentInk : c.ink, enter: { startMs: grow.startMs, durMs: grow.durMs * 0.4 }, count: grow }));
    pieces.push(...barPieces(c, { id: `bar${slot}`, z: 1, x1, x2, cy: readoutBaseline + (VOTE.trackGap + VOTE.track / 2) * u, thickness: VOTE.track * u, ratio: answer.ratio, fill: chosen ? c.accent : c.secondary, rtl: rtlOf(label), trackIn: introSpan(c.ph, 0.3 + 0.07 * k, 0.5 + 0.07 * k), grow }));
  });
  pieces.push(...revealPieces(c, reveal, { id: "reveal", z: 2, x1: left, x2: left + inner, top: top + layout.tops[2]!, align: "center", enter: introSpan(c.ph, 0.82, 1) }));
  return { pieces, box: restBox(pieces, c.input.measure, c.ph, c.centre) };
}

// ─── quiz-poll-yes-or-no-poll ──────────────────────────────────────────────

/**
 * A rounded rectangle with gently bowed edges, centred on (0, 0): the hand-drawn outline of the
 * yes-or-no poll. Deterministic, one clockwise contour.
 */
function sketchPath(width: number, height: number, radius: number, wobble: number): PathCmd[] {
  const x1 = -width / 2;
  const x2 = width / 2;
  const y1 = -height / 2;
  const y2 = height / 2;
  const r = Math.min(radius, width / 2, height / 2);
  const K = 0.5522847498307936;
  const w = Math.min(wobble, r * 0.5);
  return [
    ["M", x1 + r, y1],
    ["C", x1 + width * 0.35, y1 - w, x2 - width * 0.3, y1 + w * 0.6, x2 - r, y1],
    ["C", x2 - r + r * K, y1, x2, y1 + r - r * K, x2, y1 + r],
    ["C", x2 + w * 0.7, y1 + height * 0.35, x2 - w * 0.5, y2 - height * 0.3, x2, y2 - r],
    ["C", x2, y2 - r + r * K, x2 - r + r * K, y2, x2 - r, y2],
    ["C", x2 - width * 0.3, y2 + w, x1 + width * 0.35, y2 - w * 0.5, x1 + r, y2],
    ["C", x1 + r - r * K, y2, x1, y2 - r + r * K, x1, y2 - r],
    ["C", x1 - w * 0.6, y2 - height * 0.3, x1 + w * 0.4, y1 + height * 0.35, x1, y1 + r],
    ["C", x1, y1 + r - r * K, x1 + r - r * K, y1, x1 + r, y1],
    ["Z"],
  ];
}

/**
 * Yes or no poll (S040): a hand-drawn question card (ink outline, no shadow) opens, then outlined
 * answer pills arrive beneath it in turn. Each pill fills with a light tint to its share (the
 * accent's for the selected answer, the comparison colour's for the others) while its readout
 * counts up, and the chosen pill resolves with a check on its edge.
 */
const YESNO = { width: 760, padX: 48, padTop: 50, padBottom: 46, radius: 36, minHeight: 170, stroke: 5, wobble: 4, pill: 92, pillGap: 22, firstGap: 30, inset: 9, label: 36, labelMin: 26, padStart: 48, padEnd: 36, check: 28 } as const;

function yesOrNoPoll(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u } = c;
  const width = YESNO.width * u;
  const inner = width - 2 * YESNO.padX * u;
  const question = questionBlock(c, inner);
  const reveal = revealLayout(c, inner, true);
  const inside = stack([{ height: question.height, gap: 0 }, { height: reveal.height, gap: 26 * u }]);
  const cardH = Math.max(YESNO.minHeight * u, inside.total + (YESNO.padTop + YESNO.padBottom) * u);
  const n = c.answers.length;
  const pillsH = n > 0 ? YESNO.firstGap * u + n * YESNO.pill * u + (n - 1) * YESNO.pillGap * u : 0;
  const total = cardH + pillsH;
  const top = c.centre.y - total / 2;
  const cardCentre = { x: c.centre.x, y: top + cardH / 2 };
  const contentTop = top + YESNO.padTop * u + (cardH - (YESNO.padTop + YESNO.padBottom) * u - inside.total) / 2;
  const left = c.centre.x - width / 2;
  const right = c.centre.x + width / 2;
  const open = introSpan(c.ph, 0, 0.4);
  const close = outroSpan(c.ph, 0.5, 1);
  const pieces: Piece[] = [{
    id: "card",
    kind: "shape",
    z: 0,
    fromMs: c.fromMs,
    toMs: c.toMs,
    track: {
      ...still(c, cardCentre),
      sx: [[open.startMs, 0.9], [endOf(open), 1, "outQuint"], [close.startMs, 1], [endOf(close), 0.94, "in"]],
      sy: [[open.startMs, 0.25], [endOf(open), 1, "outBack"], [close.startMs, 1], [endOf(close), 0.94, "in"]],
      o: [[open.startMs, 0], [open.startMs + open.durMs * 0.3, 1], [close.startMs, 1], [endOf(close), 0]],
    },
    path: sketchPath(width, cardH, YESNO.radius * u, YESNO.wobble * u),
    fill: { colour: c.panel },
    stroke: { widthPx: YESNO.stroke * u, colour: c.ink },
  }];
  const textExit: Step = { move: fade(), beat: outroSpan(c.ph, 0, 0.35) };
  pieces.push(...blockPieces(c, question, { id: "question", z: 1, x1: left, x2: right, top: contentTop + inside.tops[0]!, align: "center", fill: c.ink, enter: introSpan(c.ph, 0.18, 0.46), exit: textExit }));
  pieces.push(...revealPieces(c, reveal, { id: "reveal", z: 1, x1: left, x2: right, top: contentTop + inside.tops[1]!, align: "center", enter: introSpan(c.ph, 0.84, 1), exit: textExit }));

  const pillExit: Step = { move: combine(sink(16 * u), fade()), beat: outroSpan(c.ph, 0.38, 0.72) };
  c.answers.forEach((answer, i) => {
    const chosen = i === c.selected;
    const slot = answer.slot;
    const pc = { x: c.centre.x, y: top + cardH + YESNO.firstGap * u + i * (YESNO.pill + YESNO.pillGap) * u + (YESNO.pill / 2) * u };
    const enter = introSpan(c.ph, 0.22 + 0.09 * i, 0.46 + 0.09 * i);
    const pillTrack = moveTrack(pc, { move: { ...rise(26 * u), fadeShare: 0.5 }, beat: enter }, pillExit);
    pieces.push({
      id: `pill${slot}`,
      kind: "shape",
      z: 2,
      fromMs: enter.startMs,
      toMs: c.toMs,
      track: pillTrack,
      path: sketchPath(width, YESNO.pill * u, (YESNO.pill / 2) * u, (YESNO.wobble / 2) * u),
      fill: { colour: c.panel },
      stroke: { widthPx: YESNO.stroke * u, colour: c.ink },
    });
    const follow: Motion = (rest) => ({ x: [[c.fromMs, rest.x]], y: shiftFrames(pillTrack.y!, rest.y - pc.y) });
    const textIn = introSpan(c.ph, 0.42 + 0.09 * i, 0.62 + 0.09 * i);
    const textExit: Step = { move: fade(), beat: outroSpan(c.ph, 0, 0.32) };
    const pctW = percentWidth(c, answer, c.title, YESNO.label);
    const label = block(c, answer.label, c.body, YESNO.label, width - (YESNO.padStart + YESNO.padEnd) * u - pctW - (pctW > 0 ? 28 * u : 0), { min: YESNO.labelMin });
    const rtl = rtlOf(label);
    const cap = c.body.capHeight * YESNO.label * u;
    const baseline = pc.y + cap / 2;
    const textX1 = left + (rtl ? YESNO.padEnd : YESNO.padStart) * u;
    const textX2 = right - (rtl ? YESNO.padStart : YESNO.padEnd) * u;
    pieces.push(...blockPieces(c, label, { id: `label${slot}`, z: 4, x1: textX1, x2: textX2, top: baseline - capOf(label), align: "start", fill: c.ink, enter: textIn, exit: textExit, motion: follow }));
    const grow = introSpan(c.ph, 0.5 + 0.09 * i, Math.min(1, 0.84 + 0.05 * i));
    pieces.push(...percentPieces(c, answer, { id: `pct${slot}`, z: 4, face: c.title, size: YESNO.label, x1: textX1, x2: textX2, baseline, align: "end", rtl, fill: c.ink, enter: textIn, count: grow, exit: textExit, motion: follow }));
    const inset = YESNO.inset * u;
    const tint = mixColour(chosen ? c.accent : c.secondary, c.panel, 0.7);
    pieces.push(...barPieces(c, { id: `tint${slot}`, z: 2, x1: left + inset, x2: right - inset, cy: pc.y, thickness: (YESNO.pill - 2 * YESNO.inset) * u, ratio: answer.ratio, fill: tint, rtl, trackFill: null, trackIn: grow, grow, shrink: outroSpan(c.ph, 0, 0.32), followY: pillTrack.y! }));
    if (chosen) pieces.push(...checkBadge(c, { id: "check", z: 5, centre: { x: rtl ? right : left, y: pc.y }, radius: YESNO.check * u, beat: introSpan(c.ph, 0.86, 1), exit: outroSpan(c.ph, 0, 0.3) }));
  });
  return { pieces, box: restBox(pieces, c.input.measure, c.ph, c.centre) };
}

// ─── quiz-poll-mood-scale-sticker ──────────────────────────────────────────

/** A face's features (eyes and mouth) for a disc of radius `r` centred on (0, 0): 0 sad, 1 flat, 2 smile, 3 grin. */
function faceFeatures(kind: number, r: number): PathCmd[] {
  const eyes = [...ellipsePath(-0.34 * r, -0.2 * r, 0.1 * r, 0.12 * r), ...ellipsePath(0.34 * r, -0.2 * r, 0.1 * r, 0.12 * r)];
  switch (kind) {
    case 0:
      return [...eyes, ...arcBandPath(0, 0.78 * r, 0.46 * r, 0.33 * r, 218, 322)];
    case 1:
      return [...eyes, ...capsulePath(-0.3 * r, 0.34 * r, 0.3 * r, 0.34 * r, 0.13 * r)];
    case 2:
      return [...eyes, ...arcBandPath(0, -0.02 * r, 0.52 * r, 0.39 * r, 32, 148)];
    default:
      return [...eyes, ...arcPath(0, 0.12 * r, 0.46 * r, 0, 180), ["Z"]];
  }
}

/** The expression of the `index`th of `count` faces, along the scale from sad to grin. */
const faceKind = (index: number, count: number) => (count <= 1 ? 2 : Math.round((index * 3) / (count - 1)));

/**
 * Mood scale sticker (S041): a rounded sticker asks the question above a row of faces, sad to
 * happy, each with its label and share beneath. The faces pop in order, then a ring pops on the
 * first face and glides to the selected one; the reveal line closes the sticker.
 */
const MOOD = { width: 820, padX: 44, padTop: 54, padBottom: 50, radius: 48, minHeight: 240, face: 58, ring: 12, ringStroke: 7, label: 28, labelMin: 22, readout: 30 } as const;

function moodScaleSticker(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u } = c;
  const inner = (MOOD.width - 2 * MOOD.padX) * u;
  const left = c.centre.x - inner / 2;
  const n = c.answers.length;
  const colW = n > 0 ? inner / n : inner;
  const question = questionBlock(c, inner);
  const faceR = MOOD.face * u;
  const ringR = faceR + MOOD.ring * u;
  const columns = c.answers.map((answer, k) => {
    const chosen = k === c.selected;
    const label = block(c, answer.label, chosen ? c.bodyBold : c.body, MOOD.label, colW - 16 * u, { min: MOOD.labelMin, lines: 2 });
    const pctCap = answer.percent ? c.title.capHeight * MOOD.readout * u : 0;
    const height = label.height + (pctCap > 0 ? (label.height > 0 ? 14 * u : 0) + pctCap : 0);
    return { answer, k, chosen, label, pctCap, height };
  });
  const textH = Math.max(0, ...columns.map((column) => column.height));
  const rowH = n > 0 ? 2 * ringR + (textH > 0 ? 22 * u + textH : 0) : 0;
  const reveal = revealLayout(c, inner, false);
  const layout = stack([
    { height: question.height, gap: 0 },
    { height: rowH, gap: 30 * u },
    { height: reveal.height, gap: 34 * u },
  ]);
  const box = frame(c, layout.total, { padTop: MOOD.padTop, padBottom: MOOD.padBottom, minHeight: MOOD.minHeight });
  const top = box.contentTop;
  const pieces: Piece[] = [card(c, { width: MOOD.width * u, height: box.height, centre: c.centre, radius: MOOD.radius * u })];
  pieces.push(...blockPieces(c, question, { id: "question", z: 3, x1: left, x2: left + inner, top: top + layout.tops[0]!, align: "center", fill: c.ink, enter: introSpan(c.ph, 0.2, 0.44) }));
  const faceY = top + layout.tops[1]! + ringR;
  const faceX = (k: number) => left + colW * (k + 0.5);
  for (const column of columns) {
    const { k, answer } = column;
    const slot = answer.slot;
    const fc = { x: faceX(k), y: faceY };
    const pop = introSpan(c.ph, 0.18 + 0.1 * k, 0.42 + 0.1 * k);
    const track = moveTrack(fc, { move: popOpaque(), beat: pop }, { move: shrinkOpaque(), beat: outroSpan(c.ph, 0.15, 0.5) });
    pieces.push({ id: `face${slot}`, kind: "shape", z: 1, fromMs: pop.startMs, toMs: c.toMs, track, path: ellipsePath(0, 0, faceR), fill: { colour: c.secondary } });
    pieces.push({ id: `face${slot}:features`, kind: "shape", z: 2, fromMs: pop.startMs, toMs: c.toMs, track, path: faceFeatures(faceKind(k, n), faceR), fill: { colour: c.onSecondary } });
    const textTop = faceY + ringR + 22 * u;
    const enter = introSpan(c.ph, 0.3 + 0.1 * k, 0.54 + 0.1 * k);
    const x1 = fc.x - colW / 2 + 8 * u;
    const x2 = fc.x + colW / 2 - 8 * u;
    pieces.push(...blockPieces(c, column.label, { id: `label${slot}`, z: 3, x1, x2, top: textTop, align: "center", fill: column.chosen ? c.accentInk : c.ink, enter, rise: 10 }));
    if (column.pctCap > 0) {
      const baseline = textTop + (column.label.height > 0 ? column.label.height + 14 * u : 0) + column.pctCap;
      pieces.push(...percentPieces(c, answer, { id: `pct${slot}`, z: 3, face: c.title, size: MOOD.readout, x1, x2, baseline, align: "center", rtl: false, fill: column.chosen ? c.accentInk : c.muted, enter: introSpan(c.ph, 0.4 + 0.1 * k, 0.62 + 0.1 * k), count: null }));
    }
  }
  if (c.selected >= 0) {
    const pop = introSpan(c.ph, 0.6, 0.72);
    const glide = introSpan(c.ph, 0.72, 0.96);
    const from = faceX(0);
    const to = faceX(c.selected);
    const track = moveTrack({ x: to, y: faceY }, { move: popOpaque(), beat: pop }, { move: shrinkOpaque(), beat: outroSpan(c.ph, 0, 0.3) });
    const t = MOOD.ringStroke * u;
    pieces.push({
      id: "ring",
      kind: "shape",
      z: 4,
      fromMs: pop.startMs,
      toMs: c.toMs,
      track: { ...track, x: to === from ? [[pop.startMs, to]] : [[pop.startMs, from], [glide.startMs, from], [endOf(glide), to, "outQuint"]] },
      path: [...ellipsePath(0, 0, ringR), ...reversedPath(ellipsePath(0, 0, ringR - t))],
      fill: { colour: c.accent },
    });
  }
  pieces.push(...revealPieces(c, reveal, { id: "reveal", z: 3, x1: left, x2: left + inner, top: top + layout.tops[2]!, align: "center", enter: introSpan(c.ph, 0.84, 1) }));
  return { pieces, box: restBox(pieces, c.input.measure, c.ph, c.centre) };
}

// ─── quiz-poll-recommend-survey ────────────────────────────────────────────

/**
 * Recommend survey (S051): the question above a row of score cells. A cursor pops in below the row,
 * glides to the selected cell and presses it (the cell turns to the accent as it does); then each
 * cell's result appears beneath it, a short share bar and its readout. The cursor rests on its
 * cell through the hold.
 */
const SURVEY = { width: 800, padX: 48, padTop: 54, padBottom: 50, radius: 38, minHeight: 240, gap: 18, cell: 128, cellRadius: 24, label: 30, labelMin: 22, barGap: 22, bar: 12, readoutGap: 18, readout: 34, cursor: 52 } as const;

function recommendSurvey(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u } = c;
  const inner = (SURVEY.width - 2 * SURVEY.padX) * u;
  const left = c.centre.x - inner / 2;
  const n = c.answers.length;
  const cellW = n > 0 ? (inner - (n - 1) * SURVEY.gap * u) / n : inner;
  const question = questionBlock(c, inner);
  const readoutCap = c.title.capHeight * SURVEY.readout * u;
  const anyValue = c.answers.some((answer) => answer.percent);
  const rowH = n > 0 ? SURVEY.cell * u + (anyValue ? (SURVEY.barGap + SURVEY.bar + SURVEY.readoutGap) * u + readoutCap : 0) : 0;
  const reveal = revealLayout(c, inner, true);
  const layout = stack([
    { height: question.height, gap: 0 },
    { height: rowH, gap: 40 * u },
    { height: reveal.height, gap: 40 * u },
  ]);
  const box = frame(c, layout.total, { padTop: SURVEY.padTop, padBottom: SURVEY.padBottom, minHeight: SURVEY.minHeight });
  const top = box.contentTop;
  const pieces: Piece[] = [card(c, { width: SURVEY.width * u, height: box.height, centre: c.centre, radius: SURVEY.radius * u })];
  pieces.push(...blockPieces(c, question, { id: "question", z: 3, x1: left, x2: left + inner, top: top + layout.tops[0]!, align: "center", fill: c.ink, enter: introSpan(c.ph, 0.2, 0.42) }));
  const cellTop = top + layout.tops[1]!;
  const cellY = cellTop + (SURVEY.cell / 2) * u;
  const press = { start: at(c, 0.72), dip: at(c, 0.78), end: at(c, 0.88) };
  const cellX = (k: number) => left + cellW / 2 + k * (cellW + SURVEY.gap * u);
  c.answers.forEach((answer, k) => {
    const chosen = k === c.selected;
    const slot = answer.slot;
    const cc = { x: cellX(k), y: cellY };
    // The cell is opaque before its label fades in on it, and fades out after the label has gone.
    const cellTrack = moveTrack(cc, { move: fade(), beat: introSpan(c.ph, 0.2 + 0.05 * k, 0.32 + 0.05 * k) }, { move: fade(), beat: outroSpan(c.ph, 0.25, 0.5) });
    const onCell: Step = { move: fade(), beat: outroSpan(c.ph, 0, 0.25) };
    pieces.push(panel({ id: `cell${slot}`, z: 1, fromMs: c.fromMs, toMs: c.toMs, width: cellW, height: SURVEY.cell * u, radius: SURVEY.cellRadius * u, fill: c.neutral, track: chosen ? { ...cellTrack, colour: [[press.dip, c.neutral], [press.end, c.accent, "inOut"]] } : cellTrack }));
    const label = block(c, answer.label, c.body, SURVEY.label, cellW - 24 * u, { min: SURVEY.labelMin, lines: 2, lineHeight: 1.12 });
    const labelPieces = blockPieces(c, label, { id: `label${slot}`, z: 2, x1: cc.x - cellW / 2, x2: cc.x + cellW / 2, top: cellY - label.height / 2 + 0.05 * label.sizePx, align: "center", fill: c.ink, enter: introSpan(c.ph, 0.34 + 0.05 * k, 0.52 + 0.05 * k), exit: onCell, rise: 0 });
    for (const piece of labelPieces) if (chosen) piece.track = { ...piece.track, colour: [[press.dip, c.ink], [press.end, c.onAccent, "inOut"]] };
    pieces.push(...labelPieces);
    if (anyValue) {
      const x1 = cc.x - cellW / 2;
      const x2 = cc.x + cellW / 2;
      const barCy = cellTop + (SURVEY.cell + SURVEY.barGap + SURVEY.bar / 2) * u;
      const grow = introSpan(c.ph, 0.8, 1);
      pieces.push(...barPieces(c, { id: `bar${slot}`, z: 1, x1, x2, cy: barCy, thickness: SURVEY.bar * u, ratio: answer.ratio, fill: chosen ? c.accent : c.secondary, rtl: rtlOf(label), trackIn: introSpan(c.ph, 0.76, 0.9), grow }));
      pieces.push(...percentPieces(c, answer, { id: `pct${slot}`, z: 2, face: c.title, size: SURVEY.readout, x1, x2, baseline: barCy + (SURVEY.bar / 2 + SURVEY.readoutGap) * u + readoutCap, align: "center", rtl: false, fill: chosen ? c.accentInk : c.ink, enter: introSpan(c.ph, 0.8, 0.98), count: null }));
    }
  });
  if (c.selected >= 0) {
    const size = SURVEY.cursor * u;
    // The tip presses the cell's lower end side; the whole cursor stays on the cell, clear of the share bar.
    const target = { x: cellX(c.selected) + Math.max(0, cellW / 2 - 46 * u), y: cellY + 20 * u };
    const cardBottom = box.top + box.height;
    const cardRight = c.centre.x + (SURVEY.width / 2) * u;
    const start = { x: Math.min(cardRight - 40 * u, target.x + 130 * u), y: Math.min(cardBottom - size - 16 * u, target.y + 110 * u) };
    const pop = introSpan(c.ph, 0.42, 0.52);
    const glide = introSpan(c.ph, 0.5, 0.72);
    const exit = outroSpan(c.ph, 0, 0.3);
    const scale: Frames = [[pop.startMs, 0], [endOf(pop), 1, "outBack"], [press.start, 1], [press.dip, 0.86, "out"], [press.end, 1, "outBack"], [exit.startMs, 1], [endOf(exit), 0, "in"]];
    pieces.push({
      id: "cursor",
      kind: "shape",
      z: 5,
      fromMs: pop.startMs,
      toMs: c.toMs,
      track: {
        x: [[pop.startMs, start.x], [glide.startMs, start.x], [endOf(glide), target.x, "outQuint"]],
        y: [[pop.startMs, start.y], [glide.startMs, start.y], [endOf(glide), target.y, "outQuint"]],
        sx: scale,
        sy: scale,
      },
      path: cursorPath(size),
      fill: { colour: c.ink },
      stroke: { widthPx: size * 0.07, colour: c.panel },
    });
  }
  pieces.push(...revealPieces(c, reveal, { id: "reveal", z: 3, x1: left, x2: left + inner, top: top + layout.tops[2]!, align: "center", enter: introSpan(c.ph, 0.84, 1) }));
  return { pieces, box: restBox(pieces, c.input.measure, c.ph, c.centre) };
}

// ─── quiz-poll-audience-mood-meter ─────────────────────────────────────────

/**
 * Audience mood meter (S053): a semicircle dial, one solid zone per entered answer from the
 * comparison colour to the accent, wipes in; its needle swings to the selected answer's zone and
 * settles; the reveal line sits under the hub, and the answers with their shares list beneath, each
 * keyed by its zone's colour.
 */
const METER = { width: 760, padX: 52, padTop: 54, padBottom: 50, radius: 38, minHeight: 260, outer: 200, inner: 134, gapDeg: 2.5, hub: 22, row: 54, label: 32, labelMin: 24, dot: 9 } as const;

function audienceMoodMeter(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u } = c;
  const inner = (METER.width - 2 * METER.padX) * u;
  const left = c.centre.x - inner / 2;
  const right = left + inner;
  const n = c.answers.length;
  const question = questionBlock(c, inner, 48, 2);
  const outer = METER.outer * u;
  const hub = METER.hub * u;
  const dialH = outer + hub;
  const reveal = revealLayout(c, inner, true);
  const rows = c.answers.map((answer, k) => {
    const chosen = k === c.selected;
    const pctW = percentWidth(c, answer, c.title, METER.label);
    const reserve = pctW + (pctW > 0 ? 28 * u : 0);
    const label = block(c, answer.label, chosen ? c.bodyBold : c.body, METER.label, inner - 30 * u - reserve, { min: METER.labelMin });
    return { answer, k, chosen, pctW, reserve, label };
  });
  const listH = n > 0 ? c.body.capHeight * METER.label * u + (n - 1) * METER.row * u : 0;
  const layout = stack([
    { height: question.height, gap: 0 },
    { height: dialH, gap: 36 * u },
    { height: reveal.height, gap: 26 * u },
    { height: listH, gap: 40 * u },
  ]);
  const box = frame(c, layout.total, { padTop: METER.padTop, padBottom: METER.padBottom, minHeight: METER.minHeight });
  const top = box.contentTop;
  const pieces: Piece[] = [card(c, { width: METER.width * u, height: box.height, centre: c.centre, radius: METER.radius * u })];
  pieces.push(...blockPieces(c, question, { id: "question", z: 3, x1: left, x2: right, top: top + layout.tops[0]!, align: "center", fill: c.ink, enter: introSpan(c.ph, 0.2, 0.42) }));
  const pivot = { x: c.centre.x, y: top + layout.tops[1]! + outer };
  const dialBox = { x1: pivot.x - outer - 2 * u, y1: pivot.y - outer - 2 * u, x2: pivot.x + outer + 2 * u, y2: pivot.y + 2 * u };
  const wipe = wipeClip(dialBox, "left", introSpan(c.ph, 0.16, 0.5), outroSpan(c.ph, 0, 0.45));
  const spans = wedgeSpans(Math.max(1, n), 180, 360, n > 1 ? METER.gapDeg : 0);
  // From the comparison colour to the accent through their tints (a straight RGB mix of the two turns muddy).
  const zoneColour = (k: number) => {
    if (n <= 1) return n === 1 ? c.accent : c.neutral;
    const t = k / (n - 1);
    if (t === 0.5) return neutralTrack(c.panel, c.ink, 0.2);
    return t < 0.5 ? mixColour(c.secondary, c.panel, t * 1.1) : mixColour(c.accent, c.panel, (1 - t) * 1.1);
  };
  spans.forEach((span, k) => {
    pieces.push({ id: `zone${k + 1}`, kind: "shape", z: 1, fromMs: c.fromMs, toMs: c.toMs, track: still(c, pivot), clip: wipe, path: arcBandPath(0, 0, outer, METER.inner * u, span.startDeg, span.endDeg), fill: { colour: zoneColour(k) } });
  });
  const needleIn = introSpan(c.ph, 0.42, 0.52);
  const needleOut = outroSpan(c.ph, 0, 0.35);
  let rz: Frames = [[c.fromMs, 180]];
  if (c.selected >= 0) {
    const span = spans[c.selected]!;
    const target = (span.startDeg + span.endDeg) / 2;
    const swing = introSpan(c.ph, 0.5, 0.86);
    rz = [[swing.startMs, 180], [endOf(swing), target + Math.min(8, (target - 180) * 0.1), "out"], [at(c, 0.96), target, "inOut"]];
  }
  pieces.push({
    id: "needle",
    kind: "shape",
    z: 2,
    fromMs: c.fromMs,
    toMs: c.toMs,
    track: { ...still(c, pivot), rz, o: fadeFrames(needleIn, needleOut) },
    path: c.selected >= 0 ? needlePath(METER.inner * u - 18 * u, 16 * u, hub) : ellipsePath(0, 0, hub),
    fill: { colour: c.ink },
  });
  pieces.push(...revealPieces(c, reveal, { id: "reveal", z: 3, x1: left, x2: right, top: top + layout.tops[2]!, align: "center", enter: introSpan(c.ph, 0.82, 1) }));
  const listTop = top + layout.tops[3]!;
  const cap = c.body.capHeight * METER.label * u;
  for (const row of rows) {
    const { k, answer } = row;
    const slot = answer.slot;
    const baseline = listTop + cap + k * METER.row * u;
    const rtl = rtlOf(row.label);
    const enter = introSpan(c.ph, 0.56 + 0.08 * k, Math.min(1, 0.78 + 0.07 * k));
    const dotX = rtl ? right - METER.dot * u : left + METER.dot * u;
    pieces.push({ id: `dot${slot}`, kind: "shape", z: 3, fromMs: c.fromMs, toMs: c.toMs, track: moveTrack({ x: dotX, y: baseline - cap / 2 }, { move: popOpaque(), beat: enter }, { move: shrinkOpaque(), beat: outroSpan(c.ph, 0, 0.35) }), path: ellipsePath(0, 0, METER.dot * u), fill: { colour: zoneColour(k) } });
    const x1 = rtl ? left + row.reserve : left + 30 * u;
    const x2 = rtl ? right - 30 * u : right - row.reserve;
    pieces.push(...blockPieces(c, row.label, { id: `label${slot}`, z: 3, x1, x2, top: baseline - capOf(row.label), align: "start", fill: c.ink, enter, rise: 8 }));
    pieces.push(...percentPieces(c, answer, { id: `pct${slot}`, z: 3, face: c.title, size: METER.label, x1: left, x2: right, baseline, align: "end", rtl, fill: row.chosen ? c.accentInk : c.ink, enter, count: null }));
  }
  return { pieces, box: restBox(pieces, c.input.measure, c.ph, c.centre) };
}

// ─── quiz-poll-question-and-answer ─────────────────────────────────────────

/**
 * Question and answer (S075): an accent question sticker with a "?" badge enters, then the answer
 * panel unrolls from under it (scaled from its top edge, fully opaque). The panel features the
 * selected answer (reveal caption, large label, readout and bar); the remaining entered answers sit
 * in compact rows beneath a hairline.
 */
const QA = { width: 780, padX: 40, padY: 34, radius: 34, badge: 32, badgeGap: 22, question: 44, panelPadX: 44, panelPadTop: 44, panelPadBottom: 44, featured: 44, featuredMin: 30, bar: 18, compact: 30, row: 52, dot: 8 } as const;

function questionAndAnswer(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u } = c;
  const width = QA.width * u;
  const left = c.centre.x - width / 2;
  const right = left + width;
  const badgeR = QA.badge * u;
  const qX1 = left + QA.padX * u + 2 * badgeR + QA.badgeGap * u;
  const qX2 = right - QA.padX * u;
  const question = questionBlock(c, qX2 - qX1, QA.question, 3);
  const qRtl = rtlOf(question);
  const stickerH = Math.max(2 * badgeR, question.height) + 2 * QA.padY * u;

  // Panel content: reveal caption, featured answer, hairline, compact rows.
  const pX1 = left + QA.panelPadX * u;
  const pX2 = right - QA.panelPadX * u;
  const pInner = pX2 - pX1;
  const featured = c.selected >= 0 ? c.answers[c.selected]! : null;
  const compact = c.answers.filter((_, index) => index !== c.selected);
  const caption = revealLayout(c, pInner, false, 28);
  const fPctW = featured ? percentWidth(c, featured, c.title, QA.featured) : 0;
  const fLabel = featured ? block(c, featured.label, c.title, QA.featured, pInner - fPctW - (fPctW > 0 ? 28 * u : 0), { min: QA.featuredMin, lines: 2, lineHeight: 1.12 }) : null;
  const fBarH = featured?.percent ? (22 + QA.bar) * u : 0;
  const featuredH = fLabel ? fLabel.height + fBarH : 0;
  const compactCap = c.body.capHeight * QA.compact * u;
  const compactH = compact.length > 0 ? compactCap + (compact.length - 1) * QA.row * u : 0;
  const ruleH = featuredH > 0 && compactH > 0 ? 2 * u : 0;
  const inside = stack([
    { height: caption.height, gap: 0 },
    { height: featuredH, gap: 18 * u },
    { height: ruleH, gap: 30 * u },
    { height: compactH, gap: 30 * u },
  ]);
  const overlap = QA.radius * u;
  const panelH = inside.total > 0 ? overlap + (QA.panelPadTop + QA.panelPadBottom) * u + inside.total : 0;
  const total = stickerH + (panelH > 0 ? panelH - overlap : 0);
  const top = c.centre.y - total / 2;
  const sc = { x: c.centre.x, y: top + stickerH / 2 };
  const pieces: Piece[] = [];

  const stickerIn = introSpan(c.ph, 0, 0.36);
  const stickerOut = outroSpan(c.ph, 0.7, 1);
  pieces.push(panel({ id: "sticker", z: 2, fromMs: c.fromMs, toMs: c.toMs, width, height: stickerH, radius: QA.radius * u, fill: c.accent, track: moveTrack(sc, { move: rise(30 * u), beat: stickerIn }, { move: combine(shrink(0.95), fade()), beat: stickerOut }) }));
  const stickerTextExit: Step = { move: fade(), beat: outroSpan(c.ph, 0, 0.4) };
  const badgeC = { x: qRtl ? right - QA.padX * u - badgeR : left + QA.padX * u + badgeR, y: sc.y };
  const badgeTrack = moveTrack(badgeC, { move: popOpaque(), beat: introSpan(c.ph, 0.24, 0.5) }, { move: shrinkOpaque(), beat: outroSpan(c.ph, 0.2, 0.55) });
  pieces.push({ id: "badge", kind: "shape", z: 3, fromMs: c.fromMs, toMs: c.toMs, track: badgeTrack, path: ellipsePath(0, 0, badgeR), fill: { colour: c.panel } });
  const mark = block(c, "?", c.title, 40, 2 * badgeR);
  pieces.push(blockTextPiece(mark, { id: "badge:mark", z: 4, fromMs: c.fromMs, toMs: c.toMs, text: "?", fill: c.accentInk, anchor: "baseline-center", track: badgeTrack, origin: originFor(badgeC, { x: badgeC.x, y: badgeC.y + capOf(mark) / 2 }), language: c.input.language }));
  const textX1 = qRtl ? left + QA.padX * u : qX1;
  const textX2 = qRtl ? right - QA.padX * u - 2 * badgeR - QA.badgeGap * u : qX2;
  pieces.push(...blockPieces(c, question, { id: "question", z: 3, x1: textX1, x2: textX2, top: sc.y - question.height / 2 + 0.05 * question.sizePx, align: "start", fill: c.onAccent, enter: introSpan(c.ph, 0.22, 0.48), exit: stickerTextExit }));

  if (panelH > 0) {
    const panelTop = top + stickerH - overlap;
    const pc = { x: c.centre.x, y: panelTop + panelH / 2 };
    const unroll = introSpan(c.ph, 0.34, 0.66);
    const rollUp = outroSpan(c.ph, 0.4, 0.7);
    const sy: Frames = [[unroll.startMs, 0], [endOf(unroll), 1, "outQuint"], [rollUp.startMs, 1], [endOf(rollUp), 0, "in"]];
    pieces.push({
      ...panel({ id: "panel", z: 0, fromMs: unroll.startMs, toMs: c.toMs, width, height: panelH, radius: QA.radius * u, fill: c.panel, shadow: softShadow(c.u), track: { ...still(c, { x: pc.x, y: panelTop }), sy } }),
      origin: originFor({ x: pc.x, y: panelTop }, pc),
    });
    const contentTop = panelTop + overlap + QA.panelPadTop * u;
    const exit: Step = { move: combine(sink(8 * u), fade()), beat: outroSpan(c.ph, 0, 0.4) };
    pieces.push(...revealPieces(c, caption, { id: "reveal", z: 1, x1: pX1, x2: pX2, top: contentTop + inside.tops[0]!, align: "start", enter: introSpan(c.ph, 0.6, 0.8), exit }));
    if (featured && fLabel) {
      const fTop = contentTop + inside.tops[1]!;
      const rtl = rtlOf(fLabel);
      const reserve = fPctW + (fPctW > 0 ? 28 * u : 0);
      pieces.push(...blockPieces(c, fLabel, { id: `label${featured.slot}`, z: 1, x1: rtl ? pX1 + reserve : pX1, x2: rtl ? pX2 : pX2 - reserve, top: fTop, align: "start", fill: c.ink, enter: introSpan(c.ph, 0.64, 0.86), exit }));
      const grow = introSpan(c.ph, 0.7, 1);
      pieces.push(...percentPieces(c, featured, { id: `pct${featured.slot}`, z: 1, face: c.title, size: QA.featured, x1: pX1, x2: pX2, baseline: fTop + capOf(fLabel), align: "end", rtl, fill: c.accentInk, enter: { startMs: grow.startMs, durMs: grow.durMs * 0.4 }, count: grow, exit }));
      if (featured.percent) {
        pieces.push(...barPieces(c, { id: `bar${featured.slot}`, z: 1, x1: pX1, x2: pX2, cy: fTop + fLabel.height + (22 + QA.bar / 2) * u, thickness: QA.bar * u, ratio: featured.ratio, fill: c.accent, rtl, trackIn: introSpan(c.ph, 0.66, 0.84), grow, trackExit: exit.beat, shrink: outroSpan(c.ph, 0, 0.35) }));
      }
    }
    if (ruleH > 0) {
      pieces.push(panel({ id: "rule", z: 1, fromMs: c.fromMs, toMs: c.toMs, width: pInner, height: ruleH, radius: ruleH / 2, fill: c.neutral, track: moveTrack({ x: c.centre.x, y: contentTop + inside.tops[2]! + ruleH / 2 }, { move: fade(), beat: introSpan(c.ph, 0.7, 0.86) }, { move: fade(), beat: exit.beat }) }));
    }
    const listTop = contentTop + inside.tops[3]!;
    compact.forEach((answer, k) => {
      const slot = answer.slot;
      const baseline = listTop + compactCap + k * QA.row * u;
      const pctW = percentWidth(c, answer, c.bodyBold, QA.compact);
      const reserve = pctW + (pctW > 0 ? 24 * u : 0);
      const label = block(c, answer.label, c.body, QA.compact, pInner - 28 * u - reserve, { min: 24 });
      const rtl = rtlOf(label);
      const enter = introSpan(c.ph, Math.min(0.8, 0.7 + 0.05 * k), Math.min(1, 0.9 + 0.04 * k));
      pieces.push({ id: `dot${slot}`, kind: "shape", z: 1, fromMs: c.fromMs, toMs: c.toMs, track: moveTrack({ x: rtl ? pX2 - QA.dot * u : pX1 + QA.dot * u, y: baseline - compactCap / 2 }, { move: popOpaque(), beat: enter }, { move: shrinkOpaque(), beat: outroSpan(c.ph, 0, 0.35) }), path: ellipsePath(0, 0, QA.dot * u), fill: { colour: c.secondary } });
      pieces.push(...blockPieces(c, label, { id: `label${slot}`, z: 1, x1: rtl ? pX1 + reserve : pX1 + 28 * u, x2: rtl ? pX2 - 28 * u : pX2 - reserve, top: baseline - capOf(label), align: "start", fill: c.ink, enter, exit, rise: 8 }));
      pieces.push(...percentPieces(c, answer, { id: `pct${slot}`, z: 1, face: c.bodyBold, size: QA.compact, x1: pX1, x2: pX2, baseline, align: "end", rtl, fill: c.muted, enter, count: null, exit }));
    });
  }
  return { pieces, box: restBox(pieces, c.input.measure, c.ph, c.centre) };
}

// ─── quiz-poll-send-a-question-bar ─────────────────────────────────────────

/**
 * Send a question bar (S098): a question-entry bar opens from its send tile (the tile pops in), the
 * question and a small reveal caption sit inside it, and answer rows unroll beneath it, each with
 * a lettered chip. The selected row's chip is the accent and a tint marker wipes behind its label.
 */
const SEND = { width: 800, padX: 36, padY: 30, radius: 32, minHeight: 124, tile: 80, tileRadius: 24, tileGap: 24, question: 42, questionMin: 30, caption: 26, rowWidth: 760, row: 80, rowRadius: 26, rowGap: 14, firstGap: 18, chip: 22, label: 32, labelMin: 24, padRow: 22 } as const;

function sendAQuestionBar(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u } = c;
  const width = SEND.width * u;
  const left = c.centre.x - width / 2;
  const right = left + width;
  const tile = SEND.tile * u;
  const textX1 = left + SEND.padX * u;
  const textX2 = right - SEND.padX * u - tile - SEND.tileGap * u;
  const question = questionBlock(c, textX2 - textX1, SEND.question, 3);
  const caption = revealLayout(c, textX2 - textX1, false, SEND.caption);
  const inside = stack([{ height: question.height, gap: 0 }, { height: caption.height, gap: 18 * u }]);
  const barH = Math.max(SEND.minHeight * u, tile + 2 * SEND.padY * u, inside.total + 2 * SEND.padY * u);
  const n = c.answers.length;
  const rowsH = n > 0 ? SEND.firstGap * u + n * SEND.row * u + (n - 1) * SEND.rowGap * u : 0;
  const total = barH + rowsH;
  const top = c.centre.y - total / 2;
  const bc = { x: c.centre.x, y: top + barH / 2 };
  const pieces: Piece[] = [];

  // The bar opens leftwards from its send tile, fading in, and leaves last.
  const open = introSpan(c.ph, 0, 0.42);
  const close = outroSpan(c.ph, 0.6, 1);
  const pivot = { x: right - SEND.padX * u - tile / 2, y: bc.y };
  pieces.push({
    ...panel({
      id: "bar",
      z: 0,
      fromMs: c.fromMs,
      toMs: c.toMs,
      width,
      height: barH,
      radius: SEND.radius * u,
      fill: c.panel,
      shadow: softShadow(u),
      track: {
        ...still(c, pivot),
        sx: [[open.startMs, 0.35], [endOf(open), 1, "outQuint"], [close.startMs, 1], [endOf(close), 0.94, "in"]],
        sy: [[close.startMs, 1], [endOf(close), 0.94, "in"]],
        o: [[open.startMs, 0], [open.startMs + open.durMs * 0.35, 1], [close.startMs, 1], [endOf(close), 0]],
      },
    }),
    origin: originFor(pivot, bc),
  });
  const tileTrack = moveTrack(pivot, { move: popOpaque(), beat: introSpan(c.ph, 0.3, 0.56) }, { move: shrinkOpaque(), beat: outroSpan(c.ph, 0.2, 0.5) });
  pieces.push({ id: "tile", kind: "shape", z: 1, fromMs: c.fromMs, toMs: c.toMs, track: tileTrack, path: roundedRectPath(-tile / 2, -tile / 2, tile, tile, SEND.tileRadius * u), fill: { colour: c.accent } });
  pieces.push({ id: "tile:arrow", kind: "shape", z: 2, fromMs: c.fromMs, toMs: c.toMs, track: tileTrack, path: icon("arrow-up", tile * 0.46).body, fill: { colour: c.onAccent } });
  const textExit: Step = { move: fade(), beat: outroSpan(c.ph, 0, 0.35) };
  const contentTop = bc.y - inside.total / 2;
  pieces.push(...blockPieces(c, question, { id: "question", z: 1, x1: textX1, x2: textX2, top: contentTop + inside.tops[0]!, align: "start", fill: c.ink, enter: introSpan(c.ph, 0.3, 0.56), exit: textExit }));
  pieces.push(...revealPieces(c, caption, { id: "reveal", z: 1, x1: textX1, x2: textX2, top: contentTop + inside.tops[1]!, align: "start", enter: introSpan(c.ph, 0.84, 1), exit: textExit }));

  const rowW = SEND.rowWidth * u;
  const rowLeft = c.centre.x - rowW / 2;
  const rowRight = rowLeft + rowW;
  const chipR = SEND.chip * u;
  c.answers.forEach((answer, i) => {
    const chosen = i === c.selected;
    const slot = answer.slot;
    const rowTop = top + barH + SEND.firstGap * u + i * (SEND.row + SEND.rowGap) * u;
    const rc = { x: c.centre.x, y: rowTop + (SEND.row / 2) * u };
    // Unrolls from its top edge, fully opaque (it sits in the bar's shadow, so it never fades), and rolls back up.
    const unroll = introSpan(c.ph, 0.3 + 0.08 * i, 0.54 + 0.08 * i);
    const rollUp = outroSpan(c.ph, 0.3, 0.58);
    const sy: Frames = [[unroll.startMs, 0], [endOf(unroll), 1, "outQuint"], [rollUp.startMs, 1], [endOf(rollUp), 0, "in"]];
    pieces.push({
      ...panel({ id: `row${slot}`, z: 1, fromMs: unroll.startMs, toMs: c.toMs, width: rowW, height: SEND.row * u, radius: SEND.rowRadius * u, fill: c.panel, track: { ...still(c, { x: rc.x, y: rowTop }), sy } }),
      origin: originFor({ x: rc.x, y: rowTop }, rc),
    });
    const textIn = introSpan(c.ph, 0.46 + 0.08 * i, 0.68 + 0.08 * i);
    const exit: Step = { move: fade(), beat: outroSpan(c.ph, 0, 0.3) };
    const pctW = percentWidth(c, answer, c.title, SEND.label);
    const reserve = pctW + (pctW > 0 ? 24 * u : 0);
    const label = block(c, answer.label, chosen ? c.bodyBold : c.body, SEND.label, rowW - (2 * SEND.padRow + 2 * SEND.chip + 18) * u - reserve, { min: SEND.labelMin });
    const rtl = rtlOf(label);
    const chipC = { x: rtl ? rowRight - (SEND.padRow + SEND.chip) * u : rowLeft + (SEND.padRow + SEND.chip) * u, y: rc.y };
    const chipFill = chosen ? c.accent : c.secondary;
    const chipTrack = moveTrack(chipC, { move: popOpaque(), beat: textIn }, { move: shrinkOpaque(), beat: exit.beat });
    pieces.push({ id: `chip${slot}`, kind: "shape", z: 3, fromMs: c.fromMs, toMs: c.toMs, track: chipTrack, path: ellipsePath(0, 0, chipR), fill: { colour: chipFill } });
    const letter = block(c, LETTERS[slot - 1]!, c.title, 24, 2 * chipR);
    pieces.push(blockTextPiece(letter, { id: `chip${slot}:letter`, z: 4, fromMs: c.fromMs, toMs: c.toMs, text: letter.lines[0]!.text, fill: contrastText(chipFill), anchor: "baseline-center", track: chipTrack, origin: originFor(chipC, { x: chipC.x, y: chipC.y + capOf(letter) / 2 }), language: c.input.language }));
    const cap = c.body.capHeight * SEND.label * u;
    const baseline = rc.y + cap / 2;
    const lx1 = rtl ? rowLeft + SEND.padRow * u + reserve : rowLeft + (SEND.padRow + 2 * SEND.chip + 18) * u;
    const lx2 = rtl ? rowRight - (SEND.padRow + 2 * SEND.chip + 18) * u : rowRight - SEND.padRow * u - reserve;
    pieces.push(...blockPieces(c, label, { id: `label${slot}`, z: 4, x1: lx1, x2: lx2, top: baseline - capOf(label), align: "start", fill: c.ink, enter: textIn, exit, rise: 8 }));
    pieces.push(...percentPieces(c, answer, { id: `pct${slot}`, z: 4, face: c.title, size: SEND.label, x1: rowLeft + SEND.padRow * u, x2: rowRight - SEND.padRow * u, baseline, align: "end", rtl, fill: chosen ? c.accentInk : c.ink, enter: textIn, count: null, exit }));
    if (chosen && label.lines.length > 0) {
      // The marker: an opaque tint behind the label, wiped in from the label's start.
      const line = label.lines[0]!;
      const lineX = lineAnchor(line, "start", lx1, lx2).x;
      const padX = 12 * u;
      const markH = cap + 26 * u;
      const mx1 = lineX - padX;
      const mx2 = lineX + line.width + padX;
      const markBox = { x1: mx1, y1: rc.y - markH / 2, x2: mx2, y2: rc.y + markH / 2 };
      pieces.push({
        id: "marker",
        kind: "shape",
        z: 2,
        fromMs: c.fromMs,
        toMs: c.toMs,
        track: still(c, { x: (mx1 + mx2) / 2, y: rc.y }),
        clip: wipeClip(markBox, rtl ? "right" : "left", introSpan(c.ph, 0.8, 1), outroSpan(c.ph, 0, 0.3)),
        path: roundedRectPath(-(mx2 - mx1) / 2, -markH / 2, mx2 - mx1, markH, 12 * u),
        fill: { colour: mixColour(c.accent, c.panel, 0.74) },
      });
    }
  });
  return { pieces, box: restBox(pieces, c.input.measure, c.ph, c.centre) };
}

// ─── quiz-poll-four-choice-quiz ────────────────────────────────────────────

/**
 * Four choice quiz (S099): one question above a grid of lettered answer tiles that enter at
 * staggered starts, each with its share. The selected tile turns to the accent (its chip, label
 * and share turning with it), then the reveal statement appears with a check.
 */
const QUIZ = { width: 820, padX: 48, padTop: 54, padBottom: 50, radius: 38, minHeight: 240, gap: 20, tile: 124, tileRadius: 26, chip: 24, label: 30, labelMin: 22, readout: 26, padTile: 22, check: 20 } as const;

function fourChoiceQuiz(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u } = c;
  const inner = (QUIZ.width - 2 * QUIZ.padX) * u;
  const left = c.centre.x - inner / 2;
  const n = c.answers.length;
  const cols = n >= 2 ? 2 : 1;
  const tileW = cols === 2 ? (inner - QUIZ.gap * u) / 2 : inner;
  const tileH = QUIZ.tile * u;
  const question = questionBlock(c, inner);
  const gridRows = Math.ceil(n / 2);
  const gridH = gridRows > 0 ? gridRows * tileH + (gridRows - 1) * QUIZ.gap * u : 0;
  const reveal = revealLayout(c, inner - (2 * QUIZ.check + 14) * u, false, 32);
  const revealH = reveal.height > 0 ? Math.max(reveal.height, 2 * QUIZ.check * u) : 0;
  const layout = stack([
    { height: question.height, gap: 0 },
    { height: gridH, gap: 40 * u },
    { height: revealH, gap: 36 * u },
  ]);
  const box = frame(c, layout.total, { padTop: QUIZ.padTop, padBottom: QUIZ.padBottom, minHeight: QUIZ.minHeight });
  const top = box.contentTop;
  const pieces: Piece[] = [card(c, { width: QUIZ.width * u, height: box.height, centre: c.centre, radius: QUIZ.radius * u })];
  pieces.push(...blockPieces(c, question, { id: "question", z: 3, x1: left, x2: left + inner, top: top + layout.tops[0]!, align: "center", fill: c.ink, enter: introSpan(c.ph, 0.2, 0.42) }));
  const turn = { start: at(c, 0.72), end: at(c, 0.86) };
  const chipR = QUIZ.chip * u;
  c.answers.forEach((answer, k) => {
    const chosen = k === c.selected;
    const slot = answer.slot;
    const lone = cols === 1 || (k === n - 1 && n % 2 === 1);
    const tx = lone ? c.centre.x : left + tileW / 2 + (k % 2) * (tileW + QUIZ.gap * u);
    const ty = top + layout.tops[1]! + Math.floor(k / 2) * (tileH + QUIZ.gap * u) + tileH / 2;
    const tileIn = introSpan(c.ph, 0.2 + 0.07 * k, 0.4 + 0.07 * k);
    const textIn = introSpan(c.ph, 0.32 + 0.07 * k, 0.54 + 0.07 * k);
    const colour = (from: string, to: string) => (chosen ? { colour: [[turn.start, from], [turn.end, to, "inOut"]] as const } : {});
    pieces.push(panel({ id: `tile${slot}`, z: 1, fromMs: c.fromMs, toMs: c.toMs, width: tileW, height: tileH, radius: QUIZ.tileRadius * u, fill: c.neutral, track: { ...moveTrack({ x: tx, y: ty }, { move: { ...rise(16 * u), fadeShare: 0.6 }, beat: tileIn }, { move: fade(), beat: outroSpan(c.ph, 0.25, 0.5) }), ...colour(c.neutral, c.accent) } }));
    const onTile: Step = { move: fade(), beat: outroSpan(c.ph, 0, 0.25) };
    const textW = tileW - (2 * QUIZ.padTile + 2 * QUIZ.chip + 16) * u;
    const label = block(c, answer.label, c.body, QUIZ.label, textW, { min: QUIZ.labelMin, lines: 2, lineHeight: 1.12 });
    const rtl = rtlOf(label);
    const chipC = { x: rtl ? tx + tileW / 2 - (QUIZ.padTile + QUIZ.chip) * u : tx - tileW / 2 + (QUIZ.padTile + QUIZ.chip) * u, y: ty };
    const chipTrack: Track = { ...moveTrack(chipC, { move: popOpaque(), beat: textIn }, { move: shrinkOpaque(), beat: outroSpan(c.ph, 0, 0.35) }), ...colour(c.secondary, c.panel) };
    pieces.push({ id: `chip${slot}`, kind: "shape", z: 2, fromMs: c.fromMs, toMs: c.toMs, track: chipTrack, path: ellipsePath(0, 0, chipR), fill: { colour: c.secondary } });
    const letter = block(c, LETTERS[slot - 1]!, c.title, 26, 2 * chipR);
    pieces.push(blockTextPiece(letter, { id: `chip${slot}:letter`, z: 3, fromMs: c.fromMs, toMs: c.toMs, text: letter.lines[0]!.text, fill: c.onSecondary, anchor: "baseline-center", track: { ...moveTrack(chipC, { move: popOpaque(), beat: textIn }, { move: shrinkOpaque(), beat: outroSpan(c.ph, 0, 0.35) }), ...colour(c.onSecondary, c.accentInk) }, origin: originFor(chipC, { x: chipC.x, y: chipC.y + capOf(letter) / 2 }), language: c.input.language }));
    const x1 = rtl ? tx - tileW / 2 + QUIZ.padTile * u : chipC.x + chipR + 16 * u;
    const x2 = rtl ? chipC.x - chipR - 16 * u : tx + tileW / 2 - QUIZ.padTile * u;
    const readoutCap = answer.percent ? c.title.capHeight * QUIZ.readout * u : 0;
    const stackH = label.height + (readoutCap > 0 ? (label.height > 0 ? 12 * u : 0) + readoutCap : 0);
    const textTop = ty - stackH / 2 + 0.04 * label.sizePx;
    const labelPieces = blockPieces(c, label, { id: `label${slot}`, z: 2, x1, x2, top: textTop, align: "start", fill: c.ink, enter: textIn, exit: onTile, rise: 0 });
    for (const piece of labelPieces) if (chosen) piece.track = { ...piece.track, ...colour(c.ink, c.onAccent) };
    pieces.push(...labelPieces);
    if (readoutCap > 0) {
      const baseline = textTop + (label.height > 0 ? label.height + 12 * u : 0) + readoutCap;
      const readout = percentPieces(c, answer, { id: `pct${slot}`, z: 2, face: c.title, size: QUIZ.readout, x1, x2, baseline, align: "start", rtl, fill: c.muted, enter: introSpan(c.ph, 0.4 + 0.07 * k, 0.62 + 0.07 * k), count: null, exit: onTile });
      for (const piece of readout) if (chosen) piece.track = { ...piece.track, ...colour(c.muted, c.onAccent) };
      pieces.push(...readout);
    }
  });
  if (revealH > 0) {
    const rowTop = top + layout.tops[2]!;
    const checkD = 2 * QUIZ.check * u;
    const totalW = checkD + 14 * u + reveal.width;
    const rtl = rtlOf(reveal.reveal);
    const startX = c.centre.x - totalW / 2;
    const cy = rowTop + revealH / 2;
    pieces.push(...checkBadge(c, { id: "check", z: 3, centre: { x: rtl ? startX + totalW - QUIZ.check * u : startX + QUIZ.check * u, y: cy }, radius: QUIZ.check * u, beat: introSpan(c.ph, 0.84, 1), exit: outroSpan(c.ph, 0, 0.35) }));
    const textX1 = rtl ? startX : startX + checkD + 14 * u;
    pieces.push(...revealPieces(c, reveal, { id: "reveal", z: 3, x1: textX1, x2: textX1 + reveal.width, top: cy - reveal.cap / 2, align: "start", enter: introSpan(c.ph, 0.84, 1), revealFill: c.ink }));
  }
  return { pieces, box: restBox(pieces, c.input.measure, c.ph, c.centre) };
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "quiz-poll-audience-vote": audienceVote,
  "quiz-poll-yes-or-no-poll": yesOrNoPoll,
  "quiz-poll-mood-scale-sticker": moodScaleSticker,
  "quiz-poll-recommend-survey": recommendSurvey,
  "quiz-poll-audience-mood-meter": audienceMoodMeter,
  "quiz-poll-question-and-answer": questionAndAnswer,
  "quiz-poll-send-a-question-bar": sendAQuestionBar,
  "quiz-poll-four-choice-quiz": fourChoiceQuiz,
  "quiz-poll-audience-poll-results": audiencePollResults,
};

export const quizPollProgram: GraphicProgram = {
  family: "quiz-poll",
  build: (input) => (VARIANTS[input.variant] ?? audiencePollResults)(input),
};
