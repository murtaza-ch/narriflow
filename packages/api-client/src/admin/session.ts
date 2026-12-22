import type { SessionRoutes } from "@narriflow/api/types/admin-session";
import { queryOptions } from "@tanstack/react-query";
import { type ApiTransport, type IdentityScope, STALE_TIME } from "../core";
import { createRpcClient } from "../rpc";
import { adminKey } from ".";

/** Who is signed in to the dashboard. A 403 `staff_required` means they are not staff. */
export function adminSessionOptions(transport: ApiTransport, scope: IdentityScope) {
  const client = createRpcClient<SessionRoutes>(transport.identity(scope));
  return queryOptions({
    queryKey: adminKey(scope, "session"),
    queryFn: async ({ signal }) => {
      const response = await client.admin.session.$get({}, { init: { signal } });
      return response.json();
    },
    staleTime: STALE_TIME.config,
  });
}
