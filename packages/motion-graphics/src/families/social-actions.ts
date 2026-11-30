import { type ColourFrames, type Ease, ellipsePath, type Frames, type PathCmd, type Piece, roundedRectPath, type ShapePiece, type Track } from "@narriflow/caption-scene";
import { captionTextDirection } from "@narriflow/validators";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  actionGlyph,
  type Beat,
  blockTextPiece,
  chevronUpPath,
  contrastText,
  cursorPath,
  fadeFrames,
  type GraphicFace,
  graphicFace,
  handCursorPath,
  icon,
  introAt,
  introSpan,
  lineAnchor,
  mixColour,
  moveTrack,
  mutedText,
  neutralTrack,
  originFor,
  outroSpan,
  panelPath,
  type Phases,
  phases,
  restBox,
  ringPath,
  rise,
  sequentialFades,
  type TextAlign,
  type TextBlock,
  textBlock,
} from "../kit";

/**
 * social-actions: three explicit social actions (label + count or status each) and a handle, arranged
 * as a rail, a dock or a sequential strip (families.md §31). Single-action research concepts become one
 * featured action with two smaller companions, all visible. Presses and checks are illustrative: they
 * never execute anything or alter a count.
 *
 * - `vertical-action-rail`: a narrow rail of glyphs with counts and labels reveals downward; the featured
 *   action sits last, beside the handle footer, and enlarges once into the accent.
 * - `three-tile-actions`: three tiles (the middle one wider) rise with alternating tilts and settle; a
 *   cursor presses each in turn and it turns accent.
 * - `share-route`: a share disc pops and a pill wipes out of it; a destination chip with the handle
 *   travels up out of the disc; the companions sit below as small pills.
 * - `outline-like-counter`: an outlined count balloon opens around the featured heart and its count; a
 *   finger taps the heart, which fills with the accent; companions and the handle reveal beneath.
 * - `like-confirmation-pill`: an accent pill with the featured action compresses under a cursor press
 *   and resolves to a quiet pill with the action and its count; the other two sit in a compact footer.
 * - `one-slot-cta-cycle`: one narrow accent strip grows from a block and rolls through every entered
 *   action label behind a vertical mask, settling on the first; glyphs, counts and handle sit in a footer.
 * - `speech-share-sticker`: a speech sticker swings level; its featured label lifts once above two
 *   smaller companion rows and the handle.
 * - `swipe-up-chevrons`: two chevrons make two upward passes above a featured action and handle pill;
 *   the companions stay below.
 * - `action-checklist`: three action rows reveal as a checklist under the handle; a cursor draws each
 *   row's confirmation mark in turn.
 *
 * Timing: every reveal, press and pointer pass finishes inside the intro (at most 800 ms), so the
 * reading hold is still; pointers pop in and shrink away at full opacity before the hold.
 *
 * Stacking (`stacking.ts`): plates fade only before any text arrives and after it has gone; all text
 * fades in one reading-order sequence (`sequentialFades`), so at most one text piece is ever partly
 * transparent; glyphs, discs, chips, pointers, balloons and strips move at full opacity (scale, clip,
 * translation). No shadows.
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1). Every variant places at
 * 68% height, so each stays under 480 u tall and 900 u wide.
 */

type Pt = { readonly x: number; readonly y: number };
type F = [number, number, Ease?][];

const TIMING = { introMs: 800, outroMs: 300 } as const;

// ——— Actions ———

type GlyphKind = "heart" | "comment" | "share" | "bookmark" | "bell" | "plus" | "repost" | "star" | "play";

export interface SocialAction {
  readonly slot: 1 | 2 | 3;
  /** The entered label, or a neutral numbered caption when only a count is entered. */
  readonly label: string;
  readonly count: string;
  readonly glyph: GlyphKind;
}

const KEYWORDS: readonly (readonly [GlyphKind, RegExp])[] = [
  ["heart", /\b(like|likes|liked|love|heart)\b/iu],
  ["comment", /\b(comment|comments|reply|replies|ask|chat|message|dm)\b/iu],
  ["repost", /\b(repost|reposts|retweet|remix|duet|stitch)\b/iu],
  ["share", /\b(share|shares|shared|send|forward)\b/iu],
  ["bookmark", /\b(save|saves|saved|bookmark|keep)\b/iu],
  ["bell", /\b(notify|notifications?|bell|alerts?|remind)\b/iu],
  ["plus", /\b(follow|subscribe|join|add)\b/iu],
  ["star", /\b(rate|star|favou?rite)\b/iu],
  ["play", /\b(watch|play|view|views)\b/iu],
];
const SLOT_GLYPH: Readonly<Record<1 | 2 | 3, GlyphKind>> = { 1: "heart", 2: "share", 3: "bookmark" };

/** The glyph an action draws: the first matching keyword of its label, else its slot's (heart, share, bookmark). */
export function actionGlyphKind(label: string, slot: 1 | 2 | 3): GlyphKind {
  return KEYWORDS.find(([, pattern]) => pattern.test(label))?.[0] ?? SLOT_GLYPH[slot];
}

/**
 * The actions drawn, in slot order. An action collapses when both its label and its count are blank; a
 * count without a label gets "Action n". When all three are blank, the three glyphs still show (a
 * social-actions graphic is its actions), without text.
 */
export function socialActions(fields: GraphicBuildInput["fields"]): SocialAction[] {
  const raw = ([1, 2, 3] as const).map((slot) => ({ slot, label: (fields[`action${slot}Label`]?.text ?? "").trim(), count: (fields[`action${slot}Count`]?.text ?? "").trim() }));
  const present = raw.filter((action) => action.label !== "" || action.count !== "");
  return (present.length > 0 ? present : raw).map((action) => ({
    slot: action.slot,
    label: action.label !== "" ? action.label : action.count !== "" ? `Action ${action.slot}` : "",
    count: action.count,
    glyph: actionGlyphKind(action.label, action.slot),
  }));
}

function glyphPath(kind: GlyphKind, size: number): PathCmd[] {
  switch (kind) {
    case "heart":
    case "comment":
    case "share":
    case "star":
      return icon(kind, size).body;
    default:
      return actionGlyph(kind, size);
  }
}

// ——— Context ———

interface Ctx {
  readonly input: GraphicBuildInput;
  readonly u: number;
  readonly ph: Phases;
  readonly centre: Pt;
  readonly panel: string;
  readonly ink: string;
  readonly accent: string;
  readonly muted: string;
  readonly onAccent: string;
  /** Quiet plates on the panel (rows, dividers, empty marks). */
  readonly quiet: string;
  readonly title: GraphicFace;
  readonly body: GraphicFace;
  readonly actions: readonly SocialAction[];
  readonly handle: string;
  readonly rtl: boolean;
  readonly language: string | null;
}

function context(input: GraphicBuildInput): Ctx {
  const panel = input.colours.panel!;
  const ink = input.colours.text!;
  const accent = input.colours.accent!;
  const actions = socialActions(input.fields);
  const handle = (input.fields.handle?.text ?? "").trim();
  const firstText = actions.find((action) => action.label !== "")?.label ?? handle;
  return {
    input,
    u: input.u,
    ph: phases(input.fromMs, input.toMs, TIMING),
    centre: input.centerPx,
    panel,
    ink,
    accent,
    muted: mutedText(ink, panel, 0.36),
    onAccent: contrastText(accent),
    quiet: neutralTrack(panel, ink, 0.12),
    title: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    body: graphicFace(input.fonts.body ?? "Inter"),
    actions,
    handle,
    rtl: firstText !== "" && captionTextDirection(firstText) === "rtl",
    language: input.language,
  };
}

/** The featured action (the action in `slot`, else the first) and the others, in slot order. */
function featuredOf(ctx: Ctx, slot: 1 | 2 | 3): { featured: SocialAction; companions: SocialAction[] } {
  const featured = ctx.actions.find((action) => action.slot === slot) ?? ctx.actions[0]!;
  return { featured, companions: ctx.actions.filter((action) => action !== featured) };
}

const at = (ctx: Ctx, fraction: number) => introAt(ctx.ph, fraction);
const span = (ctx: Ctx, a: number, b: number): Beat => introSpan(ctx.ph, a, b);
const out = (ctx: Ctx, a: number, b: number): Beat => outroSpan(ctx.ph, a, b);
const endOf = (beat: Beat) => beat.startMs + beat.durMs;

const block = (ctx: Ctx, text: string, font: GraphicFace, size: number, min: number, maxWidth: number, maxLines = 1): TextBlock =>
  textBlock({ text, font, sizePx: size * ctx.u, minSizePx: min * ctx.u, maxWidth: Math.max(1, maxWidth), maxLines, lineHeight: 1.18 }, ctx.input.measure);

/** Natural one-line width of `text` at `size`, px (for sizing plates before fitting). */
const natural = (ctx: Ctx, text: string, font: GraphicFace, size: number) => (text === "" ? 0 : block(ctx, text, font, size, size, 1e6).width);

/** Cap height of a block's first line, px. */
const capOf = (text: TextBlock) => text.font.capHeight * text.sizePx;

// ——— Pieces ———

/** Text to lay out: its lines join one reading-order fade sequence in `finish`. */
interface Run {
  readonly id: string;
  readonly block: TextBlock;
  readonly x1: number;
  readonly x2: number;
  /** First cap top. */
  readonly top: number;
  readonly align: TextAlign;
  readonly fill: string;
  readonly z: number;
  readonly colour?: ColourFrames;
  /** A group scale about a centre (a pressed tile): the line keeps its place in the group. */
  readonly press?: Press;
  /** The line rides this pivot track (a travelling chip), instead of rising in. */
  readonly ride?: { readonly pivot: Pt; readonly track: Track };
  /** Extra y frames after the line has arrived (a lift), relative to rest. */
  readonly lift?: F;
  /** No rise: the line fades in place. */
  readonly still?: boolean;
  /** Its own opacity windows instead of a turn in the sequence (and its own lifetime). */
  readonly own?: { readonly o: Frames; readonly fromMs: number; readonly toMs: number; readonly spring?: { readonly startMs: number; readonly durMs: number; readonly centre: Pt } };
}

/** A group scale about `centre`: uniform scale keyframes (from 1 back to 1). */
interface Press {
  readonly centre: Pt;
  readonly frames: F;
}

/** A press: dip to `depth` then spring back, from intro fraction `fraction`. */
const pressAt = (ctx: Ctx, centre: Pt, fraction: number, depth = 0.9): Press => ({
  centre,
  frames: [[at(ctx, fraction), 1], [at(ctx, fraction + 0.04), depth, "out"], [at(ctx, fraction + 0.13), 1, "outBack"]],
});

/** Position frames of a point `p` that scales with a group about `press.centre`. */
const pressedAxis = (p: number, c: number, press: Press): F => press.frames.map(([t, s, e]) => (e ? [t, p + (s - 1) * (p - c), e] : [t, p + (s - 1) * (p - c)]));

const sorted = (frames: F): F => [...frames].sort((a, b) => a[0] - b[0]);

/**
 * A full-opacity glyph (or disc): pops from nothing about its centre over `popBeat`, may press with a
 * group, and shrinks away over `exitBeat`.
 */
