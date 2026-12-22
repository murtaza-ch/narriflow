import type { AuditRoutes } from "@narriflow/api/types/admin-audit";
import type { AdminAuditListQuery } from "@narriflow/validators/admin/audit";
import { adminSearchParams } from "@narriflow/validators/admin/list";
import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import type { ApiTransport, IdentityScope } from "../core";
import { createRpcClient } from "../rpc";
import { adminKey } from ".";

function auditClient(transport: ApiTransport, scope: IdentityScope) {
  return createRpcClient<AuditRoutes>(transport.identity(scope)).admin.audit;
}

export function adminAuditListOptions(transport: ApiTransport, scope: IdentityScope, query: AdminAuditListQuery) {
  const client = auditClient(transport, scope);
  return queryOptions({
    queryKey: adminKey(scope, "audit", "list", query),
    queryFn: async ({ signal }) => {
      const response = await client.$get({ query: adminSearchParams(query) }, { init: { signal } });
      return response.json();
    },
    placeholderData: keepPreviousData,
  });
}

export function adminAuditEventOptions(transport: ApiTransport, scope: IdentityScope, id: string) {
  const client = auditClient(transport, scope);
  return queryOptions({
    queryKey: adminKey(scope, "audit", "detail", { id }),
    queryFn: async ({ signal }) => {
      const response = await client[":id"].$get({ param: { id } }, { init: { signal } });
      return response.json();
    },
  });
}

/** The actions and staff the log holds, for its filters. */
export function adminAuditFacetsOptions(transport: ApiTransport, scope: IdentityScope) {
  const client = auditClient(transport, scope);
  return queryOptions({
    queryKey: adminKey(scope, "audit", "detail", { part: "facets" }),
    queryFn: async ({ signal }) => {
      const response = await client.facets.$get({}, { init: { signal } });
      return response.json();
    },
  });
}
