import { arcPath, type Frames, type PathCmd, type Piece, roundedRectPath, type ShapePiece } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  blockTextPiece,
  contrastRatio,
  drawableText,
  neutralTrack,
  outlineRingPath,
  type RollingRun,
  rollingDigits,
  combine,
  contrastText,
  countUp,
  fade,
  fadeScale,
  graphicFace,
  fadeFrames,
  introSpan,
  lineAnchor,
  moveTrack,
  mutedText,
  originFor,
  outroSpan,
  panel,
  phases,
  popOpaque,
  restBox,
  rise,
  sequentialFades,
  shrink,
  shrinkOpaque,
  sink,
  softShadow,
  textBlock,
  wipeClip,
} from "../kit";

/**
 * metric-card: a big numeric result with a label and a compact change tag (families.md §1).
 *
 * `big-number-classic` (OpusClip's Big number): a broad card puts the count above a drawn underline
 * and the label below it, with the change badge on the card's upper-right corner. The card rises
 * and settles, the number counts up as the underline draws, the label follows, and the badge pops
 * last. The outro lets the content go first, then the card, so no two translucent layers stack.
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1).
 */

const CARD = { width: 700, radius: 30, padTop: 64, padBottom: 60, padX: 56, minHeight: 230 } as const;
const VALUE = { size: 210, min: 84 } as const;
const UNDERLINE = { gap: 36, thickness: 16, overhang: 10 } as const;
const LABEL = { gap: 36, size: 44, min: 36, lines: 2, lineHeight: 1.18 } as const;
const BADGE = { size: 38, min: 26, padX: 22, padY: 18, radius: 16, maxWidth: 340, outset: 22, tilt: -3 } as const;
const Z = { card: 0, underline: 1, text: 2, badge: 3, badgeText: 4 } as const;
const TIMING = { introMs: 600, outroMs: 300 } as const;

/**
 * A pen-like underline `width` wide centred on (0, 0): a filled crescent, thick in the middle and
 * tapering at both ends, rising slightly to the right.
 */
function underlinePath(width: number, thickness: number): PathCmd[] {
  const h = width / 2;
  const t = thickness;
  // Starts low and thin, swells through the middle, lifts and thins out to the right.
  return [
    ["M", -h, t * 0.55],
    ["C", -h * 0.5, -t * 0.15, h * 0.35, -t * 0.55, h, -t * 0.6],
    ["C", h * 0.4, -t * 0.05, -h * 0.45, t * 0.75, -h, t * 0.55],
    ["Z"],
  ];
}

