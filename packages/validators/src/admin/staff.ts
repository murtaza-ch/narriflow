import { z } from "zod";
import { adminReasonSchema } from "./audit";
import { adminListQuery, adminMultiSelect, adminPage } from "./list";
import { STAFF_ROLES, staffRoleSchema } from "./permissions";

export const ADMIN_STAFF_STATUSES = ["active", "disabled", "suspended"] as const;
export type AdminStaffStatus = (typeof ADMIN_STAFF_STATUSES)[number];

/** `q` takes a user id or part of the email or name. */
export const adminStaffListQuery = adminListQuery({
  filters: {
    role: adminMultiSelect(STAFF_ROLES),
    status: adminMultiSelect(ADMIN_STAFF_STATUSES),
  },
  sorts: ["role", "createdAt", "lastSignInAt"],
  defaultSort: "role:desc",
});
export type AdminStaffListQuery = z.output<typeof adminStaffListQuery>;

export const adminStaffRowSchema = z.object({
  userId: z.string(),
  email: z.string().nullable(),
  name: z.string().nullable(),
  imageUrl: z.string().nullable(),
  /** The role in effect. An allowlisted id is always `owner`. */
  role: staffRoleSchema,
  /** Named in `PLATFORM_STAFF_CLERK_USER_IDS`; the dashboard cannot change it. */
  allowlisted: z.boolean(),
  /** `suspended` is the account itself; a suspended user is not staff. */
  status: z.enum(ADMIN_STAFF_STATUSES),
  lastSignInAt: z.string().nullable(),
  lastActionAt: z.string().nullable(),
  /** Null for an allowlisted person with no staff record. */
  addedAt: z.string().nullable(),
  /** The name or email of who added them. */
  addedBy: z.string().nullable(),
});
export type AdminStaffRow = z.infer<typeof adminStaffRowSchema>;

export const adminStaffPageSchema = adminPage(adminStaffRowSchema);

export const adminStaffAddSchema = z.strictObject({
  reason: adminReasonSchema,
  email: z.string().trim().toLowerCase().pipe(z.email("Enter an email address.")),
  role: staffRoleSchema,
});

/** One change at a time: a new role, or access off or on. */
export const adminStaffUpdateSchema = z
  .strictObject({
    reason: adminReasonSchema,
    role: staffRoleSchema.optional(),
    disabled: z.boolean().optional(),
  })
  .refine((input) => (input.role === undefined) !== (input.disabled === undefined), "Change the role or the access.");
export type AdminStaffUpdate = z.infer<typeof adminStaffUpdateSchema>;
