/**
 * Uploads in Motion Graphic image slots, in the Studio (motion-graphics spec 2.6). The composition plan
 * draws an upload only when it is `available` (else the slot's placeholder, with a notice); the Studio
 * can show an upload when it knows the asset (bootstrap or a fresh upload), it is an image and has a
 * picture URL. The painter finds that URL by `id:fingerprint`.
 */

import type { CompositionAssetAvailability } from "@narriflow/composition-plan";
import type { StudioMotionGraphic } from "@narriflow/validators";
import { compositionAssetRef } from "@narriflow/composition-plan";
import type { StudioVisualAsset } from "./studio-shell";

const keyOf = (asset: { id: string; fingerprint: string }) => `${asset.id}:${asset.fingerprint}`;

/** Picture URLs of the images the Studio knows, by `id:fingerprint`. */
export function motionGraphicImageUrls(assets: readonly StudioVisualAsset[]): ReadonlyMap<string, string> {
  return new Map(assets.flatMap((asset) => (asset.kind === "image" && asset.accessUrl ? [[keyOf(asset), asset.accessUrl] as const] : [])));
}

/** The plan's availability of every upload the graphics hold, or undefined when they hold none. */
export function motionGraphicImageAvailability(
  graphics: readonly Pick<StudioMotionGraphic, "images">[],
  assets: readonly StudioVisualAsset[],
): Record<string, CompositionAssetAvailability> | undefined {
  const urls = motionGraphicImageUrls(assets);
  const entries = graphics.flatMap((graphic) => Object.values(graphic.images)).map((reference) => {
    const key = keyOf(reference);
    return [key, urls.has(key) ? { state: "available" as const, ref: compositionAssetRef("visual_asset", key) } : { state: "failed" as const }] as const;
  });
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}
