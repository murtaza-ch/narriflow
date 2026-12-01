import { type Clip, type Frames, type Measure, type Piece, roundedRectPath, type ShapePiece } from "@narriflow/caption-scene";
import { parseGraphicNumber } from "@narriflow/validators";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import { type Beat, contrastText, type GraphicFace, graphicFace, introSpan, moveTrack, mutedText, neutralTrack, outroSpan, type Phases, phases, popOpaque, readableOn, roundedPolygonPath, shrinkOpaque, type TextAlign, type TextBlock, textBlock, wipeClip } from "../kit";
import { blockLines, centredLines, centreOnRestBox, type DiagramRect, type DiagramWindow, growRect, nodeCard, rectAround } from "../kit/diagram";
import { physicalAlign } from "../kit/diagram-layout";

/**
 * match-score: two sides, their scores and the period, for gaming and sports highlights
 * (families-2.md §69). Scores are authored text ("2", "W"), never counted up; the period and the
 * optional status ("Final", "Live") are authored too. Original geometry, no copied game or broadcast
 * HUD. Side 1 wears the accent, side 2 the secondary colour.
 *
 * - `match-score-score-bug`: a compact bar with colour chips at both ends, the names, and a centre
 *   score block "2 – 1"; the period (and status) on a tab beneath the centre. The bar slides down from
 *   above inside its own window, then the tab slides out from under it.
 * - `match-score-versus-panel`: two angled side panels (accent and secondary) slide in from the edges
 *   and meet under a centre score badge; period and status chips sit under the badge.
 * - `match-score-result-card`: a card with the period as a secondary header strip, a row per side
 *   (name, score right-aligned), the leading side's score in accent; the status pill rides the card's
 *   top edge.
 *
 * Sliding pieces are opaque and cut by fixed clips (text slides with them at full opacity); cards and
 * chips pop or rise; other text fades on its card in its own turn. Every reveal finishes inside the
 * intro, the hold is still. Right-to-left text mirrors the layout.
 *
 * Layout in design units.
 */

export const MATCH_SCORE_TIMING = { introMs: 700, outroMs: 300 } as const;

interface Ctx {
  readonly input: GraphicBuildInput;
  readonly u: number;
  readonly measure: Measure;
  readonly ph: Phases;
  readonly win: DiagramWindow;
  readonly panel: string;
  readonly ink: string;
  readonly accent: string;
  readonly secondary: string;
  readonly title: GraphicFace;
  readonly body: GraphicFace;
  readonly bodyBold: GraphicFace;
  readonly texts: { readonly sideA: string; readonly scoreA: string; readonly sideB: string; readonly scoreB: string; readonly period: string; readonly status: string };
  /** The side ahead when both scores are numbers and differ. */
  readonly leader: "a" | "b" | null;
  readonly rtl: boolean;
  readonly textExit: Beat;
}

const blank = (text: string) => text.trim() === "";

function context(input: GraphicBuildInput): Ctx {
  const { colours, fields } = input;
  const ph = phases(input.fromMs, input.toMs, MATCH_SCORE_TIMING);
  const text = (key: string) => fields[key]?.text ?? "";
  const texts = { sideA: text("sideA"), scoreA: text("scoreA"), sideB: text("sideB"), scoreB: text("scoreB"), period: text("period"), status: text("status") };
  const first = [texts.sideA, texts.sideB, texts.period, texts.status].find((value) => !blank(value)) ?? "";
  const probe = textBlock({ text: first, font: graphicFace("Inter"), sizePx: 10, maxWidth: 1e9 }, input.measure);
  const a = parseGraphicNumber(texts.scoreA)?.value;
  const b = parseGraphicNumber(texts.scoreB)?.value;
  return {
    input,
    u: input.u,
    measure: input.measure,
    ph,
    win: { fromMs: ph.fromMs, toMs: ph.toMs },
    panel: colours.panel!,
    ink: colours.text!,
    accent: colours.accent!,
    secondary: colours.secondary!,
    title: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    body: graphicFace(input.fonts.body ?? "Inter"),
    bodyBold: graphicFace(input.fonts.body ?? "Inter", "bold"),
    texts,
    leader: a === undefined || b === undefined || a === b ? null : a > b ? "a" : "b",
    rtl: probe.direction === "rtl",
    textExit: outroSpan(ph, 0, 0.35),
  };
}

