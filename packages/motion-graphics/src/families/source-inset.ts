import { type Piece, roundedRectPath } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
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
  outroSpan,
  panelPath,
  phases,
  photoSlot,
  restBox,
  rise,
  shrink,
  softShadow,
  type TextBlock,
  textBlock,
  wholeWordBlock,
  wipeClip,
} from "../kit";

/**
 * source-inset: an uploaded still (screenshot, photo, chart) with its credit and a line saying what
 * to notice (families-2.md §55). Authored evidence only: nothing claims the still was checked.
 *
 * - `source-inset-captioned-still`: a landscape window on a card; the note in the title font under it
 *   beside an accent bar, the credit small at the bottom-left; the card rises 30u.
 * - `source-inset-side-note`: a portrait-ish window on the left, the note and credit stacked in a
 *   column to its right, joined by a short accent connector that draws from the window's edge.
 * - `source-inset-exhibit-tag`: a window with an accent tab carrying the credit hung under its left
 *   edge, the note beneath.
 *
 * The window is an image slot: the soft image-glyph placeholder until a still is uploaded, then the
 * upload cover-fit in the same rounded window. It only fades and settles from a slightly smaller
 * size, takes the graphic's highest z (images are topmost), and nothing is drawn on it: the note,
 * credit, tab and connector sit beside or below it. Right-to-left text mirrors the layout.
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1).
 */

const CARD = { radius: 32, pad: 34 } as const;
const STILL = { width: 820, window: { w: 752, h: 423, r: 22 }, noteGap: 28, bar: 6, barGap: 22, note: 40, noteMin: 30, creditGap: 16, credit: 26, creditMin: 20 } as const;
const SIDE = { width: 860, pad: 32, window: { w: 360, h: 460, r: 22 }, gap: 60, note: 38, noteMin: 28, noteLines: 6, creditGap: 18, credit: 24, creditMin: 19, line: 5 } as const;
const TAG = { width: 800, window: { w: 732, h: 412, r: 22 }, tabH: 50, tabPadX: 20, tabR: 14, credit: 24, creditMin: 18, noteGap: 24, note: 38, noteMin: 28 } as const;
const Z = { card: 0, accent: 1, text: 3, photo: 20 } as const;
export const SOURCE_INSET_TIMING = { introMs: 640, outroMs: 280 } as const;

interface Frame {
  readonly input: GraphicBuildInput;
  readonly pieces: Piece[];
  readonly ph: ReturnType<typeof phases>;
  readonly contentOut: Beat;
  /** Accent shapes (bar, connector, tab) wipe away after the text on them has faded. */
  readonly accentOut: Beat;
}

/** The card (rises 30u, opaque before anything lands on it, leaves after its content). */
/**
 * Where a line sits in the left-to-right layout this program mirrors for right-to-left text
 * (`mirrorPieces` moves a left-anchored line to the mirrored right edge): visual left, centre or right.
 */
function visualAnchor(line: { readonly width: number }, align: "left" | "center" | "right", x1: number, x2: number): { x: number; anchor: "baseline-left" | "baseline-center" } {
  if (align === "center") return { x: (x1 + x2) / 2, anchor: "baseline-center" };
  return { x: align === "left" ? x1 : x2 - line.width, anchor: "baseline-left" };
}

function card(frame: Frame, width: number, height: number, centre: { x: number; y: number }) {
  const { input, ph } = frame;
  const u = input.u;
  frame.pieces.push({
    id: "card",
    kind: "shape",
    z: Z.card,
    fromMs: input.fromMs,
    toMs: input.toMs,
    track: moveTrack(centre, { move: { ...combine(rise(30 * u), fadeScale(0.96)), fadeShare: 0.35 }, beat: introSpan(ph, 0, 0.5) }, { move: shrink(0.96), beat: outroSpan(ph, 0.5, 1) }),
    path: panelPath(width, height, CARD.radius * u),
    fill: { colour: input.colours.panel! },
    shadows: [softShadow(u, 0.24)],
  });
}

