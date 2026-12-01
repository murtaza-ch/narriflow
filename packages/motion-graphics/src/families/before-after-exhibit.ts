import { ellipsePath, type Piece, roundedRectPath } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  arrowheadPath,
  type Beat,
  blockTextPiece,
  combine,
  contrastText,
  fadeScale,
  graphicFace,
  introSpan,
  inTurn,
  layeredTracks,
  mirrorPieces,
  mixColour,
  moveTrack,
  mutedText,
  neutralTrack,
  outroSpan,
  panelPath,
  phases,
  photoSlot,
  popOpaque,
  readableOn,
  restBox,
  rise,
  shrink,
  shrinkOpaque,
  softShadow,
  type TextBlock,
  textBlock,
  wholeWordBlock,
  wipeClip,
} from "../kit";

/**
 * before-after-exhibit: two uploaded stills side by side with labels and a one-line verdict
 * (families-2.md §56). Two fixed windows, no draggable wipe, nothing overlaid on either image.
 *
 * - `before-after-exhibit-side-by-side`: two equal windows side by side, labels as pills under each,
 *   an accent arrow drawing from the first to the second between them, the verdict below.
 * - `before-after-exhibit-stacked`: two landscape windows stacked, labels to their left (end-aligned
 *   towards the window), the verdict in an accent bar at the bottom.
 * - `before-after-exhibit-versus-split`: windows side by side with a small accent arrow disc in the
 *   gap between them, labels above each window, the verdict as a footer under a divider.
 *
 * Both windows are image slots (soft image-glyph placeholders until uploads land, each tinted apart),
 * at the graphic's highest z; they only fade and settle from 94%. Labels, arrows and the verdict stay
 * beside, above or below them. Labels use the body font, the verdict the title font. Right-to-left
 * text mirrors the layout, so "before" still comes first in reading order and the arrow follows it.
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1).
 */

const CARD = { radius: 32, pad: 32 } as const;
const SIDE = { width: 840, window: { w: 340, h: 420, r: 22 }, pillGap: 18, pillH: 50, pillPadX: 22, label: 26, labelMin: 19, verdictGap: 26, verdict: 40, verdictMin: 30, arrow: 6, head: 24 } as const;
const STACK = { label: 220, labelGap: 24, window: { w: 456, h: 256, r: 20 }, rowGap: 20, labelSize: 30, labelMin: 22, barGap: 24, barPadX: 24, barPadY: 18, barR: 20, verdict: 34, verdictMin: 26 } as const;
const VERSUS = { width: 840, window: { w: 352, h: 440, r: 22 }, labelGap: 14, label: 28, labelMin: 20, disc: 60, footerGap: 24, rule: 2, ruleGap: 20, verdict: 36, verdictMin: 28 } as const;
const Z = { card: 0, accent: 1, accentMark: 2, text: 3, before: 20, after: 22 } as const;
export const BEFORE_AFTER_TIMING = { introMs: 680, outroMs: 280 } as const;

interface Frame {
  readonly input: GraphicBuildInput;
  readonly pieces: Piece[];
  readonly ph: ReturnType<typeof phases>;
  readonly contentOut: Beat;
  readonly accentOut: Beat;
}

interface Copy {
  readonly before: TextBlock;
  readonly after: TextBlock;
  readonly verdict: TextBlock;
}

/**
 * Where a line sits in the left-to-right layout this program mirrors for right-to-left text
 * (`mirrorPieces` moves a left-anchored line to the mirrored right edge): visual left, centre or right.
 */
function visualAnchor(line: { readonly width: number }, align: "left" | "center" | "right", x1: number, x2: number): { x: number; anchor: "baseline-left" | "baseline-center" } {
  if (align === "center") return { x: (x1 + x2) / 2, anchor: "baseline-center" };
  return { x: align === "left" ? x1 : x2 - line.width, anchor: "baseline-left" };
}

function begin(input: GraphicBuildInput): Frame {
  const ph = phases(input.fromMs, input.toMs, BEFORE_AFTER_TIMING);
  return { input, pieces: [], ph, contentOut: outroSpan(ph, 0, 0.5), accentOut: outroSpan(ph, 0.2, 0.5) };
}

function finish(frame: Frame, copy: Copy): GraphicBuildResult {
  const { input, ph } = frame;
  const rtl = [copy.verdict, copy.before, copy.after].find((block) => block.lines.length > 0)?.direction === "rtl";
  const pieces = rtl ? mirrorPieces(frame.pieces, input.centerPx.x, input.measure) : frame.pieces;
  return { pieces, box: restBox(pieces, input.measure, ph, input.centerPx) };
}

