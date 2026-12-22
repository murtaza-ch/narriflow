import type { FlagsRoutes } from "@narriflow/api/types/admin-flags";
import type { AdminFlagsListQuery, AdminFlagUpdate } from "@narriflow/validators/admin/flags";
import { adminSearchParams } from "@narriflow/validators/admin/list";
import type { QueryClient } from "@tanstack/query-core";
import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import { type ApiTransport, IDEMPOTENCY_KEY_HEADER, type IdentityScope } from "../core";
import { createRpcClient } from "../rpc";
import { adminKey, invalidateAdmin } from ".";

function flagsClient(transport: ApiTransport, scope: IdentityScope) {
  return createRpcClient<FlagsRoutes>(transport.identity(scope)).admin.flags;
}

export function adminFlagListOptions(transport: ApiTransport, scope: IdentityScope, query: AdminFlagsListQuery) {
  const client = flagsClient(transport, scope);
  return queryOptions({
    queryKey: adminKey(scope, "flags", "list", query),
    queryFn: async ({ signal }) => {
      const response = await client.$get({ query: adminSearchParams(query) }, { init: { signal } });
      return response.json();
    },
    placeholderData: keepPreviousData,
  });
}

/** Open Workspaces per plan, for the preview of a setting. */
export function adminFlagAudienceOptions(transport: ApiTransport, scope: IdentityScope) {
  const client = flagsClient(transport, scope);
  return queryOptions({
    queryKey: adminKey(scope, "flags", "detail", { part: "audience" }),
    queryFn: async ({ signal }) => {
      const response = await client.audience.$get({}, { init: { signal } });
      return response.json();
    },
  });
}

/** What a mutation needs: where to send it, and which cache to refresh after. */
export interface AdminFlagWrite {
  transport: ApiTransport;
  queryClient: QueryClient;
  scope: IdentityScope;
  idempotencyKey: string;
}

async function write<Result>(
  { transport, queryClient, scope, idempotencyKey }: AdminFlagWrite,
  send: (
    client: ReturnType<typeof flagsClient>,
    options: { headers: Record<string, string> },
  ) => Promise<{ json(): Promise<Result> }>,
): Promise<Result> {
  try {
    const response = await send(flagsClient(transport, scope), {
      headers: { [IDEMPOTENCY_KEY_HEADER]: idempotencyKey },
    });
    return await response.json();
  } finally {
    await invalidateAdmin(queryClient, scope, "flags", "audit");
  }
}

export function setAdminFlag(context: AdminFlagWrite, key: string, json: AdminFlagUpdate) {
  return write(context, (client, options) => client[":key"].$put({ param: { key }, json }, options));
}

export function resetAdminFlag(context: AdminFlagWrite, key: string, reason: string) {
  return write(context, (client, options) => client[":key"].reset.$post({ param: { key }, json: { reason } }, options));
}
