import { processingPeriodEnd, processingPeriodStart, resolvePricingTier } from "@narriflow/validators";
import type { AdminPage } from "@narriflow/validators/admin/list";
import { adminDateBounds, parseAdminSort } from "@narriflow/validators/admin/list";
import type {
  AdminInviteStatus,
  AdminWorkspaceActivityEntry,
  AdminWorkspaceActivityQuery,
  AdminWorkspaceDetail,
  AdminWorkspaceInvite,
  AdminWorkspaceInvitesQuery,
  AdminWorkspaceMember,
  AdminWorkspaceMembersQuery,
  AdminWorkspaceRow,
  AdminWorkspacesListQuery,
} from "@narriflow/validators/admin/workspaces";
import { UUID_PATTERN } from "@narriflow/validators/identifiers";
import type { Prisma } from "@prisma/client";
import { monthlyRevenueUsd } from "../platform-metrics";
import { database } from "./database";
import { type KeysetClause, keysetPage, mergeActivity } from "./keyset";
import { fullName, USER_STATUS_WHERE, userSearch, userStatus } from "./user-facts";
import { workspaceCredits } from "./workspace-credits";

const FAILED_RUN_WINDOW_MS = 30 * 86_400_000;

/**
 * The shape of the search decides which column answers it, so each search uses
 * an index: IDs exactly, an address by the owner's email, anything else by name.
 */
export function workspaceSearch(q: string): Prisma.WorkspaceWhereInput {
  if (UUID_PATTERN.test(q)) return { OR: [{ id: q }, { ownerUserId: q }] };
  if (q.startsWith("cus_")) return { billingAccount: { providerCustomerId: q } };
  if (q.startsWith("sub_")) return { billingAccount: { canonicalSubscriptionId: q } };
  if (q.includes("@")) return { owner: { primaryEmail: { contains: q, mode: "insensitive" } } };
  return { name: { contains: q, mode: "insensitive" } };
}

export function workspaceFilters(
  query: AdminWorkspacesListQuery,
  now: Date,
): Prisma.WorkspaceWhereInput[] {
  const liveOverride = { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] };
  const liveGrant = { periodStart: processingPeriodStart(now), revokedAt: null };
  return [
    ...(query.q ? [workspaceSearch(query.q)] : []),
    ...(query.tier ? [{ pricingTier: { in: query.tier } }] : []),
    ...(query.status ? [{ status: { in: query.status } }] : []),
    ...(query.billingHealth ? [{ billingAccount: { health: { in: query.billingHealth } } }] : []),
    ...(query.hasOverrides === undefined
      ? []
      : query.hasOverrides
        ? [{ OR: [{ limitOverrides: { some: liveOverride } }, { creditGrants: { some: liveGrant } }] }]
        : [{ limitOverrides: { none: liveOverride } }, { creditGrants: { none: liveGrant } }]),
    ...(query.created ? [{ createdAt: adminDateBounds(query.created, now) }] : []),
  ];
}

const ROW = {
  id: true,
  name: true,
  personalOwnerUserId: true,
  ownerUserId: true,
  owner: { select: { primaryEmail: true } },
  pricingTier: true,
  status: true,
  createdAt: true,
  billingAccount: {
    select: { billingInterval: true, providerStatus: true, health: true, cancelAtPeriodEnd: true, providerCustomerId: true },
  },
  _count: { select: { members: true } },
} satisfies Prisma.WorkspaceSelect;

