import { z } from "zod";
import { audioAssetKindSchema } from "./audio-asset";
import {
  ASSET_LIBRARY_CONVERTED_MAX_BYTES,
  ASSET_LIBRARY_FONT_MAX_BYTES,
  ASSET_LIBRARY_GIF_MAX_BYTES,
  ASSET_LIBRARY_MEDIA_MAX_BYTES,
  ASSET_LIBRARY_SVG_MAX_BYTES,
  pricingTierSchema,
} from "./pricing";

/** What an Asset Upload becomes once validated. */
export const assetUploadKindSchema = z.enum(["font", "image", "video", "audio"]);
export type AssetUploadKind = z.infer<typeof assetUploadKindSchema>;

interface AssetUploadType {
  kind: AssetUploadKind;
  /** Largest accepted file. */
  maxBytes: number;
  /** The stored bytes may differ from the upload (SVG, GIF): the quota holds the largest stored PNG. */
  converted: boolean;
}

const media = (kind: AssetUploadKind): AssetUploadType => ({ kind, maxBytes: ASSET_LIBRARY_MEDIA_MAX_BYTES, converted: false });

/** Every type the Asset Library knows, by canonical content type (plan D2, D3). Whether one is accepted
 * today is `ASSET_UPLOAD_ENABLED_TYPES`. */
export const ASSET_UPLOAD_TYPES = {
  "image/png": media("image"),
  "image/jpeg": media("image"),
  "image/webp": media("image"),
  "image/svg+xml": { kind: "image", maxBytes: ASSET_LIBRARY_SVG_MAX_BYTES, converted: true },
  "image/gif": { kind: "image", maxBytes: ASSET_LIBRARY_GIF_MAX_BYTES, converted: true },
  "video/mp4": media("video"),
  "video/quicktime": media("video"),
  "audio/mpeg": media("audio"),
  "audio/wav": media("audio"),
  "audio/x-wav": media("audio"),
  "audio/mp4": media("audio"),
  "audio/x-m4a": media("audio"),
  "font/ttf": { kind: "font", maxBytes: ASSET_LIBRARY_FONT_MAX_BYTES, converted: false },
  "font/otf": { kind: "font", maxBytes: ASSET_LIBRARY_FONT_MAX_BYTES, converted: false },
  "font/woff2": { kind: "font", maxBytes: ASSET_LIBRARY_FONT_MAX_BYTES, converted: false },
  "application/font-sfnt": { kind: "font", maxBytes: ASSET_LIBRARY_FONT_MAX_BYTES, converted: false },
} as const satisfies Record<string, AssetUploadType>;
export type AssetUploadContentType = keyof typeof ASSET_UPLOAD_TYPES;

/** The types an offer accepts: everything the validation executor and publication handle. */
export const ASSET_UPLOAD_ENABLED_TYPES: readonly AssetUploadContentType[] = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/svg+xml",
  "image/gif",
  "video/mp4",
  "video/quicktime",
  "audio/mpeg",
  "audio/wav",
  "audio/x-wav",
  "audio/mp4",
  "audio/x-m4a",
  "font/ttf",
  "font/otf",
  "font/woff2",
  "application/font-sfnt",
];

/** Why a type is refused, so the message can name the format. */
export const assetUploadUnsupportedReasonSchema = z.enum(["heic", "avif", "mkv", "webm", "ogg", "woff", "other"]);
export type AssetUploadUnsupportedReason = z.infer<typeof assetUploadUnsupportedReasonSchema>;

/** Types a browser reports when it does not know the file; the extension decides instead. */
const GENERIC_CONTENT_TYPES = new Set(["", "application/octet-stream", "binary/octet-stream"]);

const EXTENSION_TYPES: Readonly<Record<string, string>> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", svg: "image/svg+xml", gif: "image/gif",
  mp4: "video/mp4", mov: "video/quicktime",
  mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4",
  ttf: "font/ttf", otf: "font/otf", woff2: "font/woff2",
  heic: "image/heic", heif: "image/heif", avif: "image/avif", mkv: "video/x-matroska", webm: "video/webm",
  ogg: "audio/ogg", oga: "audio/ogg", ogv: "video/ogg", opus: "audio/ogg", woff: "font/woff",
};

const UNSUPPORTED_REASONS: Readonly<Record<string, AssetUploadUnsupportedReason>> = {
  "image/heic": "heic", "image/heif": "heic", "image/heic-sequence": "heic", "image/heif-sequence": "heic",
  "image/avif": "avif",
  "video/x-matroska": "mkv", "video/matroska": "mkv", "audio/x-matroska": "mkv",
  "video/webm": "webm", "audio/webm": "webm",
  "audio/ogg": "ogg", "video/ogg": "ogg", "application/ogg": "ogg", "audio/opus": "ogg",
  "font/woff": "woff", "application/font-woff": "woff", "application/x-font-woff": "woff",
};

