import { chatBubblePath, type Clip, ellipsePath, type Ease, type Frames, type Measure, type PathCmd, type Piece, polygonPath, roundedRectPath, starPath, type Track } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  actionGlyph,
  type Beat,
  blockTextPiece,
  contrastText,
  dotPath,
  fadeFrames,
  type GraphicFace,
  graphicFace,
  icon,
  inTurn,
  introAt,
  introSpan,
  lineAnchor,
  messageSchedule,
  mutedText,
  neutralTrack,
  originFor,
  outroSpan,
  panelPath,
  type Phases,
  phases,
  restBox,
  softShadow,
  type TextBlock,
  textBlock,
  typingDots,
  wholeWordBlock,
} from "../kit";

/**
 * message-sequence: four-message exchanges with optional attachment and voice-message treatments
 * (families.md §32). Four fixed message slots alternate speakers: messages 1 and 3 are incoming (on the
 * reading start, panel colour), 2 and 4 the replies (on the reading end, accent). The title heads every
 * layout; the attachment, voice duration and status share a footer, and the voice and document rows
 * promote their part of it to a vector capsule or file bubble instead.
 *
 * Timing follows the message sequences' bounded policy: the whole exchange (typing pauses included)
 * is the intro, sized to arrive by about 45% of a default graphic and compressed with it (`phases`), so
 * a one-second graphic drops its typing pauses (`messageSchedule`) and the reading hold is still.
 *
 * Nothing translucent stacks: bubbles pop, slide or wipe in opaque (or fade alone over empty space),
 * their text fades in turn once they stand, and on the way out content leaves before its container.
 * A slot left empty collapses; with no message at all, one bubble holds three still dots. Long text
 * shrinks, then the stack trades a third line for room, so all four messages always stay.
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1).
 */

const Z = { card: 0, screen: 1, backing: 2, bubble: 3, glyph: 5, mark: 6, text: 7 } as const;

const TIMING = { introMs: 2200, outroMs: 320 } as const;
const MESSAGES = { typingMs: 460, arriveMs: 300, gapMs: 150 } as const;
/** The tallest column a layout may build, u: the rest box stays inside families.md's 900u target. */
const COLUMN_BUDGET = 880;
const COLUMN_WIDTH = 820;

const end = (beat: Beat) => beat.startMs + beat.durMs;
const field = (input: GraphicBuildInput, key: string) => input.fields[key]?.text ?? "";
const translate = (path: readonly PathCmd[], dx: number, dy: number): PathCmd[] =>
  path.map((command): PathCmd => {
    switch (command[0]) {
      case "Z": return command;
      case "C": return ["C", command[1] + dx, command[2] + dy, command[3] + dx, command[4] + dy, command[5] + dx, command[6] + dy];
      default: return [command[0], command[1] + dx, command[2] + dy];
    }
  });

// ─── Context ────────────────────────────────────────────────────────────────

interface Faces {
  readonly message: GraphicFace;
  readonly messageBold: GraphicFace;
  readonly body: GraphicFace;
  readonly bodyBold: GraphicFace;
}

interface Ctx {
  readonly input: GraphicBuildInput;
  readonly u: number;
  readonly measure: Measure;
  readonly language: string | null;
  readonly centre: { readonly x: number; readonly y: number };
  readonly ph: Phases;
  readonly faces: Faces;
  readonly panel: string;
  readonly ink: string;
  readonly accent: string;
  readonly secondary: string;
  readonly accentInk: string;
  readonly muted: string;
  readonly rtl: boolean;
  readonly title: string;
  readonly messages: readonly string[];
  readonly attachment: string;
  readonly duration: string;
  readonly status: string;
  /** Text and glyphs leave over `textOut`, bubbles and pills over `shapeOut`, a card or phone over `cardOut`. */
  readonly textOut: Beat;
  readonly shapeOut: Beat;
  readonly cardOut: Beat;
  readonly sink: number;
}

function context(input: GraphicBuildInput, carded: boolean): Ctx {
  const { u, colours, measure } = input;
  const ph = phases(input.fromMs, input.toMs, TIMING);
  const faces: Faces = {
    message: graphicFace(input.fonts.title ?? "Inter Tight"),
    messageBold: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
    body: graphicFace(input.fonts.body ?? "Inter"),
    bodyBold: graphicFace(input.fonts.body ?? "Inter", "bold"),
  };
  const panel = colours.panel!;
  const ink = colours.text!;
  const accent = colours.accent!;
  const messages = [1, 2, 3, 4].map((n) => field(input, `message${n}Text`));
  const title = field(input, "title");
  // The exchange reads in the direction of its first message (or its title).
  const lead = [...messages, title].find((text) => text.trim() !== "") ?? "";
  const rtl = lead !== "" && textBlock({ text: lead, font: faces.message, sizePx: 30 * u, maxWidth: 1e6 }, measure).direction === "rtl";
  return {
    input,
    u,
    measure,
    language: input.language,
    centre: input.centerPx,
    ph,
    faces,
    panel,
    ink,
    accent,
    secondary: colours.secondary!,
    accentInk: contrastText(accent, ink, panel),
    muted: mutedText(ink, panel, 0.42),
    rtl,
    title,
    messages,
    attachment: field(input, "attachment"),
    duration: field(input, "duration"),
    status: field(input, "status"),
    textOut: outroSpan(ph, 0, carded ? 0.3 : 0.45),
    shapeOut: outroSpan(ph, carded ? 0.3 : 0.45, carded ? 0.62 : 1),
    cardOut: outroSpan(ph, 0.62, 1),
    sink: 10 * u,
  };
}

/** Rest `rest` from `t`, then the outro's sink (content has left by then; the shapes ride it down). */
const settle = (ctx: Ctx, t: number, rest: number): Frames => [[t, rest], [ctx.textOut.startMs, rest], [end(ctx.shapeOut), rest + ctx.sink, "in"]];
const shapeFade = (ctx: Ctx): Frames => [[ctx.shapeOut.startMs, 1], [end(ctx.shapeOut), 0]];

// ─── Glyphs ─────────────────────────────────────────────────────────────────

/** A page with its top-right corner folded, `size` tall, centred on (0, 0). */
const pagePath = (size: number): PathCmd[] => {
  const w = size * 0.38;
  const h = size / 2;
  const f = size * 0.26;
  return polygonPath([[-w, -h], [w - f, -h], [w, -h + f], [w, h], [-w, h]]);
};
/** The fold of `pagePath`, drawn on top in a darker tone. */
const foldPath = (size: number): PathCmd[] => {
  const w = size * 0.38;
  const h = size / 2;
  const f = size * 0.26;
  return polygonPath([[w - f, -h], [w - f, -h + f], [w, -h + f]]);
};
/** Three text lines on a page of `pagePath(size)`. */
const pageLinesPath = (size: number): PathCmd[] => {
  const w = size * 0.38;
  const t = size * 0.07;
  return [-0.08, 0.1, 0.28].flatMap((at, index) => roundedRectPath(-w + size * 0.14, at * size - t / 2, (index === 2 ? 0.34 : 0.48) * size, t, t / 2));
};
/** Five rounded bars of a small voice glyph, `size` tall. */
const voiceGlyphPath = (size: number): PathCmd[] => {
  const heights = [0.42, 0.78, 1, 0.62, 0.36];
  const bar = size * 0.13;
  const step = size * 0.21;
  return heights.flatMap((h, index) => roundedRectPath((index - 2) * step - bar / 2, (-h * size) / 2, bar, h * size, bar / 2));
};
/** Fixed waveform bars filling `width` × `height`, centred on (0, 0): decoration, not audio. */
function waveformPath(width: number, height: number, bar: number, gap: number): PathCmd[] {
  const count = Math.max(3, Math.floor((width + gap) / (bar + gap)));
  const span = count * bar + (count - 1) * gap;
  return Array.from({ length: count }, (_, index) => {
    const level = 0.28 + 0.72 * Math.abs(Math.sin(index * 1.7 + 0.4) * Math.cos(index * 0.53));
    const h = Math.max(bar, level * height);
    return roundedRectPath(-span / 2 + index * (bar + gap), -h / 2, bar, h, bar / 2);
  }).flat();
}
/** A four-point spark (the answer badge), `size` across. */
const sparkPath = (size: number): PathCmd[] => starPath(4, size / 2, size * 0.17);

// ─── Header and footer ──────────────────────────────────────────────────────

/** A column item: its height, the gap before it, and how it draws with its top at `top`. */
interface Item {
  readonly height: number;
  readonly gap: number;
  readonly draw: (top: number) => Piece[];
}

/** Items stacked from their gaps, the column centred on `cy`: each draws at its top. */
function drawColumn(items: readonly Item[], cy: number): Piece[] {
  const total = columnHeight(items);
  let top = cy - total / 2;
  return items.flatMap((item, index) => {
    if (index > 0) top += item.gap;
    const pieces = item.draw(top);
    top += item.height;
    return pieces;
  });
}
const columnHeight = (items: readonly Item[]) => items.reduce((sum, item, index) => sum + item.height + (index > 0 ? item.gap : 0), 0);

/** A pill whose geometry enters with `enter` (rising, fading alone) and whose content fades on it in turn afterwards. */
function pillPieces(ctx: Ctx, id: string, box: { cx: number; cy: number; width: number; height: number }, fill: string, content: Piece[], beat: Beat): Piece[] {
  const { u, input } = ctx;
  const pillIn = { startMs: beat.startMs, durMs: beat.durMs * 0.55 };
  const contentIn = { startMs: end(pillIn), durMs: beat.durMs * 0.45 };
  const rise = 10 * u;
  return [
    {
      id,
      kind: "shape",
      z: Z.bubble,
      fromMs: beat.startMs,
      toMs: input.toMs,
      track: {
        x: [[beat.startMs, box.cx]],
        y: [[pillIn.startMs, box.cy + rise], [end(pillIn), box.cy, "outQuint"], [ctx.textOut.startMs, box.cy], [end(ctx.shapeOut), box.cy + ctx.sink, "in"]],
        o: fadeFrames({ startMs: pillIn.startMs, durMs: pillIn.durMs * 0.7 }, ctx.shapeOut),
      },
      path: roundedRectPath(-box.width / 2, -box.height / 2, box.width, box.height, box.height / 2),
      fill: { colour: fill },
    },
    ...inTurn(content.map((piece) => ({ ...piece, fromMs: contentIn.startMs })), contentIn, ctx.textOut),
  ];
}

const HEADER = { height: 58, padX: 24, dot: 14, dotGap: 12, size: 28, min: 22 } as const;

