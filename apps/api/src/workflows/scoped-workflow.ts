import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { createDatabaseScope } from "@narriflow/db/client";
import { executionDispatchIdentity } from "@narriflow/services/execution-dispatch";
import { executionDispatchReferenceSchema, type ExecutionDispatchReference } from "@narriflow/validators/execution";
import { canRunWhileFenced } from "./execution-fence";
import { databaseConnectionString } from "../database-lane";
import type { ApiWorkerBindings } from "../worker-bindings";
import { workflowDomainRegistry } from "./domain-runtime";
import { relayCommand, type RunCommand } from "./placed-relay";
import { type CommandScope, runScopedCommand } from "./scoped-command";
import { assertMetadataBound, dispatchContinuationInstanceId, workflowDispatchEventSchema, WORKFLOW_COMMAND_STEP, WORKFLOW_DISPATCH_EVENT, WORKFLOW_SELECTION_COMMAND_STEP, type WorkflowCommand, type WorkflowDirective, type WorkflowKind, type WorkflowWake } from "./protocol";

const MAX_COMMAND_STEPS = 512;
const WAIT_TIMEOUT_SKEW_MS = 5_000;
/** Runs one command of a step, in its own database scope. */
export function createStepCommand(command = (env: ApiWorkerBindings): CommandScope => ({
  registry: () => workflowDomainRegistry(env),
  scope: () => createDatabaseScope({ connectionString: databaseConnectionString(env, "workflow_step") }),
})): RunCommand {
  return (input, env) => runScopedCommand(env, input, command(env));
}
const runHere = createStepCommand();

/** Only one command is inside a scope. Workflows, not JavaScript timers, owns
 * every wait. Values kept between commands are validated references/metadata. */
export abstract class ScopedDomainWorkflow extends WorkflowEntrypoint<ApiWorkerBindings, ExecutionDispatchReference> {
  protected abstract readonly workflowKind: WorkflowKind;
  /** A command runs beside the database, except a selection window's: its provider call can keep it silent
   * for nine minutes, too long to hold one internal call open. */
  protected command(input: WorkflowCommand): Promise<WorkflowDirective> {
    return (input.reference.subject.kind === "clip_selection_window" ? runHere : relayCommand)(input, this.env);
  }

  override async run(event: Readonly<WorkflowEvent<ExecutionDispatchReference>>, step: WorkflowStep) {
    let reference: ExecutionDispatchReference;
    try { assertMetadataBound(event.payload); reference = executionDispatchReferenceSchema.parse(event.payload); }
    catch { throw new NonRetryableError("invalid_workflow_reference"); }
    if (this.env.ADMISSION_STATE === "fenced" && !canRunWhileFenced(reference)) throw new NonRetryableError("execution_fenced");
    const selectionWindow = reference.subject.kind === "clip_selection_window";
    // An Operation Driver also runs two kinds of work that are not its own instances: the continuation of
    // a selection window, whose command outlasts a wake message, and a Maintenance page an operator follows by id.
    const operationDriver = this.workflowKind === "operation_driver";
    const continuation = operationDriver && selectionWindow && event.instanceId === dispatchContinuationInstanceId(reference);
    if (reference.kind !== this.workflowKind && !(operationDriver && reference.kind === "maintenance")) throw new NonRetryableError("wrong_workflow_entrypoint");
    if (!continuation && event.instanceId !== (await executionDispatchIdentity(reference)).instanceId) throw new NonRetryableError("wrong_workflow_instance");
    const commandStep = selectionWindow ? WORKFLOW_SELECTION_COMMAND_STEP : WORKFLOW_COMMAND_STEP;
    let wake: WorkflowWake = { type: "start" };
    for (let index = 0; index < MAX_COMMAND_STEPS; index++) {
      const input: WorkflowCommand = { reference, wake, instanceId: event.instanceId };
      const directive = await step.do(`command-${index}`, commandStep, () => this.command(input));
      if (directive.type === "complete") return { reference, disposition: directive.disposition };
      const until = new Date(directive.until).getTime();
      if (directive.type === "sleep") {
        await step.sleepUntil(`sleep-${index}`, until);
        wake = { type: "timer", until: directive.until };
        continue;
      }
      if (until <= Date.now()) {
        wake = { type: "deadline", until: directive.until, deliveryId: directive.deliveryId, ...(directive.deadline ? { deadline: directive.deadline } : {}) };
        continue;
      }
      let received;
      try {
        received = await step.waitForEvent(`wait-${index}`, { type: WORKFLOW_DISPATCH_EVENT, timeout: Math.max(1_000, until - Date.now()) });
      } catch (cause) {
        // A platform error before the observed deadline is not an expiry. The platform's own timeout can fire a
        // moment before this clock reaches it, so the last seconds count as one: a command reads its deadline again.
        const early = until - Date.now();
        if (early > WAIT_TIMEOUT_SKEW_MS) throw cause;
        // Sleep to the deadline first, so repeated failures cannot spend the command budget.
        if (early > 0) await step.sleep(`late-${index}`, early);
        wake = { type: "deadline", until: directive.until, deliveryId: directive.deliveryId, ...(directive.deadline ? { deadline: directive.deadline } : {}) };
        continue;
      }
      try {
        assertMetadataBound(received.payload);
        const delivery = workflowDispatchEventSchema.parse(received.payload);
        if (delivery.reference.deploymentEpoch !== reference.deploymentEpoch || delivery.reference.generation !== reference.generation || delivery.reference.subject.kind !== reference.subject.kind || delivery.reference.subject.id !== reference.subject.id || delivery.reference.kind !== reference.kind || delivery.reference.inputHash !== reference.inputHash) throw new Error("scope mismatch");
        wake = { type: "dispatch", delivery };
      } catch { throw new NonRetryableError("invalid_workflow_wake"); }
    }
    throw new NonRetryableError("workflow_command_limit");
  }
}
