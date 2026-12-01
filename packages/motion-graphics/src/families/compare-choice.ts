import {
  type Clip,
  type ColourFrames,
  type Ease,
  ellipsePath,
  type Frames,
  type Measure,
  type PathCmd,
  type Piece,
  polygonPath,
  polylinePath,
  roundedRectPath,
  type Shadow,
  type ShapePiece,
  type TextPiece,
  type Track,
} from "@narriflow/caption-scene";
import { captionTextDirection } from "@narriflow/validators";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  type Beat,
  blockTextPiece,
  capsulePath,
  combine,
  contrastRatio,
  contrastText,
  fade,
  fadeFrames,
  fadeScale,
  type GraphicFace,
  graphicFace,
  icon,
  introSpan,
  mirrorPieces,
  mixColour,
  type Move,
  moveTrack,
  mutedText,
  originFor,
  outroSpan,
  panel,
  type Phases,
  phases,
  popOpaque,
  restBox,
  reversedPath,
  rise,
  roundedPolygonPath,
  sequentialFades,
  shrink,
  shrinkOpaque,
  sink,
  softShadow,
  type Step,
  type TextBlock,
  textBlock,
  wholeWordBlock,
  wipeClip,
} from "../kit";

/**
 * compare-choice: two approaches, costs or statements set side by side, with an optional third
 * choice and a verdict (families.md §26).
 *
 * - `pros-and-cons`: one card, two reason columns opening away from a drawn centre divider under a
 *   minus and a plus disc; paired detail lines wipe in, a tinted verdict bar closes the card.
 * - `two-options`: two cards on a hard slab shadow slide apart from the centre around an arrow chip;
 *   each card carries a coloured label tag, a large value and its detail.
 * - `reveal-the-difference`: one shared comparison panel; a handle divider sweeps in from the right
 *   edge, uncovering the second choice's tint and text, and settles at the midpoint.
 * - `time-or-money`: a balance with a light and a heavy weight rocks once towards the second choice
 *   and settles tilted; both values wipe up beneath its pans; the verdict sits above the beam.
 * - `switch-the-approach`: a large switch between the two labels; its thumb travels from the first
 *   to the second, the track turns from the comparison colour to the accent, the cross on the thumb
 *   becomes a tick and the second label takes the accent before the verdict pops.
 * - `pick-one`: three option tiles spread out of one stack into a row; once every label reads, the
 *   second (selected) tile lifts and fills with the accent.
 * - `price-and-payoff`: two hanging price tags swing in on their holes and settle leaning inward;
 *   values appear on them and the verdict badge expands in the gap between the tags.
 * - `replace-this-habit`: the old approach arrives, is struck through once and dims, then gives way
 *   to a larger replacement with a tick, and the verdict.
 * - `cheap-or-expensive`: two slim price cards slide in from opposite sides, coloured bands wipe
 *   down, values rise into place and a verdict chip expands across the gap at their feet.
 *
 * Choice 2 is the preferred one everywhere (after, new, the selected tile, the side the beam dips
 * to). A choice is present when any of its three slots is filled; a choice with a value or detail
 * but no label is captioned "Option N". The two-choice layouts keep both choices' structure even when
 * empty (a vector empty state) and add a compact third row only when choice 3 is present; Pick one
 * adds its third tile the same way. The title and verdict show wherever they are filled. A layout is
 * built left to right and reflected whole for a right-to-left title (`mirrorPieces`).
 *
 * No two partly transparent pieces ever overlap: text fades only on an opaque card or plate (the
 * lines of one block in turn), every piece crossing an edge or another shape moves at full opacity
 * (scale pops, clip wipes), free-standing cards use opaque slab shadows, and exits run text, then
 * plates, then the card. Every reveal ends inside the intro, so the reading hold is still.
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1).
 */

type Pt = { readonly x: number; readonly y: number };
type HAlign = "left" | "center" | "right";
type F = [number, number, Ease?][];

interface Choice {
  readonly n: 1 | 2 | 3;
  readonly label: string;
  readonly value: string;
  readonly detail: string;
  readonly present: boolean;
}

interface Ctx {
  readonly input: GraphicBuildInput;
  readonly u: number;
  readonly measure: Measure;
  readonly ph: Phases;
  readonly centre: Pt;
  readonly language: string | null;
  readonly panel: string;
  readonly ink: string;
  readonly accent: string;
  readonly secondary: string;
  /** Secondary text on the panel. */
  readonly muted: string;
  /** A quiet rule or strip on the panel. */
  readonly track: string;
  /** The title font slot, bold: titles and values. */
  readonly title: GraphicFace;
  readonly body: GraphicFace;
  readonly bodyBold: GraphicFace;
  readonly heading: string;
  readonly verdict: string;
  readonly choices: readonly [Choice, Choice, Choice];
  readonly rtl: boolean;
  /** Text leaves first (sinking, lines of a block in turn), then plates, then the card. */
  readonly textOut: Step;
  readonly plateOut: Beat;
  readonly cardOut: Beat;
}

const TIMING = { introMs: 800, outroMs: 300 } as const;

function context(input: GraphicBuildInput): Ctx {
  const { u, colours, fields } = input;
  const ph = phases(input.fromMs, input.toMs, TIMING);
  const text = (key: string) => fields[key]?.text ?? "";
  const filled = (value: string) => value.trim() !== "";
  const choice = (n: 1 | 2 | 3): Choice => {
    const label = text(`option${n}Label`);
    const value = text(`option${n}Value`);
    const detail = text(`option${n}Detail`);
    const present = filled(label) || filled(value) || filled(detail);
    return { n, label: filled(label) ? label : present ? `Option ${n}` : "", value, detail, present };
  };
  const choices = [choice(1), choice(2), choice(3)] as const;
  const heading = text("title");
  const verdict = text("verdict");
  const probe = filled(heading) ? heading : [...choices.flatMap((c) => [c.label, c.value, c.detail]), verdict].join(" ");
  const panelColour = colours.panel!;
  const ink = colours.text!;
  return {
    input,
    u,
    measure: input.measure,
    ph,
    centre: input.centerPx,
    language: input.language,
    panel: panelColour,
    ink,
    accent: colours.accent!,
    secondary: colours.secondary!,
    muted: mutedText(ink, panelColour, 0.4),
    track: mixColour(panelColour, ink, 0.08),
    title: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    body: graphicFace(input.fonts.body ?? "Inter"),
    bodyBold: graphicFace(input.fonts.body ?? "Inter", "bold"),
    heading,
    verdict,
    choices,
    rtl: captionTextDirection(probe) === "rtl",
    textOut: { move: combine(sink(10 * u), fade()), beat: outroSpan(ph, 0, 0.4) },
    plateOut: outroSpan(ph, 0.4, 0.65),
    cardOut: outroSpan(ph, 0.65, 1),
  };
}

// ─── Shared drawing ─────────────────────────────────────────────────────────

function tb(c: Ctx, text: string, face: GraphicFace, size: number, min: number, maxWidth: number, maxLines = 1, lineHeight = 1.2, whole = false): TextBlock {
  const options = { text, font: face, sizePx: size * c.u, minSizePx: min * c.u, maxWidth: Math.max(1, maxWidth), maxLines, lineHeight };
  return whole ? wholeWordBlock(options, c.measure) : textBlock(options, c.measure);
}

/** A one-line block of multiline text: its breaks read as spaces. */
const oneLine = (text: string) => text.replace(/\s*\n\s*/g, " ");

/** Cap height of a block's first line, px (0 for no text). */
const capOf = (block: TextBlock) => (block.lines.length > 0 ? block.font.capHeight * block.sizePx : 0);

const titleBlock = (c: Ctx, maxWidth: number) => tb(c, c.heading, c.title, 46, 34, maxWidth, 2, 1.12);

/** An opaque offset slab under a free-standing card (opaque, so neighbouring cards' shadows never stack). */
const slab = (c: Ctx, dy = 10): Shadow => ({ dx: 0, dy: dy * c.u, blur: 0, colour: c.ink, alpha: 1 });

/** Opacity of line `index` of `count` fading in and out in turn (`sequentialFades`); a clip-revealed line starts opaque. */
function turnFrames(enter: Step | null, exit: Step | null, index: number, count: number, t0: number): Frames {
  const share = (beat: Beat, at: number) => ({ start: beat.startMs + (beat.durMs * at) / count, dur: beat.durMs / count });
  const frames: F = [];
  if (enter && (enter.move.pose.opacity ?? 0) < 1) {
    const { start, dur } = share(enter.beat, index);
    frames.push([start, 0], [start + dur, 1]);
  } else frames.push([t0, 1]);
  if (exit) {
    const { start, dur } = share(exit.beat, count - 1 - index);
    frames.push([start, 1], [start + dur, 0]);
  }
  return frames;
}

function lineX(align: HAlign, x1: number, x2: number, width: number): { x: number; anchor: TextPiece["anchor"] } {
  if (align === "center") return { x: (x1 + x2) / 2, anchor: "baseline-center" };
  return { x: align === "left" ? x1 : x2 - width, anchor: "baseline-left" };
}

interface LineSpec {
  readonly id: string;
  readonly z: number;
  readonly block: TextBlock;
  readonly x1: number;
  readonly x2: number;
  /** The block's top (its first cap top). */
  readonly top: number;
  readonly align: HAlign;
  readonly fill: string;
  readonly enter: Step | null;
  readonly exit: Step | null;
  /** A clip per line, from its baseline (a wipe). */
  readonly clip?: (baseline: number, index: number) => Clip;
  readonly colour?: ColourFrames;
}

/** The lines of a block, each its own piece; several lines fade in turn. */
function linePieces(c: Ctx, s: LineSpec): TextPiece[] {
  const count = s.block.lines.length;
  return s.block.lines.map((line, index) => {
    const baseline = s.top + line.baseline;
    const at = lineX(s.align, s.x1, s.x2, line.width);
    const track: Track = moveTrack({ x: at.x, y: baseline }, s.enter, s.exit);
    if (count > 1) track.o = turnFrames(s.enter, s.exit, index, count, c.input.fromMs);
    const piece = blockTextPiece(s.block, { id: `${s.id}:${index}`, z: s.z, fromMs: c.input.fromMs, toMs: c.input.toMs, text: line.text, fill: s.fill, anchor: at.anchor, track, language: c.language });
    const clip = s.clip?.(baseline, index);
    const coloured = s.colour ? withColour(piece, s.colour) : piece;
    return clip ? { ...coloured, clip } : coloured;
  });
}

