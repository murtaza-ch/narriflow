import {expect,test} from 'bun:test';
import type {Prisma,PrismaClient} from '@prisma/client';
import {ExecutionDispatchPendingError,type ExecutionDispatchDeliveryResult} from './execution-dispatch';
import {deliverDispatchesRolling,withoutAcknowledgedDispatches,collectExecutionDispatch,withExecutionDispatches,executionRegistrationReceipt,ExecutionRegistrationPendingError} from './execution-dispatch-runtime';
const id='00000000-0000-0000-0000-000000000001';
const tx={} as Prisma.TransactionClient;
const database={executionDispatch:{findMany:async()=>[{id}]}} as unknown as PrismaClient;
test('a persisted prerequisite retry leaves dependent dispatches pending instead of bypassing its failure',async()=>{
 let deliveries=0;const pending=new ExecutionDispatchPendingError(new Date(Date.now()+1000));
 await expect(withExecutionDispatches(async()=>{collectExecutionDispatch(tx,id);throw pending;},{database,deliver:async()=>{deliveries++;}})).rejects.toBe(pending);
 expect(deliveries).toBe(0);
});
test('other postcommit failures still deliver their explicitly collected obligations',async()=>{
 let deliveries=0;const failure=Error('committed_callback_needs_wake');
 await expect(withExecutionDispatches(async()=>{collectExecutionDispatch(tx,id);throw failure;},{database,deliver:async ids=>{expect(ids).toEqual([id]);deliveries++;}})).rejects.toBe(failure);
 expect(deliveries).toBe(1);
});
test('an automatic flush preserves the known persisted retry for the Workflow boundary',async()=>{
 const pending=new ExecutionDispatchPendingError(new Date(Date.now()+1000));
 await expect(withExecutionDispatches(async()=>{collectExecutionDispatch(tx,id);return 'committed';},{database,deliver:async()=>{throw pending;}})).rejects.toBe(pending);
});

test('ordinary nested service work shares its collector while an independent RPC flushes its own committed IDs',async()=>{
 const outer='00000000-0000-0000-0000-000000000002',inner='00000000-0000-0000-0000-000000000003',calls:Array<{scope:string;ids:readonly string[]}>=[];
 const store={executionDispatch:{findMany:async(input:{where:{id:{in:string[]}}})=>input.where.id.in.map(id=>({id}))}} as unknown as PrismaClient;
 await withExecutionDispatches(async()=>{
  collectExecutionDispatch(tx,outer);
  await withExecutionDispatches(async()=>collectExecutionDispatch(tx,id),{database:store,deliver:async()=>{throw Error('nested service must not flush independently');}});
  await withExecutionDispatches(async()=>collectExecutionDispatch(tx,inner),{database:store,independent:true,deliver:async ids=>{calls.push({scope:'rpc',ids});}});
 },{database:store,deliver:async ids=>{calls.push({scope:'http',ids});}});
 expect(calls).toEqual([{scope:'rpc',ids:[inner]},{scope:'http',ids:[outer,id]}]);
});

test('registration failures retain only bounded reference identifiers from HTTP and MCP receipts',()=>{
 const projectId='11111111-1111-4111-8111-111111111111',jobId='22222222-2222-4222-8222-222222222222',taskId='33333333-3333-4333-8333-333333333333';
 expect(executionRegistrationReceipt({data:{projectId,operation:{kind:'intake',id:jobId},signedUrl:'PRIVATE_GRANT',transcript:'PRIVATE_TEXT'},private:'PRIVATE_PROVIDER'})).toEqual({projectId,operation:{kind:'intake',id:jobId}});
 expect(executionRegistrationReceipt({taskId,_meta:{'narriflow/operation':{projectId,domainKind:'generation',domainId:jobId},privateGrant:'PRIVATE_GRANT'},content:[{text:'PRIVATE_TEXT'}]})).toEqual({taskId,projectId,operation:{kind:'generation',id:jobId}});
 expect(executionRegistrationReceipt({projectId:'https://PRIVATE.invalid',queuedJobId:'x'.repeat(10000),operation:{kind:'unknown',id:jobId},taskId:'latest'})).toEqual({});
 const original=new ExecutionDispatchPendingError(new Date(Date.now()+5000)),failure=new ExecutionRegistrationPendingError({projectId},original);expect(failure.cause).toBe(original);expect(failure.retryAfterSeconds).toBeGreaterThanOrEqual(1);expect(failure.retryAfterSeconds).toBeLessThanOrEqual(5);
});

test('registration receipts retain REST upload and accepted-operation references without transfer or callback data',async()=>{
 const {restApiSchemas:{uploadResultSchema,acceptedProjectSchema}}=await import('@narriflow/validators');
 const uploadId='44444444-4444-4444-8444-444444444444',projectId='55555555-5555-4555-8555-555555555555',operationId='op_AAAAAAAAAAAAAAAAAAAAAAA';
 const operation={operationId,kind:'intake' as const,statusUrl:'https://api.test/operations/PRIVATE_STATUS'};
 const upload=uploadResultSchema.parse({upload:{uploadId,state:'queued_for_ingest',projectId,expiresAt:null,transfer:null,retryAfterSeconds:null,failureCode:null,operation}});
 expect(executionRegistrationReceipt(upload)).toEqual({uploadId,projectId,operationId});
 const accepted=acceptedProjectSchema.parse({projectId,operation,reviewUrl:'https://web.test/PRIVATE_REVIEW',callback:null});
 expect(executionRegistrationReceipt(accepted)).toEqual({projectId,operationId});
});

