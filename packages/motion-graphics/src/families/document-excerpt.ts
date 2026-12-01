import type { Measure, PathCmd, Piece, TextPiece } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  type Beat,
  combine,
  contrastRatio,
  drawnPath,
  fadeFrames,
  fadeScale,
  type GraphicFace,
  graphicFace,
  introSpan,
  mixColour,
  moveTrack,
  mutedText,
  outroSpan,
  type PathPoint,
  type Phases,
  type PhraseSpan,
  phases,
  phraseSpans,
  readableOn,
  revealClips,
  rise,
  shrink,
  SMALL_TEXT_CONTRAST,
  splitBeat,
  type TextBlock,
  textBlock,
  wholeWordBlock,
  wipeClip,
} from "../kit";
import { at, capOf, centreOn, fadeInTurn, type Pt, rectAbout, shapePiece, textPieces } from "../kit/compose";

/**
 * document-excerpt: a short typed passage with an optional highlighted phrase and its source
 * (families-2.md §54). `highlight` is found in the wrapped excerpt with the kit's phrase matching
 * (`phraseSpans`); no match draws no highlight and the excerpt still renders. The highlight reveal is the
 * one secondary action. Optional `date` follows the source after a middle dot.
 *
 * - `document-excerpt-marked-page`: a paper sheet with a folded top-right corner; the lines fade in, then an
 *   accent marker wipes behind the phrase; the source sits at the bottom.
 * - `document-excerpt-bracket-passage`: two tall accent square brackets draw around the excerpt; the phrase
 *   gets an underline that wipes in; the source sits below the closing bracket.
 * - `document-excerpt-torn-note`: a note with a torn bottom edge rises; the phrase turns accent-coloured
 *   (a recoloured copy of its glyphs wiped over the original, never a fill); the source sits on a tab above.
 *
 * Copy is laid out in its own direction (each line starts at its reading edge), so the highlight follows
 * the glyphs of right-to-left lines exactly; the drawing itself is not reflected. Copy fades only on the
 * settled sheet, one line at a time; markers, underlines and recoloured runs wipe and never fade.
 */

export const DOCUMENT_EXCERPT_TIMING = { introMs: 800, outroMs: 300 } as const;

const EXCERPT = { size: 36, min: 26, lines: 8, lineHeight: 1.32 } as const;

interface Ctx {
  readonly input: GraphicBuildInput;
  readonly u: number;
  readonly measure: Measure;
  readonly ph: Phases;
  readonly centre: Pt;
  readonly panel: string;
  readonly ink: string;
  readonly accent: string;
  readonly muted: string;
  readonly title: GraphicFace;
  readonly body: GraphicFace;
  readonly excerpt: string;
  readonly highlight: string;
  readonly source: string;
  readonly language: string | null;
}

function context(input: GraphicBuildInput): Ctx {
  const { colours, fields } = input;
  return {
    input,
    u: input.u,
    measure: input.measure,
    ph: phases(input.fromMs, input.toMs, DOCUMENT_EXCERPT_TIMING),
    centre: input.centerPx,
    panel: colours.panel!,
    ink: colours.text!,
    accent: colours.accent!,
    muted: mutedText(colours.text!, colours.panel!, 0.36),
    title: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    body: graphicFace(input.fonts.body ?? "Inter"),
    excerpt: fields.excerpt?.text ?? "",
    highlight: fields.highlight?.text ?? "",
    source: [fields.source?.text ?? "", fields.date?.text ?? ""].map((part) => part.trim()).filter((part) => part !== "").join(" · "),
    language: input.language,
  };
}

const finish = (c: Ctx, pieces: Piece[]): GraphicBuildResult => centreOn(pieces, { measure: c.measure, ph: c.ph, centre: c.centre, rtl: false });

const excerptBlock = (c: Ctx, maxWidth: number): TextBlock =>
  wholeWordBlock({ text: c.excerpt, font: c.body, sizePx: EXCERPT.size * c.u, minSizePx: EXCERPT.min * c.u, maxWidth, maxLines: EXCERPT.lines, lineHeight: EXCERPT.lineHeight }, c.measure);

