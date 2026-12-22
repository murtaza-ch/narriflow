import type { NotesRoutes } from "@narriflow/api/types/admin-notes";
import { adminSearchParams } from "@narriflow/validators/admin/list";
import type {
  AdminNoteCreateCommand,
  AdminNotesListQuery,
  AdminNoteUpdateCommand,
  AdminSubject,
  AdminSubjectType,
} from "@narriflow/validators/admin/notes";
import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import type { ApiTransport, BoundTransport, IdentityScope } from "../core";
import { createRpcClient } from "../rpc";
import { type AdminResource, adminKey } from ".";
import { type AdminWrite, type AdminWriteRequest, adminWrite } from "./write";

function notesClient(transport: BoundTransport) {
  return createRpcClient<NotesRoutes>(transport).admin;
}

export function adminNotesOptions(
  transport: ApiTransport,
  scope: IdentityScope,
  subject: AdminSubject,
  query: AdminNotesListQuery,
) {
  const client = notesClient(transport.identity(scope));
  return queryOptions({
    queryKey: adminKey(scope, "notes", "list", { ...subject, query }),
    queryFn: async ({ signal }) => {
      const response = await client.notes[":targetType"][":targetId"].$get(
        { param: subject, query: adminSearchParams(query) },
        { init: { signal } },
      );
      return response.json();
    },
    placeholderData: keepPreviousData,
  });
}

export function adminTagsOptions(transport: ApiTransport, scope: IdentityScope, subject: AdminSubject) {
  const client = notesClient(transport.identity(scope));
  return queryOptions({
    queryKey: adminKey(scope, "notes", "detail", { ...subject, part: "tags" }),
    queryFn: async ({ signal }) => {
      const response = await client.tags[":targetType"][":targetId"].$get({ param: subject }, { init: { signal } });
      return response.json();
    },
  });
}

/** Every label in use, for a list's tag filter. */
export function adminTagLabelsOptions(transport: ApiTransport, scope: IdentityScope, targetType: AdminSubjectType) {
  const client = notesClient(transport.identity(scope));
  return queryOptions({
    queryKey: adminKey(scope, "notes", "list", { targetType, part: "labels" }),
    queryFn: async ({ signal }) => {
      const response = await client.tags[":targetType"].$get({ param: { targetType } }, { init: { signal } });
      return response.json();
    },
  });
}

const write = <Result>(
  context: AdminWrite,
  changed: AdminResource[],
  send: (client: ReturnType<typeof notesClient>, request: AdminWriteRequest) => Promise<{ json(): Promise<Result> }>,
) => adminWrite(context, ["notes", ...changed], (client, request) => send(notesClient(client), request));

export function createAdminNote(context: AdminWrite, subject: AdminSubject, json: AdminNoteCreateCommand) {
  return write(context, [], (client, options) =>
    client.notes[":targetType"][":targetId"].$post({ param: subject, json }, options),
  );
}

export function updateAdminNote(context: AdminWrite, id: string, json: AdminNoteUpdateCommand) {
  return write(context, [], (client, options) => client.notes[":id"].$patch({ param: { id }, json }, options));
}

export function deleteAdminNote(context: AdminWrite, id: string) {
  return write(context, [], (client, options) => client.notes[":id"].$delete({ param: { id } }, options));
}

/** Lists and headers of users and Workspaces show tags, so a tag change refreshes them too. */
const subjectResource = (subject: AdminSubject): AdminResource =>
  subject.targetType === "user" ? "users" : "workspaces";

export function addAdminTag(context: AdminWrite, subject: AdminSubject, label: string) {
  return write(context, [subjectResource(subject)], (client, options) =>
    client.tags[":targetType"][":targetId"].$post({ param: subject, json: { label } }, options),
  );
}

export function removeAdminTag(context: AdminWrite, subject: AdminSubject, label: string) {
  return write(context, [subjectResource(subject)], (client, options) =>
    client.tags[":targetType"][":targetId"].$delete({ param: subject, query: { label } }, options),
  );
}
