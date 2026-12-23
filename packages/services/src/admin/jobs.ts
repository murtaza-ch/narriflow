import {
  ADMIN_JOB_DEFAULT_WINDOW,
  ADMIN_JOB_KINDS,
  type AdminJobAction,
  type AdminJobAttention,
  type AdminJobDetail,
  type AdminJobKind,
  type AdminJobRow,
  type AdminJobsListQuery,
  type AdminWorkspaceProjectRow,
  type AdminWorkspaceProjectsQuery,
} from "@narriflow/validators/admin/jobs";
import { adminDateBounds } from "@narriflow/validators/admin/list";
import { isUuid } from "@narriflow/validators/identifiers";
import type { Prisma } from "@prisma/client";
import { renderGroupConfigurationFromIdentity } from "../render-group-contract";
import { allowedSocialPublicationActions } from "../social-publication-recovery";
import { database } from "./database";
import {
  exportRetryable,
  FAILED_STATUSES,
  importRetryable,
  isStuck,
  type JobIdOwner,
  jobErrorCode,
  jobFilters,
  ownerCanAct,
  stuckWhere,
} from "./job-rules";
import { keysetPage } from "./keyset";

const HISTORY_LIMIT = 50;

const PROJECT = {
  id: true,
  title: true,
  sourceDurationSeconds: true,
  ingestStatus: true,
  ingestErrorCode: true,
  sourceType: true,
  purgeStartedAt: true,
  expiresAt: true,
  workspace: { select: { id: true, name: true, status: true } },
} satisfies Prisma.ProjectSelect;

type JobProjectRow = Prisma.ProjectGetPayload<{ select: typeof PROJECT }>;

/** One job of any kind before its Project's credits are read. */
export interface JobSource {
  id: string;
  project: JobProjectRow;
  type: string;
  status: string;
  attempts: number;
  errorCode: string | null;
  createdAt: Date;
  updatedAt: Date;
  actions: AdminJobAction[];
  progress?: number;
  waitingSince?: Date | null;
  account?: string | null;
  scheduledFor?: Date | null;
}

export interface JobArgs {
  where: Record<string, unknown>;
  orderBy?: Array<Record<string, unknown>>;
  take: number;
}

const prismaArgs = <Where, Order>({ where, orderBy, take }: JobArgs) => ({
  where: where as Where,
  orderBy: orderBy as Order[] | undefined,
  take,
});

const IMPORT = {
  id: true,
  jobType: true,
  status: true,
  attemptCount: true,
  lastError: true,
  createdAt: true,
  updatedAt: true,
  project: { select: PROJECT },
} satisfies Prisma.IngestJobSelect;

async function loadImports(args: JobArgs, now: Date): Promise<JobSource[]> {
  const rows = await database().ingestJob.findMany({
    ...prismaArgs<Prisma.IngestJobWhereInput, Prisma.IngestJobOrderByWithRelationInput>(args),
    select: IMPORT,
  });
  const jobs = await database().ingestJob.findMany({
    where: { projectId: { in: rows.map((row) => row.project.id) } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true, projectId: true },
  });
  return rows.map((row) => {
    const attempts = jobs.filter((job) => job.projectId === row.project.id);
    const retryable = importRetryable(row, { latestId: attempts[0]?.id, count: attempts.length }, now);
    return {
      id: row.id,
      project: row.project,
      type: row.jobType,
      status: row.status,
      attempts: row.attemptCount,
      errorCode:
        jobErrorCode(row.lastError) ?? (row.status === "failed" ? jobErrorCode(row.project.ingestErrorCode) : null),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      actions: retryable ? ["retry"] : [],
    };
  });
}

const RUN = {
  id: true,
  stage: true,
  status: true,
  progress: true,
  attemptCount: true,
  errorCode: true,
  createdAt: true,
  updatedAt: true,
  project: { select: PROJECT },
} satisfies Prisma.WorkflowRunSelect;