const sourceBlock = (c: Ctx, maxWidth: number, size = 25): TextBlock =>
  textBlock({ text: c.source, font: c.title, sizePx: size * c.u, minSizePx: size * 0.8 * c.u, maxWidth, maxLines: 1 }, c.measure);

/**
 * The marker colour: the accent, lifted towards the panel only as far as the copy on it needs to keep
 * 4.5:1 (an accent that already lets the copy read is used as it is).
 */
export function markerFill(accent: string, ink: string, panel: string): string {
  let fill = accent;
  for (let step = 1; step <= 100 && contrastRatio(ink, fill) < SMALL_TEXT_CONTRAST; step += 1) fill = mixColour(accent, panel, step / 100);
  return fill;
}

/** The excerpt's lines placed in the column [`x1`, `x2`] from `top`, each starting at its reading edge. */
const excerptPieces = (c: Ctx, block: TextBlock, x1: number, x2: number, top: number, z: number, fill: string, id = "excerpt"): TextPiece[] =>
  textPieces(c.ph, block, { id, z, x1, x2, top, fill, align: "start", language: c.language });

/** A highlight span in canvas px: its line's left edge plus the span, and that line's baseline. */
interface PlacedSpan {
  readonly span: PhraseSpan;
  readonly x1: number;
  readonly x2: number;
  readonly baseline: number;
  readonly rtl: boolean;
}

function placedSpans(c: Ctx, block: TextBlock, lines: readonly TextPiece[], top: number): PlacedSpan[] {
  return phraseSpans(block, c.highlight, c.measure).map((span) => {
    const line = block.lines[span.line]!;
    const left = lines[span.line]!.track.x![0]![1];
    return { span, x1: left + span.x1, x2: left + span.x2, baseline: top + line.baseline, rtl: line.direction === "rtl" };
  });
}

/** The highlight's beats: one after another across its lines, in proportion to their widths. */
const spanBeats = (spans: readonly PlacedSpan[], beat: Beat): Beat[] => splitBeat(beat, spans.map((s) => s.x2 - s.x1));

/** A page card rising onto its rest over `enter`, shrinking away over `exit`. */
const cardTrack = (c: Ctx, centre: Pt, enter: Beat, exit: Beat, distance = 26) =>
  moveTrack(centre, { move: { ...combine(rise(distance * c.u), fadeScale(0.96)), fadeShare: 0.4 }, beat: enter }, { move: shrink(0.95), beat: exit });

// ─── document-excerpt-marked-page ──────────────────────────────────────────

const PAGE = { text: 680, padX: 50, padTop: 52, padBottom: 44, minW: 420, fold: 56, sourceGap: 30, rule: 2, ruleW: 64 } as const;
const PAGE_Z = { page: 0, fold: 1, marker: 2, text: 3 } as const;

