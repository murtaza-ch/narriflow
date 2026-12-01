import { ellipsePath, type PathCmd, type Piece, roundedRectPath, type Track } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  type Beat,
  blockTextPiece,
  combine,
  contrastText,
  fade,
  fadeFrames,
  fadeScale,
  graphicFace,
  icon,
  introSpan,
  inTurn,
  layeredTracks,
  mirrorPieces,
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
  softShadow,
  type TextBlock,
  textBlock,
  wipeClip,
} from "../kit";

/**
 * ingredient-measure: ingredients with their quantities, for recipe clips (families-2.md §67).
 *
 * - `ingredient-measure-recipe-card`: a card with the title on an accent tab; rows reveal top to
 *   bottom, the ingredient at the start, the amount at the far edge, a dotted leader between them.
 * - `ingredient-measure-amount-pills`: no card: each row is a capsule with an accent amount pill
 *   followed by the ingredient, sliding in staggered; the title sits on its own small plate above.
 * - `ingredient-measure-checklist`: a card with rounded tick boxes that tick in sequence; the amount
 *   follows the name in the bold title font.
 *
 * An amount always stays on its own ingredient's row; nothing is converted. A row shows when either
 * of its slots is typed: a name without an amount stays a name, an amount without a name gets the
 * neutral caption "Item N" (its slot number). With nothing typed at all one empty row still draws.
 * Ingredients use the body font, amounts and the title the title font. Right-to-left text mirrors
 * the layout.
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1).
 */

const CARD = { width: 540, pad: 30, radius: 28 } as const;
const ROW = { pitch: 62, name: 30, nameMin: 22, qty: 30, qtyMin: 22, qtyMax: 200, gap: 16 } as const;
const TAB = { height: 56, padX: 22, radius: 16, inset: 26, title: 30, titleMin: 22 } as const;
const LEADER = { dot: 2.6, step: 12, min: 30 } as const;
const PILL = { row: 68, pitch: 80, inset: 8, padX: 20, namePadX: 26, qty: 28, qtyMin: 21, maxW: 560, titleH: 56, titlePadX: 24, title: 30, titleGap: 14 } as const;
const CHECK = { box: 40, boxR: 11, stroke: 3, gap: 20, title: 34, titleMin: 26, titleGap: 18, qtyGap: 12 } as const;
const Z = { card: 0, shape: 1, fill: 2, text: 3, mark: 4 } as const;
export const INGREDIENT_MEASURE_TIMING = { introMs: 720, outroMs: 280 } as const;

interface Row {
  readonly name: string;
  readonly qty: string;
  /** The row's slot number (1–4). */
  readonly slot: number;
}

/** The rows that show, in slot order; with nothing typed at all, one empty row. */
function rowsOf(input: GraphicBuildInput): { rows: Row[]; title: string } {
  const text = (key: string) => (input.fields[key]?.text ?? "").trim();
  const rows: Row[] = [];
  for (let slot = 1; slot <= 4; slot++) {
    const name = text(`item${slot}`);
    const qty = text(`qty${slot}`);
    if (name === "" && qty === "") continue;
    rows.push({ name: name === "" ? `Item ${slot}` : name, qty, slot });
  }
  const title = text("title");
  return { rows: rows.length === 0 && title === "" ? [{ name: "", qty: "", slot: 1 }] : rows, title };
}

const isRtl = (blocks: readonly TextBlock[]) => blocks.find((block) => block.lines.length > 0)?.direction === "rtl";

/** A dotted leader from x1 to x2, centred on (0, 0) horizontally: one path of small discs. */
function leaderPath(x1: number, x2: number, u: number): PathCmd[] {
  const step = LEADER.step * u;
  const count = Math.max(0, Math.floor((x2 - x1) / step));
  const start = x2 - count * step + step / 2;
  const path: PathCmd[] = [];
  for (let index = 0; index < count; index++) path.push(...ellipsePath(start + index * step - (x1 + x2) / 2, 0, LEADER.dot * u));
  return path;
}

