import { describe, expect, test } from "bun:test";
import { adminJobListQueries } from "@narriflow/validators/admin/jobs";
import { ExpectedDomainFailureError } from "../expected-domain-failure";
import { createAdminJobActions, type JobTarget, SUPPORT_REASON } from "./job-actions";
import {
  exportRetryable,
  importRetryable,
  isStuck,
  jobErrorCode,
  jobFilters,
  jobSearch,
  jobWindow,
  stuckWhere,
} from "./job-rules";
import { postActions } from "./jobs";

const NOW = new Date("2026-12-22T12:00:00.000Z");
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);
const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";

const project = (status = "active", more: Record<string, unknown> = {}) =>
  ({ purgeStartedAt: null, expiresAt: null, workspace: { status }, ingestStatus: "failed", ...more }) as never;

describe("jobErrorCode", () => {
  test("keeps only the code, never the message behind it", () => {
    expect(jobErrorCode("youtube_unavailable: https://youtu.be/abc is private")).toBe("youtube_unavailable");
    expect(jobErrorCode("MCP_CANCELLED")).toBe("MCP_CANCELLED");
    expect(jobErrorCode("Could not open /tmp/holiday.mp4")).toBe("unreadable_error");
    expect(jobErrorCode("https://example.com/video")).toBe("https");
    expect(jobErrorCode(null)).toBeNull();
  });
});

describe("stuck", () => {
  test("is unfinished work unchanged for more than 30 minutes", () => {
    expect(isStuck("imports", { status: "running", updatedAt: ago(31) }, NOW)).toBe(true);
    expect(isStuck("imports", { status: "running", updatedAt: ago(29) }, NOW)).toBe(false);
    expect(isStuck("imports", { status: "failed", updatedAt: ago(500) }, NOW)).toBe(false);
    expect(isStuck("runs", { status: "waiting", updatedAt: ago(31) }, NOW)).toBe(true);
    expect(isStuck("exports", { status: "partial_ready", updatedAt: ago(31) }, NOW)).toBe(false);
  });

  test("a scheduled post is stuck only once its time has passed", () => {
    const post = { status: "scheduled", updatedAt: ago(600) };
    expect(isStuck("posts", { ...post, scheduledFor: ago(-60) }, NOW)).toBe(false);
    expect(isStuck("posts", { ...post, scheduledFor: ago(60) }, NOW)).toBe(true);
    expect(isStuck("posts", { status: "needs_attention", updatedAt: ago(600) }, NOW)).toBe(false);
  });

  test("the filter states the same rule", () => {
    expect(stuckWhere("renders", NOW)).toEqual({ updatedAt: { lt: ago(30) }, status: { in: ["queued", "running"] } });
    expect(stuckWhere("posts", NOW)).toMatchObject({
      updatedAt: { lt: ago(30) },
      OR: [{ status: { in: expect.any(Array) } }, { status: "scheduled", scheduledFor: { not: null, lt: ago(30) } }],
    });
  });
});

describe("list filters", () => {
  const sevenDays = { updatedAt: { gte: new Date("2026-12-16T00:00:00.000Z") } };

  test("a list reads the last 7 days unless the query is already narrow", () => {
    const query = adminJobListQueries.runs.parse({});
    expect(jobWindow(query, NOW)).toEqual(sevenDays);
    expect(jobWindow(adminJobListQueries.runs.parse({ q: "stt_failed" }), NOW)).toEqual(sevenDays);
    expect(jobWindow(adminJobListQueries.runs.parse({ q: ID }), NOW)).toBeNull();
    expect(jobWindow(adminJobListQueries.runs.parse({ stuck: "true" }), NOW)).toBeNull();
    expect(jobWindow(adminJobListQueries.imports.parse({ needsRefund: "true" }), NOW)).toBeNull();
    expect(jobWindow(adminJobListQueries.runs.parse({ updated: "30d", stuck: "true" }), NOW)).not.toBeNull();
  });

  test("renders reach their Project through the run", () => {
    expect(jobFilters("renders", adminJobListQueries.renders.parse({ workspaceId: ID, updated: "today" }), NOW)).toEqual([
      { updatedAt: { gte: new Date("2026-12-22T00:00:00.000Z") } },
      { workflowRun: { project: { workspaceId: ID } } },
    ]);
  });

  test("an ID is matched on the one column it belongs to", () => {
    expect(jobSearch("runs", ID, "job")).toEqual({ id: ID });
    expect(jobSearch("runs", ID, "project")).toEqual({ projectId: ID });
    expect(jobSearch("runs", ID, "workspace")).toEqual({ project: { workspaceId: ID } });
    expect(jobSearch("renders", ID, "project")).toEqual({ workflowRun: { projectId: ID } });
  });

  test("an import error code is matched in the stored message or on its Project", () => {
    expect(jobSearch("imports", "youtube_unavailable", "job")).toEqual({
      OR: [
        { lastError: "youtube_unavailable" },
        { lastError: { startsWith: "youtube_unavailable:" } },
        { status: "failed", project: { ingestErrorCode: "youtube_unavailable" } },
      ],
    });
  });

  test("status and type go to each table's own columns", () => {
    const query = adminJobListQueries.imports.parse({ status: "failed", type: "link_import", updated: "today" });
    expect(jobFilters("imports", query, NOW).slice(1)).toEqual([
      { status: { in: ["failed"] } },
      { jobType: { in: ["link_import"] } },
    ]);
  });
});

