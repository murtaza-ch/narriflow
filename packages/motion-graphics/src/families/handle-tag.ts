import { type Clip, type Ease, ellipsePath, type Frames, type PathCmd, type Piece, polygonPath, roundedRectPath, type ShapePiece, type Track } from "@narriflow/caption-scene";
import { captionTextDirection, type ResolvedGraphicField } from "@narriflow/validators";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  type Beat,
  blockTextPiece,
  contrastText,
  drawableText,
  fadeFrames,
  fadeScale,
  type GraphicFace,
  graphicFace,
  icon,
  inTurn,
  introSpan,
  lineAnchor,
  mixColour,
  moveTrack,
  mutedText,
  originFor,
  outroSpan,
  type Phases,
  phases,
  type PlatformMark,
  platformMark,
  popOpaque,
  restBox,
  reversedPath,
  rise,
  sequentialFades,
  shrink,
  shrinkOpaque,
  sink,
  slide,
  type TextBlock,
  textBlock,
  wipeClip,
} from "../kit";

/**
 * handle-tag: where to find an account, up to three of them (families.md §30). Every variant draws
 * the first filled account as its hero, then the action, then any further filled account as a
 * compact row (the directory lists every account in its card). A known platform name selects its
 * vector mark; any other name draws its first letter, and no name an "@", so an unknown platform
 * still reads. The platform name itself always renders as text.
 *
 * - `handle-ribbon`: a platform disc pops, a handle ribbon extends from behind it while a ring
 *   expands once around the disc; the handle slides the last few units into place.
 * - `handle-tab-snap`: a square tile snaps in, a narrow hard-cornered tab opens horizontally from
 *   its edge and the handle wipes in through the tab.
 * - `split-colour-handle`: a platform compartment and an account bar slide towards each other
 *   inside one window, a narrow divider settles at their join; on exit both flatten to a line.
 * - `handle-square-tile`: a platform square opens vertically from a line, the handle capsule
 *   widens beneath it into a stacked identity tile.
 * - `account-directory`: an action header slides in, the card extends down from it, and each row's
 *   compartment pops before its handle label extends beside it.
 * - `link-in-bio-capsule`: a capsule grows out of a chain disc, the action wipes in above the
 *   handle and its platform; an arrow lands at the far end.
 * - `handle-thought`: a hand-drawn thought bubble pops and its outline draws in two halves around
 *   the platform and handle, its trailing dots follow and the action note rises beneath.
 * - `find-my-handle`: a search bar opens from its centre around the handle, the magnifier and the
 *   action button reveal at opposite ends.
 * - `clear-follow-chip`: an outlined chip extends from a platform disc, the handle slides into its
 *   centre and the action resolves beneath.
 *
 * Every track settles by the intro's end; the reading hold is still. Layout in design units (1 u =
 * 1 px on a 1080-wide 9:16 canvas at scale 1); placed at 68% height, every layout stays under 480 u
 * tall and 860 u wide with all three accounts. Right-to-left handles mirror the layouts; marks and
 * arrows stay upright.
 *
 * Stacking (`stacking.ts`): plates, discs, tiles and marks are opaque and enter by scale, clip or
 * translation inside a clip; only text (and the ribbon's ring, which is gone before any text fades)
 * is ever partly transparent, and neighbouring lines fade in turn.
 */

type Point = { readonly x: number; readonly y: number };
type Rect = { readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number };

/** The family's one timing: 700 ms intro (one secondary action included), 320 ms outro. */
export const HANDLE_TAG_TIMING = { introMs: 700, outroMs: 320 } as const;
/** The last exits end this far into the outro, so nothing is left on the graphic's final frame. */
const LAST = 0.94;

// ─── Accounts ──────────────────────────────────────────────────────────────

export interface HandleAccount {
  readonly slot: 1 | 2 | 3;
  readonly platform: string;
  readonly handle: string;
  /** The vector mark the platform name selects; null draws the name's first letter (or "@"). */
  readonly mark: PlatformMark | null;
}

const PLATFORM_NAMES: Readonly<Record<string, PlatformMark>> = {
  instagram: "instagram",
  insta: "instagram",
  ig: "instagram",
  youtube: "youtube",
  yt: "youtube",
  x: "x",
  twitter: "x",
  xtwitter: "x",
  twitterx: "x",
  tiktok: "tiktok",
  linkedin: "linkedin",
  google: "google",
};

/** The mark a typed platform name selects: case, spaces and punctuation ignored ("You Tube", "X (Twitter)"). */
export function platformMarkOf(platform: string): PlatformMark | null {
  const key = platform.normalize("NFKD").toLowerCase().replace(/[^a-z]/g, "");
  return Object.hasOwn(PLATFORM_NAMES, key) ? PLATFORM_NAMES[key]! : null;
}