/** A static text piece fading in over `fadeIn` and out over `fadeOut`. */
function still(block: TextBlock, id: string, x: number, baseline: number, anchor: "baseline-left" | "baseline-center", fill: string, fadeIn: Beat, fadeOut: Beat, input: GraphicBuildInput): Piece {
  return blockTextPiece(block, { id, z: Z.text, fromMs: input.fromMs, toMs: input.toMs, text: block.lines[0]!.text, fill, anchor, track: { x: [[fadeIn.startMs, x]], y: [[fadeIn.startMs, baseline]], o: fadeFrames(fadeIn, fadeOut) }, language: input.language });
}

function recipeCard(input: GraphicBuildInput): GraphicBuildResult {
  const { u, measure, colours, fromMs, toMs } = input;
  const ph = phases(fromMs, toMs, INGREDIENT_MEASURE_TIMING);
  const centre = input.centerPx;
  const panel = colours.panel!;
  const ink = colours.text!;
  const accent = colours.accent!;
  const titleBold = graphicFace(input.fonts.title ?? "Inter Tight", "bold");
  const body = graphicFace(input.fonts.body ?? "Inter");
  const { rows, title } = rowsOf(input);
  const inner = (CARD.width - 2 * CARD.pad) * u;
  const titleBlock = textBlock({ text: title, font: titleBold, sizePx: TAB.title * u, minSizePx: TAB.titleMin * u, maxWidth: (CARD.width - 2 * TAB.inset - 2 * TAB.padX) * u }, measure);
  const qtys = rows.map((row) => textBlock({ text: row.qty, font: titleBold, sizePx: ROW.qty * u, minSizePx: ROW.qtyMin * u, maxWidth: ROW.qtyMax * u }, measure));
  const names = rows.map((row, index) => textBlock({ text: row.name, font: body, sizePx: ROW.name * u, minSizePx: ROW.nameMin * u, maxWidth: inner - (qtys[index]!.lines.length > 0 ? qtys[index]!.width + ROW.gap * u + LEADER.min * u : 0) }, measure));
  const tabH = titleBlock.lines.length > 0 ? TAB.height * u : 0;
  const rowsH = rows.length * ROW.pitch * u - (ROW.pitch - 40) * u;
  const cardH = rowsH + 2 * CARD.pad * u;
  const total = tabH + cardH;
  const cardTop = centre.y - total / 2 + tabH;
  const cardCentre = { x: centre.x, y: cardTop + cardH / 2 };
  const left = centre.x - inner / 2;
  const right = centre.x + inner / 2;
  const textOut = outroSpan(ph, 0, 0.35);
  const shapeOut = outroSpan(ph, 0.25, 0.5);

  const pieces: Piece[] = [];
  pieces.push({
    id: "card",
    kind: "shape",
    z: Z.card,
    fromMs,
    toMs,
    track: moveTrack(cardCentre, { move: { ...combine(rise(28 * u), fadeScale(0.96)), fadeShare: 0.35 }, beat: introSpan(ph, 0, 0.45) }, { move: fade(), beat: outroSpan(ph, 0.5, 1) }),
    path: panelPath(CARD.width * u, cardH, CARD.radius * u),
    fill: { colour: panel },
    shadows: [softShadow(u, 0.22)],
  });
  const titleLine = titleBlock.lines[0];
  if (titleLine) {
    // The tab grows up out of the card's top edge (flush, never overlapping it).
    const tabW = titleLine.width + 2 * TAB.padX * u;
    const x1 = centre.x - (CARD.width / 2) * u + TAB.inset * u;
    const box = { x1, y1: cardTop - tabH, x2: x1 + tabW, y2: cardTop };
    const grow = introSpan(ph, 0.3, 0.5);
    const grown = grow.startMs + grow.durMs;
    const tabOut = outroSpan(ph, 0.36, 0.5);
    // While its title shows, the tab is an unclipped opaque plate (it covers the card's shadow under
    // the title); it grows and leaves as clipped copies of the same plate.
    const tab = (id: string, from: number, to: number, clip?: ReturnType<typeof wipeClip>): Piece => ({
      id,
      kind: "shape",
      z: Z.shape,
      fromMs: from,
      toMs: to,
      track: { x: [[from, x1 + tabW / 2]], y: [[from, cardTop - tabH / 2]] },
      path: roundedRectPath(-tabW / 2, -tabH / 2, tabW, tabH, [TAB.radius * u, TAB.radius * u, 0, 0]),
      fill: { colour: accent },
      ...(clip ? { clip } : {}),
    });
    pieces.push(tab("tab:grow", fromMs, grown, wipeClip(box, "bottom", grow)));
    pieces.push(tab("tab", grown, tabOut.startMs));
    pieces.push(tab("tab:leave", tabOut.startMs, toMs, { x1: [[tabOut.startMs, box.x1]], y1: [[tabOut.startMs, box.y1], [tabOut.startMs + tabOut.durMs, box.y2, "in"]], x2: [[tabOut.startMs, box.x2]], y2: [[tabOut.startMs, box.y2]] }));
    pieces.push(still(titleBlock, "title", x1 + tabW / 2, cardTop - tabH / 2 + (titleBold.capHeight * titleBlock.sizePx) / 2, "baseline-center", contrastText(accent), introSpan(ph, 0.52, 0.7), textOut, input));
  }
  const rowsTop = cardTop + CARD.pad * u;
  rows.forEach((_, index) => {
    const baseline = rowsTop + index * ROW.pitch * u + 30 * u;
    const start = Math.min(0.36 + 0.13 * index, 0.76);
    const fadeIn = introSpan(ph, start, start + 0.24);
    const name = names[index]!;
    const qty = qtys[index]!;
    let nameEnd = left;
    if (name.lines[0]) {
      pieces.push(still(name, `name:${index}`, left, baseline, "baseline-left", ink, fadeIn, textOut, input));
      nameEnd = left + name.lines[0].width;
    }
    if (qty.lines[0]) {
      const qtyX = right - qty.lines[0].width;
      pieces.push(still(qty, `qty:${index}`, qtyX, baseline, "baseline-left", ink, introSpan(ph, start + 0.06, start + 0.24), textOut, input));
      const x1 = nameEnd + ROW.gap * u;
      const x2 = qtyX - ROW.gap * u;
      if (x2 - x1 >= LEADER.min * u) {
        const y = baseline - 4 * u;
        const draw = introSpan(ph, start + 0.04, start + 0.2);
        pieces.push({
          id: `leader:${index}`,
          kind: "shape",
          z: Z.shape,
          fromMs,
          toMs,
          track: { x: [[draw.startMs, (x1 + x2) / 2]], y: [[draw.startMs, y]] },
          path: leaderPath(x1, x2, u),
          fill: { colour: mutedText(ink, panel, 0.5, 3) },
          clip: wipeClip({ x1: x1 - 4 * u, y1: y - 6 * u, x2: x2 + 4 * u, y2: y + 6 * u }, "left", draw, shapeOut),
        });
      }
    }
  });

  const out = isRtl([...names, titleBlock]) ? mirrorPieces(pieces, centre.x, measure) : pieces;
  return { pieces: out, box: restBox(out, measure, ph, centre) };
}

