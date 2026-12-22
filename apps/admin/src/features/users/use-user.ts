import { adminUserOptions } from "@narriflow/api-client/admin/users";
import { useQuery } from "@tanstack/react-query";
import { useAdminApi } from "../../lib/use-admin-api";

/** The record behind the header, the side column and the overview tab. */
export function useUser(id: string) {
  const { transport, scope } = useAdminApi();
  return useQuery(adminUserOptions(transport, scope, id));
}
