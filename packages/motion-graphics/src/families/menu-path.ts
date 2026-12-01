import { type PathCmd, type Piece, polylinePath, roundedRectPath, type Track } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  type Beat,
  blockTextPiece,
  combine,
  contrastText,
  fade,
  fadeScale,
  graphicFace,
  introSpan,
  layeredTracks,
  mirrorPieces,
  mixColour,
  type Move,
  moveTrack,
  mutedText,
  neutralTrack,
  outroSpan,
  panelPath,
  phases,
  popOpaque,
  restBox,
  rise,
  shrinkOpaque,
  slide,
  type TextBlock,
  textBlock,
  wholeWordBlock,
  wipeClip,
} from "../kit";

/**
 * menu-path: the menu route to a setting, revealed in order (families-2.md §66).
 *
 * - `menu-path-breadcrumb`: chips joined by chevrons on one plate reveal in reading order; the last
 *   chip is accent. A path too wide for one row wraps after a chevron, whole chips only.
 * - `menu-path-cascade`: each item is a small menu row offset down and along from the previous one,
 *   like nested menus; an accent selection bar sweeps across the last row.
 * - `menu-path-numbered`: a card with numbered accent circles joined by a rail that draws down; the
 *   last item is set bold in the title font; the hint sits below.
 *
 * Blank items collapse (numbers count the shown items); one item still renders, and with nothing
 * typed at all one empty highlighted step shows. The hint is optional and stays visible when typed.
 * Earlier items use the body font and the highlighted last one the title font; the hint uses the body
 * font. Right-to-left paths mirror the whole layout.
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1).
 */

const MAX_WIDTH = 880;
const CRUMB = { pad: 22, radius: 32, chip: 70, chipRadius: 18, padX: 26, font: 36, min: 26, chevron: 44, chevW: 12, chevH: 22, stroke: 4, rowGap: 14, hintGap: 16, hint: 26, hintMin: 20 } as const;
const CASCADE = { row: 76, stepX: 112, stepY: 88, radius: 20, padX: 26, font: 36, min: 26, chevron: 40, minW: 300, maxW: 520, bar: 7, hintRow: 54, hintGap: 10, hint: 24, hintMin: 19 } as const;
const LIST = { pad: 32, radius: 30, circle: 56, number: 28, gap: 24, pitch: 80, font: 35, min: 26, last: 38, rail: 6, hintGap: 22, hint: 26, hintMin: 20, minW: 360 } as const;
const Z = { plate: 0, chip: 1, rail: 1, bar: 2, circle: 2, text: 3 } as const;
export const MENU_PATH_TIMING = { introMs: 700, outroMs: 280 } as const;

interface Content {
  readonly items: string[];
  readonly hint: string;
}

/** The shown items (blanks collapse); with nothing typed at all, one empty step. */
/**
 * Where a line sits in the left-to-right layout this program mirrors for right-to-left text
 * (`mirrorPieces` moves a left-anchored line to the mirrored right edge): visual left, centre or right.
 */
function visualAnchor(line: { readonly width: number }, align: "left" | "center" | "right", x1: number, x2: number): { x: number; anchor: "baseline-left" | "baseline-center" } {
  if (align === "center") return { x: (x1 + x2) / 2, anchor: "baseline-center" };
  return { x: align === "left" ? x1 : x2 - line.width, anchor: "baseline-left" };
}

function contentOf(input: GraphicBuildInput): Content {
  const items = ["item1", "item2", "item3", "item4"].map((key) => (input.fields[key]?.text ?? "").trim()).filter((text) => text !== "");
  const hint = (input.fields.hint?.text ?? "").trim();
  return { items: items.length === 0 && hint === "" ? [""] : items, hint };
}

/** An open chevron pointing along +x, centred on (0, 0). */
const chevronPath = (w: number, h: number): PathCmd[] => polylinePath([[-w / 2, -h / 2], [w / 2, 0], [-w / 2, h / 2]]);

/** True when the path reads right to left. */
const isRtl = (blocks: readonly TextBlock[]) => blocks.find((block) => block.lines.length > 0)?.direction === "rtl";

/**
 * A backing at `backAt` and its text at `textAt`, entering with the same move over `beat`: the backing
 * fades in over the first half and the text over the second; on the way out the text leaves over the
 * first half of `out` and the backing over the second (`layeredTracks`, for two rest points).
 */