async function loadRuns(args: JobArgs): Promise<JobSource[]> {
  const rows = await database().workflowRun.findMany({
    ...prismaArgs<Prisma.WorkflowRunWhereInput, Prisma.WorkflowRunOrderByWithRelationInput>(args),
    select: RUN,
  });
  return rows.map((row) => ({
    id: row.id,
    project: row.project,
    type: row.stage,
    status: row.status,
    progress: row.progress,
    attempts: row.attemptCount,
    errorCode: jobErrorCode(row.errorCode),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    actions: [],
  }));
}

/** The sealed identity says which resolution a group renders. */
function renderConfiguration(clipId: string, identity: string) {
  try {
    return renderGroupConfigurationFromIdentity(clipId, identity);
  } catch {
    return null;
  }
}

const RENDER = {
  id: true,
  clipId: true,
  exportIdentity: true,
  status: true,
  chargedAttemptCount: true,
  errorCode: true,
  capacityWaitSince: true,
  createdAt: true,
  updatedAt: true,
  workflowRun: { select: { project: { select: PROJECT } } },
} satisfies Prisma.RenderGroupSelect;

async function loadRenders(args: JobArgs): Promise<JobSource[]> {
  const rows = await database().renderGroup.findMany({
    ...prismaArgs<Prisma.RenderGroupWhereInput, Prisma.RenderGroupOrderByWithRelationInput>(args),
    select: RENDER,
  });
  return rows.map((row) => ({
    id: row.id,
    project: row.workflowRun.project,
    type: renderConfiguration(row.clipId, row.exportIdentity)?.resolution ?? "unknown",
    status: row.status,
    attempts: row.chargedAttemptCount,
    errorCode: jobErrorCode(row.errorCode),
    waitingSince: row.capacityWaitSince,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    actions: [],
  }));
}

const EXPORT = {
  id: true,
  resolution: true,
  status: true,
  progress: true,
  errorCode: true,
  retryCount: true,
  createdAt: true,
  updatedAt: true,
  project: { select: PROJECT },
} satisfies Prisma.ClipExportSelect;

async function loadExports(args: JobArgs, now: Date): Promise<JobSource[]> {
  const { where, ...page } = prismaArgs<Prisma.ClipExportWhereInput, Prisma.ClipExportOrderByWithRelationInput>(args);
  const rows = await database().clipExport.findMany({
    ...page,
    // An Editor Package is no video export; its render shows under Renders.
    where: { AND: [where, { kind: "video" }] },
    select: EXPORT,
  });
  return rows.map((row) => ({
    id: row.id,
    project: row.project,
    type: row.resolution,
    status: row.status,
    progress: row.progress,
    attempts: row.retryCount,
    errorCode: jobErrorCode(row.errorCode),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    actions: exportRetryable(row, now) ? ["retry"] : [],
  }));
}

const POST = {
  id: true,
  platform: true,
  status: true,
  errorCode: true,
  scheduledFor: true,
  createdAt: true,
  updatedAt: true,
  socialAccount: { select: { handle: true, displayName: true, status: true, updatedAt: true } },
  publicationAttempts: { orderBy: { attemptNumber: "desc" }, take: 1, select: { attemptNumber: true } },
  project: { select: PROJECT },
} satisfies Prisma.SocialPostSelect;

/** The publishing service's own names for what it accepts, in the dashboard's words. */
const POST_ACTIONS = { retry: "retry", recheck: "recheck", publish_again: "publish_again" } as const;

export function postActions(
  post: {
    status: string;
    errorCode: string | null;
    updatedAt: Date;
    socialAccount: { status: string; updatedAt: Date } | null;
    project: JobProjectRow;
  },
  now: Date,
): AdminJobAction[] {
  if (!ownerCanAct(post.project, "publishing.manage", now)) return [];
  return allowedSocialPublicationActions(
    { ...post, workspace: post.project.workspace },
    { role: "owner", status: post.project.workspace.status },
  ).flatMap((action) => (action in POST_ACTIONS ? [POST_ACTIONS[action as keyof typeof POST_ACTIONS]] : []));
}

