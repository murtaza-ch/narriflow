/** Who is on each plan, and every grant and override staff have given. Read only. */
import { getPrismaClient } from "@narriflow/db/client";
import {
  PLAN_CATALOG,
  PRICING_TIER_ORDER,
  processingPeriodStart,
  resolvePricingTier,
} from "@narriflow/validators";
import type { AdminPage } from "@narriflow/validators/admin/list";
import type { OverridableLimitKey } from "@narriflow/validators/admin/credits";
import type {
  AdminPlanFacts,
  AdminPlanGrantRow,
  AdminPlanGrantsQuery,
  AdminPlanOverrideRow,
  AdminPlanOverridesQuery,
} from "@narriflow/validators/admin/plans";
import type { Prisma, PrismaClient } from "@prisma/client";
import { monthlyRevenueUsd, readMrrRows } from "../platform-metrics";
import { readServiceEnvironment } from "../runtime-environment";
import { keysetPage } from "./keyset";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INTERVALS = ["monthly", "annual"] as const;

function database() {
  const prisma = getPrismaClient();
  if (!prisma) throw new Error("DATABASE_URL is required for the admin dashboard");
  return prisma;
}

/** Whether each paid price has a Stripe price id (`STRIPE_PRICE_<TIER>_<INTERVAL>`). The id itself never leaves. */
export function configuredPrices(environment: Record<string, unknown>): AdminPlanFacts["prices"] {
  return PRICING_TIER_ORDER.filter((tier) => tier !== "free").flatMap((tier) =>
    INTERVALS.flatMap((interval) =>
      (tier === "business" ? [false, true] : [false]).map((seat) => ({
        tier,
        interval,
        seat,
        configured: Boolean(environment[`STRIPE_PRICE_${tier.toUpperCase()}${seat ? "_SEAT" : ""}_${interval.toUpperCase()}`]),
      })),
    ),
  );
}

const workspaceSearch = (q: string): Prisma.WorkspaceWhereInput =>
  UUID.test(q) ? { id: q } : { name: { contains: q, mode: "insensitive" } };

export function createAdminPlans(options: {
  database?: () => PrismaClient;
  environment?: () => Record<string, unknown>;
  now?: () => Date;
} = {}) {
  const db = options.database ?? database;
  const environment = options.environment ?? readServiceEnvironment;
  const now = options.now ?? (() => new Date());

  return {
    async facts(): Promise<AdminPlanFacts> {
      const [paid, trialing] = await Promise.all([
        readMrrRows(db()),
        db().workspace.groupBy({
          by: ["pricingTier"],
          where: { status: "active", pricingTier: { not: "free" }, billingAccount: { is: { providerStatus: "trialing" } } },
          _count: { _all: true },
        }),
      ]);
      return {
        tiers: PRICING_TIER_ORDER.map((tier) => {
          const rows = paid.filter((row) => row.tier === tier);
          return {
            tier,
            subscribers: rows.reduce((sum, row) => sum + row.workspaces, 0),
            trialing: trialing.find((row) => row.pricingTier === tier)?._count._all ?? 0,
            estimatedMrrUsd: rows.reduce((sum, row) => sum + monthlyRevenueUsd(row), 0),
          };
        }),
        prices: configuredPrices(environment()),
      };
    },

    async grants(query: AdminPlanGrantsQuery): Promise<AdminPage<AdminPlanGrantRow>> {
      const filters: Prisma.WorkspaceCreditGrantWhereInput[] = [
        { revokedAt: null, periodStart: { gte: processingPeriodStart(now()) } },
        ...(query.q ? [{ workspace: workspaceSearch(query.q) }] : []),
      ];
      const page = await keysetPage({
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
            include: { workspace: { select: { id: true, name: true, pricingTier: true } } },
          });
        },
        position: (row) => ({ value: row.createdAt, id: row.id }),
      });
      const events = await db().adminAuditEvent.findMany({
        where: { id: { in: page.items.map((row) => row.auditEventId) } },
        select: { id: true, staffEmail: true },
      });
      return {
        nextCursor: page.nextCursor,
        items: page.items.map((row) => ({
          id: row.id,
          workspace: { id: row.workspace.id, name: row.workspace.name },
          tier: resolvePricingTier(row.workspace.pricingTier),
          periodStart: row.periodStart.toISOString(),
          credits: row.credits,
          reason: row.reason,
          grantedBy: events.find((event) => event.id === row.auditEventId)?.staffEmail ?? null,
          createdAt: row.createdAt.toISOString(),
        })),
      };
    },

    async overrides(query: AdminPlanOverridesQuery): Promise<AdminPage<AdminPlanOverrideRow>> {
      const at = now();
      const live: Prisma.WorkspaceLimitOverrideWhereInput = { OR: [{ expiresAt: null }, { expiresAt: { gt: at } }] };
      const filters: Prisma.WorkspaceLimitOverrideWhereInput[] = [
        ...(query.q ? [{ workspace: workspaceSearch(query.q) }] : []),
        ...(query.limitKey ? [{ limitKey: { in: query.limitKey } }] : []),
        ...(query.active === undefined ? [] : [query.active ? live : { expiresAt: { lte: at } }]),
      ];
      const page = await keysetPage({
        sort: query.sort,
        cursor: query.cursor,
        limit: query.limit,
        type: "date",
        rows: (clause) => {
          const { where, orderBy, take } = clause();
          return db().workspaceLimitOverride.findMany({
            where: { AND: [...filters, where] },
            orderBy,
            take,
            include: { workspace: { select: { id: true, name: true, pricingTier: true } } },
          });
        },
        position: (row) => ({ value: row.updatedAt, id: row.id }),
      });
      return {
        nextCursor: page.nextCursor,
        items: page.items.map((row) => {
          const tier = resolvePricingTier(row.workspace.pricingTier);
          const limitKey = row.limitKey as OverridableLimitKey;
          return {
            id: row.id,
            workspace: { id: row.workspace.id, name: row.workspace.name },
            tier,
            limitKey,
            planDefault: PLAN_CATALOG[tier].limits[limitKey],
            value: Number(row.value),
            live: row.expiresAt === null || row.expiresAt > at,
            expiresAt: row.expiresAt?.toISOString() ?? null,
            reason: row.reason,
            updatedAt: row.updatedAt.toISOString(),
          };
        }),
      };
    },
  };
}

export const adminPlans = createAdminPlans();
export type AdminPlans = ReturnType<typeof createAdminPlans>;
