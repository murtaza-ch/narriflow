/** Maintenance subjects the maintenance runtime runs (`createExecutionMaintenanceRuntime().run`): the sweep (`mt1`), the
 * restore (`rs2`), Project retention (`pr1`), pending Workspace expiry (`pw1`) and the Workspace closure inventory (`wc1`).
 * Keep in step with that runtime's `run`; any other maintenance subject belongs to another handler. */
const MAINTENANCE_RUNTIME_SUBJECT = /^(?:mt1|rs2|pr1|pw1|wc1)\./;

export function isMaintenanceRuntimeSubject(subjectId: string): boolean {
  return MAINTENANCE_RUNTIME_SUBJECT.test(subjectId);
}
