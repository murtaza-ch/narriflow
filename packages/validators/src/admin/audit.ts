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

export const ADMIN_REASON_MIN = 10;
export const ADMIN_REASON_MAX = 500;

/** Why a staff member did something. Required by every mutation except notes, tags and drafts. */
export const adminReasonSchema = z
  .string()
  .trim()
  .min(ADMIN_REASON_MIN, `Give a reason of at least ${ADMIN_REASON_MIN} characters.`)
  .max(ADMIN_REASON_MAX, `Keep the reason to ${ADMIN_REASON_MAX} characters or fewer.`);

/** Several values of an open set, written `a,b` in the URL. */
function commaList(value: z.ZodType<string>) {
  return z.preprocess(
    (input) => (typeof input === "string" ? input.split(",").filter(Boolean) : input),
    z.array(value).min(1).max(20),
  );
}

/**
 * `q` takes an id (audit, target, Workspace or request), a whole request id or
 * Idempotency-Key, or part of the action, staff email or reason. `status:
 * started` means the outcome is unknown: actions still running are left out.
 */
export const adminAuditListQuery = adminListQuery({
  filters: {
    status: adminMultiSelect(ADMIN_ACTION_STATUSES),
    targetType: adminMultiSelect(ADMIN_TARGET_TYPES),
    action: commaList(z.string().regex(/^[a-z0-9_.-]{1,64}$/)),
    staffUserId: commaList(z.uuid()),
    workspaceId: commaList(z.uuid()),
    started: adminDateRange(),
  },
  sorts: ["startedAt"],
  defaultSort: "startedAt:desc",
});
export type AdminAuditListQuery = z.output<typeof adminAuditListQuery>;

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

/** A list row, with today's names of what it points at. Null when the record is gone or has no name. */
export const adminAuditListRowSchema = adminAuditRowSchema.extend({
  staffName: z.string().nullable(),
  targetName: z.string().nullable(),
  workspaceName: z.string().nullable(),
});
export type AdminAuditListRow = z.infer<typeof adminAuditListRowSchema>;

export const adminAuditDetailSchema = adminAuditListRowSchema.extend({
  idempotencyKey: z.string(),
  inputHash: z.string(),
  /** Stored JSON as text, so it prints as it was written. Never holds secrets or content. */
  changes: z.string().nullable(),
  result: z.string().nullable(),
});
export type AdminAuditDetail = z.infer<typeof adminAuditDetailSchema>;

/** The values the log holds, for its filters. */
export const adminAuditFacetsSchema = z.object({
  actions: z.array(z.string()),
  staff: z.array(z.object({ userId: z.string(), name: z.string() })),
});
export type AdminAuditFacets = z.infer<typeof adminAuditFacetsSchema>;
