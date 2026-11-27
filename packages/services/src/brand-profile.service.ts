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
  brandProfileUpdateSchema,
  brandVisualIdentitySchema,
  brandVoiceGuidanceSchema,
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
  brandOwnerStoragePrefix,
  brandOwnerWhere,
  lockBrandOwner,
  resolveBrandOwner,
  type BrandActorScope,
} from "./brand-ownership";
import { requirePlanFeature, requireWithinPlanLimit } from "./plan-features";
import type { IntegrationMutation } from "./operation-receipt";
import { getOperationReceiptExecutor } from "./operation-receipt-runtime";
import { workspaceService } from "./workspace.service";
import { onRecipeContentChanged } from "./recipe-content-change";
import { flushWorkspaceEvents } from "./workspace-event";
import { analyticsService } from "./analytics.service";
import { headObject, isR2Configured, presignDownloadUrl, presignSingleUploadUrl } from "./r2-storage";
import {
  ExpectedDomainFailureError,
  type ExpectedDomainFailureCatalog,
} from "./expected-domain-failure";
import { requirePrisma } from "./require-prisma";
import { brandTemplateSnapshot, type BrandTemplateSnapshotSource } from "./brand-template.service";

const brandProfileFailureCatalog = {
  brand_profile_not_found: "missing",
  brand_profile_conflict: "conflict",
  brand_profile_membership_invalid: "unprocessable",
  brand_profile_asset_missing: "unprocessable",
  brand_profile_logo_invalid: "unprocessable",
  brand_profile_storage_unavailable: "unavailable",
} as const satisfies ExpectedDomainFailureCatalog<string>;

export type BrandProfileFailureCode = keyof typeof brandProfileFailureCatalog;

export class BrandProfileNotFoundError extends ExpectedDomainFailureError<"brand_profile_not_found"> {
  constructor() {
    const code = "brand_profile_not_found" satisfies BrandProfileFailureCode;
    super({ code, kind: brandProfileFailureCatalog[code], message: "Brand Profile not found" });
    this.name = "BrandProfileNotFoundError";
  }
}

export class BrandProfileConflictError extends ExpectedDomainFailureError<"brand_profile_conflict"> {
  constructor(message = "This Brand Profile changed in another session") {
    const code = "brand_profile_conflict" satisfies BrandProfileFailureCode;
    super({ code, kind: brandProfileFailureCatalog[code], message });
    this.name = "BrandProfileConflictError";
  }
}

export class BrandProfileMembershipError extends ExpectedDomainFailureError<"brand_profile_membership_invalid"> {
  constructor() {
    const code = "brand_profile_membership_invalid" satisfies BrandProfileFailureCode;
    super({ code, kind: brandProfileFailureCatalog[code], message: "The selected resource does not belong to this Brand Profile owner" });
    this.name = "BrandProfileMembershipError";
  }
}

export class BrandProfileMissingAssetError extends ExpectedDomainFailureError<"brand_profile_asset_missing"> {
  constructor() {
    const code = "brand_profile_asset_missing" satisfies BrandProfileFailureCode;
    super({ code, kind: brandProfileFailureCatalog[code], message: "Replace missing Brand Profile assets before applying this profile" });
    this.name = "BrandProfileMissingAssetError";
  }
}

export class BrandProfileLogoError extends ExpectedDomainFailureError<"brand_profile_logo_invalid"> {
  constructor() {
    const code = "brand_profile_logo_invalid" satisfies BrandProfileFailureCode;
    super({ code, kind: brandProfileFailureCatalog[code], message: "Upload the logo again: use a PNG, SVG, JPEG or WebP file up to 2 MB" });
    this.name = "BrandProfileLogoError";
  }
}

export class BrandProfileStorageError extends ExpectedDomainFailureError<"brand_profile_storage_unavailable"> {
  constructor() {
    const code = "brand_profile_storage_unavailable" satisfies BrandProfileFailureCode;
    super({ code, kind: brandProfileFailureCatalog[code], message: "Brand storage is temporarily unavailable" });
    this.name = "BrandProfileStorageError";
  }
}

export interface BrandProfileUsage {
  /** The Workspace's (or personal) default for new projects. */
  isDefault: boolean;
  recipes: { id: string; name: string }[];
}

type SnapshotProfile = Pick<
  BrandProfile,
  "id" | "name" | "revision" | "visualIdentity" | "voiceGuidance" | "approvalRule"
