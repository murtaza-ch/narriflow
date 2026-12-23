import { describe, expect, mock, test } from "bun:test";
import type {
  AppUser,
  StaffAccount,
  SupportSessionRecord,
  VerifiedClerkIdentity,
  WorkspaceActorContext,
} from "@narriflow/auth";
import { hashSupportToken } from "@narriflow/services/admin/support-sessions";
import type { StaffRole } from "@narriflow/validators/admin/permissions";
import { createSessionRoutes, type SessionRouteDeps } from "./domains/session/routes";
import { registrationOf, SUPPORT_SESSION_END_ROUTE } from "./http/admission";
import { createRequestPolicyRuntime } from "./http/request-policy-runtime";
import { createInventoryApp } from "./test-app";

const WEB = "http://localhost:3000";
const ADMIN = "http://localhost:3001";
const WORKSPACE = "11111111-1111-4111-8111-111111111111";
const OTHER_WORKSPACE = "22222222-2222-4222-8222-222222222222";
const SESSION_ID = "33333333-3333-4333-8333-333333333333";
const TOKEN = `${SESSION_ID}.${"a".repeat(43)}`;
const NOW = new Date("2026-12-22T12:00:00Z");

/** Every route a support session reaches. Adding one here means reading its handler first. */
const ALLOWED = [
  "GET /api/asset-library/fonts/:id/usage",
  "GET /api/asset-library/media",
  "GET /api/asset-library/media/:id",
  "GET /api/asset-library/media/:id/usage",
  "GET /api/asset-library/summary",
  "GET /api/audio-assets",
  "GET /api/audio-assets/:id/playback-url",
  "GET /api/automation",
  "GET /api/autopilot/rules",
  "GET /api/billing/state",
  "GET /api/brand-fonts",
  "GET /api/brand-kit",
  "GET /api/brand-profiles",
  "GET /api/brand-profiles/:id",
  "GET /api/brand-profiles/:id/detail",
  "GET /api/brand-profiles/:id/scene-templates",
  "GET /api/brand-profiles/default",
  "GET /api/brand-templates",
  "GET /api/brand-templates/:id",
  "GET /api/brand-templates/:id/editor-assets",
  "GET /api/brand-templates/:id/profile",
  "GET /api/home",
  "GET /api/ingest/:projectId",
  "GET /api/performance/guidance",
  "GET /api/performance/what-worked",
  "GET /api/projects",
  "GET /api/projects/:id",
  "GET /api/projects/:id/analytics",
  "GET /api/projects/:id/auto-censor",
  "GET /api/projects/:id/campaign-operations",
  "GET /api/projects/:id/campaign-operations/editor-action-catalog",
  "GET /api/projects/:id/clips",
  "GET /api/projects/:id/clips/:clipId/preview-peaks",
  "GET /api/projects/:id/clips/previews",
  "GET /api/projects/:id/content-pack",
  "GET /api/projects/:id/content-suite",
  "GET /api/projects/:id/credit-usage",
  "GET /api/projects/:id/detail",
  "GET /api/projects/:id/dubs",
  "GET /api/projects/:id/dubs/allowance",
  "GET /api/projects/:id/export-bundles",
  "GET /api/projects/:id/export-bundles/:bundleId",
  "GET /api/projects/:id/finishing",
  "GET /api/projects/:id/runs/:workflowRunId",
  "GET /api/projects/:id/social-posts",
  "GET /api/projects/:id/social-posts/:postId/publication",
  "GET /api/projects/:id/social-posts/clip-history",
  "GET /api/projects/:id/spare-moments",
  "GET /api/projects/:id/thumbnail-frames/:operationId",
  "GET /api/projects/:id/transcript",
  "GET /api/projects/:id/transcript/utterances",
  "GET /api/projects/:id/workflow-history",
  "GET /api/projects/explorer",
  "GET /api/publishing/calendar",
  "GET /api/publishing/proposals",
  "GET /api/publishing/proposals/count",
  "GET /api/publishing/queue",
  "GET /api/recipes",
  "GET /api/session/bootstrap",
  "GET /api/social/accounts",
  "GET /api/social/accounts/:accountId/posting-schedule",
  "GET /api/visual-assets",
  "GET /api/workspace",
  "GET /api/workspace/bootstrap",
  "GET /api/workspace/calendar/filters",
  "GET /api/workspace/calendar/posts",
  "GET /api/workspace/censor-words",
  "GET /api/workspace/export-projects",
  "GET /api/workspace/exports",
  "GET /api/workspace/folders",
  "GET /api/workspace/members",
  "GET /api/workspace/notices",
  "GET /api/workspace/search",
  "GET /api/workspace/usage",
  "GET /api/zoom/connections",
  "POST /api/session/support-session/end",
];

