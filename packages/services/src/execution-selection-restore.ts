import { Prisma, type ClipSelectionWindow, type PrismaClient } from "@prisma/client";
import { CLIP_SELECTION_MAX_PROPOSER_ROWS, CLIP_SELECTION_PASSES, parseSelectionContentPack, type ClipSelectionInput, type ClipSelectionParent, type SelectionContentPack } from "@narriflow/validators";
import type { ExecutionRestorePage, ExecutionRestorePreparedPhase } from "./execution-restore";
import { assertExecutionRestorePage } from "./execution-restore-pages";
import { lockExecutionRecoveryParents } from "./execution-recovery-locks";
import { readWorkflowRunInputHash } from "./workflow-dispatch";
import { buildClipSelectionPlan } from "./clip-selection-plan";
import { CLIP_SELECTION_CAPACITY_WAIT, CLIP_SELECTION_TRANSCRIPT_LINEAGE, clipSelectionLineageCurrent, clipSelectionMembership, editorProposerIndex, type ClipSelectionObjectReference } from "./clip-selection-window";
import { decodeClipSelectionInput, decodeClipSelectionResult, decodeClipSelectionEditorResult, encodeClipSelectionInput, encodeClipSelectionResult, encodeClipSelectionEditorResult, clipEditorContractMatches, clipSelectionEditorInputHash, clipSelectionWindowInputHash, clipSelectionBytesHash } from "./clip-selection-input";
import { SYSTEM_PROMPT, CLIP_DETECTION_JSON_SCHEMA } from "./clip-selection-policy";
import { writeClipSelectionObject, type ClipSelectionStorage } from "./clip-selection-preparation";
import { admitMediaCleanupObligations } from "./media-cleanup-admission";
import { lockPlannedExecutionObject,fenceRestoreObjectPut } from "./execution-object-cleanup";
import { uuidV5 } from "./uuid-v5";

