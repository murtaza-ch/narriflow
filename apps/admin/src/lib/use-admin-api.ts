import { useApp } from "./app-context";

/** The transport and cache scope the API client's query options take. Only used behind the staff gate. */
export function useAdminApi() {
  const { runtime } = useApp();
  const { userId } = runtime.scope.snapshot();
  if (!userId) throw new Error("useAdminApi needs a signed-in staff member");
  return { transport: runtime.transport, scope: { userId } };
}
