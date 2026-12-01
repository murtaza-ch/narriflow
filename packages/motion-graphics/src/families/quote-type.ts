import { type Clip, type Ease, type Frames, type Measure, type PathCmd, type Piece, roundedRectPath, type ShapePiece, type Track } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  avatar,
  type Beat,
  blockTextPiece,
  combine,
  contrastText,
  fade,
  fadeScale,
  type GraphicFace,
  graphicFace,
  introSpan,
  layeredTracks,
  lineAnchor,
  mixColour,
  type Move,
  moveTrack,
  mutedText,
  neutralTrack,
  outroSpan,
  type Phases,
  type PhraseSpan,
  phases,
  phraseSpans,
  pop,
  popOpaque,
  restBox,
  revealClips,
  rise,
  sequentialFades,
  shrink,
  shrinkOpaque,
  sink,
  slide,
  softShadow,
  splitBeat,
  type TextBlock,
  type TextBlockLine,
  textBlock,
} from "../kit";

/**
 * quote-type: a quote, a highlighted phrase and its attribution, arranged through typographic
 * reveals (families.md §17). The highlighted phrase is found in the quote (case and spacing
 * ignored); when it is not there it becomes its own emphasis line. Every variant ends in a small
 * author portrait footer: the avatar slot (initials disc until an upload), the author and the role.
 *
 * - `review-ticket` (S039): an accent block with a quote mark lands, then a horizontal ticket unfolds
 *   out of it holding the quote; a separate portrait pill rises last from its own slot.
 * - `quote-rail` (S042): a narrow accent rail grows down, a flat plate wipes out of it, the quote
 *   follows; an accent author tag and the portrait appear at the plate's far end.
 * - `shadow-endorsement` (S058): a hard, outlined accent slab slides in, then the outlined quote card
 *   slides diagonally onto it; the phrase gets a solid marker; on the way out the card steps down
 *   onto its slab.
 * - `quote-stack` (S067): every quote line is its own stepped strip wiping in from alternating sides;
 *   accent bands wipe across the phrase line after line; an author strip settles under the stack.
 * - `serif-episode-quote` (S068): a wide card, the serif quote in line groups beside a portrait
 *   column, a source line of fixed audio ticks rising last.
 * - `big-word-pull-quote` (S070): the phrase lands large above the complete quote, centred; the
 *   portrait, author and role settle in a compact stacked footer.
 * - `coral-marker-quote` (S071): a left-aligned quote with a broad marker band wiping behind the
 *   phrase; the footer reveals on a tinted tray at the card's base.
 * - `oversized-quote-mark` (S074): one oversized quotation mark lands, a narrow quote card slides out
 *   from behind it; the phrase recolours and the footer rises under a short accent rule.
 * - `underline-the-takeaway` (S078): a centred quote reveals in line groups, then a fine underline
 *   wipes under the phrase as it recolours; a one-line footer follows with a short lift.
 *
 * Stacking (kit/stacking.ts): panels, rails, strips and slabs reveal by clip or scale at full opacity,
 * or fade before anything translucent lands on them; neighbouring text fades in turn; the phrase's
 * recoloured copy is clipped to its span while the original is clipped out of it, and those clips
 * only move while the lines are still and opaque. Only a card that holds every other piece casts a
 * soft shadow. The avatar draws at the top of the graphic's z order and is never clipped.
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1).
 */

const Z = { slab: 0, panel: 1, band: 2, marker: 3, text: 5, overlay: 6, mark: 7, avatar: 20 } as const;
const TIMING = { introMs: 800, outroMs: 360 } as const;

type Pt = { readonly x: number; readonly y: number };
type Rect = { readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number };
type Side = "left" | "right" | "top" | "bottom";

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
  readonly serif: GraphicFace;
  readonly serifBold: GraphicFace;
  readonly body: GraphicFace;
  readonly bodyBold: GraphicFace;
  readonly quote: string;
  readonly phrase: string;
  readonly author: string;
  readonly role: string;
  readonly rtl: boolean;
  readonly language: string | null;
}

const field = (input: GraphicBuildInput, key: string) => input.fields[key]?.text ?? "";
const collapse = (text: string) => text.replace(/\s+/gu, " ").trim();

function context(input: GraphicBuildInput): Ctx {
  const panel = input.colours.panel!;
  const ink = input.colours.text!;
  const quote = field(input, "quote");
  const author = field(input, "author");
  const role = field(input, "role");
  const probe = textBlock({ text: [quote, author, role].find((text) => text.trim() !== "") ?? "", font: graphicFace("Inter"), sizePx: 10, maxWidth: 1e9 }, input.measure);
  return {
    input,
    u: input.u,
    measure: input.measure,
    ph: phases(input.fromMs, input.toMs, TIMING),
    centre: input.centerPx,
    panel,
    ink,
    accent: input.colours.accent!,
    muted: mutedText(ink, panel, 0.42),
    serif: graphicFace(input.fonts.title ?? "DM Serif Display"),
    serifBold: graphicFace(input.fonts.title ?? "DM Serif Display", "bold"),
    body: graphicFace(input.fonts.body ?? "Inter"),
    bodyBold: graphicFace(input.fonts.body ?? "Inter", "bold"),
    quote,
    phrase: collapse(field(input, "highlight")),
    author,
    role,
    rtl: probe.direction === "rtl",
    language: input.language,
  };
}

// ─── Small geometry and motion helpers ──────────────────────────────────────

const still = (x: number, y: number): Track => ({ x: [[0, x]], y: [[0, y]] });
const endOf = (beat: Beat) => beat.startMs + beat.durMs;

function shape(id: string, z: number, c: Ctx, path: PathCmd[], colour: string, track: Track, extra: Partial<ShapePiece> = {}): ShapePiece {
  return { id, kind: "shape", z, fromMs: c.input.fromMs, toMs: c.input.toMs, track, path, fill: { colour }, ...extra };
}

/** A rectangle path centred on (0, 0). */
const rectPath = (width: number, height: number, radius: number): PathCmd[] => roundedRectPath(-width / 2, -height / 2, width, height, Math.min(radius, width / 2, height / 2));

/** Mirror a box about the graphic's centre line for right-to-left layouts. */
const mirrorRect = (c: Ctx, box: Rect): Rect => (c.rtl ? { x1: 2 * c.centre.x - box.x2, y1: box.y1, x2: 2 * c.centre.x - box.x1, y2: box.y2 } : box);
const mirrorX = (c: Ctx, x: number) => (c.rtl ? 2 * c.centre.x - x : x);
/** The reading start side (`left`) mirrored for right-to-left layouts. */
const startSide = (c: Ctx): Side => (c.rtl ? "right" : "left");
const endSide = (c: Ctx): Side => (c.rtl ? "left" : "right");
const midOf = (box: Rect): Pt => ({ x: (box.x1 + box.x2) / 2, y: (box.y1 + box.y2) / 2 });

/**
 * A clip that grows `box` out of its `side` edge over `enter` and, with `exit`, retracts back into
 * that same edge: a panel unfolding from a block and folding away into it. Full opacity throughout.
 */
function growClip(box: Rect, side: Side, enter: Beat, exit: Beat | null, ease: Ease = "outQuint"): Clip {
  const grow = (from: number, to: number): Frames => [
    [enter.startMs, from],
    [endOf(enter), to, ease],
    ...(exit ? ([[exit.startMs, to], [endOf(exit), from, "in"]] as const) : []),
  ];
  const fixed = (value: number): Frames => [[enter.startMs, value]];
  switch (side) {
    case "left":
      return { x1: fixed(box.x1), y1: fixed(box.y1), x2: grow(box.x1, box.x2), y2: fixed(box.y2) };
    case "right":
      return { x1: grow(box.x2, box.x1), y1: fixed(box.y1), x2: fixed(box.x2), y2: fixed(box.y2) };
    case "top":
      return { x1: fixed(box.x1), y1: fixed(box.y1), x2: fixed(box.x2), y2: grow(box.y1, box.y2) };
    case "bottom":
      return { x1: fixed(box.x1), y1: grow(box.y2, box.y1), x2: fixed(box.x2), y2: fixed(box.y2) };
  }
}

/** A clip that wipes `box` in from `side` and, with `exit`, wipes it out towards the opposite side. */
function sweepClip(box: Rect, side: Side, enter: Beat, exit: Beat): Clip {
  const clip: { -readonly [K in keyof Clip]: Clip[K] } = { ...growClip(box, side, enter, null) };
  // The near edge chases the far one out.
  const near = ({ left: "x1", right: "x2", top: "y1", bottom: "y2" } as const)[side];
  const far = ({ x1: "x2", x2: "x1", y1: "y2", y2: "y1" } as const)[near];
  clip[near] = [...clip[near], [exit.startMs, box[near]], [endOf(exit), box[far], "in"]];
  return clip;
}

/** Content's exit: a short sink while it fades (opacity over the whole beat). */
const exitMove = (u: number, dy = 8): Move => combine(sink(dy * u), fade());

/**
 * `count` turns over `fadeIn` and `fadeOut` (`sequentialFades`): entering in order; leaving in
 * reverse (last first) or, with `forward`, in order.
 */
function turns(fadeIn: Beat, fadeOut: Beat, count: number, forward = false): { fadeIn: Beat; fadeOut: Beat }[] {
  const ins = sequentialFades(fadeIn, fadeOut, count);
  if (!forward) return ins;
  const outs = sequentialFades(fadeOut, fadeOut, count).map((turn) => turn.fadeIn);
  return ins.map((turn, index) => ({ fadeIn: turn.fadeIn, fadeOut: outs[index]! }));
}

// ─── Text lines ─────────────────────────────────────────────────────────────

