import { withServiceEnvironment } from "@narriflow/services/runtime-environment";
import { createDatabaseScope, databaseBusy, type DatabaseScope, type DatabaseSlotPriority, withDatabaseScope } from "@narriflow/db/client";
import { type ServiceEnvironment } from "@narriflow/services/runtime-environment";
import { withWorkerServices, workerServiceEnvironment } from "./worker-services";
export { workerServiceEnvironment } from "./worker-services";
import { healthResponse } from "./domains/platform/health";
import { databaseConnectionString } from "./database-lane";
import { executorWakeDelivery } from "./domains/execution/runtime";
import type { ApiWorkerBindings } from "./worker-bindings";
import { armSweep } from "./workflows/sweep";
import { executionRegistrationReceipt, ExecutionRegistrationPendingError, settleExecutionDispatches, withExecutionDispatches } from "@narriflow/services/execution-dispatch-runtime";
import { continuesAcceptedWork, drainingResponse } from "./http/drain";
import { firstPartyRefusalHeaders } from "./http/cors";
import { loadAdminOrigin, loadCorsAllowedOrigins } from "./config";
import { databaseBusyResponse, GENERIC_SERVER_MESSAGE, jsonError } from "./http/errors";
import { logFailure } from "@narriflow/services/log-failure";
import { readExecutionRegistrationReceipt, executionRegistrationFailureResponse } from "./http/execution-registration";
import { observeRequest, recordRequest, type RequestObservation } from "./http/logging";
import { alertUploadFailure } from "./http/upload-alert";

interface WorkerApiApp {
  fetch(request: Request, bindings: ApiWorkerBindings, context: ExecutionContext): Response | Promise<Response>;
}

export type WorkerInvocation = <T>(operation: () => Promise<T>) => Promise<T>;

export interface ApiWorkerDependencies {
  createApp(environment: ServiceEnvironment, runInvocation: WorkerInvocation): WorkerApiApp;
  createScope?(connectionString: string, priority: DatabaseSlotPriority): DatabaseScope;
}

/** The first-party CORS headers for an allowed origin, so a browser can still read a refusal. Invalid origin settings send none. */
function refusalHeaders(bindings: ApiWorkerBindings, request: Request): Record<string, string> {
  try {
    return firstPartyRefusalHeaders(loadCorsAllowedOrigins({
      CORS_ALLOWED_ORIGINS: typeof bindings.CORS_ALLOWED_ORIGINS === "string" ? bindings.CORS_ALLOWED_ORIGINS : undefined,
      WEB_ORIGIN: typeof bindings.WEB_ORIGIN === "string" ? bindings.WEB_ORIGIN : undefined,
    }), loadAdminOrigin({
      ADMIN_ORIGIN: typeof bindings.ADMIN_ORIGIN === "string" ? bindings.ADMIN_ORIGIN : undefined,
    }))(request);
  } catch {
    return {};
  }
}

