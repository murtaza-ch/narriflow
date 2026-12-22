import { z } from "zod";
import { type PricingTier, pricingTierSchema } from "../pricing";
import { ADMIN_ACTION_STATUSES } from "./audit";
import { adminBoolean, adminDateRange, adminListQuery, adminMultiSelect, adminPage } from "./list";

export const ADMIN_WORKSPACE_STATUSES = [
  "active",
  "pending_payment",
  "restricted",
  "suspended",
  "closed",
] as const;

export const ADMIN_WORKSPACE_ROLES = ["owner", "admin", "editor", "viewer"] as const;

export const ADMIN_INVITE_STATUSES = ["pending", "accepted", "revoked", "expired"] as const;
export type AdminInviteStatus = (typeof ADMIN_INVITE_STATUSES)[number];

export const ADMIN_BILLING_HEALTH = [
  "current",
  "activating",
  "payment_action_required",
  "retrying",
  "attention_required",
] as const;

const tiers = pricingTierSchema.options as [PricingTier, ...PricingTier[]];
const tier = pricingTierSchema;
const status = z.enum(ADMIN_WORKSPACE_STATUSES);
const role = z.enum(ADMIN_WORKSPACE_ROLES);
const userStatuses = ["active", "suspended", "deleted"] as const;

/** `q` takes a Workspace or owner id, a Stripe `cus_` or `sub_` id, part of the owner's email, or part of the name. */
export const adminWorkspacesListQuery = adminListQuery({
  filters: {
    tier: adminMultiSelect(tiers),
    status: adminMultiSelect(ADMIN_WORKSPACE_STATUSES),
    billingHealth: adminMultiSelect(ADMIN_BILLING_HEALTH),
    /** A live limit override, or a credit grant for this month. */
    hasOverrides: adminBoolean(),
    created: adminDateRange(),
  },
  sorts: ["createdAt", "name"],
  defaultSort: "createdAt:desc",
});
export type AdminWorkspacesListQuery = z.output<typeof adminWorkspacesListQuery>;

export const adminWorkspaceRowSchema = z.object({
  id: z.string(),
  name: z.string(),
  isPersonal: z.boolean(),
  owner: z.object({ id: z.string(), email: z.string().nullable() }),
  tier,
  billingInterval: z.string().nullable(),
  providerStatus: z.string().nullable(),
  billingHealth: z.string().nullable(),
  cancelAtPeriodEnd: z.boolean(),
  /** The Stripe customer. */
  customerId: z.string().nullable(),
  status,
  /** This UTC month. `used` includes credits held by running work. */
  credits: z.object({ used: z.number(), limit: z.number() }),
  members: z.number(),
  createdAt: z.string(),
});
export type AdminWorkspaceRow = z.infer<typeof adminWorkspaceRowSchema>;

export const adminWorkspacePageSchema = adminPage(adminWorkspaceRowSchema);

export const adminWorkspaceDetailSchema = z.object({
  id: z.string(),
  name: z.string(),
  isPersonal: z.boolean(),
  status,
  tier,
  timezone: z.string(),
  createdAt: z.string(),
  closedAt: z.string().nullable(),
  suspendedAt: z.string().nullable(),
  suspensionReason: z.string().nullable(),
  owner: z.object({ id: z.string(), email: z.string().nullable(), name: z.string().nullable() }),
  billing: z
    .object({
      interval: z.string().nullable(),
      providerStatus: z.string().nullable(),
      health: z.string(),
      attentionReason: z.string().nullable(),
      currentPeriodEndAt: z.string().nullable(),
      trialEndAt: z.string().nullable(),
      cancelAtPeriodEnd: z.boolean(),
      customerId: z.string().nullable(),
      subscriptionId: z.string().nullable(),
    })
    .nullable(),
  /** List price in US dollars before discounts; zero unless paid and active. */
  estimatedMonthlyUsd: z.number(),
  credits: z.object({
    used: z.number(),
    reserved: z.number(),
    limit: z.number(),
    /** The part of `limit` that staff granted. */
    granted: z.number(),
    renewsAt: z.string(),
  }),
  counts: z.object({ projects: z.number(), clips: z.number(), members: z.number() }),
  integrations: z.object({
    apiKeys: z.number(),
    webhooks: z.object({ active: z.number(), disabled: z.number() }),
    autopilotRules: z.object({ active: z.number(), paused: z.number() }),
    socialAccounts: z.object({ active: z.number(), expired: z.number() }),
  }),
  attention: z.object({
    openSourceRefunds: z.number(),
    failedImports: z.number(),
    /** Workflow runs that failed in the last 30 days. */
    failedRuns: z.number(),
  }),
});
export type AdminWorkspaceDetail = z.infer<typeof adminWorkspaceDetailSchema>;

/** `q` takes part of a member's name or email address. */
export const adminWorkspaceMembersQuery = adminListQuery({
  filters: { role: adminMultiSelect(ADMIN_WORKSPACE_ROLES), userStatus: adminMultiSelect(userStatuses) },
  sorts: ["joinedAt"],
  defaultSort: "joinedAt:asc",
});
export type AdminWorkspaceMembersQuery = z.output<typeof adminWorkspaceMembersQuery>;

export const adminWorkspaceMemberSchema = z.object({
  userId: z.string(),
  email: z.string().nullable(),
  name: z.string().nullable(),
  role,
  userStatus: z.enum(userStatuses),
  joinedAt: z.string(),
  lastSignInAt: z.string().nullable(),
});
export type AdminWorkspaceMember = z.infer<typeof adminWorkspaceMemberSchema>;

export const adminWorkspaceMemberPageSchema = adminPage(adminWorkspaceMemberSchema);

export const adminWorkspaceInvitesQuery = adminListQuery({
  filters: { status: adminMultiSelect(ADMIN_INVITE_STATUSES) },
  sorts: ["createdAt"],
  defaultSort: "createdAt:desc",
});
export type AdminWorkspaceInvitesQuery = z.output<typeof adminWorkspaceInvitesQuery>;

export const adminWorkspaceInviteSchema = z.object({
  id: z.string(),
  email: z.string(),
  role,
  status: z.enum(ADMIN_INVITE_STATUSES),
  expiresAt: z.string(),
  createdAt: z.string(),
});
export type AdminWorkspaceInvite = z.infer<typeof adminWorkspaceInviteSchema>;

export const adminWorkspaceInvitePageSchema = adminPage(adminWorkspaceInviteSchema);

export const adminWorkspaceActivityQuery = adminListQuery({
  sorts: ["at"],
  defaultSort: "at:desc",
});
export type AdminWorkspaceActivityQuery = z.output<typeof adminWorkspaceActivityQuery>;

/** Staff actions on the Workspace and the billing changes of its subscription, in one timeline. */
export const adminWorkspaceActivityEntrySchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("audit"),
    id: z.string(),
    at: z.string(),
    action: z.string(),
    staffEmail: z.string(),
    status: z.enum(ADMIN_ACTION_STATUSES),
    reason: z.string().nullable(),
  }),
  z.object({
    kind: z.literal("billing"),
    id: z.string(),
    at: z.string(),
    reason: z.string(),
    previousTier: tier,
    nextTier: tier,
    previousStatus: status,
    nextStatus: status,
  }),
]);
export type AdminWorkspaceActivityEntry = z.infer<typeof adminWorkspaceActivityEntrySchema>;

export const adminWorkspaceActivitySchema = adminPage(adminWorkspaceActivityEntrySchema);
