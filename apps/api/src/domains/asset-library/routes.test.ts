import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import type { AppUser, WorkspaceActorContext } from "@narriflow/auth";
import { AssetLibraryAssetInUseError } from "@narriflow/services/asset-library-delete";
import { AssetLibraryReadError } from "@narriflow/services/asset-library.service";
import { AssetUploadError } from "@narriflow/services/asset-upload.service";
import { PlanRequirementError } from "@narriflow/services/plan-features";
import { Hono } from "hono";
import { installRequestPolicy, requireAdmissionDeclaration } from "../../http/admission";
import type { ApiEnv } from "../../http/env";
import { apiErrorHandler, apiNotFoundHandler, errorEnvelopeMiddleware } from "../../http/errors";
import { limitBody } from "../../http/limits";
import { apiRequestId } from "../../http/logging";
import type { RateLimitCheck } from "../../http/request-policy";
import { createRequestPolicyRuntime } from "../../http/request-policy-runtime";
import { requireJsonContentType } from "../../http/route";
import { assetLibraryAdmission } from "./admission";
import { type AssetLibraryRouteDeps, createAssetLibraryRoutes } from "./routes";

const ASSET_ID = "11111111-1111-4111-8111-111111111111";
const UPLOAD_ID = "22222222-2222-4222-8222-222222222222";
const FONT_ID = "44444444-4444-4444-8444-444444444444";
const WORKSPACE_ID = "workspace-a";
const UPLOAD_URL = "https://r2.example.test/visual-assets/uploads/secret-key.png?X-Amz-Signature=abc";
const ACCESS_URL = "https://r2.example.test/visual-assets/stored-key.png?X-Amz-Signature=def";
const FILENAME = "Private Holiday Photo.png";

const user = { id: "actor-user", clerkId: "clerk-1", primaryEmail: "private@example.test" } as AppUser;

function context(overrides: Partial<WorkspaceActorContext> = {}): WorkspaceActorContext {
  return {
    userId: "actor-user",
    workspaceId: WORKSPACE_ID,
    workspaceName: "Workspace A",
    workspaceOwnerUserId: "owner-user",
    role: "owner",
    status: "active",
    pricingTier: "business",
    isPersonal: false,
    workspaceSelectionChanged: false,
    ...overrides,
  };
}

const mediaRow = {
  id: ASSET_ID,
  kind: "image" as const,
  animated: false,
  title: "Logo",
  contentType: "image/png",
  sizeBytes: 2048,
  width: 640,
  height: 480,
  durationSec: null,
  fingerprint: "a".repeat(64),
  thumbnailUrl: "https://r2.example.test/thumb.webp",
  createdAt: "2026-12-07T10:00:00.000Z",
};

const fontRow = {
  id: FONT_ID,
  family: "Inter",
  style: "Regular",
  weight: 400,
  format: "ttf" as const,
  sizeBytes: 1000,
  fingerprint: "b".repeat(64),
  accessUrl: null,
  face: null,
  replayed: false,
  createdAt: "2026-12-07T10:00:00.000Z",
};

const fontUsage = {
  brandKits: [{ id: "k1", name: "Acme" }],
  sceneTemplates: [{ id: "s1", name: "Intro", brandKitId: "k1" }],
  brandTemplates: [],
};

const usage = {
  clips: [{ clipId: "c1", projectId: "p1", title: "Intro" }],
  moreClips: 0,
  sceneTemplates: [],
  brandKits: [{ id: "k1", name: "Acme" }],
  exporting: false,
};

const published = { kind: "image" as const, assetId: ASSET_ID };
const completeBody = { width: 640, height: 480 };

const expiresAt = new Date("2026-12-07T11:00:00.000Z");
const uploadOffer = { status: "upload" as const, uploadId: UPLOAD_ID, uploadUrl: UPLOAD_URL, contentType: "image/png" as const, expiresAt };

type Stubs = { [Group in keyof AssetLibraryRouteDeps]: Record<string, ReturnType<typeof mock>> };

