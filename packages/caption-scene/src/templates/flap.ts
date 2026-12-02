import type { DemoScript } from "../demo";
import { type Frames, EASES, clamp, prog } from "../ease";
import { exportFrameAtOrBefore } from "../frame-grid";
import type { SceneCue, SceneInput, SceneProgram } from "../input";
import { clampToSafeArea, cueDirection, fitScale, greedyRows, lastSpokenMs, rowVisualOrder, rowWidth, sceneSpace } from "../layout";
import { type ColourFrames, type Piece, SCENE_PERSPECTIVE_PX, type ShapePiece, type TextPiece, mixColour } from "../scene";
import { polygonPath, roundedRectPath } from "../shapes";
import { sampleFrames } from "../frames";
import { type SceneCapabilities, type SceneExtraColour, sceneCase, sceneColour, sceneElements } from "../look";

/**
 * Flap (`samples/templates/32-flap.js`): a split-flap departure board. A cue's cards stand blank and
 * each flaps to its word on the spoken beat: the top half changes at once, the bottom flap swings
 * down about the split line. The hero is an amber card that clatters twice. At the end of the cue
 * the cards flip back to blank one after another.
 *
 * Geometry is the sample's, read from its layout in Chrome: a card is its word plus 0.46 em wide
 * (rounded to px) and 1.62 cap heights tall, radius 10, centred caps on a 2 px black split line, in
 * centred rows with a 10 px gap, the block centred on y 1290. The bottom flap is a copy of the
 * bottom half and of the word clipped to it, turning about the split line (`flapPose`).
 *
 * Real speech leaves no gap between cues (the sample has 330 ms). Each board keeps its own clock: it settles in and its
 * words flap on the sample's timing, and a board that cannot appear that early (the board before is still showing a word
 * being spoken) is cut into that clock where it appears, so its cards are already settling and flapping, readable on its
 * first frame. A board leaves at the next board's entrance or its cue's end, never before its last word has been spoken (a
 * word spoken past its cue's end ends there); its cards flip back to blank only in the tail after that word (a card with no
 * room holds its word until the board cuts), a hero's blank clatter plays only in the lead before its word. A word's flap that
 * would still be falling when its board leaves (a short last word) is quickened to land on the board's last painted frame, so
 * every word's lower half is at rest before its board goes. A cue spoken while a board's speech is still going (another speaker
 * talking over it, or a cue spoken wholly inside another) gets a board of its own, stacked above it (below when there is no room
 * above), instead of waiting for it.
 */

export const FLAP_DEMO: DemoScript = {
  lines: [
    "i:m booked:b a:m flight:b to:m",
    "tokyo:h@680+160",
    "for:m only:b $340:h@700 return:b",
    "set:b a:m price:b alert:h@620 and:m wait",
  ],
  options: { cueGap: 330, tail: 700, lead: 420 },
};

const FACE = "Oswald" as const;
const ANCHOR_LINE = 1290;
const BODY = 92;
const HERO = 156;
const GAP = 10;
const RADIUS = 10;
const LETTER_SPACING = 0.02;
/** Card width is the word's width plus this many em. */
const PAD_EM = 0.46;
/** Card height is this many cap heights. */
const HEIGHT_CAPS = 1.62;
const MAX_ROW = 920;
const FLAP = 220;
const BLANK_FLAP = 130;
const EARLY = 70;
const EXIT_FLAP = 80;
const EXIT_WINDOW = 180;
const BOARD_IN = 110;
const BOARD_FROM = 0.96;
/** Space between two speakers' boards on screen at once. */
const STACK_GAP = 40;
const SHADOW = { alpha: 0.6, sigma: 5 } as const;
const SPLIT: SceneExtraColour = { id: "split-line", label: "Split line", default: "#000000" };
/** `perspective()` of the sample's flap. */
const SAMPLE_PERSPECTIVE_PX = 1100;
/** The key word's ink on a light card. */
const DARK_INK: SceneExtraColour = { id: "key-text", label: "Key word text", default: "#17130A" };

const ELEMENTS = sceneElements([
  { id: "cards", label: "Cards" },
  { id: "split-line", label: "Split line" },
]);
const { element } = ELEMENTS;

