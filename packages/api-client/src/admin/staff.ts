import type { StaffRoutes } from "@narriflow/api/types/admin-staff";
import { adminSearchParams } from "@narriflow/validators/admin/list";
import type { StaffRole } from "@narriflow/validators/admin/permissions";
import type { AdminStaffListQuery, AdminStaffUpdate } from "@narriflow/validators/admin/staff";
import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import type { ApiTransport, BoundTransport, IdentityScope } from "../core";
import { createRpcClient } from "../rpc";
import { adminKey } from ".";
import { type AdminWrite, type AdminWriteRequest, adminWrite } from "./write";

function staffClient(transport: BoundTransport) {
  return createRpcClient<StaffRoutes>(transport).admin.staff;
}

export function adminStaffListOptions(transport: ApiTransport, scope: IdentityScope, query: AdminStaffListQuery) {
  const client = staffClient(transport.identity(scope));
  return queryOptions({
    queryKey: adminKey(scope, "staff", "list", query),
    queryFn: async ({ signal }) => {
      const response = await client.$get({ query: adminSearchParams(query) }, { init: { signal } });
      return response.json();
    },
    placeholderData: keepPreviousData,
  });
}

// The users pages show who is staff, and staff can change their own role.
const write = <Result>(context: AdminWrite, send: (client: ReturnType<typeof staffClient>, request: AdminWriteRequest) => Promise<{ json(): Promise<Result> }>) =>
  adminWrite(context, ["staff", "users", "session"], (client, request) => send(staffClient(client), request));

export function addAdminStaff(context: AdminWrite, json: { email: string; role: StaffRole; reason: string }) {
  return write(context, (client, options) => client.$post({ json }, options));
}

export function updateAdminStaff(context: AdminWrite, userId: string, json: AdminStaffUpdate) {
  return write(context, (client, options) => client[":userId"].$patch({ param: { userId }, json }, options));
}
