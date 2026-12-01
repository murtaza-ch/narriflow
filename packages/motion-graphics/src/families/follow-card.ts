import { mixColour, type Piece } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  actionGlyph,
  avatar,
  blockTextPiece,
  combine,
  contrastText,
  fade,
  fadeFrames,
  fadeScale,
  type GraphicFace,
  graphicFace,
  icon,
  introSpan,
  layeredTracks,
  lineAnchor,
  type Move,
  moveTrack,
  mutedText,
  outroSpan,
  panel,
  type Phases,
  phases,
  pressBeat,
  restBox,
  rise,
  sequentialFades,
  shrink,
  sink,
  softShadow,
  type Step,
  type TextBlock,
  textBlock,
  type ToggleState,
  toggleButton,
} from "../kit";

/**
 * follow-card: creator identity with one follow action and its completed state (families.md §7).
 *
 * - `follow-card-classic` (OpusClip's Follow card): a stacked card, the avatar beside the name and
 *   handle, a wide action pill under them. The card lifts in, the identity follows, the pill
 *   compresses once early in the hold and resolves to the completed label with a check.
 *
 * The avatar is the `avatar` image slot: an uploaded image fills its circle (ticket 10); with none
 * it draws the initials of the name. Right-to-left names mirror the layout. Layout in design
 * units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1).
 */

type Point = { readonly x: number; readonly y: number };

interface Ctx {
  readonly input: GraphicBuildInput;
  readonly u: number;
  readonly ph: Phases;
  readonly centre: Point;
  readonly panel: string;
  readonly ink: string;
  readonly accent: string;
  readonly muted: string;
  readonly title: GraphicFace;
  readonly body: GraphicFace;
  readonly name: string;
  readonly contentExit: Step;
}

function context(input: GraphicBuildInput, timing: { introMs: number; outroMs: number }): Ctx {
  const ph = phases(input.fromMs, input.toMs, timing);
  const panelColour = input.colours.panel!;
  const ink = input.colours.text!;
  return {
    input,
    u: input.u,
    ph,
    centre: input.centerPx,
    panel: panelColour,
    ink,
    accent: input.colours.accent!,
    muted: mutedText(ink, panelColour, 0.38),
    title: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    body: graphicFace(input.fonts.body ?? "Inter"),
    name: input.fields.name?.text ?? "",
    contentExit: { move: combine(sink(10 * input.u), fade()), beat: outroSpan(ph, 0, 0.5) },
  };
}

/** The avatar image slot (disc and initials) draws above every other piece (spec 2.6). */
const AVATAR_Z = 20;
const pop = (from: number): Move => ({ pose: { scale: from }, ease: "outBack", fadeShare: 0.4 });

/** Name and handle blocks at `maxWidth`. */
function identity(ctx: Ctx, sizes: { name: number; nameMin: number; handle: number; handleMin: number }, maxWidth: number, nameLines = 1): { name: TextBlock; handle: TextBlock } {
  const { u, input } = ctx;
  return {
    name: textBlock({ text: ctx.name, font: ctx.title, sizePx: sizes.name * u, minSizePx: sizes.nameMin * u, maxWidth, maxLines: nameLines, lineHeight: 1.24 }, input.measure),
    handle: textBlock({ text: input.fields.handle?.text ?? "", font: ctx.body, sizePx: sizes.handle * u, minSizePx: sizes.handleMin * u, maxWidth }, input.measure),
  };
}

/**
 * The name over the handle, `top` the first cap top, rising in from `from` (intro share). Every line
 * sits against the layout's start edge (`rtl` mirrors it), so a left-to-right handle under a
 * right-to-left name lines up with the name.
 */
function identityLines(ctx: Ctx, blocks: { name: TextBlock; handle: TextBlock }, options: { x1: number; x2: number; top: number; gap: number; rtl: boolean; from: number; exit?: Step }): Piece[] {
  const { input, ph, u } = ctx;
  const pieces: Piece[] = [];
  const rows = [
    { id: "name", block: blocks.name, fill: ctx.ink },
    { id: "handle", block: blocks.handle, fill: ctx.muted },
  ];
  const exit = options.exit ?? ctx.contentExit;
  // Every line fades in turn (neighbouring lines' ink boxes can overlap, `stacking.ts`); they rise staggered.
  const count = rows.reduce((sum, row) => sum + row.block.lines.length, 0);
  const turns = sequentialFades(introSpan(ph, options.from, Math.min(1, Math.min(options.from + 0.08 * (count - 1), 0.7) + 0.36)), exit.beat, count);
  let top = options.top;
  let index = 0;
  for (const row of rows) {
    if (row.block.lines.length === 0) continue;
    row.block.lines.forEach((line, at) => {
    const anchor = lineAnchor(line, (line.direction === "rtl") === options.rtl ? "start" : "end", options.x1, options.x2);
    const turn = turns[index]!;
    const start = Math.min(options.from + 0.08 * index++, 0.7);
    pieces.push(blockTextPiece(row.block, {
      id: at === 0 ? row.id : `${row.id}:${at}`,
      z: 2,
      fromMs: input.fromMs,
      toMs: input.toMs,
      text: line.text,
      fill: row.fill,
      anchor: anchor.anchor,
      track: { ...moveTrack({ x: anchor.x, y: top + line.baseline }, { move: rise(16 * u), beat: introSpan(ph, start, Math.min(1, start + 0.36)) }, exit), o: fadeFrames(turn.fadeIn, turn.fadeOut) },
      language: input.language,
    }));
    });
    top += row.block.height + options.gap;
  }
  return pieces;
}

