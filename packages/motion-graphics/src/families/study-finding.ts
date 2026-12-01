import type { Clip, Measure, PathCmd, Piece, Track } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  type Beat,
  combine,
  contrastText,
  fadeScale,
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
  popOpaque,
  readableOn,
  rise,
  shrink,
  shrinkOpaque,
  type TextBlock,
  textBlock,
  wholeWordBlock,
} from "../kit";
import { at, beatEnd, capOf, centreOn, clipped, fadeInTurn, filled, grouped, inkHeight, type Pt, rectAbout, shapePiece, still, textPieces } from "../kit/compose";
import { lineInk, POP_PEAK } from "../kit/painted";

/**
 * study-finding: one authored result with its sample and source (families-2.md §57). `result` is text,
 * never counted up (it may read "3×" or "half"); `finding` says what it measured; `sample` and `source`
 * credit it. Nothing adds "verified", a seal or a check: the creator's claim stays theirs.
 *
 * - `study-finding-big-result`: a huge accent result, the finding below, then a divider with the sample on
 *   the left and the source on the right.
 * - `study-finding-lab-card`: a card with a small "Study" tab on its top edge; result and finding side by
 *   side, sample and source in the footer.
 * - `study-finding-bracket-stat`: the result between two accent round brackets that open outward from its
 *   centre, the finding beneath, sample and source as two small chips.
 *
 * Cards settle before copy fades onto them, one piece at a time; the result pops or is unveiled by its
 * brackets fully opaque; dividers wipe. Layouts are drawn left to right, centred on the placement by their
 * rest box and reflected for right-to-left copy.
 */

export const STUDY_FINDING_TIMING = { introMs: 800, outroMs: 300 } as const;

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
  readonly result: string;
  readonly finding: string;
  readonly sample: string;
  readonly source: string;
  readonly rtl: boolean;
  readonly language: string | null;
}

function context(input: GraphicBuildInput): Ctx {
  const { colours, fields } = input;
  const result = fields.result?.text ?? "";
  const finding = fields.finding?.text ?? "";
  const sample = fields.sample?.text ?? "";
  const source = fields.source?.text ?? "";
  const first = [finding, sample, source, result].find(filled) ?? "";
  const probe = textBlock({ text: first, font: graphicFace("Inter"), sizePx: 10, maxWidth: 1e9 }, input.measure);
  return {
    input,
    u: input.u,
    measure: input.measure,
    ph: phases(input.fromMs, input.toMs, STUDY_FINDING_TIMING),
    centre: input.centerPx,
    panel: colours.panel!,
    ink: colours.text!,
    accent: colours.accent!,
    accentInk: readableOn(colours.accent!, colours.panel!, 3),
    muted: mutedText(colours.text!, colours.panel!, 0.36),
    onAccent: contrastText(colours.accent!),
    title: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    body: graphicFace(input.fonts.body ?? "Inter"),
    result,
    finding,
    sample,
    source,
    rtl: probe.direction === "rtl",
    language: input.language,
  };
}

const finish = (c: Ctx, pieces: Piece[]): GraphicBuildResult => centreOn(pieces, { measure: c.measure, ph: c.ph, centre: c.centre, rtl: c.rtl });

const resultBlock = (c: Ctx, size: number, maxWidth: number): TextBlock =>
  textBlock({ text: c.result, font: c.title, sizePx: size * c.u, minSizePx: size * 0.45 * c.u, maxWidth, maxLines: 1, letterSpacingEm: -0.02 }, c.measure);

const findingBlock = (c: Ctx, size: number, maxWidth: number, lines = 3): TextBlock =>
  wholeWordBlock({ text: c.finding, font: c.body, sizePx: size * c.u, minSizePx: size * 0.74 * c.u, maxWidth, maxLines: lines, lineHeight: 1.2 }, c.measure);

const smallLine = (c: Ctx, text: string, maxWidth: number, size = 24): TextBlock =>
  textBlock({ text, font: c.body, sizePx: size * c.u, minSizePx: size * 0.82 * c.u, maxWidth, maxLines: 1 }, c.measure);