/** A text piece whose fill changes over time: a faux-bold outline cannot follow, so it is dropped. */
function withColour(piece: TextPiece, colour: ColourFrames): TextPiece {
  const { stroke: _stroke, ...rest } = piece;
  return { ...rest, track: { ...piece.track, colour } };
}

/** Lines sharing a group's pivot and geometry track (a tile, a tag), with their own opacity. */
function groupLines(
  c: Ctx,
  s: { readonly id: string; readonly z: number; readonly block: TextBlock; readonly x1: number; readonly x2: number; readonly top: number; readonly align: HAlign; readonly fill: string; readonly colour?: ColourFrames },
  pivot: Pt,
  group: Track,
  fadeIn: Beat,
  fadeOut: Beat,
): TextPiece[] {
  const turns = sequentialFades(fadeIn, fadeOut, Math.max(1, s.block.lines.length));
  return s.block.lines.map((line, index) => {
    const baseline = s.top + line.baseline;
    const at = lineX(s.align, s.x1, s.x2, line.width);
    const piece = blockTextPiece(s.block, {
      id: `${s.id}:${index}`,
      z: s.z,
      fromMs: c.input.fromMs,
      toMs: c.input.toMs,
      text: line.text,
      fill: s.fill,
      anchor: at.anchor,
      track: { ...group, o: fadeFrames(turns[index]!.fadeIn, turns[index]!.fadeOut) },
      origin: originFor(pivot, { x: at.x, y: baseline }),
      language: c.language,
    });
    return s.colour ? withColour(piece, s.colour) : piece;
  });
}

function shape(c: Ctx, id: string, z: number, path: PathCmd[], fill: string, track: Track, extra: Partial<ShapePiece> = {}): ShapePiece {
  return { id, kind: "shape", z, fromMs: c.input.fromMs, toMs: c.input.toMs, track, path, fill: { colour: fill }, ...extra };
}

/** A track that pops in at full opacity over `enter` and shrinks away over `exit`. */
const popTrack = (at: Pt, enter: Beat, exit: Beat): Track => moveTrack(at, { move: popOpaque(0), beat: enter }, { move: shrinkOpaque(), beat: exit });

const plusPath = (s: number, w: number): PathCmd[] => [...capsulePath(-s, 0, s, 0, w), ...capsulePath(0, -s, 0, s, w)];
const minusPath = (s: number, w: number): PathCmd[] => capsulePath(-s, 0, s, 0, w);
const crossPath = (s: number, w: number): PathCmd[] => [...capsulePath(-s, -s, s, s, w), ...capsulePath(-s, s, s, -s, w)];
/** A check mark whose ink spans about `size` (the kit glyph fills 0.62 of its box). */
const checkPath = (size: number): PathCmd[] => icon("check", size / 0.62).body;
/** A right-pointing arrow `size` wide, centred on (0, 0). */
const arrowPath = (size: number): PathCmd[] => {
  const h = size / 2;
  return polygonPath([[-h, -h * 0.2], [h * 0.12, -h * 0.2], [h * 0.12, -h * 0.62], [h, 0], [h * 0.12, h * 0.62], [h * 0.12, h * 0.2], [-h, h * 0.2]]);
};

/** A disc with a glyph on it, popping at full opacity. */
function markDisc(c: Ctx, id: string, z: number, at: Pt, diameter: number, fill: string, glyph: PathCmd[], glyphFill: string, enter: Beat, exit: Beat): ShapePiece[] {
  const track = popTrack(at, enter, exit);
  return [shape(c, id, z, ellipsePath(0, 0, diameter / 2), fill, track), shape(c, `${id}:glyph`, z + 1, glyph, glyphFill, track)];
}

/** Text that reads on `background`: `preferred` where it reaches 3:1, else the plain contrast text. */
const readable = (preferred: string, background: string) => (contrastRatio(preferred, background) >= 3 ? preferred : contrastText(background));

// Shared rows of side-by-side columns: each row as tall as its tallest block, first baselines aligned.
interface Rows {
  readonly tops: number[];
  readonly caps: number[];
  readonly height: number;
}

function rows(byRow: readonly (readonly TextBlock[])[], gaps: readonly number[]): Rows {
  const tops: number[] = [];
  const caps: number[] = [];
  let y = 0;
  let any = false;
  byRow.forEach((blocks, row) => {
    const height = Math.max(0, ...blocks.map((block) => block.height));
    if (height > 0 && any) y += gaps[row - 1] ?? 0;
    tops.push(y);
    caps.push(Math.max(0, ...blocks.map(capOf)));
    if (height > 0) {
      y += height;
      any = true;
    }
  });
  return { tops, caps, height: y };
}

/** Top of `block` in row `row` of `r`, offset so its first baseline meets the row's. */
const rowTop = (r: Rows, row: number, block: TextBlock, origin: number) => origin + r.tops[row]! + (r.caps[row]! - capOf(block));

// ─── The verdict pill ───────────────────────────────────────────────────────

interface Pill {
  readonly block: TextBlock;
  readonly width: number;
  readonly height: number;
  readonly icon: boolean;
}

const PILL = { size: 32, min: 24, padX: 30, padY: 21, icon: 30, gap: 14 } as const;

function pillLayout(c: Ctx, maxWidth: number, withIcon: boolean, minWidth = 0): Pill | null {
  const u = c.u;
  const iconW = withIcon ? (PILL.icon + PILL.gap) * u : 0;
  const block = tb(c, c.verdict, c.bodyBold, PILL.size, PILL.min, maxWidth - 2 * PILL.padX * u - iconW);
  if (block.lines.length === 0) return null;
  const height = c.bodyBold.capHeight * PILL.size * u + 2 * PILL.padY * u;
  return { block, width: Math.min(maxWidth, Math.max(minWidth, block.width + iconW + 2 * PILL.padX * u)), height, icon: withIcon };
}

/** The verdict pill: plate, optional check and text on one track, popping at full opacity. */
function pillPieces(c: Ctx, pill: Pill, at: Pt, z: number, style: { readonly fill: string; readonly text: string; readonly icon?: string; readonly shadow?: Shadow }, enter: Beat, exit: Beat): Piece[] {
  const u = c.u;
  const track = popTrack(at, enter, exit);
  const iconW = pill.icon ? (PILL.icon + PILL.gap) * u : 0;
  const x0 = at.x - (iconW + pill.block.width) / 2;
  const baseline = at.y + capOf(pill.block) / 2;
  const pieces: Piece[] = [panel({ id: "verdict", z, fromMs: c.input.fromMs, toMs: c.input.toMs, width: pill.width, height: pill.height, radius: pill.height / 2, fill: style.fill, track, ...(style.shadow ? { shadow: style.shadow } : {}) })];
  if (pill.icon) {
    pieces.push(shape(c, "verdict:icon", z + 1, checkPath(PILL.icon * 0.9 * u), style.icon ?? style.text, track, { origin: originFor(at, { x: x0 + (PILL.icon * u) / 2, y: at.y }) }));
  }
  pieces.push(blockTextPiece(pill.block, { id: "verdict:text", z: z + 1, fromMs: c.input.fromMs, toMs: c.input.toMs, text: pill.block.lines[0]!.text, fill: style.text, anchor: "baseline-left", track, origin: originFor(at, { x: x0 + iconW, y: baseline }), language: c.language }));
  return pieces;
}

// ─── The compact third row ──────────────────────────────────────────────────

const ROW = { height: 66, padX: 22, gap: 20, radius: 18 } as const;

/** Choice 3 as one compact row: label, value and detail on a strip; nothing when choice 3 is empty. */
function thirdRow(c: Ctx, x1: number, x2: number, top: number, z: number, fill: string, enter: Beat, shadow?: Shadow): Piece[] {
  const third = c.choices[2];
  if (!third.present) return [];
  const u = c.u;
  const inner = x2 - x1 - 2 * ROW.padX * u;
  const label = tb(c, third.label, c.bodyBold, 24, 19, inner * 0.26);
  const value = tb(c, oneLine(third.value), c.title, 34, 24, inner * 0.32);
  const used = label.width + value.width + (label.width > 0 ? ROW.gap * u : 0) + (value.width > 0 ? ROW.gap * u : 0);
  const detail = tb(c, oneLine(third.detail), c.body, 24, 19, inner - used);
  const mid = top + (ROW.height * u) / 2;
  const plateIn = { startMs: enter.startMs, durMs: enter.durMs * 0.55 };
  const textIn = { startMs: enter.startMs + enter.durMs * 0.55, durMs: enter.durMs * 0.45 };
  const pieces: Piece[] = [panel({
    id: "o3:plate",
    z,
    fromMs: c.input.fromMs,
    toMs: c.input.toMs,
    width: x2 - x1,
    height: ROW.height * u,
    radius: ROW.radius * u,
    fill,
    ...(shadow ? { shadow } : {}),
    track: moveTrack({ x: (x1 + x2) / 2, y: mid }, { move: { ...rise(16 * u), fadeShare: 0.5 }, beat: plateIn }, { move: fade(), beat: c.plateOut }),
  })];
  const baseline = mid + (c.title.capHeight * 34 * u) / 2;
  const texts: TextPiece[] = [];
  let x = x1 + ROW.padX * u;
  const parts = [
    { id: "o3:label", block: label, fill: mutedText(c.ink, fill, 0.3) },
    { id: "o3:value", block: value, fill: c.ink },
    { id: "o3:detail", block: detail, fill: mutedText(c.ink, fill, 0.42) },
  ];
  for (const part of parts) {
    if (part.block.lines.length === 0) continue;
    texts.push(blockTextPiece(part.block, { id: part.id, z: z + 1, fromMs: c.input.fromMs, toMs: c.input.toMs, text: part.block.lines[0]!.text, fill: part.fill, anchor: "baseline-left", track: moveTrack({ x, y: baseline }, null, c.textOut), language: c.language }));
    x += part.block.width + ROW.gap * u;
  }
  // Neighbours on one line fade in turn (their ink boxes can meet).
  return [...pieces, ...texts.map((piece, index) => ({ ...piece, track: { ...piece.track, o: inTurnExit(textIn, c.textOut.beat, index, texts.length) } }))];
}

/**
 * Closely stacked text (a label over a value over a detail) fading one piece after another, in reading
 * order in and reversed out (`sequentialFades`), its geometry unchanged: real glyph ink can reach the
 * neighbouring block. With no `fadeIn`, each piece keeps its own entrance (a clip reveal, an earlier fade).
 */
