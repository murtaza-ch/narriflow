import { type Clip, ellipsePath, type Frames, kf, mixColour, type PathCmd, type Piece, roundedRectPath, sampleFrames, type ShapePiece, type Track } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  type Beat,
  blockTextPiece,
  combine,
  contrastText,
  fade,
  fadeFrames,
  fadeScale,
  type GraphicFace,
  graphicFace,
  growClip,
  growingBar,
  icon,
  introSpan,
  layeredTracks,
  lineAnchor,
  moveTrack,
  mutedText,
  neutralTrack,
  outroSpan,
  panel,
  type Phases,
  phases,
  popOpaque,
  restBox,
  reversedPath,
  rise,
  roundedPolygonPath,
  sequentialFades,
  shrink,
  shrinkOpaque,
  sink,
  slide,
  softShadow,
  splitBeat,
  type TextAlign,
  type TextBlock,
  textBlock,
  wholeWordBlock,
  wipeClip,
} from "../kit";

/**
 * milestone-path: four named checkpoints joined as a timeline, route or roadmap (families.md §23).
 * Exactly four stages; `activeStep` is rounded and clamped to 1..4 (blank: no current stage, every
 * stage upcoming). Stages before the current one are done, the current one is marked, the rest are
 * upcoming. Each stage's label and detail (a date or timeframe, as typed) render in every layout; a
 * stage with neither keeps its mark.
 *
 * - `four-milestones` (D068): a rule wipes across, four dots pop as it reaches them with details above
 *   and labels below; the travelled part turns accent and the current dot grows once.
 * - `winding-journey` (D069): a serpentine route (a row, a bend, a row back) revealed one section at
 *   a time; numbered stops pop as the route reaches them.
 * - `diamond-checkpoints` (D070): four connected diamonds turn level and settle left to right, labels
 *   and detail pills below; the current diamond fills after its label appears.
 * - `plan-in-lanes` (D071): four labelled lanes grow evenly offset phase bars, then a current-stage
 *   marker drops through the group.
 * - `joined-steps` (D072): four arrow-ended tabs join into a ribbon at staggered starts; the current
 *   tab lifts slightly.
 *
 * Marks pop opaque (scale, never fade) or arrive through clips; text fades on the opaque card, which
 * fades only while nothing is on it (`stacking.ts`). Layout in design units (1 u = 1 px on a 1080-wide
 * 9:16 canvas at scale 1).
 */

const Z = { card: 0, track: 1, path: 2, mark: 3, markTop: 4, fill: 5, text: 6, textTop: 7 } as const;
const TIMING = { introMs: 820, outroMs: 320 } as const;
/** Text starts once the card is opaque (it fades over the first 18% of the intro). */
const TEXT_START = 0.22;
const STEPS = 4;

const CARD = { width: 880, radius: 34, padTop: 46, padBottom: 50, padX: 52 } as const;
const TITLE = { size: 44, min: 34, lines: 2, lineHeight: 1.14, gap: 40 } as const;

type Status = "done" | "current" | "upcoming";

interface Step {
  readonly label: string;
  readonly detail: string;
  readonly status: Status;
}

interface Ctx {
  readonly input: GraphicBuildInput;
  readonly ph: Phases;
  readonly u: number;
  readonly panel: string;
  readonly ink: string;
  readonly muted: string;
  readonly accent: string;
  readonly onAccent: string;
  /** Upcoming marks and the untravelled path. */
  readonly quiet: string;
  /** A lane or track behind marks. */
  readonly track: string;
  readonly title: GraphicFace;
  readonly body: GraphicFace;
  readonly steps: readonly Step[];
  /** 1..4, or 0 for none. */
  readonly active: number;
  readonly textExit: Beat;
}

/** The current stage: `activeStep` rounded and clamped to 1..4, or 0 when it is blank. */
export function activeStage(input: Pick<GraphicBuildInput, "fields">): number {
  const parsed = input.fields.activeStep?.number;
  if (!parsed) return 0;
  return Math.max(1, Math.min(STEPS, Math.round(parsed.value)));
}

function context(input: GraphicBuildInput): Ctx {
  const ph = phases(input.fromMs, input.toMs, TIMING);
  const panelColour = input.colours.panel!;
  const ink = input.colours.text!;
  const accent = input.colours.accent!;
  const active = activeStage(input);
  const steps = Array.from({ length: STEPS }, (_, index): Step => ({
    label: input.fields[`step${index + 1}Label`]?.text ?? "",
    detail: input.fields[`step${index + 1}Detail`]?.text ?? "",
    status: index + 1 < active ? "done" : index + 1 === active ? "current" : "upcoming",
  }));
  return {
    input,
    ph,
    u: input.u,
    panel: panelColour,
    ink,
    muted: mutedText(ink, panelColour, 0.42),
    accent,
    onAccent: contrastText(accent),
    quiet: neutralTrack(panelColour, ink, 0.2),
    track: neutralTrack(panelColour, ink, 0.07),
    title: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    body: graphicFace(input.fonts.body ?? "Inter"),
    steps,
    active,
    textExit: outroSpan(ph, 0, 0.35),
  };
}

const still = (fromMs: number, x: number, y: number): Track => ({ x: [[fromMs, x]], y: [[fromMs, y]] });

function card(ctx: Ctx, width: number, height: number): ShapePiece {
  const { input, ph, u } = ctx;
  return panel({
    id: "card",
    z: Z.card,
    fromMs: input.fromMs,
    toMs: input.toMs,
    width: width * u,
    height,
    radius: CARD.radius * u,
    fill: ctx.panel,
    shadow: softShadow(u),
    track: moveTrack(input.centerPx, { move: { ...fadeScale(0.94), fadeShare: 0.45 }, beat: introSpan(ph, 0, 0.4) }, { move: shrink(0.94), beat: outroSpan(ph, 0.62, 1) }),
  });
}

