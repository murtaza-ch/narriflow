import { type Clip, type Frames, mixColour, type Piece, roundedRectPath } from "@narriflow/caption-scene";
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
  POINTER_LEAD_MS,
  POINTER_TAIL_MS,
  pointerTap,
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
 * - `follow-card-creator-follow-row`: one slim row, avatar, identity and a compact action on one
 *   line. The avatar pops, the row wipes out of it, the action pops last; a cursor presses it when
 *   the hold has room, and on exit the row retracts back into the avatar.
 *
 * The avatar is the `avatar` image slot: an uploaded image fills its circle (ticket 10); with none
 * it draws the initials of the name. Right-to-left names mirror both layouts. Layout in design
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

const stateWidth = (state: ToggleState, glyph: number, gap: number) => {
  const text = state.block.lines[0]?.width ?? 0;
  return glyph + (text > 0 ? gap : 0) + text;
};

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

const ROW = { height: 128, maxWidth: 860, minWidth: 560, inset: 16, avatar: 96, gap: 22, name: 40, nameMin: 26, handle: 28, handleMin: 22, lineGap: 6, button: 76, label: 32, labelMin: 24, glyph: 26, glyphGap: 10, buttonPadX: 28, minButton: 180, cursor: 60 } as const;

function creatorFollowRow(input: GraphicBuildInput): GraphicBuildResult {
  const ctx = context(input, { introMs: 560, outroMs: 360 });
  const { u, ph, centre } = ctx;
  const states = followStates(ctx, ROW.label, ROW.labelMin, ROW.glyph, 240 * u, mixColour(ctx.panel, ctx.ink, 0.16));
  const labelWidth = Math.max(stateWidth(states.idle, ROW.glyph * u, ROW.glyphGap * u), stateWidth(states.done, ROW.glyph * u, ROW.glyphGap * u));
  const buttonWidth = Math.max(ROW.minButton * u, labelWidth + 2 * ROW.buttonPadX * u);
  // The action sits as far in from the row's end as it is from the row's top and bottom.
  const buttonEnd = ((ROW.height - ROW.button) / 2) * u;
  const fixed = (ROW.inset + ROW.avatar + 2 * ROW.gap) * u + buttonEnd + buttonWidth;
  const textMax = ROW.maxWidth * u - fixed;
  const blocks = identity(ctx, ROW, textMax);
  const textWidth = Math.max(blocks.name.width, blocks.handle.width);
  const width = Math.min(ROW.maxWidth * u, Math.max(ROW.minWidth * u, fixed + textWidth));
  const height = ROW.height * u;
  const rtl = (blocks.name.lines[0] ?? blocks.handle.lines[0] ?? states.idle.block.lines[0])?.direction === "rtl";
  const side = rtl ? -1 : 1;
  const left = centre.x - width / 2;
  const at = (offset: number) => (rtl ? left + width - offset : left + offset);

  const avatarCentre = { x: at((ROW.inset + ROW.avatar / 2) * u), y: centre.y };
  const avatarIn = introSpan(ph, 0, 0.36);
  const wipe = introSpan(ph, 0.24, 0.72);
  const retract = outroSpan(ph, 0.28, 0.72);
  const avatarOut = outroSpan(ph, 0.62, 1);
  const pieces: Piece[] = [];

  // The row opens out of the avatar through a rounded clip and folds back into it on exit. It is
  // opaque throughout: the clip, not opacity, reveals it, so nothing translucent stacks on it.
  const avatarOffset = avatarCentre.x - centre.x;
  const closed = avatarOffset + side * (ROW.avatar / 2) * u;
  const margin = 4 * u;
  const opened = side * (width / 2 + margin);
  const reach: Frames = [[wipe.startMs, closed], [wipe.startMs + wipe.durMs, opened, "outQuint"], [retract.startMs, opened], [retract.startMs + retract.durMs, closed, "inOut"]];
  const fixedEdge: Frames = [[wipe.startMs, avatarOffset - side * (ROW.avatar / 2 + ROW.inset) * u - side * margin]];
  const clip: Clip = { x1: side === 1 ? fixedEdge : reach, x2: side === 1 ? reach : fixedEdge, y1: [[wipe.startMs, -height / 2 - margin]], y2: [[wipe.startMs, height / 2 + margin]], radius: height / 2 + margin };
  pieces.push({
    id: "row",
    kind: "shape",
    z: 0,
    fromMs: wipe.startMs,
    toMs: retract.startMs + retract.durMs,
    track: { x: [[wipe.startMs, centre.x]], y: [[wipe.startMs, centre.y]] },
    clip,
    path: roundedRectPath(-width / 2, -height / 2, width, height, height / 2),
    fill: { colour: ctx.panel },
  });

  const avatarEnter: Step = { move: pop(0.3), beat: avatarIn };
  const avatarExit: Step = { move: shrink(0.6), beat: avatarOut };
  const half = (beat: { startMs: number; durMs: number }, second: boolean) => ({ startMs: beat.startMs + (second ? beat.durMs / 2 : 0), durMs: beat.durMs / 2 });
  const avatarGeometry = moveTrack(avatarCentre, avatarEnter, avatarExit);
  pieces.push(...avatar({
    id: "avatar",
    z: AVATAR_Z,
    fromMs: input.fromMs,
    toMs: input.toMs,
    x: avatarCentre.x,
    y: avatarCentre.y,
    diameter: ROW.avatar * u,
    name: ctx.name,
    slot: "avatar",
    image: input.images.avatar ?? null,
    fill: ctx.accent,
    ink: contrastText(ctx.accent),
    font: ctx.title,
    track: { ...avatarGeometry, o: fadeFrames(half(avatarIn, false), half(avatarOut, true)) },
    inkTrack: { ...avatarGeometry, o: fadeFrames(half(avatarIn, true), half(avatarOut, false)) },
    language: input.language,
  }, input.measure).pieces);

  const textStart = (ROW.inset + ROW.avatar + ROW.gap) * u;
  // The text column is what the row leaves between the avatar and the action.
  const column = width - fixed;
  const x1 = rtl ? at(textStart) - column : at(textStart);
  const x2 = rtl ? at(textStart) : at(textStart) + column;
  const textExit: Step = { ...ctx.contentExit, beat: outroSpan(ph, 0, 0.3) };
  pieces.push(...identityLines(ctx, blocks, { x1, x2, top: centre.y - blocksHeight(blocks, ROW.lineGap * u) / 2, gap: ROW.lineGap * u, rtl, from: 0.46, exit: textExit }));

  const buttonCentre = { x: at(width - buttonEnd - buttonWidth / 2), y: centre.y };
  // Early enough that the cursor has left before the middle of a default graphic (the preview poster).
  const press = pressBeat(ph, 0.22, 700);
  pieces.push(...toggleButton({
    id: "action",
    z: 1,
    fromMs: input.fromMs,
    toMs: input.toMs,
    centre: buttonCentre,
    width: buttonWidth,
    height: ROW.button * u,
    radius: (ROW.button / 2) * u,
    idle: states.idle,
    done: states.done,
    glyphSize: ROW.glyph * u,
    gap: ROW.glyphGap * u,
    enter: { move: pop(0.5), beat: introSpan(ph, 0.62, 1) },
    exit: { move: shrink(0.7), beat: outroSpan(ph, 0, 0.3) },
    fadeIn: introSpan(ph, 0.62, 0.96),
    fadeOut: outroSpan(ph, 0, 0.3),
    press,
    settleRise: 6 * u,
    language: input.language,
  }));

  const demo = press.pressMs - POINTER_LEAD_MS >= ph.introEnd + 40 && press.pressMs + POINTER_TAIL_MS <= ph.outroStart - 20;
  if (demo) {
    const target = { x: buttonCentre.x + side * buttonWidth * 0.16, y: buttonCentre.y + ROW.button * 0.14 * u };
    pieces.push(...pointerTap({ id: "pointer", z: 4, target, approach: { dx: 130 * u, dy: 110 * u }, tapMs: press.pressMs, size: ROW.cursor * u, fill: "#FFFFFF", outline: "#111111", rippleColour: contrastText(ctx.accent), rippleRadius: 40 * u }));
  }
  return { pieces, box: restBox(pieces, input.measure, ph, centre) };
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "follow-card-classic": followCardClassic,
  "follow-card-creator-follow-row": creatorFollowRow,
};

export const followCardProgram: GraphicProgram = {
  family: "follow-card",
  build: (input) => (VARIANTS[input.variant] ?? followCardClassic)(input),
};
