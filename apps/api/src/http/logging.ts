import { AsyncLocalStorage } from "node:async_hooks";
import { type ApiMetricsDataset, recordApiRequest } from "@narriflow/services/api-metrics";
import type { MiddlewareHandler } from "hono";
import { requestId } from "hono/request-id";
import { routePath } from "hono/route";
import type { ApiEnv } from "./env";

/** Accepts only a bounded safe inbound `X-Request-ID`; otherwise generates one. Exposed to CORS clients. */
export function apiRequestId(): MiddlewareHandler<ApiEnv> {
  return requestId({
    limitLength: 64,
    headerName: "X-Request-ID",
  }) as MiddlewareHandler<ApiEnv>;
}

/** Names the Project a request created or admitted work for, so its `http_request` line joins
 * `requestId` to `projectId`. Project-admitted routes need not call it. */
export function noteRequestProject(c: { set(key: "requestProjectId", value: string): void }, projectId: string | null | undefined): void {
  if (projectId) c.set("requestProjectId", projectId);
}

/** What Hono learned about one request. The Worker reads it once the final response exists:
 * dispatch registration after Hono returns can still turn a 202 into a 503. */
export interface RequestObservation {
  route?: string;
  requestId?: string;
  projectId?: string;
  /** Liveness and readiness probes are not logged. */
  skip?: boolean;
}

const observations = new AsyncLocalStorage<RequestObservation>();

/** Runs one Worker invocation with an observation Hono can fill in. */
export function observeRequest<T>(observation: RequestObservation, run: () => T): T {
  return observations.run(observation, run);
}

/** The route label of a request Hono never matched: a drain, fence or failure before the app answered. */
export const WORKER_ROUTE = "(worker)";

/**
 * Inside Hono: records the matched route pattern, never the concrete URL, so path tokens, query
 * strings and credentials cannot reach the log. It logs nothing itself; `recordRequest` does, at
 * the Worker boundary.
 */
export function requestObserver(options: { skipRoutes?: readonly string[] } = {}): MiddlewareHandler<ApiEnv> {
  const skip = new Set(options.skipRoutes ?? []);
  return async (c, next) => {
    await next();
    const observation = observations.getStore();
    if (!observation) return;
    observation.route = routePath(c, -1);
    observation.requestId = c.get("requestId");
    observation.projectId = c.get("requestProjectId") ?? c.get("project")?.projectId;
    observation.skip = skip.has(c.req.path);
  };
}

/**
 * One structured `http_request` line and one Analytics Engine point per request, written once with
 * the response the client actually received. `dbStatements` is the completed request scope's count.
 */
export function recordRequest(input: {
  observation: RequestObservation;
  method: string;
  status: number;
  durationMs: number;
  dbStatements?: number;
  dataset?: ApiMetricsDataset;
}, options: { write?: (line: string) => void; random?: () => number } = {}): void {
  const { observation, method, status, dbStatements } = input;
  if (observation.skip) return;
  const write = options.write ?? ((line: string) => console.warn(line));
  const route = observation.route ?? WORKER_ROUTE;
  const durationMs = Math.max(0, input.durationMs);
  write(
    JSON.stringify({
      level: status >= 500 ? "error" : "info",
      message: "http_request",
      requestId: observation.requestId,
      method,
      route,
      status,
      durationMs,
      ...(observation.projectId ? { projectId: observation.projectId } : {}),
      ...(dbStatements !== undefined ? { dbStatements } : {}),
    }),
  );
  recordApiRequest(input.dataset, { route, method, status, durationMs }, options.random);
}