> | {
  id: string;
  name: string;
  revision: number;
  visualIdentity: unknown;
  voiceGuidance: unknown;
  approvalRule: string;
};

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

/** Where this owner's logos are uploaded: one fresh key per upload, never reused. */
function brandLogoKeyPattern(scope: BrandActorScope) {
  const prefix = brandOwnerStoragePrefix(scope, "brand-logos").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${prefix}[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.(png|svg|jpg|webp)$`);
}

/** True when `key` is one this owner's logo presign could have issued. */
export function isOwnedBrandLogoKey(scope: BrandActorScope, key: string): boolean {
  return brandLogoKeyPattern(scope).test(key);
}

type LogoObjectInfo = { contentType: string | null; sizeBytes: number | null };

async function brandLogoObjectInfo(key: string): Promise<LogoObjectInfo | null> {
  try {
    return await headObject(key);
  } catch {
    return null;
  }
}

/**
 * Admits the logo a create or PATCH submits, before it is stored or ever
 * signed. The logo already on the profile is kept as is. A new key must be one
 * this owner's presign issued, and its uploaded object must exist with an
 * allowed type and size. Replaced objects are kept: frozen Projects, Upload
 * Sessions and accepted renders may still point at them.
 */
async function admitBrandLogo(
  scope: BrandActorScope,
  next: BrandLogo | null,
  current: BrandLogo | null,
  objectInfo: (key: string) => Promise<LogoObjectInfo | null>,
) {
  if (!next || next.storageKey === current?.storageKey) return;
  if (!isOwnedBrandLogoKey(scope, next.storageKey)) throw new BrandProfileMembershipError();
  const object = await objectInfo(next.storageKey);
  const type = brandLogoContentTypeSchema.safeParse(object?.contentType?.split(";")[0]?.trim().toLowerCase());
  if (!object || !type.success || !object.sizeBytes || object.sizeBytes > BRAND_LOGO_MAX_BYTES) throw new BrandProfileLogoError();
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
async function toAggregate(profile: ProfileAggregate, options: { signAccess?: boolean } = {}) {
  const signAccess = options.signAccess ?? true;
  const accessUrlOf = (key: string) => (signAccess ? safeAccessUrl(key) : Promise.resolve(null));
  const identity = brandVisualIdentitySchema.parse(profile.visualIdentity);
  return {
    id: profile.id,
    name: profile.name,
    slug: profile.slug,
    revision: profile.revision,
    identity,
    /** A short-lived link to the profile's logo; null without one, or while its object is unreachable. */
    logoUrl: identity.logo ? await accessUrlOf(identity.logo.storageKey) : null,
    voice: brandVoiceGuidanceSchema.parse(profile.voiceGuidance),
    approvalRule: profile.approvalRule as "none" | "approval_required",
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
            fingerprint: asset.fingerprint,
            accessUrl,
            missing: signAccess && accessUrl === null,
          };
        }),
    ),
    fonts: await Promise.all(
      profile.fonts
        .filter(({ font }) => !font.deletedAt && validatedFontFaceSchema.safeParse(font.face).success)
        .map(async ({ font, role, position }) => {
          const accessUrl = await accessUrlOf(font.storageKey);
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
    ),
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

export class BrandProfileService {
  private requirePrisma = requirePrisma;
  private objectExists = brandObjectExists;
  private logoObjectInfo = brandLogoObjectInfo;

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
    return Promise.all(rows.map((row) => toAggregate(row)));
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

  async get(scope: BrandActorScope, id: string) {
    const prisma = this.requirePrisma();
    const profile = await prisma.brandProfile.findFirst({ where: { id, ...brandOwnerWhere(scope), deletedAt: null }, include: profileInclude });
    if (!profile) throw new BrandProfileNotFoundError();
    return toAggregate(profile);
  }

  /**
   * With a `mutation` the create is one Operation Receipt: the profile row, its
   * memberships and the receipt commit together, and a retry with the same key
   * returns the profile it already created instead of a second one.
   */
  async create(scope: BrandActorScope, input: BrandProfileCreateInput, mutation?: IntegrationMutation) {
    const parsed = brandProfileCreateSchema.parse(input);
    // Entitlement for new work. With a receipt it runs after the replay lookup, so a plan
    // change or downgrade since the acceptance cannot hide it or replace a body-conflict 409.
    const assertNewWorkAllowed = async () => {
      await assertBrandMutationAllowedWithAnalytics(scope, "brand.profiles", "profile");
      assertApprovalRuleAllowed(scope, parsed.approvalRule, null);
    };
    if (!mutation) await assertNewWorkAllowed();
    // The logo key is admitted before anything stores or signs it.
    const identity = parsed.identity ?? brandVisualIdentitySchema.parse({});
    await admitBrandLogo(scope, identity.logo, null, this.logoObjectInfo);
    const prisma = this.requirePrisma();
    const owner = resolveBrandOwner(scope);
    const createIn = async (tx: Prisma.TransactionClient) => {
      await lockBrandOwner(tx, "brand-profiles", owner);
      const active = await tx.brandProfile.count({ where: { ...brandOwnerWhere(scope), deletedAt: null } });
      requireWithinPlanLimit(scope.pricingTier, "brandProfiles", active);
      let template: BrandTemplate | null = null;
      if (parsed.defaultTemplateId) {
        template = await tx.brandTemplate.findFirst({ where: { id: parsed.defaultTemplateId, isBuiltIn: false, deletedAt: null, ...templateMembershipOwnerWhere(scope) } });
        if (!template) throw new BrandProfileMembershipError();
      }
      const profile = await tx.brandProfile.create({ data: {
        ...owner,
        createdByUserId: scope.actorUserId,
        updatedByUserId: scope.actorUserId,
        name: parsed.name,
        slug: parsed.slug,
        visualIdentity: identity as Prisma.InputJsonValue,
        voiceGuidance: (parsed.voice ?? brandVoiceGuidanceSchema.parse({})) as Prisma.InputJsonValue,
        approvalRule: parsed.approvalRule,
        defaultTemplateId: template?.id ?? null,
      } });
      if (template) await tx.brandProfileTemplate.create({ data: { profileId: profile.id, templateId: template.id, position: 0 } });
      return profile;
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
        beforeAccept: mutation.beforeAccept,
        mutate: async (tx) => {
          await assertNewWorkAllowed();
          const profile = await createIn(tx);
          const created = await tx.brandProfile.findFirstOrThrow({ where: { id: profile.id }, include: profileInclude });
          return { resourceType: "brand_profile", resourceId: profile.id, value: await toAggregate(created, { signAccess: false }) };
        },
      });
      createdId = accepted.value.id;
      replayed = accepted.replayed;
      if (replayed) mutation.onReplay?.();
      aggregate = await withFreshAccess(accepted.value);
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
    if (mayOnlyClear && parsed.identity && !identityOnlyClearsLogo(currentIdentity, parsed.identity)) {
      await assertBrandMutationAllowedWithAnalytics(scope, "brand.profiles", "profile");
    }
    assertApprovalRuleAllowed(scope, parsed.approvalRule, current.approvalRule);
    // The logo key is admitted before anything stores or signs it.
    if (parsed.identity) await admitBrandLogo(scope, parsed.identity.logo, currentIdentity.logo, this.logoObjectInfo);
    const data: Prisma.BrandProfileUncheckedUpdateManyInput = { updatedByUserId: scope.actorUserId, revision: { increment: 1 } };
    if (parsed.name !== undefined) data.name = parsed.name;
    if (parsed.slug !== undefined) data.slug = parsed.slug;
    if (parsed.identity !== undefined) data.visualIdentity = parsed.identity as Prisma.InputJsonValue;
    if (parsed.voice !== undefined) data.voiceGuidance = parsed.voice as Prisma.InputJsonValue;
    if (parsed.approvalRule !== undefined) data.approvalRule = parsed.approvalRule;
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
    const result = await prisma.brandProfile.updateMany({ where: { id, revision: parsed.revision, ...brandOwnerWhere(scope), deletedAt: null }, data });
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
    await prisma.$transaction(async (tx) => {
      const profile = await tx.brandProfile.findFirst({ where: { id: profileId, ...brandOwnerWhere(scope), deletedAt: null }, select: { id: true } });
      if (!profile) throw new BrandProfileNotFoundError();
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
        const resource = await tx.visualAsset.findFirst({ where: { id: parsed.resourceId, ...owner, deletedAt: null }, select: { id: true } });
        if (!resource) throw new BrandProfileMembershipError();
        await tx.brandProfileAsset.upsert({ where: { profileId_assetId: { profileId, assetId: resource.id } }, create: { profileId, assetId: resource.id, role: parsed.role, position: parsed.position }, update: { role: parsed.role, position: parsed.position } });
        await tx.generatedMediaJob.updateMany({
          where: { resultAssetId: resource.id, brandSavedAt: null },
          data: { brandSavedAt: new Date() },
        });
      } else if (parsed.kind === "font") {
        if (parsed.remove) {
          await tx.brandProfileFont.deleteMany({ where: { profileId, fontId: parsed.resourceId, role: parsed.role } });
        } else {
          const resource = await tx.brandFont.findFirst({ where: { id: parsed.resourceId, ...owner, deletedAt: null }, select: { id: true, face: true } });
          if (!resource || !validatedFontFaceSchema.safeParse(resource.face).success) throw new BrandProfileMembershipError();
          await tx.brandProfileFont.upsert({ where: { profileId_role: { profileId, role: parsed.role } }, create: { profileId, fontId: resource.id, role: parsed.role, position: parsed.position }, update: { fontId: resource.id, position: parsed.position } });
        }
      } else if (parsed.remove) {
        await tx.brandProfileAudio.deleteMany({ where: { profileId, audioId: parsed.resourceId } });
      } else {
        const resource = await tx.audioAsset.findFirst({ where: { id: parsed.resourceId, deletedAt: null, ...audioMembershipOwnerWhere(scope) }, select: { id: true } });
        if (!resource) throw new BrandProfileMembershipError();
        // New tracks go last; the client's position is a render-time guess. A
        // track already attached keeps its place.
        const last = await tx.brandProfileAudio.aggregate({ where: { profileId }, _max: { position: true } });
        await tx.brandProfileAudio.upsert({ where: { profileId_audioId: { profileId, audioId: resource.id } }, create: { profileId, audioId: resource.id, position: (last._max.position ?? -1) + 1 }, update: {} });
      }
      await tx.brandProfile.update({ where: { id: profileId }, data: { revision: { increment: 1 }, updatedByUserId: scope.actorUserId } });
    });
    return this.get(scope, profileId);
  }

  async setDefault(scope: BrandActorScope, id: string) {
    await assertBrandMutationAllowedWithAnalytics(scope, "brand.profiles", "profile");
    const prisma = this.requirePrisma();
    const profile = await prisma.brandProfile.findFirst({ where: { id, ...brandOwnerWhere(scope), deletedAt: null }, select: { id: true } });
    if (!profile) throw new BrandProfileNotFoundError();
    const owner = resolveBrandOwner(scope);
    if (owner.workspaceId) await prisma.workspace.update({ where: { id: owner.workspaceId }, data: { defaultBrandProfileId: id } });
    else await prisma.user.update({ where: { id: owner.userId! }, data: { defaultBrandProfileId: id } });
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
      await tx.user.updateMany({ where: { defaultBrandProfileId: id }, data: { defaultBrandProfileId: replacementId } });
      await tx.workspace.updateMany({ where: { defaultBrandProfileId: id }, data: { defaultBrandProfileId: replacementId } });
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
    const identity = brandVisualIdentitySchema.parse(profile.visualIdentity);
    if (identity.logo && !(await this.objectExists(identity.logo.storageKey))) throw new BrandProfileMissingAssetError();
    const selectedId = resolveProfileStyleSelection({ requestedTemplateId: input.templateId ?? null, defaultTemplateId: profile.defaultTemplateId, memberTemplateIds: profile.templates.map((membership) => membership.templateId) });
    const selected = selectedId ? profile.templates.find((membership) => membership.templateId === selectedId)?.template ?? null : null;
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

  /** A one-time upload link for a new logo under this owner's logo prefix.
   * The key reaches the profile only through create or PATCH, which admit it. */
  async presignLogoUpload(scope: BrandActorScope, input: PresignBrandLogoInput) {
    await assertBrandMutationAllowedWithAnalytics(scope, "brand.profiles", "profile");
    const parsed = presignBrandLogoSchema.parse(input);
    if (!isR2Configured()) throw new BrandProfileStorageError();
    const key = `${brandOwnerStoragePrefix(scope, "brand-logos")}${randomUUID()}.${LOGO_EXTENSIONS[parsed.contentType]}`;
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
