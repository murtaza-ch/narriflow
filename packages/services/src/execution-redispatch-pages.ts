import { readRestoreMetadataBarrier } from "./execution-restore-pages";
import { queueMediaCleanupBatchWithinTransaction } from "./media-cleanup-control";
import { Prisma } from "@prisma/client";
import type { ExecutionRestorePage,ExecutionRestorePhaseHandler } from "./execution-restore";
import { assertExecutionRestorePage } from "./execution-restore-pages";
import { lockExecutionRecoveryParents } from "./execution-recovery-locks";
import { appendExecutionDispatch } from "./execution-dispatch";
import { ingestExecutionInputHash } from "./ingest-source-execution";
import { appendWorkflowRunDispatch,readWorkflowRunInputHash } from "./workflow-dispatch";
import { renderGroupExecutionInputHash,renderGroupConfigurationFromIdentity } from "./render-group-contract";
import { registerClipSelectionWindow } from "./clip-selection-window";
import { generatedMediaExecutionInputHash } from "./generated-media-execution";
import { thumbnailFrameExecutionInputHash } from "./thumbnail-frame-execution";
import { recoverBillingReconciliation } from "./billing-reconciliation";
import { recoverLibraryIndex } from "./library-index";
type Tx=Prisma.TransactionClient;
type Model="IngestJob"|"WorkflowRun"|"RenderGroup"|"ClipSelectionWindow"|"ClipPreparation"|"ThumbnailFrameOperation"|"GeneratedMediaJob"|"OutboundProbe"|"OutboundDelivery";
type Row={id:string;at:Date;workspaceId:string;projectId?:string};
function planner(table:Model,active:Prisma.Sql,append:(tx:Tx,row:Row,page:ExecutionRestorePage)=>Promise<string[]>):ExecutionRestorePhaseHandler{return async(tx,page)=>{
 await assertExecutionRestorePage(tx,page);const group=table==="RenderGroup",workspace=["OutboundProbe","OutboundDelivery"].includes(table),project=group?Prisma.sql`JOIN "WorkflowRun" r ON r.id=d."workflowRunId" JOIN "Project" p ON p.id=r."projectId"`:workspace?Prisma.empty:Prisma.sql`JOIN "Project" p ON p.id=d."projectId"`,fields=workspace?Prisma.sql`d."workspaceId"`:Prisma.sql`p."workspaceId",p.id AS "projectId"`;
 const after=page.after?Prisma.sql`AND (d."createdAt",d.id)>((${page.after.at}::timestamp),${page.after.id}::uuid)`:Prisma.empty;
 const limit=Math.min(page.limit,16),rows=await tx.$queryRaw<Row[]>(Prisma.sql`SELECT d.id,d."createdAt" AS at,${fields} FROM ${Prisma.raw(`"${table}"`)} d ${project} WHERE d."deploymentEpoch"=${page.deploymentEpoch} AND (${active}) AND d."createdAt"<=(${page.cutoff}::timestamp) ${after} ORDER BY d."createdAt",d.id LIMIT ${limit+1}`),selected=rows.slice(0,limit);
 await lockExecutionRecoveryParents(tx,selected);if(group){const parents=await tx.renderGroup.findMany({where:{id:{in:selected.map(row=>row.id)}},select:{workflowRunId:true}});for(const id of [...new Set(parents.map(row=>row.workflowRunId))].sort())await tx.$queryRaw`SELECT id FROM "WorkflowRun" WHERE id=${id}::uuid FOR UPDATE`;}
 const dispatchIds:string[]=[];for(const row of selected)dispatchIds.push(...await append(tx,row,page));return {processed:selected.length,next:rows.length>limit?selected.at(-1)!:null,dispatchIds:[...new Set(dispatchIds)]};
};}
export function createIngestRedispatchPage(toolchainFingerprint:string){return planner("IngestJob",Prisma.sql`d.status IN ('queued','running') OR (d.status='completed' AND d."generationHandoffAt" IS NULL)`,async(tx,item)=>{const row=await tx.ingestJob.findUniqueOrThrow({where:{id:item.id}});return [(await appendExecutionDispatch(tx,{kind:"import_pipeline",subject:{kind:"ingest_job",id:row.id},deploymentEpoch:row.deploymentEpoch,generation:row.generation,inputHash:await ingestExecutionInputHash(row,toolchainFingerprint),dueAt:row.createdAt})).reference.dispatchId];});}
export const redispatchWorkflowPage=planner("WorkflowRun",Prisma.sql`d.status IN ('queued','running','waiting') AND d.stage IN ('stt','moment_detection','clip_rendering')`,async(tx,row)=>[(await appendWorkflowRunDispatch(tx,row.id)).reference.dispatchId]);
export const redispatchRenderGroupPage=planner("RenderGroup",Prisma.sql`d.status IN ('queued','running')`,async(tx,item)=>{
 const group=await tx.renderGroup.findUniqueOrThrow({where:{id:item.id},include:{members:{orderBy:{clipRenderId:"asc"},take:17},workflowRun:true}});if(group.members.length>16)throw Error("restore_render_group_membership_invalid");
 const project=await tx.project.findUniqueOrThrow({where:{id:group.workflowRun.projectId},select:{sourceRevision:true}}),parent=await readWorkflowRunInputHash(tx,group.workflowRun,project.sourceRevision),inputHash=await renderGroupExecutionInputHash({workflowRunId:group.workflowRunId,workSetGeneration:group.workSetGeneration,groupId:group.id,parentInputHash:parent,exportIdentity:group.exportIdentity,memberIds:group.members.map(row=>row.clipRenderId),configuration:renderGroupConfigurationFromIdentity(group.clipId,group.exportIdentity)});
 const identity={kind:"operation_driver" as const,subject:{kind:"render_group" as const,id:group.id},generation:group.generation,deploymentEpoch:group.deploymentEpoch,inputHash};
 const driver=(await appendExecutionDispatch(tx,{...identity,dueAt:group.createdAt})).reference.dispatchId;
 // Restore advanced the generation and kept an admitted group's deadline, which
 // fences out the old watchdog. Arm the new generation's watchdog with its driver.
 if(!group.operationDeadlineAt)return [driver];
 const watchdog=await appendExecutionDispatch(tx,{...identity,dueAt:group.operationDeadlineAt,deadlineKind:"operation",observedDeadlineAt:group.operationDeadlineAt});
 return [driver,watchdog.reference.dispatchId];
});
export const redispatchSelectionPage=planner("ClipSelectionWindow",Prisma.sql`d.status IN ('queued','running')`,async(tx,item)=>{const row=await tx.clipSelectionWindow.findUniqueOrThrow({where:{id:item.id}}),reference=await registerClipSelectionWindow(tx,row),deadline=await appendExecutionDispatch(tx,{...reference,dueAt:row.operationDeadlineAt,wakeKind:"selection_deadline",deadlineKind:"operation",observedDeadlineAt:row.operationDeadlineAt});return [reference.dispatchId,deadline.reference.dispatchId];});
function stored(table:"ClipPreparation"|"OutboundProbe"|"OutboundDelivery",kind:"clip_preparation"|"outbound_probe"|"outbound_delivery",active:Prisma.Sql){return planner(table,active,async(tx,item)=>{
 const [row]=await tx.$queryRaw<Array<{id:string;generation:number;deploymentEpoch:number;inputHash:string;createdAt:Date;retryAt:Date|null}>>(Prisma.sql`SELECT id,generation,"deploymentEpoch","inputHash","createdAt","retryAt" FROM ${Prisma.raw(`"${table}"`)} WHERE id=${item.id}::uuid`);if(!row)throw Error("restore_dispatch_subject_missing");return [(await appendExecutionDispatch(tx,{kind:"operation_driver",subject:{kind,id:row.id},generation:row.generation,deploymentEpoch:row.deploymentEpoch,inputHash:row.inputHash,dueAt:row.retryAt??row.createdAt})).reference.dispatchId];});}