interface PlacedLine {
  readonly line: TextBlockLine;
  readonly index: number;
  readonly left: number;
  readonly baseline: number;
  readonly anchorX: number;
  readonly anchor: "baseline-left" | "baseline-center";
}

function placeLines(block: TextBlock, x1: number, x2: number, top: number, align: "start" | "center" = "start", offsetX: (index: number) => number = () => 0): PlacedLine[] {
  return block.lines.map((line, index) => {
    const at = lineAnchor(line, align, x1 + offsetX(index), x2 + offsetX(index));
    const left = at.anchor === "baseline-center" ? at.x - line.width / 2 : at.x;
    return { line, index, left, baseline: top + line.baseline, anchorX: at.x, anchor: at.anchor };
  });
}

interface LineSet {
  readonly id: string;
  readonly block: TextBlock;
  readonly placed: readonly PlacedLine[];
  readonly colour: string;
  readonly clips?: ReadonlyMap<number, Clip>;
}

/**
 * The lines of several blocks as one reading sequence: each line enters with `move` in its turn of
 * `fadeIn` and leaves in its turn of `fadeOut` (never two neighbours partly transparent at once).
 */
function lineGroup(c: Ctx, sets: readonly LineSet[], fadeIn: Beat, fadeOut: Beat, move: Move, leave: Move, forward = false): Piece[] {
  const lines = sets.flatMap((set) => set.placed.map((at) => ({ set, at })));
  const windows = turns(fadeIn, fadeOut, lines.length, forward);
  return lines.map(({ set, at }, index) => {
    const turn = windows[index]!;
    const clip = set.clips?.get(at.index);
    return {
      ...blockTextPiece(set.block, {
        id: `${set.id}:${at.index}`,
        z: Z.text,
        fromMs: c.input.fromMs,
        toMs: c.input.toMs,
        text: at.line.text,
        fill: set.colour,
        anchor: at.anchor,
        track: moveTrack({ x: at.anchorX, y: at.baseline }, { move, beat: turn.fadeIn }, { move: leave, beat: turn.fadeOut }),
        language: c.language,
      }),
      ...(clip ? { clip } : {}),
    };
  });
}

// ─── Quote, phrase and highlight ────────────────────────────────────────────

interface TextSpec {
  readonly size: number;
  readonly min: number;
  readonly lines: number;
  readonly lineHeight: number;
}

interface QuoteBlocks {
  readonly quote: TextBlock;
  /** The phrase as its own line when it is not in the quote. */
  readonly emphasis: TextBlock;
  /** The phrase's spans in the quote, or null. */
  readonly spans: PhraseSpan[] | null;
}

function quoteBlocks(c: Ctx, maxWidth: number, q: TextSpec, e: TextSpec, o: { quoteFace?: GraphicFace; emphasisFace?: GraphicFace; emphasisWidth?: number } = {}): QuoteBlocks {
  const { u, measure } = c;
  const quote = textBlock({ text: c.quote, font: o.quoteFace ?? c.serif, sizePx: q.size * u, minSizePx: q.min * u, maxWidth, maxLines: q.lines, lineHeight: q.lineHeight }, measure);
  const found = phraseSpans(quote, c.phrase, measure);
  const spans = found.length > 0 ? found : null;
  const emphasis = textBlock(
    { text: spans ? "" : c.phrase, font: o.emphasisFace ?? c.serif, sizePx: e.size * u, minSizePx: e.min * u, maxWidth: o.emphasisWidth ?? maxWidth, maxLines: e.lines, lineHeight: e.lineHeight },
    measure,
  );
  return { quote, emphasis, spans };
}

/** Every line of a block wholly highlighted. */
const wholeLines = (block: TextBlock): PhraseSpan[] => block.lines.map((line, index) => ({ line: index, x1: 0, x2: line.width, text: line.text }));

interface HighlightStyle {
  /**
   * `marker`: a solid plate behind the phrase, glyphs recoloured; `tint`: a broad light band under
   * the glyphs, which keep their colour; `underline`: a bar under it, glyphs recoloured; `ink`:
   * recoloured glyphs only.
   */
  readonly kind: "marker" | "tint" | "underline" | "ink";
  readonly fill: string;
  readonly textColour: string;
}

interface Highlight {
  /** The clip each line's original text needs (keeps it out of the revealed span), by line index. */
  readonly clips: ReadonlyMap<number, Clip>;
  readonly pieces: Piece[];
}

/**
 * A highlight over `spans` of `placed` lines, wiped in from the reading side span after span over
 * `wipe` and wiped out over `unwipe`. The lines must be still and opaque over that whole stretch.
 */
function highlight(c: Ctx, id: string, block: TextBlock, placed: readonly PlacedLine[], spans: readonly PhraseSpan[], style: HighlightStyle, wipe: Beat, unwipe: Beat): Highlight {
  const { u } = c;
  const size = block.sizePx;
  const cap = block.font.capHeight * size;
  const clips = new Map<number, Clip>();
  const pieces: Piece[] = [];
  const beats = splitBeat(wipe, spans.map((span) => span.x2 - span.x1));
  const toMs = endOf(unwipe);
  spans.forEach((span, index) => {
    const at = placed[span.line];
    if (!at) return;
    const side: Side = at.line.direction === "rtl" ? "right" : "left";
    const padX = style.kind === "marker" ? 0.16 * size : style.kind === "tint" ? 0.22 * size : 0.02 * size;
    const x1 = at.left + span.x1 - padX;
    const x2 = at.left + span.x2 + padX;
    const plateBox: Rect = style.kind === "marker"
      ? { x1, x2, y1: at.baseline - cap - 0.2 * size, y2: at.baseline + 0.26 * size }
      : style.kind === "tint"
        ? { x1, x2, y1: at.baseline - cap - 0.26 * size, y2: at.baseline + 0.3 * size }
        : { x1, x2, y1: at.baseline + 0.14 * size, y2: at.baseline + 0.14 * size + Math.max(5 * u, 0.09 * size) };
    const glyphBox: Rect = { x1, x2, y1: at.baseline - cap - 0.34 * size, y2: at.baseline + 0.3 * size };
    const beat = beats[index]!;
    if (style.kind !== "ink") {
      const w = plateBox.x2 - plateBox.x1;
      const h = plateBox.y2 - plateBox.y1;
      const radius = style.kind === "underline" ? h / 2 : style.kind === "tint" ? 4 * u : Math.min(h / 2, 0.16 * size);
      const mid = midOf(plateBox);
      pieces.push({ ...shape(`${id}:plate:${index}`, Z.marker, c, rectPath(w, h, radius), style.fill, still(mid.x, mid.y)), fromMs: beat.startMs, toMs, clip: revealClips(plateBox, side, beat, unwipe).cover });
    }
    if (style.kind === "tint") return;
    const glyphs = revealClips(glyphBox, side, beat, unwipe);
    clips.set(span.line, glyphs.rest);
    pieces.push({
      ...blockTextPiece(block, { id: `${id}:ink:${index}`, z: Z.overlay, fromMs: beat.startMs, toMs, text: at.line.text, fill: style.textColour, anchor: at.anchor, track: still(at.anchorX, at.baseline), language: c.language }),
      clip: glyphs.cover,
    });
  });
  return { clips, pieces };
}

/**
 * The phrase's highlight: on its spans in the quote, or across the whole emphasis line. With the
 * `ink` style an emphasis line is simply drawn in the accent (`emphasisColour`).
 */
function phraseHighlight(c: Ctx, blocks: QuoteBlocks, quotePlaced: readonly PlacedLine[], emphasisPlaced: readonly PlacedLine[], style: HighlightStyle, wipe: Beat, unwipe: Beat) {
  if (blocks.spans) {
    const lit = highlight(c, "phrase", blocks.quote, quotePlaced, blocks.spans, style, wipe, unwipe);
    return { quoteClips: lit.clips, emphasisClips: undefined, pieces: lit.pieces, emphasisColour: c.ink };
  }
  if (style.kind === "ink") return { quoteClips: undefined, emphasisClips: undefined, pieces: [] as Piece[], emphasisColour: style.textColour };
  const lit = highlight(c, "phrase", blocks.emphasis, emphasisPlaced, wholeLines(blocks.emphasis), style, wipe, unwipe);
  return { quoteClips: undefined, emphasisClips: lit.clips, pieces: lit.pieces, emphasisColour: c.ink };
}

/** Quote then emphasis heights, with `gap` between when both show. */
function stackHeight(blocks: QuoteBlocks, gap: number): { quoteTop: number; emphasisTop: number; height: number } {
  const q = blocks.quote.lines.length > 0 ? blocks.quote.height : 0;
  const e = blocks.emphasis.lines.length > 0 ? blocks.emphasis.height : 0;
  const emphasisTop = q > 0 && e > 0 ? q + gap : q;
  return { quoteTop: 0, emphasisTop, height: e > 0 ? emphasisTop + e : q };
}

// ─── Author footer ──────────────────────────────────────────────────────────

interface FooterSpec {
  readonly avatar: number;
  readonly name: number;
  readonly role: number;
  /** Avatar to text (row), or between stacked parts (stack). */
  readonly gap: number;
  readonly layout: "row" | "stack" | "inline";
}

interface Footer {
  readonly spec: FooterSpec;
  readonly d: number;
  readonly name: TextBlock;
  readonly role: TextBlock;
  readonly width: number;
  readonly height: number;
}

const INLINE_SEPARATOR = 14;

