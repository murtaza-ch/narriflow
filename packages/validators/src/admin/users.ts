import { z } from "zod";
import { pricingTierSchema } from "../pricing";
import { ADMIN_ACTION_STATUSES, adminReasonSchema } from "./audit";
import { adminBoolean, adminDateRange, adminListQuery, adminMultiSelect, adminPage } from "./list";
import { adminTagFilter } from "./notes";
import { staffRoleSchema } from "./permissions";
import { ADMIN_WORKSPACE_ROLES, ADMIN_WORKSPACE_STATUSES } from "./workspaces";

export const ADMIN_USER_STATUSES = ["active", "suspended", "deleted"] as const;
export type AdminUserStatus = (typeof ADMIN_USER_STATUSES)[number];
const status = z.enum(ADMIN_USER_STATUSES);

/** `q` takes a user or Clerk ID, part of an email address, or parts of a name. */
export const adminUsersListQuery = adminListQuery({
  filters: {
    status: adminMultiSelect(ADMIN_USER_STATUSES),
    verified: adminBoolean(),
    staff: adminBoolean(),
    tag: adminTagFilter(),
    created: adminDateRange(),
  },
  sorts: ["createdAt", "lastSignInAt", "primaryEmail"],
  defaultSort: "createdAt:desc",
});
export type AdminUsersListQuery = z.output<typeof adminUsersListQuery>;

export const adminUserRowSchema = z.object({
  id: z.string(),
  clerkId: z.string(),
  email: z.string().nullable(),
  name: z.string().nullable(),
  imageUrl: z.string().nullable(),
  status,
  /** Null for people who are not staff. */
  staffRole: staffRoleSchema.nullable(),
  workspaces: z.number(),
  tags: z.array(z.string()),
  lastSignInAt: z.string().nullable(),
  createdAt: z.string(),
});
export type AdminUserRow = z.infer<typeof adminUserRowSchema>;

export const adminUserPageSchema = adminPage(adminUserRowSchema);

export const adminUserDetailSchema = adminUserRowSchema.omit({ workspaces: true }).extend({
  emailVerifiedAt: z.string().nullable(),
  providers: z.array(z.enum(["google", "apple", "microsoft", "email_password"])),
  suspendedAt: z.string().nullable(),
  suspensionReason: z.string().nullable(),
  deletedAt: z.string().nullable(),
});
export type AdminUserDetail = z.infer<typeof adminUserDetailSchema>;

/** `q` takes part of a Workspace's name. */
export const adminUserWorkspacesQuery = adminListQuery({
  filters: { role: adminMultiSelect(ADMIN_WORKSPACE_ROLES), status: adminMultiSelect(ADMIN_WORKSPACE_STATUSES) },
  sorts: ["joinedAt"],
  defaultSort: "joinedAt:asc",
});
export type AdminUserWorkspacesQuery = z.output<typeof adminUserWorkspacesQuery>;

export const adminUserWorkspaceSchema = z.object({
  id: z.string(),
  name: z.string(),
  isPersonal: z.boolean(),
  tier: pricingTierSchema,
  status: z.enum(ADMIN_WORKSPACE_STATUSES),
  role: z.enum(ADMIN_WORKSPACE_ROLES),
  joinedAt: z.string(),
});
export type AdminUserWorkspace = z.infer<typeof adminUserWorkspaceSchema>;

export const adminUserWorkspacePageSchema = adminPage(adminUserWorkspaceSchema);

export const adminUserApiKeysQuery = adminListQuery({
  filters: { active: adminBoolean() },
  sorts: ["createdAt"],
  defaultSort: "createdAt:desc",
});
export type AdminUserApiKeysQuery = z.output<typeof adminUserApiKeysQuery>;

/** What the person's own settings page shows, never the secret or its hash. */
export const adminUserApiKeySchema = z.object({
  id: z.string(),
  name: z.string(),
  prefix: z.string(),
  scopes: z.array(z.string()),
  lastUsedAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
  createdAt: z.string(),
});
export type AdminUserApiKey = z.infer<typeof adminUserApiKeySchema>;

export const adminUserApiKeyPageSchema = adminPage(adminUserApiKeySchema);

export const adminUserSessionSchema = z.object({
  id: z.string(),
  status: z.string(),
  browser: z.string().nullable(),
  device: z.string().nullable(),
  ipAddress: z.string().nullable(),
  location: z.string().nullable(),
  createdAt: z.string(),
  lastActiveAt: z.string(),
  expiresAt: z.string(),
});
export type AdminUserSession = z.infer<typeof adminUserSessionSchema>;

/** Read from Clerk. `available` is false when Clerk cannot be reached. */
export const adminUserSessionsSchema = z.discriminatedUnion("available", [
  z.object({ available: z.literal(false) }),
  z.object({
    available: z.literal(true),
    banned: z.boolean(),
    sessions: z.array(adminUserSessionSchema),
  }),
]);
export type AdminUserSessions = z.infer<typeof adminUserSessionsSchema>;

export const adminRevokeSessionsCommand = z.strictObject({ reason: adminReasonSchema });
export type AdminRevokeSessionsCommand = z.infer<typeof adminRevokeSessionsCommand>;

export const ADMIN_USER_ACTIVITY_KINDS = ["audit", "support_session", "usage", "event"] as const;

export const adminUserActivityQuery = adminListQuery({
  filters: { kind: adminMultiSelect(ADMIN_USER_ACTIVITY_KINDS) },
  sorts: ["at"],
  defaultSort: "at:desc",
});
export type AdminUserActivityQuery = z.output<typeof adminUserActivityQuery>;

export const adminUserActivityEntrySchema = z.discriminatedUnion("kind", [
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
    kind: z.literal("support_session"),
    id: z.string(),
    at: z.string(),
    staffEmail: z.string().nullable(),
    workspaceId: z.string(),
    workspaceName: z.string().nullable(),
    reason: z.string(),
    expiresAt: z.string(),
    endedAt: z.string().nullable(),
  }),
  z.object({
    kind: z.literal("usage"),
    id: z.string(),
    at: z.string(),
    workspaceId: z.string(),
    workspaceName: z.string().nullable(),
    projectId: z.string(),
    intakeKind: z.enum(["upload", "link", "rss"]),
    state: z.enum(["reserved", "settled", "released", "refunded"]),
    credits: z.number(),
  }),
  /** A product event's name only: its metadata can hold customer text. */
  z.object({
    kind: z.literal("event"),
    id: z.string(),
    at: z.string(),
    workspaceId: z.string(),
    workspaceName: z.string().nullable(),
    type: z.string(),
  }),
]);
export type AdminUserActivityEntry = z.infer<typeof adminUserActivityEntrySchema>;
