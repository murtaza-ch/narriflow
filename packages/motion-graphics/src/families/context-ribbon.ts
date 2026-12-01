import type { Clip, Measure, PathCmd, Piece, Track } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  contrastText,
  dotPath,
  fadeFrames,
  type GraphicFace,
  graphicFace,
  growClip,
  introSpan,
  mixColour,
  moveTrack,
  mutedText,
  outroSpan,
  type Phases,
  phases,
  readableOn,
  sequentialFades,
  shrink,
  type TextBlock,
  textBlock,
  wipeClip,
} from "../kit";
import { at, centreOn, clipped, filled, grouped, inkHeight, type Pt, rectAbout, shapePiece, still, textPieces } from "../kit/compose";

/**
 * context-ribbon: a small topic strip that can stay on screen through a clip (families-2.md §52).
 * `label` names the kind of context ("Topic"), `topic` says what is discussed. One line each: a long
 * topic shrinks, then ends in an ellipsis. Intro ≤ 400 ms, then nothing moves through the long hold.
 *
 * - `context-ribbon-label-split`: an accent label block wipes in, then the topic panel extends out of it.
 * - `context-ribbon-dot-pill`: one rounded pill with an accent dot, the label, a thin divider and the topic,
 *   scaling in from 0.92.
 * - `context-ribbon-folded-tab`: a ribbon with a folded accent end (a darker fold) slides down out of its
 *   own top edge; the label sits small above the topic.
 *
 * Wiped and slid parts stay inside fixed clips and never fade; the pill fades before its copy, which
 * then fades in one piece at a time. Layouts are drawn left to right, centred on the placement by their
 * rest box and reflected for right-to-left copy.
 */

export const CONTEXT_RIBBON_TIMING = { introMs: 400, outroMs: 250 } as const;

interface Ctx {
  readonly input: GraphicBuildInput;
  readonly u: number;
  readonly measure: Measure;
  readonly ph: Phases;
  readonly centre: Pt;
  readonly panel: string;
  readonly ink: string;
  readonly accent: string;
  readonly accentInk: string;
  readonly muted: string;
  readonly onAccent: string;
  readonly title: GraphicFace;
  readonly body: GraphicFace;
  readonly label: string;
  readonly topic: string;
  readonly rtl: boolean;
  readonly language: string | null;
}

function context(input: GraphicBuildInput): Ctx {
  const { colours, fields } = input;
  const label = fields.label?.text ?? "";
  const topic = fields.topic?.text ?? "";
  const first = [topic, label].find(filled) ?? "";
  const probe = textBlock({ text: first, font: graphicFace("Inter"), sizePx: 10, maxWidth: 1e9 }, input.measure);
  return {
    input,
    u: input.u,
    measure: input.measure,
    ph: phases(input.fromMs, input.toMs, CONTEXT_RIBBON_TIMING),
    centre: input.centerPx,
    panel: colours.panel!,
    ink: colours.text!,
    accent: colours.accent!,
    accentInk: readableOn(colours.accent!, colours.panel!),
    muted: mutedText(colours.text!, colours.panel!, 0.4),
    onAccent: contrastText(colours.accent!),
    title: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    body: graphicFace(input.fonts.body ?? "Inter", "bold"),
    label,
    topic,
    rtl: probe.direction === "rtl",
    language: input.language,
  };
}

const finish = (c: Ctx, pieces: Piece[]): GraphicBuildResult => centreOn(pieces, { measure: c.measure, ph: c.ph, centre: c.centre, rtl: c.rtl });

/** One line that shrinks to `minScale` of its size, then ends in an ellipsis. */
const oneLine = (c: Ctx, text: string, font: GraphicFace, size: number, maxWidth: number, minScale: number, letterSpacingEm = 0): TextBlock =>
  textBlock({ text, font, sizePx: size * c.u, minSizePx: size * minScale * c.u, maxWidth, maxLines: 1, letterSpacingEm }, c.measure);

const labelBlock = (c: Ctx, size: number, maxWidth: number): TextBlock => oneLine(c, c.label, c.body, size, maxWidth, 0.8, 0.06);
const topicBlock = (c: Ctx, size: number, maxWidth: number): TextBlock => oneLine(c, c.topic, c.title, size, maxWidth, 0.66);

/** `block` placed with its left edge at `x1`, its ink centred on `cy`. */
const linePieces = (c: Ctx, block: TextBlock, id: string, z: number, x1: number, cy: number, fill: string) =>
  textPieces(c.ph, block, { id, z, x1, x2: x1 + block.width, top: cy - inkHeight(block) / 2, fill, language: c.language });

// ─── context-ribbon-label-split ────────────────────────────────────────────

