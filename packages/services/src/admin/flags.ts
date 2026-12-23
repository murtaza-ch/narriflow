import { FEATURE_FLAG_KEYS, FEATURE_FLAGS, isFeatureFlagKey, type PricingTier } from "@narriflow/validators";
import type { AdminFlagRow, AdminFlagsListQuery, AdminFlagUpdate } from "@narriflow/validators/admin/flags";
import { parseAdminSort } from "@narriflow/validators/admin/list";
import type { FeatureFlag, Prisma } from "@prisma/client";
import { ExpectedDomainFailureError } from "../expected-domain-failure";
import type { AdminActionOutcome } from "./admin-action";
import { database } from "./database";

export interface FlagEditor {
  staffEmail: string;
}

/**
 * The declared flags with their stored state, plus stored rows whose key the
 * code no longer declares. The catalog is code, so the whole list is one page.
 */
export function flagRows(
  settings: readonly FeatureFlag[],
  workspaces: ReadonlyMap<string, { name: string; tier: PricingTier }>,
  editors: ReadonlyMap<string, FlagEditor>,
  query: Pick<AdminFlagsListQuery, "q" | "mode" | "sort">,
): AdminFlagRow[] {
  const stored = new Map(settings.map((row) => [row.key, row]));
  const keys = [...new Set<string>([...FEATURE_FLAG_KEYS, ...stored.keys()])];
  const needle = query.q?.toLowerCase();
  const rows = keys.map((key): AdminFlagRow => {
    const declared = isFeatureFlagKey(key) ? FEATURE_FLAGS[key] : null;
    const row = stored.get(key);
    return {
      key,
      name: declared?.name ?? key,
      description: declared?.description ?? "",
      defaultEnabled: declared?.defaultEnabled ?? false,
      declared: declared !== null,
      mode: row?.state ?? "default",
      tiers: row?.tiers ?? [],
      // A deleted Workspace drops out of the list and out of the next save.
      workspaces: (row?.workspaceIds ?? []).flatMap((id) => {
        const workspace = workspaces.get(id);
        return workspace ? [{ id, ...workspace }] : [];
      }),
      percentage: row?.percentage ?? null,
      updatedAt: row?.updatedAt.toISOString() ?? null,
      // A reset removes the row, so there is nobody to name.
      updatedBy: row ? (editors.get(key)?.staffEmail ?? null) : null,
    };
  });
  const { field, direction } = parseAdminSort(query.sort);
  const sign = direction === "asc" ? 1 : -1;
  return rows
    .filter((row) => !query.mode || query.mode.includes(row.mode))
    .filter((row) => !needle || `${row.key} ${row.name} ${row.description}`.toLowerCase().includes(needle))
    .sort((a, b) => sign * (a[field] ?? "").localeCompare(b[field] ?? "") || a.key.localeCompare(b.key));
}

export async function listAdminFlags(query: AdminFlagsListQuery) {
  const prisma = database();
  const settings = await prisma.featureFlag.findMany();
  const [workspaces, edits] = await Promise.all([
    prisma.workspace.findMany({
      where: { id: { in: settings.flatMap((row) => row.workspaceIds) } },
      select: { id: true, name: true, pricingTier: true },
    }),
    prisma.adminAuditEvent.findMany({
      where: { targetType: "feature_flag", targetId: { in: settings.map((row) => row.key) }, status: "succeeded" },
      orderBy: [{ startedAt: "desc" }, { id: "desc" }],
      distinct: ["targetId"],
      select: { targetId: true, staffEmail: true },
    }),
  ]);
  return {
    items: flagRows(
      settings,
      new Map(workspaces.map((row) => [row.id, { name: row.name, tier: row.pricingTier }])),
      new Map(edits.map((row) => [row.targetId, row])),
      query,
    ),
    nextCursor: null,
  };
}

/** Open Workspaces per plan, for the preview of who a setting reaches. */
export async function readFlagAudience(): Promise<Record<PricingTier, number>> {
  const groups = await database().workspace.groupBy({
    by: ["pricingTier"],
    where: { status: { not: "closed" } },
    _count: true,
  });
  const counts: Record<PricingTier, number> = { free: 0, creator: 0, pro: 0, business: 0 };
  for (const group of groups) counts[group.pricingTier] = group._count;
  return counts;
}

function audited(row: Omit<FeatureFlag, "key" | "updatedAt"> | null) {
  return row
    ? { state: row.state, tiers: row.tiers, workspaceIds: row.workspaceIds, percentage: row.percentage }
    : { state: "default" };
}

const changedMeanwhile = () =>
  new ExpectedDomainFailureError({
    code: "flag_changed",
    kind: "conflict",
    message: "This flag changed after you opened it. Close this, check it and try again.",
  });

/** Writes only over the setting the staff member saw, so one edit never drops another. */
export async function setFeatureFlag(
  tx: Prisma.TransactionClient,
  key: string,
  { reviewedAt, ...input }: Omit<AdminFlagUpdate, "reason">,
): Promise<AdminActionOutcome<{ key: string }>> {
  if (!isFeatureFlagKey(key)) {
    throw new ExpectedDomainFailureError({ code: "not_found", kind: "missing", message: "No flag has this key." });
  }
  // Rules only mean something while the flag is targeted.
  const targeted = input.state === "targeted";
  const data = {
    state: input.state,
    tiers: targeted ? [...new Set(input.tiers)] : [],
    workspaceIds: targeted ? [...new Set(input.workspaceIds)] : [],
    percentage: targeted ? input.percentage : null,
  };
  if (data.workspaceIds.length > 0) {
    const found = await tx.workspace.count({ where: { id: { in: data.workspaceIds } } });
    if (found !== data.workspaceIds.length) {
      throw new ExpectedDomainFailureError({
        code: "unknown_workspace",
        kind: "invalid",
        message: "One of these Workspaces no longer exists. Remove it and try again.",
      });
    }
  }
  const before = await tx.featureFlag.findUnique({ where: { key } });
  const { count } =
    reviewedAt === null
      ? await tx.featureFlag.createMany({ data: { key, ...data }, skipDuplicates: true })
      : await tx.featureFlag.updateMany({ where: { key, updatedAt: new Date(reviewedAt) }, data });
  if (count !== 1) throw changedMeanwhile();
  return { result: { key }, changes: { before: audited(before), after: data } };
}

/** Removing the row puts the flag back on its code default. Also clears a key the code dropped. */
export async function resetFeatureFlag(
  tx: Prisma.TransactionClient,
  key: string,
  { reviewedAt }: { reviewedAt: string },
): Promise<AdminActionOutcome<{ key: string }>> {
  const before = await tx.featureFlag.findUnique({ where: { key } });
  if (!before) {
    throw new ExpectedDomainFailureError({
      code: "flag_already_default",
      kind: "conflict",
      message: "This flag already follows its default.",
    });
  }
  const { count } = await tx.featureFlag.deleteMany({ where: { key, updatedAt: new Date(reviewedAt) } });
  if (count !== 1) throw changedMeanwhile();
  return { result: { key }, changes: { before: audited(before), after: audited(null) } };
}

export const adminFlags = {
  list: listAdminFlags,
  audience: readFlagAudience,
  set: setFeatureFlag,
  reset: resetFeatureFlag,
};
