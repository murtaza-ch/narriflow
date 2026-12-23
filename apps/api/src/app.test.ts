import { describe, expect, mock, test } from "bun:test";
import type { AppUser, WorkspaceActorContext } from "@narriflow/auth";
import { Hono } from "hono";
import { bodyClass } from "./body-limits";
import { createRouteApp, getActor } from "./http/admission";
import type { ApiEnv } from "./http/env";
import { createRequestPolicyRuntime } from "./http/request-policy-runtime";
import { createProjectsRoutes, type ProjectsRouteDeps } from "./domains/projects/routes";
import { createInventoryApp } from "./test-app";

const WEB = "http://localhost:3000";
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const user = { id: "actor-user", clerkId: "clerk-1" } as AppUser;
const context: WorkspaceActorContext = {
  userId: "actor-user",
  workspaceId: "workspace-a",
  workspaceName: "Workspace A",
  workspaceOwnerUserId: "owner-user",
  role: "owner",
  status: "active",
  pricingTier: "creator",
  isPersonal: false,
  workspaceSelectionChanged: false,
};

function policyRuntime() {
  return createRequestPolicyRuntime({
    authenticate: async (request) =>
      request.headers.get("authorization") === "Bearer good"
        ? ({ status: "authenticated", identity: { clerkUserId: "clerk-1", sessionId: "s" } } as never)
        : ({ status: "unauthenticated", reason: "missing_credential" } as const),
    loadAppUser: async () => user,
    resolveScopedWorkspace: async (_user, hint) => (hint === "workspace-a" ? context : null),
    staffAllowlist: new Set(),
    policy: {
      resolveProject: async () => ({ kind: "active", projectId: PROJECT_ID }),
      rateLimit: async () => ({ allowed: true }),
      now: () => 1_000,
    },
  });
}

const signedIn = {
  authorization: "Bearer good",
  "x-workspace-id": "workspace-a",
  origin: WEB,
};

