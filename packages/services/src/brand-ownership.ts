import type { Prisma } from "@prisma/client";
import {
  brandPlanRequirement,
  planCountRequirement,
  PRICING_TIER_ORDER,
  resolvePricingTier,
  workspaceAllowsCapability,
  type BrandPlanRequirement,
  type PlanCountLimit,
  type WorkspaceAccessRole,
  type WorkspaceAccessStatus,
} from "@narriflow/validators";
import { PlanRequirementError, type PlanFeature } from "./plan-features";
import { analyticsService } from "./analytics.service";
import { BrandProfileNotFoundError } from "./brand-profile-failures";
import {
  ExpectedDomainFailureError,
  type ExpectedDomainFailureCatalog,
} from "./expected-domain-failure";

export interface BrandActorScope {
  actorUserId: string;
  workspaceId: string;
  workspaceOwnerUserId: string;
  role: WorkspaceAccessRole;
  status: WorkspaceAccessStatus;
  pricingTier: string;
  isPersonalWorkspace: boolean;
}

const brandAccessFailureCatalog = {
  brand_forbidden: "forbidden",
} as const satisfies ExpectedDomainFailureCatalog<string>;

type BrandAccessFailureCode = keyof typeof brandAccessFailureCatalog;

/** A role refusal. Plan refusals are `PlanRequirementError`. */
export class BrandAccessError extends ExpectedDomainFailureError<BrandAccessFailureCode> {
  constructor(code: BrandAccessFailureCode) {
    super({
      code,
      kind: brandAccessFailureCatalog[code],
      message: "Brand management is not allowed",
    });
    this.name = "BrandAccessError";
  }
}

export type BrandOwner =
  | { userId: string; workspaceId: null }
  | { userId: null; workspaceId: string };

/**
 * Who owns branding is a property of the Workspace kind, never of its plan:
 * a personal Workspace's branding belongs to its owner, and a collaborative
 * Workspace's branding belongs to the Workspace. A plan change therefore never
 * changes which profiles, fonts, or assets a Workspace sees.
 */
export function brandOwnerForWorkspace(workspace: {
  id: string;
  personalOwnerUserId: string | null;
}): BrandOwner {
  return workspace.personalOwnerUserId
    ? { userId: workspace.personalOwnerUserId, workspaceId: null }
    : { userId: null, workspaceId: workspace.id };
}

export function resolveBrandOwner(
  scope: Pick<BrandActorScope, "workspaceId" | "workspaceOwnerUserId" | "isPersonalWorkspace">,
): BrandOwner {
  return brandOwnerForWorkspace({
    id: scope.workspaceId,
    personalOwnerUserId: scope.isPersonalWorkspace ? scope.workspaceOwnerUserId : null,
  });
}

/** The row filter for an owner's branding objects. */
export function brandOwnerWhereFor(owner: BrandOwner): { workspaceId: string } | { userId: string } {
  return owner.workspaceId ? { workspaceId: owner.workspaceId } : { userId: owner.userId! };
}

/**
 * The rows a Workspace closure selects for an owner. The user branch also requires no Workspace, so a row that
 * carries a Workspace (a template, which writes both columns) can never match a person.
 */
export function brandOwnerRowsWhere(
  owner: BrandOwner,
): { workspaceId: string } | { userId: string; workspaceId: null } {
  return owner.workspaceId ? { workspaceId: owner.workspaceId } : { userId: owner.userId!, workspaceId: null };
}

/**
 * The inverse of `brandOwnerForWorkspace`: the Workspace that owns a font, visual asset or profile row. A row with
 * a `workspaceId` belongs to that Workspace; a user-owned row belongs to the user's personal Workspace
 * (`personalOwnerUserId` is unique). Null for a row with no owner. The cleanup hold, the closure inventory and its
 * completion check all use this pair, so a closed personal Workspace's rows are found the same way everywhere.
 */
export function brandRowOwnerWorkspaceWhere(row: {
  userId: string | null;
  workspaceId: string | null;
}): { id: string } | { personalOwnerUserId: string } | null {
  if (row.workspaceId) return { id: row.workspaceId };
  return row.userId ? { personalOwnerUserId: row.userId } : null;
}

export function brandOwnerWhere(
  scope: Pick<BrandActorScope, "workspaceId" | "workspaceOwnerUserId" | "isPersonalWorkspace">,
) {
  return brandOwnerWhereFor(resolveBrandOwner(scope));
}

/**
 * Objects presigned for upload and not yet attached live under this one
 * top-level prefix, so a single R2 lifecycle rule can expire the ones that are
 * never attached. The rule and the code name this same string.
 */
export const PENDING_UPLOADS_PREFIX = "pending-uploads/";

/** `workspaces/<id>` or `users/<id>`: the owner segment of a pending upload key. */
export function brandOwnerPendingPath(
  scope: Pick<BrandActorScope, "workspaceId" | "workspaceOwnerUserId" | "isPersonalWorkspace">,
): string {
  const owner = resolveBrandOwner(scope);
  return owner.workspaceId ? `workspaces/${owner.workspaceId}` : `users/${owner.userId}`;
}

export function brandOwnerStoragePrefix(
  scope: Pick<BrandActorScope, "workspaceId" | "workspaceOwnerUserId" | "isPersonalWorkspace">,
  collection: "visual-assets" | "brand-fonts" | "brand-logos",
): string {
  const owner = resolveBrandOwner(scope);
  return owner.workspaceId
    ? `workspaces/${owner.workspaceId}/${collection}/`
    : `${collection}/${owner.userId}/`;
}

