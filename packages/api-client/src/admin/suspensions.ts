import type { SuspensionsRoutes } from "@narriflow/api/types/admin-suspensions";
import type { AdminSuspensionCommand, AdminUserSuspendCommand } from "@narriflow/validators/admin/suspensions";
import type { QueryClient } from "@tanstack/query-core";
import { type ApiTransport, IDEMPOTENCY_KEY_HEADER, type IdentityScope } from "../core";
import { createRpcClient } from "../rpc";
import { invalidateAdmin } from ".";

/** What a mutation needs: where to send it, and which cache to refresh after. */
export interface AdminSuspensionWrite {
  transport: ApiTransport;
  queryClient: QueryClient;
  scope: IdentityScope;
  idempotencyKey: string;
}

async function write<Result>(
  { transport, queryClient, scope, idempotencyKey }: AdminSuspensionWrite,
  send: (
    client: ReturnType<typeof createRpcClient<SuspensionsRoutes>>["admin"],
    options: { headers: Record<string, string> },
  ) => Promise<{ json(): Promise<Result> }>,
): Promise<Result> {
  try {
    const client = createRpcClient<SuspensionsRoutes>(transport.identity(scope)).admin;
    const response = await send(client, { headers: { [IDEMPOTENCY_KEY_HEADER]: idempotencyKey } });
    return await response.json();
  } finally {
    // Also after a failure: the change may have landed.
    await invalidateAdmin(queryClient, scope, "suspensions", "workspaces", "users", "audit");
  }
}

export function suspendAdminWorkspace(context: AdminSuspensionWrite, id: string, json: AdminSuspensionCommand) {
  return write(context, (client, options) => client.workspaces[":id"].suspend.$post({ param: { id }, json }, options));
}

export function unsuspendAdminWorkspace(context: AdminSuspensionWrite, id: string, json: AdminSuspensionCommand) {
  return write(context, (client, options) => client.workspaces[":id"].unsuspend.$post({ param: { id }, json }, options));
}

export function suspendAdminUser(context: AdminSuspensionWrite, id: string, json: AdminUserSuspendCommand) {
  return write(context, (client, options) => client.users[":id"].suspend.$post({ param: { id }, json }, options));
}

export function unsuspendAdminUser(context: AdminSuspensionWrite, id: string, json: AdminSuspensionCommand) {
  return write(context, (client, options) => client.users[":id"].unsuspend.$post({ param: { id }, json }, options));
}