/** This month's usage, grants and credit override of several Workspaces in six queries. */
async function readCreditFacts(workspaceIds: string[], now: Date) {
  const periodStart = processingPeriodStart(now);
  const where = { workspaceId: { in: workspaceIds } };
  const [usage, cleanups, dubs, contents, grants, overrides] = await Promise.all([
    database().processingUsageReservation.groupBy({
      by: ["workspaceId", "state"],
      where: { ...where, periodStart, state: { in: ["reserved", "settled"] } },
      _sum: { reservedSeconds: true, settledSeconds: true },
    }),
    // A hold on a speech cleanup stops counting when it expires.
    database().speechCleanupAnalysis.groupBy({
      by: ["workspaceId", "state"],
      where: { ...where, periodStart, OR: [{ state: "settled" }, { state: "reserved", expiresAt: { gt: now } }] },
      _sum: { debitSeconds: true },
    }),
    database().dubCreditDebit.groupBy({
      by: ["workspaceId", "state"],
      where: { ...where, periodStart, state: { in: ["reserved", "settled"] } },
      _sum: { debitSeconds: true },
    }),
    // So does a hold on a Repurpose request.
    database().contentCreditDebit.groupBy({
      by: ["workspaceId", "state"],
      where: { ...where, periodStart, OR: [{ state: "settled" }, { state: "reserved", expiresAt: { gt: now } }] },
      _sum: { debitSeconds: true },
    }),
    database().workspaceCreditGrant.groupBy({
      by: ["workspaceId"],
      where: { ...where, periodStart, revokedAt: null },
      _sum: { credits: true },
    }),
    database().workspaceLimitOverride.findMany({
      where: { ...where, limitKey: "monthlyCredits", OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
      select: { workspaceId: true, value: true },
    }),
  ]);
  return (workspaceId: string, tier: string) => {
    const of = (state: "reserved" | "settled") =>
      usage.find((row) => row.workspaceId === workspaceId && row.state === state)?._sum;
    const debits = (state: "reserved" | "settled") =>
      [cleanups, dubs, contents].reduce((total, rows) => total + (rows.find((row) => row.workspaceId === workspaceId && row.state === state)?._sum.debitSeconds ?? 0), 0);
    const override = overrides.find((row) => row.workspaceId === workspaceId);
    return workspaceCredits({
      tier: resolvePricingTier(tier),
      override: override ? Number(override.value) : null,
      granted: grants.find((row) => row.workspaceId === workspaceId)?._sum.credits ?? 0,
      settledSeconds: (of("settled")?.settledSeconds ?? 0) + debits("settled"),
      reservedSeconds: (of("reserved")?.reservedSeconds ?? 0) + debits("reserved"),
    });
  };
}

export async function listAdminWorkspaces(
  query: AdminWorkspacesListQuery,
  now: Date = new Date(),
) {
  const byName = parseAdminSort(query.sort).field === "name";
  const filters = workspaceFilters(query, now);
  const page = await keysetPage({
    sort: query.sort,
    cursor: query.cursor,
    limit: query.limit,
    type: byName ? "string" : "date",
    rows: (clause) => {
      const { where, orderBy, take } = clause();
      return database().workspace.findMany({
        where: { AND: [...filters, where] },
        orderBy,
        take,
        select: ROW,
      });
    },
    position: (row) => ({ value: byName ? row.name : row.createdAt, id: row.id }),
  });
  const credits = await readCreditFacts(page.items.map((row) => row.id), now);
  return {
    nextCursor: page.nextCursor,
    items: page.items.map((row): AdminWorkspaceRow => {
      const { used, limit } = credits(row.id, row.pricingTier);
      return {
        id: row.id,
        name: row.name,
        isPersonal: row.personalOwnerUserId !== null,
        owner: { id: row.ownerUserId, email: row.owner.primaryEmail },
        tier: row.pricingTier,
        billingInterval: row.billingAccount?.billingInterval ?? null,
        providerStatus: row.billingAccount?.providerStatus ?? null,
        billingHealth: row.billingAccount?.health ?? null,
        cancelAtPeriodEnd: row.billingAccount?.cancelAtPeriodEnd ?? false,
        customerId: row.billingAccount?.providerCustomerId ?? null,
        status: row.status,
        credits: { used, limit },
        members: row._count.members,
        createdAt: row.createdAt.toISOString(),
      };
    }),
  };
}

const DETAIL = {
  id: true,
  name: true,
  personalOwnerUserId: true,
  status: true,
  pricingTier: true,
  timezone: true,
  createdAt: true,
  closedAt: true,
  suspendedAt: true,
  suspensionReason: true,
  owner: { select: { id: true, primaryEmail: true, firstName: true, lastName: true } },
  billingAccount: {
    select: {
      billingInterval: true,
      providerStatus: true,
      health: true,
      attentionReason: true,
      currentPeriodEndAt: true,
      trialEndAt: true,
      cancelAtPeriodEnd: true,
      providerCustomerId: true,
      canonicalSubscriptionId: true,
      synchronizedAdditionalSeats: true,
    },
  },
} satisfies Prisma.WorkspaceSelect;

/** Account facts only: never a Project title, transcript, caption or media. */
export async function readAdminWorkspace(
  workspaceId: string,
  now: Date = new Date(),
): Promise<AdminWorkspaceDetail | null> {
  const prisma = database();
  const row = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: DETAIL });
  if (!row) return null;

  const [
    credits,
    projects,
    clips,
    members,
    apiKeys,
    webhooks,
    autopilotRules,
    socialAccounts,
    refunds,
    failedImports,
    failedRuns,
  ] = await Promise.all([
    readCreditFacts([workspaceId], now),
    prisma.project.count({ where: { workspaceId } }),
    prisma.clip.count({ where: { project: { workspaceId } } }),
    prisma.workspaceMember.count({ where: { workspaceId } }),
    prisma.apiKey.count({ where: { workspaceId, revokedAt: null } }),
    prisma.webhookSubscription.groupBy({ by: ["status"], where: { workspaceId }, _count: true }),
    prisma.autopilotRule.groupBy({ by: ["status"], where: { workspaceId }, _count: true }),
    prisma.socialAccount.groupBy({ by: ["status"], where: { workspaceId }, _count: true }),
    // Source Refund Needs have no Project relation.
    prisma.$queryRaw<Array<{ open: number }>>`
      SELECT COUNT(*)::int AS "open"
      FROM "SourceRefundNeed" need
      JOIN "Project" project ON project."id" = need."projectId"
      WHERE need."resolvedAt" IS NULL AND project."workspaceId" = ${workspaceId}::uuid
    `,
    prisma.project.count({ where: { workspaceId, ingestStatus: "failed" } }),
    prisma.workflowRun.count({
      where: {
        status: "failed",
        updatedAt: { gte: new Date(now.getTime() - FAILED_RUN_WINDOW_MS) },
        project: { workspaceId },
      },
    }),
  ]);

  const countOf = (rows: Array<{ status: string; _count: number }>, ...statuses: string[]) =>
    rows.reduce((total, group) => (statuses.includes(group.status) ? total + group._count : total), 0);

  const billing = row.billingAccount;
  const paying = row.pricingTier !== "free" && row.status === "active" && billing?.providerStatus !== "trialing";

  return {
    id: row.id,
    name: row.name,
    isPersonal: row.personalOwnerUserId !== null,
    status: row.status,
    tier: row.pricingTier,
    timezone: row.timezone,
    createdAt: row.createdAt.toISOString(),
    closedAt: row.closedAt?.toISOString() ?? null,
    suspendedAt: row.suspendedAt?.toISOString() ?? null,
    suspensionReason: row.suspensionReason,
    owner: { id: row.owner.id, email: row.owner.primaryEmail, name: fullName(row.owner) },
    billing: billing
      ? {
          interval: billing.billingInterval,
          providerStatus: billing.providerStatus,
          health: billing.health,
          attentionReason: billing.attentionReason,
          currentPeriodEndAt: billing.currentPeriodEndAt?.toISOString() ?? null,
          trialEndAt: billing.trialEndAt?.toISOString() ?? null,
          cancelAtPeriodEnd: billing.cancelAtPeriodEnd,
          customerId: billing.providerCustomerId,
          subscriptionId: billing.canonicalSubscriptionId,
        }
      : null,
    estimatedMonthlyUsd: paying
      ? monthlyRevenueUsd({
          tier: row.pricingTier,
          interval: billing?.billingInterval ?? null,
          workspaces: 1,
          seats: billing?.synchronizedAdditionalSeats ?? 0,
        })
      : 0,
    credits: {
      ...credits(workspaceId, row.pricingTier),
      renewsAt: processingPeriodEnd(processingPeriodStart(now)).toISOString(),
    },
    counts: { projects, clips, members },
    integrations: {
      apiKeys,
      webhooks: { active: countOf(webhooks, "active"), disabled: countOf(webhooks, "disabled") },
      autopilotRules: {
        active: countOf(autopilotRules, "active", "running"),
        paused: countOf(autopilotRules, "paused", "failed"),
      },
      socialAccounts: { active: countOf(socialAccounts, "active"), expired: countOf(socialAccounts, "expired") },
    },
    attention: { openSourceRefunds: refunds[0]?.open ?? 0, failedImports, failedRuns },
  };
}