function stubs(): Stubs {
  return {
    uploads: {
      offer: mock(async () => uploadOffer),
      complete: mock(async () => published),
      cancel: mock(async () => undefined),
    },
    library: {
      summary: mock(async () => ({
        storage: { usedBytes: 10, reservedBytes: 5, limitBytes: 100 },
        fonts: { used: 1, limit: 3 },
        requirement: null,
        canManage: true,
      })),
      listMedia: mock(async () => ({ items: [mediaRow], nextCursor: "next-page" })),
      getMedia: mock(async () => mediaRow),
      mediaAccess: mock(async () => ({ url: ACCESS_URL, expiresAt: "2026-12-07T10:15:00.000Z" })),
      fontAccess: mock(async () => ({ url: ACCESS_URL, expiresAt: "2026-12-07T10:15:00.000Z" })),
    },
    deletes: {
      mediaUsage: mock(async () => usage),
      deleteMedia: mock(async () => undefined),
    },
    fonts: {
      list: mock(async () => [fontRow]),
      fontUsage: mock(async () => fontUsage),
    },
  };
}

interface HarnessOptions {
  role?: WorkspaceActorContext["role"];
  status?: WorkspaceActorContext["status"];
  rateLimit?: (input: { key: string; limit: number; windowSeconds: number }) => RateLimitCheck;
}

function harness(options: HarnessOptions = {}) {
  const services = stubs();
  const runtime = createRequestPolicyRuntime({
    authenticate: async (request) =>
      request.headers.get("authorization") === "Bearer good"
        ? ({ status: "authenticated", identity: { clerkUserId: "clerk-1", sessionId: "s" } } as never)
        : ({ status: "unauthenticated", reason: "missing_credential" } as const),
    loadAppUser: async () => user,
    resolveScopedWorkspace: async (_user, hint) =>
      hint === WORKSPACE_ID ? context({ role: options.role ?? "owner", status: options.status ?? "active" }) : null,
    staffAllowlist: new Set(),
    policy: {
      resolveProject: async () => ({ kind: "inaccessible" }) as never,
      rateLimit: async (input) => options.rateLimit?.(input) ?? { allowed: true },
      now: () => 1_000,
    },
  });
  // The same middleware order as the application, around this domain alone.
  const firstParty = new Hono<ApiEnv>();
  firstParty.use("*", errorEnvelopeMiddleware());
  firstParty.use("*", limitBody("control"));
  firstParty.use("*", requireJsonContentType());
  firstParty.use("*", installRequestPolicy(runtime));
  firstParty.use("*", requireAdmissionDeclaration());
  firstParty.route("/", createAssetLibraryRoutes(services as unknown as AssetLibraryRouteDeps));
  const app = new Hono<ApiEnv>();
  app.use("*", apiRequestId());
  app.onError(apiErrorHandler);
  app.notFound(apiNotFoundHandler);
  app.route("/api", firstParty);
  const request = (path: string, init: RequestInit & { json?: unknown } = {}) => {
    const { json, ...rest } = init;
    return app.request(`/api/asset-library${path}`, {
      ...rest,
      ...(json === undefined ? {} : { body: JSON.stringify(json) }),
      headers: {
        authorization: "Bearer good",
        "x-workspace-id": WORKSPACE_ID,
        ...(json === undefined ? {} : { "content-type": "application/json" }),
        ...(rest.headers as Record<string, string> | undefined),
      },
    });
  };
  return { services, request };
}

const offerBody = { filename: FILENAME, contentType: "image/png", sizeBytes: 2048, fingerprint: "A".repeat(64) };

/** Every route with a request that reaches its handler. */
const READS = [
  "/summary",
  "/media",
  `/media/${ASSET_ID}?kind=visual`,
  `/media/${ASSET_ID}/access?kind=visual&download=1`,
  `/media/${ASSET_ID}/usage?kind=audio`,
  `/fonts/${FONT_ID}/access`,
  `/fonts/${FONT_ID}/usage`,
] as const;
const WRITES: ReadonlyArray<{ path: string; method: string; json?: unknown }> = [
  { path: `/media/${ASSET_ID}?kind=visual`, method: "DELETE" },
  { path: "/uploads", method: "POST", json: offerBody },
  { path: `/uploads/${UPLOAD_ID}/complete`, method: "POST", json: completeBody },
  { path: `/uploads/${UPLOAD_ID}`, method: "DELETE" },
];

