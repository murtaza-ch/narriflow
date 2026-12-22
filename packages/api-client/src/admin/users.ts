import type { UsersRoutes } from "@narriflow/api/types/admin-users";
import { adminSearchParams } from "@narriflow/validators/admin/list";
import type {
  AdminRevokeSessionsCommand,
  AdminUserActivityQuery,
  AdminUsersListQuery,
} from "@narriflow/validators/admin/users";
import type { QueryClient } from "@tanstack/query-core";
import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import { type ApiTransport, IDEMPOTENCY_KEY_HEADER, type IdentityScope } from "../core";
import { createRpcClient } from "../rpc";
import { adminKey, invalidateAdmin } from ".";

function usersClient(transport: ApiTransport, scope: IdentityScope) {
  return createRpcClient<UsersRoutes>(transport.identity(scope)).admin.users;
}

export function adminUserListOptions(transport: ApiTransport, scope: IdentityScope, query: AdminUsersListQuery) {
  const client = usersClient(transport, scope);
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
  const client = usersClient(transport, scope);
  return queryOptions({
    queryKey: adminKey(scope, "users", "detail", { id }),
    queryFn: async ({ signal }) => {
      const response = await client[":id"].$get({ param: { id } }, { init: { signal } });
      return response.json();
    },
  });
}

/** Read from the sign-in provider, apart from the rest of the user. */
export function adminUserSessionsOptions(transport: ApiTransport, scope: IdentityScope, id: string) {
  const client = usersClient(transport, scope);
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
  const client = usersClient(transport, scope);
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

export async function revokeAdminUserSessions(
  transport: ApiTransport,
  queryClient: QueryClient,
  scope: IdentityScope,
  id: string,
  command: AdminRevokeSessionsCommand & { idempotencyKey: string },
) {
  const { idempotencyKey, ...json } = command;
  try {
    const response = await usersClient(transport, scope)[":id"].sessions.revoke.$post(
      { param: { id }, json },
      { headers: { [IDEMPOTENCY_KEY_HEADER]: idempotencyKey } },
    );
    return await response.json();
  } finally {
    // Also after a failure: some sessions may have ended.
    await invalidateAdmin(queryClient, scope, "users", "audit");
  }
}
