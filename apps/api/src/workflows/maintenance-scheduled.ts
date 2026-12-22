import { createDatabaseScope, type DatabaseScope, type DatabaseSlotPriority, withDatabaseScope } from "@narriflow/db/client";
import type { createExecutionMaintenanceRuntime } from "@narriflow/services/execution-maintenance-runtime";
import { withExecutionDispatches } from "@narriflow/services/execution-dispatch-runtime";
import { logFailure } from "@narriflow/services/log-failure";
import { databaseConnectionString } from "../database-lane";
import type { ApiWorkerBindings } from "../worker-bindings";
import { withWorkerServices, workerServiceEnvironment } from "../worker-services";
import { armSweep } from "./sweep";

type MaintenanceRuntime = Pick<Awaited<ReturnType<typeof createExecutionMaintenanceRuntime>>, "scheduled">;
interface ScheduledDependencies {
  createRuntime(): Promise<MaintenanceRuntime>;
  /** Hourly, after registration is confirmed, so a failed run sends no healthy ping.
   * Its counted windows end at `scheduledAt`, so consecutive ticks neither gap nor overlap. */
  checkHealth?(scheduledAt: Date): Promise<void>;
  /** Hourly even after a failed run. It pages from its own cursor, so a skipped run only delays events. */
  forwardEvents?(scheduledAt: Date): Promise<void>;
  /** Daily even after a failed run: the summary reads committed rows, not the run. */
  summarizeDay?(scheduledAt: Date): Promise<void>;
  createScope?(connectionString: string, priority: DatabaseSlotPriority): DatabaseScope;
}

/** Cron only registers the first bounded metadata page. Wake messages own all
 * later pages, and each invocation closes its database scope before returning. */
export function createMaintenanceScheduledHandler(dependencies: ScheduledDependencies) {
  return async (controller: ScheduledController, bindings: ApiWorkerBindings, _context: ExecutionContext): Promise<void> => {
    if (bindings.ADMISSION_STATE === "fenced") return;
    const admissionState = bindings.ADMISSION_STATE;
    if (admissionState !== "open" && admissionState !== "closed") throw Error("maintenance_admission_configuration_invalid");
    const cadence = controller.cron === "0 * * * *" ? "hourly" : controller.cron === "0 0 * * *" ? "daily" : null;
    if (!cadence || !Number.isSafeInteger(controller.scheduledTime)) throw Error("maintenance_schedule_invalid");
    const scheduledAt = new Date(controller.scheduledTime);
    if (!Number.isFinite(scheduledAt.getTime())) throw Error("maintenance_schedule_invalid");
    await armSweep(bindings);
    await withWorkerServices(bindings, workerServiceEnvironment(bindings), () => withDatabaseScope(
      // Cron is never refused a Database Slot (it waits, then overdrafts): a refused run is not retried.
      (dependencies.createScope ?? ((connectionString, priority) => createDatabaseScope({ connectionString, priority })))(databaseConnectionString(bindings, "cron"), "cron"),
      async () => {
        const hourly = cadence === "hourly";
        try {
          await withExecutionDispatches(async () => { await (await dependencies.createRuntime()).scheduled({ cadence, scheduledAt, admissionState }); });
          if (hourly) await dependencies.checkHealth?.(scheduledAt);
        } catch (error) {
          logFailure("maintenance_cron_failed", error, { kind: cadence });
          throw error;
        } finally {
          if (hourly) await dependencies.forwardEvents?.(scheduledAt);
          else await dependencies.summarizeDay?.(scheduledAt);
        }
      },
    ));
  };
}
