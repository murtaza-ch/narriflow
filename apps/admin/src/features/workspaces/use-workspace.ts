import { adminWorkspaceOptions } from "@narriflow/api-client/admin/workspaces";
import { useQuery } from "@tanstack/react-query";
import { useAdminApi } from "../../lib/use-admin-api";

/** The record behind the header, the side column and the overview tab. */
export function useWorkspace(id: string) {
  const { transport, scope } = useAdminApi();
  return useQuery(adminWorkspaceOptions(transport, scope, id));
}
