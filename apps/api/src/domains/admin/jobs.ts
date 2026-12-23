import type { AdminActions } from "@narriflow/services/admin/admin-action-runtime";
import type { AdminJobActions, RetryableJobKind } from "@narriflow/services/admin/job-actions";
import type { readAdminJobHistory } from "@narriflow/services/admin/job-history";
import type {
  listAdminJobs,
  listAdminWorkspaceProjects,
  readAdminJob,
  readAdminJobAttention,
} from "@narriflow/services/admin/jobs";
import {
  type AdminJobAction,
  adminJobCommandSchema,
  adminJobHistoryQuery,
  adminJobKindSchema,
  adminJobListQueries,
  adminJobPublishAgainSchema,
  adminWorkspaceProjectsQuery,
} from "@narriflow/validators/admin/jobs";
import type { Context } from "hono";
import { z } from "zod";
import { adminActionRequest } from "../../http/admin";
import { createRouteApp } from "../../http/admission";
import type { ApiEnv } from "../../http/env";
import { validate } from "../../http/route";
import type { AdmissionTable } from "../platform/admission-table";
import { uuidParams } from "../platform/params";
import { found } from "./found";
import type { MetricsCache } from "./metrics-cache";

const read = { kind: "staff", permission: "platform.read" } as const;
const retry = <const Action extends string>(audit: Action) =>
  ({ kind: "staff", permission: "jobs.retry", audit }) as const;

export const jobsAdmission = {
  "GET /admin/jobs/attention": read,
  "GET /admin/jobs/imports": read,
  "GET /admin/jobs/runs": read,
  "GET /admin/jobs/renders": read,
  "GET /admin/jobs/exports": read,
  "GET /admin/jobs/posts": read,
  "GET /admin/jobs/:kind/history": read,
  "GET /admin/jobs/:kind/:id": read,
  "GET /admin/jobs/workspaces/:id/projects": read,
  "POST /admin/jobs/imports/:id/retry": retry("job.import.retry"),
  "POST /admin/jobs/exports/:id/retry": retry("job.export.retry"),
  "POST /admin/jobs/posts/:id/retry": retry("job.post.retry"),
  "POST /admin/jobs/posts/:id/recheck": retry("job.post.recheck"),
  "POST /admin/jobs/posts/:id/publish-again": retry("job.post.publish_again"),
} as const satisfies AdmissionTable;

/** Services the jobs routes call. `jobs-runtime.ts` supplies the production instances. */
export interface JobsRouteDeps {
  jobs: {
    list: typeof listAdminJobs;
    read: typeof readAdminJob;
    attention: typeof readAdminJobAttention;
    projects: typeof listAdminWorkspaceProjects;
    history: typeof readAdminJobHistory;
  };
  actions: AdminJobActions;
  adminActions: Pick<AdminActions, "provider">;
  cached: MetricsCache;
}

const jobParams = validate("param", z.object({ kind: adminJobKindSchema, id: z.uuid() }));

export function createJobsRoutes({ jobs, actions, adminActions, cached }: JobsRouteDeps) {
  /** The services open their own transactions, so this is a provider action: it can be run again. */
  async function act(
    c: Context<ApiEnv>,
    kind: RetryableJobKind,
    action: AdminJobAction,
    id: string,
    input: { reason: string },
  ) {
    const target = found(await actions.find(kind, id));
    return adminActions.provider(
      adminActionRequest(c, {
        target: { type: "job", id, workspaceId: target.workspaceId },
        input,
        reason: input.reason,
      }),
      async (auditEventId) => ({ result: await actions.run(target, action, auditEventId) }),
    );
  }

  return createRouteApp(jobsAdmission)
    .get("/admin/jobs/attention", async (c) => c.json(await cached("jobs-attention", () => jobs.attention())))
    .get("/admin/jobs/imports", validate("query", adminJobListQueries.imports), async (c) =>
      c.json(await jobs.list("imports", c.req.valid("query"))),
    )
    .get("/admin/jobs/runs", validate("query", adminJobListQueries.runs), async (c) =>
      c.json(await jobs.list("runs", c.req.valid("query"))),
    )
    .get("/admin/jobs/renders", validate("query", adminJobListQueries.renders), async (c) =>
      c.json(await jobs.list("renders", c.req.valid("query"))),
    )
    .get("/admin/jobs/exports", validate("query", adminJobListQueries.exports), async (c) =>
      c.json(await jobs.list("exports", c.req.valid("query"))),
    )
    .get("/admin/jobs/posts", validate("query", adminJobListQueries.posts), async (c) =>
      c.json(await jobs.list("posts", c.req.valid("query"))),
    )
    .get(
      "/admin/jobs/workspaces/:id/projects",
      uuidParams("id"),
      validate("query", adminWorkspaceProjectsQuery),
      async (c) => c.json(await jobs.projects(c.req.valid("param").id, c.req.valid("query"))),
    )
    // Before `:kind/:id`, which would read `history` as an ID.
    .get(
      "/admin/jobs/:kind/history",
      validate("param", z.object({ kind: adminJobKindSchema })),
      validate("query", adminJobHistoryQuery),
      async (c) => c.json(await jobs.history(c.req.valid("param").kind, c.req.valid("query").range)),
    )
    .get("/admin/jobs/:kind/:id", jobParams, async (c) => {
      const { kind, id } = c.req.valid("param");
      return c.json(found(await jobs.read(kind, id)));
    })
    .post("/admin/jobs/imports/:id/retry", uuidParams("id"), validate("json", adminJobCommandSchema), async (c) =>
      c.json(await act(c, "imports", "retry", c.req.valid("param").id, c.req.valid("json"))),
    )
    .post("/admin/jobs/exports/:id/retry", uuidParams("id"), validate("json", adminJobCommandSchema), async (c) =>
      c.json(await act(c, "exports", "retry", c.req.valid("param").id, c.req.valid("json"))),
    )
    .post("/admin/jobs/posts/:id/retry", uuidParams("id"), validate("json", adminJobCommandSchema), async (c) =>
      c.json(await act(c, "posts", "retry", c.req.valid("param").id, c.req.valid("json"))),
    )
    .post("/admin/jobs/posts/:id/recheck", uuidParams("id"), validate("json", adminJobCommandSchema), async (c) =>
      c.json(await act(c, "posts", "recheck", c.req.valid("param").id, c.req.valid("json"))),
    )
    .post(
      "/admin/jobs/posts/:id/publish-again",
      uuidParams("id"),
      validate("json", adminJobPublishAgainSchema),
      async (c) => c.json(await act(c, "posts", "publish_again", c.req.valid("param").id, c.req.valid("json"))),
    );
}

export type JobsRoutes = ReturnType<typeof createJobsRoutes>;