const lines = (c: Ctx, id: string, z: number, block: TextBlock, x1: number, x2: number, cy: number, align: TextAlign, fill: string, fadeIn: Beat, clip?: Clip): Piece[] =>
  blockLines({ id, z, window: c.win, block, x1, x2, top: cy - block.height / 2, align: physicalAlign(block, align), fill, fadeIn, fadeOut: c.textExit, language: c.input.language, ...(clip ? { clip } : {}) });

const centred = (c: Ctx, id: string, z: number, block: TextBlock, cx: number, cy: number, fill: string, fadeIn: Beat): Piece[] =>
  centredLines({ id, z, window: c.win, block, cx, cy, fill, fadeIn, fadeOut: c.textExit, language: c.input.language });

const nameBlock = (c: Ctx, text: string, maxWidth: number, size = 32): TextBlock => textBlock({ text, font: c.bodyBold, sizePx: size * c.u, minSizePx: 22 * c.u, maxWidth, maxLines: 1 }, c.measure);
const scoreBlock = (c: Ctx, text: string, size: number): TextBlock => textBlock({ text, font: c.title, sizePx: size * c.u, minSizePx: 0.6 * size * c.u, maxWidth: 2 * size * c.u, maxLines: 1 }, c.measure);

/** A still shape piece on the graphic's window. */
function shape(c: Ctx, id: string, z: number, cx: number, cy: number, path: ShapePiece["path"], fill: string): ShapePiece {
  return { id, kind: "shape", z, fromMs: c.ph.fromMs, toMs: c.ph.toMs, track: { x: [[c.ph.fromMs, cx]], y: [[c.ph.fromMs, cy]] }, path, fill: { colour: fill } };
}

/**
 * `pieces` sliding down `distance` px into their rest over `enter` and back up over `exit`, cut by
 * `clip` (a fixed canvas rect), at full opacity.
 */
function slideDown(c: Ctx, pieces: readonly Piece[], distance: number, enter: Beat, exit: Beat, clip: DiagramRect): Piece[] {
  const still = (value: number): Frames => [[c.ph.fromMs, value]];
  const box: Clip = { x1: still(clip.x1), y1: still(clip.y1), x2: still(clip.x2), y2: still(clip.y2) };
  return pieces.map((piece) => {
    const rest = piece.track.y?.[0]?.[1] ?? 0;
    const y: Frames = [
      [enter.startMs, rest - distance],
      [enter.startMs + enter.durMs, rest, "outQuint"],
      [exit.startMs, rest],
      [exit.startMs + exit.durMs, rest - distance, "in"],
    ];
    const { o: _fade, ...track } = piece.track;
    return { ...piece, track: { ...track, y }, clip: box } as Piece;
  });
}

// ─── match-score-score-bug ─────────────────────────────────────────────────

const BUG = { h: 92, chipW: 18, chipH: 54, chipInset: 16, nameGap: 20, blockGap: 22, minName: 140, maxName: 200, scorePad: 22, dashGap: 12, minBlock: 180, tabH: 48, tuck: 14, tabPad: 22 } as const;
const BUG_Z = { tab: 0, tabText: 1, bar: 2, block: 3, text: 4 } as const;

