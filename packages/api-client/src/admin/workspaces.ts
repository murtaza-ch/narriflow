import type { WorkspacesRoutes } from "@narriflow/api/types/admin-workspaces";
import { adminSearchParams } from "@narriflow/validators/admin/list";
import type {
  AdminWorkspaceActivityQuery,
  AdminWorkspaceInvitesQuery,
  AdminWorkspaceMembersQuery,
  AdminWorkspacesListQuery,
} from "@narriflow/validators/admin/workspaces";
import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import type { ApiTransport, IdentityScope } from "../core";
import { createRpcClient } from "../rpc";
import { adminKey } from ".";

function workspacesClient(transport: ApiTransport, scope: IdentityScope) {
  return createRpcClient<WorkspacesRoutes>(transport.identity(scope)).admin.workspaces;
}

export function adminWorkspaceListOptions(
  transport: ApiTransport,
  scope: IdentityScope,
  query: AdminWorkspacesListQuery,
) {
  const client = workspacesClient(transport, scope);
  return queryOptions({
    queryKey: adminKey(scope, "workspaces", "list", query),
    queryFn: async ({ signal }) => {
      const response = await client.$get({ query: adminSearchParams(query) }, { init: { signal } });
      return response.json();
    },
    placeholderData: keepPreviousData,
  });
}

export function adminWorkspaceOptions(transport: ApiTransport, scope: IdentityScope, id: string) {
  const client = workspacesClient(transport, scope);
  return queryOptions({
    queryKey: adminKey(scope, "workspaces", "detail", { id }),
    queryFn: async ({ signal }) => {
      const response = await client[":id"].$get({ param: { id } }, { init: { signal } });
      return response.json();
    },
  });
}

export function adminWorkspaceMembersOptions(
  transport: ApiTransport,
  scope: IdentityScope,
  id: string,
  query: AdminWorkspaceMembersQuery,
) {
  const client = workspacesClient(transport, scope);
  return queryOptions({
    queryKey: adminKey(scope, "workspaces", "detail", { id, part: "members", query }),
    queryFn: async ({ signal }) => {
      const response = await client[":id"].members.$get(
        { param: { id }, query: adminSearchParams(query) },
        { init: { signal } },
      );
      return response.json();
    },
    placeholderData: keepPreviousData,
  });
}

export function adminWorkspaceInvitesOptions(
  transport: ApiTransport,
  scope: IdentityScope,
  id: string,
  query: AdminWorkspaceInvitesQuery,
) {
  const client = workspacesClient(transport, scope);
  return queryOptions({
    queryKey: adminKey(scope, "workspaces", "detail", { id, part: "invites", query }),
    queryFn: async ({ signal }) => {
      const response = await client[":id"].invites.$get(
        { param: { id }, query: adminSearchParams(query) },
        { init: { signal } },
      );
      return response.json();
    },
    placeholderData: keepPreviousData,
  });
}

export function adminWorkspaceActivityOptions(
  transport: ApiTransport,
  scope: IdentityScope,
  id: string,
  query: AdminWorkspaceActivityQuery,
) {
  const client = workspacesClient(transport, scope);
  return queryOptions({
    queryKey: adminKey(scope, "workspaces", "detail", { id, part: "activity", query }),
    queryFn: async ({ signal }) => {
      const response = await client[":id"].activity.$get(
        { param: { id }, query: adminSearchParams(query) },
        { init: { signal } },
      );
      return response.json();
    },
    placeholderData: keepPreviousData,
  });
}
