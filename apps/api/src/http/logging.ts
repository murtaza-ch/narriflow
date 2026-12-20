import { AsyncLocalStorage } from "node:async_hooks";
import { type ApiMetricsDataset, recordApiRequest } from "@narriflow/services/api-metrics";
import type { Context, MiddlewareHandler } from "hono";
import { matchedRoutes } from "hono/route";
import type { ApiEnv } from "./env";

/** Mints the request ID at ingress and returns it as `X-Request-ID` (exposed to CORS clients).
 * An inbound `X-Request-ID` is ignored: a caller could put a credential there, and this ID
 * reaches logs, error bodies and failure reports. */
export function apiRequestId(options: { mint?: () => string } = {}): MiddlewareHandler<ApiEnv> {
  const mint = options.mint ?? (() => crypto.randomUUID());
  return async (c, next) => {
    const id = mint();
    c.set("requestId", id);
    c.header("X-Request-ID", id);
    await next();
  };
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

/** The route label of a request that matched no endpoint, only wildcard middleware: a 404, or a
 * preflight with no route for its method. */
export const UNMATCHED_ROUTE = "(unmatched)";

/** A route registered for one method, or for one exact path. Wildcard middleware (`use("*")`,
 * `use("/api/*")`) is not, so it never names a request. */
function endpoint(route: { method: string; path: string }): boolean {
  return route.method !== "ALL" || !route.path.endsWith("*");
}

/**
 * The registered pattern of the endpoint that answered. Hono lists every matching route, including
 * wildcard middleware mounted after the handler, so the last match is not the answer. Prefer the
 * route that produced the response; when a middleware refused first (auth, body limit, drain), take
 * the first endpoint the path matched. Patterns hold parameter names only, never their values.
 */
export function routeLabel(c: Context<ApiEnv>): string {
  const routes = matchedRoutes(c);
  const answered = routes[c.req.routeIndex];
  if (answered && endpoint(answered)) return answered.path;
  return routes.find(endpoint)?.path ?? UNMATCHED_ROUTE;
}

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
    observation.route = routeLabel(c);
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