describe("asset library route registration", () => {
  test("the mounted routes and the admission table name the same operations", () => {
    const mounted = createAssetLibraryRoutes(stubs() as unknown as AssetLibraryRouteDeps).routes.map(
      (route) => `${route.method} ${route.path}`,
    );
    expect([...new Set(mounted)].sort()).toEqual(Object.keys(assetLibraryAdmission).sort());
  });

  test("reads are content.view, writes are brand.manage, and the offer is limited to 60 a minute per actor", () => {
    for (const [key, entry] of Object.entries(assetLibraryAdmission) as Array<[string, { capability: string }]>) {
      expect(entry.capability).toBe(key.startsWith("GET ") ? "content.view" : "brand.manage");
    }
    expect(assetLibraryAdmission["POST /asset-library/uploads"].rate).toEqual({
      scope: "actor",
      prefix: "asset-library-upload-offer",
      limit: 60,
      windowSeconds: 60,
    });
    const limited = Object.entries(assetLibraryAdmission).filter(([, entry]) => "rate" in entry).map(([key]) => key);
    expect(limited).toEqual(["POST /asset-library/uploads"]);
  });
});

describe("reads", () => {
  test("summary, list, read by id, access and usage answer their service's shape", async () => {
    const { services, request } = harness();
    expect(await (await request("/summary")).json()).toEqual({
      storage: { usedBytes: 10, reservedBytes: 5, limitBytes: 100 },
      fonts: { used: 1, limit: 3 },
      requirement: null,
      canManage: true,
    });
    expect(await (await request("/media")).json()).toEqual({ items: [mediaRow], nextCursor: "next-page" });
    expect(services.library.listMedia).toHaveBeenLastCalledWith(expect.objectContaining({ workspaceId: WORKSPACE_ID }), { kind: "all", limit: 48 });
    await request("/media?kind=video&limit=12&cursor=abc");
    expect(services.library.listMedia).toHaveBeenLastCalledWith(expect.anything(), { kind: "video", limit: 12, cursor: "abc" });

    expect(await (await request(`/media/${ASSET_ID}?kind=visual`)).json()).toEqual(mediaRow);
    expect(services.library.getMedia).toHaveBeenLastCalledWith(expect.anything(), { id: ASSET_ID, kind: "visual" });

    const access = await request(`/media/${ASSET_ID}/access?kind=audio&download=1`);
    expect(access.status).toBe(200);
    expect(access.headers.get("Cache-Control")).toBe("no-store");
    expect(await access.json()).toEqual({ url: ACCESS_URL, expiresAt: "2026-12-07T10:15:00.000Z" });
    expect(services.library.mediaAccess).toHaveBeenLastCalledWith(expect.anything(), { id: ASSET_ID, kind: "audio", download: true });
    await request(`/media/${ASSET_ID}/access?kind=visual`);
    expect(services.library.mediaAccess).toHaveBeenLastCalledWith(expect.anything(), { id: ASSET_ID, kind: "visual", download: false });

    expect(await (await request(`/media/${ASSET_ID}/usage?kind=visual`)).json()).toEqual(usage);
    expect(services.deletes.mediaUsage).toHaveBeenLastCalledWith(expect.anything(), { id: ASSET_ID, kind: "visual" });

    const fontAccess = await request(`/fonts/${FONT_ID}/access`);
    expect(fontAccess.headers.get("Cache-Control")).toBe("no-store");
    expect(services.library.fontAccess).toHaveBeenLastCalledWith(expect.anything(), FONT_ID);
    expect(await (await request(`/fonts/${FONT_ID}/usage`)).json()).toEqual(fontUsage);
    expect(services.fonts.fontUsage).toHaveBeenLastCalledWith(expect.anything(), FONT_ID);
  });

  test("a bad query is a 400-class refusal and never reaches the service", async () => {
    const { services, request } = harness();
    for (const path of [
      "/media?limit=49",
      "/media?limit=0",
      "/media?kind=font",
      "/media?extra=1",
      `/media/${ASSET_ID}`,
      `/media/${ASSET_ID}?kind=image`,
      `/media/${ASSET_ID}/access?kind=visual&download=yes`,
      `/media/${ASSET_ID}/usage`,
      "/media/not-a-uuid?kind=visual",
      "/fonts/not-a-uuid/usage",
    ]) {
      const response = await request(path);
      expect({ path, status: response.status }).toEqual({ path, status: 400 });
    }
    expect(services.library.listMedia).not.toHaveBeenCalled();
    expect(services.library.getMedia).not.toHaveBeenCalled();
    expect(services.deletes.mediaUsage).not.toHaveBeenCalled();
  });

  test("a cursor the service refuses is a 400, and a file that is not live is a 404", async () => {
    const { services, request } = harness();
    services.library.listMedia.mockImplementation(async () => {
      throw new AssetLibraryReadError("asset_library_query_invalid");
    });
    const cursor = await request("/media?cursor=forged");
    expect(cursor.status).toBe(400);
    expect(await cursor.json()).toMatchObject({ error: "asset_library_query_invalid" });
    services.library.getMedia.mockImplementation(async () => {
      throw new AssetLibraryReadError("asset_library_asset_not_found");
    });
    const missing = await request(`/media/${ASSET_ID}?kind=visual`);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ error: "asset_library_asset_not_found" });
  });
});

