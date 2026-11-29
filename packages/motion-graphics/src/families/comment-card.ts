import { type Clip, type Ease, ellipsePath, type Frames, type PathCmd, type Piece, roundedRectPath, type ShapePiece, type Track } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  avatar,
  type Beat,
  blockTextPiece,
  combine,
  contrastText,
  dotPath,
  drawableText,
  fade,
  fadeFrames,
  fadeScale,
  fillNameToken,
  type GraphicFace,
  graphicFace,
  icon,
  inTurn,
  introSpan,
  layeredTracks,
  lineAnchor,
  type Move,
  moveTrack,
  mutedText,
  originFor,
  outroSpan,
  panel,
  phases,
  pop,
  popOpaque,
  restBox,
  rise,
  sequentialFades,
  shrink,
  shrinkOpaque,
  sink,
  slide,
  softShadow,
  type Step,
  type Tail,
  tailTip,
  type TextBlock,
  type TextBlockLine,
  textBlock,
  wipeClip,
} from "../kit";

/**
 * comment-card: a named viewer question with an attached creator reply (families.md §8).
 *
 * `reply-to-comment-classic` (OpusClip's Reply to comment): a speech-bubble card with a compact
 * context line led by the viewer's avatar, the question below it, and, when a reply is typed, the
 * creator's reply under an accent rule. The bubble pops from its tail, the avatar, context and
 * question follow; the reply rises after a brief typing pause once the card has settled (or with
 * the intro when the graphic is too short to wait). Right-to-left text mirrors the card.
 *
 * `instagram-comment-classic` (OpusClip's Instagram comment): an open comment row puts the avatar,
 * the name and the question on one baseline (the question wraps under the name), the context line
 * with a small camera mark under it, a heart at the row's edge, and the reply indented under an
 * accent elbow that draws down before the reply slides in.
 *
 * `comment-card-anchored-reply` (S025): a question card draws a short connector down from under its
 * avatar, then a narrower reply panel (the text colour as its fill) grows out of the connector's
 * end, opaque all the way because it crosses the card's shadow. It leaves in reverse.
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1).
 */

const CARD = { width: 760, minWidth: 520, radius: 34, padX: 40, padTop: 34, padBottom: 40, minHeight: 160 } as const;
const TAIL = { inset: 54, width: 46, height: 32 } as const;
const AVATAR = { diameter: 72, gap: 20 } as const;
const META = { size: 34, min: 26 } as const;
const COMMENT = { gap: 24, size: 46, min: 46, lines: 3, lineHeight: 1.24 } as const;
const REPLY = { gap: 28, size: 38, lines: 3, lineHeight: 1.24, ruleWidth: 6, indent: 26 } as const;
const DOTS = { radius: 7, spacing: 22, bounce: 7, periodMs: 360, typingMs: 520, minHoldMs: 1400 } as const;
const Z = { card: 0, rule: 1, avatar: 1, text: 3 } as const;
const TIMING = { introMs: 520, outroMs: 300 } as const;

const avatarTracks = ({ backing, foreground }: { backing: Track; foreground: Track }) => ({ track: backing, inkTrack: foreground });