function scoreBug(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = BUG;
  const bar: Piece[] = [];
  const nameA = nameBlock(c, c.texts.sideA, P.maxName * u);
  const nameB = nameBlock(c, c.texts.sideB, P.maxName * u);
  const nameW = Math.max(P.minName * u, nameA.width, nameB.width);
  const scoreA = scoreBlock(c, c.texts.scoreA, 50);
  const scoreB = scoreBlock(c, c.texts.scoreB, 50);
  const dash = textBlock({ text: "–", font: c.title, sizePx: 44 * u, maxWidth: 100 * u }, c.measure);
  const halfBlock = Math.max(P.minBlock * u / 2, Math.max(scoreA.width, scoreB.width) + P.dashGap * u + dash.width / 2 + P.scorePad * u);
  const W = 2 * (P.chipInset * u + P.chipW * u + P.nameGap * u + nameW + P.blockGap * u + halfBlock);
  const H = P.h * u;
  bar.push(shape(c, "bar", BUG_Z.bar, 0, 0, roundedRectPath(-W / 2, -H / 2, W, H, 22 * u), c.panel));
  // The side chips at both ends.
  const chipX = W / 2 - P.chipInset * u - (P.chipW * u) / 2;
  const chip = roundedRectPath((-P.chipW * u) / 2, (-P.chipH * u) / 2, P.chipW * u, P.chipH * u, (P.chipW * u) / 2);
  bar.push(shape(c, "chipA", BUG_Z.block, -chipX, 0, chip, c.accent));
  bar.push(shape(c, "chipB", BUG_Z.block, chipX, 0, chip, c.secondary));
  // The names: side 1 from its chip, side 2 up to its chip.
  const nameEdge = W / 2 - P.chipInset * u - P.chipW * u - P.nameGap * u;
  bar.push(...lines(c, "sideA:text", BUG_Z.text, nameA, -nameEdge, -nameEdge + nameW, 0, "start", c.ink, introSpan(ph, 0, 0)));
  bar.push(...lines(c, "sideB:text", BUG_Z.text, nameB, nameEdge - nameW, nameEdge, 0, "end", c.ink, introSpan(ph, 0, 0)));
  // The centre score block: "2 – 1".
  const blockFill = neutralTrack(c.panel, c.ink, 0.12);
  bar.push(shape(c, "scores", BUG_Z.block, 0, 0, roundedRectPath(-halfBlock, -H / 2 + 10 * u, 2 * halfBlock, H - 20 * u, 14 * u), blockFill));
  const inner = dash.width / 2 + P.dashGap * u;
  bar.push(...lines(c, "scoreA:text", BUG_Z.text, scoreA, -halfBlock, -inner, 0, "end", c.ink, introSpan(ph, 0, 0)));
  bar.push(...lines(c, "dash:text", BUG_Z.text, dash, -dash.width / 2, dash.width / 2, 0, "center", mutedText(c.ink, blockFill), introSpan(ph, 0, 0)));
  bar.push(...lines(c, "scoreB:text", BUG_Z.text, scoreB, inner, halfBlock, 0, "start", c.ink, introSpan(ph, 0, 0)));
  const pieces = slideDown(c, bar, H + 8 * u, introSpan(ph, 0, 0.5), outroSpan(ph, 0.35, 0.95), { x1: -W / 2 - 4 * u, y1: -H / 2 - 4 * u, x2: W / 2 + 4 * u, y2: H / 2 + 4 * u });
  // The tab beneath the centre: the period, and the status on an accent pill.
  const period = blank(c.texts.period) ? null : textBlock({ text: c.texts.period, font: c.body, sizePx: 24 * u, minSizePx: 18 * u, maxWidth: 300 * u, maxLines: 1 }, c.measure);
  const status = blank(c.texts.status) ? null : textBlock({ text: c.texts.status, font: c.bodyBold, sizePx: 20 * u, minSizePx: 16 * u, maxWidth: 200 * u, maxLines: 1 }, c.measure);
  if (period || status) {
    const pillW = status ? status.width + 24 * u : 0;
    const pillH = 30 * u;
    const gap = period && status ? 12 * u : 0;
    const content = (period?.width ?? 0) + gap + pillW;
    const tabW = Math.max(150 * u, content + 2 * P.tabPad * u);
    const y1 = H / 2 - P.tuck * u;
    const tabH = (P.tabH + P.tuck) * u;
    const cy = H / 2 + (P.tabH * u) / 2;
    const tab: Piece[] = [shape(c, "tab", BUG_Z.tab, 0, y1 + tabH / 2, roundedRectPath(-tabW / 2, -tabH / 2, tabW, tabH, [0, 0, 16 * u, 16 * u]), blockFill)];
    let x = -content / 2;
    if (period) {
      tab.push(...lines(c, "period:text", BUG_Z.tabText, period, x, x + period.width, cy, "start", c.ink, introSpan(ph, 0, 0)));
      x += period.width + gap;
    }
    if (status) {
      tab.push(shape(c, "status", BUG_Z.tabText, x + pillW / 2, cy, roundedRectPath(-pillW / 2, -pillH / 2, pillW, pillH, pillH / 2), c.accent));
      tab.push(...lines(c, "status:text", BUG_Z.tabText + 1, status, x, x + pillW, cy, "center", contrastText(c.accent), introSpan(ph, 0, 0)));
    }
    pieces.push(...slideDown(c, tab, tabH + 4 * u, introSpan(ph, 0.45, 0.85), outroSpan(ph, 0, 0.4), { x1: -tabW / 2 - 2 * u, y1: H / 2, x2: tabW / 2 + 2 * u, y2: y1 + tabH + 2 * u }));
  }
  return centreOnRestBox(pieces, c.measure, ph, c.input.centerPx, c.rtl);
}

