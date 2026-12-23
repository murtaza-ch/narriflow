import type { adminSupportSessions } from "@narriflow/services/admin/support-sessions";
import {
  adminEndSupportSessionCommand,
  adminStartSupportSessionCommand,
  adminSupportSessionsListQuery,
} from "@narriflow/validators/admin/support-sessions";
import { adminActionRequest } from "../../http/admin";
import { createRouteApp } from "../../http/admission";
import { validate } from "../../http/route";
import type { AdmissionTable } from "../platform/admission-table";
import { uuidParams } from "../platform/params";
import { found } from "./found";

export const supportSessionsAdmission = {
  "GET /admin/support-sessions": { kind: "staff", permission: "platform.read" },
  "POST /admin/support-sessions": {
    kind: "staff",
    permission: "support_session.start",
    stepUp: true,
    audit: "support_session.start",
  },
  "POST /admin/support-sessions/:id/end": {
    kind: "staff",
    permission: "support_session.start",
    audit: "support_session.end",
  },
} as const satisfies AdmissionTable;

/** Services the support-sessions routes call. `support-sessions-runtime.ts` supplies the production instances. */
export interface SupportSessionsRouteDeps {
  supportSessions: typeof adminSupportSessions;
}

export function createSupportSessionsRoutes({ supportSessions }: SupportSessionsRouteDeps) {
  return createRouteApp(supportSessionsAdmission)
    .get("/admin/support-sessions", validate("query", adminSupportSessionsListQuery), async (c) =>
      c.json(await supportSessions.list(c.req.valid("query"))),
    )
    .post("/admin/support-sessions", validate("json", adminStartSupportSessionCommand), async (c) => {
      const command = c.req.valid("json");
      const request = adminActionRequest(c, {
        target: { type: "support_session", id: "new", workspaceId: command.workspaceId },
        input: command,
        reason: command.reason,
      });
      return c.json(await supportSessions.start(request, command));
    })
    .post(
      "/admin/support-sessions/:id/end",
      uuidParams("id"),
      validate("json", adminEndSupportSessionCommand),
      async (c) => {
        const { id } = c.req.valid("param");
        const { reason } = c.req.valid("json");
        const { workspaceId } = found(await supportSessions.find(id));
        const request = adminActionRequest(c, {
          target: { type: "support_session", id, workspaceId },
          input: { id, reason },
          reason,
        });
        return c.json(await supportSessions.end(request, id));
      },
    );
}

export type SupportSessionsRoutes = ReturnType<typeof createSupportSessionsRoutes>;
