import type { CreditsRoutes } from "@narriflow/api/types/admin-credits";
import type {
  AdminCreditUsageQuery,
  AdminGrantCredits,
  AdminSetLimitOverride,
  OverridableLimitKey,
} from "@narriflow/validators/admin/credits";
import { adminSearchParams } from "@narriflow/validators/admin/list";
import type { QueryClient } from "@tanstack/query-core";
import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import { type ApiTransport, IDEMPOTENCY_KEY_HEADER, type IdentityScope } from "../core";
import { createRpcClient } from "../rpc";
import { type AdminResource, adminKey, invalidateAdmin } from ".";

function creditsClient(transport: ApiTransport, scope: IdentityScope) {
  return createRpcClient<CreditsRoutes>(transport.identity(scope)).admin.credits.workspaces[":workspaceId"];
}

export function adminWorkspaceCreditsOptions(transport: ApiTransport, scope: IdentityScope, workspaceId: string) {
  const client = creditsClient(transport, scope);
  return queryOptions({
    queryKey: adminKey(scope, "credits", "detail", { workspaceId }),
    queryFn: async ({ signal }) => {
      const response = await client.$get({ param: { workspaceId } }, { init: { signal } });
      return response.json();
    },
  });
}

export function adminCreditUsageOptions(
  transport: ApiTransport,
  scope: IdentityScope,
  workspaceId: string,
  query: AdminCreditUsageQuery,
) {
  const client = creditsClient(transport, scope);
  return queryOptions({
    queryKey: adminKey(scope, "credits", "list", { workspaceId, query }),
    queryFn: async ({ signal }) => {
      const response = await client.usage.$get(
        { param: { workspaceId }, query: adminSearchParams(query) },
        { init: { signal } },
      );
      return response.json();
    },
    placeholderData: keepPreviousData,
  });
}

/** What a mutation needs: where to send it, and which cache to refresh after. */
export interface AdminCreditsWrite {
  transport: ApiTransport;
  queryClient: QueryClient;
  scope: IdentityScope;
  idempotencyKey: string;
}

async function write<Result>(
  { transport, queryClient, scope, idempotencyKey }: AdminCreditsWrite,
  changed: AdminResource[],
  send: (
    client: ReturnType<typeof creditsClient>,
    options: { headers: Record<string, string> },
  ) => Promise<{ json(): Promise<Result> }>,
): Promise<Result> {
  try {
    const response = await send(creditsClient(transport, scope), {
      headers: { [IDEMPOTENCY_KEY_HEADER]: idempotencyKey },
    });
    return await response.json();
  } finally {
    // Also after a failure: the change may have landed, or what it changes may have moved.
    await invalidateAdmin(queryClient, scope, "credits", "plans", "workspaces", "audit", ...changed);
  }
}

export function grantAdminCredits(context: AdminCreditsWrite, workspaceId: string, json: AdminGrantCredits) {
  return write(context, [], (client, options) => client.grants.$post({ param: { workspaceId }, json }, options));
}

export function revokeAdminCreditGrant(context: AdminCreditsWrite, workspaceId: string, grantId: string, reason: string) {
  return write(context, [], (client, options) =>
    client.grants[":grantId"].revoke.$post({ param: { workspaceId, grantId }, json: { reason } }, options),
  );
}

export function setAdminLimitOverride(
  context: AdminCreditsWrite,
  workspaceId: string,
  limitKey: OverridableLimitKey,
  json: AdminSetLimitOverride,
) {
  return write(context, [], (client, options) =>
    client.overrides[":limitKey"].$put({ param: { workspaceId, limitKey }, json }, options),
  );
}

export function removeAdminLimitOverride(
  context: AdminCreditsWrite,
  workspaceId: string,
  limitKey: OverridableLimitKey,
  reason: string,
) {
  return write(context, [], (client, options) =>
    client.overrides[":limitKey"].remove.$post({ param: { workspaceId, limitKey }, json: { reason } }, options),
  );
}

export function refundAdminProjectCredits(context: AdminCreditsWrite, workspaceId: string, projectId: string, reason: string) {
  return write(context, ["jobs"], (client, options) =>
    client.projects[":projectId"].refund.$post({ param: { workspaceId, projectId }, json: { reason } }, options),
  );
}