describe("what can be retried", () => {
  const job = { id: "job-2", jobType: "link_import", project: project() };
  const attempts = { latestId: "job-2", count: 2 };

  test("an import: only the latest job of a failed Project, within the manual limit", () => {
    expect(importRetryable(job, attempts, NOW)).toBe(true);
    expect(importRetryable({ ...job, id: "job-1" }, attempts, NOW)).toBe(false);
    expect(importRetryable(job, { ...attempts, count: 5 }, NOW)).toBe(false);
    expect(importRetryable({ ...job, jobType: "drive_import" }, attempts, NOW)).toBe(false);
    expect(importRetryable({ ...job, project: project("active", { ingestStatus: "queued" }) }, attempts, NOW)).toBe(false);
  });

  test("nothing in a Workspace that cannot run work, or on an expired Project", () => {
    for (const status of ["suspended", "restricted", "pending_payment", "closed"]) {
      expect(importRetryable({ ...job, project: project(status) }, attempts, NOW)).toBe(false);
      expect(exportRetryable({ status: "failed", project: project(status) }, NOW)).toBe(false);
    }
    expect(exportRetryable({ status: "failed", project: project("active", { expiresAt: ago(1) }) }, NOW)).toBe(false);
  });

  test("an export with failed outputs", () => {
    expect(exportRetryable({ status: "failed", project: project() }, NOW)).toBe(true);
    expect(exportRetryable({ status: "partial_ready", project: project() }, NOW)).toBe(true);
    expect(exportRetryable({ status: "rendering", project: project() }, NOW)).toBe(false);
  });

  test("a post: what the publishing service offers its owner", () => {
    const post = {
      status: "failed",
      errorCode: "publication_failed",
      updatedAt: ago(5),
      socialAccount: { status: "active", updatedAt: ago(60) },
      project: project(),
    };
    expect(postActions(post, NOW)).toEqual(["retry"]);
    expect(postActions({ ...post, status: "needs_attention" }, NOW)).toEqual(["recheck", "publish_again"]);
    expect(postActions({ ...post, errorCode: "publication_frozen_media_missing" }, NOW)).toEqual([]);
    expect(postActions({ ...post, socialAccount: { status: "expired", updatedAt: ago(60) } }, NOW)).toEqual([]);
    expect(postActions({ ...post, project: project("suspended") }, NOW)).toEqual([]);
    expect(postActions({ ...post, status: "posted" }, NOW)).toEqual([]);
  });
});

describe("admin job actions", () => {
  const target: JobTarget = {
    kind: "posts",
    id: "post-1",
    projectId: "project-1",
    workspaceId: "workspace-1",
    ownerUserId: "owner-1",
    clipId: null,
    dubId: null,
  };

  function build(overrides: { fail?: Error } = {}) {
    const calls: Array<[string, unknown]> = [];
    const record =
      (name: string, answer: unknown) =>
      async (...args: unknown[]) => {
        calls.push([name, args.length === 1 ? args[0] : args]);
        if (overrides.fail) throw overrides.fail;
        return answer;
      };
    const actions = createAdminJobActions({
      find: async () => target,
      ingest: () => ({ retry: record("ingest", { queuedJobId: "job-9", attemptsUsed: 2, maxAttempts: 5 }) }) as never,
      exports: { retryFailed: record("export", {}), retryDubExport: record("dub", undefined) } as never,
      publications: {
        retryFailed: record("retry", { status: "scheduled" }),
        recheck: record("recheck", { status: "reconciling" }),
        publishAgain: record("publishAgain", { status: "scheduled" }),
      } as never,
    });
    return { actions, calls };
  }

  test("a retry runs as the Workspace owner, on the attempt that was shown", async () => {
    const { actions, calls } = build();
    await actions.run({ ...target, kind: "imports" }, "retry", "audit-1");
    await actions.run({ ...target, kind: "exports", clipId: "clip-1" }, "retry", "audit-2");
    await actions.run({ ...target, kind: "exports", clipId: "clip-1", dubId: "dub-1" }, "retry", "audit-3");
    const scope = { workspaceId: "workspace-1", actorUserId: "owner-1" };
    expect(calls).toEqual([
      ["ingest", { projectId: "project-1", ...scope, expectedJobId: "post-1", attemptId: "audit-1" }],
      ["export", [scope, "project-1", "clip-1", "post-1"]],
      ["dub", [scope, "project-1", "clip-1", "post-1"]],
    ]);
  });

  test("post commands are keyed by the audit event and carry no staff wording", async () => {
    const { actions, calls } = build();
    await actions.run(target, "retry", "audit-1");
    await actions.run(target, "recheck", "audit-2");
    await actions.run(target, "publish_again", "audit-3");
    expect(calls.map(([name]) => name)).toEqual(["retry", "recheck", "publishAgain"]);
    expect(calls[0]?.[1]).toMatchObject({ actorUserId: "owner-1", mutation: { clientIdempotencyKey: "admin:audit-1" } });
    expect(calls[1]?.[1]).toMatchObject({ reason: SUPPORT_REASON });
    expect(calls[2]?.[1]).toMatchObject({ reason: SUPPORT_REASON, duplicateRiskAcknowledged: true });
  });

  test("an action the kind does not support reaches no service", async () => {
    const { actions, calls } = build();
    await expect(actions.run({ ...target, kind: "imports" }, "publish_again", "a")).rejects.toMatchObject({
      code: "job_action_unsupported",
    });
    expect(calls).toEqual([]);
  });

  test("an owner's refused access is explained as the Workspace's state", async () => {
    const denied = new ExpectedDomainFailureError({
      code: "workspace_access_denied",
      kind: "forbidden",
      message: "You do not have access to this Workspace",
    });
    await expect(build({ fail: denied }).actions.run(target, "retry", "a")).rejects.toMatchObject({
      code: "workspace_cannot_run_jobs",
    });
  });
});