async function loadPosts(args: JobArgs, now: Date): Promise<JobSource[]> {
  const rows = await database().socialPost.findMany({
    ...prismaArgs<Prisma.SocialPostWhereInput, Prisma.SocialPostOrderByWithRelationInput>(args),
    select: POST,
  });
  return rows.map((row) => ({
    id: row.id,
    project: row.project,
    type: row.platform,
    status: row.status,
    attempts: row.publicationAttempts[0]?.attemptNumber ?? 0,
    errorCode: jobErrorCode(row.errorCode),
    account: row.socialAccount ? (row.socialAccount.handle ?? row.socialAccount.displayName) : null,
    scheduledFor: row.scheduledFor,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    actions: postActions(row, now),
  }));
}

const LOADERS: Readonly<Record<AdminJobKind, (args: JobArgs, now: Date) => Promise<JobSource[]>>> = {
  imports: loadImports,
  runs: loadRuns,
  renders: loadRenders,
  exports: loadExports,
  posts: loadPosts,
};

export function jobRow(
  kind: AdminJobKind,
  job: JobSource,
  credits: AdminJobRow["credits"],
  now: Date,
): AdminJobRow {
  return {
    kind,
    id: job.id,
    workspace: { id: job.project.workspace.id, name: job.project.workspace.name },
    project: { id: job.project.id, title: job.project.title, durationSeconds: job.project.sourceDurationSeconds },
    type: job.type,
    status: job.status,
    attempts: job.attempts,
    errorCode: job.errorCode,
    stuck: isStuck(kind, job, now),
    createdAt: job.createdAt.toISOString(),
    updatedAt: job.updatedAt.toISOString(),
    progress: job.progress ?? null,
    waitingSince: job.waitingSince?.toISOString() ?? null,
    account: job.account ?? null,
    scheduledFor: job.scheduledFor?.toISOString() ?? null,
    credits,
    actions: job.actions,
  };
}

/** Each Project has at most one reservation. */
async function readCredits(projectIds: string[]) {
  const reservations = await database().processingUsageReservation.findMany({
    where: { projectId: { in: projectIds } },
    select: { projectId: true, state: true, settledSeconds: true },
  });
  return (projectId: string): AdminJobRow["credits"] => {
    const usage = reservations.find((row) => row.projectId === projectId);
    if (!usage) return null;
    return {
      state: usage.state,
      settled: usage.settledSeconds === null ? null : Math.floor(usage.settledSeconds / 60),
    };
  };
}

async function toRows(kind: AdminJobKind, jobs: JobSource[], now: Date): Promise<AdminJobRow[]> {
  const credits = await readCredits(jobs.map((job) => job.project.id));
  return jobs.map((job) => jobRow(kind, job, credits(job.project.id), now));
}

/**
 * Source Refund Needs have no Project relation: they outlive a purged Project.
 * So the filter is built from IDs, and from all open ones or it misses imports.
 */
async function openRefundProjectIds(): Promise<string[]> {
  const needs = await database().sourceRefundNeed.findMany({
    where: { resolvedAt: null },
    select: { projectId: true },
  });
  return needs.map((need) => need.projectId);
}

async function jobIdOwner(q: string | undefined): Promise<JobIdOwner> {
  if (!q || !isUuid(q)) return "job";
  const [project, workspace] = await Promise.all([
    database().project.findUnique({ where: { id: q }, select: { id: true } }),
    database().workspace.findUnique({ where: { id: q }, select: { id: true } }),
  ]);
  return project ? "project" : workspace ? "workspace" : "job";
}