function glyphPiece(ctx: Ctx, options: { id: string; z: number; path: PathCmd[]; centre: Pt; fill: string; pop: Beat; exit: Beat; press?: Press; colour?: ColourFrames; scale?: F; stroke?: { widthPx: number; colour: string }; fromMs?: number; toMs?: number; popFrom?: number }): ShapePiece {
  const { centre, pop, exit } = options;
  const popFrom = options.popFrom ?? 0;
  const s: F = popFrom === 1 ? [[pop.startMs, 1]] : [[pop.startMs, popFrom], [endOf(pop), 1, "outBack"]];
  const x: F = [[pop.startMs, centre.x]];
  const y: F = [[pop.startMs, centre.y]];
  if (options.scale) s.push(...options.scale);
  if (options.press) {
    s.push(...options.press.frames);
    x.push(...pressedAxis(centre.x, options.press.centre.x, options.press));
    y.push(...pressedAxis(centre.y, options.press.centre.y, options.press));
  }
  s.push([exit.startMs, 1], [endOf(exit), 0, "in"]);
  const scale = sorted(s);
  return {
    id: options.id,
    kind: "shape",
    z: options.z,
    fromMs: options.fromMs ?? ctx.input.fromMs,
    toMs: options.toMs ?? ctx.input.toMs,
    track: { x: sorted(x), y: sorted(y), sx: scale, sy: scale, ...(options.colour ? { colour: options.colour } : {}) },
    path: options.path,
    fill: { colour: options.fill },
    ...(options.stroke ? { stroke: options.stroke } : {}),
  };
}

/** A plate that fades in over `fadeIn` (rising `riseU` with it) and out over `fadeOut`; optionally pressed. */
function platePiece(ctx: Ctx, options: { id: string; z: number; path: PathCmd[]; centre: Pt; fill: string; fadeIn: Beat; fadeOut: Beat; riseU?: number; press?: Press; colour?: ColourFrames }): ShapePiece {
  const { centre, fadeIn, fadeOut } = options;
  const enter = options.riseU ? { move: rise(options.riseU * ctx.u), beat: { startMs: fadeIn.startMs, durMs: fadeIn.durMs * 1.6 } } : null;
  const track: Track = { ...moveTrack(centre, enter, null), o: fadeFrames(fadeIn, fadeOut) };
  if (options.press) {
    const s = sorted([[fadeIn.startMs, 1], ...options.press.frames]);
    track.sx = s;
    track.sy = s;
  }
  if (options.colour) track.colour = options.colour;
  return { id: options.id, kind: "shape", z: options.z, fromMs: ctx.input.fromMs, toMs: ctx.input.toMs, track, path: options.path, fill: { colour: options.fill } };
}

const pill = (width: number, height: number, radius = height / 2): PathCmd[] => roundedRectPath(-width / 2, -height / 2, width, height, radius);
const disc = (radius: number): PathCmd[] => ellipsePath(0, 0, radius, radius);

/**
 * Text runs as pieces: every line takes the next opacity turn of one sequence that fades in over
 * `textIn` and out (reverse order) over `textOut`, rising in unless it rides, presses or is still.
 */
function finish(ctx: Ctx, pieces: Piece[], runs: readonly Run[], textIn: Beat, textOut: Beat): GraphicBuildResult {
  const { input, ph, u } = ctx;
  const lines = runs.flatMap((run) => run.block.lines.map((line, index) => ({ run, line, index })));
  const sequenced = lines.filter(({ run }) => !run.own);
  const turns = sequentialFades(textIn, textOut, Math.max(1, sequenced.length));
  let next = 0;
  for (const { run, line, index } of lines) {
    // `start` follows the layout's direction (a count of digits in an RTL row sits with its row).
    const anchorAt = run.align === "start" ? { x: ctx.rtl ? run.x2 - line.width : run.x1, anchor: "baseline-left" as const } : lineAnchor(line, run.align, run.x1, run.x2);
    const anchor = { x: anchorAt.x, y: run.top + line.baseline };
    let track: Track;
    let origin: { dx: number; dy: number } | undefined;
    let fromMs = input.fromMs;
    let toMs = input.toMs;
    if (run.ride) {
      track = { ...run.ride.track };
      origin = originFor(run.ride.pivot, anchor);
    } else if (run.own?.spring) {
      const spring = run.own.spring;
      const pivot = spring.centre;
      const s: F = [[spring.startMs, 0.84], [spring.startMs + spring.durMs, 1, "outBack"]];
      track = { x: [[spring.startMs, pivot.x]], y: [[spring.startMs, pivot.y + 6 * u], [spring.startMs + spring.durMs, pivot.y, "outBack"]], sx: s, sy: s };
      origin = originFor(pivot, anchor);
    } else if (run.press) {
      const s = sorted([[input.fromMs, 1], ...run.press.frames]);
      track = { x: sorted([[input.fromMs, anchor.x], ...pressedAxis(anchor.x, run.press.centre.x, run.press)]), y: sorted([[input.fromMs, anchor.y], ...pressedAxis(anchor.y, run.press.centre.y, run.press)]), sx: s, sy: s };
    } else {
      const turn = run.own ? null : turns[next];
      const startMs = turn ? turn.fadeIn.startMs : input.fromMs;
      const durMs = Math.min(ph.introEnd - startMs, ph.introMs * 0.3);
      track = run.still || durMs <= 0 ? { x: [[startMs, anchor.x]], y: [[startMs, anchor.y]] } : moveTrack(anchor, { move: rise(10 * u), beat: { startMs, durMs } }, null);
      if (run.lift) track.y = sorted([...(track.y as F), ...run.lift.map(([t, dy, e]): [number, number, Ease?] => (e ? [t, anchor.y + dy, e] : [t, anchor.y + dy]))]);
    }
    if (run.own) {
      track.o = run.own.o;
      fromMs = run.own.fromMs;
      toMs = run.own.toMs;
    } else {
      const turn = turns[next++]!;
      track.o = fadeFrames(turn.fadeIn, turn.fadeOut);
    }
    if (run.colour) track.colour = run.colour;
    pieces.push(blockTextPiece(run.block, {
      id: run.block.lines.length > 1 ? `${run.id}:${index}` : run.id,
      z: run.z,
      fromMs,
      toMs,
      text: line.text,
      fill: run.fill,
      anchor: anchorAt.anchor,
      track,
      ...(origin ? { origin } : {}),
      language: ctx.language,
    }));
  }
  return { pieces, box: restBox(pieces, input.measure, ph, ctx.centre) };
}

/**
 * A pointer (arrow or pointing hand) at full opacity: pops in at its approach point, glides to each
 * stop and dips on it at its tap, then shrinks away; all inside the intro. Its tip is the anchor.
 */
function pointer(ctx: Ctx, options: { id: string; z: number; kind: "arrow" | "hand"; size: number; from: Pt; stops: readonly { readonly at: Pt; readonly tap: number }[]; enter: number; leave: number }): ShapePiece {
  const { u } = ctx;
  const size = options.size * u;
  const enterMs = at(ctx, options.enter);
  const x: F = [[enterMs, options.from.x]];
  const y: F = [[enterMs, options.from.y]];
  const s: F = [[enterMs, 0], [at(ctx, options.enter + 0.08), 1, "outBack"]];
  options.stops.forEach((stop) => {
    const arrive = at(ctx, stop.tap - 0.03);
    x.push([arrive, stop.at.x, "outQuint"]);
    y.push([arrive, stop.at.y, "outQuint"]);
    s.push([at(ctx, stop.tap), 1], [at(ctx, stop.tap + 0.035), 0.82, "out"], [at(ctx, stop.tap + 0.09), 1, "outBack"]);
    x.push([at(ctx, stop.tap + 0.09), stop.at.x]);
    y.push([at(ctx, stop.tap + 0.09), stop.at.y]);
  });
  const leaveMs = at(ctx, options.leave);
  const goneMs = at(ctx, Math.min(1, options.leave + 0.08));
  const last = options.stops[options.stops.length - 1]!.at;
  x.push([goneMs, last.x + 18 * u, "in"]);
  y.push([goneMs, last.y + 18 * u, "in"]);
  s.push([leaveMs, 1], [goneMs, 0, "in"]);
  const scale = sorted(s);
  return {
    id: options.id,
    kind: "shape",
    z: options.z,
    fromMs: enterMs,
    toMs: goneMs,
    track: { x: sorted(x), y: sorted(y), sx: scale, sy: scale },
    path: options.kind === "hand" ? handCursorPath(size) : cursorPath(size),
    fill: { colour: ctx.ink },
    stroke: { widthPx: size * (options.kind === "hand" ? 0.045 : 0.07), colour: ctx.panel },
  };
}

// ——— Rows: glyph, label and count on one line ———

interface RowSpec {
  readonly glyph: number;
  readonly gap: number;
  readonly label: { readonly font: GraphicFace; readonly size: number; readonly min: number };
  readonly count: { readonly font: GraphicFace; readonly size: number; readonly min: number };
  /** Between label and count when inline, px-in-units. */
  readonly countGap: number;
}

interface RowLayout {
  readonly action: SocialAction;
  readonly glyphSize: number;
  readonly label: TextBlock;
  readonly count: TextBlock;
  /** Natural width of the whole row, px. */
  readonly width: number;
}

/** A row's blocks fitted into `maxWidth` (the label keeps at least 55% of the text room). */
function rowLayout(ctx: Ctx, action: SocialAction, spec: RowSpec, maxWidth: number): RowLayout {
  const { u } = ctx;
  const glyphSize = spec.glyph * u;
  const room = Math.max(1, maxWidth - glyphSize - spec.gap * u);
  const countNatural = natural(ctx, action.count, spec.count.font, spec.count.size);
  const countRoom = action.count === "" ? 0 : Math.min(countNatural, room * 0.45);
  const count = block(ctx, action.count, spec.count.font, spec.count.size, spec.count.min, Math.max(1, countRoom));
  const between = count.width > 0 && action.label !== "" ? spec.countGap * u : 0;
  const label = block(ctx, action.label, spec.label.font, spec.label.size, spec.label.min, Math.max(1, room - count.width - between));
  const textWidth = label.width + between + count.width;
  return { action, glyphSize, label, count, width: glyphSize + (textWidth > 0 ? spec.gap * u : 0) + textWidth };
}

/**
 * A row placed between `x1` and `x2` on centre line `cy`: glyph at the start edge (the end in RTL), label
 * next to it, count inline after the label or (justify) at the far edge.
 */
function placeRow(ctx: Ctx, row: RowLayout, spec: RowSpec, options: { x1: number; x2: number; cy: number; justify?: boolean; centred?: boolean }) {
  const { u } = ctx;
  const width = options.x2 - options.x1;
  const start = options.centred ? options.x1 + (width - row.width) / 2 : options.x1;
  const end = options.centred ? start + row.width : options.x2;
  const glyphOffset = row.glyphSize / 2;
  const glyphX = ctx.rtl ? end - glyphOffset : start + glyphOffset;
  const textStart = start + row.glyphSize + spec.gap * u;
  const textEnd = end - row.glyphSize - spec.gap * u;
  const between = row.count.width > 0 && row.label.width > 0 ? spec.countGap * u : 0;
  // Label and count, laid out left to right in LTR, right to left in RTL.
  let label: { x1: number; x2: number };
  let count: { x1: number; x2: number };
  if (!ctx.rtl) {
    label = { x1: textStart, x2: textStart + row.label.width };
    count = options.justify ? { x1: end - row.count.width, x2: end } : { x1: label.x2 + between, x2: label.x2 + between + row.count.width };
  } else {
    label = { x1: textEnd - row.label.width, x2: textEnd };
    count = options.justify ? { x1: start, x2: start + row.count.width } : { x1: label.x1 - between - row.count.width, x2: label.x1 - between };
  }
  const baseline = (text: TextBlock) => options.cy + capOf(text) / 2;
  return {
    glyph: { x: glyphX, y: options.cy },
    label: { ...label, top: baseline(row.label) - capOf(row.label) },
    count: { ...count, top: baseline(row.count) - capOf(row.count) },
  };
}

