/**
 * Gives an upload's reservation back on the task's own Workspace (plan 5.3).
 *
 * A cancel for the current scope goes through the bound transport. One for a
 * Workspace that is no longer current, or one sent while the page goes
 * (`keepalive`), cannot: the bound transport refuses a non-current scope. Those
 * go as a direct `fetch` to the configured API origin, fenced the way the
 * transport fences its own requests: after the token arrives, the tab must
 * still be signed in as the task's user and the token must be issued to that
 * user. A different current Workspace of the same user is fine.
 */
import { type ApiScope, sessionTokenSubject, WORKSPACE_HEADER, type WorkspaceScope } from "@narriflow/api-client";
import type { UploadEngineOptions } from "./upload-engine";

export interface CancelUploadDeps {
  scope: Pick<ApiScope, "isCurrent" | "snapshot">;
  /** The configured API origin (`NEXT_PUBLIC_API_URL` through the transport). */
  baseUrl: string;
  /** The bound-transport cancel, for a scope that is still current. */
  cancelCurrent(bound: WorkspaceScope, uploadId: string): Promise<unknown>;
  /** The live session token (Clerk); may already belong to another account by the time it resolves. */
  getToken(): Promise<string | null>;
  fetch?: typeof fetch;
}

/** True when `token` may act for `userId`: the same policy as the transport's token-owner check. */
function tokenActsFor(token: string, userId: string): boolean {
  const subject = sessionTokenSubject(token);
  // A token whose subject cannot be read (not a JWT) is not checked, as in the transport.
  return subject === null || subject === userId;
}

export function createCancelUpload(deps: CancelUploadDeps): UploadEngineOptions["cancelUpload"] {
  const send = deps.fetch ?? ((input, init) => globalThis.fetch(input, init));
  return (bound, uploadId, { keepalive }) => {
    if (!keepalive && deps.scope.isCurrent(bound)) {
      void deps.cancelCurrent(bound, uploadId).catch(() => undefined);
      return;
    }
    void deps
      .getToken()
      .then((token) => {
        if (!token) return;
        // The account may have changed while the token was on its way: never act for the task as someone else.
        if (deps.scope.snapshot().userId !== bound.userId || !tokenActsFor(token, bound.userId)) return;
        return send(new URL(`/api/asset-library/uploads/${encodeURIComponent(uploadId)}`, deps.baseUrl), {
          method: "DELETE",
          headers: { Authorization: `Bearer ${token}`, [WORKSPACE_HEADER]: bound.workspaceId },
          credentials: "omit",
          keepalive,
        });
      })
      .catch(() => undefined);
  };
}
