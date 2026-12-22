/**
 * What the jobs lists filter on and call stuck or retryable, as pure functions.
 * Each kind is its own table, so the column names differ while the rules do not.
 */
import { MAX_INGEST_RETRY_ATTEMPTS, type WorkspaceAccessStatus, type WorkspaceCapability, workspaceAllowsCapability } from "@narriflow/validators";
import {
  ADMIN_JOB_DEFAULT_WINDOW,
  ADMIN_JOB_STUCK_MINUTES,
  type AdminJobKind,
  type AdminJobsListQuery,
} from "@narriflow/validators/admin/jobs";
import { adminDateBounds } from "@narriflow/validators/admin/list";
import { isUuid } from "@narriflow/validators/identifiers";

const ERROR_CODE = /^[A-Za-z][A-Za-z0-9_.-]{0,99}$/;

/**
 * Only the code of a stored error. `IngestJob.lastError` is `code: message`, and
 * a message may name a link or a file.
 */
export function jobErrorCode(stored: string | null | undefined): string | null {
  if (!stored) return null;
  const code = stored.split(":", 1)[0]?.trim() ?? "";
  return ERROR_CODE.test(code) ? code : "unreadable_error";
}

/** Statuses that wait on the platform. A post also waits when its time has passed. */
const UNFINISHED: Readonly<Record<AdminJobKind, readonly string[]>> = {
  imports: ["queued", "running"],
  runs: ["queued", "running", "waiting"],
  renders: ["queued", "running"],
  exports: ["queued", "rendering"],
  posts: ["preparing_video", "publishing", "processing", "reconciling"],
};

/** The statuses the tabs count as needing a look. */
export const FAILED_STATUSES: Readonly<Record<AdminJobKind, readonly string[]>> = {
  imports: ["failed"],
  runs: ["failed"],
  renders: ["failed"],
  exports: ["failed"],
  posts: ["failed", "needs_attention"],
};

function stuckBefore(now: Date): Date {
  return new Date(now.getTime() - ADMIN_JOB_STUCK_MINUTES * 60_000);
}

export function isStuck(
  kind: AdminJobKind,
  job: { status: string; updatedAt: Date; scheduledFor?: Date | null },
  now: Date,
): boolean {
  const cutoff = stuckBefore(now);
  if (job.updatedAt >= cutoff) return false;
  if (UNFINISHED[kind].includes(job.status)) return true;
  return kind === "posts" && job.status === "scheduled" && !!job.scheduledFor && job.scheduledFor < cutoff;
}

/** No column here may come out null: the list of jobs that are not stuck negates this. */
export function stuckWhere(kind: AdminJobKind, now: Date): Record<string, unknown> {
  const cutoff = stuckBefore(now);
  const unfinished = { status: { in: [...UNFINISHED[kind]] } };
  return {
    updatedAt: { lt: cutoff },
    ...(kind === "posts" ? { OR: [unfinished, { status: "scheduled", scheduledFor: { not: null, lt: cutoff } }] } : unfinished),
  };
}

/** Renders reach their Project through the run; the other four hold it. */
function inProject(kind: AdminJobKind, project: Record<string, unknown>): Record<string, unknown> {
  return kind === "renders" ? { workflowRun: { project } } : { project };
}

/** What a searched ID belongs to. */
export type JobIdOwner = "project" | "workspace" | "job";

/**
 * An ID is looked up first and then matched on one column: matching all three in
 * one query leaves the database no index to use. Anything else is an error code.
 */
export function jobSearch(kind: AdminJobKind, q: string, idOwner: JobIdOwner): Record<string, unknown> {
  if (isUuid(q)) {
    if (idOwner === "job") return { id: q };
    if (idOwner === "workspace") return inProject(kind, { workspaceId: q });
    return kind === "renders" ? { workflowRun: { projectId: q } } : { projectId: q };
  }
  if (kind !== "imports") return { errorCode: q };
  return {
    OR: [{ lastError: q }, { lastError: { startsWith: `${q}:` } }, { status: "failed", project: { ingestErrorCode: q } }],
  };
}

/**
 * The default window applies unless the query is already narrow: a chosen range,
 * an ID, the stuck jobs or the open refunds. Those must not lose old rows.
 */
export function jobWindow(query: AdminJobsListQuery, now: Date): Record<string, unknown> | null {
  const narrow = query.stuck === true || query.needsRefund === true || (query.q !== undefined && isUuid(query.q));
  const range = query.updated ?? (narrow ? null : ADMIN_JOB_DEFAULT_WINDOW);
  return range === null ? null : { updatedAt: adminDateBounds(range, now) };
}

const TYPE_COLUMN: Partial<Record<AdminJobKind, string>> = { imports: "jobType", runs: "stage", posts: "platform" };

/** Every condition of a list except the cursor and the open refunds. */
export function jobFilters(
  kind: AdminJobKind,
  query: AdminJobsListQuery,
  now: Date,
  idOwner: JobIdOwner = "job",
): Array<Record<string, unknown>> {
  const window = jobWindow(query, now);
  const type = TYPE_COLUMN[kind];
  return [
    ...(window ? [window] : []),
    ...(query.q ? [jobSearch(kind, query.q, idOwner)] : []),
    ...(query.status ? [{ status: { in: query.status } }] : []),
    ...(query.type && type ? [{ [type]: { in: query.type } }] : []),
    ...(query.workspaceId ? [inProject(kind, { workspaceId: query.workspaceId })] : []),
    ...(query.stuck === undefined ? [] : [query.stuck ? stuckWhere(kind, now) : { NOT: stuckWhere(kind, now) }]),
  ];
}

export interface JobProject {
  purgeStartedAt: Date | null;
  expiresAt: Date | null;
  workspace: { status: WorkspaceAccessStatus };
}

/** Whether the Workspace's owner could act on this Project, which is who a retry runs as. */
export function ownerCanAct(project: JobProject, capability: WorkspaceCapability, now: Date): boolean {
  const accessible = !project.purgeStartedAt && (!project.expiresAt || project.expiresAt > now);
  return accessible && workspaceAllowsCapability({ role: "owner", status: project.workspace.status }, capability);
}

/**
 * An import is retried per Project from its latest job, so older rows offer
 * nothing. A Drive import needs the person to pick the file again.
 */
export function importRetryable(
  job: { id: string; jobType: string; project: JobProject & { ingestStatus: string } },
  attempts: { latestId: string | undefined; count: number },
  now: Date,
): boolean {
  return (
    job.id === attempts.latestId &&
    job.project.ingestStatus === "failed" &&
    job.jobType !== "drive_import" &&
    attempts.count < MAX_INGEST_RETRY_ATTEMPTS &&
    ownerCanAct(job.project, "processing.consume", now)
  );
}

/** A partly ready export has failed outputs too, and the service queues those again. */
export function exportRetryable(job: { status: string; project: JobProject }, now: Date): boolean {
  return (job.status === "failed" || job.status === "partial_ready") && ownerCanAct(job.project, "processing.consume", now);
}
