import { type Clip, type Ease, ellipsePath, type PathCmd, type Piece, polygonPath, roundedRectPath, type ShapePiece, type Track } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  actionGlyph,
  type Beat,
  blockTextPiece,
  combine,
  contrastText,
  fade,
  fadeFrames,
  fadeScale,
  type GraphicFace,
  graphicFace,
  introAt,
  introSpan,
  lineAnchor,
  type Move,
  mixColour,
  moveTrack,
  mutedText,
  neutralTrack,
  originFor,
  outroSpan,
  panel,
  type Phases,
  phases,
  type PressBeat,
  restBox,
  reversedPath,
  rise,
  sequentialFades,
  shrink,
  slide,
  softShadow,
  type TextAlign,
  type TextBlock,
  type TextBlockLine,
  textBlock,
  type ToggleState,
  toggleButton,
  wipeClip,
  withPress,
} from "../kit";

/**
 * action-button: one resource action with a destination, a context line and a completed state
 * (families.md §18). Every variant shows the action, opens its destination and context, and resolves
 * the action to the completed label before its intro ends (`confirmPress`), so the reading hold is still;
 * search, booking and download are vector demonstrations, never a working browser or form.
 *
 * - `reply-prompt`: a speech-bubble panel; a comment badge pops beside a large masked action label,
 *   a divider draws and the destination and context open under it; the label rolls up to the
 *   completed one while the badge's dots turn into a check.
 * - `bookmark-reminder`: a saved-resource strip with a bookmark ribbon drawing down over its top
 *   edge; the label rolls down to the completed one, the ribbon dips and gains a check.
 * - `search-the-guide`: a search pill grows out of its magnifier, the destination types into it,
 *   the magnifier settles and an action button resolves; the context hangs in a tag below.
 * - `learn-more-drawer`: a compact action tab slides a drawer with the destination and context out
 *   from behind it; the tab resolves, and the drawer retracts into it as the graphic leaves.
 * - `tap-to-join`: a round target under a short label pill; one tap ripples, turns the plus into a
 *   check and slides the destination strip out of the target.
 * - `download-dock`: a dock card; an arrow drops into the tile's tray, the destination and context
 *   reveal, a progress line fills and a check replaces the arrow.
 * - `book-a-slot-window`: a booking window wipes open its title strip, shows a calendar tile and
 *   the destination, and its footer button resolves to the completed label.
 * - `shop-tag-hook`: a shop tag unfurls from its loop and swings level, a card with the destination
 *   and context opens beneath it, and the tag flips over to the completed label.
 * - `arrow-link-pill`: a link pill expands out of an arrow disc with an offset destination pill; the
 *   arrow travels briefly towards the destination as the completed label rolls in.
 * - `press-play-lesson`: a media strip opens around a play disc that slides to its slot; context,
 *   action and destination reveal, play turns to pause and the action rolls to the completed label.
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1). Variants place at 68%
 * height, so each stays under 480 u tall and 900 u wide, and at most about 255 u tall with default
 * text: on a 1080-high frame its default placement then ends above the bottom fifth platforms cover.
 *
 * Stacking (`stacking.ts`): glyphs, tiles, ribbons and swaps move at full opacity (scale, clip and
 * translation); only plates and text fade. Text fades in reading order (`sequentialFades`) once its
 * plate is opaque and leaves before the plate fades. Plates that open through a clip cast no shadow.
 */

type Point = { readonly x: number; readonly y: number };
type F = [number, number, Ease?][];
type Turn = { readonly fadeIn: Beat; readonly fadeOut: Beat };

interface Ctx {
  readonly input: GraphicBuildInput;
  readonly u: number;
  readonly ph: Phases;
  readonly centre: Point;
  readonly panel: string;
  readonly ink: string;
  readonly accent: string;
  readonly muted: string;
  /** Ink on an accent plate. */
  readonly onAccent: string;
  /** Title face, bold: the action and completed labels. */
  readonly title: GraphicFace;
  /** Body face: destination and context. */
  readonly body: GraphicFace;
  readonly action: string;
  readonly destination: string;
  readonly detail: string;
  readonly completed: string;
  readonly language: string | null;
}

function context(input: GraphicBuildInput, timing: { introMs: number; outroMs: number }): Ctx {
  const panelColour = input.colours.panel!;
  const ink = input.colours.text!;
  const accent = input.colours.accent!;
  return {
    input,
    u: input.u,
    ph: phases(input.fromMs, input.toMs, timing),
    centre: input.centerPx,
    panel: panelColour,
    ink,
    accent,
    muted: mutedText(ink, panelColour, 0.36),
    onAccent: contrastText(accent),
    title: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    body: graphicFace(input.fonts.body ?? "Inter"),
    action: input.fields.action?.text ?? "",
    destination: input.fields.destination?.text ?? "",
    detail: input.fields.detail?.text ?? "",
    completed: input.fields.completed?.text ?? "",
    language: input.language,
  };
}

const end = (beat: Beat) => beat.startMs + beat.durMs;

const block = (ctx: Ctx, text: string, font: GraphicFace, size: number, min: number, maxWidth: number, maxLines = 1, letterSpacingEm = 0): TextBlock =>
  textBlock({ text, font, sizePx: size * ctx.u, minSizePx: min * ctx.u, maxWidth: Math.max(1, maxWidth), maxLines, lineHeight: 1.2, letterSpacingEm }, ctx.input.measure);

/** True when the label reads right to left (the layout mirrors). */
const isRtl = (...blocks: readonly TextBlock[]) => blocks.find((text) => text.lines.length > 0)?.lines[0]?.direction === "rtl";

/** A plate colour on `surface`: the surface nudged towards the text colour. */
const quiet = (ctx: Ctx, surface: string, amount = 0.14) => mixColour(surface, ctx.ink, amount);

/** Grows from `from` with one overshoot. */
const popIn = (from: number): Move => ({ pose: { scale: from }, ease: "outBack", fadeShare: 0.4 });

/** Lines of `blocks`, plus one per label pair (a roll counts once). */
const lineCount = (...blocks: readonly (TextBlock | readonly [TextBlock, TextBlock])[]) =>
  blocks.reduce((sum, item) => sum + ("lines" in item ? item.lines.length : item[0].lines.length > 0 || item[1].lines.length > 0 ? 1 : 0), 0);

/** Opacity turns handed out in reading order: neighbours never fade at the same time. */
class Turns {
  private readonly list: Turn[];
  private next = 0;
  constructor(fadeIn: Beat, fadeOut: Beat, count: number) {
    this.list = sequentialFades(fadeIn, fadeOut, Math.max(1, count));
  }
  take(count: number): Turn[] {
    const out = this.list.slice(this.next, this.next + count);
    this.next += count;
    while (out.length < count) out.push(this.list[this.list.length - 1]!);
    return out;
  }
  one(): Turn {
    return this.take(1)[0]!;
  }
}

// ——— Glyphs (24-unit grid scaled to `size`, centred on (0, 0)) ———

const scalePath = (path: readonly PathCmd[], k: number, dx = 0, dy = 0): PathCmd[] =>
  path.map((command): PathCmd => {
    switch (command[0]) {
      case "Z": return command;
      case "C": return ["C", command[1] * k + dx, command[2] * k + dy, command[3] * k + dx, command[4] * k + dy, command[5] * k + dx, command[6] * k + dy];
      default: return [command[0], command[1] * k + dx, command[2] * k + dy];
    }
  });

const rotatePath = (path: readonly PathCmd[], deg: number): PathCmd[] => {
  const c = Math.cos((deg * Math.PI) / 180);
  const s = Math.sin((deg * Math.PI) / 180);
  const r = (x: number, y: number): [number, number] => [x * c - y * s, x * s + y * c];
  return path.map((command): PathCmd => {
    switch (command[0]) {
      case "Z": return command;
      case "C": return ["C", ...r(command[1], command[2]), ...r(command[3], command[4]), ...r(command[5], command[6])];
      default: return [command[0], ...r(command[1], command[2])];
    }
  });
};

const CHECK: readonly (readonly [number, number])[] = [[-7, 0.5], [-4.6, -1.9], [-2, 0.7], [5, -6.3], [7.4, -3.9], [-2, 5.5]];

const bubble = (): PathCmd[] => [...roundedRectPath(-11, -10, 22, 16.5, 5.5), ...polygonPath([[-6.2, 5], [-0.6, 5], [-7.6, 11]])];

const GLYPHS = {
  /** A speech bubble with three dots cut out. */
  bubbleDots: () => [...bubble(), ...[-5.2, 0, 5.2].flatMap((x) => reversedPath(ellipsePath(x, -1.8, 1.9)))],
  /** The speech bubble with a check cut out. */
  bubbleCheck: () => [...bubble(), ...reversedPath(scalePath(polygonPath(CHECK), 0.72, 0, -1.4))],
  check: () => polygonPath(CHECK),
  /** A lens ring and a handle. */
  magnifier: () => [
    ...ellipsePath(-2.2, -2.2, 7.6),
    ...reversedPath(ellipsePath(-2.2, -2.2, 4.8)),
    ...polygonPath([[4.2, 1.8], [10.8, 8.4], [8.4, 10.8], [1.8, 4.2]]),
  ],
  arrowDown: () => polygonPath([[-2.3, -11], [2.3, -11], [2.3, -2], [7.2, -2], [0, 5.4], [-7.2, -2], [-2.3, -2]]),
  tray: () => polygonPath([[-10.5, 2.6], [-7.4, 2.6], [-7.4, 7.6], [7.4, 7.6], [7.4, 2.6], [10.5, 2.6], [10.5, 10.6], [-10.5, 10.6]]),
  /** A calendar page: header, date window with one marked day, two rings. */
  calendar: () => [
    ...roundedRectPath(-10, -8.2, 20, 18.6, 3.4),
    ...reversedPath(roundedRectPath(-7.6, -2.6, 15.2, 10.6, 1.6)),
    ...roundedRectPath(-6.6, -11.4, 2.6, 5.6, 1.2),
    ...roundedRectPath(4, -11.4, 2.6, 5.6, 1.2),
    ...roundedRectPath(1, 0.6, 4.4, 4.4, 1),
  ],
  /** Three list bars: the drawer handle. */
  list: () => [...roundedRectPath(-9, -7.2, 18, 3.2, 1.6), ...roundedRectPath(-9, -1.6, 18, 3.2, 1.6), ...roundedRectPath(-9, 4, 11.5, 3.2, 1.6)],
  arrowRight: () => polygonPath([[-9.5, -2], [2.6, -2], [2.6, -7.6], [10.4, 0], [2.6, 7.6], [2.6, 2], [-9.5, 2]]),
  pause: () => [...roundedRectPath(-7.2, -9, 5, 18, 1.4), ...roundedRectPath(2.2, -9, 5, 18, 1.4)],
};

const glyph = (name: keyof typeof GLYPHS, size: number, mirror = false): PathCmd[] => {
  const path = scalePath(GLYPHS[name](), size / 24);
  if (!mirror) return path;
  return path.map((command): PathCmd => (command[0] === "Z" ? command : command[0] === "C" ? ["C", -command[1], command[2], -command[3], command[4], -command[5], command[6]] : [command[0], -command[1], command[2]]));
};

/** The ↗ link glyph. */
const linkGlyph = (size: number, mirror = false) => rotatePath(glyph("arrowRight", size, mirror), mirror ? 45 : -45);

// ——— Shared pieces ———

/** Scale frames of a piece that pops in at full opacity over `enter` and shrinks away over `exit`. */
const popFrames = (enter: Beat, exit: Beat | null, from = 0): F => [
  [enter.startMs, from],
  [end(enter), 1, "outBack"],
  ...(exit ? ([[exit.startMs, 1], [end(exit), 0, "in"]] as F) : []),
];

/** A shape that pops in at full opacity about `at` and shrinks away: never translucent. */
function opaqueShape(ctx: Ctx, options: { id: string; z: number; path: PathCmd[]; fill: string; at: Point; enter: Beat; exit: Beat | null; fromMs?: number; toMs?: number; extra?: Partial<Track>; scale?: F }): ShapePiece {
  const scale = options.scale ?? popFrames(options.enter, options.exit);
  return {
    id: options.id,
    kind: "shape",
    z: options.z,
    fromMs: options.fromMs ?? ctx.input.fromMs,
    toMs: options.toMs ?? ctx.input.toMs,
    track: { x: [[options.enter.startMs, options.at.x]], y: [[options.enter.startMs, options.at.y]], sx: scale, sy: scale, ...options.extra },
    path: options.path,
    fill: { colour: options.fill },
  };
}