function pair(backAt: { x: number; y: number }, textAt: { x: number; y: number }, move: Move, beat: Beat, out: Beat): { back: Track; front: Track } {
  return {
    back: layeredTracks(moveTrack(backAt, { move, beat }, null), beat, out).backing,
    front: layeredTracks(moveTrack(textAt, { move, beat }, null), beat, out).foreground,
  };
}

function breadcrumb(input: GraphicBuildInput): GraphicBuildResult {
  const { u, measure, colours, fromMs, toMs, language } = input;
  const ph = phases(fromMs, toMs, MENU_PATH_TIMING);
  const centre = input.centerPx;
  const panel = colours.panel!;
  const ink = colours.text!;
  const accent = colours.accent!;
  const chipFill = neutralTrack(panel, ink, 0.1);
  const titleBold = graphicFace(input.fonts.title ?? "Inter Tight", "bold");
  const body = graphicFace(input.fonts.body ?? "Inter");
  const { items, hint } = contentOf(input);

  const rowMax = (MAX_WIDTH - 2 * CRUMB.pad) * u;
  const blocks = items.map((text, index) => textBlock({ text, font: index === items.length - 1 ? titleBold : body, sizePx: CRUMB.font * u, minSizePx: CRUMB.min * u, maxWidth: rowMax - (2 * CRUMB.padX + CRUMB.chevron) * u }, measure));
  const widths = blocks.map((block) => Math.max(CRUMB.chip * u, block.width + 2 * CRUMB.padX * u));
  // Greedy rows: a chip and its chevron stay together; a row ends after a chevron.
  const rows: number[][] = [[]];
  let used = 0;
  widths.forEach((w, index) => {
    const need = w + (index < widths.length - 1 ? CRUMB.chevron * u : 0);
    if (used > 0 && used + need > rowMax) {
      rows.push([]);
      used = 0;
    }
    rows[rows.length - 1]!.push(index);
    used += need;
  });
  const rowWidth = (row: readonly number[]) => row.reduce((sum, index) => sum + widths[index]! + (index < widths.length - 1 ? CRUMB.chevron * u : 0), 0);
  const hintBlock = textBlock({ text: hint, font: body, sizePx: CRUMB.hint * u, minSizePx: CRUMB.hintMin * u, maxWidth: rowMax }, measure);
  const shownRows = items.length > 0 ? rows : [];
  const rowsH = shownRows.length > 0 ? shownRows.length * CRUMB.chip * u + (shownRows.length - 1) * CRUMB.rowGap * u : 0;
  const hintH = hintBlock.lines.length > 0 ? (rowsH > 0 ? CRUMB.hintGap * u : 0) + hintBlock.height : 0;
  const innerW = Math.max(0, ...shownRows.map(rowWidth), hintBlock.width);
  const plateW = innerW + 2 * CRUMB.pad * u;
  const plateH = rowsH + hintH + 2 * CRUMB.pad * u;
  const left = centre.x - innerW / 2;
  const top = centre.y - plateH / 2 + CRUMB.pad * u;

  const pieces: Piece[] = [];
  const contentOut = outroSpan(ph, 0, 0.62);
  pieces.push({
    id: "plate",
    kind: "shape",
    z: Z.plate,
    fromMs,
    toMs,
    track: moveTrack(centre, { move: { ...combine(rise(24 * u), fadeScale(0.95)), fadeShare: 0.45 }, beat: introSpan(ph, 0, 0.42) }, { move: fade(), beat: outroSpan(ph, 0.62, 1) }),
    path: panelPath(plateW, plateH, CRUMB.radius * u),
    fill: { colour: panel },
  });

  const n = items.length;
  const step = n > 1 ? 0.5 / (n - 1) : 0;
  shownRows.forEach((row, rowIndex) => {
    let x = left;
    const cy = top + rowIndex * (CRUMB.chip + CRUMB.rowGap) * u + (CRUMB.chip / 2) * u;
    for (const index of row) {
      const w = widths[index]!;
      const last = index === n - 1;
      const block = blocks[index]!;
      const beat = introSpan(ph, 0.2 + step * index, 0.2 + step * index + 0.3);
      const chipAt = { x: x + w / 2, y: cy };
      const tracks = pair(chipAt, { x: chipAt.x, y: cy + (block.font.capHeight * block.sizePx) / 2 }, slide(-18 * u, 0), beat, contentOut);
      pieces.push({ id: `chip:${index}`, kind: "shape", z: Z.chip, fromMs, toMs, track: tracks.back, path: roundedRectPath(-w / 2, -(CRUMB.chip / 2) * u, w, CRUMB.chip * u, CRUMB.chipRadius * u), fill: { colour: last ? accent : chipFill } });
      const line = block.lines[0];
      if (line) pieces.push(blockTextPiece(block, { id: `item:${index}`, z: Z.text, fromMs, toMs, text: line.text, fill: last ? contrastText(accent) : ink, anchor: "baseline-center", track: tracks.front, language }));
      x += w;
      if (!last) {
        const chevAt = { x: x + (CRUMB.chevron / 2) * u, y: cy };
        const chevIn: Beat = { startMs: beat.startMs + beat.durMs * 0.5, durMs: beat.durMs * 0.5 };
        pieces.push({
          id: `chevron:${index}`,
          kind: "shape",
          z: Z.chip,
          fromMs,
          toMs,
          track: layeredTracks(moveTrack(chevAt, { move: slide(-8 * u, 0), beat: chevIn }, null), chevIn, contentOut).foreground,
          path: chevronPath(CRUMB.chevW * u, CRUMB.chevH * u),
          stroke: { widthPx: CRUMB.stroke * u, colour: mutedText(ink, panel, 0.35) },
        });
        x += CRUMB.chevron * u;
      }
    }
  });

  const hintLine = hintBlock.lines[0];
  if (hintLine) {
    const at = visualAnchor(hintLine, "left", left, left + innerW);
    const beat = introSpan(ph, 0.6, 1);
    pieces.push(blockTextPiece(hintBlock, { id: "hint", z: Z.text, fromMs, toMs, text: hintLine.text, fill: mutedText(ink, panel), anchor: at.anchor, track: layeredTracks(moveTrack({ x: at.x, y: top + rowsH + hintH - hintBlock.height + hintLine.baseline }, { move: rise(10 * u), beat }, null), beat, contentOut).foreground, language }));
  }

  const out = isRtl([...blocks, hintBlock]) ? mirrorPieces(pieces, centre.x, measure) : pieces;
  return { pieces: out, box: restBox(out, measure, ph, centre) };
}