function footerLayout(c: Ctx, maxWidth: number, spec: FooterSpec): Footer {
  const { u, measure } = c;
  const d = spec.avatar * u;
  const gap = spec.gap * u;
  const textMax = spec.layout === "stack" ? maxWidth : Math.max(40 * u, maxWidth - d - gap);
  const nameMax = spec.layout === "inline" ? textMax * 0.58 : textMax;
  // A stacked footer sits in a narrow column: its author may take two lines.
  const name = textBlock({ text: c.author, font: c.bodyBold, sizePx: spec.name * u, minSizePx: spec.name * 0.76 * u, maxWidth: nameMax, maxLines: spec.layout === "stack" ? 2 : 1, lineHeight: 1.18 }, measure);
  const roleMax = spec.layout === "inline" ? Math.max(40 * u, textMax - name.width - 2 * INLINE_SEPARATOR * u) : textMax;
  const role = textBlock({ text: c.role, font: c.body, sizePx: spec.role * u, minSizePx: spec.role * 0.8 * u, maxWidth: roleMax }, measure);
  const hasName = name.lines.length > 0;
  const hasRole = role.lines.length > 0;
  const nameCap = hasName ? c.bodyBold.capHeight * name.sizePx + (name.lines.length - 1) * 1.18 * name.sizePx : 0;
  const roleCap = hasRole ? c.body.capHeight * role.sizePx : 0;
  const pairGap = hasName && hasRole ? 0.5 * spec.name * u : 0;
  if (spec.layout === "stack") {
    const textH = nameCap + roleCap + pairGap + (hasName || hasRole ? gap : 0);
    return { spec, d, name, role, width: Math.max(d, name.width, role.width), height: d + textH + 0.24 * spec.role * u };
  }
  const textW = spec.layout === "inline" ? name.width + (hasName && hasRole ? 2 * INLINE_SEPARATOR * u : 0) + role.width : Math.max(name.width, role.width);
  return { spec, d, name, role, width: d + (textW > 0 ? gap + textW : 0), height: d };
}

interface FooterDraw {
  /** Left edge of the footer's box (before mirroring), and its top. */
  readonly x: number;
  readonly top: number;
  readonly fadeIn: Beat;
  readonly fadeOut: Beat;
  readonly avatarFill?: string;
  readonly nameColour?: string;
  readonly roleColour?: string;
  /** Extra lift on entry, u (default 12). */
  readonly lift?: number;
}

/**
 * The footer's pieces: the avatar pops in first (disc, then initials), the author and role follow in
 * turn; on the way out the text leaves first, then the avatar (initials, then disc).
 */
function drawFooter(c: Ctx, f: Footer, o: FooterDraw): Piece[] {
  const { u } = c;
  const gap = f.spec.gap * u;
  const lift = (o.lift ?? 12) * u;
  const part = (beat: Beat, from: number, to: number): Beat => ({ startMs: beat.startMs + beat.durMs * from, durMs: beat.durMs * (to - from) });
  const avatarIn = part(o.fadeIn, 0, 0.55);
  const textIn = part(o.fadeIn, 0.35, 1);
  const textOut = part(o.fadeOut, 0, 0.55);
  const avatarOut = part(o.fadeOut, 0.4, 1);

  const stack = f.spec.layout === "stack";
  const centreX = o.x + f.width / 2;
  const disc: Pt = stack ? { x: mirrorX(c, centreX), y: o.top + f.d / 2 } : { x: mirrorX(c, o.x + f.d / 2), y: o.top + f.d / 2 };
  const geometry = moveTrack(disc, { move: combine(pop(0.4), rise(lift * 0.5)), beat: avatarIn }, { move: shrink(0.8), beat: avatarOut });
  const layered = layeredTracks(geometry, { startMs: avatarIn.startMs, durMs: avatarIn.durMs * 0.7 }, avatarOut);
  const fill = o.avatarFill ?? c.accent;
  const pieces: Piece[] = avatar({
    id: "avatar",
    z: Z.avatar,
    fromMs: c.input.fromMs,
    toMs: c.input.toMs,
    x: disc.x,
    y: disc.y,
    diameter: f.d,
    name: c.author,
    slot: "avatar",
    image: c.input.images.avatar ?? null,
    fill,
    ink: contrastText(fill),
    font: c.bodyBold,
    track: layered.backing,
    inkTrack: layered.foreground,
    language: c.language,
  }, c.measure).pieces;

  const nameLine = f.name.lines[0];
  const roleLine = f.role.lines[0];
  const texts: { id: string; block: TextBlock; line: TextBlockLine; x1: number; x2: number; baseline: number; colour: string; align: "start" | "center" }[] = [];
  const nameColour = o.nameColour ?? c.ink;
  const roleColour = o.roleColour ?? c.muted;
  const nameCap = nameLine ? c.bodyBold.capHeight * f.name.sizePx : 0;
  const roleCap = roleLine ? c.body.capHeight * f.role.sizePx : 0;
  const pairGap = nameLine && roleLine ? 0.5 * f.spec.name * u : 0;
  if (stack) {
    let y = o.top + f.d + gap;
    if (nameLine) {
      for (const [index, line] of f.name.lines.entries()) {
        texts.push({ id: index === 0 ? "author" : `author:${index}`, block: f.name, line, x1: o.x, x2: o.x + f.width, baseline: y + line.baseline, colour: nameColour, align: "center" });
      }
      y += f.name.lines[f.name.lines.length - 1]!.baseline + pairGap;
    }
    if (roleLine) texts.push({ id: "role", block: f.role, line: roleLine, x1: o.x, x2: o.x + f.width, baseline: y + roleCap, colour: roleColour, align: "center" });
  } else if (f.spec.layout === "inline") {
    const baseline = o.top + f.d / 2 + Math.max(nameCap, roleCap) / 2;
    let x = o.x + f.d + gap;
    if (nameLine) {
      texts.push({ id: "author", block: f.name, line: nameLine, x1: x, x2: x + nameLine.width, baseline, colour: nameColour, align: "start" });
      x += nameLine.width + 2 * INLINE_SEPARATOR * u;
    }
    if (roleLine) texts.push({ id: "role", block: f.role, line: roleLine, x1: x, x2: x + roleLine.width, baseline, colour: roleColour, align: "start" });
  } else {
    const height = nameCap + roleCap + pairGap;
    const top = o.top + f.d / 2 - height / 2;
    const x1 = o.x + f.d + gap;
    const x2 = o.x + f.width;
    if (nameLine) texts.push({ id: "author", block: f.name, line: nameLine, x1, x2, baseline: top + nameCap, colour: nameColour, align: "start" });
    if (roleLine) texts.push({ id: "role", block: f.role, line: roleLine, x1, x2, baseline: top + height, colour: roleColour, align: "start" });
  }
  const windows = turns(textIn, textOut, texts.length);
  texts.forEach((text, index) => {
    // Mirror the run's slot, then anchor the line inside it on the footer's reading side.
    const box = mirrorRect(c, { x1: text.x1, y1: 0, x2: text.x2, y2: 0 });
    const slotWidth = text.line.width;
    const x1 = text.align === "center" ? box.x1 : c.rtl ? box.x2 - slotWidth : box.x1;
    const at = lineAnchor(text.line, text.align, x1, text.align === "center" ? box.x2 : x1 + slotWidth);
    const turn = windows[index]!;
    pieces.push(blockTextPiece(text.block, {
      id: text.id,
      z: Z.text,
      fromMs: c.input.fromMs,
      toMs: c.input.toMs,
      text: text.line.text,
      fill: text.colour,
      anchor: at.anchor,
      track: moveTrack({ x: at.x, y: text.baseline }, { move: rise(lift), beat: turn.fadeIn }, { move: exitMove(u, 6), beat: turn.fadeOut }),
      language: c.language,
    }));
  });
  return pieces;
}

// ─── Shared shapes ──────────────────────────────────────────────────────────

/**
 * An opening quotation mark `height` px tall centred on (0, 0): two drops, each a round head with a
 * tapering tail that sweeps up to the right. One path, the drops apart.
 */
export function quoteMarkPath(height: number): PathCmd[] {
  const r = height / 3.6;
  const k = r * 0.5523;
  const drop = (cx: number): PathCmd[] => {
    const cy = height / 2 - r;
    return [
      ["M", cx - r, cy],
      ["C", cx - r, cy - 1.5 * r, cx - 0.35 * r, cy - 2.25 * r, cx + 0.95 * r, cy - 2.6 * r],
      ["L", cx + 1.05 * r, cy - 2.05 * r],
      ["C", cx + 0.35 * r, cy - 1.8 * r, cx - 0.05 * r, cy - 1.4 * r, cx, cy - r],
      ["C", cx + k, cy - r, cx + r, cy - k, cx + r, cy],
      ["C", cx + r, cy + k, cx + k, cy + r, cx, cy + r],
      ["C", cx - k, cy + r, cx - r, cy + k, cx - r, cy],
      ["Z"],
    ];
  };
  const spread = 1.25 * r;
  return [...drop(-spread), ...drop(spread)];
}

/** A card plate centred on `at`, entering with `enter` and leaving with `exit` (opaque before content lands). */
function card(c: Ctx, id: string, at: Pt, width: number, height: number, radius: number, enter: { move: Move; beat: Beat }, exit: { move: Move; beat: Beat }, extra: Partial<ShapePiece> = {}): ShapePiece {
  return shape(id, Z.panel, c, rectPath(width, height, radius), c.panel, moveTrack(at, enter, exit), extra);
}

const lift = (u: number, distance: number): Move => ({ ...combine(rise(distance * u), fadeScale(0.95)), fadeShare: 0.35 });

/** The common exit beats: highlight clips first, then content, then containers. */
function exits(ph: Phases) {
  return {
    unwipe: outroSpan(ph, 0, 0.22),
    content: outroSpan(ph, 0.22, 0.6),
    container: outroSpan(ph, 0.6, 1),
  };
}