/** A card rising onto its rest over `enter`, shrinking away over `exit`. */
const cardTrack = (c: Ctx, centre: Pt, enter: Beat, exit: Beat): Track =>
  moveTrack(centre, { move: { ...combine(rise(26 * c.u), fadeScale(0.95)), fadeShare: 0.4 }, beat: enter }, { move: shrink(0.94), beat: exit });

/** Pieces popping about `pivot` fully opaque over `enter` and shrinking away over `exit`. */
function popGroup<T extends Piece>(pieces: readonly T[], pivot: Pt, enter: Beat, exit: Beat): T[] {
  return grouped(pieces, pivot, moveTrack(pivot, { move: popOpaque(0), beat: enter }, { move: shrinkOpaque(), beat: exit }));
}


/**
 * The footer under a divider: sample at the start, source at the end of one row when both fit whole,
 * else each on its own row. Returns its pieces (divider wiped, copy faded in turn) and height.
 */
function footer(c: Ctx, x1: number, x2: number, top: number, z: number, o: { divider: Beat; copy: Beat; exit: Beat }): { pieces: Piece[]; height: number } {
  const { u, ph } = c;
  const width = x2 - x1;
  const both = filled(c.sample) && filled(c.source);
  const natural = (text: string) => smallLine(c, text, 1e6).width;
  const stacked = both && natural(c.sample) + natural(c.source) + 32 * u > width;
  const sample = smallLine(c, c.sample, width);
  const source = smallLine(c, c.source, width);
  if (sample.lines.length === 0 && source.lines.length === 0) return { pieces: [], height: 0 };
  const pieces: Piece[] = [];
  const ruleY = top + 1.5 * u;
  const box = { x1: x1 - u, y1: ruleY - 4 * u, x2: x2 + u, y2: ruleY + 4 * u };
  pieces.push({ ...shapePiece(ph, { id: "divider", z, path: rectAbout(width, 3 * u, 1.5 * u), fill: mixColour(c.panel, c.ink, 0.16), track: at(ph, (x1 + x2) / 2, ruleY) }), clip: growClip(box, "left", o.divider, o.exit) });
  const rowTop = top + 22 * u;
  const sourceTop = stacked ? rowTop + sample.height + 6 * u : rowTop;
  const copy = [
    ...textPieces(ph, sample, { id: "sample", z, x1, x2: x1 + sample.width, top: rowTop, fill: c.muted, language: c.language }),
    ...textPieces(ph, source, { id: "source", z, x1: stacked ? x1 : x2 - source.width, x2: stacked ? x1 + source.width : x2, top: sourceTop, fill: c.muted, language: c.language }),
  ];
  pieces.push(...fadeInTurn(copy, o.copy, o.exit, 6 * u));
  return { pieces, height: stacked ? sourceTop - top + source.height : 22 * u + Math.max(sample.height, source.height) };
}

// ─── study-finding-big-result ──────────────────────────────────────────────

const BIG = { text: 700, padX: 50, padY: 44, minW: 420, radius: 28, result: 150, finding: 38, gap: 14, footGap: 30 } as const;
const BIG_Z = { card: 0, text: 1 } as const;

