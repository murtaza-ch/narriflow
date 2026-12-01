import { ellipsePath, type Frames, type PathCmd, type Piece, polygonPath, roundedRectPath, type Track } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  type Beat,
  blockTextPiece,
  combine,
  contrastRatio,
  fade,
  fadeFrames,
  fadeScale,
  type GraphicFace,
  graphicFace,
  introSpan,
  inTurn,
  lineAnchor,
  luminance,
  mixColour,
  moveTrack,
  mutedText,
  outroSpan,
  panelPath,
  phases,
  popOpaque,
  readableOn,
  restBox,
  rise,
  shrinkOpaque,
  type TextBlock,
  textBlock,
} from "../kit";

/**
 * key-combo: a keyboard shortcut drawn as keycaps, for software tutorials (families-2.md §65).
 *
 * - `key-combo-keycap-row`: 3D-ish keycaps (a face over a darker base) pop in left to right with a
 *   "+" disc between them; the action sits on a plate below.
 * - `key-combo-press-sequence`: the same keycaps appear, then each presses down 6u in turn with an
 *   accent outline flash (no glow); the action fades in after. Every press ends inside the intro.
 * - `key-combo-flat-chips`: flat rounded chips in one accent-tinted pill, the action on the same
 *   pill to the right of a divider.
 *
 * Blank keys collapse; a key's width fits its label (at least square). A row wider than the rest box
 * scales down as a whole (keys, gaps and labels), so long labels never wrap or cut. Keycaps are drawn
 * shapes, never a brand keyboard or OS logo. Keys read left to right in every language, as shortcuts
 * are written; the action follows its own direction.
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1).
 */

const MAX_WIDTH = 860;
const KEY = { height: 104, depth: 12, radius: 20, padX: 30, font: 44, min: 30 } as const;
const PLUS = { gap: 52, pressGap: 64, disc: 36, arm: 16, thick: 6 } as const;
const ACTION = { gap: 28, height: 72, padX: 34, font: 32, min: 24 } as const;
const PRESS = { depth: 6, ring: 7, stroke: 4 } as const;
const CHIPS = { height: 104, padX: 22, chip: 64, chipPadX: 22, radius: 16, font: 32, min: 24, plusGap: 40, plusArm: 9, plusThick: 4, divider: 28, dividerH: 48, action: 30, actionMin: 22, actionRoom: 260 } as const;
const Z = { plate: 0, base: 1, face: 2, ring: 3, label: 4, plus: 2, plusMark: 3 } as const;
export const KEY_COMBO_TIMING = { introMs: 640, outroMs: 280 } as const;
export const KEY_COMBO_PRESS_TIMING = { introMs: 800, outroMs: 280 } as const;

/** The typed keys in order; with nothing typed at all (no key, no action), one blank keycap still shows. */
function keysOf(input: GraphicBuildInput): string[] {
  const keys = ["key1", "key2", "key3", "key4"].map((key) => (input.fields[key]?.text ?? "").trim()).filter((text) => text !== "");
  return keys.length === 0 && (input.fields.action?.text ?? "").trim() === "" ? [""] : keys;
}

/** A filled plus `arm` px from its centre to each tip, `thick` px wide, centred on (0, 0). */
function plusPath(arm: number, thick: number): PathCmd[] {
  const t = thick / 2;
  return polygonPath([[-t, -arm], [t, -arm], [t, -t], [arm, -t], [arm, t], [t, t], [t, arm], [-t, arm], [-t, t], [-arm, t], [-arm, -t], [-t, -t]]);
}

/** A rounded-rectangle outline as an open-free closed path (stroked). */
const ringPathAround = (width: number, height: number, radius: number): PathCmd[] => roundedRectPath(-width / 2, -height / 2, width, height, radius);

interface KeyLayout {
  readonly block: TextBlock;
  readonly width: number;
  readonly x: number;
}