/** The title in a small pill, a secondary-colour dot at its reading start; null when the title is empty. */
function headerItem(ctx: Ctx, beat: Beat, gap = 0): Item | null {
  const { u, measure, faces } = ctx;
  const H = HEADER;
  const block = textBlock({ text: ctx.title, font: faces.bodyBold, sizePx: H.size * u, minSizePx: H.min * u, maxWidth: (COLUMN_WIDTH - 2 * H.padX - H.dot - H.dotGap) * u }, measure);
  const line = block.lines[0];
  if (!line) return null;
  const width = line.width + (2 * H.padX + H.dot + H.dotGap) * u;
  const height = H.height * u;
  const cx = ctx.centre.x;
  return {
    height,
    gap,
    draw: (top) => {
      const cy = top + height / 2;
      const left = cx - width / 2;
      const right = cx + width / 2;
      const dotX = ctx.rtl ? right - (H.padX + H.dot / 2) * u : left + (H.padX + H.dot / 2) * u;
      const tx1 = ctx.rtl ? left + H.padX * u : left + (H.padX + H.dot + H.dotGap) * u;
      const at = lineAnchor(line, "start", tx1, tx1 + line.width);
      const ride = (x: number, y: number): Track => ({ x: [[beat.startMs, x]], y: settle(ctx, beat.startMs, y) });
      const content: Piece[] = [
        { id: "header:dot", kind: "shape", z: Z.glyph, fromMs: beat.startMs, toMs: ctx.input.toMs, track: ride(dotX, cy), path: dotPath((H.dot / 2) * u), fill: { colour: ctx.secondary } },
        blockTextPiece(block, { id: "header:title", z: Z.text, fromMs: beat.startMs, toMs: ctx.input.toMs, text: line.text, fill: ctx.ink, anchor: at.anchor, track: ride(at.x, cy + (block.font.capHeight * block.sizePx) / 2), language: ctx.language }),
      ];
      return pillPieces(ctx, "header", { cx, cy, width, height }, ctx.panel, content, beat);
    },
  };
}

type ChipKind = "attachment" | "voice" | "status";

interface FooterStyle {
  readonly height: number;
  readonly padX: number;
  readonly glyph: number;
  readonly glyphGap: number;
  readonly chipGap: number;
  readonly size: number;
  readonly min: number;
  readonly maxWidth: number;
}

const FOOTER: FooterStyle = { height: 58, padX: 24, glyph: 26, glyphGap: 10, chipGap: 26, size: 25, min: 20, maxWidth: COLUMN_WIDTH };

interface Chip {
  readonly kind: ChipKind;
  readonly glyph: PathCmd[];
  readonly glyphColour: string;
  readonly block: TextBlock;
  readonly colour: string;
}

/** The footer's chips that have text, laid out to share `room` (each shrinks, then ellipsizes, in proportion). */
function chips(ctx: Ctx, kinds: readonly ChipKind[], style: FooterStyle, room: number, ink: { readonly text: string; readonly muted: string }): Chip[] {
  const { u, measure, faces } = ctx;
  const g = style.glyph * u;
  const specs = kinds
    .map((kind) => {
      switch (kind) {
        case "attachment": return { kind, text: ctx.attachment, glyph: pagePath(g), glyphColour: ctx.secondary, colour: ink.text, face: faces.bodyBold };
        case "voice": return { kind, text: ctx.duration, glyph: voiceGlyphPath(g), glyphColour: ctx.accent, colour: ink.muted, face: faces.body };
        default: return { kind, text: ctx.status, glyph: icon("check", g).body, glyphColour: ctx.accent, colour: ink.muted, face: faces.body };
      }
    })
    .filter((spec) => spec.text.trim() !== "");
  if (specs.length === 0) return [];
  const textRoom = Math.max(1, room - specs.length * (g + style.glyphGap * u) - (specs.length - 1) * style.chipGap * u);
  const natural = specs.map((spec) => textBlock({ text: spec.text, font: spec.face, sizePx: style.size * u, maxWidth: 1e6 }, measure).width);
  // Water-filling: a chip narrower than an equal share keeps its width; the rest split what is left.
  const caps = natural.map(() => 0);
  let left = textRoom;
  let open = natural.map((_, index) => index).sort((a, b) => natural[a]! - natural[b]!);
  while (open.length > 0) {
    const share = left / open.length;
    const fits = open.filter((index) => natural[index]! <= share);
    if (fits.length === 0) {
      for (const index of open) caps[index] = share;
      break;
    }
    for (const index of fits) {
      caps[index] = natural[index]! + 0.5;
      left -= natural[index]!;
    }
    open = open.filter((index) => !fits.includes(index));
  }
  return specs.map((spec, index) => ({
    kind: spec.kind,
    glyph: spec.glyph,
    glyphColour: spec.glyphColour,
    colour: spec.colour,
    block: textBlock({ text: spec.text, font: spec.face, sizePx: style.size * u, minSizePx: style.min * u, maxWidth: caps[index]! }, measure),
  }));
}

/** The chips of a row as pieces, centred on `cx` at `cy` in reading order, riding `ride`. */
function chipPieces(ctx: Ctx, list: readonly Chip[], style: FooterStyle, cx: number, cy: number, width: number, ride: (x: number, y: number) => Track, from: number, prefix: string): Piece[] {
  const { u } = ctx;
  const g = style.glyph * u;
  let cursor = ctx.rtl ? cx + width / 2 : cx - width / 2;
  const step = ctx.rtl ? -1 : 1;
  return list.flatMap((chip) => {
    const line = chip.block.lines[0]!;
    const glyphX = cursor + (step * g) / 2;
    cursor += step * (g + style.glyphGap * u);
    const x1 = ctx.rtl ? cursor - line.width : cursor;
    const at = lineAnchor(line, "start", x1, x1 + line.width);
    cursor += step * (line.width + style.chipGap * u);
    return [
      { id: `${prefix}:${chip.kind}:glyph`, kind: "shape", z: Z.glyph, fromMs: from, toMs: ctx.input.toMs, track: ride(glyphX, cy), path: chip.glyph, fill: { colour: chip.glyphColour } } satisfies Piece,
      blockTextPiece(chip.block, { id: `${prefix}:${chip.kind}`, z: Z.text, fromMs: from, toMs: ctx.input.toMs, text: line.text, fill: chip.colour, anchor: at.anchor, track: ride(at.x, cy + (chip.block.font.capHeight * chip.block.sizePx) / 2), language: ctx.language }),
    ];
  });
}

const rowWidth = (list: readonly Chip[], style: FooterStyle, u: number) =>
  list.reduce((sum, chip, index) => sum + style.glyph * u + style.glyphGap * u + chip.block.width + (index > 0 ? style.chipGap * u : 0), 0);

/** The shared footer as a panel pill under a free-standing layout; null when its chips are all empty. */
function footerItem(ctx: Ctx, kinds: readonly ChipKind[], beat: Beat, gap: number): Item | null {
  const { u } = ctx;
  const style = FOOTER;
  const list = chips(ctx, kinds, style, (style.maxWidth - 2 * style.padX) * u, { text: ctx.ink, muted: ctx.muted });
  if (list.length === 0) return null;
  const inner = rowWidth(list, style, u);
  const width = inner + 2 * style.padX * u;
  const height = style.height * u;
  const cx = ctx.centre.x;
  return {
    height,
    gap,
    draw: (top) => {
      const cy = top + height / 2;
      const ride = (x: number, y: number): Track => ({ x: [[beat.startMs, x]], y: settle(ctx, beat.startMs, y) });
      return pillPieces(ctx, "footer", { cx, cy, width, height }, ctx.panel, chipPieces(ctx, list, style, cx, cy, inner, ride, beat.startMs, "footer"), beat);
    },
  };
}

// ─── Bubbles ────────────────────────────────────────────────────────────────

interface BubbleStyle {
  readonly maxWidth: number;
  /** A fixed width (a broad ribbon), u; otherwise the bubble hugs its text. */
  readonly width?: number;
  readonly padX: number;
  readonly padY: number;
  readonly size: number;
  readonly min: number;
  readonly lines: number;
  readonly lineHeight: number;
  readonly radius: number;
  readonly tailRadius: number;
  /** A pointed tail under the plate (a ribbon), u. */
  readonly tail?: { readonly inset: number; readonly width: number; readonly height: number };
  readonly bold?: boolean;
  /** Fully rounded ends, as a pill. */
  readonly pill?: boolean;
}

interface Bubble {
  readonly slot: number;
  readonly incoming: boolean;
  readonly fill: string;
  readonly ink: string;
  /** Null for the three-dot stand-in of an exchange with no message at all. */
  readonly block: TextBlock | null;
  readonly width: number;
  readonly height: number;
  readonly padX: number;
  readonly radius: number;
  readonly tailRadius: number;
  readonly tail: { readonly inset: number; readonly width: number; readonly height: number } | null;
}

interface Palette {
  readonly incoming: { readonly fill: string; readonly ink: string };
  readonly outgoing: { readonly fill: string; readonly ink: string };
}

const freePalette = (ctx: Ctx): Palette => ({ incoming: { fill: ctx.panel, ink: ctx.ink }, outgoing: { fill: ctx.accent, ink: ctx.accentInk } });
const cardPalette = (ctx: Ctx): Palette => ({ incoming: { fill: neutralTrack(ctx.panel, ctx.ink, 0.08), ink: ctx.ink }, outgoing: { fill: ctx.accent, ink: ctx.accentInk } });

/** The bubbles of the four slots (empty slots collapse); a three-dot stand-in when every slot is empty. */
function layoutBubbles(ctx: Ctx, style: BubbleStyle, palette: Palette, slots: readonly number[] = [0, 1, 2, 3]): Bubble[] {
  const { u, measure, faces } = ctx;
  const inner = (style.width ?? style.maxWidth) * u - 2 * style.padX * u;
  const out: Bubble[] = [];
  for (const slot of slots) {
    const text = ctx.messages[slot] ?? "";
    if (text.trim() === "") continue;
    const incoming = slot % 2 === 0;
    const colours = incoming ? palette.incoming : palette.outgoing;
    const block = wholeWordBlock({ text, font: style.bold ? faces.messageBold : faces.message, sizePx: style.size * u, minSizePx: style.min * u, maxWidth: inner, maxLines: style.lines, lineHeight: style.lineHeight }, measure);
    if (block.lines.length === 0) continue;
    const height = block.height + 2 * style.padY * u;
    const width = style.width !== undefined ? style.width * u : block.width + 2 * style.padX * u;
    const radius = style.pill ? Math.min(height / 2, 46 * u) : style.radius * u;
    out.push({ slot, incoming, ...colours, block, width: Math.max(width, height), height, padX: style.padX * u, radius, tailRadius: style.tailRadius * u, tail: style.tail ? { inset: style.tail.inset * u, width: style.tail.width * u, height: style.tail.height * u } : null });
  }
  if (out.length === 0 && slots.includes(0) && ctx.messages.every((text) => text.trim() === "")) {
    const height = 84 * u;
    out.push({ slot: 0, incoming: true, ...palette.incoming, block: null, width: 160 * u, height, padX: 0, radius: Math.min(height / 2, style.radius * u), tailRadius: style.tailRadius * u, tail: style.tail ? { inset: style.tail.inset * u, width: style.tail.width * u, height: style.tail.height * u } : null });
  }
  return out;
}

