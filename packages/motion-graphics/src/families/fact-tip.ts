import { ellipsePath, polygonPath, type Piece, roundedRectPath, type ShapePiece, type TextPiece, type Track } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  type Beat,
  blockTextPiece,
  capsulePath,
  combine,
  contrastRatio,
  contrastText,
  exclamationPath,
  fade,
  fadeFrames,
  fadeScale,
  type GraphicFace,
  graphicFace,
  growClip,
  inTurn,
  introSpan,
  lineAnchor,
  moveTrack,
  mutedText,
  neutralTrack,
  originFor,
  outroSpan,
  panel,
  type Phases,
  phases,
  popOpaque,
  restBox,
  rise,
  roundedPolygonPath,
  sequentialFades,
  shrink,
  shrinkOpaque,
  sink,
  softShadow,
  type Step,
  type TextAlign,
  type TextBlock,
  textBlock,
  triangleCorners,
  triangleRingPath,
  wipeClip,
} from "../kit";

/**
 * fact-tip: one concise fact, tip or warning with a small source or context line (families.md §16).
 * Eyebrow, message and source stay visible in every variant: fact styles use the source as
 * attribution, tips and warnings as an action line. The message is the title font; eyebrow and source
 * are the body font.
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1).
 */

interface Style {
  readonly ph: Phases;
  readonly centre: { readonly x: number; readonly y: number };
  readonly panel: string;
  readonly ink: string;
  readonly accent: string;
  /** The accent as text on the panel, or the text colour where the accent would not read. */
  readonly accentInk: string;
  readonly muted: string;
  readonly title: GraphicFace;
  readonly body: GraphicFace;
  readonly bodyBold: GraphicFace;
}

function style(input: GraphicBuildInput, timing: { readonly introMs: number; readonly outroMs: number }): Style {
  const panelColour = input.colours.panel!;
  const ink = input.colours.text!;
  const accent = input.colours.accent!;
  return {
    ph: phases(input.fromMs, input.toMs, timing),
    centre: input.centerPx,
    panel: panelColour,
    ink,
    accent,
    accentInk: contrastRatio(accent, panelColour) >= 3 ? accent : ink,
    muted: mutedText(ink, panelColour, 0.32),
    title: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    body: graphicFace(input.fonts.body ?? "Inter"),
    bodyBold: graphicFace(input.fonts.body ?? "Inter", "bold"),
  };
}

interface LineSpec {
  readonly id: string;
  readonly block: TextBlock;
  /** The block's top (first cap top), canvas px. */
  readonly top: number;
  readonly x1: number;
  readonly x2: number;
  readonly align: TextAlign;
  readonly fill: string;
}

/**
 * One text piece per line of a block, its geometry entering with `enter` (or each line's own) and
 * leaving with `exit`; the caller sets opacity (`inTurn`, `staged`).
 */
function lines(spec: LineSpec, z: number, input: GraphicBuildInput, enter: Step | null | ((index: number) => Step | null), exit: Step | null): TextPiece[] {
  return spec.block.lines.map((line, index) => {
    const at = lineAnchor(line, spec.align, spec.x1, spec.x2);
    return blockTextPiece(spec.block, {
      id: `${spec.id}:${index}`,
      z,
      fromMs: input.fromMs,
      toMs: input.toMs,
      text: line.text,
      fill: spec.fill,
      anchor: at.anchor,
      track: moveTrack({ x: at.x, y: spec.top + line.baseline }, typeof enter === "function" ? enter(index) : enter, exit),
      language: input.language,
    });
  });
}

/**
 * `pieces` in reading order, each fading in over its own beat (`ins`, which must not overlap for
 * neighbours) and all fading out in reverse order over `exit` (`sequentialFades`).
 */
function staged<T extends Piece>(pieces: readonly T[], ins: readonly Beat[], exit: Beat): T[] {
  const outs = sequentialFades(exit, exit, pieces.length);
  return pieces.map((piece, index) => ({ ...piece, track: { ...piece.track, o: fadeFrames(ins[index]!, outs[index]!.fadeOut) } }));
}

/** The fade-in beats of `count` lines sharing `beat`, one after another. */
const turnsIn = (beat: Beat, count: number): Beat[] => sequentialFades(beat, beat, count).map((turn) => turn.fadeIn);

const contentExit = (s: Style, u: number, end = 0.42): Step => ({ move: combine(sink(10 * u), fade()), beat: outroSpan(s.ph, 0, end) });

type Turn = { fadeIn: Beat; fadeOut: Beat };

/**
 * A label plate with its text: the plate fades first and the text on it second, out in reverse
 * (`sequentialFades`), both on one geometry track whose pivot is the plate's centre.
 */