function bigNumberClassic(input: GraphicBuildInput): GraphicBuildResult {
  const { u, measure, colours, fields, fromMs, toMs, language } = input;
  const ph = phases(fromMs, toMs, TIMING);
  const centre = input.centerPx;
  const panelColour = colours.panel!;
  const ink = colours.text!;
  const accent = colours.accent!;
  const titleFace = graphicFace(input.fonts.title ?? "DM Serif Display");
  const bodyFace = graphicFace(input.fonts.body ?? "Inter");
  const bodyBold = graphicFace(input.fonts.body ?? "Inter", "bold");

  const innerWidth = (CARD.width - 2 * CARD.padX) * u;
  const prefix = fields.prefix?.text ?? "";
  const suffix = fields.suffix?.text ?? "";
  const value = fields.value ?? { kind: "number" as const, text: "", number: null };
  const valueText = `${prefix}${value.text}${suffix}`;
  const valueBlock = textBlock({ text: valueText, font: titleFace, sizePx: VALUE.size * u, minSizePx: VALUE.min * u, maxWidth: innerWidth }, measure);
  const labelBlock = textBlock(
    { text: fields.label?.text ?? "", font: bodyFace, sizePx: LABEL.size * u, minSizePx: LABEL.min * u, maxWidth: innerWidth, maxLines: LABEL.lines, lineHeight: LABEL.lineHeight },
    measure,
  );
  const hasValue = valueBlock.lines.length > 0;
  const hasLabel = labelBlock.lines.length > 0;

  // Rows, top to bottom, relative to the content's top.
  const valueCap = hasValue ? titleFace.capHeight * valueBlock.sizePx : 0;
  const underlineY = valueCap + UNDERLINE.gap * u;
  const valueRowBottom = hasValue ? underlineY + (UNDERLINE.thickness / 2) * u : 0;
  const labelTop = hasValue ? valueRowBottom + LABEL.gap * u : 0;
  const contentHeight = hasLabel ? labelTop + labelBlock.height : valueRowBottom;
  const cardHeight = Math.max(CARD.minHeight * u, contentHeight + (CARD.padTop + CARD.padBottom) * u);
  const cardTop = centre.y - cardHeight / 2;
  const contentTop = cardTop + (cardHeight - contentHeight) / 2;
  const left = centre.x - innerWidth / 2;
  const right = centre.x + innerWidth / 2;

  const pieces: Piece[] = [];
  const contentExit = { move: combine(sink(12 * u), fade()), beat: outroSpan(ph, 0, 0.5) };
  // The underline sits under the number's descenders: it leaves first, then the number.
  const underlineExit = { ...contentExit, beat: outroSpan(ph, 0, 0.25) };
  const valueExit = { ...contentExit, beat: outroSpan(ph, 0.25, 0.5) };

  pieces.push(panel({
    id: "card",
    z: Z.card,
    fromMs,
    toMs,
    width: CARD.width * u,
    height: cardHeight,
    radius: CARD.radius * u,
    fill: panelColour,
    shadow: softShadow(u),
    // Opaque by 22% of the intro, before any content arrives on it (no translucent stacking).
    track: moveTrack(centre, { move: { ...combine(rise(44 * u), fadeScale(0.94)), fadeShare: 0.35 }, beat: introSpan(ph, 0, 0.62) }, { move: shrink(0.94), beat: outroSpan(ph, 0.5, 1) }),
  }));

  if (hasValue) {
    const line = valueBlock.lines[0]!;
    const baseline = contentTop + line.baseline;
    const count = introSpan(ph, 0.22, 0.85);
    // A cut value shows as cut; a count-up would print digits the user did not type.
    const states = countUp(value.text, valueBlock.truncated ? null : value.number, {
      startMs: count.startMs,
      durMs: count.durMs,
      endMs: toMs,
      wrap: (text) => `${prefix}${text}${suffix}`,
    });
    const finalText = valueBlock.truncated ? line.text : states[states.length - 1]!.text;
    const track = moveTrack({ x: centre.x, y: baseline }, { move: rise(22 * u), beat: introSpan(ph, 0.22, 0.55) }, valueExit);
    states.forEach((state, index) => {
      pieces.push(blockTextPiece(valueBlock, {
        id: `value:${index}`,
        z: Z.text,
        fromMs: state.fromMs,
        toMs: state.toMs,
        text: index === states.length - 1 ? finalText : state.text,
        fill: ink,
        anchor: "baseline-center",
        track,
        language,
      }));
    });

    const width = Math.min(innerWidth + 2 * UNDERLINE.overhang * u, line.width + 2 * UNDERLINE.overhang * u);
    const y = contentTop + underlineY;
    const reach = UNDERLINE.thickness * u;
    const underline: ShapePiece = {
      id: "underline",
      kind: "shape",
      z: Z.underline,
      fromMs,
      toMs,
      track: moveTrack({ x: centre.x, y }, null, underlineExit),
      clip: wipeClip({ x1: centre.x - width / 2 - reach, y1: y - reach, x2: centre.x + width / 2 + reach, y2: y + reach }, "left", introSpan(ph, 0.42, 0.92)),
      path: underlinePath(width, UNDERLINE.thickness * u),
      fill: { colour: ink },
    };
    pieces.push(underline);
  }

  // Lines of one block fade one after another (their ink boxes may overlap); they rise together.
  const labelFades = sequentialFades(introSpan(ph, 0.28, 0.68), contentExit.beat, labelBlock.lines.length);
  labelBlock.lines.forEach((line, index) => {
    const at = lineAnchor(line, "center", left, right);
    pieces.push(blockTextPiece(labelBlock, {
      id: `label:${index}`,
      z: Z.text,
      fromMs,
      toMs,
      text: line.text,
      fill: mutedText(ink, panelColour, 0.18),
      anchor: at.anchor,
      track: {
        ...moveTrack({ x: at.x, y: contentTop + labelTop + line.baseline }, { move: rise(18 * u), beat: introSpan(ph, 0.28, 0.68) }, contentExit),
        o: fadeFrames(labelFades[index]!.fadeIn, labelFades[index]!.fadeOut),
      },
      language,
    }));
  });

  const changeBlock = textBlock(
    { text: fields.change?.text ?? "", font: bodyBold, sizePx: BADGE.size * u, minSizePx: BADGE.min * u, maxWidth: (BADGE.maxWidth - 2 * BADGE.padX) * u },
    measure,
  );
  if (changeBlock.lines.length > 0) {
    const line = changeBlock.lines[0]!;
    const cap = bodyBold.capHeight * changeBlock.sizePx;
    const plateWidth = line.width + 2 * BADGE.padX * u;
    const plateHeight = cap + 2 * BADGE.padY * u;
    const plateCentre = { x: centre.x + (CARD.width / 2 + BADGE.outset) * u - plateWidth / 2, y: cardTop };
    // The badge crosses the card's edge, over the card's shadow, so it never fades (stacking.ts): plate and text
    // pop and shrink together by scale, fully opaque, like a sticker, and the plate casts no shadow.
    const backing = {
      ...moveTrack(plateCentre, { move: popOpaque(), beat: introSpan(ph, 0.62, 0.9) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.25, 0.5) }),
      rz: [[fromMs, BADGE.tilt]] as const,
    };
    pieces.push(panel({
      id: "badge",
      z: Z.badge,
      fromMs,
      toMs,
      width: plateWidth,
      height: plateHeight,
      radius: BADGE.radius * u,
      fill: accent,
      track: backing,
    }));
    pieces.push(blockTextPiece(changeBlock, {
      id: "badge:text",
      z: Z.badgeText,
      fromMs,
      toMs,
      text: line.text,
      fill: contrastText(accent),
      anchor: "baseline-center",
      track: backing,
      origin: originFor(plateCentre, { x: plateCentre.x, y: plateCentre.y + cap / 2 }),
      language,
    }));
  }

  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