/** Where a bubble rests: its centre, which side its tail is on, and the tail corner it pops from. */
interface Placed {
  readonly bubble: Bubble;
  readonly cx: number;
  readonly cy: number;
  readonly left: boolean;
  readonly pivot: { readonly x: number; readonly y: number };
}

function place(ctx: Ctx, bubble: Bubble, top: number, x1: number, x2: number): Placed {
  // Incoming on the reading start, replies on the reading end.
  const left = bubble.incoming !== ctx.rtl;
  const cx = left ? x1 + bubble.width / 2 : x2 - bubble.width / 2;
  const cy = top + bubble.height / 2;
  return { bubble, cx, cy, left, pivot: { x: left ? cx - bubble.width / 2 : cx + bubble.width / 2, y: cy + bubble.height / 2 } };
}

/** The bubble's outline about its centre. */
function bubblePath(at: Placed): PathCmd[] {
  const b = at.bubble;
  if (b.tail) return panelPath(b.width, b.height, b.radius, { side: at.left ? "bottom-left" : "bottom-right", ...b.tail });
  return chatBubblePath(b.width, b.height, b.radius, b.tailRadius, at.left ? "left" : "right");
}

/** How a bubble moves. Its text rides the same x and y; `scale` and `opacity` are the bubble's alone. */
interface Anim {
  readonly from: number;
  readonly x?: (rest: number) => Frames;
  readonly y: (rest: number) => Frames;
  readonly scale?: Frames;
  readonly opacity?: Frames;
  /** A canvas clip on the bubble, its backing and its text. */
  readonly clip?: Clip;
  /** The text fades in turn over these; null: it is always opaque (revealed and removed by `clip`). */
  readonly textFade: { readonly in: Beat; readonly out: Beat } | null;
  readonly textFrom: number;
}

const textAfter = (arrive: Beat): Beat => ({ startMs: arrive.startMs + arrive.durMs * 0.55, durMs: Math.max(1, arrive.durMs * 0.45) });

/** Pops opaque from its tail corner; text fades on once it stands; out: text, then the bubble shrinks and fades. */
function popAnim(ctx: Ctx, arrive: Beat, y?: (rest: number) => Frames): Anim {
  const so = ctx.shapeOut;
  const text = textAfter(arrive);
  return {
    from: arrive.startMs,
    y: y ?? ((rest) => settle(ctx, arrive.startMs, rest)),
    scale: [[arrive.startMs, 0], [end(arrive), 1, "outBack"], [so.startMs, 1], [end(so), 0.9, "in"]],
    opacity: shapeFade(ctx),
    textFade: { in: text, out: ctx.textOut },
    textFrom: text.startMs,
  };
}

/** The arrival of a moving bubble: its move takes this share; its text fades on the settled bubble in the rest. */
const MOVE_SHARE = 0.65;
/** A moving bubble's arrival, ms: room for its move and its text inside the one slot the schedule budgets. */
const MOVE_ARRIVE_MS = 420;

/**
 * Comes in from an offset (alone over empty space, so it may fade); text fades on once it stands. Move and
 * text both fit inside `arrive`, the beat the schedule budgets, so the last message settles by the intro's end.
 */
function moveAnim(ctx: Ctx, arrive: Beat, offset: { dx?: number; dy?: number }): Anim {
  const enter = { startMs: arrive.startMs, durMs: arrive.durMs * MOVE_SHARE };
  const text = { startMs: end(enter), durMs: Math.max(1, end(arrive) - end(enter)) };
  const fadeIn = { startMs: enter.startMs, durMs: enter.durMs * 0.55 };
  return {
    from: enter.startMs,
    ...(offset.dx ? { x: (rest: number): Frames => [[enter.startMs, rest + offset.dx!], [end(enter), rest, "outQuint"]] } : {}),
    y: (rest) => (offset.dy ? [[enter.startMs, rest + offset.dy], [end(enter), rest, "outQuint"], [ctx.textOut.startMs, rest], [end(ctx.shapeOut), rest + ctx.sink, "in"]] : settle(ctx, enter.startMs, rest)),
    opacity: fadeFrames(fadeIn, ctx.shapeOut),
    textFade: { in: text, out: ctx.textOut },
    textFrom: text.startMs,
  };
}

/** A clip that grows from `side` of `box` over `enter` and retracts back to it over `exit`. */
function sideClip(box: { x1: number; y1: number; x2: number; y2: number }, side: "left" | "right" | "top" | "bottom", enter: Beat, exit: Beat, ease: Ease = "outQuint"): Clip {
  const s = enter.startMs;
  const grow = (from: number, to: number): Frames => [[s, from], [end(enter), to, ease], [exit.startMs, to], [end(exit), from, "in"]];
  switch (side) {
    case "left": return { x1: [[s, box.x1]], y1: [[s, box.y1]], x2: grow(box.x1, box.x2), y2: [[s, box.y2]] };
    case "right": return { x1: grow(box.x2, box.x1), y1: [[s, box.y1]], x2: [[s, box.x2]], y2: [[s, box.y2]] };
    case "top": return { x1: [[s, box.x1]], y1: [[s, box.y1]], x2: [[s, box.x2]], y2: grow(box.y1, box.y2) };
    case "bottom": return { x1: [[s, box.x1]], y1: grow(box.y2, box.y1), x2: [[s, box.x2]], y2: [[s, box.y2]] };
  }
}

/** A placed bubble's rest bounds (tail and an offset backing included), grown by a hair. */
function bubbleBox(ctx: Ctx, at: Placed, backing = 0) {
  const b = at.bubble;
  const pad = 2 * ctx.u;
  return { x1: at.cx - b.width / 2 - pad, y1: at.cy - b.height / 2 - pad, x2: at.cx + b.width / 2 + backing + pad, y2: at.cy + b.height / 2 + (b.tail?.height ?? 0) + backing + pad };
}

function bubblePieces(ctx: Ctx, id: string, at: Placed, anim: Anim, backing?: { readonly offset: number; readonly fill: string }): Piece[] {
  const { u, input } = ctx;
  const b = at.bubble;
  const path = bubblePath(at);
  const origin = originFor(at.pivot, { x: at.cx, y: at.cy });
  const clip = anim.clip ? { clip: anim.clip } : {};
  const track: Track = {
    x: anim.x ? anim.x(at.pivot.x) : [[anim.from, at.pivot.x]],
    y: anim.y(at.pivot.y),
    ...(anim.scale ? { sx: anim.scale, sy: anim.scale } : {}),
    ...(anim.opacity ? { o: anim.opacity } : {}),
  };
  const pieces: Piece[] = [];
  if (backing) pieces.push({ id: `${id}:backing`, kind: "shape", z: Z.backing, fromMs: anim.from, toMs: input.toMs, track, origin, path: translate(path, backing.offset, backing.offset), fill: { colour: backing.fill }, ...clip });
  pieces.push({ id, kind: "shape", z: Z.bubble, fromMs: anim.from, toMs: input.toMs, track, origin, path, fill: { colour: b.fill }, ...clip });
  const ride = (x: number, y: number): Track => ({ x: anim.x ? anim.x(x) : [[anim.textFrom, x]], y: anim.y(y) });
  const content: Piece[] = [];
  if (b.block) {
    const top = at.cy - b.height / 2 + (b.height - b.block.height) / 2;
    const x1 = at.cx - b.width / 2 + b.padX;
    const x2 = at.cx + b.width / 2 - b.padX;
    b.block.lines.forEach((line, index) => {
      const anchor = lineAnchor(line, "start", x1, x2);
      content.push({ ...blockTextPiece(b.block!, { id: `${id}:${index}`, z: Z.text, fromMs: anim.textFrom, toMs: input.toMs, text: line.text, fill: b.ink, anchor: anchor.anchor, track: ride(anchor.x, top + line.baseline), language: ctx.language }), ...clip });
    });
  } else {
    const dots = [-1, 0, 1].flatMap((k) => translate(dotPath(8 * u), k * 26 * u, 0));
    content.push({ id: `${id}:dots`, kind: "shape", z: Z.text, fromMs: anim.textFrom, toMs: input.toMs, track: ride(at.cx, at.cy), path: dots, fill: { colour: mutedText(b.ink, b.fill, 0.45) }, ...clip });
  }
  pieces.push(...(anim.textFade ? inTurn(content, anim.textFade.in, anim.textFade.out) : content));
  return pieces;
}

const TYPING = { width: 118, height: 70 } as const;

/** A typing bubble with three hopping dots on a side (`edge` is its outer x), bottom at `bottom`, for `typing`. */
function typingPieces(ctx: Ctx, id: string, side: { readonly left: boolean; readonly edge: number; readonly bottom: number }, fill: string, ink: string, radius: number, typing: Beat, size = 1): Piece[] {
  const { u } = ctx;
  const width = TYPING.width * size * u;
  const height = TYPING.height * size * u;
  const cx = side.left ? side.edge + width / 2 : side.edge - width / 2;
  const cy = side.bottom - height / 2;
  const pivot = { x: side.edge, y: side.bottom };
  const popMs = Math.min(160, typing.durMs * 0.35);
  const scale: Frames = [[typing.startMs, 0], [typing.startMs + popMs, 1, "outBack"]];
  return [
    {
      id,
      kind: "shape",
      z: Z.bubble,
      fromMs: typing.startMs,
      toMs: end(typing),
      track: { x: [[typing.startMs, pivot.x]], y: [[typing.startMs, pivot.y]], sx: scale, sy: scale },
      origin: originFor(pivot, { x: cx, y: cy }),
      path: chatBubblePath(width, height, Math.min(radius, height / 2), 8 * u, side.left ? "left" : "right"),
      fill: { colour: fill },
    },
    ...typingDots({ id: `${id}:dot`, z: Z.text, x: cx - 22 * size * u, y: cy, startMs: typing.startMs + popMs, endMs: end(typing), radius: 7 * size * u, spacing: 22 * size * u, bounce: 6 * size * u, colour: ink }),
  ];
}

