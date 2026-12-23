import type { PlansRoutes } from "@narriflow/api/types/admin-plans";
import { adminSearchParams } from "@narriflow/validators/admin/list";
import type { AdminPlanGrantsQuery, AdminPlanOverridesQuery } from "@narriflow/validators/admin/plans";
import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import type { ApiTransport, IdentityScope } from "../core";
import { createRpcClient } from "../rpc";
import { adminKey } from ".";

function plansClient(transport: ApiTransport, scope: IdentityScope) {
  return createRpcClient<PlansRoutes>(transport.identity(scope)).admin.plans;
}

export function adminPlanFactsOptions(transport: ApiTransport, scope: IdentityScope) {
  const client = plansClient(transport, scope);
  return queryOptions({
    queryKey: adminKey(scope, "plans", "detail", { part: "facts" }),
    queryFn: async ({ signal }) => {
      const response = await client.facts.$get({}, { init: { signal } });
      return response.json();
    },
  });
}

export function adminPlanGrantsOptions(transport: ApiTransport, scope: IdentityScope, query: AdminPlanGrantsQuery) {
  const client = plansClient(transport, scope);
  return queryOptions({
    queryKey: adminKey(scope, "plans", "list", { part: "grants", query }),
    queryFn: async ({ signal }) => {
      const response = await client.grants.$get({ query: adminSearchParams(query) }, { init: { signal } });
      return response.json();
    },
    placeholderData: keepPreviousData,
  });
}

export function adminPlanOverridesOptions(transport: ApiTransport, scope: IdentityScope, query: AdminPlanOverridesQuery) {
  const client = plansClient(transport, scope);
  return queryOptions({
    queryKey: adminKey(scope, "plans", "list", { part: "overrides", query }),
    queryFn: async ({ signal }) => {
      const response = await client.overrides.$get({ query: adminSearchParams(query) }, { init: { signal } });
      return response.json();
    },
    placeholderData: keepPreviousData,
  });
}
