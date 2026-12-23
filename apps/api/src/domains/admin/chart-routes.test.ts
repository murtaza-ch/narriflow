import { describe, expect, test } from "bun:test";
import type { StaffAccount } from "@narriflow/auth";
import type { AdminActions } from "@narriflow/services/admin/admin-action-runtime";
import type { AdminCredits } from "@narriflow/services/admin/credits";
import type { AdminJobActions } from "@narriflow/services/admin/job-actions";
import { createRequestPolicyRuntime } from "../../http/request-policy-runtime";
import { createInventoryApp, inertConfig } from "../../test-app";
import { createCreditsRoutes } from "./credits";
import { createJobsRoutes, type JobsRouteDeps } from "./jobs";

const WORKSPACE = "2f1c6a52-0c4e-4a57-9d6b-3a9e3b6d5c10";

/** A token is `viewer`, or anything else for a signed-in person who is not staff. */
function build() {
  const reads: unknown[][] = [];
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
      createJobsRoutes({
        jobs: {
          history: async (kind, range) => {
            reads.push([kind, range]);
            return { kind, range, buckets: [] };
          },
        } as JobsRouteDeps["jobs"],
        actions: {} as AdminJobActions,
        adminActions: {} as AdminActions,
        cached: (_key, read) => read(),
      }),
      createCreditsRoutes({
        credits: {} as AdminCredits,
        creditDays: async (workspaceId, days) => {
          reads.push([workspaceId, days]);
          return { days: [] };
        },
      }),
    ],
  });
  const get = (path: string, token = "viewer") =>
    app.request(`/api/admin${path}`, { headers: { authorization: `Bearer ${token}` } });
  return { get, reads };
}

const daily = `/workspaces/${WORKSPACE}/credits/daily`;

describe("staff chart reads", () => {
  test("any staff member reads them, with a default range", async () => {
    const { get, reads } = build();

    expect((await get("/jobs/renders/history")).status).toBe(200);
    expect((await get("/jobs/posts/history?range=24h")).status).toBe(200);
    expect((await get(daily)).status).toBe(200);
    expect((await get(`${daily}?days=90`)).status).toBe(200);
    expect(reads).toEqual([
      ["renders", "7d"],
      ["posts", "24h"],
      [WORKSPACE, 30],
      [WORKSPACE, 90],
    ]);
  });

  test.each(["/jobs/renders/history", daily])("%s is refused to someone who is not staff", async (path) => {
    const { get, reads } = build();

    expect((await get(path, "customer")).status).toBe(403);
    expect(reads).toEqual([]);
  });

  test.each([
    "/jobs/renders/history?range=90d",
    "/jobs/renders/history?window=7d",
    "/jobs/uploads/history",
    `${daily}?days=0`,
    `${daily}?days=366`,
    `${daily}?days=1.5`,
    "/workspaces/nope/credits/daily",
  ])("%s is refused before any read", async (path) => {
    const { get, reads } = build();

    expect((await get(path)).status).toBe(400);
    expect(reads).toEqual([]);
  });
});