/** The message window inside the intro (fractions), shared by the free-standing layouts. */
const messageWindow = (ctx: Ctx, from: number, to: number) => ({ startMs: introAt(ctx.ph, from), endMs: introAt(ctx.ph, to) });

/** The first candidate style whose column fits the budget (else the last). */
function fitColumn<T>(candidates: readonly T[], build: (candidate: T) => Item[], u: number): Item[] {
  let items: Item[] = [];
  for (const candidate of candidates) {
    items = build(candidate);
    if (columnHeight(items) <= COLUMN_BUDGET * u) break;
  }
  return items;
}

/** A bubble style and its tighter variants: two lines, then smaller type. */
const ladderOf = (style: BubbleStyle): BubbleStyle[] => [style, { ...style, lines: 2 }, { ...style, lines: 2, size: style.min, min: style.min * 0.9, padY: style.padY * 0.8 }];

const FREE: BubbleStyle = { maxWidth: 600, padX: 28, padY: 20, size: 36, min: 30, lines: 3, lineHeight: 1.24, radius: 32, tailRadius: 8 };
const COLUMN_X = (ctx: Ctx) => ({ x1: ctx.centre.x - (COLUMN_WIDTH / 2) * ctx.u, x2: ctx.centre.x + (COLUMN_WIDTH / 2) * ctx.u });

const finish = (ctx: Ctx, pieces: Piece[]): GraphicBuildResult => ({ pieces, box: restBox(pieces, ctx.measure, ctx.ph, ctx.centre) });

// ─── Message ladder ─────────────────────────────────────────────────────────

/** Alternating bubbles arrive from their speakers' sides; each pushes the stack up by its height. */
function messageLadder(input: GraphicBuildInput): GraphicBuildResult {
  const ctx = context(input, false);
  const { u } = ctx;
  const { x1, x2 } = COLUMN_X(ctx);
  const gap = 16 * u;
  const items = fitColumn(ladderOf(FREE), (style) => {
    const bubbles = layoutBubbles(ctx, style, freePalette(ctx));
    const schedule = messageSchedule(messageWindow(ctx, 0.1, 0.86), bubbles.length, { ...MESSAGES, typed: (index) => !bubbles[index]!.incoming });
    const stackHeight = bubbles.reduce((sum, b) => sum + b.height, 0) + gap * (bubbles.length - 1);
    const pushes = schedule.map((beat, index) => {
      const startMs = beat.typing?.startMs ?? beat.arrive.startMs;
      const durMs = Math.min(220, (beat.typing?.durMs ?? beat.arrive.durMs) * 0.5);
      return { startMs, durMs, by: bubbles[index]!.height + gap };
    });
    const stack: Item = {
      height: stackHeight,
      gap: 24 * u,
      draw: (top) => {
        const bottom = top + stackHeight;
        let cursor = top;
        return bubbles.flatMap((bubble, index) => {
          const at = place(ctx, bubble, cursor, x1, x2);
          cursor += bubble.height + gap;
          const later = pushes.slice(index + 1);
          const { arrive, typing } = schedule[index]!;
          // Starts as low as the later messages' heights, rising by each as it arrives.
          const y = (rest: number): Frames => {
            let current = rest + later.reduce((sum, push) => sum + push.by, 0);
            const frames: [number, number, Ease?][] = [[arrive.startMs, current]];
            for (const push of later) {
              frames.push([push.startMs, current], [push.startMs + push.durMs, current - push.by, "outQuint"]);
              current -= push.by;
            }
            frames.push([ctx.textOut.startMs, current], [end(ctx.shapeOut), current + ctx.sink, "in"]);
            return frames;
          };
          const pieces = bubblePieces(ctx, `message:${bubble.slot}`, at, popAnim(ctx, arrive, y));
          if (typing) {
            // A beat after the push starts, so the bubble above has cleared the slot.
            const delay = Math.min(80, typing.durMs * 0.15);
            pieces.push(...typingPieces(ctx, `typing:${bubble.slot}`, { left: at.left, edge: at.pivot.x, bottom }, bubble.fill, mutedText(bubble.ink, bubble.fill, 0.35), bubble.radius, { startMs: typing.startMs + delay, durMs: typing.durMs - delay }));
          }
          return pieces;
        });
      },
    };
    return [headerItem(ctx, introSpan(ctx.ph, 0, 0.16)), stack, footerItem(ctx, ["attachment", "voice", "status"], introSpan(ctx.ph, 0.84, 1), 24 * u)].filter((item): item is Item => item !== null);
  }, u);
  return finish(ctx, drawColumn(items, ctx.centre.y));
}

// ─── Voice reply capsule ────────────────────────────────────────────────────

const CAPSULE = { width: 640, height: 108, disc: 78, inset: 15, bar: 7, barGap: 7, wave: 52, size: 28, min: 22, gap: 22 } as const;
const COMPACT: BubbleStyle = { maxWidth: 560, padX: 24, padY: 16, size: 32, min: 28, lines: 2, lineHeight: 1.22, radius: 28, tailRadius: 8 };

/** The voice reply: a capsule that opens from its play disc around fixed waveform bars and the duration. */
function capsuleItem(ctx: Ctx, enter: { disc: Beat; open: Beat }, gap: number): Item {
  const { u, measure, faces, input } = ctx;
  const C = CAPSULE;
  const width = C.width * u;
  const height = C.height * u;
  const duration = textBlock({ text: ctx.duration, font: faces.bodyBold, sizePx: C.size * u, minSizePx: C.min * u, maxWidth: 130 * u }, measure);
  const line = duration.lines[0];
  return {
    height,
    gap,
    draw: (top) => {
      const { x1, x2 } = COLUMN_X(ctx);
      // A reply: on the reading end.
      const right = ctx.rtl ? x1 + width : x2;
      const left = right - width;
      const cy = top + height / 2;
      const discR = (C.disc / 2) * u;
      const discX = ctx.rtl ? right - C.inset * u - discR : left + C.inset * u + discR;
      const capsule = { x1: left - 2 * u, y1: top - 2 * u, x2: right + 2 * u, y2: top + height + 2 * u };
      const retract = outroSpan(ctx.ph, 0, 0.6);
      const clip = sideClip(ctx.rtl ? { ...capsule, x2: discX } : { ...capsule, x1: discX }, ctx.rtl ? "right" : "left", enter.open, retract);
      // The clip opens from the disc's centre: grow the whole capsule from there.
      const openClip: Clip = ctx.rtl ? { ...clip, x2: [[enter.open.startMs, capsule.x2]] } : { ...clip, x1: [[enter.open.startMs, capsule.x1]] };
      const fixedClip = (piece: Piece): Piece => ({ ...piece, clip: openClip });
      const still = (x: number, y: number): Track => ({ x: [[enter.open.startMs, x]], y: [[enter.open.startMs, y]] });
      const pieces: Piece[] = [];
      pieces.push(fixedClip({ id: "capsule", kind: "shape", z: Z.bubble, fromMs: enter.open.startMs, toMs: end(retract), track: still(left + width / 2, cy), path: chatBubblePath(width, height, height / 2, 10 * u, ctx.rtl ? "left" : "right"), fill: { colour: ctx.accent } }));
      const durationRoom = line ? line.width + 22 * u : 0;
      const waveX1 = ctx.rtl ? left + C.inset * u + durationRoom + 8 * u : discX + discR + 20 * u;
      const waveX2 = ctx.rtl ? discX - discR - 20 * u : right - C.inset * u - durationRoom - 8 * u;
      const waveWidth = Math.max(40 * u, waveX2 - waveX1);
      pieces.push(fixedClip({ id: "capsule:wave", kind: "shape", z: Z.glyph, fromMs: enter.open.startMs, toMs: end(retract), track: still((waveX1 + waveX2) / 2, cy), path: waveformPath(waveWidth, C.wave * u, C.bar * u, C.barGap * u), fill: { colour: ctx.accentInk } }));
      if (line) {
        const tx1 = ctx.rtl ? left + (C.inset + 10) * u : right - (C.inset + 10) * u - line.width;
        const at = lineAnchor(line, "start", tx1, tx1 + line.width);
        pieces.push(fixedClip(blockTextPiece(duration, { id: "capsule:duration", z: Z.text, fromMs: enter.open.startMs, toMs: end(retract), text: line.text, fill: ctx.accentInk, anchor: at.anchor, track: still(at.x, cy + (duration.font.capHeight * duration.sizePx) / 2), language: ctx.language })));
      }
      // The play disc pops first and leaves last, its triangle riding its scale.
      const discOut = outroSpan(ctx.ph, 0.5, 0.9);
      const scale: Frames = [[enter.disc.startMs, 0], [end(enter.disc), 1, "outBack"], [discOut.startMs, 1], [end(discOut), 0, "in"]];
      const discTrack: Track = { x: [[enter.disc.startMs, discX]], y: [[enter.disc.startMs, cy]], sx: scale, sy: scale };
      pieces.push({ id: "capsule:disc", kind: "shape", z: Z.glyph, fromMs: enter.disc.startMs, toMs: input.toMs, track: discTrack, path: ellipsePath(0, 0, discR, discR), fill: { colour: ctx.panel } });
      pieces.push({ id: "capsule:play", kind: "shape", z: Z.mark, fromMs: enter.disc.startMs, toMs: input.toMs, track: discTrack, path: translate(actionGlyph("play", discR * 0.95), discR * 0.06, 0), fill: { colour: ctx.accent } });
      return pieces;
    },
  };
}

function voiceReplyCapsule(input: GraphicBuildInput): GraphicBuildResult {
  const ctx = context(input, false);
  const { u } = ctx;
  const { x1, x2 } = COLUMN_X(ctx);
  const gap = 14 * u;
  const capsule = capsuleItem(ctx, { disc: introSpan(ctx.ph, 0.06, 0.24), open: introSpan(ctx.ph, 0.16, 0.42) }, CAPSULE.gap * u);
  const items = fitColumn(ladderOf(COMPACT), (style) => {
    const bubbles = layoutBubbles(ctx, style, freePalette(ctx));
    const schedule = messageSchedule(messageWindow(ctx, 0.4, 0.86), bubbles.length, { ...MESSAGES, arriveMs: MOVE_ARRIVE_MS, typed: () => false });
    const stackHeight = bubbles.reduce((sum, b) => sum + b.height, 0) + gap * (bubbles.length - 1);
    const stack: Item = {
      height: stackHeight,
      gap: CAPSULE.gap * u,
      draw: (top) => {
        let cursor = top;
        return bubbles.flatMap((bubble, index) => {
          const at = place(ctx, bubble, cursor, x1, x2);
          cursor += bubble.height + gap;
          // Context slides in from its speaker's side.
          const dx = (at.left ? -1 : 1) * 40 * u;
          return bubblePieces(ctx, `message:${bubble.slot}`, at, moveAnim(ctx, schedule[index]!.arrive, { dx }));
        });
      },
    };
    return [headerItem(ctx, introSpan(ctx.ph, 0, 0.16)), capsule, stack, footerItem(ctx, ["attachment", "status"], introSpan(ctx.ph, 0.84, 1), 24 * u)].filter((item): item is Item => item !== null);
  }, u);
  return finish(ctx, drawColumn(items, ctx.centre.y));
}

