import type { JobsRoutes } from "@narriflow/api/types/admin-jobs";
import type {
  AdminJobAction,
  AdminJobKind,
  AdminJobsListQuery,
  AdminWorkspaceProjectsQuery,
} from "@narriflow/validators/admin/jobs";
import { adminSearchParams } from "@narriflow/validators/admin/list";
import type { QueryClient } from "@tanstack/query-core";
import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import { type ApiTransport, IDEMPOTENCY_KEY_HEADER, type IdentityScope } from "../core";
import { createRpcClient } from "../rpc";
import { adminKey, invalidateAdmin } from ".";

function jobsClient(transport: ApiTransport, scope: IdentityScope) {
  return createRpcClient<JobsRoutes>(transport.identity(scope)).admin.jobs;
}

export function adminJobListOptions(
  transport: ApiTransport,
  scope: IdentityScope,
  kind: AdminJobKind,
  query: AdminJobsListQuery,
) {
  const client = jobsClient(transport, scope);
  return queryOptions({
    queryKey: adminKey(scope, "jobs", "list", { ...query, kind }),
    queryFn: async ({ signal }) => {
      // The five routes answer the same page; the kind only picks the path.
      const response = await client[kind].$get({ query: adminSearchParams({ ...query }) }, { init: { signal } });
      return response.json();
    },
    placeholderData: keepPreviousData,
  });
}

export function adminJobOptions(transport: ApiTransport, scope: IdentityScope, kind: AdminJobKind, id: string) {
  const client = jobsClient(transport, scope);
  return queryOptions({
    queryKey: adminKey(scope, "jobs", "detail", { kind, id }),
    queryFn: async ({ signal }) => {
      const response = await client[":kind"][":id"].$get({ param: { kind, id } }, { init: { signal } });
      return response.json();
    },
  });
}

export function adminJobAttentionOptions(transport: ApiTransport, scope: IdentityScope) {
  const client = jobsClient(transport, scope);
  return queryOptions({
    queryKey: adminKey(scope, "jobs", "detail", { part: "attention" }),
    queryFn: async ({ signal }) => {
      const response = await client.attention.$get({}, { init: { signal } });
      return response.json();
    },
  });
}

export function adminWorkspaceProjectsOptions(
  transport: ApiTransport,
  scope: IdentityScope,
  workspaceId: string,
  query: AdminWorkspaceProjectsQuery,
) {
  const client = jobsClient(transport, scope);
  return queryOptions({
    queryKey: adminKey(scope, "jobs", "list", { ...query, projectsOf: workspaceId }),
    queryFn: async ({ signal }) => {
      const response = await client.workspaces[":id"].projects.$get(
        { param: { id: workspaceId }, query: adminSearchParams(query) },
        { init: { signal } },
      );
      return response.json();
    },
    placeholderData: keepPreviousData,
  });
}

/** A retry of an import or an export, or one of the three ways to act on a post. */
export async function runAdminJobAction(
  transport: ApiTransport,
  queryClient: QueryClient,
  scope: IdentityScope,
  job: { kind: AdminJobKind; id: string },
  action: AdminJobAction,
  command: { reason: string; idempotencyKey: string },
) {
  const client = jobsClient(transport, scope);
  const request = { param: { id: job.id }, json: { reason: command.reason } };
  const options = { headers: { [IDEMPOTENCY_KEY_HEADER]: command.idempotencyKey } };
  try {
    const response = await (() => {
      if (job.kind === "imports") return client.imports[":id"].retry.$post(request, options);
      if (job.kind === "exports") return client.exports[":id"].retry.$post(request, options);
      if (job.kind !== "posts") throw new Error(`${job.kind} cannot be retried`);
      if (action === "retry") return client.posts[":id"].retry.$post(request, options);
      if (action === "recheck") return client.posts[":id"].recheck.$post(request, options);
      // The dialog asks for this acknowledgement before it can be sent.
      return client.posts[":id"]["publish-again"].$post(
        { ...request, json: { reason: command.reason, duplicateRiskAcknowledged: true } },
        options,
      );
    })();
    return await response.json();
  } finally {
    // Also after a failure: the service may have accepted it before the answer was lost.
    await invalidateAdmin(queryClient, scope, "jobs", "audit", "workspaces");
  }
}