describe("ingress", () => {
  test("health answers without credentials and names no secret", async () => {
    const app = createInventoryApp();
    const response = await app.request("/api/health");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, service: "narriflow-api", version: "test", admissionState: "open" });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("x-request-id")).toBeTruthy();
  });

  test("readiness needs the database but not Redis or providers, and fails while draining", async () => {
    expect((await createInventoryApp().request("/api/ready")).status).toBe(200);

    const down = createInventoryApp({
      health: { checkDatabase: async () => Promise.reject(new Error("connection refused: secret-host")) },
    });
    const failed = await down.request("/api/ready");
    expect(failed.status).toBe(503);
    expect(await failed.json()).toEqual({
      ok: false,
      status: "unavailable",
      checks: { configuration: "ok", database: "failed" },
    });

    const slow = createInventoryApp({
      health: { checkDatabase: () => new Promise(() => {}), databaseTimeoutMs: 20 },
    });
    expect((await slow.request("/api/ready")).status).toBe(503);

    const draining = createInventoryApp({ health: { isDraining: () => true } });
    const drained = await draining.request("/api/ready");
    expect(drained.status).toBe(503);
    expect(await drained.json()).toEqual({ ok: false, status: "draining" });
  });

  test("readiness shares one cached answer across rebuilt apps and is rate limited per address", async () => {
    let probes = 0;
    const readiness = {};
    const health = { checkDatabase: async () => { probes++; }, readiness };
    // The Worker rebuilds the app per request; the shared cache must make that invisible.
    for (let request = 0; request < 3; request++) {
      expect((await createInventoryApp({ health }).request("/api/ready")).status).toBe(200);
    }
    expect(probes).toBe(1);

    const keys: string[] = [];
    const limited = createInventoryApp({ ingressRateLimit: async ({ key }) => { keys.push(key); return { allowed: false, retryAfterSeconds: 30 } as never; } });
    const refused = await limited.request("/api/ready");
    expect(refused.status).toBe(429);
    expect(keys).toEqual([expect.stringMatching(/^ready:/)]);
  });

  test("restore fencing closes callbacks and readiness before database and domain handlers", async () => {
    let probes = 0;
    const app = createInventoryApp({ health: { admissionState: () => "fenced", isDraining: () => true,
      checkDatabase: async () => { probes++; } } });
    expect((await app.request("/api/health")).status).toBe(200);
    for (const [method, path] of [["GET", "/api/ready"], ["POST", "/api/execution/command"], ["POST", "/api/webhooks/stripe"]]) {
      expect((await app.request(path, { method })).status).toBe(503);
    }
    expect(probes).toBe(0);
  });

  test("an unknown path is a JSON 404, never a missing-policy 500", async () => {
    const response = await createInventoryApp().request("/api/nothing-here");
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: "not_found" });
  });

  test("a first-party route without a credential is a JSON 401 with the request ID", async () => {
    const response = await createInventoryApp().request("/api/recipes", {
      headers: { origin: WEB },
    });
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: "authentication_required", requestId: response.headers.get("x-request-id") });
    expect(response.headers.get("access-control-allow-origin")).toBe(WEB);
    expect(response.headers.get("access-control-allow-credentials")).toBeNull();
  });

  test("a browser origin outside the allowlist is refused, preflight included", async () => {
    const app = createInventoryApp();
    const get = await app.request("/api/recipes", { headers: { origin: "https://evil.example" } });
    expect(get.status).toBe(403);
    expect(get.headers.get("access-control-allow-origin")).toBeNull();
    const preflight = await app.request("/api/recipes", {
      method: "OPTIONS",
      headers: { origin: "https://evil.example", "access-control-request-method": "POST" },
    });
    expect(preflight.status).toBe(403);
  });

  test("a registered first-party handler with no admission declaration is refused before it runs", async () => {
    const handler = mock(() => Response.json({ hidden: true }));
    const rogue = new Hono<ApiEnv>().get("/rogue", handler);
    const response = await createInventoryApp({ domains: { session: rogue } }).request("/api/rogue", {
      headers: signedIn,
    });
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ error: "request_policy_missing" });
    expect(handler).not.toHaveBeenCalled();
  });

  test("the staff area answers the admin origin only, and 401 to an anonymous caller", async () => {
    const app = createInventoryApp();
    const anonymous = await app.request("/api/admin/session", { headers: { origin: "http://localhost:3001" } });
    expect(anonymous.status).toBe(401);
    const fromWeb = await app.request("/api/admin/session", { headers: { origin: WEB } });
    expect(fromWeb.status).toBe(403);
  });
});

describe("request bodies", () => {
  const oneMiB = 1024 * 1024;

  function chunked(bytes: number): ReadableStream<Uint8Array> {
    let sent = 0;
    return new ReadableStream({
      pull(controller) {
        if (sent >= bytes) return controller.close();
        const size = Math.min(64 * 1024, bytes - sent);
        controller.enqueue(new Uint8Array(size).fill(0x20));
        sent += size;
      },
    });
  }

  function post(app: Hono<ApiEnv>, path: string, bytes: number) {
    return app.request(path, {
      method: "POST",
      headers: { ...signedIn, "content-type": "application/json" },
      body: chunked(bytes),
      duplex: "half",
    } as RequestInit);
  }

  test("a chunked body over the control ceiling is a 413 envelope before authentication", async () => {
    const response = await post(createInventoryApp(), "/api/recipes", oneMiB + 1);
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ error: "payload_too_large" });
  });

  test("a route that declares the editor class accepts what the control class refuses", async () => {
    const editorRoute = createRouteApp({
      "POST /bulk": { kind: "workspace", capability: "content.edit" },
    }).post("/bulk", bodyClass("editor"), (c) => c.json({ workspace: getActor(c).workspaceId }));
    const app = createInventoryApp({
      policyRuntime: policyRuntime(),
      domains: { studio: editorRoute },
    });
    const accepted = await post(app, "/api/bulk", 2 * oneMiB);
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toEqual({ workspace: "workspace-a" });
    expect((await post(app, "/api/bulk", 8 * oneMiB + 1)).status).toBe(413);
  });

  test("webhooks keep their 1 MiB ceiling and are not subject to CORS or content-type guards", async () => {
    const app = createInventoryApp();
    const tooLarge = await app.request("/api/webhooks/clerk", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: chunked(oneMiB + 1),
      duplex: "half",
    } as RequestInit);
    expect(tooLarge.status).toBe(413);

    const unsigned = await app.request("/api/webhooks/clerk", {
      method: "POST",
      headers: { origin: "https://evil.example", "content-type": "text/plain" },
      body: "{}",
    });
    // Reaches the Svix adapter (which rejects the missing signature), not CORS or the JSON guard.
    expect(unsigned.status).toBe(400);
  });
});