function bigResult(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = BIG;
  const pieces: Piece[] = [];
  const result = resultBlock(c, P.result, P.text * u);
  const finding = findingBlock(c, P.finding, P.text * u);
  const gap = result.lines.length > 0 && finding.lines.length > 0 ? P.gap * u : 0;
  const hasFoot = filled(c.sample) || filled(c.source);
  const W = Math.max(P.minW * u, Math.max(result.width, finding.width) + 2 * P.padX * u, hasFoot ? 560 * u : 0);
  const x1 = P.padX * u;
  const x2 = W - P.padX * u;
  // Lay out from the top, then size the card around it.
  const resultTop = P.padY * u;
  const resultPivot = { x: x1, y: resultTop + capOf(result) };
  // The result pops about its baseline, so while the finding fades in its painted descent reaches
  // `POP_PEAK` times as far below; a fallback script (Arabic) descends well past the box's allowance.
  const resultFloor = result.lines.length > 0 ? resultPivot.y + POP_PEAK * Math.max(0, lineInk(result, 0, c.measure).bottom) : resultTop;
  const designedTop = resultTop + result.height + gap - (result.lines.length > 0 ? result.sizePx * 0.12 : 0);
  // The finding's painted top keeps a gap below that floor.
  const findingTop = gap > 0 ? Math.max(designedTop, resultFloor + gap - (finding.lines[0]!.baseline + lineInk(finding, 0, c.measure).top)) : designedTop;
  const designedFoot = findingTop + finding.height + (hasFoot && (result.lines.length > 0 || finding.lines.length > 0) ? P.footGap * u : 0);
  const footTop = hasFoot && result.lines.length > 0 ? Math.max(designedFoot, resultFloor + P.gap * u) : designedFoot;
  const foot = footer(c, x1, x2, footTop, BIG_Z.text, { divider: introSpan(ph, 0.66, 0.86), copy: introSpan(ph, 0.78, 1), exit: outroSpan(ph, 0, 0.35) });
  const H = Math.max(160 * u, footTop + foot.height + P.padY * u);
  pieces.push(shapePiece(ph, { id: "card", z: BIG_Z.card, path: rectAbout(W, H, P.radius * u), fill: c.panel, shadowU: u, track: cardTrack(c, { x: W / 2, y: H / 2 }, introSpan(ph, 0, 0.34), outroSpan(ph, 0.45, 0.95)) }));
  if (result.lines.length > 0) {
    const pieceSet = textPieces(ph, result, { id: "result", z: BIG_Z.text, x1, x2: x1 + result.width, top: resultTop, fill: c.accentInk, language: c.language });
    pieces.push(...popGroup(pieceSet, resultPivot, introSpan(ph, 0.3, 0.62), outroSpan(ph, 0.1, 0.45)));
  }
  pieces.push(...fadeInTurn(textPieces(ph, finding, { id: "finding", z: BIG_Z.text, x1, x2: x1 + finding.width, top: findingTop, fill: c.ink, language: c.language }), introSpan(ph, 0.5, 0.76), outroSpan(ph, 0, 0.4), 8 * u));
  pieces.push(...foot.pieces);
  return finish(c, pieces);
}

// ─── study-finding-lab-card ────────────────────────────────────────────────

const LAB = { text: 720, padX: 46, padY: 40, minW: 460, radius: 26, result: 120, finding: 34, gap: 34, resultMax: 300, footGap: 30, tabH: 46, tabPad: 20 } as const;
const LAB_Z = { card: 0, text: 1, tab: 3 } as const;

function labCard(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = LAB;
  const pieces: Piece[] = [];
  const result = resultBlock(c, P.result, P.resultMax * u);
  const gap = result.lines.length > 0 && filled(c.finding) ? P.gap * u : 0;
  const finding = findingBlock(c, P.finding, P.text * u - result.width - gap, 4);
  const rowH = Math.max(result.lines.length > 0 ? capOf(result) + result.sizePx * 0.06 : 0, finding.height);
  const hasFoot = filled(c.sample) || filled(c.source);
  const W = Math.max(P.minW * u, result.width + gap + finding.width + 2 * P.padX * u, hasFoot ? 600 * u : 0);
  const x1 = P.padX * u;
  const x2 = W - P.padX * u;
  const rowTop = P.padY * u;
  const footTop = rowTop + rowH + (hasFoot && rowH > 0 ? P.footGap * u : 0);
  const foot = footer(c, x1, x2, footTop, LAB_Z.text, { divider: introSpan(ph, 0.66, 0.86), copy: introSpan(ph, 0.78, 1), exit: outroSpan(ph, 0, 0.35) });
  const H = Math.max(150 * u, footTop + foot.height + P.padY * u);
  const r = P.radius * u;
  pieces.push(shapePiece(ph, { id: "card", z: LAB_Z.card, path: rectAbout(W, H, [0, r, r, r]), fill: c.panel, shadowU: u, track: cardTrack(c, { x: W / 2, y: H / 2 }, introSpan(ph, 0, 0.34), outroSpan(ph, 0.45, 0.95)) }));

  // The "Study" tab rises out of the card's top edge at the left.
  const labelBlock = textBlock({ text: "Study", font: c.title, sizePx: 22 * u, maxWidth: 200 * u, letterSpacingEm: 0.06 }, c.measure);
  const tabW = labelBlock.width + 2 * P.tabPad * u;
  const tabH = P.tabH * u;
  const tab = shapePiece(ph, { id: "tab", z: LAB_Z.tab, path: rectAbout(tabW, tabH, [12 * u, 12 * u, 0, 0]), fill: c.accent, track: at(ph, tabW / 2, -tabH / 2) });
  const tabText = textPieces(ph, labelBlock, { id: "tab:text", z: LAB_Z.tab + 1, x1: P.tabPad * u, x2: P.tabPad * u + labelBlock.width, top: -tabH + (tabH - inkHeight(labelBlock)) / 2, fill: c.onAccent, language: null });
  pieces.push(...popGroup([tab, ...tabText], { x: 0, y: 0 }, introSpan(ph, 0.28, 0.52), outroSpan(ph, 0.25, 0.5)));

  if (result.lines.length > 0) {
    const top = rowTop + (rowH - capOf(result)) / 2;
    pieces.push(...popGroup(textPieces(ph, result, { id: "result", z: LAB_Z.text, x1, x2: x1 + result.width, top, fill: c.accentInk, language: c.language }), { x: x1, y: top + capOf(result) }, introSpan(ph, 0.36, 0.66), outroSpan(ph, 0.1, 0.45)));
  }
  const fx1 = x1 + result.width + gap;
  pieces.push(...fadeInTurn(textPieces(ph, finding, { id: "finding", z: LAB_Z.text, x1: fx1, x2: fx1 + finding.width, top: rowTop + (rowH - finding.height) / 2, fill: c.ink, language: c.language }), introSpan(ph, 0.5, 0.78), outroSpan(ph, 0, 0.4), 8 * u));
  pieces.push(...foot.pieces);
  return finish(c, pieces);
}

