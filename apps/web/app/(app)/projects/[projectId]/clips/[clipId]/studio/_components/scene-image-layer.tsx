"use client";

/**
 * Image pieces in the Studio's Scene painter (Motion Graphic image slots, motion-graphics spec 2.6). An
 * image fills its window cover-fit (`object-fit: cover`, centred), masked to an inscribed ellipse or a
 * rounded rectangle, centred on the piece's anchor; the painter's container carries the pose (position,
 * uniform scale) and this element's opacity the track's fade, as for every other paint layer. The worker
 * composites the same picture with FFmpeg `overlay` (apps/media/src/motion-graphic-images.ts).
 */

import { type ImagePiece, imageSourceKey } from "@narriflow/caption-scene";

const px = (value: number) => `${Math.round(value * 1000) / 1000}px`;

/** The key an image piece's URL is found under in `CaptionSceneLayers`' `imageUrls`. */
export const sceneImageKey = (piece: ImagePiece) => imageSourceKey(piece.source);

export function SceneImageLayer({ piece, url, scale, layerIndex }: { piece: ImagePiece; url: string | undefined; scale: number; layerIndex: number }) {
  const origin = piece.origin ?? { dx: 0, dy: 0 };
  const radius = piece.mask === "circle" ? "50%" : px(piece.mask.radius * scale);
  const box = {
    position: "absolute",
    left: px((-piece.width / 2 - origin.dx) * scale),
    top: px((-piece.height / 2 - origin.dy) * scale),
    width: px(piece.width * scale),
    height: px(piece.height * scale),
    borderRadius: radius,
    pointerEvents: "none",
  } as const;
  // No URL (still resolving): an empty layer keeps the painter's layer indexes, and nothing is drawn.
  if (!url) return <span aria-hidden="true" data-scene-layer={layerIndex} style={box} />;
  return <img alt="" aria-hidden="true" data-scene-layer={layerIndex} src={url} draggable={false} decoding="async" style={{ ...box, objectFit: "cover", objectPosition: "50% 50%", display: "block" }} />;
}
