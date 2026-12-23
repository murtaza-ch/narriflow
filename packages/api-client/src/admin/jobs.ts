import type { JobsRoutes } from "@narriflow/api/types/admin-jobs";
import type {
  AdminJobAction,
  AdminJobHistoryRange,
  AdminJobKind,
  AdminJobsListQuery,
  AdminWorkspaceProjectsQuery,
} from "@narriflow/validators/admin/jobs";
import { adminSearchParams } from "@narriflow/validators/admin/list";
import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import type { ApiTransport, BoundTransport, IdentityScope } from "../core";
import { createRpcClient } from "../rpc";
import { adminKey } from ".";
import { type AdminWrite, adminWrite } from "./write";

function jobsClient(transport: BoundTransport) {
  return createRpcClient<JobsRoutes>(transport).admin.jobs;
}

export function adminJobListOptions(
  transport: ApiTransport,
  scope: IdentityScope,
  kind: AdminJobKind,
  query: AdminJobsListQuery,
) {
  const client = jobsClient(transport.identity(scope));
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
  const client = jobsClient(transport.identity(scope));
  return queryOptions({
    queryKey: adminKey(scope, "jobs", "detail", { kind, id }),
    queryFn: async ({ signal }) => {
      const response = await client[":kind"][":id"].$get({ param: { kind, id } }, { init: { signal } });
      return response.json();
    },
  });
}

export function adminJobAttentionOptions(transport: ApiTransport, scope: IdentityScope) {
  const client = jobsClient(transport.identity(scope));
  return queryOptions({
    queryKey: adminKey(scope, "jobs", "detail", { part: "attention" }),
    queryFn: async ({ signal }) => {
      const response = await client.attention.$get({}, { init: { signal } });
      return response.json();
    },
  });
}

export function adminJobHistoryOptions(
  transport: ApiTransport,
  scope: IdentityScope,
  kind: AdminJobKind,
  range: AdminJobHistoryRange,
) {
  const client = jobsClient(transport.identity(scope));
  return queryOptions({
    queryKey: adminKey(scope, "jobs", "detail", { part: "history", kind, range }),
    queryFn: async ({ signal }) => {
      const response = await client[":kind"].history.$get({ param: { kind }, query: { range } }, { init: { signal } });
      return response.json();
    },
    placeholderData: keepPreviousData,
  });
}

export function adminWorkspaceProjectsOptions(
  transport: ApiTransport,
  scope: IdentityScope,
  workspaceId: string,
  query: AdminWorkspaceProjectsQuery,
) {
  const client = jobsClient(transport.identity(scope));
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
export function runAdminJobAction(
  context: AdminWrite,
  job: { kind: AdminJobKind; id: string },
  action: AdminJobAction,
  reason: string,
) {
  const request = { param: { id: job.id }, json: { reason } };
  // A retried import reserves credits again, and every list of failures moves.
  return adminWrite(context, ["jobs", "workspaces", "users", "credits", "metrics"], (bound, options) => {
    const client = jobsClient(bound);
    if (job.kind === "imports") return client.imports[":id"].retry.$post(request, options);
    if (job.kind === "exports") return client.exports[":id"].retry.$post(request, options);
    if (job.kind !== "posts") throw new Error(`${job.kind} cannot be retried`);
    if (action === "retry") return client.posts[":id"].retry.$post(request, options);
    if (action === "recheck") return client.posts[":id"].recheck.$post(request, options);
    // The dialog asks for this acknowledgement before it can be sent.
    return client.posts[":id"]["publish-again"].$post(
      { ...request, json: { reason, duplicateRiskAcknowledged: true } },
      options,
    );
  });
}