describe("delete", () => {
  test("answers 204 and deletes the one file of the named table", async () => {
    const { services, request } = harness();
    const response = await request(`/media/${ASSET_ID}?kind=audio`, { method: "DELETE" });
    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
    expect(services.deletes.deleteMedia).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: WORKSPACE_ID }), { kind: "audio", ids: [ASSET_ID] });
  });

  test("an id that never existed is 204 too", async () => {
    const { services, request } = harness();
    const response = await request("/media/99999999-9999-4999-8999-999999999999?kind=visual", { method: "DELETE" });
    expect(response.status).toBe(204);
    expect(services.deletes.deleteMedia).toHaveBeenCalledTimes(1);
  });

  test("a file in use is 409 with the usage in details", async () => {
    const { services, request } = harness();
    services.deletes.deleteMedia.mockImplementation(async () => {
      throw new AssetLibraryAssetInUseError({ ...usage, exporting: true });
    });
    const response = await request(`/media/${ASSET_ID}?kind=visual`, { method: "DELETE" });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: "asset_library_asset_in_use", details: { ...usage, exporting: true } });
  });

  test("a missing or unknown kind is refused before the service", async () => {
    const { services, request } = harness();
    expect((await request(`/media/${ASSET_ID}`, { method: "DELETE" })).status).toBe(400);
    expect((await request(`/media/${ASSET_ID}?kind=font`, { method: "DELETE" })).status).toBe(400);
    expect(services.deletes.deleteMedia).not.toHaveBeenCalled();
  });
});

