import { getPrismaClient } from "@narriflow/db/client";
import { resolvePricingTier, type BillingInterval } from "@narriflow/validators";
import type {
  AdminSubscriptionRow,
  AdminSubscriptionsListQuery,
  AdminSubscriptionsSummary,
  AdminWorkspaceBilling,
} from "@narriflow/validators/admin/subscriptions";
import { adminDateBounds, parseAdminDateRange } from "@narriflow/validators/admin/list";
import type { Prisma } from "@prisma/client";
import { monthlyRevenueUsd } from "../platform-metrics";
import { keysetPage } from "./keyset";
import { workspaceSearch } from "./workspaces";

const ENDS_SOON_MS = 7 * 86_400_000;
const HISTORY_LIMIT = 20;
const ATTEMPT_LIMIT = 10;

function database() {
  const prisma = getPrismaClient();
  if (!prisma) throw new Error("DATABASE_URL is required for the admin dashboard");
  return prisma;
}

/** Every Workspace that has, or had, a subscription or holds a paid plan. */
const SUBSCRIBERS: Prisma.WorkspaceBillingAccountWhereInput = {
  OR: [{ canonicalSubscriptionId: { not: null } }, { workspace: { pricingTier: { not: "free" } } }],
};

const OVERDUE_STATUSES = ["past_due", "unpaid"];
const ATTENTION_HEALTH = ["attention_required", "payment_action_required"];

const NEEDS_ATTENTION: Prisma.WorkspaceBillingAccountWhereInput = {
  OR: [{ providerStatus: { in: OVERDUE_STATUSES } }, { health: { in: ATTENTION_HEALTH } }],
};

// SQL's NOT drops rows whose column is null, so both opposites are written out.
const NEEDS_NOTHING: Prisma.WorkspaceBillingAccountWhereInput = {
  OR: [{ providerStatus: null }, { providerStatus: { notIn: OVERDUE_STATUSES } }],
  health: { notIn: ATTENTION_HEALTH },
};

function endsSoonWhere(endsSoon: boolean, now: Date): Prisma.WorkspaceBillingAccountWhereInput {
  const until = new Date(now.getTime() + ENDS_SOON_MS);
  return endsSoon
    ? { currentPeriodEndAt: { gte: now, lt: until } }
    : { OR: [{ currentPeriodEndAt: null }, { currentPeriodEndAt: { lt: now } }, { currentPeriodEndAt: { gte: until } }] };
}

function renewingWhere(range: string, now: Date): Prisma.WorkspaceBillingAccountWhereInput {
  const bounds = adminDateBounds(range, now);
  // A preset reads "Last N days", so it must not run on into future renewals.
  if (parseAdminDateRange(range)?.preset) bounds.lt = adminDateBounds(`..${now.toISOString().slice(0, 10)}`).lt;
  return { currentPeriodEndAt: bounds };
}

export function subscriptionFilters(
  query: AdminSubscriptionsListQuery,
  now: Date,
): Prisma.WorkspaceBillingAccountWhereInput[] {
  return [
    SUBSCRIBERS,
    ...(query.q ? [{ workspace: workspaceSearch(query.q) }] : []),
    ...(query.tier ? [{ workspace: { pricingTier: { in: query.tier } } }] : []),
    ...(query.providerStatus ? [{ providerStatus: { in: query.providerStatus } }] : []),
    ...(query.health ? [{ health: { in: query.health } }] : []),
    ...(query.interval ? [{ billingInterval: { in: query.interval } }] : []),
    ...(query.cancelAtPeriodEnd === undefined ? [] : [{ cancelAtPeriodEnd: query.cancelAtPeriodEnd }]),
    ...(query.endsSoon === undefined ? [] : [endsSoonWhere(query.endsSoon, now)]),
    ...(query.needsAttention === undefined ? [] : [query.needsAttention ? NEEDS_ATTENTION : NEEDS_NOTHING]),
    ...(query.renewing ? [renewingWhere(query.renewing, now)] : []),
  ];
}

const isComplimentary = (account: { providerStatus: string | null; snapshot: Prisma.JsonValue }) =>
  account.providerStatus === "trialing" &&
  typeof account.snapshot === "object" &&
  account.snapshot !== null &&
  !Array.isArray(account.snapshot) &&
  account.snapshot.complimentary === true;

