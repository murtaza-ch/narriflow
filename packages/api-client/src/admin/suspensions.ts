import type { SuspensionsRoutes } from "@narriflow/api/types/admin-suspensions";
import type { AdminSuspensionCommand, AdminUserSuspendCommand } from "@narriflow/validators/admin/suspensions";
import { createRpcClient } from "../rpc";
import { type AdminWrite, type AdminWriteRequest, adminWrite } from "./write";

type Client = ReturnType<typeof createRpcClient<SuspensionsRoutes>>["admin"];

// Running jobs end, unused credits are returned, and billing shows the status.
const write = <Result>(
  context: AdminWrite,
  send: (client: Client, request: AdminWriteRequest) => Promise<{ json(): Promise<Result> }>,
) =>
  adminWrite(
    context,
    ["suspensions", "workspaces", "users", "jobs", "credits", "subscriptions"],
    (client, request) => send(createRpcClient<SuspensionsRoutes>(client).admin, request),
  );

export function suspendAdminWorkspace(context: AdminWrite, id: string, json: AdminSuspensionCommand) {
  return write(context, (client, options) => client.workspaces[":id"].suspend.$post({ param: { id }, json }, options));
}

export function unsuspendAdminWorkspace(context: AdminWrite, id: string, json: AdminSuspensionCommand) {
  return write(context, (client, options) => client.workspaces[":id"].unsuspend.$post({ param: { id }, json }, options));
}

export function suspendAdminUser(context: AdminWrite, id: string, json: AdminUserSuspendCommand) {
  return write(context, (client, options) => client.users[":id"].suspend.$post({ param: { id }, json }, options));
}

export function unsuspendAdminUser(context: AdminWrite, id: string, json: AdminSuspensionCommand) {
  return write(context, (client, options) => client.users[":id"].unsuspend.$post({ param: { id }, json }, options));
}