function card(frame: Frame, width: number, height: number) {
  const { input, ph } = frame;
  const u = input.u;
  frame.pieces.push({
    id: "card",
    kind: "shape",
    z: Z.card,
    fromMs: input.fromMs,
    toMs: input.toMs,
    track: moveTrack(input.centerPx, { move: { ...combine(rise(30 * u), fadeScale(0.96)), fadeShare: 0.35 }, beat: introSpan(ph, 0, 0.5) }, { move: shrink(0.96), beat: outroSpan(ph, 0.5, 1) }),
    path: panelPath(width, height, CARD.radius * u),
    fill: { colour: input.colours.panel! },
    shadows: [softShadow(u, 0.24)],
  });
}

/** One image window centred at `at`; the after window lands a beat later than the before one. */
function still(frame: Frame, slot: "beforeImage" | "afterImage", at: { x: number; y: number }, w: number, h: number, r: number) {
  const { input, ph, contentOut } = frame;
  const { u } = input;
  const panel = input.colours.panel!;
  const ink = input.colours.text!;
  const after = slot === "afterImage";
  const start = after ? 0.36 : 0.22;
  const tracks = layeredTracks(moveTrack(at, { move: fadeScale(0.94), beat: introSpan(ph, start, start + 0.44) }, null), introSpan(ph, start, start + 0.36), contentOut);
  frame.pieces.push(...photoSlot({
    id: after ? "after" : "before",
    z: after ? Z.after : Z.before,
    fromMs: input.fromMs,
    toMs: input.toMs,
    x: at.x,
    y: at.y,
    width: w * u,
    height: h * u,
    radius: r * u,
    slot,
    image: input.images[slot] ?? null,
    fill: mixColour(panel, ink, after ? 0.16 : 0.1),
    ink: mixColour(panel, ink, after ? 0.38 : 0.3),
    track: tracks.backing,
    inkTrack: tracks.foreground,
  }).pieces);
}

/** A block's lines from `top`, aligned between x1 and x2, fading in one after another. */
function lines(frame: Frame, id: string, block: TextBlock, top: number, x1: number, x2: number, align: "start" | "center" | "end", fill: string, fadeIn: Beat) {
  const { input, contentOut } = frame;
  const pieces = block.lines.map((line, index) => {
    const at = visualAnchor(line, align === "start" ? "left" : align === "end" ? "right" : "center", x1, x2);
    return blockTextPiece(block, { id: `${id}:${index}`, z: Z.text, fromMs: input.fromMs, toMs: input.toMs, text: line.text, fill, anchor: at.anchor, track: { x: [[fadeIn.startMs, at.x]], y: [[fadeIn.startMs, top + line.baseline]] }, language: input.language });
  });
  frame.pieces.push(...inTurn(pieces, fadeIn, { startMs: contentOut.startMs, durMs: contentOut.durMs / 2 }));
}