/**
 * A glyph that pops in, swaps to its completed glyph at `swapMs` (the old one shrinks, the new one
 * springs up from half size) and shrinks away. Both stay fully opaque.
 */
function glyphSwap(ctx: Ctx, options: { id: string; z: number; at: Point; idle: PathCmd[]; done: PathCmd[]; idleFill: string; doneFill: string; enter: Beat; swapMs: number; exit: Beat; geometry?: Partial<Track> }): Piece[] {
  const { enter, exit, swapMs } = options;
  const shrinkFrom = Math.max(end(enter), swapMs - 80);
  const grownAt = byIntroEnd(ctx.ph, swapMs, Math.min(swapMs + 260, exit.startMs - 1));
  const idleScale: F = [[enter.startMs, 0], [end(enter), 1, "outBack"], [shrinkFrom, 1], [swapMs, 0.5, "in"]];
  const doneScale: F = [[swapMs, 0.5], [grownAt, 1, "outBack"], [Math.max(grownAt, exit.startMs), 1], [end(exit), 0, "in"]];
  return [
    opaqueShape(ctx, { id: `${options.id}:idle`, z: options.z, path: options.idle, fill: options.idleFill, at: options.at, enter, exit: null, toMs: swapMs, scale: idleScale, extra: options.geometry }),
    opaqueShape(ctx, { id: `${options.id}:done`, z: options.z, path: options.done, fill: options.doneFill, at: options.at, enter: { startMs: swapMs, durMs: 0 }, exit: null, fromMs: swapMs, scale: doneScale, extra: options.geometry }),
  ];
}

/**
 * The initial motion window (families.md): every reveal and the one confirmation finish inside the
 * intro, at most 800 ms (compressed by `phases` on a short graphic), so the reading hold is still and
 * reads the completed state. The reveals take the first half of the intro (about 400 ms); the action
 * then reads on its own until the press at 66%, and the confirmation settles as the intro ends.
 */
const MOTION_MS = 800;
const REVEAL_SHARE = 0.5;
const PRESS_AT = 0.66;

/** A reveal window as fractions of the reveal part of the intro. */
const reveal = (ph: Phases, start: number, end: number) => introSpan(ph, start * REVEAL_SHARE, end * REVEAL_SHARE);

/** The confirmation: pressed at 66% of the intro, dipped, and settled as the intro ends. */
const confirmPress = (ph: Phases): PressBeat => {
  const pressMs = introAt(ph, PRESS_AT);
  return { pressMs, swapMs: pressMs + (ph.introEnd - pressMs) * 0.26, settleMs: ph.introEnd };
};

/** No later than the end of the intro, once `from` has passed: a confirmation's last frame. */
const byIntroEnd = (ph: Phases, from: number, wanted: number) => Math.max(from + 1, Math.min(wanted, ph.introEnd));

/** The confirmation swap: when the action gives way to the completed label. */
const swapOf = (press: PressBeat): Beat => ({ startMs: press.pressMs, durMs: Math.max(1, press.settleMs - press.pressMs) });

interface RollOptions {
  readonly id: string;
  readonly z: number;
  readonly idle: TextBlock;
  readonly done: TextBlock;
  readonly x1: number;
  readonly x2: number;
  /** The row's cap centre line. */
  readonly midY: number;
  readonly align: TextAlign;
  readonly idleFill: string;
  readonly doneFill: string;
  readonly turn: Turn;
  readonly swap: Beat;
  /** 1: the labels roll up (the completed one rises from below); -1: down. */
  readonly direction?: 1 | -1;
  /** Rise into (and sink out of) the row's mask on entry and exit, px. */
  readonly rise?: number;
}

/**
 * The action label giving way to the completed label inside a mask on its row: the idle label fades
 * in (rising into the mask), rolls out at the swap while the completed one rolls in a mask height behind it
 * on the same ease (a conveyor, so the two never share the row), both at full opacity,
 * and the completed one leaves on its turn (sinking behind the mask). An empty completed label keeps
 * the action to the end.
 */
function rollLabel(ctx: Ctx, options: RollOptions): Piece[] {
  const { input } = ctx;
  const size = Math.max(options.idle.sizePx, options.done.sizePx);
  const cap = ctx.title.capHeight * size;
  const clipBox = { x1: options.x1 - 0.5 * size, x2: options.x2 + 0.5 * size, y1: options.midY - cap / 2 - 0.42 * size, y2: options.midY + cap / 2 + 0.38 * size };
  const travel = clipBox.y2 - clipBox.y1;
  const dir = options.direction ?? 1;
  const riseBy = options.rise ?? 0;
  const { fadeIn, fadeOut } = options.turn;
  const swap = options.swap;
  const clip: Clip = { x1: [[input.fromMs, clipBox.x1]], x2: [[input.fromMs, clipBox.x2]], y1: [[input.fromMs, clipBox.y1]], y2: [[input.fromMs, clipBox.y2]] };
  const pieces: Piece[] = [];
  const idleLine = options.idle.lines[0];
  const doneLine = options.done.lines[0];
  const baseline = (text: TextBlock) => options.midY + (ctx.title.capHeight * text.sizePx) / 2;
  if (idleLine) {
    const at = lineAnchor(idleLine, options.align, options.x1, options.x2);
    const y = baseline(options.idle);
    const yFrames: F = [[fadeIn.startMs, y + riseBy * dir], [end(fadeIn), y, "outQuint"]];
    const oFrames: F = [[fadeIn.startMs, 0], [fadeIn.startMs + fadeIn.durMs * 0.7, 1]];
    let toMs = input.toMs;
    if (doneLine) {
      yFrames.push([swap.startMs, y], [end(swap), y - dir * travel, "inOut"]);
      toMs = end(swap);
    } else {
      yFrames.push([fadeOut.startMs, y], [end(fadeOut), y + riseBy * dir, "in"]);
      oFrames.push([fadeOut.startMs, 1], [end(fadeOut), 0]);
    }
    pieces.push(blockTextPiece(options.idle, { id: `${options.id}:idle`, z: options.z, fromMs: input.fromMs, toMs, text: idleLine.text, fill: options.idleFill, anchor: at.anchor, track: { x: [[input.fromMs, at.x]], y: yFrames, o: oFrames }, language: ctx.language }));
    pieces[pieces.length - 1] = { ...pieces[pieces.length - 1]!, clip };
  }
  if (doneLine) {
    const at = lineAnchor(doneLine, options.align, options.x1, options.x2);
    const y = baseline(options.done);
    const yFrames: F = [[swap.startMs, y + dir * travel], [end(swap), y, "inOut"], [fadeOut.startMs, y], [end(fadeOut), y + riseBy * dir, "in"]];
    pieces.push({
      ...blockTextPiece(options.done, { id: `${options.id}:done`, z: options.z, fromMs: swap.startMs, toMs: input.toMs, text: doneLine.text, fill: options.doneFill, anchor: at.anchor, track: { x: [[swap.startMs, at.x]], y: yFrames, o: [[fadeOut.startMs, 1], [end(fadeOut), 0]] }, language: ctx.language }),
      clip,
    });
  }
  return pieces;
}

interface RunOptions {
  readonly id: string;
  readonly z: number;
  readonly text: TextBlock;
  readonly x1: number;
  readonly x2: number;
  /** First line's cap top. */
  readonly top: number;
  readonly align: TextAlign;
  readonly fill: string;
}

/** The lines of a block, each fading in and out on its own turn while rising by `riseBy`. */
function textRun(ctx: Ctx, options: RunOptions, turns: readonly Turn[], riseBy = 8): Piece[] {
  const r = riseBy * ctx.u;
  return options.text.lines.map((line, index) => {
    const at = lineAnchor(line, options.align, options.x1, options.x2);
    const y = options.top + line.baseline;
    const { fadeIn, fadeOut } = turns[index]!;
    const track: Track = {
      x: [[fadeIn.startMs, at.x]],
      y: [[fadeIn.startMs, y + r], [end(fadeIn), y, "outQuint"], [fadeOut.startMs, y], [end(fadeOut), y + r * 0.6, "in"]],
      o: fadeFrames(fadeIn, fadeOut),
    };
    return blockTextPiece(options.text, { id: `${options.id}:${index}`, z: options.z, fromMs: ctx.input.fromMs, toMs: ctx.input.toMs, text: line.text, fill: options.fill, anchor: at.anchor, track, language: ctx.language });
  });
}

/** The lines of a block riding `geometry` (a moving plate), opaque throughout; `pivot` is the track's rest point. */
function ridingText(ctx: Ctx, options: RunOptions & { readonly geometry: Track; readonly pivot: Point; readonly clip?: Clip; readonly fromMs?: number; readonly toMs?: number; readonly o?: F }, lines: readonly TextBlockLine[] = options.text.lines): Piece[] {
  return lines.map((line, index) => {
    const at = lineAnchor(line, options.align, options.x1, options.x2);
    const piece = blockTextPiece(options.text, {
      id: `${options.id}:${index}`,
      z: options.z,
      fromMs: options.fromMs ?? ctx.input.fromMs,
      toMs: options.toMs ?? ctx.input.toMs,
      text: line.text,
      fill: options.fill,
      anchor: at.anchor,
      track: options.o ? { ...options.geometry, o: options.o } : options.geometry,
      origin: originFor(options.pivot, { x: at.x, y: options.top + line.baseline }),
      language: ctx.language,
    });
    return options.clip ? { ...piece, clip: options.clip } : piece;
  });
}

/** A plate's track: lifts and settles in over `enter`, shrinks and fades over `exit`. */
const plateTrack = (ctx: Ctx, at: Point, enter: Beat, exit: Beat, lift = 30, from = 0.95): Track =>
  moveTrack(at, { move: { ...combine(rise(lift * ctx.u), fadeScale(from)), fadeShare: 0.35 }, beat: enter }, { move: shrink(0.96), beat: exit });

/** Width a toggle state's glyph and label take. */
const stateWidth = (state: ToggleState, glyphSize: number, gap: number) => {
  const text = state.block.lines[0]?.width ?? 0;
  return (state.glyph ? glyphSize + (text > 0 ? gap : 0) : 0) + text;
};

const result = (ctx: Ctx, pieces: Piece[]): GraphicBuildResult => ({ pieces, box: restBox(pieces, ctx.input.measure, ctx.ph, ctx.centre) });

// ——— Reply prompt ———

const REPLY = { padX: 40, padTop: 26, padBottom: 28, badge: 64, gap: 20, label: 52, labelMin: 30, divider: 3, dividerGap: 16, dest: 30, destMin: 21, ctxGap: 8, ctx: 26, ctxMin: 19, minWidth: 540, maxWidth: 860, radius: 34, tailInset: 56, tailWidth: 42, tailHeight: 26 } as const;

