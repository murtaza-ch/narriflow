/**
 * A Workspace's credits and limits for staff, and the actions that change them:
 * grant, revoke, limit override and refund. Every action takes the Workspace
 * usage lock, so no admission runs beside it.
 */
import { getPrismaClient } from "@narriflow/db/client";
import {
  creditsForSourceSeconds,
  PLAN_CATALOG,
  planLimits,
  processingPeriodStart,
  resolvePricingTier,
} from "@narriflow/validators";
import {
  type AdminCreditGrant,
  type AdminCreditGrantsQuery,
  type AdminCreditUsageQuery,
  type AdminCreditUsageRow,
  type AdminGrantCredits,
  type AdminSetLimitOverride,
  type AdminWorkspaceCredits,
  OVERRIDABLE_LIMIT_KEYS,
  OVERRIDABLE_LIMIT_LABELS,
  type OverridableLimitKey,
  OVERRIDE_MAXIMUMS,
} from "@narriflow/validators/admin/credits";
import type { AdminPage } from "@narriflow/validators/admin/list";
import type { Prisma, PrismaClient } from "@prisma/client";
import { libraryStorageUsage } from "../asset-library-storage";
import { ExpectedDomainFailureError, type ExpectedDomainFailureKind } from "../expected-domain-failure";
import { lockWorkspaceUsage, ProcessingUsage } from "../processing-usage";
import { SOCIAL_DESTINATION_SLOT_WHERE } from "../social-account-eligibility";
import { effectiveLimit, WORKSPACE_LIMIT_OVERRIDE_SELECT } from "../workspace-limits";
import type { AdminActionRequest } from "./admin-action";
import type { AdminActions } from "./admin-action-runtime";
import { keysetPage } from "./keyset";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function database() {
  const prisma = getPrismaClient();
  if (!prisma) throw new Error("DATABASE_URL is required for the admin dashboard");
  return prisma;
}

function refuse(code: string, kind: ExpectedDomainFailureKind, message: string) {
  return new ExpectedDomainFailureError({ code, kind, message });
}

const noWorkspace = () => refuse("not_found", "missing", "This workspace was not found.");

/** Locks the Workspace's usage and reads what a change to its credits or limits depends on. */
async function lockedWorkspace(tx: Prisma.TransactionClient, workspaceId: string) {
  await lockWorkspaceUsage(tx, workspaceId);
  const workspace = await tx.workspace.findUnique({ where: { id: workspaceId }, select: { pricingTier: true, status: true } });
  if (!workspace) throw noWorkspace();
  return { tier: resolvePricingTier(workspace.pricingTier), closed: workspace.status === "closed" };
}

const closedWorkspace = () => refuse("workspace_closed", "conflict", "This workspace is closed.");

/** Staff change the override they saw, never one a colleague set since. */
function requireReviewed(current: { updatedAt: Date } | null, reviewedAt: string | null): void {
  if ((current?.updatedAt.getTime() ?? null) === (reviewedAt === null ? null : Date.parse(reviewedAt))) return;
  throw refuse(
    "limit_override_changed",
    "conflict",
    reviewedAt === null ? "This limit already has an override. Edit it on the Credits tab." : "This override has changed. Close this and check it again.",
  );
}

export interface AdminCreditsOptions {
  actions: Pick<AdminActions, "database">;
  database?: () => PrismaClient;
  now?: () => Date;
}

