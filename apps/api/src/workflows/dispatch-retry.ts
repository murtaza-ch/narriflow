import {databaseBusy} from '@narriflow/db/client';
import {ExecutionDispatchPendingError} from '@narriflow/services/execution-dispatch';
import {isExpectedDomainFailure} from '@narriflow/services/expected-domain-failure';
import {WorkflowAttemptLost} from '@narriflow/services/workflow-attempt-contract';
import type {WorkflowDirective} from './protocol';
/** The operation unwinds its database scope before this durable wait is
 * returned. It is a wait, not a sleep: a wake that arrives meanwhile is acted on
 * at once. Uncertain failures retain ordinary Workflow failure handling. */
export async function runWorkflowCommand(deliveryId:string,operation:()=>Promise<WorkflowDirective>):Promise<WorkflowDirective>{
 try{return await operation();}catch(error){
  if(error instanceof ExecutionDispatchPendingError)return{type:'wait',until:error.retryAt.toISOString(),deliveryId};
  throw error;
 }
}

/** A pending delivery is a planned retry, a domain refusal is an answer, a lost attempt is the fence
 * stopping a stale owner, and a busy database is load that the step's ordinary retry rides out (its
 * `db_slot_timeout` line counts it). None is a fault. */
export function workflowCommandFault(failure:unknown):boolean{
 return !(failure instanceof ExecutionDispatchPendingError)&&!(failure instanceof WorkflowAttemptLost)&&!isExpectedDomainFailure(failure)&&!databaseBusy(failure);
}