/** A monthly equivalent at list price, only while Stripe is billing the subscription. */
export function estimatedMrrUsd(input: {
  tier: string;
  interval: string | null;
  providerStatus: string | null;
  seats: number;
}): number {
  if (input.providerStatus !== "active" && input.providerStatus !== "past_due") return 0;
  return monthlyRevenueUsd({ tier: input.tier, interval: input.interval, workspaces: 1, seats: input.seats });
}

const billingInterval = (value: string | null): BillingInterval | null =>
  value === "monthly" || value === "annual" ? value : null;
const iso = (value: Date | null) => value?.toISOString() ?? null;

const ROW = {
  id: true,
  workspaceId: true,
  canonicalSubscriptionId: true,
  billingInterval: true,
  providerStatus: true,
  health: true,
  attentionReason: true,
  desiredAdditionalSeats: true,
  synchronizedAdditionalSeats: true,
  currentPeriodEndAt: true,
  trialEndAt: true,
  cancelAtPeriodEnd: true,
  firstPastDueAt: true,
  lastVerifiedAt: true,
  createdAt: true,
  snapshot: true,
  workspace: { select: { name: true, pricingTier: true, owner: { select: { primaryEmail: true } } } },
} satisfies Prisma.WorkspaceBillingAccountSelect;

export async function listAdminSubscriptions(query: AdminSubscriptionsListQuery, now: Date = new Date()) {
  const filters = subscriptionFilters(query, now);
  const field = query.sort.slice(0, query.sort.indexOf(":")) as
    | "currentPeriodEndAt"
    | "firstPastDueAt"
    | "lastVerifiedAt"
    | "createdAt";
  const page = await keysetPage({
    sort: query.sort,
    cursor: query.cursor,
    limit: query.limit,
    type: "date",
    nullable: field !== "createdAt",
    rows: (clause) => {
      const { where, orderBy, take } = clause();
      return database().workspaceBillingAccount.findMany({
        where: { AND: [...filters, where] },
        orderBy,
        take,
        select: ROW,
      });
    },
    position: (row) => ({ value: row[field], id: row.id }),
  });
  return {
    nextCursor: page.nextCursor,
    items: page.items.map((row): AdminSubscriptionRow => ({
      workspaceId: row.workspaceId,
      workspaceName: row.workspace.name,
      ownerEmail: row.workspace.owner.primaryEmail,
      subscriptionId: row.canonicalSubscriptionId,
      tier: resolvePricingTier(row.workspace.pricingTier),
      interval: billingInterval(row.billingInterval),
      providerStatus: row.providerStatus,
      health: row.health,
      attentionReason: row.attentionReason,
      estimatedMrrUsd: estimatedMrrUsd({
        tier: row.workspace.pricingTier,
        interval: row.billingInterval,
        providerStatus: row.providerStatus,
        seats: row.synchronizedAdditionalSeats ?? 0,
      }),
      complimentary: isComplimentary(row),
      desiredSeats: row.desiredAdditionalSeats,
      synchronizedSeats: row.synchronizedAdditionalSeats,
      currentPeriodEndAt: iso(row.currentPeriodEndAt),
      trialEndAt: iso(row.trialEndAt),
      cancelAtPeriodEnd: row.cancelAtPeriodEnd,
      lastVerifiedAt: iso(row.lastVerifiedAt),
      createdAt: row.createdAt.toISOString(),
    })),
  };
}

export async function summarizeAdminSubscriptions(): Promise<AdminSubscriptionsSummary> {
  const accounts = database().workspaceBillingAccount;
  const [active, trialing, needsAttention, cancelling] = await Promise.all([
    accounts.count({ where: { providerStatus: "active" } }),
    accounts.count({ where: { providerStatus: "trialing" } }),
    accounts.count({ where: { AND: [SUBSCRIBERS, NEEDS_ATTENTION] } }),
    accounts.count({ where: { cancelAtPeriodEnd: true, providerStatus: { in: ["active", "past_due"] } } }),
  ]);
  return { active, trialing, needsAttention, cancelling };
}