// ─── Prompt and answer pair ─────────────────────────────────────────────────

const PILL: BubbleStyle = { maxWidth: 650, padX: 30, padY: 20, size: 36, min: 30, lines: 3, lineHeight: 1.22, radius: 40, tailRadius: 10, pill: true };
const BADGE = { size: 52, gap: 12 } as const;

/** Question and answer pills on opposing sides, a badge beside each; each answer follows a short typing pause. */
function promptAndAnswerPair(input: GraphicBuildInput): GraphicBuildResult {
  const ctx = context(input, false);
  const { u, measure, faces } = ctx;
  const { x1, x2 } = COLUMN_X(ctx);
  const badge = BADGE.size * u;
  const inner = { x1: x1 + badge + BADGE.gap * u, x2: x2 - badge - BADGE.gap * u };
  const question = textBlock({ text: "?", font: faces.messageBold, sizePx: 32 * u, maxWidth: badge }, measure);
  const items = fitColumn(ladderOf(PILL), (style) => {
    const bubbles = layoutBubbles(ctx, style, freePalette(ctx));
    const schedule = messageSchedule(messageWindow(ctx, 0.1, 0.86), bubbles.length, { ...MESSAGES, arriveMs: MOVE_ARRIVE_MS, typed: (index) => !bubbles[index]!.incoming });
    // Pairs: a question and its answer sit close; the second pair stands apart.
    const gaps = bubbles.map((bubble, index) => (index === 0 ? 0 : bubble.incoming ? 34 * u : 14 * u));
    const stackHeight = bubbles.reduce((sum, b, index) => sum + b.height + gaps[index]!, 0);
    const stack: Item = {
      height: stackHeight,
      gap: 24 * u,
      draw: (top) => {
        let cursor = top;
        return bubbles.flatMap((bubble, index) => {
          cursor += gaps[index]!;
          const at = place(ctx, bubble, cursor, inner.x1, inner.x2);
          cursor += bubble.height;
          const { arrive, typing } = schedule[index]!;
          const pieces: Piece[] = [];
          // The badge sits outside the pill's outer end, centred on its first line.
          const badgeX = at.left ? at.cx - bubble.width / 2 - BADGE.gap * u - badge / 2 : at.cx + bubble.width / 2 + BADGE.gap * u + badge / 2;
          const badgeY = at.cy - bubble.height / 2 + Math.min(bubble.height, 84 * u) / 2;
          let anim: Anim;
          if (bubble.incoming) {
            anim = moveAnim(ctx, arrive, { dx: (at.left ? -1 : 1) * 48 * u });
          } else {
            anim = popAnim(ctx, arrive);
            if (typing) pieces.push(...typingPieces(ctx, `typing:${bubble.slot}`, { left: at.left, edge: at.pivot.x, bottom: at.cy - bubble.height / 2 + TYPING.height * u }, bubble.fill, mutedText(bubble.ink, bubble.fill, 0.35), bubble.radius, typing));
          }
          pieces.push(...bubblePieces(ctx, `message:${bubble.slot}`, at, anim));
          // The badge pops (opaque) with its pill and shrinks away with it; its mark rides the same scale.
          // (Gone to nothing a little before the end: an opaque shrink has no fade to finish it.)
          const so = { startMs: ctx.shapeOut.startMs, durMs: ctx.shapeOut.durMs * 0.85 };
          const scale: Frames = [[arrive.startMs, 0], [end(arrive), 1, "outBack"], [so.startMs, 1], [end(so), 0, "in"]];
          const ride: Track = { x: [[arrive.startMs, badgeX]], y: [[arrive.startMs, badgeY]], sx: scale, sy: scale };
          const disc = bubble.incoming ? ctx.ink : ctx.secondary;
          const mark = contrastText(disc, ctx.ink, ctx.panel);
          pieces.push({ id: `badge:${bubble.slot}`, kind: "shape", z: Z.glyph, fromMs: arrive.startMs, toMs: input.toMs, track: ride, path: ellipsePath(0, 0, badge / 2, badge / 2), fill: { colour: disc } });
          const qLine = question.lines[0];
          if (bubble.incoming && qLine) {
            pieces.push(blockTextPiece(question, { id: `badge:${bubble.slot}:mark`, z: Z.mark, fromMs: arrive.startMs, toMs: input.toMs, text: qLine.text, fill: mark, anchor: "baseline-center", track: ride, origin: { dx: 0, dy: -(question.font.capHeight * question.sizePx) / 2 }, language: ctx.language }));
          } else {
            pieces.push({ id: `badge:${bubble.slot}:mark`, kind: "shape", z: Z.mark, fromMs: arrive.startMs, toMs: input.toMs, track: ride, path: sparkPath(badge * 0.56), fill: { colour: mark } });
          }
          return pieces;
        });
      },
    };
    return [headerItem(ctx, introSpan(ctx.ph, 0, 0.16)), stack, footerItem(ctx, ["attachment", "voice", "status"], introSpan(ctx.ph, 0.84, 1), 24 * u)].filter((item): item is Item => item !== null);
  }, u);
  return finish(ctx, drawColumn(items, ctx.centre.y));
}

// ─── Document message ───────────────────────────────────────────────────────

const DOC = { width: 600, page: 84, padX: 24, padY: 22, gap: 20, size: 32, min: 26 } as const;

/** The attachment as a file-shaped reply bubble: a page glyph and the attachment title. */
function documentItem(ctx: Ctx, enter: { bubble: Beat; page: Beat; title: Beat }, gap: number): Item {
  const { u, measure, faces, input } = ctx;
  const D = DOC;
  const page = D.page * u;
  const block = wholeWordBlock({ text: ctx.attachment, font: faces.messageBold, sizePx: D.size * u, minSizePx: D.min * u, maxWidth: (D.width - 2 * D.padX - D.gap) * u - page * 0.76, maxLines: 2, lineHeight: 1.2 }, measure);
  const textWidth = block.lines.length > 0 ? block.width + D.gap * u : 0;
  const width = Math.max(textWidth > 0 ? 260 * u : 0, page * 0.76 + textWidth + 2 * D.padX * u);
  const height = Math.max(page, block.height) + 2 * D.padY * u;
  return {
    height,
    gap,
    draw: (top) => {
      const { x1, x2 } = COLUMN_X(ctx);
      const placed = place(ctx, { slot: -1, incoming: false, fill: ctx.accent, ink: ctx.accentInk, block: null, width, height, padX: D.padX * u, radius: 30 * u, tailRadius: 8 * u, tail: null }, top, x1, x2);
      const pieces: Piece[] = [];
      const anim = moveAnim(ctx, enter.bubble, { dx: (placed.left ? -1 : 1) * 60 * u });
      const path = bubblePath(placed);
      pieces.push({ id: "document", kind: "shape", z: Z.bubble, fromMs: enter.bubble.startMs, toMs: input.toMs, track: { x: anim.x!(placed.cx), y: anim.y(placed.cy), o: anim.opacity! }, path, fill: { colour: ctx.accent } });
      // The page pops opaque at the reading start (its fold and lines ride its scale) once the bubble stands.
      const px = ctx.rtl ? placed.cx + width / 2 - D.padX * u - page * 0.38 : placed.cx - width / 2 + D.padX * u + page * 0.38;
      const scale: Frames = [[enter.page.startMs, 0], [end(enter.page), 1, "outBack"]];
      const pageTrack: Track = { x: [[enter.page.startMs, px]], y: settle(ctx, enter.page.startMs, placed.cy), sx: scale, sy: scale };
      // Out: the fold and lines first, then the page, all while the bubble under them stands opaque.
      const mid = ctx.textOut.startMs + ctx.textOut.durMs / 2;
      pieces.push({ id: "document:page", kind: "shape", z: Z.glyph, fromMs: enter.page.startMs, toMs: input.toMs, track: { ...pageTrack, o: [[mid, 1], [end(ctx.textOut), 0]] }, path: pagePath(page), fill: { colour: ctx.panel } });
      const detailTrack: Track = { ...pageTrack, o: [[ctx.textOut.startMs, 1], [mid, 0]] };
      pieces.push({ id: "document:fold", kind: "shape", z: Z.mark, fromMs: enter.page.startMs, toMs: input.toMs, track: detailTrack, path: foldPath(page), fill: { colour: neutralTrack(ctx.panel, ctx.ink, 0.22) } });
      pieces.push({ id: "document:lines", kind: "shape", z: Z.mark, fromMs: enter.page.startMs, toMs: input.toMs, track: detailTrack, path: pageLinesPath(page), fill: { colour: ctx.secondary } });
      const tx1 = ctx.rtl ? px - page * 0.38 - D.gap * u - block.width : px + page * 0.38 + D.gap * u;
      const textTop = placed.cy - block.height / 2;
      const ride = (x: number, y: number): Track => ({ x: [[enter.title.startMs, x]], y: settle(ctx, enter.title.startMs, y) });
      pieces.push(...inTurn(block.lines.map((line, index) => {
        const at = lineAnchor(line, "start", tx1, tx1 + block.width);
        return blockTextPiece(block, { id: `document:title:${index}`, z: Z.text, fromMs: enter.title.startMs, toMs: input.toMs, text: line.text, fill: ctx.accentInk, anchor: at.anchor, track: ride(at.x, textTop + line.baseline), language: ctx.language });
      }), enter.title, ctx.textOut));
      return pieces;
    },
  };
}