const titleBlock = (ctx: Ctx, maxWidth: number): TextBlock =>
  textBlock({ text: ctx.input.fields.title?.text ?? "", font: ctx.title, sizePx: TITLE.size * ctx.u, minSizePx: TITLE.min * ctx.u, maxWidth, maxLines: TITLE.lines, lineHeight: TITLE.lineHeight }, ctx.input.measure);

const STEP_LABEL = { size: 32, min: 24, lines: 2, lineHeight: 1.12 } as const;
const STEP_DETAIL = { size: 26, min: 21, lines: 2, lineHeight: 1.18 } as const;

function stepBlocks(ctx: Ctx, maxWidth: number, options: { labelLines?: number; detailLines?: number; labelSize?: number; detailSize?: number } = {}): { label: TextBlock; detail: TextBlock }[] {
  const { u, input } = ctx;
  return ctx.steps.map((step) => ({
    label: wholeWordBlock({ text: step.label, font: ctx.title, sizePx: (options.labelSize ?? STEP_LABEL.size) * u, minSizePx: STEP_LABEL.min * u, maxWidth, maxLines: options.labelLines ?? STEP_LABEL.lines, lineHeight: STEP_LABEL.lineHeight }, input.measure),
    detail: wholeWordBlock({ text: step.detail, font: ctx.body, sizePx: (options.detailSize ?? STEP_DETAIL.size) * u, minSizePx: STEP_DETAIL.min * u, maxWidth, maxLines: options.detailLines ?? STEP_DETAIL.lines, lineHeight: STEP_DETAIL.lineHeight }, input.measure),
  }));
}

interface LineRow {
  readonly block: TextBlock;
  readonly id: string;
  readonly top: number;
  readonly fill: string;
  readonly x1: number;
  readonly x2: number;
  readonly align: TextAlign;
}

/**
 * The lines of `rows` rising in together over `enter`, each line fading in turn (neighbouring ink
 * boxes may overlap), leaving over the text exit. `track` adds a later move (a lifted tab) to every line.
 */
function textRows(ctx: Ctx, rows: readonly LineRow[], enter: Beat, exit: Beat = ctx.textExit, extra?: (track: Track) => Track, z: number = Z.text): Piece[] {
  const { input, u } = ctx;
  const count = rows.reduce((sum, row) => sum + row.block.lines.length, 0);
  const fades = sequentialFades(enter, exit, count);
  let next = 0;
  return rows.flatMap((row) =>
    row.block.lines.map((line, index) => {
      const at = lineAnchor(line, row.align, row.x1, row.x2);
      const turn = fades[next++]!;
      const track = { ...moveTrack({ x: at.x, y: row.top + line.baseline }, { move: rise(12 * u), beat: enter }, { move: combine(sink(8 * u), fade()), beat: exit }), o: fadeFrames(turn.fadeIn, turn.fadeOut) };
      return blockTextPiece(row.block, {
        id: `${row.id}:${index}`,
        z,
        fromMs: input.fromMs,
        toMs: input.toMs,
        text: line.text,
        fill: row.fill,
        anchor: at.anchor,
        track: extra ? extra(track) : track,
        language: input.language,
      });
    }),
  );
}

/** The title at the top of the card, rising in first. */
function titlePieces(ctx: Ctx, block: TextBlock, top: number, x1: number, x2: number): Piece[] {
  return textRows(ctx, [{ block, id: "title", top, fill: ctx.ink, x1, x2, align: "start" }], introSpan(ctx.ph, TEXT_START, 0.5));
}

/** A disc ring: an annulus of outer radius `r`, `thickness` wide. */
const ringPath = (r: number, thickness: number): PathCmd[] => [...ellipsePath(0, 0, r), ...reversedPath(ellipsePath(0, 0, Math.max(0.5, r - thickness)))];

/** A step's number, centred on a mark, fading in over `enter` once the mark is opaque. */
function markNumber(ctx: Ctx, index: number, at: { x: number; y: number }, size: number, fill: string, enter: Beat, exit: Beat, z: number = Z.text, id = `number:${index}`, untilMs = ctx.input.toMs): Piece {
  const { input } = ctx;
  const block = textBlock({ text: String(index + 1), font: ctx.title, sizePx: size, maxWidth: size * 3 }, input.measure);
  const baseline = at.y + (ctx.title.capHeight * block.sizePx) / 2;
  const track = { ...still(input.fromMs, at.x, baseline), o: fadeFrames(enter, exit) };
  return blockTextPiece(block, { id, z, fromMs: input.fromMs, toMs: untilMs, text: String(index + 1), fill, anchor: "baseline-center", track, language: input.language });
}

/** A circular mark popping in opaque over `appear` and shrinking away over `leave`; `grow` adds one swell after landing. */
function discTrack(at: { x: number; y: number }, appear: Beat, leave: Beat, grow?: Beat): Track {
  const track = moveTrack(at, { move: popOpaque(0), beat: appear }, { move: shrinkOpaque(), beat: leave });
  if (grow) {
    const scale: Frames = [
      ...track.sx!.filter((frame) => frame[0] < grow.startMs),
      [grow.startMs, 1],
      [grow.startMs + grow.durMs * 0.45, 1.22, "out"],
      [grow.startMs + grow.durMs, 1, "inOut"],
      ...track.sx!.filter((frame) => frame[0] >= leave.startMs),
    ];
    track.sx = scale;
    track.sy = scale;
  }
  return track;
}

/** The pieces of one milestone dot: done (accent with a check), current (accent with a panel eye) or upcoming (a ring on a panel disc). */
function milestoneDot(ctx: Ctx, index: number, r: number, track: Track): ShapePiece[] {
  const { input, u } = ctx;
  const status = ctx.steps[index]!.status;
  const base = { kind: "shape" as const, fromMs: input.fromMs, toMs: input.toMs, track };
  if (status === "upcoming") {
    return [
      { ...base, id: `dot:${index}`, z: Z.mark, path: ellipsePath(0, 0, r), fill: { colour: ctx.panel } },
      { ...base, id: `dot:${index}:ring`, z: Z.markTop, path: ringPath(r, 5 * u), fill: { colour: ctx.quiet } },
    ];
  }
  if (status === "done") {
    return [
      { ...base, id: `dot:${index}`, z: Z.mark, path: ellipsePath(0, 0, r), fill: { colour: ctx.accent } },
      { ...base, id: `dot:${index}:check`, z: Z.markTop, path: icon("check", r * 1.1).body, fill: { colour: ctx.onAccent } },
    ];
  }
  const big = r * 1.4;
  return [
    { ...base, id: `dot:${index}`, z: Z.mark, path: ellipsePath(0, 0, big), fill: { colour: ctx.accent } },
    { ...base, id: `dot:${index}:eye`, z: Z.markTop, path: ellipsePath(0, 0, big * 0.42), fill: { colour: ctx.onAccent } },
  ];
}