function replyPrompt(input: GraphicBuildInput): GraphicBuildResult {
  const ctx = context(input, { introMs: MOTION_MS, outroMs: 320 });
  const { u, ph, centre } = ctx;
  const maxInner = (REPLY.maxWidth - 2 * REPLY.padX) * u;
  const labelMax = maxInner - (REPLY.badge + REPLY.gap) * u;
  const idle = block(ctx, ctx.action, ctx.title, REPLY.label, REPLY.labelMin, labelMax);
  const done = block(ctx, ctx.completed, ctx.title, REPLY.label, REPLY.labelMin, labelMax);
  const dest = block(ctx, ctx.destination, ctx.body, REPLY.dest, REPLY.destMin, maxInner);
  const note = block(ctx, ctx.detail, ctx.body, REPLY.ctx, REPLY.ctxMin, maxInner);
  const headWidth = (REPLY.badge + REPLY.gap) * u + Math.max(idle.width, done.width);
  const inner = Math.min(maxInner, Math.max((REPLY.minWidth - 2 * REPLY.padX) * u, headWidth, dest.width, note.width));
  const width = inner + 2 * REPLY.padX * u;
  const rowHeight = REPLY.badge * u;
  const hasDest = dest.lines.length > 0;
  const hasNote = note.lines.length > 0;
  const hasDetail = hasDest || hasNote;

  let y = REPLY.padTop * u + rowHeight;
  const dividerY = y + REPLY.dividerGap * u;
  const destTop = dividerY + REPLY.divider * u + REPLY.dividerGap * u;
  if (hasDetail) y = destTop;
  if (hasDest) y += dest.height;
  const noteTop = hasDest ? y + REPLY.ctxGap * u : y;
  if (hasNote) y = noteTop + note.height;
  const height = y + REPLY.padBottom * u;
  const total = height + REPLY.tailHeight * u;
  const card = { x: centre.x, y: centre.y - total / 2 + height / 2 };
  const top = card.y - height / 2;
  const left = card.x - width / 2;
  const right = left + width;
  const rtl = isRtl(idle, done);

  const pieces: Piece[] = [];
  pieces.push(panel({
    id: "bubble",
    z: 0,
    fromMs: input.fromMs,
    toMs: input.toMs,
    width,
    height,
    radius: REPLY.radius * u,
    fill: ctx.panel,
    tail: { side: rtl ? "bottom-right" : "bottom-left", inset: REPLY.tailInset * u, width: REPLY.tailWidth * u, height: REPLY.tailHeight * u },
    shadow: softShadow(u, 0.22),
    track: plateTrack(ctx, card, reveal(ph, 0, 0.42), outroSpan(ph, 0.5, 1)),
  }));

  const press = confirmPress(ph);
  const swap = swapOf(press);
  const rowMid = top + REPLY.padTop * u + rowHeight / 2;
  const badge = { x: rtl ? right - (REPLY.padX + REPLY.badge / 2) * u : left + (REPLY.padX + REPLY.badge / 2) * u, y: rowMid };
  pieces.push(...glyphSwap(ctx, { id: "badge", z: 1, at: badge, idle: glyph("bubbleDots", REPLY.badge * u, rtl), done: glyph("bubbleCheck", REPLY.badge * u, rtl), idleFill: ctx.accent, doneFill: ctx.accent, enter: reveal(ph, 0.16, 0.5), swapMs: swap.startMs + swap.durMs * 0.3, exit: outroSpan(ph, 0, 0.45) }));

  const turns = new Turns(reveal(ph, 0.3, 1), outroSpan(ph, 0, 0.5), lineCount([idle, done], dest, note));
  const labelX1 = rtl ? left + REPLY.padX * u : badge.x + (REPLY.badge / 2 + REPLY.gap) * u;
  const labelX2 = rtl ? badge.x - (REPLY.badge / 2 + REPLY.gap) * u : right - REPLY.padX * u;
  pieces.push(...rollLabel(ctx, { id: "label", z: 1, idle, done, x1: labelX1, x2: labelX2, midY: rowMid, align: "start", idleFill: ctx.ink, doneFill: ctx.ink, turn: turns.one(), swap, rise: 0.5 * REPLY.label * u }));

  if (hasDetail) {
    // The divider draws across from the layout's start edge, then the detail rows open under it.
    const x1 = left + REPLY.padX * u;
    const x2 = right - REPLY.padX * u;
    const dividerTop = top + dividerY;
    const box = { x1: x1 - 2, y1: dividerTop - 2, x2: x2 + 2, y2: dividerTop + REPLY.divider * u + 2 };
    pieces.push({
      id: "divider",
      kind: "shape",
      z: 1,
      fromMs: input.fromMs,
      toMs: input.toMs,
      track: { x: [[input.fromMs, 0]], y: [[input.fromMs, 0]] },
      clip: wipeClip(box, rtl ? "right" : "left", reveal(ph, 0.5, 0.82), outroSpan(ph, 0, 0.45)),
      path: roundedRectPath(x1, dividerTop, x2 - x1, REPLY.divider * u, (REPLY.divider / 2) * u),
      fill: { colour: neutralTrack(ctx.panel, ctx.ink, 0.14) },
    });
    pieces.push(...textRun(ctx, { id: "destination", z: 1, text: dest, x1, x2, top: top + destTop, align: "start", fill: ctx.ink }, turns.take(dest.lines.length)));
    pieces.push(...textRun(ctx, { id: "context", z: 1, text: note, x1, x2, top: top + noteTop, align: "start", fill: ctx.muted }, turns.take(note.lines.length)));
  }
  return result(ctx, pieces);
}

// ——— Bookmark reminder ———

const SAVE = { padX: 40, padY: 34, ribbon: 76, ribbonOver: 20, ribbonLength: 150, notch: 24, gap: 30, label: 52, labelMin: 30, labelGap: 16, dest: 30, destMin: 21, ctxGap: 8, ctx: 26, ctxMin: 19, minWidth: 560, maxWidth: 860, radius: 30, check: 40, dip: 10 } as const;

function bookmarkReminder(input: GraphicBuildInput): GraphicBuildResult {
  const ctx = context(input, { introMs: MOTION_MS, outroMs: 320 });
  const { u, ph, centre } = ctx;
  const column = (SAVE.maxWidth - 2 * SAVE.padX - SAVE.ribbon - SAVE.gap) * u;
  const idle = block(ctx, ctx.action, ctx.title, SAVE.label, SAVE.labelMin, column);
  const done = block(ctx, ctx.completed, ctx.title, SAVE.label, SAVE.labelMin, column);
  const dest = block(ctx, ctx.destination, ctx.body, SAVE.dest, SAVE.destMin, column);
  const note = block(ctx, ctx.detail, ctx.body, SAVE.ctx, SAVE.ctxMin, column);
  const textWidth = Math.max(idle.width, done.width, dest.width, note.width);
  const width = Math.min(SAVE.maxWidth * u, Math.max(SAVE.minWidth * u, textWidth + (2 * SAVE.padX + SAVE.ribbon + SAVE.gap) * u));
  const rowHeight = Math.max(idle.height, done.height, ctx.title.capHeight * SAVE.label * u * 1.3);
  let y = SAVE.padY * u + rowHeight;
  const destTop = y + SAVE.labelGap * u;
  if (dest.lines.length > 0) y = destTop + dest.height;
  const noteTop = dest.lines.length > 0 ? y + SAVE.ctxGap * u : destTop;
  if (note.lines.length > 0) y = noteTop + note.height;
  const ribbonInside = (SAVE.ribbonLength - SAVE.ribbonOver) * u;
  const height = Math.max(y + SAVE.padY * u, ribbonInside + 34 * u);
  const total = height + SAVE.ribbonOver * u;
  const strip = { x: centre.x, y: centre.y + total / 2 - height / 2 };
  const top = strip.y - height / 2;
  const left = strip.x - width / 2;
  const right = left + width;
  const rtl = isRtl(idle, done, dest);

  const pieces: Piece[] = [];
  pieces.push(panel({ id: "strip", z: 0, fromMs: input.fromMs, toMs: input.toMs, width, height, radius: SAVE.radius * u, fill: ctx.panel, shadow: softShadow(u, 0.22), track: plateTrack(ctx, strip, reveal(ph, 0, 0.45), outroSpan(ph, 0.55, 1)) }));

  // The ribbon hangs over the strip's top edge and draws downward through a clip (opaque throughout).
  const press = confirmPress(ph);
  const swap = swapOf(press);
  const ribbonX = rtl ? right - (SAVE.padX + SAVE.ribbon / 2) * u : left + (SAVE.padX + SAVE.ribbon / 2) * u;
  const ribbonTop = top - SAVE.ribbonOver * u;
  const ribbonBottom = ribbonTop + SAVE.ribbonLength * u;
  const halfW = (SAVE.ribbon / 2) * u;
  const ribbonPath = polygonPath([[-halfW, 0], [halfW, 0], [halfW, ribbonBottom - ribbonTop], [0, ribbonBottom - ribbonTop - SAVE.notch * u], [-halfW, ribbonBottom - ribbonTop]]);
  const draw = reveal(ph, 0.28, 0.74);
  const retract = outroSpan(ph, 0.2, 0.55);
  const dip = SAVE.dip * u;
  const reach = ribbonBottom + dip + 6 * u;
  const dipFrames = (rest: number): F => [[swap.startMs, rest], [swap.startMs + swap.durMs * 0.35, rest + dip, "out"], [end(swap), rest, "outBack"]];
  pieces.push({
    id: "ribbon",
    kind: "shape",
    z: 1,
    fromMs: input.fromMs,
    toMs: input.toMs,
    track: { x: [[input.fromMs, ribbonX]], y: dipFrames(ribbonTop) },
    clip: { x1: [[input.fromMs, ribbonX - halfW - 4 * u]], x2: [[input.fromMs, ribbonX + halfW + 4 * u]], y1: [[input.fromMs, ribbonTop - 1]], y2: [[draw.startMs, ribbonTop - 1], [end(draw), reach, "outQuint"], [retract.startMs, reach], [end(retract), ribbonTop - 1, "in"]] },
    path: ribbonPath,
    fill: { colour: ctx.accent },
  });
  // The check lands on the ribbon as the label confirms.
  const checkAt = { x: ribbonX, y: top + (ribbonBottom - SAVE.notch * u - top) / 2 };
  const checkStart = swap.startMs + swap.durMs * 0.3;
  const checkIn = { startMs: checkStart, durMs: byIntroEnd(ph, checkStart, checkStart + 300) - checkStart };
  pieces.push(opaqueShape(ctx, { id: "ribbon:check", z: 2, path: glyph("check", SAVE.check * u), fill: contrastText(ctx.accent), at: checkAt, enter: checkIn, exit: outroSpan(ph, 0, 0.2), fromMs: checkIn.startMs, extra: { y: [[checkIn.startMs, checkAt.y + dip], [end(swap), checkAt.y, "outBack"]] } }));

  const turns = new Turns(reveal(ph, 0.36, 1), outroSpan(ph, 0, 0.5), lineCount([idle, done], dest, note));
  const x1 = rtl ? left + SAVE.padX * u : ribbonX + halfW + SAVE.gap * u;
  const x2 = rtl ? ribbonX - halfW - SAVE.gap * u : right - SAVE.padX * u;
  pieces.push(...rollLabel(ctx, { id: "label", z: 1, idle, done, x1, x2, midY: top + SAVE.padY * u + rowHeight / 2, align: "start", idleFill: ctx.ink, doneFill: ctx.accent, turn: turns.one(), swap, direction: -1, rise: 0.4 * SAVE.label * u }));
  pieces.push(...textRun(ctx, { id: "destination", z: 1, text: dest, x1, x2, top: top + destTop, align: "start", fill: ctx.ink }, turns.take(dest.lines.length)));
  pieces.push(...textRun(ctx, { id: "context", z: 1, text: note, x1, x2, top: top + noteTop, align: "start", fill: ctx.muted }, turns.take(note.lines.length)));
  return result(ctx, pieces);
}

// ——— Search the guide ———

const SEARCH = { height: 112, mag: 44, magGap: 18, dest: 32, destMin: 21, destGap: 20, inset: 12, label: 32, labelMin: 22, buttonPadX: 28, check: 30, minButton: 190, maxButton: 340, minWidth: 640, maxWidth: 880, tagGap: 22, tagPadX: 28, tagPadY: 18, tagRadius: 22, ctx: 26, ctxMin: 19, tagMax: 760, typingSteps: 8 } as const;

