import { type Frames, type Piece, roundedRectPath, type ShapePiece, type TextPiece, type Track } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  blockTextPiece,
  type Beat,
  combine,
  contrastRatio,
  contrastText,
  dotPath,
  fade,
  fadeFrames,
  fadeScale,
  type GraphicFace,
  graphicFace,
  growClip,
  growingBar,
  icon,
  inTurn,
  introSpan,
  lineAnchor,
  mixColour,
  moveTrack,
  mutedText,
  neutralTrack,
  originFor,
  outlineRingPath,
  outroSpan,
  panel,
  type Phases,
  phases,
  popOpaque,
  restBox,
  ribbonTailPath,
  rise,
  sequentialFades,
  shiftFrames,
  shrink,
  shrinkOpaque,
  sink,
  softShadow,
  type Step,
  type TextAlign,
  type TextBlock,
  textBlock,
} from "../kit";

/**
 * rank-result: three named results, a selected rank and a winner treatment (families.md §15).
 *
 * The three names and scores are fixed slots; `selected` is the authored winning rank, clamped to
 * 1..3. Scores print as typed; where a layout draws score tracks, they are proportional to the largest
 * score typed (never an invented scale). A score without a name gets a neutral "#n" caption.
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1).
 */

interface RankEntry {
  readonly rank: 1 | 2 | 3;
  /** The name as drawn: the typed name, or "#n" when only a score was typed. */
  readonly name: string;
  /** The typed name alone. */
  readonly typedName: string;
  readonly score: string;
  readonly value: number | null;
  readonly empty: boolean;
}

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

const typed = (text: string | undefined) => (text ?? "").replace(/\s+/gu, " ").trim();

function rankEntries(fields: GraphicBuildInput["fields"]): RankEntry[] {
  return ([1, 2, 3] as const).map((rank) => {
    const typedName = typed(fields[`rank${rank}Name`]?.text);
    const scoreField = fields[`rank${rank}Score`];
    const score = typed(scoreField?.text);
    const value = scoreField?.number?.value;
    return {
      rank,
      typedName,
      name: typedName || (score ? `#${rank}` : ""),
      score,
      value: value !== undefined && Number.isFinite(value) ? value : null,
      empty: typedName === "" && score === "",
    };
  });
}

/** The authored winning rank, 1..3 (a blank or numberless field: 1). */
function selectedRank(fields: GraphicBuildInput["fields"]): 1 | 2 | 3 {
  const value = fields.selected?.number?.value;
  if (value === undefined || !Number.isFinite(value)) return 1;
  return Math.min(3, Math.max(1, Math.round(value))) as 1 | 2 | 3;
}

/** The card every variant sits on: rises and settles, opaque before content lands; leaves after its content. */
function card(s: Style, input: GraphicBuildInput, width: number, height: number, exitFrom = 0.55): ShapePiece {
  const u = input.u;
  return panel({
    id: "card",
    z: 0,
    fromMs: input.fromMs,
    toMs: input.toMs,
    width,
    height,
    radius: 32 * u,
    fill: s.panel,
    shadow: softShadow(u),
    track: moveTrack(s.centre, { move: { ...combine(rise(40 * u), fadeScale(0.94)), fadeShare: 0.35 }, beat: introSpan(s.ph, 0, 0.3) }, { move: shrink(0.94), beat: outroSpan(s.ph, exitFrom, 1) }),
  });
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

/** One text piece per line of a block, its geometry entering with `enter` and leaving with `exit` (opacity set by the caller, `inTurn`). */
function lines(spec: LineSpec, z: number, input: GraphicBuildInput, enter: Step | null, exit: Step | null): TextPiece[] {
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
      track: moveTrack({ x: at.x, y: spec.top + line.baseline }, enter, exit),
      language: input.language,
    });
  });
}

/**
 * `size`, reduced (never below `min`) until the widest word of `text` fits `maxWidth`: a narrow column
 * shrinks a long name instead of breaking it inside a word.
 */
function wordFitSize(text: string, font: GraphicFace, size: number, min: number, maxWidth: number, measure: GraphicBuildInput["measure"]): number {
  const widest = Math.max(0, ...typed(text).split(" ").map((word) => (word === "" ? 0 : measure(word, font.face, size, 0).advance)));
  return widest > maxWidth ? Math.max(min, (size * maxWidth) / widest) : size;
}

const contentExit = (s: Style, u: number, end = 0.45): Step => ({ move: combine(sink(10 * u), fade()), beat: outroSpan(s.ph, 0, end) });

// ─── rank-result-top-three-podium ──────────────────────────────────────────

/**
 * `rank-result-top-three-podium` (D064): three podium blocks, second / first / third from the left,
 * on a baseline rule under the title. The blocks rise out of the baseline lowest first, each block's
 * name and score settle above it, then a small star pops above the selected result. The selected
 * block takes the accent; the others are a quiet neutral. Blocks never fade: they grow out of and
 * drain back into the baseline (opaque clips).
 */
const PODIUM = { width: 760, padX: 52, padTop: 56, padBottom: 48, column: 196, gap: 20, heights: { 1: 230, 2: 168, 3: 124 }, blockRadius: 18, textGap: 18 } as const;
const PODIUM_TITLE = { size: 46, min: 34, lines: 2, lineHeight: 1.12, gap: 40 } as const;
const PODIUM_NAME = { size: 34, min: 22, lines: 2, lineHeight: 1.1, pad: 14, scoreGap: 6 } as const;
const PODIUM_SCORE = { size: 30, min: 22 } as const;
const PODIUM_NUMERAL = { size: 84, inset: 26 } as const;
const PODIUM_STAR = { size: 46, gap: 14 } as const;
const PODIUM_RULE = { thickness: 6, overhang: 16, detailGap: 26 } as const;
const PODIUM_DETAIL = { size: 30, min: 22 } as const;
const PODIUM_TIMING = { introMs: 800, outroMs: 300 } as const;
/** Left-to-right podium order. */
const PODIUM_ORDER = [2, 1, 3] as const;
/** When each block rises, as intro fractions: lowest first. */
const PODIUM_RISE = { 3: [0.22, 0.5], 2: [0.32, 0.6], 1: [0.42, 0.7] } as const;

