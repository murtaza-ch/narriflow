import { z } from "zod";
import { staffRoleSchema } from "./permissions";

/** `GET /api/admin/session`: who is signed in to the dashboard and against what. */
export const adminSessionSchema = z.object({
  staff: z.object({
    userId: z.string(),
    email: z.string(),
    name: z.string().nullable(),
    imageUrl: z.string().nullable(),
    role: staffRoleSchema,
  }),
  environment: z.enum(["development", "production"]),
});

export type AdminSession = z.infer<typeof adminSessionSchema>;