/** Keys laid out in one row at the scale `k` that fits `maxWidth`. */
function layoutKeys(labels: readonly string[], face: GraphicFace, input: GraphicBuildInput, gap: number, maxWidth: number): { keys: KeyLayout[]; k: number; width: number } {
  const { u, measure } = input;
  const natural = labels.map((text) => textBlock({ text, font: face, sizePx: KEY.font * u, maxWidth: 4000 * u }, measure));
  const widthAt = (block: TextBlock, k: number) => Math.max(KEY.height * u * k, block.width * (k * (KEY.font * u)) / Math.max(block.sizePx, 1e-6) + 2 * KEY.padX * u * k);
  const total = natural.reduce((sum, block) => sum + widthAt(block, 1), 0) + gap * u * Math.max(0, labels.length - 1);
  const k = Math.min(1, maxWidth / Math.max(total, 1e-6));
  const blocks = labels.map((text) => textBlock({ text, font: face, sizePx: KEY.font * u * k, minSizePx: KEY.min * u * k, maxWidth: 4000 * u }, measure));
  const widths = blocks.map((block) => Math.max(KEY.height * u * k, block.width + 2 * KEY.padX * u * k));
  const width = widths.reduce((sum, w) => sum + w, 0) + gap * u * k * Math.max(0, labels.length - 1);
  let x = -width / 2;
  const keys = blocks.map((block, index) => {
    const at = { block, width: widths[index]!, x: x + widths[index]! / 2 };
    x += widths[index]! + gap * u * k;
    return at;
  });
  return { keys, k, width };
}