/** The filled account pairs in slot order; a pair collapses only when both its slots are empty. */
export function handleAccounts(fields: Readonly<Record<string, ResolvedGraphicField>>): HandleAccount[] {
  const accounts: HandleAccount[] = [];
  for (const slot of [1, 2, 3] as const) {
    const platform = drawableText(fields[`account${slot}Platform`]?.text ?? "").trim();
    const handle = drawableText(fields[`account${slot}Handle`]?.text ?? "").trim();
    if (platform === "" && handle === "") continue;
    accounts.push({ slot, platform, handle, mark: platformMarkOf(platform) });
  }
  return accounts;
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
/** What stands in for an unknown platform's mark: its first letter, or "@" with no name. */
export const markLetter = (platform: string): string => ([...graphemes.segment(platform)][0]?.segment ?? "@").toLocaleUpperCase();

// ─── Context and small helpers ─────────────────────────────────────────────

interface Ctx {
  readonly input: GraphicBuildInput;
  readonly u: number;
  readonly ph: Phases;
  readonly centre: Point;
  readonly panel: string;
  readonly ink: string;
  readonly accent: string;
  readonly muted: string;
  readonly onAccent: string;
  /** A second plate on the panel (action chip, directory compartments). */
  readonly plate2: string;
  readonly title: GraphicFace;
  readonly body: GraphicFace;
  readonly accounts: readonly HandleAccount[];
  /** The hero account: the first filled one (an empty stand-in when none is). */
  readonly primary: HandleAccount;
  readonly extras: readonly HandleAccount[];
  readonly action: string;
  readonly rtl: boolean;
}

function context(input: GraphicBuildInput): Ctx {
  const panel = input.colours.panel!;
  const ink = input.colours.text!;
  const accent = input.colours.accent!;
  const accounts = handleAccounts(input.fields);
  const primary = accounts[0] ?? { slot: 1, platform: "", handle: "", mark: null };
  const action = drawableText(input.fields.action?.text ?? "").trim();
  const lead = primary.handle || primary.platform || action;
  return {
    input,
    u: input.u,
    ph: phases(input.fromMs, input.toMs, HANDLE_TAG_TIMING),
    centre: input.centerPx,
    panel,
    ink,
    accent,
    muted: mutedText(ink, panel, 0.4),
    onAccent: contrastText(accent),
    plate2: mixColour(panel, ink, 0.13),
    title: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    body: graphicFace(input.fonts.body ?? "Inter"),
    accounts,
    primary,
    extras: accounts.slice(1),
    action,
    rtl: lead !== "" && captionTextDirection(lead) === "rtl",
  };
}

const endOf = (beat: Beat) => beat.startMs + beat.durMs;
const inSpan = (ctx: Ctx, from: number, to: number): Beat => introSpan(ctx.ph, from, Math.min(1, to));
const outSpan = (ctx: Ctx, from: number, to: number): Beat => outroSpan(ctx.ph, from, to);

const block = (ctx: Ctx, text: string, font: GraphicFace, size: number, min: number, maxWidth: number, letterSpacingEm = 0): TextBlock =>
  textBlock({ text, font, sizePx: size * ctx.u, minSizePx: min * ctx.u, maxWidth: Math.max(1, maxWidth), maxLines: 1, letterSpacingEm }, ctx.input.measure);

/** x of the point `offset` in from the box's start edge (its right edge when the layout mirrors). */
const xAt = (ctx: Ctx, box: Rect, offset: number) => (ctx.rtl ? box.x2 - offset : box.x1 + offset);
/** The span `[from, to]` measured in from the start edge, as canvas `x1 < x2`. */
const spanAt = (ctx: Ctx, box: Rect, from: number, to: number) => (ctx.rtl ? { x1: box.x2 - to, x2: box.x2 - from } : { x1: box.x1 + from, x2: box.x1 + to });
const midOf = (span: { x1: number; x2: number }) => (span.x1 + span.x2) / 2;
const mirrored = (path: readonly PathCmd[]): PathCmd[] =>
  path.map((command): PathCmd => {
    switch (command[0]) {
      case "Z": return command;
      case "C": return ["C", -command[1], command[2], -command[3], command[4], -command[5], command[6]];
      default: return [command[0], -command[1], command[2]];
    }
  });
/** A start-to-end drawing, mirrored when the layout is. */
const facing = (ctx: Ctx, path: PathCmd[]) => (ctx.rtl ? mirrored(path) : path);
const still = (at: Point, t: number): Track => ({ x: [[t, at.x]], y: [[t, at.y]] });

/** Opaque throughout: grows from nothing with one overshoot, shrinks back to nothing. */
const popTrack = (pivot: Point, enter: Beat, exit: Beat): Track => moveTrack(pivot, { move: popOpaque(0), beat: enter }, { move: shrinkOpaque(), beat: exit });

/** A scale channel that opens 0 → 1 over `enter` and closes 1 → 0 over `exit`. */
const openFrames = (enter: Beat, exit: Beat, ease: Ease = "outQuint"): Frames => [
  [enter.startMs, 0],
  [endOf(enter), 1, ease],
  [exit.startMs, 1],
  [endOf(exit), 0, "in"],
];

function shape(ctx: Ctx, id: string, z: number, path: PathCmd[], colour: string, track: Track, extra: { clip?: Clip; origin?: { dx: number; dy: number }; stroke?: ShapePiece["stroke"]; window?: Beat; hollow?: boolean } = {}): ShapePiece {
  const { input } = ctx;
  return {
    id,
    kind: "shape",
    z,
    fromMs: extra.window?.startMs ?? input.fromMs,
    toMs: extra.window ? endOf(extra.window) : input.toMs,
    track,
    ...(extra.origin ? { origin: extra.origin } : {}),
    ...(extra.clip ? { clip: extra.clip } : {}),
    path,
    ...(extra.hollow ? {} : { fill: { colour } }),
    ...(extra.stroke ? { stroke: extra.stroke } : {}),
  };
}

type Side = "left" | "right" | "top" | "centre-x";

/**
 * A clip over `box` whose moving edge (or edges, `centre-x`) opens from `from` over `enter` and
 * closes back to it over `exit`. With `rounded`, the clip is a rounded rectangle relative to the
 * piece's (still) pivot, so the leading edge is round like the plate it reveals. With `collapse`,
 * the exit closes onto the fixed edge instead of `from`, so no sliver of the plate is left around a disc.
 */
function growClip(box: Rect, side: Side, enter: Beat, exit: Beat, options: { from?: number; collapse?: boolean; rounded?: { pivot: Point; radius: number } } = {}): Clip {
  const dx = options.rounded?.pivot.x ?? 0;
  const dy = options.rounded?.pivot.y ?? 0;
  const moving = (from: number, to: number, back = from): Frames => [[enter.startMs, from], [endOf(enter), to, "outQuint"], [exit.startMs, to], [endOf(exit), back, "inOut"]];
  const fixed = (value: number): Frames => [[enter.startMs, value]];
  const x1 = box.x1 - dx;
  const x2 = box.x2 - dx;
  const y1 = box.y1 - dy;
  const y2 = box.y2 - dy;
  const radius = options.rounded ? { radius: options.rounded.radius } : {};
  switch (side) {
    case "left": return { x1: fixed(x1), y1: fixed(y1), x2: moving((options.from ?? box.x1) - dx, x2, options.collapse ? x1 : undefined), y2: fixed(y2), ...radius };
    case "right": return { x1: moving((options.from ?? box.x2) - dx, x1, options.collapse ? x2 : undefined), y1: fixed(y1), x2: fixed(x2), y2: fixed(y2), ...radius };
    case "top": return { x1: fixed(x1), y1: fixed(y1), x2: fixed(x2), y2: moving((options.from ?? box.y1) - dy, y2), ...radius };
    case "centre-x": {
      const mid = (options.from ?? (box.x1 + box.x2) / 2) - dx;
      return { x1: moving(mid, x1), y1: fixed(y1), x2: moving(mid, x2), y2: fixed(y2), ...radius };
    }
  }
}

const grow = (ctx: Ctx): "left" | "right" => (ctx.rtl ? "right" : "left");
const grown = (rect: Rect, by: number): Rect => ({ x1: rect.x1 - by, y1: rect.y1 - by, x2: rect.x2 + by, y2: rect.y2 + by });

/** An account's mark (or letter) centred on `pivot`, `size` px, riding `track` (a track about `pivot`). */
function glyph(ctx: Ctx, account: HandleAccount, id: string, z: number, pivot: Point, size: number, ink: string, track: Track, clip?: Clip): Piece {
  const { input } = ctx;
  if (account.mark) return shape(ctx, id, z, platformMark(account.mark, size), ink, track, clip ? { clip } : {});
  const letter = block(ctx, markLetter(account.platform), ctx.title, (size * 0.86) / ctx.u, (size * 0.86) / ctx.u, size * 3);
  const anchor = { x: pivot.x, y: pivot.y + (ctx.title.capHeight * letter.sizePx) / 2 };
  const piece = blockTextPiece(letter, {
    id,
    z,
    fromMs: input.fromMs,
    toMs: input.toMs,
    text: letter.lines[0]?.text ?? "@",
    fill: ink,
    anchor: "baseline-center",
    track,
    origin: originFor(pivot, anchor),
    language: input.language,
  });
  return clip ? { ...piece, clip } : piece;
}

// ─── Text columns ──────────────────────────────────────────────────────────

/** One inline run of a text row: a text block or a small platform mark, `gap` after the run before it. */
interface Run {
  readonly id: string;
  readonly text?: TextBlock;
  readonly mark?: PlatformMark | null;
  readonly markSize?: number;
  readonly fill: string;
  readonly gap?: number;
}
type Row = readonly Run[];

const liveRuns = (row: Row) => row.filter((run) => (run.text ? run.text.lines.length > 0 : Boolean(run.mark)));
const runWidth = (run: Run) => (run.text ? run.text.width : (run.markSize ?? 0));
const rowWidth = (row: Row) => liveRuns(row).reduce((sum, run, index) => sum + runWidth(run) + (index > 0 ? (run.gap ?? 0) : 0), 0);
const rowHeight = (row: Row) => Math.max(0, ...liveRuns(row).map((run) => (run.text ? run.text.height : (run.markSize ?? 0))));

function columnSize(rows: readonly Row[], gap: number): { width: number; height: number } {
  const live = rows.filter((row) => liveRuns(row).length > 0);
  return {
    width: Math.max(0, ...live.map(rowWidth)),
    height: live.reduce((sum, row) => sum + rowHeight(row), 0) + gap * Math.max(0, live.length - 1),
  };
}

type Reveal =
  | { readonly kind: "fade"; readonly beat: Beat; readonly dx?: number; readonly dy?: number }
  | { readonly kind: "wipe"; readonly beat: Beat };

/**
 * `rows` laid from `top`, each row's runs inline from the column's start edge (or centred). Fade
 * reveals move each run from its offset and fade every run in turn (neighbouring extents can meet);
 * wipe reveals keep the text opaque and still under a clip opening from the start edge. Both leave
 * by fading in turn over `exit`, drifting `exitDy`.
 */
function textColumn(ctx: Ctx, rows: readonly Row[], o: { col: { x1: number; x2: number }; top: number; gap: number; align: "start" | "center"; z: number; reveal: Reveal; exit: Beat; exitDy?: number }): Piece[] {
  const { input, u } = ctx;
  const pieces: Piece[] = [];
  const clips: Rect[] = [];
  let top = o.top;
  for (const row of rows) {
    const runs = liveRuns(row);
    if (runs.length === 0) continue;
    const width = rowWidth(row);
    const height = rowHeight(row);
    const texts = runs.flatMap((run) => (run.text ? [run.text] : []));
    const baseline = top + Math.max(0, ...texts.map((text) => text.lines[0]!.baseline));
    const lead = texts[0];
    const cap = lead ? lead.font.capHeight * lead.sizePx : 0;
    let offset = o.align === "center" ? (o.col.x2 - o.col.x1 - width) / 2 : 0;
    runs.forEach((run, index) => {
      if (index > 0) offset += run.gap ?? 0;
      const w = runWidth(run);
      const span = ctx.rtl ? { x1: o.col.x2 - offset - w, x2: o.col.x2 - offset } : { x1: o.col.x1 + offset, x2: o.col.x1 + offset + w };
      offset += w;
      const geometry = (rest: Point): Track => {
        const exit = { move: sink((o.exitDy ?? 6) * u), beat: o.exit };
        if (o.reveal.kind === "wipe") return moveTrack(rest, null, exit);
        const side = ctx.rtl ? -1 : 1;
        return moveTrack(rest, { move: slide(side * (o.reveal.dx ?? 0) * u, (o.reveal.dy ?? 0) * u), beat: o.reveal.beat }, exit);
      };
      if (run.text) {
        const line = run.text.lines[0]!;
        const anchor = lineAnchor(line, "start", span.x1, span.x2);
        pieces.push(blockTextPiece(run.text, { id: run.id, z: o.z, fromMs: input.fromMs, toMs: input.toMs, text: line.text, fill: run.fill, anchor: anchor.anchor, track: geometry({ x: anchor.x, y: baseline }), language: input.language }));
      } else {
        const size = run.markSize ?? 0;
        pieces.push(shape(ctx, run.id, o.z, platformMark(run.mark!, size), run.fill, geometry({ x: midOf(span), y: baseline - (cap || size) / 2 })));
      }
      clips.push({ x1: o.col.x1 - 24 * u, y1: top - 14 * u, x2: o.col.x2 + 24 * u, y2: top + height + 14 * u });
    });
    top += height + o.gap;
  }
  if (o.reveal.kind === "fade") return inTurn(pieces, o.reveal.beat, o.exit);
  const turns = sequentialFades(o.reveal.beat, o.exit, pieces.length);
  const reveal = o.reveal.beat;
  return pieces.map((piece, index) => ({
    ...piece,
    clip: wipeClip(clips[index]!, grow(ctx), reveal, null, "outQuint"),
    track: { ...piece.track, o: [[turns[index]!.fadeOut.startMs, 1], [endOf(turns[index]!.fadeOut), 0]] },
  }));
}

/** The platform caption over the handle: the hero account's two text rows. */
function identityRows(ctx: Ctx, account: HandleAccount, maxWidth: number, sizes: { handle: number; handleMin: number; platform: number; platformMin: number }): Row[] {
  return [
    [{ id: "platform", text: block(ctx, account.platform, ctx.body, sizes.platform, sizes.platformMin, maxWidth), fill: ctx.muted }],
    [{ id: "handle", text: block(ctx, account.handle, ctx.title, sizes.handle, sizes.handleMin, maxWidth), fill: ctx.ink }],
  ];
}

// ─── Composition: hero, action chip, further accounts ─────────────────────

interface Block {
  readonly w: number;
  readonly h: number;
  draw(box: Rect): Piece[];
}

/** Stacks the hero block over the blocks below it, start-aligned or centred, about the graphic's centre. */
function compose(ctx: Ctx, main: Block, below: readonly Block[], align: "start" | "center"): GraphicBuildResult {
  const { u, centre, input, ph } = ctx;
  const gap = 14 * u;
  const blocks = [main, ...below];
  const width = Math.max(...blocks.map((item) => item.w));
  const height = blocks.reduce((sum, item) => sum + item.h, 0) + gap * (blocks.length - 1);
  const left = centre.x - width / 2;
  let top = centre.y - height / 2;
  const pieces: Piece[] = [];
  for (const item of blocks) {
    const x1 = align === "center" ? centre.x - item.w / 2 : ctx.rtl ? left + width - item.w : left;
    pieces.push(...item.draw({ x1, y1: top, x2: x1 + item.w, y2: top + item.h }));
    top += item.h + gap;
  }
  return { pieces, box: restBox(pieces, input.measure, ph, centre) };
}

/** When the `index`th block below the hero enters (plate, then its text) and leaves. */
function belowTiming(ctx: Ctx, index: number) {
  const start = 0.5 + 0.08 * index;
  return {
    plate: inSpan(ctx, start, start + 0.3),
    text: inSpan(ctx, start + 0.18, start + 0.38),
    textOut: outSpan(ctx, 0, 0.32),
    plateOut: outSpan(ctx, 0.28, 0.66),
  };
}

/** A right-pointing arrow on the 24-unit grid. */
const arrowPath = (size: number): PathCmd[] => polygonPath([[-8.5, -2.2], [1.8, -2.2], [1.8, -7.2], [9.5, 0], [1.8, 7.2], [1.8, 2.2], [-8.5, 2.2]].map(([x, y]) => [(x! * size) / 24, (y! * size) / 24] as const));

const CHIP = { h: 62, padX: 24, arrow: 28, gap: 12, label: 28, labelMin: 22, maxW: 760 } as const;

/** The action on a small chip with a leading accent arrow; it pops from its start edge, or rises (`rise`). */
function actionChip(ctx: Ctx, index: number, style: "pop" | "rise"): Block | null {
  if (ctx.action === "") return null;
  const { u, input } = ctx;
  const label = block(ctx, ctx.action, ctx.body, CHIP.label, CHIP.labelMin, (CHIP.maxW - 2 * CHIP.padX - CHIP.arrow - CHIP.gap) * u);
  const w = (2 * CHIP.padX + CHIP.arrow + CHIP.gap) * u + label.width;
  const h = CHIP.h * u;
  return {
    w,
    h,
    draw(box) {
      const time = belowTiming(ctx, index);
      const s = ctx.rtl ? -1 : 1;
      const pivot = { x: xAt(ctx, box, 0), y: (box.y1 + box.y2) / 2 };
      const geometry = style === "pop"
        ? popTrack(pivot, time.plate, time.plateOut)
        : moveTrack(pivot, { move: rise(26 * u), beat: time.plate }, { move: sink(14 * u), beat: outSpan(ctx, 0.36, 0.78) });
      const pieces: Piece[] = [shape(ctx, "chip", 1, facing(ctx, roundedRectPath(0, -h / 2, w, h, h / 2)), ctx.plate2, geometry)];
      const arrowAt = { x: pivot.x + s * (CHIP.padX + CHIP.arrow / 2) * u, y: pivot.y };
      const labelSpan = spanAt(ctx, box, (CHIP.padX + CHIP.arrow + CHIP.gap) * u, w - CHIP.padX * u);
      const line = label.lines[0]!;
      const anchor = lineAnchor(line, "start", labelSpan.x1, labelSpan.x2);
      const anchorAt = { x: anchor.x, y: pivot.y + (label.font.capHeight * label.sizePx) / 2 };
      const content: Piece[] = [
        shape(ctx, "chip:arrow", 2, facing(ctx, arrowPath(CHIP.arrow * u)), ctx.accent, { ...geometry }, { origin: originFor(pivot, arrowAt) }),
        blockTextPiece(label, { id: "chip:label", z: 4, fromMs: input.fromMs, toMs: input.toMs, text: line.text, fill: ctx.ink, anchor: anchor.anchor, track: { ...geometry }, origin: originFor(pivot, anchorAt), language: input.language }),
      ];
      // Arrow and label never meet; both fade on the opaque chip once it has landed.
      const fadeIn = style === "pop" ? time.text : inSpan(ctx, 0.5 + 0.08 * index + 0.2, 0.5 + 0.08 * index + 0.4);
      for (const piece of content) piece.track.o = fadeFrames(fadeIn, time.textOut);
      if (style === "rise") {
        // The rising chip fades in alone, before anything lands on it.
        const plate = pieces[0]!;
        plate.track = { ...plate.track, o: fadeFrames(inSpan(ctx, 0.5 + 0.08 * index, 0.5 + 0.08 * index + 0.14), outSpan(ctx, 0.5, 0.78)) };
      }
      return [...pieces, ...content];
    },
  };
}

const EXTRA = { h: 64, inset: 8, disc: 48, mark: 26, gap: 14, inline: 12, padEnd: 26, handle: 30, handleMin: 22, platform: 24, platformMin: 20, maxW: 760 } as const;

/** A further account as a compact row: a small mark disc, the handle and the platform name on one pill. */
function extraRow(ctx: Ctx, account: HandleAccount, index: number): Block {
  const { u, input } = ctx;
  const platform = block(ctx, account.platform, ctx.body, EXTRA.platform, EXTRA.platformMin, 220 * u);
  const fixed = (EXTRA.inset + EXTRA.disc + EXTRA.gap + EXTRA.padEnd) * u;
  const platformRoom = platform.width > 0 ? platform.width + EXTRA.inline * u : 0;
  const handle = block(ctx, account.handle, ctx.title, EXTRA.handle, EXTRA.handleMin, EXTRA.maxW * u - fixed - platformRoom);
  const textWidth = handle.width + platform.width + (handle.width > 0 && platform.width > 0 ? EXTRA.inline * u : 0);
  const w = fixed + textWidth;
  const h = EXTRA.h * u;
  const id = `extra${account.slot}`;
  return {
    w,
    h,
    draw(box) {
      const time = belowTiming(ctx, index);
      const s = ctx.rtl ? -1 : 1;
      const pivot = { x: xAt(ctx, box, 0), y: (box.y1 + box.y2) / 2 };
      const geometry = popTrack(pivot, time.plate, time.plateOut);
      const discAt = { x: pivot.x + s * (EXTRA.inset + EXTRA.disc / 2) * u, y: pivot.y };
      const pieces: Piece[] = [
        shape(ctx, `${id}:plate`, 1, facing(ctx, roundedRectPath(0, -h / 2, w, h, h / 2)), ctx.panel, geometry),
        shape(ctx, `${id}:disc`, 5, ellipsePath(0, 0, (EXTRA.disc / 2) * u), ctx.accent, { ...geometry }, { origin: originFor(pivot, discAt) }),
      ];
      const mark = glyph(ctx, account, `${id}:mark`, 6, discAt, EXTRA.mark * u, ctx.onAccent, { ...geometry });
      pieces.push({ ...mark, origin: { dx: (mark.origin?.dx ?? 0) + pivot.x - discAt.x, dy: (mark.origin?.dy ?? 0) + pivot.y - discAt.y } });
      const texts: Piece[] = [];
      let offset = (EXTRA.inset + EXTRA.disc + EXTRA.gap) * u;
      const cap = Math.max(handle.lines.length ? handle.font.capHeight * handle.sizePx : 0, platform.lines.length ? platform.font.capHeight * platform.sizePx : 0);
      for (const [key, text, fill] of [["handle", handle, ctx.ink], ["platform", platform, ctx.muted]] as const) {
        const line = text.lines[0];
        if (!line) continue;
        const span = spanAt(ctx, box, offset, offset + text.width);
        offset += text.width + EXTRA.inline * u;
        const anchor = lineAnchor(line, "start", span.x1, span.x2);
        const at = { x: anchor.x, y: pivot.y + cap / 2 };
        texts.push(blockTextPiece(text, { id: `${id}:${key}`, z: 4, fromMs: input.fromMs, toMs: input.toMs, text: line.text, fill, anchor: anchor.anchor, track: { ...geometry }, origin: originFor(pivot, at), language: input.language }));
      }
      return [...pieces, ...inTurn(texts, time.text, time.textOut)];
    },
  };
}

/** The action chip (when filled and `chip` asks for one) and every further account, under the hero. */
function belowBlocks(ctx: Ctx, chip: "pop" | "rise" | null): Block[] {
  const blocks: Block[] = [];
  const action = chip ? actionChip(ctx, 0, chip) : null;
  if (action) blocks.push(action);
  for (const account of ctx.extras) blocks.push(extraRow(ctx, account, blocks.length));
  return blocks;
}

// ─── Handle ribbon ─────────────────────────────────────────────────────────

const RIB = { disc: 128, mark: 62, h: 104, gap: 26, padEnd: 42, minText: 120, ring: 30, ringStroke: 5, maxW: 860, lineGap: 8, handle: 44, handleMin: 30, platform: 24, platformMin: 20 } as const;

function handleRibbon(ctx: Ctx): Block {
  const { u } = ctx;
  const rows = identityRows(ctx, ctx.primary, (RIB.maxW - RIB.disc - RIB.gap - RIB.padEnd) * u, RIB);
  const text = columnSize(rows, RIB.lineGap * u);
  const w = (RIB.disc + RIB.gap + RIB.padEnd) * u + Math.max(text.width, RIB.minText * u);
  return {
    w,
    h: RIB.disc * u,
    draw(box) {
      const cy = (box.y1 + box.y2) / 2;
      const discAt = { x: xAt(ctx, box, (RIB.disc / 2) * u), y: cy };
      const ribbon = spanAt(ctx, box, (RIB.disc / 2) * u, w);
      const ribbonAt = { x: midOf(ribbon), y: cy };
      const ribbonW = ribbon.x2 - ribbon.x1;
      const h = RIB.h * u;
      const open = inSpan(ctx, 0.18, 0.62);
      const close = outSpan(ctx, 0.26, 0.62);
      const margin = 4 * u;
      const pieces: Piece[] = [
        shape(ctx, "ribbon", 1, roundedRectPath(-ribbonW / 2, -h / 2, ribbonW, h, h / 2), ctx.panel, still(ribbonAt, open.startMs), {
          window: { startMs: open.startMs, durMs: endOf(close) - open.startMs },
          clip: growClip(grown({ x1: ribbon.x1, y1: cy - h / 2, x2: ribbon.x2, y2: cy + h / 2 }, margin), grow(ctx), open, close, { from: discAt.x, rounded: { pivot: ribbonAt, radius: h / 2 + margin } }),
        }),
      ];
      // One ring expands around the disc and is gone before the handle fades in; the ribbon hides its far side.
      const ring = inSpan(ctx, 0.22, 0.6);
      const r0 = (RIB.disc / 2 + 3) * u;
      const reach = (RIB.disc / 2 + RIB.ring) * u / r0;
      pieces.push(shape(ctx, "ring", 0, ellipsePath(0, 0, r0), ctx.accent, {
        x: [[ring.startMs, discAt.x]],
        y: [[ring.startMs, discAt.y]],
        sx: [[ring.startMs, 1], [endOf(ring), reach, "out"]],
        sy: [[ring.startMs, 1], [endOf(ring), reach, "out"]],
        o: [[ring.startMs, 0], [ring.startMs + ring.durMs * 0.15, 0.9], [endOf(ring), 0, "out"]],
      }, { window: ring, hollow: true, stroke: { widthPx: RIB.ringStroke * u, colour: ctx.accent } }));
      const discTrack = popTrack(discAt, inSpan(ctx, 0, 0.4), outSpan(ctx, 0.62, LAST));
      pieces.push(shape(ctx, "disc", 5, ellipsePath(0, 0, (RIB.disc / 2) * u), ctx.accent, discTrack));
      pieces.push(glyph(ctx, ctx.primary, "mark", 6, discAt, RIB.mark * u, ctx.onAccent, { ...discTrack }));
      const col = spanAt(ctx, box, (RIB.disc + RIB.gap) * u, w - RIB.padEnd * u);
      pieces.push(...textColumn(ctx, rows, { col, top: cy - text.height / 2, gap: RIB.lineGap * u, align: "start", z: 4, reveal: { kind: "fade", beat: inSpan(ctx, 0.62, 0.97), dx: -12 }, exit: outSpan(ctx, 0, 0.28) }));
      return pieces;
    },
  };
}

// ─── Handle tab snap ───────────────────────────────────────────────────────

const TAB = { tile: 116, radius: 14, mark: 58, h: 88, tabRadius: 6, overlap: 10, pad: 26, padEnd: 34, notch: 8, minText: 120, maxW: 860, lineGap: 6, handle: 40, handleMin: 28, platform: 22, platformMin: 18 } as const;

function handleTabSnap(ctx: Ctx): Block {
  const { u } = ctx;
  const rows = identityRows(ctx, ctx.primary, (TAB.maxW - TAB.tile - TAB.pad - TAB.padEnd - TAB.notch) * u, TAB);
  const text = columnSize(rows, TAB.lineGap * u);
  const w = (TAB.tile + TAB.pad + TAB.padEnd + TAB.notch) * u + Math.max(text.width, TAB.minText * u);
  return {
    w,
    h: TAB.tile * u,
    draw(box) {
      const cy = (box.y1 + box.y2) / 2;
      const tileAt = { x: xAt(ctx, box, (TAB.tile / 2) * u), y: cy };
      const hinge = { x: xAt(ctx, box, (TAB.tile - TAB.overlap) * u), y: cy };
      const tabW = w - (TAB.tile - TAB.overlap) * u;
      const h = TAB.h * u;
      const r = TAB.tabRadius * u;
      // The tab opens horizontally from the tile's edge with one snap of overshoot, and folds back on exit.
      const tabTrack: Track = { ...still(hinge, input0(ctx)), sx: openFrames(inSpan(ctx, 0.3, 0.66), outSpan(ctx, 0.3, 0.72), "outBack") };
      const notch = TAB.notch * u;
      const pieces: Piece[] = [
        shape(ctx, "tab", 1, facing(ctx, roundedRectPath(0, -h / 2, tabW, h, [0, r, r, 0])), ctx.panel, tabTrack),
        shape(ctx, "tab:notch", 2, facing(ctx, roundedRectPath(tabW - notch, -h / 2, notch, h, [0, r, r, 0])), ctx.accent, { ...tabTrack }),
      ];
      const tileTrack = popTrack(tileAt, inSpan(ctx, 0, 0.36), outSpan(ctx, 0.62, LAST));
      pieces.push(shape(ctx, "tile", 5, roundedRectPath((-TAB.tile / 2) * u, (-TAB.tile / 2) * u, TAB.tile * u, TAB.tile * u, TAB.radius * u), ctx.accent, tileTrack));
      pieces.push(glyph(ctx, ctx.primary, "mark", 6, tileAt, TAB.mark * u, ctx.onAccent, { ...tileTrack }));
      const col = spanAt(ctx, box, (TAB.tile + TAB.pad) * u, w - (TAB.padEnd + TAB.notch) * u);
      pieces.push(...textColumn(ctx, rows, { col, top: cy - text.height / 2, gap: TAB.lineGap * u, align: "start", z: 4, reveal: { kind: "wipe", beat: inSpan(ctx, 0.6, 0.94) }, exit: outSpan(ctx, 0, 0.36) }));
      return pieces;
    },
  };
}

const input0 = (ctx: Ctx) => ctx.input.fromMs;

// ─── Split colour handle ───────────────────────────────────────────────────

const SPLIT = { comp: 124, h: 112, radius: 26, mark: 58, divider: 6, dividerH: 60, pad: 30, padEnd: 36, seam: 4, minText: 120, maxW: 860, lineGap: 6, handle: 42, handleMin: 28, platform: 22, platformMin: 18 } as const;

function splitColourHandle(ctx: Ctx): Block {
  const { u } = ctx;
  const rows = identityRows(ctx, ctx.primary, (SPLIT.maxW - SPLIT.comp - SPLIT.pad - SPLIT.padEnd) * u, SPLIT);
  const text = columnSize(rows, SPLIT.lineGap * u);
  const w = (SPLIT.comp + SPLIT.pad + SPLIT.padEnd) * u + Math.max(text.width, SPLIT.minText * u);
  return {
    w,
    h: SPLIT.h * u,
    draw(box) {
      const cy = (box.y1 + box.y2) / 2;
      const h = SPLIT.h * u;
      const r = SPLIT.radius * u;
      const comp = SPLIT.comp * u;
      const compAt = { x: xAt(ctx, box, comp / 2), y: cy };
      const bar = spanAt(ctx, box, comp, w);
      const barAt = { x: midOf(bar), y: cy };
      const barW = bar.x2 - bar.x1;
      const s = ctx.rtl ? -1 : 1;
      const window: Clip = { x1: [[input0(ctx), box.x1 - 1]], y1: [[input0(ctx), box.y1 - 2 * u]], x2: [[input0(ctx), box.x2 + 1]], y2: [[input0(ctx), box.y2 + 2 * u]] };
      const meet = inSpan(ctx, 0, 0.5);
      // Both halves flatten to a line, then the line closes.
      const flatten: Frames = [[outSpan(ctx, 0.3, 0).startMs, 1], [endOf(outSpan(ctx, 0.3, 0.72)), 0.05, "inOut"], [endOf(outSpan(ctx, 0.3, LAST)), 0, "in"]];
      const half = (at: Point, dx: number): Track => ({ ...moveTrack(at, { move: { pose: { dx, opacity: 1 }, ease: "outQuint", fadeShare: 1 }, beat: meet }, null), sy: flatten });
      const compTrack = half(compAt, -s * (comp + 6 * u));
      const barTrack = half(barAt, s * (barW + 6 * u));
      const pieces: Piece[] = [
        shape(ctx, "bar", 1, facing(ctx, roundedRectPath(-barW / 2, -h / 2, barW, h, [0, r, r, 0])), ctx.panel, barTrack, { clip: window }),
        // The compartment reaches a few units under the bar, so no seam shows at the join.
        shape(ctx, "compartment", 2, facing(ctx, roundedRectPath(-comp / 2, -h / 2, comp + SPLIT.seam * u, h, [r, 0, 0, r])), ctx.accent, compTrack, { clip: window }),
        glyph(ctx, ctx.primary, "mark", 6, compAt, SPLIT.mark * u, ctx.onAccent, { ...compTrack }, window),
      ];
      const dividerAt = { x: xAt(ctx, box, comp), y: cy };
      const settle = inSpan(ctx, 0.42, 0.8);
      pieces.push(shape(ctx, "divider", 5, roundedRectPath((-SPLIT.divider / 2) * u, (-SPLIT.dividerH / 2) * u, SPLIT.divider * u, SPLIT.dividerH * u, (SPLIT.divider / 2) * u), ctx.ink, {
        ...still(dividerAt, settle.startMs),
        sy: openFrames(settle, outSpan(ctx, 0.12, 0.36), "outBack"),
      }));
      const col = spanAt(ctx, box, comp + SPLIT.pad * u, w - SPLIT.padEnd * u);
      pieces.push(...textColumn(ctx, rows, { col, top: cy - text.height / 2, gap: SPLIT.lineGap * u, align: "start", z: 4, reveal: { kind: "fade", beat: inSpan(ctx, 0.56, 0.94), dy: 10 }, exit: outSpan(ctx, 0, 0.3) }));
      return pieces;
    },
  };
}

// ─── Handle square tile ────────────────────────────────────────────────────

const SQ = { size: 140, radius: 34, mark: 70, gap: 14, h: 92, padX: 40, minW: 200, maxW: 760, lineGap: 6, handle: 40, handleMin: 28, platform: 22, platformMin: 18 } as const;

function handleSquareTile(ctx: Ctx): Block {
  const { u } = ctx;
  const rows = identityRows(ctx, ctx.primary, (SQ.maxW - 2 * SQ.padX) * u, SQ);
  const text = columnSize(rows, SQ.lineGap * u);
  const capsuleW = Math.max(SQ.minW * u, text.width + 2 * SQ.padX * u);
  const w = Math.max(SQ.size * u, capsuleW);
  return {
    w,
    h: (SQ.size + SQ.gap + SQ.h) * u,
    draw(box) {
      const cx = (box.x1 + box.x2) / 2;
      const size = SQ.size * u;
      const h = SQ.h * u;
      const squareAt = { x: cx, y: box.y1 + size / 2 };
      const capsuleAt = { x: cx, y: box.y1 + size + SQ.gap * u + h / 2 };
      // The square opens vertically from a line; its mark settles in once it is open.
      const open = inSpan(ctx, 0, 0.42);
      const pieces: Piece[] = [
        shape(ctx, "square", 1, roundedRectPath(-size / 2, -size / 2, size, size, SQ.radius * u), ctx.accent, { ...still(squareAt, open.startMs), sy: openFrames(open, outSpan(ctx, 0.5, LAST)) }),
        shape(ctx, "capsule", 1, roundedRectPath(-capsuleW / 2, -h / 2, capsuleW, h, h / 2), ctx.panel, { ...still(capsuleAt, open.startMs), sx: openFrames(inSpan(ctx, 0.36, 0.76), outSpan(ctx, 0.25, 0.62)) }),
      ];
      const markTrack = moveTrack(squareAt, { move: fadeScale(0.8), beat: inSpan(ctx, 0.36, 0.62) }, { move: shrink(0.8), beat: outSpan(ctx, 0.2, 0.48) });
      pieces.push(glyph(ctx, ctx.primary, "mark", 6, squareAt, SQ.mark * u, ctx.onAccent, markTrack));
      pieces.push(...textColumn(ctx, rows, { col: { x1: cx - capsuleW / 2, x2: cx + capsuleW / 2 }, top: capsuleAt.y - text.height / 2, gap: SQ.lineGap * u, align: "center", z: 4, reveal: { kind: "fade", beat: inSpan(ctx, 0.66, 0.98), dy: 8 }, exit: outSpan(ctx, 0, 0.3) }));
      return pieces;
    },
  };
}

// ─── Account directory ─────────────────────────────────────────────────────

const DIR = { headerH: 58, headerPad: 26, header: 30, headerMin: 22, radius: 26, padX: 26, padTop: 22, padBottom: 26, row: 72, rowGap: 14, comp: 64, compRadius: 18, mark: 34, gap: 20, minW: 440, maxW: 820, lineGap: 6, handle: 34, handleMin: 24, platform: 22, platformMin: 18 } as const;

function accountDirectory(ctx: Ctx): Block {
  const { u, input } = ctx;
  const accounts = ctx.accounts.length > 0 ? ctx.accounts : [ctx.primary];
  const textMax = (DIR.maxW - 2 * DIR.padX - DIR.comp - DIR.gap) * u;
  const rows = accounts.map((account) => identityRows(ctx, account, textMax, DIR).map((row) => row.map((run) => ({ ...run, id: `a${account.slot}:${run.id}` }))));
  const header = block(ctx, ctx.action, ctx.title, DIR.header, DIR.headerMin, (DIR.maxW - 2 * DIR.padX - 2 * DIR.headerPad) * u, 0.01);
  const headerW = header.width > 0 ? header.width + 2 * DIR.headerPad * u : 0;
  const textW = Math.max(...rows.map((row) => columnSize(row, DIR.lineGap * u).width));
  const w = Math.min(DIR.maxW * u, Math.max(DIR.minW * u, (2 * DIR.padX + DIR.comp + DIR.gap) * u + textW, headerW + 2 * DIR.padX * u));
  const lift = headerW > 0 ? (DIR.headerH / 2) * u : 0;
  const cardH = lift + (DIR.padTop + DIR.padBottom) * u + accounts.length * DIR.row * u + (accounts.length - 1) * DIR.rowGap * u;
  return {
    w,
    h: lift + cardH,
    draw(box) {
      const cardTop = box.y1 + lift;
      const card: Rect = { x1: box.x1, y1: cardTop, x2: box.x2, y2: cardTop + cardH };
      const cardAt = { x: (card.x1 + card.x2) / 2, y: (card.y1 + card.y2) / 2 };
      const open = inSpan(ctx, 0.2, 0.56);
      const close = outSpan(ctx, 0.4, 0.82);
      const pieces: Piece[] = [
        shape(ctx, "card", 0, roundedRectPath(-w / 2, -cardH / 2, w, cardH, DIR.radius * u), ctx.panel, still(cardAt, open.startMs), {
          window: { startMs: open.startMs, durMs: endOf(close) - open.startMs },
          clip: growClip(grown(card, 2 * u), "top", open, close),
        }),
      ];
      if (headerW > 0) {
        // The header slides in from behind its own edge, and back out once the card has closed into it.
        const span = spanAt(ctx, box, DIR.padX * u, DIR.padX * u + headerW);
        const at = { x: midOf(span), y: cardTop };
        const hh = DIR.headerH * u;
        const window: Clip = { x1: [[input.fromMs, span.x1 - 2 * u]], y1: [[input.fromMs, cardTop - hh / 2 - 2 * u]], x2: [[input.fromMs, span.x2 + 2 * u]], y2: [[input.fromMs, cardTop + hh / 2 + 2 * u]] };
        const dx = (ctx.rtl ? 1 : -1) * (headerW + 6 * u);
        const track = moveTrack(at, { move: { pose: { dx, opacity: 1 }, ease: "outQuint", fadeShare: 1 }, beat: inSpan(ctx, 0, 0.36) }, { move: { pose: { dx, opacity: 1 }, ease: "in", fadeShare: 1 }, beat: outSpan(ctx, 0.72, LAST) });
        pieces.push(shape(ctx, "header", 3, roundedRectPath(-headerW / 2, -hh / 2, headerW, hh, 14 * u), ctx.accent, track, { clip: window }));
        const line = header.lines[0]!;
        const anchor = { x: at.x, y: at.y + (header.font.capHeight * header.sizePx) / 2 };
        pieces.push({ ...blockTextPiece(header, { id: "header:label", z: 4, fromMs: input.fromMs, toMs: input.toMs, text: line.text, fill: ctx.onAccent, anchor: "baseline-center", track: { ...track }, origin: originFor(at, anchor), language: input.language }), clip: window });
      }
      const n = accounts.length;
      accounts.forEach((account, index) => {
        const rowTop = cardTop + lift + DIR.padTop * u + index * (DIR.row + DIR.rowGap) * u;
        const rowCy = rowTop + (DIR.row / 2) * u;
        const compAt = { x: xAt(ctx, box, (DIR.padX + DIR.comp / 2) * u), y: rowCy };
        const compTrack = popTrack(compAt, inSpan(ctx, 0.36 + 0.09 * index, 0.66 + 0.09 * index), outSpan(ctx, 0.14 + 0.05 * (n - 1 - index), 0.44 + 0.05 * (n - 1 - index)));
        const c = DIR.comp * u;
        pieces.push(shape(ctx, `a${account.slot}:comp`, 1, roundedRectPath(-c / 2, -c / 2, c, c, DIR.compRadius * u), ctx.plate2, compTrack));
        pieces.push(glyph(ctx, account, `a${account.slot}:mark`, 2, compAt, DIR.mark * u, ctx.accent, { ...compTrack }));
        const size = columnSize(rows[index]!, DIR.lineGap * u);
        const col = spanAt(ctx, box, (DIR.padX + DIR.comp + DIR.gap) * u, w - DIR.padX * u);
        // Labels extend from their compartment; on exit the rows drift upwards as they fade.
        pieces.push(...textColumn(ctx, rows[index]!, { col, top: rowCy - size.height / 2, gap: DIR.lineGap * u, align: "start", z: 4, reveal: { kind: "wipe", beat: inSpan(ctx, 0.5 + 0.09 * index, 0.8 + 0.09 * index) }, exit: outSpan(ctx, 0, 0.36), exitDy: -10 }));
      });
      return pieces;
    },
  };
}

// ─── Link in bio capsule ───────────────────────────────────────────────────

const LINK = { disc: 104, chain: 58, h: 116, gap: 22, padEnd: 30, arrow: 34, arrowGap: 18, minText: 120, maxW: 860, lineGap: 10, inline: 12, mark: 22, markGap: 8, action: 36, actionMin: 26, handle: 28, handleSolo: 34, handleMin: 22, platform: 24, platformMin: 20 } as const;

/** Two interlocking links, on the 24-unit grid, turned 45°: one path (the overlaps fill, the holes stay open). */
function chainPath(size: number): PathCmd[] {
  const link = (cx: number) => [...roundedRectPath(cx - 7.2, -4.2, 14.4, 8.4, 4.2), ...reversedPath(roundedRectPath(cx - 4.9, -1.9, 9.8, 3.8, 1.9))];
  const k = size / 24;
  const c = Math.SQRT1_2;
  return [...link(-4.2), ...link(4.2)].map((command): PathCmd => {
    const turn = (x: number, y: number): [number, number] => [(x * c + y * c) * k, (-x * c + y * c) * k];
    switch (command[0]) {
      case "Z": return command;
      case "C": return ["C", ...turn(command[1], command[2]), ...turn(command[3], command[4]), ...turn(command[5], command[6])];
      default: return [command[0], ...turn(command[1], command[2])];
    }
  });
}

function linkInBioCapsule(ctx: Ctx): Block {
  const { u } = ctx;
  const inset = ((LINK.h - LINK.disc) / 2) * u;
  const textStart = inset + (LINK.disc + LINK.gap) * u;
  const textMax = LINK.maxW * u - textStart - (LINK.arrowGap + LINK.arrow + LINK.padEnd) * u;
  const account = ctx.primary;
  const action = block(ctx, ctx.action, ctx.title, LINK.action, LINK.actionMin, textMax);
  const platform = block(ctx, account.platform, ctx.body, LINK.platform, LINK.platformMin, 220 * u);
  const platformRoom = platform.width > 0 ? platform.width + (LINK.inline + (account.mark ? LINK.mark + LINK.markGap : 0)) * u : 0;
  // With no action the handle leads the capsule, a size up.
  const handleSize = action.lines.length > 0 ? LINK.handle : LINK.handleSolo;
  const handle = block(ctx, account.handle, ctx.body, handleSize, LINK.handleMin, textMax - platformRoom);
  const rows: Row[] = [
    [{ id: "action", text: action, fill: ctx.ink }],
    [
      { id: "handle", text: handle, fill: ctx.ink },
      { id: "platform:mark", mark: account.mark, markSize: LINK.mark * u, fill: ctx.muted, gap: LINK.inline * u },
      { id: "platform", text: platform, fill: ctx.muted, gap: (account.mark ? LINK.markGap : LINK.inline) * u },
    ],
  ];
  const text = columnSize(rows, LINK.lineGap * u);
  const w = textStart + Math.max(text.width, LINK.minText * u) + (LINK.arrowGap + LINK.arrow + LINK.padEnd) * u;
  return {
    w,
    h: LINK.h * u,
    draw(box) {
      const cy = (box.y1 + box.y2) / 2;
      const h = LINK.h * u;
      const capsuleAt = { x: (box.x1 + box.x2) / 2, y: cy };
      const discAt = { x: xAt(ctx, box, inset + (LINK.disc / 2) * u), y: cy };
      const open = inSpan(ctx, 0.18, 0.58);
      const close = outSpan(ctx, 0.26, 0.62);
      const margin = 4 * u;
      const pieces: Piece[] = [
        shape(ctx, "capsule", 1, roundedRectPath(-w / 2, -h / 2, w, h, h / 2), ctx.panel, still(capsuleAt, open.startMs), {
          window: { startMs: open.startMs, durMs: endOf(close) - open.startMs },
          clip: growClip(grown(box, margin), grow(ctx), open, close, { from: discAt.x, collapse: true, rounded: { pivot: capsuleAt, radius: h / 2 + margin } }),
        }),
      ];
      const discTrack = popTrack(discAt, inSpan(ctx, 0, 0.38), outSpan(ctx, 0.62, LAST));
      pieces.push(shape(ctx, "disc", 5, ellipsePath(0, 0, (LINK.disc / 2) * u), ctx.accent, discTrack));
      pieces.push(shape(ctx, "chain", 6, chainPath(LINK.chain * u), ctx.onAccent, { ...discTrack }));
      const arrowAt = { x: xAt(ctx, box, w - (LINK.padEnd + LINK.arrow / 2) * u), y: cy };
      pieces.push(shape(ctx, "arrow", 5, icon("arrow-up", LINK.arrow * u).body, ctx.accent, popTrack(arrowAt, inSpan(ctx, 0.72, 1), outSpan(ctx, 0, 0.26))));
      const col = spanAt(ctx, box, textStart, w - (LINK.arrowGap + LINK.arrow + LINK.padEnd) * u);
      // The action wipes in first, then the handle with its platform; they leave in reverse, never fading together.
      const top = cy - text.height / 2;
      const actionRows = textColumn(ctx, [rows[0]!], { col, top, gap: 0, align: "start", z: 4, reveal: { kind: "wipe", beat: inSpan(ctx, 0.48, 0.8) }, exit: outSpan(ctx, 0.14, 0.28) });
      const handleTop = top + (action.lines.length > 0 ? action.height + LINK.lineGap * u : 0);
      const handleRows = textColumn(ctx, [rows[1]!], { col, top: handleTop, gap: 0, align: "start", z: 4, reveal: { kind: "wipe", beat: inSpan(ctx, 0.6, 0.92) }, exit: outSpan(ctx, 0, 0.14) });
      return [...pieces, ...actionRows, ...handleRows];
    },
  };
}

// ─── Handle thought ────────────────────────────────────────────────────────

const TH = { disc: 72, mark: 36, gap: 20, padX: 50, padY: 30, stroke: 4, dotStroke: 3.5, minText: 120, maxW: 820, tail: 62, lineGap: 6, handle: 40, handleMin: 28, platform: 22, platformMin: 18 } as const;

/**
 * A hand-drawn thought outline `w` × `h` about (0, 0), wobbling a few units off a stadium: `top` and
 * `bottom` are the two strokes (the bottom one overshoots its start, as a pen does), `fill` the
 * closed area behind them.
 */
function thoughtOutline(w: number, h: number, u: number): { fill: PathCmd[]; top: PathCmd[]; bottom: PathCmd[] } {
  const r = h / 2;
  const k = 0.5523 * r;
  const l = -w / 2;
  const rt = w / 2;
  const top: PathCmd[] = [
    ["M", l, 2 * u],
    ["C", l, -k, l + r - k, -r - 2 * u, l + r, -r - 2 * u],
    ["C", l + r + w * 0.18, -r - 7 * u, rt - r - w * 0.2, -r + 3 * u, rt - r, -r],
    ["C", rt - r + k, -r, rt + 3 * u, -k, rt + 2 * u, 0],
  ];
  const bottom: PathCmd[] = [
    ["M", rt + 2 * u, 0],
    ["C", rt + 1 * u, k, rt - r + k, r + 3 * u, rt - r, r + 3 * u],
    ["C", rt - r - w * 0.22, r + 7 * u, l + r + w * 0.2, r - 2 * u, l + r, r],
    ["C", l + r - k, r, l - 3 * u, k, l, 2 * u],
  ];
  const overshoot: PathCmd = ["C", l + 1 * u, -6 * u, l + 4 * u, -12 * u, l + 10 * u, -r * 0.62];
  const fill: PathCmd[] = [...top, ...bottom.slice(1), ["Z"]];
  return { fill, top, bottom: [...bottom, overshoot] };
}

function handleThought(ctx: Ctx): Block {
  const { u } = ctx;
  const rows = identityRows(ctx, ctx.primary, (TH.maxW - 2 * TH.padX - TH.disc - TH.gap) * u, TH);
  const text = columnSize(rows, TH.lineGap * u);
  const contentW = (TH.disc + TH.gap) * u + Math.max(text.width, TH.minText * u);
  const bubbleW = contentW + 2 * TH.padX * u;
  const bubbleH = Math.max(TH.disc * u, text.height) + 2 * TH.padY * u;
  return {
    w: bubbleW,
    h: bubbleH + TH.tail * u,
    draw(box) {
      const at = { x: (box.x1 + box.x2) / 2, y: box.y1 + bubbleH / 2 };
      const outline = thoughtOutline(bubbleW, bubbleH, u);
      const flip = (path: PathCmd[]) => facing(ctx, path);
      const pieces: Piece[] = [shape(ctx, "bubble", 1, flip(outline.fill), ctx.panel, popTrack(at, inSpan(ctx, 0, 0.34), outSpan(ctx, 0.55, LAST)))];
      // The outline draws in two halves, top from the start edge, bottom back from the far end, and wipes away on exit.
      const strokeBox = grown({ x1: box.x1, y1: box.y1, x2: box.x2, y2: box.y1 + bubbleH }, 12 * u);
      const stroke = { widthPx: TH.stroke * u, colour: ctx.ink };
      const first = grow(ctx);
      const second = ctx.rtl ? "left" : "right";
      pieces.push(shape(ctx, "outline:top", 2, flip(outline.top), ctx.ink, still(at, input0(ctx)), { hollow: true, stroke, clip: wipeClip(strokeBox, first, inSpan(ctx, 0.3, 0.6), outSpan(ctx, 0.22, 0.56), "inOut") }));
      pieces.push(shape(ctx, "outline:bottom", 2, flip(outline.bottom), ctx.ink, still(at, input0(ctx)), { hollow: true, stroke, clip: wipeClip(strokeBox, second, inSpan(ctx, 0.38, 0.68), outSpan(ctx, 0.22, 0.56), "inOut") }));
      // Trailing thought dots under the start end.
      const dots = [
        { r: 15, along: 0.2, below: 24 },
        { r: 9, along: 0.1, below: 52 },
      ];
      dots.forEach((dot, index) => {
        const dotAt = { x: xAt(ctx, box, bubbleW * dot.along), y: box.y1 + bubbleH + dot.below * u };
        pieces.push(shape(ctx, `dot${index + 1}`, 2, ellipsePath(0, 0, dot.r * u), ctx.panel, popTrack(dotAt, inSpan(ctx, 0.5 + 0.08 * index, 0.72 + 0.08 * index), outSpan(ctx, 0.2 - 0.08 * index, 0.5 - 0.08 * index)), { stroke: { widthPx: TH.dotStroke * u, colour: ctx.ink } }));
      });
      const contentLeft = { x1: at.x - contentW / 2, y1: box.y1, x2: at.x + contentW / 2, y2: box.y2 };
      const discAt = { x: xAt(ctx, contentLeft, (TH.disc / 2) * u), y: at.y };
      const discTrack = popTrack(discAt, inSpan(ctx, 0.34, 0.64), outSpan(ctx, 0.3, 0.6));
      pieces.push(shape(ctx, "disc", 5, ellipsePath(0, 0, (TH.disc / 2) * u), ctx.accent, discTrack));
      pieces.push(glyph(ctx, ctx.primary, "mark", 6, discAt, TH.mark * u, ctx.onAccent, { ...discTrack }));
      const col = spanAt(ctx, contentLeft, (TH.disc + TH.gap) * u, contentW);
      pieces.push(...textColumn(ctx, rows, { col, top: at.y - text.height / 2, gap: TH.lineGap * u, align: "start", z: 4, reveal: { kind: "fade", beat: inSpan(ctx, 0.6, 0.94), dy: 8 }, exit: outSpan(ctx, 0, 0.28) }));
      return pieces;
    },
  };
}

// ─── Find my handle ────────────────────────────────────────────────────────

const FIND = { h: 104, stroke: 3, padStart: 30, mag: 46, gap: 20, buttonGap: 22, buttonH: 76, buttonPad: 26, buttonInset: 14, padEnd: 36, button: 28, buttonMin: 22, buttonMax: 300, minText: 140, maxW: 854, lineGap: 6, mark: 22, markGap: 8, handle: 40, handleMin: 26, platform: 22, platformMin: 18 } as const;

/** A magnifier on the 24-unit grid: a lens ring and its handle. */
function magnifierPath(size: number): PathCmd[] {
  const k = size / 24;
  const lens: PathCmd[] = [...ellipsePath(-2.6, -2.6, 8.2), ...reversedPath(ellipsePath(-2.6, -2.6, 5.4))];
  return [...lens, ...polygonPath([[3.2, 1.2], [1.2, 3.2], [7.6, 9.6], [9.6, 7.6]])].map((command): PathCmd => {
    switch (command[0]) {
      case "Z": return command;
      case "C": return ["C", command[1] * k, command[2] * k, command[3] * k, command[4] * k, command[5] * k, command[6] * k];
      default: return [command[0], command[1] * k, command[2] * k];
    }
  });
}

function findMyHandle(ctx: Ctx): Block {
  const { u, input } = ctx;
  const label = block(ctx, ctx.action, ctx.title, FIND.button, FIND.buttonMin, (FIND.buttonMax - 2 * FIND.buttonPad) * u);
  const buttonW = label.width > 0 ? label.width + 2 * FIND.buttonPad * u : 0;
  const endRoom = buttonW > 0 ? (FIND.buttonGap + FIND.buttonInset) * u + buttonW : FIND.padEnd * u;
  const textStart = (FIND.padStart + FIND.mag + FIND.gap) * u;
  const textMax = FIND.maxW * u - textStart - endRoom;
  const account = ctx.primary;
  const rows: Row[] = [
    [{ id: "handle", text: block(ctx, account.handle, ctx.title, FIND.handle, FIND.handleMin, textMax), fill: ctx.ink }],
    [
      { id: "platform:mark", mark: account.mark, markSize: FIND.mark * u, fill: ctx.muted },
      { id: "platform", text: block(ctx, account.platform, ctx.body, FIND.platform, FIND.platformMin, textMax - (account.mark ? (FIND.mark + FIND.markGap) * u : 0)), fill: ctx.muted, gap: FIND.markGap * u },
    ],
  ];
  const text = columnSize(rows, FIND.lineGap * u);
  const w = textStart + Math.max(text.width, FIND.minText * u) + endRoom;
  return {
    w,
    h: FIND.h * u,
    draw(box) {
      const cy = (box.y1 + box.y2) / 2;
      const h = FIND.h * u;
      const barAt = { x: (box.x1 + box.x2) / 2, y: cy };
      const open = inSpan(ctx, 0, 0.5);
      const close = outSpan(ctx, 0.45, LAST);
      const margin = (FIND.stroke + 3) * u;
      const pieces: Piece[] = [
        shape(ctx, "bar", 1, roundedRectPath(-w / 2, -h / 2, w, h, h / 2), ctx.panel, still(barAt, open.startMs), {
          window: { startMs: open.startMs, durMs: endOf(close) - open.startMs },
          stroke: { widthPx: FIND.stroke * u, colour: ctx.accent },
          clip: growClip(grown(box, margin), "centre-x", open, close, { rounded: { pivot: barAt, radius: h / 2 + margin } }),
        }),
      ];
      const magAt = { x: xAt(ctx, box, (FIND.padStart + FIND.mag / 2) * u), y: cy };
      pieces.push(shape(ctx, "magnifier", 5, magnifierPath(FIND.mag * u), ctx.accent, popTrack(magAt, inSpan(ctx, 0.48, 0.8), outSpan(ctx, 0.2, 0.55))));
      if (buttonW > 0) {
        const buttonAt = { x: xAt(ctx, box, w - FIND.buttonInset * u - buttonW / 2), y: cy };
        const bh = FIND.buttonH * u;
        const track = popTrack(buttonAt, inSpan(ctx, 0.56, 0.88), outSpan(ctx, 0.25, 0.6));
        pieces.push(shape(ctx, "button", 2, roundedRectPath(-buttonW / 2, -bh / 2, buttonW, bh, bh / 2), ctx.accent, track));
        const line = label.lines[0]!;
        const anchor = { x: buttonAt.x, y: cy + (label.font.capHeight * label.sizePx) / 2 };
        pieces.push(blockTextPiece(label, { id: "button:label", z: 4, fromMs: input.fromMs, toMs: input.toMs, text: line.text, fill: ctx.onAccent, anchor: "baseline-center", track: { ...track, o: fadeFrames(inSpan(ctx, 0.76, 1), outSpan(ctx, 0, 0.25)) }, origin: originFor(buttonAt, anchor), language: input.language }));
      }
      const col = spanAt(ctx, box, textStart, w - endRoom);
      pieces.push(...textColumn(ctx, rows, { col, top: cy - text.height / 2, gap: FIND.lineGap * u, align: "start", z: 4, reveal: { kind: "fade", beat: inSpan(ctx, 0.5, 0.84), dy: 10 }, exit: outSpan(ctx, 0, 0.4) }));
      return pieces;
    },
  };
}

// ─── Clear follow chip ─────────────────────────────────────────────────────

const FOLLOW = { h: 104, disc: 78, inset: 13, mark: 40, stroke: 4, gap: 22, padEnd: 40, minText: 140, maxW: 820, lineGap: 6, handle: 42, handleMin: 28, platform: 22, platformMin: 18 } as const;

function clearFollowChip(ctx: Ctx): Block {
  const { u } = ctx;
  const textStart = (FOLLOW.inset + FOLLOW.disc + FOLLOW.gap) * u;
  const rows = identityRows(ctx, ctx.primary, FOLLOW.maxW * u - textStart - FOLLOW.padEnd * u, FOLLOW);
  const text = columnSize(rows, FOLLOW.lineGap * u);
  const w = textStart + Math.max(text.width, FOLLOW.minText * u) + FOLLOW.padEnd * u;
  return {
    w,
    h: FOLLOW.h * u,
    draw(box) {
      const cy = (box.y1 + box.y2) / 2;
      const h = FOLLOW.h * u;
      const chipAt = { x: (box.x1 + box.x2) / 2, y: cy };
      const discAt = { x: xAt(ctx, box, (FOLLOW.inset + FOLLOW.disc / 2) * u), y: cy };
      const open = inSpan(ctx, 0.2, 0.6);
      const close = outSpan(ctx, 0.26, 0.62);
      const margin = (FOLLOW.stroke + 3) * u;
      const pieces: Piece[] = [
        shape(ctx, "follow", 1, roundedRectPath(-w / 2, -h / 2, w, h, h / 2), ctx.panel, still(chipAt, open.startMs), {
          window: { startMs: open.startMs, durMs: endOf(close) - open.startMs },
          stroke: { widthPx: FOLLOW.stroke * u, colour: ctx.accent },
          clip: growClip(grown(box, margin), grow(ctx), open, close, { from: discAt.x, collapse: true, rounded: { pivot: chipAt, radius: h / 2 + margin } }),
        }),
      ];
      const discTrack = popTrack(discAt, inSpan(ctx, 0, 0.38), outSpan(ctx, 0.62, LAST));
      pieces.push(shape(ctx, "disc", 5, ellipsePath(0, 0, (FOLLOW.disc / 2) * u), ctx.accent, discTrack));
      pieces.push(glyph(ctx, ctx.primary, "mark", 6, discAt, FOLLOW.mark * u, ctx.onAccent, { ...discTrack }));
      const col = spanAt(ctx, box, textStart, w - FOLLOW.padEnd * u);
      pieces.push(...textColumn(ctx, rows, { col, top: cy - text.height / 2, gap: FOLLOW.lineGap * u, align: "center", z: 4, reveal: { kind: "fade", beat: inSpan(ctx, 0.55, 0.9), dx: -40 }, exit: outSpan(ctx, 0, 0.28) }));
      return pieces;
    },
  };
}

// ─── Program ───────────────────────────────────────────────────────────────

interface Layout {
  readonly main: (ctx: Ctx) => Block;
  /** The action chip under the hero, or null where the hero carries the action itself. */
  readonly chip: "pop" | "rise" | null;
  readonly align: "start" | "center";
}

/** Variant (= template id) → layout and motion branch. */
const LAYOUTS: Readonly<Record<string, Layout>> = {
  "handle-tag-handle-ribbon": { main: handleRibbon, chip: "pop", align: "start" },
  "handle-tag-handle-tab-snap": { main: handleTabSnap, chip: "pop", align: "start" },
  "handle-tag-split-colour-handle": { main: splitColourHandle, chip: "pop", align: "start" },
  "handle-tag-handle-square-tile": { main: handleSquareTile, chip: "pop", align: "center" },
  "handle-tag-account-directory": { main: accountDirectory, chip: null, align: "start" },
  "handle-tag-link-in-bio-capsule": { main: linkInBioCapsule, chip: null, align: "start" },
  "handle-tag-handle-thought": { main: handleThought, chip: "rise", align: "center" },
  "handle-tag-find-my-handle": { main: findMyHandle, chip: null, align: "start" },
  "handle-tag-clear-follow-chip": { main: clearFollowChip, chip: "pop", align: "center" },
};

function build(input: GraphicBuildInput): GraphicBuildResult {
  const ctx = context(input);
  const layout = LAYOUTS[input.variant] ?? LAYOUTS["handle-tag-handle-ribbon"]!;
  // The directory lists every account in its card; every other layout adds the rest as compact rows.
  const below = layout.main === accountDirectory ? [] : belowBlocks(ctx, layout.chip);
  return compose(ctx, layout.main(ctx), below, layout.align);
}

export const handleTagProgram: GraphicProgram = { family: "handle-tag", build };