function searchTheGuide(input: GraphicBuildInput): GraphicBuildResult {
  const ctx = context(input, { introMs: MOTION_MS, outroMs: 340 });
  const { u, ph, centre } = ctx;
  const H = SEARCH.height * u;
  const labelMax = (SEARCH.maxButton - 2 * SEARCH.buttonPadX - SEARCH.check - 10) * u;
  const idleState: ToggleState = { block: block(ctx, ctx.action, ctx.title, SEARCH.label, SEARCH.labelMin, labelMax), glyph: null, fill: ctx.accent, ink: ctx.onAccent };
  const doneState: ToggleState = { block: block(ctx, ctx.completed, ctx.title, SEARCH.label, SEARCH.labelMin, labelMax), glyph: glyph("check", SEARCH.check * u), fill: quiet(ctx, ctx.panel), ink: ctx.ink };
  const buttonWidth = Math.min(SEARCH.maxButton * u, Math.max(SEARCH.minButton * u, Math.max(stateWidth(idleState, SEARCH.check * u, 10 * u), stateWidth(doneState, SEARCH.check * u, 10 * u)) + 2 * SEARCH.buttonPadX * u));
  const lead = H / 2 + (SEARCH.mag / 2 + SEARCH.magGap) * u;
  const fixed = lead + (SEARCH.destGap + SEARCH.inset) * u + buttonWidth;
  const dest = block(ctx, ctx.destination, ctx.body, SEARCH.dest, SEARCH.destMin, SEARCH.maxWidth * u - fixed);
  const width = Math.min(SEARCH.maxWidth * u, Math.max(SEARCH.minWidth * u, fixed + dest.width));
  const note = block(ctx, ctx.detail, ctx.body, SEARCH.ctx, SEARCH.ctxMin, (SEARCH.tagMax - 2 * SEARCH.tagPadX) * u);
  const hasTag = note.lines.length > 0;
  const tagWidth = note.width + 2 * SEARCH.tagPadX * u;
  const tagHeight = note.height + 2 * SEARCH.tagPadY * u;
  const total = H + (hasTag ? SEARCH.tagGap * u + tagHeight : 0);
  const top = centre.y - total / 2;
  const left = centre.x - width / 2;
  const right = left + width;
  const midY = top + H / 2;
  const rtl = isRtl(dest, idleState.block, doneState.block);
  const side = rtl ? -1 : 1;
  // The seed: the pill's start cap, where the magnifier sits.
  const seed = { x: rtl ? right - H / 2 : left + H / 2, y: midY };

  const grow = reveal(ph, 0, 0.3);
  const open = reveal(ph, 0.22, 0.68);
  const collapse = outroSpan(ph, 0.38, 0.72);
  const vanish = outroSpan(ph, 0.7, 0.94);
  const pieces: Piece[] = [];
  const margin = 4 * u;
  const far = width - H / 2 + margin;
  const near = H / 2 + margin;
  const reach: F = [[open.startMs, near], [end(open), far, "outQuint"], [collapse.startMs, far], [end(collapse), near, "inOut"]];
  const negate = (frames: F): F => frames.map(([t, v, e]) => (e ? [t, -v, e] : [t, -v]));
  const scale = popFrames(grow, vanish);
  pieces.push({
    id: "field",
    kind: "shape",
    z: 0,
    fromMs: input.fromMs,
    toMs: input.toMs,
    track: { x: [[input.fromMs, seed.x]], y: [[input.fromMs, seed.y]], sx: scale, sy: scale },
    clip: { x1: rtl ? negate(reach) : [[input.fromMs, -near]], x2: rtl ? [[input.fromMs, near]] : reach, y1: [[input.fromMs, -H / 2 - margin]], y2: [[input.fromMs, H / 2 + margin]], radius: H / 2 + margin },
    path: roundedRectPath(rtl ? -(width - H / 2) : -H / 2, -H / 2, width, H, H / 2),
    fill: { colour: ctx.panel },
  });
  // The magnifier pops with the seed and settles once the field is open.
  const settle = reveal(ph, 0.4, 0.9);
  pieces.push(opaqueShape(ctx, { id: "magnifier", z: 1, path: glyph("magnifier", SEARCH.mag * u, rtl), fill: ctx.ink, at: seed, enter: grow, exit: vanish, extra: { rz: [[settle.startMs, -40 * side], [end(settle), 0, "outBack"]] } }));

  // The destination types in (at most eight states), then leaves on its turn.
  const destLine = dest.lines[0];
  const x1 = rtl ? left + (SEARCH.inset + SEARCH.destGap) * u + buttonWidth : left + lead;
  const x2 = rtl ? right - lead : right - (SEARCH.inset + SEARCH.destGap) * u - buttonWidth;
  const textOut = outroSpan(ph, 0, 0.32);
  if (destLine) {
    const graphemes = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(destLine.text)].map((part) => part.segment);
    const steps = Math.min(SEARCH.typingSteps, graphemes.length);
    const typing = reveal(ph, 0.5, 0.95);
    for (let step = 0; step < steps; step++) {
      const prefix = graphemes.slice(0, Math.ceil((graphemes.length * (step + 1)) / steps)).join("");
      const typed = textBlock({ text: prefix, font: ctx.body, sizePx: dest.sizePx, maxWidth: 1e6 }, input.measure).lines[0];
      if (!typed) continue;
      const at = lineAnchor(typed, "start", x1, x2);
      const fromMs = typing.startMs + (typing.durMs * step) / steps;
      const last = step === steps - 1;
      pieces.push(blockTextPiece(dest, {
        id: `destination:${step}`,
        z: 1,
        fromMs,
        toMs: last ? input.toMs : typing.startMs + (typing.durMs * (step + 1)) / steps,
        text: typed.text,
        fill: ctx.ink,
        anchor: at.anchor,
        track: { x: [[fromMs, at.x]], y: [[fromMs, midY + (ctx.body.capHeight * dest.sizePx) / 2]], ...(last ? { o: [[textOut.startMs, 1], [end(textOut), 0]] as F } : {}) },
        language: ctx.language,
      }));
    }
  }

  const press = confirmPress(ph);
  pieces.push(...toggleButton({
    id: "button",
    z: 2,
    fromMs: input.fromMs,
    toMs: input.toMs,
    centre: { x: rtl ? left + (SEARCH.inset * u + buttonWidth / 2) : right - (SEARCH.inset * u + buttonWidth / 2), y: midY },
    width: buttonWidth,
    height: H - 2 * SEARCH.inset * u,
    radius: (H - 2 * SEARCH.inset * u) / 2,
    idle: idleState,
    done: doneState,
    glyphSize: SEARCH.check * u,
    gap: 10 * u,
    enter: { move: fadeScale(0.86), beat: reveal(ph, 0.5, 0.92) },
    exit: { move: fade(), beat: outroSpan(ph, 0, 0.36) },
    fadeIn: reveal(ph, 0.5, 0.92),
    fadeOut: outroSpan(ph, 0, 0.36),
    press,
    settleRise: 6 * u,
    language: ctx.language,
  }));

  if (hasTag) {
    const tagCentre = { x: centre.x, y: top + H + SEARCH.tagGap * u + tagHeight / 2 };
    const tagIn = reveal(ph, 0.56, 0.84);
    pieces.push(opaqueShape(ctx, { id: "tag", z: 0, path: roundedRectPath(-tagWidth / 2, -tagHeight / 2, tagWidth, tagHeight, SEARCH.tagRadius * u), fill: ctx.panel, at: tagCentre, enter: tagIn, exit: outroSpan(ph, 0.32, 0.62) }));
    const turns = new Turns(reveal(ph, 0.84, 1), textOut, note.lines.length);
    pieces.push(...textRun(ctx, { id: "context", z: 1, text: note, x1: tagCentre.x - tagWidth / 2, x2: tagCentre.x + tagWidth / 2, top: tagCentre.y - tagHeight / 2 + SEARCH.tagPadY * u, align: "center", fill: ctx.muted }, turns.take(note.lines.length), 0));
  }
  return result(ctx, pieces);
}

// ——— Learn more drawer ———

const DRAWER = { height: 124, padX: 34, glyph: 36, gap: 14, label: 40, labelMin: 26, tabMin: 280, tabMax: 420, radius: 30, drawer: 106, pad: 30, padEnd: 50, link: 26, linkGap: 10, dest: 30, destMin: 21, lineGap: 8, ctx: 24, ctxMin: 18, maxWidth: 880, minDrawer: 300 } as const;

function learnMoreDrawer(input: GraphicBuildInput): GraphicBuildResult {
  const ctx = context(input, { introMs: MOTION_MS, outroMs: 360 });
  const { u, ph, centre } = ctx;
  const labelMax = (DRAWER.tabMax - 2 * DRAWER.padX - DRAWER.glyph - DRAWER.gap) * u;
  const idleState: ToggleState = { block: block(ctx, ctx.action, ctx.title, DRAWER.label, DRAWER.labelMin, labelMax), glyph: glyph("list", DRAWER.glyph * u), fill: ctx.accent, ink: ctx.onAccent };
  const doneState: ToggleState = { block: block(ctx, ctx.completed, ctx.title, DRAWER.label, DRAWER.labelMin, labelMax), glyph: glyph("check", DRAWER.glyph * u), fill: ctx.accent, ink: ctx.onAccent };
  const tabWidth = Math.min(DRAWER.tabMax * u, Math.max(DRAWER.tabMin * u, Math.max(stateWidth(idleState, DRAWER.glyph * u, DRAWER.gap * u), stateWidth(doneState, DRAWER.glyph * u, DRAWER.gap * u)) + 2 * DRAWER.padX * u));
  const textMax = DRAWER.maxWidth * u - tabWidth - (DRAWER.pad + DRAWER.padEnd) * u - (DRAWER.link + DRAWER.linkGap) * u;
  const dest = block(ctx, ctx.destination, ctx.body, DRAWER.dest, DRAWER.destMin, textMax);
  const note = block(ctx, ctx.detail, ctx.body, DRAWER.ctx, DRAWER.ctxMin, textMax + (DRAWER.link + DRAWER.linkGap) * u);
  const linkWidth = dest.lines.length > 0 ? (DRAWER.link + DRAWER.linkGap) * u : 0;
  const hasDrawer = dest.lines.length + note.lines.length > 0;
  // With nothing to put in the drawer, the tab stands alone, centred.
  const shown = !hasDrawer ? 0 : Math.min(DRAWER.maxWidth * u - tabWidth, Math.max(DRAWER.minDrawer * u, Math.max(dest.width + linkWidth, note.width) + (DRAWER.pad + DRAWER.padEnd) * u));
  const total = tabWidth + shown;
  const rtl = isRtl(idleState.block, doneState.block, dest);
  const side = rtl ? -1 : 1;
  const groupStart = centre.x - (side * total) / 2;
  const tab = { x: groupStart + (side * tabWidth) / 2, y: centre.y };
  const tabEdge = groupStart + side * tabWidth;
  // The drawer runs from under the tab's centre to its outer end.
  const drawerWidth = tabWidth / 2 + shown;
  const drawer = { x: tab.x + (side * drawerWidth) / 2, y: centre.y };
  const drawerH = DRAWER.drawer * u;
  const out = reveal(ph, 0.42, 1);
  const back = outroSpan(ph, 0, 0.45);
  const slideX = (rest: number): F => [[out.startMs, rest - side * drawerWidth], [end(out), rest, "outQuint"], [back.startMs, rest], [end(back), rest - side * drawerWidth, "in"]];
  const farEnd = tabEdge + side * (shown + 4 * u);
  const clip: Clip = {
    x1: [[input.fromMs, Math.min(tab.x, farEnd)]],
    x2: [[input.fromMs, Math.max(tab.x, farEnd)]],
    y1: [[input.fromMs, centre.y - drawerH / 2 - 4 * u]],
    y2: [[input.fromMs, centre.y + drawerH / 2 + 4 * u]],
  };
  const pieces: Piece[] = [];
  if (hasDrawer) pieces.push({ id: "drawer", kind: "shape", z: 0, fromMs: input.fromMs, toMs: input.toMs, track: { x: slideX(drawer.x), y: [[input.fromMs, drawer.y]] }, clip, path: roundedRectPath(-drawerWidth / 2, -drawerH / 2, drawerWidth, drawerH, drawerH / 2), fill: { colour: ctx.panel } });

  // The drawer's text rides it, opaque, through the same clip.
  const both = dest.lines.length > 0 && note.lines.length > 0;
  const textHeight = dest.height + (both ? DRAWER.lineGap * u : 0) + note.height;
  const textTop = centre.y - textHeight / 2;
  const colStart = tabEdge + side * DRAWER.pad * u;
  const colEnd = tabEdge + side * (shown - DRAWER.padEnd * u);
  const [cx1, cx2] = [Math.min(colStart, colEnd), Math.max(colStart, colEnd)];
  const ride = (rest: Point): Track => ({ x: slideX(rest.x), y: [[input.fromMs, rest.y]] });
  const destLine = dest.lines[0];
  if (destLine) {
    const linkCentre = { x: colStart + (side * DRAWER.link * u) / 2, y: textTop + (ctx.body.capHeight * dest.sizePx) / 2 };
    pieces.push({ id: "link", kind: "shape", z: 1, fromMs: input.fromMs, toMs: input.toMs, track: ride(linkCentre), clip, path: linkGlyph(DRAWER.link * u, rtl), fill: { colour: ctx.accent } });
    const dx1 = rtl ? cx1 : cx1 + linkWidth;
    const dx2 = rtl ? cx2 - linkWidth : cx2;
    pieces.push(...ridingText(ctx, { id: "destination", z: 1, text: dest, x1: dx1, x2: dx2, top: textTop, align: "start", fill: ctx.ink, geometry: ride(drawer), pivot: drawer, clip }));
  }
  pieces.push(...ridingText(ctx, { id: "context", z: 1, text: note, x1: cx1, x2: cx2, top: textTop + dest.height + (both ? DRAWER.lineGap * u : 0), align: "start", fill: ctx.muted, geometry: ride(drawer), pivot: drawer, clip }));

  const press = confirmPress(ph);
  pieces.push(...toggleButton({
    id: "tab",
    z: 2,
    fromMs: input.fromMs,
    toMs: input.toMs,
    centre: tab,
    width: tabWidth,
    height: DRAWER.height * u,
    radius: DRAWER.radius * u,
    idle: idleState,
    done: doneState,
    glyphSize: DRAWER.glyph * u,
    gap: DRAWER.gap * u,
    enter: { move: popIn(0.6), beat: reveal(ph, 0, 0.44) },
    exit: { move: shrink(0.9), beat: outroSpan(ph, 0.45, 1) },
    fadeIn: reveal(ph, 0, 0.44),
    fadeOut: outroSpan(ph, 0.45, 1),
    press,
    settleRise: 6 * u,
    shadow: softShadow(u, 0.24),
    language: ctx.language,
  }));
  return result(ctx, pieces);
}

