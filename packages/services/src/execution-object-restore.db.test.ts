import { compositionAssetRef } from "@narriflow/composition-plan";
import { redispatchWorkflowPage,redispatchRenderGroupPage,redispatchSelectionPage } from "./execution-redispatch-pages";
import { editorDocumentSchema } from "@narriflow/validators";
import documents from "../../../apps/media/src/__fixtures__/render-golden/documents.json";
import { ClipPreparationService } from "./clip-preparation";
import { clipPreparationEngineHash } from "./clip-preparation-policy";
import { previewWindowOf } from "./clip-preparation-window";
import { encodeClipEditorDocumentForStorage } from "./clip-editor-document-persistence";
import { decodeClipPreparationInput,encodeClipPreparationResult,decodeClipPreparationResult } from "./clip-preparation-input";
import { renderGroupExportIdentity } from "./render-group-contract";
import { createPreparationRestorePreparation,createPreparationLinkRestore } from "./execution-preparation-restore";
import { restoreRenderGroupsPage } from "./execution-source-recovery-pages";
import type { PrivateJsonStorage } from "./private-json-storage";
import { appendExecutionDispatch } from "./execution-dispatch";
import { afterAll,beforeAll,describe,expect,test } from "bun:test";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { contentPackSchema } from "@narriflow/validators";
import { assertExecutionDatabaseTestTarget } from "./execution-db-test-support";
import { capturedExecutionSnapshotFixture } from "./execution-snapshot-test-support";
import { ExecutionRestoreService,EXECUTION_RESTORE_PHASES } from "./execution-restore";
import { restoreWorkflowRunsPage } from "./execution-source-recovery-pages";
import { revokeRestoredAttemptsPage } from "./execution-restore-pages";
import { createSelectionRestorePreparation } from "./execution-selection-restore";
import { createClipSelectionPreparation,type ClipSelectionStorage } from "./clip-selection-preparation";
import { createClipSelectionLifecycle } from "./clip-selection-window";
import { createClipSelectionControl } from "./clip-selection-control";
import { clipSelectionBytesHash,decodeClipSelectionInput,decodeClipSelectionResult } from "./clip-selection-input";
import { appendWorkflowRunDispatch,readWorkflowRunInputHash } from "./workflow-dispatch";
import { readExecutionDispatch } from "./execution-dispatch";
const url=process.env.SERVERLESS_TEST_DATABASE_URL;
const suite=process.env.ALLOW_SERVERLESS_DB_TESTS==="1"&&url?describe:describe.skip;
suite("Restore of immutable paid object results",()=>{
  let db:PrismaClient;
  beforeAll(()=>{const schema=process.env.SERVERLESS_TEST_DATABASE_SCHEMA!;assertExecutionDatabaseTestTarget(url,schema);db=new PrismaClient({adapter:new PrismaPg({connectionString:url,max:6},{schema}),transactionOptions:{maxWait:10000,timeout:30000}});});
  afterAll(async()=>{await db?.$disconnect();});
  test("a paid selection sibling is validated and rebound without provider replay; unfinished siblings retain charges and absolute deadline",async()=>{
    const [floor]=await db.$queryRaw<Array<{at:Date}>>`SELECT clock_timestamp() AT TIME ZONE 'UTC' AS at`;
    const user=await db.user.create({data:{clerkId:`restore-object-${crypto.randomUUID()}`}}),workspace=await db.workspace.create({data:{ownerUserId:user.id,name:"Frozen results"}});
    const project=await db.project.create({data:{workspaceId:workspace.id,title:"Original frozen title",sourceMediaUrl:"r2://gate/source",sourceDurationSeconds:1800,ingestStatus:"ready"}});
    const settings=contentPackSchema.parse({outputTypes:["short_clip"],clipCountTarget:3,clipDurationSecTarget:45,platformPlaybookVersion:"platform-playbook-v1"});
    const pack=await db.contentPack.create({data:{projectId:project.id,outputTypes:["short_clip"],clipCountTarget:3,clipDurationSecTarget:45,platformPlaybookVersion:"platform-playbook-v1",toneConstraints:settings.toneConstraints,captionPreset:settings.captionPreset,mode:settings.mode}});
    // One 30-minute plan window under five passes: five speech-bearing proposer rows, slots 0-4.
    const utterances=Array.from({length:30},(_,index)=>({index,speaker:0,speakerLabel:"Speaker 1",startSec:index*60,endSec:index*60+20,text:"A complete story.",confidence:null,words:[{word:"story.",startSec:index*60,endSec:index*60+20,confidence:null}]}));
    await db.transcript.create({data:{projectId:project.id,status:"completed",workflowAttemptId:crypto.randomUUID(),sourceRevision:1,text:"A completed frozen transcript",utterancesJson:utterances,speakerCount:1,languageCode:"en"}});
    const epoch=(await db.executionEpoch.findUniqueOrThrow({where:{id:1}})).epoch;
    const run=await db.workflowRun.create({data:{projectId:project.id,contentPackId:pack.id,stage:"moment_detection",status:"queued",idempotencyKey:crypto.randomUUID(),deploymentEpoch:epoch}});
    const base=(await db.$transaction(tx=>appendWorkflowRunDispatch(tx,run.id))).reference;
    const objects=new Map<string,Uint8Array>();let writes=0,providerCalls=0;
    const storage:ClipSelectionStorage={async write(key,bytes){writes++;objects.set(key,bytes.slice());return {etag:'"sealed"',byteLength:bytes.byteLength,sha256:await clipSelectionBytesHash(bytes)};},async read(ref){const bytes=objects.get(ref.storageKey);if(!bytes || ref.etag!=='"sealed"')throw Error("Object precondition");return bytes.slice();}};
    const preparation=createClipSelectionPreparation({database: () => db,storage,provider:{model:"gpt-6-luna",reasoningEffort:"medium",maxOutputTokens:32000},editorProvider:{model:"gpt-6.1-terra",reasoningEffort:"low"},guidance:{async promptLine(){return "Frozen guidance";}}});
    const prepared=await preparation.prepare(base);if(prepared.kind!=="prepared")throw Error("Selection not prepared");expect(prepared.windows).toHaveLength(5);
    const lifecycle=createClipSelectionLifecycle({database: () => db,maxInFlightRequests:2,maxEstimatedTokens:1000000});
    const control=createClipSelectionControl({preparation,lifecycle,storage,deliver:async()=>{},releaseDatabase:async()=>{},provider:{async generate(){providerCalls++;return {kind:"completed",content:'{"clips":[]}',tokensUsed:117,inputTokens:100,outputTokens:17,providerRequestId:"captured-paid-request",rateLimitHeaders:{}};}}});
    await control.runWindow(prepared.windows[0]!);
    // Slot 0 is the one paid result; slot 1 is retried twice; slots 2-4 stay queued and never reach the provider.
    let retryReference=prepared.windows[1]!;
    for(let i=0;i<2;i++){
      const acquired=await lifecycle.admit(retryReference,{owner:crypto.randomUUID()});if(acquired.kind!=="acquired")throw Error("Window not admitted");await lifecycle.start(acquired.attempt,{minRemainingMs:1});
      const retry=await lifecycle.retry(acquired.attempt,{code:"openai_rate_limited",dueAt:new Date(0)});if(retry.kind!=="retried")throw Error("Window not retried");
      retryReference=(await readExecutionDispatch(db,retry.dispatchIds[0]!))!.reference;
    }
    const old=await db.clipSelectionWindow.findMany({where:{workflowRunId:run.id},orderBy:{windowIndex:"asc"}});expect(old.map(row=>row.attemptCount)).toEqual([1,2,0,0,0]);
    await db.project.update({where:{id:project.id},data:{title:"A later display title"}});
    const captured=await capturedExecutionSnapshotFixture(db);let lose=false;const registrations:string[][]=[];
    const restore=new ExecutionRestoreService({database:db,register:async ids=>{registrations.push([...ids]);if(lose)throw Error("Lost transformed ACK");},
      phases:{...Object.fromEntries(EXECUTION_RESTORE_PHASES.map(phase=>[phase,async()=>({processed:0,next:null})])),attempts:revokeRestoredAttemptsPage,workflows:(tx,page)=>restoreWorkflowRunsPage(tx,{...page,after:page.after??{at:floor!.at,id:"00000000-0000-0000-0000-000000000000"}})},prepare:{selection:createSelectionRestorePreparation({database:db,storage})}});
    let reference=(await restore.begin(captured)).reference;
    for(let i=0;i<10 && !reference.subject.id.includes(".selection");i++){const result=await restore.run(reference);reference=(await readExecutionDispatch(db,result.dispatchIds.at(-1)!))!.reference;}
    expect(reference.subject.id).toContain(".selection");const writesBefore=writes;
    await db.transcript.update({where:{projectId:project.id},data:{text:"Changed without the captured revision"}});
    await expect(restore.run(reference)).rejects.toThrow("restore_selection_input_unavailable");expect(writes).toBe(writesBefore);
    await db.transcript.update({where:{projectId:project.id},data:{text:"A completed frozen transcript"}});
    const saved=objects.get(old[0]!.resultStorageKey!)!;objects.set(old[0]!.resultStorageKey!,new Uint8Array());
    await expect(restore.run(reference)).rejects.toThrow("Selection object checksum mismatch");expect(writes).toBe(writesBefore);objects.set(old[0]!.resultStorageKey!,saved);
    lose=true;
    // Interleaving 12: the locked snapshot takes the old window rows before it plans any cleanup obligation.
    let release!:()=>void,markHeld!:(pid:number)=>void;const released=new Promise<void>(resolve=>{release=resolve;}),held=new Promise<number>(resolve=>{markHeld=resolve;});
    const holder=db.$transaction(async tx=>{await tx.$queryRaw`SELECT id FROM "ClipSelectionWindow" WHERE id=${old[1]!.id}::uuid FOR UPDATE`;const [session]=await tx.$queryRaw<Array<{pid:number}>>`SELECT pg_backend_pid() AS pid`;markHeld(session!.pid);await released;});
    const pid=await held,obligations=()=>db.mediaCleanupObligation.count({where:{projectId:project.id}}),planned=await obligations();
    const restoring=expect(restore.run(reference)).rejects.toThrow("Lost transformed ACK");
    try{
      let blocked=false;for(let count=0;count<200&&!blocked;count++){const [activity]=await db.$queryRaw<Array<{blocked:boolean}>>`SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE ${pid}::integer = ANY(pg_blocking_pids(pid))) AS blocked`;blocked=activity!.blocked;if(!blocked)await new Promise(resolve=>setTimeout(resolve,5));}
      expect(blocked).toBe(true);expect(await obligations()).toBe(planned);
    }finally{release();await holder;}
    await restoring;
    const current=await db.clipSelectionWindow.findMany({where:{workflowRunId:run.id,workflowGeneration:2},orderBy:{windowIndex:"asc"}});
    expect(current).toHaveLength(5);expect(current.map(row=>row.attemptCount)).toEqual([1,2,0,0,0]);expect(current.map(row=>row.operationDeadlineAt)).toEqual(old.map(row=>row.operationDeadlineAt));
    expect(current[0]).toMatchObject({status:"completed",tokensUsed:117,providerRequestId:"captured-paid-request",attemptToken:null,executorOwner:null});expect(current[1]).toMatchObject({status:"queued",attemptToken:null,executorOwner:null,generation:old[1]!.generation+1});
    for(const [index,row] of current.slice(2).entries())expect(row).toMatchObject({status:"queued",attemptToken:null,executorOwner:null,tokensUsed:null,resultStorageKey:null,generation:old[index+2]!.generation+1});
    expect(current[0]!.resultHash).not.toBe(old[0]!.resultHash);expect(current[0]!.resultStorageKey).not.toBe(old[0]!.resultStorageKey);
    expect(await db.clipSelectionWindow.findUniqueOrThrow({where:{id:old[0]!.id}})).toEqual(old[0]!);
    expect(await db.executionAttempt.count({where:{dispatch:{subjectId:{in:current.map(row=>row.id)}}}})).toBe(0);
    const row=current[0]!,newInput={storageKey:row.inputStorageKey,etag:row.inputEtag,sha256:row.inputChecksumSha256,byteLength:Number(row.inputByteLength)},parent=await db.workflowRun.findUniqueOrThrow({where:{id:run.id}});
    const capsule=await decodeClipSelectionInput(await storage.read(newInput),newInput,{...run,generation:parent.generation,deploymentEpoch:parent.deploymentEpoch,inputHash:await db.$transaction(tx=>readWorkflowRunInputHash(tx,parent,1))});
    expect(capsule.planning.projectTitle).toBe("Original frozen title");expect(capsule.planning.audienceDataLine).toBe("Frozen guidance");
    const resultRef={storageKey:row.resultStorageKey!,etag:row.resultEtag!,sha256:row.resultHash!,byteLength:Number(row.resultByteLength!)};
    expect(await decodeClipSelectionResult(await storage.read(resultRef),resultRef,{parentId:run.id,parentGeneration:2,selectionHash:row.selectionHash,windowIndex:0})).toMatchObject({tokensUsed:117,providerRequestId:"captured-paid-request",clips:[]});
    expect(writes-writesBefore).toBe(2);lose=false;await restore.run(reference);expect(writes-writesBefore).toBe(2);expect(providerCalls).toBe(1);expect(registrations.at(-1)).toEqual(registrations.at(-2));
    expect(await db.executionDispatch.count({where:{deploymentEpoch:parent.deploymentEpoch,kind:{not:"maintenance"}}})).toBe(0);
    const finalPage={snapshotEpoch:captured.expectedEpoch,fenceAboveEpoch:captured.expectedEpoch,deploymentEpoch:parent.deploymentEpoch,cutoff:(await db.executionEpoch.findUniqueOrThrow({where:{id:1}})).changedAt,after:{at:floor!.at,id:"00000000-0000-0000-0000-000000000000"},limit:8};await db.$transaction(tx=>redispatchWorkflowPage(tx,finalPage));const windows=await db.$transaction(tx=>redispatchSelectionPage(tx,finalPage));
    // The four queued rows, a driver and an operation-deadline dispatch each, fit one page of eight rows.
    expect(windows.dispatchIds).toHaveLength(8);expect(windows.next).toBeNull();expect(providerCalls).toBe(1);
    await db.workspace.delete({where:{id:workspace.id}});
  });
  test("a completed preparation rebinds verified outputs without inventing a native execution or resetting its charge",async()=>{
    await db.executionEpoch.update({where:{id:1},data:{admissionOpen:true}});
    const [floor]=await db.$queryRaw<Array<{at:Date}>>`SELECT clock_timestamp() AT TIME ZONE 'UTC' AS at`;
    const user=await db.user.create({data:{clerkId:`restore-prep-${crypto.randomUUID()}`}}),workspace=await db.workspace.create({data:{ownerUserId:user.id,name:"Prepared source"}}),epoch=(await db.executionEpoch.findUniqueOrThrow({where:{id:1}})).epoch;
    const probe={durationSec:20,video:null,audio:{sampleRate:48000,channels:2},facts:{format:{name:"matroska",startTimeSec:0,durationSec:20,sizeBytes:1000,bitRate:null},attachedPictureCount:0,videos:[],audios:[{index:0,codec:"opus",profile:null,timeBase:null,startPts:null,startTimeSec:0,durationTs:null,durationSec:20,endTimeSec:20,frameCount:null,bitRate:null,sampleRate:48000,channels:2,channelLayout:"stereo",sampleFormat:"fltp",initialPadding:null,trailingPadding:null}]}};
    const project=await db.project.create({data:{workspaceId:workspace.id,title:"Source",sourceMediaUrl:"r2://source",ingestStatus:"ready",sourceProbe:probe,sourceSizeBytes:1000n,sourceDurationSeconds:20}});
    const sourceJob=await db.ingestJob.create({data:{projectId:project.id,jobType:"link_import",payload:{},status:"completed",completedAt:new Date(),generationHandoffAt:new Date(),deploymentEpoch:epoch,attemptCount:1}});
    const sourceToken=crypto.randomUUID(),sourceOwner=crypto.randomUUID(),sourceRef=(await db.$transaction(tx=>appendExecutionDispatch(tx,{kind:"modal_execution",subject:{kind:"ingest_job",id:sourceJob.id},deploymentEpoch:epoch,generation:1,inputHash:"a".repeat(64),dueAt:new Date(0)}))).reference;
    await db.executionAttempt.create({data:{attemptToken:sourceToken,dispatchId:sourceRef.dispatchId,deploymentEpoch:epoch,generation:1,inputHash:sourceRef.inputHash,functionName:"fetch_source",owner:sourceOwner,leaseExpiresAt:new Date(Date.now()+120000),processStartedAt:new Date(),status:"completed",finishedAt:new Date(),operationDeadlineAt:new Date(Date.now()+45*60000)}});
    const source=await db.executionArtifact.create({data:{attemptToken:sourceToken,owner:sourceOwner,role:"source_video",bindingHash:"b".repeat(64),storageKey:`execution/${epoch}/${sourceToken}/${sourceOwner}/source_video`,contentType:"video/webm",maxBytes:1000n,byteLength:1000n,checksumSha256:"c".repeat(64),etag:'"source"',grantExpiresAt:new Date(Date.now()+60000),committedAt:new Date(),sourceVideoBinding:{projectId:project.id,sourceRevision:1,mediaIdentity:{provider:"upload",mediaId:sourceJob.id},audioTrack:null,probe,wholeSource:true,audioStartTimeSec:0,videoStartTimeSec:null,probeVersion:"normalized-probe-1",toolchainFingerprint:"e".repeat(64)}}});
    await db.project.update({where:{id:project.id},data:{sourceStorageKey:source.storageKey}});
    const workSet=crypto.randomUUID(),run=await db.workflowRun.create({data:{projectId:project.id,stage:"clip_rendering",status:"waiting",idempotencyKey:crypto.randomUUID(),deploymentEpoch:epoch,renderWorkSetGeneration:workSet,renderWorkSetFrozenAt:new Date(),requestedCount:1}});
    const doc=editorDocumentSchema.parse({...documents.cases["solo-auto-vertical"].document,clipEndSec:10});
    const clip=await db.clip.create({data:{projectId:project.id,workflowRunId:run.id,index:0,...encodeClipEditorDocumentForStorage(doc,{durationSec:20,wholeSource:false}),hookText:"fixture",reasoning:"fixture",category:"hook",viralityScore:50,hookStrengthScore:50,emotionalIntensityScore:50,pacingScore:50,durationOptimalityScore:50,tiktokScore:50,youtubeScore:50,instagramScore:50,llmProvider:"fixture",llmModel:"fixture"}});
    const variant=await db.clipRender.create({data:{clipId:clip.id,workflowRunId:run.id,editorRevision:clip.editorRevision,aspectRatio:"ratio_9_16",resolution:"720p"}}),group=await db.renderGroup.create({data:{workflowRunId:run.id,workSetGeneration:workSet,clipId:clip.id,deploymentEpoch:epoch,exportIdentity:renderGroupExportIdentity({clipId:clip.id,exportId:null,editorRevision:clip.editorRevision,resolution:"720p",watermark:true}),operationDeadlineAt:new Date(Date.now()+45*60000),members:{create:{clipRenderId:variant.id}}}});
    const groupRef=(await db.$transaction(tx=>appendExecutionDispatch(tx,{kind:"operation_driver",subject:{kind:"render_group",id:group.id},generation:1,deploymentEpoch:epoch,inputHash:"d".repeat(64),dueAt:group.createdAt}))).reference;
    const objects=new Map<string,Uint8Array>(),metadata=new Map<string,{etag:string;byteLength:number;sha256:string}>();let writes=0;
    const storage:PrivateJsonStorage={async write(key,bytes){if(objects.has(key))throw Error("Immutable destination exists");writes++;const value={etag:'"sealed"',byteLength:bytes.byteLength,sha256:await clipSelectionBytesHash(bytes)};objects.set(key,bytes.slice());metadata.set(key,value);return value;},async read(ref){const bytes=objects.get(ref.storageKey),stored=metadata.get(ref.storageKey);if(!bytes||!stored||stored.etag!==ref.etag)throw Error("Object changed");return bytes.slice();},async inspect(plan){const value=metadata.get(plan.storageKey);return value&&value.sha256===plan.sha256&&value.byteLength===plan.byteLength?value:null;}};
    const service=new ClipPreparationService(db,{toolchainFingerprint:"e".repeat(64),engineHash:await clipPreparationEngineHash("e".repeat(64)),storage,register:async()=>{}}),admitted=await service.admitForGroup(groupRef),oldJob=await db.clipPreparation.findUniqueOrThrow({where:{id:admitted.preparationId}});
    const inputRef={storageKey:oldJob.inputStorageKey,etag:oldJob.inputEtag,byteLength:Number(oldJob.inputByteLength),sha256:oldJob.inputChecksumSha256},input=await decodeClipPreparationInput(await storage.read(inputRef),inputRef),window=previewWindowOf(input.window);
    const token=crypto.randomUUID(),owner=crypto.randomUUID(),nativeRef=(await db.$transaction(tx=>appendExecutionDispatch(tx,{kind:"modal_execution",subject:{kind:"clip_preparation",id:oldJob.id},deploymentEpoch:epoch,generation:oldJob.generation,inputHash:oldJob.inputHash,dueAt:oldJob.createdAt}))).reference;
    await db.executionAttempt.create({data:{attemptToken:token,dispatchId:nativeRef.dispatchId,deploymentEpoch:epoch,generation:1,inputHash:oldJob.inputHash,functionName:"prepare_clip",owner,leaseExpiresAt:new Date(Date.now()+120000),processStartedAt:new Date(),status:"running",operationDeadlineAt:oldJob.operationDeadlineAt}});
    await db.clipPreparation.update({where:{id:oldJob.id},data:{status:"running",attemptToken:token,executorOwner:owner,leaseExpiresAt:new Date(Date.now()+120000),chargedAttempts:1}});
    const previewKey=`execution/${epoch}/${token}/${owner}/clip_preview/${crypto.randomUUID()}.mp4`,preview=await db.executionArtifact.create({data:{attemptToken:token,owner,role:"clip_preview",bindingHash:oldJob.bindingHash,storageKey:previewKey,contentType:"video/mp4",maxBytes:1000n,byteLength:1000n,checksumSha256:"f".repeat(64),etag:'"preview"',grantExpiresAt:new Date(Date.now()+60000),committedAt:new Date()}});
    const result={version:1 as const,preparationId:oldJob.id,bindingHash:oldJob.bindingHash,preview:{artifactId:preview.id,startSec:window.startSec,durationSec:window.durationSec},peaks:{state:"unavailable" as const,reason:"peaks_unavailable" as const},layout:{version:2 as const,engine:"scene-evidence-v2" as const,sourceIdentity:compositionAssetRef("source",project.id),analyzedAtISO:new Date().toISOString(),state:"failed" as const,reason:"analysis_unavailable" as const}},manifest=await encodeClipPreparationResult(result),manifestKey=`execution/${epoch}/${token}/${owner}/layout_evidence/${crypto.randomUUID()}`;
    const evidence=await db.executionArtifact.create({data:{attemptToken:token,owner,role:"layout_evidence",bindingHash:oldJob.bindingHash,storageKey:manifestKey,contentType:"application/json",maxBytes:BigInt(manifest.byteLength),byteLength:BigInt(manifest.byteLength),checksumSha256:manifest.sha256,etag:'"manifest"',grantExpiresAt:new Date(Date.now()+60000),committedAt:new Date()}});
    const readyObjects={preview:{storageKey:preview.storageKey,etag:preview.etag!,byteLength:Number(preview.byteLength),sha256:preview.checksumSha256!},peaks:null,manifest:{storageKey:evidence.storageKey,etag:evidence.etag!,byteLength:Number(evidence.byteLength),sha256:evidence.checksumSha256!}};
    await db.clipPreparation.update({where:{id:oldJob.id},data:{status:"completed",completedAt:new Date(),executorOwner:null,leaseExpiresAt:null,result,readyObjects}});await db.executionAttempt.update({where:{attemptToken:token},data:{status:"completed",finishedAt:new Date()}});
    await db.clip.update({where:{id:clip.id},data:{previewStorageKey:preview.storageKey,previewStartSec:window.startSec,previewDurationSec:window.durationSec}});
    const historical=await db.clipPreparation.findUniqueOrThrow({where:{id:oldJob.id}}),captured=await capturedExecutionSnapshotFixture(db);
    const scope=(page:Parameters<typeof restoreWorkflowRunsPage>[1])=>({...page,after:page.after??{at:floor!.at,id:"00000000-0000-0000-0000-000000000000"}});
    const restore=new ExecutionRestoreService({database:db,register:async()=>{},phases:{...Object.fromEntries(EXECUTION_RESTORE_PHASES.map(phase=>[phase,async()=>({processed:0,next:null})])),attempts:revokeRestoredAttemptsPage,workflows:(tx,page)=>restoreWorkflowRunsPage(tx,scope(page)),render_groups:(tx,page)=>restoreRenderGroupsPage(tx,scope(page)),preparation_links:(tx,page)=>createPreparationLinkRestore(service)(tx,scope(page))},prepare:{preparation:async(reference,page)=>{const prepared=await createPreparationRestorePreparation({database:db,storage,service})(reference,scope(page));return {apply:(tx,page)=>prepared.apply(tx,scope(page))};}}});
    let reference=(await restore.begin(captured)).reference;for(let i=0;i<10&&!reference.subject.id.includes(".preparation");i++){const step=await restore.run(reference);reference=(await readExecutionDispatch(db,step.dispatchIds.at(-1)!))!.reference;}expect(reference.subject.id).toContain(".preparation");
    const writesBefore=writes;const transformed=await restore.run(reference);const restored=await db.clipPreparation.findFirstOrThrow({where:{clipId:clip.id,bindingHash:oldJob.bindingHash,deploymentEpoch:captured.expectedEpoch+1}});
    expect(restored).toMatchObject({status:"completed",attemptToken:null,executorOwner:null,chargedAttempts:1,operationDeadlineAt:historical.operationDeadlineAt,createdAt:historical.createdAt});expect(restored.id).not.toBe(oldJob.id);expect(restored.readyObjects).toMatchObject({preview:readyObjects.preview,peaks:null});
    expect(await db.clipPreparation.findUniqueOrThrow({where:{id:oldJob.id}})).toEqual(historical);expect(await db.executionAttempt.count({where:{dispatch:{subjectId:restored.id}}})).toBe(0);
    const reboundInput={storageKey:restored.inputStorageKey,etag:restored.inputEtag,sha256:restored.inputChecksumSha256,byteLength:Number(restored.inputByteLength)},rebound=await decodeClipPreparationInput(await storage.read(reboundInput),reboundInput);
    expect(rebound).toEqual({...input,preparationId:restored.id});const refs=restored.readyObjects as typeof readyObjects;expect(await decodeClipPreparationResult(await storage.read(refs.manifest),refs.manifest)).toEqual({...result,preparationId:restored.id});
    expect(writes-writesBefore).toBe(2);await restore.run(reference);expect(writes-writesBefore).toBe(2);expect(await db.executionDispatch.count({where:{deploymentEpoch:captured.expectedEpoch+1,kind:{not:"maintenance"}}})).toBe(0);
    const link=(await readExecutionDispatch(db,transformed.dispatchIds.at(-1)!))!.reference;await restore.run(link);expect((await db.renderGroup.findUniqueOrThrow({where:{id:group.id}})).preparationId).toBe(restored.id);
    const redispatchPage={snapshotEpoch:captured.expectedEpoch,fenceAboveEpoch:captured.expectedEpoch,deploymentEpoch:captured.expectedEpoch+1,cutoff:(await db.executionEpoch.findUniqueOrThrow({where:{id:1}})).changedAt,after:{at:floor!.at,id:"00000000-0000-0000-0000-000000000000"},limit:8};
    await db.$transaction(tx=>redispatchWorkflowPage(tx,redispatchPage));const groupWakes=await db.$transaction(tx=>redispatchRenderGroupPage(tx,redispatchPage));expect(groupWakes.dispatchIds).toHaveLength(1);const reboundGroup=(await readExecutionDispatch(db,groupWakes.dispatchIds![0]!))!.reference;
    expect(await service.readReadyForGroup(reboundGroup)).toMatchObject({preparationId:restored.id,preview:readyObjects.preview,result:{...result,preparationId:restored.id}});

    await db.workspace.delete({where:{id:workspace.id}});
  });

});