export async function listAdminJobs(kind: AdminJobKind, query: AdminJobsListQuery, now: Date = new Date()) {
  const filters = jobFilters(kind, query, now, await jobIdOwner(query.q));
  if (kind === "imports" && query.needsRefund !== undefined) {
    const ids = await openRefundProjectIds();
    filters.push({ projectId: query.needsRefund ? { in: ids } : { notIn: ids } });
  }
  const page = await keysetPage<JobSource>({
    sort: query.sort,
    cursor: query.cursor,
    limit: query.limit,
    type: "date",
    rows: (clause) => {
      const { where, orderBy, take } = clause();
      return LOADERS[kind]({ where: { AND: [...filters, where] }, orderBy, take }, now);
    },
    position: (job) => ({ value: job.updatedAt, id: job.id }),
  });
  return { nextCursor: page.nextCursor, items: await toRows(kind, page.items, now) };
}

type Field = AdminJobDetail["fields"][number];

const id = (label: string, value: string | null | undefined): Field => ({ label, format: "id", value: value ?? null });
const text = (label: string, value: string | number | null | undefined): Field => ({
  label,
  format: "text",
  value: value === null || value === undefined ? null : String(value),
});
const time = (label: string, value: Date | null | undefined): Field => ({
  label,
  format: "time",
  value: value?.toISOString() ?? null,
});

type Extra = Pick<AdminJobDetail, "fields" | "history">;

const history = (
  title: string,
  entries: Array<{
    id: string;
    title: string;
    status: string;
    errorCode: string | null;
    startedAt: Date | null;
    finishedAt: Date | null;
  }>,
): AdminJobDetail["history"] => ({
  title: entries.length === HISTORY_LIMIT ? `${title}, latest ${HISTORY_LIMIT}` : title,
  entries: entries.map((entry) => ({
    ...entry,
    errorCode: jobErrorCode(entry.errorCode),
    startedAt: entry.startedAt?.toISOString() ?? null,
    finishedAt: entry.finishedAt?.toISOString() ?? null,
  })),
});

/** The executor attempts behind an import or a workflow run. */
async function executionHistory(subjectKind: "ingest_job" | "workflow_run", subjectId: string) {
  const rows = await database().executionAttempt.findMany({
    where: { dispatch: { subjectKind, subjectId } },
    orderBy: [{ createdAt: "desc" }, { attemptToken: "desc" }],
    take: HISTORY_LIMIT,
    select: {
      attemptToken: true,
      functionName: true,
      status: true,
      failureCode: true,
      createdAt: true,
      processStartedAt: true,
      finishedAt: true,
    },
  });
  return history(
    "Executions",
    rows.map((row) => ({
      id: row.attemptToken,
      title: row.functionName,
      status: row.status,
      errorCode: row.failureCode,
      startedAt: row.processStartedAt ?? row.createdAt,
      finishedAt: row.finishedAt,
    })),
  );
}