export function memberFilters(
  workspaceId: string,
  query: AdminWorkspaceMembersQuery,
): Prisma.WorkspaceMemberWhereInput[] {
  return [
    { workspaceId },
    ...(query.q ? [{ user: userSearch(query.q) }] : []),
    ...(query.role ? [{ role: { in: query.role } }] : []),
    ...(query.userStatus ? [{ user: { OR: query.userStatus.map((status) => USER_STATUS_WHERE[status]) } }] : []),
  ];
}

export async function readAdminWorkspaceMembers(
  workspaceId: string,
  query: AdminWorkspaceMembersQuery,
): Promise<AdminPage<AdminWorkspaceMember> | null> {
  const prisma = database();
  const filters = memberFilters(workspaceId, query);
  const [workspace, page] = await Promise.all([
    prisma.workspace.findUnique({ where: { id: workspaceId }, select: { id: true } }),
    keysetPage({
      sort: query.sort,
      cursor: query.cursor,
      limit: query.limit,
      type: "date",
      rows: (clause) => {
        const { where, orderBy, take } = clause();
        return prisma.workspaceMember.findMany({
          where: { AND: [...filters, where] },
          orderBy,
          take,
          select: {
            id: true,
            userId: true,
            role: true,
            joinedAt: true,
            user: {
              select: {
                primaryEmail: true,
                firstName: true,
                lastName: true,
                lastSignInAt: true,
                suspendedAt: true,
                deletedAt: true,
              },
            },
          },
        });
      },
      position: (row) => ({ value: row.joinedAt, id: row.id }),
    }),
  ]);
  if (!workspace) return null;
  return {
    nextCursor: page.nextCursor,
    items: page.items.map(({ userId, role, joinedAt, user }) => ({
      userId,
      email: user.primaryEmail,
      name: fullName(user),
      role,
      userStatus: userStatus(user),
      joinedAt: joinedAt.toISOString(),
      lastSignInAt: user.lastSignInAt?.toISOString() ?? null,
    })),
  };
}