export const redispatchPreparationPage=stored("ClipPreparation","clip_preparation",Prisma.sql`d.status IN ('queued','running')`);
export const redispatchOutboundProbePage=stored("OutboundProbe","outbound_probe",Prisma.sql`d.status IN ('queued','processing')`);
export const redispatchOutboundDeliveryPage=stored("OutboundDelivery","outbound_delivery",Prisma.sql`d.status IN ('queued','processing')`);
export const redispatchThumbnailPage=planner("ThumbnailFrameOperation",Prisma.sql`d.status IN ('queued','processing')`,async(tx,item)=>{const row=await tx.thumbnailFrameOperation.findUniqueOrThrow({where:{id:item.id}});return [(await appendExecutionDispatch(tx,{kind:"operation_driver",subject:{kind:"thumbnail_frame",id:row.id},generation:row.generation,deploymentEpoch:row.deploymentEpoch,inputHash:thumbnailFrameExecutionInputHash(row),dueAt:row.createdAt})).reference.dispatchId];});
export const redispatchGeneratedMediaPage=planner("GeneratedMediaJob",Prisma.sql`d.status IN ('queued','running','waiting') AND NOT d."outcomeUnknown"`,async(tx,item)=>{const row=await tx.generatedMediaJob.findUniqueOrThrow({where:{id:item.id}});return [(await appendExecutionDispatch(tx,{kind:"operation_driver",subject:{kind:"generated_media",id:row.id},generation:row.generation,deploymentEpoch:row.deploymentEpoch,inputHash:generatedMediaExecutionInputHash(row),dueAt:row.retryAt??row.createdAt})).reference.dispatchId];});
function account(library:boolean):ExecutionRestorePhaseHandler{return async(tx,page)=>{await assertExecutionRestorePage(tx,page);const after=page.after?Prisma.sql`AND (d."createdAt",d.id)>((${page.after.at}::timestamp),${page.after.id}::uuid)`:Prisma.empty;
 const rows=library?await tx.$queryRaw<Row[]>(Prisma.sql`SELECT d.id,d."createdAt" AS at,d."projectId",p."workspaceId" FROM "Transcript" d JOIN "Project" p ON p.id=d."projectId" WHERE d."passagesEpoch"=${page.deploymentEpoch} AND d."passagesGeneration">0 AND d."passagesRetryAt" IS NOT NULL AND d.status='completed' AND d."createdAt"<=(${page.cutoff}::timestamp) ${after} ORDER BY d."createdAt",d.id LIMIT ${page.limit+1}`):await tx.$queryRaw<Row[]>(Prisma.sql`SELECT d.id,d."createdAt" AS at,d."workspaceId" FROM "WorkspaceBillingAccount" d WHERE d."reconciliationEpoch"=${page.deploymentEpoch} AND d."reconciliationGeneration">0 AND d."nextReconcileAt" IS NOT NULL AND d."createdAt"<=(${page.cutoff}::timestamp) ${after} ORDER BY d."createdAt",d.id LIMIT ${page.limit+1}`);
 const selected=rows.slice(0,page.limit);await lockExecutionRecoveryParents(tx,selected);const dispatchIds:string[]=[];for(const row of selected){const ref=library?await recoverLibraryIndex(tx,row.id):await recoverBillingReconciliation(tx,row.workspaceId);if(ref)dispatchIds.push(ref.dispatchId);}return {processed:selected.length,next:rows.length>page.limit?selected.at(-1)!:null,dispatchIds};};}