describe("uploads", () => {
  test("an offer answers the signed PUT with an ISO expiry, the body parsed by the shared schema", async () => {
    const { services, request } = harness();
    const response = await request("/uploads", { method: "POST", json: { ...offerBody, audioKind: "sfx" } });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      status: "upload",
      uploadId: UPLOAD_ID,
      uploadUrl: UPLOAD_URL,
      contentType: "image/png",
      expiresAt: "2026-12-07T11:00:00.000Z",
    });
    // The schema lower-cases the fingerprint.
    expect(services.uploads.offer).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: WORKSPACE_ID }), {
      ...offerBody,
      fingerprint: "a".repeat(64),
      audioKind: "sfx",
    });
  });

  test("a duplicate image or video answers with the library row of the visual table", async () => {
    const { services, request } = harness();
    services.uploads.offer.mockImplementation(async () => ({ status: "duplicate", kind: "video", assetId: ASSET_ID }));
    const response = await request("/uploads", { method: "POST", json: offerBody });
    expect(await response.json()).toEqual({ status: "duplicate", kind: "video", asset: mediaRow });
    expect(services.library.getMedia).toHaveBeenCalledWith(expect.anything(), { id: ASSET_ID, kind: "visual" });
  });

  test("a duplicate audio file answers with the row of the audio table", async () => {
    const { services, request } = harness();
    services.uploads.offer.mockImplementation(async () => ({ status: "duplicate", kind: "audio", assetId: ASSET_ID }));
    await request("/uploads", { method: "POST", json: offerBody });
    expect(services.library.getMedia).toHaveBeenCalledWith(expect.anything(), { id: ASSET_ID, kind: "audio" });
  });

  test("a duplicate font answers with the brand font row", async () => {
    const { services, request } = harness();
    services.uploads.offer.mockImplementation(async () => ({ status: "duplicate", kind: "font", assetId: FONT_ID }));
    const response = await request("/uploads", { method: "POST", json: offerBody });
    expect(await response.json()).toEqual({ status: "duplicate", kind: "font", asset: fontRow });
    expect(services.library.getMedia).not.toHaveBeenCalled();
  });

  test("a duplicate deleted before its row is read is answered by one more offer", async () => {
    const { services, request } = harness();
    services.uploads.offer
      .mockImplementationOnce(async () => ({ status: "duplicate", kind: "image", assetId: ASSET_ID }))
      .mockImplementationOnce(async () => uploadOffer);
    services.library.getMedia.mockImplementation(async () => {
      throw new AssetLibraryReadError("asset_library_asset_not_found");
    });
    const response = await request("/uploads", { method: "POST", json: offerBody });
    expect(await response.json()).toMatchObject({ status: "upload", uploadId: UPLOAD_ID });
    expect(services.uploads.offer).toHaveBeenCalledTimes(2);
  });

  test("a vanished duplicate font is offered once more too", async () => {
    const { services, request } = harness();
    services.uploads.offer
      .mockImplementationOnce(async () => ({ status: "duplicate", kind: "font", assetId: "55555555-5555-4555-8555-555555555555" }))
      .mockImplementationOnce(async () => uploadOffer);
    const response = await request("/uploads", { method: "POST", json: offerBody });
    expect(await response.json()).toMatchObject({ status: "upload" });
    expect(services.uploads.offer).toHaveBeenCalledTimes(2);
  });

  test("another failure reading the duplicate is not swallowed", async () => {
    const { services, request } = harness();
    services.uploads.offer.mockImplementation(async () => ({ status: "duplicate", kind: "image", assetId: ASSET_ID }));
    services.library.getMedia.mockImplementation(async () => {
      throw new AssetLibraryReadError("asset_library_query_invalid");
    });
    expect((await request("/uploads", { method: "POST", json: offerBody })).status).toBe(400);
    expect(services.uploads.offer).toHaveBeenCalledTimes(1);
  });

  test("a malformed offer body is a 400 validation failure", async () => {
    const { services, request } = harness();
    const { fingerprint: _omitted, ...withoutFingerprint } = offerBody;
    for (const json of [
      withoutFingerprint,
      { ...offerBody, fingerprint: "xyz" },
      { ...offerBody, kind: "image" },
      { ...offerBody, sizeBytes: 1.5 },
      { ...offerBody, sizeBytes: "12" },
      { ...offerBody, audioKind: "podcast" },
      { ...offerBody, filename: "" },
      // The licence question is gone: the field itself is now refused.
      { ...offerBody, contentType: "font/ttf", filename: "a.ttf", licenseConfirmed: true },
    ]) {
      const response = await request("/uploads", { method: "POST", json });
      expect({ json, status: response.status }).toEqual({ json, status: 400 });
    }
    expect(services.uploads.offer).not.toHaveBeenCalled();
  });

  test("complete answers 200 with the published row as the list shows it; cancel answers 204 either way", async () => {
    const { services, request } = harness();
    const completed = await request(`/uploads/${UPLOAD_ID}/complete`, { method: "POST", json: completeBody });
    expect(completed.status).toBe(200);
    expect(await completed.json()).toEqual({ kind: "image", asset: mediaRow });
    expect(services.uploads.complete).toHaveBeenCalledWith(expect.anything(), UPLOAD_ID, completeBody);
    expect(services.library.getMedia).toHaveBeenLastCalledWith(expect.anything(), { id: ASSET_ID, kind: "visual" });
    services.uploads.complete.mockImplementation(async () => ({ kind: "font", assetId: FONT_ID }));
    const font = await request(`/uploads/${UPLOAD_ID}/complete`, { method: "POST", json: {} });
    expect(await font.json()).toEqual({ kind: "font", asset: fontRow });
    for (const json of [{ width: 0, height: 1 }, { width: 1, height: 1, extra: true }, { thumbnail: { contentType: "image/gif", base64: "AAAA" } }]) {
      const refused = await request(`/uploads/${UPLOAD_ID}/complete`, { method: "POST", json });
      expect({ json, status: refused.status }).toEqual({ json, status: 400 });
    }
    expect(services.uploads.complete).toHaveBeenCalledTimes(2);
    const cancelled = await request(`/uploads/${UPLOAD_ID}`, { method: "DELETE" });
    expect(cancelled.status).toBe(204);
    expect(services.uploads.cancel).toHaveBeenCalledWith(expect.anything(), UPLOAD_ID);
    expect((await request("/uploads/not-a-uuid/complete", { method: "POST", json: completeBody })).status).toBe(400);
    // Cancel is 204 always: a malformed id reaches the service, which treats it as nothing to cancel.
    const malformed = await request("/uploads/not-a-uuid", { method: "DELETE" });
    expect(malformed.status).toBe(204);
    expect(services.uploads.cancel).toHaveBeenLastCalledWith(expect.anything(), "not-a-uuid");
  });
});

