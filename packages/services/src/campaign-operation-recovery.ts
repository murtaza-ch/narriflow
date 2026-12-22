import { Prisma } from "@prisma/client";
import { bulkScheduleDeterministicUuid } from "./bulk-social-scheduling";
import { scheduledItemFacts, settleScheduleOperationWithinTransaction, storedResult } from "./bulk-social-scheduling-runtime";
import { CAMPAIGN_OPERATION_LEASE_MS } from "./campaign-operation.service";

type Tx = Prisma.TransactionClient;

/** A request renews its claim at least once per lease, so one more lease of silence means that nobody owns the row. */
const quietBefore = (cutoff: Date) => ({ claimed: new Date(cutoff.getTime() - CAMPAIGN_OPERATION_LEASE_MS), written: new Date(cutoff.getTime() - 2 * CAMPAIGN_OPERATION_LEASE_MS) });

/** The operations a crash may have left between their own row and their work, for the hourly bundle page. */
export function strandedCampaignOperationRows(cutoff: Date): Prisma.Sql {
  const quiet = quietBefore(cutoff);
  return Prisma.sql`SELECT operation.id,operation."createdAt" AS at,NULL::uuid AS "workflowRunId",operation."workspaceId",operation."projectId" FROM "CampaignOperation" operation
    WHERE operation.status='running' AND operation."workflowRunId" IS NULL AND operation."createdAt"<=(${quiet.written}::timestamp) AND (operation."leaseExpiresAt" IS NULL OR operation."leaseExpiresAt"<=(${quiet.claimed}::timestamp))`;
}

/**
 * Ends one operation that no request will finish, with the counts its items really reached. The caller holds
 * E, U, P and R. The first update takes the operation as a resend does: the resend that claimed it first keeps
 * it, and one that comes later finds it ended, its items settled.
 */
export async function settleStrandedCampaignOperation(tx: Tx, operationId: string, cutoff: Date): Promise<boolean> {
  const quiet = quietBefore(cutoff);
  const claimed = await tx.campaignOperation.updateMany({
    where: { id: operationId, status: "running", workflowRunId: null, OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: quiet.claimed } }] },
    data: { claimToken: null, leaseExpiresAt: null },
  });
  if (claimed.count !== 1) return false;
  await tx.$queryRaw`SELECT id FROM "CampaignOperationItem" WHERE "operationId"=${operationId}::uuid ORDER BY id FOR UPDATE`;
  const operation = await tx.campaignOperation.findUniqueOrThrow({ where: { id: operationId }, include: { items: { orderBy: { id: "asc" } } } });
  // Styles, scenes and schedules claim their items, not the operation.
  if (operation.items.some((item) => (item.leaseExpiresAt && item.leaseExpiresAt > quiet.claimed) || (item.settledAt && item.settledAt > quiet.written))) return false;

  const open = operation.items.filter((item) => item.status === "pending" || item.status === "processing");
  const settle = async (items: typeof open, data: Prisma.CampaignOperationItemUncheckedUpdateManyInput) => {
    if (items.length) await tx.campaignOperationItem.updateMany({ where: { id: { in: items.map((item) => item.id) } }, data: { ...data, settledAt: cutoff, claimToken: null, leaseExpiresAt: null } });
  };
  const fail = (items: typeof open, errorCode: string) => settle(items, { status: "failed", errorCode });
  let workflowRunId: string | null = null;
  switch (operation.action) {
    case "render_selected": {
      // The renders are admitted before the operation records them: their receipt says whether that happened.
      const receipt = await tx.operationReceipt.findUnique({ where: { workspaceId_actorUserId_command_clientIdempotencyKey: {
        workspaceId: operation.workspaceId, actorUserId: operation.actorUserId, command: "render_clips", clientIdempotencyKey: operation.idempotencyKey } } });
      if (receipt?.resourceType === "workflow_run") {
        workflowRunId = receipt.resourceId;
        await settle(open, { status: "succeeded", errorCode: null, result: (receipt.result as { response: Prisma.InputJsonObject }).response });
      } else await fail(open, "campaign_render_admission_failed");
      break;
    }
    case "export_bundle":
      // Admission writes the run, the bundle and the operation together: without a run there is no bundle.
      await fail(open, "export_bundle_admission_failed");
      break;
    case "schedule_selected": {
      const keys = new Map(open.map((item) => [bulkScheduleDeterministicUuid(`${operation.workspaceId}:${operation.projectId}:${storedResult(item.result).requestKey}`), item]));
      const posts = await tx.socialPost.findMany({ where: { workspaceId: operation.workspaceId, clientIdempotencyKey: { in: [...keys.keys()] } }, select: { id: true, clientIdempotencyKey: true } });
      const created = new Set<string>();
      for (const post of posts) {
        const item = keys.get(post.clientIdempotencyKey)!;
        created.add(item.id);
        await settle([item], { status: "succeeded", errorCode: null, ...(await scheduledItemFacts(tx, item, { retryable: false, socialPostId: post.id })) });
      }
      await fail(open.filter((item) => !created.has(item.id)), "campaign_schedule_item_failed");
      break;
    }
    default: {
      // A clip whose revision moved is stale, as a resend would find it: this operation or another edit changed it.
      const clips = await tx.clip.findMany({ where: { id: { in: open.flatMap((item) => item.clipId ?? []) } }, select: { id: true, editorRevision: true } });
      const revisions = new Map(clips.map((clip) => [clip.id, clip.editorRevision]));
      const stale = open.filter((item) => item.clipId && revisions.get(item.clipId) !== item.expectedEditorRevision);
      await settle(stale, { status: "stale", errorCode: "campaign_clip_stale" });
      await fail(open.filter((item) => !stale.includes(item)), operation.action === "apply_scene_template" ? "scene_template_apply_failed" : "campaign_style_apply_failed");
    }
  }

  let status: string;
  if (operation.action === "schedule_selected") status = (await settleScheduleOperationWithinTransaction(tx, operationId, cutoff)).status;
  else {
    const grouped = await tx.campaignOperationItem.groupBy({ by: ["status"], where: { operationId }, _count: { _all: true } });
    const count = (value: string) => grouped.find((entry) => entry.status === value)?._count._all ?? 0;
    const done = count("succeeded") + count("unchanged");
    status = done === 0 ? "failed" : done < operation.items.length ? "partial" : "completed";
    await tx.campaignOperation.update({ where: { id: operationId }, data: { status, workflowRunId, completedAt: cutoff,
      succeededCount: count("succeeded"), unchangedCount: count("unchanged"), staleCount: count("stale"), ineligibleCount: count("ineligible"), failedCount: count("failed") } });
  }
  console.warn(JSON.stringify({ level: "warn", message: "campaign_operation_stranded", operationId, projectId: operation.projectId, action: operation.action, outcome: status, openItems: open.length }));
  return true;
}