describe("partitioned handlers behind the real policy", () => {
  function projectsApp(deps: Partial<ProjectsRouteDeps>) {
    return createInventoryApp({
      policyRuntime: policyRuntime(),
      domains: { projects: createProjectsRoutes(deps as ProjectsRouteDeps) },
    });
  }

  test("a read passes the admitted actor to the service and keeps its 404 shape", async () => {
    const getProjectSnapshot = mock(async (_actor: unknown, id: string) => ({
      project: id === PROJECT_ID ? { id } : null,
      lastSeq: 7,
    }));
    const app = projectsApp({ projectService: { getProjectSnapshot } as never });
    const found = await app.request(`/api/projects/${PROJECT_ID}`, { headers: signedIn });
    expect(found.status).toBe(200);
    expect(await found.json()).toEqual({ project: { id: PROJECT_ID }, lastSeq: 7 });
    expect(getProjectSnapshot.mock.calls[0]?.[0]).toMatchObject({
      actorUserId: "actor-user",
      workspaceId: "workspace-a",
    });
  });

  test("a mutation needs its Idempotency-Key, then validates input, in the policy's order", async () => {
    const triggerGeneration = mock(async () => ({ workflowRunId: "run-1" }));
    const app = projectsApp({ projectService: { triggerGeneration } as never });
    const base = { ...signedIn, "content-type": "application/json" };
    const url = `/api/projects/${PROJECT_ID}/generate`;

    const noKey = await app.request(url, { method: "POST", headers: base, body: "{}" });
    expect(noKey.status).toBe(400);
    expect(await noKey.json()).toMatchObject({ error: "idempotency_key_required" });

    const invalid = await app.request(url, {
      method: "POST",
      headers: { ...base, "idempotency-key": "k-1" },
      body: JSON.stringify({ contentPack: "nope" }),
    });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ error: "invalid_input" });
    expect(triggerGeneration).not.toHaveBeenCalled();
  });

  test("an unauthenticated caller never learns what the input schema accepts", async () => {
    const app = projectsApp({ projectService: {} as never });
    const response = await app.request(`/api/projects/${PROJECT_ID}/generate`, {
      method: "POST",
      headers: { origin: WEB, "content-type": "application/json", "idempotency-key": "k" },
      body: "not json",
    });
    expect(response.status).toBe(401);
  });
});