export const FLAP_CAPABILITIES: SceneCapabilities = {
  faces: [{ id: "text", label: "Font", faces: [FACE] }],
  elements: ELEMENTS.elements,
  colours: { primary: "Text", highlight: "Key word card", accent: "Cards", shadow: "Card shadow" },
  extraColours: [DARK_INK, SPLIT],
};
/** How far toward white a face is lightened for its top half and for a falling flap (the sample's `#1B1D22` and `#3A3E46` over `#16181C`, `#FFB712` and `#FFD36A` over `#FFB000`). */
const TONE = { body: { top: 0.023, flash: 0.165 }, hero: { top: 0.08, flash: 0.43 } } as const;
const HIGHLIGHT_ALPHA = { body: 0.13, hero: 0.38 } as const;
/** The bottom half darkens by up to this much while a flap falls over it. */
const SHADE = 0.35;
const SHADE_STEPS = 10;

/**
 * The flap's pose at `t`: the sample turns it `rotateX(90 * (1 - out(p)))` under `perspective(1100px)`;
 * the renderers' camera is 312.5 px away, so the turn is a scale `sy` and an angle `rx` (degrees) chosen
 * so that every point lands where the sample's does: `sy cos(rx) = cos(a)` keeps the projected height
 * and `sy sin(rx) = (312.5 / 1100) sin(a)` the same foreshortening of its far edge (a trapezoid wider
 * at the bottom, as in the sample), for the sample's angle `a`.
 */
function flapPose(t: number, from: number, dur: number): { sy: number; rx: number } {
  const a = (Math.PI / 2) * (1 - EASES.out(prog(t, from, dur)));
  const depth = (SCENE_PERSPECTIVE_PX / SAMPLE_PERSPECTIVE_PX) * Math.sin(a);
  return { sy: Math.hypot(Math.cos(a), depth), rx: (Math.atan2(depth, Math.cos(a)) * 180) / Math.PI };
}

/** A flap swing: a window of `dur` ms from `from`, cut short at `until` when the board's exit takes over. */
interface Swing {
  readonly from: number;
  readonly dur: number;
  readonly until: number;
  /** What falls: the hero's blank clatter, the word, or the blank flap of the exit. */
  readonly kind: "blank" | "word" | "exit";
}

interface Card {
  readonly index: number;
  readonly hero: boolean;
  readonly text: string;
  readonly size: number;
  readonly boxWidth: number;
  readonly width: number;
  readonly height: number;
  readonly cap: number;
  left: number;
  top: number;
}

const luminance = (hex: string) => (0.299 * Number.parseInt(hex.slice(1, 3), 16) + 0.587 * Number.parseInt(hex.slice(3, 5), 16) + 0.114 * Number.parseInt(hex.slice(5, 7), 16)) / 255;

/**
 * One board: `enterAt` is when it starts to settle in on its own clock, `boardIn` the first frame it is drawn (later when the
 * board before is still up: the settle and the flaps are then already under way), `visEnd` when it is gone.
 */
