import type { AdminCreditsWrite } from "@narriflow/api-client/admin/credits";
import { useQueryClient } from "@tanstack/react-query";
import { useAdminApi } from "../../lib/use-admin-api";

/** The write context of one submit, given the dialog's idempotency key. */
export function useCreditsWrite(): (idempotencyKey: string) => AdminCreditsWrite {
  const { transport, scope } = useAdminApi();
  const queryClient = useQueryClient();
  return (idempotencyKey) => ({ transport, scope, queryClient, idempotencyKey });
}