const result = (c: Ctx, pieces: Piece[]): GraphicBuildResult => ({ pieces, box: restBox(pieces, c.measure, c.ph, c.centre) });

// ─── Review ticket ──────────────────────────────────────────────────────────

const TICKET = {
  block: { width: 150, minHeight: 160, mark: 64 },
  ticket: { max: 700, min: 420, padX: 44, padY: 40, radius: 22 },
  quote: { size: 44, min: 32, lines: 5, lineHeight: 1.22 },
  emphasis: { size: 40, min: 30, lines: 2, lineHeight: 1.2 },
  emphasisGap: 16,
  pill: { gap: 22, padX: 16, padY: 14, radius: 44 },
  footer: { avatar: 56, name: 28, role: 23, gap: 16, layout: "row" },
} as const;

function reviewTicket(input: GraphicBuildInput): GraphicBuildResult {
  const L = TICKET;
  const c = context(input);
  const { u, ph, centre } = c;
  const blocks = quoteBlocks(c, (L.ticket.max - 2 * L.ticket.padX) * u, L.quote, L.emphasis);
  const stacked = stackHeight(blocks, L.emphasisGap * u);
  const textW = Math.max(blocks.quote.width, blocks.emphasis.width);
  const ticketW = Math.min(L.ticket.max * u, Math.max(L.ticket.min * u, textW + 2 * L.ticket.padX * u));
  const ticketH = Math.max(L.block.minHeight * u, stacked.height + 2 * L.ticket.padY * u);
  const blockW = L.block.width * u;
  const radius = L.ticket.radius * u;
  const totalW = blockW + ticketW - radius;
  const footer = footerLayout(c, totalW - 2 * L.pill.padX * u, L.footer);
  const pillW = footer.width + 2 * L.pill.padX * u;
  const pillH = footer.height + 2 * L.pill.padY * u;
  const totalH = ticketH + L.pill.gap * u + pillH;
  const left = centre.x - totalW / 2;
  const top = centre.y - totalH / 2;
  const ex = exits(ph);

  // The block sits over the ticket's start edge (they overlap by the corner radius), so they read as one.
  const blockBox = mirrorRect(c, { x1: left, y1: top, x2: left + blockW, y2: top + ticketH });
  const ticketBox = mirrorRect(c, { x1: left + blockW - radius, y1: top, x2: left + totalW, y2: top + ticketH });
  const pillBox = mirrorRect(c, { x1: left, y1: top + ticketH + L.pill.gap * u, x2: left + pillW, y2: top + totalH });
  const pieces: Piece[] = [];

  const ticketClip = growClip(ticketBox, startSide(c), introSpan(ph, 0.25, 0.6), outroSpan(ph, 0.55, 0.8));
  pieces.push(shape("ticket", Z.panel, c, rectPath(ticketBox.x2 - ticketBox.x1, ticketH, radius), c.panel, still(midOf(ticketBox).x, midOf(ticketBox).y), { clip: ticketClip }));
  const blockAt = midOf(blockBox);
  pieces.push(shape("block", Z.band, c, rectPath(blockW, ticketH, radius), c.accent, moveTrack(blockAt, { move: popOpaque(0), beat: introSpan(ph, 0, 0.32) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.78, 0.94) })));
  pieces.push(shape("block-mark", Z.mark, c, quoteMarkPath(L.block.mark * u), contrastText(c.accent), moveTrack(blockAt, { move: popOpaque(0), beat: introSpan(ph, 0.18, 0.48) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.6, 0.82) })));

  const textX1 = left + blockW + (L.ticket.padX - L.ticket.radius) * u;
  const col = mirrorRect(c, { x1: textX1, y1: 0, x2: textX1 + ticketW - 2 * L.ticket.padX * u, y2: 0 });
  const textTop = top + (ticketH - stacked.height) / 2;
  const quotePlaced = placeLines(blocks.quote, col.x1, col.x2, textTop + stacked.quoteTop);
  const emphasisPlaced = placeLines(blocks.emphasis, col.x1, col.x2, textTop + stacked.emphasisTop);
  const lit = phraseHighlight(c, blocks, quotePlaced, emphasisPlaced, { kind: "ink", fill: c.accent, textColour: c.accent }, introSpan(ph, 0.8, 1), ex.unwipe);
  pieces.push(...lineGroup(c, [
    { id: "quote", block: blocks.quote, placed: quotePlaced, colour: c.ink, clips: lit.quoteClips },
    { id: "emphasis", block: blocks.emphasis, placed: emphasisPlaced, colour: lit.emphasisColour, clips: lit.emphasisClips },
  ], introSpan(ph, 0.45, 0.8), ex.content, rise(12 * u), exitMove(u)));
  pieces.push(...lit.pieces);

  // The portrait pill rises out of its own slot (a still clip window), opaque all the way.
  const pillAt = midOf(pillBox);
  const rise1 = introSpan(ph, 0.62, 0.9);
  const sink1 = outroSpan(ph, 0.3, 0.55);
  const below = pillAt.y + pillH + 4 * u;
  const pillTrack: Track = { x: [[rise1.startMs, pillAt.x]], y: [[rise1.startMs, below], [endOf(rise1), pillAt.y, "outQuint"], [sink1.startMs, pillAt.y], [endOf(sink1), below, "in"]] };
  const window: Clip = { x1: [[rise1.startMs, pillBox.x1]], y1: [[rise1.startMs, pillBox.y1]], x2: [[rise1.startMs, pillBox.x2]], y2: [[rise1.startMs, pillBox.y2]] };
  pieces.push(shape("pill", Z.panel, c, rectPath(pillW, pillH, L.pill.radius * u), c.panel, pillTrack, { clip: window }));
  pieces.push(...drawFooter(c, footer, { x: left + L.pill.padX * u, top: pillBox.y1 + L.pill.padY * u, fadeIn: introSpan(ph, 0.78, 1), fadeOut: outroSpan(ph, 0, 0.3), lift: 6 }));
  return result(c, pieces);
}

// ─── Quote rail ─────────────────────────────────────────────────────────────

const RAIL = {
  rail: 12,
  mark: { size: 54, gap: 18 },
  plate: { max: 760, min: 420, padX: 40, padY: 34 },
  quote: { size: 48, min: 34, lines: 5, lineHeight: 1.2 },
  emphasis: { size: 42, min: 30, lines: 2, lineHeight: 1.18 },
  emphasisGap: 14,
  tag: { gap: 18, height: 56, padX: 22, avatarGap: 12, name: 26, role: 22, separator: 14 },
} as const;

