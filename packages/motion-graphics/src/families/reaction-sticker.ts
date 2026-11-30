import { ellipsePath, type Frames, type PathCmd, type Piece, polygonPath, roundedRectPath, type ShapePiece, sparklePath, starPath, type Track } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  actionGlyph,
  type Beat,
  blockTextPiece,
  capsulePath,
  combine,
  contrastText,
  type CubicSection,
  drawnPath,
  fade,
  fadeScale,
  flattenCubics,
  type GraphicFace,
  graphicFace,
  icon,
  inTurn,
  introSpan,
  mixColour,
  moveTrack,
  mutedText,
  originFor,
  outroSpan,
  panel,
  type Phases,
  phases,
  popOpaque,
  restBox,
  rise,
  shrink,
  shrinkOpaque,
  sink,
  softShadow,
  type TextBlock,
  textBlock,
  type TextBlockOptions,
  wholeWordBlock,
} from "../kit";

/**
 * reaction-sticker: a labelled reaction drawn as one vector sticker or a bounded icon stream
 * (families.md §41).
 *
 * - `heart-and-like-drift`: twelve heart and thumb badges drift up on swaying paths along the right
 *   of the footer card and come to rest scattered there, smaller the higher they float.
 * - `drawn-reaction-wink`: an outlined sunny face pops in with a small tilt, swaps one eye to a wink
 *   for a beat (three accent rays pop beside it) and settles.
 * - `edge-reaction-stream`: eighteen mixed heart, smile and thumb discs rise through one narrow
 *   column at the card's right edge, top ones first, and rest stacked up it.
 * - `thumb-tap-pop`: a die-cut thumb grows from a small shape, leans upright once, then six stars pop
 *   around it.
 * - `one-word-reaction`: the label snaps into a tilted accent patch on an offset slab under a small
 *   burst; the context enters beneath in a pill and the patch settles once.
 * - `drawn-applause-heart`: a cased line heart draws on in bounded chunks, then three accent rays fan
 *   out above it.
 * - `lightbulb-moment-bolt`: a bolt drops toward the card, which opens sideways to show the label;
 *   two sparks pop beside the bolt's tip.
 * - `raised-eyebrow-eyes`: two outlined eyes pop in under a flat and a raised brow, then their irises
 *   glance sideways.
 * - `surprise-face`: an outlined face pops in, its oval mouth stretches once and three alarm rays grow.
 * - `orbiting-idea-star`: a four-point star spins in inside a dashed tilted orbit; a satellite hops
 *   through four fixed points on the orbit's front.
 * - `nudge-sticker`: a broad die-cut arrow enters diagonally, settles tilted, gets two speed ticks and
 *   nudges once along its direction.
 *
 * Label and context sit below the motif in every variant: on a panel card (the label in the title
 * font, the context in the body font), except the one-word patch, which carries the label itself.
 * The motif moves only by opaque scale, rotation and translation (no fading part ever overlaps the
 * card's shadow), streams are fixed keyed paths with at most eighteen icons, and every motion, the
 * secondary actions included, finishes inside the intro: the reading hold is still. Blank texts
 * remove their card or pill; the motif stays. The layout is centred on the placement from its rest box.
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1); motif coordinates are
 * relative to the motif's centre.
 */

export const REACTION_STICKER_TIMING = { introMs: 780, outroMs: 320 } as const;
/** Most icons a stream draws (families.md §41). */
export const REACTION_STREAM_MAX_ICONS = 18;

/** Fixed reaction motif hues, like the emoji palette (subscribe-cta's smile): motifs, not roles. */
const HEART = "#F43F5E";
const SUN = "#FFC93C";
const GOLD = "#FFB81C";
const CORAL = "#FF7A59";

type Pt = { readonly x: number; readonly y: number };

interface Ctx {
  readonly input: GraphicBuildInput;
  readonly u: number;
  readonly ph: Phases;
  readonly centre: Pt;
  readonly panel: string;
  readonly ink: string;
  readonly accent: string;
  readonly title: GraphicFace;
  readonly body: GraphicFace;
  readonly label: string;
  readonly detail: string;
  /** The motif shrinks away over this outro window, after the copy has gone. */
  readonly motifExit: Beat;
}

function context(input: GraphicBuildInput): Ctx {
  const ph = phases(input.fromMs, input.toMs, REACTION_STICKER_TIMING);
  return {
    input,
    u: input.u,
    ph,
    centre: input.centerPx,
    panel: input.colours.panel!,
    ink: input.colours.text!,
    accent: input.colours.accent!,
    title: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    body: graphicFace(input.fonts.body ?? "Inter"),
    label: input.fields.label?.text ?? "",
    detail: input.fields.detail?.text ?? "",
    motifExit: outroSpan(ph, 0.12, 0.72),
  };
}

// ─── Shared parts ──────────────────────────────────────────────────────────

const end = (beat: Beat): number => beat.startMs + beat.durMs;
/** A motif point in canvas px. */
const at = (c: Ctx, x: number, y: number): Pt => ({ x: c.centre.x + x * c.u, y: c.centre.y + y * c.u });
const still = (c: Ctx, value: number): Frames => [[c.ph.fromMs, value]];
/** The time `fraction` of the way through the intro. */
const introAt = (c: Ctx, fraction: number): number => c.ph.fromMs + c.ph.introMs * fraction;
const rad = (deg: number): number => (deg * Math.PI) / 180;