/** The keycap row variants (`keycap-row`, `press-sequence`). */
function keycaps(input: GraphicBuildInput, press: boolean): GraphicBuildResult {
  const { u, measure, colours, fields, fromMs, toMs, language } = input;
  const ph = phases(fromMs, toMs, press ? KEY_COMBO_PRESS_TIMING : KEY_COMBO_TIMING);
  const centre = input.centerPx;
  const face = colours.panel!;
  const ink = colours.text!;
  const accent = colours.accent!;
  const base = luminance(face) > 0.35 ? mixColour(face, "#000000", 0.28) : mixColour(face, ink, 0.3);
  const titleBold = graphicFace(input.fonts.title ?? "Inter Tight", "bold");
  const body = graphicFace(input.fonts.body ?? "Inter");

  const labels = keysOf(input);
  const gap = press ? PLUS.pressGap : PLUS.gap;
  const row = layoutKeys(labels, titleBold, input, gap, MAX_WIDTH * u);
  const k = row.k;
  const keyH = KEY.height * u * k;
  const depth = KEY.depth * u * k;
  const action = textBlock({ text: fields.action?.text ?? "", font: body, sizePx: ACTION.font * u, minSizePx: ACTION.min * u, maxWidth: (MAX_WIDTH - 2 * ACTION.padX) * u }, measure);
  const actionLine = action.lines[0];
  const rowH = labels.length > 0 ? keyH + depth : 0;
  const plateH = actionLine ? ACTION.height * u : 0;
  const total = rowH + (rowH > 0 && actionLine ? ACTION.gap * u : 0) + plateH;
  const top = centre.y - total / 2;
  const faceY = top + keyH / 2;

  // Choreography (fractions of the intro): keys pop in turn, labels follow; presses run after; the action last.
  const n = labels.length;
  const popEnd = press ? 0.42 : 0.62;
  const popBeat = (index: number): Beat => {
    const step = n > 1 ? (popEnd - 0.3) / (n - 1) : 0;
    return introSpan(ph, step * index, step * index + 0.3);
  };
  const labelIn = (index: number): Beat => {
    const pop = popBeat(index);
    return { startMs: pop.startMs + pop.durMs * 0.6, durMs: ph.introMs * 0.2 };
  };
  const textOut = outroSpan(ph, 0, 0.5);
  const shapeOut = outroSpan(ph, 0.4, 0.9);
  const pieces: Piece[] = [];

  row.keys.forEach((key, index) => {
    const x = centre.x + key.x;
    const at = { x, y: faceY };
    const enter = { move: popOpaque(0), beat: popBeat(index) };
    const exit = { move: shrinkOpaque(), beat: shapeOut };
    const baseTrack = moveTrack(at, enter, exit);
    let faceTrack: Track = baseTrack;
    let labelY: Frames | null = null;
    const line = key.block.lines[0];
    const baseline = faceY + (titleBold.capHeight * key.block.sizePx) / 2;
    if (press) {
      // Each key presses down and springs back in turn, after every key has landed.
      const step = n > 1 ? 0.32 / n : 0.32;
      const start = introSpan(ph, 0.48 + step * index, 0.48 + step * index + Math.min(0.2, step * 1.6));
      const down = start.startMs + start.durMs * 0.4;
      const up = start.startMs + start.durMs;
      faceTrack = { ...baseTrack, y: [[start.startMs, faceY], [down, faceY + PRESS.depth * u * k, "out"], [up, faceY, "out"]] };
      labelY = [[start.startMs, baseline], [down, baseline + PRESS.depth * u * k, "out"], [up, baseline, "out"]];
      // The accent outline flashes around the key while it is down: a fixed stroke fading in and out.
      const ringW = key.width + 2 * PRESS.ring * u * k;
      const ringH = keyH + depth + 2 * PRESS.ring * u * k;
      pieces.push({
        id: `ring:${index}`,
        kind: "shape",
        z: Z.ring,
        fromMs: start.startMs,
        toMs: up + ph.introMs * 0.02,
        track: { x: [[start.startMs, x]], y: [[start.startMs, faceY + depth / 2]], o: [[start.startMs, 0], [down, 1], [up, 0]] },
        path: ringPathAround(ringW, ringH, (KEY.radius + PRESS.ring) * u * k),
        stroke: { widthPx: PRESS.stroke * u, colour: accent },
      });
    }
    pieces.push({ id: `base:${index}`, kind: "shape", z: Z.base, fromMs, toMs, track: baseTrack, path: roundedRectPath(-key.width / 2, -keyH / 2 + depth, key.width, keyH, KEY.radius * u * k), fill: { colour: base } });
    pieces.push({ id: `face:${index}`, kind: "shape", z: Z.face, fromMs, toMs, track: faceTrack, path: roundedRectPath(-key.width / 2, -keyH / 2, key.width, keyH, KEY.radius * u * k), fill: { colour: face } });
    const labelIn_ = labelIn(index);
    const labelTrack: Track = { x: [[labelIn_.startMs, x]], y: labelY ?? [[labelIn_.startMs, baseline]], o: fadeFrames(labelIn_, textOut) };
    if (line) pieces.push(blockTextPiece(key.block, { id: `key:${index}`, z: Z.label, fromMs, toMs, text: line.text, fill: ink, anchor: "baseline-center", track: labelTrack, language }));
    if (index < n - 1) {
      // The "+" disc between this key and the next: a keycap-coloured disc with an accent plus, so it reads on any footage.
      const next = row.keys[index + 1]!;
      const px = centre.x + (key.x + key.width / 2 + next.x - next.width / 2) / 2;
      const discAt = { x: px, y: faceY + depth / 2 };
      const pop = popBeat(index + 0.5);
      const discTrack = moveTrack(discAt, { move: popOpaque(0), beat: pop }, { move: shrinkOpaque(), beat: shapeOut });
      pieces.push({ id: `plus-disc:${index}`, kind: "shape", z: Z.plus, fromMs, toMs, track: discTrack, path: ellipsePath(0, 0, (PLUS.disc / 2) * u * k), fill: { colour: face } });
      pieces.push({ id: `plus:${index}`, kind: "shape", z: Z.plusMark, fromMs, toMs, track: discTrack, path: plusPath(PLUS.arm * 0.62 * u * k, PLUS.thick * u * k), fill: { colour: readableOn(accent, face, 3) } });
    }
  });

  if (actionLine) {
    const plateW = Math.min(MAX_WIDTH * u, action.width + 2 * ACTION.padX * u);
    const plateAt = { x: centre.x, y: top + total - plateH / 2 };
    const plateIn = introSpan(ph, press ? 0.78 : 0.5, press ? 0.96 : 0.82);
    pieces.push({
      id: "action-plate",
      kind: "shape",
      z: Z.plate,
      fromMs,
      toMs,
      track: moveTrack(plateAt, { move: { ...combine(rise(14 * u), fadeScale(0.94)), fadeShare: 0.5 }, beat: plateIn }, { move: fade(), beat: outroSpan(ph, 0.5, 1) }),
      path: panelPath(plateW, plateH, plateH / 2),
      fill: { colour: face },
    });
    const at = lineAnchor(actionLine, "center", plateAt.x - plateW / 2, plateAt.x + plateW / 2);
    const textStart = plateIn.startMs + plateIn.durMs * 0.55;
    const fadeIn: Beat = { startMs: textStart, durMs: Math.max(1e-3, ph.introEnd - textStart) };
    pieces.push(blockTextPiece(action, { id: "action", z: Z.label, fromMs, toMs, text: actionLine.text, fill: mutedText(ink, face, 0.15), anchor: at.anchor, track: { x: [[fadeIn.startMs, at.x]], y: [[fadeIn.startMs, plateAt.y + (body.capHeight * action.sizePx) / 2]], o: fadeFrames(fadeIn, textOut) }, language }));
  }

  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

/** `key-combo-flat-chips`: chips and the action in one accent-tinted pill. */
function flatChips(input: GraphicBuildInput): GraphicBuildResult {
  const { u, measure, colours, fields, fromMs, toMs, language } = input;
  const ph = phases(fromMs, toMs, KEY_COMBO_TIMING);
  const centre = input.centerPx;
  const panel = colours.panel!;
  const ink = colours.text!;
  const accent = colours.accent!;
  const pill = mixColour(panel, accent, 0.2);
  const pillInk = contrastRatio(ink, pill) >= 4.5 ? ink : readableOn(ink, pill);
  const titleBold = graphicFace(input.fonts.title ?? "Inter Tight", "bold");
  const body = graphicFace(input.fonts.body ?? "Inter");
  const labels = keysOf(input);
  const n = labels.length;

  const actionText = fields.action?.text ?? "";
  const hasAction = actionText.trim() !== "";
  // Chips take what they need, up to leaving the action its room; then the whole chip run scales.
  const naturalChips = labels.map((text) => textBlock({ text, font: titleBold, sizePx: CHIPS.font * u, maxWidth: 4000 * u }, measure));
  const chipW = (block: TextBlock, k: number) => Math.max(CHIPS.chip * u * k, block.width + 2 * CHIPS.chipPadX * u * k);
  const naturalRun = naturalChips.reduce((sum, block) => sum + chipW(block, 1), 0) + CHIPS.plusGap * u * Math.max(0, n - 1);
  const inner = (MAX_WIDTH - 2 * CHIPS.padX) * u;
  const divider = n > 0 && hasAction ? CHIPS.divider * 2 * u : 0;
  const runRoom = inner - divider - (hasAction ? CHIPS.actionRoom * u : 0);
  const k = Math.min(1, runRoom / Math.max(naturalRun, 1e-6));
  const chips = labels.map((text) => textBlock({ text, font: titleBold, sizePx: CHIPS.font * u * k, minSizePx: CHIPS.min * u * k, maxWidth: 4000 * u }, measure));
  const widths = chips.map((block) => chipW(block, k));
  const run = widths.reduce((sum, w) => sum + w, 0) + CHIPS.plusGap * u * k * Math.max(0, n - 1);
  const action = textBlock({ text: actionText, font: body, sizePx: CHIPS.action * u, minSizePx: CHIPS.actionMin * u, maxWidth: inner - run - divider, maxLines: 2, lineHeight: 1.18 }, measure);
  const contentW = run + divider + (action.lines.length > 0 ? action.width : 0);
  const height = Math.max(CHIPS.height * u, action.height + 2 * CHIPS.padX * u);
  const pillW = Math.max(height, contentW + 2 * CHIPS.padX * u);
  const left = centre.x - pillW / 2 + CHIPS.padX * u;
  const chipH = CHIPS.chip * u * k;

  const pieces: Piece[] = [];
  const pillIn = introSpan(ph, 0, 0.42);
  const textOut = outroSpan(ph, 0, 0.5);
  const shapeOut = outroSpan(ph, 0.4, 0.75);
  const pillOut = outroSpan(ph, 0.6, 1);
  pieces.push({
    id: "pill",
    kind: "shape",
    z: Z.plate,
    fromMs,
    toMs,
    track: moveTrack(centre, { move: { ...combine(rise(20 * u), fadeScale(0.9)), fadeShare: 0.4 }, beat: pillIn }, { move: fade(), beat: pillOut }),
    path: panelPath(pillW, height, height / 2),
    fill: { colour: pill },
  });

  let x = left;
  chips.forEach((block, index) => {
    const w = widths[index]!;
    const at = { x: x + w / 2, y: centre.y };
    const step = n > 1 ? 0.3 / (n - 1) : 0;
    const pop = introSpan(ph, 0.3 + step * index, 0.3 + step * index + 0.3);
    pieces.push({ id: `chip:${index}`, kind: "shape", z: Z.face, fromMs, toMs, track: moveTrack(at, { move: popOpaque(0), beat: pop }, { move: shrinkOpaque(), beat: shapeOut }), path: roundedRectPath(-w / 2, -chipH / 2, w, chipH, CHIPS.radius * u * k), fill: { colour: panel } });
    const labelIn: Beat = { startMs: pop.startMs + pop.durMs * 0.55, durMs: ph.introMs * 0.16 };
    if (block.lines[0]) pieces.push(blockTextPiece(block, { id: `key:${index}`, z: Z.label, fromMs, toMs, text: block.lines[0].text, fill: ink, anchor: "baseline-center", track: { x: [[labelIn.startMs, at.x]], y: [[labelIn.startMs, at.y + (titleBold.capHeight * block.sizePx) / 2]], o: fadeFrames(labelIn, textOut) }, language }));
    x += w;
    if (index < n - 1) {
      const plusAt = { x: x + (CHIPS.plusGap * u * k) / 2, y: centre.y };
      pieces.push({ id: `plus:${index}`, kind: "shape", z: Z.plusMark, fromMs, toMs, track: moveTrack(plusAt, { move: popOpaque(0), beat: { startMs: pop.startMs + pop.durMs * 0.4, durMs: pop.durMs * 0.6 } }, { move: shrinkOpaque(), beat: shapeOut }), path: plusPath(CHIPS.plusArm * u * k, CHIPS.plusThick * u * k), fill: { colour: mutedText(pillInk, pill, 0.25, 3) } });
      x += CHIPS.plusGap * u * k;
    }
  });

  if (action.lines.length > 0) {
    if (n > 0) {
      const dividerX = x + CHIPS.divider * u;
      const dh = Math.max(CHIPS.dividerH * u, Math.min(height - 2 * CHIPS.padX * u, action.height));
      const reveal = introSpan(ph, 0.5, 0.7);
      pieces.push({ id: "divider", kind: "shape", z: Z.face, fromMs, toMs, track: { x: [[reveal.startMs, dividerX]], y: [[reveal.startMs, centre.y]], sx: [[reveal.startMs, 1]], sy: [[reveal.startMs, 0], [reveal.startMs + reveal.durMs, 1, "outQuint"], [shapeOut.startMs, 1], [shapeOut.startMs + shapeOut.durMs, 0, "in"]] }, path: roundedRectPath(-1.5 * u, -dh / 2, 3 * u, dh, 1.5 * u), fill: { colour: mixColour(pill, pillInk, 0.35) } });
      x += divider;
    }
    const top = centre.y - action.height / 2;
    const textIn = introSpan(ph, 0.6, 1);
    const lines = action.lines.map((line, index) => {
      const at = lineAnchor(line, "start", x, x + action.width);
      return blockTextPiece(action, { id: `action:${index}`, z: Z.label, fromMs, toMs, text: line.text, fill: pillInk, anchor: at.anchor, track: { x: [[textIn.startMs, at.x]], y: [[textIn.startMs, top + line.baseline]] }, language });
    });
    pieces.push(...inTurn(lines, textIn, textOut));
  }

  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "key-combo-keycap-row": (input) => keycaps(input, false),
  "key-combo-press-sequence": (input) => keycaps(input, true),
  "key-combo-flat-chips": flatChips,
};

export const keyComboProgram: GraphicProgram = {
  family: "key-combo",
  build: (input) => (VARIANTS[input.variant] ?? VARIANTS["key-combo-keycap-row"]!)(input),
};

