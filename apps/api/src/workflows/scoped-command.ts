import { NonRetryableError } from "cloudflare:workflows";
import { type DatabaseScope, withDatabaseScope } from "@narriflow/db/client";
import { withExecutionDispatches } from "@narriflow/services/execution-dispatch-runtime";
import { dispatchLogContext } from "@narriflow/services/execution-log-context";
import { logFailure } from "@narriflow/services/log-failure";
import type { ApiWorkerBindings } from "../worker-bindings";
import { withWorkerServices, workerServiceEnvironment } from "../worker-services";
import { runWorkflowCommand, workflowCommandFault } from "./dispatch-retry";
import { assertMetadataBound, workflowDirectiveSchema, type WorkflowCommand, type WorkflowDirective, type WorkflowHandlerRegistry } from "./protocol";
import { armSweep } from "./sweep";

export interface CommandScope {
  registry(): WorkflowHandlerRegistry;
  scope(): DatabaseScope;
}

/** Runs one bounded piece of work with the invocation's services, a fresh database scope and its own
 * dispatch flush. */
export function withCommandScope<Result>(env: ApiWorkerBindings, scope: () => DatabaseScope, work: () => Promise<Result>): Promise<Result> {
  return withWorkerServices(env, workerServiceEnvironment(env), () => withDatabaseScope(scope(), () => withExecutionDispatches(work)));
}

/** One domain command. A Workflow step and a wake message run it the same way. The sweep is armed
 * first, so whatever the command commits is covered. */
export async function runScopedCommand(env: ApiWorkerBindings, input: WorkflowCommand, { registry, scope }: CommandScope): Promise<WorkflowDirective> {
  const { reference } = input;
  await armSweep(env);
  return runWorkflowCommand(reference.dispatchId, () => withCommandScope(env, scope, async () => {
    // Construct the registry after entering the new scope. A factory may
    // resolve service ports here but cannot retain a prior command's client.
    try {
      const handler = registry()[reference.kind]?.[reference.subject.kind];
      if (!handler) throw new NonRetryableError(`unsupported_workflow_subject:${reference.kind}:${reference.subject.kind}`);
      const output = await handler(input);
      try { assertMetadataBound(output); return workflowDirectiveSchema.parse(output); }
      catch { throw new NonRetryableError("invalid_workflow_directive"); }
    } catch (failure) {
      // Non-faults are rethrown unlogged; the health check sees stuck work. A busy database stays a
      // plain retryable failure, so the command keeps its wake.
      if (workflowCommandFault(failure)) logFailure("workflow_command_failed", failure, { ...dispatchLogContext(reference) });
      throw failure;
    }
  }));
}
