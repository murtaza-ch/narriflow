import type { Prisma } from "@prisma/client";

/**
 * Whether a render or export of this clip is queued or running: the only way layout evidence will ever be written
 * (Clip Preparation runs inside a render group). It reads durable state, never a clock.
 *
 * One narrow read of `ClipRender` by `clipId`, which is the prefix of `ClipRender_clipId_aspectRatio_idx`: a clip
 * has at most one ordinary row per ratio plus one row per export, so the index range is a handful of rows, and
 * `workflowRunId` joins `WorkflowRun` by primary key. A variant admitted but not yet bound to its run has a null
 * `workflowRunId` and is in flight too (`workflow-run-lifecycle.ts` binds it, or fails it past its deadline).
 */
export const CLIP_LAYOUT_IN_FLIGHT_RENDER_STATUSES = ["pending", "rendering"] as const;
export const CLIP_LAYOUT_IN_FLIGHT_RUN_STATUSES = ["queued", "running", "waiting"] as const;

export function clipLayoutInFlightWhere(clipId: string): Prisma.ClipRenderWhereInput {
  return {
    clipId,
    status: { in: [...CLIP_LAYOUT_IN_FLIGHT_RENDER_STATUSES] },
    OR: [{ workflowRunId: null }, { workflowRun: { status: { in: [...CLIP_LAYOUT_IN_FLIGHT_RUN_STATUSES] } } }],
  };
}

export interface ClipLayoutInFlightReader {
  clipRender: { findFirst(args: { where: Prisma.ClipRenderWhereInput; select: { id: true } }): Promise<{ id: string } | null> };
}

export async function clipLayoutInFlight(db: ClipLayoutInFlightReader, clipId: string): Promise<boolean> {
  return (await db.clipRender.findFirst({ where: clipLayoutInFlightWhere(clipId), select: { id: true } })) !== null;
}