function shape(c: Ctx, o: { id: string; z: number; path: PathCmd[]; track: Track; fill?: string; stroke?: { width: number; colour: string }; fromMs?: number; toMs?: number; origin?: { dx: number; dy: number } }): ShapePiece {
  return {
    id: o.id,
    kind: "shape",
    z: o.z,
    fromMs: o.fromMs ?? c.ph.fromMs,
    toMs: o.toMs ?? c.ph.toMs,
    track: o.track,
    ...(o.origin ? { origin: o.origin } : {}),
    path: o.path,
    ...(o.fill ? { fill: { colour: o.fill } } : {}),
    ...(o.stroke ? { stroke: { widthPx: o.stroke.width, colour: o.stroke.colour } } : {}),
  };
}

/** Grows opaque from nothing about `pivot` over `enter` (one overshoot) and shrinks back over `exit`. */
const popTrack = (pivot: Pt, enter: Beat, exit: Beat): Track => moveTrack(pivot, { move: popOpaque(0), beat: enter }, { move: shrinkOpaque(), beat: exit });

/** A uniform scale channel: nothing → 1 over `enter` with an overshoot, 1 → nothing over `exit`. */
const scaleFrames = (enter: Beat, exit: Beat): Frames => [[enter.startMs, 0], [end(enter), 1, "outBack"], [exit.startMs, 1], [end(exit), 0, "in"]];

/**
 * A text block on one line, shrinking towards `minSizePx`, when that fits whole; wrapped to `maxLines`
 * only when one line would be cut (no orphaned last word for text that fits a little smaller). The
 * wrapped fallback shrinks further before it splits a spaced-script word (`wholeWordBlock`); scripts
 * written without spaces still wrap between characters.
 */
function fitBlock(c: Ctx, o: Omit<TextBlockOptions, "maxLines"> & { maxLines: number }): TextBlock {
  const single = textBlock({ ...o, maxLines: 1 }, c.input.measure);
  return single.truncated && o.maxLines > 1 ? wholeWordBlock(o, c.input.measure) : single;
}

/**
 * The footer card: the label (title font) over the context (body font), centred under the motif from
 * `top`. The card rises in (or, `open`, opens sideways from its centre) at `enter` of the intro; its
 * lines rise and fade in one after another once it is opaque, and leave before it does.
 */
function footer(c: Ctx, top: number, enter: number, o: { open?: boolean } = {}): Piece[] {
  const { u, ph } = c;
  const maxWidth = 600 * u;
  const label = fitBlock(c, { text: c.label, font: c.title, sizePx: 60 * u, minSizePx: 44 * u, maxWidth, maxLines: 2, lineHeight: 1.08 });
  const detail = fitBlock(c, { text: c.detail, font: c.body, sizePx: 34 * u, minSizePx: 28 * u, maxWidth, maxLines: 2, lineHeight: 1.24 });
  if (label.lines.length === 0 && detail.lines.length === 0) return [];
  const gap = label.lines.length > 0 && detail.lines.length > 0 ? 16 * u : 0;
  const padTop = 42 * u;
  const padBottom = 34 * u;
  const width = Math.max(320 * u, Math.max(label.width, detail.width) + 2 * 52 * u);
  const height = padTop + label.height + gap + detail.height + padBottom;
  const centre = { x: c.centre.x, y: top + height / 2 };
  const cardBeat = introSpan(ph, enter, enter + 0.4);
  const cardExit = { move: shrink(0.94), beat: outroSpan(ph, 0.4, 0.95) };
  const track: Track = o.open
    ? { x: still(c, centre.x), y: still(c, centre.y), sx: [[cardBeat.startMs, 0], [end(cardBeat), 1, "outQuint"], [cardExit.beat.startMs, 1], [end(cardExit.beat), 0.94, "in"]], sy: [[cardBeat.startMs, 1], [cardExit.beat.startMs, 1], [end(cardExit.beat), 0.94, "in"]], o: [[ph.fromMs, 1], [cardExit.beat.startMs, 1], [end(cardExit.beat), 0]] }
    : moveTrack(centre, { move: { ...combine(rise(36 * u), fadeScale(0.94)), fadeShare: 0.35 }, beat: cardBeat }, cardExit);
  const card = panel({ id: "card", z: 0, fromMs: ph.fromMs, toMs: ph.toMs, width, height, radius: 30 * u, fill: c.panel, shadow: softShadow(u, 0.2), track });

  // The lines arrive once the card is opaque (rising: a third of its beat; opening: once it is wide).
  const textStart = enter + (o.open ? 0.3 : 0.18);
  const textBeat = introSpan(ph, Math.min(textStart, 0.8), Math.min(textStart + 0.34, 1));
  const textExit = { move: combine(sink(10 * u), fade()), beat: outroSpan(ph, 0, 0.4) };
  const line = (block: typeof label, index: number, y: number, fill: string, id: string) => blockTextPiece(block, {
    id: `${id}:${index}`,
    z: 1,
    fromMs: ph.fromMs,
    toMs: ph.toMs,
    text: block.lines[index]!.text,
    fill,
    anchor: "baseline-center",
    track: moveTrack({ x: centre.x, y }, { move: rise(14 * u), beat: textBeat }, textExit),
    language: c.input.language,
  });
  const lines = [
    ...label.lines.map((entry, index) => line(label, index, top + padTop + entry.baseline, c.ink, "label")),
    ...detail.lines.map((entry, index) => line(detail, index, top + padTop + label.height + gap + entry.baseline, mutedText(c.ink, c.panel, 0.32), "detail")),
  ];
  // Neighbouring lines' ink boxes can meet: they fade in turn, never partly transparent together.
  return [card, ...inTurn(lines, textBeat, textExit.beat)];
}

