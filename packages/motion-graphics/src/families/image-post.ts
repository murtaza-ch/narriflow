import type { PathCmd, Piece, ShapePiece, Track } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  avatar,
  type Beat,
  blockTextPiece,
  combine,
  contrastText,
  fade,
  fadeFrames,
  fadeScale,
  graphicFace,
  icon,
  type IconName,
  inTurn,
  introSpan,
  layeredTracks,
  lineAnchor,
  mixColour,
  moveTrack,
  mutedText,
  outroSpan,
  panelPath,
  phases,
  photoSlot,
  pop,
  popOpaque,
  restBox,
  rise,
  shrinkOpaque,
  shrink,
  sink,
  softShadow,
  type Step,
  textBlock,
} from "../kit";

/**
 * image-post: an authored post with an avatar and a separate landscape photo (families.md §11).
 *
 * `tweet-card-photo` (OpusClip's Tweet card): an X-style post card. The header carries the avatar,
 * the name with a verified badge, the handle and the X mark; the post text sits above a level
 * 720u × 360u photo window; the action icons and the metadata sit in a footer below it. Nothing is
 * drawn on either image window: the avatar (circle) and the photo (rounded rectangle) are image
 * slots that draw their placeholders until ticket 10 draws uploads, and they take the graphic's
 * highest z values (images are topmost).
 *
 * The card rises, the header and text follow, the photo settles from a slightly smaller size, and
 * the footer icons pop last. Content leaves before the card. Right-to-left text mirrors the header
 * and footer.
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1).
 */

const CARD = { width: 800, padX: 40, padTop: 38, padBottom: 32, radius: 32 } as const;
const AVATAR = { diameter: 72, gap: 18 } as const;
const NAME = { size: 34, min: 26 } as const;
const HANDLE = { size: 28, min: 22, gap: 8 } as const;
const BADGE = { size: 32, gap: 10 } as const;
const MARK = { size: 36, gap: 20 } as const;
const BODY = { gap: 24, size: 38, min: 32, lines: 4, lineHeight: 1.3 } as const;
const PHOTO = { width: 720, height: 360, radius: 24, gap: 26 } as const;
const FOOTER = { gap: 24, icon: 32, spacing: 70, meta: 26 } as const;
const ICONS: readonly IconName[] = ["comment", "share", "heart"];
const Z = { card: 0, text: 3, badge: 4, badgeCheck: 5, avatar: 24, photo: 26 } as const;
const TIMING = { introMs: 640, outroMs: 300 } as const;

// TODO(marks): replace with kit/marks after wave-1 merge
/** A simplified X mark `size` px tall centred on (0, 0): a broad stroke and a thin one, one path. */
function xMarkPath(size: number): PathCmd[] {
  const k = size / 24;
  const band = (points: readonly (readonly [number, number])[]): PathCmd[] => [
    ...points.map(([x, y], index): PathCmd => [index === 0 ? "M" : "L", x * k, y * k]),
    ["Z"],
  ];
  return [
    ...band([[-10, -10.5], [-5, -10.5], [10, 10.5], [5, 10.5]]),
    ...band([[7.4, -10.5], [9.8, -10.5], [-7.4, 10.5], [-9.8, 10.5]]),
  ];
}

