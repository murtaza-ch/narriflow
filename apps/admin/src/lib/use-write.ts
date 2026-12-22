import { useQueryClient } from "@tanstack/react-query";
import { useAdminApi } from "./use-admin-api";

/** The write context of one submit, given the dialog's idempotency key. */
export function useWrite() {
  const { transport, scope } = useAdminApi();
  const queryClient = useQueryClient();
  return (idempotencyKey: string) => ({ transport, scope, queryClient, idempotencyKey });
}