const shiftFrames = (frames: Frames | undefined, offset: number): Frames | undefined => frames?.map(([t, value, e]) => (e ? [t, value + offset, e] : [t, value + offset]));

/** The pieces centred on the placement by their rest box, and that box. (No variant uses a canvas-px clip.) */
function finish(c: Ctx, pieces: Piece[]): GraphicBuildResult {
  const box = restBox(pieces, c.input.measure, c.ph, c.centre);
  const dx = c.centre.x - (box.x1 + box.x2) / 2;
  const dy = c.centre.y - (box.y1 + box.y2) / 2;
  const moved = pieces.map((piece) => ({ ...piece, track: { ...piece.track, ...(piece.track.x ? { x: shiftFrames(piece.track.x, dx)! } : {}), ...(piece.track.y ? { y: shiftFrames(piece.track.y, dy)! } : {}) } }) as Piece);
  return { pieces: moved, box: restBox(moved, c.input.measure, c.ph, c.centre) };
}

/** A motif `height` u tall centred on the origin with the footer `gap` u under it. */
function compose(c: Ctx, motif: Piece[], height: number, gap: number, enter: number, o: { open?: boolean } = {}): GraphicBuildResult {
  return finish(c, [...motif, ...footer(c, c.centre.y + (height / 2 + gap) * c.u, enter, o)]);
}

// ─── Reaction discs ────────────────────────────────────────────────────────

type DiscKind = "heart" | "thumb" | "smile";

/** Two eyes and a crescent smile on a face `d` across, centred on (0, 0): one ink path. */
function smilePath(d: number): PathCmd[] {
  const k = d / 150;
  return [
    ...ellipsePath(-24 * k, -16 * k, 8 * k, 12 * k),
    ...ellipsePath(24 * k, -16 * k, 8 * k, 12 * k),
    ["M", -40 * k, 12 * k],
    ["C", -30 * k, 44 * k, 30 * k, 44 * k, 40 * k, 12 * k],
    ["C", 26 * k, 28 * k, -26 * k, 28 * k, -40 * k, 12 * k],
    ["Z"],
  ];
}

/**
 * A reaction disc `d` px across: a panel rim, the coloured disc and its glyph, all fills on `track` at
 * one z (opaque throughout). Fills of one z paint in array order, so a later disc covers an earlier
 * disc's glyph where they meet.
 */
function disc(c: Ctx, o: { id: string; z: number; kind: DiscKind; d: number; track: Track }): ShapePiece[] {
  const fill = o.kind === "heart" ? HEART : o.kind === "thumb" ? c.accent : SUN;
  const glyph = o.kind === "heart" ? icon("heart", o.d * 0.62).body : o.kind === "thumb" ? actionGlyph("thumb", o.d * 0.58) : smilePath(o.d * 0.86);
  return [
    shape(c, { id: `${o.id}:rim`, z: o.z, path: ellipsePath(0, 0, o.d * 0.54), track: o.track, fill: c.panel }),
    shape(c, { id: o.id, z: o.z, path: ellipsePath(0, 0, o.d * 0.47), track: o.track, fill }),
    shape(c, { id: `${o.id}:glyph`, z: o.z, path: glyph, track: o.track, fill: o.kind === "smile" ? c.ink : c.panel }),
  ];
}

/** A disc that rises from `from` to `to` (motif u) on a gentle sway over `beat`, growing in its first third. */
function flight(c: Ctx, from: readonly [number, number], to: readonly [number, number], beat: Beat, exit: Beat): Track {
  const a = at(c, from[0], from[1]);
  const b = at(c, to[0], to[1]);
  const grow = { startMs: beat.startMs, durMs: beat.durMs * 0.34 };
  const scale = scaleFrames(grow, exit);
  return {
    x: [[beat.startMs, a.x], [end(beat), b.x, "inOut"]],
    y: [[beat.startMs, a.y], [end(beat), b.y, "out"]],
    sx: scale,
    sy: scale,
  };
}

// ─── reaction-sticker-heart-and-like-drift ─────────────────────────────────

/** Rest x, y (motif u), diameter and kind, top first. */
const DRIFT: readonly (readonly [number, number, number, DiscKind])[] = [
  [205, -232, 38, "heart"],
  [90, -214, 42, "thumb"],
  [160, -160, 50, "heart"],
  [40, -132, 46, "heart"],
  [232, -96, 54, "thumb"],
  [118, -74, 60, "heart"],
  [20, -18, 56, "thumb"],
  [210, 2, 70, "heart"],
  [100, 52, 66, "heart"],
  [12, 104, 74, "thumb"],
  [222, 116, 82, "thumb"],
  [118, 168, 104, "heart"],
];

function heartAndLikeDrift(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const pieces: Piece[] = [];
  DRIFT.forEach(([x, y, d, kind], index) => {
    // Top badges launch first so all land by the intro's end; each sways in from alternate sides.
    const beat = introSpan(c.ph, index * 0.04, index * 0.04 + 0.52);
    const exit = outroSpan(c.ph, 0.06 + index * 0.025, 0.36 + index * 0.025);
    const sway = index % 2 === 0 ? -46 : 40;
    pieces.push(...disc(c, { id: `badge${index}`, z: 4, kind, d: d * c.u, track: flight(c, [x + sway, 236], [x, y], beat, exit) }));
  });
  return compose(c, pieces, 470, 40, 0.22);
}

// ─── reaction-sticker-edge-reaction-stream ─────────────────────────────────

