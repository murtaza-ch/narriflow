import type { Prisma } from "@prisma/client";
import { planCountRequirement, resolvePricingTier, type PricingTier } from "@narriflow/validators";
import {
  brandOwnerWhere,
  lockBrandOwner,
  resolveBrandOwner,
  type BrandActorScope,
} from "./brand-ownership";
import { ExpectedDomainFailureError } from "./expected-domain-failure";
import { planLimits } from "./plan-features";

/**
 * Which Brand Profiles (kits) an owner may edit. Computed, never stored: a plan
 * with `n` kits lets the live default kit and then the most recently edited
 * kits be edited, up to `n`. A kit over that count is locked: it can still be
 * applied, made the default, or deleted, but not edited.
 *
 * `BrandProfile.editedAt` is the recency. Only `markKitsEdited` writes it, and
 * only after `assertKitsEditable` passed on the same transaction, so no write
 * can promote a locked kit. Cleanup (deleting a child, clearing a default,
 * removing a member) never writes it.
 */

export interface KitRecency {
  id: string;
  editedAt: Date;
}

/**
 * The ids a plan with `limit` kits may edit: `defaultId` first when it is one
 * of the kits, then the most recent `editedAt`, ties by id (ascending).
 */
export function editableKitIds(
  kits: readonly KitRecency[],
  defaultId: string | null,
  limit: number,
): Set<string> {
  const ordered = [...kits].sort((a, b) => {
    if (a.id === defaultId) return b.id === defaultId ? 0 : -1;
    if (b.id === defaultId) return 1;
    return b.editedAt.getTime() - a.editedAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  });
  return new Set(ordered.slice(0, Math.max(0, limit)).map((kit) => kit.id));
}

/** The refusal to edit a kit the plan no longer lets this owner edit. */
export class BrandKitLockedError extends ExpectedDomainFailureError<
  "brand_kit_locked",
  { profileId: string; limit: "brandProfiles"; max: number; currentTier: PricingTier; requiredTier: PricingTier | null }
> {
  constructor(input: { profileId: string; max: number; currentTier: PricingTier; requiredTier: PricingTier | null }) {
    super({
      code: "brand_kit_locked",
      kind: "payment_required",
      message: `This plan includes ${input.max} editable Brand Profile${input.max === 1 ? "" : "s"}. Make this one the default, or delete another, to edit it.`,
      details: { ...input, limit: "brandProfiles" },
    });
    this.name = "BrandKitLockedError";
  }
}

type KitReader = Pick<Prisma.TransactionClient, "brandProfile" | "workspace" | "user">;

/** The owner's live kits with their recency, the default, and which of them the plan lets be edited. */
async function readEligibility(db: KitReader, scope: BrandActorScope) {
  const owner = resolveBrandOwner(scope);
  const [kits, defaultId] = await Promise.all([
    db.brandProfile.findMany({ where: { ...brandOwnerWhere(scope), deletedAt: null }, select: { id: true, editedAt: true } }),
    owner.workspaceId
      ? db.workspace.findUnique({ where: { id: owner.workspaceId }, select: { defaultBrandProfileId: true } }).then((row) => row?.defaultBrandProfileId ?? null)
      : db.user.findUnique({ where: { id: owner.userId! }, select: { defaultBrandProfileId: true } }).then((row) => row?.defaultBrandProfileId ?? null),
  ]);
  const max = planLimits(scope.pricingTier).brandProfiles;
  return { kits, max, editable: editableKitIds(kits, defaultId, max) };
}

/** The kits of this owner that are editable now, for the `editable` flag on a read. Takes no lock. */
export async function readEditableKitIds(db: KitReader, scope: BrandActorScope): Promise<ReadonlySet<string>> {
  return (await readEligibility(db, scope)).editable;
}

/**
 * Takes the owner's kit lock, which every kit writer takes before any kit row,
 * then refuses with `BrandKitLockedError` when one of `profileIds` is locked.
 * Ids that are not live kits of this owner are ignored (callers check that
 * they exist). Returns the live kits among `profileIds`, for `markKitsEdited`.
 * Call it before the first write of the edit.
 */
export async function assertKitsEditable(
  tx: Prisma.TransactionClient,
  scope: BrandActorScope,
  profileIds: readonly string[],
): Promise<string[]> {
  await lockBrandOwner(tx, "brand-profiles", resolveBrandOwner(scope));
  const { kits, max, editable } = await readEligibility(tx, scope);
  const affected = [...new Set(profileIds)].filter((id) => kits.some((kit) => kit.id === id));
  const locked = affected.find((id) => !editable.has(id));
  if (locked) {
    throw new BrandKitLockedError({
      profileId: locked,
      max,
      currentTier: resolvePricingTier(scope.pricingTier),
      requiredTier: planCountRequirement(scope.pricingTier, "brandProfiles", kits.length, 0)?.requiredTier ?? null,
    });
  }
  return affected;
}

/** The one writer of `BrandProfile.editedAt`: the edit that passed `assertKitsEditable` (or a default switch) made these kits the most recent. */
export async function markKitsEdited(tx: Prisma.TransactionClient, profileIds: readonly string[]): Promise<void> {
  if (profileIds.length === 0) return;
  await tx.brandProfile.updateMany({ where: { id: { in: [...profileIds] }, deletedAt: null }, data: { editedAt: new Date() } });
}
