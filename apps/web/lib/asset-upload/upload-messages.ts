/**
 * Every message the upload engine shows, worded exactly as plan section 5.2.
 * Titles have no full stop; descriptions do. A message that can be fixed by a
 * bigger plan carries the tier to offer.
 */
import { isApiError } from "@narriflow/api-client";
import {
  type AssetUploadContentType,
  type AssetUploadKind,
  type AssetUploadUnsupportedReason,
  PLAN_CATALOG,
  type PricingTier,
  pricingTierSchema,
} from "@narriflow/validators";

export interface UploadMessage {
  title: string;
  description: string;
  /** The plan that would take this file, when an upgrade is the way forward. */
  upgradeTier?: PricingTier;
}

/** Where files are added from: the library's two sections, one tab of Media, or a picker that wants one kind. */
export type UploadSection = "font" | "media" | "image" | "video" | "audio";

const SECTION_KINDS: Readonly<Record<UploadSection, readonly AssetUploadKind[]>> = {
  font: ["font"],
  media: ["image", "video", "audio"],
  image: ["image"],
  video: ["video"],
  audio: ["audio"],
};

const SECTION_HELP: Readonly<Record<UploadSection, string>> = {
  font: "TTF, OTF or WOFF2, up to 20 MB.",
  media: "PNG, JPG, WebP, SVG, GIF, MP4, MOV, MP3, WAV or M4A. Up to 2 GB each (GIF 50 MB, SVG 10 MB).",
  image: "Upload a PNG, JPG, WebP, SVG or GIF.",
  video: "Upload an MP4 or MOV.",
  audio: "Upload an MP3, WAV or M4A.",
};

export function sectionAccepts(section: UploadSection, kind: AssetUploadKind): boolean {
  return SECTION_KINDS[section].includes(kind);
}

const KIB = 1024;
const MIB = 1024 * KIB;
const GIB = 1024 * MIB;

function trimmed(value: number): string {
  return value.toFixed(1).replace(/\.0$/, "");
}

/** "1.5 GB", "340 MB", "12 KB", "0 KB": binary units, named as the plan's caps are ("2 GB" is 2 GiB). */
export function formatBytes(bytes: number): string {
  const value = Math.max(0, bytes);
  // Nothing left reads as nothing; any positive amount under 1 KB rounds up to 1 KB.
  if (value === 0) return "0 KB";
  if (value >= GIB) return `${trimmed(value / GIB)} GB`;
  if (value >= MIB) return `${value >= 10 * MIB ? Math.round(value / MIB) : trimmed(value / MIB)} MB`;
  return `${Math.max(1, Math.round(value / KIB))} KB`;
}

const tierName = (tier: PricingTier) => PLAN_CATALOG[tier].name;
const storageOf = (tier: PricingTier) => `${trimmed(PLAN_CATALOG[tier].limits.libraryStorageBytes / GIB)} GB`;

export const MESSAGES = {
  tooMany: { title: "Add up to 20 files at a time", description: "The first 20 were added." },
  interrupted: { title: "Upload interrupted", description: "Check your connection and try again." },
  expired: { title: "Upload interrupted", description: "The upload took too long to finish. Try again." },
  duplicate: { title: "Already in your library", description: "" },
  addedAsPng: {
    title: "Added as PNG",
    description: "SVG and still GIF files are converted to PNG so they look the same in every export.",
  },
  deadline: { title: "Checking took too long", description: "Try again." },
  noPermission: { title: "You can't upload here", description: "Ask an owner, admin or editor." },
  rateLimited: { title: "Too many uploads at once", description: "Wait a minute and try again." },
  failed: { title: "Upload failed", description: "Something went wrong. Try again." },
  svgText: {
    title: "This SVG has live text",
    description: "Convert the text to outlines, or export a PNG, and upload that.",
  },
  svgUnsupported: { title: "This SVG couldn't be converted", description: "Export it as PNG and upload that." },
  gifUnsupported: {
    title: "This GIF can't be used",
    description:
      "Animated GIFs can be up to 2048 px a side, 1000 frames and 60 seconds, and large ones need fewer frames. Make it smaller or shorter and upload it again.",
  },
  codecUnsupported: {
    title: "This video can't be used",
    description: "It uses a format we can't play. Export it as an H.264 MP4 and upload that.",
  },
} as const satisfies Record<string, UploadMessage>;

export function tooLargeMessage(name: string, contentType: AssetUploadContentType | null): UploadMessage {
  let description = "Files can be up to 2 GB.";
  if (contentType === "image/gif") description = "GIFs can be up to 50 MB.";
  else if (contentType === "image/svg+xml") description = "SVGs can be up to 10 MB.";
  else if (contentType?.startsWith("font/") || contentType === "application/font-sfnt") {
    description = "Fonts can be up to 20 MB.";
  }
  return { title: `“${name}” is too large`, description };
}

export function emptyMessage(name: string): UploadMessage {
  return { title: `“${name}” is empty`, description: "Choose a file that has content." };
}

const REASON_KIND: Readonly<Record<Exclude<AssetUploadUnsupportedReason, "other">, AssetUploadKind>> = {
  heic: "image",
  avif: "image",
  mkv: "video",
  webm: "video",
  ogg: "audio",
  woff: "font",
};

/** A type the section can't take. A format the section knows of gets its own advice; anything else the section's help line. */
export function unsupportedMessage(reason: AssetUploadUnsupportedReason, section: UploadSection): UploadMessage {
  const generic = { title: "This file type isn't supported", description: SECTION_HELP[section] };
  if (reason === "other" || !sectionAccepts(section, REASON_KIND[reason])) return generic;
  switch (reason) {
    case "heic":
    case "avif":
      return { title: `${reason.toUpperCase()} isn't supported`, description: "Export the photo as JPG and upload that." };
    case "mkv":
      return { title: "MKV isn't supported", description: "Export the video as MP4 and upload that." };
    case "webm":
      return { title: "WebM isn't supported", description: "Export the video as MP4 and upload that." };
    case "ogg":
      return { title: "OGG isn't supported", description: "Upload an MP3, WAV or M4A." };
    case "woff":
      return { title: "WOFF isn't supported", description: "Upload the TTF, OTF or WOFF2 version of this font." };
  }
}

