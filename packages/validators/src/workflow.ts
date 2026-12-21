import { z } from "zod";
import { clipAspectRatioSchema } from "./aspect-ratio";

export const workflowStageSchema = z.enum([
  "ingest",
  "ingest_queued",
  "ingest_downloading",
  "ingest_normalizing",
  "ingest_retrying",
  "ingest_ready",
  "stt",
  "moment_detection",
  "clip_rendering",
  "dubbing",
  "output_pack_generation",
  "export_bundle",
]);

export const workflowStatusSchema = z.enum([
  "queued",
  "running",
  "waiting",
  "completed",
  "partial",
  "failed",
]);

/** A ClipRender's status (`clipRenderStatusSchema`), kept here so the progress frame stays a leaf module. */
const progressRenderStatusSchema = z.enum(["pending", "rendering", "completed", "failed"]);

/** The most items one event names. A larger change names the Project instead. */
export const PROGRESS_CHANGES_MAX = 32;

/**
 * One item an event changed, with only the state a viewer can apply without a
 * read. Never a URL, a caption or an artifact (ADR 0019): a viewer that needs
 * more re-reads the one item named.
 */
export const progressChangeSchema = z.discriminatedUnion("kind", [
  /**
   * A clip's own render of one format was queued again, started, finished or
   * failed. `completedAt` is the stored time a completed render finished, null
   * for any other status. A failure carries no reason here: a viewer re-reads it.
   */
  z.strictObject({
    kind: z.literal("render"),
    id: z.string().uuid(),
    clipId: z.string().uuid(),
    aspectRatio: clipAspectRatioSchema,
    status: progressRenderStatusSchema,
    completedAt: z.string().datetime().nullable(),
  }),
  /** One format of an export started, finished or failed; `status` is that format's. */
  z.strictObject({
    kind: z.literal("export"),
    id: z.string().uuid(),
    clipId: z.string().uuid(),
    status: progressRenderStatusSchema,
  }),
  /** Something no item list describes (a new run, work an active run absorbed, an import's state, a change past the cap): re-read the Project once. */
  z.strictObject({ kind: z.literal("project") }),
]);
export type ProgressChange = z.infer<typeof progressChangeSchema>;
export const progressChangesSchema = z.array(progressChangeSchema).min(1).max(PROGRESS_CHANGES_MAX);

/** What an event stores and sends: nothing, the items, or the Project marker past the cap. */
export function boundedProgressChanges(changes: readonly ProgressChange[]): ProgressChange[] | undefined {
  if (changes.length === 0) return undefined;
  if (changes.length > PROGRESS_CHANGES_MAX || changes.some((change) => change.kind === "project")) return [{ kind: "project" }];
  return [...changes];
}

export const renderTerminalNotificationPayloadSchema = z
  .object({
    kind: z.enum([
      "clip_render.completed",
      "clip_render.partial",
      "clip_render.failed",
    ]),
    projectId: z.string().uuid(),
    workflowRunId: z.string().uuid(),
    requested: z.number().int().nonnegative(),
    succeeded: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    superseded: z.number().int().nonnegative(),
  })
  .strict()
  .superRefine((payload, context) => {
    if (
      payload.succeeded + payload.failed + payload.superseded !==
      payload.requested
    ) {
      context.addIssue({
        code: "custom",
        message: "Render notification counts must equal the requested count",
      });
    }
  });

export const workflowStageUpdatedEventSchema = z
  .object({
    event: z.literal("workflow.stage.updated"),
    projectId: z.string().uuid(),
    workflowRunId: z.string().uuid().nullable().default(null),
    ingestJobId: z.string().uuid().optional(),
    seq: z.number().int().positive(),
    stage: workflowStageSchema,
    status: workflowStatusSchema,
    progress: z.number().min(0).max(100),
    errorCode: z.string().nullable().default(null),
    followUpWorkflowRunId: z.string().uuid().optional(),
    /** What this event changed, so a viewer re-reads only those items. Absent: progress or stage only. */
    changes: progressChangesSchema.optional(),
    /** The renders a detection handoff froze for its generation, with their
     * clips, so outcomes keep clip identity after render or clip deletion. */
    generationRenders: z.array(z.strictObject({ renderId: z.string().uuid(), clipId: z.string().uuid() })).max(2000).optional(),
    generationRenderResults: z.array(z.strictObject({
      renderId: z.string().uuid(),
      status: z.enum(["completed", "failed"]),
      errorCode: z.string().nullable(),
    })).max(2000).optional(),
    /** The export a captioned video's detection completion admitted for its
     * generation, frozen with that completion so the generation keeps naming it
     * after the export or its clip is deleted. */
    generationExport: z.strictObject({ exportId: z.string().uuid(), clipId: z.string().uuid() }).optional(),
    /** The captioned video's export outcome the first time it was final. A later
     * retry of the export does not change what its generation reported. */
    generationExportResult: z.strictObject({
      exportId: z.string().uuid(),
      state: z.enum(["completed", "partial", "failed", "cancelled"]),
      failureCode: z.string().nullable(),
      items: z.array(z.strictObject({
        id: z.string().uuid(),
        state: z.enum(["completed", "failed", "cancelled"]),
        failureCode: z.string().nullable(),
      })).max(8),
    }).optional(),
    emittedAt: z.string().datetime(),
    notification: z
      .union([
        renderTerminalNotificationPayloadSchema,
        z
          .object({
            kind: z.literal("ingest.failed"),
            projectId: z.string().uuid(),
            ingestJobId: z.string().uuid(),
          })
          .strict(),
      ])
      .optional(),
  })
  .refine(
    (event) => Boolean(event.workflowRunId) !== Boolean(event.ingestJobId),
    {
      message:
        "Workflow events require exactly one Workflow Run or Ingest Job identity",
    },
  );

export type RenderTerminalNotificationPayload = z.infer<
  typeof renderTerminalNotificationPayloadSchema
>;
export type WorkflowStageUpdatedEvent = z.infer<
  typeof workflowStageUpdatedEventSchema
>;
export type WorkflowStage = z.infer<typeof workflowStageSchema>;
export type WorkflowStatus = z.infer<typeof workflowStatusSchema>;
