import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { buildTimeline, formatTimeline, logFilters, PROJECT_SUBJECT_SOURCES, TIMELINE_QUERIES, wakeCategory, type TimelineRows } from "./job-timeline";

const repo = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");

test("the timeline's subjects cover every kind Project retention inventories, and only real kinds", () => {
  const retention = repo("packages/services/src/project-retention-execution.ts");
  const inventory = /function projectSubjects[\s\S]*?\)`;\n\}/.exec(retention)?.[0] ?? "";
  const retained = [...inventory.matchAll(/SELECT '([a-z_]+)'/g)].map((match) => match[1]);
  expect(retained.length).toBeGreaterThanOrEqual(10);
  for (const kind of retained) expect(Object.keys(PROJECT_SUBJECT_SOURCES)).toContain(kind);
  const validators = repo("packages/validators/src/execution.ts");
  const kinds = /executionSubjectKindSchema = z\.enum\(\[([\s\S]*?)\]\)/.exec(validators)?.[1] ?? "";
  for (const kind of Object.keys(PROJECT_SUBJECT_SOURCES)) expect(kinds).toContain(`"${kind}"`);
  for (const kind of ["social_publication", "generated_media", "workspace_event"]) expect(PROJECT_SUBJECT_SOURCES).toHaveProperty(kind);
  for (const sql of Object.values(PROJECT_SUBJECT_SOURCES)) expect(sql).toMatch(/^SELECT /);
});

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

const emptyRows = (): TimelineRows => ({ workflowEvents: [], workspaceEvents: [], dispatches: [], attempts: [], renderGroups: [], clipRenders: [] });

test("a wake kind prints only its fixed prefix, never the attempt token in a transcription wake", () => {
  const token = crypto.randomUUID().replaceAll("-", "");
  const at = new Date(Date.UTC(2026, 11, 20, 12));
  const dispatch = (id: string, wakeKind: string) => ({ id, kind: "import_pipeline", subjectKind: "workflow_run", subjectId: crypto.randomUUID(), wakeKind,
    deadlineKind: null, deliveryAttempts: 1, errorCode: null, createdAt: at, acknowledgedAt: null, deadLetteredAt: null });
  const output = formatTimeline(buildTimeline({ ...emptyRows(), dispatches: [dispatch("d1", `cap_${token}`), dispatch("d2", `stt_${token}`)] })).join("\n");
  expect(output).toContain("wake=cap");
  expect(output).toContain("wake=stt");
  expect(output).not.toContain(token);
  expect(output).not.toMatch(/[0-9a-f]{32}/);
  expect(wakeCategory("hourly_deadline.172800000")).toBe("hourly");
  expect(wakeCategory("audio_ready")).toBe("audio");
  expect(wakeCategory("1234_x")).toBe("other");
});
