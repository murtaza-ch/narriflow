import { z } from "zod";

export const ADMIN_SEARCH_LIMIT = 8;
export const ADMIN_SEARCH_MIN = 2;

export const adminSearchQuery = z.strictObject({
  q: z.string().trim().min(ADMIN_SEARCH_MIN).max(200),
});

export const adminSearchResultSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("user"), id: z.string(), email: z.string().nullable(), name: z.string().nullable() }),
  z.object({
    kind: z.literal("workspace"),
    id: z.string(),
    name: z.string(),
    ownerEmail: z.string().nullable(),
    tier: z.string(),
  }),
]);
export type AdminSearchResult = z.infer<typeof adminSearchResultSchema>;

export const adminSearchResponseSchema = z.object({ results: z.array(adminSearchResultSchema) });