type Tx=Prisma.TransactionClient;
const namespace="b9ea2d1a-8e5b-542a-8afb-b4896937355a";
const invalid=()=>new Error("restore_selection_input_unavailable");
const object=(row:ClipSelectionWindow):ClipSelectionObjectReference=>({storageKey:row.inputStorageKey,etag:row.inputEtag,sha256:row.inputChecksumSha256,byteLength:Number(row.inputByteLength)});
/** Every proposer and editor row of one generation, plus one, so an oversized set fails membership instead of truncating. */
const RESTORE_ROW_LIMIT=2*CLIP_SELECTION_MAX_PROPOSER_ROWS+1;
const hash=(value:unknown)=>clipSelectionBytesHash(new TextEncoder().encode(JSON.stringify(value)));
function immutable(row:ClipSelectionWindow){return [row.id,row.workflowRunId,row.workflowGeneration,row.deploymentEpoch,row.generation,row.transcriptId,row.transcriptGeneration,row.transcriptAttemptId,row.transcriptContentHash,row.sourceRevision,row.sourceAudioId,row.sourceAudioBindingHash,row.selectionHash,row.windowCount,row.windowIndex,row.startSec,row.endSec,row.inputHash,row.inputStorageKey,row.inputEtag,row.inputChecksumSha256,Number(row.inputByteLength),row.estimatedTokens,row.status,row.attemptToken,row.executorOwner,row.leaseExpiresAt?.toISOString(),row.operationDeadlineAt.toISOString(),row.attemptCount,row.maxAttempts,row.resultStorageKey,row.resultEtag,row.resultHash,row.resultByteLength===null?null:Number(row.resultByteLength),row.tokensUsed,row.providerRequestId,row.completedAt?.toISOString(),row.retryAt?.toISOString(),row.errorCode,row.lastProviderStartedAt?.toISOString(),row.providerQueuedAt.toISOString()];}
/** Covers everything a new generation carries over, so a change between prepare and apply is caught. */
export const selectionRestoreRowsHash=(rows:readonly ClipSelectionWindow[])=>hash(rows.map(immutable));
function membershipOf(rows:readonly ClipSelectionWindow[]){try{return clipSelectionMembership(rows);}catch{throw invalid();}}
async function snapshot(tx:Tx,page:ExecutionRestorePage,lock=false){
  await assertExecutionRestorePage(tx,page);
  const after=page.after?Prisma.sql`AND (r."createdAt",r.id)>((${page.after.at}::timestamp),${page.after.id}::uuid)`:Prisma.empty;
  const candidates=await tx.$queryRaw<Array<{id:string;at:Date;projectId:string;workspaceId:string}>>`SELECT r.id,r."createdAt" AS at,r."projectId",p."workspaceId" FROM "WorkflowRun" r JOIN "Project" p ON p.id=r."projectId"
    WHERE r."deploymentEpoch"=${page.deploymentEpoch} AND r.stage='moment_detection' AND r."errorCode"='execution_restore_selection_pending'
      AND r."createdAt"<=(${page.cutoff}::timestamp) ${after} ORDER BY r."createdAt",r.id LIMIT 2`;
  const target=candidates[0];if(!target)return null;
  if(lock){await lockExecutionRecoveryParents(tx,[target]);await tx.$queryRaw`SELECT id FROM "WorkflowRun" WHERE id=${target.id}::uuid FOR UPDATE`;await tx.$queryRaw`SELECT id FROM "Transcript" WHERE "projectId"=${target.projectId}::uuid FOR UPDATE`;}
  const run=await tx.workflowRun.findUniqueOrThrow({where:{id:target.id},include:{project:{include:{transcript:{select:{...CLIP_SELECTION_TRANSCRIPT_LINEAGE,status:true}}}},contentPack:true}});
  const project=run.project,transcript=project.transcript;
  if(run.generation<2 || !["queued","waiting"].includes(run.status) || run.attemptId || run.leaseOwner || run.leaseExpiresAt || project.purgeStartedAt || (project.expiresAt && project.expiresAt<=page.cutoff) || !transcript || transcript.status!=="completed" || !run.contentPack || run.contentPack.draft)throw invalid();
  // Held to the end of the transaction, so the rows hashed here are the rows `apply` cancels, and no cleanup lock is taken before them.
  if(lock)await tx.$queryRaw`SELECT id FROM "ClipSelectionWindow" WHERE "workflowRunId"=${run.id}::uuid AND "workflowGeneration"=${run.generation-1} AND "deploymentEpoch"<=${page.snapshotEpoch} ORDER BY id FOR UPDATE`;
  const old=await tx.clipSelectionWindow.findMany({where:{workflowRunId:run.id,workflowGeneration:run.generation-1,deploymentEpoch:{lte:page.snapshotEpoch}},orderBy:{windowIndex:"asc"},take:RESTORE_ROW_LIMIT});
  const first=membershipOf(old).proposers[0]!;
  if(transcript.sourceRevision!==project.sourceRevision || !clipSelectionLineageCurrent(old,transcript))throw invalid();
  const base=await tx.executionDispatch.findFirst({where:{kind:"operation_driver",subjectKind:"workflow_run",subjectId:run.id,deploymentEpoch:first.deploymentEpoch,generation:first.workflowGeneration,wakeKind:null,deadlineKind:null},orderBy:{createdAt:"asc"},select:{inputHash:true}});
  if(!base)throw invalid();
  return {target,next:candidates.length>1?target:null,old,oldParent:{id:run.id,projectId:run.projectId,generation:first.workflowGeneration,deploymentEpoch:first.deploymentEpoch,inputHash:base.inputHash},
    parent:{id:run.id,projectId:run.projectId,generation:run.generation,deploymentEpoch:run.deploymentEpoch,inputHash:await readWorkflowRunInputHash(tx,run,project.sourceRevision)},
    pack:parseSelectionContentPack(run.contentPack),transcriptHash:first.transcriptContentHash};
}
interface Adoption { target:{id:string;at:Date};next:{id:string;at:Date}|null;parentGeneration:number;oldHash:string;keys:string[];rows:Prisma.ClipSelectionWindowCreateManyInput[] }
function transition(prepared:Adoption):Awaited<ReturnType<ExecutionRestorePreparedPhase>>{
  return {async apply(tx,page){
    const current=await snapshot(tx,page,true);
    if(!current || current.target.id!==prepared.target.id || current.parent.generation!==prepared.parentGeneration || await selectionRestoreRowsHash(current.old)!==prepared.oldHash)throw invalid();
    for(const storageKey of prepared.keys.slice().sort())await lockPlannedExecutionObject(tx,{origin:"selection_execution",storageKey});
    if(await tx.clipSelectionWindow.count({where:{workflowRunId:current.parent.id,workflowGeneration:current.parent.generation}}))throw invalid();
    await tx.clipSelectionWindow.createMany({data:prepared.rows});
    await tx.clipSelectionWindow.updateMany({where:{id:{in:current.old.filter(row=>["queued","running"].includes(row.status)).map(row=>row.id)}},data:{status:"cancelled",executorOwner:null,leaseExpiresAt:null,completedAt:page.cutoff,errorCode:"execution_epoch_restored"}});
    await tx.workflowRun.update({where:{id:current.parent.id},data:{status:"waiting",errorCode:null,attemptId:null,leaseOwner:null,leaseExpiresAt:null,heartbeatAt:null,nextAttemptAt:null}});
    return {processed:1,next:prepared.next,dispatchIds:[]};
  }};
}
export interface SelectionRestoreState {
  /** The prior generation's whole membership in `windowIndex` order: proposers, then any editors. */
  old:ClipSelectionWindow[];oldParent:ClipSelectionParent;parent:ClipSelectionParent;pack:SelectionContentPack;transcriptHash:string;
}
const resultOf=(row:ClipSelectionWindow):ClipSelectionObjectReference=>{
  if(!row.resultStorageKey || !row.resultEtag || !row.resultHash || row.resultByteLength===null)throw invalid();
  return {storageKey:row.resultStorageKey,etag:row.resultEtag,sha256:row.resultHash,byteLength:Number(row.resultByteLength)};
};
/** Everything between the first snapshot and the storage writes, with no database: validate the prior
 * generation against its stored objects and rebind them to the new one. No provider is reachable. */