// ─── number-pill-outline ───────────────────────────────────────────────────

/**
 * `number-pill-outline` (OpusClip's Number pill): the value in a bold accent pill inside a larger,
 * thin accent outline; label and change sit in a small panel tab set on the outline's bottom edge.
 * The pill expands from its centre, the outline settles around it, the value slides up into the
 * pill (masked by it) and the tab pops onto the outline.
 */
const PILL = { size: 120, min: 56, padX: 64, padY: 46, minWidth: 340, maxWidth: 700 } as const;
const RING = { padX: 56, padY: 30, thickness: 5 } as const;
const TAB = { size: 32, min: 26, padX: 28, padY: 18, gap: 14, radius: 16, maxWidth: 620 } as const;
const PILL_Z = { ring: 0, tab: 1, pill: 2, text: 3 } as const;
const PILL_TIMING = { introMs: 680, outroMs: 300 } as const;

function numberPillOutline(input: GraphicBuildInput): GraphicBuildResult {
  const { u, measure, colours, fields, fromMs, toMs, language } = input;
  const ph = phases(fromMs, toMs, PILL_TIMING);
  const centre = input.centerPx;
  const panelColour = colours.panel!;
  const ink = colours.text!;
  const accent = colours.accent!;
  const title = graphicFace(input.fonts.title ?? "Space Grotesk", "bold");
  const body = graphicFace(input.fonts.body ?? "Inter");
  const bodyBold = graphicFace(input.fonts.body ?? "Inter", "bold");

  const valueText = `${fields.prefix?.text ?? ""}${fields.value?.text ?? ""}${fields.suffix?.text ?? ""}`;
  const valueBlock = textBlock({ text: valueText, font: title, sizePx: PILL.size * u, minSizePx: PILL.min * u, maxWidth: (PILL.maxWidth - 2 * PILL.padX) * u }, measure);
  const cap = title.capHeight * valueBlock.sizePx;
  const pillWidth = Math.max(PILL.minWidth * u, valueBlock.width + 2 * PILL.padX * u);
  const pillHeight = title.capHeight * PILL.size * u + 2 * PILL.padY * u;
  const ringWidth = pillWidth + 2 * RING.padX * u;
  const ringHeight = pillHeight + 2 * RING.padY * u;

  // The tab: label, then the change in the accent (or the text colour where the accent would not read on the panel).
  // The tab never runs wider than the outline it sits on.
  const tabInner = Math.min(TAB.maxWidth * u, ringWidth - 24 * u) - 2 * TAB.padX * u;
  const changeBlock = textBlock({ text: fields.change?.text ?? "", font: bodyBold, sizePx: TAB.size * u, minSizePx: TAB.min * u, maxWidth: tabInner * 0.45 }, measure);
  const gap = changeBlock.width > 0 ? TAB.gap * u : 0;
  const labelBlock = textBlock({ text: fields.label?.text ?? "", font: body, sizePx: TAB.size * u, minSizePx: TAB.min * u, maxWidth: tabInner - changeBlock.width - gap }, measure);
  const hasTab = labelBlock.width + changeBlock.width > 0;
  const tabCap = bodyBold.capHeight * TAB.size * u;
  const tabVisible = tabCap + 2 * TAB.padY * u;
  const tabWidth = labelBlock.width + gap + changeBlock.width + 2 * TAB.padX * u;

  // Ring, pill and the tab on the ring's bottom edge are centred together.
  const below = ringHeight / 2 + (hasTab ? tabVisible / 2 : 0);
  const pillCentre = { x: centre.x, y: centre.y - (below - ringHeight / 2) / 2 };
  const pillBottom = pillCentre.y + pillHeight / 2;

  const pieces: Piece[] = [];
  const contentExit = { move: combine(sink(8 * u), fade()), beat: outroSpan(ph, 0, 0.35) };

  // The pill: widens from its centre at full opacity after a short fade, leaves last.
  const expand = introSpan(ph, 0, 0.42);
  const leave = outroSpan(ph, 0.6, 1);
  pieces.push({
    ...panel({ id: "pill", z: PILL_Z.pill, fromMs, toMs, width: pillWidth, height: pillHeight, radius: pillHeight / 2, fill: accent, track: { x: [[fromMs, pillCentre.x]], y: [[fromMs, pillCentre.y]] } }),
    track: {
      x: [[fromMs, pillCentre.x]],
      y: [[fromMs, pillCentre.y]],
      sx: [[expand.startMs, 0.18], [expand.startMs + expand.durMs, 1, "outQuint"], [leave.startMs, 1], [leave.startMs + leave.durMs, 0.9, "in"]],
      sy: [[expand.startMs, 0.7], [expand.startMs + expand.durMs, 1, "outQuint"], [leave.startMs, 1], [leave.startMs + leave.durMs, 0.9, "in"]],
      o: [[expand.startMs, 0], [expand.startMs + expand.durMs * 0.3, 1], [leave.startMs, 1], [leave.startMs + leave.durMs, 0]],
    },
  });

  // The outline settles around the opaque pill and fades before it.
  pieces.push({
    id: "ring",
    kind: "shape",
    z: PILL_Z.ring,
    fromMs,
    toMs,
    track: moveTrack(pillCentre, { move: { ...fadeScale(0.9), fadeShare: 0.6 }, beat: introSpan(ph, 0.3, 0.8) }, { move: shrink(0.96), beat: outroSpan(ph, 0.36, 0.6) }),
    path: outlineRingPath(ringWidth, ringHeight, ringHeight / 2, RING.thickness * u),
    fill: { colour: accent },
  });

  if (valueBlock.lines.length > 0) {
    const line = valueBlock.lines[0]!;
    const baseline = pillCentre.y + cap / 2;
    const slide = introSpan(ph, 0.36, 0.82);
    const drop = pillHeight / 2 + valueBlock.sizePx;
    // Masked by the pill's inner box: below it the value is hidden, so it needs no fade to arrive.
    const clip = { x1: [[fromMs, pillCentre.x - pillWidth / 2]] as Frames, y1: [[fromMs, pillCentre.y - pillHeight / 2]] as Frames, x2: [[fromMs, pillCentre.x + pillWidth / 2]] as Frames, y2: [[fromMs, pillBottom]] as Frames };
    const exit = moveTrack({ x: pillCentre.x, y: baseline }, null, contentExit);
    pieces.push({
      ...blockTextPiece(valueBlock, {
        id: "value",
        z: PILL_Z.text,
        fromMs,
        toMs,
        text: line.text,
        fill: contrastText(accent),
        anchor: "baseline-center",
        track: { ...exit, y: [[slide.startMs, baseline + drop], [slide.startMs + slide.durMs, baseline, "outQuint"], ...(exit.y!.length > 1 ? exit.y! : [])] },
        language,
      }),
      clip,
    });
  }

  if (hasTab) {
    // The tab sits on the outline's bottom edge, breaking it like a label on a ring. It pops at full
    // opacity (it crosses the ring, which may still be fading) and its text fades in on it.
    const tabCentre = { x: centre.x, y: pillCentre.y + ringHeight / 2 - (RING.thickness * u) / 2 };
    const popIn = introSpan(ph, 0.62, 0.92);
    const popOut = outroSpan(ph, 0.3, 0.6);
    pieces.push(panel({
      id: "tab",
      z: PILL_Z.tab,
      fromMs: popIn.startMs,
      toMs: popOut.startMs + popOut.durMs,
      width: tabWidth,
      height: tabVisible,
      radius: TAB.radius * u,
      fill: panelColour,
      track: moveTrack(tabCentre, { move: popOpaque(0.2), beat: popIn }, { move: shrinkOpaque(), beat: popOut }),
    }));
    const baseline = tabCentre.y + tabCap / 2;
    const rowWidth = labelBlock.width + gap + changeBlock.width;
    const rowLeft = centre.x - rowWidth / 2;
    const textIn = { move: fade(), beat: introSpan(ph, 0.86, 1) };
    const textOut = { move: fade(), beat: outroSpan(ph, 0, 0.3) };
    // Label and change share a line (their ink boxes can meet): they fade in turn.
    const [labelTurn, changeTurn] = sequentialFades(textIn.beat, textOut.beat, 2);
    // Right-to-left labels put the change on the left.
    const rtl = labelBlock.direction === "rtl";
    const labelX = rtl ? rowLeft + changeBlock.width + gap : rowLeft;
    const changeX = rtl ? rowLeft : rowLeft + labelBlock.width + gap;
    if (labelBlock.lines.length > 0) {
      pieces.push(blockTextPiece(labelBlock, { id: "label", z: PILL_Z.text, fromMs, toMs, text: labelBlock.lines[0]!.text, fill: ink, anchor: "baseline-left", track: { ...moveTrack({ x: labelX, y: baseline }, textIn, textOut), o: fadeFrames(labelTurn!.fadeIn, labelTurn!.fadeOut) }, language }));
    }
    if (changeBlock.lines.length > 0) {
      const changeColour = contrastRatio(accent, panelColour) >= 3 ? accent : ink;
      pieces.push(blockTextPiece(changeBlock, { id: "change", z: PILL_Z.text, fromMs, toMs, text: changeBlock.lines[0]!.text, fill: changeColour, anchor: "baseline-left", track: { ...moveTrack({ x: changeX, y: baseline }, textIn, textOut), o: fadeFrames(changeTurn!.fadeIn, changeTurn!.fadeOut) }, language }));
    }
  }
  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

// ─── metric-card-rolling-digit-ticket ──────────────────────────────────────

/**
 * `metric-card-rolling-digit-ticket` (D008): a perforated ticket. Each of the value's last six digits
 * sits in its own dark numeral window and rolls like an odometer (digits scroll up through the
 * window), the windows settling left to right with the last one last; the prefix and suffix stand
 * beside the windows in the accent. Below the perforation, the stub carries the label and the change.
 */
const TICKET = { width: 700, radius: 30, padTop: 46, padBottom: 40, padX: 48, notch: 20, perfGap: 34 } as const;
const DIGITS = { size: 150, padX: 16, padY: 18, gap: 12, radius: 14, affixGap: 14 } as const;
const STUB = { size: 36, min: 28, lines: 2, lineHeight: 1.2, gap: 24 } as const;
const DASH = { length: 16, gap: 12, thickness: 4 } as const;
const TICKET_Z = { ticket: 0, window: 1, text: 2 } as const;
const TICKET_TIMING = { introMs: 820, outroMs: 300 } as const;

/** The ticket outline centred on (0, 0): a rounded rectangle with a semicircular notch bitten from each side at `notchY`. */
function ticketPath(width: number, height: number, radius: number, notchY: number, notch: number): PathCmd[] {
  const x1 = -width / 2;
  const x2 = width / 2;
  const y1 = -height / 2;
  const y2 = height / 2;
  const r = Math.min(radius, height / 4);
  const K = 0.5522847498307936;
  const bite = (cx: number, from: number, to: number): PathCmd[] => arcPath(cx, notchY, notch, from, to).slice(1);
  return [
    ["M", x1 + r, y1],
    ["L", x2 - r, y1],
    ["C", x2 - r + r * K, y1, x2, y1 + r - r * K, x2, y1 + r],
    ["L", x2, notchY - notch],
    // Into the right edge: up, through left, to down (counter-clockwise about the notch centre).
    ...bite(x2, 270, 90),
    ["L", x2, y2 - r],
    ["C", x2, y2 - r + r * K, x2 - r + r * K, y2, x2 - r, y2],
    ["L", x1 + r, y2],
    ["C", x1 + r - r * K, y2, x1, y2 - r + r * K, x1, y2 - r],
    ["L", x1, notchY + notch],
    ...bite(x1, 90, -90),
    ["L", x1, y1 + r],
    ["C", x1, y1 + r - r * K, x1 + r - r * K, y1, x1 + r, y1],
    ["Z"],
  ];
}

interface TicketItem {
  readonly kind: "window" | "plain" | "affix";
  readonly width: number;
  readonly run?: RollingRun;
  readonly text: string;
}

function rollingDigitTicket(input: GraphicBuildInput): GraphicBuildResult {
  const { u, measure, colours, fields, fromMs, toMs, language } = input;
  const ph = phases(fromMs, toMs, TICKET_TIMING);
  const centre = input.centerPx;
  const panelColour = colours.panel!;
  const ink = colours.text!;
  const accent = colours.accent!;
  const title = graphicFace(input.fonts.title ?? "Space Grotesk", "bold");
  const body = graphicFace(input.fonts.body ?? "Inter");
  const bodyBold = graphicFace(input.fonts.body ?? "Inter", "bold");
  const inner = (TICKET.width - 2 * TICKET.padX) * u;
  const roll = introSpan(ph, 0.42, 1);
  const runs = rollingDigits(fields.value?.text ?? "", { startMs: roll.startMs, durMs: roll.durMs, endMs: toMs });
  const prefix = fields.prefix?.text ?? "";
  const suffix = fields.suffix?.text ?? "";

  // The row at one digit size: windows for rolling digits, plain runs between, affixes outside.
  const rowAt = (size: number): { items: TicketItem[]; width: number } => {
    const advance = (text: string) => measure(text, title.face, size, 0).advance;
    const windowWidth = Math.max(...[..."0123456789"].map(advance)) + 2 * DIGITS.padX * (size / DIGITS.size) * u;
    const items: TicketItem[] = [];
    if (drawableText(prefix).trim() !== "") items.push({ kind: "affix", width: advance(prefix), text: prefix });
    for (const run of runs) items.push(run.rolling ? { kind: "window", width: windowWidth, run, text: run.final } : { kind: "plain", width: advance(run.final), run, text: run.final });
    if (drawableText(suffix).trim() !== "") items.push({ kind: "affix", width: advance(suffix), text: suffix });
    const gapPx = DIGITS.gap * (size / DIGITS.size) * u;
    return { items, width: items.reduce((sum, item) => sum + item.width, 0) + gapPx * Math.max(0, items.length - 1) };
  };
  let size = DIGITS.size * u;
  let row = rowAt(size);
  // Every part of the row scales with the digit size, so one step fits it exactly.
  if (row.width > inner) {
    size = (size * inner) / row.width;
    row = rowAt(size);
  }
  const k = size / (DIGITS.size * u);
  const cap = title.capHeight * size;
  const windowHeight = cap + 2 * DIGITS.padY * k * u + 0.3 * size;
  const hasRow = row.items.length > 0;

  const changeBlock = textBlock({ text: fields.change?.text ?? "", font: bodyBold, sizePx: STUB.size * u, minSizePx: STUB.min * u, maxWidth: inner * 0.4 }, measure);
  const stubGap = changeBlock.width > 0 ? STUB.gap * u : 0;
  const labelBlock = textBlock(
    { text: fields.label?.text ?? "", font: body, sizePx: STUB.size * u, minSizePx: STUB.min * u, maxWidth: inner - changeBlock.width - stubGap, maxLines: STUB.lines, lineHeight: STUB.lineHeight },
    measure,
  );
  const stubHeight = Math.max(labelBlock.height, changeBlock.height);

  // Rows from the ticket's top: window row, perforation, stub.
  const rowHeight = hasRow ? windowHeight : 0;
  const perfY = TICKET.padTop * u + rowHeight + TICKET.perfGap * u;
  const stubTop = perfY + TICKET.perfGap * u;
  // Without a stub there is nothing to tear off: a plain ticket, no notches or perforation.
  const hasStub = stubHeight > 0;
  const height = hasStub ? Math.max(perfY + TICKET.notch * u * 2, stubTop + stubHeight + TICKET.padBottom * u) : 2 * TICKET.padTop * u + Math.max(rowHeight, TICKET.notch * u * 2);
  const top = centre.y - height / 2;
  const width = TICKET.width * u;

  const pieces: Piece[] = [];
  const settle = introSpan(ph, 0, 0.4);
  pieces.push({
    id: "ticket",
    kind: "shape",
    z: TICKET_Z.ticket,
    fromMs,
    toMs,
    // Rises into place before anything lands on it; leaves after its content.
    track: moveTrack(centre, { move: { ...combine(rise(36 * u), fadeScale(0.96)), fadeShare: 0.4 }, beat: settle }, { move: shrink(0.95), beat: outroSpan(ph, 0.6, 1) }),
    path: hasStub ? ticketPath(width, height, TICKET.radius * u, top + perfY - centre.y, TICKET.notch * u) : roundedRectPath(-width / 2, -height / 2, width, height, TICKET.radius * u),
    fill: { colour: panelColour },
    shadows: [softShadow(u)],
  });

  const contentExit = { move: combine(sink(8 * u), fade()), beat: outroSpan(ph, 0, 0.35) };
  // Windows fade on the opaque ticket once their digits have gone.
  const windowExit = { move: fade(), beat: outroSpan(ph, 0.36, 0.6) };
  // Row items sit side by side (their extents can meet): they fade in left to right, out right to left.
  const turns = sequentialFades(introSpan(ph, 0.36, 0.62), contentExit.beat, row.items.length);
  const rowY = top + TICKET.padTop * u + windowHeight / 2;
  const baseline = rowY + cap / 2;
  const gapPx = DIGITS.gap * k * u;
  const digitFill = contrastText(ink);
  let x = centre.x - row.width / 2;
  row.items.forEach((item, index) => {
    const mid = x + item.width / 2;
    if (item.kind === "window") {
      const run = item.run!;
      const box = { x1: x, y1: rowY - windowHeight / 2, x2: x + item.width, y2: rowY + windowHeight / 2 };
      pieces.push(panel({
        id: `window:${run.index}`,
        z: TICKET_Z.window,
        fromMs,
        toMs,
        width: item.width,
        height: windowHeight,
        radius: DIGITS.radius * k * u,
        fill: ink,
        track: moveTrack({ x: mid, y: rowY }, { move: fade(), beat: turns[index]!.fadeIn }, windowExit),
      }));
      const clip = { x1: [[fromMs, box.x1]] as Frames, y1: [[fromMs, box.y1]] as Frames, x2: [[fromMs, box.x2]] as Frames, y2: [[fromMs, box.y2]] as Frames };
      const pitch = windowHeight * 0.92;
      run.states.forEach((state, step) => {
        const last = step === run.states.length - 1;
        const stepMs = state.toMs - state.fromMs;
        // Scroll up through the window: in from below over its step, out above over the next one.
        const y: Frames = last
          ? [[state.fromMs, baseline + pitch], [state.fromMs + Math.max(1, (run.states[step - 1] ? run.states[step - 1]!.toMs - run.states[step - 1]!.fromMs : 120) * 1.8), baseline, "outBack"]]
          : [[state.fromMs, baseline + pitch], [state.toMs, baseline], [state.toMs + stepMs, baseline - pitch]];
        const fadeOut = turns[index]!.fadeOut;
        pieces.push({
          ...blockTextPiece({ font: title, sizePx: size, letterSpacingEm: 0 }, {
            id: `digit:${run.index}:${step}`,
            z: TICKET_Z.text,
            fromMs: state.fromMs,
            toMs: last ? toMs : Math.min(toMs, state.toMs + stepMs),
            text: state.text,
            fill: digitFill,
            anchor: "baseline-center",
            track: { x: [[fromMs, mid]], y, ...(last ? { o: [[fadeOut.startMs, 1], [fadeOut.startMs + fadeOut.durMs, 0]] as Frames } : {}) },
            language,
          }),
          clip,
        });
      });
    } else {
      pieces.push(blockTextPiece({ font: title, sizePx: size, letterSpacingEm: 0 }, {
        id: item.kind === "affix" ? `affix:${index}` : `plain:${item.run!.index}`,
        z: TICKET_Z.text,
        fromMs,
        toMs,
        text: item.text,
        fill: item.kind === "affix" ? accent : ink,
        anchor: "baseline-center",
        track: { ...moveTrack({ x: mid, y: baseline }, { move: rise(14 * u), beat: introSpan(ph, 0.36, 0.62) }, contentExit), o: fadeFrames(turns[index]!.fadeIn, turns[index]!.fadeOut) },
        language,
      }));
    }
    x += item.width + gapPx;
  });

  // The perforation: dashes between the notches.
  const dashFrom = centre.x - width / 2 + TICKET.notch * u + DASH.gap * u;
  const dashTo = centre.x + width / 2 - TICKET.notch * u - DASH.gap * u;
  const dashes: PathCmd[] = [];
  const count = Math.max(1, Math.floor((dashTo - dashFrom + DASH.gap * u) / ((DASH.length + DASH.gap) * u)));
  const span = count * DASH.length * u + (count - 1) * DASH.gap * u;
  for (let i = 0; i < count; i++) {
    const dx = dashFrom + (dashTo - dashFrom - span) / 2 + i * (DASH.length + DASH.gap) * u - centre.x;
    dashes.push(...roundedRectPath(dx, -(DASH.thickness * u) / 2, DASH.length * u, DASH.thickness * u, (DASH.thickness * u) / 2));
  }
  if (hasStub) pieces.push({
    id: "perforation",
    kind: "shape",
    z: TICKET_Z.window,
    fromMs,
    toMs,
    track: moveTrack({ x: centre.x, y: top + perfY }, null, null),
    clip: wipeClip({ x1: centre.x - width / 2, y1: top + perfY - 4 * u, x2: centre.x + width / 2, y2: top + perfY + 4 * u }, "left", introSpan(ph, 0.4, 0.75), contentExit.beat),
    path: dashes,
    fill: { colour: neutralTrack(panelColour, ink, 0.22) },
  });

  // The stub: label on the start side, change on the end side.
  const rtl = labelBlock.direction === "rtl";
  const left = centre.x - inner / 2;
  const right = centre.x + inner / 2;
  const labelX1 = rtl ? left + changeBlock.width + stubGap : left;
  const labelX2 = rtl ? right : right - changeBlock.width - stubGap;
  const stubY = top + stubTop + (stubHeight - labelBlock.height) / 2;
  // Label lines and the change sit close together (their ink boxes can meet): each fades in turn.
  const stubEnter = introSpan(ph, 0.5, 0.88);
  const stubTurns = sequentialFades(stubEnter, contentExit.beat, labelBlock.lines.length + (changeBlock.lines.length > 0 ? 1 : 0));
  labelBlock.lines.forEach((line, index) => {
    const at = lineAnchor(line, changeBlock.width > 0 ? "start" : "center", labelX1, labelX2);
    pieces.push(blockTextPiece(labelBlock, {
      id: `label:${index}`,
      z: TICKET_Z.text,
      fromMs,
      toMs,
      text: line.text,
      fill: mutedText(ink, panelColour, 0.2),
      anchor: at.anchor,
      track: { ...moveTrack({ x: at.x, y: stubY + line.baseline }, { move: rise(14 * u), beat: stubEnter }, contentExit), o: fadeFrames(stubTurns[index]!.fadeIn, stubTurns[index]!.fadeOut) },
      language,
    }));
  });
  if (changeBlock.lines.length > 0) {
    const line = changeBlock.lines[0]!;
    const changeColour = contrastRatio(accent, panelColour) >= 3 ? accent : ink;
    const cx = labelBlock.lines.length === 0 ? centre.x : rtl ? left + changeBlock.width / 2 : right - changeBlock.width / 2;
    const cy = top + stubTop + (stubHeight - changeBlock.height) / 2 + line.baseline;
    pieces.push(blockTextPiece(changeBlock, {
      id: "change",
      z: TICKET_Z.text,
      fromMs,
      toMs,
      text: line.text,
      fill: changeColour,
      anchor: "baseline-center",
      track: { ...moveTrack({ x: cx, y: cy }, { move: rise(14 * u), beat: stubEnter }, contentExit), o: fadeFrames(stubTurns.at(-1)!.fadeIn, stubTurns.at(-1)!.fadeOut) },
      language,
    }));
  }
  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "big-number-classic": bigNumberClassic,
  "number-pill-outline": numberPillOutline,
  "metric-card-rolling-digit-ticket": rollingDigitTicket,
};

export const metricCardProgram: GraphicProgram = {
  family: "metric-card",
  build: (input) => (VARIANTS[input.variant] ?? bigNumberClassic)(input),
};
