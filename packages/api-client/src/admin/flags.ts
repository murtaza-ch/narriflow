import type { FlagsRoutes } from "@narriflow/api/types/admin-flags";
import type { AdminFlagReset, AdminFlagsListQuery, AdminFlagUpdate } from "@narriflow/validators/admin/flags";
import { adminSearchParams } from "@narriflow/validators/admin/list";
import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import type { ApiTransport, BoundTransport, IdentityScope } from "../core";
import { createRpcClient } from "../rpc";
import { adminKey } from ".";
import { type AdminWrite, type AdminWriteRequest, adminWrite } from "./write";

function flagsClient(transport: BoundTransport) {
  return createRpcClient<FlagsRoutes>(transport).admin.flags;
}

export function adminFlagListOptions(transport: ApiTransport, scope: IdentityScope, query: AdminFlagsListQuery) {
  const client = flagsClient(transport.identity(scope));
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
  const client = flagsClient(transport.identity(scope));
  return queryOptions({
    queryKey: adminKey(scope, "flags", "detail", { part: "audience" }),
    queryFn: async ({ signal }) => {
      const response = await client.audience.$get({}, { init: { signal } });
      return response.json();
    },
  });
}

const write = <Result>(context: AdminWrite, send: (client: ReturnType<typeof flagsClient>, request: AdminWriteRequest) => Promise<{ json(): Promise<Result> }>) =>
  adminWrite(context, ["flags"], (client, request) => send(flagsClient(client), request));

export function setAdminFlag(context: AdminWrite, key: string, json: AdminFlagUpdate) {
  return write(context, (client, options) => client[":key"].$put({ param: { key }, json }, options));
}

export function resetAdminFlag(context: AdminWrite, key: string, json: AdminFlagReset) {
  return write(context, (client, options) => client[":key"].reset.$post({ param: { key }, json }, options));
}
