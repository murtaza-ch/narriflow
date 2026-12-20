import { expect, test } from "bun:test";
import { buildTimeline, formatTimeline, logFilters, TIMELINE_QUERIES } from "./job-timeline";

test("every timeline query is a SELECT", () => {
  for (const sql of Object.values(TIMELINE_QUERIES)) {
    expect(sql.trim()).toMatch(/^(SELECT|WITH)\b/);
    expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|MERGE|TRUNCATE|ALTER|DROP|CREATE|GRANT|FOR UPDATE|FOR SHARE)\b/i);
    expect(sql).not.toContain("attemptToken");
  }
});

test("rows from every table come out in time order, with the log filters for their dispatches", () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 20, 12, minute));
  const entries = buildTimeline({
    workflowEvents: [{ id: "we-1", seq: 1, stage: "render", status: "failed", progress: 80, errorCode: "render_failed", emittedAt: at(9) }],
    workspaceEvents: [{ id: "ws-1", seq: "4", type: "operation.finished", occurredAt: at(10) }],
    dispatches: [{ id: "d1000000", kind: "render_run", subjectKind: "render_group", subjectId: "g1000000", wakeKind: null, deadlineKind: null,
      deliveryAttempts: 1, errorCode: null, createdAt: at(1), acknowledgedAt: at(2), deadLetteredAt: null }],
    attempts: [{ dispatchId: "d1000000", functionName: "clip_render", status: "failed", failureCode: "ffmpeg_failed",
      createdAt: at(3), processStartedAt: at(4), finishedAt: at(7), revokedAt: null }],
    renderGroups: [{ id: "g1000000", clipId: "c1000000", status: "failed", errorCode: "ffmpeg_failed", chargedAttemptCount: 1, createdAt: at(0), settledAt: at(8) }],
    clipRenders: [{ id: "r1000000", clipId: "c1000000", aspectRatio: "r9x16", status: "failed", errorCode: "ffmpeg_failed", createdAt: at(0), startedAt: at(5), completedAt: at(6) }],
  });
  expect(entries.map((entry) => `${entry.at.getUTCMinutes()} ${entry.source}`)).toEqual([
    "0 ClipRender", "0 RenderGroup", "1 ExecutionDispatch", "2 ExecutionDispatch", "3 ExecutionAttempt", "4 ExecutionAttempt",
    "5 ClipRender", "6 ClipRender", "7 ExecutionAttempt", "8 RenderGroup", "9 WorkflowEvent", "10 WorkspaceEvent",
  ]);
  expect(formatTimeline(entries)[8]).toBe("2026-12-20T12:07:00.000Z  ExecutionAttempt   d1000000  finished clip_render for dispatch d1000000 status=failed failure=ffmpeg_failed");
  const filters = logFilters("p1", ["d1000000", "d1000000"]).join("\n");
  expect(filters).toContain('dispatchId IN ("d1000000")');
  expect(filters).toContain('projectId = "p1"');
});