const KIND_WORD: Readonly<Record<AssetUploadKind, string>> = {
  image: "image",
  video: "video",
  audio: "audio file",
  font: "font",
};

export function unreadableMessage(name: string, kind: AssetUploadKind): UploadMessage {
  return { title: `“${name}” couldn't be read`, description: `The file is damaged or isn't a real ${KIND_WORD[kind]}.` };
}

/** The font limit, worded for the plan that hit it. `requiredTier` null means no plan has more. */
export function fontLimitMessage(limit: number | null, requiredTier: PricingTier | null): UploadMessage {
  if (requiredTier === null) {
    return { title: limit === null ? "You've reached your font limit" : `You've reached ${limit} fonts`, description: "Delete a font to add another." };
  }
  const offered = PLAN_CATALOG[requiredTier].limits.brandFonts;
  return {
    title: limit === null ? "You've used all your fonts" : `You've used all ${limit} fonts`,
    description: offered === null ? `${tierName(requiredTier)} includes more fonts.` : `${tierName(requiredTier)} includes ${offered} fonts.`,
    upgradeTier: requiredTier,
  };
}

export function storageFullMessage(sizeBytes: number, availableBytes: number, requiredTier: PricingTier | null): UploadMessage {
  const lead = `This file needs ${formatBytes(sizeBytes)} and you have ${formatBytes(availableBytes)} left.`;
  if (requiredTier === null) return { title: "Your library is full", description: `${lead} Delete files to make room.` };
  return {
    title: "Your library is full",
    description: `${lead} Delete files or upgrade to ${tierName(requiredTier)} for ${storageOf(requiredTier)}.`,
    upgradeTier: requiredTier,
  };
}

export function planRequiredMessage(requiredTier: PricingTier): UploadMessage {
  return {
    title: `Uploads need ${tierName(requiredTier)}`,
    description: `The Asset library needs the ${tierName(requiredTier)} plan.`,
    upgradeTier: requiredTier,
  };
}

function detailTier(details: Readonly<Record<string, unknown>> | undefined): PricingTier | null {
  const parsed = pricingTierSchema.safeParse(details?.requiredTier);
  return parsed.success ? parsed.data : null;
}

function detailNumber(details: Readonly<Record<string, unknown>> | undefined, key: string): number | null {
  const value = details?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export interface FailedFile {
  name: string;
  sizeBytes: number;
  kind: AssetUploadKind;
  contentType: AssetUploadContentType;
  section: UploadSection;
}

/**
 * A typed refusal of an offer or a `complete`, in plan 5.2's words, or null
 * when the error is not one the person can act on (network, 5xx, unknown).
 */
export function refusalMessage(error: unknown, file: FailedFile, currentTier: PricingTier): UploadMessage | null {
  if (!isApiError(error)) return null;
  const { details } = error;
  switch (error.code) {
    case "asset_library_storage_full":
      return storageFullMessage(file.sizeBytes, detailNumber(details, "availableBytes") ?? 0, detailTier(details));
    case "asset_library_font_limit_reached":
      return fontLimitMessage(
        detailNumber(details, "limit") ?? PLAN_CATALOG[currentTier].limits.brandFonts,
        detailTier(details),
      );
    case "plan_feature_required":
    case "plan_limit_reached": {
      const tier = detailTier(details);
      return tier ? planRequiredMessage(tier) : { title: MESSAGES.failed.title, description: error.message };
    }
    case "asset_upload_type_unsupported": {
      const reason = details?.reason;
      const known = ["heic", "avif", "mkv", "webm", "ogg", "woff"] as const;
      return unsupportedMessage(
        known.includes(reason as (typeof known)[number]) ? (reason as AssetUploadUnsupportedReason) : "other",
        file.section,
      );
    }
    case "asset_upload_too_large":
      return tooLargeMessage(file.name, file.contentType);
    case "asset_upload_empty":
      return emptyMessage(file.name);
    case "asset_upload_expired":
      return MESSAGES.expired;
    case "asset_upload_size_mismatch":
    case "asset_upload_object_missing":
      return unreadableMessage(file.name, file.kind);
    case "capability_denied":
      return MESSAGES.noPermission;
    case "rate_limited":
      return MESSAGES.rateLimited;
    default:
      return error.status >= 400 && error.status < 500 && error.status !== 408
        ? { title: MESSAGES.failed.title, description: error.message || MESSAGES.failed.description }
        : null;
  }
}

/** A failed validation job's code, in plan 5.2's words. */
export function jobFailureMessage(code: string | null, file: FailedFile, currentTier: PricingTier): UploadMessage {
  switch (code) {
    case "visual_asset_codec_unsupported":
      return MESSAGES.codecUnsupported;
    case "visual_asset_svg_text":
      return MESSAGES.svgText;
    case "visual_asset_svg_unsupported":
      return MESSAGES.svgUnsupported;
    case "visual_asset_gif_unsupported":
      return MESSAGES.gifUnsupported;
    case "brand_font_cap_reached": {
      const limit = PLAN_CATALOG[currentTier].limits.brandFonts;
      return fontLimitMessage(limit, currentTier === "business" ? null : "business");
    }
    case "asset_validation_deadline":
      return MESSAGES.deadline;
    default:
      return unreadableMessage(file.name, file.kind);
  }
}