const customer = {
  id: "customer-1",
  clerkId: "clerk_customer",
  primaryEmail: "customer@example.com",
  firstName: "Casey",
  lastName: "Customer",
  imageUrl: null,
  deletedAt: null,
  suspendedAt: null,
} as AppUser;

const membership: WorkspaceActorContext = {
  userId: customer.id,
  workspaceId: WORKSPACE,
  workspaceName: "Acme",
  workspaceOwnerUserId: customer.id,
  role: "owner",
  status: "active",
  pricingTier: "pro",
  isPersonal: false,
  workspaceSelectionChanged: false,
};

function staffAccount(role: StaffRole | null, over: Partial<StaffAccount> = {}): StaffAccount {
  return {
    id: "staff-1",
    primaryEmail: "staff@example.com",
    firstName: "Sam",
    lastName: null,
    imageUrl: null,
    deletedAt: null,
    suspendedAt: null,
    staffMember: role ? { role, disabledAt: null } : null,
    ...over,
  };
}

function record(over: Partial<SupportSessionRecord> = {}): SupportSessionRecord {
  return {
    id: SESSION_ID,
    staffUserId: "staff-1",
    expiresAt: new Date(NOW.getTime() + 60_000),
    endedAt: null,
    workspaceStatus: "active",
    member: { user: customer, context: membership },
    ...over,
  };
}

interface World {
  staff?: StaffAccount | null;
  session?: SupportSessionRecord | null;
  identity?: Partial<VerifiedClerkIdentity> | null;
}

/** A signed-in staff member with a live session, unless `world` says otherwise. */
function setup({ staff = staffAccount("support"), session = record(), identity = {} }: World = {}) {
  const read = mock(async (tokenHash: string) => (tokenHash === hashSupportToken(TOKEN) ? session : null));
  const rateKeys: string[] = [];
  const resolveProject = mock(async () => ({ kind: "missing" as const }));
  const loadAppUser = mock(async () => customer);
  const resolveScopedWorkspace = mock(async () => membership);
  const policyRuntime = createRequestPolicyRuntime({
    authenticate: async () =>
      identity
        ? {
            status: "authenticated",
            identity: { clerkUserId: "clerk_staff", sessionId: "s", azp: WEB, ...identity } as VerifiedClerkIdentity,
          }
        : { status: "unauthenticated", reason: "missing_credential" },
    loadAppUser,
    resolveScopedWorkspace,
    staffAllowlist: new Set(),
    adminOrigin: ADMIN,
    staffDirectory: { readAccount: async () => staff },
    supportSessions: { read },
    supportSessionNow: () => NOW,
    policy: {
      resolveProject,
      rateLimit: async ({ key }) => {
        rateKeys.push(key);
        return { allowed: true };
      },
      now: Date.now,
    },
  });
  const exit = mock(async () => ({}));
  const listUserWorkspaces = mock(async () =>
    [WORKSPACE, OTHER_WORKSPACE].map((id) => ({
      role: "owner",
      workspace: {
        id,
        name: id === WORKSPACE ? "Acme" : "Side project",
        ownerUserId: customer.id,
        avatarStorageKey: null,
        personalOwnerUserId: null,
        status: "active",
        pricingTier: "pro",
      },
    })),
  );
  const resolveWorkspaceContext = mock(async () => membership);
  const presignAvatarUrls = mock(async (workspaces: { id: string }[]) =>
    Object.fromEntries(workspaces.map(({ id }) => [id, `r2://bucket/avatars/${id}`])),
  );
  const sessionRoutes = createSessionRoutes({
    listUserWorkspaces,
    resolveWorkspaceContext,
    workspaceService: { presignAvatarUrls },
    projectService: {
      getAuthorizedUsageSummary: async () => ({
        tier: "pro",
        usedCredits: 0,
        reservedCredits: 0,
        limitCredits: 10,
        remainingCredits: 10,
        periodStart: NOW,
        renewsAt: NOW,
        inFlight: 0,
        inFlightLimit: 1,
        maxUploadSeconds: 60,
      }),
    },
    exitSupportSession: exit,
    authContinuation: { issuerUrl: null, consentOrigin: null },
  } as unknown as SessionRouteDeps);
  const app = createInventoryApp({ policyRuntime, domains: { session: sessionRoutes } });
  const call = (path: string, init: { method?: string; workspace?: string | null; token?: string | null } = {}) => {
    const { method = "GET", workspace = WORKSPACE, token = TOKEN } = init;
    return app.request(path, {
      method,
      headers: {
        origin: WEB,
        authorization: "Bearer staff",
        "content-type": "application/json",
        ...(workspace ? { "x-workspace-id": workspace } : {}),
        ...(token === null ? {} : { "x-support-session": token }),
      },
      body: method === "GET" || method === "HEAD" ? undefined : "{}",
    });
  };
  return {
    app,
    call,
    read,
    rateKeys,
    exit,
    resolveProject,
    resolveScopedWorkspace,
    resolveWorkspaceContext,
    loadAppUser,
    listUserWorkspaces,
    presignAvatarUrls,
  };
}

