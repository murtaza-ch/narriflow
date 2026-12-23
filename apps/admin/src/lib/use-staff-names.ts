import { adminStaffListOptions } from "@narriflow/api-client/admin/staff";
import { adminStaffListQuery } from "@narriflow/validators/admin/staff";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useAdminApi } from "./use-admin-api";

/**
 * Names for records that only keep a staff member's ID or email. Someone no
 * longer on the team is missing: show what the record holds.
 */
export function useStaffNames() {
  const { transport, scope } = useAdminApi();
  const { data } = useQuery(adminStaffListOptions(transport, scope, adminStaffListQuery.parse({ limit: 100 })));
  return useMemo(() => {
    const byUserId = new Map<string, string>();
    const byEmail = new Map<string, string>();
    for (const member of data?.items ?? []) {
      if (!member.name) continue;
      byUserId.set(member.userId, member.name);
      if (member.email) byEmail.set(member.email, member.name);
    }
    return { byUserId, byEmail };
  }, [data]);
}