// ——— Shared parts ———

const COMP: RowSpec & { readonly height: number; readonly padX: number; readonly gapX: number } = {
  glyph: 30, gap: 12, countGap: 10, height: 66, padX: 24, gapX: 14,
  label: { font: graphicFace("Inter"), size: 25, min: 18 },
  count: { font: graphicFace("Inter Tight", "bold"), size: 25, min: 18 },
};

const compSpec = (ctx: Ctx): RowSpec => ({ ...COMP, label: { ...COMP.label, font: ctx.body }, count: { ...COMP.count, font: ctx.title } });

/** Companion actions as small pills in one centred row, at most `maxWidth` wide in all. */
function companionRow(ctx: Ctx, companions: readonly SocialAction[], maxWidth: number) {
  const { u } = ctx;
  const spec = compSpec(ctx);
  const n = companions.length;
  const each = n === 0 ? 0 : (maxWidth - (n - 1) * COMP.gapX * u) / n - 2 * COMP.padX * u;
  const rows = companions.map((action) => rowLayout(ctx, action, spec, each));
  const widths = rows.map((row) => row.width + 2 * COMP.padX * u);
  const total = widths.reduce((sum, w) => sum + w, 0) + Math.max(0, n - 1) * COMP.gapX * u;
  return { spec, rows, widths, total, height: n === 0 ? 0 : COMP.height * u };
}

/** The companion pills' pieces and runs, the row's top at `top`. Plates fade over `fadeIn`, glyphs pop over `pop`. */
function companionPieces(ctx: Ctx, layout: ReturnType<typeof companionRow>, top: number, timing: { fadeIn: Beat; pop: Beat; fill?: string }, pieces: Piece[], runs: Run[]) {
  const { u } = ctx;
  const order = ctx.rtl ? [...layout.rows.keys()].reverse() : [...layout.rows.keys()];
  let x = ctx.centre.x - layout.total / 2;
  const cy = top + layout.height / 2;
  for (const k of order) {
    const row = layout.rows[k]!;
    const w = layout.widths[k]!;
    const centre = { x: x + w / 2, y: cy };
    const id = `comp${row.action.slot}`;
    pieces.push(platePiece(ctx, { id, z: 1, path: pill(w, layout.height), centre, fill: timing.fill ?? ctx.panel, fadeIn: timing.fadeIn, fadeOut: out(ctx, 0.55, 1) }));
    const placed = placeRow(ctx, row, layout.spec, { x1: x + COMP.padX * u, x2: x + w - COMP.padX * u, cy });
    pieces.push(glyphPiece(ctx, { id: `${id}:glyph`, z: 2, path: glyphPath(row.action.glyph, row.glyphSize), centre: placed.glyph, fill: ctx.ink, pop: timing.pop, exit: out(ctx, 0.3, 0.55) }));
    runs.push({ id: `${id}:label`, block: row.label, ...placed.label, align: "start", fill: ctx.ink, z: 2, still: true });
    runs.push({ id: `${id}:count`, block: row.count, ...placed.count, align: "start", fill: ctx.muted, z: 2, still: true });
    x += w + COMP.gapX * u;
  }
}

const CHIP = { height: 50, padX: 24, size: 25, min: 18, maxWidth: 560 } as const;

/** The handle on a small pill (0 high when there is no handle). */
function handleChip(ctx: Ctx, maxWidth: number = CHIP.maxWidth * ctx.u) {
  const { u } = ctx;
  const text = block(ctx, ctx.handle, ctx.body, CHIP.size, CHIP.min, maxWidth - 2 * CHIP.padX * u);
  const has = text.lines.length > 0;
  return { text, width: has ? text.width + 2 * CHIP.padX * u : 0, height: has ? CHIP.height * u : 0 };
}

function handleChipPieces(ctx: Ctx, chip: ReturnType<typeof handleChip>, centre: Pt, fadeIn: Beat, pieces: Piece[], runs: Run[], fill = ctx.panel, ink = ctx.ink) {
  if (chip.height === 0) return;
  pieces.push(platePiece(ctx, { id: "handle:chip", z: 1, path: pill(chip.width, chip.height), centre, fill, fadeIn, fadeOut: out(ctx, 0.55, 1), riseU: 12 }));
  const half = chip.width / 2;
  runs.push({ id: "handle", block: chip.text, x1: centre.x - half, x2: centre.x + half, top: centre.y - capOf(chip.text) / 2, align: "center", fill: ink, z: 2, still: true });
}

/** Text in (intro) and out (outro) windows of the shared sequence. */
const textWindows = (ctx: Ctx, a: number, b: number): [Beat, Beat] => [span(ctx, a, b), out(ctx, 0, 0.4)];

// ——— Vertical action rail ———

const RAIL = { minW: 176, maxW: 290, padX: 20, padY: 24, glyph: 44, glyphGap: 10, count: 30, countMin: 21, label: 21, labelMin: 15, labelGap: 5, itemGap: 18, radius: 46, footGap: 12, feature: 1.32 } as const;

function verticalActionRail(ctx: Ctx): GraphicBuildResult {
  const { u, centre } = ctx;
  const { featured, companions } = featuredOf(ctx, 1);
  const items = [...companions, featured];
  const widest = Math.max(...items.flatMap((a) => [natural(ctx, a.count, ctx.title, RAIL.count), natural(ctx, a.label, ctx.body, RAIL.label)]));
  const width = Math.min(RAIL.maxW * u, Math.max(RAIL.minW * u, widest + 2 * RAIL.padX * u));
  const inner = width - 2 * RAIL.padX * u;
  const laid = items.map((action) => {
    const count = block(ctx, action.count, ctx.title, RAIL.count, RAIL.countMin, inner);
    const label = block(ctx, action.label, ctx.body, RAIL.label, RAIL.labelMin, inner);
    const height = RAIL.glyph * u + (count.lines.length ? RAIL.glyphGap * u + count.height : 0) + (label.lines.length ? (count.lines.length ? RAIL.labelGap : RAIL.glyphGap) * u + label.height : 0);
    return { action, count, label, height };
  });
  const railH = 2 * RAIL.padY * u + laid.reduce((sum, item) => sum + item.height, 0) + (laid.length - 1) * RAIL.itemGap * u;
  const chip = handleChip(ctx, 460 * u);
  const total = railH + (chip.height ? RAIL.footGap * u + chip.height : 0);
  const top = centre.y - total / 2;
  const railCentre = { x: centre.x, y: top + railH / 2 };
  const pieces: Piece[] = [];
  const runs: Run[] = [];
  const slideOut = out(ctx, 0.5, 1);
  pieces.push({
    id: "rail",
    kind: "shape",
    z: 0,
    fromMs: ctx.input.fromMs,
    toMs: ctx.input.toMs,
    track: { ...moveTrack(railCentre, { move: rise(36 * u), beat: span(ctx, 0, 0.4) }, { move: { pose: { dx: 40 * u }, ease: "in", fadeShare: 1 }, beat: slideOut }), o: fadeFrames(span(ctx, 0, 0.22), slideOut) },
    path: pill(width, railH, Math.min(RAIL.radius * u, width / 2)),
    fill: { colour: ctx.panel },
  });
  let y = top + RAIL.padY * u;
  laid.forEach((item, k) => {
    const isFeatured = item.action === featured;
    const glyphCentre = { x: centre.x, y: y + (RAIL.glyph / 2) * u };
    const pop = span(ctx, 0.24 + 0.1 * k, 0.46 + 0.1 * k);
    pieces.push(glyphPiece(ctx, {
      id: `glyph${item.action.slot}`,
      z: 2,
      path: glyphPath(item.action.glyph, RAIL.glyph * u),
      centre: glyphCentre,
      fill: ctx.ink,
      pop,
      exit: out(ctx, 0.3, 0.55),
      ...(isFeatured ? {
        scale: [[at(ctx, 0.74), 1], [at(ctx, 0.84), RAIL.feature, "out"], [at(ctx, 0.97), 1, "outBack"]] as F,
        colour: [[at(ctx, 0.74), ctx.ink], [at(ctx, 0.84), ctx.accent, "out"]] as ColourFrames,
      } : {}),
    }));
    y += RAIL.glyph * u;
    if (item.count.lines.length) {
      y += RAIL.glyphGap * u;
      runs.push({ id: `count${item.action.slot}`, block: item.count, x1: centre.x - inner / 2, x2: centre.x + inner / 2, top: y, align: "center", fill: ctx.ink, z: 2 });
      y += item.count.height;
    }
    if (item.label.lines.length) {
      y += (item.count.lines.length ? RAIL.labelGap : RAIL.glyphGap) * u;
      runs.push({ id: `label${item.action.slot}`, block: item.label, x1: centre.x - inner / 2, x2: centre.x + inner / 2, top: y, align: "center", fill: ctx.muted, z: 2 });
      y += item.label.height;
    }
    y += RAIL.itemGap * u;
  });
  handleChipPieces(ctx, chip, { x: centre.x, y: top + railH + RAIL.footGap * u + chip.height / 2 }, span(ctx, 0.14, 0.36), pieces, runs);
  return finish(ctx, pieces, runs, ...textWindows(ctx, 0.38, 0.96));
}

// ——— Three tile actions ———

const TILES = { w: 200, wMiddle: 256, gap: 22, padX: 18, padY: 26, glyph: 50, glyphGap: 16, label: 30, labelMin: 18, countGap: 8, count: 24, countMin: 16, radius: 30, chipGap: 18, tilt: [-14, 10, -8] } as const;