function markedPage(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = PAGE;
  const pieces: Piece[] = [];
  const excerpt = excerptBlock(c, P.text * u);
  const source = sourceBlock(c, P.text * u);
  const gap = excerpt.lines.length > 0 && source.lines.length > 0 ? P.sourceGap * u : 0;
  const W = Math.max(P.minW * u, Math.max(excerpt.width, source.width) + 2 * P.padX * u);
  const contentH = excerpt.height + gap + source.height;
  const H = Math.max(200 * u, contentH + (P.padTop + P.padBottom) * u);
  const f = P.fold * u;
  const page: PathCmd[] = [["M", -W / 2, -H / 2], ["L", W / 2 - f, -H / 2], ["L", W / 2, -H / 2 + f], ["L", W / 2, H / 2], ["L", -W / 2, H / 2], ["Z"]];
  const enter = introSpan(ph, 0, 0.34);
  const exit = outroSpan(ph, 0.52, 0.95);
  const centre = { x: W / 2, y: H / 2 };
  const track = cardTrack(c, centre, enter, exit);
  pieces.push(shapePiece(ph, { id: "page", z: PAGE_Z.page, path: page, fill: c.panel, shadowU: u, track }));
  // The folded corner: a darker triangle over the cut, moving with the sheet; it fades in once the sheet is opaque and out before the sheet leaves.
  const fold: PathCmd[] = [["M", W / 2 - f, -H / 2], ["L", W / 2 - f, -H / 2 + f], ["L", W / 2, -H / 2 + f], ["Z"]];
  pieces.push(shapePiece(ph, { id: "page:fold", z: PAGE_Z.fold, path: fold, fill: mixColour(c.panel, c.ink, 0.14), track: { ...track, o: fadeFrames({ startMs: enter.startMs + enter.durMs * 0.42, durMs: enter.durMs * 0.33 }, outroSpan(ph, 0.46, 0.52)) } }));

  const x1 = P.padX * u;
  const x2 = W - P.padX * u;
  const top = P.padTop * u + (H - (P.padTop + P.padBottom) * u - contentH) / 2;
  const lines = excerptPieces(c, excerpt, x1, x2, top, PAGE_Z.text, c.ink);
  pieces.push(...fadeInTurn(lines, introSpan(ph, 0.3, 0.62), outroSpan(ph, 0.12, 0.45), 6 * u));
  const spans = placedSpans(c, excerpt, lines, top);
  const fill = markerFill(c.accent, c.ink, c.panel);
  const beats = spanBeats(spans, introSpan(ph, 0.62, 0.96));
  spans.forEach((s, index) => {
    const pad = 3 * u;
    const box = { x1: s.x1 - pad, y1: s.baseline - capOf(excerpt) * 1.12, x2: s.x2 + pad, y2: s.baseline + excerpt.sizePx * 0.26 };
    const marker = shapePiece(ph, { id: `marker${index + 1}`, z: PAGE_Z.marker, path: rectAbout(box.x2 - box.x1, box.y2 - box.y1, 6 * u), fill, track: at(ph, (box.x1 + box.x2) / 2, (box.y1 + box.y2) / 2) });
    pieces.push({ ...marker, clip: wipeClip({ x1: box.x1 - u, y1: box.y1 - u, x2: box.x2 + u, y2: box.y2 + u }, s.rtl ? "right" : "left", beats[index]!, outroSpan(ph, 0, 0.14), "inOut") });
  });
  if (source.lines.length > 0) {
    const sourceTop = top + excerpt.height + gap;
    pieces.push(...fadeInTurn(textPieces(ph, source, { id: "source", z: PAGE_Z.text, x1, x2, top: sourceTop, fill: c.muted, align: "start", language: c.language }), introSpan(ph, 0.56, 0.7), outroSpan(ph, 0, 0.12)));
  }
  return finish(c, pieces);
}

// ─── document-excerpt-bracket-passage ──────────────────────────────────────

const BRACKET = { text: 640, padX: 34, padY: 38, inset: 34, arm: 28, stroke: 8, minW: 420, sourceGap: 22, line: 5 } as const;
const BRACKET_Z = { panel: 0, bracket: 1, underline: 2, text: 3 } as const;

