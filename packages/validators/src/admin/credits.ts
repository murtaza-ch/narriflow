import { z } from "zod";
import { pricingTierSchema } from "../pricing";
import { adminReasonSchema } from "./audit";
import { adminBoolean, adminListQuery, adminMultiSelect, adminPage } from "./list";

/** The plan limits staff can raise for one Workspace. */
export const OVERRIDABLE_LIMIT_KEYS = [
  "monthlyCredits",
  "processingCapacity",
  "maxSourceSeconds",
  "socialDestinations",
  "libraryStorageBytes",
] as const;

export type OverridableLimitKey = (typeof OVERRIDABLE_LIMIT_KEYS)[number];

export const overridableLimitKeySchema = z.enum(OVERRIDABLE_LIMIT_KEYS);

export const OVERRIDABLE_LIMIT_LABELS: Readonly<Record<OverridableLimitKey, string>> = {
  monthlyCredits: "Monthly credits",
  processingCapacity: "Videos processing at once",
  maxSourceSeconds: "Longest video",
  socialDestinations: "Social accounts",
  libraryStorageBytes: "Library storage",
};

/** The highest value an override takes, in the limit's own unit. A typo guard, not a product limit. */
export const OVERRIDE_MAXIMUMS: Readonly<Record<OverridableLimitKey, number>> = {
  monthlyCredits: 1_000_000,
  processingCapacity: 1_000,
  maxSourceSeconds: 12 * 3_600,
  socialDestinations: 500,
  libraryStorageBytes: 10 * 1024 ** 4,
};

export const ADMIN_GRANT_MAX_CREDITS = 100_000;

export const adminGrantCreditsSchema = z.strictObject({
  credits: z.number().int().min(1).max(ADMIN_GRANT_MAX_CREDITS),
  reason: adminReasonSchema,
});
export type AdminGrantCredits = z.infer<typeof adminGrantCreditsSchema>;

/** Revoke a grant or refund a project's credits. */
export const adminCreditReasonSchema = z.strictObject({ reason: adminReasonSchema });

export const adminSetLimitOverrideSchema = z.strictObject({
  value: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  /** Null keeps the override until staff remove it. */
  expiresAt: z.iso.datetime().nullable(),
  reason: adminReasonSchema,
  /** `updatedAt` of the override the staff member saw, null when they saw none. Another one is left alone. */
  reviewedAt: z.iso.datetime().nullable(),
});
export type AdminSetLimitOverride = z.infer<typeof adminSetLimitOverrideSchema>;

export const adminRemoveLimitOverrideSchema = z.strictObject({ reason: adminReasonSchema, reviewedAt: z.iso.datetime() });
export type AdminRemoveLimitOverride = z.infer<typeof adminRemoveLimitOverrideSchema>;

const limitOverrideValueSchema = z.object({
  value: z.number(),
  /** False once `expiresAt` has passed; an expired override changes nothing. */
  live: z.boolean(),
  expiresAt: z.string().nullable(),
  reason: z.string(),
  updatedAt: z.string(),
});

export const adminCreditGrantSchema = z.object({
  id: z.string(),
  periodStart: z.string(),
  credits: z.number(),
  reason: z.string(),
  createdAt: z.string(),
  revokedAt: z.string().nullable(),
  auditEventId: z.string(),
});
export type AdminCreditGrant = z.infer<typeof adminCreditGrantSchema>;

export const adminCreditGrantsQuery = adminListQuery({
  filters: { revoked: adminBoolean() },
  sorts: ["createdAt"],
  defaultSort: "createdAt:desc",
});
export type AdminCreditGrantsQuery = z.output<typeof adminCreditGrantsQuery>;

export const adminCreditGrantPageSchema = adminPage(adminCreditGrantSchema);

export const adminWorkspaceLimitSchema = z.object({
  key: overridableLimitKeySchema,
  /** What the plan gives. Zero means the plan has no such feature, so it can't be raised. */
  planDefault: z.number(),
  override: limitOverrideValueSchema.nullable(),
  effective: z.number(),
  /** What the Workspace uses now, where the limit counts something. */
  usage: z.number().nullable(),
});
export type AdminWorkspaceLimit = z.infer<typeof adminWorkspaceLimitSchema>;

export const adminWorkspaceCreditsSchema = z.object({
  workspaceId: z.string(),
  tier: pricingTierSchema,
  closed: z.boolean(),
  /** This UTC month. */
  month: z.object({
    periodStart: z.string(),
    renewsAt: z.string(),
    /** The plan's allowance, or a higher live override. */
    allowance: z.number(),
    planCredits: z.number(),
    granted: z.number(),
    limit: z.number(),
    used: z.number(),
    reserved: z.number(),
    remaining: z.number(),
  }),
  limits: z.array(adminWorkspaceLimitSchema),
});
export type AdminWorkspaceCredits = z.infer<typeof adminWorkspaceCreditsSchema>;

export const ADMIN_USAGE_STATES = ["reserved", "settled", "released", "refunded"] as const;

/** `q` takes a project id. */
export const adminCreditUsageQuery = adminListQuery({
  filters: { state: adminMultiSelect(ADMIN_USAGE_STATES) },
  sorts: ["createdAt", "updatedAt"],
  defaultSort: "createdAt:desc",
});
export type AdminCreditUsageQuery = z.output<typeof adminCreditUsageQuery>;

export const ADMIN_CREDIT_DAYS_MAX = 365;

export const adminCreditDaysQuery = z.strictObject({
  days: z.coerce.number().int().min(1).max(ADMIN_CREDIT_DAYS_MAX).default(30),
});

/** Settled credits per UTC day, oldest first, ending with today. */
export const adminCreditDaysSchema = z.object({ days: z.array(z.object({ date: z.string(), used: z.number() })) });
export type AdminCreditDays = z.infer<typeof adminCreditDaysSchema>;

/** One project's credits. */
export const adminCreditUsageRowSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  /** Null when the project no longer exists. */
  projectTitle: z.string().nullable(),
  intakeKind: z.string(),
  periodStart: z.string(),
  reservedCredits: z.number(),
  settledCredits: z.number().nullable(),
  state: z.enum(ADMIN_USAGE_STATES),
  reason: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type AdminCreditUsageRow = z.infer<typeof adminCreditUsageRowSchema>;

export const adminCreditUsagePageSchema = adminPage(adminCreditUsageRowSchema);
