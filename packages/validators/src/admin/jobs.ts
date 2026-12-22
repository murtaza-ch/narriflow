/**
 * Imports, workflow runs, renders, exports and posts as the dashboard sees
 * them: IDs, states, times and error codes. Never customer content.
 */
import { z } from "zod";
import { socialPlatformSchema } from "../social";
import { adminBoolean, adminDateRange, adminListQuery, adminMultiSelect, adminPage } from "./list";
import { adminReasonSchema } from "./audit";

export const ADMIN_JOB_KINDS = ["imports", "runs", "renders", "exports", "posts"] as const;
export const adminJobKindSchema = z.enum(ADMIN_JOB_KINDS);
export type AdminJobKind = z.infer<typeof adminJobKindSchema>;

/** Not finished and unchanged for this long counts as stuck. */
export const ADMIN_JOB_STUCK_MINUTES = 30;
/** These tables are the largest, so a list reads this far back unless asked otherwise. */
export const ADMIN_JOB_DEFAULT_WINDOW = "7d";

export const ADMIN_JOB_STATUSES = {
  imports: ["queued", "running", "completed", "failed", "cancelled"],
  runs: ["queued", "running", "waiting", "completed", "partial", "failed", "cancelled"],
  renders: ["queued", "running", "completed", "partial", "failed", "superseded"],
  exports: ["queued", "rendering", "partial_ready", "ready", "failed"],
  posts: [
    "draft",
    "scheduled",
    "preparing_video",
    "publishing",
    "processing",
    "reconciling",
    "needs_attention",
    "failed",
    "posted",
    "inbox_delivered",
    "cancelled",
  ],
} as const satisfies Record<AdminJobKind, readonly [string, ...string[]]>;

export const ADMIN_IMPORT_JOB_TYPES = [
  "upload_finalize",
  "link_import",
  "rss_import",
  "drive_import",
  "zoom_import",
] as const;

export const ADMIN_RUN_STAGES = [
  "stt",
  "moment_detection",
  "clip_rendering",
  "dubbing",
  "export_bundle",
] as const;

const platforms = socialPlatformSchema.options as [string, ...string[]];

/** The `type` filter of each kind; renders and exports have none. */
export const ADMIN_JOB_TYPES: Readonly<Record<AdminJobKind, readonly string[]>> = {
  imports: ADMIN_IMPORT_JOB_TYPES,
  runs: ADMIN_RUN_STAGES,
  renders: [],
  exports: [],
  posts: platforms,
};

/** `q` takes a job, project or Workspace ID, or an error code. */
function jobFilters<const Status extends string>(statuses: readonly [Status, ...Status[]]) {
  return {
    status: adminMultiSelect(statuses),
    stuck: adminBoolean(),
    updated: adminDateRange(),
    workspaceId: z.uuid(),
  };
}

const sorting = { sorts: ["updatedAt"], defaultSort: "updatedAt:desc" } as const;

export const adminJobListQueries = {
  imports: adminListQuery({
    filters: {
      ...jobFilters(ADMIN_JOB_STATUSES.imports),
      type: adminMultiSelect(ADMIN_IMPORT_JOB_TYPES),
      /** Has an open Source Refund Need. */
      needsRefund: adminBoolean(),
    },
    ...sorting,
  }),
  runs: adminListQuery({
    filters: { ...jobFilters(ADMIN_JOB_STATUSES.runs), type: adminMultiSelect(ADMIN_RUN_STAGES) },
    ...sorting,
  }),
  renders: adminListQuery({ filters: jobFilters(ADMIN_JOB_STATUSES.renders), ...sorting }),
  exports: adminListQuery({ filters: jobFilters(ADMIN_JOB_STATUSES.exports), ...sorting }),
  posts: adminListQuery({
    filters: { ...jobFilters(ADMIN_JOB_STATUSES.posts), type: adminMultiSelect(platforms) },
    ...sorting,
  }),
} as const;

/** What any of the five lists parses to. */
export interface AdminJobsListQuery {
  q?: string;
  cursor?: string;
  limit: number;
  sort: "updatedAt:asc" | "updatedAt:desc";
  status?: string[];
  type?: string[];
  stuck?: boolean;
  updated?: string;
  workspaceId?: string;
  needsRefund?: boolean;
}

export const ADMIN_JOB_ACTIONS = ["retry", "recheck", "publish_again"] as const;
export type AdminJobAction = (typeof ADMIN_JOB_ACTIONS)[number];

