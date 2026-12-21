import type { ProgressTicketPayload } from "@narriflow/validators/api/progress";
import { PROGRESS_CONNECT_TICKET_MS, PROGRESS_SUBSCRIPTION_MAX_MS } from "@narriflow/validators/api/progress";
import type { Context } from "hono";
import { getActor, createRouteApp } from "../../http/admission";
import type { ApiEnv } from "../../http/env";
import { jsonError, requestIdOf } from "../../http/errors";
import { uuidParams } from "../platform/params";
import { progressAdmission } from "./admission";
import type { DevelopmentCloudPort } from "../../development-cloud-port";

export interface ProgressRouteDeps {
  allowedOrigins: readonly string[];
  audience: string;
  issue(scope: Pick<ProgressTicketPayload, "actorUserId" | "workspaceId" | "projectId" | "origin" | "audience">, authorizedAt: number): Promise<string>;
}

export function createProgressRoutes(deps: ProgressRouteDeps) {
  /** One ticket for one channel: a Project's, or (`projectId: null`) the Workspace's. */
  const mint = async (c: Context<ApiEnv>, projectId: string | null) => {
    const actor = getActor(c);
    const origin = c.req.header("Origin");
    if (!origin || !deps.allowedOrigins.includes(origin)) return jsonError(403, "progress_origin_not_allowed", "Progress requires an allowed browser origin.", requestIdOf(c));
    // Authorization began before any actor lookup. A delayed lookup cannot mint
    // a ticket that extends a removed member's 60-second access bound.
    const authorizedAt = c.get("requestStartedAt") ?? Date.now();
    if (Date.now() >= authorizedAt + PROGRESS_CONNECT_TICKET_MS) return jsonError(503, "progress_authorization_expired", "Retry progress authorization.", requestIdOf(c));
    const scope = { actorUserId: actor.actorUserId, workspaceId: actor.workspaceId, projectId, origin };
    const remote = (c.env as { DEV_CLOUD?: DevelopmentCloudPort } | undefined)?.DEV_CLOUD;
    const ticket = remote ? await remote.issueProgressTicket(scope, authorizedAt) : await deps.issue({ ...scope, audience: deps.audience }, authorizedAt);
    c.header("Cache-Control", "no-store");
    return c.json({ ticket, ticketExpiresAt: authorizedAt + PROGRESS_CONNECT_TICKET_MS, subscriptionExpiresAt: authorizedAt + PROGRESS_SUBSCRIPTION_MAX_MS });
  };
  return createRouteApp(progressAdmission)
    .post("/projects/:projectId/progress-ticket", uuidParams("projectId"), (c) => mint(c, c.req.valid("param").projectId))
    .post("/workspace/progress-ticket", (c) => mint(c, null));
}
export type ProgressRoutes = ReturnType<typeof createProgressRoutes>;