test('first-party export registration failure retains the same export and operation receipt only', () => {
 const exportId='66666666-6666-4666-8666-666666666666',receiptId='77777777-7777-4777-8777-777777777777';
 expect(executionRegistrationReceipt({export:{id:exportId,downloadUrl:'PRIVATE_GRANT',variants:[{transcript:'PRIVATE_TEXT'}]},receiptId,private:'PRIVATE_PROVIDER'})).toEqual({exportId,receiptId,operation:{kind:'export',id:exportId}});
});

/** Deliveries a test ends one by one. */
function deliveries(){
 const started:string[]=[],waiting=new Map<string,{resolve(result:ExecutionDispatchDeliveryResult):void;reject(error:Error):void}>();
 const settle=async()=>{await new Promise(resolve=>setTimeout(resolve,0));};
 return {started,deliver:(dispatchId:string)=>{started.push(dispatchId);return new Promise<ExecutionDispatchDeliveryResult>((resolve,reject)=>{waiting.set(dispatchId,{resolve,reject});});},
  end:async(dispatchId:string,result:Partial<ExecutionDispatchDeliveryResult>={status:'acknowledged'})=>{waiting.get(dispatchId)!.resolve({dispatchId,...result} as ExecutionDispatchDeliveryResult);await settle();},
  fail:async(dispatchId:string)=>{waiting.get(dispatchId)!.reject(Error('network'));await settle();}};
}
test('a finished delivery starts the next one at once, with at most four in flight',async()=>{
 const run=deliveries(),done=deliverDispatchesRolling(['a','b','c','d','e','f'],run.deliver);
 expect(run.started).toEqual(['a','b','c','d']);
 await run.end('c');expect(run.started).toEqual(['a','b','c','d','e']);
 await run.end('a',{status:'superseded'});expect(run.started).toEqual(['a','b','c','d','e','f']);
 for(const item of ['b','d','e','f'])await run.end(item);
 await expect(done).resolves.toBeUndefined();
});
test('after a pending delivery nothing new starts, the claimed ones still finish, and the earliest retry wins',async()=>{
 const run=deliveries(),late=new Date(90_000),early=new Date(60_000);let settled=false;
 const done=deliverDispatchesRolling(['a','b','c','d','e'],run.deliver).catch(error=>{settled=true;return error;});
 await run.end('a',{status:'pending',reason:'leased',retryAt:late} as Partial<ExecutionDispatchDeliveryResult>);
 await run.end('b');expect(settled).toBe(false);
 await run.end('c',{status:'pending',reason:'leased',retryAt:early} as Partial<ExecutionDispatchDeliveryResult>);await run.end('d');
 const error=await done;expect(error).toBeInstanceOf(ExecutionDispatchPendingError);expect((error as ExecutionDispatchPendingError).retryAt).toEqual(early);
 expect(run.started).toEqual(['a','b','c','d']);
});
test('an unavailable, missing or dead-lettered delivery outranks a pending one and stops new starts',async()=>{
 for(const ending of ['rejected','missing','dead_lettered'] as const){
  const run=deliveries(),done=deliverDispatchesRolling(['a','b','c','d','e'],run.deliver).catch(error=>error);
  await run.end('a',{status:'pending',reason:'leased',retryAt:new Date(1)} as Partial<ExecutionDispatchDeliveryResult>);
  if(ending==='rejected')await run.fail('b');else await run.end('b',{status:ending,errorCode:null} as Partial<ExecutionDispatchDeliveryResult>);
  await run.end('c');await run.end('d');
  expect(await done).toMatchObject({code:'scheduler_unavailable'});expect(run.started).toEqual(['a','b','c','d']);
 }
});
test('a large delivery drops only confirmed dispatches and keeps the order and any missing one',async()=>{
 const wheres:unknown[]=[];
 const store={executionDispatch:{findMany:async(input:{where:unknown})=>{wheres.push(input.where);return [{id:'b'},{id:'d'}];}}} as unknown as PrismaClient;
 expect(await withoutAcknowledgedDispatches(store,['a','b','missing','d','e'])).toEqual(['a','missing','e']);
 expect(wheres).toEqual([{id:{in:['a','b','missing','d','e']},acknowledgedAt:{not:null},destinationId:{not:null}}]);
});

test('a request hands over its progress event drains and Upload Session drivers, and waits only for the other obligations',async()=>{
 const drain='00000000-0000-0000-0000-000000000004',revocation='00000000-0000-0000-0000-000000000005',
  upload='00000000-0000-0000-0000-000000000006',ingest='00000000-0000-0000-0000-000000000007';
 const rows=[{id,kind:'render_run',subjectKind:'workflow_run',subjectId:id},{id:drain,kind:'project_progress',subjectKind:'maintenance',subjectId:'pe1.p.0.1'},
  {id:revocation,kind:'project_progress',subjectKind:'maintenance',subjectId:'v1.revocation'},
  {id:upload,kind:'operation_driver',subjectKind:'upload_session',subjectId:id},{id:ingest,kind:'import_pipeline',subjectKind:'ingest_job',subjectId:id}];
 const store={executionDispatch:{findMany:async()=>rows}} as unknown as PrismaClient;
 const run=async(deliverInBackground?:(ids:readonly string[])=>void)=>{
  const awaited:string[][]=[];
  const value=await withExecutionDispatches(async()=>{for(const row of rows)collectExecutionDispatch(tx,row.id);return 'accepted';},{database:store,deliver:async ids=>{awaited.push([...ids]);},deliverInBackground});
  return {value,awaited};
 };
 const drained:string[][]=[];
 expect(await run(ids=>{drained.push([...ids]);})).toEqual({value:'accepted',awaited:[[id,revocation,ingest]]});
 expect(drained).toEqual([[drain,upload]]);
 expect(await run()).toEqual({value:'accepted',awaited:[[id,drain,revocation,upload,ingest]]});
});