/** A status is read off the dates, the first that applies: accepted, revoked, expired, pending. */
export function inviteStatusWhere(status: AdminInviteStatus, now: Date): Prisma.WorkspaceInviteWhereInput {
  if (status === "accepted") return { acceptedAt: { not: null } };
  if (status === "revoked") return { acceptedAt: null, revokedAt: { not: null } };
  const open = { acceptedAt: null, revokedAt: null };
  return { ...open, expiresAt: status === "expired" ? { lte: now } : { gt: now } };
}

export function inviteStatus(
  invite: { acceptedAt: Date | null; revokedAt: Date | null; expiresAt: Date },
  now: Date,
): AdminInviteStatus {
  if (invite.acceptedAt) return "accepted";
  if (invite.revokedAt) return "revoked";
  return invite.expiresAt <= now ? "expired" : "pending";
}

export async function readAdminWorkspaceInvites(
  workspaceId: string,
  query: AdminWorkspaceInvitesQuery,
  now: Date = new Date(),
): Promise<AdminPage<AdminWorkspaceInvite> | null> {
  const prisma = database();
  const filters: Prisma.WorkspaceInviteWhereInput[] = [
    { workspaceId },
    ...(query.status ? [{ OR: query.status.map((status) => inviteStatusWhere(status, now)) }] : []),
  ];
  const [workspace, page] = await Promise.all([
    prisma.workspace.findUnique({ where: { id: workspaceId }, select: { id: true } }),
    keysetPage({
      sort: query.sort,
      cursor: query.cursor,
      limit: query.limit,
      type: "date",
      rows: (clause) => {
        const { where, orderBy, take } = clause();
        return prisma.workspaceInvite.findMany({
          where: { AND: [...filters, where] },
          orderBy,
          take,
          select: { id: true, email: true, role: true, expiresAt: true, acceptedAt: true, revokedAt: true, createdAt: true },
        });
      },
      position: (row) => ({ value: row.createdAt, id: row.id }),
    }),
  ]);
  if (!workspace) return null;
  return {
    nextCursor: page.nextCursor,
    items: page.items.map((invite) => ({
      id: invite.id,
      email: invite.email,
      role: invite.role,
      status: inviteStatus(invite, now),
      expiresAt: invite.expiresAt.toISOString(),
      createdAt: invite.createdAt.toISOString(),
    })),
  };
}

