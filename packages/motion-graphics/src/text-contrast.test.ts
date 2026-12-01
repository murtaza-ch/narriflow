import { describe, expect, test } from "bun:test";
import { evaluatePiece, type Measure, type Piece, pieceBounds, type ShapePiece } from "@narriflow/caption-scene";
import { captionFontFilePath, shapeCaptionRun } from "@narriflow/caption-fonts";
import { captionFontFace, motionGraphicTemplateDurationSec, motionGraphicTemplates } from "@narriflow/validators";
import { buildMotionGraphic } from "./build";
import { contrastRatio, SMALL_TEXT_CONTRAST } from "./kit/colour";
import { shapeOutlineCovers } from "./kit/stacking";

/**
 * Held copy against the colour actually behind it, for every template's defaults: at the middle of the
 * hold, each opaque text piece is sampled at eleven points across its measured bounds, and each point is
 * checked against the topmost opaque shape fill under it (painted below the text, inside its own clip).
 * Small copy (under 24 px on the 1080 px square canvas) needs 4.5:1, larger copy 3:1. Points the text's
 * clip hides, points a later opaque text piece covers, and points with no opaque backing (copy exposed on
 * footage, carried by its contour) are not judged; the suite reports how many points it judged.
 */

/** HarfBuzz shaping of the requested face: the worker's widths for Latin text. */
const measure: Measure = (text, face, sizePx, letterSpacingEm) => {
  const font = captionFontFace(face);
  const run = shapeCaptionRun(captionFontFilePath(font.file), text);
  return {
    advance: run.advanceEm * sizePx + letterSpacingEm * sizePx * Math.max(0, run.clusters.length - 1),
    inkTop: -run.inkTopEm * sizePx,
    inkBottom: run.inkBottomEm * sizePx,
    ascent: font.ascent * sizePx,
    descent: font.descent * sizePx,
  };
};

const LARGE_TEXT_PX = 24;
const LARGE_TEXT_CONTRAST = 3;
const OPAQUE = 0.98;
const SAMPLES = [0.05, 0.15, 0.25, 0.35, 0.45, 0.5, 0.55, 0.65, 0.75, 0.85, 0.95];
/** Deliberate low-contrast copy, by `templateId:pieceId` (without the `mg:<graphic>:` prefix). */
const ALLOWED: ReadonlySet<string> = new Set([
  // The crossed-out statement: where its strike strokes cross it, the copy is meant to be struck, not read.
  "comparison-mark-cross-out-replacement:before:0",
]);

type Pose = ReturnType<typeof evaluatePiece>;
const insideClip = (pose: Pose, x: number, y: number) => {
  // A rounded clip is local to the piece's pivot; only the rectangle form is a canvas box.
  if (!pose.clip || pose.clip.radius !== undefined) return true;
  const inside = x >= pose.clip.x1 && x <= pose.clip.x2 && y >= pose.clip.y1 && y <= pose.clip.y2;
  return inside !== pose.clip.inverse;
};

describe("held copy contrast", () => {
  test("every template's default copy reaches 4.5:1 (small) or 3:1 (large) on the backing behind it", () => {
    const failures = new Map<string, string>();
    let judged = 0;
    const canvas = { width: 1080, height: 1080 };
    for (const template of motionGraphicTemplates) {
      const durationMs = motionGraphicTemplateDurationSec(template) * 1000;
      const built = buildMotionGraphic(
        { id: "g", templateId: template.id, centerX: template.defaults.centerX, centerY: template.defaults.centerY, scale: template.defaults.scale ?? 1, fields: {}, images: {}, fonts: {}, colours: {} },
        { canvas, measure, fromMs: 0, toMs: durationMs, zBase: 0 },
      )!;
      const t = durationMs / 2;
      const painted = built.pieces
        .map((piece, index) => ({ piece, index, pose: evaluatePiece(piece, t) }))
        .sort((a, b) => a.piece.z - b.piece.z || a.index - b.index);
      const visibleText = painted.filter(({ piece, pose }) => piece.kind === "text" && pose.visible && pose.o >= OPAQUE && (piece.fillAlpha ?? 1) >= OPAQUE);
      for (const { piece, pose } of visibleText) {
        const text = piece as Extract<Piece, { kind: "text" }>;
        const bounds = pieceBounds(text, t, measure);
        if (!bounds) continue;
        const order = painted.findIndex((entry) => entry.piece === piece);
        const y = (bounds.y1 + bounds.y2) / 2;
        for (const fraction of SAMPLES) {
          const x = bounds.x1 + (bounds.x2 - bounds.x1) * fraction;
          if (!insideClip(pose, x, y)) continue;
          const coveredByLaterText = painted.slice(order + 1).some((entry) => {
            if (entry.piece.kind !== "text" || !entry.pose.visible || entry.pose.o < OPAQUE) return false;
            const box = pieceBounds(entry.piece, t, measure);
            return box !== null && x >= box.x1 && x <= box.x2 && y >= box.y1 && y <= box.y2;
          });
          if (coveredByLaterText) continue;
          const backing = painted
            .slice(0, order)
            .reverse()
            .find(({ piece: under, pose: underPose }) => under.kind === "shape" && under.fill !== undefined && (under.fill.alpha ?? 1) * underPose.o >= OPAQUE && underPose.visible && insideClip(underPose, x, y) && shapeOutlineCovers(under as ShapePiece, t, x, y));
          if (!backing) continue;
          judged += 1;
          const ink = pose.colour;
          const behind = backing.pose.colour;
          const floor = text.sizePx < LARGE_TEXT_PX ? SMALL_TEXT_CONTRAST : LARGE_TEXT_CONTRAST;
          const ratio = contrastRatio(ink, behind);
          const pieceId = text.id.replace(/^mg:g:/, "");
          if (ratio < floor && !ALLOWED.has(`${template.id}:${pieceId}`))
            failures.set(`${template.id}:${pieceId}`, `${template.id} ${pieceId} "${text.text}" ${ink} on ${behind} (${backing.piece.id.replace(/^mg:g:/, "")}) ${ratio.toFixed(2)} < ${floor}`);
        }
      }
    }
    // Coverage: the catalogue's defaults hold thousands of judged points; a collapse means the sampling broke.
    expect(judged).toBeGreaterThan(8000);
    expect([...failures.values()]).toEqual([]);
  });
});