export async function planSelectionRestore({state,page,storage}:{state:SelectionRestoreState;page:Pick<ExecutionRestorePage,"deploymentEpoch">;storage:Pick<ClipSelectionStorage,"read">}){
  const {proposers,editors}=membershipOf(state.old);
  // An editor's new binding is built from its rewritten proposer result, so proposers come first.
  const ordered=[...proposers,...editors];
  if(state.old.some((row,index)=>row!==ordered[index]))throw invalid();
  const first=proposers[0]!,prior=object(first),input=await decodeClipSelectionInput(await storage.read(prior),prior,state.oldParent);
  if(input.systemPrompt!==SYSTEM_PROMPT || input.responseSchemaHash!==await clipSelectionBytesHash(new TextEncoder().encode(JSON.stringify(CLIP_DETECTION_JSON_SCHEMA))) || !await clipEditorContractMatches(input.editorPass) ||
    (await encodeClipSelectionInput({...input,planning:{...input.planning,contentPack:state.pack}})).sha256!==first.selectionHash || input.transcript.contentHash!==state.transcriptHash)throw invalid();
  if(input.transcript.id!==first.transcriptId || input.transcript.generation!==first.transcriptGeneration || input.transcript.attemptId!==first.transcriptAttemptId || input.transcript.sourceRevision!==first.sourceRevision || input.transcript.sourceAudioId!==first.sourceAudioId || input.transcript.sourceAudioBindingHash!==first.sourceAudioBindingHash)throw invalid();
  const selection=buildClipSelectionPlan(input.planning),windows=selection.kind==="selection"?selection.windows:[{windowIndex:0,startSec:selection.clips[0]!.startSec,endSec:selection.clips[0]!.endSec}];
  // Proposer slot `s` covers plan window `s mod W`, one row per pass.
  if((selection.kind==="selection"?CLIP_SELECTION_PASSES*windows.length:1)!==first.windowCount || proposers.some(row=>{const window=windows[row.windowIndex%windows.length]!;return row.startSec!==window.startSec || row.endSec!==window.endSec;}))throw invalid();
  // Caption/mode/prompt/guidance stay exactly as admitted in the capsule;
  // mutable Project summaries or brand defaults cannot rewrite them on replay.
  const encoded=await encodeClipSelectionInput({...input,parent:state.parent} as ClipSelectionInput),inputKey=`projects/${state.parent.projectId}/selection/${state.parent.id}/${crypto.randomUUID()}/${encoded.sha256}.json`;
  const planned=(row:ClipSelectionWindow,inputHash:string,bytes:Awaited<ReturnType<typeof encodeClipSelectionResult>>|null)=>{
    const id=uuidV5(namespace,JSON.stringify([page.deploymentEpoch,state.parent.id,state.parent.generation,row.windowIndex]));
    return {row,id,inputHash,bytes,key:bytes?`execution/${page.deploymentEpoch}/clip_selection_window/${id}/${row.generation+1}/server/selection_window/${crypto.randomUUID()}/${bytes.sha256}.json`:null};
  };
  const items:Array<ReturnType<typeof planned>>=[];
  for(const row of proposers){
    const inputHash=await clipSelectionWindowInputHash({selectionHash:encoded.sha256,windowIndex:row.windowIndex,startSec:row.startSec,endSec:row.endSec});
    let bytes:Awaited<ReturnType<typeof encodeClipSelectionResult>>|null=null;
    if(row.status==="completed"){
      const reference=resultOf(row);
      const result=await decodeClipSelectionResult(await storage.read(reference),reference,{parentId:row.workflowRunId,parentGeneration:row.workflowGeneration,selectionHash:row.selectionHash,windowIndex:row.windowIndex});
      if(result.tokensUsed!==row.tokensUsed || result.providerRequestId!==row.providerRequestId)throw invalid();
      bytes=await encodeClipSelectionResult({parentId:state.parent.id,parentGeneration:state.parent.generation,selectionHash:encoded.sha256,windowIndex:row.windowIndex},JSON.stringify({clips:result.clips}),{tokensUsed:result.tokensUsed,providerRequestId:result.providerRequestId});
    }
    items.push(planned(row,inputHash,bytes));
  }
  const {requestVersion}=input.editorPass;
  for(const editor of editors){
    // Editors exist only over completed proposers, so each reads a result before and after the rewrite. Proposers are
    // dense by slot, so the editor's proposer slot is its index in `proposers` and in `items`.
    const index=editorProposerIndex(editor),priorHash=resultOf(proposers[index]!).sha256,proposerResultHash=items[index]!.bytes!.sha256,{windowIndex}=editor;
    if(editor.inputHash!==await clipSelectionEditorInputHash({selectionHash:first.selectionHash,windowIndex,proposerResultHash:priorHash,requestVersion}))throw invalid();
    let bytes:Awaited<ReturnType<typeof encodeClipSelectionEditorResult>>|null=null;
    if(editor.status==="completed"){
      const reference=resultOf(editor);
      const result=await decodeClipSelectionEditorResult(await storage.read(reference),reference,{parentId:editor.workflowRunId,parentGeneration:editor.workflowGeneration,selectionHash:editor.selectionHash,windowIndex,proposerResultHash:priorHash,requestVersion});
      if(result.tokensUsed!==editor.tokensUsed || result.providerRequestId!==editor.providerRequestId)throw invalid();
      bytes=await encodeClipSelectionEditorResult({...result,parentId:state.parent.id,parentGeneration:state.parent.generation,selectionHash:encoded.sha256,proposerResultHash});
    }
    items.push(planned(editor,await clipSelectionEditorInputHash({selectionHash:encoded.sha256,windowIndex,proposerResultHash,requestVersion}),bytes));
  }
  /** `written` holds each item's stored result in item order, null where the item has none. */
  const rows=(adoptedInput:ClipSelectionObjectReference,written:ReadonlyArray<ClipSelectionObjectReference|null>)=>items.map((item,index):Prisma.ClipSelectionWindowCreateManyInput=>{
    const row=item.row,result=written[index];
    return {id:item.id,projectId:row.projectId,workflowRunId:row.workflowRunId,workflowGeneration:state.parent.generation,deploymentEpoch:page.deploymentEpoch,generation:row.generation+1,
      transcriptId:row.transcriptId,transcriptGeneration:row.transcriptGeneration,transcriptAttemptId:row.transcriptAttemptId,transcriptContentHash:row.transcriptContentHash,sourceRevision:row.sourceRevision,sourceAudioId:row.sourceAudioId,sourceAudioBindingHash:row.sourceAudioBindingHash,
      selectionHash:encoded.sha256,windowCount:row.windowCount,windowIndex:row.windowIndex,startSec:row.startSec,endSec:row.endSec,inputHash:item.inputHash,inputStorageKey:adoptedInput.storageKey,inputEtag:adoptedInput.etag,inputChecksumSha256:adoptedInput.sha256,inputByteLength:BigInt(adoptedInput.byteLength),estimatedTokens:row.estimatedTokens,
      status:row.status==="completed"?"completed":["failed","cancelled"].includes(row.status)?row.status:"queued",operationDeadlineAt:row.operationDeadlineAt,attemptCount:row.attemptCount,maxAttempts:row.maxAttempts,providerQueuedAt:row.providerQueuedAt,lastProviderStartedAt:row.lastProviderStartedAt,providerRequestId:row.providerRequestId,retryAt:row.retryAt,
      // A capacity wait's `retryAt` is only an estimate: without its marker admission and the capacity head would honour it as a retry delay.
      errorCode:["failed","cancelled"].includes(row.status) || (row.status==="queued" && row.errorCode===CLIP_SELECTION_CAPACITY_WAIT)?row.errorCode:null,
      completedAt:["completed","failed","cancelled"].includes(row.status)?row.completedAt:null,
      ...(result?{resultStorageKey:result.storageKey,resultEtag:result.etag,resultHash:result.sha256,resultByteLength:BigInt(result.byteLength),tokensUsed:row.tokensUsed,completedAt:row.completedAt}:{}),createdAt:row.createdAt};
  });
  return {input:encoded,inputKey,items,rows};
}
/** One parent / at most 30 proposers and 30 editors (five passes over six plan windows). Only JSON objects are rewritten; a
 * successful paid result is never permission for another provider request. */
