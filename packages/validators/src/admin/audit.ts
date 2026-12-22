import { z } from "zod";
import { adminDateRange, adminListQuery, adminMultiSelect } from "./list";
import { staffRoleSchema } from "./permissions";

/** What a staff action can act on. */
export const ADMIN_TARGET_TYPES = [
  "workspace",
  "user",
  "subscription",
  "payment",
  "coupon",
  "job",
  "announcement",
  "feature_flag",
  "staff",
  "support_session",
] as const;

export type AdminTargetType = (typeof ADMIN_TARGET_TYPES)[number];

/** `started` that never finished means the outcome is unknown. */
export const ADMIN_ACTION_STATUSES = ["started", "succeeded", "refused", "failed"] as const;

export type AdminActionStatus = (typeof ADMIN_ACTION_STATUSES)[number];

/** Why a staff member did something. Required by every mutation except notes, tags and drafts. */
export const adminReasonSchema = z
  .string()
  .trim()
  .min(10, "Give a reason of at least 10 characters.")
  .max(500, "Keep the reason under 500 characters.");

export const adminAuditListQuery = adminListQuery({
  filters: {
    status: adminMultiSelect(ADMIN_ACTION_STATUSES),
    targetType: adminMultiSelect(ADMIN_TARGET_TYPES),
    staffUserId: z.uuid(),
    workspaceId: z.uuid(),
    started: adminDateRange(),
  },
  sorts: ["startedAt"],
  defaultSort: "startedAt:desc",
});

export const adminAuditRowSchema = z.object({
  id: z.string(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  staffUserId: z.string(),
  staffEmail: z.string(),
  staffRole: staffRoleSchema,
  action: z.string(),
  targetType: z.enum(ADMIN_TARGET_TYPES),
  targetId: z.string(),
  workspaceId: z.string().nullable(),
  reason: z.string().nullable(),
  status: z.enum(ADMIN_ACTION_STATUSES),
  errorCode: z.string().nullable(),
  requestId: z.string(),
});

export type AdminAuditRow = z.infer<typeof adminAuditRowSchema>;
