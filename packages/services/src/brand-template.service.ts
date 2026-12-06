import type { ActorScope } from "./actor-scope";
import { workspaceService } from "./workspace.service";
import { Prisma, type BrandTemplate } from "@prisma/client";
import {
  applyBrandColorsToCaption,
  brandColorsFromCaption,
  brandTemplateCreateSchema,
  brandTemplateSnapshotSchema,
  brandTemplateUpdateSchema,
  brandTitleSchema,
  captionPresetSchema,
  DEFAULT_CAPTION_PRESET,
  hasFeature,
  type BrandLogo,
  type BrandTemplateCreateInput,
  type BrandTemplateSnapshot,
  type BrandTemplateSummary,
  type BrandTemplateUpdate,
  type BrandTitle,
} from "@narriflow/validators";
import {
  ExpectedDomainFailureError,
  type ExpectedDomainFailureCatalog,
} from "./expected-domain-failure";
import { assertBrandMutationAllowed, lockBrandOwner, lockProfileForMembershipWrite, resolveBrandOwner, type BrandActorScope } from "./brand-ownership";
import { assertKitsEditable, markKitsEdited } from "./brand-kit-eligibility";
import { requirePlanFeature, requireWithinPlanLimit } from "./plan-features";
import { brandFontService } from "./brand-font.service";
import type { IntegrationMutation } from "./operation-receipt";
import { getOperationReceiptExecutor } from "./operation-receipt-runtime";
import { requirePrisma } from "./require-prisma";

const FALLBACK_BUILT_IN_KEY = "karaoke";

/**
 * The Workspace default look, read two ways. `defaultId` is the stored
 * default (null until someone sets one, or once it is deleted): what the
 * gallery marks and the default setter changes. `effectiveDefaultId` is what
 * intake would apply to a clip with no brand (`resolveSnapshotForUser`): the
 * stored default, else the seeded fallback built-in that first use makes the
 * default. A custom default the plan no longer applies is refused at intake,
 * so it is no effective default. Previews read `effectiveDefaultId` only; an
 * import never submits it, so a later default still applies.
 */
export function templateDefaults(
  storedDefaultId: string | null,
  templates: ReadonlyArray<{ id: string; isBuiltIn: boolean; builtInKey: string | null }>,
  customTemplatesAllowed: boolean,
): { defaultId: string | null; effectiveDefaultId: string | null } {
  if (storedDefaultId) {
    const stored = templates.find((template) => template.id === storedDefaultId);
    if (!stored) return { defaultId: null, effectiveDefaultId: null };
    return { defaultId: stored.id, effectiveDefaultId: stored.isBuiltIn || customTemplatesAllowed ? stored.id : null };
  }
  const fallback = templates.find((template) => template.isBuiltIn && template.builtInKey === FALLBACK_BUILT_IN_KEY);
  return { defaultId: null, effectiveDefaultId: fallback?.id ?? null };
}

type BrandWorkspaceContext = { workspaceId: string; actorUserId: string };

const brandTemplateFailureCatalog = {
  brand_template_not_found: "missing",
  brand_template_forbidden: "forbidden",
  brand_template_revision_conflict: "conflict",
} as const satisfies ExpectedDomainFailureCatalog<string>;

export type BrandTemplateFailureCode = keyof typeof brandTemplateFailureCatalog;

function ownedTemplateWhere(userId: string, context?: BrandWorkspaceContext) {
  return context ? { workspaceId: context.workspaceId } : { userId };
}

export class BrandTemplateNotFoundError extends ExpectedDomainFailureError<"brand_template_not_found"> {
  constructor() {
    const code = "brand_template_not_found" satisfies BrandTemplateFailureCode;
    super({ code, kind: brandTemplateFailureCatalog[code], message: "Brand template not found" });
    this.name = "BrandTemplateNotFoundError";
  }
}

export class BrandTemplateForbiddenError extends ExpectedDomainFailureError<"brand_template_forbidden"> {
  constructor() {
    const code = "brand_template_forbidden" satisfies BrandTemplateFailureCode;
    super({ code, kind: brandTemplateFailureCatalog[code], message: "Brand template is read-only" });
    this.name = "BrandTemplateForbiddenError";
  }
}