export function createSelectionRestorePreparation(options:{database:PrismaClient;storage:ClipSelectionStorage}):ExecutionRestorePreparedPhase{
  return async(_reference,page)=>{
    const state=await options.database.$transaction(tx=>snapshot(tx,page));
    if(!state)return {apply:async()=>({processed:0,next:null,dispatchIds:[]})};
    const plan=await planSelectionRestore({state,page,storage:options.storage});
    const keys=[plan.inputKey,...plan.items.flatMap(item=>item.key?[item.key]:[])],oldHash=await selectionRestoreRowsHash(state.old);
    await options.database.$transaction(async tx=>{
      const current=await snapshot(tx,page,true);if(!current || current.target.id!==state.target.id || await selectionRestoreRowsHash(current.old)!==oldHash)throw invalid();
      const [clock]=await tx.$queryRaw<Array<{now:Date}>>`SELECT clock_timestamp() AT TIME ZONE 'UTC' AS now`;if(!clock)throw invalid();
      const notBefore=new Date(Math.max(clock.now.getTime()+120_000,...state.old.map(row=>row.operationDeadlineAt.getTime()+120_000)));
      await admitMediaCleanupObligations(tx,keys.map(objectKey=>({origin:"selection_execution",cleanupClass:"execution_input",projectId:state.parent.projectId,objectKey,notBefore})),{deferDispatch:true});
    });
    await options.database.$transaction(tx=>fenceRestoreObjectPut(tx,page,{origin:"selection_execution",storageKey:plan.inputKey}));
    const adoptedInput=await writeClipSelectionObject(options.storage,plan.inputKey,plan.input),written:Array<ClipSelectionObjectReference|null>=[];
    for(const item of plan.items){
      if(item.bytes)await options.database.$transaction(tx=>fenceRestoreObjectPut(tx,page,{origin:"selection_execution",storageKey:item.key!}));
      written.push(item.bytes?await writeClipSelectionObject(options.storage,item.key!,item.bytes):null);
    }
    return transition({target:state.target,next:state.next,parentGeneration:state.parent.generation,oldHash,keys,rows:plan.rows(adoptedInput,written)});
  };
}