function labelPlate(
  input: GraphicBuildInput,
  options: { readonly id: string; readonly z: number; readonly block: TextBlock; readonly centre: { x: number; y: number }; readonly width: number; readonly height: number; readonly radius: number; readonly fill: string; readonly ink: string; readonly geometry: Track; readonly fadeIn: Beat; readonly fadeOut: Beat },
): Piece[] {
  const [plateTurn, inkTurn] = sequentialFades(options.fadeIn, options.fadeOut, 2) as [Turn, Turn];
  const line = options.block.lines[0];
  const pieces: Piece[] = [panel({ id: options.id, z: options.z, fromMs: input.fromMs, toMs: input.toMs, width: options.width, height: options.height, radius: options.radius, fill: options.fill, track: { ...options.geometry, o: fadeFrames(plateTurn.fadeIn, plateTurn.fadeOut) } })];
  if (line) {
    const cap = options.block.font.capHeight * options.block.sizePx;
    pieces.push(blockTextPiece(options.block, {
      id: `${options.id}:text`,
      z: options.z + 1,
      fromMs: input.fromMs,
      toMs: input.toMs,
      text: line.text,
      fill: options.ink,
      anchor: "baseline-center",
      track: { ...options.geometry, o: fadeFrames(inkTurn.fadeIn, inkTurn.fadeOut) },
      origin: originFor(options.centre, { x: options.centre.x, y: options.centre.y + cap / 2 }),
      language: input.language,
    }));
  }
  return pieces;
}

// ─── fact-tip-one-useful-fact ──────────────────────────────────────────────

/**
 * `fact-tip-one-useful-fact` (D099): a small accent tab carrying the eyebrow lands on the top edge of
 * a flat label panel, which then extends right out of it over a solid accent slab; the message
 * reveals line by line, and the source, marked by a short accent bar, appears last. Panel and slab
 * are revealed by clips and never fade, so they cast no blurred shadow; the slab gives the depth.
 */
const FACT = { width: 760, minWidth: 440, padX: 48, padTop: 44, padBottom: 42, radius: 26, slab: 12, bodyGap: 30 } as const;
const FACT_TAB = { size: 28, min: 22, padX: 22, padY: 15, radius: 14, maxWidth: 440, drop: 26 } as const;
const FACT_BODY = { size: 48, min: 34, lines: 4, lineHeight: 1.14 } as const;
const FACT_SOURCE = { size: 28, min: 22, lines: 2, lineHeight: 1.22, gap: 26, bar: 6, barGap: 18 } as const;
const FACT_TIMING = { introMs: 700, outroMs: 300 } as const;

