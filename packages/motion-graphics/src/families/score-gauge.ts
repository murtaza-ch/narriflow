import type { Frames, Piece, ShapePiece } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  arcBandPath,
  type Beat,
  blockTextPiece,
  clampRatio,
  combine,
  countUp,
  exitClip,
  fade,
  fadeFrames,
  fadeScale,
  graphicFace,
  halfDialSweep,
  introAt,
  introSpan,
  lineAnchor,
  mixColour,
  moveTrack,
  mutedText,
  needlePath,
  neutralTrack,
  outroSpan,
  panel,
  phases,
  radialTicksPath,
  restBox,
  rise,
  sequentialFades,
  shrink,
  sink,
  softShadow,
  type TextBlock,
  textBlock,
  wipeClip,
} from "../kit";

/**
 * score-gauge: a single score on a swept dial with a readable verdict (families.md §2). The score
 * over the maximum is clamped to a 0..1 ratio; a missing, zero or negative maximum leaves the dial
 * empty.
 *
 * `gauge-needle` (OpusClip's Gauge): the label above a semicircular ticked dial; the band draws on
 * left to right, then the needle swings to the score (one small overshoot) while the accent fill
 * sweeps behind it and the score counts up under the pivot, the verdict below.
 *
 * Dial pieces never fade (they reveal and leave through clips), so they can overlap freely; the
 * card fades only while nothing is on it. Layout in design units (1 u = 1 px on a 1080-wide 9:16
 * canvas at scale 1).
 */

const CARD = { width: 640, radius: 36, padTop: 50, padBottom: 54, padX: 52 } as const;
const Z = { card: 0, track: 1, fill: 2, ticks: 3, needle: 4, text: 5 } as const;
const TIMING = { introMs: 760, outroMs: 300 } as const;

const NEEDLE_DIAL = { outer: 236, band: 30, gap: 30 } as const;
const TICKS = { inset: 16, major: 30, minor: 18, width: 5, count: 11 } as const;
const NEEDLE = { inset: 58, base: 18, hub: 17, overshootDeg: 5 } as const;
const GAUGE_LABEL = { size: 36, min: 28 } as const;
const GAUGE_SCORE = { gap: 30, size: 132, min: 64 } as const;
const VERDICT = { gap: 14, size: 34, min: 28, lines: 2, lineHeight: 1.2 } as const;

interface Common {
  readonly ph: ReturnType<typeof phases>;
  readonly centre: { readonly x: number; readonly y: number };
  readonly panelColour: string;
  readonly ink: string;
  readonly accent: string;
  readonly ratio: number;
  readonly contentExit: { readonly move: ReturnType<typeof combine>; readonly beat: Beat };
  readonly dialExit: Beat;
}

function common(input: GraphicBuildInput): Common {
  const ph = phases(input.fromMs, input.toMs, TIMING);
  const { fields, u } = input;
  return {
    ph,
    centre: input.centerPx,
    panelColour: input.colours.panel!,
    ink: input.colours.text!,
    accent: input.colours.accent!,
    ratio: clampRatio(fields.value?.number?.value, fields.maximum?.number?.value),
    contentExit: { move: combine(sink(10 * u), fade()), beat: outroSpan(ph, 0, 0.45) },
    dialExit: outroSpan(ph, 0, 0.45),
  };
}

/** The card: scales in about its centre without moving (the dial's clips are in canvas px), leaves after its content. */
function card(input: GraphicBuildInput, c: Common, height: number): Piece {
  const { u } = input;
  return panel({
    id: "card",
    z: Z.card,
    fromMs: input.fromMs,
    toMs: input.toMs,
    width: CARD.width * u,
    height,
    radius: CARD.radius * u,
    fill: c.panelColour,
    shadow: softShadow(u),
    track: moveTrack(c.centre, { move: { ...fadeScale(0.94), fadeShare: 0.45 }, beat: introSpan(c.ph, 0, 0.4) }, { move: shrink(0.94), beat: outroSpan(c.ph, 0.45, 1) }),
  });
}

