import { runOperationalHealthCheck } from "@narriflow/services/operational-health";
import { runDailySummary } from "@narriflow/services/platform-metrics-report";
import { forwardProductEvents } from "@narriflow/services/product-events";
import { loadApiConfig } from "./config";
import { installWorkerFailureReporter, productEventSender } from "./failure-reporter-runtime";
import { createProductionApp } from "./runtime";
import { createApiWorker } from "./worker";
import { getWorkerMaintenanceRuntime } from "./workflows/maintenance-runtime";
import { createMaintenanceScheduledHandler } from "./workflows/maintenance-scheduled";
import { createWakeConsumer } from "./workflows/wake-consumer";

installWorkerFailureReporter();

export default {
  ...createApiWorker({
    createApp(environment, runInvocation) {
      return createProductionApp(loadApiConfig(environment), environment, runInvocation);
    },
  }),
  queue: createWakeConsumer(),
  scheduled: createMaintenanceScheduledHandler({ createRuntime: getWorkerMaintenanceRuntime, checkHealth: scheduledAt => runOperationalHealthCheck({ scheduledAt }),
    forwardEvents: scheduledAt => forwardProductEvents({ scheduledAt, send: productEventSender() }),
    summarizeDay: scheduledAt => runDailySummary({ scheduledAt }) }),
};

export { RateLimiter } from "./durable-objects/rate-limiter";

export { ProjectProgress } from "./durable-objects/project-progress";
export { LocalFetchMailbox } from "./durable-objects/local-fetch-mailbox";
export { DevelopmentBindings } from "./development-bindings";
export { ImportPipeline } from "./workflows/import-pipeline";
export { RenderRun } from "./workflows/render-run";
export { OperationDriver } from "./workflows/operation-driver";