export const adminJobRowSchema = z.object({
  kind: adminJobKindSchema,
  id: z.string(),
  workspace: z.object({ id: z.string(), name: z.string() }),
  project: z.object({ id: z.string(), title: z.string(), durationSeconds: z.number().nullable() }),
  /** Import job type, run stage, render or export resolution, or post platform. */
  type: z.string(),
  status: z.string(),
  /** Attempts so far; for exports, the times it was queued again. */
  attempts: z.number(),
  errorCode: z.string().nullable(),
  stuck: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
  progress: z.number().nullable(),
  waitingSince: z.string().nullable(),
  account: z.string().nullable(),
  scheduledFor: z.string().nullable(),
  /** The Project's processing credits. Settled ones can be refunded. */
  credits: z.object({ state: z.string(), settled: z.number().nullable() }).nullable(),
  /** What the owning service would accept now. It checks again when asked. */
  actions: z.array(z.enum(ADMIN_JOB_ACTIONS)),
});
export type AdminJobRow = z.infer<typeof adminJobRowSchema>;

export const adminJobPageSchema = adminPage(adminJobRowSchema);

export const adminJobDetailSchema = z.object({
  job: adminJobRowSchema,
  fields: z.array(
    z.object({
      label: z.string(),
      format: z.enum(["id", "time", "text"]),
      value: z.string().nullable(),
    }),
  ),
  /** Attempts, newest first. For exports, the output of each aspect ratio. */
  history: z.object({
    title: z.string(),
    entries: z.array(
      z.object({
        id: z.string(),
        title: z.string(),
        status: z.string(),
        errorCode: z.string().nullable(),
        startedAt: z.string().nullable(),
        finishedAt: z.string().nullable(),
      }),
    ),
  }),
});
export type AdminJobDetail = z.infer<typeof adminJobDetailSchema>;

/** Hours for `24h`, UTC days otherwise, ending with the current one. */
export const ADMIN_JOB_HISTORY_RANGES = ["24h", "7d", "30d"] as const;
export type AdminJobHistoryRange = (typeof ADMIN_JOB_HISTORY_RANGES)[number];

export const adminJobHistoryQuery = z.strictObject({ range: z.enum(ADMIN_JOB_HISTORY_RANGES).default("7d") });

/** Jobs by the time they last changed, as the list reads them. `other` is neither completed nor failed. */
export const adminJobHistorySchema = z.object({
  kind: adminJobKindSchema,
  range: z.enum(ADMIN_JOB_HISTORY_RANGES),
  /** Oldest first; `at` is the bucket's start. */
  buckets: z.array(z.object({ at: z.string(), completed: z.number(), failed: z.number(), other: z.number() })),
});
export type AdminJobHistory = z.infer<typeof adminJobHistorySchema>;

/** Failed or stuck jobs of each kind, for the tabs. */
export const adminJobAttentionSchema = z.record(adminJobKindSchema, z.number());
export type AdminJobAttention = z.infer<typeof adminJobAttentionSchema>;

export const adminJobCommandSchema = z.strictObject({ reason: adminReasonSchema });
export type AdminJobCommand = z.infer<typeof adminJobCommandSchema>;

/** Publishing again can post twice, so the risk is accepted by name. */
export const adminJobPublishAgainSchema = z.strictObject({
  reason: adminReasonSchema,
  duplicateRiskAcknowledged: z.literal(true),
});
export type AdminJobPublishAgain = z.infer<typeof adminJobPublishAgainSchema>;

/** The Projects of one Workspace, shown beside their jobs. */
export const adminWorkspaceProjectsQuery = adminListQuery({ sorts: ["createdAt"], defaultSort: "createdAt:desc" });
export type AdminWorkspaceProjectsQuery = z.output<typeof adminWorkspaceProjectsQuery>;

export const adminWorkspaceProjectRowSchema = z.object({
  id: z.string(),
  title: z.string(),
  sourceType: z.string(),
  durationSeconds: z.number().nullable(),
  ingestStatus: z.string(),
  errorCode: z.string().nullable(),
  clips: z.number(),
  credits: z.object({ state: z.string(), settled: z.number().nullable() }).nullable(),
  expiresAt: z.string().nullable(),
  createdAt: z.string(),
});
export type AdminWorkspaceProjectRow = z.infer<typeof adminWorkspaceProjectRowSchema>;

export const adminWorkspaceProjectPageSchema = adminPage(adminWorkspaceProjectRowSchema);