function inSequence(c: Ctx, pieces: readonly TextPiece[], fadeIn: Beat | null, fadeOut: Beat): TextPiece[] {
  const turns = sequentialFades(fadeIn ?? fadeOut, fadeOut, Math.max(1, pieces.length));
  return pieces.map((piece, index) => {
    const turn = turns[index]!;
    const own = (piece.track.o ?? []).filter(([t]) => t < fadeOut.startMs);
    const entry: Frames = fadeIn ? [[turn.fadeIn.startMs, 0], [turn.fadeIn.startMs + turn.fadeIn.durMs, 1]] : own.length > 0 ? own : [[c.input.fromMs, 1]];
    return { ...piece, track: { ...piece.track, o: [...entry, [turn.fadeOut.startMs, 1], [turn.fadeOut.startMs + turn.fadeOut.durMs, 0]] } };
  });
}

/** `inTurn` opacity windows for piece `index` of `count`. */
function inTurnExit(fadeIn: Beat, fadeOut: Beat, index: number, count: number): Frames {
  const turn = sequentialFades(fadeIn, fadeOut, count)[index]!;
  return fadeFrames(turn.fadeIn, turn.fadeOut);
}

/** The card every in-card layout sits on: rises and settles, opaque before content lands, leaves last. */
function card(c: Ctx, at: Pt, width: number, height: number, radius = 34): ShapePiece {
  const u = c.u;
  return panel({
    id: "card",
    z: 0,
    fromMs: c.input.fromMs,
    toMs: c.input.toMs,
    width,
    height,
    radius: radius * u,
    fill: c.panel,
    shadow: softShadow(u),
    track: moveTrack(at, { move: { ...combine(rise(40 * u), fadeScale(0.95)), fadeShare: 0.35 }, beat: introSpan(c.ph, 0, 0.5) }, { move: shrink(0.95), beat: c.cardOut }),
  });
}

/** A free-standing title plate on a slab, or nothing for a blank title. */
function titlePlate(c: Ctx, maxWidth: number): { readonly height: number; readonly pieces: (top: number) => Piece[] } | null {
  const u = c.u;
  const block = titleBlock(c, maxWidth - 72 * u);
  if (block.lines.length === 0) return null;
  const width = Math.max(block.width + 72 * u, 300 * u);
  const height = block.height + 48 * u;
  return {
    height,
    pieces: (top) => {
      const at = { x: c.centre.x, y: top + height / 2 };
      return [
        panel({ id: "title:plate", z: 0, fromMs: c.input.fromMs, toMs: c.input.toMs, width, height, radius: 26 * u, fill: c.panel, shadow: slab(c, 8), track: moveTrack(at, { move: { ...rise(24 * u), fadeShare: 0.5 }, beat: introSpan(c.ph, 0, 0.4) }, { move: fade(), beat: outroSpan(c.ph, 0.4, 1) }) }),
        ...linePieces(c, { id: "title", z: 1, block, x1: at.x - width / 2, x2: at.x + width / 2, top: top + 26 * u, align: "center", fill: c.ink, enter: { move: fade(), beat: introSpan(c.ph, 0.2, 0.5) }, exit: c.textOut }),
      ];
    },
  };
}

/** Glyphs that keep their own handedness in a reflected layout: a tick is never written backwards. */
const UPRIGHT = new Set(["verdict:icon", "thumb:tick", "new:mark:glyph"]);

/** `path` reflected about its own vertical axis (x → −x). */
const flipX = (path: readonly PathCmd[]): PathCmd[] =>
  path.map((command): PathCmd => {
    switch (command[0]) {
      case "M":
      case "L":
        return [command[0], -command[1], command[2]];
      case "C":
        return ["C", -command[1], command[2], -command[3], command[4], -command[5], command[6]];
      default:
        return command;
    }
  });

/** The pieces, reflected whole for a right-to-left title (upright glyphs turned back), and their rest box. */
const finish = (c: Ctx, pieces: Piece[]): GraphicBuildResult => {
  const placed = c.rtl ? mirrorPieces(pieces, c.centre.x, c.measure).map((piece) => (piece.kind === "shape" && UPRIGHT.has(piece.id) ? { ...piece, path: flipX(piece.path) } : piece)) : pieces;
  return { pieces: placed, box: restBox(placed, c.measure, c.ph, c.centre) };
};

// ─── pros-and-cons ──────────────────────────────────────────────────────────

function prosAndCons(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const W = 840 * u;
  const padX = 48 * u;
  const inner = W - 2 * padX;
  const gutter = 30 * u;
  const colW = (inner - 2 * gutter) / 2;
  const disc = 50 * u;
  const discGap = 16 * u;
  const pair = [c.choices[0], c.choices[1]] as const;

  const title = titleBlock(c, inner);
  const labels = pair.map((o) => tb(c, o.label, c.bodyBold, 28, 22, colW - disc - discGap));
  const values = pair.map((o) => tb(c, o.value, c.title, 58, 32, colW));
  const details = pair.map((o) => tb(c, o.detail, c.body, 27, 22, colW, 3, 1.25));
  const body = rows([values, details], [14 * u]);
  const colH = disc + (body.height > 0 ? 24 * u + body.height : 0);
  const pill = pillLayout(c, inner, true, inner);

  let y = 50 * u;
  const titleTop = y;
  if (title.lines.length > 0) y += title.height + 34 * u;
  const colTop = y;
  y += colH;
  const rowTopAt = y + 30 * u;
  if (c.choices[2].present) y = rowTopAt + ROW.height * u;
  const pillTop = y + 30 * u;
  if (pill) y = pillTop + pill.height;
  const H = y + 48 * u;
  const top = c.centre.y - H / 2;
  const left = c.centre.x - inner / 2;

  const pieces: Piece[] = [card(c, c.centre, W, H)];
  pieces.push(...linePieces(c, { id: "title", z: 2, block: title, x1: left, x2: left + inner, top: top + titleTop, align: "center", fill: c.ink, enter: { move: rise(16 * u), beat: introSpan(ph, 0.2, 0.5) }, exit: c.textOut }));

  // The divider draws out from its middle.
  const divTop = top + colTop - 6 * u;
  const divBottom = top + colTop + colH + 6 * u;
  const divMid = (divTop + divBottom) / 2;
  const draw = introSpan(ph, 0.24, 0.6);
  pieces.push(shape(c, "divider", 1, roundedRectPath(-2 * u, -(divBottom - divTop) / 2, 4 * u, divBottom - divTop, 2 * u), mixColour(c.panel, c.ink, 0.16), moveTrack({ x: c.centre.x, y: divMid }, null, { move: fade(), beat: c.plateOut }), {
    clip: {
      x1: [[draw.startMs, c.centre.x - 10 * u]],
      x2: [[draw.startMs, c.centre.x + 10 * u]],
      y1: [[draw.startMs, divMid], [draw.startMs + draw.durMs, divTop - 2 * u, "outQuint"]],
      y2: [[draw.startMs, divMid], [draw.startMs + draw.durMs, divBottom + 2 * u, "outQuint"]],
    },
  }));

  pair.forEach((_, i) => {
    const x1 = i === 0 ? left : c.centre.x + gutter;
    const x2 = x1 + colW;
    // Columns open away from the divider: the first wipes leftwards, the second rightwards.
    const side = i === 0 ? "right" : "left";
    const box = (y1: number, y2: number) => ({ x1: x1 - 14 * u, y1, x2: x2 + 14 * u, y2 });
    const open = introSpan(ph, 0.32 + 0.04 * i, 0.7 + 0.04 * i);
    const headY = top + colTop + disc / 2;
    const fill = i === 0 ? c.secondary : c.accent;
    pieces.push(...markDisc(c, `sign:${i}`, 3, { x: x1 + disc / 2, y: headY }, disc, fill, i === 0 ? minusPath(10 * u, 6 * u) : plusPath(10 * u, 6 * u), contrastText(fill), introSpan(ph, 0.3 + 0.06 * i, 0.58 + 0.06 * i), c.textOut.beat));
    const label = labels[i]!;
    const col: TextPiece[] = [];
    col.push(...linePieces(c, { id: `o${i + 1}:label`, z: 3, block: label, x1: x1 + disc + discGap, x2, top: headY - capOf(label) / 2, align: "left", fill: c.ink, enter: null, exit: c.textOut, clip: (b) => wipeClip(box(b - 60 * u, b + 40 * u), side, open) }));
    const bodyTop = top + colTop + disc + 24 * u;
    col.push(...linePieces(c, { id: `o${i + 1}:value`, z: 3, block: values[i]!, x1, x2, top: rowTop(body, 0, values[i]!, bodyTop), align: "left", fill: c.ink, enter: null, exit: c.textOut, clip: (b) => wipeClip(box(b - 90 * u, b + 50 * u), side, open) }));
    col.push(...linePieces(c, {
      id: `o${i + 1}:detail`,
      z: 3,
      block: details[i]!,
      x1,
      x2,
      top: rowTop(body, 1, details[i]!, bodyTop),
      align: "left",
      fill: c.muted,
      enter: null,
      exit: c.textOut,
      // Paired lines: line n of both columns wipe in together, one pair after another.
      clip: (b, line) => wipeClip(box(b - 40 * u, b + 30 * u), side, introSpan(ph, 0.46 + 0.07 * line, 0.8 + 0.06 * line)),
    }));
    pieces.push(...inSequence(c, col, null, c.textOut.beat));
  });

  pieces.push(...thirdRow(c, left, left + inner, top + rowTopAt, 4, c.track, introSpan(ph, 0.58, 0.92)));
  if (pill) {
    const tint = mixColour(c.accent, c.panel, 0.86);
    pieces.push(...pillPieces(c, pill, { x: c.centre.x, y: top + pillTop + pill.height / 2 }, 6, { fill: tint, text: c.ink, icon: readable(c.accent, tint) }, introSpan(ph, 0.68, 1), c.textOut.beat));
  }
  return finish(c, pieces);
}

// ─── two-options ────────────────────────────────────────────────────────────