function amountPills(input: GraphicBuildInput): GraphicBuildResult {
  const { u, measure, colours, fromMs, toMs } = input;
  const ph = phases(fromMs, toMs, INGREDIENT_MEASURE_TIMING);
  const centre = input.centerPx;
  const panel = colours.panel!;
  const ink = colours.text!;
  const accent = colours.accent!;
  const titleBold = graphicFace(input.fonts.title ?? "Inter Tight", "bold");
  const body = graphicFace(input.fonts.body ?? "Inter");
  const { rows, title } = rowsOf(input);
  const pillH = (PILL.row - 2 * PILL.inset) * u;
  const qtys = rows.map((row) => textBlock({ text: row.qty, font: titleBold, sizePx: PILL.qty * u, minSizePx: PILL.qtyMin * u, maxWidth: ROW.qtyMax * u }, measure));
  // With nothing typed at all, the one empty row still reads as an amount pill and a name.
  const skeleton = rows.length === 1 && rows[0]!.name === "" && rows[0]!.qty === "";
  const qtyW = qtys.map((block) => (block.lines.length > 0 ? Math.max(pillH, block.width + 2 * PILL.padX * u) : skeleton ? 2 * pillH : 0));
  const names = rows.map((row, index) => textBlock({ text: row.name, font: body, sizePx: ROW.name * u, minSizePx: ROW.nameMin * u, maxWidth: PILL.maxW * u - PILL.inset * u - qtyW[index]! - 2 * PILL.namePadX * u }, measure));
  const rowW = rows.map((_, index) => {
    const name = names[index]!.lines.length > 0 ? names[index]!.width + 2 * PILL.namePadX * u : 0;
    return Math.max(skeleton ? 4 * PILL.row * u : PILL.row * u, PILL.inset * u + qtyW[index]! + (qtyW[index]! > 0 && name === 0 ? PILL.inset * u : name));
  });
  const titleBlock = textBlock({ text: title, font: titleBold, sizePx: PILL.title * u, minSizePx: TAB.titleMin * u, maxWidth: (PILL.maxW - 2 * PILL.titlePadX) * u }, measure);
  const titleW = titleBlock.lines.length > 0 ? titleBlock.width + 2 * PILL.titlePadX * u : 0;
  const titleH = titleW > 0 ? PILL.titleH * u : 0;
  const rowsH = rows.length > 0 ? (rows.length - 1) * PILL.pitch * u + PILL.row * u : 0;
  const total = titleH + (titleH > 0 && rowsH > 0 ? PILL.titleGap * u : 0) + rowsH;
  const width = Math.max(titleW, ...rowW);
  const left = centre.x - width / 2;
  const top = centre.y - total / 2;
  const rowsTop = top + total - rowsH;
  const contentOut = outroSpan(ph, 0, 0.7);

  const pieces: Piece[] = [];
  const pair = (backAt: { x: number; y: number }, textAt: { x: number; y: number }, beat: Beat): { back: Track; front: Track } => {
    const move = { ...combine(slide(-30 * u, 0), fadeScale(0.98)), fadeShare: 0.5 };
    return {
      back: layeredTracks(moveTrack(backAt, { move, beat }, null), beat, outroSpan(ph, 0, 1)).backing,
      front: layeredTracks(moveTrack(textAt, { move, beat }, null), beat, contentOut).foreground,
    };
  };
  const titleLine = titleBlock.lines[0];
  if (titleLine) {
    const at = { x: left + titleW / 2, y: top + titleH / 2 };
    const tracks = pair(at, { x: left + PILL.titlePadX * u, y: at.y + (titleBold.capHeight * titleBlock.sizePx) / 2 }, introSpan(ph, 0, 0.34));
    pieces.push({ id: "title-plate", kind: "shape", z: Z.card, fromMs, toMs, track: tracks.back, path: panelPath(titleW, titleH, titleH / 2), fill: { colour: panel } });
    pieces.push(blockTextPiece(titleBlock, { id: "title", z: Z.text, fromMs, toMs, text: titleLine.text, fill: ink, anchor: "baseline-left", track: tracks.front, language: input.language }));
  }
  rows.forEach((_, index) => {
    const w = rowW[index]!;
    const cy = rowsTop + index * PILL.pitch * u + (PILL.row / 2) * u;
    const start = Math.min(0.14 + 0.13 * index, 0.56);
    const beat = introSpan(ph, start, start + 0.32);
    const name = names[index]!;
    const nameX = left + PILL.inset * u + qtyW[index]! + PILL.namePadX * u;
    const tracks = pair({ x: left + w / 2, y: cy }, { x: nameX, y: cy + (body.capHeight * name.sizePx) / 2 }, beat);
    pieces.push({ id: `row:${index}`, kind: "shape", z: Z.card, fromMs, toMs, track: tracks.back, path: panelPath(w, PILL.row * u, (PILL.row / 2) * u), fill: { colour: panel } });
    if (name.lines[0]) pieces.push(blockTextPiece(name, { id: `name:${index}`, z: Z.text, fromMs, toMs, text: name.lines[0].text, fill: ink, anchor: "baseline-left", track: tracks.front, language: input.language }));
    const qty = qtys[index]!;
    if (qty.lines[0] || skeleton) {
      // The amount pill pops on the settled capsule at full opacity; its text fades on after.
      const at = { x: left + PILL.inset * u + qtyW[index]! / 2, y: cy };
      const pop = introSpan(ph, start + 0.18, start + 0.42);
      pieces.push({ id: `pill:${index}`, kind: "shape", z: Z.fill, fromMs, toMs, track: moveTrack(at, { move: popOpaque(0), beat: pop }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.35, 0.65) }), path: panelPath(qtyW[index]!, pillH, pillH / 2), fill: { colour: accent } });
      if (qty.lines[0]) pieces.push(still(qty, `qty:${index}`, at.x, cy + (titleBold.capHeight * qty.sizePx) / 2, "baseline-center", contrastText(accent), { startMs: pop.startMs + pop.durMs * 0.5, durMs: pop.durMs * 0.5 }, outroSpan(ph, 0, 0.35), input));
    }
  });

  const out = isRtl([...names, titleBlock]) ? mirrorPieces(pieces, centre.x, measure) : pieces;
  return { pieces: out, box: restBox(out, measure, ph, centre) };
}