function threeTileActions(ctx: Ctx): GraphicBuildResult {
  const { u, centre } = ctx;
  const n = ctx.actions.length;
  const widths = ctx.actions.map((_, k) => (n === 3 && k === 1 ? TILES.wMiddle : TILES.w) * u);
  const tiles = ctx.actions.map((action, k) => {
    const inner = widths[k]! - 2 * TILES.padX * u;
    return { action, label: block(ctx, action.label, ctx.title, TILES.label, TILES.labelMin, inner), count: block(ctx, action.count, ctx.body, TILES.count, TILES.countMin, inner) };
  });
  const labelH = Math.max(0, ...tiles.map((tile) => tile.label.height));
  const countH = Math.max(0, ...tiles.map((tile) => tile.count.height));
  const tileH = 2 * TILES.padY * u + TILES.glyph * u + (labelH ? TILES.glyphGap * u + labelH : 0) + (countH ? TILES.countGap * u + countH : 0);
  const rowW = widths.reduce((sum, w) => sum + w, 0) + (n - 1) * TILES.gap * u;
  const chip = handleChip(ctx);
  const total = tileH + (chip.height ? TILES.chipGap * u + chip.height : 0);
  const top = centre.y - total / 2;
  const cy = top + tileH / 2;
  const pieces: Piece[] = [];
  const runs: Run[] = [];
  const stops: { at: Pt; tap: number }[] = [];
  const order = ctx.rtl ? [...tiles.keys()].reverse() : [...tiles.keys()];
  let x = centre.x - rowW / 2;
  const tapOf = (k: number) => 0.54 + 0.13 * k;
  order.forEach((k, position) => {
    const tile = tiles[k]!;
    const w = widths[k]!;
    const c = { x: x + w / 2, y: cy };
    const tap = tapOf(position);
    const press = pressAt(ctx, c, tap, 0.9);
    const swap: [number, number] = [at(ctx, tap + 0.02), at(ctx, tap + 0.08)];
    const tilt = TILES.tilt[k % 3]!;
    const settle = span(ctx, 0.02 + 0.06 * k, 0.26 + 0.06 * k);
    const fade = span(ctx, 0.02 + 0.06 * k, 0.09 + 0.06 * k);
    const exit = out(ctx, 0.5 + 0.08 * (n - 1 - k), 0.82 + 0.06 * (n - 1 - k));
    const s = sorted([[settle.startMs, 0.82], [endOf(settle), 1, "outBack"], ...press.frames, [exit.startMs, 1], [endOf(exit), 0.9, "in"]]);
    pieces.push({
      id: `tile${tile.action.slot}`,
      kind: "shape",
      z: 0,
      fromMs: ctx.input.fromMs,
      toMs: ctx.input.toMs,
      track: {
        x: [[settle.startMs, c.x]],
        y: [[settle.startMs, c.y + 90 * u], [endOf(settle), c.y, "outQuint"], [exit.startMs, c.y], [endOf(exit), c.y + 30 * u, "in"]],
        rz: [[settle.startMs, tilt], [endOf(settle), 0, "outBack"]],
        sx: s,
        sy: s,
        o: fadeFrames(fade, { startMs: endOf(exit) - (exit.durMs * 0.6), durMs: exit.durMs * 0.6 }),
        colour: [[swap[0], ctx.panel], [swap[1], ctx.accent, "inOut"]],
      },
      path: pill(w, tileH, TILES.radius * u),
      fill: { colour: ctx.panel },
    });
    let y = top + TILES.padY * u;
    const glyphCentre = { x: c.x, y: y + (TILES.glyph / 2) * u };
    pieces.push(glyphPiece(ctx, { id: `tile${tile.action.slot}:glyph`, z: 2, path: glyphPath(tile.action.glyph, TILES.glyph * u), centre: glyphCentre, fill: ctx.ink, pop: span(ctx, 0.26 + 0.06 * k, 0.44 + 0.06 * k), exit: out(ctx, 0.25, 0.5), press, colour: [[swap[0], ctx.ink], [swap[1], ctx.onAccent, "inOut"]] }));
    y += TILES.glyph * u;
    const inner = { x1: c.x - w / 2 + TILES.padX * u, x2: c.x + w / 2 - TILES.padX * u };
    if (labelH) {
      y += TILES.glyphGap * u;
      runs.push({ id: `tile${tile.action.slot}:label`, block: tile.label, ...inner, top: y, align: "center", fill: ctx.ink, z: 2, press, colour: [[swap[0], ctx.ink], [swap[1], ctx.onAccent, "inOut"]] });
      y += labelH;
    }
    if (countH) {
      y += TILES.countGap * u;
      const soft = mixColour(ctx.onAccent, ctx.accent, 0.25);
      runs.push({ id: `tile${tile.action.slot}:count`, block: tile.count, ...inner, top: y, align: "center", fill: ctx.muted, z: 2, press, colour: [[swap[0], ctx.muted], [swap[1], soft, "inOut"]] });
    }
    stops.push({ at: { x: c.x + w * 0.22, y: glyphCentre.y + TILES.glyph * 0.42 * u }, tap });
    x += w + TILES.gap * u;
  });
  handleChipPieces(ctx, chip, { x: centre.x, y: top + tileH + TILES.chipGap * u + chip.height / 2 }, span(ctx, 0.22, 0.42), pieces, runs);
  const first = stops[0]!.at;
  pieces.push(pointer(ctx, { id: "cursor", z: 6, kind: "arrow", size: 46, from: { x: first.x + 70 * u, y: first.y + 60 * u }, stops, enter: 0.38, leave: Math.min(0.92, tapOf(stops.length - 1) + 0.1) }));
  return finish(ctx, pieces, runs, ...textWindows(ctx, 0.38, 0.84));
}

// ——— Share route ———

const SHARE = { pill: 112, disc: 84, glyph: 44, padStart: 14, padEnd: 40, gap: 22, label: 42, labelMin: 26, count: 27, countMin: 18, lineGap: 10, minW: 420, maxW: 760, chipGap: 18, compGap: 18 } as const;

function shareRoute(ctx: Ctx): GraphicBuildResult {
  const { u, centre } = ctx;
  const { featured, companions } = featuredOf(ctx, 2);
  const textRoom = SHARE.maxW * u - SHARE.padStart * u - SHARE.disc * u - SHARE.gap * u - SHARE.padEnd * u;
  const label = block(ctx, featured.label, ctx.title, SHARE.label, SHARE.labelMin, textRoom);
  const count = block(ctx, featured.count, ctx.body, SHARE.count, SHARE.countMin, textRoom);
  const textW = Math.max(label.width, count.width);
  const pillW = textW === 0 ? (2 * SHARE.padStart + SHARE.disc) * u : Math.min(SHARE.maxW * u, Math.max(SHARE.minW * u, (SHARE.padStart + SHARE.disc + SHARE.gap + SHARE.padEnd) * u + textW));
  const pillH = SHARE.pill * u;
  const chip = handleChip(ctx);
  const comps = companionRow(ctx, companions, 820 * u);
  const total = (chip.height ? chip.height + SHARE.chipGap * u : 0) + pillH + (comps.height ? SHARE.compGap * u + comps.height : 0);
  const top = centre.y - total / 2;
  const pillTop = top + (chip.height ? chip.height + SHARE.chipGap * u : 0);
  const pillC = { x: centre.x, y: pillTop + pillH / 2 };
  const pillX1 = centre.x - pillW / 2;
  const pillX2 = centre.x + pillW / 2;
  const discC = { x: ctx.rtl ? pillX2 - (SHARE.padStart + SHARE.disc / 2) * u : pillX1 + (SHARE.padStart + SHARE.disc / 2) * u, y: pillC.y };
  const pieces: Piece[] = [];
  const runs: Run[] = [];

  // The pill wipes out of the disc's side and retracts into it.
  const open = span(ctx, 0.12, 0.42);
  const close = out(ctx, 0.3, 0.72);
  const from = ctx.rtl ? pillX2 : pillX1;
  const to = ctx.rtl ? pillX1 : pillX2;
  const edge: Frames = [[open.startMs, from], [endOf(open), to, "inOut"], [close.startMs, to], [endOf(close), from, "in"]];
  const still = (value: number): Frames => [[open.startMs, value]];
  pieces.push({
    id: "pill",
    kind: "shape",
    z: 0,
    fromMs: ctx.input.fromMs,
    toMs: ctx.input.toMs,
    track: { x: [[open.startMs, pillC.x]], y: [[open.startMs, pillC.y]] },
    path: pill(pillW, pillH),
    fill: { colour: ctx.panel },
    clip: ctx.rtl
      ? { x1: edge, y1: still(pillTop - 2), x2: still(pillX2 + 2), y2: still(pillTop + pillH + 2) }
      : { x1: still(pillX1 - 2), y1: still(pillTop - 2), x2: edge, y2: still(pillTop + pillH + 2) },
  });
  const discExit = out(ctx, 0.6, 0.94);
  pieces.push(glyphPiece(ctx, { id: "disc", z: 2, path: disc((SHARE.disc / 2) * u), centre: discC, fill: ctx.accent, pop: span(ctx, 0, 0.28), exit: discExit }));
  pieces.push(glyphPiece(ctx, { id: "disc:glyph", z: 3, path: glyphPath(featured.glyph, SHARE.glyph * u), centre: discC, fill: ctx.onAccent, pop: span(ctx, 0.06, 0.32), exit: out(ctx, 0.5, 0.85) }));

  const textX1 = ctx.rtl ? pillX1 + SHARE.padEnd * u : discC.x + (SHARE.disc / 2 + SHARE.gap) * u;
  const textX2 = ctx.rtl ? discC.x - (SHARE.disc / 2 + SHARE.gap) * u : pillX2 - SHARE.padEnd * u;
  const textH = (label.lines.length ? capOf(label) : 0) + (label.lines.length && count.lines.length ? SHARE.lineGap * u + capOf(count) : count.lines.length ? capOf(count) : 0);
  let ty = pillC.y - textH / 2;
  if (label.lines.length) {
    runs.push({ id: "label", block: label, x1: textX1, x2: textX2, top: ty, align: "start", fill: ctx.ink, z: 1 });
    ty += capOf(label) + SHARE.lineGap * u;
  }
  if (count.lines.length) runs.push({ id: "count", block: count, x1: textX1, x2: textX2, top: ty, align: "start", fill: ctx.muted, z: 1 });

  if (comps.height) companionPieces(ctx, comps, pillTop + pillH + SHARE.compGap * u, { fadeIn: span(ctx, 0.26, 0.42), pop: span(ctx, 0.36, 0.56) }, pieces, runs);

  // The destination chip travels up out of the disc and settles above the pill, opaque throughout.
  if (chip.height) {
    const chipC = { x: Math.min(pillX2 - chip.width / 2, Math.max(pillX1 + chip.width / 2, discC.x + (ctx.rtl ? -1 : 1) * (chip.width / 2 - (SHARE.disc / 2) * u))), y: top + chip.height / 2 };
    const travel = span(ctx, 0.46, 0.76);
    const leave = out(ctx, 0.3, 0.6);
    const s: F = [[travel.startMs, 0], [endOf(travel), 1, "outBack"], [leave.startMs, 1], [endOf(leave), 0, "in"]];
    const track: Track = {
      x: [[travel.startMs, discC.x], [endOf(travel), chipC.x, "outQuint"]],
      y: [[travel.startMs, discC.y], [endOf(travel), chipC.y, "outQuint"]],
      sx: s,
      sy: s,
    };
    pieces.push({ id: "chip", kind: "shape", z: 4, fromMs: ctx.input.fromMs, toMs: ctx.input.toMs, track, path: pill(chip.width, chip.height), fill: { colour: ctx.accent } });
    runs.push({ id: "handle", block: chip.text, x1: chipC.x - chip.width / 2, x2: chipC.x + chip.width / 2, top: chipC.y - capOf(chip.text) / 2, align: "center", fill: ctx.onAccent, z: 5, ride: { pivot: chipC, track } });
  }
  return finish(ctx, pieces, runs, ...textWindows(ctx, 0.4, 0.96));
}

// ——— Outline like counter ———

const BALLOON = { padX: 44, padY: 34, glyph: 66, gap: 22, count: 76, countMin: 40, label: 28, labelMin: 20, labelGap: 16, minW: 340, maxW: 720, radius: 40, stroke: 6, tail: 28, compGap: 22, chipGap: 14 } as const;

