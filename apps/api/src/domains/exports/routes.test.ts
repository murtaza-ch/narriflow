import { describe, expect, mock, test } from "bun:test";
import { ClipExportError } from "@narriflow/services/clip-export.service";
import { PlanRequirementError } from "@narriflow/services/plan-features";
import type { AppUser, WorkspaceActorContext } from "@narriflow/auth";
import { createRequestPolicyRuntime } from "../../http/request-policy-runtime";
import { createInventoryApp } from "../../test-app";
import { type ExportsRouteDeps, createExportsRoutes } from "./routes";

const PROJECT_ID = "40000000-0000-4000-8000-000000000001";
const CLIP_ID = "40000000-0000-4000-8000-000000000002";
const EXPORT_ID = "40000000-0000-4000-8000-000000000003";
const VARIANT_ID = "40000000-0000-4000-8000-000000000004";
const BUNDLE_ID = "40000000-0000-4000-8000-000000000005";
const WEB = "http://localhost:3000";
const user = { id: "actor-user", clerkId: "clerk-1" } as AppUser;

function context(role: WorkspaceActorContext["role"]): WorkspaceActorContext {
  return {
    userId: "actor-user",
    workspaceId: "workspace-a",
    workspaceName: "Workspace A",
    workspaceOwnerUserId: "owner-user",
    role,
    status: "active",
    pricingTier: "creator",
    isPersonal: false,
    workspaceSelectionChanged: false,
  };
}

function appWith(
  deps: Partial<ExportsRouteDeps>,
  options: { role?: WorkspaceActorContext["role"]; rateAllowed?: boolean } = {},
) {
  const policyRuntime = createRequestPolicyRuntime({
    authenticate: async (request) =>
      request.headers.get("authorization") === "Bearer good"
        ? ({ status: "authenticated", identity: { clerkUserId: "clerk-1", sessionId: "s" } } as never)
        : ({ status: "unauthenticated", reason: "missing_credential" } as const),
    loadAppUser: async () => user,
    resolveScopedWorkspace: async (_user, hint) =>
      hint === "workspace-a" ? context(options.role ?? "editor") : null,
    staffAllowlist: new Set(),
    policy: {
      resolveProject: async () => ({ kind: "active", projectId: PROJECT_ID }),
      rateLimit: async () => ({
        allowed: options.rateAllowed ?? true,
        availability: "available",
        retryAfterSeconds: 30,
        limit: 12,
        remaining: 5,
      }),
      now: () => 1_000,
    },
  });
  return createInventoryApp({
    policyRuntime,
    domains: { exports: createExportsRoutes(deps as ExportsRouteDeps) },
  });
}

const headers = { authorization: "Bearer good", "x-workspace-id": "workspace-a", origin: WEB };
const request = (app: ReturnType<typeof appWith>, path: string, init: RequestInit = {}) =>
  app.request(path, { headers, ...init });

describe("Workspace exports list", () => {
  const page = { items: [], nextCursor: null };

  test("maps the URL filters onto the library query and shapes the page for the browser", async () => {
    const listExports = mock(async () => ({ items: [], nextCursor: "next" }));
    const presentWorkspaceExports = mock(async () => page);
    const app = appWith({
      workspaceLibraryService: { listExports } as never,
      clipExportService: { presentWorkspaceExports } as never,
    });
    const response = await request(
      app,
      `/api/workspace/exports?status=processing&q=launch&project=${PROJECT_ID}&ratio=ratio_9_16&from=2026-10-01&to=2026-10-31&cursor=abc`,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual(page);
    expect(listExports.mock.calls[0]).toMatchObject([
      { actorUserId: "actor-user", workspaceId: "workspace-a" },
      {
        status: "processing",
        query: "launch",
        projectId: PROJECT_ID,
        aspectRatio: "ratio_9_16",
        from: new Date("2026-10-01T00:00:00.000Z"),
        to: new Date("2026-10-31T23:59:59.999Z"),
        cursor: "abc",
      },
    ]);
    expect(presentWorkspaceExports).toHaveBeenCalledTimes(1);
  });

  test.each(["status=all", "ratio=16:9", "from=yesterday", "project=not-a-uuid"])(
    "refuses a malformed filter (%s) before the service",
    async (query) => {
      const listExports = mock(async () => page);
      const app = appWith({ workspaceLibraryService: { listExports } as never });
      const response = await request(app, `/api/workspace/exports?${query}`);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: "invalid_input" });
      expect(listExports).not.toHaveBeenCalled();
    },
  );

  test("signed-out callers are refused and the project filter list needs a session too", async () => {
    const app = appWith({});
    expect((await app.request("/api/workspace/exports", { headers: { origin: WEB } })).status).toBe(401);
    expect((await app.request("/api/workspace/export-projects", { headers: { origin: WEB } })).status).toBe(401);
  });

  test("lists the projects that have exports", async () => {
    const listExportProjects = mock(async () => [{ id: PROJECT_ID, title: "Launch" }]);
    const app = appWith({ workspaceLibraryService: { listExportProjects } as never });
    const response = await request(app, "/api/workspace/export-projects");
    expect(await response.json()).toEqual({ projects: [{ id: PROJECT_ID, title: "Launch" }] });
  });
});