/** Recorded billing facts of one Workspace; nothing here calls Stripe. */
export async function readAdminWorkspaceBilling(workspaceId: string): Promise<AdminWorkspaceBilling | null> {
  const prisma = database();
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { pricingTier: true, billingAccount: true },
  });
  if (!workspace) return null;
  const account = workspace.billingAccount;
  const tier = resolvePricingTier(workspace.pricingTier);
  if (!account) return { workspaceId, tier, account: null, transitions: [], attempts: [], webhooks: [] };

  const newest = { orderBy: [{ createdAt: "desc" as const }, { id: "desc" as const }] };
  const [transitions, checkouts, planChanges, webhooks] = await Promise.all([
    prisma.workspaceBillingTransition.findMany({
      where: { billingAccountId: account.id },
      ...newest,
      take: HISTORY_LIMIT,
    }),
    prisma.workspaceCheckoutAttempt.findMany({
      where: { billingAccountId: account.id },
      ...newest,
      take: ATTEMPT_LIMIT,
      select: {
        id: true,
        targetTier: true,
        interval: true,
        returnDestination: true,
        providerPhase: true,
        sessionStatus: true,
        paymentStatus: true,
        createdAt: true,
      },
    }),
    prisma.workspacePlanChangeAttempt.findMany({
      where: { billingAccountId: account.id },
      ...newest,
      take: ATTEMPT_LIMIT,
      select: { id: true, targetTier: true, interval: true, phase: true, createdAt: true },
    }),
    prisma.webhookDeliveryLog.findMany({
      where: { workspaceBillingAccountId: account.id },
      ...newest,
      take: HISTORY_LIMIT,
      select: { eventId: true, eventType: true, status: true, processedAt: true },
    }),
  ]);

  return {
    workspaceId,
    tier,
    account: {
      customerId: account.providerCustomerId,
      subscriptionId: account.canonicalSubscriptionId,
      interval: billingInterval(account.billingInterval),
      providerStatus: account.providerStatus,
      health: account.health,
      attentionReason: account.attentionReason,
      currentPeriodEndAt: iso(account.currentPeriodEndAt),
      trialEndAt: iso(account.trialEndAt),
      cancelAtPeriodEnd: account.cancelAtPeriodEnd,
      complimentary: isComplimentary(account),
      ownerDeleted: account.cancelAtPeriodEndRequestedAt !== null,
      graceDeadlineAt: iso(account.graceDeadlineAt),
      desiredSeats: account.desiredAdditionalSeats,
      synchronizedSeats: account.synchronizedAdditionalSeats,
      lastVerifiedAt: iso(account.lastVerifiedAt),
    },
    transitions: transitions.map((row) => ({
      id: row.id,
      effectiveAt: row.effectiveAt.toISOString(),
      previousTier: resolvePricingTier(row.previousTier),
      nextTier: resolvePricingTier(row.nextTier),
      previousStatus: row.previousStatus,
      nextStatus: row.nextStatus,
      providerStatus: row.providerStatus,
      reason: row.reason,
      subscriptionId: row.sourceSubscriptionId,
    })),
    attempts: [
      ...checkouts.map((row) => ({
        id: row.id,
        kind: "checkout" as const,
        tier: resolvePricingTier(row.targetTier),
        interval: row.interval,
        status: row.returnDestination === "admin:free-plan" ? "free plan" : (row.sessionStatus ?? row.providerPhase),
        paymentStatus: row.paymentStatus,
        createdAt: row.createdAt.toISOString(),
      })),
      ...planChanges.map((row) => ({
        id: row.id,
        kind: "plan_change" as const,
        tier: resolvePricingTier(row.targetTier),
        interval: row.interval,
        status: row.phase,
        paymentStatus: null,
        createdAt: row.createdAt.toISOString(),
      })),
    ].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    webhooks: webhooks.map((row) => ({
      eventId: row.eventId,
      eventType: row.eventType,
      status: row.status,
      processedAt: row.processedAt.toISOString(),
    })),
  };
}

export const adminSubscriptions = {
  list: listAdminSubscriptions,
  summary: summarizeAdminSubscriptions,
  billing: readAdminWorkspaceBilling,
};
export type AdminSubscriptions = typeof adminSubscriptions;