const STREAM_KINDS: readonly DiscKind[] = ["heart", "thumb", "smile", "heart", "heart", "thumb", "smile", "heart", "thumb", "heart", "smile", "heart", "thumb", "heart", "smile", "heart", "thumb", "heart"];
const STREAM_JITTER: readonly number[] = [0, -40, 34, -22, 40, -34, 16, -42, 36, -14, 40, -32, 22, -40, 30, -18, 36, -28];

function edgeReactionStream(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const pieces: Piece[] = [];
  const count = REACTION_STREAM_MAX_ICONS;
  const column = 170;
  // Index 0 rests lowest and paints last (on top). The column fills from the top: the highest disc launches first.
  for (let index = count - 1; index >= 0; index--) {
    const y = 280 - index * 34;
    const d = 64 - index * 1.6;
    const order = count - 1 - index;
    const beat = introSpan(c.ph, order * 0.03, order * 0.03 + 0.46);
    const exit = outroSpan(c.ph, 0.06 + order * 0.018, 0.34 + order * 0.018);
    const x = column + STREAM_JITTER[index]!;
    pieces.push(...disc(c, { id: `drop${index}`, z: 4, kind: STREAM_KINDS[index]!, d: d * c.u, track: flight(c, [x - STREAM_JITTER[index]! * 0.6, 310], [x, y], beat, exit) }));
  }
  return compose(c, pieces, 640, 40, 0.22);
}

// ─── reaction-sticker-drawn-reaction-wink ──────────────────────────────────

/** An outlined sunny face `r` u in radius on `track`; ink outline. */
function faceDisc(c: Ctx, id: string, r: number, track: Track, z: number): ShapePiece {
  return shape(c, { id, z, path: ellipsePath(0, 0, r * c.u), track, fill: SUN, stroke: { width: 11 * c.u, colour: c.ink } });
}

function drawnReactionWink(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const pieces: Piece[] = [];
  const centre = at(c, 0, 0);
  const enter = introSpan(ph, 0, 0.46);
  const scale = scaleFrames(enter, c.motifExit);
  // Pops in tilted, swings a little past upright and settles.
  const track: Track = { x: still(c, centre.x), y: still(c, centre.y), sx: scale, sy: scale, rz: [[enter.startMs, -16], [end(enter), 4, "out"], [introAt(c, 0.6), 0, "inOut"], [c.motifExit.startMs, 0], [end(c.motifExit), 12, "in"]] };
  pieces.push(faceDisc(c, "face", 150, track, 2));
  const blush = mixColour(HEART, SUN, 0.45);
  pieces.push(shape(c, { id: "cheeks", z: 3, path: [...ellipsePath(-90 * u, 36 * u, 22 * u, 13 * u), ...ellipsePath(90 * u, 36 * u, 22 * u, 13 * u)], track, fill: blush }));
  pieces.push(shape(c, { id: "eye:left", z: 3, path: ellipsePath(-48 * u, -30 * u, 17 * u, 27 * u), track, fill: c.ink }));
  // The right eye swaps to a closed wink for a beat inside the intro, then opens again.
  const winkFrom = introAt(c, 0.56);
  const winkTo = introAt(c, 0.86);
  const open = ellipsePath(48 * u, -30 * u, 17 * u, 27 * u);
  pieces.push(shape(c, { id: "eye:right", z: 3, path: open, track, fill: c.ink, toMs: winkFrom }));
  pieces.push(shape(c, { id: "eye:wink", z: 3, path: [["M", 22 * u, -24 * u], ["C", 34 * u, -48 * u, 62 * u, -48 * u, 74 * u, -24 * u]], track, stroke: { width: 13 * u, colour: c.ink }, fromMs: winkFrom, toMs: winkTo }));
  pieces.push(shape(c, { id: "eye:reopen", z: 3, path: open, track, fill: c.ink, fromMs: winkTo }));
  pieces.push(shape(c, { id: "mouth", z: 3, path: [["M", -72 * u, 22 * u], ["C", -52 * u, 96 * u, 52 * u, 96 * u, 72 * u, 22 * u], ["C", 40 * u, 52 * u, -40 * u, 52 * u, -72 * u, 22 * u], ["Z"]], track, fill: c.ink }));
  // Three accent rays pop beside the winking eye as it closes, each about its own middle.
  [-62, -38, -14].forEach((deg, index) => {
    const mid = at(c, Math.cos(rad(deg)) * 196, Math.sin(rad(deg)) * 196);
    const beat = introSpan(ph, 0.56 + index * 0.06, 0.8 + index * 0.06);
    pieces.push(shape(c, { id: `ray${index}`, z: 1, path: capsulePath(-20 * u, 0, 20 * u, 0, 14 * u), track: { ...popTrack(mid, beat, c.motifExit), rz: still(c, deg) }, fill: c.accent }));
  });
  return compose(c, pieces, 380, 44, 0.3);
}


// ─── reaction-sticker-thumb-tap-pop ────────────────────────────────────────

/** A die-cut sticker: a panel border, an ink rim and the accent face of one silhouette, on one track. */
function dieCut(c: Ctx, id: string, path: PathCmd[], track: Track, z: number, face: string, rim = 16, border = 40): ShapePiece[] {
  return [
    shape(c, { id: `${id}:border`, z, path, track, fill: c.panel, stroke: { width: border * c.u, colour: c.panel } }),
    shape(c, { id: `${id}:rim`, z: z + 1, path, track, fill: c.ink, stroke: { width: rim * c.u, colour: c.ink } }),
    shape(c, { id, z: z + 2, path, track, fill: face }),
  ];
}