export function createAdminCredits(options: AdminCreditsOptions) {
  const db = options.database ?? database;
  const now = options.now ?? (() => new Date());
  const { actions } = options;
  const usage = () => new ProcessingUsage({ prisma: db(), now });

  return {
    async read(workspaceId: string): Promise<AdminWorkspaceCredits | null> {
      const at = now();
      const workspace = await db().workspace.findUnique({
        where: { id: workspaceId },
        select: {
          pricingTier: true,
          status: true,
          ownerUserId: true,
          personalOwnerUserId: true,
          limitOverrides: { select: { ...WORKSPACE_LIMIT_OVERRIDE_SELECT, reason: true, updatedAt: true } },
        },
      });
      if (!workspace) return null;
      const tier = resolvePricingTier(workspace.pricingTier);
      const [summary, socialAccounts, storage] = await Promise.all([
        usage().summarize(workspaceId),
        db().socialAccount.count({ where: { workspaceId, ...SOCIAL_DESTINATION_SLOT_WHERE } }),
        libraryStorageUsage(db(), {
          workspaceId,
          workspaceOwnerUserId: workspace.ownerUserId,
          isPersonalWorkspace: workspace.personalOwnerUserId !== null,
        }),
      ]);
      const effective: Record<OverridableLimitKey, number> = {
        monthlyCredits: summary.limitCredits - summary.grantedCredits,
        processingCapacity: summary.inFlightLimit,
        maxSourceSeconds: summary.maxUploadSeconds,
        socialDestinations: summary.socialDestinations,
        libraryStorageBytes: summary.libraryStorageBytes,
      };
      const used: Record<OverridableLimitKey, number | null> = {
        monthlyCredits: summary.usedCredits + summary.reservedCredits,
        processingCapacity: summary.inFlight,
        maxSourceSeconds: null,
        socialDestinations: socialAccounts,
        libraryStorageBytes: storage.usedBytes + storage.reservedBytes,
      };
      return {
        workspaceId,
        tier,
        closed: workspace.status === "closed",
        month: {
          periodStart: summary.periodStart.toISOString(),
          renewsAt: summary.renewsAt.toISOString(),
          allowance: effective.monthlyCredits,
          planCredits: summary.planCredits,
          granted: summary.grantedCredits,
          limit: summary.limitCredits,
          used: summary.usedCredits,
          reserved: summary.reservedCredits,
          remaining: summary.remainingCredits,
        },
        limits: OVERRIDABLE_LIMIT_KEYS.map((key) => {
          const override = workspace.limitOverrides.find((row) => row.limitKey === key);
          return {
            key,
            planDefault: planLimits(tier)[key],
            override: override
              ? {
                  value: Number(override.value),
                  live: override.expiresAt === null || override.expiresAt > at,
                  expiresAt: override.expiresAt?.toISOString() ?? null,
                  reason: override.reason,
                  updatedAt: override.updatedAt.toISOString(),
                }
              : null,
            effective: effective[key],
            usage: used[key],
          };
        }),
      };
    },

    /** What staff granted the Workspace, in any month. */
    async grants(workspaceId: string, query: AdminCreditGrantsQuery): Promise<AdminPage<AdminCreditGrant> | null> {
      const filters: Prisma.WorkspaceCreditGrantWhereInput[] = [
        { workspaceId },
        ...(query.revoked === undefined ? [] : [{ revokedAt: query.revoked ? { not: null } : null }]),
      ];
      const [workspace, page] = await Promise.all([
        db().workspace.findUnique({ where: { id: workspaceId }, select: { id: true } }),
        keysetPage({
          sort: query.sort,
          cursor: query.cursor,
          limit: query.limit,
          type: "date",
          rows: (clause) => {
            const { where, orderBy, take } = clause();
            return db().workspaceCreditGrant.findMany({
              where: { AND: [...filters, where] },
              orderBy,
              take,
              select: {
                id: true,
                periodStart: true,
                credits: true,
                reason: true,
                createdAt: true,
                revokedAt: true,
                auditEventId: true,
              },
            });
          },
          position: (row) => ({ value: row.createdAt, id: row.id }),
        }),
      ]);
      if (!workspace) return null;
      return {
        nextCursor: page.nextCursor,
        items: page.items.map((grant) => ({
          ...grant,
          periodStart: grant.periodStart.toISOString(),
          createdAt: grant.createdAt.toISOString(),
          revokedAt: grant.revokedAt?.toISOString() ?? null,
        })),
      };
    },

    /** The Workspace's credit ledger, one row per Project. */
    async usage(workspaceId: string, query: AdminCreditUsageQuery): Promise<AdminPage<AdminCreditUsageRow>> {
      const field = query.sort.startsWith("updatedAt:") ? "updatedAt" : "createdAt";
      const filters: Prisma.ProcessingUsageReservationWhereInput[] = [
        { workspaceId },
        ...(query.q ? [UUID.test(query.q) ? { projectId: query.q } : { id: { in: [] } }] : []),
        ...(query.state ? [{ state: { in: query.state } }] : []),
      ];
      const page = await keysetPage({
        sort: query.sort,
        cursor: query.cursor,
        limit: query.limit,
        type: "date",
        rows: (clause) => {
          const { where, orderBy, take } = clause();
          return db().processingUsageReservation.findMany({ where: { AND: [...filters, where] }, orderBy, take });
        },
        position: (row) => ({ value: row[field], id: row.id }),
      });
      // The ledger outlives its Projects, so it holds no relation to them.
      const projects = await db().project.findMany({
        where: { id: { in: page.items.map((row) => row.projectId) }, workspaceId },
        select: { id: true, title: true },
      });
      const titles = new Map(projects.map((project) => [project.id, project.title]));
      return {
        nextCursor: page.nextCursor,
        items: page.items.map((row) => ({
          id: row.id,
          projectId: row.projectId,
          projectTitle: titles.get(row.projectId) ?? null,
          intakeKind: row.intakeKind,
          periodStart: row.periodStart.toISOString(),
          reservedCredits: Math.floor(row.reservedSeconds / 60),
          settledCredits: row.settledSeconds === null ? null : Math.floor(row.settledSeconds / 60),
          state: row.state,
          reason: row.reason,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        })),
      };
    },

    /** Adds credits to the current UTC month. */
    grant(workspaceId: string, command: AdminGrantCredits, request: AdminActionRequest) {
      return actions.database(request, async (tx, auditEventId) => {
        if ((await lockedWorkspace(tx, workspaceId)).closed) throw closedWorkspace();
        const periodStart = processingPeriodStart(now());
        const grant = await tx.workspaceCreditGrant.create({
          data: { workspaceId, periodStart, credits: command.credits, reason: command.reason, auditEventId },
          select: { id: true },
        });
        return {
          result: { grantId: grant.id },
          changes: { credits: command.credits, periodStart: periodStart.toISOString() },
        };
      });
    },

    revoke(workspaceId: string, grantId: string, request: AdminActionRequest) {
      return actions.database(request, async (tx, auditEventId) => {
        await lockedWorkspace(tx, workspaceId);
        const grant = await tx.workspaceCreditGrant.findFirst({
          where: { id: grantId, workspaceId },
          select: { credits: true, periodStart: true, revokedAt: true },
        });
        if (!grant) throw refuse("not_found", "missing", "This grant was not found.");
        if (grant.revokedAt) throw refuse("credit_grant_revoked", "conflict", "This grant is already revoked.");
        await tx.workspaceCreditGrant.update({
          where: { id: grantId },
          data: { revokedAt: now(), revokedByAuditEventId: auditEventId },
        });
        return {
          result: { grantId },
          changes: { grantId, credits: grant.credits, periodStart: grant.periodStart.toISOString() },
        };
      });
    },

    /** Sets or replaces the override of one limit. It only ever raises the plan's value. */
    setOverride(workspaceId: string, key: OverridableLimitKey, command: AdminSetLimitOverride, request: AdminActionRequest) {
      return actions.database(request, async (tx, auditEventId) => {
        const { tier, closed } = await lockedWorkspace(tx, workspaceId);
        if (closed) throw closedWorkspace();
        const planValue = planLimits(tier)[key];
        const label = OVERRIDABLE_LIMIT_LABELS[key].toLowerCase();
        if (planValue === 0) {
          throw refuse("limit_not_in_plan", "conflict", `The ${PLAN_CATALOG[tier].name} plan has no ${label}, so it can't be raised.`);
        }
        if (effectiveLimit(planValue, command.value) === planValue) {
          throw refuse("limit_override_not_higher", "invalid", `Enter a value above the plan's ${planValue}.`);
        }
        if (command.value > OVERRIDE_MAXIMUMS[key]) {
          throw refuse("limit_override_too_high", "invalid", `Enter a value of at most ${OVERRIDE_MAXIMUMS[key]}.`);
        }
        const expiresAt = command.expiresAt === null ? null : new Date(command.expiresAt);
        if (expiresAt && expiresAt <= now()) {
          throw refuse("limit_override_expired", "invalid", "Choose an expiry in the future.");
        }
        const where = { workspaceId_limitKey: { workspaceId, limitKey: key } };
        const previous = await tx.workspaceLimitOverride.findUnique({ where, select: { value: true, expiresAt: true, updatedAt: true } });
        requireReviewed(previous, command.reviewedAt);
        const data = { value: BigInt(command.value), expiresAt, reason: command.reason, auditEventId };
        await tx.workspaceLimitOverride.upsert({ where, create: { workspaceId, limitKey: key, ...data }, update: data });
        return {
          result: { limitKey: key },
          changes: {
            limitKey: key,
            before: previous ? { value: Number(previous.value), expiresAt: previous.expiresAt?.toISOString() ?? null } : null,
            after: { value: command.value, expiresAt: expiresAt?.toISOString() ?? null },
          },
        };
      });
    },

    removeOverride(workspaceId: string, key: OverridableLimitKey, reviewedAt: string, request: AdminActionRequest) {
      return actions.database(request, async (tx) => {
        await lockedWorkspace(tx, workspaceId);
        const where = { workspaceId_limitKey: { workspaceId, limitKey: key } };
        const previous = await tx.workspaceLimitOverride.findUnique({ where, select: { value: true, expiresAt: true, updatedAt: true } });
        if (!previous) throw refuse("not_found", "missing", "This limit has no override.");
        requireReviewed(previous, reviewedAt);
        await tx.workspaceLimitOverride.delete({ where });
        return {
          result: { limitKey: key },
          changes: {
            limitKey: key,
            before: { value: Number(previous.value), expiresAt: previous.expiresAt?.toISOString() ?? null },
            after: null,
          },
        };
      });
    },

    /** Returns a Project's settled credits and closes the refunds its source still owes. */
    refund(workspaceId: string, projectId: string, reason: string, request: AdminActionRequest) {
      return actions.database(request, async (tx) => {
        const owned = await tx.processingUsageReservation.findUnique({ where: { projectId }, select: { workspaceId: true } });
        if (owned?.workspaceId !== workspaceId) {
          throw refuse("processing_usage_not_found", "missing", "This project used no credits in this workspace.");
        }
        const refunded = await usage().refundIn(tx, { projectId, actorUserId: request.staff.userId, reason });
        await tx.sourceRefundNeed.updateMany({ where: { projectId, resolvedAt: null }, data: { resolvedAt: now() } });
        const credits = creditsForSourceSeconds(refunded.settledSeconds ?? 0);
        return { result: { projectId, credits }, changes: { projectId, credits, periodStart: refunded.periodStart.toISOString() } };
      });
    },
  };
}

export type AdminCredits = ReturnType<typeof createAdminCredits>;
