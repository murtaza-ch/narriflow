import { type ImagePiece, imagePieceProblem, type Track } from "@narriflow/caption-scene";
import type { ImageSlotWindow } from "./avatar";

/**
 * Image slots draw their upload (spec 2.6, ticket 10). A slot helper (`avatar`, `photoSlot`) returns
 * this piece in place of its placeholder when the slot has an image, so a program that routes
 * through the helper shows the upload with no change of its own.
 *
 * The image fills the slot's window cover-fit in the slot's mask and moves with the placeholder's
 * own track, which may only move it (x, y), scale it uniformly (sx = sy) and fade it (o): the
 * worker composites it with FFmpeg `overlay`. The piece keeps the placeholder's z; nothing drawn
 * later in the graphic may cover it (`imageOverdrawAt`), because the worker composites every image
 * of a graphic over all of the graphic's vector pieces.
 */
export interface SlotImageOptions {
  readonly id: string;
  readonly z: number;
  readonly fromMs: number;
  readonly toMs: number;
  /** The placeholder's (backing's) track, pivot at the window's centre. */
  readonly track: Track;
}

const sameFrames = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The image piece of `slot`, or null when the slot has nothing uploaded. Throws on a track an image cannot follow. */
export function slotImagePiece(slot: ImageSlotWindow, options: SlotImageOptions): ImagePiece | null {
  if (!slot.source) return null;
  const { x, y, sx, sy, o, ...rest } = options.track;
  if (!sameFrames(sy, sx)) {
    throw new Error(`image slot ${slot.key}: an image scales uniformly (sx and sy must be the same frames)`);
  }
  const extra = Object.entries(rest).find(([, frames]) => frames !== undefined);
  if (extra) throw new Error(`image slot ${slot.key}: an image only moves, scales and fades; it cannot animate ${extra[0]}`);
  const piece: ImagePiece = {
    id: options.id,
    kind: "image",
    z: options.z,
    fromMs: options.fromMs,
    toMs: options.toMs,
    slot: slot.key,
    source: { id: slot.source.id, fingerprint: slot.source.fingerprint },
    width: slot.width,
    height: slot.height,
    mask: slot.mask,
    track: { ...(x ? { x } : {}), ...(y ? { y } : {}), ...(sx ? { sx } : {}), ...(o ? { o } : {}) },
  };
  const problem = imagePieceProblem(piece);
  if (problem) throw new Error(problem);
  return piece;
}