const SPLIT = { height: 84, radius: 18, labelPad: 24, topicPad: 30, maxW: 760, minLabel: 84 } as const;
const SPLIT_Z = { panel: 0, label: 1, text: 2 } as const;

function labelSplit(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = SPLIT;
  const pieces: Piece[] = [];
  const H = P.height * u;
  const r = P.radius * u;
  const label = labelBlock(c, 26, 280 * u);
  const labelW = label.lines.length > 0 ? label.width + 2 * P.labelPad * u : filled(c.topic) ? 0 : P.minLabel * u;
  const topic = topicBlock(c, 38, P.maxW * u - labelW - 2 * P.topicPad * u);
  const topicW = topic.lines.length > 0 ? topic.width + 2 * P.topicPad * u : 0;
  const exit = outroSpan(ph, 0.35, 0.95);

  if (labelW > 0) {
    const box = { x1: -2 * u, y1: -2 * u, x2: labelW + 2 * u, y2: H + 2 * u };
    const clip = wipeClip(box, "left", introSpan(ph, 0, 0.42), exit, "out");
    const block = shapePiece(ph, { id: "label:block", z: SPLIT_Z.label, path: rectAbout(labelW, H, topicW > 0 ? [r, 0, 0, r] : r), fill: c.accent, track: at(ph, labelW / 2, H / 2) });
    pieces.push(...clipped([block, ...linePieces(c, label, "label", SPLIT_Z.text, P.labelPad * u, H / 2, c.onAccent)], clip));
  }
  if (topicW > 0) {
    const box = { x1: labelW, y1: -2 * u, x2: labelW + topicW + 2 * u, y2: H + 2 * u };
    const clip = growClip(box, "left", introSpan(ph, labelW > 0 ? 0.34 : 0, 1), outroSpan(ph, 0, 0.5));
    const plate = shapePiece(ph, { id: "topic:panel", z: SPLIT_Z.panel, path: rectAbout(topicW, H, labelW > 0 ? [0, r, r, 0] : r), fill: c.panel, track: at(ph, labelW + topicW / 2, H / 2) });
    pieces.push(...clipped([plate, ...linePieces(c, topic, "topic", SPLIT_Z.text, labelW + P.topicPad * u, H / 2, c.ink)], clip));
  }
  return finish(c, pieces);
}

// ─── context-ribbon-dot-pill ───────────────────────────────────────────────

const PILL = { height: 76, padX: 30, dot: 8, dotGap: 14, divGap: 18, divider: 34, maxW: 760 } as const;
const PILL_Z = { pill: 0, content: 1 } as const;

function dotPill(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = PILL;
  const H = P.height * u;
  const cy = H / 2;
  const label = labelBlock(c, 24, 260 * u);
  const hasLabel = label.lines.length > 0;
  const lead = 2 * P.dot * u + P.dotGap * u + (hasLabel ? label.width : 0);
  const divider = hasLabel && filled(c.topic) ? 2 * P.divGap * u + 2 * u : P.dotGap * u;
  const topic = topicBlock(c, 34, P.maxW * u - 2 * P.padX * u - lead - divider);
  const hasTopic = topic.lines.length > 0;
  const W = 2 * P.padX * u + lead + (hasTopic ? divider + topic.width : 0) - (hasLabel || hasTopic ? 0 : P.dotGap * u);
  const pivot = { x: W / 2, y: cy };

  // The pill and its content share one geometry (0.92 → 1); the pill fades first, then each part in turn.
  const scaleIn = introSpan(ph, 0, 0.6);
  const geometry: Track = moveTrack(pivot, { move: { pose: { scale: 0.92 }, ease: "outQuint", fadeShare: 1 }, beat: scaleIn }, { move: shrink(0.94), beat: outroSpan(ph, 0, 1) });
  const pill = shapePiece(ph, { id: "pill", z: PILL_Z.pill, path: rectAbout(W, H, H / 2), fill: c.panel, shadowU: u, track: at(ph, pivot.x, pivot.y) });
  const pieces: Piece[] = grouped([pill], pivot, geometry, fadeFrames(introSpan(ph, 0, 0.34), outroSpan(ph, 0.55, 1)));

  let x = P.padX * u;
  const parts: Piece[][] = [];
  parts.push([shapePiece(ph, { id: "dot", z: PILL_Z.content, path: dotPath(P.dot * u), fill: c.accent, track: at(ph, x + P.dot * u, cy) })]);
  x += 2 * P.dot * u + P.dotGap * u;
  if (hasLabel) {
    parts.push(linePieces(c, label, "label", PILL_Z.content, x, cy, c.accentInk));
    x += label.width;
  }
  if (hasTopic) {
    if (hasLabel) {
      x += P.divGap * u;
      parts.push([shapePiece(ph, { id: "divider", z: PILL_Z.content, path: rectAbout(2 * u, P.divider * u, u), fill: mixColour(c.muted, c.panel, 0.3), track: at(ph, x + u, cy) })]);
      x += 2 * u + P.divGap * u;
    }
    parts.push(linePieces(c, topic, "topic", PILL_Z.content, x, cy, c.ink));
  }
  const turns = sequentialFades(introSpan(ph, 0.4, 1), outroSpan(ph, 0, 0.55), parts.length);
  parts.forEach((part, index) => {
    pieces.push(...grouped(part, pivot, geometry, fadeFrames(turns[index]!.fadeIn, turns[index]!.fadeOut)));
  });
  return finish(c, pieces);
}