/** The image window centred at `at`: placeholder or upload, settling from 94% while it fades in. */
function still(frame: Frame, at: { x: number; y: number }, w: number, h: number, r: number) {
  const { input, ph, contentOut } = frame;
  const { u } = input;
  const panel = input.colours.panel!;
  const ink = input.colours.text!;
  const tracks = layeredTracks(moveTrack(at, { move: fadeScale(0.94), beat: introSpan(ph, 0.24, 0.74) }, null), introSpan(ph, 0.24, 0.66), contentOut);
  frame.pieces.push(...photoSlot({
    id: "image",
    z: Z.photo,
    fromMs: input.fromMs,
    toMs: input.toMs,
    x: at.x,
    y: at.y,
    width: w * u,
    height: h * u,
    radius: r * u,
    slot: "image",
    image: input.images.image ?? null,
    fill: mixColour(panel, ink, 0.12),
    ink: mixColour(panel, ink, 0.34),
    track: tracks.backing,
    inkTrack: tracks.foreground,
  }).pieces);
}

/** A block's lines at `top`, aligned `align` between x1 and x2, fading in one after another. */
function lines(frame: Frame, id: string, block: TextBlock, top: number, x1: number, x2: number, fill: string, fadeIn: Beat) {
  const { input, contentOut } = frame;
  const pieces = block.lines.map((line, index) => {
    const at = visualAnchor(line, "left", x1, x2);
    return blockTextPiece(block, { id: `${id}:${index}`, z: Z.text, fromMs: input.fromMs, toMs: input.toMs, text: line.text, fill, anchor: at.anchor, track: { x: [[fadeIn.startMs, at.x]], y: [[fadeIn.startMs, top + line.baseline]] }, language: input.language });
  });
  frame.pieces.push(...inTurn(pieces, fadeIn, { startMs: contentOut.startMs, durMs: contentOut.durMs / 2 }));
}

const isRtl = (blocks: readonly TextBlock[]) => blocks.find((block) => block.lines.length > 0)?.direction === "rtl";

function begin(input: GraphicBuildInput): Frame {
  const ph = phases(input.fromMs, input.toMs, SOURCE_INSET_TIMING);
  return { input, pieces: [], ph, contentOut: outroSpan(ph, 0, 0.5), accentOut: outroSpan(ph, 0.22, 0.5) };
}

function finish(frame: Frame, blocks: readonly TextBlock[]): GraphicBuildResult {
  const { input, ph } = frame;
  const pieces = isRtl(blocks) ? mirrorPieces(frame.pieces, input.centerPx.x, input.measure) : frame.pieces;
  return { pieces, box: restBox(pieces, input.measure, ph, input.centerPx) };
}

/** An accent bar (a rounded rect) that grows down over `beat` and leaves with the content. */
function accentBar(frame: Frame, id: string, x: number, y1: number, y2: number, width: number, beat: Beat) {
  const { input } = frame;
  const box = { x1: x - width / 2, y1, x2: x + width / 2, y2 };
  frame.pieces.push({
    id,
    kind: "shape",
    z: Z.accent,
    fromMs: input.fromMs,
    toMs: input.toMs,
    track: { x: [[beat.startMs, x]], y: [[beat.startMs, (y1 + y2) / 2]] },
    path: roundedRectPath(-width / 2, -(y2 - y1) / 2, width, y2 - y1, width / 2),
    fill: { colour: input.colours.accent! },
    clip: wipeClip(box, "top", beat, frame.accentOut),
  });
}