function cascade(input: GraphicBuildInput): GraphicBuildResult {
  const { u, measure, colours, fromMs, toMs, language } = input;
  const ph = phases(fromMs, toMs, MENU_PATH_TIMING);
  const centre = input.centerPx;
  const panel = colours.panel!;
  const ink = colours.text!;
  const accent = colours.accent!;
  const titleBold = graphicFace(input.fonts.title ?? "Inter Tight", "bold");
  const body = graphicFace(input.fonts.body ?? "Inter");
  const { items, hint } = contentOf(input);
  const n = items.length;

  const textMax = (CASCADE.maxW - 2 * CASCADE.padX - CASCADE.chevron) * u;
  const blocks = items.map((text, index) => textBlock({ text, font: index === items.length - 1 ? titleBold : body, sizePx: CASCADE.font * u, minSizePx: CASCADE.min * u, maxWidth: textMax }, measure));
  const rowW = Math.min(CASCADE.maxW * u, Math.max(CASCADE.minW * u, ...blocks.map((block) => block.width + (2 * CASCADE.padX + CASCADE.chevron) * u)));
  const offsetsX = (count: number) => Math.max(0, count - 1) * CASCADE.stepX * u;
  const hintRoomW = MAX_WIDTH * u - offsetsX(n);
  const hintBlock = textBlock({ text: hint, font: body, sizePx: CASCADE.hint * u, minSizePx: CASCADE.hintMin * u, maxWidth: hintRoomW - 2 * CASCADE.padX * u }, measure);
  const hintW = hintBlock.lines.length > 0 ? hintBlock.width + 2 * CASCADE.padX * u : 0;
  const width = offsetsX(n) + Math.max(n > 0 ? rowW : 0, hintW);
  const rowsH = n > 0 ? (n - 1) * CASCADE.stepY * u + CASCADE.row * u : 0;
  const hintH = hintW > 0 ? (rowsH > 0 ? CASCADE.hintGap * u : 0) + CASCADE.hintRow * u : 0;
  const height = rowsH + hintH;
  const left = centre.x - width / 2;
  const top = centre.y - height / 2;

  const pieces: Piece[] = [];
  const contentOut = outroSpan(ph, 0, 0.6);
  const plateOut = outroSpan(ph, 0.6, 1);
  const step = n > 1 ? 0.42 / (n - 1) : 0;
  blocks.forEach((block, index) => {
    const last = index === n - 1;
    const x1 = left + index * CASCADE.stepX * u;
    const cy = top + index * CASCADE.stepY * u + (CASCADE.row / 2) * u;
    const rowAt = { x: x1 + rowW / 2, y: cy };
    const beat = introSpan(ph, step * index, step * index + 0.34);
    const move: Move = { ...combine(slide(-26 * u, 0), fadeScale(0.97)), fadeShare: 0.5 };
    const rowTrack = moveTrack(rowAt, { move, beat }, { move: fade(), beat: plateOut });
    pieces.push({ id: `row:${index}`, kind: "shape", z: Z.plate, fromMs, toMs, track: rowTrack, path: panelPath(rowW, CASCADE.row * u, CASCADE.radius * u), fill: { colour: panel } });
    const textIn: Beat = { startMs: beat.startMs + beat.durMs * 0.5, durMs: beat.durMs * 0.5 };
    if (last) {
      // The selection bar sweeps across the settled last row; it never fades, it wipes in and out.
      const inset = CASCADE.bar * u;
      const box = { x1: x1 + inset, y1: cy - (CASCADE.row / 2) * u + inset, x2: x1 + rowW - inset, y2: cy + (CASCADE.row / 2) * u - inset };
      const sweep = introSpan(ph, Math.min(0.6, step * index + 0.3), Math.min(0.82, step * index + 0.52));
      pieces.push({
        id: "selection",
        kind: "shape",
        z: Z.bar,
        fromMs,
        toMs,
        track: { x: [[sweep.startMs, (box.x1 + box.x2) / 2]], y: [[sweep.startMs, cy]] },
        path: roundedRectPath(-(box.x2 - box.x1) / 2, -(box.y2 - box.y1) / 2, box.x2 - box.x1, box.y2 - box.y1, (CASCADE.radius - CASCADE.bar) * u),
        fill: { colour: accent },
        clip: wipeClip(box, "left", sweep, outroSpan(ph, 0.35, 0.6)),
      });
    }
    const line = block.lines[0];
    if (line) {
      const at = visualAnchor(line, "left", x1 + CASCADE.padX * u, x1 + rowW - (CASCADE.padX + (last ? 0 : CASCADE.chevron)) * u);
      const fadeIn = last ? introSpan(ph, Math.min(0.78, step * index + 0.5), Math.min(1, step * index + 0.7)) : textIn;
      const textOut: Beat = { startMs: contentOut.startMs, durMs: contentOut.durMs * 0.55 };
      pieces.push(blockTextPiece(block, { id: `item:${index}`, z: Z.text, fromMs, toMs, text: line.text, fill: last ? contrastText(accent) : ink, anchor: at.anchor, track: { x: [[fadeIn.startMs, at.x]], y: [[fadeIn.startMs, cy + (block.font.capHeight * block.sizePx) / 2]], o: [[fadeIn.startMs, 0], [fadeIn.startMs + fadeIn.durMs, 1], [textOut.startMs, 1], [textOut.startMs + textOut.durMs, 0]] }, language }));
    }
    if (!last) {
      const chevAt = { x: x1 + rowW - (CASCADE.padX + CASCADE.chevron / 2) * u + 8 * u, y: cy };
      pieces.push({
        id: `chevron:${index}`,
        kind: "shape",
        z: Z.text,
        fromMs,
        toMs,
        track: { x: [[textIn.startMs, chevAt.x]], y: [[textIn.startMs, chevAt.y]], o: [[textIn.startMs, 0], [textIn.startMs + textIn.durMs, 1], [contentOut.startMs, 1], [contentOut.startMs + contentOut.durMs * 0.55, 0]] },
        path: chevronPath(11 * u, 20 * u),
        stroke: { widthPx: 4 * u, colour: mutedText(ink, panel, 0.35) },
      });
    }
  });

  const hintLine = hintBlock.lines[0];
  if (hintLine) {
    const x1 = left + offsetsX(n);
    const cy = top + rowsH + hintH - (CASCADE.hintRow / 2) * u;
    const beat = introSpan(ph, 0.55, 0.9);
    const tracks = pair({ x: x1 + hintW / 2, y: cy }, { x: 0, y: 0 }, rise(12 * u), beat, { startMs: contentOut.startMs, durMs: ph.outroMs });
    pieces.push({ id: "hint-plate", kind: "shape", z: Z.plate, fromMs, toMs, track: tracks.back, path: panelPath(hintW, CASCADE.hintRow * u, (CASCADE.hintRow / 2) * u), fill: { colour: mixColour(panel, ink, 0.06) } });
    const at = visualAnchor(hintLine, "left", x1 + CASCADE.padX * u, x1 + hintW - CASCADE.padX * u);
    const front = pair({ x: 0, y: 0 }, { x: at.x, y: cy + (body.capHeight * hintBlock.sizePx) / 2 }, rise(12 * u), beat, { startMs: contentOut.startMs, durMs: ph.outroMs }).front;
    pieces.push(blockTextPiece(hintBlock, { id: "hint", z: Z.text, fromMs, toMs, text: hintLine.text, fill: mutedText(ink, mixColour(panel, ink, 0.06)), anchor: at.anchor, track: front, language }));
  }

  const out = isRtl([...blocks, hintBlock]) ? mirrorPieces(pieces, centre.x, measure) : pieces;
  return { pieces: out, box: restBox(out, measure, ph, centre) };
}

