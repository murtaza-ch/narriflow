import { createServerClerkClient, isClerkNotFound } from "@narriflow/auth";
import { adminActions } from "@narriflow/services/admin/admin-action-runtime";
import { createAdminSuspensions } from "@narriflow/services/admin/suspensions";
import type { ApiConfig } from "../../config";
import type { SuspensionsRouteDeps } from "./suspensions";

/** An identity Clerk no longer has holds no session, so there is nothing left to ban or unban. */
function alreadyGone(error: unknown): void {
  if (!isClerkNotFound(error)) throw error;
}

export function createSuspensionsRouteDeps(config: ApiConfig): SuspensionsRouteDeps {
  let client: ReturnType<typeof createServerClerkClient> | undefined;
  const users = () => {
    client ??= createServerClerkClient(config.clerk);
    return client.users;
  };
  return {
    suspensions: createAdminSuspensions({
      actions: adminActions,
      allowlist: config.staffAllowlist,
      signIn: {
        ban: (clerkUserId) => users().banUser(clerkUserId).then(() => undefined, alreadyGone),
        unban: (clerkUserId) => users().unbanUser(clerkUserId).then(() => undefined, alreadyGone),
      },
    }),
  };
}