const DETAILS: Readonly<Record<AdminJobKind, (jobId: string, project: JobProjectRow) => Promise<Extra>>> = {
  async imports(jobId, project) {
    const [job, executions] = await Promise.all([
      database().ingestJob.findUniqueOrThrow({
        where: { id: jobId },
        select: {
          startedAt: true,
          completedAt: true,
          claimExpiresAt: true,
          operationDeadlineAt: true,
          generationRunId: true,
        },
      }),
      executionHistory("ingest_job", jobId),
    ]);
    return {
      fields: [
        text("Source", project.sourceType),
        text("Project import", project.ingestStatus),
        text("Project error", jobErrorCode(project.ingestErrorCode)),
        time("Started", job.startedAt),
        time("Completed", job.completedAt),
        time("Lease ends", job.claimExpiresAt),
        time("Deadline", job.operationDeadlineAt),
        id("Generation run", job.generationRunId),
      ],
      history: executions,
    };
  },
  async runs(jobId) {
    const [run, executions] = await Promise.all([
      database().workflowRun.findUniqueOrThrow({
        where: { id: jobId },
        select: {
          requestedCount: true,
          succeededCount: true,
          failedCount: true,
          heartbeatAt: true,
          leaseExpiresAt: true,
          operationDeadlineAt: true,
          nextAttemptAt: true,
          nextPollAt: true,
          waitingSince: true,
        },
      }),
      executionHistory("workflow_run", jobId),
    ]);
    return {
      fields: [
        text("Requested", run.requestedCount),
        text("Succeeded", run.succeededCount),
        text("Failed", run.failedCount),
        time("Heartbeat", run.heartbeatAt),
        time("Lease ends", run.leaseExpiresAt),
        time("Deadline", run.operationDeadlineAt),
        time("Next attempt", run.nextAttemptAt),
        time("Next poll", run.nextPollAt),
        time("Waiting since", run.waitingSince),
      ],
      history: executions,
    };
  },
  async renders(jobId) {
    const group = await database().renderGroup.findUniqueOrThrow({
      where: { id: jobId },
      select: {
        clipId: true,
        workflowRunId: true,
        exportIdentity: true,
        failureDisposition: true,
        capacityWaitSince: true,
        leaseExpiresAt: true,
        operationDeadlineAt: true,
        nextAttemptAt: true,
        settledAt: true,
        executions: {
          orderBy: [{ claimedAt: "desc" }, { token: "desc" }],
          take: HISTORY_LIMIT,
          select: {
            token: true,
            charged: true,
            result: true,
            errorCode: true,
            claimedAt: true,
            startedAt: true,
            finishedAt: true,
          },
        },
      },
    });
    const configuration = renderConfiguration(group.clipId, group.exportIdentity);
    return {
      fields: [
        id("Clip ID", group.clipId),
        id("Run ID", group.workflowRunId),
        id("Export ID", configuration?.exportId),
        text("Watermark", configuration ? (configuration.watermark ? "Yes" : "No") : null),
        text("Failure", group.failureDisposition),
        time("Waiting for a permit since", group.capacityWaitSince),
        time("Lease ends", group.leaseExpiresAt),
        time("Deadline", group.operationDeadlineAt),
        time("Next attempt", group.nextAttemptAt),
        time("Settled", group.settledAt),
      ],
      history: history(
        "Attempts",
        group.executions.map((execution) => ({
          id: execution.token,
          title: execution.charged ? "Charged attempt" : "Attempt",
          status: execution.result ?? "running",
          errorCode: execution.errorCode,
          startedAt: execution.startedAt ?? execution.claimedAt,
          finishedAt: execution.finishedAt,
        })),
      ),
    };
  },
  async exports(jobId) {
    const exported = await database().clipExport.findUniqueOrThrow({
      where: { id: jobId, kind: "video" },
      select: {
        clipId: true,
        workflowRunId: true,
        dubId: true,
        watermark: true,
        completedAt: true,
        variants: {
          orderBy: { aspectRatio: "asc" },
          select: { id: true, aspectRatio: true, status: true, errorCode: true, startedAt: true, completedAt: true },
        },
      },
    });
    return {
      fields: [
        id("Clip ID", exported.clipId),
        id("Run ID", exported.workflowRunId),
        id("Dub ID", exported.dubId),
        text("Watermark", exported.watermark ? "Yes" : "No"),
        time("Completed", exported.completedAt),
      ],
      history: history(
        "Outputs",
        exported.variants.map((variant) => ({
          id: variant.id,
          title: variant.aspectRatio.replace("ratio_", "").replaceAll("_", ":"),
          status: variant.status,
          errorCode: variant.errorCode,
          startedAt: variant.startedAt,
          finishedAt: variant.completedAt,
        })),
      ),
    };
  },
  async posts(jobId) {
    const post = await database().socialPost.findUniqueOrThrow({
      where: { id: jobId },
      select: {
        clipId: true,
        deliveryMode: true,
        errorDisposition: true,
        postedAt: true,
        nextAttemptAt: true,
        socialAccount: { select: { status: true } },
        publicationAttempts: {
          orderBy: { attemptNumber: "desc" },
          take: HISTORY_LIMIT,
          select: {
            id: true,
            attemptNumber: true,
            phase: true,
            failureCode: true,
            providerCallCount: true,
            startedAt: true,
            terminalAt: true,
          },
        },
      },
    });
    return {
      fields: [
        id("Clip ID", post.clipId),
        text("Delivery", post.deliveryMode),
        text("Account status", post.socialAccount?.status),
        text("Failure", post.errorDisposition),
        text("Provider calls", post.publicationAttempts[0]?.providerCallCount),
        time("Next attempt", post.nextAttemptAt),
        time("Posted", post.postedAt),
      ],
      history: history(
        "Publication attempts",
        post.publicationAttempts.map((attempt) => ({
          id: attempt.id,
          title: `Attempt ${attempt.attemptNumber}`,
          status: attempt.phase,
          errorCode: attempt.failureCode,
          startedAt: attempt.startedAt,
          finishedAt: attempt.terminalAt,
        })),
      ),
    };
  },
};

