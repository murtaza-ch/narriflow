import type { AdminStaffNotes } from "@narriflow/services/admin/notes";
import {
  ADMIN_SUBJECT_TYPES,
  adminNoteCreateCommand,
  adminNotesListQuery,
  adminNoteUpdateCommand,
  adminSubjectParams,
  adminTagCommand,
} from "@narriflow/validators/admin/notes";
import { z } from "zod";
import { adminActionRequest } from "../../http/admin";
import { createRouteApp } from "../../http/admission";
import { validate } from "../../http/route";
import type { AdmissionTable } from "../platform/admission-table";
import { uuidParams } from "../platform/params";
import { found } from "./found";

const read = { kind: "staff", permission: "platform.read" } as const;
const write = <const Action extends string>(audit: Action) =>
  ({ kind: "staff", permission: "notes.write", audit }) as const;

export const notesAdmission = {
  "GET /admin/notes/:targetType/:targetId": read,
  "POST /admin/notes/:targetType/:targetId": write("note.create"),
  "PATCH /admin/notes/:id": write("note.update"),
  "DELETE /admin/notes/:id": write("note.delete"),
  "GET /admin/tags/:targetType": read,
  "GET /admin/tags/:targetType/:targetId": read,
  "POST /admin/tags/:targetType/:targetId": write("tag.add"),
  "DELETE /admin/tags/:targetType/:targetId": write("tag.remove"),
} as const satisfies AdmissionTable;

/** Services the notes routes call. `notes-runtime.ts` supplies the production instances. */
export interface NotesRouteDeps {
  notes: AdminStaffNotes;
}

const subjectTarget = ({ targetType, targetId }: { targetType: "user" | "workspace"; targetId: string }) => ({
  type: targetType,
  id: targetId,
  workspaceId: targetType === "workspace" ? targetId : null,
});

export function createNotesRoutes({ notes }: NotesRouteDeps) {
  const subject = validate("param", adminSubjectParams);
  return createRouteApp(notesAdmission)
    .get("/admin/notes/:targetType/:targetId", subject, validate("query", adminNotesListQuery), async (c) =>
      c.json(await notes.list(c.req.valid("param"), c.req.valid("query"))),
    )
    .post("/admin/notes/:targetType/:targetId", subject, validate("json", adminNoteCreateCommand), async (c) => {
      const params = c.req.valid("param");
      const command = c.req.valid("json");
      const request = adminActionRequest(c, { target: subjectTarget(params), input: command });
      return c.json(await notes.create(params, command, request));
    })
    .patch("/admin/notes/:id", uuidParams("id"), validate("json", adminNoteUpdateCommand), async (c) => {
      const { id } = c.req.valid("param");
      const command = c.req.valid("json");
      const target = subjectTarget(found(await notes.subject(id)));
      const request = adminActionRequest(c, { target, input: { noteId: id, ...command } });
      return c.json(await notes.update(id, command, request));
    })
    .delete("/admin/notes/:id", uuidParams("id"), async (c) => {
      const { id } = c.req.valid("param");
      const target = subjectTarget(found(await notes.subject(id)));
      return c.json(await notes.remove(id, adminActionRequest(c, { target, input: { noteId: id } })));
    })
    .get(
      "/admin/tags/:targetType",
      validate("param", z.object({ targetType: z.enum(ADMIN_SUBJECT_TYPES) })),
      async (c) => c.json(await notes.labels(c.req.valid("param").targetType)),
    )
    .get("/admin/tags/:targetType/:targetId", subject, async (c) =>
      c.json(await notes.tags(c.req.valid("param"))),
    )
    .post("/admin/tags/:targetType/:targetId", subject, validate("json", adminTagCommand), async (c) => {
      const params = c.req.valid("param");
      const { label } = c.req.valid("json");
      const request = adminActionRequest(c, { target: subjectTarget(params), input: { label } });
      return c.json(await notes.addTag(params, label, request));
    })
    .delete("/admin/tags/:targetType/:targetId", subject, validate("query", adminTagCommand), async (c) => {
      const params = c.req.valid("param");
      const { label } = c.req.valid("query");
      const request = adminActionRequest(c, { target: subjectTarget(params), input: { label } });
      return c.json(await notes.removeTag(params, label, request));
    });
}

export type NotesRoutes = ReturnType<typeof createNotesRoutes>;