function captionedStill(input: GraphicBuildInput): GraphicBuildResult {
  const { u, measure, fields } = input;
  const frame = begin(input);
  const { ph } = frame;
  const centre = input.centerPx;
  const panel = input.colours.panel!;
  const ink = input.colours.text!;
  const titleBold = graphicFace(input.fonts.title ?? "Inter Tight", "bold");
  const body = graphicFace(input.fonts.body ?? "Inter");
  const inner = (STILL.width - 2 * CARD.pad) * u;
  const noteIndent = (STILL.bar + STILL.barGap) * u;
  const note = wholeWordBlock({ text: fields.note?.text ?? "", font: titleBold, sizePx: STILL.note * u, minSizePx: STILL.noteMin * u, maxWidth: inner - noteIndent, maxLines: 3, lineHeight: 1.16 }, measure);
  const credit = textBlock({ text: fields.credit?.text ?? "", font: body, sizePx: STILL.credit * u, minSizePx: STILL.creditMin * u, maxWidth: inner }, measure);
  const winH = STILL.window.h * u;
  const noteTop = winH + STILL.noteGap * u;
  const afterNote = note.lines.length > 0 ? noteTop + note.height : winH;
  const creditTop = afterNote + (credit.lines.length > 0 ? (note.lines.length > 0 ? STILL.creditGap : STILL.noteGap) * u : 0);
  const contentH = credit.lines.length > 0 ? creditTop + credit.height : afterNote;
  const height = contentH + 2 * CARD.pad * u;
  const top = centre.y - height / 2 + CARD.pad * u;
  const left = centre.x - inner / 2;

  card(frame, STILL.width * u, height, centre);
  still(frame, { x: centre.x, y: top + winH / 2 }, STILL.window.w, STILL.window.h, STILL.window.r);
  if (note.lines.length > 0) {
    accentBar(frame, "note-bar", left + (STILL.bar / 2) * u, top + noteTop - 4 * u, top + noteTop + note.height - 6 * u, STILL.bar * u, introSpan(ph, 0.5, 0.78));
    lines(frame, "note", note, top + noteTop, left + noteIndent, left + inner, ink, introSpan(ph, 0.56, 0.92));
  }
  if (credit.lines.length > 0) lines(frame, "credit", credit, top + creditTop, left, left + inner, mutedText(ink, panel), introSpan(ph, 0.72, 1));
  return finish(frame, [note, credit]);
}

function sideNote(input: GraphicBuildInput): GraphicBuildResult {
  const { u, measure, fields } = input;
  const frame = begin(input);
  const { ph } = frame;
  const centre = input.centerPx;
  const panel = input.colours.panel!;
  const ink = input.colours.text!;
  const titleBold = graphicFace(input.fonts.title ?? "Inter Tight", "bold");
  const body = graphicFace(input.fonts.body ?? "Inter");
  const columnW = (SIDE.width - 2 * SIDE.pad - SIDE.window.w - SIDE.gap) * u;
  const note = wholeWordBlock({ text: fields.note?.text ?? "", font: titleBold, sizePx: SIDE.note * u, minSizePx: SIDE.noteMin * u, maxWidth: columnW, maxLines: SIDE.noteLines, lineHeight: 1.16 }, measure);
  const credit = wholeWordBlock({ text: fields.credit?.text ?? "", font: body, sizePx: SIDE.credit * u, minSizePx: SIDE.creditMin * u, maxWidth: columnW, maxLines: 2, lineHeight: 1.2 }, measure);
  const winH = SIDE.window.h * u;
  const gap = note.lines.length > 0 && credit.lines.length > 0 ? SIDE.creditGap * u : 0;
  const columnH = note.height + gap + credit.height;
  const contentH = Math.max(winH, columnH);
  const height = contentH + 2 * SIDE.pad * u;
  const left = centre.x - (SIDE.width / 2 - SIDE.pad) * u;
  const winX2 = left + SIDE.window.w * u;
  const colX = winX2 + SIDE.gap * u;
  const colTop = centre.y - columnH / 2;

  card(frame, SIDE.width * u, height, centre);
  still(frame, { x: left + (SIDE.window.w / 2) * u, y: centre.y }, SIDE.window.w, SIDE.window.h, SIDE.window.r);
  const first = note.lines[0] ? { block: note, top: colTop } : credit.lines[0] ? { block: credit, top: colTop + note.height + gap } : null;
  if (first) {
    // The connector draws out of the window's edge to the first line of the column, at its cap middle.
    const y = first.top + (first.block.font.capHeight * first.block.sizePx) / 2;
    const x1 = winX2 + 12 * u;
    const x2 = colX - 14 * u;
    const draw = introSpan(ph, 0.52, 0.74);
    frame.pieces.push({
      id: "connector",
      kind: "shape",
      z: Z.accent,
      fromMs: input.fromMs,
      toMs: input.toMs,
      track: { x: [[draw.startMs, (x1 + x2) / 2]], y: [[draw.startMs, y]] },
      path: roundedRectPath(-(x2 - x1) / 2, -(SIDE.line / 2) * u, x2 - x1, SIDE.line * u, (SIDE.line / 2) * u),
      fill: { colour: input.colours.accent! },
      clip: wipeClip({ x1, y1: y - SIDE.line * u, x2, y2: y + SIDE.line * u }, "left", draw, frame.accentOut),
    });
  }
  if (note.lines.length > 0) lines(frame, "note", note, colTop, colX, colX + columnW, ink, introSpan(ph, 0.62, 0.92));
  if (credit.lines.length > 0) lines(frame, "credit", credit, colTop + note.height + gap, colX, colX + columnW, mutedText(ink, panel), introSpan(ph, 0.74, 1));
  return finish(frame, [note, credit]);
}