function buildCue(cue: SceneCue, cueNumber: number, enterAt: number, boardIn: number, visEnd: number, input: SceneInput, shiftY = 0): { pieces: Piece[]; top: number; bottom: number } {
  const space = sceneSpace(input, ANCHOR_LINE);
  const { u } = space;
  const direction = cueDirection(cue);
  const maxRow = MAX_ROW * u;
  const face = { body: input.colours.accent, hero: input.colours.highlight };
  // Without cards the key word is drawn in its card's colour, so a dark ink on a light card does not vanish into the video.
  const cardsHidden = ELEMENTS.hidden(input, "cards");
  const ink = { body: input.colours.primary, hero: cardsHidden ? input.colours.highlight : luminance(input.colours.highlight) > 0.4 ? sceneColour(input, DARK_INK) : input.colours.primary };

  // The sample's rows: the words before the first hero, the hero alone, the rest (a later hero keeps its size).
  const indices = cue.words.map((_, at) => at);
  const first = cue.words.findIndex((word) => word.role === "hero");
  const groups = first < 0 ? [indices] : [indices.slice(0, first), [first], indices.slice(first + 1)];
  const measureCard = (at: number, hero: boolean, nominal: number, shrink: number): Card => {
    const size = nominal * shrink;
    const text = sceneCase(input, cue.words[at]!.text);
    const ls = LETTER_SPACING;
    const boxWidth = input.measure(text, FACE, size, ls).advance + ls * size;
    const cap = -input.measure("H", FACE, size, 0).inkTop;
    return { index: at, hero, text, size, boxWidth, width: Math.round(boxWidth + PAD_EM * size), height: Math.round(cap * HEIGHT_CAPS), cap, left: 0, top: 0 };
  };

  interface Row {
    readonly cards: Card[];
    readonly height: number;
    top: number;
  }
  const rows: Row[] = [];
  for (const group of groups) {
    if (group.length === 0) continue;
    const natural = group.map((at) => measureCard(at, cue.words[at]!.role === "hero", cue.words[at]!.role === "hero" ? HERO * u : BODY * u, 1));
    // A flex row wraps greedily; a card wider than the row shrinks the whole group to fit.
    const shrink = fitScale(Math.max(...natural.map((card) => card.width)), maxRow);
    const cards = shrink < 1 ? group.map((at) => measureCard(at, cue.words[at]!.role === "hero", cue.words[at]!.role === "hero" ? HERO * u : BODY * u, shrink)) : natural;
    const gap = GAP * u;
    for (const line of greedyRows(cards.map((card) => card.width), gap, maxRow)) {
      const ordered = rowVisualOrder(line.map((at) => cards[at]!.text), direction).map((at) => cards[line[at]!]!);
      rows.push({ cards: ordered, height: Math.max(...ordered.map((card) => card.height)), top: 0 });
    }
  }
  const gap = GAP * u;
  const total = rows.reduce((sum, row) => sum + row.height, 0) + gap * (rows.length - 1);
  const blockTop = space.y(ANCHOR_LINE) - total / 2 + shiftY;
  let cursor = blockTop;
  for (const row of rows) {
    row.top = cursor;
    cursor += row.height + gap;
    let x = space.x(540) - rowWidth(row.cards.map((card) => card.width), row.cards.map((_, at) => at), gap) / 2;
    for (const card of row.cards) {
      card.left = x;
      card.top = row.top + (row.height - card.height) / 2;
      x += card.width + gap;
    }
  }

  // --- the board: it settles in over BOARD_IN, scaling 0.96 -> 1 about its centre while it fades in ---
  const centre = { x: space.x(540), y: space.y(ANCHOR_LINE) + shiftY };
  const settleEnd = enterAt + BOARD_IN;
  const boardScale = (t: number) => BOARD_FROM + (1 - BOARD_FROM) * EASES.outExpo(prog(t, enterAt, BOARD_IN));
  const boardOpacity = (t: number) => clamp(EASES.outExpo(prog(t, enterAt, BOARD_IN)) * 1.6);
  /** A canvas coordinate that scales about the board's centre: eased natively when the piece starts with the board. */
  const settle = (rest: number, about: number, from: number): Frames => {
    if (from >= settleEnd) return [[from, rest]];
    if (from <= enterAt) return [[from, rest + (BOARD_FROM - 1) * (rest - about)], [settleEnd, rest, "outExpo"]];
    return sampleFrames((t) => rest + (boardScale(t) - 1) * (rest - about), [from, settleEnd], 0.05);
  };
  const board = (from: number, x: number, y: number): Pick<TextPiece["track"], "x" | "y" | "sx" | "sy" | "o"> => {
    const track: Pick<TextPiece["track"], "x" | "y" | "sx" | "sy" | "o"> = { x: settle(x, centre.x, from), y: settle(y, centre.y, from) };
    if (from < settleEnd) {
      const scale = sampleFrames(boardScale, [from, settleEnd], 0.002);
      track.sx = scale;
      track.sy = scale;
      track.o = sampleFrames(boardOpacity, [from, settleEnd], 0.02);
    }
    return track;
  };
  /** A canvas-fixed rectangle that scales with the board. */
  const clipOf = (from: number, x1: number, y1: number, x2: number, y2: number) => ({
    x1: settle(x1, centre.x, from),
    y1: settle(y1, centre.y, from),
    x2: settle(x2, centre.x, from),
    y2: settle(y2, centre.y, from),
  });

  const pieces: Piece[] = [];
  // A word's flap lands on the sample's clock, or on the board's last painted frame when the board leaves before that: quicker,
  // so the lower half is at rest on the word's last frame on screen.
  const lastFrame = exportFrameAtOrBefore(Math.ceil(visEnd) - 1, input.fps);
  const flapMs = (word: SceneCue["words"][number]) => clamp(lastFrame - flapClock(word), 0, FLAP);
  // The cards flip back to blank one after another in the board's last 180 ms, or in the shorter tail after the cue's last
  // spoken word (the stagger shrinks to fit), each once its own word has landed. When the tail leaves no room for the last
  // card's flip, all hold their words until the board cuts.
  const lastSpoken = lastSpokenMs(cue);
  const landedAt = (word: SceneCue["words"][number]) => Math.max(flapClock(word) + flapMs(word), boardIn);
  const flipsBack = Math.max(lastSpoken, ...cue.words.map(landedAt)) + EXIT_FLAP <= visEnd;
  const exitFrom = Math.max(visEnd - EXIT_WINDOW, lastSpoken);
  const stagger = Math.min(25, Math.max(0, visEnd - exitFrom - EXIT_FLAP - 20) / Math.max(1, cue.words.length - 1));

  for (const row of rows) {
    for (const card of row.cards) {
      const word = cue.words[card.index]!;
      const kind = card.hero ? "hero" : "body";
      const cardFace = face[kind];
      const topFace = mixColour(cardFace, "#FFFFFF", TONE[kind].top);
      const flash = mixColour(cardFace, "#FFFFFF", TONE[kind].flash);
      const half = card.height / 2;
      const cx = card.left + card.width / 2;
      const splitY = card.top + half;
      const radius = RADIUS * u;
      const id = (part: string) => `flap:${cueNumber}:c${card.index}:${part}`;

      // The sample's clock for this card (`flapClock`); a board drawn later than that shows the word from its first frame, the
      // flap already falling or landed.
      const s = flapClock(word);
      const flap = flapMs(word);
      // The sample's exit slot, after the last spoken word and once this card's word has landed.
      const exitAt = flipsBack ? Math.min(Math.max(exitFrom + card.index * stagger, landedAt(word)), visEnd - EXIT_FLAP) : visEnd;
      const swings: Swing[] = [];
      // Every swing ends with its board: a flap still falling when the board cuts is cut with it, never left over the next board.
      if (card.hero && s - BLANK_FLAP - 20 >= boardIn) swings.push({ from: s - BLANK_FLAP - 20, dur: BLANK_FLAP, until: Math.min(s - 20, visEnd), kind: "blank" });
      swings.push({ from: s, dur: flap, until: Math.min(s + flap, visEnd), kind: "word" });
      if (flipsBack) swings.push({ from: exitAt, dur: EXIT_FLAP, until: exitAt + EXIT_FLAP, kind: "exit" });
      const topWindow = { from: Math.max(s, boardIn), to: exitAt };
      const bottomWindow = { from: Math.max(s + flap, boardIn), to: flipsBack ? exitAt + EXIT_FLAP : visEnd };

      const textLeft = card.left + (card.width - card.boxWidth) / 2;
      const baselineY = splitY + card.cap / 2;
      const clipTop = { x1: card.left, y1: card.top, x2: card.left + card.width, y2: splitY };
      const clipBottom = { x1: card.left, y1: splitY, x2: card.left + card.width, y2: card.top + card.height };
      const textPiece = (part: string, window: { from: number; to: number }, rect: typeof clipTop): TextPiece => ({
        id: id(part),
        kind: "text",
        z: 3,
        fromMs: window.from,
        toMs: window.to,
        track: board(window.from, textLeft, baselineY),
        clip: clipOf(window.from, rect.x1, rect.y1, rect.x2, rect.y2),
        text: card.text,
        face: FACE,
        sizePx: card.size,
        letterSpacingEm: LETTER_SPACING,
        fill: ink[kind],
        anchor: "baseline-left",
        language: cue.language,
      });
      const shape = (part: string, z: number, path: ShapePiece["path"], fill: ShapePiece["fill"], from: number, to: number): ShapePiece => ({
        id: id(part),
        kind: "shape",
        z,
        fromMs: from,
        toMs: to,
        track: board(from, cx, splitY),
        path,
        fill,
      });

      // The card: a full face in the top half's tone with the box shadow, the bottom half over it, the 2 px highlight and the split line.
      // The box shadow, as a blurred strip under the card: libass blends every bitmap whole, so a card-sized
      // blur (the sample's `0 10px 22px`) costs 3x Headline per frame; the strip is the part that shows.
      const strip = shape("shadow", 0, roundedRectPath(-card.width / 2 + 2 * u, half - 6 * u, card.width - 4 * u, 14 * u, 4 * u), { colour: input.colours.shadow, alpha: SHADOW.alpha }, boardIn, visEnd);
      pieces.push({ ...strip, track: { ...strip.track, blur: [[boardIn, SHADOW.sigma * u]] }, shade: true, element: element("cards") });
      pieces.push({ ...shape("card", 1, roundedRectPath(-card.width / 2, -half, card.width, card.height, radius), { colour: topFace }, boardIn, visEnd), element: element("cards") });

      // The bottom half darkens while a flap falls over it (`0.35 * sin(pi * min(1, 1.1 p))`), from the board's first frame.
      const shadeOf = (t: number, swing: Swing) => mixColour(cardFace, "#000000", SHADE * Math.sin(Math.PI * clamp((1.1 * (t - swing.from)) / swing.dur)));
      const falling = swings.find((swing) => swing.from < boardIn && boardIn < swing.until);
      const shade: [number, string][] = [[boardIn, falling ? shadeOf(boardIn, falling) : cardFace]];
      for (const swing of swings) {
        if (swing.until <= swing.from) continue;
        const full = swing.dur / 1.1;
        for (let step = 0; step <= SHADE_STEPS; step++) {
          const at = swing.from + (full * step) / SHADE_STEPS;
          if (at > swing.until) break;
          if (at <= boardIn) continue;
          shade.push([at, mixColour(cardFace, "#000000", SHADE * Math.sin((Math.PI * step) / SHADE_STEPS))]);
        }
        if (swing.until < swing.from + full) {
          const p = (swing.until - swing.from) / swing.dur;
          shade.push([swing.until - 1, mixColour(cardFace, "#000000", SHADE * Math.sin(Math.PI * clamp(1.1 * p)))]);
        }
      }
      const colour: [number, string][] = [];
      for (const frame of shade) {
        const previous = colour[colour.length - 1];
        if (!previous || frame[0] > previous[0]) colour.push(frame);
        else if (frame[1] !== previous[1]) colour.push([previous[0] + 1, frame[1]]);
      }
      const bottom = shape("lower", 2, roundedRectPath(-card.width / 2, 0, card.width, half, [0, 0, radius, radius]), { colour: cardFace }, boardIn, visEnd);
      pieces.push({ ...bottom, track: { ...bottom.track, colour }, element: element("cards") });

      const highlight = card.hero ? HIGHLIGHT_ALPHA.hero : HIGHLIGHT_ALPHA.body;
      const inset = radius * 0.6;
      pieces.push({
        ...shape(
          "light",
          2,
          polygonPath([[-card.width / 2 + radius, -half], [card.width / 2 - radius, -half], [card.width / 2 - inset, -half + 1.2 * u], [card.width / 2 - inset, -half + 2 * u], [-card.width / 2 + inset, -half + 2 * u], [-card.width / 2 + inset, -half + 1.2 * u]]),
          { colour: "#FFFFFF", alpha: highlight },
          boardIn,
          visEnd,
        ),
        element: element("cards"),
      });

      // A half whose window is empty (the board cuts before the word's flap lands) is not drawn.
      if (topWindow.from < topWindow.to) pieces.push(textPiece("top", topWindow, clipTop));
      if (bottomWindow.from < bottomWindow.to) pieces.push(textPiece("bottom", bottomWindow, clipBottom));

      // The flaps: the bottom half (and the word's lower half on it) swinging down about the split line, from the board's first
      // frame when the board appears mid-swing.
      for (const swing of swings) {
        const from = Math.max(swing.from, boardIn);
        if (swing.until <= from) continue;
        const edges = [from, swing.until, ...(from < settleEnd && settleEnd < swing.until ? [settleEnd] : [])];
        const sy = sampleFrames((t) => flapPose(t, swing.from, swing.dur).sy * (from < settleEnd ? boardScale(t) : 1), edges, 0.004);
        const rx = sampleFrames((t) => flapPose(t, swing.from, swing.dur).rx, edges, 0.25);
        const flapShape = shape(`flap-${swing.kind}`, 4, roundedRectPath(-card.width / 2, 0, card.width, half, [0, 0, radius, radius]), { colour: flash }, from, swing.until);
        const fade = swing.from + 0.8 * swing.dur;
        const flapColour: ColourFrames = from < fade ? [[from, mixColour(flash, cardFace, EASES.out(prog(from, swing.from, fade - swing.from)))], [fade, cardFace, "out"]] : [[from, cardFace]];
        pieces.push({
          ...flapShape,
          track: { ...flapShape.track, sy, rx, colour: flapColour },
          element: element("cards"),
        });
        if (swing.kind === "word") {
          const flapText = textPiece("flap-text", { from, to: swing.until }, clipBottom);
          pieces.push({
            ...flapText,
            z: 5,
            track: { ...flapText.track, ...board(from, cx, splitY), sy, rx },
            origin: { dx: cx - textLeft, dy: splitY - baselineY },
            // The word's lower half on the falling flap: a moving copy of the word.
            copy: true,
          });
        }
      }

      // The split line with its two hinge notches, one outline.
      const w = card.width / 2;
      const notch = 4 * u;
      pieces.push({
        ...shape(
          "split",
          6,
          polygonPath([[-w, -5 * u], [-w + notch, -5 * u], [-w + notch, -u], [w - notch, -u], [w - notch, -5 * u], [w, -5 * u], [w, 5 * u], [w - notch, 5 * u], [w - notch, u], [-w + notch, u], [-w + notch, 5 * u], [-w, 5 * u]]),
          { colour: sceneColour(input, SPLIT) },
          boardIn,
          visEnd,
        ),
        element: element("split-line"),
      });
    }
  }
  return { pieces: clampToSafeArea(pieces, space.safe, input.measure), top: blockTop, bottom: cursor - gap };
}

