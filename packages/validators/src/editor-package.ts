import { z } from "zod";
import { clipAspectRatioSchema } from "./aspect-ratio";

/** What a Render Group makes from a frozen clip: the finished MP4, or an Editor
 * Package, the same clip as layers for a desktop editor. */
export const renderDeliverableSchema = z.enum(["video", "editor_package"]);
export type RenderDeliverable = z.infer<typeof renderDeliverableSchema>;

/** The longest clip a package is made for, in edited seconds. */
export const EDITOR_PACKAGE_MAX_CLIP_SEC = 600;
/** Transparent layer files in one package: titles, graphics, captions, logo and fades. */
export const EDITOR_PACKAGE_MAX_PIECES = 2000;
export const EDITOR_PACKAGE_MAX_BYTES = 8 * 1024 ** 3;
/** Original footage kept before and after the clip, so an editor can extend a shot. */
export const EDITOR_PACKAGE_SOURCE_PAD_SEC = 30;
/** Packages one Workspace can have in progress. */
export const EDITOR_PACKAGE_WORKSPACE_IN_FLIGHT = 2;
/** Packages in progress everywhere. Modal runs six at once and queues the rest. */
export const EDITOR_PACKAGE_GLOBAL_IN_FLIGHT = 24;
/** A package can be downloaded for a day after it is ready. It can always be made again. */
export const EDITOR_PACKAGE_RETENTION_MS = 24 * 60 * 60 * 1000;
/** The stored file outlives its last download link by this long, so a download that already started can finish. */
export const EDITOR_PACKAGE_DRAIN_MS = 3 * 60 * 60 * 1000;
/** The longest a download link works. It never works past the package's own expiry. */
export const EDITOR_PACKAGE_LINK_TTL_SEC = 60 * 60;

const id = z.uuid();

/** One live package of one format of an export. A package that expired, or was never made, is absent rather than a status. */
export const editorPackageViewSchema = z.strictObject({
  id,
  variantId: id,
  aspectRatio: clipAspectRatioSchema,
  status: z.enum(["preparing", "ready", "failed"]),
  /** 0 to 100 while preparing, else null. */
  progress: z.number().min(0).max(100).nullable(),
  sizeBytes: z.number().int().nonnegative().nullable(),
  /** When downloads end. Set once the package is ready. */
  expiresAt: z.iso.datetime().nullable(),
  failure: z.strictObject({ code: z.string().min(1).max(100), message: z.string().min(1).max(1000) }).nullable(),
});
export type EditorPackageView = z.infer<typeof editorPackageViewSchema>;

/** `variantId` picks the format, and may be left out when the export has one. */
export const createEditorPackageRequestSchema = z.strictObject({ variantId: id.optional() });
export type CreateEditorPackageRequest = z.infer<typeof createEditorPackageRequestSchema>;

export const editorPackageDownloadSchema = z.strictObject({
  downloadUrl: z.url(),
  fileName: z.string().min(1).max(200),
  /** When this link stops working. */
  linkExpiresAt: z.iso.datetime(),
  /** When the package itself is no longer available. */
  packageExpiresAt: z.iso.datetime(),
});
export type EditorPackageDownload = z.infer<typeof editorPackageDownloadSchema>;