// ——— Tap to join ———

const TAP = { pill: 84, label: 40, labelMin: 26, pillPadX: 38, pillMin: 280, pillMax: 760, gap: 18, disc: 128, glyph: 54, stripGap: 14, stripPadX: 28, stripPadY: 16, stripRadius: 24, dest: 28, destMin: 20, lineGap: 6, ctx: 22, ctxMin: 17, stripMin: 300, maxWidth: 880, ripple: 100 } as const;

function tapToJoin(input: GraphicBuildInput): GraphicBuildResult {
  const ctx = context(input, { introMs: MOTION_MS, outroMs: 340 });
  const { u, ph, centre } = ctx;
  const labelMax = (TAP.pillMax - 2 * TAP.pillPadX) * u;
  const idle = block(ctx, ctx.action, ctx.title, TAP.label, TAP.labelMin, labelMax);
  const done = block(ctx, ctx.completed, ctx.title, TAP.label, TAP.labelMin, labelMax);
  const pillWidth = Math.min(TAP.pillMax * u, Math.max(TAP.pillMin * u, Math.max(idle.width, done.width) + 2 * TAP.pillPadX * u));
  // The destination strip opens sideways out of the target, so the whole graphic stays two rows tall.
  const D = TAP.disc * u;
  const stripInner = (TAP.maxWidth - TAP.disc - TAP.stripGap - 2 * TAP.stripPadX) * u;
  const dest = block(ctx, ctx.destination, ctx.body, TAP.dest, TAP.destMin, stripInner);
  const note = block(ctx, ctx.detail, ctx.body, TAP.ctx, TAP.ctxMin, stripInner);
  const hasStrip = dest.lines.length + note.lines.length > 0;
  const both = dest.lines.length > 0 && note.lines.length > 0;
  const stripWidth = hasStrip ? Math.max(TAP.stripMin * u, Math.max(dest.width, note.width) + 2 * TAP.stripPadX * u) : 0;
  const stripHeight = dest.height + (both ? TAP.lineGap * u : 0) + note.height + 2 * TAP.stripPadY * u;
  const rowHeight = Math.max(D, hasStrip ? stripHeight : 0);
  const total = TAP.pill * u + TAP.gap * u + rowHeight;
  const top = centre.y - total / 2;
  const rtl = isRtl(dest, note, idle, done);
  const side = rtl ? -1 : 1;
  const rowWidth = D + (hasStrip ? TAP.stripGap * u + stripWidth : 0);
  const pill = { x: centre.x, y: top + (TAP.pill / 2) * u };
  const disc = { x: centre.x - (side * rowWidth) / 2 + (side * D) / 2, y: top + TAP.pill * u + TAP.gap * u + rowHeight / 2 };
  const stripNear = disc.x + side * (D / 2 + TAP.stripGap * u);
  const stripFar = stripNear + side * stripWidth;
  const strip: { x1: number; x2: number; y1: number; y2: number } = { x1: Math.min(stripNear, stripFar), x2: Math.max(stripNear, stripFar), y1: disc.y - stripHeight / 2, y2: disc.y + stripHeight / 2 };
  const pieces: Piece[] = [];

  // One tap confirms, as the intro ends: press, ripple, check, completed label, then the strip.
  const press = confirmPress(ph);
  const tapMs = press.pressMs;
  const window = ph.introEnd - tapMs;
  const at = (share: number) => tapMs + window * share;

  // The label pill: its plate fades in first, the label rolls to the completed one at the tap.
  const pillTrack = plateTrack(ctx, pill, reveal(ph, 0, 0.45), outroSpan(ph, 0.4, 0.8), 20);
  pieces.push({ id: "pill", kind: "shape", z: 0, fromMs: input.fromMs, toMs: input.toMs, track: pillTrack, path: roundedRectPath(-pillWidth / 2, -(TAP.pill / 2) * u, pillWidth, TAP.pill * u, (TAP.pill / 2) * u), fill: { colour: ctx.panel } });
  const swap: Beat = { startMs: at(0.08), durMs: ph.introEnd - at(0.08) };
  const labelTurn: Turn = { fadeIn: reveal(ph, 0.42, 0.8), fadeOut: outroSpan(ph, 0, 0.36) };
  pieces.push(...rollLabel(ctx, { id: "label", z: 1, idle, done, x1: pill.x - pillWidth / 2 + TAP.pillPadX * u, x2: pill.x + pillWidth / 2 - TAP.pillPadX * u, midY: pill.y, align: "center", idleFill: ctx.ink, doneFill: ctx.ink, turn: labelTurn, swap, rise: 0.4 * TAP.label * u }));

  // The target: an accent disc that presses at the tap, its plus turning into a check.
  const discIn = reveal(ph, 0.2, 0.68);
  const discOut = outroSpan(ph, 0.3, 0.8);
  const discScale = withPress({ sx: popFrames(discIn, discOut), sy: popFrames(discIn, discOut) }, press, 0.9);
  pieces.push(opaqueShape(ctx, { id: "target", z: 2, path: ellipsePath(0, 0, D / 2), fill: ctx.accent, at: disc, enter: discIn, exit: discOut, scale: discScale.sx as F }));
  pieces.push(...glyphSwap(ctx, { id: "target:glyph", z: 3, at: disc, idle: actionGlyph("plus", TAP.glyph * u), done: glyph("check", TAP.glyph * 1.15 * u), idleFill: ctx.onAccent, doneFill: ctx.onAccent, enter: reveal(ph, 0.4, 0.8), swapMs: at(0.12), exit: outroSpan(ph, 0.1, 0.45) }));

  // One ripple from the disc's edge, gone before the strip's text fades in.
  const rippleEnd = at(0.55);
  const outer = TAP.ripple * u;
  pieces.push({
    id: "ripple",
    kind: "shape",
    z: 1,
    fromMs: tapMs,
    toMs: rippleEnd,
    track: { x: [[tapMs, disc.x]], y: [[tapMs, disc.y]], sx: [[tapMs, D / 2 / outer], [rippleEnd, 1, "outQuint"]], sy: [[tapMs, D / 2 / outer], [rippleEnd, 1, "outQuint"]], o: [[tapMs, 0.7], [rippleEnd, 0, "in"]] },
    path: [...ellipsePath(0, 0, outer), ...reversedPath(ellipsePath(0, 0, outer * 0.86))],
    fill: { colour: ctx.accent },
  });

  if (hasStrip) {
    // The strip slides out of the target behind its clip (opaque) and retracts into it; its text fades in once it is open.
    const open: Beat = { startMs: at(0.12), durMs: window * 0.43 };
    const shut = outroSpan(ph, 0.36, 0.7);
    const reach = (rest: number): F => [[open.startMs, stripNear], [end(open), rest, "outQuint"], [shut.startMs, rest], [end(shut), stripNear, "in"]];
    const pad = 2 * u;
    const clip: Clip = rtl
      ? { x1: reach(strip.x1 - pad), x2: [[input.fromMs, strip.x2 + pad]], y1: [[input.fromMs, strip.y1 - pad]], y2: [[input.fromMs, strip.y2 + pad]] }
      : { x1: [[input.fromMs, strip.x1 - pad]], x2: reach(strip.x2 + pad), y1: [[input.fromMs, strip.y1 - pad]], y2: [[input.fromMs, strip.y2 + pad]] };
    pieces.push({ id: "strip", kind: "shape", z: 0, fromMs: open.startMs, toMs: end(shut), track: { x: [[input.fromMs, 0]], y: [[input.fromMs, 0]] }, clip, path: roundedRectPath(strip.x1, strip.y1, stripWidth, stripHeight, TAP.stripRadius * u), fill: { colour: ctx.panel } });
    const turns = new Turns({ startMs: at(0.58), durMs: ph.introEnd - at(0.58) }, outroSpan(ph, 0, 0.36), lineCount(dest, note));
    const x1 = strip.x1 + TAP.stripPadX * u;
    const x2 = strip.x2 - TAP.stripPadX * u;
    const textTop = strip.y1 + TAP.stripPadY * u;
    pieces.push(...textRun(ctx, { id: "destination", z: 1, text: dest, x1, x2, top: textTop, align: "start", fill: ctx.ink }, turns.take(dest.lines.length), 0));
    pieces.push(...textRun(ctx, { id: "context", z: 1, text: note, x1, x2, top: textTop + dest.height + (both ? TAP.lineGap * u : 0), align: "start", fill: ctx.muted }, turns.take(note.lines.length), 0));
  }
  return result(ctx, pieces);
}

// ——— Download dock ———

const DOCK = { pad: 28, tile: 124, tileRadius: 28, glyph: 66, gap: 30, label: 44, labelMin: 28, labelGap: 12, dest: 28, destMin: 20, lineGap: 6, ctx: 24, ctxMin: 18, bar: 8, barGap: 18, minWidth: 600, maxWidth: 860, radius: 36, check: 60 } as const;