function replyToCommentClassic(input: GraphicBuildInput): GraphicBuildResult {
  const { u, measure, colours, fields, fromMs, toMs, language } = input;
  const ph = phases(fromMs, toMs, TIMING);
  const centre = input.centerPx;
  const panelColour = colours.panel!;
  const ink = colours.text!;
  const accent = colours.accent!;
  const title = graphicFace(input.fonts.title ?? "Inter Tight", "bold");
  const body = graphicFace(input.fonts.body ?? "Inter");
  const bodyBold = graphicFace(input.fonts.body ?? "Inter", "bold");
  const muted = mutedText(ink, panelColour, 0.42);

  // Text wraps at the widest card; the card then hugs its widest row (never narrower than `minWidth`).
  const maxInner = (CARD.width - 2 * CARD.padX) * u;
  const metaWidth = maxInner - (AVATAR.diameter + AVATAR.gap) * u;
  const replyWidth = maxInner - (REPLY.ruleWidth + REPLY.indent) * u;
  const name = fields.name?.text ?? "";
  // The context line names the viewer through its `{name}` token ("Reply to {name}'s comment").
  const metaBlock = textBlock({ text: fillNameToken(fields.meta?.text ?? "", name), font: body, sizePx: META.size * u, minSizePx: META.min * u, maxWidth: metaWidth }, measure);
  const commentBlock = textBlock(
    { text: fields.comment?.text ?? "", font: title, sizePx: COMMENT.size * u, minSizePx: COMMENT.min * u, maxWidth: maxInner, maxLines: COMMENT.lines, lineHeight: COMMENT.lineHeight },
    measure,
  );
  const replyBlock = textBlock(
    { text: fields.reply?.text ?? "", font: body, sizePx: REPLY.size * u, maxWidth: replyWidth, maxLines: REPLY.lines, lineHeight: REPLY.lineHeight },
    measure,
  );
  const rowWidth = Math.max(
    (AVATAR.diameter + AVATAR.gap) * u + metaBlock.width,
    commentBlock.width,
    replyBlock.lines.length > 0 ? (REPLY.ruleWidth + REPLY.indent) * u + replyBlock.width : 0,
  );
  const cardWidth = Math.min(CARD.width * u, Math.max(CARD.minWidth * u, rowWidth + 2 * CARD.padX * u));
  const innerWidth = cardWidth - 2 * CARD.padX * u;
  const rtl = (commentBlock.lines.length > 0 ? commentBlock.direction : metaBlock.lines.length > 0 ? metaBlock.direction : replyBlock.direction) === "rtl";

  // Rows, relative to the content's top: header (avatar + context), comment, reply.
  const header = AVATAR.diameter * u;
  const commentTop = commentBlock.lines.length > 0 ? header + COMMENT.gap * u : header;
  const commentBottom = commentTop + commentBlock.height;
  const replyTop = replyBlock.lines.length > 0 ? commentBottom + REPLY.gap * u : commentBottom;
  const contentHeight = replyBlock.lines.length > 0 ? replyTop + replyBlock.height : commentBottom;
  const cardHeight = Math.max(CARD.minHeight * u, contentHeight + (CARD.padTop + CARD.padBottom) * u);
  const cardTop = centre.y - cardHeight / 2;
  const contentTop = cardTop + (cardHeight - contentHeight) / 2;
  const left = centre.x - innerWidth / 2;
  const right = centre.x + innerWidth / 2;
  // Mirrored for right-to-left text: the avatar, the reply rule and the tail move to the right.
  const start = (offset: number) => (rtl ? right - offset : left + offset);

  const tail: Tail = { side: rtl ? "bottom-right" : "bottom-left", inset: TAIL.inset * u, width: TAIL.width * u, height: TAIL.height * u };
  const tipOffset = tailTip(cardWidth, cardHeight, tail);
  const tip = { x: centre.x + tipOffset.x, y: centre.y + tipOffset.y };
  const pieces: Piece[] = [];
  const contentExit = { move: combine(sink(10 * u), fade()), beat: outroSpan(ph, 0, 0.5) };
  const bubble: Move = { pose: { scale: 0.72 }, ease: "outBack", fadeShare: 0.35 };

  pieces.push(panel({
    id: "card",
    z: Z.card,
    fromMs,
    toMs,
    width: cardWidth,
    height: cardHeight,
    radius: CARD.radius * u,
    fill: panelColour,
    tail,
    shadow: softShadow(u, 0.26),
    track: moveTrack(tip, { move: bubble, beat: introSpan(ph, 0, 0.7) }, { move: shrink(0.9), beat: outroSpan(ph, 0.5, 1) }),
    origin: originFor(tip, centre),
  }));

  const avatarCentre = { x: start((AVATAR.diameter / 2) * u), y: contentTop + header / 2 };
  pieces.push(...avatar({
    id: "avatar",
    z: Z.avatar,
    fromMs,
    toMs,
    x: avatarCentre.x,
    y: avatarCentre.y,
    diameter: AVATAR.diameter * u,
    name,
    slot: "avatar",
    image: input.images.avatar ?? null,
    fill: accent,
    ink: contrastText(accent),
    font: bodyBold,
    ...avatarTracks(layeredTracks(moveTrack(avatarCentre, { move: pop(0.4), beat: introSpan(ph, 0.3, 0.8) }, contentExit), introSpan(ph, 0.3, 0.62), contentExit.beat)),
    language,
  }, measure).pieces);

  const metaLine = metaBlock.lines[0];
  if (metaLine) {
    const x1 = rtl ? left : left + (AVATAR.diameter + AVATAR.gap) * u;
    const x2 = rtl ? right - (AVATAR.diameter + AVATAR.gap) * u : right;
    const at = lineAnchor(metaLine, "start", x1, x2);
    const baseline = avatarCentre.y + (body.capHeight * metaBlock.sizePx) / 2;
    pieces.push(blockTextPiece(metaBlock, {
      id: "meta",
      z: Z.text,
      fromMs,
      toMs,
      text: metaLine.text,
      fill: muted,
      anchor: at.anchor,
      track: moveTrack({ x: at.x, y: baseline }, { move: rise(14 * u), beat: introSpan(ph, 0.38, 0.8) }, contentExit),
      language,
    }));
  }

  // Lines of one block fade one after another (their ink boxes may overlap); they rise together.
  const commentFades = sequentialFades(introSpan(ph, 0.46, 1), contentExit.beat, commentBlock.lines.length);
  commentBlock.lines.forEach((line, index) => {
    const at = lineAnchor(line, "start", left, right);
    pieces.push(blockTextPiece(commentBlock, {
      id: `comment:${index}`,
      z: Z.text,
      fromMs,
      toMs,
      text: line.text,
      fill: ink,
      anchor: at.anchor,
      track: {
        ...moveTrack({ x: at.x, y: contentTop + commentTop + line.baseline }, { move: rise(18 * u), beat: introSpan(ph, 0.46, 0.86) }, contentExit),
        o: fadeFrames(commentFades[index]!.fadeIn, commentFades[index]!.fadeOut),
      },
      language,
    }));
  });

  if (replyBlock.lines.length > 0) {
    const holdMs = ph.outroStart - ph.introEnd;
    // The typing pause waits for the settled card; a short graphic reveals the reply with the intro.
    const typing = holdMs >= DOTS.minHoldMs ? { startMs: ph.introEnd + 60, endMs: ph.introEnd + 60 + DOTS.typingMs } : null;
    const replyBeat = typing ? { startMs: typing.endMs, durMs: Math.min(320, ph.introMs * 0.6) } : introSpan(ph, 0.6, 1);
    const replyEnter = { move: rise(16 * u), beat: replyBeat };
    const textX1 = rtl ? left : left + (REPLY.ruleWidth + REPLY.indent) * u;
    const textX2 = rtl ? right - (REPLY.ruleWidth + REPLY.indent) * u : right;
    const firstBaseline = contentTop + replyTop + replyBlock.lines[0]!.baseline;

    const ruleHeight = replyBlock.height - 0.12 * replyBlock.sizePx;
    const ruleCentre = { x: start((REPLY.ruleWidth / 2) * u), y: contentTop + replyTop + ruleHeight / 2 };
    const rule: ShapePiece = {
      id: "reply:rule",
      kind: "shape",
      z: Z.rule,
      fromMs: replyBeat.startMs,
      toMs,
      track: moveTrack(ruleCentre, replyEnter, contentExit),
      path: roundedRectPath((-REPLY.ruleWidth / 2) * u, -ruleHeight / 2, REPLY.ruleWidth * u, ruleHeight, (REPLY.ruleWidth / 2) * u),
      fill: { colour: accent },
    };
    pieces.push(rule);

    const replyFades = sequentialFades(replyBeat, contentExit.beat, replyBlock.lines.length);
    replyBlock.lines.forEach((line, index) => {
      const at = lineAnchor(line, "start", textX1, textX2);
      pieces.push(blockTextPiece(replyBlock, {
        id: `reply:${index}`,
        z: Z.text,
        fromMs: replyBeat.startMs,
        toMs,
        text: line.text,
        fill: mutedText(ink, panelColour, 0.12),
        anchor: at.anchor,
        track: { ...moveTrack({ x: at.x, y: contentTop + replyTop + line.baseline }, replyEnter, contentExit), o: fadeFrames(replyFades[index]!.fadeIn, replyFades[index]!.fadeOut) },
        language,
      }));
    });

    if (typing) {
      // Three dots where the reply will start, bouncing in turn until it arrives.
      const dotY = firstBaseline - (body.capHeight * replyBlock.sizePx) / 2;
      for (let index = 0; index < 3; index++) {
        const x = rtl ? textX2 - (DOTS.radius + index * DOTS.spacing) * u : textX1 + (DOTS.radius + index * DOTS.spacing) * u;
        const y: [number, number, Ease?][] = [[typing.startMs, dotY]];
        for (let t = typing.startMs + index * (DOTS.periodMs / 4); t + DOTS.periodMs / 2 <= typing.endMs; t += DOTS.periodMs) {
          y.push([t, dotY], [t + DOTS.periodMs / 4, dotY - DOTS.bounce * u, "out"], [t + DOTS.periodMs / 2, dotY, "in"]);
        }
        const track = { x: [[typing.startMs, x]] as Frames, y, o: [[typing.startMs, 0], [typing.startMs + 90, 1]] as Frames };
        pieces.push({ id: `typing:${index}`, kind: "shape", z: Z.text, fromMs: typing.startMs, toMs: typing.endMs, track, path: dotPath(DOTS.radius * u), fill: { colour: muted } });
      }
    }
  }

  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

// ─── Shared by the open-row and anchored variants ─────────────────────────

interface Faces {
  readonly title: GraphicFace;
  readonly body: GraphicFace;
  readonly bodyBold: GraphicFace;
}

const facesOf = (input: GraphicBuildInput): Faces => ({
  title: graphicFace(input.fonts.title ?? "Inter Tight", "bold"),
  body: graphicFace(input.fonts.body ?? "Inter"),
  bodyBold: graphicFace(input.fonts.body ?? "Inter", "bold"),
});

/** One line of a block as a text piece resting at (`x1`..`x2`, `baseline`), aligned to the reading start. */
function linePiece(input: GraphicBuildInput, id: string, block: TextBlock, line: TextBlockLine, x1: number, x2: number, baseline: number, fill: string, enter: Step, exit: Step, toMs = input.toMs): Piece {
  const at = lineAnchor(line, "start", x1, x2);
  return blockTextPiece(block, {
    id,
    z: Z.text,
    fromMs: enter.beat.startMs,
    toMs,
    text: line.text,
    fill,
    anchor: at.anchor,
    track: moveTrack({ x: at.x, y: baseline }, enter, exit),
    language: input.language,
  });
}

/** A still shape revealed by a clip. */
function clippedShape(id: string, z: number, fromMs: number, toMs: number, path: PathCmd[], colour: string, clip: Clip): ShapePiece {
  return { id, kind: "shape", z, fromMs, toMs, track: { x: [[fromMs, 0]], y: [[fromMs, 0]] }, path, fill: { colour }, clip };
}

/** Clip frames that grow `box` downwards from its top over `enter` and retract upwards over `exit`. */
function dropClip(box: { x1: number; y1: number; x2: number; y2: number }, enter: Beat, exit: Beat): Clip {
  return {
    x1: [[enter.startMs, box.x1]],
    x2: [[enter.startMs, box.x2]],
    y1: [[enter.startMs, box.y1]],
    y2: [[enter.startMs, box.y1], [enter.startMs + enter.durMs, box.y2, "inOut"], [exit.startMs, box.y2], [exit.startMs + exit.durMs, box.y1, "in"]],
  };
}

/** A closed single-contour path wound the other way (a hole, under nonzero filling). */
function reversed(path: readonly PathCmd[]): PathCmd[] {
  const start = path[0];
  if (!start || start[0] !== "M") return [...path];
  const segments: { from: [number, number]; command: PathCmd }[] = [];
  let at: [number, number] = [start[1], start[2]];
  for (const command of path.slice(1)) {
    if (command[0] === "Z" || command[0] === "M") continue;
    segments.push({ from: at, command });
    at = command[0] === "C" ? [command[5], command[6]] : [command[1], command[2]];
  }
  const out: PathCmd[] = [["M", at[0], at[1]]];
  for (const { from, command } of segments.reverse()) {
    out.push(command[0] === "C" ? ["C", command[3], command[4], command[1], command[2], from[0], from[1]] : ["L", from[0], from[1]]);
  }
  out.push(["Z"]);
  return out;
}

// TODO(marks): replace with kit/marks after wave-1 merge
/** A simplified camera-square mark (Instagram's shape family), `size` px, centred on (0, 0): a rounded ring, a lens ring and a dot. */
function instagramMarkPath(size: number): PathCmd[] {
  const h = size / 2;
  const t = size * 0.11;
  const lens = size * 0.22;
  return [
    ...roundedRectPath(-h, -h, size, size, size * 0.3),
    ...reversed(roundedRectPath(-h + t, -h + t, size - 2 * t, size - 2 * t, size * 0.3 - t)),
    ...ellipsePath(0, 0, lens + t, lens + t),
    ...reversed(ellipsePath(0, 0, lens, lens)),
    ...ellipsePath(h * 0.52, -h * 0.52, t * 0.75, t * 0.75),
  ];
}

// ─── Instagram comment ────────────────────────────────────────────────────

const OPEN = {
  card: { width: 800, minWidth: 560, radius: 32, padX: 36, padY: 34 },
  avatar: { diameter: 76, gap: 20 },
  heart: { size: 30, column: 48 },
  name: { size: 36, min: 28, maxShare: 0.6 },
  comment: { size: 36, lines: 4, lineHeight: 1.3, minFirst: 0.3 },
  meta: { gap: 18, size: 26, min: 22, glyph: 26, glyphGap: 10 },
  reply: { gap: 26, size: 34, lines: 3, lineHeight: 1.28, elbow: 42, stroke: 5, arm: 24 },
  timing: { introMs: 800, outroMs: 300 },
} as const;

function instagramCommentClassic(input: GraphicBuildInput): GraphicBuildResult {
  const L = OPEN;
  const { u, measure, colours, fields, fromMs, toMs } = input;
  const ph = phases(fromMs, toMs, L.timing);
  const centre = input.centerPx;
  const panelColour = colours.panel!;
  const ink = colours.text!;
  const accent = colours.accent!;
  const faces = facesOf(input);
  const muted = mutedText(ink, panelColour, 0.42);
  const name = fields.name?.text ?? "";

  // The text column sits between the avatar and the heart.
  const column = (L.card.width - 2 * L.card.padX - L.avatar.diameter - L.avatar.gap - L.heart.column) * u;
  const nameBlock = textBlock({ text: name, font: faces.title, sizePx: L.name.size * u, minSizePx: L.name.min * u, maxWidth: column * L.name.maxShare }, measure);
  const space = 0.32 * L.comment.size * u;
  const firstRoom = nameBlock.lines.length > 0 ? column - nameBlock.width - space : column;
  // The comment starts on the name's baseline when a useful width is left there, else on the next line.
  const comment = drawableText(fields.comment?.text ?? "").trim();
  const besideName = firstRoom >= column * L.comment.minFirst;
  const commentStyle = { font: faces.body, sizePx: L.comment.size * u, lineHeight: L.comment.lineHeight } as const;
  const firstBlock = besideName ? textBlock({ ...commentStyle, text: comment, maxWidth: firstRoom, maxLines: 99 }, measure) : textBlock({ ...commentStyle, text: "", maxWidth: column }, measure);
  const firstLine = firstBlock.lines[0];
  const rest = firstLine ? comment.slice(Math.max(0, comment.indexOf(firstLine.text)) + firstLine.text.length).replace(/^\s+/u, "") : comment;
  const restLines = nameBlock.lines.length > 0 || firstLine ? L.comment.lines - 1 : L.comment.lines;
  const restBlock = textBlock({ ...commentStyle, text: rest, maxWidth: column, maxLines: restLines }, measure);
  const metaText = fields.meta?.text ?? "";
  const metaBlock = textBlock({ text: fillNameToken(metaText, name), font: faces.body, sizePx: L.meta.size * u, minSizePx: L.meta.min * u, maxWidth: column - (L.meta.glyph + L.meta.glyphGap) * u }, measure);
  const replyIndent = (L.reply.elbow) * u;
  const replyBlock = textBlock({ text: fields.reply?.text ?? "", font: faces.body, sizePx: L.reply.size * u, maxWidth: column - replyIndent, maxLines: L.reply.lines, lineHeight: L.reply.lineHeight }, measure);

  const pitch = L.comment.lineHeight * L.comment.size * u;
  const cap = faces.body.capHeight * L.comment.size * u;
  const hasFirstRow = nameBlock.lines.length > 0 || firstLine !== undefined;
  const textLines = (hasFirstRow ? 1 : 0) + restBlock.lines.length;
  // Rows relative to the content's top: the first baseline sits a little under the avatar's top.
  const firstBaseline = cap + 8 * u;
  const textBottom = textLines > 0 ? firstBaseline + (textLines - 1) * pitch + 0.24 * L.comment.size * u : 0;
  const metaCap = faces.body.capHeight * L.meta.size * u;
  const metaBaseline = (textLines > 0 ? textBottom + L.meta.gap * u : 0) + Math.max(metaCap, (L.meta.glyph * u + metaCap) / 2);
  const hasMeta = metaBlock.lines.length > 0;
  const rowBottom = Math.max(L.avatar.diameter * u, hasMeta ? metaBaseline + 0.24 * L.meta.size * u : textBottom);
  const hasReply = replyBlock.lines.length > 0;
  const replyTop = rowBottom + L.reply.gap * u;
  const contentHeight = hasReply ? replyTop + replyBlock.height : rowBottom;

  const textWidth = Math.max(
    (nameBlock.lines.length > 0 ? nameBlock.width + (firstLine ? space : 0) : 0) + (firstLine?.width ?? 0),
    restBlock.width,
    hasMeta ? (L.meta.glyph + L.meta.glyphGap) * u + metaBlock.width : 0,
    hasReply ? replyIndent + replyBlock.width : 0,
  );
  const cardWidth = Math.min(L.card.width * u, Math.max(L.card.minWidth * u, textWidth + (2 * L.card.padX + L.avatar.diameter + L.avatar.gap + L.heart.column) * u));
  const cardHeight = contentHeight + 2 * L.card.padY * u;
  const innerLeft = centre.x - cardWidth / 2 + L.card.padX * u;
  const innerRight = centre.x + cardWidth / 2 - L.card.padX * u;
  const top = centre.y - contentHeight / 2;
  const rtl = (comment ? captionDirection(firstBlock, restBlock) : nameBlock.direction) === "rtl";
  // The text column, mirrored for right-to-left text.
  const colX1 = rtl ? innerLeft + L.heart.column * u : innerLeft + (L.avatar.diameter + L.avatar.gap) * u;
  const colX2 = rtl ? innerRight - (L.avatar.diameter + L.avatar.gap) * u : innerRight - L.heart.column * u;
  const fromStart = (offset: number) => (rtl ? colX2 - offset : colX1 + offset);

  const pieces: Piece[] = [];
  const contentExit: Step = { move: combine(sink(10 * u), fade()), beat: outroSpan(ph, 0, 0.5) };
  const enter = (from: number, to: number, move: Move = rise(16 * u)): Step => ({ move, beat: introSpan(ph, from, to) });

  pieces.push(panel({
    id: "card",
    z: Z.card,
    fromMs,
    toMs,
    width: cardWidth,
    height: cardHeight,
    radius: L.card.radius * u,
    fill: panelColour,
    shadow: softShadow(u, 0.26),
    track: moveTrack(centre, { move: { ...combine(rise(36 * u), fadeScale(0.95)), fadeShare: 0.35 }, beat: introSpan(ph, 0, 0.42) }, { move: shrink(0.94), beat: outroSpan(ph, 0.5, 1) }),
  }));

  const avatarCentre = { x: rtl ? innerRight - (L.avatar.diameter / 2) * u : innerLeft + (L.avatar.diameter / 2) * u, y: top + (L.avatar.diameter / 2) * u };
  const avatarBeat = introSpan(ph, 0.16, 0.5);
  pieces.push(...avatar({
    id: "avatar",
    z: Z.avatar,
    fromMs,
    toMs,
    x: avatarCentre.x,
    y: avatarCentre.y,
    diameter: L.avatar.diameter * u,
    name,
    slot: "avatar",
    image: input.images.avatar ?? null,
    fill: accent,
    ink: contrastText(accent),
    font: faces.bodyBold,
    ...avatarTracks(layeredTracks(moveTrack(avatarCentre, { move: pop(0.4), beat: avatarBeat }, contentExit), introSpan(ph, 0.16, 0.4), contentExit.beat)),
    language: input.language,
  }, measure).pieces);

  const baseline1 = top + firstBaseline;
  const row: Piece[] = [];
  const nameLine = nameBlock.lines[0];
  // The name and the comment's first line share a row in the card's reading order, whatever each
  // run's own direction: a squeezed column (`x1 = x2 - width`) pins each to its place.
  const nameWidth = nameLine?.width ?? 0;
  if (nameLine) {
    const x1 = rtl ? colX2 - nameWidth : colX1;
    row.push(linePiece(input, "name", nameBlock, nameLine, x1, x1 + nameWidth, baseline1, ink, enter(0.2, 0.48), contentExit));
  }
  if (firstLine) {
    const offset = nameLine ? nameWidth + space : 0;
    const x1 = rtl ? colX2 - offset - firstLine.width : colX1 + offset;
    const x2 = x1 + firstLine.width;
    row.push(linePiece(input, "comment:0", firstBlock, firstLine, x1, x2, baseline1, ink, enter(0.37, 0.6), contentExit));
  }
  restBlock.lines.forEach((line, index) => {
    const rowIndex = (hasFirstRow ? 1 : 0) + index;
    const from = Math.min(0.4 + 0.04 * index, 0.48);
    row.push(linePiece(input, `comment:${index + 1}`, restBlock, line, colX1, colX2, baseline1 + rowIndex * pitch, ink, enter(from, from + 0.24), contentExit));
  });

  if (hasMeta) {
    const glyphSize = L.meta.glyph * u;
    const glyphCentre = { x: fromStart(glyphSize / 2), y: top + metaBaseline - metaCap / 2 };
    const metaEnter = enter(0.42, 0.66, combine(rise(8 * u), fade()));
    row.push({ id: "meta:mark", kind: "shape", z: Z.text, fromMs: metaEnter.beat.startMs, toMs, track: moveTrack(glyphCentre, metaEnter, contentExit), path: instagramMarkPath(glyphSize), fill: { colour: muted } });
    const offset = glyphSize + L.meta.glyphGap * u;
    const metaLine = metaBlock.lines[0]!;
    const mx1 = rtl ? colX2 - offset - metaLine.width : colX1 + offset;
    row.push(linePiece(input, "meta", metaBlock, metaLine, mx1, mx1 + metaLine.width, top + metaBaseline, muted, metaEnter, contentExit));
  }

  // Name, comment lines and meta sit close (the name shares the first line): they fade in turn.
  pieces.push(...inTurn(row, introSpan(ph, 0.2, 0.66), contentExit.beat));

  // The like: a small heart at the row's edge, popping in the accent colour.
  const heartAt = { x: rtl ? innerLeft + (L.heart.size / 2) * u : innerRight - (L.heart.size / 2) * u, y: baseline1 - cap / 2 };
  const heartEnter = enter(0.6, 0.9, pop(0.3));
  pieces.push({ id: "heart", kind: "shape", z: Z.text, fromMs: heartEnter.beat.startMs, toMs, track: moveTrack(heartAt, heartEnter, contentExit), path: icon("heart", L.heart.size * u).body, fill: { colour: accent } });

  if (hasReply) {
    // An elbow drops from under the comment and turns into the indented reply.
    const stroke = L.reply.stroke * u;
    const firstReply = top + replyTop + replyBlock.lines[0]!.baseline - (faces.body.capHeight * replyBlock.sizePx) / 2;
    const elbowTop = top + rowBottom - (hasMeta ? 0 : 0) + 8 * u;
    const x = fromStart(stroke / 2 + 4 * u);
    const arm = L.reply.arm * u * (rtl ? -1 : 1);
    const vertical = roundedRectPath(x - stroke / 2, elbowTop, stroke, firstReply - elbowTop + stroke / 2, stroke / 2);
    const horizontal = roundedRectPath(Math.min(x, x + arm) - stroke / 2, firstReply - stroke / 2, Math.abs(arm) + stroke, stroke, stroke / 2);
    const box = { x1: Math.min(x, x + arm) - stroke, x2: Math.max(x, x + arm) + stroke, y1: elbowTop - 1, y2: firstReply + stroke };
    const draw = introSpan(ph, 0.6, 0.78);
    const undraw = outroSpan(ph, 0, 0.4);
    pieces.push(clippedShape("reply:elbow", Z.rule, draw.startMs, toMs, [...vertical, ...horizontal], accent, wipeClip(box, "top", draw, undraw)));
    replyBlock.lines.forEach((line, index) => {
      const from = 0.72 + 0.04 * index;
      const step: Step = { move: combine(slide(rtl ? 20 * u : -20 * u, 0), fade()), beat: introSpan(ph, Math.min(from, 0.8), 1) };
      pieces.push(linePiece(input, `reply:${index}`, replyBlock, line, rtl ? colX1 : colX1 + replyIndent, rtl ? colX2 - replyIndent : colX2, top + replyTop + line.baseline, mutedText(ink, panelColour, 0.12), step, contentExit));
    });
  }

  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

/** The reading direction of a comment split into its first line and the rest. */
const captionDirection = (first: TextBlock, rest: TextBlock) => (first.lines.length > 0 ? first.direction : rest.direction);

// ─── Anchored reply ───────────────────────────────────────────────────────

const ANCHOR = {
  card: { width: 760, minWidth: 520, radius: 32, padX: 36, padY: 32 },
  avatar: { diameter: 64, gap: 18 },
  name: { size: 34, min: 26 },
  comment: { gap: 20, size: 44, min: 36, lines: 3, lineHeight: 1.22 },
  connector: { length: 64, stroke: 6, joint: 9 },
  reply: { maxShare: 0.86, minWidth: 360, radius: 28, padX: 30, padY: 26, inset: 30 },
  meta: { size: 26, min: 22, dot: 6, dotGap: 12 },
  text: { gap: 14, size: 36, lines: 3, lineHeight: 1.26 },
  timing: { introMs: 800, outroMs: 360 },
} as const;

function anchoredReply(input: GraphicBuildInput): GraphicBuildResult {
  const L = ANCHOR;
  const { u, measure, colours, fields, fromMs, toMs } = input;
  const ph = phases(fromMs, toMs, L.timing);
  const centre = input.centerPx;
  const panelColour = colours.panel!;
  const ink = colours.text!;
  const accent = colours.accent!;
  const faces = facesOf(input);
  const name = fields.name?.text ?? "";

  const inner = (L.card.width - 2 * L.card.padX) * u;
  const nameBlock = textBlock({ text: name, font: faces.title, sizePx: L.name.size * u, minSizePx: L.name.min * u, maxWidth: inner - (L.avatar.diameter + L.avatar.gap) * u }, measure);
  const commentBlock = textBlock({ text: fields.comment?.text ?? "", font: faces.title, sizePx: L.comment.size * u, minSizePx: L.comment.min * u, maxWidth: inner, maxLines: L.comment.lines, lineHeight: L.comment.lineHeight }, measure);
  const cardWidth = Math.min(L.card.width * u, Math.max(L.card.minWidth * u, Math.max((L.avatar.diameter + L.avatar.gap) * u + nameBlock.width, commentBlock.width) + 2 * L.card.padX * u));
  const replyMax = cardWidth * L.reply.maxShare;
  const replyInner = replyMax - 2 * L.reply.padX * u;
  const metaBlock = textBlock({ text: fillNameToken(fields.meta?.text ?? "", name), font: faces.bodyBold, sizePx: L.meta.size * u, minSizePx: L.meta.min * u, maxWidth: replyInner - (2 * L.meta.dot + L.meta.dotGap) * u }, measure);
  const replyBlock = textBlock({ text: fields.reply?.text ?? "", font: faces.body, sizePx: L.text.size * u, maxWidth: replyInner, maxLines: L.text.lines, lineHeight: L.text.lineHeight }, measure);

  const header = L.avatar.diameter * u;
  const commentTop = commentBlock.lines.length > 0 ? header + L.comment.gap * u : header;
  const cardContent = commentBlock.lines.length > 0 ? commentTop + commentBlock.height : header;
  const cardHeight = cardContent + 2 * L.card.padY * u;
  const hasMeta = metaBlock.lines.length > 0;
  const hasText = replyBlock.lines.length > 0;
  const hasReply = hasMeta || hasText;
  const metaCap = faces.bodyBold.capHeight * metaBlock.sizePx;
  const replyTextTop = hasMeta ? metaCap + 0.24 * metaBlock.sizePx + L.text.gap * u : 0;
  const replyContent = hasText ? replyTextTop + replyBlock.height : metaCap + 0.24 * metaBlock.sizePx;
  const replyWidth = Math.min(replyMax, Math.max(L.reply.minWidth * u, Math.max(hasMeta ? (2 * L.meta.dot + L.meta.dotGap) * u + metaBlock.width : 0, replyBlock.width) + 2 * L.reply.padX * u));
  const replyHeight = replyContent + 2 * L.reply.padY * u;
  const total = cardHeight + (hasReply ? L.connector.length * u + replyHeight : 0);

  const cardTop = centre.y - total / 2;
  const cardCentre = { x: centre.x, y: cardTop + cardHeight / 2 };
  const left = centre.x - cardWidth / 2 + L.card.padX * u;
  const right = centre.x + cardWidth / 2 - L.card.padX * u;
  const contentTop = cardTop + L.card.padY * u;
  const rtl = (commentBlock.lines.length > 0 ? commentBlock.direction : nameBlock.direction) === "rtl";
  const start = (offset: number) => (rtl ? right - offset : left + offset);

  const pieces: Piece[] = [];
  const enter = (from: number, to: number, move: Move = rise(16 * u)): Step => ({ move, beat: introSpan(ph, from, to) });
  // Out: the reply text, its panel (back into the connector's end), the connector, the question, the card.
  const replyContentExit: Step = { move: combine(sink(8 * u), fade()), beat: outroSpan(ph, 0, 0.26) };
  const panelExit = outroSpan(ph, 0.26, 0.48);
  const connectorExit = outroSpan(ph, 0.46, 0.6);
  const questionExit: Step = { move: combine(sink(10 * u), fade()), beat: outroSpan(ph, 0.56, 0.78) };

  pieces.push(panel({
    id: "card",
    z: Z.card,
    fromMs,
    toMs,
    width: cardWidth,
    height: cardHeight,
    radius: L.card.radius * u,
    fill: panelColour,
    shadow: softShadow(u, 0.26),
    track: moveTrack(cardCentre, { move: { ...combine(rise(30 * u), fadeScale(0.95)), fadeShare: 0.35 }, beat: introSpan(ph, 0, 0.4) }, { move: shrink(0.94), beat: outroSpan(ph, 0.78, 1) }),
  }));

  const avatarCentre = { x: start((L.avatar.diameter / 2) * u), y: contentTop + header / 2 };
  pieces.push(...avatar({
    id: "avatar",
    z: Z.avatar,
    fromMs,
    toMs,
    x: avatarCentre.x,
    y: avatarCentre.y,
    diameter: L.avatar.diameter * u,
    name,
    slot: "avatar",
    image: input.images.avatar ?? null,
    fill: accent,
    ink: contrastText(accent),
    font: faces.bodyBold,
    ...avatarTracks(layeredTracks(moveTrack(avatarCentre, { move: pop(0.4), beat: introSpan(ph, 0.15, 0.45) }, questionExit), introSpan(ph, 0.15, 0.38), questionExit.beat)),
    language: input.language,
  }, measure).pieces);
  const nameLine = nameBlock.lines[0];
  const question: Piece[] = [];
  if (nameLine) {
    // On the card's reading side, whatever the name's own direction.
    const x1 = rtl ? right - (L.avatar.diameter + L.avatar.gap) * u - nameLine.width : left + (L.avatar.diameter + L.avatar.gap) * u;
    const x2 = x1 + nameLine.width;
    question.push(linePiece(input, "name", nameBlock, nameLine, x1, x2, avatarCentre.y + (faces.title.capHeight * nameBlock.sizePx) / 2, ink, enter(0.18, 0.46), questionExit));
  }
  commentBlock.lines.forEach((line, index) => {
    const from = Math.min(0.22 + 0.05 * index, 0.32);
    question.push(linePiece(input, `comment:${index}`, commentBlock, line, left, right, contentTop + commentTop + line.baseline, ink, enter(from, from + 0.24), questionExit));
  });
  // Name and comment lines sit close (their ink boxes can meet): they fade in turn.
  pieces.push(...inTurn(question, introSpan(ph, 0.18, 0.56), questionExit.beat));

  if (hasReply) {
    const stroke = L.connector.stroke * u;
    const joint = L.connector.joint * u;
    const x = start((L.avatar.diameter / 2) * u);
    const y1 = cardTop + cardHeight - joint;
    const y2 = cardTop + cardHeight + L.connector.length * u;
    const path: PathCmd[] = [...ellipsePath(x, y1, joint, joint), ...roundedRectPath(x - stroke / 2, y1, stroke, y2 - y1, stroke / 2)];
    const draw = introSpan(ph, 0.5, 0.66);
    pieces.push(clippedShape("connector", Z.rule, draw.startMs, connectorExit.startMs + connectorExit.durMs, path, accent, dropClip({ x1: x - joint - 1, x2: x + joint + 1, y1: y1 - joint - 1, y2: y2 + 1 }, draw, connectorExit)));

    // The reply panel hangs from the connector's end, inset from the question's reading start.
    const replyLeft = rtl ? x + L.reply.inset * u - replyWidth : x - L.reply.inset * u;
    const replyCentre = { x: replyLeft + replyWidth / 2, y: y2 + replyHeight / 2 };
    const endpoint = { x, y: y2 };
    const expand = introSpan(ph, 0.64, 0.88);
    pieces.push(panel({
      id: "reply:panel",
      // Above the card, whose shadow it overlaps (equal z would stack differently in the two renderers).
      z: Z.rule,
      fromMs: expand.startMs,
      toMs: panelExit.startMs + panelExit.durMs,
      width: replyWidth,
      height: replyHeight,
      radius: L.reply.radius * u,
      fill: ink,
      // Opaque all the way (it grows over the card's shadow): it scales out of the connector's end and back.
      track: moveTrack(endpoint, { move: popOpaque(0.1), beat: expand }, { move: shrinkOpaque(), beat: panelExit }),
      origin: originFor(endpoint, replyCentre),
    }));
    const rx1 = replyLeft + L.reply.padX * u;
    const rx2 = replyLeft + replyWidth - L.reply.padX * u;
    const rTop = y2 + L.reply.padY * u;
    const replyInk = panelColour;
    const answer: Piece[] = [];
    if (hasMeta) {
      const dotStep = enter(0.72, 0.92, pop(0.3));
      const metaY = rTop + metaCap;
      const dotX = rtl ? rx2 - L.meta.dot * u : rx1 + L.meta.dot * u;
      answer.push({ id: "reply:dot", kind: "shape", z: Z.text, fromMs: dotStep.beat.startMs, toMs: replyContentExit.beat.startMs + replyContentExit.beat.durMs, track: moveTrack({ x: dotX, y: metaY - metaCap / 2 }, dotStep, replyContentExit), path: dotPath(L.meta.dot * u), fill: { colour: accent } });
      const offset = (2 * L.meta.dot + L.meta.dotGap) * u;
      const metaLine = metaBlock.lines[0]!;
      const mx1 = rtl ? rx2 - offset - metaLine.width : rx1 + offset;
      answer.push(linePiece(input, "reply:meta", metaBlock, metaLine, mx1, mx1 + metaLine.width, metaY, mutedText(replyInk, ink, 0.35), enter(0.72, 0.94, rise(10 * u)), replyContentExit, replyContentExit.beat.startMs + replyContentExit.beat.durMs));
    }
    replyBlock.lines.forEach((line, index) => {
      const from = Math.min(0.74 + 0.04 * index, 0.8);
      answer.push(linePiece(input, `reply:${index}`, replyBlock, line, rx1, rx2, rTop + replyTextTop + line.baseline, replyInk, enter(from, 1, rise(12 * u)), replyContentExit, replyContentExit.beat.startMs + replyContentExit.beat.durMs));
    });
    // The dot, the meta and the reply lines sit close: they fade in turn on the opaque panel.
    pieces.push(...inTurn(answer, introSpan(ph, 0.72, 1), replyContentExit.beat));
  }

  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "reply-to-comment-classic": replyToCommentClassic,
  "instagram-comment-classic": instagramCommentClassic,
  "comment-card-anchored-reply": anchoredReply,
};

export const commentCardProgram: GraphicProgram = {
  family: "comment-card",
  build: (input) => (VARIANTS[input.variant] ?? replyToCommentClassic)(input),
};