describe("draining", () => {
  test("a paused browser can preflight before receiving the typed maintenance refusal", async () => {
    const app = createInventoryApp({ health: { isDraining: () => true } });
    const preflight = await app.request("/api/session/bootstrap", {
      method: "OPTIONS",
      headers: { origin: WEB, "access-control-request-method": "POST", "access-control-request-headers": "authorization,x-workspace-id" },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("Access-Control-Allow-Origin")).toBe(WEB);
    expect(preflight.headers.get("Access-Control-Allow-Headers")?.toLowerCase()).toContain("x-workspace-id");
    const response = await app.request("/api/session/bootstrap", { method: "POST", headers: { origin: WEB } });
    expect(response.status).toBe(503);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe(WEB);
    expect(await response.json()).toMatchObject({ error: "server_draining" });
  });

  test("once draining, a first-party request is a 503 envelope with Retry-After and CORS", async () => {
    let draining = false;
    const app = createInventoryApp({ health: { isDraining: () => draining } });
    expect((await app.request("/api/recipes", { headers: { origin: WEB } })).status).toBe(401);
    draining = true;
    const response = await app.request("/api/recipes", {
      headers: { origin: WEB },
    });
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("5");
    expect(response.headers.get("access-control-allow-origin")).toBe(WEB);
    expect(await response.json()).toMatchObject({
      error: "server_draining",
      requestId: response.headers.get("x-request-id"),
      retryAfterSeconds: 5,
    });
    // Readiness is how the platform learns; liveness stays up.
    expect((await app.request("/api/health")).status).toBe(200);
    expect((await app.request("/api/ready")).status).toBe(503);
  });
});

describe("ingress refusals stay readable by first-party browsers", () => {
  test("a 414 or 431 for an allowed origin carries CORS headers; other origins and API classes do not", async () => {
    const app = createInventoryApp();
    const longPath = `/api/recipes?q=${"a".repeat(9 * 1024)}`;
    const allowed = await app.request(longPath, { headers: { origin: WEB } });
    expect(allowed.status).toBe(414);
    expect(allowed.headers.get("access-control-allow-origin")).toBe(WEB);
    expect(allowed.headers.get("vary")).toContain("Origin");
    expect(allowed.headers.get("access-control-allow-credentials")).toBeNull();
    expect(await allowed.json()).toMatchObject({ error: "uri_too_long" });

    const padded: Record<string, string> = { origin: WEB };
    for (let index = 0; index < 10; index += 1) padded[`x-pad-${index}`] = "v".repeat(4 * 1024);
    const headers = await app.request("/api/recipes", { headers: padded });
    expect(headers.status).toBe(431);
    expect(headers.headers.get("access-control-allow-origin")).toBe(WEB);

    const foreign = await app.request(longPath, { headers: { origin: "https://evil.example" } });
    expect(foreign.status).toBe(414);
    expect(foreign.headers.get("access-control-allow-origin")).toBeNull();

    const webhook = await app.request(`/api/webhooks/clerk?q=${"a".repeat(9 * 1024)}`, {
      headers: { origin: WEB },
    });
    expect(webhook.status).toBe(414);
    expect(webhook.headers.get("access-control-allow-origin")).toBeNull();
    const rest = await app.request(`/api/v1/projects?q=${"a".repeat(9 * 1024)}`, { headers: { origin: WEB } });
    expect(rest.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("application body refusals", () => {
  test("route and ordinary ceiling refusals have the common envelope, CORS and request ID", async () => {
    const app = createInventoryApp({ policyRuntime: policyRuntime() });
    for (const bytes of [9 * 1024 * 1024, 17 * 1024 * 1024]) {
      const response = await app.request("/api/recipes", {
        method: "POST",
        headers: { origin: WEB, "content-type": "application/json", "content-length": String(bytes), ...signedIn },
        body: new Uint8Array(bytes),
      });
      expect(response.status).toBe(413);
      expect(response.headers.get("access-control-allow-origin")).toBe(WEB);
      expect(response.headers.get("x-request-id")).toBeTruthy();
      expect(await response.json()).toMatchObject({ error: "payload_too_large" });
    }
    for (const [path, origin] of [
      ["/api/recipes", "https://foreign.test"],
      ["/api/webhooks/clerk", WEB],
      ["/api/v1/projects", WEB],
      ["/mcp", WEB],
    ]) {
      const response = await app.request(path, {
        method: "POST",
        headers: { origin, "content-length": String(17 * 1024 * 1024) },
        body: new Uint8Array(1),
      });
      expect(response.status).toBe(413);
      expect(response.headers.get("access-control-allow-origin")).toBeNull();
    }
  });
});