export class BrandTemplateConflictError extends ExpectedDomainFailureError<"brand_template_revision_conflict"> {
  constructor() {
    const code = "brand_template_revision_conflict" satisfies BrandTemplateFailureCode;
    super({ code, kind: brandTemplateFailureCatalog[code], message: "This look changed in another tab. Your changes are still here: save again to replace it." });
    this.name = "BrandTemplateConflictError";
  }
}

/** A stored title column: null (none stored, or unreadable) is the built-in default. */
function storedTitle(value: unknown): BrandTitle | null {
  if (value === null || value === undefined) return null;
  const parsed = brandTitleSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** The title column value to write: SQL NULL for the built-in default. */
function titleColumn(title: BrandTitle | null): Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput {
  return title === null ? Prisma.DbNull : (title as unknown as Prisma.InputJsonValue);
}

export type BrandTemplateSnapshotSource = Pick<
  BrandTemplate,
  "id" | "captionPreset" | "primaryColor" | "secondaryColor" | "accentColor" | "title"
>;

/** The caption look of a brand without a saved look: what clips get with no template. */
function noTemplateLook() {
  return { id: null, captionPreset: DEFAULT_CAPTION_PRESET, ...brandColorsFromCaption(DEFAULT_CAPTION_PRESET), accentColor: null, title: null };
}

/**
 * The one style snapshot builder. Projects freeze it as `brandSnapshot` and
 * Brand Profiles as `style`; campaign checks compare the two as JSON, so both
 * go through this function and the schema's key order. The caption fields come
 * from `template` (the no-template look when null) and the logo fields from the
 * Brand Profile's `logo` (none when null).
 */
export function brandTemplateSnapshot(
  template: BrandTemplateSnapshotSource | null,
  logo: BrandLogo | null = null,
): BrandTemplateSnapshot {
  const look = template ?? noTemplateLook();
  return brandTemplateSnapshotSchema.parse({
    templateId: look.id,
    captionPreset: look.captionPreset,
    logoStorageKey: logo?.storageKey ?? null,
    logoPosition: logo?.position ?? "bot-right",
    logoOpacity: logo?.opacity ?? 80,
    logoScalePct: logo?.scalePct ?? 15,
    logoCenter: logo?.center ?? null,
    primaryColor: look.primaryColor,
    secondaryColor: look.secondaryColor,
    accentColor: look.accentColor,
    title: storedTitle(look.title),
  });
}

function toSummary(template: BrandTemplate): BrandTemplateSummary {
  return {
    id: template.id,
    userId: template.userId,
    name: template.name,
    isBuiltIn: template.isBuiltIn,
    builtInKey: template.builtInKey,
    captionPreset: captionPresetSchema.parse(template.captionPreset),
    primaryColor: template.primaryColor,
    secondaryColor: template.secondaryColor,
    accentColor: template.accentColor,
    title: storedTitle(template.title),
    revision: template.revision,
    createdAt: template.createdAt.toISOString(),
    updatedAt: template.updatedAt.toISOString(),
  };
}

type ProfileJoin = { profileId: string; makeDefault: boolean };

/**
 * A new look joins a Brand Profile inside its create transaction: last
 * position, and the profile's default when asked. Joining is a Brand Profiles
 * mutation, so its plan and role gate apply here too, under the same
 * transaction as the count limit.
 */
async function joinProfile(
  tx: Prisma.TransactionClient,
  actor: BrandActorScope,
  templateId: string,
  join: ProfileJoin,
): Promise<void> {
  assertBrandMutationAllowed(actor, "brand.profiles");
  // The owner lock and the kit check come before any kit row.
  const kitIds = await assertKitsEditable(tx, actor, [join.profileId]);
  // The profile row first, then the membership row: the order every membership
  // write takes. A profile deleted meanwhile is not found.
  await lockProfileForMembershipWrite(tx, actor, join.profileId, join.makeDefault ? { defaultTemplateId: templateId } : {});
  const last = await tx.brandProfileTemplate.aggregate({ where: { profileId: join.profileId }, _max: { position: true } });
  await tx.brandProfileTemplate.create({
    data: { profileId: join.profileId, templateId, position: (last._max.position ?? -1) + 1 },
  });
  await markKitsEdited(tx, kitIds);
}

export class BrandTemplateService {
  private requirePrisma = requirePrisma;

  /** Creates a custom template once the Workspace's active custom templates,
   * counted under its lock, leave room on its plan. Built-ins never count.
   * With a `mutation` the row and its Operation Receipt commit together, so a
   * retry with the same key returns the template it already made.
   * `prepare` resolves everything that depends on mutable state (the acting
   * member's plan, a duplicate's source, font selection) from the live actor.
   * With a receipt it runs only for new work, after the replay lookup, so a
   * deleted source or a downgrade since the acceptance cannot hide the replay. */
  private async createCounted(
    prisma: ReturnType<typeof requirePrisma>,
    scope: ActorScope,
    prepare: (
      actor: Awaited<ReturnType<typeof workspaceService.requireActor>>,
      tx: Prisma.TransactionClient,
    ) => Promise<Prisma.BrandTemplateUncheckedCreateInput>,
    receipt?: {
      mutation: IntegrationMutation;
      command: "create_brand_template" | "duplicate_brand_template";
      input: unknown;
    },
    join?: ProfileJoin,
  ): Promise<BrandTemplateSummary> {
    const { workspaceId } = scope;
    const createIn = async (tx: Prisma.TransactionClient) => {
      const actor = await workspaceService.requireActor(scope.actorUserId, workspaceId, "brand.manage");
      const data = await prepare(actor, tx);
      await lockBrandOwner(tx, "brand-templates", { userId: null, workspaceId });
      const active = await tx.brandTemplate.count({
        where: { workspaceId, isBuiltIn: false, deletedAt: null },
      });
      requireWithinPlanLimit(actor.pricingTier, "brandTemplates", active);
      const created = await tx.brandTemplate.create({ data });
      if (join) await joinProfile(tx, actor, created.id, join);
      return toSummary(created);
    };
    if (!receipt) return prisma.$transaction(createIn);
    const accepted = await getOperationReceiptExecutor().execute({
      identity: {
        workspaceId,
        actorUserId: scope.actorUserId,
        command: receipt.command,
        clientIdempotencyKey: receipt.mutation.clientIdempotencyKey,
      },
      input: receipt.input,
      authorize: async () => {
        await workspaceService.requireActor(scope.actorUserId, workspaceId, "brand.manage");
      },
      beforeAccept: receipt.mutation.beforeAccept,
      mutate: async (tx) => {
        const value = await createIn(tx);
        return { resourceType: "brand_template", resourceId: value.id, value };
      },
    });
    if (accepted.replayed) receipt.mutation.onReplay?.();
    return accepted.value;
  }

  /** A template's own snapshot, without a logo: a caption look on its own. */
  buildSnapshot(template: BrandTemplateSnapshotSource): BrandTemplateSnapshot {
    return brandTemplateSnapshot(template);
  }

  async list(scope: ActorScope): Promise<{
    builtIns: BrandTemplateSummary[];
    mine: BrandTemplateSummary[];
    defaultId: string | null;
    effectiveDefaultId: string | null;
  }> {
    const actor = await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "content.view");
    const prisma = this.requirePrisma();
    const [builtIns, mine, user] = await Promise.all([
      prisma.brandTemplate.findMany({
        where: { isBuiltIn: true, deletedAt: null },
        orderBy: { name: "asc" },
      }),
      prisma.brandTemplate.findMany({
        where: { workspaceId: scope.workspaceId, deletedAt: null },
        orderBy: { createdAt: "desc" },
      }),
      prisma.workspace.findUnique({ where: { id: scope.workspaceId }, select: { defaultBrandTemplateId: true } }),
    ]);

    return {
      builtIns: builtIns.map(toSummary),
      mine: mine.map(toSummary),
      ...templateDefaults(user?.defaultBrandTemplateId ?? null, [...builtIns, ...mine], hasFeature(actor.pricingTier, "brand.customTemplates")),
    };
  }

  async get(scope: ActorScope, id: string): Promise<BrandTemplateSummary> {
    await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "content.view");
    const prisma = this.requirePrisma();
    const template = await prisma.brandTemplate.findFirst({
      where: {
        id,
        deletedAt: null,
        OR: [{ isBuiltIn: true }, { workspaceId: scope.workspaceId }],
      },
    });
    if (!template) throw new BrandTemplateNotFoundError();
    return toSummary(template);
  }

  // Runtime readers supply explicit asset ownership facts after actor admission.
  async getRaw(id: string, userId: string, context?: BrandWorkspaceContext): Promise<BrandTemplate | null> {
    const prisma = this.requirePrisma();
    const template = await prisma.brandTemplate.findFirst({
      where: { id, deletedAt: null },
    });
    if (!template) return null;
    if (!template.isBuiltIn) {
      if (context ? template.workspaceId !== context.workspaceId : template.userId !== userId) return null;
    }
    return template;
  }

  /** Creates a look; with `profileId` it joins that Brand Profile in the same
   * transaction, and with `makeDefault` becomes its default (see
   * `brandTemplateCreateSchema`). A retry with the same key replays all of it. */
  async create(
    scope: ActorScope,
    input: BrandTemplateCreateInput,
    mutation?: IntegrationMutation,
  ): Promise<BrandTemplateSummary> {
    const { profileId, makeDefault, ...parsed } = brandTemplateCreateSchema.parse(input);
    const join = profileId ? { profileId, makeDefault: makeDefault ?? false } : undefined;
    const prisma = this.requirePrisma();
    return this.createCounted(prisma, scope, async (actor) => {
      const assetOwnerUserId = actor.workspaceOwnerUserId;
      await brandFontService.assertSelection(actor, parsed.captionPreset.fontAsset);
      await brandFontService.assertSelection(actor, parsed.title?.style.fontAsset);
      const captionPreset = applyBrandColorsToCaption(
        parsed.captionPreset,
        parsed.primaryColor,
        parsed.secondaryColor,
      );
      requirePlanFeature(actor.pricingTier, "brand.customTemplates");
      return {
        userId: assetOwnerUserId,
        workspaceId: scope.workspaceId,
        createdByUserId: scope.actorUserId,
        updatedByUserId: scope.actorUserId,
        name: parsed.name,
        isBuiltIn: false,
        captionPreset: captionPreset as unknown as Prisma.InputJsonValue,
        primaryColor: parsed.primaryColor,
        secondaryColor: parsed.secondaryColor,
        accentColor: parsed.accentColor ?? null,
        title: titleColumn(parsed.title ?? null),
      };
    }, mutation && { mutation, command: "create_brand_template", input: { ...parsed, ...(join ?? {}) } }, join);
  }

  async update(
    scope: ActorScope,
    id: string,
    input: BrandTemplateUpdate,
  ): Promise<BrandTemplateSummary> {
    const actor = await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "brand.manage");
    const parsed = brandTemplateUpdateSchema.parse(input);
    requirePlanFeature(actor.pricingTier, "brand.customTemplates");
    const prisma = this.requirePrisma();

    const existing = await prisma.brandTemplate.findFirst({
      where: { id, deletedAt: null },
    });
    if (!existing) throw new BrandTemplateNotFoundError();
    if (
      existing.isBuiltIn ||
      existing.workspaceId !== scope.workspaceId
    ) {
      throw new BrandTemplateForbiddenError();
    }

    if (parsed.captionPreset?.fontAsset && JSON.stringify(parsed.captionPreset.fontAsset) !== JSON.stringify(captionPresetSchema.parse(existing.captionPreset).fontAsset)) {
      await brandFontService.assertSelection(actor, parsed.captionPreset.fontAsset);
    }
    // The title's uploaded font, when it changes (a stored one may since have been deleted; it then draws its family).
    const titleFont = parsed.title?.style.fontAsset;
    if (titleFont && JSON.stringify(titleFont) !== JSON.stringify(storedTitle(existing.title)?.style.fontAsset ?? null)) {
      await brandFontService.assertSelection(actor, titleFont);
    }

    const data: Prisma.BrandTemplateUpdateManyMutationInput = { updatedByUserId: scope.actorUserId, revision: { increment: 1 } };
    if (parsed.name !== undefined) data.name = parsed.name;
    if (parsed.primaryColor !== undefined) data.primaryColor = parsed.primaryColor;
    if (parsed.secondaryColor !== undefined) {
      data.secondaryColor = parsed.secondaryColor;
    }
    if (parsed.accentColor !== undefined) data.accentColor = parsed.accentColor;
    if (parsed.title !== undefined) data.title = titleColumn(parsed.title);

    const nextPrimary = parsed.primaryColor ?? existing.primaryColor;
    const nextSecondary = parsed.secondaryColor ?? existing.secondaryColor;
    const baseCaption = parsed.captionPreset
      ? captionPresetSchema.parse(parsed.captionPreset)
      : captionPresetSchema.parse(existing.captionPreset);
    const nextCaption = applyBrandColorsToCaption(
      baseCaption,
      nextPrimary,
      nextSecondary,
    );
    data.captionPreset = nextCaption as unknown as Prisma.InputJsonValue;

    // The revision guard: an edit made from an older read (a restored draft,
    // another tab) is refused instead of undoing the newer save. The answer is
    // the row this statement wrote (`UPDATE … RETURNING`), never a later read
    // that could carry another tab's revision with this editor's values.
    // A look inside a kit is an edit of that kit: the owner lock and the kit check come first, and a
    // committed edit makes the kit the most recently edited. Its content is not a parent setting, so
    // the kit's revision stays.
    const written = await prisma.$transaction(async (tx) => {
      await lockBrandOwner(tx, "brand-profiles", resolveBrandOwner(actor));
      const kit = await tx.brandProfileTemplate.findUnique({ where: { templateId: id }, select: { profileId: true } });
      const kitIds = kit ? await assertKitsEditable(tx, actor, [kit.profileId]) : [];
      const [row] = await tx.brandTemplate.updateManyAndReturn({
        where: { id, revision: parsed.expectedRevision, workspaceId: scope.workspaceId, deletedAt: null },
        data,
      });
      if (row) await markKitsEdited(tx, kitIds);
      return row;
    });
    if (!written) {
      const live = await prisma.brandTemplate.count({ where: { id, workspaceId: scope.workspaceId, deletedAt: null } });
      if (!live) throw new BrandTemplateNotFoundError();
      throw new BrandTemplateConflictError();
    }
    return toSummary(written);
  }

  async softDelete(scope: ActorScope, id: string): Promise<void> {
    const actor = await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "brand.manage");
    const prisma = this.requirePrisma();
    const existing = await prisma.brandTemplate.findFirst({
      where: { id, deletedAt: null },
    });
    if (!existing) throw new BrandTemplateNotFoundError();
    if (
      existing.isBuiltIn ||
      existing.workspaceId !== scope.workspaceId
    ) {
      throw new BrandTemplateForbiddenError();
    }

    // Lock order, as in every kit writer: the owner lock, then the template, then the Workspace row, then
    // profiles, then memberships. The default switch takes the owner lock and the Workspace row before
    // its kit, so the two queue instead of deadlocking. Attaching a look share-locks the live template
    // before its profile in the same order, so an attach either waits for this delete and is refused, or
    // commits first and this transaction's sweep below sees its membership and default. Cleanup never
    // checks kit eligibility or writes `editedAt`.
    await prisma.$transaction(async (tx) => {
      await lockBrandOwner(tx, "brand-profiles", resolveBrandOwner(actor));
      await tx.brandTemplate.update({
        where: { id },
        data: { deletedAt: new Date(), revision: { increment: 1 }, updatedByUserId: scope.actorUserId },
      });
      await tx.workspace.updateMany({
        where: { id: scope.workspaceId, defaultBrandTemplateId: id },
        data: { defaultBrandTemplateId: null },
      });
      // The Brand Profile holding the look loses it as a member and as its
      // default here, so no later import applies a deleted look. Profile rows
      // are locked before their membership row, as every membership write does.
      await tx.brandProfile.updateMany({
        where: { OR: [{ defaultTemplateId: id }, { templates: { some: { templateId: id } } }] },
        data: { revision: { increment: 1 }, updatedByUserId: scope.actorUserId },
      });
      await tx.brandProfile.updateMany({ where: { defaultTemplateId: id }, data: { defaultTemplateId: null } });
      await tx.brandProfileTemplate.deleteMany({ where: { templateId: id } });
    });
  }

  async setDefault(scope: ActorScope, id: string): Promise<void> {
    const actor = await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "workspace.manage");
    const context = scope;
    const prisma = this.requirePrisma();
    const template = await prisma.brandTemplate.findFirst({
      where: {
        id,
        deletedAt: null,
        OR: [{ isBuiltIn: true }, { workspaceId: scope.workspaceId }],
      },
    });
    if (!template) throw new BrandTemplateNotFoundError();
    if (!template.isBuiltIn) requirePlanFeature(actor.pricingTier, "brand.customTemplates");

    await prisma.workspace.update({ where: { id: context.workspaceId }, data: { defaultBrandTemplateId: id } });
  }

  async duplicate(
    scope: ActorScope,
    id: string,
    newName?: string,
    mutation?: IntegrationMutation,
  ): Promise<BrandTemplateSummary> {
    const prisma = this.requirePrisma();
    return this.createCounted(prisma, scope, async (actor, tx) => {
      requirePlanFeature(actor.pricingTier, "brand.customTemplates");
      const source = await tx.brandTemplate.findFirst({
        where: {
          id,
          deletedAt: null,
          OR: [{ isBuiltIn: true }, { workspaceId: scope.workspaceId }],
        },
      });
      if (!source) throw new BrandTemplateNotFoundError();
      // The copy selects the source's uploaded fonts again, so it gets the check a create gets.
      await brandFontService.assertSelection(actor, captionPresetSchema.parse(source.captionPreset).fontAsset);
      await brandFontService.assertSelection(actor, storedTitle(source.title)?.style.fontAsset);
      return {
        userId: actor.workspaceOwnerUserId,
        workspaceId: scope.workspaceId,
        createdByUserId: scope.actorUserId,
        updatedByUserId: scope.actorUserId,
        name: newName?.trim() || `${source.name} (Copy)`,
        isBuiltIn: false,
        captionPreset: source.captionPreset as Prisma.InputJsonValue,
        primaryColor: source.primaryColor,
        secondaryColor: source.secondaryColor,
        accentColor: source.accentColor,
        title: titleColumn(storedTitle(source.title)),
      };
    }, mutation && { mutation, command: "duplicate_brand_template", input: { sourceId: id, name: newName?.trim() || null } });
  }

  async ensureFirstUseDefault(userId: string, context?: BrandWorkspaceContext): Promise<string | null> {
    const prisma = this.requirePrisma();
    const owner = context
      ? await prisma.workspace.findUnique({ where: { id: context.workspaceId }, select: { defaultBrandTemplateId: true } })
      : await prisma.user.findUnique({ where: { id: userId }, select: { defaultBrandTemplateId: true } });
    if (!owner) return null;
    if (owner.defaultBrandTemplateId) {
      const stillExists = await prisma.brandTemplate.findFirst({
        where: { id: owner.defaultBrandTemplateId, deletedAt: null },
        select: { id: true },
      });
      if (stillExists) return owner.defaultBrandTemplateId;
    }

    const fallback = await prisma.brandTemplate.findFirst({
      where: { isBuiltIn: true, builtInKey: FALLBACK_BUILT_IN_KEY, deletedAt: null },
      select: { id: true },
    });
    if (!fallback) return null;

    if (context) {
      await prisma.workspace.update({ where: { id: context.workspaceId }, data: { defaultBrandTemplateId: fallback.id } });
    } else {
      await prisma.user.update({ where: { id: userId }, data: { defaultBrandTemplateId: fallback.id } });
    }
    return fallback.id;
  }

  async resolveSnapshotForUser(
    userId: string,
    requestedTemplateId: string | null | undefined,
    context: BrandWorkspaceContext,
  ): Promise<{ snapshot: BrandTemplateSnapshot; templateId: string } | null> {
    const prisma = this.requirePrisma();
    const workspace = await prisma.workspace.findUnique({
      where: { id: context.workspaceId },
      select: { defaultBrandTemplateId: true, pricingTier: true },
    });

    let templateId: string | null = requestedTemplateId ?? workspace?.defaultBrandTemplateId ?? null;

    if (!templateId) {
      templateId = await this.ensureFirstUseDefault(userId, context);
    }
    if (!templateId) return null;

    const template = await prisma.brandTemplate.findFirst({
      where: {
        id: templateId,
        deletedAt: null,
        OR: [{ isBuiltIn: true }, ownedTemplateWhere(userId, context)],
      },
    });
    if (!template) return null;
    // A custom template, requested or the Workspace default, is applied only
    // on a plan that includes custom templates; built-ins are free.
    if (!template.isBuiltIn) requirePlanFeature(workspace?.pricingTier, "brand.customTemplates");

    return { snapshot: this.buildSnapshot(template), templateId: template.id };
  }
}

export const brandTemplateService = new BrandTemplateService();