function downloadDock(input: GraphicBuildInput): GraphicBuildResult {
  const ctx = context(input, { introMs: MOTION_MS, outroMs: 340 });
  const { u, ph, centre } = ctx;
  const columnMax = (DOCK.maxWidth - 3 * DOCK.pad - DOCK.tile - DOCK.gap + DOCK.pad) * u;
  const idle = block(ctx, ctx.action, ctx.title, DOCK.label, DOCK.labelMin, columnMax);
  const done = block(ctx, ctx.completed, ctx.title, DOCK.label, DOCK.labelMin, columnMax);
  const dest = block(ctx, ctx.destination, ctx.body, DOCK.dest, DOCK.destMin, columnMax);
  const note = block(ctx, ctx.detail, ctx.body, DOCK.ctx, DOCK.ctxMin, columnMax);
  const fixed = (2 * DOCK.pad + DOCK.tile + DOCK.gap) * u;
  const width = Math.min(DOCK.maxWidth * u, Math.max(DOCK.minWidth * u, fixed + Math.max(idle.width, done.width, dest.width, note.width)));
  const rowHeight = Math.max(idle.height, done.height, ctx.title.capHeight * DOCK.label * u * 1.3);
  let y = rowHeight;
  const destTop = y + DOCK.labelGap * u;
  if (dest.lines.length > 0) y = destTop + dest.height;
  const noteTop = dest.lines.length > 0 ? y + DOCK.lineGap * u : destTop;
  if (note.lines.length > 0) y = noteTop + note.height;
  const barTop = y + DOCK.barGap * u;
  const columnHeight = barTop + DOCK.bar * u;
  const height = Math.max(DOCK.tile * u, columnHeight) + 2 * DOCK.pad * u;
  const left = centre.x - width / 2;
  const right = left + width;
  const colTop = centre.y - columnHeight / 2;
  const rtl = isRtl(idle, done, dest);

  const pieces: Piece[] = [];
  pieces.push(panel({ id: "dock", z: 0, fromMs: input.fromMs, toMs: input.toMs, width, height, radius: DOCK.radius * u, fill: ctx.panel, shadow: softShadow(u, 0.22), track: plateTrack(ctx, centre, reveal(ph, 0, 0.44), outroSpan(ph, 0.55, 1)) }));

  const press = confirmPress(ph);
  const swap = swapOf(press);
  const tile = { x: rtl ? right - (DOCK.pad + DOCK.tile / 2) * u : left + (DOCK.pad + DOCK.tile / 2) * u, y: centre.y };
  const half = (DOCK.tile / 2) * u;
  const tileIn = reveal(ph, 0.2, 0.56);
  const tileOut = outroSpan(ph, 0.3, 0.62);
  pieces.push(opaqueShape(ctx, { id: "tile", z: 1, path: roundedRectPath(-half, -half, 2 * half, 2 * half, DOCK.tileRadius * u), fill: ctx.accent, at: tile, enter: tileIn, exit: tileOut }));
  const glyphSize = DOCK.glyph * u;
  // The tray is drawn about the tile's centre (so it pops with it), sitting low in the tile.
  pieces.push(opaqueShape(ctx, { id: "tray", z: 2, path: scalePath(glyph("tray", glyphSize), 1, 0, 4 * u), fill: ctx.onAccent, at: tile, enter: tileIn, exit: tileOut }));

  // The arrow drops in from above the tile (clipped to it), then shrinks as the check replaces it.
  const drop = reveal(ph, 0.5, 0.92);
  const checkMs = end(swap) - swap.durMs * 0.4;
  const tileClip: Clip = { x1: [[input.fromMs, tile.x - half]], x2: [[input.fromMs, tile.x + half]], y1: [[input.fromMs, tile.y - half]], y2: [[input.fromMs, tile.y + half]] };
  const arrowRest = tile.y - 2 * u;
  pieces.push({
    id: "arrow",
    kind: "shape",
    z: 2,
    fromMs: input.fromMs,
    toMs: checkMs,
    track: {
      x: [[input.fromMs, tile.x]],
      y: [[drop.startMs, tile.y - half - glyphSize * 0.4], [end(drop), arrowRest, "outBack"], [swap.startMs, arrowRest], [checkMs, arrowRest + 10 * u, "in"]],
      sx: [[Math.max(end(drop), checkMs - 100), 1], [checkMs, 0.4, "in"]],
      sy: [[Math.max(end(drop), checkMs - 100), 1], [checkMs, 0.4, "in"]],
    },
    clip: tileClip,
    path: glyph("arrowDown", glyphSize),
    fill: { colour: ctx.onAccent },
  });
  const checkGrown = byIntroEnd(ph, checkMs, checkMs + 280);
  pieces.push(opaqueShape(ctx, { id: "check", z: 3, path: glyph("check", DOCK.check * u), fill: ctx.onAccent, at: { x: tile.x, y: tile.y - 6 * u }, enter: { startMs: checkMs, durMs: checkGrown - checkMs }, exit: tileOut, fromMs: checkMs, scale: [[checkMs, 0.4], [checkGrown, 1, "outBack"], [tileOut.startMs, 1], [end(tileOut), 0, "in"]] }));

  // The column: label, destination, context and a progress line that fills until the check.
  const x1 = rtl ? left + DOCK.pad * u : tile.x + half + DOCK.gap * u;
  const x2 = rtl ? tile.x - half - DOCK.gap * u : right - DOCK.pad * u;
  const turns = new Turns(reveal(ph, 0.36, 1), outroSpan(ph, 0, 0.45), lineCount([idle, done], dest, note));
  pieces.push(...rollLabel(ctx, { id: "label", z: 1, idle, done, x1, x2, midY: colTop + rowHeight / 2, align: "start", idleFill: ctx.ink, doneFill: ctx.ink, turn: turns.one(), swap, rise: 0.4 * DOCK.label * u }));
  pieces.push(...textRun(ctx, { id: "destination", z: 1, text: dest, x1, x2, top: colTop + destTop, align: "start", fill: ctx.accent }, turns.take(dest.lines.length)));
  pieces.push(...textRun(ctx, { id: "context", z: 1, text: note, x1, x2, top: colTop + noteTop, align: "start", fill: ctx.muted }, turns.take(note.lines.length)));

  const bar = { x1, y1: colTop + barTop, x2, y2: colTop + barTop + DOCK.bar * u };
  const barPath = roundedRectPath(bar.x1, bar.y1, bar.x2 - bar.x1, bar.y2 - bar.y1, (DOCK.bar / 2) * u);
  const barExit = outroSpan(ph, 0, 0.4);
  const still = { x: [[input.fromMs, 0]] as F, y: [[input.fromMs, 0]] as F };
  const box = { x1: bar.x1 - 1, y1: bar.y1 - 1, x2: bar.x2 + 1, y2: bar.y2 + 1 };
  pieces.push({ id: "progress:track", kind: "shape", z: 1, fromMs: input.fromMs, toMs: input.toMs, track: still, clip: wipeClip(box, rtl ? "right" : "left", reveal(ph, 0.62, 1), barExit), path: barPath, fill: { colour: neutralTrack(ctx.panel, ctx.ink, 0.1) } });
  // The fill runs from the end of the reveals to the check.
  const fillStart = Math.min(introAt(ph, REVEAL_SHARE), checkMs - 1);
  // The fill grows from the start edge and leaves towards the far edge with the track.
  const [from, to] = rtl ? [box.x2, box.x1] : [box.x1, box.x2];
  const grow: F = [[fillStart, from], [checkMs, to, "inOut"]];
  const leave: F = [[barExit.startMs, from], [end(barExit), to, "in"]];
  pieces.push({
    id: "progress",
    kind: "shape",
    z: 2,
    fromMs: input.fromMs,
    toMs: input.toMs,
    track: still,
    clip: { x1: rtl ? grow : leave, x2: rtl ? leave : grow, y1: [[input.fromMs, box.y1]], y2: [[input.fromMs, box.y2]] },
    path: barPath,
    fill: { colour: ctx.accent },
  });
  return result(ctx, pieces);
}

// ——— Book a slot window ———

const BOOK = { minWidth: 560, maxWidth: 780, radius: 26, strip: 50, dot: 6, dotGap: 18, stripPadX: 24, ctx: 22, ctxMin: 17, ctxGap: 20, pad: 18, tile: 80, tileRadius: 20, cal: 46, gap: 24, dest: 32, destMin: 22, footer: 70, inset: 16, footerRadius: 20, label: 32, labelMin: 23, check: 28 } as const;

function bookASlotWindow(input: GraphicBuildInput): GraphicBuildResult {
  const ctx = context(input, { introMs: MOTION_MS, outroMs: 360 });
  const { u, ph, centre } = ctx;
  const dotsWidth = (2 * BOOK.dotGap + 2 * BOOK.dot) * u;
  const stripTextMax = (BOOK.maxWidth - 2 * BOOK.stripPadX - BOOK.ctxGap) * u - dotsWidth;
  const note = block(ctx, ctx.detail, ctx.body, BOOK.ctx, BOOK.ctxMin, stripTextMax);
  const destMax = (BOOK.maxWidth - 2 * BOOK.pad - BOOK.tile - BOOK.gap) * u;
  const dest = block(ctx, ctx.destination, ctx.body, BOOK.dest, BOOK.destMin, destMax, 2);
  const labelMax = (BOOK.maxWidth - 2 * BOOK.inset - 80 - BOOK.check) * u;
  const idleState: ToggleState = { block: block(ctx, ctx.action, ctx.title, BOOK.label, BOOK.labelMin, labelMax), glyph: null, fill: ctx.accent, ink: ctx.onAccent };
  const doneState: ToggleState = { block: block(ctx, ctx.completed, ctx.title, BOOK.label, BOOK.labelMin, labelMax), glyph: glyph("check", BOOK.check * u), fill: quiet(ctx, ctx.panel, 0.1), ink: ctx.ink };
  const width = Math.min(BOOK.maxWidth * u, Math.max(BOOK.minWidth * u, (2 * BOOK.pad + BOOK.tile + BOOK.gap) * u + dest.width, (2 * BOOK.stripPadX + BOOK.ctxGap) * u + dotsWidth + note.width, Math.max(stateWidth(idleState, BOOK.check * u, 12 * u), stateWidth(doneState, BOOK.check * u, 12 * u)) + (2 * BOOK.inset + 80) * u));
  const bodyHeight = Math.max(BOOK.tile * u, dest.height);
  const height = (BOOK.strip + BOOK.pad) * u + bodyHeight + (BOOK.pad + BOOK.footer + BOOK.inset) * u;
  const left = centre.x - width / 2;
  const right = left + width;
  const top = centre.y - height / 2;
  const rtl = isRtl(dest, note, idleState.block);
  const pieces: Piece[] = [];

  pieces.push(panel({ id: "window", z: 0, fromMs: input.fromMs, toMs: input.toMs, width, height, radius: BOOK.radius * u, fill: ctx.panel, shadow: softShadow(u, 0.24), track: moveTrack(centre, { move: { ...fadeScale(0.86), ease: "outBack", fadeShare: 0.4 }, beat: reveal(ph, 0, 0.42) }, { move: shrink(0.9), beat: outroSpan(ph, 0.72, 1) }) }));

  // The title strip wipes open across the window's top (opaque), then its dots pop and the context fades in.
  const stripH = BOOK.strip * u;
  const stripBox = { x1: left - 1, y1: top - 1, x2: right + 1, y2: top + stripH + 1 };
  pieces.push({
    id: "strip",
    kind: "shape",
    z: 1,
    fromMs: input.fromMs,
    toMs: input.toMs,
    track: { x: [[input.fromMs, 0]], y: [[input.fromMs, 0]] },
    clip: wipeClip(stripBox, rtl ? "right" : "left", reveal(ph, 0.34, 0.7), outroSpan(ph, 0.44, 0.72)),
    path: roundedRectPath(left, top, width, stripH, [BOOK.radius * u, BOOK.radius * u, 0, 0]),
    fill: { colour: ctx.accent },
  });
  const dotsStart = rtl ? right - BOOK.stripPadX * u : left + BOOK.stripPadX * u;
  const dotsCentre = { x: dotsStart + ((rtl ? -1 : 1) * dotsWidth) / 2, y: top + stripH / 2 };
  const dotsPath = [-1, 0, 1].flatMap((index) => ellipsePath(index * (BOOK.dotGap + 0) * u, 0, BOOK.dot * u));
  pieces.push(opaqueShape(ctx, { id: "strip:dots", z: 2, path: dotsPath, fill: ctx.onAccent, at: dotsCentre, enter: reveal(ph, 0.56, 0.82), exit: outroSpan(ph, 0.24, 0.44) }));

  const textIn = reveal(ph, 0.62, 1);
  const textOut = outroSpan(ph, 0, 0.4);
  const turns = new Turns(textIn, textOut, lineCount(note, dest));
  const sx1 = rtl ? left + BOOK.stripPadX * u : dotsStart + dotsWidth + BOOK.ctxGap * u;
  const sx2 = rtl ? dotsStart - dotsWidth - BOOK.ctxGap * u : right - BOOK.stripPadX * u;
  pieces.push(...textRun(ctx, { id: "context", z: 2, text: note, x1: sx1, x2: sx2, top: top + stripH / 2 - (ctx.body.capHeight * note.sizePx) / 2, align: "start", fill: ctx.onAccent }, turns.take(note.lines.length), 0));

  // The body: a calendar tile and the destination.
  const bodyTop = top + (BOOK.strip + BOOK.pad) * u;
  const tileCentre = { x: rtl ? right - (BOOK.pad + BOOK.tile / 2) * u : left + (BOOK.pad + BOOK.tile / 2) * u, y: bodyTop + bodyHeight / 2 };
  const tileIn = reveal(ph, 0.44, 0.8);
  const tileOut = outroSpan(ph, 0.16, 0.48);
  const t = (BOOK.tile / 2) * u;
  pieces.push(opaqueShape(ctx, { id: "calendar:tile", z: 1, path: roundedRectPath(-t, -t, 2 * t, 2 * t, BOOK.tileRadius * u), fill: quiet(ctx, ctx.panel, 0.08), at: tileCentre, enter: tileIn, exit: tileOut }));
  pieces.push(opaqueShape(ctx, { id: "calendar", z: 2, path: glyph("calendar", BOOK.cal * u), fill: ctx.accent, at: tileCentre, enter: tileIn, exit: tileOut }));
  const dx1 = rtl ? left + BOOK.pad * u : tileCentre.x + t + BOOK.gap * u;
  const dx2 = rtl ? tileCentre.x - t - BOOK.gap * u : right - BOOK.pad * u;
  pieces.push(...textRun(ctx, { id: "destination", z: 1, text: dest, x1: dx1, x2: dx2, top: bodyTop + (bodyHeight - (dest.height - 0.24 * dest.sizePx)) / 2, align: "start", fill: ctx.ink }, turns.take(dest.lines.length)));

  // The footer button resolves to the completed label.
  const footerH = BOOK.footer * u;
  const press = confirmPress(ph);
  pieces.push(...toggleButton({
    id: "footer",
    z: 1,
    fromMs: input.fromMs,
    toMs: input.toMs,
    centre: { x: centre.x, y: top + height - BOOK.inset * u - footerH / 2 },
    width: width - 2 * BOOK.inset * u,
    height: footerH,
    radius: BOOK.footerRadius * u,
    idle: idleState,
    done: doneState,
    glyphSize: BOOK.check * u,
    gap: 12 * u,
    enter: { move: combine(rise(10 * u), fadeScale(0.96)), beat: reveal(ph, 0.6, 1) },
    exit: { move: fade(), beat: outroSpan(ph, 0, 0.44) },
    fadeIn: reveal(ph, 0.6, 1),
    fadeOut: outroSpan(ph, 0, 0.44),
    press,
    settleRise: 6 * u,
    language: ctx.language,
  }));
  return result(ctx, pieces);
}

