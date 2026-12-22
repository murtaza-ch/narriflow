import type { adminWorkspaces } from "@narriflow/services/admin/workspaces";
import {
  adminWorkspaceActivityQuery,
  adminWorkspaceInvitesQuery,
  adminWorkspaceMembersQuery,
  adminWorkspacesListQuery,
} from "@narriflow/validators/admin/workspaces";
import { createRouteApp } from "../../http/admission";
import { validate } from "../../http/route";
import type { AdmissionTable } from "../platform/admission-table";
import { uuidParams } from "../platform/params";
import { found } from "./found";

const read = { kind: "staff", permission: "platform.read" } as const;

export const workspacesAdmission = {
  "GET /admin/workspaces": read,
  "GET /admin/workspaces/:id": read,
  "GET /admin/workspaces/:id/members": read,
  "GET /admin/workspaces/:id/invites": read,
  "GET /admin/workspaces/:id/activity": read,
} as const satisfies AdmissionTable;

/** Services the workspaces routes call. `workspaces-runtime.ts` supplies the production instances. */
export interface WorkspacesRouteDeps {
  workspaces: typeof adminWorkspaces;
}

export function createWorkspacesRoutes({ workspaces }: WorkspacesRouteDeps) {
  return createRouteApp(workspacesAdmission)
    .get("/admin/workspaces", validate("query", adminWorkspacesListQuery), async (c) =>
      c.json(await workspaces.list(c.req.valid("query"))),
    )
    .get("/admin/workspaces/:id", uuidParams("id"), async (c) =>
      c.json(found(await workspaces.read(c.req.valid("param").id))),
    )
    .get("/admin/workspaces/:id/members", uuidParams("id"), validate("query", adminWorkspaceMembersQuery), async (c) =>
      c.json(found(await workspaces.members(c.req.valid("param").id, c.req.valid("query")))),
    )
    .get("/admin/workspaces/:id/invites", uuidParams("id"), validate("query", adminWorkspaceInvitesQuery), async (c) =>
      c.json(found(await workspaces.invites(c.req.valid("param").id, c.req.valid("query")))),
    )
    .get(
      "/admin/workspaces/:id/activity",
      uuidParams("id"),
      validate("query", adminWorkspaceActivityQuery),
      async (c) =>
        c.json(found(await workspaces.activity(c.req.valid("param").id, c.req.valid("query")))),
    );
}

export type WorkspacesRoutes = ReturnType<typeof createWorkspacesRoutes>;
