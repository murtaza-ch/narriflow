import type { SupportSessionsRoutes } from "@narriflow/api/types/admin-support-sessions";
import { adminSearchParams } from "@narriflow/validators/admin/list";
import type {
  AdminEndSupportSessionCommand,
  AdminStartSupportSessionCommand,
  AdminSupportSessionsListQuery,
} from "@narriflow/validators/admin/support-sessions";
import { queryOptions } from "@tanstack/react-query";
import type { ApiTransport, BoundTransport, IdentityScope } from "../core";
import { createRpcClient } from "../rpc";
import { adminKey } from ".";
import { type AdminWrite, type AdminWriteRequest, adminWrite } from "./write";

function supportSessionsClient(transport: BoundTransport) {
  return createRpcClient<SupportSessionsRoutes>(transport).admin["support-sessions"];
}

export function adminSupportSessionsOptions(
  transport: ApiTransport,
  scope: IdentityScope,
  query: AdminSupportSessionsListQuery,
) {
  const client = supportSessionsClient(transport.identity(scope));
  return queryOptions({
    queryKey: adminKey(scope, "support-sessions", "list", query),
    queryFn: async ({ signal }) => {
      const response = await client.$get({ query: adminSearchParams(query) }, { init: { signal } });
      return response.json();
    },
  });
}

// A Workspace's and a user's activity list support sessions.
const write = <Result>(context: AdminWrite, send: (client: ReturnType<typeof supportSessionsClient>, request: AdminWriteRequest) => Promise<{ json(): Promise<Result> }>) =>
  adminWrite(context, ["support-sessions", "workspaces", "users"], (client, request) => send(supportSessionsClient(client), request));

/** The answer holds the token once. It is returned to the caller and never cached. */
export function startSupportSession(context: AdminWrite, json: AdminStartSupportSessionCommand) {
  return write(context, (client, options) => client.$post({ json }, options));
}

export function endAdminSupportSession(
  context: AdminWrite,
  id: string,
  json: AdminEndSupportSessionCommand,
) {
  return write(context, (client, options) => client[":id"].end.$post({ param: { id }, json }, options));
}