function twoOptions(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const cardW = 360 * u;
  const gap = 120 * u;
  const total = 2 * cardW + gap;
  const padX = 30 * u;
  const inner = cardW - 2 * padX;
  const tagPad = 18 * u;
  const pair = [c.choices[0], c.choices[1]] as const;

  const tags = pair.map((o) => tb(c, o.label, c.bodyBold, 26, 20, inner - 2 * tagPad));
  const values = pair.map((o) => tb(c, o.value, c.title, 60, 30, inner));
  const details = pair.map((o) => tb(c, o.detail, c.body, 26, 21, inner, 3, 1.25));
  const tagH = c.bodyBold.capHeight * 26 * u + 28 * u;
  const anyTag = tags.some((t) => t.lines.length > 0);
  const body = rows([values, details], [12 * u]);
  const bodyTop = 32 * u + (anyTag ? tagH + 26 * u : 0);
  const cardH = Math.max(220 * u, bodyTop + body.height + 36 * u);
  const plate = titlePlate(c, total);
  const pill = pillLayout(c, total, false);

  let y = 0;
  const plateTop = y;
  if (plate) y += plate.height + 30 * u;
  const cardsTop = y;
  y += cardH + 10 * u;
  const rowTopAt = y + 26 * u;
  if (c.choices[2].present) y = rowTopAt + ROW.height * u + 10 * u;
  const pillTop = y + 26 * u;
  if (pill) y = pillTop + pill.height;
  const top = c.centre.y - y / 2;
  const cardsY = top + cardsTop + cardH / 2;

  const pieces: Piece[] = plate ? plate.pieces(top + plateTop) : [];
  const land = introSpan(ph, 0.12, 0.52);
  pair.forEach((_, i) => {
    const side = i === 0 ? -1 : 1;
    const at = { x: c.centre.x + side * (cardW + gap) / 2, y: cardsY };
    // Both cards grow out of the centre at full opacity, so their overlap never stacks translucency.
    const spread: Move = { pose: { dx: c.centre.x - at.x, scale: 0, opacity: 1 }, ease: "outQuint", fadeShare: 1 };
    const cardTrack = moveTrack(at, { move: spread, beat: land }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.4, 0.94) });
    const fill = i === 0 ? c.secondary : c.accent;
    pieces.push({
      ...panel({ id: `card:${i}`, z: 2 + i, fromMs: input.fromMs, toMs: input.toMs, width: cardW, height: cardH, radius: 28 * u, fill: c.panel, shadow: slab(c), track: cardTrack }),
      ...(i === 1 ? { stroke: { widthPx: 5 * u, colour: c.accent } } : {}),
    });
    const x1 = at.x - cardW / 2 + padX;
    const cardTop = cardsY - cardH / 2;
    const tag = tags[i]!;
    if (tag.lines.length > 0) {
      const tagW = tag.width + 2 * tagPad;
      const tagAt = { x: x1 + tagW / 2, y: cardTop + 32 * u + tagH / 2 };
      const tagTrack = popTrack(tagAt, introSpan(ph, 0.5 + 0.05 * i, 0.74 + 0.05 * i), c.textOut.beat);
      pieces.push(panel({ id: `o${i + 1}:tag`, z: 5, fromMs: input.fromMs, toMs: input.toMs, width: tagW, height: tagH, radius: tagH / 2, fill, track: tagTrack }));
      pieces.push(blockTextPiece(tag, { id: `o${i + 1}:label`, z: 6, fromMs: input.fromMs, toMs: input.toMs, text: tag.lines[0]!.text, fill: contrastText(fill), anchor: "baseline-left", track: tagTrack, origin: originFor(tagAt, { x: tagAt.x - tag.width / 2, y: tagAt.y + capOf(tag) / 2 }), language: c.language }));
    }
    const enter = { move: rise(14 * u), beat: introSpan(ph, 0.56 + 0.05 * i, 0.9 + 0.05 * i) };
    const col = [
      ...linePieces(c, { id: `o${i + 1}:value`, z: 5, block: values[i]!, x1, x2: x1 + inner, top: rowTop(body, 0, values[i]!, cardTop + bodyTop), align: "left", fill: c.ink, enter, exit: c.textOut }),
      ...linePieces(c, { id: `o${i + 1}:detail`, z: 5, block: details[i]!, x1, x2: x1 + inner, top: rowTop(body, 1, details[i]!, cardTop + bodyTop), align: "left", fill: c.muted, enter, exit: c.textOut }),
    ];
    pieces.push(...inSequence(c, col, enter.beat, c.textOut.beat));
  });
  // The comparison chip between the cards.
  const chip = 84 * u;
  pieces.push(...markDisc(c, "chip", 7, { x: c.centre.x, y: cardsY }, chip, c.ink, arrowPath(40 * u), contrastText(c.ink), introSpan(ph, 0.46, 0.76), c.textOut.beat));
  const left = c.centre.x - total / 2;
  pieces.push(...thirdRow(c, left, left + total, top + rowTopAt, 8, c.panel, introSpan(ph, 0.56, 0.9), slab(c, 8)));
  if (pill) pieces.push(...pillPieces(c, pill, { x: c.centre.x, y: top + pillTop + pill.height / 2 }, 10, { fill: c.accent, text: contrastText(c.accent) }, introSpan(ph, 0.7, 1), c.textOut.beat));
  return finish(c, pieces);
}

// ─── reveal-the-difference ──────────────────────────────────────────────────

function revealTheDifference(input: GraphicBuildInput): GraphicBuildResult {
  const base = context(input);
  const c = { ...base, cardOut: outroSpan(base.ph, 0.66, 1) };
  const { u, ph } = c;
  const W = 860 * u;
  const inner = W - 72 * u;
  const half = inner / 2;
  // Each half's text keeps clear of the divider's handle.
  const colW = half - 28 * u - 54 * u;
  const pair = [c.choices[0], c.choices[1]] as const;
  const tints = [mixColour(c.secondary, c.panel, 0.8), mixColour(c.accent, c.panel, 0.8)] as const;

  const title = titleBlock(c, inner);
  const labels = pair.map((o) => tb(c, o.label, c.bodyBold, 26, 20, colW));
  const values = pair.map((o) => tb(c, o.value, c.title, 62, 32, colW));
  const details = pair.map((o) => tb(c, o.detail, c.body, 26, 21, colW, 2, 1.25));
  const body = rows([labels, values, details], [16 * u, 12 * u]);
  const areaH = Math.max(200 * u, body.height + 84 * u);
  const pill = pillLayout(c, inner, true);

  let y = 44 * u;
  const titleTop = y;
  if (title.lines.length > 0) y += title.height + 28 * u;
  const areaTop = y;
  y += areaH;
  const rowTopAt = y + 24 * u;
  if (c.choices[2].present) y = rowTopAt + ROW.height * u;
  const pillTop = y + 26 * u;
  if (pill) y = pillTop + pill.height;
  const H = y + 40 * u;
  const top = c.centre.y - H / 2;
  const left = c.centre.x - inner / 2;
  const right = left + inner;
  const aTop = top + areaTop;
  const aMid = aTop + areaH / 2;

  const pieces: Piece[] = [card(c, c.centre, W, H)];
  pieces.push(...linePieces(c, { id: "title", z: 2, block: title, x1: left, x2: right, top: top + titleTop, align: "center", fill: c.ink, enter: { move: rise(16 * u), beat: introSpan(ph, 0.2, 0.5) }, exit: c.textOut }));

  // The first choice's tint fills the whole panel; the second's covers the right half, uncovered by the divider.
  const r = 22 * u;
  pieces.push(shape(c, "o1:area", 1, roundedRectPath(-inner / 2, -areaH / 2, inner, areaH, r), tints[0], moveTrack({ x: c.centre.x, y: aMid }, { move: fade(), beat: introSpan(ph, 0.18, 0.3) }, { move: fade(), beat: outroSpan(ph, 0.52, 0.66) })));
  const travel = introSpan(ph, 0.46, 0.96);
  const startX = right;
  const sweep: Frames = [[travel.startMs, startX], [travel.startMs + travel.durMs, c.centre.x, "outBack"]];
  const reveal = (y1: number, y2: number): Clip => ({ x1: sweep, y1: [[input.fromMs, y1]], x2: [[input.fromMs, right + 40 * u]], y2: [[input.fromMs, y2]] });
  pieces.push(shape(c, "o2:area", 2, roundedRectPath(0, -areaH / 2, half, areaH, [0, r, r, 0]), tints[1], moveTrack({ x: c.centre.x, y: aMid }, null, { move: fade(), beat: outroSpan(ph, 0.4, 0.52) }), { clip: reveal(aTop - 4 * u, aTop + areaH + 4 * u) }));

  const bodyTop = aMid - body.height / 2;
  pair.forEach((_, i) => {
    const x1 = i === 0 ? left + 28 * u : c.centre.x + 54 * u;
    const x2 = x1 + colW;
    const tint = tints[i]!;
    const hue = i === 0 ? c.secondary : c.accent;
    const enter = i === 0 ? { move: rise(14 * u), beat: introSpan(ph, 0.32, 0.6) } : null;
    const clip = i === 1 ? () => reveal(aTop - 60 * u, aTop + areaH + 60 * u) : undefined;
    const common = { x1, x2, align: "center" as const, enter, exit: c.textOut, ...(clip ? { clip } : {}) };
    const col = [
      ...linePieces(c, { id: `o${i + 1}:label`, z: 3, block: labels[i]!, top: rowTop(body, 0, labels[i]!, bodyTop), fill: readable(mixColour(hue, c.ink, 0.5), tint), ...common }),
      ...linePieces(c, { id: `o${i + 1}:value`, z: 3, block: values[i]!, top: rowTop(body, 1, values[i]!, bodyTop), fill: c.ink, ...common }),
      ...linePieces(c, { id: `o${i + 1}:detail`, z: 3, block: details[i]!, top: rowTop(body, 2, details[i]!, bodyTop), fill: mutedText(c.ink, tint, 0.3), ...common }),
    ];
    pieces.push(...inSequence(c, col, enter?.beat ?? null, c.textOut.beat));
  });

  // The divider: a bar and a handle with two chevrons, popping at the right edge, then sweeping to the middle.
  const pop = introSpan(ph, 0.32, 0.48);
  const leave = c.textOut.beat;
  const scale: Frames = [[pop.startMs, 0], [pop.startMs + pop.durMs, 1, "outBack"], [leave.startMs, 1], [leave.startMs + leave.durMs, 0, "in"]];
  const dividerTrack: Track = { x: sweep, y: [[input.fromMs, aMid]], sx: scale, sy: scale };
  const barH = areaH + 20 * u;
  pieces.push(shape(c, "divider", 4, roundedRectPath(-3 * u, -barH / 2, 6 * u, barH, 3 * u), c.ink, dividerTrack));
  pieces.push(shape(c, "handle", 5, ellipsePath(0, 0, 30 * u), c.ink, dividerTrack));
  const chevrons: PathCmd[] = [...polygonPath([[-6 * u, -9 * u], [-16 * u, 0], [-6 * u, 9 * u]]), ...polygonPath([[6 * u, -9 * u], [6 * u, 9 * u], [16 * u, 0]])];
  pieces.push(shape(c, "handle:glyph", 6, chevrons, contrastText(c.ink), dividerTrack));

  pieces.push(...thirdRow(c, left, right, top + rowTopAt, 7, c.track, introSpan(ph, 0.6, 0.92)));
  if (pill) pieces.push(...pillPieces(c, pill, { x: c.centre.x, y: top + pillTop + pill.height / 2 }, 9, { fill: c.ink, text: contrastText(c.ink), icon: readable(c.accent, c.ink) }, introSpan(ph, 0.74, 1), c.textOut.beat));
  return finish(c, pieces);
}