type Timed = { at: Date; id: string; entry: AdminWorkspaceActivityEntry };

export async function readAdminWorkspaceActivity(
  workspaceId: string,
  query: AdminWorkspaceActivityQuery,
) {
  const prisma = database();
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { billingAccount: { select: { id: true } } },
  });
  if (!workspace) return null;
  const billingAccountId = workspace.billingAccount?.id;

  const audit = async ({ where, orderBy, take }: KeysetClause): Promise<Timed[]> => {
    const rows = await prisma.adminAuditEvent.findMany({
      where: { AND: [{ workspaceId }, where] },
      orderBy,
      take,
      select: { id: true, startedAt: true, action: true, staffEmail: true, status: true, reason: true },
    });
    return rows.map((row) => ({
      at: row.startedAt,
      id: row.id,
      entry: {
        kind: "audit",
        id: row.id,
        at: row.startedAt.toISOString(),
        action: row.action,
        staffEmail: row.staffEmail,
        status: row.status,
        reason: row.reason,
      },
    }));
  };
  const billing = async ({ where, orderBy, take }: KeysetClause): Promise<Timed[]> => {
    if (!billingAccountId) return [];
    const rows = await prisma.workspaceBillingTransition.findMany({
      where: { AND: [{ billingAccountId }, where] },
      orderBy,
      take,
      select: {
        id: true,
        effectiveAt: true,
        reason: true,
        previousTier: true,
        nextTier: true,
        previousStatus: true,
        nextStatus: true,
      },
    });
    return rows.map(({ effectiveAt, ...row }) => ({
      at: effectiveAt,
      id: row.id,
      entry: { kind: "billing", at: effectiveAt.toISOString(), ...row },
    }));
  };

  const { direction } = parseAdminSort(query.sort);
  const page = await keysetPage<Timed>({
    sort: query.sort,
    cursor: query.cursor,
    limit: query.limit,
    type: "date",
    rows: async (clause) => {
      const [actions, transitions] = await Promise.all([
        audit(clause("startedAt")),
        billing(clause("effectiveAt")),
      ]);
      return mergeActivity([...actions, ...transitions], direction, query.limit + 1);
    },
    position: (row) => ({ value: row.at, id: row.id }),
  });
  return { nextCursor: page.nextCursor, items: page.items.map((row) => row.entry) };
}

export const adminWorkspaces = {
  list: listAdminWorkspaces,
  read: readAdminWorkspace,
  members: readAdminWorkspaceMembers,
  invites: readAdminWorkspaceInvites,
  activity: readAdminWorkspaceActivity,
};