function extensionOf(filename: string): string {
  const dot = filename.lastIndexOf(".");
  return dot < 0 ? "" : filename.slice(dot + 1).trim().toLowerCase();
}

export type AssetUploadClassification =
  | { ok: true; contentType: AssetUploadContentType; kind: AssetUploadKind; maxBytes: number; converted: boolean }
  | { ok: false; reason: AssetUploadUnsupportedReason };

/**
 * The canonical content type, kind and cap of a file, from its declared type, or from its extension when the
 * declared type is empty or generic. `application/font-sfnt` names TrueType and OpenType alike, so the extension
 * picks between them. The returned `contentType` is the one the upload must be stored with.
 */
export function classifyAssetUpload(input: { filename: string; contentType: string }): AssetUploadClassification {
  const declared = input.contentType.split(";")[0]!.trim().toLowerCase();
  const extension = extensionOf(input.filename);
  let type = GENERIC_CONTENT_TYPES.has(declared) ? (EXTENSION_TYPES[extension] ?? "") : declared;
  if (type === "application/font-sfnt") type = extension === "otf" ? "font/otf" : "font/ttf";
  if (!(type in ASSET_UPLOAD_TYPES) || !ASSET_UPLOAD_ENABLED_TYPES.includes(type as AssetUploadContentType)) {
    return { ok: false, reason: UNSUPPORTED_REASONS[type] ?? "other" };
  }
  const contentType = type as AssetUploadContentType;
  return { ok: true, contentType, ...ASSET_UPLOAD_TYPES[contentType] };
}

/** The bytes the quota holds for an upload: its size, or at least the largest stored PNG when the stored file
 * may be a conversion (plan D2). */
export function assetUploadReservedBytes(classification: { converted: boolean }, sizeBytes: number): number {
  return classification.converted ? Math.max(sizeBytes, ASSET_LIBRARY_CONVERTED_MAX_BYTES) : sizeBytes;
}

/** The body of `POST /asset-library/uploads`. Size, emptiness and type are judged by the service, so it can answer
 * with its own codes. A font uploads like any other file: no licence question (owner, 2026-12-08). */
export const assetUploadOfferSchema = z.strictObject({
  filename: z.string().trim().min(1).max(255),
  contentType: z.string().trim().max(255),
  sizeBytes: z.number().int(),
  fingerprint: z.string().regex(/^[a-fA-F0-9]{64}$/).transform((value) => value.toLowerCase()),
  audioKind: audioAssetKindSchema.optional(),
});
export type AssetUploadOffer = z.input<typeof assetUploadOfferSchema>;

export const assetUploadIdSchema = z.string().uuid();

/** Optional browser-extracted poster frame sent on video upload `complete` (max ~512 KiB decoded). */
export const assetUploadPosterSchema = z.strictObject({
  contentType: z.enum(["image/jpeg", "image/webp", "image/png"]),
  data: z.string().min(16).max(700_000).regex(/^[A-Za-z0-9+/=]+$/),
});
export type AssetUploadPoster = z.infer<typeof assetUploadPosterSchema>;

/** Optional JSON body of `POST /asset-library/uploads/:id/complete`. */
export const assetUploadCompleteSchema = z.strictObject({
  poster: assetUploadPosterSchema.optional(),
});
export type AssetUploadCompleteInput = z.input<typeof assetUploadCompleteSchema>;

export type AssetUploadOfferResult =
  | { status: "upload"; uploadId: string; uploadUrl: string; contentType: AssetUploadContentType; expiresAt: Date }
  | { status: "duplicate"; kind: AssetUploadKind; assetId: string };

/** The kind a library row shows as. A visual row is an image or a video; an audio row is audio. */
export const assetLibraryMediaKindSchema = z.enum(["image", "video", "audio"]);
export type AssetLibraryMediaKind = z.infer<typeof assetLibraryMediaKindSchema>;

/** The media tabs: All, Images, Videos, Audio. */
export const assetLibraryMediaFilterSchema = z.enum(["all", "image", "video", "audio"]);
export type AssetLibraryMediaFilter = z.infer<typeof assetLibraryMediaFilterSchema>;

/** The table a library row lives in; a read by id names it. */
export const assetLibraryMediaSourceSchema = z.enum(["visual", "audio"]);
export type AssetLibraryMediaSource = z.infer<typeof assetLibraryMediaSourceSchema>;

export const ASSET_LIBRARY_PAGE_MAX = 48;

/** `GET /asset-library/media`. The cursor is opaque; the service refuses one that is not this list's. */
export const assetLibraryMediaListQuerySchema = z.strictObject({
  kind: assetLibraryMediaFilterSchema.default("all"),
  cursor: z.string().min(1).max(512).optional(),
  limit: z.coerce.number().int().min(1).max(ASSET_LIBRARY_PAGE_MAX).default(ASSET_LIBRARY_PAGE_MAX),
});
export type AssetLibraryMediaListQuery = z.input<typeof assetLibraryMediaListQuerySchema>;

