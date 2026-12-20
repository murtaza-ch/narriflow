#!/usr/bin/env bun
/**
 * Job timeline: everything Postgres recorded about one Project's work, in time order, then the log
 * filters that find the same work in Workers Logs and Modal. See docs/runbooks/job-timeline.md.
 *
 *   bun run job:timeline <projectId>
 *
 * Read-only: every query is a SELECT inside a `READ ONLY` transaction that always rolls back, so
 * Postgres refuses a write even if one were added here. Never prints an attempt token: an executor
 * presents it to take ownership. Dispatches and Workspace Events are kept 30 days, attempts 90.
 */
import pg from "pg";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Rows owned by the Project that a dispatch can name as its subject, keyed by subject kind. Each
 * selects one `id` column, given `runs` (the Project's Workflow Runs). It covers the retention
 * inventory (`project-retention-execution.ts`, `projectSubjects`) plus the kinds retention does not
 * purge: upload sessions, finishing, workflow events and the Project's Workspace Events.
 */
export const PROJECT_SUBJECT_SOURCES = {
  ingest_job: `SELECT "id" FROM "IngestJob" WHERE "projectId" = $1::uuid`,
  workflow_run: `SELECT "id" FROM runs`,
  render_group: `SELECT "id" FROM "RenderGroup" WHERE "workflowRunId" IN (SELECT "id" FROM runs)`,
  clip_preparation: `SELECT "id" FROM "ClipPreparation" WHERE "projectId" = $1::uuid`,
  clip_selection_window: `SELECT "id" FROM "ClipSelectionWindow" WHERE "projectId" = $1::uuid`,
  generated_media: `SELECT "id" FROM "GeneratedMediaJob" WHERE "projectId" = $1::uuid`,
  thumbnail_frame: `SELECT "id" FROM "ThumbnailFrameOperation" WHERE "projectId" = $1::uuid`,
  dubbing: `SELECT "id" FROM "ClipDub" WHERE "projectId" = $1::uuid`,
  social_publication: `SELECT "id" FROM "SocialPost" WHERE "projectId" = $1::uuid`,
  export_bundle: `SELECT bundle."id" FROM "ExportBundle" bundle JOIN "CampaignOperation" operation ON operation."id" = bundle."operationId" WHERE operation."projectId" = $1::uuid`,
  upload_session: `SELECT "id" FROM "UploadSession" WHERE "preallocatedProjectId" = $1::uuid`,
  generation_finishing: `SELECT "id" FROM "GenerationFinishing" WHERE "projectId" = $1::uuid`,
  workflow_event: `SELECT "id" FROM "WorkflowEvent" WHERE "projectId" = $1::uuid`,
  workspace_event: `SELECT event."id" FROM "WorkspaceEvent" event JOIN "Project" project ON project."workspaceId" = event."workspaceId"
    WHERE project."id" = $1::uuid AND event."subject"->>'projectId' = $1::uuid::text`,
} as const;

/** (kind, id) for every subject in `PROJECT_SUBJECT_SOURCES`. */
export const SUBJECTS_SQL = `
  WITH runs AS (SELECT "id" FROM "WorkflowRun" WHERE "projectId" = $1::uuid)
  ${Object.entries(PROJECT_SUBJECT_SOURCES).map(([kind, sql]) => `SELECT '${kind}'::text AS kind, source."id"::text AS id FROM (${sql}) source`).join("\n  UNION ALL ")}`;

/** Each query takes the Project id as $1. All are SELECTs; the test checks it. */
export const TIMELINE_QUERIES = {
  project: `SELECT "id", "workspaceId", "createdAt" FROM "Project" WHERE "id" = $1::uuid`,
  workflowEvents: `SELECT "id", "seq", "stage", "status", "progress", "errorCode", "eventType", "emittedAt"
    FROM "WorkflowEvent" WHERE "projectId" = $1::uuid`,
  workspaceEvents: `SELECT event."id", event."seq"::text AS "seq", event."type", event."occurredAt"
    FROM "WorkspaceEvent" event JOIN "Project" project ON project."workspaceId" = event."workspaceId"
    WHERE project."id" = $1::uuid AND event."subject"->>'projectId' = $1::uuid::text`,
  dispatches: `WITH subjects AS (${SUBJECTS_SQL})
    SELECT dispatch."id", dispatch."kind", dispatch."subjectKind", dispatch."subjectId", dispatch."wakeKind", dispatch."deadlineKind",
      dispatch."deliveryAttempts", dispatch."errorCode", dispatch."createdAt", dispatch."acknowledgedAt", dispatch."deadLetteredAt"
    FROM "ExecutionDispatch" dispatch JOIN subjects ON dispatch."subjectKind" = subjects.kind AND dispatch."subjectId" = subjects.id`,
  attempts: `WITH subjects AS (${SUBJECTS_SQL})
    SELECT attempt."dispatchId", attempt."functionName", attempt."status", attempt."failureCode",
      attempt."createdAt", attempt."processStartedAt", attempt."finishedAt", attempt."revokedAt"
    FROM "ExecutionAttempt" attempt JOIN "ExecutionDispatch" dispatch ON dispatch."id" = attempt."dispatchId"
    JOIN subjects ON dispatch."subjectKind" = subjects.kind AND dispatch."subjectId" = subjects.id`,
  renderGroups: `SELECT render_group."id", render_group."clipId", render_group."status", render_group."errorCode",
      render_group."chargedAttemptCount", render_group."createdAt", render_group."settledAt"
    FROM "RenderGroup" render_group JOIN "WorkflowRun" run ON run."id" = render_group."workflowRunId" WHERE run."projectId" = $1::uuid`,
  clipRenders: `SELECT render."id", render."clipId", render."aspectRatio", render."status", render."errorCode",
      render."createdAt", render."startedAt", render."completedAt"
    FROM "ClipRender" render JOIN "Clip" clip ON clip."id" = render."clipId" WHERE clip."projectId" = $1::uuid`,
} as const;

type Row = Record<string, unknown>;
export type TimelineRows = { [Key in Exclude<keyof typeof TIMELINE_QUERIES, "project">]: Row[] };

export interface TimelineEntry { at: Date; source: string; id: string; detail: string }

const time = (value: unknown) => (value instanceof Date ? value : value ? new Date(String(value)) : null);
const short = (id: unknown) => String(id).slice(0, 8);
const detail = (parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join(" ");

/** A wake kind can end in another attempt's token (`cap_<hex>`, `stt_<hex>`) or a cursor, so only its
 * fixed prefix before the first `_` or `.` is printed. */
export function wakeCategory(wakeKind: string): string {
  const prefix = wakeKind.split(/[_.]/, 1)[0] ?? "";
  return /^[a-z]{1,40}$/.test(prefix) ? prefix : "other";
}

/** One entry per recorded moment: a row with a start and an end appears twice. Oldest first. */
export function buildTimeline(rows: TimelineRows): TimelineEntry[] {
  const entries: TimelineEntry[] = [];
  const add = (at: unknown, source: string, id: unknown, text: string) => {
    const moment = time(at);
    if (moment && !Number.isNaN(moment.getTime())) entries.push({ at: moment, source, id: String(id), detail: text });
  };
  for (const row of rows.workflowEvents) {
    add(row.emittedAt, "WorkflowEvent", row.id, detail([`#${row.seq}`, `${row.stage}/${row.status}`, `${row.progress}%`, row.errorCode ? `error=${row.errorCode}` : null]));
  }
  for (const row of rows.workspaceEvents) add(row.occurredAt, "WorkspaceEvent", row.id, detail([`#${row.seq}`, String(row.type)]));
  for (const row of rows.dispatches) {
    const what = detail([`${row.kind}`, `${row.subjectKind}:${short(row.subjectId)}`, row.wakeKind ? `wake=${wakeCategory(String(row.wakeKind))}` : null, row.deadlineKind ? `deadline=${row.deadlineKind}` : null]);
    add(row.createdAt, "ExecutionDispatch", row.id, `created ${what}`);
    add(row.acknowledgedAt, "ExecutionDispatch", row.id, `acknowledged after ${row.deliveryAttempts} delivery attempt(s)`);
    add(row.deadLetteredAt, "ExecutionDispatch", row.id, `dead-lettered error=${row.errorCode}`);
  }
  for (const row of rows.attempts) {
    const what = `${row.functionName} for dispatch ${short(row.dispatchId)}`;
    add(row.createdAt, "ExecutionAttempt", row.dispatchId, `admitted ${what}`);
    add(row.processStartedAt, "ExecutionAttempt", row.dispatchId, `started ${what}`);
    add(row.finishedAt, "ExecutionAttempt", row.dispatchId, detail([`finished ${what}`, `status=${row.status}`, row.failureCode ? `failure=${row.failureCode}` : null]));
    add(row.revokedAt, "ExecutionAttempt", row.dispatchId, `revoked ${what}`);
  }
  for (const row of rows.renderGroups) {
    add(row.createdAt, "RenderGroup", row.id, `created clip ${short(row.clipId)}`);
    add(row.settledAt, "RenderGroup", row.id, detail([`settled ${row.status}`, row.errorCode ? `error=${row.errorCode}` : null, `charged=${row.chargedAttemptCount}`]));
  }
  for (const row of rows.clipRenders) {
    const what = `clip ${short(row.clipId)} ${row.aspectRatio}`;
    add(row.createdAt, "ClipRender", row.id, `created ${what}`);
    add(row.startedAt, "ClipRender", row.id, `started ${what}`);
    add(row.completedAt, "ClipRender", row.id, detail([`completed ${what}`, `status=${row.status}`, row.errorCode ? `error=${row.errorCode}` : null]));
  }
  return entries.sort((a, b) => a.at.getTime() - b.at.getTime() || a.source.localeCompare(b.source));
}

/** Filters to paste into the Workers Logs query builder and Modal's log search. */
export function logFilters(projectId: string, dispatchIds: readonly string[]): string[] {
  const ids = [...new Set(dispatchIds)];
  const lines = [
    "Workers Logs (Cloudflare dashboard > Workers > narriflow-api-* > Logs, 7 days):",
    `  projectId = "${projectId}"    the admitting request's http_request line`,
  ];
  if (ids.length) lines.push(`  dispatchId IN (${ids.map((id) => `"${id}"`).join(", ")})`);
  lines.push("Modal (app narriflow-media-*, log search; 1 day on Starter):");
  for (const id of ids) lines.push(`  ${id}`);
  if (!ids.length) lines.push("  (no dispatches recorded)");
  return lines;
}

export function formatTimeline(entries: readonly TimelineEntry[]): string[] {
  return entries.map((entry) => `${entry.at.toISOString()}  ${entry.source.padEnd(17)}  ${short(entry.id)}  ${entry.detail}`);
}

async function main(argv: readonly string[]) {
  const projectId = argv[0];
  if (!projectId || !UUID.test(projectId)) throw new Error("Usage: bun run job:timeline <projectId>");
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is missing: run from packages/db with its .env");
  // Prisma stores UTC wall-clock time without an offset; pg would read it in the local time zone.
  const types = { getTypeParser: (oid: number, format?: "text" | "binary") => oid === pg.types.builtins.TIMESTAMP
    ? (value: string) => new Date(`${value.replace(" ", "T")}Z`) : pg.types.getTypeParser(oid, format) };
  const client = new pg.Client({ connectionString, types: types as never });
  await client.connect();
  try {
    await client.query("BEGIN TRANSACTION READ ONLY");
    const read = async (sql: string) => (await client.query(sql, [projectId])).rows as Row[];
    const [project] = await read(TIMELINE_QUERIES.project);
    if (!project) throw new Error(`Project ${projectId} not found (deleted Projects leave no rows)`);
    const rows: TimelineRows = {
      workflowEvents: await read(TIMELINE_QUERIES.workflowEvents),
      workspaceEvents: await read(TIMELINE_QUERIES.workspaceEvents),
      dispatches: await read(TIMELINE_QUERIES.dispatches),
      attempts: await read(TIMELINE_QUERIES.attempts),
      renderGroups: await read(TIMELINE_QUERIES.renderGroups),
      clipRenders: await read(TIMELINE_QUERIES.clipRenders),
    };
    const lines = [
      `Project ${projectId}, created ${time(project.createdAt)?.toISOString()}`,
      ...formatTimeline(buildTimeline(rows)),
      "",
      ...logFilters(projectId, rows.dispatches.map((row) => String(row.id))),
    ];
    console.log(lines.join("\n"));
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    await client.end();
  }
}

if ((import.meta as { main?: boolean }).main) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