// ─── time-or-money ──────────────────────────────────────────────────────────

const BALANCE = { half: 200, tilt: 6, samples: 14, hang: 88, tray: 78 } as const;

/** The beam's angle `s` (0..1) of the way through its rock: one overshoot towards `tilt`, settling smoothly. */
const rockAngle = (s: number, tilt: number) => tilt * (1 - (1 - s) ** 2 * Math.cos(2 * Math.PI * s));

function timeOrMoney(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const W = 840 * u;
  const inner = W - 96 * u;
  const colW = 336 * u;
  const pair = [c.choices[0], c.choices[1]] as const;

  const title = titleBlock(c, inner);
  const pill = pillLayout(c, inner, true);
  const labels = pair.map((o) => tb(c, o.label, c.bodyBold, 26, 20, colW));
  const values = pair.map((o) => tb(c, o.value, c.title, 56, 30, colW));
  const details = pair.map((o) => tb(c, o.detail, c.body, 25, 20, colW, 2, 1.25));
  const body = rows([labels, values, details], [12 * u, 10 * u]);
  // The balance reaches 36 u above its fulcrum (the light end at the overshoot) and 138 u below (the base).
  const above = 36 * u;
  const below = 138 * u;

  let y = 46 * u;
  const titleTop = y;
  if (title.lines.length > 0) y += title.height + 24 * u;
  const pillTop = y;
  if (pill) y += pill.height + 30 * u;
  const fulcrumAt = y + above;
  y = fulcrumAt + below;
  const bodyTopAt = y + 30 * u;
  if (body.height > 0) y = bodyTopAt + body.height;
  const rowTopAt = y + 26 * u;
  if (c.choices[2].present) y = rowTopAt + ROW.height * u;
  const H = y + 44 * u;
  const top = c.centre.y - H / 2;
  const left = c.centre.x - inner / 2;
  const right = left + inner;
  const F = { x: c.centre.x, y: top + fulcrumAt };

  const pieces: Piece[] = [card(c, c.centre, W, H)];
  pieces.push(...linePieces(c, { id: "title", z: 2, block: title, x1: left, x2: right, top: top + titleTop, align: "center", fill: c.ink, enter: { move: rise(16 * u), beat: introSpan(ph, 0.2, 0.5) }, exit: c.textOut }));

  // The balance pops out of its fulcrum at full opacity, rocks once, and leaves back into it.
  const pop = introSpan(ph, 0.12, 0.38);
  const rock = introSpan(ph, 0.4, 0.82);
  const leave = c.textOut.beat;
  const popEnd = pop.startMs + pop.durMs;
  const leaveEnd = leave.startMs + leave.durMs;
  const scale: Frames = [[pop.startMs, 0], [popEnd, 1, "outBack"], [leave.startMs, 1], [leaveEnd, 0, "in"]];
  const L = BALANCE.half * u;
  const tilt = BALANCE.tilt;
  const samples = Array.from({ length: BALANCE.samples }, (_, k) => {
    const s = (k + 1) / BALANCE.samples;
    return { t: rock.startMs + rock.durMs * s, deg: rockAngle(s, tilt) };
  });
  const rz: F = [[rock.startMs, 0], ...samples.map(({ t, deg }): [number, number] => [t, deg])];
  const ink = c.ink;
  // The stand: a tapered post on a base (both wound clockwise, so they fill as one).
  const stand: PathCmd[] = [...polygonPath([[-10 * u, 12 * u], [10 * u, 12 * u], [28 * u, 120 * u], [-28 * u, 120 * u]]), ...roundedRectPath(-100 * u, 120 * u, 200 * u, 18 * u, 9 * u)];
  pieces.push(shape(c, "stand", 2, stand, ink, { x: [[input.fromMs, F.x]], y: [[input.fromMs, F.y]], sx: scale, sy: scale }));
  const beam: PathCmd[] = [...roundedRectPath(-L - 10 * u, -7 * u, 2 * L + 20 * u, 14 * u, 7 * u), ...ellipsePath(0, 0, 15 * u)];
  pieces.push(shape(c, "beam", 6, beam, ink, { x: [[input.fromMs, F.x]], y: [[input.fromMs, F.y]], sx: scale, sy: scale, rz }));

  const hang = BALANCE.hang * u;
  const tray = BALANCE.tray * u;
  ([-1, 1] as const).forEach((side, i) => {
    const end = (deg: number) => ({ x: F.x + side * L * Math.cos((deg * Math.PI) / 180), y: F.y + side * L * Math.sin((deg * Math.PI) / 180) });
    const level = end(0);
    const rest = end(tilt);
    const along = (key: "x" | "y"): Frames => [
      [pop.startMs, F[key]],
      [popEnd, level[key], "outBack"],
      ...samples.map(({ t, deg }): [number, number] => [t, end(deg)[key]]),
      [leave.startMs, rest[key]],
      [leaveEnd, F[key], "in"],
    ];
    const track: Track = { x: along("x"), y: along("y"), sx: scale, sy: scale };
    pieces.push(shape(c, `pan:${i}:hanger`, 3, polylinePath([[-70 * u, hang], [0, 0], [70 * u, hang]]), ink, track, { fill: undefined, stroke: { widthPx: 4 * u, colour: ink } }));
    pieces.push(shape(c, `pan:${i}:tray`, 3, polygonPath([[-tray, hang], [tray, hang], [tray - 18 * u, hang + 16 * u], [-tray + 18 * u, hang + 16 * u]]), ink, track));
    // The preferred side carries the heavier weight.
    const [w, h] = i === 0 ? [46 * u, 34 * u] : [54 * u, 46 * u];
    pieces.push(shape(c, `pan:${i}:weight`, 4, roundedRectPath(-w / 2, hang - h, w, h, 9 * u), i === 0 ? c.secondary : c.accent, track));
  });

  // Values under each pan, wiping upward once the beam has settled.
  const bodyTop = top + bodyTopAt;
  pair.forEach((_, i) => {
    const cx = c.centre.x + (i === 0 ? -1 : 1) * 192 * u;
    const x1 = cx - colW / 2;
    const x2 = cx + colW / 2;
    const wipe = introSpan(ph, 0.66 + 0.06 * i, 0.94 + 0.06 * i);
    const clip = () => wipeClip({ x1: x1 - 20 * u, y1: bodyTop - 30 * u, x2: x2 + 20 * u, y2: bodyTop + body.height + 40 * u }, "bottom", wipe, null, "outQuint");
    const common = { x1, x2, align: "center" as const, enter: null, exit: c.textOut, clip };
    const col = [
      ...linePieces(c, { id: `o${i + 1}:label`, z: 2, block: labels[i]!, top: rowTop(body, 0, labels[i]!, bodyTop), fill: c.muted, ...common }),
      ...linePieces(c, { id: `o${i + 1}:value`, z: 2, block: values[i]!, top: rowTop(body, 1, values[i]!, bodyTop), fill: c.ink, ...common }),
      ...linePieces(c, { id: `o${i + 1}:detail`, z: 2, block: details[i]!, top: rowTop(body, 2, details[i]!, bodyTop), fill: c.muted, ...common }),
    ];
    pieces.push(...inSequence(c, col, null, c.textOut.beat));
  });

  pieces.push(...thirdRow(c, left, right, top + rowTopAt, 7, c.track, introSpan(ph, 0.72, 0.98)));
  if (pill) {
    const tint = mixColour(c.accent, c.panel, 0.86);
    pieces.push(...pillPieces(c, pill, { x: c.centre.x, y: top + pillTop + pill.height / 2 }, 9, { fill: tint, text: c.ink, icon: readable(c.accent, tint) }, introSpan(ph, 0.8, 1), c.textOut.beat));
  }
  return finish(c, pieces);
}

// ─── switch-the-approach ────────────────────────────────────────────────────

