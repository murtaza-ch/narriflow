import { type Ease, type Frames, type Piece, roundedRectPath, type ShapePiece, type Track } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  avatar,
  blockTextPiece,
  combine,
  contrastText,
  dotPath,
  fade,
  fadeFrames,
  fillNameToken,
  graphicFace,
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
  restBox,
  rise,
  sequentialFades,
  shrink,
  sink,
  softShadow,
  type Tail,
  tailTip,
  textBlock,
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

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "reply-to-comment-classic": replyToCommentClassic,
};

export const commentCardProgram: GraphicProgram = {
  family: "comment-card",
  build: (input) => (VARIANTS[input.variant] ?? replyToCommentClassic)(input),
};