function sideBySide(input: GraphicBuildInput): GraphicBuildResult {
  const { u, measure, fields } = input;
  const frame = begin(input);
  const { ph } = frame;
  const centre = input.centerPx;
  const panel = input.colours.panel!;
  const ink = input.colours.text!;
  const accent = input.colours.accent!;
  const titleBold = graphicFace(input.fonts.title ?? "Inter Tight", "bold");
  const bodyBold = graphicFace(input.fonts.body ?? "Inter", "bold");
  const inner = (SIDE.width - 2 * CARD.pad) * u;
  const winW = SIDE.window.w * u;
  const winH = SIDE.window.h * u;
  const pillMax = winW - 2 * SIDE.pillPadX * u;
  const copy: Copy = {
    before: textBlock({ text: fields.beforeLabel?.text ?? "", font: bodyBold, sizePx: SIDE.label * u, minSizePx: SIDE.labelMin * u, maxWidth: pillMax }, measure),
    after: textBlock({ text: fields.afterLabel?.text ?? "", font: bodyBold, sizePx: SIDE.label * u, minSizePx: SIDE.labelMin * u, maxWidth: pillMax }, measure),
    verdict: wholeWordBlock({ text: fields.verdict?.text ?? "", font: titleBold, sizePx: SIDE.verdict * u, minSizePx: SIDE.verdictMin * u, maxWidth: inner, maxLines: 2, lineHeight: 1.14 }, measure),
  };
  const hasPills = copy.before.lines.length > 0 || copy.after.lines.length > 0;
  const pillsTop = winH + SIDE.pillGap * u;
  const afterPills = hasPills ? pillsTop + SIDE.pillH * u : winH;
  const verdictTop = afterPills + SIDE.verdictGap * u;
  const contentH = copy.verdict.lines.length > 0 ? verdictTop + copy.verdict.height : afterPills;
  const height = contentH + 2 * CARD.pad * u;
  const top = centre.y - height / 2 + CARD.pad * u;
  const left = centre.x - inner / 2;
  const right = centre.x + inner / 2;
  const winY = top + winH / 2;
  const beforeX = left + winW / 2;
  const afterX = right - winW / 2;

  card(frame, SIDE.width * u, height);
  still(frame, "beforeImage", { x: beforeX, y: winY }, SIDE.window.w, SIDE.window.h, SIDE.window.r);
  still(frame, "afterImage", { x: afterX, y: winY }, SIDE.window.w, SIDE.window.h, SIDE.window.r);

  // The arrow draws across the gap from the before window to the after window; its head lands last.
  const x1 = left + winW + 20 * u;
  const tip = right - winW - 20 * u;
  const headL = SIDE.head * u;
  const draw = introSpan(ph, 0.5, 0.74);
  const shaftBox = { x1, y1: winY - SIDE.arrow * u, x2: tip - headL * 0.6, y2: winY + SIDE.arrow * u };
  frame.pieces.push({
    id: "arrow",
    kind: "shape",
    z: Z.accent,
    fromMs: input.fromMs,
    toMs: input.toMs,
    track: { x: [[draw.startMs, (shaftBox.x1 + shaftBox.x2) / 2]], y: [[draw.startMs, winY]] },
    path: roundedRectPath(-(shaftBox.x2 - shaftBox.x1) / 2, -(SIDE.arrow / 2) * u, shaftBox.x2 - shaftBox.x1, SIDE.arrow * u, (SIDE.arrow / 2) * u),
    fill: { colour: accent },
    clip: wipeClip(shaftBox, "left", draw, frame.accentOut),
  });
  frame.pieces.push({
    id: "arrow-head",
    kind: "shape",
    z: Z.accent,
    fromMs: input.fromMs,
    toMs: input.toMs,
    track: moveTrack({ x: tip, y: winY }, { move: popOpaque(0), beat: introSpan(ph, 0.66, 0.84) }, { move: shrinkOpaque(), beat: frame.accentOut }),
    path: arrowheadPath(headL, headL * 1.05, 0.2),
    fill: { colour: accent },
  });

  const pill = (id: string, block: TextBlock, x: number, fill: string, textFill: string, start: number) => {
    const line = block.lines[0];
    if (!line) return;
    const w = line.width + 2 * SIDE.pillPadX * u;
    const at = { x, y: top + pillsTop + (SIDE.pillH / 2) * u };
    const beat = introSpan(ph, start, start + 0.28);
    const tracks = layeredTracks(moveTrack(at, { move: rise(10 * u), beat }, null), beat, frame.contentOut);
    frame.pieces.push({ id: `${id}-pill`, kind: "shape", z: Z.accent, fromMs: input.fromMs, toMs: input.toMs, track: tracks.backing, path: panelPath(w, SIDE.pillH * u, (SIDE.pillH / 2) * u), fill: { colour: fill } });
    const text = layeredTracks(moveTrack({ x, y: at.y + (bodyBold.capHeight * block.sizePx) / 2 }, { move: rise(10 * u), beat }, null), beat, frame.contentOut).foreground;
    frame.pieces.push(blockTextPiece(block, { id: `${id}-label`, z: Z.text, fromMs: input.fromMs, toMs: input.toMs, text: line.text, fill: textFill, anchor: "baseline-center", track: text, language: input.language }));
  };
  const quiet = neutralTrack(panel, ink, 0.12);
  pill("before", copy.before, beforeX, quiet, ink, 0.48);
  pill("after", copy.after, afterX, accent, contrastText(accent), 0.6);
  if (copy.verdict.lines.length > 0) lines(frame, "verdict", copy.verdict, top + verdictTop, left, right, "center", ink, introSpan(ph, 0.7, 1));
  return finish(frame, copy);
}