export function createApiWorker(dependencies: ApiWorkerDependencies) {
  return {
    async fetch(request: Request, bindings: ApiWorkerBindings, context: ExecutionContext): Promise<Response> {
      const path = new URL(request.url).pathname;
      if (request.method === "GET" && path === "/api/health") {
        return healthResponse(bindings.CF_VERSION_METADATA?.id ?? "dev", crypto.randomUUID(), bindings.ADMISSION_STATE);
      }
      // Logged once, here, with the response the client receives and the finished scope's statements.
      const startedAt = Date.now();
      const observation: RequestObservation = {};
      const current: { scope?: DatabaseScope } = {};
      const response = await observeRequest(observation, () => answer(request, bindings, context, observation, current));
      recordRequest({ observation, method: request.method, status: response.status, durationMs: Date.now() - startedAt,
        dbStatements: current.scope?.statements, dataset: bindings.API_METRICS });
      alertUploadFailure({ request, status: response.status, requestId: observation.requestId, bindings, waitUntil: work => context.waitUntil(work) });
      return response;
    },
  };

  /** Everything after liveness. `current.scope` is the request's own database scope: independent
   * invocations nest in it and share its lane, so its count includes theirs. */
  async function answer(request: Request, bindings: ApiWorkerBindings, context: ExecutionContext, observation: RequestObservation,
    current: { scope?: DatabaseScope }): Promise<Response> {
      const path = new URL(request.url).pathname;
      if (bindings.ADMISSION_STATE === "fenced" || bindings.ADMISSION_STATE === "closed" && !continuesAcceptedWork(request.method,path)) {
        const headers = bindings.ADMISSION_STATE === "closed" ? refusalHeaders(bindings, request) : {};
        observation.requestId = crypto.randomUUID();
        return drainingResponse(request, { state: bindings.ADMISSION_STATE, requestId: observation.requestId, headers });
      }
      try {
        const environment = workerServiceEnvironment(bindings);
        // MCP callbacks can continue after fetch returns an SSE Response. Capture
        // settings and a factory, never a Prisma client or an open socket.
        const connectionString = databaseConnectionString(bindings, { path });
        const openScope = (independent: boolean) => {
          const scope = (dependencies.createScope ?? ((connectionString, priority) => createDatabaseScope({ connectionString, priority })))(connectionString, "request");
          if (!independent) current.scope = scope;
          return scope;
        };
        const wakes = executorWakeDelivery(bindings, work => context.waitUntil(work));
        const runInScope = <T>(operation: () => Promise<T>, independent: boolean): Promise<T> => withWorkerServices(bindings, environment, () => {
          const scope = openScope(independent);
          // The request's own invocation times its phases; an independent RPC runs inside them.
          if (!independent) observation.phases ??= {};
          const phases = independent ? undefined : observation.phases;
          return withDatabaseScope(scope, async () => {
            let result: T | undefined, returned = false;
            const startedAt = performance.now();
            let handledAt = startedAt;
            try {
              return await withExecutionDispatches(async () => {
                try { result = await operation(); returned = true; return result; }
                finally {
                  handledAt = performance.now();
                  if (phases) {
                    const { transactions, transactionMs } = scope.timing;
                    Object.assign(phases, { handlerMs: handledAt - startedAt, transactions, transactionMs });
                  }
                }
              }, { independent, deliver: settleExecutionDispatches, deliverInBackground: ids => { void wakes(ids, "background"); } });
            } catch (cause) {
              if (!returned) throw cause;
              // A nested RPC already owns its typed registration failure.
              if (cause instanceof ExecutionRegistrationPendingError) throw cause;
              if (result instanceof Response && result.status >= 400) return result as T;
              const receipt = result instanceof Response ? await readExecutionRegistrationReceipt(result) : executionRegistrationReceipt(result);
              throw new ExecutionRegistrationPendingError(receipt, cause);
            } finally {
              if (phases) Object.assign(phases, { flushMs: performance.now() - handledAt, slotWaitMs: scope.timing.slotWaitMs });
            }
          });
        });
        // Before anything commits. An RPC that outlives the response arms its own.
        const mayCommit = !["GET", "HEAD", "OPTIONS"].includes(request.method);
        const invoke: typeof runInScope = async (operation, independent) => {
          if (mayCommit) await armSweep(bindings);
          return runInScope(operation, independent);
        };
        const runInvocation: WorkerInvocation = operation => invoke(operation, true);
        let response: Response | undefined;
        try { return await invoke(async () => response = await dependencies.createApp(environment, runInvocation).fetch(request, bindings, context), false); }
        catch (error) {
          if (!(error instanceof ExecutionRegistrationPendingError) || !response) throw error;
          const requestId = response.headers.get("X-Request-Id");
          withServiceEnvironment(environment, () => logFailure("execution_registration_pending", error, { requestId, method: request.method }));
          return executionRegistrationFailureResponse(response, error);
        }
      } catch (error) {
        // Nothing below this line answered. Without this the runtime returns an opaque 1101 with no log.
        const requestId = observation.requestId ?? crypto.randomUUID();
        observation.requestId = requestId;
        if (databaseBusy(error)) return databaseBusyResponse(requestId, refusalHeaders(bindings, request));
        // Outside the invocation scope, so the reporter needs its settings restored.
        withServiceEnvironment(workerServiceEnvironment(bindings), () => logFailure("worker_unhandled_failure", error, { requestId, method: request.method }));
        return jsonError(500, "internal_error", GENERIC_SERVER_MESSAGE, requestId, refusalHeaders(bindings, request));
      }
  }
}