function thumbTapPop(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const pieces: Piece[] = [];
  const centre = at(c, 0, 20);
  const enter = introSpan(ph, 0, 0.42);
  const scale = scaleFrames(enter, c.motifExit);
  // Grows tilted back, leans past upright once and settles.
  const lean = introSpan(ph, 0.3, 0.66);
  const track: Track = { x: still(c, centre.x), y: still(c, centre.y), sx: scale, sy: scale, rz: [[enter.startMs, -42], [end(enter), -4, "out"], [lean.startMs + lean.durMs * 0.45, 9, "out"], [end(lean), 0, "inOut"]] };
  pieces.push(...dieCut(c, "thumb", actionGlyph("thumb", 300 * u), track, 2, c.accent));
  // Six stars pop around the thumb's top, one after another.
  const STARS: readonly (readonly [number, number, number])[] = [[-168, -96, 26], [-112, -196, 20], [-20, -232, 30], [92, -214, 22], [176, -122, 28], [196, 6, 18]];
  STARS.forEach(([x, y, r], index) => {
    const beat = introSpan(ph, 0.5 + index * 0.06, 0.7 + index * 0.06);
    const exit = outroSpan(ph, 0.04 + index * 0.02, 0.34 + index * 0.02);
    pieces.push(shape(c, { id: `star${index}`, z: 6, path: starPath(5, r * u, r * 0.48 * u), track: { ...popTrack(at(c, x, y), beat, exit), rz: still(c, (index % 2 === 0 ? -1 : 1) * 12) }, fill: GOLD, stroke: { width: 6 * u, colour: c.ink } }));
  });
  return compose(c, pieces, 440, 40, 0.28);
}

// ─── reaction-sticker-one-word-reaction ────────────────────────────────────

function oneWordReaction(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const pieces: Piece[] = [];
  // A short word stays big; a long one shrinks to fit one line before it wraps.
  const word = fitBlock(c, { text: c.label, font: c.title, sizePx: 128 * u, minSizePx: 72 * u, maxWidth: 620 * u, maxLines: 2, lineHeight: 1.02 });
  const note = fitBlock(c, { text: c.detail, font: c.body, sizePx: 36 * u, minSizePx: 28 * u, maxWidth: 560 * u, maxLines: 2, lineHeight: 1.24 });
  const padX = 48 * u;
  const padY = 34 * u;
  const tilt = -4;
  const slab = 14 * u;
  let y = c.centre.y;
  let patchTop: number | null = null;
  let patchLeft = c.centre.x;

  if (word.lines.length > 0) {
    const textH = word.lines[word.lines.length - 1]!.baseline;
    const width = word.width + 2 * padX;
    const height = textH + 2 * padY;
    const pivot = { x: c.centre.x, y: y + height / 2 };
    patchTop = y;
    patchLeft = pivot.x - width / 2;
    // Snaps in from nothing with one overshoot, then settles once after the context arrives.
    const enter = introSpan(ph, 0, 0.36);
    const settle = introSpan(ph, 0.62, 0.98);
    const scale: Frames = [[enter.startMs, 0], [end(enter), 1, "outBack"], [settle.startMs, 1], [settle.startMs + settle.durMs * 0.4, 1.05, "out"], [end(settle), 1, "inOut"], [c.motifExit.startMs, 1], [end(c.motifExit), 0, "in"]];
    const track: Track = { x: still(c, pivot.x), y: still(c, pivot.y), sx: scale, sy: scale, rz: [[enter.startMs, -12], [end(enter), tilt, "out"]] };
    pieces.push(shape(c, { id: "slab", z: 2, path: roundedRectPath(-width / 2, -height / 2, width, height, 26 * u), track, origin: { dx: -slab, dy: -slab }, fill: c.ink }));
    pieces.push(shape(c, { id: "patch", z: 3, path: roundedRectPath(-width / 2, -height / 2, width, height, 26 * u), track, fill: c.accent }));
    const onAccent = contrastText(c.accent);
    const top = pivot.y - height / 2 + padY;
    word.lines.forEach((line, index) => {
      pieces.push(blockTextPiece(word, { id: `word:${index}`, z: 4, fromMs: ph.fromMs, toMs: ph.toMs, text: line.text, fill: onAccent, anchor: "baseline-center", track, origin: originFor(pivot, { x: pivot.x, y: top + line.baseline }), language: input.language }));
    });
    y += height + slab + 30 * u;
  }

  if (note.lines.length > 0) {
    const textH = note.lines[note.lines.length - 1]!.baseline;
    const width = note.width + 2 * 34 * u;
    const height = textH + 2 * 24 * u;
    const pivot = { x: c.centre.x, y: y + height / 2 };
    patchTop ??= y;
    if (word.lines.length === 0) patchLeft = pivot.x - width / 2;
    const track = popTrack(pivot, introSpan(ph, 0.4, 0.7), outroSpan(ph, 0.04, 0.5));
    pieces.push(panel({ id: "pill", z: 5, fromMs: ph.fromMs, toMs: ph.toMs, width, height, radius: Math.min(height / 2, 30 * u), fill: c.panel, track }));
    const top = pivot.y - textH / 2;
    note.lines.forEach((line, index) => {
      pieces.push(blockTextPiece(note, { id: `detail:${index}`, z: 6, fromMs: ph.fromMs, toMs: ph.toMs, text: line.text, fill: c.ink, anchor: "baseline-center", track, origin: originFor(pivot, { x: pivot.x, y: top + line.baseline }), language: input.language }));
    });
  }

  // A small burst of three ink strokes above the patch's upper-left corner.
  const corner = { x: patchLeft + 18 * u, y: (patchTop ?? c.centre.y) - 18 * u };
  [-150, -118, -86].forEach((deg, index) => {
    const mid = { x: corner.x + Math.cos(rad(deg)) * 46 * u, y: corner.y + Math.sin(rad(deg)) * 46 * u };
    const beat = introSpan(ph, 0.24 + index * 0.05, 0.5 + index * 0.05);
    pieces.push(shape(c, { id: `burst${index}`, z: 1, path: capsulePath(-17 * u, 0, 17 * u, 0, 13 * u), track: { ...popTrack(mid, beat, c.motifExit), rz: still(c, deg) }, fill: c.ink }));
  });
  return finish(c, pieces);
}