/**
 * Every write to a profile's memberships locks the profile row first (its
 * revision bump), then touches membership rows. One order means two writers on
 * the same profile queue instead of deadlocking. Only a live profile is
 * locked: a write that waited behind a delete re-checks `deletedAt` on the
 * committed row and finds nothing, so nothing joins a deleted brand.
 */
export async function lockProfileForMembershipWrite(
  tx: Prisma.TransactionClient,
  scope: BrandActorScope,
  profileId: string,
  data: Pick<Prisma.BrandProfileUncheckedUpdateManyInput, "defaultTemplateId"> = {},
): Promise<void> {
  const locked = await tx.brandProfile.updateMany({
    where: { id: profileId, ...brandOwnerWhere(scope), deletedAt: null },
    data: { revision: { increment: 1 }, updatedByUserId: scope.actorUserId, ...data },
  });
  if (locked.count !== 1) throw new BrandProfileNotFoundError();
}

/** Serializes count-limited creation for one owner and collection inside `tx`. */
export async function lockBrandOwner(
  tx: Prisma.TransactionClient,
  collection: "brand-profiles" | "brand-templates" | "audio-assets",
  owner: { userId: string | null; workspaceId: string | null },
): Promise<void> {
  const key = `${collection}:${owner.workspaceId ? `workspace:${owner.workspaceId}` : `user:${owner.userId}`}`;
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0)) IS NULL AS "locked"`;
}

/** Role-only check for cleanup (delete, unlink, disable), which stays possible
 * on every plan and over every limit. */
export function assertBrandManageAllowed(
  scope: Pick<BrandActorScope, "role" | "status">,
): void {
  if (!workspaceAllowsCapability({ role: scope.role, status: scope.status }, "brand.manage")) {
    throw new BrandAccessError("brand_forbidden");
  }
}

/**
 * `brandPlanRequirement` combined with a count limit: the tier to offer is the
 * higher of the two requirements, or `null` when none qualifies, so a count
 * upgrade never lands below the Workspace requirement.
 */
export function brandCountRequirement(
  scope: Pick<BrandActorScope, "pricingTier" | "isPersonalWorkspace">,
  feature: PlanFeature,
  limit: PlanCountLimit,
  used: number,
  adding = 1,
): BrandPlanRequirement | null {
  const scopeRequirement = brandPlanRequirement(scope, feature);
  const count = planCountRequirement(scope.pricingTier, limit, used, adding);
  if (!scopeRequirement || !count) return scopeRequirement ?? count;
  if (!scopeRequirement.requiredTier) return scopeRequirement;
  const { requiredTier, message } = count;
  if (!requiredTier) return { requiredTier, message };
  return PRICING_TIER_ORDER.indexOf(requiredTier) > PRICING_TIER_ORDER.indexOf(scopeRequirement.requiredTier)
    ? { requiredTier, message }
    : scopeRequirement;
}

function requireBrandPlan(scope: BrandActorScope, feature: PlanFeature): void {
  const requirement = brandPlanRequirement(scope, feature);
  if (!requirement) return;
  throw new PlanRequirementError({
    code: "plan_feature_required",
    message: requirement.message,
    currentTier: resolvePricingTier(scope.pricingTier),
    requiredTier: requirement.requiredTier,
    feature,
  });
}

/**
 * The upload entitlement (`brand.customFonts`): whether this scope may add a
 * new logo, font, or uploaded image or video. Only admission and selection ask
 * it. Reading or resolving a reference that already exists never does.
 */
export function brandUploadsAllowed(
  scope: Pick<BrandActorScope, "pricingTier" | "isPersonalWorkspace">,
): boolean {
  return brandPlanRequirement(scope, "brand.customFonts") === null;
}

/** Throws the plan refusal when the scope has no upload entitlement. Role is not checked here. */
export function assertBrandUploadsAllowed(scope: BrandActorScope): void {
  requireBrandPlan(scope, "brand.customFonts");
}

export function assertBrandMutationAllowed(
  scope: BrandActorScope,
  feature: PlanFeature,
): void {
  assertBrandManageAllowed(scope);
  requireBrandPlan(scope, feature);
}

export async function assertBrandMutationAllowedWithAnalytics(
  scope: BrandActorScope,
  feature: PlanFeature,
  assetKind: "profile" | "font" | "scene",
): Promise<void> {
  try {
    assertBrandMutationAllowed(scope, feature);
  } catch (error) {
    if (error instanceof PlanRequirementError) {
      await analyticsService.recordBrandProgramEventBestEffort({
        type: "brand_premium_mutation_blocked",
        workspaceId: scope.workspaceId,
        actorUserId: scope.actorUserId,
        metadata: {
          assetKind,
          planTier: resolvePricingTier(scope.pricingTier),
          outcome: "blocked",
        },
      });
    }
    throw error;
  }
}

export function assertBrandApplicationAllowed(scope: BrandActorScope): void {
  if (
    !workspaceAllowsCapability(
      { role: scope.role, status: scope.status },
      "content.edit",
    )
  ) {
    throw new BrandAccessError("brand_forbidden");
  }
  requireBrandPlan(scope, "brand.profiles");
}

/** A refusal to apply branding: the actor's role, or a plan without the
 * brand feature. Callers that pause automation on brand problems use it. */
export function isBrandAccessRefusal(error: unknown): boolean {
  return (
    error instanceof BrandAccessError ||
    (error instanceof PlanRequirementError &&
      typeof error.details?.feature === "string" &&
      error.details.feature.startsWith("brand."))
  );
}
