import type { Piece, PathCmd, ShapePiece } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  blockTextPiece,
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

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "big-number-classic": bigNumberClassic,
};

export const metricCardProgram: GraphicProgram = {
  family: "metric-card",
  build: (input) => (VARIANTS[input.variant] ?? bigNumberClassic)(input),
};