function outlineLikeCounter(ctx: Ctx): GraphicBuildResult {
  const { u, centre } = ctx;
  const { featured, companions } = featuredOf(ctx, 1);
  const room = (BALLOON.maxW - 2 * BALLOON.padX - BALLOON.glyph - BALLOON.gap) * u;
  const count = block(ctx, featured.count, ctx.title, BALLOON.count, BALLOON.countMin, room);
  const label = block(ctx, featured.label, ctx.body, BALLOON.label, BALLOON.labelMin, (BALLOON.maxW - 2 * BALLOON.padX) * u);
  const rowW = BALLOON.glyph * u + (count.width ? BALLOON.gap * u + count.width : 0);
  const w = Math.min(BALLOON.maxW * u, Math.max(BALLOON.minW * u, Math.max(rowW, label.width) + 2 * BALLOON.padX * u));
  const rowH = Math.max(BALLOON.glyph * u, count.lines.length ? capOf(count) : 0);
  const h = 2 * BALLOON.padY * u + rowH + (label.lines.length ? BALLOON.labelGap * u + capOf(label) : 0);
  const comps = companionRow(ctx, companions, 820 * u);
  const chip = handleChip(ctx);
  const tailH = BALLOON.tail * u;
  const total = h + tailH + (comps.height ? BALLOON.compGap * u + comps.height : 0) + (chip.height ? (comps.height ? BALLOON.chipGap : BALLOON.compGap) * u + chip.height : 0);
  const top = centre.y - total / 2;
  const bc = { x: centre.x, y: top + h / 2 };
  const pieces: Piece[] = [];
  const runs: Run[] = [];

  // The balloon (fill and outline in one piece) opens at full opacity.
  const open = span(ctx, 0, 0.36);
  const close = out(ctx, 0.55, 0.94);
  const s: F = [[open.startMs, 0.0], [endOf(open), 1, "outBack"], [close.startMs, 1], [endOf(close), 0, "in"]];
  pieces.push({
    id: "balloon",
    kind: "shape",
    z: 0,
    fromMs: ctx.input.fromMs,
    toMs: ctx.input.toMs,
    track: { x: [[open.startMs, bc.x]], y: [[open.startMs, bc.y]], sx: s, sy: s },
    path: panelPath(w, h, BALLOON.radius * u, { side: ctx.rtl ? "bottom-right" : "bottom-left", inset: 56 * u, width: 40 * u, height: tailH }),
    fill: { colour: ctx.panel },
    stroke: { widthPx: BALLOON.stroke * u, colour: ctx.ink },
  });

  const rowStart = bc.x - rowW / 2;
  const rowCy = top + BALLOON.padY * u + rowH / 2;
  const heartX = ctx.rtl ? rowStart + rowW - (BALLOON.glyph / 2) * u : rowStart + (BALLOON.glyph / 2) * u;
  const heart = { x: heartX, y: rowCy };
  const tap = 0.62;
  const tapMs = at(ctx, tap);
  const heartPath = glyphPath(featured.glyph, BALLOON.glyph * u);
  // The outlined glyph until the tap, then the filled one bursting out of it.
  pieces.push(glyphPiece(ctx, { id: "glyph:outline", z: 2, path: heartPath, centre: heart, fill: ctx.panel, stroke: { widthPx: 4.5 * u, colour: ctx.ink }, pop: span(ctx, 0.22, 0.44), exit: out(ctx, 0.3, 0.55), toMs: tapMs }));
  pieces.push(glyphPiece(ctx, { id: "glyph", z: 2, path: heartPath, centre: heart, fill: ctx.accent, pop: { startMs: tapMs, durMs: ctx.ph.introMs * 0.2 }, popFrom: 0.7, exit: out(ctx, 0.3, 0.55), fromMs: tapMs }));
  if (count.lines.length) {
    const cx1 = ctx.rtl ? rowStart : rowStart + (BALLOON.glyph + BALLOON.gap) * u;
    runs.push({ id: "count", block: count, x1: cx1, x2: cx1 + count.width, top: rowCy - capOf(count) / 2, align: "start", fill: ctx.ink, z: 2 });
  }
  if (label.lines.length) runs.push({ id: "label", block: label, x1: bc.x - w / 2 + BALLOON.padX * u, x2: bc.x + w / 2 - BALLOON.padX * u, top: top + BALLOON.padY * u + rowH + BALLOON.labelGap * u, align: "center", fill: ctx.muted, z: 2 });

  let y = top + h + tailH;
  if (comps.height) {
    y += BALLOON.compGap * u;
    companionPieces(ctx, comps, y, { fadeIn: span(ctx, 0.24, 0.4), pop: span(ctx, 0.34, 0.54) }, pieces, runs);
    y += comps.height;
  }
  if (chip.height) {
    y += (comps.height ? BALLOON.chipGap : BALLOON.compGap) * u;
    handleChipPieces(ctx, chip, { x: centre.x, y: y + chip.height / 2 }, span(ctx, 0.28, 0.44), pieces, runs);
  }
  const tip = { x: heart.x + 6 * u, y: heart.y + 14 * u };
  pieces.push(pointer(ctx, { id: "finger", z: 6, kind: "hand", size: 120, from: { x: tip.x + 80 * u, y: tip.y + 40 * u }, stops: [{ at: tip, tap }], enter: 0.4, leave: 0.8 }));
  return finish(ctx, pieces, runs, ...textWindows(ctx, 0.36, 0.96));
}

// ——— Like confirmation pill ———

const CONFIRM = { height: 108, padX: 42, glyph: 46, gap: 16, label: 44, labelMin: 28, count: 36, countMin: 22, countGap: 16, minW: 340, maxW: 760, footGap: 20, foot: 70, footPadX: 26, footGapX: 24, divider: 2 } as const;

function likeConfirmationPill(ctx: Ctx): GraphicBuildResult {
  const { u, centre, ph } = ctx;
  const { featured, companions } = featuredOf(ctx, 1);
  const textRoom = (CONFIRM.maxW - 2 * CONFIRM.padX - CONFIRM.glyph - CONFIRM.gap) * u;
  const idleLabel = block(ctx, featured.label, ctx.title, CONFIRM.label, CONFIRM.labelMin, textRoom);
  const doneCount = block(ctx, featured.count, ctx.title, CONFIRM.count, CONFIRM.countMin, textRoom * 0.42);
  const doneLabel = block(ctx, featured.label, ctx.title, CONFIRM.label * 0.86, CONFIRM.labelMin, textRoom - doneCount.width - (doneCount.width ? CONFIRM.countGap * u : 0));
  const groupW = (labelW: number, countW: number) => CONFIRM.glyph * u + (labelW + countW > 0 ? CONFIRM.gap * u : 0) + labelW + (labelW && countW ? CONFIRM.countGap * u : 0) + countW;
  const idleW = groupW(idleLabel.width, 0);
  const doneW = groupW(doneLabel.width, doneCount.width);
  const hasText = idleLabel.width + doneCount.width > 0;
  const pillW = Math.min(CONFIRM.maxW * u, Math.max(hasText ? CONFIRM.minW * u : CONFIRM.height * 1.6 * u, Math.max(idleW, doneW) + 2 * CONFIRM.padX * u));
  const pillH = CONFIRM.height * u;

  // The compact footer: the companions and the handle, divided by thin rules.
  const spec = compSpec(ctx);
  // The parts share the footer's widest size in proportion to their natural widths.
  const naturals = [...companions.map((action) => rowLayout(ctx, action, spec, 1e6).width), Math.min(320 * u, natural(ctx, ctx.handle, ctx.body, 24))];
  const parts = companions.length + (ctx.handle ? 1 : 0);
  const footMax = 840 * u;
  const avail = footMax - 2 * CONFIRM.footPadX * u - Math.max(0, parts - 1) * CONFIRM.footGapX * u;
  const fit = Math.min(1, avail / Math.max(1e-6, naturals.reduce((sum, w) => sum + w, 0)));
  const rows = companions.map((action, k) => rowLayout(ctx, action, spec, naturals[k]! * fit));
  const handleText = block(ctx, ctx.handle, ctx.body, 24, 17, Math.max(1, naturals[naturals.length - 1]! * fit));
  const widths = [...rows.map((row) => row.width), ...(handleText.lines.length ? [handleText.width] : [])];
  const footW = parts === 0 ? 0 : widths.reduce((sum, w) => sum + w, 0) + (parts - 1) * CONFIRM.footGapX * u + 2 * CONFIRM.footPadX * u;
  const footH = parts === 0 ? 0 : CONFIRM.foot * u;
  const total = pillH + (footH ? CONFIRM.footGap * u + footH : 0);
  const top = centre.y - total / 2;
  const pc = { x: centre.x, y: top + pillH / 2 };
  const pieces: Piece[] = [];
  const runs: Run[] = [];

  const press = { pressMs: at(ctx, 0.5), swapMs: at(ctx, 0.56), settleMs: at(ctx, 0.74) };
  const grow = span(ctx, 0, 0.3);
  const close = out(ctx, 0.5, 1);
  const sx: F = [[grow.startMs, 0], [endOf(grow), 1, "outBack"], [press.pressMs, 1], [press.swapMs, 0.9, "out"], [press.settleMs, 1, "outBack"], [close.startMs, 1], [endOf(close), 0.6, "in"]];
  const sy: F = [[grow.startMs, 0], [endOf(grow), 1, "outBack"], [press.pressMs, 1], [press.swapMs, 0.96, "out"], [press.settleMs, 1, "outBack"], [close.startMs, 1], [endOf(close), 0.6, "in"]];
  const done = mixColour(ctx.panel, ctx.ink, 0.04);
  pieces.push({
    id: "pill",
    kind: "shape",
    z: 0,
    fromMs: ctx.input.fromMs,
    toMs: ctx.input.toMs,
    track: { x: [[grow.startMs, pc.x]], y: [[grow.startMs, pc.y]], sx, sy, o: [[close.startMs + close.durMs * 0.3, 1], [endOf(close), 0]], colour: [[press.pressMs, ctx.accent], [press.swapMs, done, "out"]] },
    path: pill(pillW, pillH),
    fill: { colour: ctx.accent },
  });

  // Idle: glyph and label on the accent, cut at the bottom of the dip.
  const idleStart = pc.x - idleW / 2;
  const idleGlyph = { x: ctx.rtl ? idleStart + idleW - (CONFIRM.glyph / 2) * u : idleStart + (CONFIRM.glyph / 2) * u, y: pc.y };
  const pressFrames: F = [[press.pressMs, 1], [press.swapMs, 0.9, "out"]];
  pieces.push(glyphPiece(ctx, { id: "idle:glyph", z: 2, path: glyphPath(featured.glyph, CONFIRM.glyph * u), centre: idleGlyph, fill: ctx.onAccent, pop: span(ctx, 0.14, 0.34), exit: { startMs: ph.toMs - 2, durMs: 1 }, toMs: press.swapMs, press: { centre: pc, frames: pressFrames } }));
  if (idleLabel.lines.length) {
    const x1 = ctx.rtl ? idleStart : idleStart + (CONFIRM.glyph + CONFIRM.gap) * u;
    const fade = span(ctx, 0.22, 0.36);
    runs.push({ id: "idle:label", block: idleLabel, x1, x2: x1 + idleLabel.width, top: pc.y - capOf(idleLabel) / 2, align: "start", fill: ctx.onAccent, z: 2, own: { o: [[fade.startMs, 0], [endOf(fade), 1]], fromMs: ctx.input.fromMs, toMs: press.swapMs } });
  }

  // Done: the glyph in the accent, the label and the count spring in at full opacity.
  const doneStart = pc.x - doneW / 2;
  const doneGlyph = { x: ctx.rtl ? doneStart + doneW - (CONFIRM.glyph / 2) * u : doneStart + (CONFIRM.glyph / 2) * u, y: pc.y };
  const springMs = press.settleMs - press.swapMs;
  pieces.push(glyphPiece(ctx, { id: "done:glyph", z: 2, path: glyphPath(featured.glyph, CONFIRM.glyph * u), centre: doneGlyph, fill: ctx.accent, pop: { startMs: press.swapMs, durMs: springMs }, popFrom: 0.5, exit: out(ctx, 0.3, 0.5), fromMs: press.swapMs }));
  const doneOut = sequentialFades(span(ctx, 0, 0), out(ctx, 0, 0.36), 2);
  const textStart = ctx.rtl ? doneStart : doneStart + (CONFIRM.glyph + CONFIRM.gap) * u;
  const labelX1 = ctx.rtl ? textStart + doneCount.width + (doneCount.width && doneLabel.width ? CONFIRM.countGap * u : 0) : textStart;
  const countX1 = ctx.rtl ? textStart : textStart + doneLabel.width + (doneLabel.width && doneCount.width ? CONFIRM.countGap * u : 0);
  const fadeOutOf = (turn: { fadeOut: Beat }): Frames => [[turn.fadeOut.startMs, 1], [endOf(turn.fadeOut), 0]];
  if (doneLabel.lines.length) runs.push({ id: "done:label", block: doneLabel, x1: labelX1, x2: labelX1 + doneLabel.width, top: pc.y - capOf(doneLabel) / 2, align: "start", fill: ctx.ink, z: 2, own: { o: fadeOutOf(doneOut[0]!), fromMs: press.swapMs, toMs: ctx.input.toMs, spring: { startMs: press.swapMs, durMs: springMs, centre: pc } } });
  if (doneCount.lines.length) runs.push({ id: "done:count", block: doneCount, x1: countX1, x2: countX1 + doneCount.width, top: pc.y - capOf(doneCount) / 2, align: "start", fill: ctx.accent, z: 2, own: { o: fadeOutOf(doneOut[1]!), fromMs: press.swapMs, toMs: ctx.input.toMs, spring: { startMs: press.swapMs, durMs: springMs, centre: pc } } });

  if (footH) {
    const fy = top + pillH + CONFIRM.footGap * u;
    const fc = { x: centre.x, y: fy + footH / 2 };
    pieces.push(platePiece(ctx, { id: "footer", z: 0, path: pill(footW, footH), centre: fc, fill: ctx.panel, fadeIn: span(ctx, 0.16, 0.34), fadeOut: out(ctx, 0.55, 1), riseU: 14 }));
    const ordered = ctx.rtl ? [...widths.keys()].reverse() : [...widths.keys()];
    let x = fc.x - footW / 2 + CONFIRM.footPadX * u;
    ordered.forEach((k, position) => {
      const w = widths[k]!;
      if (position > 0) {
        pieces.push(platePiece(ctx, { id: `footer:rule${position}`, z: 1, path: pill(CONFIRM.divider * u, footH * 0.42, 0), centre: { x: x - (CONFIRM.footGapX / 2) * u, y: fc.y }, fill: ctx.quiet, fadeIn: span(ctx, 0.36, 0.44), fadeOut: out(ctx, 0.4, 0.52) }));
      }
      if (k < rows.length) {
        const row = rows[k]!;
        const placed = placeRow(ctx, row, spec, { x1: x, x2: x + w, cy: fc.y });
        pieces.push(glyphPiece(ctx, { id: `comp${row.action.slot}:glyph`, z: 2, path: glyphPath(row.action.glyph, row.glyphSize), centre: placed.glyph, fill: ctx.ink, pop: span(ctx, 0.34 + 0.06 * position, 0.54 + 0.06 * position), exit: out(ctx, 0.3, 0.55) }));
        runs.push({ id: `comp${row.action.slot}:label`, block: row.label, ...placed.label, align: "start", fill: ctx.ink, z: 2, still: true });
        runs.push({ id: `comp${row.action.slot}:count`, block: row.count, ...placed.count, align: "start", fill: ctx.muted, z: 2, still: true });
      } else {
        runs.push({ id: "handle", block: handleText, x1: x, x2: x + w, top: fc.y - capOf(handleText) / 2, align: "center", fill: ctx.muted, z: 2, still: true });
      }
      x += w + CONFIRM.footGapX * u;
    });
  }
  const target = { x: pc.x + pillW * 0.3, y: pc.y + pillH * 0.12 };
  pieces.push(pointer(ctx, { id: "cursor", z: 6, kind: "arrow", size: 44, from: { x: target.x + 70 * u, y: target.y + 30 * u }, stops: [{ at: target, tap: 0.5 }], enter: 0.32, leave: 0.8 }));
  return finish(ctx, pieces, runs, ...textWindows(ctx, 0.4, 0.96));
}

