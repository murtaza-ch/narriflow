import type { NotesRoutes } from "@narriflow/api/types/admin-notes";
import { adminSearchParams } from "@narriflow/validators/admin/list";
import type {
  AdminNoteCreateCommand,
  AdminNotesListQuery,
  AdminNoteUpdateCommand,
  AdminSubject,
  AdminSubjectType,
} from "@narriflow/validators/admin/notes";
import type { QueryClient } from "@tanstack/query-core";
import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import { type ApiTransport, IDEMPOTENCY_KEY_HEADER, type IdentityScope } from "../core";
import { createRpcClient } from "../rpc";
import { type AdminResource, adminKey, invalidateAdmin } from ".";

function notesClient(transport: ApiTransport, scope: IdentityScope) {
  return createRpcClient<NotesRoutes>(transport.identity(scope)).admin;
}

export function adminNotesOptions(
  transport: ApiTransport,
  scope: IdentityScope,
  subject: AdminSubject,
  query: AdminNotesListQuery,
) {
  const client = notesClient(transport, scope);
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
  const client = notesClient(transport, scope);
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
  const client = notesClient(transport, scope);
  return queryOptions({
    queryKey: adminKey(scope, "notes", "list", { targetType, part: "labels" }),
    queryFn: async ({ signal }) => {
      const response = await client.tags[":targetType"].$get({ param: { targetType } }, { init: { signal } });
      return response.json();
    },
  });
}

/** What a mutation needs: where to send it, and which cache to refresh after. */
export interface AdminNotesWrite {
  transport: ApiTransport;
  queryClient: QueryClient;
  scope: IdentityScope;
  idempotencyKey: string;
}

async function write<Result>(
  { transport, queryClient, scope, idempotencyKey }: AdminNotesWrite,
  changed: AdminResource[],
  send: (
    client: ReturnType<typeof notesClient>,
    options: { headers: Record<string, string> },
  ) => Promise<{ json(): Promise<Result> }>,
): Promise<Result> {
  try {
    const response = await send(notesClient(transport, scope), {
      headers: { [IDEMPOTENCY_KEY_HEADER]: idempotencyKey },
    });
    return await response.json();
  } finally {
    // Also after a failure: the change may have landed, or the note may be gone.
    await invalidateAdmin(queryClient, scope, "notes", "audit", ...changed);
  }
}

export function createAdminNote(context: AdminNotesWrite, subject: AdminSubject, json: AdminNoteCreateCommand) {
  return write(context, [], (client, options) =>
    client.notes[":targetType"][":targetId"].$post({ param: subject, json }, options),
  );
}

export function updateAdminNote(context: AdminNotesWrite, id: string, json: AdminNoteUpdateCommand) {
  return write(context, [], (client, options) => client.notes[":id"].$patch({ param: { id }, json }, options));
}

export function deleteAdminNote(context: AdminNotesWrite, id: string) {
  return write(context, [], (client, options) => client.notes[":id"].$delete({ param: { id } }, options));
}

/** Lists and headers of users and Workspaces show tags, so a tag change refreshes them too. */
const subjectResource = (subject: AdminSubject): AdminResource =>
  subject.targetType === "user" ? "users" : "workspaces";

export function addAdminTag(context: AdminNotesWrite, subject: AdminSubject, label: string) {
  return write(context, [subjectResource(subject)], (client, options) =>
    client.tags[":targetType"][":targetId"].$post({ param: subject, json: { label } }, options),
  );
}

export function removeAdminTag(context: AdminNotesWrite, subject: AdminSubject, label: string) {
  return write(context, [subjectResource(subject)], (client, options) =>
    client.tags[":targetType"][":targetId"].$delete({ param: subject, query: { label } }, options),
  );
}
