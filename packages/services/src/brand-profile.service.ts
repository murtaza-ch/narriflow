import { randomUUID } from "node:crypto";
import { validatedFontFaceSchema } from "@narriflow/validators/native-validation";
import { Prisma, type BrandProfile, type BrandTemplate } from "@prisma/client";
import {
  BRAND_LOGO_MAX_BYTES,
  brandAudioSnapshotSchema,
  brandLogoContentTypeSchema,
  brandPlanRequirement,
  brandProfileCreateSchema,
  brandProfileListSchema,
  brandProfileMembershipSchema,
  brandProfileSoftDeleteSchema,
  isAnimatedImage,
  brandProfileUpdateSchema,
  brandVisualIdentitySchema,
  brandVoiceGuidanceSchema,
  layoutPreferencesSchema,
  presignBrandLogoSchema,
  resolvePricingTier,
  type BrandAudioSnapshot,
  type BrandLogo,
  type BrandLogoContentType,
  type BrandProfileCreateInput,
  type BrandProfileListInput,
  type BrandProfileMembershipInput,
  type BrandProfileSoftDeleteInput,
  type BrandProfileUpdateInput,
  type BrandTemplateSnapshot,
  type BrandVisualIdentity,
  type PresignBrandLogoInput,
} from "@narriflow/validators";
import {
  assertBrandApplicationAllowed,
  assertBrandManageAllowed,
  assertBrandMutationAllowed,
  assertBrandMutationAllowedWithAnalytics,
  assertBrandUploadsAllowed,
  brandUploadsAllowed,
  brandOwnerPendingPath,
  brandOwnerStoragePrefix,
  PENDING_UPLOADS_PREFIX,
  brandOwnerWhere,
  brandOwnerWhereFor,
  lockBrandOwner,
  lockProfileForMembershipWrite,
  resolveBrandOwner,
  type BrandActorScope,
} from "./brand-ownership";
import { requirePlanFeature, requireWithinPlanLimit } from "./plan-features";
import { assertKitsEditable, markKitsEdited, readEditableKitIds } from "./brand-kit-eligibility";
import { guardLibraryReferences } from "./library-reference-guard";
import type { IntegrationMutation } from "./operation-receipt";
import { getOperationReceiptExecutor } from "./operation-receipt-runtime";
import { workspaceService } from "./workspace.service";
import { onRecipeContentChanged } from "./recipe-content-change";
import { flushWorkspaceEvents } from "./workspace-event";
import { analyticsService } from "./analytics.service";
import { copyObject, headObject, isR2Configured, presignDownloadUrl, presignSingleUploadUrl, readObjectPrefix } from "./r2-storage";
import { requirePrisma } from "./require-prisma";
import { withSerializableTransaction } from "./serializable-transaction";
import {
  BrandProfileConflictError,
  BrandProfileLogoError,
  BrandProfileMembershipError,
  BrandProfileNotFoundError,
  BrandProfileStillImageError,
  BrandProfileStorageError,
} from "./brand-profile-failures";
import { brandTemplateSnapshot, type BrandTemplateSnapshotSource } from "./brand-template.service";

export {
  BrandProfileConflictError,
  BrandProfileLogoError,
  BrandProfileMembershipError,
  BrandProfileNotFoundError,
  BrandProfileStorageError,
  type BrandProfileFailureCode,
} from "./brand-profile-failures";

export interface BrandProfileUsage {
  /** The Workspace's (or personal) default for new projects. */
  isDefault: boolean;
  recipes: { id: string; name: string }[];
}

type SnapshotProfile = Pick<
  BrandProfile,
  "id" | "name" | "revision" | "visualIdentity" | "voiceGuidance" | "approvalRule" | "layoutPreferences"
> | {
  id: string;
  name: string;
  revision: number;
  visualIdentity: unknown;
  voiceGuidance: unknown;
  approvalRule: string;
  layoutPreferences?: unknown;
};

/** The kit's layout preferences; a profile never edited (null) reads as the defaults. */
export function brandLayoutPreferences(stored: unknown) {
  return layoutPreferencesSchema.parse(stored ?? undefined);
}

type SnapshotTemplate = BrandTemplateSnapshotSource;

type SnapshotAudioMembership = {
  audio: { id: string; kind: string; title: string; durationSec: number; deletedAt: Date | null };
};

/** The profile's live audio, split by kind in attachment order. Soft-deleted
 * tracks are left out, like they are everywhere else the profile is read. */
export function brandAudioSnapshot(
  memberships: readonly SnapshotAudioMembership[],
): BrandAudioSnapshot {
  const byKind = (kind: "music" | "sfx") =>
    memberships
      .filter(({ audio }) => !audio.deletedAt && audio.kind === kind)
      .slice(0, 50)
      .map(({ audio }) => ({
        assetId: audio.id,
        title: audio.title.trim().slice(0, 120) || "Untitled",
        durationSec: audio.durationSec,
      }));
  return brandAudioSnapshotSchema.parse({ music: byKind("music"), sfx: byKind("sfx") });
}

/**
 * The style a Project freezes for a Brand Profile: the selected look's captions
 * and title with the profile's logo. A profile with a logo and no look still
 * has one (null `templateId`, the no-template look); with neither it is null.
 */
export function effectiveBrandStyle(template: SnapshotTemplate | null, logo: BrandLogo | null): BrandTemplateSnapshot | null {
  return template || logo ? brandTemplateSnapshot(template, logo) : null;
}

/** The frozen profile. Its `style` is the one value a Project also stores as
 * `brandSnapshot`; campaign checks compare the two as JSON. */
export function buildBrandProfileSnapshot(
  profile: SnapshotProfile,
  template: SnapshotTemplate | null,
  audio: BrandAudioSnapshot,
) {
  const identity = brandVisualIdentitySchema.parse(profile.visualIdentity);
  return {
    version: 1 as const,
    profileId: profile.id,
    profileRevision: profile.revision,
    name: profile.name,
    identity,
    voice: brandVoiceGuidanceSchema.parse(profile.voiceGuidance),
    approvalRule: profile.approvalRule,
    style: effectiveBrandStyle(template, identity.logo),
    audio,
    layout: brandLayoutPreferences(profile.layoutPreferences),
  };
}

export function resolveProfileStyleSelection(input: {
  requestedTemplateId: string | null;
  defaultTemplateId: string | null;
  memberTemplateIds: string[];
}): string | null {
  const selected = input.requestedTemplateId ?? input.defaultTemplateId;
  if (!selected) return null;
  if (!input.memberTemplateIds.includes(selected)) throw new BrandProfileMembershipError();
  return selected;
}

/**
 * Holds a share lock on a live look until the transaction ends, or refuses a
 * missing or deleted one. Lock order, the same as a look's delete: template,
 * then profile, then membership. A delete that already holds the template row
 * makes this wait and then find it deleted; a delete that starts later waits
 * for this attach to commit, and its READ COMMITTED sweep of profiles and
 * memberships then sees the new membership and default and clears them.
 * Taking this lock after the profile lock would invert the delete's order.
 */
