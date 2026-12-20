import { databaseStatementCount } from "@narriflow/db/client";
import { recordApiRequest } from "@narriflow/services/api-metrics";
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

/**
 * One structured line per request. It records the matched route pattern,
 * never the concrete URL, so path tokens, query strings and credentials cannot
 * reach the log. `dbStatements` counts the SQL statements the request's
 * database scope sent. The same request writes one Analytics Engine point.
 */
export function requestLogger(options: {
  skipRoutes?: readonly string[];
  now?: () => number;
  write?: (line: string) => void;
  statements?: () => number | undefined;
  random?: () => number;
} = {}): MiddlewareHandler<ApiEnv> {
  const now = options.now ?? Date.now;
  const write = options.write ?? ((line: string) => console.warn(line));
  const statements = options.statements ?? databaseStatementCount;
  const skip = new Set(options.skipRoutes ?? []);
  return async (c, next) => {
    const startedAt = now();
    await next();
    const route = routePath(c, -1);
    if (skip.has(c.req.path)) return;
    const durationMs = Math.max(0, now() - startedAt);
    const projectId = c.get("requestProjectId") ?? c.get("project")?.projectId;
    const dbStatements = statements();
    write(
      JSON.stringify({
        level: c.res.status >= 500 ? "error" : "info",
        message: "http_request",
        requestId: c.get("requestId"),
        method: c.req.method,
        route,
        status: c.res.status,
        durationMs,
        ...(projectId ? { projectId } : {}),
        ...(dbStatements !== undefined ? { dbStatements } : {}),
      }),
    );
    recordApiRequest(c.env?.API_METRICS, { route, method: c.req.method, status: c.res.status, durationMs }, options.random);
  };
}