function switchTheApproach(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const W = 840 * u;
  const inner = W - 96 * u;
  const swW = 210 * u;
  const swH = 100 * u;
  const thumb = 80 * u;
  const sideGap = 32 * u;
  const pair = [c.choices[0], c.choices[1]] as const;

  const title = titleBlock(c, inner);
  const labelW = (inner - swW - 2 * sideGap) / 2;
  const labels = pair.map((o) => tb(c, o.label, c.bodyBold, 32, 22, labelW, 2, 1.12));
  const colW = (inner - 40 * u) / 2;
  const values = pair.map((o) => tb(c, o.value, c.title, 56, 30, colW));
  const details = pair.map((o) => tb(c, o.detail, c.body, 25, 20, colW, 2, 1.25));
  const body = rows([values, details], [10 * u]);
  const pill = pillLayout(c, inner, false);

  let y = 46 * u;
  const titleTop = y;
  if (title.lines.length > 0) y += title.height + 32 * u;
  const switchAt = y + swH / 2;
  y += swH;
  const bodyTopAt = y + 30 * u;
  if (body.height > 0) y = bodyTopAt + body.height;
  const rowTopAt = y + 28 * u;
  if (c.choices[2].present) y = rowTopAt + ROW.height * u;
  const pillTop = y + 28 * u;
  if (pill) y = pillTop + pill.height;
  const H = y + 44 * u;
  const top = c.centre.y - H / 2;
  const left = c.centre.x - inner / 2;
  const right = left + inner;
  const sw = { x: c.centre.x, y: top + switchAt };

  const pieces: Piece[] = [card(c, c.centre, W, H)];
  pieces.push(...linePieces(c, { id: "title", z: 2, block: title, x1: left, x2: right, top: top + titleTop, align: "center", fill: c.ink, enter: { move: rise(16 * u), beat: introSpan(ph, 0.2, 0.5) }, exit: c.textOut }));

  // The switch: a track turning from the comparison colour to the accent as the thumb crosses it.
  const travel = introSpan(ph, 0.46, 0.76);
  const travelEnd = travel.startMs + travel.durMs;
  const trackPop = introSpan(ph, 0.16, 0.4);
  const trackTrack: Track = { ...popTrack(sw, trackPop, c.textOut.beat), colour: [[travel.startMs, c.secondary], [travelEnd, c.accent, "inOut"]] };
  pieces.push(shape(c, "switch", 2, roundedRectPath(-swW / 2, -swH / 2, swW, swH, swH / 2), c.secondary, trackTrack));
  const reach = swW / 2 - swH / 2;
  const thumbPop = introSpan(ph, 0.26, 0.46);
  const leave = c.textOut.beat;
  const leaveEnd = leave.startMs + leave.durMs;
  const thumbX: Frames = [[travel.startMs, sw.x - reach], [travelEnd, sw.x + reach, "inOut"]];
  const thumbScale: Frames = [[thumbPop.startMs, 0], [thumbPop.startMs + thumbPop.durMs, 1, "outBack"], [leave.startMs, 1], [leaveEnd, 0, "in"]];
  const thumbTrack: Track = { x: thumbX, y: [[input.fromMs, sw.y]], sx: thumbScale, sy: thumbScale };
  pieces.push(shape(c, "thumb", 3, ellipsePath(0, 0, thumb / 2), c.panel, thumbTrack));
  // The cross leaves as the thumb arrives; the tick springs in after it.
  const crossOut = introSpan(ph, 0.66, 0.74);
  const tickIn = introSpan(ph, 0.74, 0.92);
  const crossScale: Frames = [[thumbPop.startMs, 0], [thumbPop.startMs + thumbPop.durMs, 1, "outBack"], [crossOut.startMs, 1], [crossOut.startMs + crossOut.durMs, 0, "in"]];
  pieces.push(shape(c, "thumb:cross", 4, crossPath(13 * u, 7 * u), readable(c.secondary, c.panel), { ...thumbTrack, sx: crossScale, sy: crossScale }));
  const tickScale: Frames = [[tickIn.startMs, 0], [tickIn.startMs + tickIn.durMs, 1, "outBack"], [leave.startMs, 1], [leaveEnd, 0, "in"]];
  pieces.push(shape(c, "thumb:tick", 4, checkPath(32 * u), readable(c.accent, c.panel), { ...thumbTrack, sx: tickScale, sy: tickScale }));

  // The two approach labels beside the switch: the first dims as the thumb leaves it, the second takes the accent.
  const labelIn = { move: fade(), beat: introSpan(ph, 0.22, 0.5) };
  const dim = introSpan(ph, 0.5, 0.7);
  const lit = introSpan(ph, 0.72, 0.9);
  const strong = readable(c.accent, c.panel);
  pair.forEach((_, i) => {
    const block = labels[i]!;
    const x1 = i === 0 ? left : sw.x + swW / 2 + sideGap;
    const x2 = i === 0 ? sw.x - swW / 2 - sideGap : right;
    const colour: ColourFrames = i === 0
      ? [[dim.startMs, c.ink], [dim.startMs + dim.durMs, c.muted, "inOut"]]
      : [[lit.startMs, c.muted], [lit.startMs + lit.durMs, strong, "inOut"]];
    pieces.push(...linePieces(c, { id: `o${i + 1}:label`, z: 2, block, x1, x2, top: sw.y - (capOf(block) + (block.lines.length - 1) * 1.12 * block.sizePx) / 2, align: i === 0 ? "right" : "left", fill: i === 0 ? c.ink : c.muted, enter: labelIn, exit: c.textOut, colour }));
  });

  // Values under each side.
  const bodyTop = top + bodyTopAt;
  pair.forEach((_, i) => {
    const x1 = i === 0 ? left : right - colW;
    const enter = { move: rise(14 * u), beat: introSpan(ph, 0.34 + 0.05 * i, 0.64 + 0.05 * i) };
    const col = [
      ...linePieces(c, { id: `o${i + 1}:value`, z: 2, block: values[i]!, x1, x2: x1 + colW, top: rowTop(body, 0, values[i]!, bodyTop), align: "center", fill: c.ink, enter, exit: c.textOut }),
      ...linePieces(c, { id: `o${i + 1}:detail`, z: 2, block: details[i]!, x1, x2: x1 + colW, top: rowTop(body, 1, details[i]!, bodyTop), align: "center", fill: c.muted, enter, exit: c.textOut }),
    ];
    pieces.push(...inSequence(c, col, enter.beat, c.textOut.beat));
  });

  pieces.push(...thirdRow(c, left, right, top + rowTopAt, 6, c.track, introSpan(ph, 0.6, 0.9)));
  if (pill) pieces.push(...pillPieces(c, pill, { x: c.centre.x, y: top + pillTop + pill.height / 2 }, 8, { fill: c.accent, text: contrastText(c.accent) }, introSpan(ph, 0.82, 1), c.textOut.beat));
  return finish(c, pieces);
}

// ─── pick-one ───────────────────────────────────────────────────────────────

function pickOne(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const shown = c.choices[2].present ? c.choices : ([c.choices[0], c.choices[1]] as const);
  const tileW = 236 * u;
  const gap = 26 * u;
  const total = shown.length * tileW + (shown.length - 1) * gap;
  const padX = 22 * u;
  const inner = tileW - 2 * padX;
  const lift = 30 * u;
  const selected = 1;

  const labels = shown.map((o) => tb(c, o.label, c.bodyBold, 26, 20, inner, 1, 1.2, true));
  const values = shown.map((o) => tb(c, o.value, c.title, 44, 26, inner, 2, 1.08, true));
  const details = shown.map((o) => tb(c, o.detail, c.body, 23, 19, inner, 3, 1.25, true));
  const body = rows([labels, values, details], [16 * u, 12 * u]);
  const tileH = Math.max(250 * u, body.height + 64 * u);
  const plate = titlePlate(c, Math.max(total, 640 * u));
  const pill = pillLayout(c, Math.max(total, 640 * u), true);

  let y = 0;
  const plateTop = y;
  if (plate) y += plate.height + 30 * u + lift;
  const tilesTop = y;
  y += tileH + 10 * u;
  const pillTop = y + 30 * u;
  if (pill) y = pillTop + pill.height;
  const top = c.centre.y - y / 2;
  const tilesY = top + tilesTop + tileH / 2;
  const x0 = c.centre.x - total / 2 + tileW / 2;

  const pieces: Piece[] = plate ? plate.pieces(top + plateTop) : [];
  const spread = introSpan(ph, 0.08, 0.46);
  const textIn = introSpan(ph, 0.44, 0.68);
  const raise = introSpan(ph, 0.74, 1);
  const raiseEnd = raise.startMs + raise.durMs;
  const leave = outroSpan(ph, 0.4, 0.94);
  const leaveEnd = leave.startMs + leave.durMs;
  const onAccent = contrastText(c.accent);
  shown.forEach((_, i) => {
    const at = { x: x0 + i * (tileW + gap), y: tilesY };
    const chosen = i === selected;
    const scale: F = [[spread.startMs, 0], [spread.startMs + spread.durMs, 1, "outQuint"]];
    const yFrames: F = [[input.fromMs, at.y]];
    if (chosen) {
      scale.push([raise.startMs, 1], [raiseEnd, 1.06, "outBack"]);
      yFrames.push([raise.startMs, at.y], [raiseEnd, at.y - lift, "outBack"]);
    }
    const restScale = chosen ? 1.06 : 1;
    scale.push([leave.startMs, restScale], [leaveEnd, 0, "in"]);
    // The tiles spread out of one stack at full opacity (their overlap never stacks translucency).
    const tile: Track = { x: [[spread.startMs, c.centre.x], [spread.startMs + spread.durMs, at.x, "outQuint"]], y: yFrames, sx: scale, sy: scale };
    pieces.push({
      ...shape(c, `tile:${i}`, chosen ? 4 : 2, roundedRectPath(-tileW / 2, -tileH / 2, tileW, tileH, 26 * u), c.panel, chosen ? { ...tile, colour: [[raise.startMs, c.panel], [raise.startMs + raise.durMs * 0.6, c.accent, "inOut"]] } : tile, {
        shadows: [{ dx: 0, dy: 10 * u, blur: 0, colour: mixColour(c.panel, c.ink, 0.22), alpha: 1 }],
        stroke: { widthPx: 4 * u, colour: chosen ? c.accent : c.secondary },
      }),
    });
    const tileTop = tilesY - tileH / 2;
    const bodyTop = tileTop + (tileH - body.height) / 2;
    const turn = (from: string, to: string): ColourFrames | undefined => (chosen ? [[raise.startMs, from], [raise.startMs + raise.durMs * 0.6, to, "inOut"]] : undefined);
    const parts = [
      { id: `o${i + 1}:label`, block: labels[i]!, row: 0, fill: readable(c.secondary, c.panel), to: onAccent },
      { id: `o${i + 1}:value`, block: values[i]!, row: 1, fill: c.ink, to: onAccent },
      { id: `o${i + 1}:detail`, block: details[i]!, row: 2, fill: c.muted, to: mixColour(onAccent, c.accent, 0.22) },
    ];
    const col: TextPiece[] = [];
    for (const part of parts) {
      const colour = turn(part.fill, part.to);
      col.push(...groupLines(c, { id: part.id, z: chosen ? 5 : 3, block: part.block, x1: at.x - inner / 2, x2: at.x + inner / 2, top: rowTop(body, part.row, part.block, bodyTop), align: "center", fill: part.fill, ...(colour ? { colour } : {}) }, at, tile, textIn, c.textOut.beat));
    }
    pieces.push(...inSequence(c, col, textIn, c.textOut.beat));
  });
  if (pill) pieces.push(...pillPieces(c, pill, { x: c.centre.x, y: top + pillTop + pill.height / 2 }, 8, { fill: c.panel, text: c.ink, icon: readable(c.accent, c.panel), shadow: slab(c, 8) }, introSpan(ph, 0.8, 1), c.textOut.beat));
  return finish(c, pieces);
}

// ─── price-and-payoff ───────────────────────────────────────────────────────

const TAG = { width: 300, roof: 58, shoulder: 22, radius: 26, hole: 14, swing: 22, lean: 3, samples: 12 } as const;