const sample = (path: string) => path.replace(/:[A-Za-z0-9_]+(\{[^}]*\})?/g, "sample").replace(/\*/g, "sample");

async function codeOf(response: Response): Promise<string | undefined> {
  return ((await response.json().catch(() => ({}))) as { error?: string }).error;
}

describe("default deny", () => {
  test("exactly the listed routes are declared for support sessions", () => {
    const { app } = setup();
    const declared = new Set(
      app.routes
        .filter((route) => registrationOf(route.handler)?.support)
        .map((route) => `${route.method} ${route.path}`),
    );
    expect([...declared].sort()).toEqual([...ALLOWED].sort());
    expect([...declared].filter((key) => !key.startsWith("GET "))).toEqual([
      SUPPORT_SESSION_END_ROUTE.replace(" /", " /api/"),
    ]);
  });

  test("every other mounted route refuses a live support session before doing anything", async () => {
    const world = setup();
    const allowed = new Set(ALLOWED);
    const refused = new Map<string, { method: string; path: string }>();
    for (const route of world.app.routes) {
      // `use` and `all` entries answer any method; try a read and a write of their path.
      for (const method of route.method === "ALL" ? ["GET", "POST"] : [route.method]) {
        const key = `${method} ${route.path}`;
        // A preflight carries no custom header, and an OPTIONS handler only answers preflights.
        if (method === "OPTIONS" || allowed.has(key)) continue;
        refused.set(key, { method, path: sample(route.path) });
      }
    }
    const protocol = [...refused.keys()].filter((key) => / \/(api\/v1|mcp)(\/|$)/.test(key));
    expect(protocol.length).toBeGreaterThan(20);
    expect(refused.size).toBeGreaterThan(300);

    const reached: string[] = [];
    for (const [key, { method, path }] of refused) {
      const response = await world.call(path, { method });
      if (response.status !== 403 || (await codeOf(response)) !== "support_session_view_only") {
        reached.push(`${key} -> ${response.status}`);
      }
    }
    expect(reached).toEqual([]);
    expect(world.read).not.toHaveBeenCalled();
    expect(world.loadAppUser).not.toHaveBeenCalled();
    expect(world.resolveProject).not.toHaveBeenCalled();
  });

  test("an unknown path is refused too", async () => {
    const response = await setup().call("/api/nothing-here");
    expect(response.status).toBe(403);
  });

  test("the refusal is readable by the web app, and preflights pass", async () => {
    const { app, call } = setup();
    const refusal = await call("/api/projects", { method: "POST" });
    expect(refusal.headers.get("access-control-allow-origin")).toBe(WEB);
    const preflight = await app.request("/api/projects", {
      method: "OPTIONS",
      headers: { origin: WEB, "access-control-request-method": "GET", "access-control-request-headers": "x-support-session" },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-headers")).toContain("X-Support-Session");
  });
});

describe("viewing as the customer", () => {
  test("the bootstrap provisions nothing and lists only this Workspace", async () => {
    const world = setup();
    const response = await world.call("/api/session/bootstrap");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      user: { id: string };
      memberships: { id: string; role: string; avatarUrl: string }[];
      capabilities: Record<string, boolean>;
      supportSession: { id: string; workspaceName: string; customer: { email: string } };
    };
    expect(body.user.id).toBe(customer.id);
    // The customer is the owner; the session reads as a viewer, and every answer is filtered.
    expect(body.memberships).toEqual([expect.objectContaining({ id: WORKSPACE, role: "viewer", avatarUrl: "" })]);
    expect(body.capabilities).toMatchObject({ "content.view": true, "content.edit": false, "workspace.manage": false });
    // The other Workspace's avatar is never signed.
    expect(world.presignAvatarUrls.mock.calls.map(([workspaces]) => workspaces.map(({ id }) => id))).toEqual([[WORKSPACE]]);
    expect(body.supportSession).toMatchObject({ id: SESSION_ID, workspaceName: "Acme", customer: { email: customer.primaryEmail } });
    expect(world.resolveWorkspaceContext).not.toHaveBeenCalled();
    expect(world.resolveScopedWorkspace).not.toHaveBeenCalled();
    expect(world.loadAppUser).not.toHaveBeenCalled();
    // Staff spend their own rate limit, never the customer's.
    expect(world.rateKeys.length).toBeGreaterThan(0);
    expect(world.rateKeys.filter((key) => key.includes(customer.id) || key.includes(WORKSPACE))).toEqual([]);
  });

  test("a Project is resolved for the customer and their Workspace", async () => {
    const world = setup();
    const response = await world.call(`/api/projects/${OTHER_WORKSPACE}`);
    expect(response.status).toBe(404);
    expect(world.resolveProject).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: expect.objectContaining({ actorUserId: customer.id, workspaceId: WORKSPACE, role: "viewer" }),
      }),
    );
  });

  test("Exit ends the session as the staff member", async () => {
    const world = setup();
    const response = await world.call("/api/session/support-session/end", { method: "POST" });
    expect(response.status).toBe(200);
    expect(world.exit).toHaveBeenCalledWith(
      { id: SESSION_ID, workspaceId: WORKSPACE },
      { userId: "staff-1", email: "staff@example.com", role: "support" },
      expect.any(String),
    );
  });

  test("the end route without a support session ends nothing", async () => {
    const world = setup();
    const response = await world.call("/api/session/support-session/end", { method: "POST", token: null });
    expect(response.status).toBe(404);
    expect(world.exit).not.toHaveBeenCalled();
  });
});

