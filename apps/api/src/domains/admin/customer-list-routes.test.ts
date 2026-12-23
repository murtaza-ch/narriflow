import { describe, expect, test } from "bun:test";
import type { StaffAccount } from "@narriflow/auth";
import type { AdminCredits } from "@narriflow/services/admin/credits";
import type { AdminUsers } from "@narriflow/services/admin/users";
import { createRequestPolicyRuntime } from "../../http/request-policy-runtime";
import { createInventoryApp, inertConfig } from "../../test-app";
import { createCreditsRoutes } from "./credits";
import { createUsersRoutes } from "./users";
import { createWorkspacesRoutes, type WorkspacesRouteDeps } from "./workspaces";

const ID = "2f1c6a52-0c4e-4a57-9d6b-3a9e3b6d5c10";

/** A token is `viewer`, or anything else for a signed-in person who is not staff. */
function build() {
  const reads: unknown[][] = [];
  const missing = async (...args: unknown[]) => {
    reads.push(args);
    return null;
  };
  const config = inertConfig();
  const runtime = createRequestPolicyRuntime({
    authenticate: async (request) => ({
      status: "authenticated",
      identity: {
        clerkUserId: request.headers.get("authorization")!.replace("Bearer ", ""),
        sessionId: "s",
        act: false,
        azp: config.adminOrigin,
        fva: [0, -1],
      },
    }),
    loadAppUser: async () => {
      throw new Error("nobody here needs provisioning");
    },
    resolveScopedWorkspace: async () => null,
    staffAllowlist: new Set(),
    adminOrigin: config.adminOrigin,
    staffDirectory: {
      readAccount: async (id): Promise<StaffAccount> => ({
        id,
        primaryEmail: `${id}@example.com`,
        firstName: "Sam",
        lastName: null,
        imageUrl: null,
        deletedAt: null,
        suspendedAt: null,
        staffMember: id === "viewer" ? { role: "viewer", disabledAt: null } : null,
      }),
    },
    policy: {
      resolveProject: async () => ({ kind: "missing" }),
      rateLimit: async () => ({ allowed: true, availability: "available" }),
      now: Date.now,
    },
  });
  const app = createInventoryApp({
    policyRuntime: runtime,
    admin: [
      createWorkspacesRoutes({ workspaces: { members: missing, invites: missing } as unknown as WorkspacesRouteDeps["workspaces"] }),
      createUsersRoutes({ users: { workspaces: missing, apiKeys: missing } as unknown as AdminUsers }),
      createCreditsRoutes({ credits: { grants: missing } as unknown as AdminCredits, creditDays: async () => ({ days: [] }) }),
    ],
  });
  const get = (path: string) => app.request(`/api/admin${path}`, { headers: { authorization: "Bearer viewer" } });
  return { get, reads };
}

const LISTS = [
  `/workspaces/${ID}/members`,
  `/workspaces/${ID}/invites`,
  `/users/${ID}/workspaces`,
  `/users/${ID}/api-keys`,
  `/credits/workspaces/${ID}/grants`,
];

describe("staff lists of a customer record", () => {
  test.each(LISTS)("%s answers 404 when the record does not exist", async (path) => {
    const { get, reads } = build();

    expect((await get(path)).status).toBe(404);
    expect(reads).toMatchObject([[ID, { limit: 25 }]]);
  });

  test.each(LISTS)("%s refuses a query it does not know", async (path) => {
    const { get, reads } = build();

    expect((await get(`${path}?limit=101`)).status).toBe(400);
    expect((await get(`${path}?offset=25`)).status).toBe(400);
    expect(reads).toEqual([]);
  });
});