// ——— One slot CTA cycle ———

const CYCLE = { height: 100, padX: 48, label: 50, labelMin: 28, minW: 340, maxW: 760, radius: 16, block: 0.12, footGap: 14, foot: 66, footPadX: 26, itemGap: 26, glyph: 30, glyphGap: 10, count: 26, countMin: 18, handle: 24, handleMin: 17, footMax: 840 } as const;

function oneSlotCtaCycle(ctx: Ctx): GraphicBuildResult {
  const { u, centre } = ctx;
  const labelled = ctx.actions.filter((action) => action.label !== "");
  const labels = labelled.map((action) => ({ action, text: block(ctx, action.label, ctx.title, CYCLE.label, CYCLE.labelMin, (CYCLE.maxW - 2 * CYCLE.padX) * u) }));
  const stripW = labels.length === 0 ? CYCLE.height * 1.6 * u : Math.min(CYCLE.maxW * u, Math.max(CYCLE.minW * u, Math.max(0, ...labels.map((l) => l.text.width)) + 2 * CYCLE.padX * u));
  const stripH = CYCLE.height * u;

  // Footer: each action's glyph and count, then the handle.
  // Counts and the handle share what the glyphs, gaps and padding leave of the footer's widest size.
  const naturals = [...ctx.actions.map((action) => Math.min(200 * u, natural(ctx, action.count, ctx.title, CYCLE.count))), Math.min(320 * u, natural(ctx, ctx.handle, ctx.body, CYCLE.handle))];
  const slots = ctx.actions.length + (ctx.handle ? 1 : 0);
  const fixedW = ctx.actions.reduce((sum, action) => sum + CYCLE.glyph * u + (action.count ? CYCLE.glyphGap * u : 0), 0) + (slots - 1) * CYCLE.itemGap * u + 2 * CYCLE.footPadX * u;
  const fit = Math.min(1, Math.max(0, CYCLE.footMax * u - fixedW) / Math.max(1e-6, naturals.reduce((sum, w) => sum + w, 0)));
  const items = ctx.actions.map((action, k) => ({ action, count: block(ctx, action.count, ctx.title, CYCLE.count, CYCLE.countMin, naturals[k]! * fit) }));
  const handle = block(ctx, ctx.handle, ctx.body, CYCLE.handle, CYCLE.handleMin, naturals[naturals.length - 1]! * fit);
  const itemW = items.map((item) => CYCLE.glyph * u + (item.count.width ? CYCLE.glyphGap * u + item.count.width : 0));
  const parts = [...itemW, ...(handle.lines.length ? [handle.width] : [])];
  const footW = parts.reduce((sum, w) => sum + w, 0) + (parts.length - 1) * CYCLE.itemGap * u + 2 * CYCLE.footPadX * u;
  const footH = CYCLE.foot * u;
  const total = stripH + CYCLE.footGap * u + footH;
  const top = centre.y - total / 2;
  const sc = { x: centre.x, y: top + stripH / 2 };
  const pieces: Piece[] = [];
  const runs: Run[] = [];

  // The strip pops as a narrow block, grows sideways, and contracts back into the block on exit (all opaque).
  const popEnd = at(ctx, 0.14);
  const growEnd = at(ctx, 0.34);
  const contract = out(ctx, 0.3, 0.68);
  const vanish = out(ctx, 0.68, 0.94);
  pieces.push({
    id: "strip",
    kind: "shape",
    z: 0,
    fromMs: ctx.input.fromMs,
    toMs: ctx.input.toMs,
    track: {
      x: [[ctx.input.fromMs, sc.x]],
      y: [[ctx.input.fromMs, sc.y]],
      sx: [[ctx.input.fromMs, 0], [popEnd, CYCLE.block, "outBack"], [growEnd, 1, "outQuint"], [contract.startMs, 1], [endOf(contract), CYCLE.block, "inOut"], [vanish.startMs, CYCLE.block], [endOf(vanish), 0, "in"]],
      sy: [[ctx.input.fromMs, 0], [popEnd, 1, "outBack"], [vanish.startMs, 1], [endOf(vanish), 0, "in"]],
    },
    path: pill(stripW, stripH, CYCLE.radius * u),
    fill: { colour: ctx.accent },
  });

  // Labels roll up through the strip's mask: first, second, third, and back to the first.
  const sequence = labels.length > 1 ? [...labels, labels[0]!] : labels;
  const starts = sequence.length <= 1 ? [0.36] : sequence.map((_, k) => 0.36 + (k * 0.46) / (sequence.length - 1));
  const roll = 0.1;
  const clipBox = { x1: sc.x - stripW / 2 + 6 * u, y1: top, x2: sc.x + stripW / 2 - 6 * u, y2: top + stripH };
  const still = (value: number): Frames => [[ctx.input.fromMs, value]];
  const clip = { x1: still(clipBox.x1), y1: still(clipBox.y1), x2: still(clipBox.x2), y2: still(clipBox.y2) };
  const shiftUp = stripH * 0.9;
  sequence.forEach((entry, k) => {
    const line = entry.text.lines[0]!;
    const anchorAt = lineAnchor(line, "center", clipBox.x1, clipBox.x2);
    const baseline = sc.y + capOf(entry.text) / 2;
    const inMs = at(ctx, starts[k]!);
    const inEnd = at(ctx, starts[k]! + roll);
    const last = k === sequence.length - 1;
    const y: F = [[inMs, baseline + shiftUp], [inEnd, baseline, "outQuint"]];
    let toMs = ctx.input.toMs;
    if (!last) {
      const outMs = at(ctx, starts[k + 1]!);
      y.push([outMs, baseline], [at(ctx, starts[k + 1]! + roll), baseline - shiftUp, "outQuint"]);
      toMs = at(ctx, starts[k + 1]! + roll);
    } else {
      const leave = out(ctx, 0, 0.3);
      y.push([leave.startMs, baseline], [endOf(leave), baseline - shiftUp, "in"]);
    }
    pieces.push({ ...blockTextPiece(entry.text, { id: `word${k + 1}`, z: 1, fromMs: inMs, toMs, text: line.text, fill: ctx.onAccent, anchor: anchorAt.anchor, track: { x: [[inMs, anchorAt.x]], y }, language: ctx.language }), clip });
  });

  // With no label to cycle, the strip holds the first action's glyph.
  if (labels.length === 0) pieces.push(glyphPiece(ctx, { id: "strip:glyph", z: 1, path: glyphPath(ctx.actions[0]!.glyph, 48 * u), centre: sc, fill: ctx.onAccent, pop: span(ctx, 0.34, 0.52), exit: out(ctx, 0.1, 0.3) }));
  const fc = { x: centre.x, y: top + stripH + CYCLE.footGap * u + footH / 2 };
  pieces.push(platePiece(ctx, { id: "footer", z: 0, path: pill(footW, footH), centre: fc, fill: ctx.panel, fadeIn: span(ctx, 0.18, 0.36), fadeOut: out(ctx, 0.55, 1), riseU: 14 }));
  const ordered = ctx.rtl ? [...parts.keys()].reverse() : [...parts.keys()];
  let x = fc.x - footW / 2 + CYCLE.footPadX * u;
  ordered.forEach((k, position) => {
    const w = parts[k]!;
    if (k < items.length) {
      const item = items[k]!;
      const glyphX = ctx.rtl ? x + w - (CYCLE.glyph / 2) * u : x + (CYCLE.glyph / 2) * u;
      pieces.push(glyphPiece(ctx, { id: `glyph${item.action.slot}`, z: 1, path: glyphPath(item.action.glyph, CYCLE.glyph * u), centre: { x: glyphX, y: fc.y }, fill: item.action === ctx.actions[0] ? ctx.accent : ctx.ink, pop: span(ctx, 0.3 + 0.06 * position, 0.5 + 0.06 * position), exit: out(ctx, 0.3, 0.55) }));
      const cx1 = ctx.rtl ? x : x + (CYCLE.glyph + CYCLE.glyphGap) * u;
      runs.push({ id: `count${item.action.slot}`, block: item.count, x1: cx1, x2: cx1 + item.count.width, top: fc.y - capOf(item.count) / 2, align: "start", fill: ctx.ink, z: 1, still: true });
    } else {
      runs.push({ id: "handle", block: handle, x1: x, x2: x + w, top: fc.y - capOf(handle) / 2, align: "center", fill: ctx.muted, z: 1, still: true });
    }
    x += w + CYCLE.itemGap * u;
  });
  return finish(ctx, pieces, runs, ...textWindows(ctx, 0.38, 0.96));
}

