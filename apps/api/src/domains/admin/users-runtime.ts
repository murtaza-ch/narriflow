import { createServerClerkClient } from "@narriflow/auth";
import { adminActions } from "@narriflow/services/admin/admin-action-runtime";
import { createAdminUsers } from "@narriflow/services/admin/users";
import type { ApiConfig } from "../../config";
import { clerkSessionDirectory } from "./clerk-sessions";
import type { UsersRouteDeps } from "./users";

export function createUsersRouteDeps(config: ApiConfig): UsersRouteDeps {
  let client: ReturnType<typeof createServerClerkClient> | undefined;
  return {
    users: createAdminUsers({
      allowlist: config.staffAllowlist,
      actions: adminActions,
      sessions: clerkSessionDirectory(() => (client ??= createServerClerkClient(config.clerk))),
    }),
  };
}