describe("failure codes keep their code, status and details", () => {
  const cases: Array<{ name: string; error: Error; status: number; details?: unknown }> = [
    {
      name: "storage full",
      error: new AssetUploadError("asset_library_storage_full", { usedBytes: 90, reservedBytes: 5, limitBytes: 100, availableBytes: 5, requiredTier: "business" }),
      status: 409,
      details: { usedBytes: 90, reservedBytes: 5, limitBytes: 100, availableBytes: 5, requiredTier: "business" },
    },
    { name: "font limit", error: new AssetUploadError("asset_library_font_limit_reached", { limit: 3, requiredTier: "business" }), status: 409, details: { limit: 3, requiredTier: "business" } },
    { name: "type", error: new AssetUploadError("asset_upload_type_unsupported", { reason: "heic" }), status: 422, details: { reason: "heic" } },
    { name: "too large", error: new AssetUploadError("asset_upload_too_large", { maxBytes: 2_147_483_648 }), status: 422, details: { maxBytes: 2_147_483_648 } },
    { name: "empty or negative size", error: new AssetUploadError("asset_upload_empty"), status: 422 },
    { name: "not found", error: new AssetUploadError("asset_upload_not_found"), status: 404 },
    { name: "expired", error: new AssetUploadError("asset_upload_expired"), status: 409 },
    { name: "object missing", error: new AssetUploadError("asset_upload_object_missing"), status: 404 },
    { name: "size mismatch", error: new AssetUploadError("asset_upload_size_mismatch"), status: 422 },
    { name: "checksum mismatch", error: new AssetUploadError("asset_upload_checksum_mismatch"), status: 422 },
    { name: "invalid file", error: new AssetUploadError("asset_upload_invalid", { reason: "signature_mismatch" }), status: 422, details: { reason: "signature_mismatch" } },
    {
      name: "plan",
      error: new PlanRequirementError({ code: "plan_feature_required", message: "Upgrade to Pro", currentTier: "creator", requiredTier: "pro", feature: "brand.customFonts" }),
      status: 402,
      details: { currentTier: "creator", requiredTier: "pro", feature: "brand.customFonts" },
    },
  ];

  for (const { name, error, status, details } of cases) {
    test(name, async () => {
      const { services, request } = harness();
      services.uploads.offer.mockImplementation(async () => {
        throw error;
      });
      services.uploads.complete.mockImplementation(async () => {
        throw error;
      });
      for (const response of [
        await request("/uploads", { method: "POST", json: { ...offerBody, sizeBytes: -1 } }),
        await request(`/uploads/${UPLOAD_ID}/complete`, { method: "POST", json: completeBody }),
      ]) {
        expect(response.status).toBe(status);
        const body = (await response.json()) as { error: string; details?: unknown };
        expect(body.error).toBe((error as AssetUploadError).code);
        if (details) expect(body.details).toEqual(details);
      }
    });
  }
});