function bracketPassage(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = BRACKET;
  const pieces: Piece[] = [];
  const excerpt = excerptBlock(c, P.text * u);
  const source = sourceBlock(c, P.text * u);
  const textW = Math.max(excerpt.width, source.width);
  const W = Math.max(P.minW * u, textW + 2 * (P.padX + P.inset) * u);
  const bracketH = Math.max(120 * u, excerpt.height + 2 * 24 * u);
  const sourceH = source.lines.length > 0 ? P.sourceGap * u + source.height : 0;
  const H = bracketH + sourceH + 2 * P.padY * u;
  pieces.push(shapePiece(ph, { id: "panel", z: BRACKET_Z.panel, path: rectAbout(W, H, 24 * u), fill: c.panel, shadowU: u, track: cardTrack(c, { x: W / 2, y: H / 2 }, introSpan(ph, 0, 0.3), outroSpan(ph, 0.45, 0.95)) }));

  const bx1 = P.padX * u;
  const bx2 = W - P.padX * u;
  const by1 = P.padY * u;
  const by2 = by1 + bracketH;
  const arm = P.arm * u;
  const brackets: [string, PathPoint[]][] = [
    ["open", [[bx1 + arm, by1], [bx1, by1], [bx1, by2], [bx1 + arm, by2]]],
    ["close", [[bx2 - arm, by1], [bx2, by1], [bx2, by2], [bx2 - arm, by2]]],
  ];
  for (const [id, points] of brackets) {
    pieces.push(...drawnPath({ id, z: BRACKET_Z.bracket, points, chunks: 12, width: P.stroke * u, colour: c.accent, reveal: introSpan(ph, 0.24, 0.56), conceal: outroSpan(ph, 0.2, 0.5) }));
  }

  const x1 = bx1 + P.inset * u;
  const x2 = bx2 - P.inset * u;
  const top = by1 + (bracketH - excerpt.height) / 2;
  const lines = excerptPieces(c, excerpt, x1, x2, top, BRACKET_Z.text, c.ink);
  pieces.push(...fadeInTurn(lines, introSpan(ph, 0.36, 0.66), outroSpan(ph, 0.1, 0.45), 6 * u));
  const spans = placedSpans(c, excerpt, lines, top);
  const colour = readableOn(c.accent, c.panel, 3);
  const beats = spanBeats(spans, introSpan(ph, 0.66, 0.96));
  spans.forEach((s, index) => {
    const y = s.baseline + excerpt.sizePx * 0.17;
    const h = P.line * u;
    const box = { x1: s.x1 - u, y1: y - h, x2: s.x2 + u, y2: y + h };
    const line = shapePiece(ph, { id: `underline${index + 1}`, z: BRACKET_Z.underline, path: rectAbout(s.x2 - s.x1, h, h / 2), fill: colour, track: at(ph, (s.x1 + s.x2) / 2, y) });
    pieces.push({ ...line, clip: wipeClip(box, s.rtl ? "right" : "left", beats[index]!, outroSpan(ph, 0, 0.14), "inOut") });
  });
  if (source.lines.length > 0) {
    // Under the closing bracket: at the end of the column, which follows the source's own direction.
    const sourceTop = by2 + P.sourceGap * u;
    pieces.push(...fadeInTurn(textPieces(ph, source, { id: "source", z: BRACKET_Z.text, x1: bx1, x2: bx2, top: sourceTop, fill: c.muted, align: "end", language: c.language }), introSpan(ph, 0.56, 0.72), outroSpan(ph, 0, 0.1)));
  }
  return finish(c, pieces);
}

// ─── document-excerpt-torn-note ────────────────────────────────────────────

const NOTE = { text: 680, padX: 46, padTop: 44, padBottom: 52, minW: 400, radius: 18, tooth: 30, depth: 13, tabH: 50, tabPad: 22, tabRadius: 14 } as const;
const NOTE_Z = { note: 0, text: 1, recolour: 2 } as const;

/**
 * A note `width` × `height` with its top-left corner at (0, 0): rounded top corners, a torn bottom edge of
 * whole teeth, and (when `tabW` > 0) a tab `tabH` tall rising from the left end of its top edge. One
 * clockwise outline.
 */
export function tornNotePath(width: number, height: number, radius: number, tooth: number, depth: number, tabW: number, tabH: number, tabRadius: number): PathCmd[] {
  const K = 0.5523;
  const r = Math.max(0, Math.min(radius, width / 4, height / 2));
  const count = Math.max(2, Math.round(width / Math.max(1, tooth)));
  const step = width / count;
  const path: PathCmd[] = [];
  if (tabW > 0) {
    const t = Math.max(0, Math.min(tabRadius, tabW / 2, tabH));
    path.push(["M", 0, height - depth], ["L", 0, -tabH + t], ["C", 0, -tabH + t - t * K, t - t * K, -tabH, t, -tabH], ["L", tabW - t, -tabH], ["C", tabW - t + t * K, -tabH, tabW, -tabH + t - t * K, tabW, -tabH + t], ["L", tabW, 0]);
  } else {
    path.push(["M", 0, height - depth], ["L", 0, r], ["C", 0, r - r * K, r - r * K, 0, r, 0]);
  }
  path.push(["L", width - r, 0], ["C", width - r + r * K, 0, width, r - r * K, width, r], ["L", width, height - depth]);
  for (let index = 1; index <= count; index++) path.push(["L", width - (index - 0.5) * step, height], ["L", width - index * step, height - depth]);
  path.push(["Z"]);
  return path;
}