export async function readAdminJob(
  kind: AdminJobKind,
  jobId: string,
  now: Date = new Date(),
): Promise<AdminJobDetail | null> {
  const [job] = await LOADERS[kind]({ where: { id: jobId }, take: 1 }, now);
  if (!job) return null;
  const [[row], extra] = await Promise.all([toRows(kind, [job], now), DETAILS[kind](jobId, job.project)]);
  return { job: row!, ...extra };
}

/** Failed jobs of the default window plus every stuck one, per kind. */
export async function readAdminJobAttention(now: Date = new Date()): Promise<AdminJobAttention> {
  const prisma = database();
  const recent = { updatedAt: adminDateBounds(ADMIN_JOB_DEFAULT_WINDOW, now) };
  const where = (kind: AdminJobKind) => ({
    OR: [{ status: { in: [...FAILED_STATUSES[kind]] }, ...recent }, stuckWhere(kind, now)],
  });
  const [imports, runs, renders, exports, posts] = await Promise.all([
    prisma.ingestJob.count({ where: where("imports") as Prisma.IngestJobWhereInput }),
    prisma.workflowRun.count({ where: where("runs") as Prisma.WorkflowRunWhereInput }),
    prisma.renderGroup.count({ where: where("renders") as Prisma.RenderGroupWhereInput }),
    prisma.clipExport.count({ where: { AND: [where("exports") as Prisma.ClipExportWhereInput, { kind: "video" }] } }),
    prisma.socialPost.count({ where: where("posts") as Prisma.SocialPostWhereInput }),
  ]);
  const counts = { imports, runs, renders, exports, posts };
  return Object.fromEntries(ADMIN_JOB_KINDS.map((kind) => [kind, counts[kind]])) as AdminJobAttention;
}

/** Every Project of one Workspace, purged ones excepted: they no longer exist. */
export async function listAdminWorkspaceProjects(workspaceId: string, query: AdminWorkspaceProjectsQuery) {
  const page = await keysetPage({
    sort: query.sort,
    cursor: query.cursor,
    limit: query.limit,
    type: "date",
    rows: (clause) => {
      const { where, orderBy, take } = clause();
      return database().project.findMany({
        where: { AND: [{ workspaceId }, where] },
        orderBy,
        take,
        select: {
          id: true,
          title: true,
          sourceType: true,
          sourceDurationSeconds: true,
          ingestStatus: true,
          ingestErrorCode: true,
          expiresAt: true,
          createdAt: true,
          _count: { select: { clips: true } },
        },
      });
    },
    position: (project) => ({ value: project.createdAt, id: project.id }),
  });
  const credits = await readCredits(page.items.map((project) => project.id));
  return {
    nextCursor: page.nextCursor,
    items: page.items.map(
      (project): AdminWorkspaceProjectRow => ({
        id: project.id,
        title: project.title,
        sourceType: project.sourceType,
        durationSeconds: project.sourceDurationSeconds,
        ingestStatus: project.ingestStatus,
        errorCode: jobErrorCode(project.ingestErrorCode),
        clips: project._count.clips,
        credits: credits(project.id),
        expiresAt: project.expiresAt?.toISOString() ?? null,
        createdAt: project.createdAt.toISOString(),
      }),
    ),
  };
}
