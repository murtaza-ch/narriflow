import type { AdminActions } from "@narriflow/services/admin/admin-action-runtime";
import type { adminAnnouncements } from "@narriflow/services/admin/announcements";
import {
  adminAnnouncementCommandSchema,
  adminAnnouncementInputSchema,
  adminAnnouncementsListQuery,
  adminAnnouncementUpdateSchema,
} from "@narriflow/validators/admin/announcements";
import { adminActionRequest, getStaff } from "../../http/admin";
import { createRouteApp } from "../../http/admission";
import { validate } from "../../http/route";
import type { AdmissionTable } from "../platform/admission-table";
import { uuidParams } from "../platform/params";
import { found } from "./found";

const read = { kind: "staff", permission: "platform.read" } as const;
const manage = (audit: string) => ({ kind: "staff", permission: "announcements.manage", audit }) as const;

export const announcementsAdmission = {
  "GET /admin/announcements": read,
  "GET /admin/announcements/:id": read,
  "POST /admin/announcements": manage("announcement.create"),
  "PUT /admin/announcements/:id": manage("announcement.update"),
  "POST /admin/announcements/:id/publish": manage("announcement.publish"),
  "POST /admin/announcements/:id/end": manage("announcement.end"),
} as const satisfies AdmissionTable;

/** Services the announcements routes call. `announcements-runtime.ts` supplies the production instances. */
export interface AnnouncementsRouteDeps {
  announcements: typeof adminAnnouncements;
  actions: AdminActions;
}

export function createAnnouncementsRoutes({ announcements, actions }: AnnouncementsRouteDeps) {
  const target = (id: string) => ({ type: "announcement" as const, id });
  return createRouteApp(announcementsAdmission)
    .get("/admin/announcements", validate("query", adminAnnouncementsListQuery), async (c) =>
      c.json(await announcements.list(c.req.valid("query"))),
    )
    .get("/admin/announcements/:id", uuidParams("id"), async (c) =>
      c.json(found(await announcements.read(c.req.valid("param").id))),
    )
    .post("/admin/announcements", validate("json", adminAnnouncementInputSchema), async (c) => {
      const input = c.req.valid("json");
      const staff = getStaff(c);
      return c.json(
        await actions.database(adminActionRequest(c, { target: target("new"), input }), (tx) =>
          announcements.create(tx, input, staff.userId),
        ),
      );
    })
    .put("/admin/announcements/:id", uuidParams("id"), validate("json", adminAnnouncementUpdateSchema), async (c) => {
      const { id } = c.req.valid("param");
      const input = c.req.valid("json");
      return c.json(
        await actions.database(adminActionRequest(c, { target: target(id), input }), (tx) =>
          announcements.update(tx, id, input),
        ),
      );
    })
    .post(
      "/admin/announcements/:id/publish",
      uuidParams("id"),
      validate("json", adminAnnouncementCommandSchema),
      async (c) => {
        const { id } = c.req.valid("param");
        const command = c.req.valid("json");
        return c.json(
          await actions.database(adminActionRequest(c, { target: target(id), input: command, reason: command.reason }), (tx) =>
            announcements.publish(tx, id, command.updatedAt),
          ),
        );
      },
    )
    .post("/admin/announcements/:id/end", uuidParams("id"), validate("json", adminAnnouncementCommandSchema), async (c) => {
      const { id } = c.req.valid("param");
      const command = c.req.valid("json");
      return c.json(
        await actions.database(adminActionRequest(c, { target: target(id), input: command, reason: command.reason }), (tx) =>
          announcements.end(tx, id, command.updatedAt),
        ),
      );
    });
}

export type AnnouncementsRoutes = ReturnType<typeof createAnnouncementsRoutes>;
