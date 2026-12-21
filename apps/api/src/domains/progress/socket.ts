import type { ProgressTicketPayload } from "@narriflow/validators/api/progress";
import { parseSinceSeq, progressChannelName } from "@narriflow/validators/api/progress";
import type { Context } from "hono";
import type { ApiEnv } from "../../http/env";
import type { ProgressReplay } from "@narriflow/services/progress-feed";
import { createRouteApp } from "../../http/admission";
import { jsonError, requestIdOf } from "../../http/errors";
import { uuidParams } from "../platform/params";
import { progressSocketAdmission } from "./admission";
import type { ApiWorkerBindings } from "../../worker-bindings";

export interface ProgressSocketDeps {
  allowedOrigins: readonly string[];
  audience: string;
  verify(ticket: string, input: { audience: string; origin: string; nowMs: number }): Promise<ProgressTicketPayload>;
  replay(scope: { projectId: string; workspaceId: string }, cursor: number): Promise<ProgressReplay | null>;
}

/** Connect-ticket authentication runs before the first possible SQL read. */
export function createProgressSocketRoutes(deps: ProgressSocketDeps) {
  const connect = async (c: Context<ApiEnv>, projectId: string | null) => {
    const origin = c.req.header("Origin");
    if (!origin || !deps.allowedOrigins.includes(origin)) return jsonError(403, "progress_origin_not_allowed", "Progress requires an allowed browser origin.", requestIdOf(c));
    if (c.req.header("Upgrade")?.toLowerCase() !== "websocket") return new Response(null, { status: 426 });
    const remote = (c.env as ApiWorkerBindings).DEV_CLOUD;
    if (remote) {
      const response = await remote.fetch(c.req.raw);
      // Middleware adds headers locally. Keep the remote socket while making
      // its response headers mutable, just as for an ordinary proxied fetch.
      return new Response(response.body, response);
    }
    let ticket: ProgressTicketPayload;
    try { ticket = await deps.verify(c.req.query("ticket") ?? "", { origin, audience: deps.audience, nowMs: Date.now() }); }
    catch { return jsonError(401, "invalid_progress_ticket", "Request a fresh progress connection ticket.", requestIdOf(c)); }
    if (ticket.projectId !== projectId) return jsonError(403, "project_inaccessible", "Project unavailable.", requestIdOf(c));
    const stub = c.env.PROJECT_PROGRESS.getByName(progressChannelName(ticket));
    // DO subscribes and buffers before SQL captures its high-water mark.
    const response = await stub.fetch(c.req.raw);
    if (response.status !== 101) return response;
    // The Workspace channel keeps no log: the browser reads its snapshot once the socket is live.
    if (ticket.projectId === null) { await stub.open(ticket.nonce); return response; }
    const scope = { projectId: ticket.projectId, workspaceId: ticket.workspaceId };
    try {
      const replay = await deps.replay(scope, parseSinceSeq(c.req.query("sinceSeq")));
      if (!replay) {
        await stub.revoke({ ...scope, authorizedBefore: Date.now(), error: "project_inaccessible" });
      } else await stub.replay(ticket.nonce, replay);
    } catch (error) {
      // A failed replay must never leave a socket silently live at a stale cursor.
      await stub.abortReplay(ticket.nonce);
      throw error;
    }
    return response;
  };
  return createRouteApp(progressSocketAdmission)
    .get("/progress/workspace", (c) => connect(c, null))
    .get("/progress/:projectId", uuidParams("projectId"), (c) => connect(c, c.req.valid("param").projectId));
}