/** Centred text lines of a block whose first cap top is at `top`. */
function centredLines(input: GraphicBuildInput, c: Common, block: TextBlock, id: string, top: number, fill: string, start: number): Piece[] {
  const { u } = input;
  const half = (CARD.width / 2 - CARD.padX) * u;
  const from = Math.min(start, 0.8);
  const enter = introSpan(c.ph, from, Math.min(from + 0.3, 1));
  // Lines of one block fade one after another (their ink boxes may overlap); they rise together.
  const fades = sequentialFades(enter, c.contentExit.beat, block.lines.length);
  return block.lines.map((line, index) => {
    const at = lineAnchor(line, "center", c.centre.x - half, c.centre.x + half);
    return blockTextPiece(block, {
      id: `${id}:${index}`,
      z: Z.text,
      fromMs: input.fromMs,
      toMs: input.toMs,
      text: line.text,
      fill,
      anchor: at.anchor,
      track: {
        ...moveTrack({ x: at.x, y: top + line.baseline }, { move: rise(14 * u), beat: enter }, c.contentExit),
        o: fadeFrames(fades[index]!.fadeIn, fades[index]!.fadeOut),
      },
      language: input.language,
    });
  });
}

function gaugeNeedle(input: GraphicBuildInput): GraphicBuildResult {
  const { u, measure, fields, fromMs, toMs, language } = input;
  const c = common(input);
  const { ph, centre, panelColour, ink, accent, ratio } = c;
  const innerWidth = (CARD.width - 2 * CARD.padX) * u;
  const title = graphicFace(input.fonts.title ?? "Space Grotesk", "bold");
  const body = graphicFace(input.fonts.body ?? "Inter");
  const bodyBold = graphicFace(input.fonts.body ?? "Inter", "bold");

  const labelBlock = textBlock({ text: fields.label?.text ?? "", font: bodyBold, sizePx: GAUGE_LABEL.size * u, minSizePx: GAUGE_LABEL.min * u, maxWidth: innerWidth }, measure);
  const value = fields.value ?? { kind: "number" as const, text: "", number: null };
  const scoreBlock = textBlock({ text: value.text, font: title, sizePx: GAUGE_SCORE.size * u, minSizePx: GAUGE_SCORE.min * u, maxWidth: innerWidth }, measure);
  const verdictBlock = textBlock(
    { text: fields.detail?.text ?? "", font: body, sizePx: VERDICT.size * u, minSizePx: VERDICT.min * u, maxWidth: innerWidth, maxLines: VERDICT.lines, lineHeight: VERDICT.lineHeight },
    measure,
  );

  // Rows from the content's top: label, dial (its centre is the pivot), score, verdict.
  const outer = NEEDLE_DIAL.outer * u;
  const inner = outer - NEEDLE_DIAL.band * u;
  const hub = NEEDLE.hub * u;
  const dialTop = labelBlock.height > 0 ? labelBlock.height + NEEDLE_DIAL.gap * u : 0;
  const pivotY = dialTop + outer;
  const scoreTop = pivotY + hub + GAUGE_SCORE.gap * u;
  const scoreBottom = scoreBlock.height > 0 ? scoreTop + scoreBlock.height : pivotY + hub;
  const verdictTop = scoreBottom + VERDICT.gap * u;
  const contentHeight = verdictBlock.height > 0 ? verdictTop + verdictBlock.height : scoreBottom;
  const cardHeight = contentHeight + (CARD.padTop + CARD.padBottom) * u;
  const top = centre.y - cardHeight / 2 + CARD.padTop * u;
  const pivot = { x: centre.x, y: top + pivotY };

  const pieces: Piece[] = [card(input, c, cardHeight)];
  pieces.push(...centredLines(input, c, labelBlock, "label", top, mutedText(ink, panelColour, 0.3), 0.22));

  // The band and ticks draw on left to right; every dial piece wipes away the same way.
  const draw = introSpan(ph, 0.28, 0.6);
  const dialBox = { x1: pivot.x - outer - 2, y1: pivot.y - outer - 2, x2: pivot.x + outer + 2, y2: pivot.y + hub + 2 };
  const dialClip = wipeClip(dialBox, "left", draw, c.dialExit);
  const still = { x: [[fromMs, pivot.x]] as Frames, y: [[fromMs, pivot.y]] as Frames };
  const track: ShapePiece = { id: "track", kind: "shape", z: Z.track, fromMs, toMs, track: still, clip: dialClip, path: arcBandPath(0, 0, outer, inner, 180, 360), fill: { colour: neutralTrack(panelColour, ink, 0.1) } };
  const tickOuter = inner - TICKS.inset * u;
  const ticks: ShapePiece = {
    id: "ticks",
    kind: "shape",
    z: Z.ticks,
    fromMs,
    toMs,
    track: still,
    clip: dialClip,
    path: [
      ...radialTicksPath(0, 0, tickOuter - TICKS.major * u, tickOuter, 180, 360, Math.ceil(TICKS.count / 2), TICKS.width * u),
      ...radialTicksPath(0, 0, tickOuter - TICKS.minor * u, tickOuter, 180 + 180 / (TICKS.count - 1), 360 - 180 / (TICKS.count - 1), Math.floor(TICKS.count / 2), TICKS.width * u * 0.8),
    ],
    fill: { colour: mixColour(ink, panelColour, 0.55) },
  };
  pieces.push(track, ticks);

  // The swing: the fill sweeps to the score; the needle passes it by a few degrees and settles back.
  const swing = introSpan(ph, 0.56, 1);
  const reach = { startMs: swing.startMs, durMs: swing.durMs * 0.78 };
  const target = 180 + 180 * ratio;
  const overshoot = Math.min(NEEDLE.overshootDeg, 180 * ratio * 0.1);
  if (ratio > 0) {
    const sweep = halfDialSweep(pivot, outer, inner, ratio, { ...reach, ease: "out" }, c.dialExit);
    pieces.push({ id: "fill", kind: "shape", z: Z.fill, fromMs: swing.startMs, toMs, track: { ...still, rz: sweep.rz }, clip: sweep.clip, path: sweep.path, fill: { colour: accent } });
  }
  const needleRz: Frames = ratio > 0
    ? [[reach.startMs, 180], [reach.startMs + reach.durMs, target + overshoot, "out"], [swing.startMs + swing.durMs, target, "inOut"]]
    : [[fromMs, 180]];
  pieces.push({
    id: "needle",
    kind: "shape",
    z: Z.needle,
    fromMs,
    toMs,
    track: { ...still, rz: needleRz, o: [[introAt(ph, 0.44), 0], [introAt(ph, 0.56), 1]] },
    clip: exitClip(dialBox, c.dialExit),
    path: needlePath(inner - NEEDLE.inset * u, NEEDLE.base * u, hub),
    fill: { colour: ink },
  });

  if (scoreBlock.lines.length > 0) {
    const line = scoreBlock.lines[0]!;
    // A cut score shows as cut; a count-up would print digits the user did not type.
    const states = countUp(value.text, scoreBlock.truncated ? null : value.number, { startMs: reach.startMs, durMs: reach.durMs, endMs: toMs });
    const scoreTrack = moveTrack({ x: centre.x, y: top + scoreTop + line.baseline }, { move: rise(16 * u), beat: introSpan(ph, 0.5, 0.78) }, c.contentExit);
    states.forEach((state, index) => {
      pieces.push(blockTextPiece(scoreBlock, {
        id: `score:${index}`,
        z: Z.text,
        fromMs: index === 0 ? fromMs : state.fromMs,
        toMs: state.toMs,
        text: index === states.length - 1 && scoreBlock.truncated ? line.text : state.text,
        fill: ink,
        anchor: "baseline-center",
        track: scoreTrack,
        language,
      }));
    });
  }
  pieces.push(...centredLines(input, c, verdictBlock, "detail", top + verdictTop, mutedText(ink, panelColour, 0.36), 0.66));
  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "gauge-needle": gaugeNeedle,
};

export const scoreGaugeProgram: GraphicProgram = {
  family: "score-gauge",
  build: (input) => (VARIANTS[input.variant] ?? gaugeNeedle)(input),
};