function tornNote(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const P = NOTE;
  const pieces: Piece[] = [];
  const excerpt = excerptBlock(c, P.text * u);
  const source = sourceBlock(c, P.text * u - 2 * P.tabPad * u, 25);
  const W = Math.max(P.minW * u, excerpt.width + 2 * P.padX * u, source.width + 2 * P.tabPad * u + 40 * u);
  const H = Math.max(180 * u, excerpt.height + (P.padTop + P.padBottom) * u);
  const tabW = source.lines.length > 0 ? source.width + 2 * P.tabPad * u : 0;
  const tabH = P.tabH * u;
  const pivot = { x: W / 2, y: H / 2 };
  const note = shapePiece(ph, {
    id: "note",
    z: NOTE_Z.note,
    path: tornNotePath(W, H, P.radius * u, P.tooth * u, P.depth * u, tabW, tabH, P.tabRadius * u),
    fill: c.panel,
    shadowU: u,
    track: { ...cardTrack(c, pivot, introSpan(ph, 0, 0.36), outroSpan(ph, 0.45, 0.95), 60) },
    origin: { dx: pivot.x, dy: pivot.y },
  });
  pieces.push(note);

  const x1 = P.padX * u;
  const x2 = W - P.padX * u;
  const top = P.padTop * u + (H - (P.padTop + P.padBottom) * u - excerpt.height) / 2;
  const lines = excerptPieces(c, excerpt, x1, x2, top, NOTE_Z.text, c.ink);
  const shown = fadeInTurn(lines, introSpan(ph, 0.32, 0.64), outroSpan(ph, 0.14, 0.45), 6 * u);
  const spans = placedSpans(c, excerpt, lines, top);
  const beats = spanBeats(spans, introSpan(ph, 0.66, 0.96));
  const accentText = readableOn(c.accent, c.panel);
  const recoloured: Piece[] = [];
  const clips = new Map<number, ReturnType<typeof revealClips>>();
  spans.forEach((s, index) => {
    const box = { x1: s.x1 - 2 * u, y1: s.baseline - excerpt.sizePx * 1.05, x2: s.x2 + 2 * u, y2: s.baseline + excerpt.sizePx * 0.35 };
    const pair = revealClips(box, s.rtl ? "right" : "left", beats[index]!, outroSpan(ph, 0, 0.14), "inOut");
    clips.set(s.span.line, pair);
    // The recoloured copy: the same line in the accent, shown only where the wipe has passed.
    const base = lines[s.span.line]!;
    recoloured.push({ ...base, id: `highlight:${index}`, z: NOTE_Z.recolour, fill: accentText, ...(base.stroke ? { stroke: { ...base.stroke, colour: accentText } } : {}), clip: pair.cover });
  });
  pieces.push(...shown.map((piece, index) => (clips.has(index) ? { ...piece, clip: clips.get(index)!.rest } : piece)), ...recoloured);

  if (source.lines.length > 0) {
    const sourceTop = -tabH + (tabH - capOf(source)) / 2;
    pieces.push(...fadeInTurn(textPieces(ph, source, { id: "source", z: NOTE_Z.text, x1: P.tabPad * u, x2: P.tabPad * u + source.width, top: sourceTop, fill: c.muted, language: c.language }), introSpan(ph, 0.4, 0.56), outroSpan(ph, 0, 0.14)));
  }
  return finish(c, pieces);
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "document-excerpt-marked-page": markedPage,
  "document-excerpt-bracket-passage": bracketPassage,
  "document-excerpt-torn-note": tornNote,
};

export const documentExcerptProgram: GraphicProgram = {
  family: "document-excerpt",
  build: (input) => (VARIANTS[input.variant] ?? markedPage)(input),
};