export const redispatchBillingPage=account(false);
export const redispatchLibraryPage=account(true);

/** Cleanup rows have their own authority, not a domain epoch. Every accepted
 * exact-key hold/retry must regain its timer, including dates after the snapshot. */
export const redispatchMediaCleanupPage:ExecutionRestorePhaseHandler=async(tx,page)=>{await assertExecutionRestorePage(tx,page);const after=page.after?Prisma.sql`AND ("createdAt",id)>((${page.after.at}::timestamp),${page.after.id}::uuid)`:Prisma.empty;const rows=await tx.$queryRaw<Array<{id:string;at:Date}>>`SELECT id,"createdAt" AS at FROM "MediaCleanupObligation" WHERE "completedAt" IS NULL AND "createdAt"<=(${page.cutoff}::timestamp) ${after} ORDER BY "createdAt",id LIMIT ${page.limit+1}`,selected=rows.slice(0,page.limit);const dispatchIds=(await queueMediaCleanupBatchWithinTransaction(tx,selected.map(row=>row.id))).map(ref=>ref.dispatchId);return {processed:selected.length,next:rows.length>page.limit?selected.at(-1)!:null,dispatchIds};};

/** The barrier lock seals all deferred plan admissions before its timestamp.
 * This is the only rs2 cursor whose physical row time may exceed source cutoff. */
export const redispatchRestoredCleanupPage:ExecutionRestorePhaseHandler=async(tx,page)=>{
 await assertExecutionRestorePage(tx,page);const barrier=await readRestoreMetadataBarrier(tx,page.deploymentEpoch,page.cutoff);if(!barrier||page.after&&page.after.at>barrier.createdAt)throw Error("restore_cleanup_barrier_missing");
 const after=page.after?Prisma.sql`AND ("createdAt",id)>((${page.after.at}::timestamp),${page.after.id}::uuid)`:Prisma.empty;
 const rows=await tx.$queryRaw<Array<{id:string;at:Date}>>`SELECT id,"createdAt" AS at FROM "MediaCleanupObligation" WHERE "completedAt" IS NULL AND "createdAt">(${page.cutoff}::timestamp) AND "createdAt"<=(${barrier.createdAt}::timestamp) ${after} ORDER BY "createdAt",id LIMIT ${page.limit+1}`,selected=rows.slice(0,page.limit);
 return {processed:selected.length,next:rows.length>page.limit?selected.at(-1)!:null,dispatchIds:(await queueMediaCleanupBatchWithinTransaction(tx,selected.map(row=>row.id))).map(ref=>ref.dispatchId)};
};