function topThreePodium(input: GraphicBuildInput): GraphicBuildResult {
  const { u, measure, fields, fromMs, toMs } = input;
  const s = style(input, PODIUM_TIMING);
  const { ph, centre } = s;
  const entries = rankEntries(fields);
  const selected = selectedRank(fields);
  const inner = (PODIUM.width - 2 * PODIUM.padX) * u;
  const columnText = (PODIUM.column - 2 * PODIUM_NAME.pad) * u;

  const titleBlock = textBlock({ text: fields.title?.text ?? "", font: s.title, sizePx: PODIUM_TITLE.size * u, minSizePx: PODIUM_TITLE.min * u, maxWidth: inner, maxLines: PODIUM_TITLE.lines, lineHeight: PODIUM_TITLE.lineHeight }, measure);
  const detailBlock = textBlock({ text: fields.detail?.text ?? "", font: s.body, sizePx: PODIUM_DETAIL.size * u, minSizePx: PODIUM_DETAIL.min * u, maxWidth: inner }, measure);

  // Each column, bottom-up from the baseline: block, score, name, and the star over the selected one.
  const columns = PODIUM_ORDER.map((rank, position) => {
    const entry = entries[rank - 1]!;
    const nameSize = wordFitSize(entry.name, s.title, PODIUM_NAME.size * u, PODIUM_NAME.min * u, columnText, measure);
    const name = textBlock({ text: entry.name, font: s.title, sizePx: nameSize, minSizePx: PODIUM_NAME.min * u, maxWidth: columnText, maxLines: PODIUM_NAME.lines, lineHeight: PODIUM_NAME.lineHeight }, measure);
    const score = textBlock({ text: entry.score, font: s.body, sizePx: PODIUM_SCORE.size * u, minSizePx: PODIUM_SCORE.min * u, maxWidth: columnText }, measure);
    const block = PODIUM.heights[rank] * u;
    const scoreTop = -block - PODIUM.textGap * u - score.height;
    const nameTop = scoreTop - (score.height > 0 && name.height > 0 ? PODIUM_NAME.scoreGap * u : 0) - name.height;
    const starY = nameTop - PODIUM_STAR.gap * u - (PODIUM_STAR.size * u) / 2;
    const top = rank === selected ? starY - (PODIUM_STAR.size * u) / 2 : nameTop;
    return { rank, entry, name, score, block, scoreTop, nameTop, starY, top, x: centre.x + (position - 1) * (PODIUM.column + PODIUM.gap) * u };
  });
  const areaHeight = -Math.min(...columns.map((column) => column.top));
  const titleHeight = titleBlock.height > 0 ? titleBlock.height + PODIUM_TITLE.gap * u : 0;
  const detailHeight = detailBlock.height > 0 ? PODIUM_RULE.detailGap * u + detailBlock.height : 0;
  const cardHeight = (PODIUM.padTop + PODIUM.padBottom + PODIUM_RULE.thickness) * u + titleHeight + areaHeight + detailHeight;
  const cardTop = centre.y - cardHeight / 2;
  const baseY = cardTop + PODIUM.padTop * u + titleHeight + areaHeight;

  const pieces: Piece[] = [card(s, input, PODIUM.width * u, cardHeight)];
  const exit = contentExit(s, u);
  const left = centre.x - inner / 2;
  const right = centre.x + inner / 2;

  pieces.push(...inTurn(lines({ id: "title", block: titleBlock, top: cardTop + PODIUM.padTop * u, x1: left, x2: right, align: "center", fill: s.ink }, 2, input, { move: rise(16 * u), beat: introSpan(ph, 0.2, 0.46) }, exit), introSpan(ph, 0.2, 0.46), exit.beat));

  // The baseline rule draws out from the left first, and wipes back out after the blocks have drained.
  const ruleHalf = (1.5 * PODIUM.column + PODIUM.gap + PODIUM_RULE.overhang) * u;
  const ruleThickness = PODIUM_RULE.thickness * u;
  const ruleBox = { x1: centre.x - ruleHalf, y1: baseY, x2: centre.x + ruleHalf, y2: baseY + ruleThickness };
  pieces.push({
    id: "rule",
    kind: "shape",
    z: 1,
    fromMs,
    toMs,
    track: { x: [[fromMs, centre.x]], y: [[fromMs, baseY + ruleThickness / 2]] },
    clip: growClip(ruleBox, "left", introSpan(ph, 0.12, 0.38), outroSpan(ph, 0.3, 0.55)),
    path: roundedRectPath(-ruleHalf, -ruleThickness / 2, 2 * ruleHalf, ruleThickness, ruleThickness / 2),
    fill: { colour: neutralTrack(s.panel, s.ink, 0.22) },
  });

  const blockWidth = PODIUM.column * u;
  for (const column of columns) {
    const winner = column.rank === selected;
    const fill = winner ? s.accent : neutralTrack(s.panel, s.ink, 0.09);
    const [riseFrom, riseTo] = PODIUM_RISE[column.rank];
    const box = { x1: column.x - blockWidth / 2, y1: baseY - column.block, x2: column.x + blockWidth / 2, y2: baseY };
    const clip = growClip(box, "bottom", introSpan(ph, riseFrom, riseTo), outroSpan(ph, 0.15, 0.5), "outQuint");
    const radius = PODIUM.blockRadius * u;
    pieces.push({
      id: `block:${column.rank}`,
      kind: "shape",
      z: 1,
      fromMs,
      toMs,
      track: { x: [[fromMs, column.x]], y: [[fromMs, baseY - column.block / 2]] },
      clip,
      path: roundedRectPath(-blockWidth / 2, -column.block / 2, blockWidth, column.block, [radius, radius, 0, 0]),
      fill: { colour: fill },
    });
    // The rank rides up inside its block (same clip), so it never fades.
    const numeralSize = PODIUM_NUMERAL.size * u;
    pieces.push({
      ...blockTextPiece({ font: s.title, sizePx: numeralSize, letterSpacingEm: 0 }, {
        id: `numeral:${column.rank}`,
        z: 2,
        fromMs,
        toMs,
        text: String(column.rank),
        fill: winner ? contrastText(s.accent) : mutedText(s.ink, fill, 0.3),
        anchor: "baseline-center",
        track: { x: [[fromMs, column.x]], y: [[fromMs, box.y1 + PODIUM_NUMERAL.inset * u + s.title.capHeight * numeralSize]] },
        language: input.language,
      }),
      clip,
    });

    // Name and score settle above the block once it has risen; their extents stay inside the column.
    const enter = introSpan(ph, riseTo - 0.12, riseTo + 0.14);
    const textX1 = column.x - columnText / 2;
    const textX2 = column.x + columnText / 2;
    const columnLines = [
      ...lines({ id: `name:${column.rank}`, block: column.name, top: baseY + column.nameTop, x1: textX1, x2: textX2, align: "center", fill: s.ink }, 2, input, { move: rise(14 * u), beat: enter }, exit),
      ...lines({ id: `score:${column.rank}`, block: column.score, top: baseY + column.scoreTop, x1: textX1, x2: textX2, align: "center", fill: winner ? s.accentInk : s.muted }, 2, input, { move: rise(14 * u), beat: enter }, exit),
    ];
    pieces.push(...inTurn(columnLines, enter, exit.beat));

    if (winner) {
      const starCentre = { x: column.x, y: baseY + column.starY };
      const starPop = introSpan(ph, 0.76, 1);
      pieces.push({
        id: "star",
        kind: "shape",
        z: 3,
        fromMs,
        toMs,
        track: { ...moveTrack(starCentre, { move: popOpaque(), beat: starPop }, { move: shrinkOpaque(), beat: outroSpan(ph, 0, 0.4) }), rz: [[starPop.startMs, -40], [starPop.startMs + starPop.durMs, 0, "outBack"]] },
        path: icon("star", PODIUM_STAR.size * u).body,
        fill: { colour: s.accent },
      });
    }
  }

  const detailTop = baseY + ruleThickness + PODIUM_RULE.detailGap * u;
  pieces.push(...inTurn(lines({ id: "detail", block: detailBlock, top: detailTop, x1: left, x2: right, align: "center", fill: s.muted }, 2, input, { move: rise(12 * u), beat: introSpan(ph, 0.5, 0.8) }, exit), introSpan(ph, 0.5, 0.8), exit.beat));

  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

// ─── rank-result-moving-leaderboard ────────────────────────────────────────

/**
 * `rank-result-moving-leaderboard` (D065): a title and context line over three rank rows (rank disc,
 * name, score), each row's score track filling the row from its start. The rows slide in with the
 * selected one out of place, the tracks grow, then the selected row climbs (or steps) to its authored
 * rank while the others make way. The selected row is the accent row and draws above the others.
 * Rows whose name and score are both empty collapse (unless every row is empty).
 */
const BOARD = { width: 760, padX: 44, padTop: 50, padBottom: 44 } as const;
const BOARD_TITLE = { size: 44, min: 32, lines: 2, lineHeight: 1.12 } as const;
const BOARD_DETAIL = { size: 28, min: 22, gap: 12, rowsGap: 32 } as const;
const ROW = { height: 108, gap: 14, radius: 24, disc: 62, discInset: 22, nameGap: 22, size: 36, min: 26, scoreMax: 190, padEnd: 28, between: 40, numeral: 30, slide: 36 } as const;
const BOARD_TIMING = { introMs: 800, outroMs: 300 } as const;

function movingLeaderboard(input: GraphicBuildInput): GraphicBuildResult {
  const { u, measure, fields, fromMs, toMs } = input;
  const s = style(input, BOARD_TIMING);
  const { ph, centre } = s;
  const all = rankEntries(fields);
  const selected = selectedRank(fields);
  const rows = all.every((entry) => entry.empty) ? all : all.filter((entry) => !entry.empty);
  const inner = (BOARD.width - 2 * BOARD.padX) * u;
  const left = centre.x - inner / 2;
  const right = centre.x + inner / 2;

  const titleBlock = textBlock({ text: fields.title?.text ?? "", font: s.title, sizePx: BOARD_TITLE.size * u, minSizePx: BOARD_TITLE.min * u, maxWidth: inner, maxLines: BOARD_TITLE.lines, lineHeight: BOARD_TITLE.lineHeight }, measure);
  const detailBlock = textBlock({ text: fields.detail?.text ?? "", font: s.body, sizePx: BOARD_DETAIL.size * u, minSizePx: BOARD_DETAIL.min * u, maxWidth: inner }, measure);
  const headHeight = titleBlock.height + (titleBlock.height > 0 && detailBlock.height > 0 ? BOARD_DETAIL.gap * u : 0) + detailBlock.height;
  const rowPitch = (ROW.height + ROW.gap) * u;
  const rowsHeight = rows.length * rowPitch - ROW.gap * u;
  const cardHeight = (BOARD.padTop + BOARD.padBottom) * u + headHeight + (headHeight > 0 ? BOARD_DETAIL.rowsGap * u : 0) + rowsHeight;
  const cardTop = centre.y - cardHeight / 2;
  const headTop = cardTop + BOARD.padTop * u;
  const rowsTop = headTop + headHeight + (headHeight > 0 ? BOARD_DETAIL.rowsGap * u : 0);
  const slotY = (slot: number) => rowsTop + slot * rowPitch + (ROW.height * u) / 2;

  const pieces: Piece[] = [card(s, input, BOARD.width * u, cardHeight)];
  const headExit = contentExit(s, u, 0.5);
  const headEnter = introSpan(ph, 0.2, 0.5);
  pieces.push(...inTurn([
    ...lines({ id: "title", block: titleBlock, top: headTop, x1: left, x2: right, align: "start", fill: s.ink }, 3, input, { move: rise(14 * u), beat: headEnter }, headExit),
    ...lines({ id: "detail", block: detailBlock, top: headTop + headHeight - detailBlock.height, x1: left, x2: right, align: "start", fill: s.muted }, 3, input, { move: rise(14 * u), beat: headEnter }, headExit),
  ], headEnter, headExit.beat));

  // Final order is rank order; the opening order puts the selected row out of place (last, or
  // second when it ranks last), so the exchange always reveals it.
  const finalOrder = rows.map((entry) => entry.rank);
  const opening = [...finalOrder];
  const at = opening.indexOf(selected);
  if (at >= 0 && opening.length > 1) {
    if (at < opening.length - 1) opening.push(opening.splice(at, 1)[0]!);
    else [opening[at - 1], opening[at]] = [opening[at]!, opening[at - 1]!];
  }
  const scores = rows.map((entry) => entry.value).filter((value): value is number => value !== null && value > 0);
  const top = scores.length > 0 ? Math.max(...scores) : 0;
  const exchange = introSpan(ph, 0.62, 1);
  const rowWidth = inner;
  const rowHeight = ROW.height * u;
  const rowsExit = outroSpan(ph, 0, 0.55);

  rows.forEach((entry) => {
    const winner = entry.rank === selected;
    const zBase = winner ? 5 : 1;
    const startSlot = opening.indexOf(entry.rank);
    const endSlot = finalOrder.indexOf(entry.rank);
    const slide = introSpan(ph, 0.22 + 0.05 * startSlot, 0.46 + 0.05 * startSlot);
    const X: Frames = [[slide.startMs, centre.x - ROW.slide * u], [slide.startMs + slide.durMs, centre.x, "outQuint"]];
    const Y: Frames = startSlot === endSlot ? [[fromMs, slotY(endSlot)]] : [[exchange.startMs, slotY(startSlot)], [exchange.startMs + exchange.durMs, slotY(endSlot), "inOut"]];
    const at = (dx: number, dy = 0): Track => ({ x: shiftFrames(X, dx), y: shiftFrames(Y, dy) });
    // Plate, then disc / name / score, then the rank numeral: each over an opaque layer.
    const [plateTurn, textTurn, numeralTurn] = sequentialFades(slide, rowsExit, 3) as [{ fadeIn: Beat; fadeOut: Beat }, { fadeIn: Beat; fadeOut: Beat }, { fadeIn: Beat; fadeOut: Beat }];
    const plate = winner ? s.accent : neutralTrack(s.panel, s.ink, 0.06);
    const onPlate = winner ? contrastText(s.accent) : s.ink;
    pieces.push(panel({ id: `row:${entry.rank}`, z: zBase, fromMs, toMs, width: rowWidth, height: rowHeight, radius: ROW.radius * u, fill: plate, track: { ...at(0), o: fadeFrames(plateTurn.fadeIn, plateTurn.fadeOut) } }));

    // The score track fills the row from its start, proportional to the largest score typed.
    const fraction = entry.value !== null && entry.value > 0 && top > 0 ? entry.value / top : 0;
    if (fraction > 0) {
      const barColour = winner ? mixColour(s.accent, onPlate === "#FFFFFF" ? "#000000" : "#FFFFFF", 0.18) : mixColour(plate, s.accent, 0.2);
      const bar = growingBar({
        id: `track:${entry.rank}`,
        z: zBase + 1,
        fromMs,
        toMs,
        orientation: "horizontal",
        base: centre.x - rowWidth / 2,
        end: centre.x - rowWidth / 2 + fraction * rowWidth,
        cross: 0,
        thickness: rowHeight,
        radius: ROW.radius * u,
        fill: barColour,
        grow: introSpan(ph, 0.36 + 0.04 * startSlot, 0.62),
        shrink: outroSpan(ph, 0.08, 0.36),
      });
      // The rounded clip is local to the pivot, so the track rides along with its row.
      pieces.push({ ...bar.piece, track: at(-rowWidth / 2) });
    }

    const discX = -rowWidth / 2 + (ROW.discInset + ROW.disc / 2) * u;
    const textFade = fadeFrames(textTurn.fadeIn, textTurn.fadeOut);
    const discFill = winner ? contrastText(s.accent) : s.panel;
    pieces.push({ id: `disc:${entry.rank}`, kind: "shape", z: zBase + 2, fromMs, toMs, track: { ...at(discX), o: textFade }, path: dotPath((ROW.disc * u) / 2), fill: { colour: discFill } });
    const numeralSize = ROW.numeral * u;
    pieces.push(blockTextPiece({ font: s.title, sizePx: numeralSize, letterSpacingEm: 0 }, {
      id: `numeral:${entry.rank}`,
      z: zBase + 3,
      fromMs,
      toMs,
      text: String(entry.rank),
      fill: winner ? s.accent : s.ink,
      anchor: "baseline-center",
      track: { ...at(discX, (s.title.capHeight * numeralSize) / 2), o: fadeFrames(numeralTurn.fadeIn, numeralTurn.fadeOut) },
      language: input.language,
    }));

    const scoreBlock = textBlock({ text: entry.score, font: s.title, sizePx: ROW.size * u, minSizePx: ROW.min * u, maxWidth: ROW.scoreMax * u }, measure);
    const nameX = discX + (ROW.disc / 2 + ROW.nameGap) * u;
    const scoreRight = rowWidth / 2 - ROW.padEnd * u;
    const nameMax = scoreRight - (scoreBlock.width > 0 ? scoreBlock.width + ROW.between * u : 0) - nameX;
    const nameBlock = textBlock({ text: entry.name, font: s.title, sizePx: ROW.size * u, minSizePx: ROW.min * u, maxWidth: nameMax }, measure);
    const cap = s.title.capHeight * nameBlock.sizePx;
    const nameLine = nameBlock.lines[0];
    if (nameLine) {
      const anchor = lineAnchor(nameLine, "start", nameX, nameX + nameMax);
      pieces.push(blockTextPiece(nameBlock, { id: `name:${entry.rank}`, z: zBase + 2, fromMs, toMs, text: nameLine.text, fill: onPlate, anchor: anchor.anchor, track: { ...at(anchor.x, cap / 2), o: textFade }, language: input.language }));
    }
    const scoreLine = scoreBlock.lines[0];
    if (scoreLine) {
      pieces.push(blockTextPiece(scoreBlock, { id: `score:${entry.rank}`, z: zBase + 2, fromMs, toMs, text: scoreLine.text, fill: onPlate, anchor: "baseline-left", track: { ...at(scoreRight - scoreLine.width, (s.title.capHeight * scoreBlock.sizePx) / 2), o: textFade }, language: input.language }));
    }
  });

  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

// ─── rank-result-split-rank-number ─────────────────────────────────────────

/**
 * `rank-result-split-rank-number` (D066): the selected rank as one huge numeral cut horizontally,
 * its halves entering from opposite sides and resting slightly offset; beside it the title as a
 * kicker, the selected name, its score and the context line. Under a rule, the two other results sit
 * in a compact footer (rank, name, score). Empty footer results collapse.
 */
const SPLIT = { width: 780, padX: 52, padTop: 52, padBottom: 46, numeral: 300, numeralMin: 200, numeralShare: 0.42, colGap: 50, split: 8, offset: 7, travel: 150 } as const;
const SPLIT_TEXT = { kicker: 28, name: 60, nameMin: 36, score: 44, scoreMin: 30, detail: 26, detailMin: 22, gapKicker: 16, gapName: 14, gapScore: 10 } as const;
const SPLIT_FOOT = { ruleGap: 34, rule: 3, rowGap: 26, pitch: 58, tag: 64, size: 32, min: 24, score: 30, between: 36 } as const;
const SPLIT_TIMING = { introMs: 800, outroMs: 300 } as const;

function splitRankNumber(input: GraphicBuildInput): GraphicBuildResult {
  const { u, measure, fields, fromMs, toMs } = input;
  const s = style(input, SPLIT_TIMING);
  const { ph, centre } = s;
  const entries = rankEntries(fields);
  const selected = selectedRank(fields);
  const chosen = entries[selected - 1]!;
  const others = entries.filter((entry) => entry.rank !== selected && !entry.empty);
  const width = SPLIT.width * u;
  const inner = (SPLIT.width - 2 * SPLIT.padX) * u;
  const left = centre.x - inner / 2;
  const right = centre.x + inner / 2;

  const numeral = textBlock({ text: `#${selected}`, font: s.title, sizePx: SPLIT.numeral * u, minSizePx: SPLIT.numeralMin * u, maxWidth: inner * SPLIT.numeralShare }, measure);
  const numeralLine = numeral.lines[0]!;
  const cap = s.title.capHeight * numeral.sizePx;
  const colX1 = left + numeralLine.width + SPLIT.colGap * u;
  const colWidth = right - colX1;
  const kicker = textBlock({ text: fields.title?.text ?? "", font: s.bodyBold, sizePx: SPLIT_TEXT.kicker * u, minSizePx: 22 * u, maxWidth: colWidth, maxLines: 2, lineHeight: 1.2 }, measure);
  const name = textBlock({ text: chosen.typedName, font: s.title, sizePx: SPLIT_TEXT.name * u, minSizePx: SPLIT_TEXT.nameMin * u, maxWidth: colWidth, maxLines: 2, lineHeight: 1.05 }, measure);
  const score = textBlock({ text: chosen.score, font: s.title, sizePx: SPLIT_TEXT.score * u, minSizePx: SPLIT_TEXT.scoreMin * u, maxWidth: colWidth }, measure);
  const detail = textBlock({ text: fields.detail?.text ?? "", font: s.body, sizePx: SPLIT_TEXT.detail * u, minSizePx: SPLIT_TEXT.detailMin * u, maxWidth: colWidth, maxLines: 2, lineHeight: 1.2 }, measure);
  const stack = [
    { block: kicker, gap: SPLIT_TEXT.gapKicker },
    { block: name, gap: SPLIT_TEXT.gapName },
    { block: score, gap: SPLIT_TEXT.gapScore },
    { block: detail, gap: 0 },
  ];
  const tops: number[] = [];
  let colHeight = 0;
  let previousGap = 0;
  for (const item of stack) {
    if (item.block.height > 0) colHeight += tops.length > 0 && colHeight > 0 ? previousGap * u : 0;
    tops.push(colHeight);
    if (item.block.height > 0) {
      colHeight += item.block.height;
      previousGap = item.gap;
    }
  }
  const heroHeight = Math.max(cap, colHeight);
  const footRows = others.length;
  // Rule, then the rows: one pitch apart, the last as tall as its text.
  const footHeight = footRows > 0 ? (SPLIT_FOOT.ruleGap + SPLIT_FOOT.rule + SPLIT_FOOT.rowGap + (footRows - 1) * SPLIT_FOOT.pitch + SPLIT_FOOT.size) * u : 0;
  const cardHeight = (SPLIT.padTop + SPLIT.padBottom) * u + heroHeight + footHeight;
  const cardTop = centre.y - cardHeight / 2;
  const heroTop = cardTop + SPLIT.padTop * u;
  const numeralTop = heroTop + (heroHeight - cap) / 2;
  const colTop = heroTop + (heroHeight - colHeight) / 2;

  const pieces: Piece[] = [card(s, input, width, cardHeight, 0.5)];
  const exit = contentExit(s, u);

  // The numeral: two copies, each clipped to one half, sliding in from opposite sides to rest a
  // little apart. The halves' clips never meet, so both may fade at once.
  const baseline = numeralTop + cap;
  const mid = numeralTop + cap / 2;
  const numeralX = left + numeralLine.width / 2;
  const clipX1 = centre.x - width / 2 + 10 * u;
  const clipX2 = left + numeralLine.width + SPLIT.offset * u + 12 * u;
  const halves = [
    { id: "numeral:top", y1: numeralTop - 0.12 * numeral.sizePx, y2: mid - (SPLIT.split / 2) * u, dx: -SPLIT.offset * u, from: -SPLIT.travel * u },
    { id: "numeral:bottom", y1: mid + (SPLIT.split / 2) * u, y2: baseline + 0.12 * numeral.sizePx, dx: SPLIT.offset * u, from: SPLIT.travel * u },
  ];
  const halfIn = introSpan(ph, 0.2, 0.6);
  const halfOut = outroSpan(ph, 0.05, 0.5);
  for (const half of halves) {
    const rest = { x: numeralX + half.dx, y: baseline };
    pieces.push({
      ...blockTextPiece(numeral, {
        id: half.id,
        z: 2,
        fromMs,
        toMs,
        text: numeralLine.text,
        fill: s.accentInk,
        anchor: "baseline-center",
        track: moveTrack(rest, { move: { pose: { dx: half.from }, ease: "outQuint", fadeShare: 0.4 }, beat: halfIn }, { move: { pose: { dx: -half.from / 3 }, ease: "in", fadeShare: 1 }, beat: halfOut }),
        language: input.language,
      }),
      clip: { x1: [[fromMs, clipX1]], y1: [[fromMs, half.y1]], x2: [[fromMs, clipX2]], y2: [[fromMs, half.y2]] },
    });
  }

  const colEnter = introSpan(ph, 0.32, 0.82);
  const colColours = [s.accentInk, s.ink, s.ink, s.muted];
  const ids = ["kicker", "name", "score", "detail"];
  pieces.push(...inTurn(stack.flatMap((item, index) => lines({ id: ids[index]!, block: item.block, top: colTop + tops[index]!, x1: colX1, x2: right, align: "start", fill: colColours[index]! }, 2, input, { move: rise(16 * u), beat: colEnter }, exit)), colEnter, exit.beat));

  if (footRows > 0) {
    const ruleY = heroTop + heroHeight + SPLIT_FOOT.ruleGap * u;
    const thickness = SPLIT_FOOT.rule * u;
    const ruleBox = { x1: left - thickness, y1: ruleY - thickness, x2: right + thickness, y2: ruleY + 2 * thickness };
    pieces.push({
      id: "rule",
      kind: "shape",
      z: 1,
      fromMs,
      toMs,
      track: { x: [[fromMs, centre.x]], y: [[fromMs, ruleY + thickness / 2]] },
      clip: growClip(ruleBox, "left", introSpan(ph, 0.45, 0.75), outroSpan(ph, 0.2, 0.5)),
      path: roundedRectPath(-inner / 2, -thickness / 2, inner, thickness, thickness / 2),
      fill: { colour: neutralTrack(s.panel, s.ink, 0.14) },
    });
    const rowsTop = ruleY + thickness + SPLIT_FOOT.rowGap * u;
    const footEnter = introSpan(ph, 0.6, 0.95);
    const footPieces: TextPiece[] = [];
    others.forEach((entry, index) => {
      const nameSize = SPLIT_FOOT.size * u;
      const baselineY = rowsTop + index * SPLIT_FOOT.pitch * u + s.title.capHeight * nameSize;
      const scoreBlock = textBlock({ text: entry.score, font: s.body, sizePx: SPLIT_FOOT.score * u, minSizePx: SPLIT_FOOT.min * u, maxWidth: inner * 0.3 }, measure);
      const nameX = left + SPLIT_FOOT.tag * u;
      const nameMax = right - nameX - (scoreBlock.width > 0 ? scoreBlock.width + SPLIT_FOOT.between * u : 0);
      const nameBlock = textBlock({ text: entry.typedName, font: s.title, sizePx: nameSize, minSizePx: SPLIT_FOOT.min * u, maxWidth: nameMax }, measure);
      const tagBlock = textBlock({ text: `#${entry.rank}`, font: s.bodyBold, sizePx: SPLIT_FOOT.score * u, maxWidth: (SPLIT_FOOT.tag - 22) * u, minSizePx: 18 * u }, measure);
      const enter: Step = { move: rise(12 * u), beat: footEnter };
      const row = (id: string, block: TextBlock, x: number, fill: string, anchor: "baseline-left" | "baseline-center" = "baseline-left") => {
        const line = block.lines[0];
        if (!line) return;
        footPieces.push(blockTextPiece(block, { id, z: 2, fromMs, toMs, text: line.text, fill, anchor, track: moveTrack({ x, y: baselineY }, enter, exit), language: input.language }));
      };
      row(`foot:${entry.rank}:tag`, tagBlock, left, s.accentInk);
      const nameLine = nameBlock.lines[0];
      if (nameLine) row(`foot:${entry.rank}:name`, nameBlock, lineAnchor(nameLine, "start", nameX, nameX + nameMax).x, s.ink);
      const scoreLine = scoreBlock.lines[0];
      if (scoreLine) row(`foot:${entry.rank}:score`, scoreBlock, right - scoreLine.width, s.muted);
    });
    pieces.push(...inTurn(footPieces, footEnter, exit.beat));
  }

  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

// ─── rank-result-winner-stamp ──────────────────────────────────────────────

/**
 * `rank-result-winner-stamp` (D067): a round accent stamp (inner ring, small star, "#n") pops in with
 * a twist, two ribbon tails unfold beneath it, the rank rises into the stamp through a clip, and the
 * selected name, score and context settle below. The other two results sit in small pills at the
 * bottom. The stamp and tails never fade (scale only); text fades on the opaque card.
 */
const STAMP = { width: 720, padX: 52, padTop: 48, padBottom: 44, disc: 230, ring: 196, ringThickness: 4, star: 32, starY: 62, numeral: 92, gapAbove: 26, gapBelow: 24 } as const;
const TAIL = { width: 64, length: 130, notch: 22, angle: 20, attachX: 34, attachY: 46 } as const;
const STAMP_TEXT = { kicker: 30, name: 54, nameMin: 34, score: 34, detail: 26, detailMin: 22, gapName: 12, gapScore: 8 } as const;
const PILL = { size: 26, min: 20, padX: 22, padY: 17, gap: 16, above: 30 } as const;
const STAMP_TIMING = { introMs: 800, outroMs: 300 } as const;

function winnerStamp(input: GraphicBuildInput): GraphicBuildResult {
  const { u, measure, fields, fromMs, toMs } = input;
  const s = style(input, STAMP_TIMING);
  const { ph, centre } = s;
  const entries = rankEntries(fields);
  const selected = selectedRank(fields);
  const chosen = entries[selected - 1]!;
  const others = entries.filter((entry) => entry.rank !== selected && !entry.empty);
  const width = STAMP.width * u;
  const inner = (STAMP.width - 2 * STAMP.padX) * u;
  const left = centre.x - inner / 2;
  const right = centre.x + inner / 2;

  const kicker = textBlock({ text: fields.title?.text ?? "", font: s.bodyBold, sizePx: STAMP_TEXT.kicker * u, minSizePx: 22 * u, maxWidth: inner, maxLines: 2, lineHeight: 1.2 }, measure);
  const name = textBlock({ text: chosen.typedName, font: s.title, sizePx: STAMP_TEXT.name * u, minSizePx: STAMP_TEXT.nameMin * u, maxWidth: inner, maxLines: 2, lineHeight: 1.06 }, measure);
  const score = textBlock({ text: chosen.score, font: s.bodyBold, sizePx: STAMP_TEXT.score * u, minSizePx: 24 * u, maxWidth: inner }, measure);
  const detail = textBlock({ text: fields.detail?.text ?? "", font: s.body, sizePx: STAMP_TEXT.detail * u, minSizePx: STAMP_TEXT.detailMin * u, maxWidth: inner, maxLines: 2, lineHeight: 1.2 }, measure);
  const pillMax = others.length > 1 ? (inner - PILL.gap * u) / 2 : inner;
  const pills = others.map((entry) => {
    const text = [`#${entry.rank}`, entry.typedName, entry.score].filter((part) => part !== "").join(" · ");
    const block = textBlock({ text, font: s.body, sizePx: PILL.size * u, minSizePx: PILL.min * u, maxWidth: pillMax - 2 * PILL.padX * u }, measure);
    return { entry, block, width: block.width + 2 * PILL.padX * u };
  });
  const pillHeight = s.body.capHeight * PILL.size * u + 2 * PILL.padY * u;

  // The stamp's extent: the disc and, below it, the tails' notched ends.
  const angle = (TAIL.angle * Math.PI) / 180;
  const tailBottom = TAIL.attachY * u + TAIL.length * u * Math.cos(angle) + (TAIL.width / 2) * u * Math.sin(angle);
  const stampHeight = (STAMP.disc / 2) * u + Math.max((STAMP.disc / 2) * u, tailBottom);
  const below: { block: TextBlock; gap: number }[] = [{ block: name, gap: STAMP_TEXT.gapName }, { block: score, gap: STAMP_TEXT.gapScore }, { block: detail, gap: 0 }];
  const belowTops: number[] = [];
  let belowHeight = 0;
  let pendingGap = 0;
  for (const item of below) {
    if (item.block.height > 0 && belowHeight > 0) belowHeight += pendingGap * u;
    belowTops.push(belowHeight);
    if (item.block.height > 0) {
      belowHeight += item.block.height;
      pendingGap = item.gap;
    }
  }
  const kickerHeight = kicker.height > 0 ? kicker.height + STAMP.gapAbove * u : 0;
  const belowSpace = belowHeight > 0 ? STAMP.gapBelow * u + belowHeight : 0;
  const pillSpace = pills.length > 0 ? PILL.above * u + pillHeight : 0;
  const cardHeight = (STAMP.padTop + STAMP.padBottom) * u + kickerHeight + stampHeight + belowSpace + pillSpace;
  const cardTop = centre.y - cardHeight / 2;
  const discCentre = { x: centre.x, y: cardTop + STAMP.padTop * u + kickerHeight + (STAMP.disc / 2) * u };
  const belowTop = discCentre.y - (STAMP.disc / 2) * u + stampHeight + STAMP.gapBelow * u;

  const pieces: Piece[] = [card(s, input, width, cardHeight)];
  const exit = contentExit(s, u);

  // The stamp pops in with a twist; disc and ring share one opaque track.
  const pop = introSpan(ph, 0.12, 0.44);
  const stampExit: Step = { move: shrinkOpaque(), beat: outroSpan(ph, 0.3, 0.65) };
  const stampTrack: Track = { ...moveTrack(discCentre, { move: popOpaque(), beat: pop }, stampExit), rz: [[pop.startMs, -18], [pop.startMs + pop.durMs, 0, "outBack"]] };
  const tailColour = mixColour(s.accent, s.ink, 0.35);
  const unfold = introSpan(ph, 0.38, 0.66);
  const tailsOut = outroSpan(ph, 0.12, 0.42);
  // A tail grows out of its attach point under the disc (a zero-height tail still has a turned width).
  const tailScale: Frames = [[unfold.startMs, 0], [unfold.startMs + unfold.durMs, 1, "outBack"], [tailsOut.startMs, 1], [tailsOut.startMs + tailsOut.durMs, 0, "in"]];
  for (const side of [-1, 1] as const) {
    pieces.push({
      id: `tail:${side < 0 ? "left" : "right"}`,
      kind: "shape",
      z: 1,
      fromMs,
      toMs,
      track: {
        x: [[fromMs, discCentre.x + side * TAIL.attachX * u]],
        y: [[fromMs, discCentre.y + TAIL.attachY * u]],
        rz: [[fromMs, -side * TAIL.angle]],
        sx: tailScale,
        sy: tailScale,
      },
      path: ribbonTailPath(TAIL.width * u, TAIL.length * u, TAIL.notch * u),
      fill: { colour: tailColour },
    });
  }
  pieces.push({ id: "stamp", kind: "shape", z: 2, fromMs, toMs, track: stampTrack, path: dotPath((STAMP.disc / 2) * u), fill: { colour: s.accent } });
  const onAccent = contrastText(s.accent);
  pieces.push({ id: "stamp:ring", kind: "shape", z: 3, fromMs, toMs, track: stampTrack, path: outlineRingPath(STAMP.ring * u, STAMP.ring * u, (STAMP.ring / 2) * u, STAMP.ringThickness * u), fill: { colour: onAccent } });

  // The rank rises into the ring through a clip, opaque; it shrinks away with the stamp.
  const numeralSize = STAMP.numeral * u;
  const numeralBlock = textBlock({ text: `#${selected}`, font: s.title, sizePx: numeralSize, minSizePx: numeralSize * 0.6, maxWidth: 140 * u }, measure);
  const numeralCap = s.title.capHeight * numeralBlock.sizePx;
  const numeralBaseline = discCentre.y + numeralCap / 2 + 10 * u;
  const rising = introSpan(ph, 0.42, 0.72);
  pieces.push({
    ...blockTextPiece(numeralBlock, {
      id: "stamp:rank",
      z: 4,
      fromMs,
      toMs,
      text: numeralBlock.lines[0]!.text,
      fill: onAccent,
      anchor: "baseline-center",
      track: moveTrack(discCentre, { move: { pose: { dy: 150 * u, opacity: 1 }, ease: "outBack", fadeShare: 1 }, beat: rising }, stampExit),
      origin: originFor(discCentre, { x: discCentre.x, y: numeralBaseline }),
      language: input.language,
    }),
    clip: { x1: [[fromMs, discCentre.x - 70 * u]], y1: [[fromMs, discCentre.y - 46 * u]], x2: [[fromMs, discCentre.x + 70 * u]], y2: [[fromMs, discCentre.y + 84 * u]] },
  });
  const starCentre = { x: discCentre.x, y: discCentre.y - STAMP.starY * u };
  const starPop = introSpan(ph, 0.64, 0.9);
  pieces.push({
    id: "stamp:star",
    kind: "shape",
    z: 4,
    fromMs,
    toMs,
    track: moveTrack(starCentre, { move: popOpaque(), beat: starPop }, { move: shrinkOpaque(), beat: outroSpan(ph, 0.2, 0.5) }),
    path: icon("star", STAMP.star * u).body,
    fill: { colour: onAccent },
  });

  const textEnter = introSpan(ph, 0.2, 0.9);
  const textPieces = [
    ...lines({ id: "kicker", block: kicker, top: cardTop + STAMP.padTop * u, x1: left, x2: right, align: "center", fill: s.accentInk }, 1, input, { move: rise(12 * u), beat: introSpan(ph, 0.2, 0.45) }, exit),
    ...below.flatMap((item, index) => lines({ id: ["name", "score", "detail"][index]!, block: item.block, top: belowTop + belowTops[index]!, x1: left, x2: right, align: "center", fill: [s.ink, s.accentInk, s.muted][index]! }, 1, input, { move: rise(14 * u), beat: introSpan(ph, 0.5, 0.88) }, exit)),
  ];
  pieces.push(...inTurn(textPieces, textEnter, exit.beat));

  if (pills.length > 0) {
    const pillY = belowTop + belowHeight + (belowHeight > 0 ? 0 : -STAMP.gapBelow * u) + PILL.above * u + pillHeight / 2;
    const total = pills.reduce((sum, pill) => sum + pill.width, 0) + PILL.gap * u * (pills.length - 1);
    let x = centre.x - total / 2;
    const pillIn = introSpan(ph, 0.7, 1);
    const pillOut = outroSpan(ph, 0, 0.5);
    const [plateTurn, inkTurn] = sequentialFades(pillIn, pillOut, 2) as [{ fadeIn: Beat; fadeOut: Beat }, { fadeIn: Beat; fadeOut: Beat }];
    for (const pill of pills) {
      const pillCentre = { x: x + pill.width / 2, y: pillY };
      const geometry = moveTrack(pillCentre, { move: rise(12 * u), beat: pillIn }, { move: sink(8 * u), beat: pillOut });
      pieces.push(panel({ id: `pill:${pill.entry.rank}`, z: 1, fromMs, toMs, width: pill.width, height: pillHeight, radius: pillHeight / 2, fill: neutralTrack(s.panel, s.ink, 0.07), track: { ...geometry, o: fadeFrames(plateTurn.fadeIn, plateTurn.fadeOut) } }));
      const line = pill.block.lines[0];
      if (line) {
        const cap = s.body.capHeight * pill.block.sizePx;
        pieces.push(blockTextPiece(pill.block, {
          id: `pill:${pill.entry.rank}:text`,
          z: 2,
          fromMs,
          toMs,
          text: line.text,
          fill: s.ink,
          anchor: "baseline-center",
          track: { ...geometry, o: fadeFrames(inkTurn.fadeIn, inkTurn.fadeOut) },
          origin: originFor(pillCentre, { x: pillCentre.x, y: pillCentre.y + cap / 2 }),
          language: input.language,
        }));
      }
      x += pill.width + PILL.gap * u;
    }
  }

  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "rank-result-top-three-podium": topThreePodium,
  "rank-result-moving-leaderboard": movingLeaderboard,
  "rank-result-split-rank-number": splitRankNumber,
  "rank-result-winner-stamp": winnerStamp,
};

export const rankResultProgram: GraphicProgram = {
  family: "rank-result",
  build: (input) => (VARIANTS[input.variant] ?? topThreePodium)(input),
};
