import type { SearchRoutes } from "@narriflow/api/types/admin-search";
import { ADMIN_SEARCH_MIN } from "@narriflow/validators/admin/search";
import { queryOptions } from "@tanstack/react-query";
import type { ApiTransport, BoundTransport, IdentityScope } from "../core";
import { createRpcClient } from "../rpc";
import { adminKey } from ".";

/** Users and Workspaces matching an ID, email or name. */
export async function searchAdmin(client: BoundTransport, q: string, signal?: AbortSignal) {
  if (q.trim().length < ADMIN_SEARCH_MIN) return { results: [] };
  const response = await createRpcClient<SearchRoutes>(client).admin.search.$get(
    { query: { q: q.trim() } },
    { init: { signal } },
  );
  return response.json();
}

export function adminSearchOptions(transport: ApiTransport, scope: IdentityScope, q: string) {
  return queryOptions({
    queryKey: adminKey(scope, "search", "list", { q }),
    queryFn: ({ signal }) => searchAdmin(transport.identity(scope), q, signal),
  });
}