// ─── match-score-versus-panel ──────────────────────────────────────────────

const VERSUS = { L: 410, H: 104, slant: 34, gap: 8, badgeH: 136, minBadge: 200, scoreGap: 22, badgePad: 30, chipH: 44, chipGap: 10, slide: 60 } as const;
const VERSUS_Z = { panel: 0, name: 1, badge: 2, score: 3, chip: 2, chipText: 3 } as const;

function versusPanel(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = VERSUS;
  const pieces: Piece[] = [];
  const L = P.L * u;
  const H = P.H * u;
  const s = (P.slant * u) / 2;
  const g = (P.gap * u) / 2;
  const scoreA = scoreBlock(c, c.texts.scoreA, 58);
  const scoreB = scoreBlock(c, c.texts.scoreB, 58);
  const badgeW = Math.max(P.minBadge * u, 2 * (Math.max(scoreA.width, scoreB.width) + P.scoreGap * u + P.badgePad * u));
  const enter = introSpan(ph, 0, 0.4);
  const sides = [
    { n: "A", points: [[-L, 0], [-g + s, 0], [-g - s, H], [-L, H]] as [number, number][], fill: c.accent, from: "left" as const, dx: -1, name: c.texts.sideA },
    { n: "B", points: [[g + s, 0], [L, 0], [L, H], [g - s, H]] as [number, number][], fill: c.secondary, from: "right" as const, dx: 1, name: c.texts.sideB },
  ];
  for (const side of sides) {
    const bounds = { x1: side.dx < 0 ? -L - 2 * u : -g - s - 2 * u, y1: -2 * u, x2: side.dx < 0 ? -g + s + 2 * u : L + 2 * u, y2: H + 2 * u };
    pieces.push({
      id: `side${side.n}`,
      kind: "shape",
      z: VERSUS_Z.panel,
      fromMs: ph.fromMs,
      toMs: ph.toMs,
      track: moveTrack({ x: 0, y: 0 }, { move: { pose: { dx: side.dx * P.slide * u, opacity: 1 }, ease: "outQuint", fadeShare: 1 }, beat: enter }, null),
      path: roundedPolygonPath(side.points, 16 * u),
      fill: { colour: side.fill },
      clip: wipeClip(bounds, side.from, enter, outroSpan(ph, 0.45, 0.95)),
    });
    // The name centred in the panel's open part, clear of the badge.
    const x1 = side.dx < 0 ? -L + 30 * u : badgeW / 2 + 22 * u;
    const x2 = side.dx < 0 ? -badgeW / 2 - 22 * u : L - 30 * u;
    const name = nameBlock(c, side.name, x2 - x1, 34);
    pieces.push(...lines(c, `side${side.n}:text`, VERSUS_Z.name, name, x1, x2, H / 2, "center", contrastText(side.fill), introSpan(ph, 0.4, 0.58)));
  }
  // The badge over the meeting point, a divider between the two scores.
  const badge = rectAround(0, H / 2, badgeW, P.badgeH * u);
  pieces.push(nodeCard({ id: "badge", z: VERSUS_Z.badge, window: c.win, rect: badge, radius: 28 * u, fill: c.panel, enter: introSpan(ph, 0.28, 0.54), exit: outroSpan(ph, 0.4, 0.8), motion: "pop" }));
  pieces.push({ id: "divider", kind: "shape", z: VERSUS_Z.score, fromMs: ph.fromMs, toMs: ph.toMs, track: moveTrack({ x: 0, y: H / 2 }, { move: popOpaque(0), beat: introSpan(ph, 0.5, 0.64) }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.2, 0.4) }), path: roundedRectPath(-2 * u, -30 * u, 4 * u, 60 * u, 2 * u), fill: { colour: neutralTrack(c.panel, c.ink, 0.3) } });
  pieces.push(...lines(c, "scoreA:text", VERSUS_Z.score, scoreA, -badgeW / 2, -P.scoreGap * u, H / 2, "end", c.ink, introSpan(ph, 0.56, 0.74)));
  pieces.push(...lines(c, "scoreB:text", VERSUS_Z.score, scoreB, P.scoreGap * u, badgeW / 2, H / 2, "start", c.ink, introSpan(ph, 0.56, 0.74)));
  // Period and status chips under the badge.
  const chips = [
    blank(c.texts.period) ? null : { id: "period", block: textBlock({ text: c.texts.period, font: c.body, sizePx: 24 * u, minSizePx: 18 * u, maxWidth: 300 * u, maxLines: 1 }, c.measure), fill: c.panel, ink: c.ink },
    blank(c.texts.status) ? null : { id: "status", block: textBlock({ text: c.texts.status, font: c.bodyBold, sizePx: 22 * u, minSizePx: 16 * u, maxWidth: 220 * u, maxLines: 1 }, c.measure), fill: c.ink, ink: contrastText(c.ink) },
  ].filter((chip) => chip !== null);
  const chipH = P.chipH * u;
  const widths = chips.map((chip) => chip.block.width + 36 * u);
  let x = -(widths.reduce((sum, w) => sum + w, 0) + (chips.length - 1) * P.chipGap * u) / 2;
  const cy = badge.y2 + P.chipGap * u + chipH / 2;
  chips.forEach((chip, index) => {
    const w = widths[index]!;
    const rect = rectAround(x + w / 2, cy, w, chipH);
    pieces.push(nodeCard({ id: chip.id, z: VERSUS_Z.chip, window: c.win, rect, radius: chipH / 2, fill: chip.fill, enter: introSpan(ph, 0.56 + 0.06 * index, 0.76 + 0.06 * index), exit: outroSpan(ph, 0.3, 0.6), motion: "pop" }));
    pieces.push(...centred(c, `${chip.id}:text`, VERSUS_Z.chipText, chip.block, x + w / 2, cy, chip.ink, introSpan(ph, 0.76 + 0.06 * index, 0.92 + 0.06 * index)));
    x += w + P.chipGap * u;
  });
  return centreOnRestBox(pieces, c.measure, ph, c.input.centerPx, c.rtl);
}

