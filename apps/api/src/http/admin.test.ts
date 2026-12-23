import { describe, expect, test } from "bun:test";
import type { StaffAccount, VerifiedClerkIdentity } from "@narriflow/auth";
import {
  type AdminActionStore,
  type AdminAuditRecord,
  createAdminActions,
  type NewAdminAuditRow,
} from "@narriflow/services/admin/admin-action";
import type { StaffRole } from "@narriflow/validators/admin/permissions";
import { createAdminDomainRoutes } from "../domains/admin";
import type { AdmissionTable } from "../domains/platform/admission-table";
import { createInventoryApp, inertConfig } from "../test-app";
import { adminActionRequest } from "./admin";
import { createRouteApp } from "./admission";
import type { RateLimitCheck } from "./request-policy";
import { createRequestPolicyRuntime } from "./request-policy-runtime";

const ADMIN = "http://localhost:3001";
const WEB = "http://localhost:3000";

/** One signed-in session per bearer token. */
const SESSIONS: Record<string, Partial<VerifiedClerkIdentity>> = {
  viewer: { azp: ADMIN, fva: [0, -1] },
  admin: { azp: ADMIN, fva: [9, -1] },
  "admin-stale": { azp: ADMIN, fva: [10, -1] },
  "admin-unverified": { azp: ADMIN, fva: [-1, -1] },
  "admin-no-fva": { azp: ADMIN, fva: null },
  "admin-web-token": { azp: WEB, fva: [0, -1] },
  "admin-no-azp": { azp: null, fva: [0, -1] },
  "admin-impersonating": { azp: ADMIN, act: true, fva: [0, -1] },
  customer: { azp: ADMIN, fva: [0, -1] },
  disabled: { azp: ADMIN, fva: [0, -1] },
};

function account(role: StaffRole | null, disabled = false): StaffAccount {
  return {
    id: `user-${role}`,
    primaryEmail: `${role}@example.com`,
    firstName: "Sam",
    lastName: null,
    imageUrl: null,
    deletedAt: null,
    suspendedAt: null,
    staffMember: role ? { role, disabledAt: disabled ? new Date() : null } : null,
  };
}

const ACCOUNTS: Record<string, StaffAccount> = {
  viewer: account("viewer"),
  admin: account("admin"),
  customer: account(null),
  disabled: account("owner", true),
};

/** `admin-stale` and the other variants are the same person as `admin`. */
const personOf = (token: string) => (token.startsWith("admin") ? "admin" : token);

function memoryStore() {
  const rows: Array<AdminAuditRecord & NewAdminAuditRow> = [];
  const store: AdminActionStore<null> = {
    async start(row) {
      const held = rows.find(
        (candidate) =>
          candidate.staffUserId === row.staffUserId && candidate.idempotencyKey === row.idempotencyKey,
      );
      if (held) return { created: false, record: held };
      const record = { ...row, id: `audit-${rows.length + 1}`, status: "started" as const, result: null, errorCode: null };
      rows.push(record);
      return { created: true, record };
    },
    claim: async () => false,
    async finish(id, _claimedAt, finish) {
      const row = rows.find((candidate) => candidate.id === id);
      if (!row) return false;
      Object.assign(row, finish);
      return true;
    },
    transaction: (run) => run(null),
  };
  return { rows, store };
}

const testAdmission = {
  "GET /admin/things": { kind: "staff", permission: "platform.read" },
  "POST /admin/things": { kind: "staff", permission: "credits.grant", audit: "thing.create" },
  "POST /admin/things/careful": { kind: "staff", permission: "credits.grant", stepUp: true, audit: "thing.careful" },
  "POST /admin/things/forgetful": { kind: "staff", permission: "credits.grant", audit: "thing.forget" },
} as const satisfies AdmissionTable;

function build(options: { check?: RateLimitCheck } = {}) {
  const limits: Array<{ key: string; limit: number }> = [];
  const audit = memoryStore();
  const actions = createAdminActions(audit.store);
  const runs: string[] = [];

  const things = createRouteApp(testAdmission)
    .get("/admin/things", (c) => c.json({ ok: true }))
    .post("/admin/things", async (c) => {
      const result = await actions.database(
        adminActionRequest(c, { target: { type: "workspace", id: "ws-1" }, input: { amount: 1 } }),
        async () => {
          runs.push("create");
          return { result: { created: true } };
        },
      );
      return c.json(result);
    })
    .post("/admin/things/careful", async (c) =>
      c.json(
        await actions.database(
          adminActionRequest(c, { target: { type: "workspace", id: "ws-1" }, input: {} }),
          async () => ({ result: { careful: true } }),
        ),
      ),
    )
    .post("/admin/things/forgetful", (c) => c.json({ ok: true }));

  const config = inertConfig();
  const runtime = createRequestPolicyRuntime({
    authenticate: async (request) => {
      const token = request.headers.get("authorization")?.replace("Bearer ", "") ?? "";
      const session = SESSIONS[token];
      return session
        ? {
            status: "authenticated",
            identity: { clerkUserId: personOf(token), sessionId: "s", act: false, azp: null, fva: null, ...session },
          }
        : { status: "unauthenticated", reason: "missing_credential" };
    },
    loadAppUser: async () => {
      throw new Error("nobody here needs provisioning");
    },
    resolveScopedWorkspace: async () => null,
    staffAllowlist: new Set(),
    adminOrigin: config.adminOrigin,
    staffDirectory: { readAccount: async (clerkUserId) => ACCOUNTS[clerkUserId] ?? null },
    policy: {
      resolveProject: async () => ({ kind: "missing" }),
      rateLimit: async ({ key, limit }) => {
        limits.push({ key, limit });
        return options.check ?? { allowed: true, availability: "available" };
      },
      now: Date.now,
    },
  });
  const app = createInventoryApp({ policyRuntime: runtime, admin: [...createAdminDomainRoutes(config), things] });

  const call = (path: string, token: string | null, init: { method?: string; key?: string | null; origin?: string } = {}) =>
    app.request(path, {
      method: init.method ?? "GET",
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(init.method === "POST" && init.key !== null ? { "idempotency-key": init.key ?? "key-1" } : {}),
        ...(init.origin ? { origin: init.origin } : {}),
      },
    });
  return { app, call, limits, rows: audit.rows, runs };
}