function quoteRail(input: GraphicBuildInput): GraphicBuildResult {
  const L = RAIL;
  const c = context(input);
  const { u, ph, centre, measure } = c;
  const railW = L.rail * u;
  const blocks = quoteBlocks(c, (L.plate.max - 2 * L.plate.padX) * u, L.quote, L.emphasis);
  const stacked = stackHeight(blocks, L.emphasisGap * u);
  const textW = Math.max(blocks.quote.width, blocks.emphasis.width);
  const plateW = Math.min(L.plate.max * u, Math.max(L.plate.min * u, textW + 2 * L.plate.padX * u));
  const plateH = Math.max(120 * u, stacked.height + 2 * L.plate.padY * u);
  const totalW = railW + plateW;

  // The author tag: an accent pill holding the author and role, the avatar at its start.
  const tagInk = contrastText(c.accent);
  const tagMax = totalW - L.tag.height * u - L.tag.avatarGap * u - 2 * L.tag.padX * u;
  const name = textBlock({ text: c.author, font: c.bodyBold, sizePx: L.tag.name * u, minSizePx: L.tag.name * 0.78 * u, maxWidth: tagMax * 0.6 }, measure);
  const role = textBlock({ text: c.role, font: c.body, sizePx: L.tag.role * u, minSizePx: L.tag.role * 0.8 * u, maxWidth: Math.max(40 * u, tagMax - name.width - 2 * L.tag.separator * u) }, measure);
  const both = name.lines.length > 0 && role.lines.length > 0;
  const tagTextW = name.width + role.width + (both ? 2 * L.tag.separator * u : 0);
  const hasTag = tagTextW > 0;
  const pillW = hasTag ? tagTextW + 2 * L.tag.padX * u : 0;
  const tagH = L.tag.height * u;
  const tagW = tagH + (hasTag ? L.tag.avatarGap * u + pillW : 0);

  const markH = L.mark.size * u;
  const totalH = markH + L.mark.gap * u + plateH + L.tag.gap * u + tagH;
  const left = centre.x - totalW / 2;
  const top = centre.y - totalH / 2;
  const plateTop = top + markH + L.mark.gap * u;
  const ex = exits(ph);
  const pieces: Piece[] = [];

  const railBox = mirrorRect(c, { x1: left, y1: plateTop, x2: left + railW, y2: plateTop + plateH });
  pieces.push(shape("rail", Z.band, c, rectPath(railW, plateH, railW / 2), c.accent, still(midOf(railBox).x, midOf(railBox).y), { clip: growClip(railBox, "top", introSpan(ph, 0, 0.32), outroSpan(ph, 0.78, 0.95)) }));
  const markAt = { x: mirrorX(c, left + markH * 0.62), y: top + markH / 2 };
  pieces.push(shape("mark", Z.mark, c, quoteMarkPath(markH), c.accent, moveTrack(markAt, { move: popOpaque(0), beat: introSpan(ph, 0.18, 0.46) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.6, 0.82) })));
  const plateBox = mirrorRect(c, { x1: left + railW, y1: plateTop, x2: left + totalW, y2: plateTop + plateH });
  pieces.push(shape("plate", Z.panel, c, rectPath(plateW, plateH, 6 * u), c.panel, still(midOf(plateBox).x, midOf(plateBox).y), { clip: growClip(plateBox, startSide(c), introSpan(ph, 0.24, 0.58), outroSpan(ph, 0.6, 0.84)) }));

  const col = mirrorRect(c, { x1: left + railW + L.plate.padX * u, y1: 0, x2: left + totalW - L.plate.padX * u, y2: 0 });
  const textTop = plateTop + (plateH - stacked.height) / 2;
  const quotePlaced = placeLines(blocks.quote, col.x1, col.x2, textTop + stacked.quoteTop);
  const emphasisPlaced = placeLines(blocks.emphasis, col.x1, col.x2, textTop + stacked.emphasisTop);
  const lit = phraseHighlight(c, blocks, quotePlaced, emphasisPlaced, { kind: "ink", fill: c.accent, textColour: c.accent }, introSpan(ph, 0.8, 1), ex.unwipe);
  pieces.push(...lineGroup(c, [
    { id: "quote", block: blocks.quote, placed: quotePlaced, colour: c.ink, clips: lit.quoteClips },
    { id: "emphasis", block: blocks.emphasis, placed: emphasisPlaced, colour: lit.emphasisColour, clips: lit.emphasisClips },
  ], introSpan(ph, 0.42, 0.8), ex.content, slide(c.rtl ? 16 * u : -16 * u, 0), exitMove(u)));
  pieces.push(...lit.pieces);

  // The tag row sits at the plate's far end.
  const tagLeft = left + totalW - tagW;
  const tagTop = plateTop + plateH + L.tag.gap * u;
  // The avatar alone (its initials still follow the author): the tag carries the text.
  const tagFooter = footerLayout({ ...c, author: "", role: "" }, tagH, { avatar: L.tag.height, name: L.tag.name, role: L.tag.role, gap: L.tag.avatarGap, layout: "row" });
  pieces.push(...drawFooter(c, tagFooter, { x: tagLeft, top: tagTop, fadeIn: introSpan(ph, 0.74, 1), fadeOut: outroSpan(ph, 0.2, 0.55) }));
  if (hasTag) {
    const pillBox = mirrorRect(c, { x1: tagLeft + tagH + L.tag.avatarGap * u, y1: tagTop, x2: left + totalW, y2: tagTop + tagH });
    pieces.push(shape("tag", Z.panel, c, rectPath(pillW, tagH, tagH / 2), c.accent, still(midOf(pillBox).x, midOf(pillBox).y), { clip: growClip(pillBox, endSide(c), introSpan(ph, 0.66, 0.92), outroSpan(ph, 0.35, 0.6)) }));
    const runs = [
      ...(name.lines[0] ? [{ id: "author", block: name, line: name.lines[0], colour: tagInk }] : []),
      ...(role.lines[0] ? [{ id: "role", block: role, line: role.lines[0], colour: mixColour(tagInk, c.accent, 0.16) }] : []),
    ];
    const baseline = tagTop + tagH / 2 + Math.max(name.lines[0] ? c.bodyBold.capHeight * name.sizePx : 0, role.lines[0] ? c.body.capHeight * role.sizePx : 0) / 2;
    let x = tagLeft + tagH + L.tag.avatarGap * u + L.tag.padX * u;
    const windows = turns(introSpan(ph, 0.82, 1), outroSpan(ph, 0, 0.35), runs.length);
    runs.forEach((run, index) => {
      const slot = mirrorRect(c, { x1: x, y1: 0, x2: x + run.line.width, y2: 0 });
      x += run.line.width + 2 * L.tag.separator * u;
      const at = lineAnchor(run.line, "start", slot.x1, slot.x2);
      const turn = windows[index]!;
      pieces.push(blockTextPiece(run.block, { id: run.id, z: Z.text, fromMs: input.fromMs, toMs: input.toMs, text: run.line.text, fill: run.colour, anchor: at.anchor, track: moveTrack({ x: at.x, y: baseline }, { move: rise(8 * u), beat: turn.fadeIn }, { move: fade(), beat: turn.fadeOut }), language: c.language }));
    });
  }
  return result(c, pieces);
}

// ─── Shadow endorsement ─────────────────────────────────────────────────────

const SLAB = {
  card: { max: 780, min: 520, padX: 52, padTop: 50, padBottom: 46, radius: 12, outline: 4 },
  offset: 22,
  quote: { size: 52, min: 36, lines: 5, lineHeight: 1.18 },
  emphasis: { size: 46, min: 32, lines: 2, lineHeight: 1.16 },
  emphasisGap: 16,
  footerGap: 38,
  footer: { avatar: 64, name: 30, role: 24, gap: 18, layout: "row" },
} as const;

function shadowEndorsement(input: GraphicBuildInput): GraphicBuildResult {
  const L = SLAB;
  const c = context(input);
  const { u, ph, centre } = c;
  const inner = (L.card.max - 2 * L.card.padX) * u;
  const blocks = quoteBlocks(c, inner, L.quote, L.emphasis, { quoteFace: c.serifBold, emphasisFace: c.serifBold });
  const stacked = stackHeight(blocks, L.emphasisGap * u);
  const footer = footerLayout(c, inner, L.footer);
  const contentH = stacked.height + (stacked.height > 0 ? L.footerGap * u : 0) + footer.height;
  const cardW = Math.min(L.card.max * u, Math.max(L.card.min * u, Math.max(blocks.quote.width, blocks.emphasis.width + 0.32 * L.emphasis.size * u, footer.width) + 2 * L.card.padX * u));
  const cardH = contentH + (L.card.padTop + L.card.padBottom) * u;
  const offset = L.offset * u;
  // The card and its slab together are centred.
  const at = { x: centre.x - offset / 2, y: centre.y - offset / 2 };
  const slabAt = { x: at.x + offset, y: at.y + offset };
  const left = at.x - cardW / 2 + L.card.padX * u;
  const top = at.y - cardH / 2 + L.card.padTop * u;
  const ex = exits(ph);
  const outline = { widthPx: L.card.outline * u, colour: c.ink };
  const pieces: Piece[] = [];

  pieces.push(shape("slab", Z.slab, c, rectPath(cardW, cardH, L.card.radius * u), c.accent, moveTrack(slabAt, { move: slide(-offset, -offset), beat: introSpan(ph, 0, 0.3) }, { move: fade(), beat: outroSpan(ph, 0.8, 1) }), { stroke: outline }));
  // The card slides diagonally onto the slab once the slab is opaque; it leaves by stepping down onto it.
  const cardTrack = moveTrack(at, { move: slide(-2 * offset, -2 * offset), beat: introSpan(ph, 0.2, 0.55) }, { move: { pose: { dx: offset, dy: offset }, ease: "inOut", fadeShare: 0.6 }, beat: outroSpan(ph, 0.5, 0.8) });
  pieces.push(shape("card", Z.panel, c, rectPath(cardW, cardH, L.card.radius * u), c.panel, cardTrack, { stroke: outline }));

  const col = mirrorRect(c, { x1: left, y1: 0, x2: left + cardW - 2 * L.card.padX * u, y2: 0 });
  const pad = 0.16 * blocks.emphasis.sizePx;
  const quotePlaced = placeLines(blocks.quote, col.x1, col.x2, top + stacked.quoteTop);
  const emphasisPlaced = placeLines(blocks.emphasis, col.x1 + pad, col.x2 - pad, top + stacked.emphasisTop);
  const lit = phraseHighlight(c, blocks, quotePlaced, emphasisPlaced, { kind: "marker", fill: c.accent, textColour: contrastText(c.accent) }, introSpan(ph, 0.8, 1), ex.unwipe);
  pieces.push(...lineGroup(c, [
    { id: "quote", block: blocks.quote, placed: quotePlaced, colour: c.ink, clips: lit.quoteClips },
    { id: "emphasis", block: blocks.emphasis, placed: emphasisPlaced, colour: lit.emphasisColour, clips: lit.emphasisClips },
  ], introSpan(ph, 0.5, 0.8), outroSpan(ph, 0.22, 0.5), rise(14 * u), exitMove(u)));
  pieces.push(...lit.pieces);
  const footerTop = top + contentH - footer.height;
  pieces.push(...drawFooter(c, footer, { x: left, top: footerTop, fadeIn: introSpan(ph, 0.68, 1), fadeOut: outroSpan(ph, 0, 0.36) }));
  return result(c, pieces);
}

// ─── Quote stack ────────────────────────────────────────────────────────────

const STACK = {
  maxWidth: 760,
  quote: { size: 50, min: 34, lines: 6, lineHeight: 1.5 },
  emphasis: { size: 50, min: 34, lines: 2, lineHeight: 1.5 },
  strip: { padX: 24, above: 0.3, below: 0.32, radius: 6 },
  indent: 44,
  mark: { size: 50, gap: 16 },
  author: { gap: 18, padX: 18, padY: 12, radius: 8 },
  footer: { avatar: 48, name: 26, role: 21, gap: 14, layout: "inline" },
} as const;

