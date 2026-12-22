import type { AnnouncementsRoutes } from "@narriflow/api/types/admin-announcements";
import type { AdminAnnouncementInput, AdminAnnouncementsListQuery } from "@narriflow/validators/admin/announcements";
import { adminSearchParams } from "@narriflow/validators/admin/list";
import type { QueryClient } from "@tanstack/query-core";
import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import { type ApiTransport, IDEMPOTENCY_KEY_HEADER, type IdentityScope } from "../core";
import { createRpcClient } from "../rpc";
import { adminKey, invalidateAdmin } from ".";

function announcementsClient(transport: ApiTransport, scope: IdentityScope) {
  return createRpcClient<AnnouncementsRoutes>(transport.identity(scope)).admin.announcements;
}

export function adminAnnouncementListOptions(
  transport: ApiTransport,
  scope: IdentityScope,
  query: AdminAnnouncementsListQuery,
) {
  const client = announcementsClient(transport, scope);
  return queryOptions({
    queryKey: adminKey(scope, "announcements", "list", query),
    queryFn: async ({ signal }) => {
      const response = await client.$get({ query: adminSearchParams(query) }, { init: { signal } });
      return response.json();
    },
    placeholderData: keepPreviousData,
  });
}

export function adminAnnouncementOptions(transport: ApiTransport, scope: IdentityScope, id: string) {
  const client = announcementsClient(transport, scope);
  return queryOptions({
    queryKey: adminKey(scope, "announcements", "detail", { id }),
    queryFn: async ({ signal }) => {
      const response = await client[":id"].$get({ param: { id } }, { init: { signal } });
      return response.json();
    },
  });
}

/** What a mutation needs: where to send it, and which cache to refresh after. */
export interface AdminAnnouncementWrite {
  transport: ApiTransport;
  queryClient: QueryClient;
  scope: IdentityScope;
  idempotencyKey: string;
}

async function write<Result>(
  { transport, queryClient, scope, idempotencyKey }: AdminAnnouncementWrite,
  send: (
    client: ReturnType<typeof announcementsClient>,
    options: { headers: Record<string, string> },
  ) => Promise<{ json(): Promise<Result> }>,
): Promise<Result> {
  try {
    const response = await send(announcementsClient(transport, scope), {
      headers: { [IDEMPOTENCY_KEY_HEADER]: idempotencyKey },
    });
    return await response.json();
  } finally {
    // Also after a failure: the change may have landed, or the row may have moved on.
    await invalidateAdmin(queryClient, scope, "announcements", "audit");
  }
}

export function createAdminAnnouncement(context: AdminAnnouncementWrite, json: AdminAnnouncementInput) {
  return write(context, (client, options) => client.$post({ json }, options));
}

export function updateAdminAnnouncement(context: AdminAnnouncementWrite, id: string, json: AdminAnnouncementInput) {
  return write(context, (client, options) => client[":id"].$put({ param: { id }, json }, options));
}

export function publishAdminAnnouncement(context: AdminAnnouncementWrite, id: string, reason: string) {
  return write(context, (client, options) => client[":id"].publish.$post({ param: { id }, json: { reason } }, options));
}

export function endAdminAnnouncement(context: AdminAnnouncementWrite, id: string, reason: string) {
  return write(context, (client, options) => client[":id"].end.$post({ param: { id }, json: { reason } }, options));
}