// ─── study-finding-bracket-stat ────────────────────────────────────────────

const BRACKET = { text: 700, padX: 48, padY: 40, minW: 420, radius: 28, result: 130, bracketGap: 22, stroke: 10, finding: 36, gap: 20, chipGap: 26, chipH: 46, chipSpace: 14 } as const;
const BRACKET_Z = { card: 0, text: 1, bracket: 2, chip: 3 } as const;

/** A round bracket opening towards +x when `side` is -1 (a "(") or -x when 1 (a ")"), `height` tall, centred on (0, 0). */
function roundBracket(height: number, bulge: number, side: -1 | 1): PathCmd[] {
  const h = height / 2;
  return [["M", -side * bulge * 0.3, -h], ["C", side * bulge * 0.9, -h * 0.55, side * bulge * 0.9, h * 0.55, -side * bulge * 0.3, h]];
}

function bracketStat(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = BRACKET;
  const pieces: Piece[] = [];
  const bracketW = 30 * u;
  const result = resultBlock(c, P.result, P.text * u - 2 * (bracketW + P.bracketGap * u));
  const finding = findingBlock(c, P.finding, P.text * u);
  const chipText = [c.sample, c.source].filter(filled).map((text) => smallLine(c, text, P.text * u - 40 * u, 23));
  const chipWidths = chipText.map((block) => block.width + 40 * u);
  const inline = chipWidths.reduce((sum, w) => sum + w, 0) + (chipWidths.length - 1) * P.chipSpace * u <= P.text * u;
  const chipsW = inline ? chipWidths.reduce((sum, w) => sum + w, 0) + Math.max(0, chipWidths.length - 1) * P.chipSpace * u : Math.max(0, ...chipWidths);
  const chipsH = chipText.length === 0 ? 0 : inline ? P.chipH * u : chipText.length * P.chipH * u + (chipText.length - 1) * 10 * u;
  const statH = Math.max(capOf(result) * 1.5, 90 * u);
  const statW = result.width + 2 * (bracketW + P.bracketGap * u);
  const W = Math.max(P.minW * u, statW + 2 * P.padX * u, finding.width + 2 * P.padX * u, chipsW + 2 * P.padX * u);
  const cx = W / 2;
  const statTop = P.padY * u;
  const findingTop = statTop + statH + (finding.lines.length > 0 ? P.gap * u : 0);
  const chipsTop = findingTop + finding.height + (chipText.length > 0 ? P.chipGap * u : 0);
  const H = chipsTop + chipsH + P.padY * u;
  pieces.push(shapePiece(ph, { id: "card", z: BRACKET_Z.card, path: rectAbout(W, H, P.radius * u), fill: c.panel, shadowU: u, track: cardTrack(c, { x: cx, y: H / 2 }, introSpan(ph, 0, 0.32), outroSpan(ph, 0.45, 0.95)) }));

  // The brackets pop at the centre and travel outwards; the result is unveiled between them.
  const statCy = statTop + statH / 2;
  const open = introSpan(ph, 0.3, 0.66);
  const exit = outroSpan(ph, 0.1, 0.45);
  const inner = result.width / 2 + P.bracketGap * u;
  for (const side of [-1, 1] as const) {
    const rest = { x: cx + side * (inner + bracketW / 2), y: statCy };
    const geometry = moveTrack(rest, { move: { pose: { dx: -side * (inner + bracketW / 2), scale: 0, opacity: 1 }, ease: "outQuint", fadeShare: 1 }, beat: open }, { move: { pose: { dx: -side * (inner + bracketW / 2), scale: 0, opacity: 1 }, ease: "in", fadeShare: 1 }, beat: exit });
    pieces.push(shapePiece(ph, { id: side < 0 ? "bracket:open" : "bracket:close", z: BRACKET_Z.bracket, path: roundBracket(statH, bracketW, side), stroke: { widthPx: P.stroke * u, colour: c.accent }, track: geometry }));
  }
  if (result.lines.length > 0) {
    const box = { x1: cx - inner, y1: statTop - 10 * u, x2: cx + inner, y2: statTop + statH + 10 * u };
    const clip: Clip = {
      x1: [[open.startMs, cx], [beatEnd(open), box.x1, "outQuint"], [exit.startMs, box.x1], [beatEnd(exit), cx, "in"]],
      y1: still(ph.fromMs, box.y1),
      x2: [[open.startMs, cx], [beatEnd(open), box.x2, "outQuint"], [exit.startMs, box.x2], [beatEnd(exit), cx, "in"]],
      y2: still(ph.fromMs, box.y2),
    };
    pieces.push(...clipped(textPieces(ph, result, { id: "result", z: BRACKET_Z.text, x1: cx - result.width / 2, x2: cx + result.width / 2, top: statCy - capOf(result) / 2, fill: c.accentInk, align: "center", language: c.language }), clip));
  }
  pieces.push(...fadeInTurn(textPieces(ph, finding, { id: "finding", z: BRACKET_Z.text, x1: cx - finding.width / 2, x2: cx + finding.width / 2, top: findingTop, fill: c.ink, align: "center", language: c.language }), introSpan(ph, 0.5, 0.8), outroSpan(ph, 0, 0.4), 8 * u));

  const ids = [filled(c.sample) ? "sample" : null, filled(c.source) ? "source" : null].filter((id): id is string => id !== null);
  let x = cx - chipsW / 2;
  let y = chipsTop;
  chipText.forEach((block, index) => {
    const w = chipWidths[index]!;
    const left = inline ? x : cx - w / 2;
    const plate = shapePiece(ph, { id: `${ids[index]}:chip`, z: BRACKET_Z.chip, path: rectAbout(w, P.chipH * u, (P.chipH * u) / 2), fill: mixColour(c.panel, c.ink, 0.09), track: at(ph, left + w / 2, y + (P.chipH * u) / 2) });
    const copy = textPieces(ph, block, { id: ids[index]!, z: BRACKET_Z.chip + 1, x1: left + 20 * u, x2: left + 20 * u + block.width, top: y + (P.chipH * u - inkHeight(block)) / 2, fill: c.ink, language: c.language });
    pieces.push(...popGroup([plate, ...copy], { x: left + w / 2, y: y + (P.chipH * u) / 2 }, introSpan(ph, 0.74 + 0.08 * index, 0.94 + 0.06 * index), outroSpan(ph, 0, 0.3)));
    if (inline) x += w + P.chipSpace * u;
    else y += P.chipH * u + 10 * u;
  });
  return finish(c, pieces);
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "study-finding-big-result": bigResult,
  "study-finding-lab-card": labCard,
  "study-finding-bracket-stat": bracketStat,
};

export const studyFindingProgram: GraphicProgram = {
  family: "study-finding",
  build: (input) => (VARIANTS[input.variant] ?? bigResult)(input),
};