/** One live library file: the shape of the list, the read by id and a duplicate offer. */
export const assetLibraryMediaRowSchema = z.strictObject({
  id: z.string().uuid(),
  kind: assetLibraryMediaKindSchema,
  /** True only for an animated image (a stored GIF). */
  animated: z.boolean(),
  title: z.string(),
  contentType: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  /** Null for audio. */
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  durationSec: z.number().nullable(),
  fingerprint: z.string(),
  /** A signed URL for the tile picture; null for audio and for a row with no thumbnail. */
  thumbnailUrl: z.string().nullable(),
  /** ISO 8601, UTC. */
  createdAt: z.string(),
});
export type AssetLibraryMediaRow = z.infer<typeof assetLibraryMediaRowSchema>;

export const assetLibraryMediaPageSchema = z.strictObject({
  items: z.array(assetLibraryMediaRowSchema),
  nextCursor: z.string().nullable(),
});
export type AssetLibraryMediaPage = z.infer<typeof assetLibraryMediaPageSchema>;

/** A read, access or delete of one file: its id and the table it lives in. */
export const assetLibraryMediaTargetSchema = z.strictObject({
  id: z.string().uuid(),
  kind: assetLibraryMediaSourceSchema,
});
export type AssetLibraryMediaTarget = z.infer<typeof assetLibraryMediaTargetSchema>;

/** How long an access URL (`GET /asset-library/media/:id/access`) is signed for. The Studio refreshes before then. */
export const ASSET_LIBRARY_ACCESS_URL_SECONDS = 15 * 60;

export const assetLibraryAccessSchema = z.strictObject({
  url: z.string(),
  /** ISO 8601, UTC. */
  expiresAt: z.string(),
});
export type AssetLibraryAccess = z.infer<typeof assetLibraryAccessSchema>;

/** `GET /asset-library/summary`: the storage meter, the font count and what the viewer may do. */
export const assetLibrarySummarySchema = z.strictObject({
  storage: z.strictObject({
    usedBytes: z.number().int().nonnegative(),
    reservedBytes: z.number().int().nonnegative(),
    limitBytes: z.number().int().nonnegative(),
  }),
  /** `limit` is null when the plan has no font cap. */
  fonts: z.strictObject({ used: z.number().int().nonnegative(), limit: z.number().int().nonnegative().nullable() }),
  /** Why this Workspace's plan cannot upload, or null when it can. */
  requirement: z.strictObject({ requiredTier: pricingTierSchema.nullable(), message: z.string() }).nullable(),
  canManage: z.boolean(),
});
export type AssetLibrarySummary = z.infer<typeof assetLibrarySummarySchema>;

/** A real calendar instant that prints back unchanged (no month 13, Feb 30 or 24:00), from year 1: Postgres has no year 0. */
function isRealUtcInstant(text: string) {
  const time = Date.parse(text);
  return Number.isFinite(time) && !text.startsWith("0000") && new Date(time).toISOString() === text;
}

/** Where a page ends: the `(createdAt, id)` of its last row, bound to the Workspace and tab it was cut for. */
const assetLibraryCursorSchema = z.strictObject({
  w: z.string().uuid(),
  k: assetLibraryMediaFilterSchema,
  /** `createdAt` as the database prints it: UTC, millisecond precision. */
  t: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/).refine(isRealUtcInstant),
  i: z.string().uuid(),
});
export type AssetLibraryCursor = z.infer<typeof assetLibraryCursorSchema>;

export function encodeAssetLibraryCursor(cursor: AssetLibraryCursor): string {
  return btoa(JSON.stringify(cursor)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The cursor, or null when the text is not one this module encoded. */
export function decodeAssetLibraryCursor(text: string): AssetLibraryCursor | null {
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(text)) return null;
    const parsed = assetLibraryCursorSchema.safeParse(JSON.parse(atob(text.replace(/-/g, "+").replace(/_/g, "/"))));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** `?kind` of a read, usage or delete of one file: the table it lives in. */
export const assetLibraryMediaKindQuerySchema = z.strictObject({ kind: assetLibraryMediaSourceSchema });
export type AssetLibraryMediaKindQuery = z.infer<typeof assetLibraryMediaKindQuerySchema>;

/** `GET /asset-library/media/:id/access`. `download=1` signs the URL to save as a named file. */
export const assetLibraryMediaAccessQuerySchema = z.strictObject({
  kind: assetLibraryMediaSourceSchema,
  download: z.enum(["0", "1"]).optional(),
});
export type AssetLibraryMediaAccessQuery = z.infer<typeof assetLibraryMediaAccessQuerySchema>;