// ─── match-score-result-card ───────────────────────────────────────────────

const CARD = { minW: 500, maxW: 640, pad: 32, headerH: 58, rowH: 78, gap: 40, statusH: 40 } as const;
const CARD_Z = { card: 0, header: 1, text: 2, status: 4 } as const;

function resultCard(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = CARD;
  const pieces: Piece[] = [];
  const scores = [scoreBlock(c, c.texts.scoreA, 46), scoreBlock(c, c.texts.scoreB, 46)] as const;
  const scoreW = Math.max(scores[0].width, scores[1].width);
  const nameMax = P.maxW * u - 2 * P.pad * u - P.gap * u - scoreW;
  const names = [nameBlock(c, c.texts.sideA, nameMax), nameBlock(c, c.texts.sideB, nameMax)] as const;
  const W = Math.min(P.maxW * u, Math.max(P.minW * u, Math.max(names[0].width, names[1].width) + P.gap * u + scoreW + 2 * P.pad * u));
  const header = blank(c.texts.period) ? 0 : P.headerH * u;
  const rowH = P.rowH * u;
  const H = header + 2 * rowH;
  const card: DiagramRect = { x1: -W / 2, y1: 0, x2: W / 2, y2: H };
  pieces.push(nodeCard({ id: "card", z: CARD_Z.card, window: c.win, rect: card, radius: 26 * u, fill: c.panel, enter: introSpan(ph, 0, 0.3), exit: outroSpan(ph, 0.5, 0.95), motion: "rise", riseBy: 18 * u }));
  if (header > 0) {
    const strip = { x1: card.x1, y1: 0, x2: card.x2, y2: header };
    pieces.push({ ...shape(c, "header", CARD_Z.header, 0, header / 2, roundedRectPath(-W / 2, -header / 2, W, header, [26 * u, 26 * u, 0, 0]), c.secondary), clip: wipeClip(strip, "left", introSpan(ph, 0.24, 0.44), outroSpan(ph, 0.3, 0.6)) });
    const period = textBlock({ text: c.texts.period, font: c.bodyBold, sizePx: 24 * u, minSizePx: 18 * u, maxWidth: W - 2 * P.pad * u - 180 * u, maxLines: 1 }, c.measure);
    pieces.push(...lines(c, "period:text", CARD_Z.text, period, card.x1 + P.pad * u, card.x2 - P.pad * u, header / 2, "start", contrastText(c.secondary), introSpan(ph, 0.42, 0.56)));
  }
  // The divider between the rows.
  const divider = { x1: card.x1 + P.pad * u, y1: header + rowH - u, x2: card.x2 - P.pad * u, y2: header + rowH + u };
  pieces.push({ ...shape(c, "divider", CARD_Z.header, 0, header + rowH, roundedRectPath(-(W / 2 - P.pad * u), -u, W - 2 * P.pad * u, 2 * u, u), neutralTrack(c.panel, c.ink, 0.16)), clip: wipeClip(growRect(divider, u), "left", introSpan(ph, 0.36, 0.56), outroSpan(ph, 0.3, 0.6)) });
  const lead = readableOn(c.accent, c.panel);
  (["a", "b"] as const).forEach((side, index) => {
    const cy = header + rowH * (index + 0.5);
    const at = 0.5 + 0.16 * index;
    pieces.push(...lines(c, `side${index + 1}:text`, CARD_Z.text, names[index]!, card.x1 + P.pad * u, card.x2 - P.pad * u - scoreW - P.gap * u, cy, "start", c.ink, introSpan(ph, at, at + 0.12)));
    pieces.push(...lines(c, `score${index + 1}:text`, CARD_Z.text, scores[index]!, card.x2 - P.pad * u - scoreW, card.x2 - P.pad * u, cy, "end", c.leader === side ? lead : c.ink, introSpan(ph, at + 0.08, at + 0.2)));
  });
  // The status pill riding the card's top edge at the right.
  if (!blank(c.texts.status)) {
    const status = textBlock({ text: c.texts.status, font: c.bodyBold, sizePx: 20 * u, minSizePx: 16 * u, maxWidth: 200 * u, maxLines: 1 }, c.measure);
    const h = P.statusH * u;
    const w = status.width + 32 * u;
    const rect = rectAround(card.x2 - P.pad * u - w / 2, 0, w, h);
    pieces.push(nodeCard({ id: "status", z: CARD_Z.status, window: c.win, rect, radius: h / 2, fill: c.accent, enter: introSpan(ph, 0.66, 0.84), exit: outroSpan(ph, 0.3, 0.6), motion: "pop" }));
    pieces.push(...centred(c, "status:text", CARD_Z.status + 1, status, (rect.x1 + rect.x2) / 2, 0, contrastText(c.accent), introSpan(ph, 0.84, 1)));
  }
  return centreOnRestBox(pieces, c.measure, ph, c.input.centerPx, c.rtl);
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "match-score-score-bug": scoreBug,
  "match-score-versus-panel": versusPanel,
  "match-score-result-card": resultCard,
};

export const matchScoreProgram: GraphicProgram = {
  family: "match-score",
  build: (input) => (VARIANTS[input.variant] ?? scoreBug)(input),
};