const refused = async (response: Response) => [response.status, ((await response.json()) as { error: string }).error];

describe("who is staff", () => {
  test("the session route answers the live staff record", async () => {
    const { call } = build();
    const response = await call("/api/admin/session", "viewer", { origin: ADMIN });
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe(ADMIN);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({
      staff: { userId: "user-viewer", email: "viewer@example.com", name: "Sam", imageUrl: null, role: "viewer" },
      environment: "development",
    });
  });

  test.each([
    [null, 401, "authentication_required"],
    ["admin-web-token", 403, "staff_required"],
    ["admin-no-azp", 403, "staff_required"],
    ["admin-impersonating", 403, "staff_required"],
    ["customer", 403, "staff_required"],
    ["disabled", 403, "staff_required"],
  ] as const)("%s is refused", async (token, status, error) => {
    const { call } = build();
    expect(await refused(await call("/api/admin/session", token))).toEqual([status, error]);
  });

  test("an admin token is not a customer session", async () => {
    const { call } = build();
    expect(await refused(await call("/api/recipes", "admin"))).toEqual([401, "authentication_required"]);
  });

  test("a role without the route's permission is refused before anything is recorded", async () => {
    const { call, rows } = build();
    expect(await refused(await call("/api/admin/things", "viewer", { method: "POST" }))).toEqual([403, "capability_denied"]);
    expect(rows).toEqual([]);
  });

  test.each(["admin-stale", "admin-unverified", "admin-no-fva"])("%s cannot step up", async (token) => {
    const { call, rows } = build();
    const response = await call("/api/admin/things/careful", token, { method: "POST" });
    expect(await refused(response)).toEqual([403, "reverification_required"]);
    expect(rows).toEqual([]);
  });

  test("a factor verified within ten minutes steps up", async () => {
    const { call } = build();
    expect((await call("/api/admin/things/careful", "admin", { method: "POST" })).status).toBe(200);
  });
});

describe("staff mutations", () => {
  test("are keyed, audited, and replayed for the same key", async () => {
    const { call, rows, runs } = build();
    const first = await call("/api/admin/things", "admin", { method: "POST" });
    const second = await call("/api/admin/things", "admin", { method: "POST" });
    expect(await first.json()).toEqual({ created: true });
    expect(await second.json()).toEqual({ created: true });
    expect(first.headers.get("idempotent-replayed")).toBeNull();
    expect(second.headers.get("idempotent-replayed")).toBe("true");
    expect(runs).toEqual(["create"]);
    expect(rows).toEqual([
      expect.objectContaining({
        action: "thing.create",
        staffUserId: "user-admin",
        staffRole: "admin",
        status: "succeeded",
        requestId: first.headers.get("x-request-id"),
      }),
    ]);
  });

  test("need an Idempotency-Key", async () => {
    const { call, rows } = build();
    const response = await call("/api/admin/things", "admin", { method: "POST", key: null });
    expect(await refused(response)).toEqual([400, "idempotency_key_required"]);
    expect(rows).toEqual([]);
  });

  test("that succeed without an audited action are a 500", async () => {
    const { call } = build();
    const response = await call("/api/admin/things/forgetful", "admin", { method: "POST" });
    expect(await refused(response)).toEqual([500, "internal_error"]);
  });

  test("spend the staff member's own read and mutation limits", async () => {
    const { call, limits } = build();
    await call("/api/admin/things", "admin");
    await call("/api/admin/things", "admin", { method: "POST" });
    expect(limits).toEqual([
      { key: "api-admin-read:admin", limit: 240 },
      { key: "api-admin-mutation:admin", limit: 30 },
    ]);
  });

  test("are refused when the limit is spent", async () => {
    const { call } = build({ check: { allowed: false, availability: "available", retryAfterSeconds: 9 } });
    const response = await call("/api/admin/things", "admin");
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("9");
  });

  test("pause while the limiter is unavailable, while reads continue", async () => {
    const { call, rows } = build({ check: { allowed: true, availability: "unavailable" } });
    expect((await call("/api/admin/things", "admin")).status).toBe(200);
    expect(await refused(await call("/api/admin/things", "admin", { method: "POST" }))).toEqual([503, "mutations_unavailable"]);
    expect(rows).toEqual([]);
  });
});

describe("the admin chain", () => {
  test("ends in its own 404", async () => {
    const { call } = build();
    expect(await refused(await call("/api/admin/nothing-here", "admin"))).toEqual([404, "not_found"]);
  });

  test("allows the admin origin only, and customer routes never allow it", async () => {
    const { app, call } = build();
    const preflight = await app.request("/api/admin/things", {
      method: "OPTIONS",
      headers: { origin: ADMIN, "access-control-request-method": "POST" },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe(ADMIN);
    expect(preflight.headers.get("access-control-allow-headers")).toBe("Authorization,Content-Type,Idempotency-Key");
    expect(await refused(await call("/api/admin/things", "admin", { origin: WEB }))).toEqual([403, "origin_not_allowed"]);
    expect(await refused(await call("/api/recipes", null, { origin: ADMIN }))).toEqual([403, "origin_not_allowed"]);
  });
});