// ─── reaction-sticker-drawn-applause-heart ─────────────────────────────────

function drawnApplauseHeart(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const pieces: Piece[] = [];
  const p = (x: number, y: number): [number, number] => {
    const point = at(c, x, y + 30);
    return [point.x, point.y];
  };
  // A closed heart from its bottom tip: up the left lobe, through the top notch, round the right lobe.
  const sections: CubicSection[] = [
    [p(-62, 66), p(-152, 4), p(-152, -64)],
    [p(-152, -122), p(-104, -150), p(-62, -150)],
    [p(-26, -150), p(-6, -128), p(0, -98)],
    [p(6, -128), p(26, -150), p(62, -150)],
    [p(104, -150), p(152, -122), p(152, -64)],
    [p(152, 4), p(62, 66), p(0, 118)],
  ];
  const points = flattenCubics(p(0, 118), sections, 14);
  const draw = introSpan(ph, 0.04, 0.62);
  const conceal = outroSpan(ph, 0.1, 0.7);
  pieces.push(...drawnPath({ id: "casing", z: 2, points, chunks: 24, width: 34 * u, colour: c.ink, reveal: draw, conceal }));
  pieces.push(...drawnPath({ id: "core", z: 3, points, chunks: 24, width: 17 * u, colour: c.panel, reveal: draw, conceal }));
  // Three rays fan out from straight up to their angles about a point over the heart's notch.
  const pivot = at(c, 0, -40);
  const fan = introSpan(ph, 0.6, 0.96);
  [-34, 0, 34].forEach((deg, index) => {
    const scale = scaleFrames({ startMs: fan.startMs, durMs: fan.durMs * 0.7 }, c.motifExit);
    pieces.push(shape(c, {
      id: `ray${index}`,
      z: 1,
      path: capsulePath(0, -168 * u, 0, -214 * u, 17 * u),
      track: { x: still(c, pivot.x), y: still(c, pivot.y), sx: scale, sy: scale, rz: deg === 0 ? still(c, 0) : [[fan.startMs, 0], [end(fan), deg, "outBack"]] },
      fill: c.accent,
    }));
  });
  return compose(c, pieces, 390, 34, 0.32);
}

// ─── reaction-sticker-lightbulb-moment-bolt ────────────────────────────────

const BOLT: readonly (readonly [number, number])[] = [[-22, -150], [64, -150], [22, -44], [86, -44], [-44, 150], [-6, 12], [-64, 12]];

function lightbulbMomentBolt(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const pieces: Piece[] = [];
  const rest = at(c, 0, 0);
  const drop = introSpan(ph, 0, 0.4);
  const grow: Frames = [[drop.startMs, 0], [drop.startMs + drop.durMs * 0.5, 1, "out"], [c.motifExit.startMs, 1], [end(c.motifExit), 0, "in"]];
  // Drops from above with one snap, turning to a small tilt; lifts out on exit.
  const track: Track = {
    x: still(c, rest.x),
    y: [[drop.startMs, rest.y - 220 * u], [end(drop), rest.y, "outBack"], [c.motifExit.startMs, rest.y], [end(c.motifExit), rest.y - 60 * u, "in"]],
    sx: grow,
    sy: grow,
    rz: [[drop.startMs, 14], [end(drop), -6, "outBack"]],
  };
  pieces.push(shape(c, { id: "bolt:border", z: 2, path: polygonPath(BOLT.map(([x, y]) => [x * u, y * u])), track, fill: c.panel, stroke: { width: 36 * u, colour: c.panel } }));
  pieces.push(shape(c, { id: "bolt", z: 3, path: polygonPath(BOLT.map(([x, y]) => [x * u, y * u])), track, fill: SUN, stroke: { width: 11 * u, colour: c.ink } }));
  // Two sparks pop beside the bolt's tip once the label is open.
  [[-122, 96, 34], [92, 120, 26]].forEach(([x, y, r], index) => {
    const beat = introSpan(ph, 0.72 + index * 0.06, Math.min(1, 0.92 + index * 0.06));
    pieces.push(shape(c, { id: `spark${index}`, z: 4, path: sparklePath(r! * u, 0, 0, 0.3), track: popTrack(at(c, x!, y!), beat, c.motifExit), fill: c.accent, stroke: { width: 5 * u, colour: c.ink } }));
  });
  return compose(c, pieces, 340, 26, 0.3, { open: true });
}

// ─── reaction-sticker-raised-eyebrow-eyes ──────────────────────────────────

