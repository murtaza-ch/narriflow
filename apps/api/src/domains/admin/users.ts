import type { AdminUsers } from "@narriflow/services/admin/users";
import {
  adminRevokeSessionsCommand,
  adminUserActivityQuery,
  adminUserApiKeysQuery,
  adminUsersListQuery,
  adminUserWorkspacesQuery,
} from "@narriflow/validators/admin/users";
import { adminActionRequest } from "../../http/admin";
import { createRouteApp } from "../../http/admission";
import { validate } from "../../http/route";
import type { AdmissionTable } from "../platform/admission-table";
import { uuidParams } from "../platform/params";
import { found } from "./found";

const read = { kind: "staff", permission: "platform.read" } as const;

export const usersAdmission = {
  "GET /admin/users": read,
  "GET /admin/users/:id": read,
  "GET /admin/users/:id/sessions": read,
  "GET /admin/users/:id/activity": read,
  "GET /admin/users/:id/workspaces": read,
  "GET /admin/users/:id/api-keys": read,
  "POST /admin/users/:id/sessions/revoke": {
    kind: "staff",
    permission: "sessions.revoke",
    audit: "user.sessions_revoke",
  },
} as const satisfies AdmissionTable;

/** Services the users routes call. `users-runtime.ts` supplies the production instances. */
export interface UsersRouteDeps {
  users: AdminUsers;
}

export function createUsersRoutes({ users }: UsersRouteDeps) {
  return createRouteApp(usersAdmission)
    .get("/admin/users", validate("query", adminUsersListQuery), async (c) =>
      c.json(await users.list(c.req.valid("query"))),
    )
    .get("/admin/users/:id", uuidParams("id"), async (c) =>
      c.json(found(await users.read(c.req.valid("param").id))),
    )
    .get("/admin/users/:id/workspaces", uuidParams("id"), validate("query", adminUserWorkspacesQuery), async (c) =>
      c.json(found(await users.workspaces(c.req.valid("param").id, c.req.valid("query")))),
    )
    .get("/admin/users/:id/api-keys", uuidParams("id"), validate("query", adminUserApiKeysQuery), async (c) =>
      c.json(found(await users.apiKeys(c.req.valid("param").id, c.req.valid("query")))),
    )
    .get("/admin/users/:id/sessions", uuidParams("id"), async (c) =>
      c.json(found(await users.sessions(c.req.valid("param").id))),
    )
    .get("/admin/users/:id/activity", uuidParams("id"), validate("query", adminUserActivityQuery), async (c) =>
      c.json(found(await users.activity(c.req.valid("param").id, c.req.valid("query")))),
    )
    .post(
      "/admin/users/:id/sessions/revoke",
      uuidParams("id"),
      validate("json", adminRevokeSessionsCommand),
      async (c) => {
        const { id } = c.req.valid("param");
        const request = adminActionRequest(c, {
          target: { type: "user", id },
          input: {},
          reason: c.req.valid("json").reason,
        });
        return c.json(await users.revokeSessions(id, request));
      },
    );
}

export type UsersRoutes = ReturnType<typeof createUsersRoutes>;
