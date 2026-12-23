import type { MetricsRoutes } from "@narriflow/api/types/admin-metrics";
import type { AdminMetricWindow, AdminSeriesRange } from "@narriflow/validators/admin/metrics";
import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import type { ApiTransport, IdentityScope } from "../core";
import { createRpcClient } from "../rpc";
import { adminKey } from ".";

/** The API keeps each answer this long, so asking sooner changes nothing. */
const STALE_MS = 60_000;

function metricsClient(transport: ApiTransport, scope: IdentityScope) {
  return createRpcClient<MetricsRoutes>(transport.identity(scope)).admin.metrics;
}

export function adminMetricsOverviewOptions(transport: ApiTransport, scope: IdentityScope, window: AdminMetricWindow) {
  const client = metricsClient(transport, scope);
  return queryOptions({
    queryKey: adminKey(scope, "metrics", "detail", { part: "overview", window }),
    queryFn: async ({ signal }) => {
      const response = await client.$get({ query: { window } }, { init: { signal } });
      return response.json();
    },
    staleTime: STALE_MS,
    placeholderData: keepPreviousData,
  });
}

export function adminMetricsSeriesOptions(transport: ApiTransport, scope: IdentityScope, range: AdminSeriesRange) {
  const client = metricsClient(transport, scope);
  return queryOptions({
    queryKey: adminKey(scope, "metrics", "detail", { part: "series", range }),
    queryFn: async ({ signal }) => {
      const response = await client.series.$get({ query: { range } }, { init: { signal } });
      return response.json();
    },
    staleTime: STALE_MS,
    placeholderData: keepPreviousData,
  });
}

export function adminAttentionOptions(transport: ApiTransport, scope: IdentityScope) {
  const client = metricsClient(transport, scope);
  return queryOptions({
    queryKey: adminKey(scope, "metrics", "list", { part: "attention" }),
    queryFn: async ({ signal }) => {
      const response = await client.attention.$get({}, { init: { signal } });
      return response.json();
    },
    staleTime: STALE_MS,
  });
}

export function adminWorkspaceCostOptions(transport: ApiTransport, scope: IdentityScope, id: string) {
  const client = metricsClient(transport, scope);
  return queryOptions({
    queryKey: adminKey(scope, "metrics", "detail", { part: "workspace", id }),
    queryFn: async ({ signal }) => {
      const response = await client.workspaces[":id"].$get({ param: { id } }, { init: { signal } });
      return response.json();
    },
    staleTime: STALE_MS,
  });
}