function quoteStack(input: GraphicBuildInput): GraphicBuildResult {
  const L = STACK;
  const c = context(input);
  const { u, ph, centre } = c;
  const indent = L.indent * u;
  const padX = L.strip.padX * u;
  const blocks = quoteBlocks(c, (L.maxWidth - L.indent - 2 * L.strip.padX) * u, L.quote, L.emphasis, { quoteFace: c.serifBold, emphasisFace: c.serifBold });
  const footer = footerLayout(c, (L.maxWidth - 2 * L.author.padX) * u, L.footer);
  const q = blocks.quote;
  const e = blocks.emphasis;
  // Strips: every quote line, then every emphasis line, one under another; odd strips step in.
  type Strip = { set: "quote" | "emphasis"; block: TextBlock; index: number; width: number; offset: number; top: number; height: number };
  const strips: Strip[] = [];
  let y = 0;
  const add = (set: Strip["set"], block: TextBlock) => {
    block.lines.forEach((line, index) => {
      const size = block.sizePx;
      const cap = block.font.capHeight * size;
      const height = cap + (L.strip.above + L.strip.below) * size;
      const n = strips.length;
      strips.push({ set, block, index, width: line.width + 2 * padX, offset: n % 2 === 1 ? indent : 0, top: y, height });
      y += height + (L.quote.lineHeight - 1.24) * size;
    });
  };
  add("quote", q);
  add("emphasis", e);
  const stripsH = strips.length > 0 ? strips[strips.length - 1]!.top + strips[strips.length - 1]!.height : 0;
  const authorW = footer.width + 2 * L.author.padX * u;
  const authorH = footer.height + 2 * L.author.padY * u;
  const markH = L.mark.size * u;
  const groupW = Math.max(authorW, ...strips.map((strip) => strip.offset + strip.width));
  const groupH = markH + L.mark.gap * u + stripsH + (stripsH > 0 ? L.author.gap * u : 0) + authorH;
  const left = centre.x - groupW / 2;
  const top = centre.y - groupH / 2;
  const stripsTop = top + markH + L.mark.gap * u;
  const ex = exits(ph);
  const pieces: Piece[] = [];

  const markAt = { x: mirrorX(c, left + markH * 0.62), y: top + markH / 2 };
  pieces.push(shape("mark", Z.mark, c, quoteMarkPath(markH), c.accent, moveTrack(markAt, { move: popOpaque(0), beat: introSpan(ph, 0, 0.3) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.75, 0.95) })));

  const n = strips.length;
  const placedOf = { quote: [] as PlacedLine[], emphasis: [] as PlacedLine[] };
  strips.forEach((strip, k) => {
    const box = mirrorRect(c, { x1: left + strip.offset, y1: stripsTop + strip.top, x2: left + strip.offset + strip.width, y2: stripsTop + strip.top + strip.height });
    const enterAt = Math.min(0.06 + 0.08 * k, 0.4);
    const leaveAt = Math.min(0.45 + (0.3 * k) / Math.max(1, n), 0.75);
    const side: Side = k % 2 === 0 ? startSide(c) : endSide(c);
    const fill = strip.set === "emphasis" ? c.accent : c.panel;
    pieces.push(shape(`strip:${k}`, Z.panel, c, rectPath(box.x2 - box.x1, strip.height, L.strip.radius * u), fill, still(midOf(box).x, midOf(box).y), { clip: sweepClip(box, side, introSpan(ph, enterAt, enterAt + 0.3), outroSpan(ph, leaveAt, leaveAt + 0.25)) }));
    const line = strip.block.lines[strip.index]!;
    const baseline = box.y1 + strip.block.font.capHeight * strip.block.sizePx + L.strip.above * strip.block.sizePx;
    const at = lineAnchor(line, "start", box.x1 + padX, box.x2 - padX);
    placedOf[strip.set].push({ line, index: strip.index, left: at.x, baseline, anchorX: at.x, anchor: at.anchor });
  });

  const lit = blocks.spans
    ? highlight(c, "phrase", q, placedOf.quote, blocks.spans, { kind: "marker", fill: c.accent, textColour: contrastText(c.accent) }, introSpan(ph, 0.78, 1), ex.unwipe)
    : { clips: new Map<number, Clip>(), pieces: [] as Piece[] };
  pieces.push(...lineGroup(c, [
    { id: "quote", block: q, placed: placedOf.quote, colour: c.ink, clips: lit.clips },
    { id: "emphasis", block: e, placed: placedOf.emphasis, colour: contrastText(c.accent) },
  ], introSpan(ph, 0.24, 0.78), outroSpan(ph, 0.22, 0.45), fade(), fade(), true));
  pieces.push(...lit.pieces);

  const authorBox = mirrorRect(c, { x1: left, y1: top + groupH - authorH, x2: left + authorW, y2: top + groupH });
  pieces.push(shape("author-strip", Z.panel, c, rectPath(authorW, authorH, L.author.radius * u), c.panel, still(midOf(authorBox).x, midOf(authorBox).y), { clip: growClip(authorBox, startSide(c), introSpan(ph, 0.56, 0.84), outroSpan(ph, 0.3, 0.55)) }));
  pieces.push(...drawFooter(c, footer, { x: left + L.author.padX * u, top: authorBox.y1 + L.author.padY * u, fadeIn: introSpan(ph, 0.72, 1), fadeOut: outroSpan(ph, 0, 0.3), lift: 4 }));
  return result(c, pieces);
}

// ─── Serif episode quote ────────────────────────────────────────────────────

const EPISODE = {
  card: { width: 860, radius: 30, padX: 52, padY: 50 },
  column: 210,
  ruleGap: 36,
  quote: { size: 46, min: 32, lines: 6, lineHeight: 1.22 },
  emphasis: { size: 40, min: 30, lines: 2, lineHeight: 1.18 },
  emphasisGap: 14,
  source: { gap: 30, ticks: 14, tick: 6, tickGap: 7, height: 26, textGap: 18, size: 24 },
  footer: { avatar: 104, name: 30, role: 24, gap: 18, layout: "stack" },
} as const;

/** Fixed bar heights of the decorative audio ticks (0..1): a pre-keyframed shape, not an analyser. */
const TICK_HEIGHTS = [0.35, 0.7, 0.5, 1, 0.6, 0.85, 0.4, 0.75, 0.55, 0.95, 0.45, 0.65, 0.3, 0.5] as const;

function serifEpisodeQuote(input: GraphicBuildInput): GraphicBuildResult {
  const L = EPISODE;
  const c = context(input);
  const { u, ph, centre, measure } = c;
  const cardW = L.card.width * u;
  const quoteW = (L.card.width - 2 * L.card.padX - L.column - 2 * L.ruleGap) * u;
  const blocks = quoteBlocks(c, quoteW, L.quote, L.emphasis);
  const stacked = stackHeight(blocks, L.emphasisGap * u);
  const S = L.source;
  const ticksW = (S.ticks * S.tick + (S.ticks - 1) * S.tickGap) * u;
  const source = textBlock({ text: c.role, font: c.body, sizePx: S.size * u, minSizePx: S.size * 0.8 * u, maxWidth: quoteW - ticksW - S.textGap * u }, measure);
  // The portrait column: the avatar over the author (the role is the source line under the quote).
  const portrait = footerLayout({ ...c, role: "" }, L.column * u, L.footer);
  const quoteColH = stacked.height + (stacked.height > 0 ? S.gap * u : 0) + S.height * u;
  const contentH = Math.max(quoteColH, portrait.height);
  const cardH = contentH + 2 * L.card.padY * u;
  const left = centre.x - cardW / 2 + L.card.padX * u;
  const top = centre.y - contentH / 2;
  const ex = exits(ph);
  const pieces: Piece[] = [];

  pieces.push(card(c, "card", centre, cardW, cardH, L.card.radius * u, { move: lift(u, 40), beat: introSpan(ph, 0, 0.45) }, { move: combine(sink(30 * u), fade()), beat: ex.container }, { shadows: [softShadow(u, 0.28)] }));

  const quoteTop = top + (contentH - quoteColH) / 2;
  const col = mirrorRect(c, { x1: left, y1: 0, x2: left + quoteW, y2: 0 });
  const quotePlaced = placeLines(blocks.quote, col.x1, col.x2, quoteTop + stacked.quoteTop);
  const emphasisPlaced = placeLines(blocks.emphasis, col.x1, col.x2, quoteTop + stacked.emphasisTop);
  const lit = phraseHighlight(c, blocks, quotePlaced, emphasisPlaced, { kind: "ink", fill: c.accent, textColour: c.accent }, introSpan(ph, 0.8, 1), ex.unwipe);
  pieces.push(...lineGroup(c, [
    { id: "quote", block: blocks.quote, placed: quotePlaced, colour: c.ink, clips: lit.quoteClips },
    { id: "emphasis", block: blocks.emphasis, placed: emphasisPlaced, colour: lit.emphasisColour, clips: lit.emphasisClips },
  ], introSpan(ph, 0.3, 0.75), ex.content, rise(14 * u), exitMove(u)));
  pieces.push(...lit.pieces);

  // The rule between the columns grows from the top.
  const ruleX = left + quoteW + L.ruleGap * u;
  const ruleBox = mirrorRect(c, { x1: ruleX - u, y1: top, x2: ruleX + u, y2: top + contentH });
  pieces.push(shape("rule", Z.band, c, rectPath(2 * u, contentH, u), neutralTrack(c.panel, c.ink, 0.16), still(midOf(ruleBox).x, midOf(ruleBox).y), { clip: growClip(ruleBox, "top", introSpan(ph, 0.35, 0.7), outroSpan(ph, 0.4, 0.62)) }));

  const columnX = ruleX + L.ruleGap * u;
  pieces.push(...drawFooter(c, portrait, { x: columnX + (L.column * u - portrait.width) / 2, top: top + (contentH - portrait.height) / 2, fadeIn: introSpan(ph, 0.45, 0.85), fadeOut: outroSpan(ph, 0.22, 0.6) }));

  // The source line: fixed audio ticks then the role, rising last.
  const sourceY = quoteTop + quoteColH - (S.height / 2) * u;
  const ticksBox = mirrorRect(c, { x1: left, y1: sourceY - (S.height / 2) * u, x2: left + ticksW, y2: sourceY + (S.height / 2) * u });
  const tickPath: PathCmd[] = TICK_HEIGHTS.slice(0, S.ticks).flatMap((h, index) => {
    const x = -ticksW / 2 + index * (S.tick + S.tickGap) * u;
    const height = Math.max(S.tick, h * S.height) * u;
    return roundedRectPath(x, -height / 2, S.tick * u, height, (S.tick / 2) * u);
  });
  const ticksAt = midOf(ticksBox);
  pieces.push(shape("ticks", Z.band, c, tickPath, c.accent, moveTrack(ticksAt, null, { move: fade(), beat: outroSpan(ph, 0, 0.22) }), { clip: growClip(ticksBox, startSide(c), introSpan(ph, 0.66, 0.94), null) }));
  const sourceLine = source.lines[0];
  if (sourceLine) {
    const slot = mirrorRect(c, { x1: left + ticksW + S.textGap * u, y1: 0, x2: left + quoteW, y2: 0 });
    const at = lineAnchor(sourceLine, "start", slot.x1, slot.x2);
    const baseline = sourceY + (c.body.capHeight * source.sizePx) / 2;
    pieces.push(blockTextPiece(source, { id: "role", z: Z.text, fromMs: input.fromMs, toMs: input.toMs, text: sourceLine.text, fill: c.muted, anchor: at.anchor, track: moveTrack({ x: at.x, y: baseline }, { move: rise(14 * u), beat: introSpan(ph, 0.78, 1) }, { move: fade(), beat: outroSpan(ph, 0, 0.22) }), language: c.language }));
  }
  return result(c, pieces);
}

