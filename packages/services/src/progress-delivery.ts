import { AsyncLocalStorage } from "node:async_hooks";
import type { ProgressScope, WorkflowStageUpdatedEvent } from "@narriflow/validators/api/progress";
import type { ProgressRevocation } from "./progress-feed";

export interface ProgressDeliveryPort {
  /** To the Project channel, or (`projectId: null`) to the Workspace channel. */
  publish(scope: ProgressScope, event: WorkflowStageUpdatedEvent): Promise<void>;
  revoke(input: ProgressRevocation): Promise<void>;
  /** Every open socket of the Workspace channel re-reads its snapshot: a patch it should have had was not delivered. */
  resync(workspaceId: string): Promise<void>;
  registerContinuations(ids: readonly string[]): Promise<void>;
}
const delivery = new AsyncLocalStorage<ProgressDeliveryPort>();
export function withProgressDelivery<T>(port: ProgressDeliveryPort, operation: () => T): T { return delivery.run(port, operation); }
export function progressDeliveryPort(): ProgressDeliveryPort | null { return delivery.getStore() ?? null; }