function exhibitTag(input: GraphicBuildInput): GraphicBuildResult {
  const { u, measure, fields } = input;
  const frame = begin(input);
  const { ph } = frame;
  const centre = input.centerPx;
  const ink = input.colours.text!;
  const accent = input.colours.accent!;
  const titleBold = graphicFace(input.fonts.title ?? "Inter Tight", "bold");
  const bodyBold = graphicFace(input.fonts.body ?? "Inter", "bold");
  const inner = (TAG.width - 2 * CARD.pad) * u;
  const winW = TAG.window.w * u;
  const winH = TAG.window.h * u;
  const tabInset = TAG.window.r * u;
  const credit = textBlock({ text: fields.credit?.text ?? "", font: bodyBold, sizePx: TAG.credit * u, minSizePx: TAG.creditMin * u, maxWidth: winW - 2 * tabInset - 2 * TAG.tabPadX * u }, measure);
  const note = wholeWordBlock({ text: fields.note?.text ?? "", font: titleBold, sizePx: TAG.note * u, minSizePx: TAG.noteMin * u, maxWidth: inner, maxLines: 3, lineHeight: 1.16 }, measure);
  const tabH = credit.lines.length > 0 ? TAG.tabH * u : 0;
  const noteTop = winH + tabH + TAG.noteGap * u;
  const contentH = note.lines.length > 0 ? noteTop + note.height : winH + tabH;
  const height = contentH + 2 * CARD.pad * u;
  const top = centre.y - height / 2 + CARD.pad * u;
  const winX1 = centre.x - winW / 2;

  card(frame, TAG.width * u, height, centre);
  still(frame, { x: centre.x, y: top + winH / 2 }, TAG.window.w, TAG.window.h, TAG.window.r);
  const creditLine = credit.lines[0];
  if (creditLine) {
    // The tab hangs flush from the window's bottom edge, clear of its rounded corner; it unrolls downwards.
    const tabW = creditLine.width + 2 * TAG.tabPadX * u;
    const x1 = winX1 + tabInset;
    const y1 = top + winH;
    const r = TAG.tabR * u;
    const unroll = introSpan(ph, 0.5, 0.74);
    frame.pieces.push({
      id: "tab",
      kind: "shape",
      z: Z.accent,
      fromMs: input.fromMs,
      toMs: input.toMs,
      track: { x: [[unroll.startMs, x1 + tabW / 2]], y: [[unroll.startMs, y1 + tabH / 2]] },
      path: roundedRectPath(-tabW / 2, -tabH / 2, tabW, tabH, [0, 0, r, r]),
      fill: { colour: accent },
      clip: wipeClip({ x1, y1, x2: x1 + tabW, y2: y1 + tabH }, "top", unroll, frame.accentOut),
    });
    const fadeIn = introSpan(ph, 0.68, 0.9);
    frame.pieces.push(blockTextPiece(credit, { id: "credit", z: Z.text, fromMs: input.fromMs, toMs: input.toMs, text: creditLine.text, fill: contrastText(accent), anchor: "baseline-center", track: { x: [[fadeIn.startMs, x1 + tabW / 2]], y: [[fadeIn.startMs, y1 + tabH / 2 + (bodyBold.capHeight * credit.sizePx) / 2]], o: [[fadeIn.startMs, 0], [fadeIn.startMs + fadeIn.durMs, 1], [frame.contentOut.startMs, 1], [frame.contentOut.startMs + frame.contentOut.durMs / 2, 0]] }, language: input.language }));
  }
  if (note.lines.length > 0) lines(frame, "note", note, top + noteTop, centre.x - inner / 2, centre.x + inner / 2, ink, introSpan(ph, 0.62, 0.96));
  return finish(frame, [note, credit]);
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "source-inset-captioned-still": captionedStill,
  "source-inset-side-note": sideNote,
  "source-inset-exhibit-tag": exhibitTag,
};

export const sourceInsetProgram: GraphicProgram = {
  family: "source-inset",
  build: (input) => (VARIANTS[input.variant] ?? captionedStill)(input),
};