const blocksHeight = (blocks: { name: TextBlock; handle: TextBlock }, gap: number) =>
  blocks.name.height + blocks.handle.height + (blocks.name.lines.length > 0 && blocks.handle.lines.length > 0 ? gap : 0);

/** The follow and following states, labels fitted to `maxInner`; the glyphs are a plus and a check. */
function followStates(ctx: Ctx, size: number, min: number, glyph: number, maxInner: number, doneFill: string): { idle: ToggleState; done: ToggleState } {
  const { u, input } = ctx;
  const label = (text: string) => textBlock({ text, font: ctx.title, sizePx: size * u, minSizePx: min * u, maxWidth: maxInner }, input.measure);
  return {
    idle: { block: label(input.fields.action?.text ?? ""), glyph: actionGlyph("plus", glyph * u), fill: ctx.accent, ink: contrastText(ctx.accent) },
    done: { block: label(input.fields.completed?.text ?? ""), glyph: icon("check", glyph * 1.3 * u).body, fill: doneFill, ink: ctx.ink },
  };
}

// ——— Follow card ———

const CARD = { width: 680, radius: 40, padX: 44, padY: 44, avatar: 124, avatarGap: 26, name: 50, nameMin: 38, handle: 34, handleMin: 26, lineGap: 10, pillGap: 34, pill: 96, label: 40, labelMin: 28, glyph: 34, glyphGap: 12 } as const;

function followCardClassic(input: GraphicBuildInput): GraphicBuildResult {
  const ctx = context(input, { introMs: 500, outroMs: 300 });
  const { u, ph, centre } = ctx;
  const inner = (CARD.width - 2 * CARD.padX) * u;
  const textWidth = inner - (CARD.avatar + CARD.avatarGap) * u;
  const blocks = identity(ctx, CARD, textWidth, 2);
  const rtl = (blocks.name.lines[0] ?? blocks.handle.lines[0])?.direction === "rtl";
  const rowHeight = Math.max(CARD.avatar * u, blocksHeight(blocks, CARD.lineGap * u));
  const contentHeight = rowHeight + (CARD.pillGap + CARD.pill) * u;
  const cardHeight = contentHeight + 2 * CARD.padY * u;
  const top = centre.y - contentHeight / 2;
  const left = centre.x - inner / 2;
  const right = centre.x + inner / 2;
  const at = (offset: number) => (rtl ? right - offset : left + offset);

  const pieces: Piece[] = [];
  pieces.push(panel({
    id: "card",
    z: 0,
    fromMs: input.fromMs,
    toMs: input.toMs,
    width: CARD.width * u,
    height: cardHeight,
    radius: CARD.radius * u,
    fill: ctx.panel,
    shadow: softShadow(u, 0.24),
    track: moveTrack(centre, { move: { ...combine(rise(46 * u), fadeScale(0.94)), fadeShare: 0.35 }, beat: introSpan(ph, 0, 0.62) }, { move: shrink(0.94), beat: outroSpan(ph, 0.5, 1) }),
  }));

  const rowCentre = top + rowHeight / 2;
  const avatarCentre = { x: at((CARD.avatar / 2) * u), y: rowCentre };
  const avatarFades = layeredTracks(moveTrack(avatarCentre, { move: pop(0.4), beat: introSpan(ph, 0.24, 0.7) }, ctx.contentExit), introSpan(ph, 0.24, 0.56), ctx.contentExit.beat);
  pieces.push(...avatar({
    id: "avatar",
    z: AVATAR_Z,
    fromMs: input.fromMs,
    toMs: input.toMs,
    x: avatarCentre.x,
    y: avatarCentre.y,
    diameter: CARD.avatar * u,
    name: ctx.name,
    slot: "avatar",
    image: input.images.avatar ?? null,
    fill: ctx.accent,
    ink: contrastText(ctx.accent),
    font: ctx.title,
    track: avatarFades.backing,
    inkTrack: avatarFades.foreground,
    language: input.language,
  }, input.measure).pieces);

  const textStart = (CARD.avatar + CARD.avatarGap) * u;
  const x1 = rtl ? left : left + textStart;
  const x2 = rtl ? right - textStart : right;
  pieces.push(...identityLines(ctx, blocks, { x1, x2, top: avatarCentre.y - blocksHeight(blocks, CARD.lineGap * u) / 2, gap: CARD.lineGap * u, rtl, from: 0.34 }));

  const states = followStates(ctx, CARD.label, CARD.labelMin, CARD.glyph, inner - 2 * 40 * u - (CARD.glyph + CARD.glyphGap) * u, mixColour(ctx.panel, ctx.ink, 0.16));
  pieces.push(...toggleButton({
    id: "action",
    z: 1,
    fromMs: input.fromMs,
    toMs: input.toMs,
    centre: { x: centre.x, y: top + rowHeight + (CARD.pillGap + CARD.pill / 2) * u },
    width: inner,
    height: CARD.pill * u,
    radius: (CARD.pill / 2) * u,
    idle: states.idle,
    done: states.done,
    glyphSize: CARD.glyph * u,
    gap: CARD.glyphGap * u,
    enter: { move: combine(rise(18 * u), fadeScale(0.92)), beat: introSpan(ph, 0.5, 1) },
    exit: ctx.contentExit,
    fadeIn: introSpan(ph, 0.5, 0.94),
    fadeOut: ctx.contentExit.beat,
    press: pressBeat(ph),
    settleRise: 8 * u,
    language: input.language,
  }));
  return { pieces, box: restBox(pieces, input.measure, ph, centre) };
}

// ——— Creator follow row ———

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "follow-card-classic": followCardClassic,
};

export const followCardProgram: GraphicProgram = {
  family: "follow-card",
  build: (input) => (VARIANTS[input.variant] ?? followCardClassic)(input),
};
