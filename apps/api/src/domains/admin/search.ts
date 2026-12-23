import type { adminSearch } from "@narriflow/services/admin/search";
import { adminSearchQuery } from "@narriflow/validators/admin/search";
import { createRouteApp } from "../../http/admission";
import { validate } from "../../http/route";
import type { AdmissionTable } from "../platform/admission-table";

export const searchAdmission = {
  "GET /admin/search": { kind: "staff", permission: "platform.read" },
} as const satisfies AdmissionTable;

/** Services the search routes call. `search-runtime.ts` supplies the production instances. */
export interface SearchRouteDeps {
  search: typeof adminSearch;
}

export function createSearchRoutes({ search }: SearchRouteDeps) {
  return createRouteApp(searchAdmission).get("/admin/search", validate("query", adminSearchQuery), async (c) =>
    c.json(await search.search(c.req.valid("query").q)),
  );
}

export type SearchRoutes = ReturnType<typeof createSearchRoutes>;