const ROUTES = [
  "/api/session/bootstrap",
  "/api/workspace/usage",
  `/api/projects/${OTHER_WORKSPACE}`,
];

describe("a session that may not be used", () => {
  const cases: [string, World][] = [
    ["expired", { session: record({ expiresAt: NOW }) }],
    ["ended", { session: record({ endedAt: NOW }) }],
    ["unknown", { session: null }],
    ["another staff member's", { session: record({ staffUserId: "staff-2" }) }],
    ["held by someone who is not staff", { staff: staffAccount(null) }],
    ["held by staff demoted below Support", { staff: staffAccount("viewer") }],
    ["held by disabled staff", { staff: staffAccount(null, { staffMember: { role: "owner", disabledAt: NOW } }) }],
    ["held by suspended staff", { staff: staffAccount("support", { suspendedAt: NOW }) }],
    ["of a removed member", { session: record({ member: null }) }],
    ["of a suspended user", { session: record({ member: { user: { ...customer, suspendedAt: NOW }, context: membership } }) }],
    ["of a deleted user", { session: record({ member: { user: { ...customer, deletedAt: NOW }, context: membership } }) }],
    ["of a suspended Workspace", { session: record({ workspaceStatus: "suspended" }) }],
    ["of a closed Workspace", { session: record({ workspaceStatus: "closed" }) }],
    ["opened from an impersonation", { identity: { act: true } }],
    ["opened from a dashboard token", { identity: { azp: ADMIN } }],
  ];

  test.each(cases)("%s answers as ended on every kind of route", async (_name, world) => {
    const built = setup(world);
    for (const path of ROUTES) {
      const response = await built.call(path);
      expect(response.status).toBe(403);
      expect(await codeOf(response)).toBe("support_session_ended");
    }
    const exit = await built.call("/api/session/support-session/end", { method: "POST" });
    expect(exit.status).toBe(403);
    expect(built.exit).not.toHaveBeenCalled();
    expect(built.listUserWorkspaces).not.toHaveBeenCalled();
    expect(built.resolveProject).not.toHaveBeenCalled();
  });

  test("a token of the wrong shape reads nothing", async () => {
    const world = setup();
    const response = await world.call("/api/session/bootstrap", { token: "nonsense" });
    expect(response.status).toBe(403);
    expect(world.read).not.toHaveBeenCalled();
  });

  test("nobody signed in is 401, not a session", async () => {
    const world = setup({ identity: null });
    expect((await world.call("/api/session/bootstrap")).status).toBe(401);
    expect(world.read).not.toHaveBeenCalled();
  });

  test("another Workspace hint is refused, and a Workspace route needs one", async () => {
    const world = setup();
    for (const path of ROUTES) {
      const response = await world.call(path, { workspace: OTHER_WORKSPACE });
      expect(response.status).toBe(409);
    }
    expect((await world.call("/api/workspace/usage", { workspace: null })).status).toBe(409);
    expect((await world.call(`/api/session/bootstrap?workspaceId=${OTHER_WORKSPACE}`, { workspace: null })).status).toBe(409);
    expect((await world.call("/api/session/support-session/end", { method: "POST", workspace: OTHER_WORKSPACE })).status).toBe(409);
    expect(world.listUserWorkspaces).not.toHaveBeenCalled();
    expect(world.resolveProject).not.toHaveBeenCalled();
    expect(world.exit).not.toHaveBeenCalled();
  });
});