// ─── context-ribbon-folded-tab ─────────────────────────────────────────────

const FOLD = { padL: 32, padR: 34, padY: 20, gap: 8, tail: 44, drop: 16, notch: 14, maxW: 760, minW: 220, radius: 6 } as const;
const FOLD_Z = { tail: 0, fold: 1, ribbon: 2, text: 3 } as const;

function foldedTab(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = FOLD;
  const pieces: Piece[] = [];
  const maxText = P.maxW * u - P.tail * u - (P.padL + P.padR) * u;
  const label = labelBlock(c, 21, maxText);
  const topic = topicBlock(c, 36, maxText);
  const gap = label.lines.length > 0 && topic.lines.length > 0 ? P.gap * u : 0;
  const contentH = label.height + gap + topic.height;
  const H = Math.max(76 * u, contentH + 2 * P.padY * u);
  const W = Math.max(P.minW * u, Math.max(label.width, topic.width) + (P.padL + P.padR) * u);
  const L = P.tail * u;
  const d = P.drop * u;

  // The tail behind the ribbon's start: lower by `d`, notched at its free end; the fold joins the two.
  const tail: PathCmd[] = [["M", -L, d], ["L", 0, d], ["L", 0, H + d], ["L", -L, H + d], ["L", -L + P.notch * u, d + H / 2], ["Z"]];
  const fold: PathCmd[] = [["M", 0, H], ["L", d, H], ["L", 0, H + d], ["Z"]];
  const dark = mixColour(c.accent, "#000000", 0.38);
  const parts: Piece[] = [
    shapePiece(ph, { id: "tail", z: FOLD_Z.tail, path: tail, fill: c.accent, track: at(ph, 0, 0) }),
    shapePiece(ph, { id: "fold", z: FOLD_Z.fold, path: fold, fill: dark, track: at(ph, 0, 0) }),
    shapePiece(ph, { id: "ribbon", z: FOLD_Z.ribbon, path: rectAbout(W, H, [0, P.radius * u, P.radius * u, 0]), fill: c.panel, track: at(ph, W / 2, H / 2) }),
  ];
  const x1 = P.padL * u;
  const top = (H - contentH) / 2;
  parts.push(...textPieces(ph, label, { id: "label", z: FOLD_Z.text, x1, x2: x1 + label.width, top, fill: c.accentInk, language: c.language }));
  parts.push(...textPieces(ph, topic, { id: "topic", z: FOLD_Z.text, x1, x2: x1 + topic.width, top: top + label.height + gap, fill: c.ink, language: c.language }));

  // The whole ribbon slides down out of its own top edge (a fixed clip on its rest box), opaque throughout.
  const box = { x1: -L - 2 * u, y1: -2 * u, x2: W + 2 * u, y2: H + d + 2 * u };
  const clip: Clip = { x1: still(ph.fromMs, box.x1), y1: still(ph.fromMs, box.y1), x2: still(ph.fromMs, box.x2), y2: still(ph.fromMs, box.y2) };
  const pivot = { x: 0, y: 0 };
  const lift = -(H + d + 6 * u);
  const geometry = moveTrack(pivot, { move: { pose: { dy: lift, opacity: 1 }, ease: "outQuint", fadeShare: 1 }, beat: introSpan(ph, 0, 1) }, { move: { pose: { dy: lift, opacity: 1 }, ease: "in", fadeShare: 1 }, beat: outroSpan(ph, 0, 0.95) });
  pieces.push(...clipped(grouped(parts, pivot, geometry), clip));
  return finish(c, pieces);
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "context-ribbon-label-split": labelSplit,
  "context-ribbon-dot-pill": dotPill,
  "context-ribbon-folded-tab": foldedTab,
};

export const contextRibbonProgram: GraphicProgram = {
  family: "context-ribbon",
  build: (input) => (VARIANTS[input.variant] ?? labelSplit)(input),
};