function oneUsefulFact(input: GraphicBuildInput): GraphicBuildResult {
  const { u, measure, fields, fromMs, toMs } = input;
  const s = style(input, FACT_TIMING);
  const { ph, centre } = s;
  const inner = (FACT.width - 2 * FACT.padX) * u;
  const tab = textBlock({ text: fields.eyebrow?.text ?? "", font: s.bodyBold, sizePx: FACT_TAB.size * u, minSizePx: FACT_TAB.min * u, maxWidth: (FACT_TAB.maxWidth - 2 * FACT_TAB.padX) * u, letterSpacingEm: 0.02 }, measure);
  const body = textBlock({ text: fields.body?.text ?? "", font: s.title, sizePx: FACT_BODY.size * u, minSizePx: FACT_BODY.min * u, maxWidth: inner, maxLines: FACT_BODY.lines, lineHeight: FACT_BODY.lineHeight }, measure);
  const barRoom = (FACT_SOURCE.bar + FACT_SOURCE.barGap) * u;
  const source = textBlock({ text: fields.source?.text ?? "", font: s.body, sizePx: FACT_SOURCE.size * u, minSizePx: FACT_SOURCE.min * u, maxWidth: inner - barRoom, maxLines: FACT_SOURCE.lines, lineHeight: FACT_SOURCE.lineHeight }, measure);
  const hasTab = tab.lines.length > 0;
  // The panel fits its widest line (wrapped at the full width), never narrower than a short label.
  const width = Math.max(FACT.minWidth * u, Math.max(body.width, source.width + (source.width > 0 ? barRoom : 0), tab.width + 2 * FACT_TAB.padX * u) + 2 * FACT.padX * u);
  const tabHeight = hasTab ? s.bodyBold.capHeight * tab.sizePx + 2 * FACT_TAB.padY * u : 0;
  const tabWidth = tab.width + 2 * FACT_TAB.padX * u;
  const bodyTop = hasTab ? tabHeight / 2 + FACT.bodyGap * u : FACT.padTop * u;
  const sourceTop = bodyTop + body.height + (body.height > 0 && source.height > 0 ? FACT_SOURCE.gap * u : 0);
  const panelHeight = Math.max(sourceTop + source.height + FACT.padBottom * u, 2 * FACT.padTop * u);
  const slab = FACT.slab * u;
  const total = tabHeight / 2 + panelHeight + slab;
  const panelTop = centre.y - total / 2 + tabHeight / 2;
  const panelLeft = centre.x - (width + slab) / 2;
  const panelCentre = { x: panelLeft + width / 2, y: panelTop + panelHeight / 2 };
  const rtl = (body.lines.length > 0 ? body.direction : source.direction) === "rtl";
  const x1 = panelLeft + FACT.padX * u;
  const x2 = panelLeft + width - FACT.padX * u;

  const pieces: Piece[] = [];
  const extend = introSpan(ph, 0.2, 0.66);
  const retract = outroSpan(ph, 0.42, 0.92);
  const radius = FACT.radius * u;
  // The slab trails the panel by a beat on the way in and leads it out, both clipped from the start side.
  const slabBox = { x1: panelLeft + slab, y1: panelTop + slab, x2: panelLeft + width + slab, y2: panelTop + panelHeight + slab };
  pieces.push({
    id: "slab",
    kind: "shape",
    z: 0,
    fromMs,
    toMs,
    track: { x: [[fromMs, panelCentre.x + slab]], y: [[fromMs, panelCentre.y + slab]] },
    clip: growClip(slabBox, "left", introSpan(ph, 0.28, 0.74), outroSpan(ph, 0.36, 0.86), "outQuint"),
    path: roundedRectPath(-width / 2, -panelHeight / 2, width, panelHeight, radius),
    fill: { colour: s.accent },
  });
  const panelBox = { x1: panelLeft, y1: panelTop, x2: panelLeft + width, y2: panelTop + panelHeight };
  pieces.push({
    id: "panel",
    kind: "shape",
    z: 1,
    fromMs,
    toMs,
    track: { x: [[fromMs, panelCentre.x]], y: [[fromMs, panelCentre.y]] },
    clip: growClip(panelBox, "left", extend, retract, "outQuint"),
    path: roundedRectPath(-width / 2, -panelHeight / 2, width, panelHeight, radius),
    fill: { colour: s.panel },
  });

  if (hasTab) {
    const tabCentre = { x: rtl ? x2 - tabWidth / 2 : x1 + tabWidth / 2, y: panelTop };
    const land = introSpan(ph, 0, 0.32);
    const leave = outroSpan(ph, 0, 0.45);
    pieces.push(...labelPlate(input, {
      id: "tab",
      z: 3,
      block: tab,
      centre: tabCentre,
      width: tabWidth,
      height: tabHeight,
      radius: FACT_TAB.radius * u,
      fill: s.accent,
      ink: contrastText(s.accent),
      geometry: moveTrack(tabCentre, { move: rise(-FACT_TAB.drop * u), beat: land }, null),
      fadeIn: land,
      fadeOut: leave,
    }));
  }

  const exit = contentExit(s, u);
  const bodyIn = introSpan(ph, 0.42, 0.8);
  const sourceIn = introSpan(ph, 0.8, 1);
  const bodyPieces = lines({ id: "body", block: body, top: panelTop + bodyTop, x1, x2, align: "start", fill: s.ink }, 2, input, { move: rise(14 * u), beat: bodyIn }, exit);
  // The source's bar stands on the source's own start side.
  const sourceRtl = source.direction === "rtl";
  const sourceX1 = sourceRtl ? x1 : x1 + barRoom;
  const sourceX2 = sourceRtl ? x2 - barRoom : x2;
  const sourcePieces = lines({ id: "source", block: source, top: panelTop + sourceTop, x1: sourceX1, x2: sourceX2, align: "start", fill: s.muted }, 2, input, { move: rise(10 * u), beat: sourceIn }, exit);
  pieces.push(...staged([...bodyPieces, ...sourcePieces], [...turnsIn(bodyIn, bodyPieces.length), ...turnsIn(sourceIn, sourcePieces.length)], exit.beat));

  if (source.height > 0) {
    // The accent bar beside the source draws down from its top, and retracts before the panel goes.
    const barWidth = FACT_SOURCE.bar * u;
    const barX = sourceRtl ? x2 - barWidth / 2 : x1 + barWidth / 2;
    const barTop = panelTop + sourceTop - 0.08 * source.sizePx;
    const barHeight = source.height;
    const barBox = { x1: barX - barWidth, y1: barTop, x2: barX + barWidth, y2: barTop + barHeight };
    pieces.push({
      id: "source:bar",
      kind: "shape",
      z: 2,
      fromMs,
      toMs,
      track: { x: [[fromMs, barX]], y: [[fromMs, barTop + barHeight / 2]] },
      clip: wipeClip(barBox, "top", introSpan(ph, 0.66, 0.9), outroSpan(ph, 0.1, 0.4)),
      path: roundedRectPath(-barWidth / 2, -barHeight / 2, barWidth, barHeight, barWidth / 2),
      fill: { colour: s.accent },
    });
  }

  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

// ─── fact-tip-did-you-know-note ────────────────────────────────────────────

/**
 * `fact-tip-did-you-know-note` (D100): an accent question bubble pops onto the top-left corner of a
 * note card as the card lifts in; the eyebrow sits beside the bubble, the fact reveals in two line
 * groups, and a context line rises last under a thin rule. The bubble crosses the card's edge, so it
 * never fades (scale only) and casts no shadow.
 */
const NOTE = { width: 740, padX: 48, padBottom: 44, eyebrowTop: 36, bodyTop: 96, bodyGap: 22, ruleGap: 26, rule: 3, sourceGap: 22 } as const;
const BUBBLE = { size: 112, x: 34, y: 6, mark: 0.6, eyebrowGap: 22 } as const;
const NOTE_TEXT = { eyebrow: 28, body: 46, bodyMin: 32, lines: 4, lineHeight: 1.16, source: 28, sourceMin: 22 } as const;
const NOTE_TIMING = { introMs: 750, outroMs: 300 } as const;

function didYouKnowNote(input: GraphicBuildInput): GraphicBuildResult {
  const { u, measure, fields, fromMs, toMs } = input;
  const s = style(input, NOTE_TIMING);
  const { ph, centre } = s;
  const width = NOTE.width * u;
  const inner = (NOTE.width - 2 * NOTE.padX) * u;
  const r = (BUBBLE.size / 2) * u;
  const eyebrowX1Offset = BUBBLE.x * u + r + BUBBLE.eyebrowGap * u;
  const eyebrow = textBlock({ text: fields.eyebrow?.text ?? "", font: s.bodyBold, sizePx: NOTE_TEXT.eyebrow * u, minSizePx: 22 * u, maxWidth: width - eyebrowX1Offset - NOTE.padX * u, letterSpacingEm: 0.02 }, measure);
  const body = textBlock({ text: fields.body?.text ?? "", font: s.title, sizePx: NOTE_TEXT.body * u, minSizePx: NOTE_TEXT.bodyMin * u, maxWidth: inner, maxLines: NOTE_TEXT.lines, lineHeight: NOTE_TEXT.lineHeight }, measure);
  const source = textBlock({ text: fields.source?.text ?? "", font: s.body, sizePx: NOTE_TEXT.source * u, minSizePx: NOTE_TEXT.sourceMin * u, maxWidth: inner, maxLines: 2, lineHeight: 1.22 }, measure);
  const bodyTop = Math.max(NOTE.bodyTop * u, NOTE.eyebrowTop * u + eyebrow.height + NOTE.bodyGap * u);
  const hasSource = source.height > 0;
  const ruleY = bodyTop + body.height + (body.height > 0 ? NOTE.ruleGap * u : 0);
  const sourceTop = ruleY + NOTE.rule * u + NOTE.sourceGap * u;
  const height = hasSource ? sourceTop + source.height + NOTE.padBottom * u : Math.max(bodyTop + body.height + NOTE.padBottom * u, 2 * r + 2 * NOTE.padBottom * u);
  // The bubble rides above the note's top edge; centre the whole.
  const above = Math.max(0, r - BUBBLE.y * u);
  const noteTop = centre.y - (height + above) / 2 + above;
  const noteLeft = centre.x - width / 2;
  const noteCentre = { x: centre.x, y: noteTop + height / 2 };
  const x1 = noteLeft + NOTE.padX * u;
  const x2 = noteLeft + width - NOTE.padX * u;

  const pieces: Piece[] = [];
  pieces.push(panel({
    id: "note",
    z: 0,
    fromMs,
    toMs,
    width,
    height,
    radius: 30 * u,
    fill: s.panel,
    shadow: softShadow(u),
    track: moveTrack(noteCentre, { move: { ...combine(rise(46 * u), fadeScale(0.95)), fadeShare: 0.35 }, beat: introSpan(ph, 0.12, 0.52) }, { move: shrink(0.95), beat: outroSpan(ph, 0.55, 1) }),
  }));

  // The bubble: a disc with a short tail towards the note, wound like the disc so it fills once.
  const bubbleCentre = { x: noteLeft + BUBBLE.x * u, y: noteTop + BUBBLE.y * u };
  const popIn = introSpan(ph, 0, 0.34);
  const popOut = outroSpan(ph, 0.25, 0.6);
  const bubbleTrack: Track = { ...moveTrack(bubbleCentre, { move: popOpaque(), beat: popIn }, { move: shrinkOpaque(), beat: popOut }), rz: [[popIn.startMs, -16], [popIn.startMs + popIn.durMs, 0, "outBack"]] };
  pieces.push({
    id: "bubble",
    kind: "shape",
    z: 3,
    fromMs,
    toMs,
    track: bubbleTrack,
    path: [...ellipsePath(0, 0, r, r), ...polygonPath([[0.35 * r, 0.75 * r], [0.78 * r, 0.32 * r], [0.98 * r, 1.16 * r]])],
    fill: { colour: s.accent },
  });
  const markSize = BUBBLE.size * BUBBLE.mark * u;
  const markCap = s.title.capHeight * markSize;
  pieces.push(blockTextPiece({ font: s.title, sizePx: markSize, letterSpacingEm: 0 }, {
    id: "bubble:mark",
    z: 4,
    fromMs,
    toMs,
    text: "?",
    fill: contrastText(s.accent),
    anchor: "baseline-center",
    track: bubbleTrack,
    origin: originFor(bubbleCentre, { x: bubbleCentre.x, y: bubbleCentre.y + markCap / 2 }),
    language: input.language,
  }));

  const exit = contentExit(s, u, 0.45);
  const eyebrowIn = introSpan(ph, 0.28, 0.4);
  const eyebrowPieces = lines({ id: "eyebrow", block: eyebrow, top: noteTop + NOTE.eyebrowTop * u, x1: noteLeft + eyebrowX1Offset, x2, align: "start", fill: s.accentInk }, 1, input, { move: rise(10 * u), beat: eyebrowIn }, exit);
  // Two line groups, each rising together: the first half of the lines, then the rest.
  const split = Math.ceil(body.lines.length / 2);
  const groupA = introSpan(ph, 0.4, 0.6);
  const groupB = introSpan(ph, 0.6, 0.8);
  const bodyPieces = lines({ id: "body", block: body, top: noteTop + bodyTop, x1, x2, align: "start", fill: s.ink }, 1, input, (index) => ({ move: rise(16 * u), beat: index < split ? groupA : groupB }), exit);
  const sourceIn = introSpan(ph, 0.8, 1);
  const sourcePieces = lines({ id: "source", block: source, top: noteTop + sourceTop, x1, x2, align: "start", fill: s.muted }, 1, input, { move: rise(20 * u), beat: sourceIn }, exit);
  pieces.push(...staged(
    [...eyebrowPieces, ...bodyPieces, ...sourcePieces],
    [...turnsIn(eyebrowIn, eyebrowPieces.length), ...turnsIn(groupA, split), ...turnsIn(groupB, bodyPieces.length - split), ...turnsIn(sourceIn, sourcePieces.length)],
    exit.beat,
  ));

  if (hasSource && body.height > 0) {
    const thickness = NOTE.rule * u;
    const y = noteTop + ruleY + thickness / 2;
    const box = { x1: x1 - thickness, y1: y - thickness, x2: x2 + thickness, y2: y + thickness };
    pieces.push({
      id: "rule",
      kind: "shape",
      z: 1,
      fromMs,
      toMs,
      track: { x: [[fromMs, centre.x]], y: [[fromMs, y]] },
      clip: growClip(box, "left", introSpan(ph, 0.62, 0.88), outroSpan(ph, 0.1, 0.42)),
      path: roundedRectPath(-inner / 2, -thickness / 2, inner, thickness, thickness / 2),
      fill: { colour: neutralTrack(s.panel, s.ink, 0.14) },
    });
  }

  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

// ─── fact-tip-pen-check-tip ────────────────────────────────────────────────

/**
 * `fact-tip-pen-check-tip` (P072): an accent disc pops in and a check draws on it in two pen strokes;
 * a flat tip panel extends right from behind the disc, revealing the eyebrow, the advice and a
 * smaller next-action line whose underline grows once. Disc, strokes and panel never fade.
 */
const PEN = { disc: 150, padStart: 30, padEnd: 44, padY: 40, text: 520, minText: 300, radius: 28 } as const;
const PEN_TEXT = { eyebrow: 26, body: 44, bodyMin: 30, lines: 4, lineHeight: 1.14, source: 28, sourceMin: 22, eyebrowGap: 14, sourceGap: 20, underline: 4, underlineGap: 10 } as const;
const PEN_TIMING = { introMs: 750, outroMs: 300 } as const;
/** The check's three points and stroke width, as shares of the disc. */
const CHECK = { a: [-0.25, 0.02], b: [-0.07, 0.2], c: [0.27, -0.17], width: 0.11 } as const;

function penCheckTip(input: GraphicBuildInput): GraphicBuildResult {
  const { u, measure, fields, fromMs, toMs } = input;
  const s = style(input, PEN_TIMING);
  const { ph, centre } = s;
  const d = PEN.disc * u;
  const textWidth = PEN.text * u;
  const eyebrow = textBlock({ text: fields.eyebrow?.text ?? "", font: s.bodyBold, sizePx: PEN_TEXT.eyebrow * u, minSizePx: 20 * u, maxWidth: textWidth, letterSpacingEm: 0.04 }, measure);
  const body = textBlock({ text: fields.body?.text ?? "", font: s.title, sizePx: PEN_TEXT.body * u, minSizePx: PEN_TEXT.bodyMin * u, maxWidth: textWidth, maxLines: PEN_TEXT.lines, lineHeight: PEN_TEXT.lineHeight }, measure);
  const source = textBlock({ text: fields.source?.text ?? "", font: s.body, sizePx: PEN_TEXT.source * u, minSizePx: PEN_TEXT.sourceMin * u, maxWidth: textWidth, maxLines: 2, lineHeight: 1.22 }, measure);
  const blocks = [
    { block: eyebrow, gap: PEN_TEXT.eyebrowGap },
    { block: body, gap: PEN_TEXT.sourceGap },
    { block: source, gap: 0 },
  ];
  const tops: number[] = [];
  let contentHeight = 0;
  let pending = 0;
  for (const item of blocks) {
    if (item.block.height > 0 && contentHeight > 0) contentHeight += pending * u;
    tops.push(contentHeight);
    if (item.block.height > 0) {
      contentHeight += item.block.height;
      pending = item.gap;
    }
  }
  // The panel fits its widest line (wrapped at the full text width), never narrower than a short tip.
  const usedWidth = Math.max(PEN.minText * u, eyebrow.width, body.width, source.width);
  const underlineRoom = source.height > 0 ? (PEN_TEXT.underlineGap + PEN_TEXT.underline) * u : 0;
  const panelHeight = Math.max(d + 24 * u, contentHeight + underlineRoom + 2 * PEN.padY * u);
  const panelWidth = d / 2 + (PEN.padStart + PEN.padEnd) * u + usedWidth;
  const total = d / 2 + panelWidth;
  const discCentre = { x: centre.x - total / 2 + d / 2, y: centre.y };
  const panelLeft = discCentre.x;
  const panelCentre = { x: panelLeft + panelWidth / 2, y: centre.y };
  const x1 = discCentre.x + d / 2 + PEN.padStart * u;
  const x2 = x1 + usedWidth;
  const contentTop = centre.y - (contentHeight + underlineRoom) / 2;

  const pieces: Piece[] = [];
  const box = { x1: panelLeft, y1: centre.y - panelHeight / 2, x2: panelLeft + panelWidth, y2: centre.y + panelHeight / 2 };
  pieces.push({
    id: "panel",
    kind: "shape",
    z: 0,
    fromMs,
    toMs,
    track: { x: [[fromMs, panelCentre.x]], y: [[fromMs, panelCentre.y]] },
    clip: growClip(box, "left", introSpan(ph, 0.3, 0.72), outroSpan(ph, 0.36, 0.8), "outQuint"),
    path: roundedRectPath(-panelWidth / 2, -panelHeight / 2, panelWidth, panelHeight, PEN.radius * u),
    fill: { colour: s.panel },
  });

  const popIn = introSpan(ph, 0, 0.3);
  const discExit: Step = { move: shrinkOpaque(), beat: outroSpan(ph, 0.48, 0.94) };
  pieces.push({
    id: "disc",
    kind: "shape",
    z: 1,
    fromMs,
    toMs,
    track: moveTrack(discCentre, { move: popOpaque(), beat: popIn }, discExit),
    path: ellipsePath(0, 0, d / 2, d / 2),
    fill: { colour: s.accent },
  });
  // The check: two pen strokes drawn on in turn, each revealed along its direction by a clip.
  const at = (point: readonly [number, number]) => [point[0] * d, point[1] * d] as const;
  const [ax, ay] = at(CHECK.a);
  const [bx, by] = at(CHECK.b);
  const [cx, cy] = at(CHECK.c);
  const w = CHECK.width * d;
  const strokes = [
    { id: "check:1", path: capsulePath(ax, ay, bx, by, w), from: ax - w / 2, to: bx + w / 2, beat: introSpan(ph, 0.26, 0.44) },
    { id: "check:2", path: capsulePath(bx, by, cx, cy, w), from: bx - w / 2, to: cx + w / 2, beat: introSpan(ph, 0.42, 0.64) },
  ];
  for (const stroke of strokes) {
    pieces.push({
      id: stroke.id,
      kind: "shape",
      z: 2,
      fromMs: stroke.beat.startMs,
      toMs,
      track: moveTrack(discCentre, null, discExit),
      clip: wipeClip({ x1: discCentre.x + stroke.from - 1, y1: discCentre.y - d / 2, x2: discCentre.x + stroke.to + 1, y2: discCentre.y + d / 2 }, "left", stroke.beat, null, "out"),
      path: stroke.path,
      fill: { colour: contrastText(s.accent) },
    });
  }

  const exit = contentExit(s, u);
  const enter = introSpan(ph, 0.48, 0.94);
  const colours = [s.accentInk, s.ink, s.muted];
  const ids = ["eyebrow", "body", "source"];
  const textPieces = blocks.flatMap((item, index) => lines({ id: ids[index]!, block: item.block, top: contentTop + tops[index]!, x1, x2, align: "start", fill: colours[index]! }, 1, input, { move: rise(12 * u), beat: enter }, exit));
  pieces.push(...inTurn(textPieces, enter, exit.beat));

  const lastSource = source.lines[source.lines.length - 1];
  if (lastSource) {
    const thickness = PEN_TEXT.underline * u;
    const anchor = lineAnchor(lastSource, "start", x1, x2);
    const lineX1 = anchor.x;
    const y = contentTop + tops[2]! + lastSource.baseline + PEN_TEXT.underlineGap * u + thickness / 2;
    const rtl = lastSource.direction === "rtl";
    const ulBox = { x1: lineX1 - thickness, y1: y - thickness, x2: lineX1 + lastSource.width + thickness, y2: y + thickness };
    pieces.push({
      id: "underline",
      kind: "shape",
      z: 1,
      fromMs,
      toMs,
      track: { x: [[fromMs, lineX1 + lastSource.width / 2]], y: [[fromMs, y]] },
      clip: wipeClip(ulBox, rtl ? "right" : "left", introSpan(ph, 0.82, 1), outroSpan(ph, 0, 0.3), "out"),
      path: roundedRectPath(-lastSource.width / 2, -thickness / 2, lastSource.width, thickness, thickness / 2),
      fill: { colour: s.accent },
    });
  }

  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

// ─── fact-tip-caution-triangle ─────────────────────────────────────────────

/**
 * `fact-tip-caution-triangle` (P077): a card lifts in and a rounded, outlined caution triangle scales
 * in over its top edge; the exclamation drops into the triangle and settles, then an accent eyebrow
 * pill, the warning and a context or action line reveal below. The triangle crosses the card's edge,
 * so it never fades (scale only) and casts no shadow.
 */
const CAUTION = { width: 700, padX: 52, padBottom: 46, radius: 32, triBottom: 120, pillGap: 26, bodyGap: 24, sourceGap: 18 } as const;
const TRIANGLE = { side: 210, thickness: 15, radius: 22, mark: 74, markWidth: 17, markDrop: 150, markY: 8 } as const;
const CAUTION_TEXT = { pill: 26, pillMin: 20, padX: 22, padY: 14, body: 46, bodyMin: 32, lines: 4, lineHeight: 1.14, source: 28, sourceMin: 22 } as const;
const CAUTION_TIMING = { introMs: 750, outroMs: 300 } as const;

function cautionTriangle(input: GraphicBuildInput): GraphicBuildResult {
  const { u, measure, fields, fromMs, toMs } = input;
  const s = style(input, CAUTION_TIMING);
  const { ph, centre } = s;
  const width = CAUTION.width * u;
  const inner = (CAUTION.width - 2 * CAUTION.padX) * u;
  const pill = textBlock({ text: fields.eyebrow?.text ?? "", font: s.bodyBold, sizePx: CAUTION_TEXT.pill * u, minSizePx: CAUTION_TEXT.pillMin * u, maxWidth: inner - 2 * CAUTION_TEXT.padX * u, letterSpacingEm: 0.06 }, measure);
  const body = textBlock({ text: fields.body?.text ?? "", font: s.title, sizePx: CAUTION_TEXT.body * u, minSizePx: CAUTION_TEXT.bodyMin * u, maxWidth: inner, maxLines: CAUTION_TEXT.lines, lineHeight: CAUTION_TEXT.lineHeight }, measure);
  const source = textBlock({ text: fields.source?.text ?? "", font: s.body, sizePx: CAUTION_TEXT.source * u, minSizePx: CAUTION_TEXT.sourceMin * u, maxWidth: inner, maxLines: 2, lineHeight: 1.22 }, measure);
  const side = TRIANGLE.side * u;
  const triHeight = (side * Math.sqrt(3)) / 2;
  const pillHeight = pill.lines.length > 0 ? s.bodyBold.capHeight * pill.sizePx + 2 * CAUTION_TEXT.padY * u : 0;
  const pillWidth = pill.width + 2 * CAUTION_TEXT.padX * u;

  // Rows from the card's top: the triangle's lower part, pill, body, source.
  let y = CAUTION.triBottom * u;
  const pillTop = y + CAUTION.pillGap * u;
  if (pillHeight > 0) y = pillTop + pillHeight;
  const bodyTop = y + (body.height > 0 ? (pillHeight > 0 ? CAUTION.bodyGap : CAUTION.pillGap) * u : 0);
  if (body.height > 0) y = bodyTop + body.height;
  const sourceTop = y + (source.height > 0 ? (body.height > 0 || pillHeight > 0 ? CAUTION.sourceGap : CAUTION.pillGap) * u : 0);
  if (source.height > 0) y = sourceTop + source.height;
  const cardHeight = y + CAUTION.padBottom * u;
  // The triangle's apex rises above the card: centre the whole.
  const apexAbove = triHeight - CAUTION.triBottom * u;
  const cardTop = centre.y - (cardHeight + apexAbove) / 2 + apexAbove;
  const cardCentre = { x: centre.x, y: cardTop + cardHeight / 2 };
  const centroid = { x: centre.x, y: cardTop + CAUTION.triBottom * u - triHeight / 3 };
  const x1 = centre.x - inner / 2;
  const x2 = centre.x + inner / 2;

  const pieces: Piece[] = [];
  pieces.push(panel({
    id: "card",
    z: 0,
    fromMs,
    toMs,
    width,
    height: cardHeight,
    radius: CAUTION.radius * u,
    fill: s.panel,
    shadow: softShadow(u),
    track: moveTrack(cardCentre, { move: { ...combine(rise(40 * u), fadeScale(0.94)), fadeShare: 0.35 }, beat: introSpan(ph, 0, 0.42) }, { move: shrink(0.94), beat: outroSpan(ph, 0.55, 1) }),
  }));

  const popIn = introSpan(ph, 0.12, 0.46);
  const triExit: Step = { move: shrinkOpaque(), beat: outroSpan(ph, 0.3, 0.65) };
  const triTrack = moveTrack(centroid, { move: popOpaque(), beat: popIn }, triExit);
  const triFill: ShapePiece = { id: "triangle", kind: "shape", z: 1, fromMs, toMs, track: triTrack, path: roundedPolygonPath(triangleCorners(side), TRIANGLE.radius * u), fill: { colour: s.panel } };
  const triRing: ShapePiece = { id: "triangle:ring", kind: "shape", z: 2, fromMs, toMs, track: triTrack, path: triangleRingPath(side, TRIANGLE.thickness * u, TRIANGLE.radius * u), fill: { colour: s.accent } };
  pieces.push(triFill, triRing);

  // The exclamation drops into the triangle through a clip at the inner outline's box, opaque.
  const innerScale = Math.max(0.05, (side / (2 * Math.sqrt(3)) - TRIANGLE.thickness * u) / (side / (2 * Math.sqrt(3))));
  const drop = introSpan(ph, 0.44, 0.78);
  pieces.push({
    id: "triangle:mark",
    kind: "shape",
    z: 3,
    fromMs,
    toMs,
    // Drawn a little below the centroid (the triangle's room is bottom-heavy); it pivots on the centroid.
    track: moveTrack(centroid, { move: { pose: { dy: -TRIANGLE.markDrop * u, opacity: 1 }, ease: "outBack", fadeShare: 1 }, beat: drop }, triExit),
    origin: { dx: 0, dy: -TRIANGLE.markY * u },
    clip: { x1: [[fromMs, centroid.x - 40 * u]], y1: [[fromMs, centroid.y - ((2 * triHeight) / 3) * innerScale]], x2: [[fromMs, centroid.x + 40 * u]], y2: [[fromMs, centroid.y + (triHeight / 3) * innerScale]] },
    path: exclamationPath(TRIANGLE.mark * u, TRIANGLE.markWidth * u),
    fill: { colour: s.accent },
  });

  const exit = contentExit(s, u);
  if (pillHeight > 0) {
    const pillCentre = { x: centre.x, y: cardTop + pillTop + pillHeight / 2 };
    const pillIn = introSpan(ph, 0.5, 0.76);
    pieces.push(...labelPlate(input, {
      id: "pill",
      z: 1,
      block: pill,
      centre: pillCentre,
      width: pillWidth,
      height: pillHeight,
      radius: pillHeight / 2,
      fill: s.accent,
      ink: contrastText(s.accent),
      geometry: moveTrack(pillCentre, { move: rise(12 * u), beat: pillIn }, exit),
      fadeIn: pillIn,
      fadeOut: exit.beat,
    }));
  }
  const textIn = introSpan(ph, 0.6, 1);
  const textPieces = [
    ...lines({ id: "body", block: body, top: cardTop + bodyTop, x1, x2, align: "center", fill: s.ink }, 1, input, { move: rise(14 * u), beat: textIn }, exit),
    ...lines({ id: "source", block: source, top: cardTop + sourceTop, x1, x2, align: "center", fill: s.muted }, 1, input, { move: rise(14 * u), beat: textIn }, exit),
  ];
  pieces.push(...inTurn(textPieces, textIn, exit.beat));

  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "fact-tip-one-useful-fact": oneUsefulFact,
  "fact-tip-did-you-know-note": didYouKnowNote,
  "fact-tip-pen-check-tip": penCheckTip,
  "fact-tip-caution-triangle": cautionTriangle,
};

export const factTipProgram: GraphicProgram = {
  family: "fact-tip",
  build: (input) => (VARIANTS[input.variant] ?? oneUsefulFact)(input),
};