function numbered(input: GraphicBuildInput): GraphicBuildResult {
  const { u, measure, colours, fromMs, toMs, language } = input;
  const ph = phases(fromMs, toMs, MENU_PATH_TIMING);
  const centre = input.centerPx;
  const panel = colours.panel!;
  const ink = colours.text!;
  const accent = colours.accent!;
  const titleBold = graphicFace(input.fonts.title ?? "Inter Tight", "bold");
  const body = graphicFace(input.fonts.body ?? "Inter");
  const { items, hint } = contentOf(input);
  const n = items.length;

  const textX = (LIST.circle + LIST.gap) * u;
  const textMax = (MAX_WIDTH - 2 * LIST.pad) * u - textX;
  const blocks = items.map((text, index) => {
    const last = index === n - 1;
    return wholeWordBlock({ text, font: last ? titleBold : body, sizePx: (last ? LIST.last : LIST.font) * u, minSizePx: LIST.min * u, maxWidth: textMax }, measure);
  });
  const hintBlock = textBlock({ text: hint, font: body, sizePx: LIST.hint * u, minSizePx: LIST.hintMin * u, maxWidth: n > 0 ? textMax : (MAX_WIDTH - 2 * LIST.pad) * u }, measure);
  const listH = n > 0 ? (n - 1) * LIST.pitch * u + LIST.circle * u : 0;
  const hintH = hintBlock.lines.length > 0 ? (listH > 0 ? LIST.hintGap * u : 0) + hintBlock.height : 0;
  const innerW = Math.max(n > 0 ? textX + Math.max(0, ...blocks.map((block) => block.width)) : 0, hintBlock.width + (n > 0 ? textX : 0), (LIST.minW - 2 * LIST.pad) * u);
  const cardW = innerW + 2 * LIST.pad * u;
  const cardH = listH + hintH + 2 * LIST.pad * u;
  const left = centre.x - innerW / 2;
  const top = centre.y - cardH / 2 + LIST.pad * u;
  const circleX = left + (LIST.circle / 2) * u;
  const rowY = (index: number) => top + index * LIST.pitch * u + (LIST.circle / 2) * u;

  const pieces: Piece[] = [];
  const contentOut = outroSpan(ph, 0, 0.6);
  const shapeOut = outroSpan(ph, 0.3, 0.6);
  pieces.push({
    id: "card",
    kind: "shape",
    z: Z.plate,
    fromMs,
    toMs,
    track: moveTrack(centre, { move: { ...combine(rise(26 * u), fadeScale(0.95)), fadeShare: 0.45 }, beat: introSpan(ph, 0, 0.4) }, { move: fade(), beat: outroSpan(ph, 0.6, 1) }),
    path: panelPath(cardW, cardH, LIST.radius * u),
    fill: { colour: panel },
  });

  // The rail draws down from the first circle to the last; each circle pops as the rail reaches it.
  const railStart = 0.24;
  const railEnd = 0.78;
  const reachAt = (index: number) => (n > 1 ? railStart + ((railEnd - railStart) * index) / (n - 1) : railStart);
  if (n > 1) {
    const box = { x1: circleX - (LIST.rail / 2) * u, y1: rowY(0), x2: circleX + (LIST.rail / 2) * u, y2: rowY(n - 1) };
    const draw = introSpan(ph, railStart, railEnd);
    pieces.push({
      id: "rail",
      kind: "shape",
      z: Z.rail,
      fromMs,
      toMs,
      track: { x: [[draw.startMs, circleX]], y: [[draw.startMs, (box.y1 + box.y2) / 2]] },
      path: roundedRectPath(-(LIST.rail / 2) * u, -(box.y2 - box.y1) / 2, LIST.rail * u, box.y2 - box.y1, (LIST.rail / 2) * u),
      fill: { colour: mixColour(accent, panel, 0.45) },
      clip: wipeClip(box, "top", { ...draw, durMs: draw.durMs }, shapeOut, "linear"),
    });
  }
  blocks.forEach((block, index) => {
    const last = index === n - 1;
    const cy = rowY(index);
    const reach = reachAt(index);
    const pop = introSpan(ph, Math.max(0, reach - 0.06), reach + 0.2);
    const circleTrack = moveTrack({ x: circleX, y: cy }, { move: popOpaque(0), beat: pop }, { move: shrinkOpaque(), beat: shapeOut });
    pieces.push({ id: `circle:${index}`, kind: "shape", z: Z.circle, fromMs, toMs, track: circleTrack, path: panelPath(LIST.circle * u, LIST.circle * u, (LIST.circle / 2) * u), fill: { colour: accent } });
    const numberBlock = textBlock({ text: String(index + 1), font: titleBold, sizePx: LIST.number * u, maxWidth: LIST.circle * u }, measure);
    const numIn: Beat = { startMs: pop.startMs + pop.durMs * 0.5, durMs: pop.durMs * 0.5 };
    const numOut: Beat = { startMs: contentOut.startMs, durMs: shapeOut.startMs - contentOut.startMs };
    pieces.push(blockTextPiece(numberBlock, { id: `number:${index}`, z: Z.text, fromMs, toMs, text: numberBlock.lines[0]!.text, fill: contrastText(accent), anchor: "baseline-center", track: { x: [[numIn.startMs, circleX]], y: [[numIn.startMs, cy + (titleBold.capHeight * numberBlock.sizePx) / 2]], o: [[numIn.startMs, 0], [numIn.startMs + numIn.durMs, 1], [numOut.startMs, 1], [numOut.startMs + numOut.durMs, 0]] }, language }));
    const line = block.lines[0];
    if (line) {
      const at = visualAnchor(line, "left", left + textX, left + innerW);
      const beat = introSpan(ph, reach, Math.min(1, reach + 0.22));
      pieces.push(blockTextPiece(block, { id: `item:${index}`, z: Z.text, fromMs, toMs, text: line.text, fill: last ? ink : mutedText(ink, panel, 0.12), anchor: at.anchor, track: layeredTracks(moveTrack({ x: at.x, y: cy + (block.font.capHeight * block.sizePx) / 2 }, { move: slide(-14 * u, 0), beat }, null), beat, contentOut).foreground, language }));
    }
  });

  const hintLine = hintBlock.lines[0];
  if (hintLine) {
    const x1 = n > 0 ? left + textX : left;
    const at = visualAnchor(hintLine, "left", x1, left + innerW);
    const beat = introSpan(ph, 0.72, 1);
    pieces.push(blockTextPiece(hintBlock, { id: "hint", z: Z.text, fromMs, toMs, text: hintLine.text, fill: mutedText(ink, panel), anchor: at.anchor, track: layeredTracks(moveTrack({ x: at.x, y: top + listH + hintH - hintBlock.height + hintLine.baseline }, { move: rise(8 * u), beat }, null), beat, contentOut).foreground, language }));
  }

  const out = isRtl([...blocks, hintBlock]) ? mirrorPieces(pieces, centre.x, measure) : pieces;
  return { pieces: out, box: restBox(out, measure, ph, centre) };
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "menu-path-breadcrumb": breadcrumb,
  "menu-path-cascade": cascade,
  "menu-path-numbered": numbered,
};

export const menuPathProgram: GraphicProgram = {
  family: "menu-path",
  build: (input) => (VARIANTS[input.variant] ?? breadcrumb)(input),
};
