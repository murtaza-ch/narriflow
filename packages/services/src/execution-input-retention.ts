import { clipPreparationReadyObjectsSchema } from "@narriflow/validators/clip-preparation";
import type { PrismaClient } from "@prisma/client";
import { PROJECT_HELD_REVISIT_MS } from "./media-cleanup-contract";

/** Only producer-planned keys can enter this class. A referenced capsule stays
 * retained while its live Project/Clip still publishes it. Historical execution
 * rows survive Clip replacement without retaining obsolete capsules forever.
 * A future check remains durable, so deletion cannot strand a forgotten key. */
export async function executionInputRetainUntil(database: Pick<PrismaClient, "clipPreparation" | "renderGroup" | "exportBundle" | "clipDub" | "project" | "clip" | "$queryRaw">, objectKey: string): Promise<Date | null> {
  const groupMatch = /^projects\/([a-f0-9-]{36})\/render-groups\/([a-f0-9-]{36})\/[a-f0-9-]{36}\.json$/.exec(objectKey);
  let deadlineAt: Date;
  let clipId: string | null = null;
  if (groupMatch) {
    const row = await database.renderGroup.findUnique({ where: { id: groupMatch[2]! }, include: { workflowRun: { select: { projectId: true } } } });
    if (!row || row.workflowRun.projectId !== groupMatch[1] || row.inputStorageKey !== objectKey || !row.operationDeadlineAt) return null;
    deadlineAt = row.operationDeadlineAt;
    clipId = row.clipId;
  } else if (/^projects\/[a-f0-9-]{36}\/export-bundles\//.test(objectKey)) {
    const match=/^projects\/([a-f0-9-]{36})\/export-bundles\/([a-f0-9-]{36})\/[a-f0-9-]{36}\.json$/.exec(objectKey);
    if(!match)throw Error("Invalid execution input cleanup key");
    const row=await database.exportBundle.findUnique({where:{id:match[2]!},select:{inputStorageKey:true,operationDeadlineAt:true,operation:{select:{projectId:true}}}});
    if(!row || row.operation.projectId!==match[1] || row.inputStorageKey!==objectKey)return null;
    deadlineAt=row.operationDeadlineAt;
  } else if (/^projects\/[a-f0-9-]{36}\/dubs\//.test(objectKey)) {
    const match=/^projects\/([a-f0-9-]{36})\/dubs\/([a-f0-9-]{36})\/[a-f0-9-]{36}\.json$/.exec(objectKey);
    if(!match)throw Error("Invalid execution input cleanup key");
    const row=await database.clipDub.findUnique({where:{id:match[2]!},select:{inputStorageKey:true,operationDeadlineAt:true,projectId:true}});
    if(!row || row.projectId!==match[1] || row.inputStorageKey!==objectKey || !row.operationDeadlineAt)return null;
    deadlineAt=row.operationDeadlineAt;
  } else {
    const match = /^projects\/([a-f0-9-]{36})\/preparations\/([a-f0-9-]{36})\/([a-f0-9-]{36})\.json$/.exec(objectKey);
    if (!match) throw new Error("Invalid execution input cleanup key");
    const row = await database.clipPreparation.findUnique({ where: { id: match[2]! }, select: { projectId: true, clipId: true, inputStorageKey: true, operationDeadlineAt: true, readyObjects: true } });
    const objects = clipPreparationReadyObjectsSchema.safeParse(row?.readyObjects);
    if (!row || row.projectId !== match[1] || (row.inputStorageKey !== objectKey && (!objects.success || objects.data.manifest.storageKey !== objectKey))) return null;
    deadlineAt = row.operationDeadlineAt;
    clipId = row.clipId;
  }
  const [clock] = await database.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AT TIME ZONE 'UTC' AS now`;
  if (!clock) throw new Error("Cleanup clock unavailable");
  const projectId=/^projects\/([a-f0-9-]{36})\//.exec(objectKey)?.[1];
  const project=projectId?await database.project.findUnique({where:{id:projectId},select:{purgeStartedAt:true}}):null;
  const clipExists = !clipId || Boolean(await database.clip.findFirst({ where: { id: clipId, projectId }, select: { id: true } }));
  if(!clipExists || !project || project.purgeStartedAt)return deadlineAt.getTime()+120000>clock.now.getTime()?new Date(deadlineAt.getTime()+120000):null;
  return new Date(Math.max(clock.now.getTime() + PROJECT_HELD_REVISIT_MS, deadlineAt.getTime() + 120_000));
}