// ——— Speech share sticker ———

const STICKER = { padX: 40, padTop: 36, padBottom: 34, radius: 42, tail: 32, minW: 460, maxW: 680, glyph: 54, glyphGap: 16, label: 62, labelMin: 34, count: 30, countMin: 20, countGap: 14, featureGap: 26, rowH: 50, rowGap: 6, handle: 24, handleMin: 17, handleGap: 18, tilt: -12 } as const;

function speechShareSticker(ctx: Ctx): GraphicBuildResult {
  const { u, centre } = ctx;
  const { featured, companions } = featuredOf(ctx, 2);
  const inner = (STICKER.maxW - 2 * STICKER.padX) * u;
  const spec: RowSpec = { glyph: 30, gap: 14, countGap: 12, label: { font: ctx.body, size: 28, min: 19 }, count: { font: ctx.title, size: 28, min: 19 } };
  const featuredSpec: RowSpec = { glyph: STICKER.glyph, gap: STICKER.glyphGap, countGap: STICKER.countGap, label: { font: ctx.title, size: STICKER.label, min: STICKER.labelMin }, count: { font: ctx.body, size: STICKER.count, min: STICKER.countMin } };
  const head = rowLayout(ctx, featured, featuredSpec, inner);
  const rows = companions.map((action) => rowLayout(ctx, action, spec, inner));
  const handle = block(ctx, ctx.handle, ctx.body, STICKER.handle, STICKER.handleMin, inner);
  const contentW = Math.max(head.width, ...rows.map((row) => row.width + 60 * u), handle.width);
  const w = Math.min(STICKER.maxW * u, Math.max(STICKER.minW * u, contentW + 2 * STICKER.padX * u));
  const headH = Math.max(STICKER.glyph * u, capOf(head.label));
  const rowsH = rows.length ? rows.length * STICKER.rowH * u + (rows.length - 1) * STICKER.rowGap * u : 0;
  const h = (STICKER.padTop + STICKER.padBottom) * u + headH + (rowsH ? STICKER.featureGap * u + rowsH : 0) + (handle.lines.length ? STICKER.handleGap * u + capOf(handle) : 0);
  const tailH = STICKER.tail * u;
  const top = centre.y - (h + tailH) / 2;
  const c = { x: centre.x, y: top + h / 2 };
  const x1 = c.x - w / 2 + STICKER.padX * u;
  const x2 = c.x + w / 2 - STICKER.padX * u;
  const pieces: Piece[] = [];
  const runs: Run[] = [];

  const swing = span(ctx, 0, 0.36);
  const close = out(ctx, 0.5, 1);
  const tip = { x: ctx.rtl ? c.x + w / 2 - 60 * u : c.x - w / 2 + 60 * u, y: top + h + tailH };
  const s: F = [[swing.startMs, 0.6], [endOf(swing), 1, "outBack"], [close.startMs, 1], [endOf(close), 0.5, "in"]];
  pieces.push({
    id: "sticker",
    kind: "shape",
    z: 0,
    fromMs: ctx.input.fromMs,
    toMs: ctx.input.toMs,
    // Pivoting on the tail's tip: it swings level about it, and shrinks back towards it on exit.
    track: { x: [[swing.startMs, tip.x]], y: [[swing.startMs, tip.y + 24 * u], [endOf(swing), tip.y, "outQuint"]], rz: [[swing.startMs, ctx.rtl ? -STICKER.tilt : STICKER.tilt], [endOf(swing), 0, "outBack"]], sx: s, sy: s, o: fadeFrames(span(ctx, 0, 0.16), { startMs: close.startMs + close.durMs * 0.4, durMs: close.durMs * 0.6 }) },
    origin: originFor(tip, c),
    path: panelPath(w, h, STICKER.radius * u, { side: ctx.rtl ? "bottom-right" : "bottom-left", inset: 46 * u, width: 46 * u, height: tailH }),
    fill: { colour: ctx.panel },
  });

  let y = top + STICKER.padTop * u;
  const headCy = y + headH / 2;
  const headPlaced = placeRow(ctx, head, featuredSpec, { x1, x2, cy: headCy });
  pieces.push(glyphPiece(ctx, { id: "feature:glyph", z: 2, path: glyphPath(featured.glyph, head.glyphSize), centre: headPlaced.glyph, fill: ctx.accent, pop: span(ctx, 0.34, 0.52), exit: out(ctx, 0.3, 0.5) }));
  const lift: F = [[at(ctx, 0.72), 0], [at(ctx, 0.8), -12 * u, "out"], [at(ctx, 0.94), 0, "outBack"]];
  runs.push({ id: "feature:label", block: head.label, ...headPlaced.label, align: "start", fill: ctx.accent, z: 2, lift });
  runs.push({ id: "feature:count", block: head.count, ...headPlaced.count, align: "start", fill: ctx.muted, z: 2 });
  y += headH;
  if (rows.length) {
    y += STICKER.featureGap * u;
    rows.forEach((row, k) => {
      const cy = y + (STICKER.rowH / 2) * u;
      pieces.push(platePiece(ctx, { id: `row${row.action.slot}`, z: 1, path: pill(w - 2 * (STICKER.padX - 16) * u, STICKER.rowH * u, 14 * u), centre: { x: c.x, y: cy }, fill: ctx.quiet, fadeIn: span(ctx, 0.36 + 0.03 * k, 0.43 + 0.03 * k), fadeOut: out(ctx, 0.4, 0.5) }));
      const placed = placeRow(ctx, row, spec, { x1: x1, x2: x2, cy, justify: true });
      pieces.push(glyphPiece(ctx, { id: `row${row.action.slot}:glyph`, z: 2, path: glyphPath(row.action.glyph, row.glyphSize), centre: placed.glyph, fill: ctx.ink, pop: span(ctx, 0.44 + 0.06 * k, 0.62 + 0.06 * k), exit: out(ctx, 0.25, 0.42) }));
      runs.push({ id: `row${row.action.slot}:label`, block: row.label, ...placed.label, align: "start", fill: ctx.ink, z: 2, still: true });
      runs.push({ id: `row${row.action.slot}:count`, block: row.count, ...placed.count, align: "start", fill: ctx.ink, z: 2, still: true });
      y += STICKER.rowH * u + STICKER.rowGap * u;
    });
    y -= STICKER.rowGap * u;
  }
  if (handle.lines.length) {
    y += STICKER.handleGap * u;
    runs.push({ id: "handle", block: handle, x1, x2, top: y, align: "start", fill: ctx.muted, z: 2 });
  }
  return finish(ctx, pieces, runs, ...textWindows(ctx, 0.4, 0.96));
}

// ——— Swipe up chevrons ———

const SWIPE = { chevW: 72, chevH: 28, chevT: 10, chevGap: 10, chevPill: 18, pass: 16, pill: 108, disc: 80, glyph: 40, padStart: 14, padEnd: 36, gap: 20, label: 38, labelMin: 24, handle: 24, handleMin: 17, lineGap: 10, count: 34, countMin: 20, countGap: 24, minW: 440, maxW: 780, compGap: 18 } as const;