function stacked(input: GraphicBuildInput): GraphicBuildResult {
  const { u, measure, fields } = input;
  const frame = begin(input);
  const { ph } = frame;
  const centre = input.centerPx;
  const panel = input.colours.panel!;
  const ink = input.colours.text!;
  const accent = input.colours.accent!;
  const titleBold = graphicFace(input.fonts.title ?? "Inter Tight", "bold");
  const bodyBold = graphicFace(input.fonts.body ?? "Inter", "bold");
  const winW = STACK.window.w * u;
  const winH = STACK.window.h * u;
  // Both labels blank: the label column collapses and the windows centre on the card.
  const labelled = (fields.beforeLabel?.text ?? "").trim() !== "" || (fields.afterLabel?.text ?? "").trim() !== "";
  const labelW = labelled ? STACK.label * u : 0;
  const inner = labelW + (labelled ? STACK.labelGap * u : 0) + winW;
  const width = inner + 2 * CARD.pad * u;
  const barInner = inner - 2 * STACK.barPadX * u;
  const copy: Copy = {
    before: wholeWordBlock({ text: fields.beforeLabel?.text ?? "", font: bodyBold, sizePx: STACK.labelSize * u, minSizePx: STACK.labelMin * u, maxWidth: STACK.label * u, maxLines: 2, lineHeight: 1.15 }, measure),
    after: wholeWordBlock({ text: fields.afterLabel?.text ?? "", font: bodyBold, sizePx: STACK.labelSize * u, minSizePx: STACK.labelMin * u, maxWidth: STACK.label * u, maxLines: 2, lineHeight: 1.15 }, measure),
    verdict: wholeWordBlock({ text: fields.verdict?.text ?? "", font: titleBold, sizePx: STACK.verdict * u, minSizePx: STACK.verdictMin * u, maxWidth: barInner, maxLines: 2, lineHeight: 1.14 }, measure),
  };
  const pairH = 2 * winH + STACK.rowGap * u;
  const barH = copy.verdict.lines.length > 0 ? copy.verdict.height + 2 * STACK.barPadY * u : 0;
  const contentH = pairH + (barH > 0 ? STACK.barGap * u + barH : 0);
  const height = contentH + 2 * CARD.pad * u;
  const top = centre.y - height / 2 + CARD.pad * u;
  const left = centre.x - inner / 2;
  const winX = left + inner - winW / 2;
  const rows = [
    { slot: "beforeImage" as const, block: copy.before, y: top + winH / 2, fill: mutedText(ink, panel, 0.3), start: 0.5 },
    { slot: "afterImage" as const, block: copy.after, y: top + winH + STACK.rowGap * u + winH / 2, fill: readableOn(accent, panel), start: 0.62 },
  ];

  card(frame, width, height);
  for (const row of rows) {
    still(frame, row.slot, { x: winX, y: row.y }, STACK.window.w, STACK.window.h, STACK.window.r);
    if (row.block.lines.length > 0) lines(frame, row.slot === "afterImage" ? "after-label" : "before-label", row.block, row.y - row.block.height / 2 + 0.12 * row.block.sizePx, left, left + labelW, "end", row.fill, introSpan(ph, row.start, row.start + 0.3));
  }
  if (barH > 0) {
    const barAt = { x: centre.x, y: top + pairH + STACK.barGap * u + barH / 2 };
    const beat = introSpan(ph, 0.62, 0.86);
    frame.pieces.push({
      id: "verdict-bar",
      kind: "shape",
      z: Z.accent,
      fromMs: input.fromMs,
      toMs: input.toMs,
      track: { x: [[beat.startMs, barAt.x]], y: [[beat.startMs, barAt.y]] },
      path: roundedRectPath(-inner / 2, -barH / 2, inner, barH, STACK.barR * u),
      fill: { colour: accent },
      clip: wipeClip({ x1: left, y1: barAt.y - barH / 2, x2: left + inner, y2: barAt.y + barH / 2 }, "left", beat, frame.accentOut),
    });
    lines(frame, "verdict", copy.verdict, barAt.y - barH / 2 + STACK.barPadY * u, left, left + inner, "center", contrastText(accent), introSpan(ph, 0.78, 1));
  }
  return finish(frame, copy);
}

