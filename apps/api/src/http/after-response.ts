import type { WorkspaceNotice } from "@narriflow/validators/api/progress";
import { sendWorkspaceNotices } from "@narriflow/services/workspace-notice";
import type { MiddlewareHandler } from "hono";
import { getActor } from "./admission";
import type { ApiEnv } from "./env";

/** Runs work past the response so a request never waits on it. */
export type AfterResponse = (work: () => Promise<unknown>) => void;

/** A Workspace notice sent after the response (`sendWorkspaceNotices`, which never throws). */
export function noticeAfterResponse(after: AfterResponse, workspaceId: string, notices: readonly WorkspaceNotice[]): void {
  after(() => sendWorkspaceNotices(workspaceId, notices));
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
    noticeAfterResponse(after, workspaceId, [{ kind, id: c.req.param("id") ?? workspaceId }]);
  };
}