function tweetCardPhoto(input: GraphicBuildInput): GraphicBuildResult {
  const { u, measure, colours, fields, fromMs, toMs, language } = input;
  const ph = phases(fromMs, toMs, TIMING);
  const centre = input.centerPx;
  const panelColour = colours.panel!;
  const ink = colours.text!;
  const accent = colours.accent!;
  const muted = mutedText(ink, panelColour, 0.45);
  const titleBold = graphicFace(input.fonts.title ?? "Inter Tight", "bold");
  const body = graphicFace(input.fonts.body ?? "Inter");
  const bodyBold = graphicFace(input.fonts.body ?? "Inter", "bold");

  const inner = (CARD.width - 2 * CARD.padX) * u;
  const nameText = fields.name?.text ?? "";
  const textRoom = inner - (AVATAR.diameter + AVATAR.gap + MARK.gap + MARK.size) * u;
  const name = textBlock({ text: nameText, font: titleBold, sizePx: NAME.size * u, minSizePx: NAME.min * u, maxWidth: textRoom - (BADGE.gap + BADGE.size) * u }, measure);
  const handle = textBlock({ text: fields.handle?.text ?? "", font: body, sizePx: HANDLE.size * u, minSizePx: HANDLE.min * u, maxWidth: textRoom }, measure);
  const post = textBlock({ text: fields.body?.text ?? "", font: body, sizePx: BODY.size * u, minSizePx: BODY.min * u, maxWidth: inner, maxLines: BODY.lines, lineHeight: BODY.lineHeight }, measure);
  const iconsWidth = (FOOTER.icon + (ICONS.length - 1) * FOOTER.spacing) * u;
  const meta = textBlock({ text: fields.meta?.text ?? "", font: body, sizePx: FOOTER.meta * u, minSizePx: 20 * u, maxWidth: inner - iconsWidth - 32 * u }, measure);
  const rtl = [post, name, handle, meta].find((block) => block.lines.length > 0)?.direction === "rtl";

  // Rows from the content's top: header, post text, photo, footer.
  const header = AVATAR.diameter * u;
  const postTop = post.lines.length > 0 ? header + BODY.gap * u : header;
  const photoTop = (post.lines.length > 0 ? postTop + post.height : header) + PHOTO.gap * u;
  const footerTop = photoTop + PHOTO.height * u + FOOTER.gap * u;
  const contentH = footerTop + FOOTER.icon * u;
  const height = contentH + (CARD.padTop + CARD.padBottom) * u;
  const top = centre.y - height / 2 + CARD.padTop * u;
  const left = centre.x - inner / 2;
  const right = centre.x + inner / 2;
  const fromStart = (offset: number) => (rtl ? right - offset : left + offset);
  const fromEnd = (offset: number) => (rtl ? left + offset : right - offset);

  const pieces: Piece[] = [];
  const exit: Step = { move: combine(sink(10 * u), fade()), beat: outroSpan(ph, 0, 0.5) };
  const layered = (geometry: Track, fadeIn: Beat) => layeredTracks(geometry, fadeIn, exit.beat);

  pieces.push({
    id: "card",
    kind: "shape",
    z: Z.card,
    fromMs,
    toMs,
    track: moveTrack(centre, { move: { ...combine(rise(44 * u), fadeScale(0.95)), fadeShare: 0.35 }, beat: introSpan(ph, 0, 0.56) }, { move: shrink(0.95), beat: outroSpan(ph, 0.5, 1) }),
    path: panelPath(CARD.width * u, height, CARD.radius * u),
    fill: { colour: panelColour },
    shadows: [softShadow(u, 0.28)],
  });

  // Header: avatar, name + verified badge over the handle, the X mark at the far edge.
  const avatarCentre = { x: fromStart((AVATAR.diameter / 2) * u), y: top + header / 2 };
  const avatarTracks = layered(moveTrack(avatarCentre, { move: pop(0.4), beat: introSpan(ph, 0.22, 0.6) }, exit), introSpan(ph, 0.22, 0.48));
  pieces.push(...avatar({
    id: "avatar",
    z: Z.avatar,
    fromMs,
    toMs,
    x: avatarCentre.x,
    y: avatarCentre.y,
    diameter: AVATAR.diameter * u,
    name: nameText,
    slot: "avatar",
    image: input.images.avatar ?? null,
    fill: accent,
    ink: contrastText(accent),
    font: bodyBold,
    track: avatarTracks.backing,
    inkTrack: avatarTracks.foreground,
    language,
  }, measure).pieces);

  const textX1 = rtl ? left + (MARK.gap + MARK.size) * u : left + (AVATAR.diameter + AVATAR.gap) * u;
  const textX2 = rtl ? right - (AVATAR.diameter + AVATAR.gap) * u : right - (MARK.gap + MARK.size) * u;
  const nameCap = titleBold.capHeight * name.sizePx;
  const handleCap = body.capHeight * handle.sizePx;
  const stackH = (name.lines.length > 0 ? nameCap : 0) + (handle.lines.length > 0 ? handleCap + (name.lines.length > 0 ? HANDLE.gap * u + 0.3 * name.sizePx : 0) : 0);
  const nameBaseline = avatarCentre.y - stackH / 2 + nameCap;
  const enter = (start: number): Step => ({ move: rise(14 * u), beat: introSpan(ph, start, start + 0.36) });
  const nameLine = name.lines[0];
  const identity: Piece[] = [];
  if (nameLine) {
    // Name and verified badge are one group at the layout's start edge (the name's room leaves space for the badge).
    const nameX = rtl ? textX2 - nameLine.width : textX1;
    identity.push(blockTextPiece(name, { id: "name", z: Z.text, fromMs, toMs, text: nameLine.text, fill: ink, anchor: "baseline-left", track: moveTrack({ x: nameX, y: nameBaseline }, enter(0.28), exit), language }));
    const badgeX = rtl ? nameX - (BADGE.gap + BADGE.size / 2) * u : nameX + nameLine.width + (BADGE.gap + BADGE.size / 2) * u;
    const badgeCentre = { x: badgeX, y: nameBaseline - nameCap / 2 };
    const drawing = icon("verified", BADGE.size * u);
    // The badge touches the name's ink box: it pops and leaves by scale at full opacity, and its
    // check fades on it, so it never fades over the name.
    const badgePop = introSpan(ph, 0.4, 0.76);
    const badge = moveTrack(badgeCentre, { move: popOpaque(0.3), beat: badgePop }, { move: shrinkOpaque(), beat: exit.beat });
    const checkFades = fadeFrames(introSpan(ph, 0.56, 0.76), { startMs: exit.beat.startMs, durMs: exit.beat.durMs / 2 });
    pieces.push({ id: "verified", kind: "shape", z: Z.badge, fromMs: badgePop.startMs, toMs, track: badge, path: drawing.body, fill: { colour: accent } });
    pieces.push({ id: "verified:check", kind: "shape", z: Z.badgeCheck, fromMs: badgePop.startMs, toMs, track: { ...badge, o: checkFades }, path: drawing.detail!, fill: { colour: contrastText(accent) } });
  }
  const handleLine = handle.lines[0];
  if (handleLine) {
    // Under the name at the layout's start edge, whatever the handle's own direction (an @handle in a right-to-left post).
    const handleX = rtl ? textX2 - handleLine.width : textX1;
    const baseline = nameLine ? nameBaseline + HANDLE.gap * u + 0.3 * name.sizePx + handleCap : avatarCentre.y + handleCap / 2;
    identity.push(blockTextPiece(handle, { id: "handle", z: Z.text, fromMs, toMs, text: handleLine.text, fill: muted, anchor: "baseline-left", track: moveTrack({ x: handleX, y: baseline }, enter(0.34), exit), language }));
  }
  // The name over the handle (their ink boxes can meet): they fade in turn.
  pieces.push(...inTurn(identity, introSpan(ph, 0.28, 0.7), exit.beat));
  const markCentre = { x: fromEnd((MARK.size / 2) * u), y: avatarCentre.y };
  const mark: ShapePiece = {
    id: "x-mark",
    kind: "shape",
    z: Z.text,
    fromMs,
    toMs,
    track: moveTrack(markCentre, { move: combine(pop(0.6), fade()), beat: introSpan(ph, 0.3, 0.66) }, exit),
    path: xMarkPath(MARK.size * u),
    fill: { colour: ink },
  };
  pieces.push(mark);

  post.lines.forEach((line, index) => {
    const at = lineAnchor(line, "start", left, right);
    const start = Math.min(0.38 + 0.06 * index, 0.58);
    pieces.push(blockTextPiece(post, { id: `body:${index}`, z: Z.text, fromMs, toMs, text: line.text, fill: ink, anchor: at.anchor, track: moveTrack({ x: at.x, y: top + postTop + line.baseline }, enter(start), exit), language }));
  });

  // The photo window: level, cover-fit, nothing drawn on it; it settles from a slightly smaller size.
  const photoCentre = { x: centre.x, y: top + photoTop + (PHOTO.height / 2) * u };
  const photoTracks = layered(moveTrack(photoCentre, { move: fadeScale(0.94), beat: introSpan(ph, 0.46, 0.96) }, exit), introSpan(ph, 0.46, 0.9));
  pieces.push(...photoSlot({
    id: "photo",
    z: Z.photo,
    fromMs,
    toMs,
    x: photoCentre.x,
    y: photoCentre.y,
    width: PHOTO.width * u,
    height: PHOTO.height * u,
    radius: PHOTO.radius * u,
    slot: "photo",
    image: input.images.photo ?? null,
    fill: mixColour(panelColour, ink, 0.12),
    ink: mixColour(panelColour, ink, 0.34),
    track: photoTracks.backing,
    inkTrack: photoTracks.foreground,
  }).pieces);

  // Footer: the action icons from the start edge, the metadata at the far edge.
  const footerY = top + footerTop + (FOOTER.icon / 2) * u;
  ICONS.forEach((name, index) => {
    const at = { x: fromStart((FOOTER.icon / 2 + index * FOOTER.spacing) * u), y: footerY };
    const start = 0.7 + 0.06 * index;
    pieces.push({
      id: `action:${name}`,
      kind: "shape",
      z: Z.text,
      fromMs,
      toMs,
      track: moveTrack(at, { move: pop(0.4), beat: introSpan(ph, start, start + 0.3) }, exit),
      path: icon(name, FOOTER.icon * u).body,
      fill: { colour: muted },
    });
  });
  const metaLine = meta.lines[0];
  if (metaLine) {
    // At the layout's far edge, whatever the metadata's own direction, clear of the icons.
    const metaX = rtl ? left : right - metaLine.width;
    pieces.push(blockTextPiece(meta, { id: "meta", z: Z.text, fromMs, toMs, text: metaLine.text, fill: muted, anchor: "baseline-left", track: moveTrack({ x: metaX, y: footerY + (body.capHeight * meta.sizePx) / 2 }, enter(0.74), exit), language }));
  }

  return { pieces, box: restBox(pieces, measure, ph, centre) };
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "tweet-card-photo": tweetCardPhoto,
};

export const imagePostProgram: GraphicProgram = {
  family: "image-post",
  build: (input) => (VARIANTS[input.variant] ?? tweetCardPhoto)(input),
};