/** When a word's flap starts on the sample's clock: `EARLY` before it is spoken. */
const flapClock = (word: SceneCue["words"][number]) => word.startMs - EARLY;

export const flapProgram: SceneProgram = {
  build(input) {
    // Each board enters just before its first flap and leaves as the next one enters, or at its cue's end (the last word
    // plus the scene cue tail) when the next cue is a long pause away: a board is not held through silence. It never
    // leaves before its last word has been spoken; the next board appears after it, cut into its own clock.
    const planned = input.cues.map((cue) => {
      const first = cue.words[0];
      return first ? first.startMs - EARLY - (first.role === "hero" ? BLANK_FLAP + 20 : 0) - BOARD_IN : Number.POSITIVE_INFINITY;
    });
    // The earliest any board from cue n on may enter: a board gone by then is never live again.
    const plannedAhead = [...planned];
    for (let at = plannedAhead.length - 2; at >= 0; at--) plannedAhead[at] = Math.min(plannedAhead[at]!, plannedAhead[at + 1]!);
    const space = sceneSpace(input, ANCHOR_LINE);
    const pieces: Piece[] = [];
    let boards: { spokenEnd: number; visEnd: number; top: number; bottom: number }[] = [];
    input.cues.forEach((cue, number) => {
      if (cue.words.length === 0) return;
      boards = boards.filter((board) => board.visEnd > plannedAhead[number]!);
      const first = cue.words[0]!.startMs;
      // A board whose speech is still going when this cue starts (another speaker talking over it, or a cue spoken inside it)
      // stays; this board stacks beside it. Every other board still up (its speech has ended) is waited for.
      const beside = (board: (typeof boards)[number]) => first < board.spokenEnd;
      const live = boards.filter((board) => board.visEnd > planned[number]!);
      const boardIn = Math.max(planned[number]!, ...live.filter((board) => !beside(board)).map((board) => board.visEnd));
      const lastSpoken = lastSpokenMs(cue);
      const visEnd = Math.max(Math.min(planned[number + 1] ?? Number.POSITIVE_INFINITY, cue.endMs), lastSpoken);
      if (visEnd <= boardIn) return;
      let built = buildCue(cue, number, planned[number]!, boardIn, visEnd, input);
      const blockers = live.filter((board) => beside(board) && board.visEnd > boardIn);
      if (blockers.length > 0) {
        // Above the boards it shares the screen with, or below them when there is no room above.
        const gap = STACK_GAP * space.u;
        const above = Math.min(...blockers.map((board) => board.top)) - gap - built.bottom;
        const shift = built.top + above >= space.safe.y1 ? above : Math.max(...blockers.map((board) => board.bottom)) + gap - built.top;
        built = buildCue(cue, number, planned[number]!, boardIn, visEnd, input, shift);
      }
      pieces.push(...built.pieces);
      boards.push({ spokenEnd: lastSpoken, visEnd, top: built.top, bottom: built.bottom });
    });
    return { pieces };
  },
};
