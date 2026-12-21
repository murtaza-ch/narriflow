import type { WorkspaceNotice } from "@narriflow/validators/api/progress";
import { sendWorkspaceNotices } from "@narriflow/services/workspace-notice";
import type { Context, MiddlewareHandler } from "hono";
import { getActor } from "./admission";
import type { ApiEnv } from "./env";

/** Runs work past the response of request `c`, so the request never waits on it. */
export type AfterResponse = (work: () => Promise<unknown>, c: Context) => void;

function logFailure(cause: unknown): void {
  console.warn(JSON.stringify({ level: "warn", message: "after_response_failed", error: cause instanceof Error ? cause.message : String(cause) }));
}

/**
 * Work past the response through `waitUntil`. The work starts inside the
 * request, so it keeps the request's services (the progress port). The write
 * it follows has already committed: any failure, synchronous or not, is
 * logged and never reaches the response. Without an execution context
 * (`null`) the work is dropped: it is only ever a hint.
 */
export function createAfterResponse(waitUntil: ((work: Promise<unknown>) => void) | null): (work: () => Promise<unknown>) => void {
  return (work) => {
    if (!waitUntil) return;
    try {
      waitUntil(work().catch(logFailure));
    } catch (cause) {
      logFailure(cause);
    }
  };
}

/** The request's `waitUntil`; none where the app runs without an execution context (tests). */
function requestWaitUntil(c: Context): ((work: Promise<unknown>) => void) | null {
  try {
    const context = c.executionCtx;
    return (work) => context.waitUntil(work);
  } catch {
    return null;
  }
}

/** Work past the response through the request's own execution context. */
export const afterResponse: AfterResponse = (work, c) => createAfterResponse(requestWaitUntil(c))(work);

/** A Workspace notice sent after the response (`sendWorkspaceNotices`, which never throws). */
export function noticeAfterResponse(after: AfterResponse, c: Context, workspaceId: string, notices: readonly WorkspaceNotice[]): void {
  after(() => sendWorkspaceNotices(workspaceId, notices), c);
}

/**
 * A route handler that, once the command answered successfully, sends one
 * notice of `kind` past the response: for the route's `:id` Project, or for
 * the Workspace when the route names none.
 */
export function noticeOnSuccess(after: AfterResponse, kind: WorkspaceNotice["kind"]): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    await next();
    if (!c.res.ok) return;
    const { workspaceId } = getActor(c);
    noticeAfterResponse(after, c, workspaceId, [{ kind, id: c.req.param("id") ?? workspaceId }]);
  };
}
