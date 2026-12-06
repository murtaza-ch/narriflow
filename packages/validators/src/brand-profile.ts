import { z } from "zod";
import { brandTemplateSnapshotSchema } from "./brand-template";
import { logoCenterSchema, logoPositionSchema } from "./logo-position";
import { layoutPreferencesSchema } from "./scene-layout";

const idSchema = z.string().uuid();
const fingerprintSchema = z.string().regex(/^[a-f0-9]{64}$/i);
const hexColorSchema = z.string().regex(/^#[0-9A-Fa-f]{6}$/);
const boundedTermsSchema = z.array(z.string().trim().min(1).max(80)).max(50);

export const brandVoiceGuidanceSchema = z
  .object({
    audience: z.string().trim().max(500).default(""),
    tone: boundedTermsSchema.default([]),
    preferredTerms: boundedTermsSchema.default([]),
    blockedTerms: boundedTermsSchema.default([]),
    hashtagGuidance: z.string().trim().max(500).default(""),
  })
  .strict();

/** The file types and size a brand logo may have. SVG is allowed here: a logo
 * is not a Visual Asset and never goes through its validation. */
export const brandLogoContentTypeSchema = z.enum(["image/png", "image/svg+xml", "image/jpeg", "image/webp"]);
export const BRAND_LOGO_MAX_BYTES = 2 * 1024 * 1024;

/** The brand's one logo: an immutable storage key under the owner's logo prefix
 * and how it sits on a clip. New Projects freeze it into their style snapshot. */
export const brandLogoSchema = z.strictObject({
  storageKey: z.string().min(1).max(1024),
  position: logoPositionSchema.default("bot-right"),
  opacity: z.number().int().min(10).max(100).default(80),
  scalePct: z.number().int().min(5).max(40).default(15),
  /** A free placement; null sits the logo at `position`. */
  center: logoCenterSchema.nullable().default(null),
});

export const brandVisualIdentitySchema = z
  .object({
    primaryColor: hexColorSchema.default("#FFFFFF"),
    secondaryColor: hexColorSchema.default("#111522"),
    accentColor: hexColorSchema.nullable().default(null),
    logo: brandLogoSchema.nullable().default(null),
  })
  .strict();

export const brandApprovalRuleSchema = z.enum([
  "none",
  "approval_required",
]);

/** One Brand Profile audio reference, frozen into the Project: the id the
 * editor and renderer resolve (`studioEdits.music.blocks[].assetId` / `sfx[].assetId`),
 * plus the display fields the Studio lists without a lookup. */
export const brandAudioReferenceSchema = z.strictObject({
  assetId: idSchema,
  title: z.string().trim().min(1).max(120),
  durationSec: z.number().finite().min(0),
});

/** The profile's tracks in attachment order. `music[0]` is the default
 * background music for the Project's clips; `sfx` is offered first in Studio. */
export const brandAudioSnapshotSchema = z.strictObject({
  music: z.array(brandAudioReferenceSchema).max(50),
  sfx: z.array(brandAudioReferenceSchema).max(50),
});

export const brandProfileSnapshotSchema = z.strictObject({
  version: z.literal(1),
  profileId: idSchema,
  profileRevision: z.number().int().positive(),
  name: z.string().trim().min(1).max(80),
  identity: brandVisualIdentitySchema,
  voice: brandVoiceGuidanceSchema,
  approvalRule: brandApprovalRuleSchema,
  style: brandTemplateSnapshotSchema.nullable(),
  audio: brandAudioSnapshotSchema,
  /** Which layouts AI may use per output ratio; a snapshot frozen before kits had layouts reads as the defaults. */
  layout: layoutPreferencesSchema,
});

/**
 * Layout preferences a create or update may carry. Without the schema's
 * default: an update that omits it keeps the stored layout (a `.default()`
 * would survive `.partial()` and reset it on every PATCH).
 */
const brandLayoutInputSchema = layoutPreferencesSchema.unwrap();

export const brandProfileCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    /** Derived from the name when omitted; either way the service adds a `-N` suffix when it is taken. */
    slug: z.string().trim().min(1).max(80).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).optional(),
    identity: brandVisualIdentitySchema.optional(),
    voice: brandVoiceGuidanceSchema.optional(),
    /** Omitted: the kit reads as the default layouts until it is edited. */
    layout: brandLayoutInputSchema.optional(),
    approvalRule: brandApprovalRuleSchema.default("none"),
    defaultTemplateId: idSchema.nullable().optional(),
  })
  .strict();

export const brandProfileUpdateSchema = brandProfileCreateSchema
  .omit({ slug: true })
  .partial()
  .extend({
    revision: z.number().int().positive(),
    slug: z.string().trim().min(1).max(80).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).optional(),
    // No default: an update that omits the rule keeps the stored one.
    approvalRule: brandApprovalRuleSchema.optional(),
  })
  .strict();

