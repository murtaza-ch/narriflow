import type { AnnouncementsRoutes } from "@narriflow/api/types/admin-announcements";
import type {
  AdminAnnouncementCommand,
  AdminAnnouncementInput,
  AdminAnnouncementsListQuery,
  AdminAnnouncementUpdate,
} from "@narriflow/validators/admin/announcements";
import { adminSearchParams } from "@narriflow/validators/admin/list";
import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import type { ApiTransport, BoundTransport, IdentityScope } from "../core";
import { createRpcClient } from "../rpc";
import { adminKey } from ".";
import { type AdminWrite, type AdminWriteRequest, adminWrite } from "./write";

function announcementsClient(transport: BoundTransport) {
  return createRpcClient<AnnouncementsRoutes>(transport).admin.announcements;
}

export function adminAnnouncementListOptions(
  transport: ApiTransport,
  scope: IdentityScope,
  query: AdminAnnouncementsListQuery,
) {
  const client = announcementsClient(transport.identity(scope));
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
  const client = announcementsClient(transport.identity(scope));
  return queryOptions({
    queryKey: adminKey(scope, "announcements", "detail", { id }),
    queryFn: async ({ signal }) => {
      const response = await client[":id"].$get({ param: { id } }, { init: { signal } });
      return response.json();
    },
  });
}

const write = <Result>(
  context: AdminWrite,
  send: (client: ReturnType<typeof announcementsClient>, request: AdminWriteRequest) => Promise<{ json(): Promise<Result> }>,
) => adminWrite(context, ["announcements"], (client, request) => send(announcementsClient(client), request));

export function createAdminAnnouncement(context: AdminWrite, json: AdminAnnouncementInput) {
  return write(context, (client, options) => client.$post({ json }, options));
}

export function updateAdminAnnouncement(context: AdminWrite, id: string, json: AdminAnnouncementUpdate) {
  return write(context, (client, options) => client[":id"].$put({ param: { id }, json }, options));
}

export function publishAdminAnnouncement(context: AdminWrite, id: string, json: AdminAnnouncementCommand) {
  return write(context, (client, options) => client[":id"].publish.$post({ param: { id }, json }, options));
}

export function endAdminAnnouncement(context: AdminWrite, id: string, json: AdminAnnouncementCommand) {
  return write(context, (client, options) => client[":id"].end.$post({ param: { id }, json }, options));
}