function checklist(input: GraphicBuildInput): GraphicBuildResult {
  const { u, measure, colours, fromMs, toMs } = input;
  const ph = phases(fromMs, toMs, INGREDIENT_MEASURE_TIMING);
  const centre = input.centerPx;
  const panel = colours.panel!;
  const ink = colours.text!;
  const accent = colours.accent!;
  const titleBold = graphicFace(input.fonts.title ?? "Inter Tight", "bold");
  const body = graphicFace(input.fonts.body ?? "Inter");
  const { rows, title } = rowsOf(input);
  const inner = (CARD.width - 2 * CARD.pad) * u;
  const textX = (CHECK.box + CHECK.gap) * u;
  const titleBlock = textBlock({ text: title, font: titleBold, sizePx: CHECK.title * u, minSizePx: CHECK.titleMin * u, maxWidth: inner }, measure);
  const qtys = rows.map((row) => textBlock({ text: row.qty, font: titleBold, sizePx: ROW.qty * u, minSizePx: ROW.qtyMin * u, maxWidth: ROW.qtyMax * u }, measure));
  const names = rows.map((row, index) => textBlock({ text: row.name, font: body, sizePx: ROW.name * u, minSizePx: ROW.nameMin * u, maxWidth: inner - textX - (qtys[index]!.lines.length > 0 ? qtys[index]!.width + CHECK.qtyGap * u : 0) }, measure));
  const titleH = titleBlock.lines.length > 0 ? titleBlock.height + CHECK.titleGap * u : 0;
  const rowsH = rows.length * ROW.pitch * u - (ROW.pitch - CHECK.box) * u;
  const cardH = titleH + rowsH + 2 * CARD.pad * u;
  const top = centre.y - cardH / 2 + CARD.pad * u;
  const left = centre.x - inner / 2;
  const textOut = outroSpan(ph, 0, 0.35);
  const shapeOut = outroSpan(ph, 0.25, 0.5);

  const pieces: Piece[] = [];
  pieces.push({
    id: "card",
    kind: "shape",
    z: Z.card,
    fromMs,
    toMs,
    track: moveTrack(centre, { move: { ...combine(rise(28 * u), fadeScale(0.96)), fadeShare: 0.35 }, beat: introSpan(ph, 0, 0.45) }, { move: fade(), beat: outroSpan(ph, 0.5, 1) }),
    path: panelPath(CARD.width * u, cardH, CARD.radius * u),
    fill: { colour: panel },
    shadows: [softShadow(u, 0.22)],
  });
  const titleLine = titleBlock.lines[0];
  if (titleLine) pieces.push(still(titleBlock, "title", left, top + titleLine.baseline, "baseline-left", ink, introSpan(ph, 0.2, 0.42), textOut, input));
  const checkMark = icon("check", CHECK.box * 0.62 * u).body;
  rows.forEach((_, index) => {
    const cy = top + titleH + index * ROW.pitch * u + (CHECK.box / 2) * u;
    const boxAt = { x: left + (CHECK.box / 2) * u, y: cy };
    const showAt = Math.min(0.26 + 0.1 * index, 0.56);
    const outline = introSpan(ph, showAt, showAt + 0.14);
    const boxPath = roundedRectPath(-(CHECK.box / 2) * u, -(CHECK.box / 2) * u, CHECK.box * u, CHECK.box * u, CHECK.boxR * u);
    pieces.push({ id: `box:${index}`, kind: "shape", z: Z.shape, fromMs, toMs, track: { x: [[outline.startMs, boxAt.x]], y: [[outline.startMs, boxAt.y]], o: fadeFrames(outline, shapeOut) }, path: roundedRectPath(-(CHECK.box / 2 - CHECK.stroke / 2) * u, -(CHECK.box / 2 - CHECK.stroke / 2) * u, (CHECK.box - CHECK.stroke) * u, (CHECK.box - CHECK.stroke) * u, (CHECK.boxR - 1) * u), stroke: { widthPx: CHECK.stroke * u, colour: neutralTrack(panel, ink, 0.35) } });
    // Ticks run in sequence once the rows are in: the box fills (full opacity) and the check fades on it.
    const tick = introSpan(ph, Math.min(0.5 + 0.11 * index, 0.82), Math.min(0.5 + 0.11 * index, 0.82) + 0.16);
    const fillTrack = moveTrack(boxAt, { move: popOpaque(0), beat: tick }, { move: shrinkOpaque(), beat: shapeOut });
    pieces.push({ id: `tick:${index}`, kind: "shape", z: Z.fill, fromMs, toMs, track: fillTrack, path: boxPath, fill: { colour: accent } });
    const markIn: Beat = { startMs: tick.startMs + tick.durMs * 0.55, durMs: tick.durMs * 0.45 };
    pieces.push({ id: `check:${index}`, kind: "shape", z: Z.mark, fromMs, toMs, track: { x: [[markIn.startMs, boxAt.x]], y: [[markIn.startMs, boxAt.y + 1 * u]], o: fadeFrames(markIn, textOut) }, path: checkMark, fill: { colour: contrastText(accent) } });
    const name = names[index]!;
    const baseline = cy + (body.capHeight * name.sizePx) / 2;
    const fadeIn = introSpan(ph, showAt + 0.04, showAt + 0.24);
    // The name and its amount sit close on one baseline: they fade in (and out) in turn.
    let x = left + textX;
    const pair: Piece[] = [];
    if (name.lines[0]) {
      pair.push(still(name, `name:${index}`, x, baseline, "baseline-left", ink, fadeIn, textOut, input));
      x += name.lines[0].width + CHECK.qtyGap * u;
    }
    const qty = qtys[index]!;
    if (qty.lines[0]) pair.push(still(qty, `qty:${index}`, x, baseline, "baseline-left", ink, fadeIn, textOut, input));
    pieces.push(...inTurn(pair, introSpan(ph, showAt + 0.04, showAt + 0.3), textOut));
  });

  const out = isRtl([...names, titleBlock]) ? mirrorPieces(pieces, centre.x, measure) : pieces;
  return { pieces: out, box: restBox(out, measure, ph, centre) };
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "ingredient-measure-recipe-card": recipeCard,
  "ingredient-measure-amount-pills": amountPills,
  "ingredient-measure-checklist": checklist,
};

export const ingredientMeasureProgram: GraphicProgram = {
  family: "ingredient-measure",
  build: (input) => (VARIANTS[input.variant] ?? recipeCard)(input),
};
