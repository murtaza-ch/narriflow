import type { CreditsRoutes } from "@narriflow/api/types/admin-credits";
import type {
  AdminCreditGrantsQuery,
  AdminCreditUsageQuery,
  AdminGrantCredits,
  AdminRemoveLimitOverride,
  AdminSetLimitOverride,
  OverridableLimitKey,
} from "@narriflow/validators/admin/credits";
import { adminSearchParams } from "@narriflow/validators/admin/list";
import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import type { ApiTransport, BoundTransport, IdentityScope } from "../core";
import { createRpcClient } from "../rpc";
import { type AdminResource, adminKey } from ".";
import { type AdminWrite, type AdminWriteRequest, adminWrite } from "./write";

function creditsClient(transport: BoundTransport) {
  return createRpcClient<CreditsRoutes>(transport).admin.credits.workspaces[":workspaceId"];
}

export function adminWorkspaceCreditDaysOptions(
  transport: ApiTransport,
  scope: IdentityScope,
  workspaceId: string,
  days = 30,
) {
  const client = createRpcClient<CreditsRoutes>(transport.identity(scope)).admin.workspaces[":workspaceId"].credits;
  return queryOptions({
    queryKey: adminKey(scope, "credits", "detail", { workspaceId, days }),
    queryFn: async ({ signal }) => {
      const response = await client.daily.$get(
        { param: { workspaceId }, query: { days: String(days) } },
        { init: { signal } },
      );
      return response.json();
    },
  });
}

export function adminWorkspaceCreditsOptions(transport: ApiTransport, scope: IdentityScope, workspaceId: string) {
  const client = creditsClient(transport.identity(scope));
  return queryOptions({
    queryKey: adminKey(scope, "credits", "detail", { workspaceId }),
    queryFn: async ({ signal }) => {
      const response = await client.$get({ param: { workspaceId } }, { init: { signal } });
      return response.json();
    },
  });
}

export function adminCreditGrantsOptions(
  transport: ApiTransport,
  scope: IdentityScope,
  workspaceId: string,
  query: AdminCreditGrantsQuery,
) {
  const client = creditsClient(transport.identity(scope));
  return queryOptions({
    queryKey: adminKey(scope, "credits", "detail", { workspaceId, part: "grants", query }),
    queryFn: async ({ signal }) => {
      const response = await client.grants.$get(
        { param: { workspaceId }, query: adminSearchParams(query) },
        { init: { signal } },
      );
      return response.json();
    },
    placeholderData: keepPreviousData,
  });
}

export function adminCreditUsageOptions(
  transport: ApiTransport,
  scope: IdentityScope,
  workspaceId: string,
  query: AdminCreditUsageQuery,
) {
  const client = creditsClient(transport.identity(scope));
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

const write = <Result>(
  context: AdminWrite,
  changed: AdminResource[],
  send: (client: ReturnType<typeof creditsClient>, request: AdminWriteRequest) => Promise<{ json(): Promise<Result> }>,
) =>
  adminWrite(context, ["credits", "plans", "workspaces", ...changed], (client, request) =>
    send(creditsClient(client), request),
  );

export function grantAdminCredits(context: AdminWrite, workspaceId: string, json: AdminGrantCredits) {
  return write(context, [], (client, options) => client.grants.$post({ param: { workspaceId }, json }, options));
}

export function revokeAdminCreditGrant(context: AdminWrite, workspaceId: string, grantId: string, reason: string) {
  // Work that no longer fits the lower limit fails.
  return write(context, ["jobs"], (client, options) =>
    client.grants[":grantId"].revoke.$post({ param: { workspaceId, grantId }, json: { reason } }, options),
  );
}

export function setAdminLimitOverride(
  context: AdminWrite,
  workspaceId: string,
  limitKey: OverridableLimitKey,
  json: AdminSetLimitOverride,
) {
  return write(context, [], (client, options) =>
    client.overrides[":limitKey"].$put({ param: { workspaceId, limitKey }, json }, options),
  );
}

export function removeAdminLimitOverride(
  context: AdminWrite,
  workspaceId: string,
  limitKey: OverridableLimitKey,
  json: AdminRemoveLimitOverride,
) {
  return write(context, [], (client, options) =>
    client.overrides[":limitKey"].remove.$post({ param: { workspaceId, limitKey }, json }, options),
  );
}

export function refundAdminProjectCredits(context: AdminWrite, workspaceId: string, projectId: string, reason: string) {
  return write(context, ["jobs", "users", "metrics"], (client, options) =>
    client.projects[":projectId"].refund.$post({ param: { workspaceId, projectId }, json: { reason } }, options),
  );
}