// ——— Shop tag hook ———

const SHOP = { minWidth: 320, maxWidth: 620, height: 112, chamfer: 34, radius: 18, hole: 10, holeY: 26, loop: 40, loopWidth: 28, loopStroke: 5, label: 44, labelMin: 26, padX: 40, cardGap: 14, cardPadX: 30, cardPadY: 14, cardRadius: 22, dest: 26, destMin: 19, lineGap: 4, ctx: 20, ctxMin: 16, cardMax: 820, cardMin: 360 } as const;

function shopTagHook(input: GraphicBuildInput): GraphicBuildResult {
  const ctx = context(input, { introMs: MOTION_MS, outroMs: 360 });
  const { u, ph, centre } = ctx;
  const labelMax = (SHOP.maxWidth - 2 * SHOP.padX) * u;
  const idle = block(ctx, ctx.action, ctx.title, SHOP.label, SHOP.labelMin, labelMax);
  const done = block(ctx, ctx.completed, ctx.title, SHOP.label, SHOP.labelMin, labelMax);
  const tagWidth = Math.min(SHOP.maxWidth * u, Math.max(SHOP.minWidth * u, Math.max(idle.width, done.width) + 2 * SHOP.padX * u));
  const cardInner = (SHOP.cardMax - 2 * SHOP.cardPadX) * u;
  const dest = block(ctx, ctx.destination, ctx.body, SHOP.dest, SHOP.destMin, cardInner);
  const note = block(ctx, ctx.detail, ctx.body, SHOP.ctx, SHOP.ctxMin, cardInner);
  const hasCard = dest.lines.length + note.lines.length > 0;
  const both = dest.lines.length > 0 && note.lines.length > 0;
  const cardWidth = Math.min(SHOP.cardMax * u, Math.max(SHOP.cardMin * u, Math.max(dest.width, note.width) + 2 * SHOP.cardPadX * u));
  const cardHeight = dest.height + (both ? SHOP.lineGap * u : 0) + note.height + 2 * SHOP.cardPadY * u;
  const H = SHOP.height * u;
  const loopH = SHOP.loop * u;
  const total = loopH + H + (hasCard ? SHOP.cardGap * u + cardHeight : 0);
  const groupTop = centre.y - total / 2;
  // Every tag piece hangs from this point: it unfurls, swings and flips about it.
  const hang = { x: centre.x, y: groupTop };
  const tagTop = loopH;
  const w = tagWidth / 2;
  const ch = SHOP.chamfer * u;
  const r = SHOP.radius * u;
  const k = 0.5523 * r;
  const bottom = tagTop + H;
  const holeY = tagTop + SHOP.holeY * u;
  const tagPath: PathCmd[] = [
    ["M", -w + ch, tagTop], ["L", w - ch, tagTop], ["L", w, tagTop + ch], ["L", w, bottom - r],
    ["C", w, bottom - r + k, w - r + k, bottom, w - r, bottom], ["L", -w + r, bottom],
    ["C", -w + r - k, bottom, -w, bottom - r + k, -w, bottom - r], ["L", -w, tagTop + ch], ["Z"],
    ...reversedPath(ellipsePath(0, holeY, SHOP.hole * u)),
  ];
  const unfurl = reveal(ph, 0, 0.42);
  const swing = reveal(ph, 0.1, 0.62);
  const press = confirmPress(ph);
  const flip: Beat = { startMs: press.pressMs, durMs: Math.max(2, press.settleMs - press.pressMs) };
  const flipMid = flip.startMs + flip.durMs / 2;
  const lift = outroSpan(ph, 0.45, 0.94);
  const sx: F = [[unfurl.startMs, 0], [end(unfurl), 1, "outBack"], [flip.startMs, 1], [flipMid, 0.02, "in"], [end(flip), 1, "out"], [lift.startMs, 1], [end(lift), 0, "in"]];
  const sy: F = [[unfurl.startMs, 0], [end(unfurl), 1, "outBack"], [lift.startMs, 1], [end(lift), 0, "in"]];
  const geometry: Track = {
    x: [[input.fromMs, hang.x]],
    y: [[unfurl.startMs, hang.y - 30 * u], [end(unfurl), hang.y, "outQuint"], [lift.startMs, hang.y], [end(lift), hang.y - 40 * u, "in"]],
    sx,
    sy,
    rz: [[swing.startMs, -14], [swing.startMs + swing.durMs * 0.45, 6, "out"], [swing.startMs + swing.durMs * 0.78, -2, "inOut"], [end(swing), 0, "inOut"]],
  };
  const pieces: Piece[] = [];
  const ry = (loopH + SHOP.holeY * u) / 2;
  // The string loops over the tag's top edge and through its hole.
  pieces.push({ id: "loop", kind: "shape", z: 4, fromMs: input.fromMs, toMs: input.toMs, track: geometry, path: ellipsePath(0, ry, (SHOP.loopWidth / 2) * u, ry), stroke: { widthPx: SHOP.loopStroke * u, colour: ctx.ink } });
  pieces.push({ id: "tag", kind: "shape", z: 3, fromMs: input.fromMs, toMs: input.toMs, track: geometry, path: tagPath, fill: { colour: ctx.accent } });

  // The label rides the tag; it swaps at the middle of the flip, when the tag is edge on.
  const labelMid = hang.y + (holeY + SHOP.hole * u + bottom) / 2;
  const labelTurn: Turn = { fadeIn: reveal(ph, 0.5, 0.8), fadeOut: outroSpan(ph, 0, 0.4) };
  const label = (text: TextBlock, id: string, fromMs: number, toMs: number, o: F): Piece[] => {
    const line = text.lines[0];
    if (!line) return [];
    const at = lineAnchor(line, "center", hang.x - w, hang.x + w);
    return [blockTextPiece(text, { id, z: 5, fromMs, toMs, text: line.text, fill: ctx.onAccent, anchor: at.anchor, track: { ...geometry, o }, origin: originFor(hang, { x: at.x, y: labelMid + (ctx.title.capHeight * text.sizePx) / 2 }), language: ctx.language })];
  };
  const fadeIn: F = [[labelTurn.fadeIn.startMs, 0], [end(labelTurn.fadeIn), 1]];
  const fadeOut: F = [[labelTurn.fadeOut.startMs, 1], [end(labelTurn.fadeOut), 0]];
  if (done.lines.length > 0) {
    pieces.push(...label(idle, "label:idle", input.fromMs, flipMid, fadeIn));
    pieces.push(...label(done, "label:done", flipMid, input.toMs, fadeOut));
  } else {
    pieces.push(...label(idle, "label:idle", input.fromMs, input.toMs, [...fadeIn, ...fadeOut]));
  }

  if (hasCard) {
    const card = { x: centre.x, y: groupTop + loopH + H + SHOP.cardGap * u + cardHeight / 2 };
    pieces.push(panel({ id: "card", z: 0, fromMs: input.fromMs, toMs: input.toMs, width: cardWidth, height: cardHeight, radius: SHOP.cardRadius * u, fill: ctx.panel, shadow: softShadow(u, 0.2), track: plateTrack(ctx, card, reveal(ph, 0.56, 0.86), outroSpan(ph, 0.4, 0.8), 24) }));
    const turns = new Turns(reveal(ph, 0.76, 1), outroSpan(ph, 0, 0.4), lineCount(dest, note));
    const x1 = card.x - cardWidth / 2 + SHOP.cardPadX * u;
    const x2 = card.x + cardWidth / 2 - SHOP.cardPadX * u;
    const textTop = card.y - cardHeight / 2 + SHOP.cardPadY * u;
    pieces.push(...textRun(ctx, { id: "destination", z: 1, text: dest, x1, x2, top: textTop, align: "center", fill: ctx.ink }, turns.take(dest.lines.length), 4));
    pieces.push(...textRun(ctx, { id: "context", z: 1, text: note, x1, x2, top: textTop + dest.height + (both ? SHOP.lineGap * u : 0), align: "center", fill: ctx.muted }, turns.take(note.lines.length), 4));
  }
  return result(ctx, pieces);
}

// ——— Arrow link pill ———

const LINK = { disc: 124, glyph: 54, padStart: 26, padEnd: 46, label: 46, labelMin: 28, lineGap: 8, ctx: 24, ctxMin: 18, minPill: 440, maxWidth: 860, sub: 80, subPadX: 28, subGlyph: 28, subGap: 12, dest: 28, destMin: 20, subOffset: 70, subTop: 18, travel: 16 } as const;