function swipeUpChevrons(ctx: Ctx): GraphicBuildResult {
  const { u, centre } = ctx;
  const { featured, companions } = featuredOf(ctx, 1);
  const countNat = natural(ctx, featured.count, ctx.title, SWIPE.count);
  const fixed = (SWIPE.padStart + SWIPE.disc + SWIPE.gap + SWIPE.padEnd) * u;
  const count = block(ctx, featured.count, ctx.title, SWIPE.count, SWIPE.countMin, Math.min(countNat, 200 * u));
  const room = SWIPE.maxW * u - fixed - (count.width ? count.width + SWIPE.countGap * u : 0);
  const label = block(ctx, featured.label, ctx.title, SWIPE.label, SWIPE.labelMin, room);
  const handle = block(ctx, ctx.handle, ctx.body, SWIPE.handle, SWIPE.handleMin, room);
  const textW = Math.max(label.width, handle.width);
  const pillW = textW + count.width === 0 ? (2 * SWIPE.padStart + SWIPE.disc) * u : Math.min(SWIPE.maxW * u, Math.max(SWIPE.minW * u, fixed + textW + (count.width ? count.width + SWIPE.countGap * u : 0)));
  const pillH = SWIPE.pill * u;
  const chevStack = (2 * SWIPE.chevH + SWIPE.chevGap) * u;
  const comps = companionRow(ctx, companions, 820 * u);
  const total = chevStack + SWIPE.chevPill * u + pillH + (comps.height ? SWIPE.compGap * u + comps.height : 0);
  const top = centre.y - total / 2;
  const pillTop = top + chevStack + SWIPE.chevPill * u;
  const pc = { x: centre.x, y: pillTop + pillH / 2 };
  const px1 = pc.x - pillW / 2;
  const px2 = pc.x + pillW / 2;
  const pieces: Piece[] = [];
  const runs: Run[] = [];

  pieces.push(platePiece(ctx, { id: "pill", z: 0, path: pill(pillW, pillH), centre: pc, fill: ctx.panel, fadeIn: span(ctx, 0.04, 0.24), fadeOut: out(ctx, 0.55, 1), riseU: 22 }));
  const discC = { x: ctx.rtl ? px2 - (SWIPE.padStart + SWIPE.disc / 2) * u : px1 + (SWIPE.padStart + SWIPE.disc / 2) * u, y: pc.y };
  pieces.push(glyphPiece(ctx, { id: "disc", z: 1, path: disc((SWIPE.disc / 2) * u), centre: discC, fill: ctx.accent, pop: span(ctx, 0.18, 0.42), exit: out(ctx, 0.35, 0.6) }));
  pieces.push(glyphPiece(ctx, { id: "disc:glyph", z: 2, path: glyphPath(featured.glyph, SWIPE.glyph * u), centre: discC, fill: ctx.onAccent, pop: span(ctx, 0.22, 0.44), exit: out(ctx, 0.3, 0.55) }));
  const tx1 = ctx.rtl ? px1 + SWIPE.padEnd * u + (count.width ? count.width + SWIPE.countGap * u : 0) : discC.x + (SWIPE.disc / 2 + SWIPE.gap) * u;
  const tx2 = ctx.rtl ? discC.x - (SWIPE.disc / 2 + SWIPE.gap) * u : px2 - SWIPE.padEnd * u - (count.width ? count.width + SWIPE.countGap * u : 0);
  const textH = (label.lines.length ? capOf(label) : 0) + (handle.lines.length ? (label.lines.length ? SWIPE.lineGap * u : 0) + capOf(handle) : 0);
  let ty = pc.y - textH / 2;
  if (label.lines.length) {
    runs.push({ id: "label", block: label, x1: tx1, x2: tx2, top: ty, align: "start", fill: ctx.ink, z: 1 });
    ty += capOf(label) + SWIPE.lineGap * u;
  }
  if (handle.lines.length) runs.push({ id: "handle", block: handle, x1: tx1, x2: tx2, top: ty, align: "start", fill: ctx.muted, z: 1 });
  if (count.lines.length) {
    const cx1 = ctx.rtl ? px1 + SWIPE.padEnd * u : px2 - SWIPE.padEnd * u - count.width;
    runs.push({ id: "count", block: count, x1: cx1, x2: cx1 + count.width, top: pc.y - capOf(count) / 2, align: "start", fill: ctx.accent, z: 1 });
  }
  if (comps.height) companionPieces(ctx, comps, pillTop + pillH + SWIPE.compGap * u, { fadeIn: span(ctx, 0.2, 0.36), pop: span(ctx, 0.34, 0.54) }, pieces, runs);

  // Two chevrons as one piece: rise in, then two upward passes (fade out going up, back in from below).
  const cy = top + chevStack / 2;
  const half = ((SWIPE.chevH + SWIPE.chevGap) / 2) * u;
  const chevrons: PathCmd[] = [
    ...chevronUpPath(SWIPE.chevW * u, SWIPE.chevH * u, SWIPE.chevT * u).map((cmd): PathCmd => (cmd[0] === "Z" ? cmd : [cmd[0], cmd[1], cmd[2] - half] as PathCmd)),
    ...chevronUpPath(SWIPE.chevW * u, SWIPE.chevH * u, SWIPE.chevT * u).map((cmd): PathCmd => (cmd[0] === "Z" ? cmd : [cmd[0], cmd[1], cmd[2] + half] as PathCmd)),
  ];
  const d = SWIPE.pass * u;
  const y: F = [[at(ctx, 0.28), cy + d], [at(ctx, 0.44), cy, "outQuint"]];
  const o: F = [[at(ctx, 0.28), 0], [at(ctx, 0.38), 1]];
  for (const startAt of [0.48, 0.7]) {
    const upEnd = at(ctx, startAt + 0.08);
    y.push([at(ctx, startAt), cy], [upEnd, cy - d, "in"], [upEnd + 0.5, cy + d], [at(ctx, startAt + 0.2), cy, "outQuint"]);
    o.push([at(ctx, startAt), 1], [upEnd, 0], [upEnd + 0.5, 0], [at(ctx, startAt + 0.18), 1]);
  }
  const leave = out(ctx, 0, 0.5);
  y.push([leave.startMs, cy], [endOf(leave), cy - 2 * d, "in"]);
  o.push([leave.startMs, 1], [endOf(leave), 0]);
  pieces.push({ id: "chevrons", kind: "shape", z: 1, fromMs: ctx.input.fromMs, toMs: ctx.input.toMs, track: { x: [[ctx.input.fromMs, centre.x]], y, o }, path: chevrons, fill: { colour: ctx.accent } });
  return finish(ctx, pieces, runs, ...textWindows(ctx, 0.4, 0.96));
}

// ——— Action checklist ———

const LIST = { width: 660, padX: 26, padTop: 28, padBottom: 26, radius: 36, handle: 26, handleMin: 18, headGap: 18, row: 82, rowGap: 12, rowRadius: 24, rowPad: 16, disc: 54, glyph: 28, gap: 18, label: 32, labelMin: 22, count: 26, countMin: 18, countGap: 18, box: 42, boxRing: 4, check: 26 } as const;

function actionChecklist(ctx: Ctx): GraphicBuildResult {
  const { u, centre } = ctx;
  const w = LIST.width * u;
  const x1 = centre.x - w / 2 + LIST.padX * u;
  const x2 = centre.x + w / 2 - LIST.padX * u;
  const handle = block(ctx, ctx.handle, ctx.body, LIST.handle, LIST.handleMin, x2 - x1 - 8 * u);
  const spec: RowSpec = { glyph: LIST.disc, gap: LIST.gap, countGap: LIST.countGap, label: { font: ctx.title, size: LIST.label, min: LIST.labelMin }, count: { font: ctx.body, size: LIST.count, min: LIST.countMin } };
  const rowInner = x2 - x1 - 2 * LIST.rowPad * u - LIST.box * u - LIST.gap * u;
  const rows = ctx.actions.map((action) => rowLayout(ctx, action, spec, rowInner));
  const headH = handle.lines.length ? capOf(handle) + LIST.headGap * u : 0;
  const rowsH = rows.length * LIST.row * u + (rows.length - 1) * LIST.rowGap * u;
  const h = (LIST.padTop + LIST.padBottom) * u + headH + rowsH;
  const top = centre.y - h / 2;
  const pieces: Piece[] = [];
  const runs: Run[] = [];
  pieces.push(platePiece(ctx, { id: "card", z: 0, path: pill(w, h, LIST.radius * u), centre: { x: centre.x, y: top + h / 2 }, fill: ctx.panel, fadeIn: span(ctx, 0, 0.16), fadeOut: out(ctx, 0.7, 1), riseU: 26 }));
  let y = top + LIST.padTop * u;
  if (handle.lines.length) {
    runs.push({ id: "handle", block: handle, x1: x1 + 4 * u, x2: x2 - 4 * u, top: y, align: "start", fill: ctx.muted, z: 2 });
    y += headH;
  }
  const stops: { at: Pt; tap: number }[] = [];
  rows.forEach((row, k) => {
    const cy = y + (LIST.row / 2) * u;
    const slot = row.action.slot;
    pieces.push(platePiece(ctx, { id: `row${slot}`, z: 1, path: pill(x2 - x1, LIST.row * u, LIST.rowRadius * u), centre: { x: centre.x, y: cy }, fill: ctx.quiet, fadeIn: span(ctx, 0.16 + 0.06 * k, 0.28 + 0.06 * k), fadeOut: out(ctx, 0.5, 0.7) }));
    const contentX1 = ctx.rtl ? x1 + (LIST.rowPad + LIST.box + LIST.gap) * u : x1 + LIST.rowPad * u;
    const contentX2 = ctx.rtl ? x2 - LIST.rowPad * u : x2 - (LIST.rowPad + LIST.box + LIST.gap) * u;
    const placed = placeRow(ctx, row, spec, { x1: contentX1, x2: contentX2, cy, justify: true });
    const pop = span(ctx, 0.28 + 0.06 * k, 0.46 + 0.06 * k);
    pieces.push(glyphPiece(ctx, { id: `row${slot}:disc`, z: 2, path: disc((LIST.disc / 2) * u), centre: placed.glyph, fill: ctx.panel, pop, exit: out(ctx, 0.3, 0.5) }));
    pieces.push(glyphPiece(ctx, { id: `row${slot}:glyph`, z: 3, path: glyphPath(row.action.glyph, LIST.glyph * u), centre: placed.glyph, fill: ctx.ink, pop, exit: out(ctx, 0.3, 0.5) }));
    runs.push({ id: `row${slot}:label`, block: row.label, ...placed.label, align: "start", fill: ctx.ink, z: 2, still: true });
    runs.push({ id: `row${slot}:count`, block: row.count, ...placed.count, align: "start", fill: ctx.muted, z: 2, still: true });
    // The confirmation mark: an empty ring, then an accent disc pops over it as the cursor draws the check.
    const box = { x: ctx.rtl ? x1 + (LIST.rowPad + LIST.box / 2) * u : x2 - (LIST.rowPad + LIST.box / 2) * u, y: cy };
    const r = (LIST.box / 2) * u;
    const tap = 0.5 + 0.14 * k;
    pieces.push(glyphPiece(ctx, { id: `row${slot}:ring`, z: 2, path: ringPath(0, 0, r, r - LIST.boxRing * u), centre: box, fill: mixColour(ctx.quiet, ctx.ink, 0.3), pop, exit: out(ctx, 0.3, 0.5) }));
    const markMs = at(ctx, tap);
    const drawEnd = at(ctx, tap + 0.1);
    pieces.push(glyphPiece(ctx, { id: `row${slot}:done`, z: 3, path: disc(r), centre: box, fill: ctx.accent, pop: { startMs: markMs, durMs: drawEnd - markMs }, popFrom: 0.4, exit: out(ctx, 0.3, 0.5), fromMs: markMs }));
    const check = icon("check", LIST.check * u).body;
    const cx1 = box.x - (LIST.check / 2) * u;
    const cx2 = box.x + (LIST.check / 2) * u;
    const still = (value: number): Frames => [[markMs, value]];
    const wipe: Frames = ctx.rtl ? [[markMs, cx2], [drawEnd, cx1, "inOut"]] : [[markMs, cx1], [drawEnd, cx2, "inOut"]];
    const checkPiece = glyphPiece(ctx, { id: `row${slot}:check`, z: 4, path: check, centre: box, fill: ctx.onAccent, pop: { startMs: markMs, durMs: 1 }, popFrom: 1, exit: out(ctx, 0.25, 0.45), fromMs: markMs });
    pieces.push({ ...checkPiece, clip: ctx.rtl ? { x1: wipe, y1: still(box.y - r), x2: still(cx2 + 2 * u), y2: still(box.y + r) } : { x1: still(cx1 - 2 * u), y1: still(box.y - r), x2: wipe, y2: still(box.y + r) } });
    stops.push({ at: { x: box.x + 6 * u, y: box.y + 8 * u }, tap });
    y += (LIST.row + LIST.rowGap) * u;
  });
  const first = stops[0]!.at;
  pieces.push(pointer(ctx, { id: "cursor", z: 6, kind: "arrow", size: 44, from: { x: first.x + 40 * u, y: first.y - 70 * u }, stops, enter: 0.36, leave: Math.min(0.92, stops[stops.length - 1]!.tap + 0.11) }));
  return finish(ctx, pieces, runs, ...textWindows(ctx, 0.34, 0.96));
}

// ——— Program ———

const VARIANTS: Readonly<Record<string, (ctx: Ctx) => GraphicBuildResult>> = {
  "social-actions-vertical-action-rail": verticalActionRail,
  "social-actions-three-tile-actions": threeTileActions,
  "social-actions-share-route": shareRoute,
  "social-actions-outline-like-counter": outlineLikeCounter,
  "social-actions-like-confirmation-pill": likeConfirmationPill,
  "social-actions-one-slot-cta-cycle": oneSlotCtaCycle,
  "social-actions-speech-share-sticker": speechShareSticker,
  "social-actions-swipe-up-chevrons": swipeUpChevrons,
  "social-actions-action-checklist": actionChecklist,
};

export const socialActionsProgram: GraphicProgram = {
  family: "social-actions",
  build(input) {
    const variant = VARIANTS[input.variant] ?? verticalActionRail;
    return variant(context(input));
  },
};