function versusSplit(input: GraphicBuildInput): GraphicBuildResult {
  const { u, measure, fields } = input;
  const frame = begin(input);
  const { ph } = frame;
  const centre = input.centerPx;
  const panel = input.colours.panel!;
  const ink = input.colours.text!;
  const accent = input.colours.accent!;
  const titleBold = graphicFace(input.fonts.title ?? "Inter Tight", "bold");
  const bodyBold = graphicFace(input.fonts.body ?? "Inter", "bold");
  const inner = (VERSUS.width - 2 * CARD.pad) * u;
  const winW = VERSUS.window.w * u;
  const winH = VERSUS.window.h * u;
  const copy: Copy = {
    before: textBlock({ text: fields.beforeLabel?.text ?? "", font: bodyBold, sizePx: VERSUS.label * u, minSizePx: VERSUS.labelMin * u, maxWidth: winW }, measure),
    after: textBlock({ text: fields.afterLabel?.text ?? "", font: bodyBold, sizePx: VERSUS.label * u, minSizePx: VERSUS.labelMin * u, maxWidth: winW }, measure),
    verdict: wholeWordBlock({ text: fields.verdict?.text ?? "", font: titleBold, sizePx: VERSUS.verdict * u, minSizePx: VERSUS.verdictMin * u, maxWidth: inner, maxLines: 2, lineHeight: 1.14 }, measure),
  };
  const labelH = Math.max(copy.before.height, copy.after.height);
  const winTop = labelH > 0 ? labelH + VERSUS.labelGap * u : 0;
  const ruleTop = winTop + winH + VERSUS.footerGap * u;
  const verdictTop = ruleTop + VERSUS.rule * u + VERSUS.ruleGap * u;
  const contentH = copy.verdict.lines.length > 0 ? verdictTop + copy.verdict.height : winTop + winH;
  const height = contentH + 2 * CARD.pad * u;
  const top = centre.y - height / 2 + CARD.pad * u;
  const left = centre.x - inner / 2;
  const right = centre.x + inner / 2;
  const winY = top + winTop + winH / 2;
  const beforeX = left + winW / 2;
  const afterX = right - winW / 2;

  card(frame, VERSUS.width * u, height);
  still(frame, "beforeImage", { x: beforeX, y: winY }, VERSUS.window.w, VERSUS.window.h, VERSUS.window.r);
  still(frame, "afterImage", { x: afterX, y: winY }, VERSUS.window.w, VERSUS.window.h, VERSUS.window.r);

  // The disc between the windows, with an arrow pointing from before to after.
  const discR = (VERSUS.disc / 2) * u;
  const discTrack = moveTrack({ x: centre.x, y: winY }, { move: popOpaque(0), beat: introSpan(ph, 0.5, 0.76) }, { move: shrinkOpaque(), beat: frame.accentOut });
  frame.pieces.push({ id: "disc", kind: "shape", z: Z.accent, fromMs: input.fromMs, toMs: input.toMs, track: discTrack, path: ellipsePath(0, 0, discR), fill: { colour: accent } });
  const arm = discR * 0.5;
  const arrow = [
    ...roundedRectPath(-arm, -2.5 * u, arm * 1.25, 5 * u, 2.5 * u),
    ...arrowheadPath(discR * 0.38, discR * 0.56, 0).map((cmd) => (cmd[0] === "M" || cmd[0] === "L" ? ([cmd[0], cmd[1] + arm, cmd[2]] as typeof cmd) : cmd)),
  ];
  frame.pieces.push({ id: "disc-arrow", kind: "shape", z: Z.accentMark, fromMs: input.fromMs, toMs: input.toMs, track: discTrack, path: arrow, fill: { colour: contrastText(accent) } });

  if (copy.before.lines.length > 0) lines(frame, "before-label", copy.before, top + labelH - copy.before.height, beforeX - winW / 2, beforeX + winW / 2, "center", mutedText(ink, panel, 0.3), introSpan(ph, 0.44, 0.7));
  if (copy.after.lines.length > 0) lines(frame, "after-label", copy.after, top + labelH - copy.after.height, afterX - winW / 2, afterX + winW / 2, "center", ink, introSpan(ph, 0.56, 0.82));
  if (copy.verdict.lines.length > 0) {
    const reveal = introSpan(ph, 0.6, 0.84);
    const y = top + ruleTop + (VERSUS.rule / 2) * u;
    frame.pieces.push({
      id: "rule",
      kind: "shape",
      z: Z.accent,
      fromMs: input.fromMs,
      toMs: input.toMs,
      track: { x: [[reveal.startMs, centre.x]], y: [[reveal.startMs, y]] },
      path: roundedRectPath(-inner / 2, -(VERSUS.rule / 2) * u, inner, VERSUS.rule * u, (VERSUS.rule / 2) * u),
      fill: { colour: neutralTrack(panel, ink, 0.18) },
      clip: wipeClip({ x1: left, y1: y - 4 * u, x2: right, y2: y + 4 * u }, "left", reveal, frame.accentOut),
    });
    lines(frame, "verdict", copy.verdict, top + verdictTop, left, right, "center", ink, introSpan(ph, 0.72, 1));
  }
  return finish(frame, copy);
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "before-after-exhibit-side-by-side": sideBySide,
  "before-after-exhibit-stacked": stacked,
  "before-after-exhibit-versus-split": versusSplit,
};

export const beforeAfterExhibitProgram: GraphicProgram = {
  family: "before-after-exhibit",
  build: (input) => (VARIANTS[input.variant] ?? sideBySide)(input),
};
