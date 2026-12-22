import type { UsersRoutes } from "@narriflow/api/types/admin-users";
import { adminSearchParams } from "@narriflow/validators/admin/list";
import type {
  AdminRevokeSessionsCommand,
  AdminUserActivityQuery,
  AdminUserApiKeysQuery,
  AdminUsersListQuery,
  AdminUserWorkspacesQuery,
} from "@narriflow/validators/admin/users";
import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import type { ApiTransport, BoundTransport, IdentityScope } from "../core";
import { createRpcClient } from "../rpc";
import { adminKey } from ".";
import { type AdminWrite, adminWrite } from "./write";

function usersClient(transport: BoundTransport) {
  return createRpcClient<UsersRoutes>(transport).admin.users;
}

export function adminUserListOptions(transport: ApiTransport, scope: IdentityScope, query: AdminUsersListQuery) {
  const client = usersClient(transport.identity(scope));
  return queryOptions({
    queryKey: adminKey(scope, "users", "list", query),
    queryFn: async ({ signal }) => {
      const response = await client.$get({ query: adminSearchParams(query) }, { init: { signal } });
      return response.json();
    },
    placeholderData: keepPreviousData,
  });
}

export function adminUserOptions(transport: ApiTransport, scope: IdentityScope, id: string) {
  const client = usersClient(transport.identity(scope));
  return queryOptions({
    queryKey: adminKey(scope, "users", "detail", { id }),
    queryFn: async ({ signal }) => {
      const response = await client[":id"].$get({ param: { id } }, { init: { signal } });
      return response.json();
    },
  });
}

export function adminUserWorkspacesOptions(
  transport: ApiTransport,
  scope: IdentityScope,
  id: string,
  query: AdminUserWorkspacesQuery,
) {
  const client = usersClient(transport.identity(scope));
  return queryOptions({
    queryKey: adminKey(scope, "users", "detail", { id, part: "workspaces", query }),
    queryFn: async ({ signal }) => {
      const response = await client[":id"].workspaces.$get(
        { param: { id }, query: adminSearchParams(query) },
        { init: { signal } },
      );
      return response.json();
    },
    placeholderData: keepPreviousData,
  });
}

export function adminUserApiKeysOptions(
  transport: ApiTransport,
  scope: IdentityScope,
  id: string,
  query: AdminUserApiKeysQuery,
) {
  const client = usersClient(transport.identity(scope));
  return queryOptions({
    queryKey: adminKey(scope, "users", "detail", { id, part: "api-keys", query }),
    queryFn: async ({ signal }) => {
      const response = await client[":id"]["api-keys"].$get(
        { param: { id }, query: adminSearchParams(query) },
        { init: { signal } },
      );
      return response.json();
    },
    placeholderData: keepPreviousData,
  });
}

/** Read from the sign-in provider, apart from the rest of the user. */
export function adminUserSessionsOptions(transport: ApiTransport, scope: IdentityScope, id: string) {
  const client = usersClient(transport.identity(scope));
  return queryOptions({
    queryKey: adminKey(scope, "users", "detail", { id, part: "sessions" }),
    queryFn: async ({ signal }) => {
      const response = await client[":id"].sessions.$get({ param: { id } }, { init: { signal } });
      return response.json();
    },
  });
}

export function adminUserActivityOptions(
  transport: ApiTransport,
  scope: IdentityScope,
  id: string,
  query: AdminUserActivityQuery,
) {
  const client = usersClient(transport.identity(scope));
  return queryOptions({
    queryKey: adminKey(scope, "users", "detail", { id, part: "activity", query }),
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

export function revokeAdminUserSessions(context: AdminWrite, id: string, json: AdminRevokeSessionsCommand) {
  return adminWrite(context, ["users"], (client, request) =>
    usersClient(client)[":id"].sessions.revoke.$post({ param: { id }, json }, request),
  );
}