function raisedEyebrowEyes(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const pieces: Piece[] = [];
  const glance = introSpan(ph, 0.62, 0.9);
  [-1, 1].forEach((side, index) => {
    const eye = at(c, side * 110, 30);
    const enter = introSpan(ph, index * 0.12, 0.4 + index * 0.12);
    const track = popTrack(eye, enter, c.motifExit);
    pieces.push(shape(c, { id: `eye${index}`, z: 2, path: ellipsePath(0, 0, 86 * u, 64 * u), track, fill: c.panel, stroke: { width: 11 * u, colour: c.ink } }));
    // The iris rides the eye's pop, then glances sideways (to the right) and stays.
    const iris: Track = { ...track, x: [[enter.startMs, eye.x], [glance.startMs, eye.x], [end(glance), eye.x + 28 * u, "inOut"]] };
    pieces.push(shape(c, { id: `iris${index}`, z: 3, path: ellipsePath(0, 0, 35 * u), track: iris, fill: c.accent }));
    pieces.push(shape(c, { id: `pupil${index}`, z: 4, path: ellipsePath(0, 0, 17 * u), track: iris, fill: c.ink }));
    pieces.push(shape(c, { id: `glint${index}`, z: 5, path: ellipsePath(-11 * u, -12 * u, 7 * u), track: iris, fill: c.panel }));
  });
  // Brows drop in and turn into place: the left one flat, the right one raised and tilted.
  const BROWS: readonly (readonly [number, number, number, number])[] = [[-110, -76, -4, 0.28], [118, -116, -16, 0.4]];
  BROWS.forEach(([x, y, deg, start], index) => {
    const beat = introSpan(ph, start, start + 0.32);
    const pivot = at(c, x, y);
    const track = moveTrack(pivot, { move: { pose: { dy: -40 * u, scale: 0, opacity: 1 }, ease: "outBack", fadeShare: 1 }, beat }, { move: shrinkOpaque(), beat: c.motifExit });
    pieces.push(shape(c, { id: `brow${index}`, z: 6, path: capsulePath(-66 * u, 0, 66 * u, 0, 22 * u), track: { ...track, rz: [[beat.startMs, deg + (index === 1 ? 18 : 10)], [end(beat), deg, "outBack"]] }, fill: c.ink }));
  });
  return compose(c, pieces, 300, 44, 0.28);
}

// ─── reaction-sticker-surprise-face ────────────────────────────────────────

function surpriseFace(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const pieces: Piece[] = [];
  const centre = at(c, 0, 20);
  const enter = introSpan(ph, 0, 0.42);
  const track = popTrack(centre, enter, c.motifExit);
  pieces.push(faceDisc(c, "face", 150, track, 2));
  pieces.push(shape(c, { id: "eyes", z: 3, path: [...ellipsePath(-52 * u, -32 * u, 18 * u, 27 * u), ...ellipsePath(52 * u, -32 * u, 18 * u, 27 * u)], track, fill: c.ink }));
  pieces.push(shape(c, { id: "brows", z: 3, path: [["M", -82 * u, -84 * u], ["C", -70 * u, -106 * u, -40 * u, -108 * u, -26 * u, -92 * u]], track, stroke: { width: 11 * u, colour: c.ink } }));
  pieces.push(shape(c, { id: "brows:right", z: 3, path: [["M", 82 * u, -84 * u], ["C", 70 * u, -106 * u, 40 * u, -108 * u, 26 * u, -92 * u]], track, stroke: { width: 11 * u, colour: c.ink } }));
  // The mouth opens after the face lands, stretches once and settles; it fades before the face shrinks.
  const mouth = at(c, 0, 72);
  const open = introSpan(ph, 0.4, 0.92);
  const mouthExit = outroSpan(ph, 0, 0.22);
  pieces.push(shape(c, {
    id: "mouth",
    z: 4,
    path: ellipsePath(0, 0, 28 * u, 34 * u),
    track: {
      x: still(c, mouth.x),
      y: still(c, mouth.y),
      sx: [[open.startMs, 0], [open.startMs + open.durMs * 0.35, 1, "outBack"]],
      sy: [[open.startMs, 0], [open.startMs + open.durMs * 0.35, 1, "outBack"], [open.startMs + open.durMs * 0.65, 1.32, "out"], [end(open), 1, "inOut"]],
      o: [[mouthExit.startMs, 1], [end(mouthExit), 0]],
    },
    fill: c.ink,
  }));
  // Three alarm rays grow outward from just over the head.
  [-128, -90, -52].forEach((deg, index) => {
    const base = at(c, Math.cos(rad(deg)) * 178, 20 + Math.sin(rad(deg)) * 178);
    const beat = introSpan(ph, 0.56 + index * 0.06, 0.82 + index * 0.06);
    pieces.push(shape(c, { id: `ray${index}`, z: 1, path: capsulePath(0, 0, 46 * u, 0, 16 * u), track: { ...popTrack(base, beat, c.motifExit), rz: still(c, deg) }, fill: c.accent }));
  });
  return compose(c, pieces, 420, 40, 0.3);
}

// ─── reaction-sticker-orbiting-idea-star ───────────────────────────────────

const ORBIT = { rx: 236, ry: 72, tilt: -14 } as const;

function orbitPoint(c: Ctx, deg: number): [number, number] {
  const x = Math.cos(rad(deg)) * ORBIT.rx;
  const y = Math.sin(rad(deg)) * ORBIT.ry;
  const t = rad(ORBIT.tilt);
  const point = at(c, x * Math.cos(t) - y * Math.sin(t), x * Math.sin(t) + y * Math.cos(t));
  return [point.x, point.y];
}