function arrowLinkPill(input: GraphicBuildInput): GraphicBuildResult {
  const ctx = context(input, { introMs: MOTION_MS, outroMs: 360 });
  const { u, ph, centre } = ctx;
  const D = LINK.disc * u;
  const columnMax = LINK.maxWidth * u - D - (LINK.padStart + LINK.padEnd) * u;
  const idle = block(ctx, ctx.action, ctx.title, LINK.label, LINK.labelMin, columnMax);
  const done = block(ctx, ctx.completed, ctx.title, LINK.label, LINK.labelMin, columnMax);
  const note = block(ctx, ctx.detail, ctx.body, LINK.ctx, LINK.ctxMin, columnMax);
  const pillWidth = Math.min(LINK.maxWidth * u, Math.max(LINK.minPill * u, D + (LINK.padStart + LINK.padEnd) * u + Math.max(idle.width, done.width, note.width)));
  const subMax = LINK.maxWidth * u - LINK.subOffset * u - (2 * LINK.subPadX + LINK.subGlyph + LINK.subGap) * u;
  const dest = block(ctx, ctx.destination, ctx.body, LINK.dest, LINK.destMin, subMax);
  const hasSub = dest.lines.length > 0;
  const subWidth = dest.width + (2 * LINK.subPadX + LINK.subGlyph + LINK.subGap) * u;
  const subH = LINK.sub * u;
  const total = D + (hasSub ? LINK.subTop * u + subH : 0);
  const top = centre.y - total / 2;
  const groupWidth = Math.max(pillWidth, hasSub ? LINK.subOffset * u + subWidth : 0);
  const rtl = isRtl(idle, done, note);
  const side = rtl ? -1 : 1;
  const start = centre.x - (side * groupWidth) / 2;
  const disc = { x: start + (side * D) / 2, y: top + D / 2 };
  const pieces: Piece[] = [];

  const discIn = reveal(ph, 0, 0.34);
  const open = reveal(ph, 0.22, 0.7);
  const collapse = outroSpan(ph, 0.38, 0.74);
  const discOut = outroSpan(ph, 0.72, 0.94);
  const scale = popFrames(discIn, discOut);
  const m = 4 * u;
  const reach: F = [[open.startMs, D / 2 + m], [end(open), pillWidth - D / 2 + m, "outQuint"], [collapse.startMs, pillWidth - D / 2 + m], [end(collapse), D / 2 + m, "inOut"]];
  const negate = (frames: F): F => frames.map(([t, v, e]) => (e ? [t, -v, e] : [t, -v]));
  pieces.push({
    id: "pill",
    kind: "shape",
    z: 0,
    fromMs: input.fromMs,
    toMs: input.toMs,
    track: { x: [[input.fromMs, disc.x]], y: [[input.fromMs, disc.y]], sx: scale, sy: scale },
    clip: { x1: rtl ? negate(reach) : [[input.fromMs, -D / 2 - m]], x2: rtl ? [[input.fromMs, D / 2 + m]] : reach, y1: [[input.fromMs, -D / 2 - m]], y2: [[input.fromMs, D / 2 + m]], radius: D / 2 + m },
    path: roundedRectPath(rtl ? -(pillWidth - D / 2) : -D / 2, -D / 2, pillWidth, D, D / 2),
    fill: { colour: ctx.panel },
  });
  pieces.push(opaqueShape(ctx, { id: "disc", z: 1, path: ellipsePath(0, 0, D / 2), fill: ctx.accent, at: disc, enter: discIn, exit: discOut }));

  // As the intro ends the arrow travels briefly towards the destination pill and springs back.
  const press = confirmPress(ph);
  const swap = swapOf(press);
  const trip: Beat = { startMs: press.pressMs, durMs: Math.max(2, press.settleMs - press.pressMs) };
  const travel = LINK.travel * u;
  pieces.push(opaqueShape(ctx, {
    id: "arrow",
    z: 2,
    path: glyph("arrowRight", LINK.glyph * u, rtl),
    fill: ctx.onAccent,
    at: disc,
    enter: reveal(ph, 0.12, 0.44),
    exit: outroSpan(ph, 0.6, 0.86),
    extra: {
      x: [[trip.startMs, disc.x], [trip.startMs + trip.durMs * 0.4, disc.x + side * travel, "out"], [end(trip), disc.x, "outBack"]],
      y: [[trip.startMs, disc.y], [trip.startMs + trip.durMs * 0.4, disc.y + (hasSub ? travel * 0.5 : 0), "out"], [end(trip), disc.y, "outBack"]],
    },
  }));

  const x1 = rtl ? start - pillWidth + LINK.padEnd * u : disc.x + D / 2 + LINK.padStart * u;
  const x2 = rtl ? disc.x - D / 2 - LINK.padStart * u : start + pillWidth - LINK.padEnd * u;
  const hasNote = note.lines.length > 0;
  const rowHeight = ctx.title.capHeight * Math.max(idle.sizePx, done.sizePx);
  // The label's descent stays clear of the context line (scripts like Arabic reach well below the baseline).
  const descent = 0.26 * Math.max(idle.sizePx, done.sizePx);
  const blockHeight = rowHeight + (hasNote ? descent + LINK.lineGap * u + ctx.body.capHeight * note.sizePx : 0);
  const labelMid = disc.y - blockHeight / 2 + rowHeight / 2;
  const turns = new Turns(reveal(ph, 0.5, 1), outroSpan(ph, 0, 0.36), lineCount([idle, done], note));
  pieces.push(...rollLabel(ctx, { id: "label", z: 1, idle, done, x1, x2, midY: labelMid, align: "start", idleFill: ctx.ink, doneFill: ctx.ink, turn: turns.one(), swap, rise: 0.4 * LINK.label * u }));
  pieces.push(...textRun(ctx, { id: "context", z: 1, text: note, x1, x2, top: labelMid + rowHeight / 2 + descent + LINK.lineGap * u, align: "start", fill: ctx.muted }, turns.take(note.lines.length), 4));

  if (hasSub) {
    // The destination pill slides in from the far side, offset under the main pill: its plate, then its contents.
    const subStart = start + side * LINK.subOffset * u;
    const sub = { x: subStart + (side * subWidth) / 2, y: top + D + LINK.subTop * u + subH / 2 };
    const plateIn = reveal(ph, 0.5, 0.86);
    const plateOut = outroSpan(ph, 0.3, 0.62);
    const plate = moveTrack(sub, { move: slide(side * 40 * u, 0), beat: plateIn }, { move: { ...slide(side * 30 * u, 0), ease: "in", fadeShare: 1 }, beat: plateOut });
    pieces.push({ id: "sub", kind: "shape", z: 0, fromMs: input.fromMs, toMs: input.toMs, track: plate, path: roundedRectPath(-subWidth / 2, -subH / 2, subWidth, subH, subH / 2), fill: { colour: ctx.ink } });
    const glyphAt = { x: subStart + side * (LINK.subPadX + LINK.subGlyph / 2) * u, y: sub.y };
    const contentOut = outroSpan(ph, 0, 0.3);
    pieces.push(opaqueShape(ctx, { id: "sub:link", z: 1, path: linkGlyph(LINK.subGlyph * u, rtl), fill: ctx.accent, at: glyphAt, enter: reveal(ph, 0.8, 1), exit: contentOut }));
    const tx1 = rtl ? sub.x - subWidth / 2 + LINK.subPadX * u : glyphAt.x + (LINK.subGlyph / 2 + LINK.subGap) * u;
    const tx2 = rtl ? glyphAt.x - (LINK.subGlyph / 2 + LINK.subGap) * u : sub.x + subWidth / 2 - LINK.subPadX * u;
    const subTurns = new Turns(reveal(ph, 0.86, 1), contentOut, dest.lines.length);
    pieces.push(...textRun(ctx, { id: "destination", z: 1, text: dest, x1: tx1, x2: tx2, top: sub.y - (ctx.body.capHeight * dest.sizePx) / 2, align: "start", fill: mixColour(ctx.panel, ctx.ink, 0.04) }, subTurns.take(dest.lines.length), 0));
  }
  return result(ctx, pieces);
}

// ——— Press play lesson ———

const PLAY = { height: 160, pad: 24, disc: 112, glyph: 46, gap: 28, eyebrow: 22, eyebrowMin: 16, eyebrowGap: 12, label: 44, labelMin: 26, labelGap: 6, dest: 26, destMin: 18, padEnd: 40, minWidth: 620, maxWidth: 880 } as const;

function pressPlayLesson(input: GraphicBuildInput): GraphicBuildResult {
  const ctx = context(input, { introMs: MOTION_MS, outroMs: 380 });
  const { u, ph, centre } = ctx;
  const columnMax = (PLAY.maxWidth - PLAY.pad - PLAY.disc - PLAY.gap - PLAY.padEnd) * u;
  const eyebrow = block(ctx, ctx.detail, ctx.body, PLAY.eyebrow, PLAY.eyebrowMin, columnMax, 1, 0.06);
  const idle = block(ctx, ctx.action, ctx.title, PLAY.label, PLAY.labelMin, columnMax);
  const done = block(ctx, ctx.completed, ctx.title, PLAY.label, PLAY.labelMin, columnMax);
  const dest = block(ctx, ctx.destination, ctx.body, PLAY.dest, PLAY.destMin, columnMax);
  const width = Math.min(PLAY.maxWidth * u, Math.max(PLAY.minWidth * u, (PLAY.pad + PLAY.disc + PLAY.gap + PLAY.padEnd) * u + Math.max(eyebrow.width, idle.width, done.width, dest.width)));
  const H = PLAY.height * u;
  const rtl = isRtl(idle, done, dest, eyebrow);
  const side = rtl ? -1 : 1;
  const startEdge = centre.x - (side * width) / 2;
  const slot = { x: startEdge + side * (PLAY.pad + PLAY.disc / 2) * u, y: centre.y };
  const pieces: Piece[] = [];

  // The strip pops as a disc at the centre and opens outwards both ways (opaque, through a rounded clip).
  const seed = reveal(ph, 0, 0.3);
  const open = reveal(ph, 0.26, 0.74);
  const close = outroSpan(ph, 0.36, 0.74);
  const vanish = outroSpan(ph, 0.72, 0.94);
  const m = 4 * u;
  const halfOpen: F = [[open.startMs, H / 2 + m], [end(open), width / 2 + m, "outQuint"], [close.startMs, width / 2 + m], [end(close), H / 2 + m, "inOut"]];
  const negate = (frames: F): F => frames.map(([t, v, e]) => (e ? [t, -v, e] : [t, -v]));
  const scale = popFrames(seed, vanish);
  pieces.push({
    id: "strip",
    kind: "shape",
    z: 0,
    fromMs: input.fromMs,
    toMs: input.toMs,
    track: { x: [[input.fromMs, centre.x]], y: [[input.fromMs, centre.y]], sx: scale, sy: scale },
    clip: { x1: negate(halfOpen), x2: halfOpen, y1: [[input.fromMs, -H / 2 - m]], y2: [[input.fromMs, H / 2 + m]], radius: H / 2 + m },
    path: roundedRectPath(-width / 2, -H / 2, width, H, H / 2),
    fill: { colour: ctx.panel },
  });

  // The play disc lands at the centre, rides out to its slot as the strip opens, and back as it closes.
  const press = confirmPress(ph);
  const swap = swapOf(press);
  const discX: F = [[open.startMs, centre.x], [end(open), slot.x, "outQuint"], [close.startMs, slot.x], [end(close), centre.x, "inOut"]];
  const discScale = withPress({ sx: popFrames(reveal(ph, 0.04, 0.36), vanish), sy: popFrames(reveal(ph, 0.04, 0.36), vanish) }, press, 0.9);
  pieces.push(opaqueShape(ctx, { id: "disc", z: 1, path: ellipsePath(0, 0, (PLAY.disc / 2) * u), fill: ctx.accent, at: centre, enter: reveal(ph, 0.04, 0.36), exit: vanish, scale: discScale.sx as F, extra: { x: discX } }));
  const turnIn = reveal(ph, 0.1, 0.46);
  pieces.push(...glyphSwap(ctx, {
    id: "control",
    z: 2,
    at: centre,
    idle: actionGlyph("play", PLAY.glyph * u),
    done: glyph("pause", PLAY.glyph * u),
    idleFill: ctx.onAccent,
    doneFill: ctx.onAccent,
    enter: turnIn,
    swapMs: swap.startMs + swap.durMs * 0.35,
    exit: outroSpan(ph, 0.6, 0.74),
    geometry: { x: discX },
  }));
  // The play triangle turns upright as it lands.
  const play = pieces[pieces.length - 2] as ShapePiece;
  pieces[pieces.length - 2] = { ...play, track: { ...play.track, rz: [[turnIn.startMs, -25 * side], [end(turnIn), 0, "outBack"]] } };

  const x1 = rtl ? startEdge - width + PLAY.padEnd * u : slot.x + (PLAY.disc / 2 + PLAY.gap) * u;
  const x2 = rtl ? slot.x - (PLAY.disc / 2 + PLAY.gap) * u : startEdge + width - PLAY.padEnd * u;
  const hasEyebrow = eyebrow.lines.length > 0;
  const hasDest = dest.lines.length > 0;
  const rowCap = ctx.title.capHeight * Math.max(idle.sizePx, done.sizePx);
  const eyebrowCap = ctx.body.capHeight * eyebrow.sizePx;
  const destCap = ctx.body.capHeight * dest.sizePx;
  const descent = 0.26 * Math.max(idle.sizePx, done.sizePx);
  const columnHeight = (hasEyebrow ? eyebrowCap + PLAY.eyebrowGap * u : 0) + rowCap + (hasDest ? descent + PLAY.labelGap * u + destCap + 0.24 * dest.sizePx : 0);
  const colTop = centre.y - columnHeight / 2;
  const rowMid = colTop + (hasEyebrow ? eyebrowCap + PLAY.eyebrowGap * u : 0) + rowCap / 2;
  const turns = new Turns(reveal(ph, 0.62, 1), outroSpan(ph, 0, 0.36), lineCount(eyebrow, [idle, done], dest));
  pieces.push(...textRun(ctx, { id: "context", z: 1, text: eyebrow, x1, x2, top: colTop, align: "start", fill: ctx.accent }, turns.take(eyebrow.lines.length), 4));
  pieces.push(...rollLabel(ctx, { id: "label", z: 1, idle, done, x1, x2, midY: rowMid, align: "start", idleFill: ctx.ink, doneFill: ctx.ink, turn: turns.one(), swap, rise: 0.4 * PLAY.label * u }));
  pieces.push(...textRun(ctx, { id: "destination", z: 1, text: dest, x1, x2, top: rowMid + rowCap / 2 + descent + PLAY.labelGap * u, align: "start", fill: ctx.muted }, turns.take(dest.lines.length), 4));
  return result(ctx, pieces);
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "action-button-reply-prompt": replyPrompt,
  "action-button-bookmark-reminder": bookmarkReminder,
  "action-button-search-the-guide": searchTheGuide,
  "action-button-learn-more-drawer": learnMoreDrawer,
  "action-button-tap-to-join": tapToJoin,
  "action-button-download-dock": downloadDock,
  "action-button-book-a-slot-window": bookASlotWindow,
  "action-button-shop-tag-hook": shopTagHook,
  "action-button-arrow-link-pill": arrowLinkPill,
  "action-button-press-play-lesson": pressPlayLesson,
};

export const actionButtonProgram: GraphicProgram = {
  family: "action-button",
  build: (input) => (VARIANTS[input.variant] ?? replyPrompt)(input),
};
