import {expect,test} from 'bun:test';
import {DatabaseBusyError,DatabaseScope,getPrismaClient} from '@narriflow/db/client';
import type {PrismaClient} from '@prisma/client';
import {ExecutionDispatchPendingError} from '@narriflow/services/execution-dispatch';
import {runWorkflowCommand,workflowCommandFault} from './dispatch-retry';
import {WORKFLOW_COMMAND_STEP} from './protocol';
test('a persisted delivery retry becomes a durable timer after its database scope closes',async()=>{
 const events:string[]=[],retryAt=new Date(Date.now()+1000);
 const output=await runWorkflowCommand(()=>new DatabaseScope({createClient:()=>{events.push('open');return{client:{} as PrismaClient,dispose:async()=>{events.push('close');}};}}).run(async()=>{getPrismaClient();throw new ExecutionDispatchPendingError(retryAt);}));
 expect(events).toEqual(['open','close']);expect(output).toEqual({type:'sleep',until:retryAt.toISOString()});
});
test('an uncertain failure remains a failed step instead of inventing a retry time',async()=>{
 const failure=Error('database_unavailable');await expect(runWorkflowCommand(async()=>{throw failure;})).rejects.toBe(failure);
});

test("a workflow command rides out a minutes-long outage with each wait capped near a minute", () => {
  const { limit, delay, backoff } = WORKFLOW_COMMAND_STEP.retries;
  const seconds = Number.parseInt(delay, 10);
  expect(backoff).toBe("linear");
  expect(seconds * limit).toBeLessThanOrEqual(60);
  expect(seconds * limit * (limit + 1) / 2).toBeGreaterThanOrEqual(300);
});

test("a busy database stays a plain retryable step failure, not a sleep, and is not logged as a fault", async () => {
  const busy = new DatabaseBusyError("background", 8_000);
  await expect(runWorkflowCommand(async () => { throw busy; })).rejects.toBe(busy);
  expect(busy.name).not.toBe("NonRetryableError");
  expect(workflowCommandFault(busy)).toBe(false);
  expect(workflowCommandFault({ code: "P2010", meta: { driverAdapterError: { cause: { originalCode: "55P03" } } } })).toBe(false);
  expect(workflowCommandFault(new ExecutionDispatchPendingError(new Date()))).toBe(false);
  expect(workflowCommandFault(Error("database_unavailable"))).toBe(true);
});