function orbitingIdeaStar(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const pieces: Piece[] = [];
  const centre = at(c, 0, 0);
  const enter = introSpan(ph, 0, 0.42);
  const scale = scaleFrames(enter, c.motifExit);
  const track: Track = { x: still(c, centre.x), y: still(c, centre.y), sx: scale, sy: scale, rz: [[enter.startMs, -90], [end(enter), 0, "out"]] };
  pieces.push(...dieCut(c, "star", sparklePath(126 * u, 0, 0, 0.3), track, 4, c.accent, 12, 32));
  // The orbit: a dashed tilted ellipse, cased, drawn dash by dash from its back.
  const points = Array.from({ length: 97 }, (_, index) => orbitPoint(c, 180 + (index * 360) / 96));
  const draw = introSpan(ph, 0.16, 0.64);
  const conceal = outroSpan(ph, 0.08, 0.6);
  pieces.push(...drawnPath({ id: "orbitcase", z: 1, points, chunks: 20, width: 20 * u, colour: c.ink, reveal: draw, conceal, gapShare: 0.42 }));
  pieces.push(...drawnPath({ id: "orbit", z: 2, points, chunks: 20, width: 9 * u, colour: c.panel, reveal: draw, conceal, gapShare: 0.42 }));
  // The satellite pops at the orbit's left front, then hops through three more fixed points to rest clear of the star's right arm.
  const stops = [150, 110, 70, 30].map((deg) => orbitPoint(c, deg));
  const hop = (index: number) => introAt(c, 0.58 + index * 0.14);
  const pop = introSpan(ph, 0.5, 0.62);
  const satellite: Track = {
    x: stops.map(([x], index): Frames[number] => (index === 0 ? [pop.startMs, x] : [hop(index), x, "inOut"])),
    y: stops.map(([, y], index): Frames[number] => (index === 0 ? [pop.startMs, y] : [hop(index), y, "inOut"])),
    sx: scaleFrames(pop, c.motifExit),
    sy: scaleFrames(pop, c.motifExit),
  };
  pieces.push(shape(c, { id: "satellite", z: 8, path: ellipsePath(0, 0, 24 * u), track: satellite, fill: CORAL, stroke: { width: 7 * u, colour: c.ink } }));
  return compose(c, pieces, 300, 50, 0.3);
}

// ─── reaction-sticker-nudge-sticker ────────────────────────────────────────

const ARROW: readonly (readonly [number, number])[] = [[-150, -36], [26, -36], [26, -96], [154, 0], [26, 96], [26, 36], [-150, 36]];

function nudgeSticker(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const pieces: Piece[] = [];
  const tilt = -14;
  const rest = at(c, 20, 0);
  const enter = introSpan(ph, 0, 0.44);
  const nudge = introSpan(ph, 0.66, 0.98);
  const scale = scaleFrames({ startMs: enter.startMs, durMs: enter.durMs * 0.7 }, c.motifExit);
  // Enters from the lower left along a diagonal, then nudges once forward along its direction and back.
  const dir = { x: Math.cos(rad(tilt)), y: Math.sin(rad(tilt)) };
  const along = (base: number, axis: number, from: number): Frames => [
    [enter.startMs, base + from],
    [end(enter), base, "outQuint"],
    [nudge.startMs, base],
    [nudge.startMs + nudge.durMs * 0.42, base + axis * 30 * u, "out"],
    [end(nudge), base, "inOut"],
  ];
  const track: Track = { x: along(rest.x, dir.x, -190 * u), y: along(rest.y, dir.y, 150 * u), sx: scale, sy: scale, rz: [[enter.startMs, -34], [end(enter), tilt, "outBack"]] };
  pieces.push(...dieCut(c, "arrow", polygonPath(ARROW.map(([x, y]) => [x * u, y * u])), track, 4, c.accent, 18, 44));
  // Two speed ticks pop behind the tail, turned with the arrow.
  [[-212, -40], [-232, 26]].forEach(([x, y], index) => {
    const t = rad(tilt);
    const local = { x: x! * Math.cos(t) - y! * Math.sin(t), y: x! * Math.sin(t) + y! * Math.cos(t) };
    const beat = introSpan(ph, 0.46 + index * 0.08, 0.68 + index * 0.08);
    pieces.push(shape(c, { id: `tick${index}`, z: 2, path: capsulePath(-26 * u, 0, 26 * u, 0, 14 * u), track: { ...popTrack(at(c, 20 + local.x, local.y), beat, outroSpan(ph, 0.02, 0.4)), rz: still(c, tilt) }, fill: c.ink }));
  });
  return compose(c, pieces, 330, 40, 0.28);
}

// ─── Program ───────────────────────────────────────────────────────────────

const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "reaction-sticker-heart-and-like-drift": heartAndLikeDrift,
  "reaction-sticker-drawn-reaction-wink": drawnReactionWink,
  "reaction-sticker-edge-reaction-stream": edgeReactionStream,
  "reaction-sticker-thumb-tap-pop": thumbTapPop,
  "reaction-sticker-one-word-reaction": oneWordReaction,
  "reaction-sticker-drawn-applause-heart": drawnApplauseHeart,
  "reaction-sticker-lightbulb-moment-bolt": lightbulbMomentBolt,
  "reaction-sticker-raised-eyebrow-eyes": raisedEyebrowEyes,
  "reaction-sticker-surprise-face": surpriseFace,
  "reaction-sticker-orbiting-idea-star": orbitingIdeaStar,
  "reaction-sticker-nudge-sticker": nudgeSticker,
};

export const reactionStickerProgram: GraphicProgram = {
  family: "reaction-sticker",
  build(input) {
    const variant = VARIANTS[input.variant] ?? heartAndLikeDrift;
    return variant(input);
  },
};
