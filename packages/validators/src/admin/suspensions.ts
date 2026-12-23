import { z } from "zod";
import { adminReasonSchema } from "./audit";

/** Suspending or unsuspending a Workspace, and unsuspending a user. */
export const adminSuspensionCommand = z.strictObject({ reason: adminReasonSchema });
export type AdminSuspensionCommand = z.infer<typeof adminSuspensionCommand>;

export const adminUserSuspendCommand = z.strictObject({
  reason: adminReasonSchema,
  includeOwnedWorkspaces: z.boolean().default(true),
});
export type AdminUserSuspendCommand = z.infer<typeof adminUserSuspendCommand>;