// ─── Big word pull quote ────────────────────────────────────────────────────

const BIG = {
  card: { max: 820, min: 540, padX: 56, padY: 54, radius: 36 },
  phrase: { size: 96, min: 54, lines: 2, lineHeight: 1.06 },
  quote: { size: 40, min: 30, lines: 5, lineHeight: 1.28 },
  quoteAlone: { size: 52, min: 34, lines: 5, lineHeight: 1.22 },
  quoteMeasure: 600,
  phraseGap: 28,
  footerGap: 38,
  footer: { avatar: 64, name: 28, role: 22, gap: 14, layout: "stack" },
} as const;

function bigWordPullQuote(input: GraphicBuildInput): GraphicBuildResult {
  const L = BIG;
  const c = context(input);
  const { u, ph, centre, measure } = c;
  const inner = (L.card.max - 2 * L.card.padX) * u;
  const phrase = textBlock({ text: c.phrase, font: c.serifBold, sizePx: L.phrase.size * u, minSizePx: L.phrase.min * u, maxWidth: inner, maxLines: L.phrase.lines, lineHeight: L.phrase.lineHeight }, measure);
  const qs = phrase.lines.length > 0 ? L.quote : L.quoteAlone;
  // A narrower measure than the card keeps the centred quote's lines balanced.
  const quote = textBlock({ text: c.quote, font: c.serif, sizePx: qs.size * u, minSizePx: qs.min * u, maxWidth: Math.min(inner, L.quoteMeasure * u), maxLines: qs.lines, lineHeight: qs.lineHeight }, measure);
  const footer = footerLayout(c, inner, L.footer);
  let cursor = 0;
  const phraseTop = 0;
  if (phrase.lines.length > 0) cursor = phrase.height;
  const quoteTop = quote.lines.length > 0 ? cursor + (cursor > 0 ? L.phraseGap * u : 0) : cursor;
  if (quote.lines.length > 0) cursor = quoteTop + quote.height;
  const footerTop = cursor > 0 ? cursor + L.footerGap * u : 0;
  const contentH = footerTop + footer.height;
  const cardW = Math.min(L.card.max * u, Math.max(L.card.min * u, Math.max(phrase.width, quote.width, footer.width) + 2 * L.card.padX * u));
  const cardH = contentH + 2 * L.card.padY * u;
  const top = centre.y - contentH / 2;
  const x1 = centre.x - cardW / 2 + L.card.padX * u;
  const x2 = centre.x + cardW / 2 - L.card.padX * u;
  const ex = exits(ph);
  const pieces: Piece[] = [];

  pieces.push(card(c, "card", centre, cardW, cardH, L.card.radius * u, { move: lift(u, 36), beat: introSpan(ph, 0, 0.4) }, { move: shrink(0.94), beat: ex.container }, { shadows: [softShadow(u, 0.28)] }));

  // The phrase lands line by line, each popping about its own centre with one overshoot.
  const phrasePlaced = placeLines(phrase, x1, x2, top + phraseTop, "center");
  const phraseTurns = turns(introSpan(ph, 0.18, 0.62), outroSpan(ph, 0, 0.3), phrasePlaced.length);
  phrasePlaced.forEach((at, index) => {
    const half = (phrase.font.capHeight * phrase.sizePx) / 2;
    const pivot = { x: at.anchorX, y: at.baseline - half };
    const turn = phraseTurns[index]!;
    pieces.push(blockTextPiece(phrase, {
      id: `phrase:${index}`,
      z: Z.text,
      fromMs: input.fromMs,
      toMs: input.toMs,
      text: at.line.text,
      fill: c.accent,
      anchor: at.anchor,
      origin: { dx: 0, dy: -half },
      track: moveTrack(pivot, { move: pop(0.5), beat: turn.fadeIn }, { move: combine(rise(-12 * u), fade()), beat: turn.fadeOut }),
      language: c.language,
    }));
  });
  const quotePlaced = placeLines(quote, x1, x2, top + quoteTop, "center");
  pieces.push(...lineGroup(c, [{ id: "quote", block: quote, placed: quotePlaced, colour: c.ink }], introSpan(ph, 0.5, 0.86), outroSpan(ph, 0.25, 0.55), rise(12 * u), combine(rise(-10 * u), fade())));
  pieces.push(...drawFooter(c, footer, { x: centre.x - footer.width / 2, top: top + footerTop, fadeIn: introSpan(ph, 0.7, 1), fadeOut: outroSpan(ph, 0.2, 0.6) }));
  return result(c, pieces);
}

// ─── Coral marker quote ─────────────────────────────────────────────────────

const MARKER = {
  card: { max: 800, min: 540, padX: 52, padTop: 52, radius: 28 },
  quote: { size: 52, min: 36, lines: 5, lineHeight: 1.26 },
  emphasis: { size: 48, min: 32, lines: 2, lineHeight: 1.24 },
  emphasisGap: 16,
  tray: { gap: 40, inset: 14, padX: 24, padY: 18, radius: 18 },
  footer: { avatar: 60, name: 29, role: 23, gap: 18, layout: "row" },
} as const;

function coralMarkerQuote(input: GraphicBuildInput): GraphicBuildResult {
  const L = MARKER;
  const c = context(input);
  const { u, ph, centre } = c;
  const inner = (L.card.max - 2 * L.card.padX) * u;
  const blocks = quoteBlocks(c, inner, L.quote, L.emphasis, { emphasisWidth: inner - 0.44 * L.emphasis.size * u });
  const stacked = stackHeight(blocks, L.emphasisGap * u);
  const T = L.tray;
  const footer = footerLayout(c, (L.card.max - 2 * T.inset - 2 * T.padX) * u, L.footer);
  const trayH = footer.height + 2 * T.padY * u;
  const cardW = Math.min(L.card.max * u, Math.max(L.card.min * u, Math.max(blocks.quote.width, blocks.emphasis.width + 0.44 * L.emphasis.size * u) + 2 * L.card.padX * u, footer.width + 2 * (T.inset + T.padX) * u));
  const cardH = L.card.padTop * u + stacked.height + (stacked.height > 0 ? T.gap * u : 0) + trayH + T.inset * u;
  const cardTop = centre.y - cardH / 2;
  const left = centre.x - cardW / 2 + L.card.padX * u;
  const top = cardTop + L.card.padTop * u;
  const ex = exits(ph);
  const pieces: Piece[] = [];

  pieces.push(card(c, "card", centre, cardW, cardH, L.card.radius * u, { move: lift(u, 36), beat: introSpan(ph, 0, 0.4) }, { move: combine(sink(24 * u), fade()), beat: ex.container }, { shadows: [softShadow(u, 0.28)] }));

  const col = mirrorRect(c, { x1: left, y1: 0, x2: left + cardW - 2 * L.card.padX * u, y2: 0 });
  const pad = 0.22 * blocks.emphasis.sizePx;
  const quotePlaced = placeLines(blocks.quote, col.x1, col.x2, top + stacked.quoteTop);
  const emphasisPlaced = placeLines(blocks.emphasis, col.x1 + pad, col.x2 - pad, top + stacked.emphasisTop);
  pieces.push(...lineGroup(c, [
    { id: "quote", block: blocks.quote, placed: quotePlaced, colour: c.ink },
    { id: "emphasis", block: blocks.emphasis, placed: emphasisPlaced, colour: c.ink },
  ], introSpan(ph, 0.22, 0.58), ex.content, rise(12 * u), exitMove(u)));
  // A broad marker band under the glyphs, which keep their colour.
  const lit = phraseHighlight(c, blocks, quotePlaced, emphasisPlaced, { kind: "tint", fill: mixColour(c.accent, c.panel, 0.62), textColour: c.ink }, introSpan(ph, 0.56, 0.84), ex.unwipe);
  pieces.push(...lit.pieces);

  const trayW = cardW - 2 * T.inset * u;
  const trayAt = { x: centre.x, y: cardTop + cardH - T.inset * u - trayH / 2 };
  const tray = mixColour(c.panel, c.accent, 0.1);
  pieces.push(shape("tray", Z.band, c, rectPath(trayW, trayH, T.radius * u), tray, moveTrack(trayAt, { move: fade(), beat: introSpan(ph, 0.55, 0.75) }, { move: fade(), beat: outroSpan(ph, 0.3, 0.48) })));
  // The role is muted against the tray it sits on, not the card.
  pieces.push(...drawFooter(c, footer, { x: centre.x - trayW / 2 + T.padX * u, top: trayAt.y - footer.height / 2, fadeIn: introSpan(ph, 0.75, 1), fadeOut: outroSpan(ph, 0, 0.3), lift: 8, roleColour: mutedText(c.ink, tray, 0.42) }));
  return result(c, pieces);
}

