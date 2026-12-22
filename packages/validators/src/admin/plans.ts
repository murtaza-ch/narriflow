import { z } from "zod";
import { pricingTierSchema } from "../pricing";
import { overridableLimitKeySchema, OVERRIDABLE_LIMIT_KEYS } from "./credits";
import { adminBoolean, adminListQuery, adminMultiSelect, adminPage } from "./list";

/** What the plan catalog can't say: who is on each plan and whether Stripe has a price for it. */
export const adminPlanFactsSchema = z.object({
  tiers: z.array(
    z.object({
      tier: pricingTierSchema,
      /** Active Workspaces that pay. */
      subscribers: z.number(),
      /** Active Workspaces on a complimentary trial of the plan. */
      trialing: z.number(),
      /** Paying Workspaces at list price, before discounts. An estimate. */
      estimatedMrrUsd: z.number(),
    }),
  ),
  /** `seat` is the Business additional-seat price. Never the price ids themselves. */
  prices: z.array(
    z.object({
      tier: pricingTierSchema,
      interval: z.enum(["monthly", "annual"]),
      seat: z.boolean(),
      configured: z.boolean(),
    }),
  ),
});
export type AdminPlanFacts = z.infer<typeof adminPlanFactsSchema>;

const workspace = z.object({ id: z.string(), name: z.string() });

/** `q` takes a Workspace id or part of its name. Lists unrevoked grants of this month. */
export const adminPlanGrantsQuery = adminListQuery({
  sorts: ["createdAt"],
  defaultSort: "createdAt:desc",
});
export type AdminPlanGrantsQuery = z.output<typeof adminPlanGrantsQuery>;

export const adminPlanGrantRowSchema = z.object({
  id: z.string(),
  workspace,
  tier: pricingTierSchema,
  periodStart: z.string(),
  credits: z.number(),
  reason: z.string(),
  grantedBy: z.string().nullable(),
  createdAt: z.string(),
});
export type AdminPlanGrantRow = z.infer<typeof adminPlanGrantRowSchema>;
export const adminPlanGrantPageSchema = adminPage(adminPlanGrantRowSchema);

/** `q` takes a Workspace id or part of its name. */
export const adminPlanOverridesQuery = adminListQuery({
  filters: {
    limitKey: adminMultiSelect(OVERRIDABLE_LIMIT_KEYS),
    /** Not expired. */
    active: adminBoolean(),
  },
  sorts: ["updatedAt"],
  defaultSort: "updatedAt:desc",
});
export type AdminPlanOverridesQuery = z.output<typeof adminPlanOverridesQuery>;

export const adminPlanOverrideRowSchema = z.object({
  id: z.string(),
  workspace,
  tier: pricingTierSchema,
  limitKey: overridableLimitKeySchema,
  planDefault: z.number(),
  value: z.number(),
  live: z.boolean(),
  expiresAt: z.string().nullable(),
  reason: z.string(),
  updatedAt: z.string(),
});
export type AdminPlanOverrideRow = z.infer<typeof adminPlanOverrideRowSchema>;
export const adminPlanOverridePageSchema = adminPage(adminPlanOverrideRowSchema);