function documentMessage(input: GraphicBuildInput): GraphicBuildResult {
  const ctx = context(input, false);
  const { u } = ctx;
  const { x1, x2 } = COLUMN_X(ctx);
  const gap = 16 * u;
  const doc = documentItem(ctx, { bubble: introSpan(ctx.ph, 0.04, 0.26), page: introSpan(ctx.ph, 0.2, 0.36), title: introSpan(ctx.ph, 0.28, 0.42) }, gap);
  const items = fitColumn(ladderOf(FREE), (style) => {
    const above = layoutBubbles(ctx, style, freePalette(ctx), [0, 1]);
    const below = layoutBubbles(ctx, style, freePalette(ctx), [2, 3]);
    const order = [...above, ...below];
    const schedule = messageSchedule(messageWindow(ctx, 0.42, 0.86), order.length, { ...MESSAGES, typed: () => false });
    const group = (bubbles: Bubble[], offset: number, gapBefore: number): Item | null => {
      if (bubbles.length === 0) return null;
      const height = bubbles.reduce((sum, b) => sum + b.height, 0) + gap * (bubbles.length - 1);
      return {
        height,
        gap: gapBefore,
        draw: (top) => {
          let cursor = top;
          return bubbles.flatMap((bubble, index) => {
            const at = place(ctx, bubble, cursor, x1, x2);
            cursor += bubble.height + gap;
            return bubblePieces(ctx, `message:${bubble.slot}`, at, popAnim(ctx, schedule[offset + index]!.arrive));
          });
        },
      };
    };
    return [
      headerItem(ctx, introSpan(ctx.ph, 0, 0.16)),
      group(above, 0, 24 * u),
      { ...doc, gap: above.length > 0 ? gap : 24 * u },
      group(below, above.length, gap),
      footerItem(ctx, ["voice", "status"], introSpan(ctx.ph, 0.84, 1), 24 * u),
    ].filter((item): item is Item => item !== null);
  }, u);
  return finish(ctx, drawColumn(items, ctx.centre.y));
}

// ─── Typing to answer ───────────────────────────────────────────────────────

/** Typing dots open the answer; the other rows reveal with alternating vertical masks. */
function typingToAnswer(input: GraphicBuildInput): GraphicBuildResult {
  const ctx = context(input, false);
  const { u } = ctx;
  const { x1, x2 } = COLUMN_X(ctx);
  const gap = 16 * u;
  const items = fitColumn(ladderOf(FREE), (style) => {
    const bubbles = layoutBubbles(ctx, style, freePalette(ctx));
    // The first reply is the answer the typing dots open; with none, the first message is.
    const answer = Math.max(0, bubbles.findIndex((bubble) => !bubble.incoming));
    const schedule = messageSchedule(messageWindow(ctx, 0.1, 0.86), bubbles.length, { ...MESSAGES, typingMs: 620, typed: (index) => index === answer });
    const stackHeight = bubbles.reduce((sum, b) => sum + b.height, 0) + gap * (bubbles.length - 1);
    const stack: Item = {
      height: stackHeight,
      gap: 24 * u,
      draw: (top) => {
        let cursor = top;
        let masks = 0;
        return bubbles.flatMap((bubble, index) => {
          const at = place(ctx, bubble, cursor, x1, x2);
          cursor += bubble.height + gap;
          const { arrive, typing } = schedule[index]!;
          const box = bubbleBox(ctx, at);
          // Every row leaves the way the masks work: wiped up from its foot.
          const exit = outroSpan(ctx.ph, 0.1, 0.9);
          if (index === answer) {
            const pieces: Piece[] = [];
            if (typing) pieces.push(...typingPieces(ctx, `typing:${bubble.slot}`, { left: at.left, edge: at.pivot.x, bottom: at.cy - bubble.height / 2 + Math.min(bubble.height, TYPING.height * u) }, bubble.fill, mutedText(bubble.ink, bubble.fill, 0.35), bubble.radius, typing));
            const text = textAfter(arrive);
            // It pops from its tail like a reply, then leaves wiped up with the other rows.
            const clip: Clip = { x1: [[arrive.startMs, box.x1]], x2: [[arrive.startMs, box.x2]], y1: [[arrive.startMs, box.y1]], y2: [[exit.startMs, box.y2], [end(exit), box.y1, "in"]] };
            pieces.push(...bubblePieces(ctx, `message:${bubble.slot}`, at, { from: arrive.startMs, y: (rest) => [[arrive.startMs, rest]], scale: [[arrive.startMs, 0], [end(arrive), 1, "outBack"]], clip, textFade: { in: text, out: { startMs: end(exit), durMs: Math.max(1, input.toMs - end(exit)) } }, textFrom: text.startMs }));
            return pieces;
          }
          const side = masks++ % 2 === 0 ? "top" : "bottom";
          const enter = arrive;
          const clip = sideClip(box, side, enter, exit, "inOut");
          return bubblePieces(ctx, `message:${bubble.slot}`, at, { from: arrive.startMs, y: (rest) => [[arrive.startMs, rest]], clip: side === "top" ? clip : { ...clip, y1: [[arrive.startMs, box.y2], [end(enter), box.y1, "inOut"]], y2: [[exit.startMs, box.y2], [end(exit), box.y1, "in"]] }, textFade: null, textFrom: arrive.startMs });
        });
      },
    };
    return [headerItem(ctx, introSpan(ctx.ph, 0, 0.16)), stack, footerItem(ctx, ["attachment", "voice", "status"], introSpan(ctx.ph, 0.84, 1), 24 * u)].filter((item): item is Item => item !== null);
  }, u);
  return finish(ctx, drawColumn(items, ctx.centre.y));
}

// ─── Phone conversation ─────────────────────────────────────────────────────

const PHONE = { width: 600, height: 880, radius: 82, bezel: 16, notchW: 130, notchH: 30, notchTop: 18, headTop: 66, disc: 60, headGap: 18, name: 30, nameMin: 24, ruleGap: 18, barH: 64, barInset: 24, areaPad: 16 } as const;
const PHONE_BUBBLE: BubbleStyle = { maxWidth: 410, padX: 22, padY: 16, size: 30, min: 26, lines: 3, lineHeight: 1.22, radius: 26, tailRadius: 7 };
const PHONE_FOOTER: FooterStyle = { height: 64, padX: 22, glyph: 22, glyphGap: 8, chipGap: 20, size: 22, min: 17, maxWidth: 520 };

/** A vector phone rises; its header, then four messages pushing up from its input bar, fill the fixed screen. */
function phoneConversation(input: GraphicBuildInput): GraphicBuildResult {
  const ctx = context(input, true);
  const { u, measure, faces, centre, ph } = ctx;
  const P = PHONE;
  const W = P.width * u;
  const H = P.height * u;
  const screen = { x1: centre.x - W / 2 + P.bezel * u, y1: centre.y - H / 2 + P.bezel * u, x2: centre.x + W / 2 - P.bezel * u, y2: centre.y + H / 2 - P.bezel * u };
  const pieces: Piece[] = [];

  // The phone: its body, then the screen on it, rising together; leaving in reverse after its content.
  const rise = introSpan(ph, 0, 0.26);
  const geometry = (rest: { x: number; y: number }): Track => ({ x: [[rise.startMs, rest.x]], y: [[rise.startMs, rest.y + 70 * u], [end(rise), rest.y, "outQuint"], [ctx.cardOut.startMs, rest.y], [end(ctx.cardOut), rest.y + 40 * u, "in"]] });
  const half = (beat: Beat, second: boolean): Beat => ({ startMs: beat.startMs + (second ? beat.durMs / 2 : 0), durMs: beat.durMs / 2 });
  const fadeIn = { startMs: rise.startMs, durMs: rise.durMs * 0.7 };
  pieces.push({ id: "phone", kind: "shape", z: Z.card, fromMs: input.fromMs, toMs: input.toMs, track: { ...geometry(centre), o: fadeFrames(half(fadeIn, false), half(ctx.cardOut, true)) }, path: roundedRectPath(-W / 2, -H / 2, W, H, P.radius * u), fill: { colour: ctx.ink } });
  const sw = screen.x2 - screen.x1;
  const sh = screen.y2 - screen.y1;
  pieces.push({ id: "phone:screen", kind: "shape", z: Z.screen, fromMs: input.fromMs, toMs: input.toMs, track: { ...geometry(centre), o: fadeFrames(half(fadeIn, true), half(ctx.cardOut, false)) }, path: roundedRectPath(-sw / 2, -sh / 2, sw, sh, (P.radius - P.bezel) * u), fill: { colour: ctx.panel } });

  // Fixed screen content: still once the phone stands, gone before it lowers.
  const stand = end(rise);
  const still = (from: number, x: number, y: number): Track => ({ x: [[from, x]], y: [[from, y]] });
  const chrome = introSpan(ph, 0.24, 0.36);
  const notch = { x: centre.x, y: screen.y1 + (P.notchTop + P.notchH / 2) * u };
  pieces.push({ id: "phone:notch", kind: "shape", z: Z.bubble, fromMs: stand, toMs: input.toMs, track: { ...still(stand, notch.x, notch.y), o: fadeFrames(chrome, ctx.shapeOut) }, path: roundedRectPath((-P.notchW / 2) * u, (-P.notchH / 2) * u, P.notchW * u, P.notchH * u, (P.notchH / 2) * u), fill: { colour: ctx.ink } });

  // Header: a contact disc and the title, a rule under them.
  const headY = screen.y1 + (P.headTop + P.disc / 2) * u;
  const discR = (P.disc / 2) * u;
  const discX = ctx.rtl ? screen.x2 - 28 * u - discR : screen.x1 + 28 * u + discR;
  const head = introSpan(ph, 0.28, 0.42);
  const discScale: Frames = [[head.startMs, 0], [end(head), 1, "outBack"], [ctx.shapeOut.startMs, 1], [end(ctx.shapeOut), 0, "in"]];
  const discTrack: Track = { x: [[head.startMs, discX]], y: [[head.startMs, headY]], sx: discScale, sy: discScale };
  pieces.push({ id: "phone:disc", kind: "shape", z: Z.glyph, fromMs: head.startMs, toMs: input.toMs, track: discTrack, path: ellipsePath(0, 0, discR, discR), fill: { colour: ctx.secondary } });
  pieces.push({ id: "phone:disc:mark", kind: "shape", z: Z.mark, fromMs: head.startMs, toMs: input.toMs, track: discTrack, path: icon("comment", discR * 1.05).body, fill: { colour: contrastText(ctx.secondary, ctx.ink, ctx.panel) } });
  const nameRoom = sw - 2 * 28 * u - 2 * discR - P.headGap * u;
  const name = textBlock({ text: ctx.title, font: faces.messageBold, sizePx: P.name * u, minSizePx: P.nameMin * u, maxWidth: nameRoom }, measure);
  const nameLine = name.lines[0];
  if (nameLine) {
    const nx1 = ctx.rtl ? discX - discR - P.headGap * u - nameLine.width : discX + discR + P.headGap * u;
    const at = lineAnchor(nameLine, "start", nx1, nx1 + nameLine.width);
    const nameIn = introSpan(ph, 0.34, 0.46);
    pieces.push(blockTextPiece(name, { id: "phone:title", z: Z.text, fromMs: nameIn.startMs, toMs: input.toMs, text: nameLine.text, fill: ctx.ink, anchor: at.anchor, track: { ...still(nameIn.startMs, at.x, headY + (name.font.capHeight * name.sizePx) / 2), o: fadeFrames(nameIn, ctx.textOut) }, language: ctx.language }));
  }
  const ruleY = headY + discR + P.ruleGap * u;
  const ruleH = 2 * u;
  pieces.push({ id: "phone:rule", kind: "shape", z: Z.bubble, fromMs: stand, toMs: input.toMs, track: { ...still(stand, 0, 0), o: fadeFrames(chrome, ctx.shapeOut) }, path: roundedRectPath(screen.x1, ruleY, sw, ruleH, 0), fill: { colour: neutralTrack(ctx.panel, ctx.ink, 0.12) } });

  // Input bar: the shared footer's chips on a neutral bar at the screen's foot.
  const barW = sw - 2 * P.barInset * u;
  const barH = P.barH * u;
  const barCy = screen.y2 - (P.barInset + P.barH / 2) * u;
  const bar = introSpan(ph, 0.3, 0.42);
  pieces.push({ id: "phone:bar", kind: "shape", z: Z.bubble, fromMs: bar.startMs, toMs: input.toMs, track: { ...still(bar.startMs, centre.x, barCy), o: fadeFrames(bar, ctx.shapeOut) }, path: roundedRectPath(-barW / 2, -barH / 2, barW, barH, barH / 2), fill: { colour: neutralTrack(ctx.panel, ctx.ink, 0.07) } });
  const list = chips(ctx, ["attachment", "voice", "status"], PHONE_FOOTER, barW - 2 * PHONE_FOOTER.padX * u, { text: ctx.ink, muted: ctx.muted });
  const chipsIn = introSpan(ph, 0.86, 1);
  pieces.push(...inTurn(chipPieces(ctx, list, PHONE_FOOTER, centre.x, barCy, rowWidth(list, PHONE_FOOTER, u), (x, y) => still(chipsIn.startMs, x, y), chipsIn.startMs, "footer"), chipsIn, ctx.textOut));

  // Messages, bottom-anchored above the bar: each arrival pushes the stack up by its height.
  const area = { top: ruleY + ruleH + P.areaPad * u, bottom: barCy - barH / 2 - P.areaPad * u };
  const gap = 12 * u;
  const mx = { x1: screen.x1 + 22 * u, x2: screen.x2 - 22 * u };
  const styles = ladderOf(PHONE_BUBBLE);
  let bubbles: Bubble[] = [];
  for (const style of styles) {
    bubbles = layoutBubbles(ctx, style, cardPalette(ctx));
    if (bubbles.reduce((sum, b) => sum + b.height, 0) + gap * (bubbles.length - 1) <= area.bottom - area.top) break;
  }
  const schedule = messageSchedule(messageWindow(ctx, 0.42, 0.86), bubbles.length, { ...MESSAGES, typed: (index) => !bubbles[index]!.incoming });
  const pushes = schedule.map((beat, index) => ({ startMs: beat.typing?.startMs ?? beat.arrive.startMs, durMs: Math.min(220, (beat.typing?.durMs ?? beat.arrive.durMs) * 0.5), by: bubbles[index]!.height + gap }));
  const stackHeight = bubbles.reduce((sum, b) => sum + b.height, 0) + gap * (bubbles.length - 1);
  let cursor = area.bottom - stackHeight;
  bubbles.forEach((bubble, index) => {
    const at = place(ctx, bubble, cursor, mx.x1, mx.x2);
    cursor += bubble.height + gap;
    const later = pushes.slice(index + 1);
    const { arrive, typing } = schedule[index]!;
    const y = (rest: number): Frames => {
      let current = rest + later.reduce((sum, push) => sum + push.by, 0);
      const frames: [number, number, Ease?][] = [[arrive.startMs, current]];
      for (const push of later) {
        frames.push([push.startMs, current], [push.startMs + push.durMs, current - push.by, "outQuint"]);
        current -= push.by;
      }
      return frames;
    };
    // Inside the screen nothing sinks: the bubbles shrink in place before the phone lowers.
    const pop = popAnim(ctx, arrive, y);
    pieces.push(...bubblePieces(ctx, `message:${bubble.slot}`, at, pop));
    if (typing) {
      const delay = Math.min(80, typing.durMs * 0.15);
      pieces.push(...typingPieces(ctx, `typing:${bubble.slot}`, { left: at.left, edge: at.pivot.x, bottom: area.bottom }, bubble.fill, mutedText(bubble.ink, bubble.fill, 0.35), bubble.radius, { startMs: typing.startMs + delay, durMs: typing.durMs - delay }, 0.86));
    }
  });
  return finish(ctx, pieces);
}

