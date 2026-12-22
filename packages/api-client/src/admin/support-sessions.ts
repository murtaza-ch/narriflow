import type { SupportSessionsRoutes } from "@narriflow/api/types/admin-support-sessions";
import { adminSearchParams } from "@narriflow/validators/admin/list";
import type {
  AdminEndSupportSessionCommand,
  AdminStartSupportSessionCommand,
  AdminSupportSessionsListQuery,
} from "@narriflow/validators/admin/support-sessions";
import type { QueryClient } from "@tanstack/query-core";
import { queryOptions } from "@tanstack/react-query";
import { type ApiTransport, IDEMPOTENCY_KEY_HEADER, type IdentityScope } from "../core";
import { createRpcClient } from "../rpc";
import { adminKey, invalidateAdmin } from ".";

function supportSessionsClient(transport: ApiTransport, scope: IdentityScope) {
  return createRpcClient<SupportSessionsRoutes>(transport.identity(scope)).admin["support-sessions"];
}

export function adminSupportSessionsOptions(
  transport: ApiTransport,
  scope: IdentityScope,
  query: AdminSupportSessionsListQuery,
) {
  const client = supportSessionsClient(transport, scope);
  return queryOptions({
    queryKey: adminKey(scope, "support-sessions", "list", query),
    queryFn: async ({ signal }) => {
      const response = await client.$get({ query: adminSearchParams(query) }, { init: { signal } });
      return response.json();
    },
  });
}

/** What a mutation needs: where to send it, and which cache to refresh after. */
export interface AdminSupportSessionWrite {
  transport: ApiTransport;
  queryClient: QueryClient;
  scope: IdentityScope;
  idempotencyKey: string;
}

async function write<Result>(
  { transport, queryClient, scope, idempotencyKey }: AdminSupportSessionWrite,
  send: (
    client: ReturnType<typeof supportSessionsClient>,
    options: { headers: Record<string, string> },
  ) => Promise<{ json(): Promise<Result> }>,
): Promise<Result> {
  try {
    const response = await send(supportSessionsClient(transport, scope), {
      headers: { [IDEMPOTENCY_KEY_HEADER]: idempotencyKey },
    });
    return await response.json();
  } finally {
    // A Workspace's and a user's activity list support sessions.
    await invalidateAdmin(queryClient, scope, "support-sessions", "audit", "workspaces", "users");
  }
}

/** The answer holds the token once. It is returned to the caller and never cached. */
export function startSupportSession(context: AdminSupportSessionWrite, json: AdminStartSupportSessionCommand) {
  return write(context, (client, options) => client.$post({ json }, options));
}

export function endAdminSupportSession(
  context: AdminSupportSessionWrite,
  id: string,
  json: AdminEndSupportSessionCommand,
) {
  return write(context, (client, options) => client[":id"].end.$post({ param: { id }, json }, options));
}