// ─── four-milestones ────────────────────────────────────────────────────────

const RULE = { width: 6, dot: 21, gap: 28 } as const;

function fourMilestones(input: GraphicBuildInput): GraphicBuildResult {
  const ctx = context(input);
  const { u, measure, fromMs, toMs } = input;
  const { ph } = ctx;
  const centre = input.centerPx;
  const innerWidth = (CARD.width - 2 * CARD.padX) * u;
  const column = innerWidth / STEPS;
  const title = titleBlock(ctx, innerWidth);
  // Neighbouring labels fade together: their ink boxes (0.35 em past the advance) must not meet.
  const blocks = stepBlocks(ctx, column - 30 * u);
  const dotR = RULE.dot * u;
  const reach = dotR * 1.4 * 1.22;
  const detailHeight = Math.max(0, ...blocks.map((block) => block.detail.height));
  const labelHeight = Math.max(0, ...blocks.map((block) => block.label.height));
  const gap = RULE.gap * u;
  const above = Math.max(reach, detailHeight > 0 ? detailHeight + gap : 0);
  const below = Math.max(reach, labelHeight > 0 ? labelHeight + gap : 0);
  const titleSpace = title.height > 0 ? title.height + TITLE.gap * u : 0;
  const contentHeight = titleSpace + above + below;
  const cardHeight = contentHeight + (CARD.padTop + CARD.padBottom) * u;
  const top = centre.y - cardHeight / 2 + CARD.padTop * u;
  const x1 = centre.x - innerWidth / 2;
  const x2 = centre.x + innerWidth / 2;
  const ruleY = top + titleSpace + above;
  const xs = Array.from({ length: STEPS }, (_, index) => x1 + column * (index + 0.5));

  const pieces: Piece[] = [card(ctx, CARD.width, cardHeight)];
  const wipe = introSpan(ph, 0.2, 0.62);
  const ruleLeft = xs[0]! - column * 0.38;
  const ruleRight = xs[STEPS - 1]! + column * 0.38;
  const half = (RULE.width * u) / 2;
  const ruleBox = (end: number) => ({ x1: ruleLeft - half, y1: ruleY - half - 1, x2: end + half, y2: ruleY + half + 1 });
  const ruleExit = outroSpan(ph, 0.35, 0.62);
  const rulePiece = (id: string, z: number, end: number, colour: string, enter: Beat): ShapePiece => ({
    id,
    kind: "shape",
    z,
    fromMs,
    toMs,
    track: still(fromMs, ruleLeft, ruleY - half),
    clip: growClip(ruleBox(end), "left", enter, ruleExit, "linear"),
    path: roundedRectPath(0, 0, end - ruleLeft, half * 2, half),
    fill: { colour },
  });
  pieces.push(rulePiece("rule", Z.track, ruleRight, ctx.quiet, wipe));
  const travelled = ctx.active > 1 ? xs[ctx.active - 1]! : 0;
  // The travelled part turns accent once every dot has landed.
  if (travelled > 0) pieces.push(rulePiece("rule:travelled", Z.path, travelled, ctx.accent, introSpan(ph, 0.62, 0.82)));

  const timeAt = (x: number) => wipe.startMs + (wipe.durMs * (x - ruleLeft)) / (ruleRight - ruleLeft);
  ctx.steps.forEach((step, index) => {
    const x = xs[index]!;
    const landing = timeAt(x);
    const appear = { startMs: landing - ph.introMs * 0.04, durMs: ph.introMs * 0.18 };
    const leave = outroSpan(ph, 0.3, 0.55);
    const grow = step.status === "current" ? introSpan(ph, 0.8, 1) : undefined;
    pieces.push(...milestoneDot(ctx, index, dotR, discTrack({ x, y: ruleY }, appear, leave, grow)));
    const enter = { startMs: Math.max(appear.startMs, introSpan(ph, TEXT_START, 1).startMs), durMs: ph.introMs * 0.26 };
    const { label, detail } = blocks[index]!;
    pieces.push(
      ...textRows(ctx, [{ block: detail, id: `detail:${index}`, top: ruleY - gap - detail.height, fill: ctx.muted, x1: x - column / 2, x2: x + column / 2, align: "center" }], enter),
      ...textRows(ctx, [{ block: label, id: `label:${index}`, top: ruleY + gap, fill: step.status === "upcoming" ? ctx.muted : ctx.ink, x1: x - column / 2, x2: x + column / 2, align: "center" }], enter),
    );
  });
  pieces.push(...titlePieces(ctx, title, top, x1, x2));
  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

// ─── winding-journey ────────────────────────────────────────────────────────

const ROUTE = { width: 9, stop: 25, ring: 6, halo: 9, gap: 20, rowInset: 10, minBend: 62, textGap: 14 } as const;
const K = 0.5522847498307936;

/** `box` wiped in from `side` over `enter`, then wiped back into that side over `exit` (a stroke drawn, then retracted). */
function retractClip(box: { x1: number; y1: number; x2: number; y2: number }, side: "left" | "right" | "top", enter: Beat, exit: Beat): Clip {
  const hold = (value: number): Frames => [[enter.startMs, value]];
  const move = (from: number, to: number): Frames => [[enter.startMs, from], [enter.startMs + enter.durMs, to, "linear"], [exit.startMs, to], [exit.startMs + exit.durMs, from, "linear"]];
  if (side === "left") return { x1: hold(box.x1), y1: hold(box.y1), x2: move(box.x1, box.x2), y2: hold(box.y2) };
  if (side === "right") return { x1: move(box.x2, box.x1), y1: hold(box.y1), x2: hold(box.x2), y2: hold(box.y2) };
  return { x1: hold(box.x1), y1: hold(box.y1), x2: hold(box.x2), y2: move(box.y1, box.y2) };
}

function windingJourney(input: GraphicBuildInput): GraphicBuildResult {
  const ctx = context(input);
  const { u, measure, fromMs, toMs } = input;
  const { ph } = ctx;
  const centre = input.centerPx;
  const innerWidth = (CARD.width - 2 * CARD.padX) * u;
  const title = titleBlock(ctx, innerWidth);
  const stopR = ROUTE.stop * u;
  const stroke = ROUTE.width * u;
  // Row 1 runs right to a bend and row 2 back; the bend's radius leaves room for row 1's text. Stops
  // sit at fixed shares of the width, each text column as wide as their spacing allows.
  const stopShares = [0.17, 0.56] as const;
  const columnWidth = innerWidth * (stopShares[1] - stopShares[0]) - 40 * u;
  const blocks = stepBlocks(ctx, columnWidth, { labelLines: 1, detailLines: 1, labelSize: 30, detailSize: 25 });
  const textHeight = (pair: { label: TextBlock; detail: TextBlock }) => pair.label.height + (pair.label.height > 0 && pair.detail.height > 0 ? 6 * u : 0) + pair.detail.height;
  const row1Text = Math.max(textHeight(blocks[0]!), textHeight(blocks[1]!));
  const row2Text = Math.max(textHeight(blocks[2]!), textHeight(blocks[3]!));
  const halo = stopR + ROUTE.halo * u;
  const gap = ROUTE.gap * u;
  const bend = Math.max(ROUTE.minBend * u, (halo + gap + row1Text + gap * 1.4) / 2);
  const titleSpace = title.height > 0 ? title.height + TITLE.gap * u : 0;
  const below = Math.max(halo, row2Text > 0 ? stopR + gap + row2Text : 0);
  const contentHeight = titleSpace + halo + 2 * bend + below;
  const cardHeight = contentHeight + (CARD.padTop + CARD.padBottom) * u;
  const top = centre.y - cardHeight / 2 + CARD.padTop * u;
  const x1 = centre.x - innerWidth / 2;
  const x2 = centre.x + innerWidth / 2;
  const y1 = top + titleSpace + halo;
  const y2 = y1 + 2 * bend;
  const left = x1 + ROUTE.rowInset * u;
  const bendX = x2 - bend - stroke / 2;
  const stops = [
    { x: x1 + innerWidth * stopShares[0], y: y1 },
    { x: x1 + innerWidth * stopShares[1], y: y1 },
    { x: x1 + innerWidth * stopShares[1], y: y2 },
    { x: x1 + innerWidth * stopShares[0], y: y2 },
  ];

  // Sections: start→1, 1→2, 2→bend, bend, bend→3, 3→4, 4→end.
  type Section = { readonly path: PathCmd[]; readonly box: { x1: number; y1: number; x2: number; y2: number }; readonly side: "left" | "right" | "top"; readonly length: number };
  const straight = (ax: number, bx: number, y: number): Section => ({
    path: [["M", ax, y], ["L", bx, y]],
    box: { x1: Math.min(ax, bx) - stroke, y1: y - stroke, x2: Math.max(ax, bx) + stroke, y2: y + stroke },
    side: bx >= ax ? "left" : "right",
    length: Math.abs(bx - ax),
  });
  const arc: Section = {
    path: [["M", bendX, y1], ["C", bendX + bend * K, y1, bendX + bend, y1 + bend - bend * K, bendX + bend, y1 + bend], ["C", bendX + bend, y1 + bend + bend * K, bendX + bend * K, y2, bendX, y2]],
    box: { x1: bendX - stroke, y1: y1 - stroke, x2: bendX + bend + stroke, y2: y2 + stroke },
    side: "top",
    length: Math.PI * bend,
  };
  const sections: Section[] = [
    straight(left, stops[0]!.x, y1),
    straight(stops[0]!.x, stops[1]!.x, y1),
    straight(stops[1]!.x, bendX, y1),
    arc,
    straight(bendX, stops[2]!.x, y2),
    straight(stops[2]!.x, stops[3]!.x, y2),
    straight(stops[3]!.x, left, y2),
  ];
  // The section each stop ends; sections up to the current stop are travelled (accent).
  const stopSection = [0, 1, 4, 5];
  const travelledUntil = ctx.active > 0 ? stopSection[ctx.active - 1]! : -1;
  const reveal = introSpan(ph, 0.18, 0.86);
  const beats = splitBeat(reveal, sections.map((section) => section.length));
  // The route retracts end first, back towards its start, one section after another.
  const conceals = splitBeat(outroSpan(ph, 0.26, 0.6), [...sections].reverse().map((section) => section.length)).reverse();

  const pieces: Piece[] = [card(ctx, CARD.width, cardHeight)];
  sections.forEach((section, index) => {
    pieces.push({
      id: `route:${index}`,
      kind: "shape",
      z: index <= travelledUntil ? Z.path : Z.track,
      fromMs,
      toMs,
      track: still(fromMs, 0, 0),
      clip: retractClip(section.box, section.side, beats[index]!, conceals[index]!),
      path: section.path,
      stroke: { widthPx: stroke, colour: index <= travelledUntil ? ctx.accent : ctx.quiet },
    });
  });
  stops.forEach((stop, index) => {
    const status = ctx.steps[index]!.status;
    const reached = beats[stopSection[index]!]!;
    const landing = reached.startMs + reached.durMs;
    const appear = { startMs: landing - ph.introMs * 0.05, durMs: ph.introMs * 0.16 };
    const leave = outroSpan(ph, 0.3, 0.55);
    const track = discTrack(stop, appear, leave);
    const base = { kind: "shape" as const, fromMs, toMs, track };
    const filled = status !== "upcoming";
    pieces.push({ ...base, id: `stop:${index}`, z: Z.mark, path: ellipsePath(0, 0, status === "current" ? halo : stopR), fill: { colour: filled ? ctx.accent : ctx.panel } });
    if (status === "current") pieces.push({ ...base, id: `stop:${index}:gap`, z: Z.markTop, path: ringPath(halo - ROUTE.ring * u * 0.5, ROUTE.halo * u - ROUTE.ring * u * 0.5), fill: { colour: ctx.panel } });
    if (status === "upcoming") pieces.push({ ...base, id: `stop:${index}:ring`, z: Z.markTop, path: ringPath(stopR, ROUTE.ring * u), fill: { colour: ctx.quiet } });
    const numberIn = { startMs: Math.min(appear.startMs + appear.durMs, ph.introEnd), durMs: ph.introMs * 0.12 };
    pieces.push(markNumber(ctx, index, stop, 26 * u, filled ? ctx.onAccent : ctx.muted, numberIn, outroSpan(ph, 0, 0.25)));

    const { label, detail } = blocks[index]!;
    const textTop = stop.y + halo + ROUTE.textGap * u;
    const colX1 = stop.x - columnWidth / 2;
    const colX2 = stop.x + columnWidth / 2;
    const enter = { startMs: Math.max(appear.startMs, introSpan(ph, TEXT_START, 1).startMs), durMs: ph.introMs * 0.24 };
    pieces.push(
      ...textRows(
        ctx,
        [
          { block: label, id: `label:${index}`, top: textTop, fill: status === "upcoming" ? ctx.muted : ctx.ink, x1: colX1, x2: colX2, align: "center" },
          { block: detail, id: `detail:${index}`, top: textTop + (label.height > 0 ? label.height + 6 * u : 0), fill: ctx.muted, x1: colX1, x2: colX2, align: "center" },
        ],
        enter,
      ),
    );
  });
  pieces.push(...titlePieces(ctx, title, top, x1, x2));
  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

// ─── diamond-checkpoints ────────────────────────────────────────────────────

const DIAMOND = { half: 58, ring: 6, radius: 10, connector: 5, labelGap: 24, pillGap: 12, pillPadX: 14, pillPadY: 9, number: 36 } as const;

const diamondCorners = (half: number): [number, number][] => [[0, -half], [half, 0], [0, half], [-half, 0]];

function diamondCheckpoints(input: GraphicBuildInput): GraphicBuildResult {
  const ctx = context(input);
  const { u, measure, fromMs, toMs } = input;
  const { ph } = ctx;
  const centre = input.centerPx;
  const innerWidth = (CARD.width - 2 * CARD.padX) * u;
  const column = innerWidth / STEPS;
  const title = titleBlock(ctx, innerWidth);
  const half = Math.min(DIAMOND.half * u, column * 0.36);
  const pillMax = column - 18 * u;
  // Details sit in one-line pills.
  const blocks = stepBlocks(ctx, column - 30 * u).map((pair, index) => ({
    ...pair,
    detail: textBlock({ text: ctx.steps[index]!.detail, font: ctx.body, sizePx: 24 * u, minSizePx: 19 * u, maxWidth: pillMax - 2 * DIAMOND.pillPadX * u }, measure),
  }));
  const labelHeight = Math.max(0, ...blocks.map((pair) => pair.label.height));
  const pillHeight = blocks.some((pair) => pair.detail.lines.length > 0) ? ctx.body.capHeight * blocks.find((pair) => pair.detail.lines.length > 0)!.detail.sizePx + 2 * DIAMOND.pillPadY * u : 0;
  const titleSpace = title.height > 0 ? title.height + TITLE.gap * u : 0;
  const labelGap = DIAMOND.labelGap * u;
  const textSpace = (labelHeight > 0 ? labelGap + labelHeight : 0) + (pillHeight > 0 ? (labelHeight > 0 ? DIAMOND.pillGap * u : labelGap) + pillHeight : 0);
  const contentHeight = titleSpace + 2 * half + textSpace;
  const cardHeight = contentHeight + (CARD.padTop + CARD.padBottom) * u;
  const top = centre.y - cardHeight / 2 + CARD.padTop * u;
  const x1 = centre.x - innerWidth / 2;
  const x2 = centre.x + innerWidth / 2;
  const cy = top + titleSpace + half;
  const xs = Array.from({ length: STEPS }, (_, index) => x1 + column * (index + 0.5));
  const labelTop = cy + half + labelGap;
  const pillTop = labelHeight > 0 ? labelTop + labelHeight + DIAMOND.pillGap * u : cy + half + labelGap;

  const pieces: Piece[] = [card(ctx, CARD.width, cardHeight)];
  // Connectors join corner to corner, drawn before the diamonds land on them.
  const connector = DIAMOND.connector * u;
  for (let index = 0; index + 1 < STEPS; index++) {
    const a = xs[index]! + half - 2 * u;
    const b = xs[index + 1]! - half + 2 * u;
    const travelled = index + 2 <= ctx.active;
    pieces.push({
      id: `connector:${index}`,
      kind: "shape",
      z: Z.track,
      fromMs,
      toMs,
      track: still(fromMs, a, cy - connector / 2),
      clip: growClip({ x1: a - 1, y1: cy - connector, x2: b + 1, y2: cy + connector }, "left", introSpan(ph, 0.2 + 0.1 * index, 0.36 + 0.1 * index), outroSpan(ph, 0.35, 0.6), "inOut"),
      path: roundedRectPath(0, 0, b - a, connector, connector / 2),
      fill: { colour: travelled ? ctx.accent : ctx.quiet },
    });
  }
  const ring = DIAMOND.ring * u;
  const radius = DIAMOND.radius * u;
  const outer = roundedPolygonPath(diamondCorners(half), radius);
  const innerHalf = half - ring * Math.SQRT2;
  const inner = roundedPolygonPath(diamondCorners(innerHalf), Math.max(1, radius - ring));
  const tint = mixColour(ctx.panel, ctx.accent, 0.14);
  ctx.steps.forEach((step, index) => {
    const at = { x: xs[index]!, y: cy };
    const settle = introSpan(ph, 0.26 + 0.11 * index, 0.5 + 0.11 * index);
    const leave = outroSpan(ph, 0.3 + 0.04 * (STEPS - 1 - index), 0.5 + 0.04 * (STEPS - 1 - index));
    // Each diamond turns 15° level as it pops in, opaque.
    const track: Track = {
      ...moveTrack(at, { move: popOpaque(0), beat: settle }, { move: shrinkOpaque(), beat: leave }),
      rz: [[settle.startMs, -15], [settle.startMs + settle.durMs, 0, "outQuint"]],
    };
    const base = { kind: "shape" as const, fromMs, toMs, track };
    const ringColour = step.status === "upcoming" ? ctx.quiet : ctx.accent;
    pieces.push(
      { ...base, id: `diamond:${index}`, z: Z.mark, path: outer, fill: { colour: step.status === "done" ? tint : ctx.panel } },
      { ...base, id: `diamond:${index}:ring`, z: Z.markTop, path: [...outer, ...reversedPath(inner)], fill: { colour: ringColour } },
    );
    const numberIn = { startMs: settle.startMs + settle.durMs * 0.6, durMs: ph.introMs * 0.12 };
    // The current diamond's fill covers this number and its contrast copy replaces it: it ends once covered.
    const fillIn = introSpan(ph, 0.8, 0.96);
    const covered = step.status === "current" ? fillIn.startMs + fillIn.durMs : toMs;
    pieces.push(markNumber(ctx, index, at, DIAMOND.number * u, step.status === "upcoming" ? ctx.muted : ctx.accent, numberIn, outroSpan(ph, 0, 0.2), Z.text, `number:${index}`, covered));

    const { label, detail } = blocks[index]!;
    const enter = { startMs: Math.max(settle.startMs, introSpan(ph, TEXT_START, 1).startMs), durMs: ph.introMs * 0.24 };
    const colX1 = at.x - column / 2;
    const colX2 = at.x + column / 2;
    pieces.push(...textRows(ctx, [{ block: label, id: `label:${index}`, top: labelTop, fill: step.status === "upcoming" ? ctx.muted : ctx.ink, x1: colX1, x2: colX2, align: "center" }], enter));
    const line = detail.lines[0];
    if (line) {
      const pillWidth = line.width + 2 * DIAMOND.pillPadX * u;
      const pillCentre = { x: at.x, y: pillTop + pillHeight / 2 };
      const pillIn = { startMs: enter.startMs + enter.durMs * 0.3, durMs: ph.introMs * 0.2 };
      const pillOut = outroSpan(ph, 0, 0.4);
      const tracks = layeredTracks(moveTrack(pillCentre, { move: rise(10 * u), beat: pillIn }, { move: sink(8 * u), beat: pillOut }), pillIn, pillOut);
      pieces.push({ id: `pill:${index}`, kind: "shape", z: Z.mark, fromMs, toMs, track: tracks.backing, path: roundedRectPath(-pillWidth / 2, -pillHeight / 2, pillWidth, pillHeight, pillHeight / 2), fill: { colour: step.status === "upcoming" ? ctx.track : tint } });
      pieces.push(blockTextPiece(detail, {
        id: `detail:${index}`,
        z: Z.text,
        fromMs,
        toMs,
        text: line.text,
        fill: step.status === "upcoming" ? ctx.muted : ctx.ink,
        anchor: "baseline-center",
        track: { ...tracks.foreground, x: [[fromMs, at.x]], y: (tracks.foreground.y ?? [[fromMs, pillCentre.y]]).map(([t, y, e]) => (e ? [t, y + (ctx.body.capHeight * detail.sizePx) / 2, e] : [t, y + (ctx.body.capHeight * detail.sizePx) / 2])) as Frames },
        language: input.language,
      }));
    }
    if (step.status === "current") {
      // The current diamond fills once its label has appeared; its number comes back in contrast.
      pieces.push({
        id: `diamond:${index}:fill`,
        kind: "shape",
        z: Z.fill,
        fromMs,
        toMs,
        track: discTrack(at, fillIn, outroSpan(ph, 0.2, 0.32)),
        path: outer,
        fill: { colour: ctx.accent },
      });
      pieces.push(markNumber(ctx, index, at, DIAMOND.number * u, ctx.onAccent, { startMs: fillIn.startMs + fillIn.durMs * 0.5, durMs: fillIn.durMs * 0.5 }, outroSpan(ph, 0, 0.18), Z.textTop, `number:${index}:current`));
    }
  });
  pieces.push(...titlePieces(ctx, title, top, x1, x2));
  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

// ─── plan-in-lanes ──────────────────────────────────────────────────────────

const LANES = { labelColumn: 250, columnGap: 28, bar: 40, rowGap: 20, barShare: 0.4, marker: 4, head: 10, markerReach: 16 } as const;

function planInLanes(input: GraphicBuildInput): GraphicBuildResult {
  const ctx = context(input);
  const { u, measure, fromMs, toMs } = input;
  const { ph } = ctx;
  const centre = input.centerPx;
  const innerWidth = (CARD.width - 2 * CARD.padX) * u;
  const title = titleBlock(ctx, innerWidth);
  const labelWidth = LANES.labelColumn * u;
  const blocks = stepBlocks(ctx, labelWidth, { labelLines: 1, detailLines: 1, labelSize: 30, detailSize: 24 });
  const barHeight = LANES.bar * u;
  const pairHeight = (pair: { label: TextBlock; detail: TextBlock }) => pair.label.height + (pair.label.height > 0 && pair.detail.height > 0 ? 4 * u : 0) + pair.detail.height;
  const laneHeight = Math.max(barHeight, ...blocks.map(pairHeight));
  const titleSpace = title.height > 0 ? title.height + TITLE.gap * u : 0;
  const lanesHeight = STEPS * laneHeight + (STEPS - 1) * LANES.rowGap * u;
  const headRoom = ctx.active > 0 ? (LANES.markerReach + LANES.head * 2) * u : 0;
  const contentHeight = titleSpace + headRoom + lanesHeight + (ctx.active > 0 ? LANES.markerReach * u : 0);
  const cardHeight = contentHeight + (CARD.padTop + CARD.padBottom) * u;
  const top = centre.y - cardHeight / 2 + CARD.padTop * u;
  const x1 = centre.x - innerWidth / 2;
  const x2 = centre.x + innerWidth / 2;
  const plotLeft = x1 + labelWidth + LANES.columnGap * u;
  const plotWidth = x2 - plotLeft;
  const lanesTop = top + titleSpace + headRoom;
  const barLength = plotWidth * LANES.barShare;
  const barStart = (index: number) => plotLeft + ((plotWidth - barLength) * index) / (STEPS - 1);
  const barFill = (status: Status) => (status === "current" ? ctx.accent : status === "done" ? mixColour(ctx.accent, ctx.panel, 0.55) : neutralTrack(ctx.panel, ctx.ink, 0.3));

  const pieces: Piece[] = [card(ctx, CARD.width, cardHeight)];
  ctx.steps.forEach((step, index) => {
    const laneTop = lanesTop + index * (laneHeight + LANES.rowGap * u);
    const laneMid = laneTop + laneHeight / 2;
    const r = barHeight / 2;
    // The lane: a quiet track fading in on the card and out once its bar has gone.
    pieces.push({
      id: `lane:${index}`,
      kind: "shape",
      z: Z.track,
      fromMs,
      toMs,
      track: { ...still(fromMs, plotLeft, laneMid - r), o: fadeFrames(introSpan(ph, TEXT_START + 0.04 * index, 0.36 + 0.04 * index), outroSpan(ph, 0.42, 0.6)) },
      path: roundedRectPath(0, 0, plotWidth, barHeight, r),
      fill: { colour: ctx.track },
    });
    const grow = introSpan(ph, 0.34 + 0.09 * index, 0.64 + 0.09 * index);
    pieces.push(growingBar({
      id: `bar:${index}`,
      z: Z.mark,
      fromMs,
      toMs,
      orientation: "horizontal",
      base: barStart(index),
      end: barStart(index) + barLength,
      cross: laneMid,
      thickness: barHeight,
      radius: r,
      fill: barFill(step.status),
      grow,
      shrink: outroSpan(ph, 0.2 + 0.04 * (STEPS - 1 - index), 0.4 + 0.04 * (STEPS - 1 - index)),
      ease: "outQuint",
    }).piece);
    const { label, detail } = blocks[index]!;
    const textTop = laneMid - pairHeight(blocks[index]!) / 2;
    pieces.push(
      ...textRows(
        ctx,
        [
          { block: label, id: `label:${index}`, top: textTop, fill: step.status === "upcoming" ? ctx.muted : ctx.ink, x1, x2: x1 + labelWidth, align: "start" },
          { block: detail, id: `detail:${index}`, top: textTop + (label.height > 0 ? label.height + 4 * u : 0), fill: ctx.muted, x1, x2: x1 + labelWidth, align: "start" },
        ],
        introSpan(ph, TEXT_START + 0.07 * index, 0.5 + 0.07 * index),
      ),
    );
  });
  if (ctx.active > 0) {
    // The current-stage marker drops through the lanes at the middle of the current bar.
    const x = barStart(ctx.active - 1) + barLength / 2;
    const head = LANES.head * u;
    const lineTop = lanesTop - LANES.markerReach * u;
    const lineBottom = lanesTop + lanesHeight + LANES.markerReach * u;
    const width = LANES.marker * u;
    const drop = introSpan(ph, 0.78, 1);
    const leave = outroSpan(ph, 0, 0.3);
    pieces.push({
      id: "marker",
      kind: "shape",
      z: Z.fill,
      fromMs,
      toMs,
      track: still(fromMs, x - width / 2, lineTop),
      clip: wipeClip({ x1: x - width, y1: lineTop - 1, x2: x + width, y2: lineBottom + 1 }, "top", drop, leave, "outQuint"),
      path: roundedRectPath(0, 0, width, lineBottom - lineTop, width / 2),
      fill: { colour: ctx.ink },
    });
    const headAt = { x, y: lineTop - head };
    pieces.push({
      id: "marker:head",
      kind: "shape",
      z: Z.fill,
      fromMs,
      toMs,
      track: moveTrack(headAt, { move: { ...popOpaque(0), pose: { scale: 0, dy: -18 * u, opacity: 1 } }, beat: { startMs: drop.startMs, durMs: drop.durMs * 0.6 } }, { move: shrinkOpaque(), beat: leave }),
      path: ellipsePath(0, 0, head),
      fill: { colour: ctx.ink },
    });
  }
  pieces.push(...titlePieces(ctx, title, top, x1, x2));
  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

// ─── joined-steps ───────────────────────────────────────────────────────────

const TABS = { point: 30, gap: 8, radius: 10, padX: 16, padY: 26, minHeight: 132, lift: 12, number: 24 } as const;

/** A step tab `width` × `height` from (0, 0): an arrow point on the right, and on the left a matching notch (or a flat edge for the first). */
function tabPath(width: number, height: number, point: number, notched: boolean, radius: number): PathCmd[] {
  const corners: [number, number][] = [[0, 0], [width - point, 0], [width, height / 2], [width - point, height], [0, height]];
  if (notched) corners.push([point, height / 2]);
  return roundedPolygonPath(corners, radius);
}

function joinedSteps(input: GraphicBuildInput): GraphicBuildResult {
  const ctx = context(input);
  const { u, measure, fromMs, toMs } = input;
  const { ph } = ctx;
  const centre = input.centerPx;
  const innerWidth = (CARD.width - 2 * CARD.padX) * u;
  const title = titleBlock(ctx, innerWidth);
  const point = TABS.point * u;
  const gap = TABS.gap * u;
  const width = (innerWidth + (STEPS - 1) * (point - gap)) / STEPS;
  const pitch = width + gap - point;
  const textLeft = (index: number) => (index > 0 ? point : 0) + TABS.padX * u + 4 * u;
  const textWidth = (index: number) => width - point - textLeft(index) - 4 * u;
  const blocks = ctx.steps.map((step, index) => {
    const maxWidth = textWidth(index);
    const label = wholeWordBlock({ text: step.label, font: ctx.title, sizePx: 30 * u, minSizePx: 17 * u, maxWidth, maxLines: 2, lineHeight: 1.1 }, measure);
    // The detail never outgrows a label that had to shrink.
    const detailSize = Math.min(23 * u, label.lines.length > 0 ? label.sizePx * 0.8 : 23 * u);
    return { label, detail: wholeWordBlock({ text: step.detail, font: ctx.body, sizePx: detailSize, minSizePx: Math.min(detailSize, 15 * u), maxWidth, maxLines: 2, lineHeight: 1.16 }, measure) };
  });
  const numberSize = TABS.number * u;
  const numberHeight = ctx.title.capHeight * numberSize;
  const stackHeight = (pair: { label: TextBlock; detail: TextBlock }) =>
    numberHeight + (pair.label.height > 0 ? 14 * u + pair.label.height : 0) + (pair.detail.height > 0 ? (pair.label.height > 0 ? 6 : 14) * u + pair.detail.height : 0);
  const tabHeight = Math.max(TABS.minHeight * u, Math.max(...blocks.map(stackHeight)) + 2 * TABS.padY * u);
  const lift = TABS.lift * u;
  const titleSpace = title.height > 0 ? title.height + TITLE.gap * u : 0;
  const contentHeight = titleSpace + tabHeight;
  const cardHeight = contentHeight + (CARD.padTop + CARD.padBottom) * u;
  const top = centre.y - cardHeight / 2 + CARD.padTop * u;
  const x1 = centre.x - innerWidth / 2;
  const x2 = centre.x + innerWidth / 2;
  const tabTop = top + titleSpace;

  const pieces: Piece[] = [card(ctx, CARD.width, cardHeight)];
  const tabFill = (status: Status) => (status === "current" ? ctx.accent : status === "done" ? mixColour(ctx.accent, ctx.panel, 0.78) : ctx.track);
  const tabInk = (status: Status) => (status === "current" ? ctx.onAccent : status === "done" ? ctx.ink : ctx.muted);
  // Interlocking outlines: tabs fade one at a time, in from the left and out from the right.
  const exits = splitBeat(outroSpan(ph, 0.32, 0.6), Array.from({ length: STEPS }, () => 1)).reverse();
  const tabs: ShapePiece[] = [];
  const liftAt = introSpan(ph, 0.86, 1);
  const liftFrames: Frames = [[liftAt.startMs, 0], [liftAt.startMs + liftAt.durMs, lift, "outBack"]];
  ctx.steps.forEach((step, index) => {
    const left = x1 + index * pitch;
    const join = introSpan(ph, 0.2 + 0.12 * index, 0.42 + 0.12 * index);
    const lifted = step.status === "current";
    // The current tab and its text lift together once every tab has joined: the lift is added to whatever the y track does.
    const withLift = (track: Track): Track => {
      if (!lifted) return track;
      const y = track.y ?? [[fromMs, 0]];
      const edges = [...y.map((frame) => frame[0]), liftFrames[0]![0], liftFrames[1]![0]];
      return { ...track, y: sampleFrames((t) => kf(t, y) - kf(t, liftFrames), edges, 0.2 * u, { simplify: true }) };
    };
    const track = withLift(moveTrack({ x: left, y: tabTop }, { move: { ...slide(-34 * u, 0), fadeShare: 0.5 }, beat: join }, { move: combine(sink(10 * u), fade()), beat: exits[index]! }));
    tabs.push({ id: `tab:${index}`, kind: "shape", z: Z.mark, fromMs, toMs, track, path: tabPath(width, tabHeight, point, index > 0, TABS.radius * u), fill: { colour: tabFill(step.status) } });

    const { label, detail } = blocks[index]!;
    const ink = tabInk(step.status);
    const tx1 = left + textLeft(index);
    const tx2 = tx1 + textWidth(index);
    const stackTop = tabTop + (tabHeight - stackHeight(blocks[index]!)) / 2;
    const textIn = introSpan(ph, 0.46 + 0.12 * index, Math.min(1, 0.6 + 0.12 * index));
    const textOut = outroSpan(ph, 0, 0.3);
    const numberLine = textBlock({ text: String(index + 1).padStart(2, "0"), font: ctx.title, sizePx: numberSize, maxWidth: textWidth(index) }, measure);
    const labelTop = stackTop + numberHeight + 14 * u;
    pieces.push(
      ...textRows(
        ctx,
        [
          { block: numberLine, id: `number:${index}`, top: stackTop, fill: step.status === "current" ? ctx.onAccent : ctx.accent, x1: tx1, x2: tx2, align: "start" },
          { block: label, id: `label:${index}`, top: labelTop, fill: ink, x1: tx1, x2: tx2, align: "start" },
          { block: detail, id: `detail:${index}`, top: label.height > 0 ? labelTop + label.height + 6 * u : labelTop, fill: step.status === "current" ? ctx.onAccent : ctx.muted, x1: tx1, x2: tx2, align: "start" },
        ],
        textIn,
        textOut,
        withLift,
      ),
    );
  });
  pieces.push(...tabs);
  pieces.push(...titlePieces(ctx, title, top, x1, x2));
  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "milestone-path-four-milestones": fourMilestones,
  "milestone-path-winding-journey": windingJourney,
  "milestone-path-diamond-checkpoints": diamondCheckpoints,
  "milestone-path-plan-in-lanes": planInLanes,
  "milestone-path-joined-steps": joinedSteps,
};

export const milestonePathProgram: GraphicProgram = {
  family: "milestone-path",
  build: (input) => (VARIANTS[input.variant] ?? fourMilestones)(input),
};