// ─── Forwarded excerpt ──────────────────────────────────────────────────────

const FORWARD = { width: 780, padX: 36, padY: 32, radius: 36, badge: 52, badgeGap: 14, label: 26, labelMin: 20, gap: 22, bar: 6, barGap: 22, excerpt: 40, excerptMin: 32, ruleGap: 24 } as const;
const REPLY: BubbleStyle = { maxWidth: 540, padX: 22, padY: 14, size: 30, min: 26, lines: 2, lineHeight: 1.22, radius: 26, tailRadius: 7 };
const CARD_FOOTER: FooterStyle = { height: 40, padX: 0, glyph: 24, glyphGap: 9, chipGap: 24, size: 24, min: 19, maxWidth: FORWARD.width - 2 * FORWARD.padX };

/** A card: a forwarded label and badge, the first message as a quoted excerpt, the rest as smaller reply rows. */
function forwardedExcerpt(input: GraphicBuildInput): GraphicBuildResult {
  const ctx = context(input, true);
  const { u, measure, faces, centre, ph } = ctx;
  const F = FORWARD;
  const inner = (F.width - 2 * F.padX) * u;
  const left = centre.x - inner / 2;
  const right = centre.x + inner / 2;
  const startX = (offset: number) => (ctx.rtl ? right - offset : left + offset);

  const label = textBlock({ text: ctx.title, font: faces.bodyBold, sizePx: F.label * u, minSizePx: F.labelMin * u, maxWidth: inner - (F.badge + F.badgeGap) * u }, measure);
  const excerptWidth = inner - (F.bar + F.barGap) * u;
  const replies = (style: BubbleStyle) => layoutBubbles(ctx, style, cardPalette(ctx), [1, 2, 3]);
  const footerList = chips(ctx, ["attachment", "voice", "status"], CARD_FOOTER, inner, { text: ctx.ink, muted: ctx.muted });
  const replyGap = 12 * u;
  const footerH = footerList.length > 0 ? CARD_FOOTER.height * u : 0;
  /** Rows top to bottom, px from the content's top: the badge, the excerpt, a rule, the replies, the footer. */
  const measure_ = (lines: number, reply: BubbleStyle) => {
    const excerpt = wholeWordBlock({ text: ctx.messages[0]!, font: faces.message, sizePx: F.excerpt * u, minSizePx: F.excerptMin * u, maxWidth: excerptWidth, maxLines: lines, lineHeight: 1.22 }, measure);
    const bubbles = replies(reply);
    const repliesH = bubbles.length > 0 ? bubbles.reduce((sum, b) => sum + b.height, 0) + replyGap * (bubbles.length - 1) : 0;
    let cursor = F.badge * u;
    const excerptTop = cursor + F.gap * u;
    if (excerpt.lines.length > 0) cursor = excerptTop + excerpt.height;
    const hasRule = repliesH > 0 || footerH > 0;
    const ruleTop = cursor + F.ruleGap * u;
    if (hasRule) cursor = ruleTop + (2 + F.ruleGap) * u;
    const repliesTop = cursor;
    if (repliesH > 0) cursor += repliesH + (footerH > 0 ? F.gap * u : 0);
    const footerTop = cursor;
    cursor += footerH;
    return { excerpt, bubbles, excerptTop, hasRule, ruleTop, repliesTop, footerTop, height: cursor };
  };
  // Fit: a long excerpt and replies trade lines for room.
  const candidates = [{ lines: 3, reply: REPLY }, { lines: 2, reply: REPLY }, { lines: 2, reply: { ...REPLY, lines: 1 } }];
  let layout = measure_(candidates[0]!.lines, candidates[0]!.reply);
  for (const candidate of candidates.slice(1)) {
    if (layout.height + 2 * F.padY * u <= COLUMN_BUDGET * u) break;
    layout = measure_(candidate.lines, candidate.reply);
  }
  const { excerpt, bubbles } = layout;
  const cardW = F.width * u;
  const cardH = layout.height + 2 * F.padY * u;
  const top = centre.y - layout.height / 2;
  const pieces: Piece[] = [];

  const cardIn = introSpan(ph, 0, 0.22);
  pieces.push({
    id: "card",
    kind: "shape",
    z: Z.card,
    fromMs: input.fromMs,
    toMs: input.toMs,
    track: {
      x: [[cardIn.startMs, centre.x]],
      y: [[cardIn.startMs, centre.y + 36 * u], [end(cardIn), centre.y, "outQuint"], [ctx.cardOut.startMs, centre.y], [end(ctx.cardOut), centre.y + 30 * u, "in"]],
      sx: [[cardIn.startMs, 0.95], [end(cardIn), 1, "out"]],
      sy: [[cardIn.startMs, 0.95], [end(cardIn), 1, "out"]],
      o: fadeFrames({ startMs: cardIn.startMs, durMs: cardIn.durMs * 0.5 }, ctx.cardOut),
    },
    path: roundedRectPath(-cardW / 2, -cardH / 2, cardW, cardH, F.radius * u),
    fill: { colour: ctx.panel },
    shadows: [softShadow(u, 0.24)],
  });
  const still = (from: number, x: number, y: number): Track => ({ x: [[from, x]], y: [[from, y]] });

  // The forwarded label: a badge with a forward arrow, then the title beside it.
  const badgeR = (F.badge / 2) * u;
  const badgeAt = { x: startX(badgeR), y: top + badgeR };
  const badgeIn = introSpan(ph, 0.16, 0.34);
  const badgeScale: Frames = [[badgeIn.startMs, 0], [end(badgeIn), 1, "outBack"], [ctx.shapeOut.startMs, 1], [end(ctx.shapeOut), 0, "in"]];
  const badgeTrack: Track = { ...still(badgeIn.startMs, badgeAt.x, badgeAt.y), sx: badgeScale, sy: badgeScale };
  pieces.push({ id: "badge", kind: "shape", z: Z.glyph, fromMs: badgeIn.startMs, toMs: input.toMs, track: badgeTrack, path: ellipsePath(0, 0, badgeR, badgeR), fill: { colour: ctx.accent } });
  pieces.push({ id: "badge:arrow", kind: "shape", z: Z.mark, fromMs: badgeIn.startMs, toMs: input.toMs, track: badgeTrack, path: icon("share", badgeR * 1.1).body, fill: { colour: ctx.accentInk } });
  const labelLine = label.lines[0];
  if (labelLine) {
    const lx1 = ctx.rtl ? right - (F.badge + F.badgeGap) * u - labelLine.width : left + (F.badge + F.badgeGap) * u;
    const at = lineAnchor(labelLine, "start", lx1, lx1 + labelLine.width);
    const labelIn = introSpan(ph, 0.24, 0.38);
    pieces.push(blockTextPiece(label, { id: "label", z: Z.text, fromMs: labelIn.startMs, toMs: input.toMs, text: labelLine.text, fill: ctx.accent, anchor: at.anchor, track: { x: [[labelIn.startMs, at.x + (ctx.rtl ? 12 : -12) * u], [end(labelIn), at.x, "outQuint"]], y: [[labelIn.startMs, badgeAt.y + (label.font.capHeight * label.sizePx) / 2]], o: fadeFrames(labelIn, ctx.textOut) }, language: ctx.language }));
  }

  // The excerpt opens under a quote bar (both wiped down from the top) and closes up the same way.
  const excerptTop = top + layout.excerptTop;
  const open = introSpan(ph, 0.32, 0.54);
  const close = { startMs: ctx.textOut.startMs, durMs: ctx.textOut.durMs + ctx.shapeOut.durMs * 0.5 };
  if (excerpt.lines.length > 0) {
    const box = { x1: left - 2 * u, y1: excerptTop - 6 * u, x2: right + 2 * u, y2: excerptTop + excerpt.height + 6 * u };
    const clip = sideClip(box, "top", open, close, "inOut");
    const barX = ctx.rtl ? right - F.bar * u : left;
    pieces.push({ id: "excerpt:bar", kind: "shape", z: Z.glyph, fromMs: open.startMs, toMs: input.toMs, track: still(open.startMs, 0, 0), path: roundedRectPath(barX, excerptTop, F.bar * u, excerpt.height, (F.bar / 2) * u), fill: { colour: ctx.secondary }, clip });
    const tx1 = ctx.rtl ? left : left + (F.bar + F.barGap) * u;
    const tx2 = ctx.rtl ? right - (F.bar + F.barGap) * u : right;
    excerpt.lines.forEach((line, index) => {
      const at = lineAnchor(line, "start", tx1, tx2);
      pieces.push({ ...blockTextPiece(excerpt, { id: `excerpt:${index}`, z: Z.text, fromMs: open.startMs, toMs: input.toMs, text: line.text, fill: ctx.ink, anchor: at.anchor, track: still(open.startMs, at.x, excerptTop + line.baseline), language: ctx.language }), clip });
    });
  }
  if (layout.hasRule) {
    // A rule between the excerpt and its replies, drawn from the reading start.
    const y = top + layout.ruleTop;
    const ruleIn = introSpan(ph, 0.5, 0.62);
    const ruleBox = { x1: left - u, y1: y - u, x2: right + u, y2: y + 3 * u };
    pieces.push({ id: "rule", kind: "shape", z: Z.glyph, fromMs: ruleIn.startMs, toMs: input.toMs, track: still(ruleIn.startMs, 0, 0), path: roundedRectPath(left, y, inner, 2 * u, u), fill: { colour: neutralTrack(ctx.panel, ctx.ink, 0.12) }, clip: sideClip(ruleBox, ctx.rtl ? "right" : "left", ruleIn, ctx.shapeOut, "inOut") });
  }
  if (bubbles.length > 0) {
    const schedule = messageSchedule(messageWindow(ctx, 0.58, 0.88), bubbles.length, { ...MESSAGES, typed: () => false });
    let cursor = top + layout.repliesTop;
    bubbles.forEach((bubble, index) => {
      const at = place(ctx, bubble, cursor, left, right);
      cursor += bubble.height + replyGap;
      // Inside the card the rows shrink in place; the card carries the sink.
      const { arrive } = schedule[index]!;
      pieces.push(...bubblePieces(ctx, `message:${bubble.slot}`, at, popAnim(ctx, arrive, (rest) => [[arrive.startMs, rest]])));
    });
  }
  if (footerList.length > 0) {
    const footerIn = introSpan(ph, 0.86, 1);
    const cy = top + layout.footerTop + footerH / 2;
    const width = rowWidth(footerList, CARD_FOOTER, u);
    // The chips read from the card's reading start.
    const cx = ctx.rtl ? right - width / 2 : left + width / 2;
    pieces.push(...inTurn(chipPieces(ctx, footerList, CARD_FOOTER, cx, cy, width, (x, y) => still(footerIn.startMs, x, y), footerIn.startMs, "footer"), footerIn, ctx.textOut));
  }
  return finish(ctx, pieces);
}

