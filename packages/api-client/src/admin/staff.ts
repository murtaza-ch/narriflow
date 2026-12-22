import type { StaffRoutes } from "@narriflow/api/types/admin-staff";
import { adminSearchParams } from "@narriflow/validators/admin/list";
import type { StaffRole } from "@narriflow/validators/admin/permissions";
import type { AdminStaffListQuery, AdminStaffUpdate } from "@narriflow/validators/admin/staff";
import type { QueryClient } from "@tanstack/query-core";
import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import { type ApiTransport, IDEMPOTENCY_KEY_HEADER, type IdentityScope } from "../core";
import { createRpcClient } from "../rpc";
import { adminKey, invalidateAdmin } from ".";

function staffClient(transport: ApiTransport, scope: IdentityScope) {
  return createRpcClient<StaffRoutes>(transport.identity(scope)).admin.staff;
}

export function adminStaffListOptions(transport: ApiTransport, scope: IdentityScope, query: AdminStaffListQuery) {
  const client = staffClient(transport, scope);
  return queryOptions({
    queryKey: adminKey(scope, "staff", "list", query),
    queryFn: async ({ signal }) => {
      const response = await client.$get({ query: adminSearchParams(query) }, { init: { signal } });
      return response.json();
    },
    placeholderData: keepPreviousData,
  });
}

/** What a mutation needs: where to send it, and which cache to refresh after. */
export interface AdminStaffWrite {
  transport: ApiTransport;
  queryClient: QueryClient;
  scope: IdentityScope;
  idempotencyKey: string;
}

async function write<Result>(
  { transport, queryClient, scope, idempotencyKey }: AdminStaffWrite,
  send: (
    client: ReturnType<typeof staffClient>,
    options: { headers: Record<string, string> },
  ) => Promise<{ json(): Promise<Result> }>,
): Promise<Result> {
  try {
    const response = await send(staffClient(transport, scope), {
      headers: { [IDEMPOTENCY_KEY_HEADER]: idempotencyKey },
    });
    return await response.json();
  } finally {
    // The users list and a user's page show who is staff.
    await invalidateAdmin(queryClient, scope, "staff", "audit", "users");
  }
}

export function addAdminStaff(context: AdminStaffWrite, json: { email: string; role: StaffRole; reason: string }) {
  return write(context, (client, options) => client.$post({ json }, options));
}

export function updateAdminStaff(context: AdminStaffWrite, userId: string, json: AdminStaffUpdate) {
  return write(context, (client, options) => client[":userId"].$patch({ param: { userId }, json }, options));
}