/** A hanging price tag around its hole at (0, 0): a pointed roof over a body reaching `bottom`, the hole cut out. */
function tagPath(u: number, bottom: number): PathCmd[] {
  const h = (TAG.width * u) / 2;
  return [
    ...roundedPolygonPath([[0, -TAG.roof * u], [h, TAG.shoulder * u], [h, bottom], [-h, bottom], [-h, TAG.shoulder * u]], TAG.radius * u),
    ...reversedPath(ellipsePath(0, 0, TAG.hole * u)),
  ];
}

function priceAndPayoff(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const tagW = TAG.width * u;
  const inner = tagW - 60 * u;
  const pair = [c.choices[0], c.choices[1]] as const;
  const fills = [c.secondary, c.accent] as const;

  // The verdict badge between the tags: up to three short lines.
  const badgeInner = 168 * u;
  const verdict = tb(c, c.verdict, c.bodyBold, 27, 20, badgeInner, 3, 1.14, true);
  const badgeW = badgeInner + 32 * u;
  const badgeH = verdict.height + 40 * u;
  const gap = verdict.lines.length > 0 ? badgeW + 40 * u : 90 * u;

  const labels = pair.map((o) => tb(c, o.label, c.bodyBold, 26, 20, inner));
  const values = pair.map((o) => tb(c, o.value, c.title, 62, 30, inner));
  const details = pair.map((o) => tb(c, o.detail, c.body, 24, 19, inner, 3, 1.25));
  const body = rows([labels, values, details], [16 * u, 12 * u]);
  const contentTop = 52 * u;
  const bottom = Math.max(240 * u, contentTop + body.height + 50 * u);
  const total = 2 * tagW + gap;
  const plate = titlePlate(c, total);

  let y = 0;
  const plateTop = y;
  if (plate) y += plate.height + 36 * u;
  const holeAt = y + TAG.roof * u + 8 * u;
  y = holeAt + bottom + 22 * u;
  const rowTopAt = y + 20 * u;
  if (c.choices[2].present) y = rowTopAt + ROW.height * u + 10 * u;
  const top = c.centre.y - y / 2;
  const holeY = top + holeAt;

  const pieces: Piece[] = plate ? plate.pieces(top + plateTop) : [];
  const swing = introSpan(ph, 0.08, 0.66);
  const textIn = introSpan(ph, 0.62, 0.86);
  const leave = outroSpan(ph, 0.4, 1);
  pair.forEach((_, i) => {
    const side = i === 0 ? -1 : 1;
    const hole = { x: c.centre.x + side * (tagW + gap) / 2, y: holeY };
    // Swings in from outside on its hole and settles leaning inward (bottoms towards the middle).
    const rest = side * TAG.lean;
    const from = -side * TAG.swing;
    const rz: F = [[swing.startMs, from]];
    for (let k = 1; k <= TAG.samples; k++) {
      const s = k / TAG.samples;
      rz.push([swing.startMs + swing.durMs * s, rest + (from - rest) * (1 - s) ** 2 * Math.cos(2 * Math.PI * s)]);
    }
    const o: F = [[swing.startMs, 0], [swing.startMs + swing.durMs * 0.3, 1], [leave.startMs + leave.durMs * 0.4, 1], [leave.startMs + leave.durMs, 0]];
    const settle: Frames = [[leave.startMs, 1], [leave.startMs + leave.durMs, 0.92, "in"]];
    const geometry: Track = { x: [[input.fromMs, hole.x]], y: [[input.fromMs, hole.y]], rz, sx: settle, sy: settle };
    pieces.push(shape(c, `tag:${i}`, 2, tagPath(u, bottom), fills[i]!, { ...geometry, o }));
    const onTag = contrastText(fills[i]!);
    const bodyTop = hole.y + contentTop;
    const parts = [
      { id: `o${i + 1}:label`, block: labels[i]!, row: 0, fill: mixColour(onTag, fills[i]!, 0.12) },
      { id: `o${i + 1}:value`, block: values[i]!, row: 1, fill: onTag },
      { id: `o${i + 1}:detail`, block: details[i]!, row: 2, fill: mixColour(onTag, fills[i]!, 0.22) },
    ];
    const col: TextPiece[] = [];
    for (const part of parts) {
      col.push(...groupLines(c, { id: part.id, z: 3, block: part.block, x1: hole.x - inner / 2, x2: hole.x + inner / 2, top: rowTop(body, part.row, part.block, bodyTop), align: "center", fill: part.fill }, hole, geometry, textIn, c.textOut.beat));
    }
    pieces.push(...inSequence(c, col, textIn, c.textOut.beat));
  });

  if (verdict.lines.length > 0) {
    const at = { x: c.centre.x, y: holeY + contentTop + Math.max(body.height, verdict.height) / 2 };
    const grow = introSpan(ph, 0.74, 1);
    const growEnd = grow.startMs + grow.durMs;
    const shrinkAway = outroSpan(ph, 0.4, 0.7);
    const badgeTrack: Track = {
      x: [[input.fromMs, at.x]],
      y: [[input.fromMs, at.y]],
      sx: [[grow.startMs, 0], [growEnd, 1, "outQuint"], [shrinkAway.startMs, 1], [shrinkAway.startMs + shrinkAway.durMs, 0, "in"]],
      sy: [[grow.startMs, 0.5], [growEnd, 1, "outBack"]],
    };
    pieces.push(panel({ id: "verdict", z: 5, fromMs: input.fromMs, toMs: input.toMs, width: badgeW, height: badgeH, radius: 26 * u, fill: c.ink, shadow: { dx: 0, dy: 8 * u, blur: 0, colour: c.panel, alpha: 1 }, track: badgeTrack }));
    const textTrack = moveTrack(at, null, c.textOut);
    pieces.push(...groupLines(c, { id: "verdict:text", z: 6, block: verdict, x1: at.x - badgeInner / 2, x2: at.x + badgeInner / 2, top: at.y - verdict.height / 2, align: "center", fill: contrastText(c.ink) }, at, textTrack, introSpan(ph, 0.86, 1), c.textOut.beat));
  }
  const left = c.centre.x - total / 2;
  pieces.push(...thirdRow(c, left, left + total, top + rowTopAt, 8, c.panel, introSpan(ph, 0.6, 0.9), slab(c, 8)));
  return finish(c, pieces);
}

// ─── replace-this-habit ─────────────────────────────────────────────────────

function replaceThisHabit(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const W = 800 * u;
  const padX = 50 * u;
  const inner = W - 2 * padX;
  const oldDisc = 60 * u;
  const newDisc = 74 * u;
  const textX = padX + newDisc + 28 * u;
  const textW = W - textX - padX;
  const [old, next] = [c.choices[0], c.choices[1]];

  const title = titleBlock(c, inner);
  const oldLabel = tb(c, old.label, c.bodyBold, 24, 19, textW);
  const oldValue = tb(c, old.value, c.title, 50, 30, textW);
  const oldDetail = tb(c, old.detail, c.body, 25, 20, textW, 2, 1.25);
  const newLabel = tb(c, next.label, c.bodyBold, 26, 20, textW);
  const newValue = tb(c, next.value, c.title, 68, 34, textW);
  const newDetail = tb(c, next.detail, c.body, 27, 21, textW, 2, 1.25);
  const stack = (blocks: readonly TextBlock[], gaps: readonly number[]) => rows(blocks.map((block) => [block]), gaps);
  const oldRows = stack([oldLabel, oldValue, oldDetail], [10 * u, 8 * u]);
  const newRows = stack([newLabel, newValue, newDetail], [10 * u, 10 * u]);
  const pill = pillLayout(c, textW, false);

  let y = 46 * u;
  const titleTop = y;
  if (title.lines.length > 0) y += title.height + 34 * u;
  const oldTop = y;
  y += Math.max(oldDisc, oldRows.height);
  const ruleAt = y + 24 * u;
  const newTop = ruleAt + 26 * u;
  y = newTop + Math.max(newDisc, newRows.height);
  const rowTopAt = y + 28 * u;
  if (c.choices[2].present) y = rowTopAt + ROW.height * u;
  const pillTop = y + 28 * u;
  if (pill) y = pillTop + pill.height;
  const H = y + 46 * u;
  const top = c.centre.y - H / 2;
  const cardLeft = c.centre.x - W / 2;
  const x1 = cardLeft + textX;
  const x2 = x1 + textW;

  const pieces: Piece[] = [card(c, c.centre, W, H)];
  pieces.push(...linePieces(c, { id: "title", z: 2, block: title, x1: cardLeft + padX, x2: cardLeft + W - padX, top: top + titleTop, align: "left", fill: c.ink, enter: { move: rise(16 * u), beat: introSpan(ph, 0.2, 0.5) }, exit: c.textOut }));

  // The old approach: arrives, is struck through, then dims.
  const oldIn = { move: rise(14 * u), beat: introSpan(ph, 0.18, 0.44) };
  const dim = introSpan(ph, 0.56, 0.72);
  // Dimmed, but never below small copy's contrast on the card.
  const dimTo = (from: string): ColourFrames => [[dim.startMs, from], [dim.startMs + dim.durMs, mutedText(from, c.panel, 0.45), "inOut"]];
  const oldDiscAt = { x: cardLeft + padX + newDisc / 2, y: top + oldTop + oldDisc / 2 };
  pieces.push(...markDisc(c, "old:mark", 3, oldDiscAt, oldDisc, c.secondary, crossPath(10 * u, 6 * u), contrastText(c.secondary), introSpan(ph, 0.16, 0.4), c.textOut.beat));
  const oldBody = top + oldTop + Math.max(0, (oldDisc - oldRows.height) / 2);
  const oldParts = [
    { id: "o1:label", block: oldLabel, row: 0, fill: c.muted },
    { id: "o1:value", block: oldValue, row: 1, fill: c.ink },
    { id: "o1:detail", block: oldDetail, row: 2, fill: c.muted },
  ];
  pieces.push(...inSequence(c, oldParts.flatMap((part) => linePieces(c, { id: part.id, z: 2, block: part.block, x1, x2, top: rowTop(oldRows, part.row, part.block, oldBody), align: "left", fill: part.fill, enter: oldIn, exit: c.textOut, colour: dimTo(part.fill) })), oldIn.beat, c.textOut.beat));
  if (oldValue.lines.length > 0) {
    // One horizontal strike through the old value, drawn left to right; it sinks with the text and wipes away opaque.
    const line = oldValue.lines[0]!;
    const baseline = rowTop(oldRows, 1, oldValue, oldBody) + line.baseline;
    const strikeY = baseline - capOf(oldValue) * 0.5;
    const w = line.width + 16 * u;
    const thick = 7 * u;
    const box = { x1: x1 - 8 * u - thick, y1: strikeY - 40 * u, x2: x1 - 8 * u + w + thick, y2: strikeY + 40 * u };
    pieces.push(shape(c, "o1:strike", 3, capsulePath(0, 0, w, 0, thick), c.secondary, moveTrack({ x: x1 - 8 * u, y: strikeY }, null, { move: { pose: { dy: 10 * u, opacity: 1 }, ease: "in", fadeShare: 1 }, beat: c.textOut.beat }), {
      clip: wipeClip(box, "left", introSpan(ph, 0.42, 0.58), outroSpan(ph, 0, 0.3), "inOut"),
    }));
  }

  // A quiet rule between the two.
  const ruleY = top + ruleAt;
  pieces.push(shape(c, "rule", 1, roundedRectPath(0, -1.5 * u, x2 - x1, 3 * u, 1.5 * u), c.track, moveTrack({ x: x1, y: ruleY }, null, { move: fade(), beat: c.plateOut }), {
    clip: wipeClip({ x1: x1 - 4 * u, y1: ruleY - 6 * u, x2: x2 + 4 * u, y2: ruleY + 6 * u }, "left", introSpan(ph, 0.48, 0.7)),
  }));

  // The replacement: larger, rising in with a tick.
  const newIn = { move: rise(30 * u), beat: introSpan(ph, 0.56, 0.86) };
  const newDiscAt = { x: cardLeft + padX + newDisc / 2, y: top + newTop + newDisc / 2 };
  pieces.push(...markDisc(c, "new:mark", 3, newDiscAt, newDisc, c.accent, checkPath(34 * u), contrastText(c.accent), introSpan(ph, 0.7, 0.92), c.textOut.beat));
  const newBody = top + newTop + Math.max(0, (newDisc - newRows.height) / 2);
  const newParts = [
    { id: "o2:label", block: newLabel, row: 0, fill: readable(c.accent, c.panel) },
    { id: "o2:value", block: newValue, row: 1, fill: c.ink },
    { id: "o2:detail", block: newDetail, row: 2, fill: c.muted },
  ];
  pieces.push(...inSequence(c, newParts.flatMap((part) => linePieces(c, { id: part.id, z: 2, block: part.block, x1, x2, top: rowTop(newRows, part.row, part.block, newBody), align: "left", fill: part.fill, enter: newIn, exit: c.textOut })), newIn.beat, c.textOut.beat));

  pieces.push(...thirdRow(c, x1, x2, top + rowTopAt, 5, c.track, introSpan(ph, 0.64, 0.94)));
  if (pill) pieces.push(...pillPieces(c, pill, { x: x1 + pill.width / 2, y: top + pillTop + pill.height / 2 }, 7, { fill: c.accent, text: contrastText(c.accent) }, introSpan(ph, 0.82, 1), c.textOut.beat));
  return finish(c, pieces);
}

