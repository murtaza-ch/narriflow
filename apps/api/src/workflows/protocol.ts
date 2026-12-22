import { z } from "zod";
import { executionDeadlineSchema, executionDispatchReferenceSchema, type ExecutionDispatchKind, type ExecutionDispatchReference, type ExecutionSubjectKind } from "@narriflow/validators/execution";
import { executionDispatchContinuationId } from "@narriflow/services/execution-dispatch";

export const WORKFLOW_METADATA_MAX_BYTES = 64 * 1024;
export const WORKFLOW_DISPATCH_EVENT = "dispatch";
/** Retries wait 6, 12 ... 60 seconds, about 5.5 minutes in all, so a short database
 * or scheduler outage does not close the instance. Commands are safe to repeat:
 * each one re-reads the ledger and mutates only behind its receipt or fence. */
export const WORKFLOW_COMMAND_STEP = { retries: { limit: 10, delay: "6 seconds", backoff: "linear" }, timeout: "2 minutes" } as const;
/** A clip selection window command holds one provider call and its settlement. This is
 * only a ceiling: the window's own lease and abort end the call sooner. */
export const WORKFLOW_SELECTION_COMMAND_STEP = { ...WORKFLOW_COMMAND_STEP, timeout: "9 minutes" } as const;
export type WorkflowKind = "import_pipeline" | "render_run" | "operation_driver";
/** A continuation must remain runnable after its domain's main Workflow has completed, so the
 * dispatch UUID is its identity. Only a clip selection window still gets an instance under it. */
export function dispatchContinuationInstanceId(reference: ExecutionDispatchReference): string {
  return executionDispatchContinuationId(reference);
}
/** One executor lease: long enough for the waiter to finish the same command, and the
 * longest a wake is delayed when that waiter was lost after it accepted the event. */
export const WAKE_BACKUP_DELAY_MS = 120_000;
/** These wakes only ask the subject's own waiting instance to read the ledger again. Any other
 * wake carries its own work (a cursor, a deadline, a claim) and always runs at once. */
export function wakeRepeatsWaiter(reference: ExecutionDispatchReference, wakeKind: string | null): boolean {
  if (wakeKind === null) return false;
  if (reference.kind === "render_run") return reference.subject.kind === "workflow_run" && /^group_[a-f0-9]{32}$/.test(wakeKind);
  if (reference.kind !== "operation_driver") return false;
  if (reference.subject.kind === "render_group") return ["execution_finished", "preparation_outcome", "capacity_granted"].includes(wakeKind);
  return reference.subject.kind === "workflow_run" && /^sel_[a-f0-9]{32}$/.test(wakeKind);
}
export const workflowDispatchEventSchema = z.strictObject({
  reference: executionDispatchReferenceSchema,
  wakeKind: z.string().regex(/^[a-z][a-z0-9_.-]{0,39}$/),
  deadlineKind: z.enum(["lease", "operation", "provider_submission", "provider_result", "retry"]).nullable(),
  observedDeadlineAt: z.string().datetime().nullable(),
});
export type WorkflowDispatchEvent = z.infer<typeof workflowDispatchEventSchema>;
export const workflowDirectiveSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("complete"), disposition: z.enum(["terminal", "superseded"]) }),
  z.strictObject({ type: z.literal("wait"), until: z.string().datetime(), deliveryId: z.string().uuid(), deadline: executionDeadlineSchema.optional() }),
  z.strictObject({ type: z.literal("sleep"), until: z.string().datetime() }),
]);
export type WorkflowDirective = z.infer<typeof workflowDirectiveSchema>;
const workflowWakeSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("start") }),
  z.strictObject({ type: z.literal("dispatch"), delivery: workflowDispatchEventSchema }),
  z.strictObject({ type: z.literal("deadline"), until: z.string().datetime(), deliveryId: z.string().uuid(), deadline: executionDeadlineSchema.optional() }),
  z.strictObject({ type: z.literal("timer"), until: z.string().datetime() }),
]);
export type WorkflowWake = z.infer<typeof workflowWakeSchema>;
/** `instanceId` is the running Workflow instance, the same for every command and step retry of it.
 * A command the wake Queue runs carries its dispatch's continuation identity. */
export const workflowCommandSchema = z.strictObject({ reference: executionDispatchReferenceSchema, wake: workflowWakeSchema, instanceId: z.string().min(1).max(100) });
export type WorkflowCommand = z.infer<typeof workflowCommandSchema>;
/** A command re-reads the ledger and releases all coordinator claims before
 * returning wait metadata. A replayed directive grants no mutation authority. */
export type WorkflowCommandHandler = (command: WorkflowCommand) => Promise<WorkflowDirective>;
export type WorkflowHandlerRegistry = Partial<Record<ExecutionDispatchKind, Partial<Record<ExecutionSubjectKind, WorkflowCommandHandler>>>>;
export function assertMetadataBound(input: unknown): void {
  if (new TextEncoder().encode(JSON.stringify(input)).byteLength > WORKFLOW_METADATA_MAX_BYTES) throw new Error("workflow_metadata_limit");
}