describe("download grants", () => {
  test("a Workspace export file is a JSON grant, never a redirect", async () => {
    const grant = {
      exportId: EXPORT_ID,
      variantId: VARIANT_ID,
      fileName: "clip.mp4",
      sizeBytes: 10,
      downloadUrl: "https://files.example/clip.mp4?sig=1",
      expiresAt: "2026-10-29T10:15:00.000Z",
    };
    const issueWorkspaceDownloadGrant = mock(async () => grant);
    const app = appWith({ clipExportService: { issueWorkspaceDownloadGrant } as never });
    const response = await request(app, `/api/workspace/exports/${EXPORT_ID}/download?variant=${VARIANT_ID}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual(grant);
    expect(issueWorkspaceDownloadGrant.mock.calls[0]).toMatchObject([
      { actorUserId: "actor-user", workspaceId: "workspace-a" },
      EXPORT_ID,
      VARIANT_ID,
    ]);
  });

  test("a malformed export or variant id never reaches the service", async () => {
    const issueWorkspaceDownloadGrant = mock(async () => ({}));
    const app = appWith({ clipExportService: { issueWorkspaceDownloadGrant } as never });
    expect((await request(app, "/api/workspace/exports/nope/download")).status).toBe(400);
    expect((await request(app, `/api/workspace/exports/${EXPORT_ID}/download?variant=nope`)).status).toBe(400);
    expect(issueWorkspaceDownloadGrant).not.toHaveBeenCalled();
  });

  test("a bundle download is a JSON grant too", async () => {
    const getExportBundleDownload = mock(async () => "https://files.example/bundle.zip?sig=2");
    const app = appWith({ campaignOperationService: { getExportBundleDownload } as never });
    const response = await request(app, `/api/projects/${PROJECT_ID}/export-bundles/${BUNDLE_ID}/download`);
    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    expect(await response.json()).toEqual({ downloadUrl: "https://files.example/bundle.zip?sig=2" });
  });
});

describe("Workspace export retry", () => {
  const url = `/api/workspace/exports/${EXPORT_ID}/retry`;
  const post = { method: "POST" };

  test("retries through the service and answers 202", async () => {
    const retryWorkspaceExport = mock(async () => ({ id: EXPORT_ID, status: "queued" }));
    const app = appWith({ clipExportService: { retryWorkspaceExport } as never });
    const response = await request(app, url, post);
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ id: EXPORT_ID, status: "queued" });
    expect(retryWorkspaceExport.mock.calls[0]).toMatchObject([
      { actorUserId: "actor-user", workspaceId: "workspace-a" },
      EXPORT_ID,
    ]);
  });

  test("a viewer cannot spend credits", async () => {
    const retryWorkspaceExport = mock(async () => ({}));
    const app = appWith({ clipExportService: { retryWorkspaceExport } as never }, { role: "viewer" });
    expect((await request(app, url, post)).status).toBe(403);
    expect(retryWorkspaceExport).not.toHaveBeenCalled();
  });

  test("keeps the retry limit", async () => {
    const retryWorkspaceExport = mock(async () => ({}));
    const app = appWith({ clipExportService: { retryWorkspaceExport } as never }, { rateAllowed: false });
    expect((await request(app, url, post)).status).toBe(429);
    expect(retryWorkspaceExport).not.toHaveBeenCalled();
  });
});

describe("Workspace export delete", () => {
  const url = `/api/workspace/exports/${EXPORT_ID}`;
  const remove = { method: "DELETE" };

  test("deletes through the service", async () => {
    const deleteExport = mock(async () => {});
    const app = appWith({ clipExportService: { deleteExport } as never });
    const response = await request(app, url, remove);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(deleteExport.mock.calls[0]).toMatchObject([{ actorUserId: "actor-user", workspaceId: "workspace-a" }, EXPORT_ID]);
  });

  test("a viewer cannot delete, and a refusal keeps its code and words", async () => {
    const deleteExport = mock(async () => { throw new ClipExportError("export_has_publication_history", "Kept as the record"); });
    expect((await request(appWith({ clipExportService: { deleteExport } as never }, { role: "viewer" }), url, remove)).status).toBe(403);
    expect(deleteExport).not.toHaveBeenCalled();
    const refused = await request(appWith({ clipExportService: { deleteExport } as never }), url, remove);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: "export_has_publication_history", message: "Kept as the record" });
  });

  test("an id that is not an id reaches nothing", async () => {
    const deleteExport = mock(async () => {});
    expect((await request(appWith({ clipExportService: { deleteExport } as never }), "/api/workspace/exports/nope", remove)).status).toBe(400);
    expect(deleteExport).not.toHaveBeenCalled();
  });
});

describe("project render states", () => {
  const url = `/api/projects/${PROJECT_ID}/exports/render-states`;

  test("answers every status through the service, uncached", async () => {
    const listProjectRenderStates = mock(async () => [{ id: EXPORT_ID, status: "rendering" }]);
    const app = appWith({ clipExportService: { listProjectRenderStates } as never });
    const response = await request(app, url);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ exports: [{ id: EXPORT_ID, status: "rendering" }] });
    expect(listProjectRenderStates.mock.calls[0]).toMatchObject([
      { actorUserId: "actor-user", workspaceId: "workspace-a" },
      PROJECT_ID,
    ]);
  });

  test("a viewer can follow renders", async () => {
    const listProjectRenderStates = mock(async () => []);
    const app = appWith({ clipExportService: { listProjectRenderStates } as never }, { role: "viewer" });
    expect((await request(app, url)).status).toBe(200);
  });
});

describe("export detail", () => {
  const path = `/api/projects/${PROJECT_ID}/clips/${CLIP_ID}/exports/${EXPORT_ID}`;

  test("carries the Editor Packages and the Project's workflow cursor", async () => {
    const getOwnedDetail = mock(async () => ({ id: EXPORT_ID, status: "rendering", editorPackages: [] }));
    const getLastWorkflowSeq = mock(async () => 41);
    const app = appWith({ clipExportService: { getOwnedDetail } as never, getLastWorkflowSeq });
    const response = await request(app, path);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: EXPORT_ID, status: "rendering", editorPackages: [], lastSeq: 41 });
    expect(getLastWorkflowSeq).toHaveBeenCalledWith(PROJECT_ID);
  });

  test("a completion between the two reads is in the snapshot or replayed after its cursor", async () => {
    // The log is at 40 while the export renders; completion commits event 41.
    let seq = 40;
    let status = "rendering";
    const reads: string[] = [];
    const getLastWorkflowSeq = mock(async () => {
      reads.push("cursor");
      const cursor = seq;
      // The completion lands between the reads, whichever comes first.
      seq = 41; status = "ready";
      return cursor;
    });
    const getOwnedDetail = mock(async () => {
      reads.push("export");
      const snapshot = { id: EXPORT_ID, status };
      seq = 41; status = "ready";
      return snapshot;
    });
    const app = appWith({ clipExportService: { getOwnedDetail } as never, getLastWorkflowSeq });
    const body = (await (await request(app, path)).json()) as { status: string; lastSeq: number };
    expect(reads).toEqual(["cursor", "export"]);
    // Either the snapshot already shows the completion, or the stream replays event 41 after the cursor.
    expect(body.status === "ready" || body.lastSeq < 41).toBe(true);
    expect(body).toEqual({ id: EXPORT_ID, status: "ready", lastSeq: 40 });
  });

  test("a missing export is 404 export_not_found", async () => {
    const app = appWith({
      clipExportService: { getOwnedDetail: mock(async () => null) } as never,
      getLastWorkflowSeq: mock(async () => 0),
    });
    const response = await request(app, path);
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: "export_not_found" });
  });
});

describe("attachments", () => {
  const clipPath = `/api/projects/${PROJECT_ID}/clips/${CLIP_ID}`;

  test("subtitles keep their type and file name", async () => {
    const getSubtitles = mock(async () => [{ format: "srt", content: "1\n", fileName: "clip.srt" }]);
    const app = appWith({ clipExportService: { getSubtitles } as never });
    const response = await request(app, `${clipPath}/exports/${EXPORT_ID}/subtitles/srt`);
    expect(response.headers.get("content-type")).toBe("application/x-subrip; charset=utf-8");
    expect(response.headers.get("content-disposition")).toBe('attachment; filename="clip.srt"');
    expect(await response.text()).toBe("1\n");
  });
});

describe("editor packages", () => {
  const clipPath = `/api/projects/${PROJECT_ID}/clips/${CLIP_ID}`;
  const path = `${clipPath}/exports/${EXPORT_ID}/editor-package`;
  const post = (body: unknown): RequestInit => ({ method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body) });
  const actor = { actorUserId: "actor-user", workspaceId: "workspace-a" };
  const view = { id: BUNDLE_ID, variantId: VARIANT_ID, aspectRatio: "9:16", status: "preparing", progress: 0, sizeBytes: null, expiresAt: null, failure: null };
  const grant = {
    downloadUrl: "https://files.example/package.zip?sig=1",
    fileName: "clip-editor-package.zip",
    linkExpiresAt: "2026-12-23T11:00:00.000Z",
    packageExpiresAt: "2026-12-24T10:00:00.000Z",
  };

  test("preparing answers 202 with the package of the asked format", async () => {
    const createEditorPackage = mock(async () => view);
    const app = appWith({ clipExportService: { createEditorPackage } as never });
    const response = await request(app, path, post({ variantId: VARIANT_ID }));
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ package: view });
    expect(createEditorPackage.mock.calls[0]).toMatchObject([actor, { projectId: PROJECT_ID, clipId: CLIP_ID, exportId: EXPORT_ID, variantId: VARIANT_ID }]);
    expect((await request(app, path, post({}))).status).toBe(202);
  });

  test("a download is an uncached JSON grant for the asked format", async () => {
    const issueEditorPackageGrant = mock(async () => grant);
    const app = appWith({ clipExportService: { issueEditorPackageGrant } as never });
    const response = await request(app, `${path}/download`, post({ variantId: VARIANT_ID }));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual(grant);
    expect(issueEditorPackageGrant.mock.calls[0]).toMatchObject([actor, { projectId: PROJECT_ID, clipId: CLIP_ID, exportId: EXPORT_ID, variantId: VARIANT_ID }, { credentialKind: "session" }]);
  });

  test("the services' refusals keep their code and status", async () => {
    const refusing = (error: Error) => {
      const refuse = mock(async () => { throw error; });
      return appWith({ clipExportService: { createEditorPackage: refuse, issueEditorPackageGrant: refuse } as never });
    };
    const refusals = [
      [path, new PlanRequirementError({ code: "plan_feature_required", message: "Editor packages need Pro", feature: "export.timelines", currentTier: "creator", requiredTier: "pro" }), 402, "plan_feature_required"],
      [path, new ClipExportError("export_not_found", "Export not found"), 404, "export_not_found"],
      [path, new ClipExportError("editor_package_source_not_ready", "Not ready"), 409, "editor_package_source_not_ready"],
      [path, new ClipExportError("editor_package_clip_too_long", "Too long"), 422, "editor_package_clip_too_long"],
      [path, new ClipExportError("editor_package_busy", "Busy"), 429, "editor_package_busy"],
      [`${path}/download`, new ClipExportError("export_not_found", "Export not found"), 404, "export_not_found"],
      [`${path}/download`, new ClipExportError("editor_package_not_ready", "Not ready"), 409, "editor_package_not_ready"],
      [`${path}/download`, new ClipExportError("editor_package_expired", "Expired"), 404, "editor_package_expired"],
    ] as const;
    for (const [url, error, status, code] of refusals) {
      const response = await request(refusing(error), url, post({}));
      expect(`${code} ${response.status}`).toBe(`${code} ${status}`);
      expect(await response.json()).toMatchObject({ error: code });
    }
  });

  test("a Workspace the caller is not in, a viewer, a spent limit and a malformed format never reach the service", async () => {
    const createEditorPackage = mock(async () => view);
    const services = { clipExportService: { createEditorPackage } as never };
    const elsewhere = post({});
    expect((await request(appWith(services), path, { ...elsewhere, headers: { ...elsewhere.headers, "x-workspace-id": "workspace-b" } })).status).toBeGreaterThanOrEqual(400);
    expect((await request(appWith(services, { role: "viewer" }), path, post({}))).status).toBe(403);
    expect((await request(appWith(services, { rateAllowed: false }), path, post({}))).status).toBe(429);
    expect((await request(appWith(services), path, post({ variantId: "nope" }))).status).toBe(400);
    expect(createEditorPackage).not.toHaveBeenCalled();
  });

  test("the old editor timeline routes are gone", async () => {
    const app = appWith({});
    for (const old of ["timeline/xmeml", "timeline-source"]) expect((await request(app, `${clipPath}/${old}`)).status).toBe(404);
  });
});