// ─── Question then answer ───────────────────────────────────────────────────

/** Two question/answer pairs: each question scales from its tail, then its answer slides up beneath it. */
function questionThenAnswer(input: GraphicBuildInput): GraphicBuildResult {
  const ctx = context(input, false);
  const { u } = ctx;
  const { x1, x2 } = COLUMN_X(ctx);
  const items = fitColumn(ladderOf({ ...FREE, radius: 30 }), (style) => {
    // Questions in the bold title face, answers in the regular one: each pair reads as one unit.
    const questions = layoutBubbles(ctx, { ...style, bold: true }, freePalette(ctx), [0, 2]);
    const answers = layoutBubbles(ctx, style, freePalette(ctx), [1, 3]);
    const bubbles = [...questions, ...answers].sort((a, b) => a.slot - b.slot);
    const schedule = messageSchedule(messageWindow(ctx, 0.1, 0.86), bubbles.length, { ...MESSAGES, arriveMs: MOVE_ARRIVE_MS, typed: () => false });
    const gaps = bubbles.map((bubble, index) => (index === 0 ? 0 : bubble.incoming ? 52 * u : 8 * u));
    const stackHeight = bubbles.reduce((sum, b, index) => sum + b.height + gaps[index]!, 0);
    const stack: Item = {
      height: stackHeight,
      gap: 24 * u,
      draw: (top) => {
        let cursor = top;
        return bubbles.flatMap((bubble, index) => {
          cursor += gaps[index]!;
          const at = place(ctx, bubble, cursor, x1, x2);
          cursor += bubble.height;
          const { arrive } = schedule[index]!;
          return bubblePieces(ctx, `message:${bubble.slot}`, at, bubble.incoming ? popAnim(ctx, arrive) : moveAnim(ctx, arrive, { dy: 46 * u }));
        });
      },
    };
    return [headerItem(ctx, introSpan(ctx.ph, 0, 0.16)), stack, footerItem(ctx, ["attachment", "voice", "status"], introSpan(ctx.ph, 0.84, 1), 24 * u)].filter((item): item is Item => item !== null);
  }, u);
  return finish(ctx, drawColumn(items, ctx.centre.y));
}

// ─── Two-sided chat ribbon ──────────────────────────────────────────────────

const RIBBON: BubbleStyle = { maxWidth: 740, width: 740, padX: 34, padY: 24, size: 38, min: 30, lines: 3, lineHeight: 1.2, radius: 20, tailRadius: 20, tail: { inset: 46, width: 38, height: 28 }, bold: true };
const RIBBON_OFFSET = 12;

/** Broad ribbons with alternating tails and solid offset backings wipe in from opposing sides, in two pairs. */
function twoSidedChatRibbon(input: GraphicBuildInput): GraphicBuildResult {
  const ctx = context(input, false);
  const { u } = ctx;
  const offset = RIBBON_OFFSET * u;
  const { x1 } = COLUMN_X(ctx);
  const x2 = x1 + COLUMN_WIDTH * u - offset;
  const items = fitColumn(ladderOf(RIBBON), (style) => {
    const bubbles = layoutBubbles(ctx, style, freePalette(ctx));
    const schedule = messageSchedule(messageWindow(ctx, 0.1, 0.86), bubbles.length, { ...MESSAGES, arriveMs: 380, typed: () => false });
    // Each ribbon reserves room for its tail and backing; the second pair stands apart.
    const below = (b: Bubble) => b.height + (b.tail?.height ?? 0) + offset;
    const gaps = bubbles.map((bubble, index) => (index === 0 ? 0 : bubble.incoming ? 30 * u : 10 * u));
    const stackHeight = bubbles.reduce((sum, b, index) => sum + below(b) + gaps[index]!, 0);
    const stack: Item = {
      height: stackHeight,
      gap: 24 * u,
      draw: (top) => {
        let cursor = top;
        return bubbles.flatMap((bubble, index) => {
          cursor += gaps[index]!;
          const at = place(ctx, bubble, cursor, x1, x2);
          cursor += below(bubble);
          const { arrive } = schedule[index]!;
          const box = bubbleBox(ctx, at, offset);
          // In from the tail's side and back towards it.
          const side = at.left ? "left" : "right";
          const exit = outroSpan(ctx.ph, 0.05, 0.95);
          const dx = (at.left ? -1 : 1) * 70 * u;
          return bubblePieces(ctx, `message:${bubble.slot}`, at, {
            from: arrive.startMs,
            x: (rest) => [[arrive.startMs, rest + dx], [end(arrive), rest, "outQuint"]],
            y: (rest) => [[arrive.startMs, rest]],
            clip: sideClip(box, side, arrive, exit),
            textFade: null,
            textFrom: arrive.startMs,
          }, { offset, fill: ctx.ink });
        });
      },
    };
    return [headerItem(ctx, introSpan(ctx.ph, 0, 0.16)), stack, footerItem(ctx, ["attachment", "voice", "status"], introSpan(ctx.ph, 0.84, 1), 24 * u)].filter((item): item is Item => item !== null);
  }, u);
  return finish(ctx, drawColumn(items, ctx.centre.y));
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "message-sequence-message-ladder": messageLadder,
  "message-sequence-voice-reply-capsule": voiceReplyCapsule,
  "message-sequence-prompt-and-answer-pair": promptAndAnswerPair,
  "message-sequence-document-message": documentMessage,
  "message-sequence-typing-to-answer": typingToAnswer,
  "message-sequence-phone-conversation": phoneConversation,
  "message-sequence-forwarded-excerpt": forwardedExcerpt,
  "message-sequence-question-then-answer": questionThenAnswer,
  "message-sequence-two-sided-chat-ribbon": twoSidedChatRibbon,
};

export const messageSequenceProgram: GraphicProgram = {
  family: "message-sequence",
  build: (input) => (VARIANTS[input.variant] ?? messageLadder)(input),
};