async function shareLockLiveTemplate(tx: Prisma.TransactionClient, templateId: string): Promise<void> {
  const live = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "BrandTemplate" WHERE "id" = ${templateId}::uuid AND "deletedAt" IS NULL FOR SHARE`;
  if (live.length !== 1) throw new BrandProfileMembershipError();
}

function templateMembershipOwnerWhere(
  scope: BrandActorScope,
): Prisma.BrandTemplateWhereInput {
  return resolveBrandOwner(scope).workspaceId
    ? { workspaceId: scope.workspaceId }
    : {
        OR: [
          { workspaceId: scope.workspaceId },
          { workspaceId: null, userId: scope.workspaceOwnerUserId },
        ],
      };
}

function audioMembershipOwnerWhere(
  scope: BrandActorScope,
): Prisma.AudioAssetWhereInput {
  const curated = { workspaceId: null, userId: null };
  return resolveBrandOwner(scope).workspaceId
    ? { OR: [{ workspaceId: scope.workspaceId }, curated] }
    : {
        OR: [
          { workspaceId: scope.workspaceId },
          { workspaceId: null, userId: scope.workspaceOwnerUserId },
          curated,
        ],
      };
}

/** Attachment order. Positions can tie (two quick adds), so the order never
 * leans on position alone: `music[0]` is the default for new clips. */
const audioMembershipOrder = [{ position: "asc" }, { createdAt: "asc" }, { audioId: "asc" }] satisfies Prisma.BrandProfileAudioOrderByWithRelationInput[];

const profileInclude = {
  templates: { orderBy: { position: "asc" as const }, include: { template: true } },
  assets: { orderBy: { position: "asc" as const }, include: { asset: true } },
  fonts: { orderBy: { position: "asc" as const }, include: { font: true } },
  audio: { orderBy: audioMembershipOrder, include: { audio: true } },
} satisfies Prisma.BrandProfileInclude;

type ProfileAggregate = Prisma.BrandProfileGetPayload<{ include: typeof profileInclude }>;

const LOGO_EXTENSIONS: Record<BrandLogoContentType, string> = {
  "image/png": "png",
  "image/svg+xml": "svg",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

/** Room left after a slug's base for a `-N` suffix, inside the 80-character limit. */
const SLUG_BASE_MAX = 72;

/** A slug base for a name: lowercase ASCII words joined by hyphens, accents folded; "brand" when nothing is left. */
export function brandProfileSlugBase(value: string): string {
  const base = value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, SLUG_BASE_MAX)
    .replace(/^-+|-+$/g, "");
  return base || "brand";
}

/** `base`, or `base-2`, `base-3`, … : the first one not `taken`. */
export function firstFreeSlug(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base;
  for (let index = 2; ; index += 1) {
    const candidate = `${base}-${index}`;
    if (!taken.has(candidate)) return candidate;
  }
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Where this owner's presigned, not yet attached logos go. */
function brandLogoPendingPrefix(scope: BrandActorScope) {
  return `${PENDING_UPLOADS_PREFIX}brand-logos/${brandOwnerPendingPath(scope)}/`;
}

/**
 * This owner's two kinds of logo key. The presign signs an `upload` key under
 * `pending-uploads/brand-logos/<workspaces/<id> | users/<id>>/`, which a
 * lifecycle rule expires; attaching copies the verified object to a fresh
 * `attached` key directly under the owner's logo prefix, which is never
 * signed for upload, so the bytes a Project froze cannot be replaced. Null for
 * any other key.
 */
export function brandLogoKeyKind(scope: BrandActorScope, key: string): "upload" | "attached" | null {
  const name = `${UUID}\\.(png|svg|jpg|webp)$`;
  if (new RegExp(`^${escapeRegExp(brandLogoPendingPrefix(scope))}${name}`).test(key)) return "upload";
  if (new RegExp(`^${escapeRegExp(brandOwnerStoragePrefix(scope, "brand-logos"))}${name}`).test(key)) return "attached";
  return null;
}

function brandLogoUploadKey(scope: BrandActorScope, type: BrandLogoContentType) {
  return `${brandLogoPendingPrefix(scope)}${randomUUID()}.${LOGO_EXTENSIONS[type]}`;
}

function brandLogoAttachedKey(scope: BrandActorScope, type: BrandLogoContentType) {
  return `${brandOwnerStoragePrefix(scope, "brand-logos")}${randomUUID()}.${LOGO_EXTENSIONS[type]}`;
}

/** How many leading bytes the signature check reads. */
export const LOGO_SIGNATURE_BYTES = 16;

const startsWith = (bytes: Uint8Array, signature: readonly number[], offset = 0) =>
  bytes.length >= offset + signature.length && signature.every((byte, index) => bytes[offset + index] === byte);

/**
 * True when a logo's first bytes carry the signature of its declared type:
 * PNG and JPEG magic numbers, a RIFF/WEBP header, or an SVG's `<` after an
 * optional UTF-8 BOM and whitespace. Not a decode: the media worker still
 * omits a logo that does not decode.
 */
export function logoBytesMatchType(type: BrandLogoContentType, bytes: Uint8Array): boolean {
  switch (type) {
    case "image/png":
      return startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case "image/jpeg":
      return startsWith(bytes, [0xff, 0xd8, 0xff]);
    case "image/webp":
      return startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8);
    case "image/svg+xml": {
      let index = startsWith(bytes, [0xef, 0xbb, 0xbf]) ? 3 : 0;
      while (index < bytes.length && [0x20, 0x09, 0x0a, 0x0d].includes(bytes[index]!)) index += 1;
      return bytes[index] === 0x3c;
    }
  }
}

/** The storage calls attaching a logo makes; a seam for tests. */
export interface BrandLogoStorage {
  /** The object's type, size and ETag, or null when it cannot be read. */
  head(key: string): Promise<{ contentType: string | null; sizeBytes: number | null; etag: string | null } | null>;
  /** The first bytes of the object with this ETag. */
  readPrefix(key: string, etag: string): Promise<Uint8Array>;
  /** A server-side copy of the object with this ETag. */
  copy(sourceKey: string, destinationKey: string, etag: string): Promise<void>;
}

const r2BrandLogoStorage: BrandLogoStorage = {
  head: (key) => headObject(key).catch(() => null),
  readPrefix: (key, etag) => readObjectPrefix(key, LOGO_SIGNATURE_BYTES, { ifMatch: etag }),
  copy: async (sourceKey, destinationKey, etag) => {
    await copyObject({ sourceKey, destinationKey, sourceIfMatch: etag });
  },
};

/**
 * The logo a create or PATCH stores. The logo already on the profile is kept
 * as is, without a storage call. Anything else must be a fresh upload from
 * this owner's presign: its object must exist with an allowed type, size and
 * signature, and is then copied to a new attached key, which is what the
 * profile stores. HEAD, read and copy are pinned to one ETag, so the copy
 * holds the bytes that were checked. Replaced objects are kept: frozen
 * Projects, Upload Sessions and accepted renders may still point at them.
 */
async function attachBrandLogo(
  scope: BrandActorScope,
  next: BrandLogo | null,
  current: BrandLogo | null,
  storage: BrandLogoStorage,
): Promise<BrandLogo | null> {
  if (!next || next.storageKey === current?.storageKey) return next;
  // A new logo is an upload: it needs the upload entitlement. Keeping the one already on the kit never does.
  assertBrandUploadsAllowed(scope);
  if (brandLogoKeyKind(scope, next.storageKey) !== "upload") throw new BrandProfileMembershipError();
  const object = await storage.head(next.storageKey);
  const type = brandLogoContentTypeSchema.safeParse(object?.contentType?.split(";")[0]?.trim().toLowerCase());
  if (!object?.etag || !type.success || !object.sizeBytes || object.sizeBytes > BRAND_LOGO_MAX_BYTES) throw new BrandProfileLogoError();
  const etag = object.etag;
  const prefix = await storage.readPrefix(next.storageKey, etag).catch(() => null);
  if (!prefix || !logoBytesMatchType(type.data, prefix)) throw new BrandProfileLogoError();
  const storageKey = brandLogoAttachedKey(scope, type.data);
  await storage.copy(next.storageKey, storageKey, etag).catch(() => {
    throw new BrandProfileLogoError();
  });
  return { ...next, storageKey };
}

/** Clearing the logo or moving it is a logo-only edit; only clearing is cleanup. */
function identityOnlyClearsLogo(current: BrandVisualIdentity, next: BrandVisualIdentity) {
  return next.logo === null &&
    next.primaryColor === current.primaryColor &&
    next.secondaryColor === current.secondaryColor &&
    next.accentColor === current.accentColor;
}

/** Approval governance is a Business feature. Keeping an existing rule is
 * always allowed, so a downgrade never forces a profile change. */
function assertApprovalRuleAllowed(
  scope: BrandActorScope,
  next: string | undefined,
  current: string | null,
) {
  if (next === "approval_required" && current !== "approval_required") {
    requirePlanFeature(scope.pricingTier, "brand.governance");
  }
}

async function recordBrandEvent(
  scope: BrandActorScope,
  input: Parameters<typeof analyticsService.recordBrandProgramEvent>[0],
) {
  await analyticsService.recordBrandProgramEvent(input).catch(() => {
    console.warn(
      JSON.stringify({
        level: "warn",
        message: "brand_program_analytics_record_failed",
        workspaceId: scope.workspaceId,
        eventType: input.type,
      }),
    );
  });
}

async function brandObjectExists(key: string) {
  try {
    await headObject(key);
    return true;
  } catch {
    return false;
  }
}

async function safeAccessUrl(key: string) {
  try {
    if (!(await brandObjectExists(key))) return null;
    return await presignDownloadUrl({ key });
  } catch {
    return null;
  }
}

/** `signAccess: false` leaves the access URLs null: a stored snapshot never keeps an expiring grant. */
/** A kit's live fonts with a valid face, in position order, each with a short-lived link (null while unreachable). */
async function kitFontsOf(memberships: ProfileAggregate["fonts"], signAccess: boolean) {
  return Promise.all(
    memberships
      .filter(({ font }) => !font.deletedAt && validatedFontFaceSchema.safeParse(font.face).success)
      .map(async ({ font, role, position }) => {
        const accessUrl = signAccess ? await safeAccessUrl(font.storageKey) : null;
        return {
          id: font.id,
          family: font.family,
          style: font.style,
          weight: font.weight,
          role,
          position,
          fingerprint: font.fingerprint,
          accessUrl,
          missing: signAccess && accessUrl === null,
        };
      }),
  );
}

async function toAggregate(profile: ProfileAggregate, options: { signAccess?: boolean; editable: boolean }) {
  const signAccess = options.signAccess ?? true;
  const accessUrlOf = (key: string) => (signAccess ? safeAccessUrl(key) : Promise.resolve(null));
  const identity = brandVisualIdentitySchema.parse(profile.visualIdentity);
  return {
    id: profile.id,
    name: profile.name,
    slug: profile.slug,
    revision: profile.revision,
    /** Whether the plan lets this kit be edited now. A locked kit can still be applied, made the default or deleted. */
    editable: options.editable,
    identity,
    /** A short-lived link to the profile's logo; null without one, or while its object is unreachable. */
    logoUrl: identity.logo ? await accessUrlOf(identity.logo.storageKey) : null,
    voice: brandVoiceGuidanceSchema.parse(profile.voiceGuidance),
    approvalRule: profile.approvalRule as "none" | "approval_required",
    layout: brandLayoutPreferences(profile.layoutPreferences),
    defaultTemplateId: profile.defaultTemplateId,
    defaultIntroSceneTemplateId: profile.defaultIntroSceneTemplateId,
    defaultOutroSceneTemplateId: profile.defaultOutroSceneTemplateId,
    createdAt: profile.createdAt.toISOString(),
    updatedAt: profile.updatedAt.toISOString(),
    templates: profile.templates.map(({ template, position }) => ({
      id: template.id,
      name: template.name,
      position,
      isBuiltIn: template.isBuiltIn,
      primaryColor: template.primaryColor,
      secondaryColor: template.secondaryColor,
      accentColor: template.accentColor,
    })),
    assets: await Promise.all(
      profile.assets
        .filter(({ asset }) => !asset.deletedAt)
        .map(async ({ asset, role, position }) => {
          const accessUrl = await accessUrlOf(asset.storageKey);
          return {
            id: asset.id,
            title: asset.title,
            kind: asset.kind,
            role,
            position,
            width: asset.width,
            height: asset.height,
            durationSec: asset.durationSec,
            fingerprint: asset.fingerprint,
            /** "uploaded" media needs the upload entitlement to be newly picked; generated media does not. */
            provenance: asset.provenance as "uploaded" | "generated" | "extracted_frame",
            accessUrl,
            missing: signAccess && accessUrl === null,
          };
        }),
    ),
    fonts: await kitFontsOf(profile.fonts, signAccess),
    audio: profile.audio.filter(({ audio }) => !audio.deletedAt).map(({ audio, position }) => ({
      id: audio.id,
      title: audio.title,
      kind: audio.kind,
      position,
      durationSec: audio.durationSec,
    })),
  };
}

type ProfileAggregateView = Awaited<ReturnType<typeof toAggregate>>;

/**
 * Gives a stored creation snapshot fresh access URLs. The receipt kept the profile as it was
 * created, without grants; objects removed since come back `missing`.
 */
async function withFreshAccess(snapshot: ProfileAggregateView): Promise<ProfileAggregateView> {
  const prisma = requirePrisma();
  const [assets, fonts] = await Promise.all([
    prisma.visualAsset.findMany({ where: { id: { in: snapshot.assets.map(({ id }) => id) }, deletedAt: null }, select: { id: true, storageKey: true } }),
    prisma.brandFont.findMany({ where: { id: { in: snapshot.fonts.map(({ id }) => id) }, deletedAt: null }, select: { id: true, storageKey: true, face: true } }),
  ]);
  const resolve = async <T extends { id: string }>(items: T[], rows: Array<{ id: string; storageKey: string }>) =>
    Promise.all(
      items.map(async (item) => {
        const key = rows.find((row) => row.id === item.id)?.storageKey;
        const accessUrl = key ? await safeAccessUrl(key) : null;
        return { ...item, accessUrl, missing: accessUrl === null };
      }),
    );
  return {
    ...snapshot,
    logoUrl: snapshot.identity.logo ? await safeAccessUrl(snapshot.identity.logo.storageKey) : null,
    assets: await resolve(snapshot.assets, assets),
    fonts: await resolve(snapshot.fonts, fonts.filter(font => validatedFontFaceSchema.safeParse(font.face).success)),
  };
}

const LIST_ALL_MAX_PAGES = 5;
/** Slugs a create tries when concurrent renames keep taking the next free one. */
const SLUG_ATTEMPTS = 5;

export class BrandProfileService {
  private requirePrisma = requirePrisma;
  private logoStorage = r2BrandLogoStorage;

  async list(scope: BrandActorScope, input?: BrandProfileListInput) {
    const parsed = brandProfileListSchema.parse(input ?? {});
    const prisma = this.requirePrisma();
    const rows = await prisma.brandProfile.findMany({
      where: {
        ...brandOwnerWhere(scope),
        ...(parsed.includeDeleted ? {} : { deletedAt: null }),
        ...(parsed.query ? { name: { contains: parsed.query, mode: "insensitive" } } : {}),
      },
      include: profileInclude,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: parsed.limit,
      ...(parsed.cursor ? { cursor: { id: parsed.cursor }, skip: 1 } : {}),
    });
    const editable = await readEditableKitIds(prisma, scope);
    return Promise.all(rows.map((row) => toAggregate(row, { editable: editable.has(row.id) })));
  }

  /**
   * The live profiles a picker draws, newest first: name, colours and a logo link. One query of
   * three columns, where `list` reads every membership and signs every asset.
   */
  async listChoices(scope: BrandActorScope, limit: number) {
    const rows = await this.requirePrisma().brandProfile.findMany({
      where: { ...brandOwnerWhere(scope), deletedAt: null },
      select: { id: true, name: true, visualIdentity: true },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit,
    });
    return Promise.all(rows.map(async (row) => {
      const identity = brandVisualIdentitySchema.parse(row.visualIdentity);
      return {
        id: row.id,
        name: row.name,
        identity,
        logoUrl: identity.logo ? await safeAccessUrl(identity.logo.storageKey) : null,
      };
    }));
  }

  /**
   * Every live profile, for aggregates that must not stop at the ordinary
   * page size (summaries, default choices, replacement pickers). Paged
   * internally and bounded, so a Workspace far over its plan still terminates.
   */
  async listAll(scope: BrandActorScope) {
    const pageSize = 100;
    const profiles: Awaited<ReturnType<BrandProfileService["list"]>> = [];
    for (let page = 0; page < LIST_ALL_MAX_PAGES; page += 1) {
      const rows = await this.list(scope, {
        limit: pageSize,
        includeDeleted: false,
        ...(profiles.length > 0 ? { cursor: profiles[profiles.length - 1]!.id } : {}),
      });
      profiles.push(...rows);
      if (rows.length < pageSize) break;
    }
    return profiles;
  }

  /** Assistant-facing list: names and defaults only, with no asset access URLs. */
  async listSummaries(scope: BrandActorScope) {
    const prisma = this.requirePrisma();
    const [rows, defaultId] = await Promise.all([
      prisma.brandProfile.findMany({
        where: { ...brandOwnerWhere(scope), deletedAt: null },
        select: { id: true, name: true, defaultTemplate: { select: { id: true, name: true } } },
        orderBy: [{ name: "asc" }, { id: "asc" }],
        take: 100,
      }),
      this.getDefaultId(scope),
    ]);
    return rows.map((row) => ({ id: row.id, name: row.name, isDefault: row.id === defaultId, defaultStyle: row.defaultTemplate }));
  }

  /** Refuses a Brand Profile this actor cannot use, before an assistant
   * handoff signs it. Intake admission resolves it again. */
  async requireUsableId(scope: BrandActorScope, id: string) {
    const profile = await this.requirePrisma().brandProfile.findFirst({ where: { id, ...brandOwnerWhere(scope), deletedAt: null }, select: { id: true } });
    if (!profile) throw new BrandProfileNotFoundError();
    return profile.id;
  }

  /** Like requireUsableId, and also refuses when the plan
   * switch would stop resolveForProject from applying the profile now. */
  async requireApplicableId(scope: BrandActorScope, id: string) {

    assertBrandApplicationAllowed(scope);
    return this.requireUsableId(scope, id);
  }

  async getDefaultId(scope: BrandActorScope) {
    const prisma = this.requirePrisma();
    const owner = resolveBrandOwner(scope);
    if (owner.workspaceId) {
      return (await prisma.workspace.findUnique({ where: { id: owner.workspaceId }, select: { defaultBrandProfileId: true } }))?.defaultBrandProfileId ?? null;
    }
    return (await prisma.user.findUnique({ where: { id: owner.userId! }, select: { defaultBrandProfileId: true } }))?.defaultBrandProfileId ?? null;
  }

  /**
   * The default to apply when intake names no profile. After a downgrade the
   * plan may no longer allow applying Brand Profiles; a remembered default then
   * means "no profile" instead of refusing every import that never chose one.
   */
  async getApplicableDefaultId(scope: BrandActorScope) {
    if (brandPlanRequirement(scope, "brand.profiles")) return null;
    return this.getDefaultId(scope);
  }

  /**
   * Only a kit's fonts, as `get` reports them. The Studio bootstrap needs nothing else from the kit, and `get` signs
   * every kit image too: a kit holding many library uploads would cost a storage call per image on every open.
   */
  async getFonts(scope: BrandActorScope, id: string) {
    const prisma = this.requirePrisma();
    const profile = await prisma.brandProfile.findFirst({
      where: { id, ...brandOwnerWhere(scope), deletedAt: null },
      select: { fonts: profileInclude.fonts },
    });
    if (!profile) throw new BrandProfileNotFoundError();
    return kitFontsOf(profile.fonts, true);
  }

  async get(scope: BrandActorScope, id: string) {
    const prisma = this.requirePrisma();
    const profile = await prisma.brandProfile.findFirst({ where: { id, ...brandOwnerWhere(scope), deletedAt: null }, include: profileInclude });
    if (!profile) throw new BrandProfileNotFoundError();
    return toAggregate(profile, { editable: (await readEditableKitIds(prisma, scope)).has(profile.id) });
  }

  /**
   * With a `mutation` the create is one Operation Receipt: the profile row, its
   * memberships and the receipt commit together, and a retry with the same key
   * returns the profile it already created instead of a second one.
   */
  async create(scope: BrandActorScope, input: BrandProfileCreateInput, mutation?: IntegrationMutation) {
    const parsed = brandProfileCreateSchema.parse(input);
    const requested = parsed.identity ?? brandVisualIdentitySchema.parse({});
    let identity = requested;
    // Entitlement for new work, then the logo upload becomes an attached copy
    // before anything stores or signs it. With a receipt this runs after the
    // replay lookup, so a plan change since the acceptance cannot hide it or
    // replace a body-conflict 409, and an accepted create replays without
    // touching storage.
    const prepareNewWork = async () => {
      await assertBrandMutationAllowedWithAnalytics(scope, "brand.profiles", "profile");
      assertApprovalRuleAllowed(scope, parsed.approvalRule, null);
      identity = { ...requested, logo: await attachBrandLogo(scope, requested.logo, null, this.logoStorage) };
    };
    if (!mutation) await prepareNewWork();
    const prisma = this.requirePrisma();
    const owner = resolveBrandOwner(scope);
    const createIn = async (tx: Prisma.TransactionClient) => {
      await lockBrandOwner(tx, "brand-profiles", owner);
      const active = await tx.brandProfile.count({ where: { ...brandOwnerWhere(scope), deletedAt: null } });
      requireWithinPlanLimit(scope.pricingTier, "brandProfiles", active);
      let template: BrandTemplate | null = null;
      if (parsed.defaultTemplateId) {
        await shareLockLiveTemplate(tx, parsed.defaultTemplateId);
        template = await tx.brandTemplate.findFirst({ where: { id: parsed.defaultTemplateId, isBuiltIn: false, deletedAt: null, ...templateMembershipOwnerWhere(scope) } });
        if (!template) throw new BrandProfileMembershipError();
      }
      // Slugs stay unique per owner across deleted rows too (the unique index keeps them), so a taken one gets a suffix.
      const base = brandProfileSlugBase(parsed.slug ?? parsed.name);
      const taken = new Set((await tx.brandProfile.findMany({ where: { ...brandOwnerWhereFor(owner), slug: { startsWith: base } }, select: { slug: true } })).map((row) => row.slug));
      const id = crypto.randomUUID();
      // A rename (PATCH) does not take the owner lock, so it can commit the
      // chosen slug after the read. The insert skips on that conflict instead
      // of aborting the transaction, and the next suffix is tried.
      for (let attempt = 0; attempt < SLUG_ATTEMPTS; attempt += 1) {
        const slug = firstFreeSlug(base, taken);
        const inserted = await tx.brandProfile.createMany({
          skipDuplicates: true,
          data: {
            id,
            ...owner,
            createdByUserId: scope.actorUserId,
            updatedByUserId: scope.actorUserId,
            name: parsed.name,
            slug,
            visualIdentity: identity as Prisma.InputJsonValue,
            voiceGuidance: (parsed.voice ?? brandVoiceGuidanceSchema.parse({})) as Prisma.InputJsonValue,
            approvalRule: parsed.approvalRule,
            ...(parsed.layout ? { layoutPreferences: parsed.layout as Prisma.InputJsonValue } : {}),
            defaultTemplateId: template?.id ?? null,
          },
        });
        if (inserted.count === 1) {
          if (template) await tx.brandProfileTemplate.create({ data: { profileId: id, templateId: template.id, position: 0 } });
          return { id };
        }
        taken.add(slug);
      }
      throw new BrandProfileConflictError("Another brand took this name at the same time. Try again.");
    };
    let aggregate: ProfileAggregateView;
    let createdId: string;
    let replayed = false;
    if (mutation) {
      // The receipt keeps the profile as created, without signed asset URLs: they expire, so replay signs fresh ones.
      const accepted = await getOperationReceiptExecutor().execute<ProfileAggregateView>({
        identity: {
          workspaceId: scope.workspaceId,
          actorUserId: scope.actorUserId,
          command: "create_brand_profile",
          clientIdempotencyKey: mutation.clientIdempotencyKey,
        },
        input: parsed,
        authorize: async () => {
          await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "brand.manage");
        },
        prepare: prepareNewWork,
        beforeAccept: mutation.beforeAccept,
        mutate: async (tx) => {
          const profile = await createIn(tx);
          const created = await tx.brandProfile.findFirstOrThrow({ where: { id: profile.id }, include: profileInclude });
          return { resourceType: "brand_profile", resourceId: profile.id, value: await toAggregate(created, { signAccess: false, editable: true }) };
        },
      });
      createdId = accepted.value.id;
      replayed = accepted.replayed;
      if (replayed) mutation.onReplay?.();
      // A stored creation snapshot was editable when made; the plan and the other kits may have moved since.
      aggregate = { ...(await withFreshAccess(accepted.value)), editable: (await readEditableKitIds(requirePrisma(), scope)).has(createdId) };
    } else {
      createdId = (await prisma.$transaction(createIn)).id;
      aggregate = await this.get(scope, createdId);
    }
    if (!replayed) {
      await recordBrandEvent(scope, {
        type: "brand_profile_created",
        workspaceId: scope.workspaceId,
        actorUserId: scope.actorUserId,
        metadata: {
          profileId: createdId,
          assetKind: "profile",
          planTier: resolvePricingTier(scope.pricingTier),
          outcome: "succeeded",
        },
      });
    }
    return aggregate;
  }

  async update(scope: BrandActorScope, id: string, input: BrandProfileUpdateInput) {
    const parsed = brandProfileUpdateSchema.parse(input);
    // Clearing a logo or the default template is cleanup, so a downgraded plan can still do it.
    const { revision: _revision, identity: _identity, defaultTemplateId, ...otherFields } = parsed;
    const mayOnlyClear = defaultTemplateId == null && Object.values(otherFields).every((value) => value === undefined);
    if (mayOnlyClear) assertBrandManageAllowed(scope);
    else await assertBrandMutationAllowedWithAnalytics(scope, "brand.profiles", "profile");
    const prisma = this.requirePrisma();
    const current = await prisma.brandProfile.findFirst({
      where: { id, ...brandOwnerWhere(scope), deletedAt: null },
      select: { visualIdentity: true, approvalRule: true },
    });
    if (!current) throw new BrandProfileNotFoundError();
    const currentIdentity = brandVisualIdentitySchema.parse(current.visualIdentity);
    const clearsOnly = mayOnlyClear && (!parsed.identity || identityOnlyClearsLogo(currentIdentity, parsed.identity));
    if (mayOnlyClear && !clearsOnly) {
      await assertBrandMutationAllowedWithAnalytics(scope, "brand.profiles", "profile");
    }
    assertApprovalRuleAllowed(scope, parsed.approvalRule, current.approvalRule);
    // A logo upload becomes an attached copy before anything stores or signs it.
    const identity = parsed.identity
      ? { ...parsed.identity, logo: await attachBrandLogo(scope, parsed.identity.logo, currentIdentity.logo, this.logoStorage) }
      : undefined;
    const data: Prisma.BrandProfileUncheckedUpdateManyInput = { updatedByUserId: scope.actorUserId, revision: { increment: 1 } };
    if (parsed.name !== undefined) data.name = parsed.name;
    if (parsed.slug !== undefined) data.slug = parsed.slug;
    if (identity !== undefined) data.visualIdentity = identity as Prisma.InputJsonValue;
    if (parsed.voice !== undefined) data.voiceGuidance = parsed.voice as Prisma.InputJsonValue;
    if (parsed.approvalRule !== undefined) data.approvalRule = parsed.approvalRule;
    if (parsed.layout !== undefined) data.layoutPreferences = parsed.layout as Prisma.InputJsonValue;
    if (parsed.defaultTemplateId !== undefined) {
      if (parsed.defaultTemplateId) {
        const membership = await prisma.brandProfileTemplate.findFirst({
          where: {
            profileId: id,
            templateId: parsed.defaultTemplateId,
            template: { deletedAt: null },
          },
          select: { id: true },
        });
        if (!membership) throw new BrandProfileMembershipError();
      }
      data.defaultTemplateId = parsed.defaultTemplateId;
    }
    // The revision guard makes this the one writer of the identity: a PATCH
    // built on a stale read (another logo, say) is refused, never merged.
    // Cleanup stays open on a locked kit. Any other edit passes the kit check first, under the owner
    // lock, and only a committed edit makes the kit the most recently edited.
    const result = await prisma.$transaction(async (tx) => {
      const kitIds = clearsOnly ? [] : await assertKitsEditable(tx, scope, [id]);
      const written = await tx.brandProfile.updateMany({ where: { id, revision: parsed.revision, ...brandOwnerWhere(scope), deletedAt: null }, data });
      if (written.count === 1) await markKitsEdited(tx, kitIds);
      return written;
    });
    if (result.count === 0) {
      const exists = await prisma.brandProfile.count({ where: { id, ...brandOwnerWhere(scope), deletedAt: null } });
      if (!exists) throw new BrandProfileNotFoundError();
      throw new BrandProfileConflictError();
    }
    return this.get(scope, id);
  }

  async setMembership(scope: BrandActorScope, profileId: string, input: BrandProfileMembershipInput) {
    const parsed = brandProfileMembershipSchema.parse(input);
    // Removing a member is cleanup: role-only, so it stays possible on every plan.
    if (parsed.kind !== "asset" && parsed.remove) assertBrandManageAllowed(scope);
    else await assertBrandMutationAllowedWithAnalytics(
      scope,
      input.kind === "font" ? "brand.customFonts" : "brand.profiles",
      input.kind === "font" ? "font" : "profile",
    );
    const prisma = this.requirePrisma();
    // Removing a member is cleanup: it never checks the kit and never makes it the most recent.
    const isEdit = parsed.kind === "asset" || !parsed.remove;
    // An asset or audio attach writes a library file reference; the font and template branches do not.
    const attachesLibraryFile = parsed.kind === "asset" || (parsed.kind === "audio" && !parsed.remove);
    const write = async (tx: Prisma.TransactionClient) => {
      // library lock before any asset or kit lock; see library-reference-guard.ts. The guard locks the file's
      // row FOR SHARE (a delete locks it FOR UPDATE) and runs before `assertKitsEditable` takes the owner lock.
      const live = attachesLibraryFile
        ? await guardLibraryReferences(
            tx,
            { workspaceId: scope.workspaceId, owner: resolveBrandOwner(scope) },
            parsed.kind === "asset" ? { visualIds: [parsed.resourceId], audioIds: [] } : { visualIds: [], audioIds: [parsed.resourceId] },
          )
        : null;
      // A file that is not live (deleted, or another owner's) is refused here, holding no kit lock.
      if (live && live.liveVisualIds.size + live.liveAudioIds.size === 0) throw new BrandProfileMembershipError();
      // The owner lock and the kit check come before any kit row.
      const kitIds = isEdit ? await assertKitsEditable(tx, scope, [profileId]) : [];
      // A look is locked before the profile, in the order its delete takes them.
      if (parsed.kind === "template" && !parsed.remove) await shareLockLiveTemplate(tx, parsed.resourceId);
      await lockProfileForMembershipWrite(tx, scope, profileId);
      const owner = brandOwnerWhere(scope);
      if (parsed.kind === "template" && parsed.remove) {
        await tx.brandProfileTemplate.deleteMany({ where: { profileId, templateId: parsed.resourceId } });
        await tx.brandProfile.updateMany({ where: { id: profileId, defaultTemplateId: parsed.resourceId }, data: { defaultTemplateId: null } });
      } else if (parsed.kind === "template") {
        const resource = await tx.brandTemplate.findFirst({ where: { id: parsed.resourceId, isBuiltIn: false, deletedAt: null, ...templateMembershipOwnerWhere(scope) }, select: { id: true } });
        if (!resource) throw new BrandProfileMembershipError();
        const existingMembership = await tx.brandProfileTemplate.findUnique({
          where: { templateId: resource.id },
          select: { profileId: true },
        });
        if (
          existingMembership &&
          existingMembership.profileId !== profileId
        ) {
          throw new BrandProfileMembershipError();
        }
        await tx.brandProfileTemplate.upsert({ where: { templateId: resource.id }, create: { profileId, templateId: resource.id, position: parsed.position }, update: { profileId, position: parsed.position } });
      } else if (parsed.kind === "asset") {
        // The guard above found the file live and holds its row FOR SHARE until commit; a file that is not
        // live, or another owner's, is not found.
        const resource = live?.liveVisualIds.has(parsed.resourceId.toLowerCase())
          ? await tx.visualAsset.findFirst({ where: { id: parsed.resourceId, ...owner, deletedAt: null }, select: { id: true, provenance: true, kind: true, contentType: true } })
          : null;
        if (!resource) throw new BrandProfileMembershipError();
        if (parsed.role === "thumbnail" && isAnimatedImage(resource)) throw new BrandProfileStillImageError();
        // Newly attaching an upload needs the upload entitlement; an attachment that exists keeps working.
        if (resource.provenance === "uploaded" && !brandUploadsAllowed(scope)) {
          const attached = await tx.brandProfileAsset.findUnique({ where: { profileId_assetId: { profileId, assetId: resource.id } }, select: { id: true } });
          if (!attached) assertBrandUploadsAllowed(scope);
        }
        await tx.brandProfileAsset.upsert({ where: { profileId_assetId: { profileId, assetId: resource.id } }, create: { profileId, assetId: resource.id, role: parsed.role, position: parsed.position }, update: { role: parsed.role, position: parsed.position } });
        await tx.generatedMediaJob.updateMany({
          where: { resultAssetId: resource.id, brandSavedAt: null },
          data: { brandSavedAt: new Date() },
        });
      } else if (parsed.kind === "font") {
        if (parsed.remove) {
          await tx.brandProfileFont.deleteMany({ where: { profileId, fontId: parsed.resourceId, role: parsed.role } });
        } else {
          // As with an asset: a font delete waits for this share lock, or this
          // assignment waits for the delete and then finds the font gone.
          const live = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "BrandFont" WHERE "id" = ${parsed.resourceId}::uuid AND "deletedAt" IS NULL FOR SHARE`;
          const resource = live.length === 1
            ? await tx.brandFont.findFirst({ where: { id: parsed.resourceId, ...owner, deletedAt: null }, select: { id: true, face: true } })
            : null;
          if (!resource || !validatedFontFaceSchema.safeParse(resource.face).success) throw new BrandProfileMembershipError();
          await tx.brandProfileFont.upsert({ where: { profileId_role: { profileId, role: parsed.role } }, create: { profileId, fontId: resource.id, role: parsed.role, position: parsed.position }, update: { fontId: resource.id, position: parsed.position } });
        }
      } else if (parsed.remove) {
        await tx.brandProfileAudio.deleteMany({ where: { profileId, audioId: parsed.resourceId } });
      } else {
        const resource = live?.liveAudioIds.has(parsed.resourceId.toLowerCase())
          ? await tx.audioAsset.findFirst({ where: { id: parsed.resourceId, deletedAt: null, ...audioMembershipOwnerWhere(scope) }, select: { id: true, userId: true } })
          : null;
        if (!resource) throw new BrandProfileMembershipError();
        // Newly attaching the Workspace's own upload needs the upload entitlement, as for an image or video
        // (curated music is free on every plan); a track that is attached keeps working.
        if (resource.userId !== null && !brandUploadsAllowed(scope)) {
          const attached = await tx.brandProfileAudio.findUnique({ where: { profileId_audioId: { profileId, audioId: resource.id } }, select: { id: true } });
          if (!attached) assertBrandUploadsAllowed(scope);
        }
        // New tracks go last; the client's position is a render-time guess. A
        // track already attached keeps its place.
        const last = await tx.brandProfileAudio.aggregate({ where: { profileId }, _max: { position: true } });
        await tx.brandProfileAudio.upsert({ where: { profileId_audioId: { profileId, audioId: resource.id } }, create: { profileId, audioId: resource.id, position: (last._max.position ?? -1) + 1 }, update: {} });
      }
      await markKitsEdited(tx, kitIds);
    };
    // An image, video or audio attach runs at Read Committed: it takes the library lock shared first and
    // the file's row FOR SHARE, and the library delete (also Read Committed) takes the lock exclusive, so
    // the delete's usage scan, a later statement, sees this membership once the attach has committed. A font
    // delete takes no library lock: a font assignment stays at its isolation, so a delete that waited behind
    // the font's share lock aborts and retries instead of missing the membership.
    if (parsed.kind === "font" && !parsed.remove) await withSerializableTransaction(prisma, write);
    else await prisma.$transaction(write);
    return this.get(scope, profileId);
  }

  /**
   * Makes an attached, live music track the profile's default (`music[0]`):
   * it moves first and every other track keeps its order behind it, ties
   * included. The profile row is locked first, so two promotions cannot
   * interleave. Projects keep the audio they already froze.
   */
  async promoteMusic(scope: BrandActorScope, profileId: string, audioId: string) {
    await assertBrandMutationAllowedWithAnalytics(scope, "brand.profiles", "profile");
    const prisma = this.requirePrisma();
    await prisma.$transaction(async (tx) => {
      const kitIds = await assertKitsEditable(tx, scope, [profileId]);
      await lockProfileForMembershipWrite(tx, scope, profileId);
      const memberships = await tx.brandProfileAudio.findMany({
        where: { profileId },
        orderBy: audioMembershipOrder,
        select: { id: true, audioId: true, position: true, audio: { select: { kind: true, deletedAt: true } } },
      });
      const promoted = memberships.find((membership) => membership.audioId === audioId);
      if (!promoted || promoted.audio.deletedAt || promoted.audio.kind !== "music") throw new BrandProfileMembershipError();
      const order = [promoted, ...memberships.filter((membership) => membership !== promoted)];
      for (const [position, membership] of order.entries()) {
        if (membership.position !== position) await tx.brandProfileAudio.update({ where: { id: membership.id }, data: { position } });
      }
      await markKitsEdited(tx, kitIds);
    });
    return this.get(scope, profileId);
  }

  async setDefault(scope: BrandActorScope, id: string) {
    await assertBrandMutationAllowedWithAnalytics(scope, "brand.profiles", "profile");
    const prisma = this.requirePrisma();
    const owner = resolveBrandOwner(scope);
    // Any kit can become the default, locked or not, and the default is always editable: this is how
    // an owner picks which kits stay editable. The owner lock keeps eligibility steady meanwhile.
    await prisma.$transaction(async (tx) => {
      await lockBrandOwner(tx, "brand-profiles", owner);
      const profile = await tx.brandProfile.findFirst({ where: { id, ...brandOwnerWhere(scope), deletedAt: null }, select: { id: true } });
      if (!profile) throw new BrandProfileNotFoundError();
      if (owner.workspaceId) await tx.workspace.update({ where: { id: owner.workspaceId }, data: { defaultBrandProfileId: id } });
      else await tx.user.update({ where: { id: owner.userId! }, data: { defaultBrandProfileId: id } });
      await markKitsEdited(tx, [id]);
    });
  }

  /** What deleting these profiles would affect: the default for new projects
   * and the live Recipes that name them. Keyed by profile id. */
  async usage(scope: BrandActorScope, profileIds?: string[]) {
    const prisma = this.requirePrisma();
    const [defaultId, recipes] = await Promise.all([
      this.getDefaultId(scope),
      prisma.recipe.findMany({
        where: { deletedAt: null, brandProfileId: profileIds ? { in: profileIds } : { not: null }, brandProfile: brandOwnerWhere(scope) },
        select: { id: true, name: true, brandProfileId: true },
        orderBy: [{ name: "asc" }, { id: "asc" }],
      }),
    ]);
    const byProfile: Record<string, BrandProfileUsage> = {};
    const entry = (id: string) => (byProfile[id] ??= { isDefault: false, recipes: [] });
    if (defaultId) entry(defaultId).isDefault = true;
    for (const recipe of recipes) entry(recipe.brandProfileId!).recipes.push({ id: recipe.id, name: recipe.name });
    return byProfile;
  }

  /** Deleting is cleanup: role-only, on every plan. The default and every
   * Recipe that named the profile move to `replacementProfileId`, or to no
   * profile when it is absent, in the same transaction. Projects keep the
   * brand they froze. */
  async softDelete(scope: BrandActorScope, id: string, input: BrandProfileSoftDeleteInput) {
    assertBrandManageAllowed(scope);
    const parsed = brandProfileSoftDeleteSchema.parse(input);
    const replacementId = parsed.replacementProfileId ?? null;
    if (replacementId) {
      if (replacementId === id) throw new BrandProfileMembershipError();
      // Naming a profile applies it, so the plan has to admit profiles.
      assertBrandMutationAllowed(scope, "brand.profiles");
    }
    const prisma = this.requirePrisma();
    await prisma.$transaction(async (tx) => {
      // The owner lock comes before any kit row, as in every kit writer, so a delete and an edit queue.
      await lockBrandOwner(tx, "brand-profiles", resolveBrandOwner(scope));
      // Ownership first, with plain reads that lock no kit row: a foreign or missing profile, or a missing
      // replacement, is refused before anything is written. The locked reads below confirm both again.
      const owned = await tx.brandProfile.findFirst({ where: { id, ...brandOwnerWhere(scope), deletedAt: null }, select: { id: true } });
      if (!owned) throw new BrandProfileNotFoundError();
      if (replacementId) {
        const candidate = await tx.brandProfile.findFirst({ where: { id: replacementId, ...brandOwnerWhere(scope), deletedAt: null }, select: { id: true } });
        if (!candidate) throw new BrandProfileMembershipError();
      }
      // The Workspace or user row that holds the default comes before the kit rows, as in a default switch.
      await tx.user.updateMany({ where: { defaultBrandProfileId: id }, data: { defaultBrandProfileId: replacementId } });
      await tx.workspace.updateMany({ where: { defaultBrandProfileId: id }, data: { defaultBrandProfileId: replacementId } });
      // Lock the profile and its replacement together, in id order. A delete of
      // the replacement running at the same time waits here, then sees this
      // move committed and carries it on; it can't strand a default or Recipe
      // on a deleted profile.
      const lockIds = replacementId ? [id, replacementId] : [id];
      await tx.$queryRaw`SELECT "id" FROM "BrandProfile" WHERE "id" = ANY(${lockIds}::uuid[]) AND "deletedAt" IS NULL ORDER BY "id" FOR NO KEY UPDATE`;
      const profile = await tx.brandProfile.findFirst({ where: { id, revision: parsed.revision, ...brandOwnerWhere(scope), deletedAt: null }, select: { id: true } });
      if (!profile) throw new BrandProfileNotFoundError();
      if (replacementId) {
        const replacement = await tx.brandProfile.findFirst({ where: { id: replacementId, ...brandOwnerWhere(scope), deletedAt: null }, select: { id: true } });
        if (!replacement) throw new BrandProfileMembershipError();
      }
      await tx.brandProfile.update({ where: { id }, data: { deletedAt: new Date(), revision: { increment: 1 }, updatedByUserId: scope.actorUserId } });
      // Moving a Recipe's profile is a content edit, as in RecipeService.update.
      const recipes = await tx.recipe.findMany({ where: { brandProfileId: id, deletedAt: null }, select: { id: true } });
      if (recipes.length > 0) {
        const recipeIds = recipes.map((recipe) => recipe.id);
        await tx.recipe.updateMany({
          where: { id: { in: recipeIds } },
          data: { brandProfileId: replacementId, revision: { increment: 1 }, contentRevision: { increment: 1 }, updatedByUserId: scope.actorUserId },
        });
        const rules = await tx.autopilotRule.findMany({ where: { recipeId: { in: recipeIds } }, select: { id: true } });
        await onRecipeContentChanged(tx, rules.map((rule) => rule.id));
        // Counter last, after every other lock.
        await flushWorkspaceEvents(tx);
      }
    });
  }

  async resolveForProject(scope: BrandActorScope, input: { profileId: string; templateId?: string | null }) {

    try {
      assertBrandApplicationAllowed(scope);
    } catch (error) {
      await recordBrandEvent(scope, {
        type: "brand_premium_mutation_blocked",
        workspaceId: scope.workspaceId,
        actorUserId: scope.actorUserId,
        metadata: {
          profileId: input.profileId,
          assetKind: "profile",
          planTier: resolvePricingTier(scope.pricingTier),
          outcome: "blocked",
        },
      });
      throw error;
    }
    const prisma = this.requirePrisma();
    const profile = await prisma.brandProfile.findFirst({ where: { id: input.profileId, ...brandOwnerWhere(scope), deletedAt: null }, include: { templates: { include: { template: true } }, audio: { orderBy: audioMembershipOrder, include: { audio: true } } } });
    if (!profile) throw new BrandProfileNotFoundError();
    // No storage call: attaching verified the logo, and render omits one
    // whose object is gone or does not decode.
    // Deleting a look detaches it; a membership left behind (an attach that
    // raced the delete) is still never applied, and a default naming it is ignored.
    const live = profile.templates.filter((membership) => !membership.template.deletedAt);
    const memberTemplateIds = live.map((membership) => membership.templateId);
    const defaultTemplateId = memberTemplateIds.includes(profile.defaultTemplateId ?? "") ? profile.defaultTemplateId : null;
    const selectedId = resolveProfileStyleSelection({ requestedTemplateId: input.templateId ?? null, defaultTemplateId, memberTemplateIds });
    const selected = selectedId ? live.find((membership) => membership.templateId === selectedId)?.template ?? null : null;
    const profileSnapshot = buildBrandProfileSnapshot(profile, selected, brandAudioSnapshot(profile.audio));
    return {
      profileId: profile.id,
      profileSnapshot,
      templateId: selected?.id ?? null,
      // The same value as `profileSnapshot.style`: Project intake, Upload
      // Session admission and applyToProject freeze both from here.
      templateSnapshot: profileSnapshot.style,
    };
  }

  async applyToProject(
    scope: BrandActorScope,
    projectId: string,
    input: { profileId: string; templateId?: string | null },
  ) {
    const resolved = await this.resolveForProject(scope, input);
    const prisma = this.requirePrisma();
    await prisma.$transaction(async (tx) => {
      const updated = await tx.project.updateMany({
        where: {
          id: projectId,
          workspaceId: scope.workspaceId,
        },
        data: {
          brandProfileId: resolved.profileId,
          brandProfileSnapshot: resolved.profileSnapshot as Prisma.InputJsonValue,
          brandTemplateId: resolved.templateId,
          brandSnapshot: resolved.templateSnapshot
            ? (resolved.templateSnapshot as unknown as Prisma.InputJsonValue)
            : Prisma.JsonNull,
          updatedByUserId: scope.actorUserId,
        },
      });
      if (updated.count === 0) throw new BrandProfileNotFoundError();
      await tx.programAnalyticsEvent.create({
        data: {
          workspaceId: scope.workspaceId,
          actorUserId: scope.actorUserId,
          projectId,
          type: "brand_profile_applied",
          metadata: {
            profileId: resolved.profileId,
            ...(resolved.templateId ? { templateId: resolved.templateId } : {}),
            assetKind: "profile",
            planTier: resolvePricingTier(scope.pricingTier),
            outcome: "succeeded",
          },
        },
      });
    });
    return resolved;
  }

  /** An upload link for a new logo, signed for an upload key. Create or PATCH
   * verifies the upload and stores an attached copy, never this key. */
  async presignLogoUpload(scope: BrandActorScope, input: PresignBrandLogoInput) {
    await assertBrandMutationAllowedWithAnalytics(scope, "brand.customFonts", "profile");
    const parsed = presignBrandLogoSchema.parse(input);
    if (!isR2Configured()) throw new BrandProfileStorageError();
    const key = brandLogoUploadKey(scope, parsed.contentType);
    const uploadUrl = await presignSingleUploadUrl({ key, contentType: parsed.contentType });
    return { key, uploadUrl, contentType: parsed.contentType };
  }

  async resolveProfileForTemplate(scope: BrandActorScope, templateId: string) {
    const prisma = this.requirePrisma();
    const membership = await prisma.brandProfileTemplate.findFirst({ where: { templateId, profile: { ...brandOwnerWhere(scope), deletedAt: null } }, select: { profileId: true } });
    return membership?.profileId ?? null;
  }

}

export const brandProfileService = new BrandProfileService();