export const brandProfileListSchema = z
  .object({
    cursor: idSchema.optional(),
    limit: z.number().int().min(1).max(100).default(24),
    query: z.string().trim().max(100).optional(),
    includeDeleted: z.boolean().default(false),
  })
  .strict();

export const visualAssetContentTypeSchema = z.enum([
  "image/png",
  "image/jpeg",
  "image/webp",
  "video/mp4",
  "video/quicktime",
]);

export const visualAssetUploadSchema = z
  .object({
    contentType: visualAssetContentTypeSchema,
    sizeBytes: z.number().int().positive().max(2 * 1024 * 1024 * 1024),
  })
  .strict();

export const visualAssetFinalizeSchema = z
  .object({
    key: z.string().min(1).max(1024),
    contentType: visualAssetContentTypeSchema,
    sizeBytes: z.number().int().positive().max(2 * 1024 * 1024 * 1024),
    fingerprint: fingerprintSchema,
    title: z.string().trim().min(1).max(120),
    // Provenance is server-owned: every direct upload is "uploaded". The literal stays accepted for
    // callers that send it; only the generation commit writes "generated".
    provenance: z.literal("uploaded").default("uploaded"),
  })
  .strict();

export const presignBrandLogoSchema = z
  .object({
    contentType: brandLogoContentTypeSchema,
    sizeBytes: z.number().int().positive().max(BRAND_LOGO_MAX_BYTES),
  })
  .strict();

export const brandFontContentTypeSchema = z.enum([
  "font/ttf",
  "font/otf",
  "font/woff2",
  "application/font-sfnt",
]);

export const brandFontUploadSchema = z
  .object({
    contentType: brandFontContentTypeSchema,
    sizeBytes: z.number().int().positive().max(20 * 1024 * 1024),
    licenseConfirmed: z.literal(true),
  })
  .strict();

export const brandFontFinalizeSchema = brandFontUploadSchema
  .extend({
    key: z.string().min(1).max(1024),
    fingerprint: fingerprintSchema,
    // Font metadata comes from the verified file, never browser form fields.
  })
  .strict();

const commonMembership = {
  resourceId: idSchema,
  position: z.number().int().nonnegative().max(10_000),
};

export const brandProfileMembershipSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("template"), ...commonMembership, remove: z.literal(true).optional() }).strict(),
  z.object({
    kind: z.literal("asset"),
    ...commonMembership,
    role: z.enum(["image", "video", "thumbnail", "intro_source", "outro_source"]),
  }).strict(),
  z.object({
    kind: z.literal("font"),
    ...commonMembership,
    role: z.enum(["display", "body", "caption", "fallback"]),
    remove: z.literal(true).optional(),
  }).strict(),
  z.object({ kind: z.literal("audio"), ...commonMembership, remove: z.literal(true).optional() }).strict(),
]);

export const brandProfileSoftDeleteSchema = z
  .object({
    revision: z.number().int().positive(),
    replacementProfileId: idSchema.nullable().optional(),
  })
  .strict();

export const brandProfileProjectApplicationSchema = z
  .object({
    projectId: idSchema,
    profileId: idSchema,
    templateId: idSchema.nullable(),
  })
  .strict();

export const reusableAssetSoftDeleteSchema = z
  .object({ replacementId: idSchema.nullable().optional() })
  .strict();

export type BrandAudioReference = z.infer<typeof brandAudioReferenceSchema>;
export type BrandAudioSnapshot = z.infer<typeof brandAudioSnapshotSchema>;
export type BrandVoiceGuidance = z.infer<typeof brandVoiceGuidanceSchema>;
export type BrandVisualIdentity = z.infer<typeof brandVisualIdentitySchema>;
export type BrandLogo = z.infer<typeof brandLogoSchema>;
export type BrandLogoContentType = z.infer<typeof brandLogoContentTypeSchema>;
export type PresignBrandLogoInput = z.infer<typeof presignBrandLogoSchema>;
export type BrandProfileCreateInput = z.infer<typeof brandProfileCreateSchema>;
export type BrandProfileUpdateInput = z.infer<typeof brandProfileUpdateSchema>;
export type BrandProfileListInput = z.infer<typeof brandProfileListSchema>;
export type VisualAssetUploadInput = z.infer<typeof visualAssetUploadSchema>;
export type VisualAssetFinalizeInput = z.infer<typeof visualAssetFinalizeSchema>;
export type BrandFontUploadInput = z.infer<typeof brandFontUploadSchema>;
export type BrandFontFinalizeInput = z.infer<typeof brandFontFinalizeSchema>;
export type BrandProfileMembershipInput = z.infer<typeof brandProfileMembershipSchema>;
export type BrandProfileSoftDeleteInput = z.infer<typeof brandProfileSoftDeleteSchema>;
export type BrandProfileProjectApplicationInput = z.infer<
  typeof brandProfileProjectApplicationSchema
>;
export type ReusableAssetSoftDeleteInput = z.infer<typeof reusableAssetSoftDeleteSchema>;