// ─── Oversized quote mark ───────────────────────────────────────────────────

const MARK = {
  /** The mark's height; its column is its drawn width (`quoteMarkPath`: 4.6 radii) plus a gap. */
  mark: { height: 200, gap: 30 },
  card: { max: 560, min: 400, padX: 44, padY: 44, radius: 24 },
  quote: { size: 46, min: 32, lines: 6, lineHeight: 1.2 },
  emphasis: { size: 40, min: 30, lines: 2, lineHeight: 1.18 },
  emphasisGap: 14,
  rule: { width: 48, height: 6, gap: 28 },
  footer: { avatar: 56, name: 27, role: 22, gap: 16, layout: "row" },
} as const;

function oversizedQuoteMark(input: GraphicBuildInput): GraphicBuildResult {
  const L = MARK;
  const c = context(input);
  const { u, ph, centre } = c;
  const inner = (L.card.max - 2 * L.card.padX) * u;
  const blocks = quoteBlocks(c, inner, L.quote, L.emphasis);
  const stacked = stackHeight(blocks, L.emphasisGap * u);
  const footer = footerLayout(c, inner, L.footer);
  const R = L.rule;
  const ruleBlock = (R.gap * 2 + R.height) * u;
  const contentH = stacked.height + (stacked.height > 0 ? ruleBlock : 0) + footer.height;
  const cardW = Math.min(L.card.max * u, Math.max(L.card.min * u, Math.max(blocks.quote.width, blocks.emphasis.width, footer.width) + 2 * L.card.padX * u));
  const cardH = contentH + 2 * L.card.padY * u;
  const markH = L.mark.height * u;
  const markCol = 4.6 * (markH / 3.6) + L.mark.gap * u;
  const totalW = markCol + cardW;
  const totalH = Math.max(cardH, markH);
  const left = centre.x - totalW / 2;
  const top = centre.y - totalH / 2;
  const cardBox = mirrorRect(c, { x1: left + markCol, y1: top, x2: left + totalW, y2: top + cardH });
  const cardAt = midOf(cardBox);
  const ex = exits(ph);
  const pieces: Piece[] = [];

  // The mark lands first; the card slides out from behind it (the mark draws above the card).
  const markAt = { x: mirrorX(c, left + (markCol - L.mark.gap * u) / 2), y: top + markH / 2 };
  pieces.push(shape("mark", Z.mark, c, quoteMarkPath(markH), c.accent, moveTrack(markAt, { move: popOpaque(0), beat: introSpan(ph, 0, 0.4) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.75, 0.95) })));
  const towardMark = c.rtl ? 80 * u : -80 * u;
  pieces.push(card(c, "card", cardAt, cardW, cardH, L.card.radius * u, { move: slide(towardMark, 0), beat: introSpan(ph, 0.16, 0.52) }, { move: combine(slide(towardMark / 2, 0), fade()), beat: outroSpan(ph, 0.5, 0.8) }));

  const textX1 = left + markCol + L.card.padX * u;
  const col = mirrorRect(c, { x1: textX1, y1: 0, x2: textX1 + cardW - 2 * L.card.padX * u, y2: 0 });
  const textTop = top + L.card.padY * u;
  const quotePlaced = placeLines(blocks.quote, col.x1, col.x2, textTop + stacked.quoteTop);
  const emphasisPlaced = placeLines(blocks.emphasis, col.x1, col.x2, textTop + stacked.emphasisTop);
  const lit = phraseHighlight(c, blocks, quotePlaced, emphasisPlaced, { kind: "ink", fill: c.accent, textColour: c.accent }, introSpan(ph, 0.76, 0.96), ex.unwipe);
  pieces.push(...lineGroup(c, [
    { id: "quote", block: blocks.quote, placed: quotePlaced, colour: c.ink, clips: lit.quoteClips },
    { id: "emphasis", block: blocks.emphasis, placed: emphasisPlaced, colour: lit.emphasisColour, clips: lit.emphasisClips },
  ], introSpan(ph, 0.38, 0.74), outroSpan(ph, 0.22, 0.5), rise(14 * u), exitMove(u)));
  pieces.push(...lit.pieces);

  const footerTop = textTop + contentH - footer.height;
  if (stacked.height > 0) {
    const ruleY = textTop + stacked.height + (R.gap + R.height / 2) * u;
    const ruleBox = mirrorRect(c, { x1: textX1, y1: ruleY - (R.height / 2) * u, x2: textX1 + R.width * u, y2: ruleY + (R.height / 2) * u });
    pieces.push(shape("rule", Z.band, c, rectPath(R.width * u, R.height * u, (R.height / 2) * u), c.accent, still(midOf(ruleBox).x, midOf(ruleBox).y), { clip: growClip(ruleBox, startSide(c), introSpan(ph, 0.6, 0.82), outroSpan(ph, 0.3, 0.48)) }));
  }
  pieces.push(...drawFooter(c, footer, { x: textX1, top: footerTop, fadeIn: introSpan(ph, 0.7, 1), fadeOut: outroSpan(ph, 0, 0.3), lift: 16 }));
  return result(c, pieces);
}

// ─── Underline the takeaway ─────────────────────────────────────────────────

const UNDER = {
  card: { max: 820, min: 520, padX: 56, padY: 52, radius: 14 },
  quote: { size: 52, min: 36, lines: 5, lineHeight: 1.3 },
  emphasis: { size: 46, min: 32, lines: 2, lineHeight: 1.26 },
  emphasisGap: 18,
  footerGap: 40,
  footer: { avatar: 52, name: 27, role: 23, gap: 16, layout: "inline" },
} as const;

function underlineTheTakeaway(input: GraphicBuildInput): GraphicBuildResult {
  const L = UNDER;
  const c = context(input);
  const { u, ph, centre } = c;
  const inner = (L.card.max - 2 * L.card.padX) * u;
  const blocks = quoteBlocks(c, inner, L.quote, L.emphasis);
  const stacked = stackHeight(blocks, L.emphasisGap * u);
  const footer = footerLayout(c, inner, L.footer);
  const contentH = stacked.height + (stacked.height > 0 ? L.footerGap * u : 0) + footer.height;
  const cardW = Math.min(L.card.max * u, Math.max(L.card.min * u, Math.max(blocks.quote.width, blocks.emphasis.width, footer.width) + 2 * L.card.padX * u));
  const cardH = contentH + 2 * L.card.padY * u;
  const top = centre.y - contentH / 2;
  const x1 = centre.x - cardW / 2 + L.card.padX * u;
  const x2 = centre.x + cardW / 2 - L.card.padX * u;
  const ex = exits(ph);
  const pieces: Piece[] = [];

  pieces.push(card(c, "card", centre, cardW, cardH, L.card.radius * u, { move: fadeScale(0.96), beat: introSpan(ph, 0, 0.32) }, { move: combine(rise(-20 * u), fade()), beat: ex.container }));

  const quotePlaced = placeLines(blocks.quote, x1, x2, top + stacked.quoteTop, "center");
  const emphasisPlaced = placeLines(blocks.emphasis, x1, x2, top + stacked.emphasisTop, "center");
  const lit = phraseHighlight(c, blocks, quotePlaced, emphasisPlaced, { kind: "underline", fill: c.accent, textColour: c.accent }, introSpan(ph, 0.7, 0.94), ex.unwipe);
  // The quote reveals in phrase groups: its lines in turn, each rising a little.
  pieces.push(...lineGroup(c, [
    { id: "quote", block: blocks.quote, placed: quotePlaced, colour: c.ink, clips: lit.quoteClips },
    { id: "emphasis", block: blocks.emphasis, placed: emphasisPlaced, colour: lit.emphasisColour, clips: lit.emphasisClips },
  ], introSpan(ph, 0.34, 0.66), ex.content, rise(18 * u), combine(rise(-12 * u), fade())));
  pieces.push(...lit.pieces);
  pieces.push(...drawFooter(c, footer, { x: centre.x - footer.width / 2, top: top + contentH - footer.height, fadeIn: introSpan(ph, 0.74, 1), fadeOut: outroSpan(ph, 0.1, 0.5), lift: 18 }));
  return result(c, pieces);
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "quote-type-review-ticket": reviewTicket,
  "quote-type-quote-rail": quoteRail,
  "quote-type-shadow-endorsement": shadowEndorsement,
  "quote-type-quote-stack": quoteStack,
  "quote-type-serif-episode-quote": serifEpisodeQuote,
  "quote-type-big-word-pull-quote": bigWordPullQuote,
  "quote-type-coral-marker-quote": coralMarkerQuote,
  "quote-type-oversized-quote-mark": oversizedQuoteMark,
  "quote-type-underline-the-takeaway": underlineTheTakeaway,
};

export const quoteTypeProgram: GraphicProgram = {
  family: "quote-type",
  build: (input) => (VARIANTS[input.variant] ?? reviewTicket)(input),
};

