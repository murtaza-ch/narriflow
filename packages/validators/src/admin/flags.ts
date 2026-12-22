import { z } from "zod";
import { pricingTierSchema } from "../pricing";
import { adminReasonSchema } from "./audit";
import { adminListQuery, adminMultiSelect } from "./list";

/** `default` means no row: the flag follows the value declared in code. */
export const ADMIN_FLAG_MODES = ["default", "off", "on", "targeted"] as const;
export type AdminFlagMode = (typeof ADMIN_FLAG_MODES)[number];

export const ADMIN_FLAG_WORKSPACE_LIMIT = 500;

/** `q` takes part of a key, name or description. */
export const adminFlagsListQuery = adminListQuery({
  filters: { mode: adminMultiSelect(ADMIN_FLAG_MODES) },
  sorts: ["key", "updatedAt"],
  defaultSort: "key:asc",
});
export type AdminFlagsListQuery = z.output<typeof adminFlagsListQuery>;

export const adminFlagRowSchema = z.object({
  key: z.string(),
  name: z.string(),
  description: z.string(),
  defaultEnabled: z.boolean(),
  /** False for a stored row whose key the code no longer declares. It can only be reset. */
  declared: z.boolean(),
  mode: z.enum(ADMIN_FLAG_MODES),
  tiers: z.array(pricingTierSchema),
  workspaces: z.array(z.object({ id: z.string(), name: z.string(), tier: pricingTierSchema })),
  percentage: z.number().nullable(),
  updatedAt: z.string().nullable(),
  updatedBy: z.string().nullable(),
});
export type AdminFlagRow = z.infer<typeof adminFlagRowSchema>;

export const adminFlagUpdateSchema = z
  .strictObject({
    reason: adminReasonSchema,
    /** `updatedAt` of the setting this was made from; null when the flag was on its default. */
    reviewedAt: z.iso.datetime().nullable(),
    state: z.enum(["off", "on", "targeted"]),
    tiers: z.array(pricingTierSchema).default([]),
    workspaceIds: z
      .array(z.uuid().toLowerCase())
      .max(ADMIN_FLAG_WORKSPACE_LIMIT, `Name ${ADMIN_FLAG_WORKSPACE_LIMIT} Workspaces at most.`)
      .default([]),
    percentage: z.number().int().min(0).max(100).nullable().default(null),
  })
  .refine(
    (input) =>
      input.state !== "targeted" || input.tiers.length > 0 || input.workspaceIds.length > 0 || (input.percentage ?? 0) > 0,
    { message: "Choose who gets it, or turn it off.", path: ["state"] },
  );
export type AdminFlagUpdate = z.output<typeof adminFlagUpdateSchema>;

export const adminFlagResetSchema = z.strictObject({ reason: adminReasonSchema, reviewedAt: z.iso.datetime() });
export type AdminFlagReset = z.output<typeof adminFlagResetSchema>;