// ─── cheap-or-expensive ─────────────────────────────────────────────────────

function cheapOrExpensive(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const cardW = 330 * u;
  const gap = 110 * u;
  const total = 2 * cardW + gap;
  const inner = cardW - 52 * u;
  const bandH = 66 * u;
  const pair = [c.choices[0], c.choices[1]] as const;
  const fills = [c.secondary, c.accent] as const;

  const labels = pair.map((o) => tb(c, o.label, c.bodyBold, 26, 20, inner));
  const values = pair.map((o) => tb(c, o.value, c.title, 76, 34, inner));
  const details = pair.map((o) => tb(c, o.detail, c.body, 25, 20, inner, 2, 1.25));
  const body = rows([values, details], [14 * u]);
  const pill = pillLayout(c, total, false);
  const bodyTopIn = bandH + 34 * u;
  const cardH = Math.max(280 * u, bodyTopIn + body.height + (pill ? 62 * u : 36 * u));
  const plate = titlePlate(c, total);

  let y = 0;
  const plateTop = y;
  if (plate) y += plate.height + 34 * u;
  const cardsTop = y;
  y += cardH + (pill ? pill.height / 2 : 10 * u);
  const rowTopAt = y + 26 * u;
  if (c.choices[2].present) y = rowTopAt + ROW.height * u + 10 * u;
  const top = c.centre.y - y / 2;
  const cardsY = top + cardsTop + cardH / 2;
  const cardTop = cardsY - cardH / 2;

  const pieces: Piece[] = plate ? plate.pieces(top + plateTop) : [];
  const slideIn = introSpan(ph, 0.06, 0.42);
  const leave = outroSpan(ph, 0.4, 1);
  pair.forEach((_, i) => {
    const side = i === 0 ? -1 : 1;
    const at = { x: c.centre.x + side * (cardW + gap) / 2, y: cardsY };
    pieces.push(panel({ id: `card:${i}`, z: 2, fromMs: input.fromMs, toMs: input.toMs, width: cardW, height: cardH, radius: 26 * u, fill: c.panel, shadow: slab(c), track: moveTrack(at, { move: { pose: { dx: side * 120 * u }, ease: "outQuint", fadeShare: 0.5 }, beat: slideIn }, { move: combine(sink(10 * u), fade()), beat: leave }) }));
    // The coloured band wipes down over the opaque card, its label with it.
    const x1 = at.x - cardW / 2;
    const band = introSpan(ph, 0.38 + 0.05 * i, 0.58 + 0.05 * i);
    const bandBox = { x1: x1 - 2 * u, y1: cardTop - 2 * u, x2: x1 + cardW + 2 * u, y2: cardTop + bandH };
    const bandExit = { move: fade(), beat: outroSpan(ph, 0.22, 0.4) };
    pieces.push(shape(c, `band:${i}`, 3, roundedRectPath(-cardW / 2, 0, cardW, bandH, [26 * u, 26 * u, 0, 0]), fills[i]!, moveTrack({ x: at.x, y: cardTop }, null, bandExit), { clip: wipeClip(bandBox, "top", band, null, "outQuint") }));
    const label = labels[i]!;
    pieces.push(...linePieces(c, { id: `o${i + 1}:label`, z: 4, block: label, x1: at.x - inner / 2, x2: at.x + inner / 2, top: cardTop + bandH / 2 - capOf(label) / 2, align: "center", fill: contrastText(fills[i]!), enter: null, exit: { move: fade(), beat: outroSpan(ph, 0, 0.22) }, clip: () => wipeClip({ ...bandBox, y2: bandBox.y2 + 20 * u }, "top", band, null, "outQuint") }));
    // The value rises into place inside its own row.
    const value = values[i]!;
    const valueTop = rowTop(body, 0, value, cardTop + bodyTopIn);
    const riseIn = introSpan(ph, 0.5 + 0.05 * i, 0.8 + 0.05 * i);
    const col: TextPiece[] = [];
    value.lines.forEach((line, index) => {
      const baseline = valueTop + line.baseline;
      const exit = moveTrack({ x: at.x, y: baseline }, null, c.textOut);
      col.push({
        ...blockTextPiece(value, {
          id: `o${i + 1}:value:${index}`,
          z: 4,
          fromMs: input.fromMs,
          toMs: input.toMs,
          text: line.text,
          fill: c.ink,
          anchor: "baseline-center",
          track: { ...exit, y: [[riseIn.startMs, baseline + 1.6 * value.sizePx], [riseIn.startMs + riseIn.durMs, baseline, "outQuint"], ...(exit.y!.length > 1 ? exit.y! : [])] },
          language: c.language,
        }),
        clip: { x1: [[input.fromMs, at.x - cardW / 2]], x2: [[input.fromMs, at.x + cardW / 2]], y1: [[input.fromMs, baseline - capOf(value) - 0.3 * value.sizePx]], y2: [[input.fromMs, baseline + 0.3 * value.sizePx]] },
      });
    });
    const detail = details[i]!;
    col.push(...linePieces(c, { id: `o${i + 1}:detail`, z: 4, block: detail, x1: at.x - inner / 2, x2: at.x + inner / 2, top: rowTop(body, 1, detail, cardTop + bodyTopIn), align: "center", fill: c.muted, enter: { move: rise(12 * u), beat: introSpan(ph, 0.6 + 0.05 * i, 0.86 + 0.05 * i) }, exit: c.textOut }));
    pieces.push(...inSequence(c, col, null, c.textOut.beat));
  });
  if (pill) {
    // The verdict chip expands across the gap at the cards' feet.
    const at = { x: c.centre.x, y: cardTop + cardH };
    const grow = introSpan(ph, 0.76, 1);
    const growEnd = grow.startMs + grow.durMs;
    const away = outroSpan(ph, 0.3, 0.55);
    const chipTrack: Track = { x: [[input.fromMs, at.x]], y: [[input.fromMs, at.y]], sx: [[grow.startMs, 0], [growEnd, 1, "outQuint"], [away.startMs, 1], [away.startMs + away.durMs, 0, "in"]], sy: [[grow.startMs, 0.6], [growEnd, 1, "outBack"]] };
    pieces.push(panel({ id: "verdict", z: 6, fromMs: input.fromMs, toMs: input.toMs, width: pill.width, height: pill.height, radius: pill.height / 2, fill: c.ink, track: chipTrack }));
    const textTrack = moveTrack(at, null, { move: fade(), beat: outroSpan(ph, 0, 0.3) });
    pieces.push(...groupLines(c, { id: "verdict:text", z: 7, block: pill.block, x1: at.x - pill.block.width / 2, x2: at.x + pill.block.width / 2, top: at.y - capOf(pill.block) / 2, align: "center", fill: contrastText(c.ink) }, at, textTrack, introSpan(ph, 0.88, 1), outroSpan(ph, 0, 0.3)));
  }
  const left = c.centre.x - total / 2;
  pieces.push(...thirdRow(c, left, left + total, top + rowTopAt, 8, c.panel, introSpan(ph, 0.62, 0.92), slab(c, 8)));
  return finish(c, pieces);
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "compare-choice-pros-and-cons": prosAndCons,
  "compare-choice-two-options": twoOptions,
  "compare-choice-reveal-the-difference": revealTheDifference,
  "compare-choice-time-or-money": timeOrMoney,
  "compare-choice-switch-the-approach": switchTheApproach,
  "compare-choice-pick-one": pickOne,
  "compare-choice-price-and-payoff": priceAndPayoff,
  "compare-choice-replace-this-habit": replaceThisHabit,
  "compare-choice-cheap-or-expensive": cheapOrExpensive,
};

export const compareChoiceProgram: GraphicProgram = {
  family: "compare-choice",
  build: (input) => (VARIANTS[input.variant] ?? prosAndCons)(input),
};