describe("admission", () => {
  test("a viewer reads everything and writes nothing", async () => {
    const { services, request } = harness({ role: "viewer" });
    for (const path of READS) {
      const response = await request(path);
      expect({ path, status: response.status }).toEqual({ path, status: 200 });
    }
    for (const write of WRITES) {
      const response = await request(write.path, { method: write.method, json: write.json });
      expect({ path: write.path, status: response.status }).toEqual({ path: write.path, status: 403 });
      expect(await response.json()).toMatchObject({ error: "capability_denied" });
    }
    for (const call of [services.uploads.offer, services.uploads.complete, services.uploads.cancel, services.deletes.deleteMedia]) {
      expect(call).not.toHaveBeenCalled();
    }
  });

  test("an editor may write", async () => {
    const { request } = harness({ role: "editor" });
    for (const write of WRITES) {
      const response = await request(write.path, { method: write.method, json: write.json });
      expect(response.status).toBeLessThan(300);
    }
  });

  test("no Workspace, or another one, is refused before any service runs", async () => {
    const { services, request } = harness();
    for (const headers of [{ "x-workspace-id": "" }, { "x-workspace-id": "foreign" }]) {
      expect((await request("/summary", { headers })).status).toBeGreaterThanOrEqual(400);
      expect((await request("/uploads", { method: "POST", json: offerBody, headers })).status).toBeGreaterThanOrEqual(400);
    }
    expect(services.library.summary).not.toHaveBeenCalled();
    expect(services.uploads.offer).not.toHaveBeenCalled();
    expect((await request("/summary", { headers: { authorization: "" } })).status).toBe(401);
  });

  test("a closed Workspace is refused on reads and writes", async () => {
    const { services, request } = harness({ status: "closed" });
    for (const path of READS) expect((await request(path)).status).toBe(403);
    for (const write of WRITES) expect((await request(write.path, { method: write.method, json: write.json })).status).toBe(403);
    expect(services.library.summary).not.toHaveBeenCalled();
  });

  test("a paused (restricted) Workspace keeps its reads for the owner and refuses an editor", async () => {
    const owner = harness({ status: "restricted" });
    expect((await owner.request("/summary")).status).toBe(200);
    const editor = harness({ role: "editor", status: "restricted" });
    const refused = await editor.request("/uploads", { method: "POST", json: offerBody });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ error: "workspace_restricted" });
    expect((await editor.request("/summary")).status).toBe(403);
    expect(editor.services.uploads.offer).not.toHaveBeenCalled();
  });

  test("the 61st offer in a minute by one actor is rate limited", async () => {
    const counts = new Map<string, number>();
    const seen: Array<{ key: string; limit: number; windowSeconds: number }> = [];
    const { services, request } = harness({
      rateLimit: (input) => {
        seen.push(input);
        if (!input.key.startsWith("asset-library-upload-offer:")) return { allowed: true };
        const count = (counts.get(input.key) ?? 0) + 1;
        counts.set(input.key, count);
        return { allowed: count <= input.limit, retryAfterSeconds: 60 };
      },
    });
    for (let offer = 1; offer <= 60; offer += 1) {
      expect((await request("/uploads", { method: "POST", json: offerBody })).status).toBe(200);
    }
    const limited = await request("/uploads", { method: "POST", json: offerBody });
    expect(limited.status).toBe(429);
    expect(services.uploads.offer).toHaveBeenCalledTimes(60);
    expect(seen).toContainEqual({ key: "asset-library-upload-offer:actor-user", limit: 60, windowSeconds: 60 });
    // Other routes are not counted against the offer.
    expect((await request(`/uploads/${UPLOAD_ID}/complete`, { method: "POST", json: completeBody })).status).toBe(200);
  });
});

describe("logs", () => {
  const lines: string[] = [];
  const originals = { log: console.log, info: console.info, warn: console.warn, error: console.error };
  beforeEach(() => {
    lines.length = 0;
    for (const name of ["log", "info", "warn", "error"] as const) {
      console[name] = (...args: unknown[]) => {
        lines.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" "));
      };
    }
  });
  afterEach(() => Object.assign(console, originals));

  test("no signed URL, storage key or filename reaches a log line, on success or failure", async () => {
    const { services, request } = harness();
    for (const path of READS) await request(path);
    for (const write of WRITES) await request(write.path, { method: write.method, json: write.json });
    services.uploads.offer.mockImplementation(async () => {
      throw new AssetUploadError("asset_upload_too_large", { maxBytes: 1 });
    });
    await request("/uploads", { method: "POST", json: offerBody });
    const text = lines.join("\n");
    for (const secret of [UPLOAD_URL, ACCESS_URL, "secret-key", "stored-key", FILENAME, "X-Amz-Signature"]) {
      expect(text).not.toContain(secret);
    }
  });

  test("an unexpected failure is logged without its text: no URL, object path or filename, in the error or its causes", async () => {
    const { services, request } = harness();
    services.library.mediaAccess.mockImplementation(async () => {
      throw new Error(`storage failed for ${ACCESS_URL}`, { cause: new Error(`while reading ${FILENAME} at visual-assets/stored-key.png`) });
    });
    expect((await request(`/media/${ASSET_ID}/access?kind=visual`)).status).toBe(500);
    const text = lines.join("\n");
    expect(text).toContain("unexpected_request_failure");
    for (const secret of ["X-Amz-Signature", "stored-key", "visual-assets/", FILENAME, "storage failed"]) {
      expect(text).not.toContain(secret);
    }
  });
});
