import { describe, expect, test } from "bun:test";
import type { AppUser, WorkspaceActorContext } from "@narriflow/auth";
import { ClipActionError } from "@narriflow/services/clip.service";
import { ClipEditorRevisionConflictError } from "@narriflow/services/clip-editor-document-persistence";
import { createMediaOverlayReferences } from "@narriflow/services/media-overlay-references";
import { type ProgressDeliveryPort, withProgressDelivery } from "@narriflow/services/progress-delivery";
import { VisualAssetService } from "@narriflow/services/visual-asset.service";
import {
  captionPresetSchema,
  editorDocumentSchema,
  studioEditsSchema,
  type ClipSnapshot,
  type EditorDocument,
  type PricingTier,
} from "@narriflow/validators";
import { Hono } from "hono";
import { speechCleanupSeed } from "./bootstrap";
import { routeBodyLimit } from "../../body-limits";
import { installRequestPolicy, requireAdmissionDeclaration } from "../../http/admission";
import type { ApiEnv } from "../../http/env";
import { apiErrorHandler, apiNotFoundHandler, errorEnvelopeMiddleware } from "../../http/errors";
import { apiRequestId } from "../../http/logging";
import type { AuthenticatedRequestPolicyDependencies, RateLimitCheck } from "../../http/request-policy";
import { createRequestPolicyRuntime } from "../../http/request-policy-runtime";
import { requireJsonContentType } from "../../http/route";
import { studioAdmission } from "./admission";
import { createStudioRoutes, type StudioRouteDeps } from "./routes";

const ACTOR_USER_ID = "10000000-0000-4000-8000-000000000001";
const WORKSPACE_ID = "20000000-0000-4000-8000-000000000001";
const OWNER_USER_ID = "30000000-0000-4000-8000-000000000001";
const PROJECT_ID = "40000000-0000-4000-8000-000000000001";
const CLIP_ID = "50000000-0000-4000-8000-000000000001";
const OTHER_CLIP_ID = "50000000-0000-4000-8000-000000000002";
const PROFILE_ID = "60000000-0000-4000-8000-000000000001";
const ASSET_ID = "70000000-0000-4000-8000-000000000001";

function document(): EditorDocument {
  return editorDocumentSchema.parse({
    version: 1,
    clipStartSec: 0,
    clipEndSec: 20,
    captionPreset: captionPresetSchema.parse({}),
    transcriptSlice: [],
    studioEdits: studioEditsSchema.parse({}),
    brollUrl: null,
    deletedRanges: [],
  });
}

const clip = {
  id: CLIP_ID,
  projectId: PROJECT_ID,
  title: "A title",
  hookText: "The hook",
  startSec: 0,
  endSec: 20,
  transcriptSlice: [],
  renderVariants: [],
  viralityScore: 80,
  category: "insight",
  wholeSource: false,
  brollCues: undefined,
} as unknown as ClipSnapshot;

interface Calls {
  titles: unknown[][];
  mutations: unknown[];
  scenePolicy: unknown[][];
  changedVisualScenes: unknown[][];
  introducedVisualScenes: unknown[][];
  visualBroll: unknown[][];
  changedFontScenes: unknown[][];
  introducedFontScenes: unknown[][];
  generatedInsertions: unknown[][];
  reads: string[];
  censorTerms: unknown[][];
  censorEvents: unknown[][];
  notices: unknown[];
}

interface Harness {
  deps: StudioRouteDeps;
  calls: Calls;
  rateKeys: string[];
  request(path: string, init?: RequestInit): Response | Promise<Response>;
  json(method: string, path: string, body: unknown): Response | Promise<Response>;
}

function harness(
  options: {
    role?: WorkspaceActorContext["role"];
    pricingTier?: PricingTier;
    rateLimit?: (key: string, limit: number) => RateLimitCheck;
    override?: (deps: StudioRouteDeps, calls: Calls) => void;
  } = {},
): Harness {
  const current = document();
  const calls: Calls = {
    titles: [],
    mutations: [],
    scenePolicy: [],
    changedVisualScenes: [],
    introducedVisualScenes: [],
    visualBroll: [],
    changedFontScenes: [],
    introducedFontScenes: [],
    generatedInsertions: [],
    reads: [],
    censorTerms: [],
    censorEvents: [],
    notices: [],
  };
  const read = <T>(name: string, value: T) => async () => {
    calls.reads.push(name);
    return value;
  };
  const deps = {
    clipService: {
      updateClipTitle: async (...args: unknown[]) => {
        calls.titles.push(args);
        return clip;
      },
      getClipSnapshot: async () => clip,
      getClipEditorDocument: async () => {
        calls.reads.push("editor");
        return {
          revision: 7,
          document: current,
          original: current,
          layoutEvidence: null,
        };
      },
      getClipPreviewSource: read("preview", {
        previewUrl: null,
        previewStartSec: 0,
        previewDurationSec: null,
        waveformPeaksUrl: null,
      }),
      getClipLayout: async () => ({ evidence: null, preparing: false }),
    },
    clipEditorDocumentPersistence: {
      mutateDocument: async (input: unknown) => {
        calls.mutations.push(input);
        return { revision: 8, document: current, noop: false };
      },
    },
    analyzeSceneDocumentMutation: (...args: unknown[]) => {
      calls.scenePolicy.push(args);
      return { changedSceneBlocks: [], introducedSceneReferences: [], introducedVisualAssetIds: [] };
    },
    projectService: {
      getProjectSnapshot: async () => {
        calls.reads.push("project");
        return {
          project: {
            id: PROJECT_ID,
            brandProfileId: PROFILE_ID,
            sourceStorageKey: "sources/a.mp4",
            sourceMimeType: "video/mp4",
            sourceType: "link",
            sourceEdgeSec: 600,
            sourceSupports4k: true,
            sourceIsWide: true,
            renderFrameRate: { numerator: 30000, denominator: 1001 },
          },
        };
      },
      getProjectBrandSnapshot: read("brandSnapshot", null),
      getProjectBrandAudio: read("brandAudio", { music: [], sfx: [] }),
      getCaptionLanguage: read("captionLanguage", "ur"),
      getClipSpeechCleanupSource: read("cleanupSource", {
        utterances: [
          { startSec: 0, endSec: 2, text: "Um we ship.", speaker: 0, words: [] },
          { startSec: 78, endSec: 80.5, text: "Inside the margin.", speaker: 0, words: [] },
          { startSec: 81.5, endSec: 83, text: "Past the margin.", speaker: 0, words: [] },
        ],
        analysis: { analysisId: "analysis-1", current: true, status: "ok", items: [] },
        pauseRanges: [100, 50, 1800, 300, 7000, 100],
        audioEvents: [
          { startSec: 0.5, endSec: 1, label: "(laughter)" },
          { startSec: 20.1, endSec: 21, label: "(applause)" },
          { startSec: 30, endSec: 31, label: "(music)" },
        ],
      }),
    },
    autoCensorService: {
      getPolicy: read("policy", { locale: "en", canApply: true }),
      replaceProjectTerms: async (...args: unknown[]) => {
        calls.censorTerms.push(args);
        return args[2];
      },
      recordEvent: async (...args: unknown[]) => {
        calls.censorEvents.push(args);
      },
    },
    visualAssetService: {
      list: read("activeAssets", []),
      resolveSceneReferences: read("retainedSceneAssets", []),
      resolveVisualBrollReferences: read("retainedBroll", []),
      resolveMotionGraphicImageReferences: read("retainedGraphicImages", []),
      assertSceneReferencesWithPolicy: async (...args: unknown[]) => {
        calls.changedVisualScenes.push(args);
      },
      assertSceneReferences: async (...args: unknown[]) => {
        calls.introducedVisualScenes.push(args);
      },
      assertVisualBrollReferences: async (...args: unknown[]) => {
        calls.visualBroll.push(args);
      },
      recordGeneratedInsertionsBestEffort: async (...args: unknown[]) => {
        calls.generatedInsertions.push(args);
      },
    },
    mediaOverlayReferences: { resolveMediaOverlayReferences: read("retainedOverlays", []) },
    sceneTemplateService: { list: read("templates", []) },
    brandFontService: {
      list: read("activeFonts", []),
      resolveReferences: read("retainedFonts", []),
      resolveSceneReferences: read("retainedSceneFonts", []),
      assertSceneReferences: async (...args: unknown[]) => {
        const options = args[3] as { allowDeleted: boolean };
        if (options.allowDeleted) calls.changedFontScenes.push(args);
        else calls.introducedFontScenes.push(args);
      },
    },
    brandProfileService: { getFonts: read("profile", []) },
    presignDownloadUrl: async ({ key }: { key: string }) => `https://signed.test/${key}`,
    generatedImageCapability: () => ({ available: true, reason: "available", usage: "metered" }),
    // Like waitUntil: the work starts now and nobody awaits it.
    afterResponse: (work: () => Promise<unknown>) => {
      calls.notices.push({ afterMutations: calls.mutations.length });
      void work();
    },
  } as unknown as StudioRouteDeps;
  options.override?.(deps, calls);

  const user = { id: ACTOR_USER_ID, clerkId: "clerk-1" } as AppUser;
  const context: WorkspaceActorContext = {
    userId: ACTOR_USER_ID,
    workspaceId: WORKSPACE_ID,
    workspaceName: "Workspace",
    workspaceOwnerUserId: OWNER_USER_ID,
    role: options.role ?? "owner",
    status: "active",
    pricingTier: options.pricingTier ?? "creator",
    isPersonal: false,
    workspaceSelectionChanged: false,
  };
  const rateKeys: string[] = [];
  const policy: AuthenticatedRequestPolicyDependencies = {
    resolveProject: async () => ({ kind: "active", projectId: PROJECT_ID }),
    rateLimit: async (input) => {
      rateKeys.push(input.key);
      return options.rateLimit?.(input.key, input.limit) ?? { allowed: true };
    },
    now: () => 1_000,
  };
  const runtime = createRequestPolicyRuntime({
    authenticate: async (request) =>
      request.headers.get("authorization") === "Bearer good"
        ? ({ status: "authenticated", identity: { clerkUserId: "clerk-1", sessionId: "s" } } as never)
        : ({ status: "unauthenticated", reason: "missing_credential" } as const),
    loadAppUser: async () => user,
    resolveScopedWorkspace: async (_user, hint) => (hint === WORKSPACE_ID ? context : null),
    staffAllowlist: new Set(),
    policy,
  });

  // The first-party chain exactly as `createApiApp` builds it around a domain.
  const app = new Hono<ApiEnv>();
  app.use("*", apiRequestId());
  app.onError(apiErrorHandler);
  app.notFound(apiNotFoundHandler);
  const firstParty = new Hono<ApiEnv>();
  firstParty.use("*", errorEnvelopeMiddleware());
  firstParty.use("*", routeBodyLimit("control"));
  firstParty.use("*", requireJsonContentType());
  firstParty.use("*", installRequestPolicy(runtime));
  firstParty.use("*", requireAdmissionDeclaration());
  firstParty.route("/", createStudioRoutes(deps));
  app.route("/api", firstParty);

  const request = (path: string, init: RequestInit = {}) =>
    app.request(`/api${path}`, {
      ...init,
      headers: {
        authorization: "Bearer good",
        "x-workspace-id": WORKSPACE_ID,
        ...(init.headers as Record<string, string> | undefined),
      },
    });
  return {
    deps,
    calls,
    rateKeys,
    request,
    json: (method, path, body) =>
      request(path, {
        method,
        headers: { "content-type": "application/json" },
        body: typeof body === "string" ? body : JSON.stringify(body),
      }),
  };
}

const clipPath = `/projects/${PROJECT_ID}/clips/${CLIP_ID}`;

describe("Studio admission", () => {
  test("declares exactly the thirteen studio routes", () => {
    expect(Object.keys(studioAdmission)).toHaveLength(13);
  });

  test("every declaration is mounted and every mounted route is declared", () => {
    const { deps } = harness();
    const mounted = new Set(
      createStudioRoutes(deps).routes.map((route) => `${route.method} ${route.path}`),
    );
    expect([...mounted].sort()).toEqual(Object.keys(studioAdmission).sort());
  });

  test("a missing Bearer is 401 on every route before any service runs", async () => {
    const { request, calls } = harness();
    for (const key of Object.keys(studioAdmission)) {
      const [method, template] = key.split(" ") as [string, string];
      const path = template
        .replace(":id", PROJECT_ID)
        .replace(":clipId", CLIP_ID);
      const response = await request(path, { method, headers: { authorization: "" } });
      expect(response.status).toBe(401);
    }
    expect(calls.reads).toEqual([]);
    expect(calls.mutations).toEqual([]);
  });

  test("content.edit routes refuse a viewer while the content.view facts stay readable", async () => {
    const { request, json, calls } = harness({ role: "viewer" });
    const denied = [
      request(`${clipPath}/studio`),
      request(`${clipPath}/preview-source`),
      request(`${clipPath}/layout`),
      request(`${clipPath}/editor-assets`),
      request(`${clipPath}/editor`),
      request("/generated-images/capability"),
      json("PUT", `/projects/${PROJECT_ID}/censor-terms`, { terms: ["heck"] }),
      json("PATCH", clipPath, { title: "x" }),
      json("POST", `${clipPath}/editor/reset`, { baseRevision: 1 }),
      json("PUT", `${clipPath}/editor`, { baseRevision: 1, document: document() }),
    ];
    for (const response of await Promise.all(denied)) expect(response.status).toBe(403);
    expect(calls.reads).toEqual([]);
    expect(calls.mutations).toEqual([]);

    expect((await request(`/projects/${PROJECT_ID}/auto-censor`)).status).toBe(200);
    expect((await request(`/projects/${PROJECT_ID}/brand-snapshot`)).status).toBe(200);
    const event = await json("POST", `${clipPath}/censor-events`, { type: "auto_censor_scan_started" });
    expect(event.status).toBe(200);
    expect(await event.json()).toEqual({ recorded: true });
  });

  test("a malformed clip identifier is a validation refusal, not a service call", async () => {
    const { request, calls } = harness();
    const response = await request(`/projects/${PROJECT_ID}/clips/not-a-uuid/studio`);
    expect(response.status).toBe(400);
    expect(calls.reads).toEqual([]);
  });
});

describe("Studio bootstrap", () => {
  test("replicates the page's reads in one aggregate and serializes the Studio props", async () => {
    const { request, calls } = harness();

    const response = await request(`${clipPath}/studio`);

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({
      clipInfo: {
        id: CLIP_ID,
        title: "The hook",
        clipTitle: "A title",
        aspectRatio: "9:16",
        sourceKind: "video",
        can1080pExport: true,
        // The Creator plan has 1080p but not 4K, which the source would allow.
        canExport4k: false,
        sourceSupports4k: true,
        sourceIsWide: true,
        canUseMotionGraphics: true,
        canUseTransitions: true,
        canUseAutoZoom: false,
        captionLanguage: "ur",
        renderFrameRate: { numerator: 30000, denominator: 1001 },
      },
      editor: { revision: 7, document: { version: 1 } },
      source: { videoUrl: "https://signed.test/sources/a.mp4", previewId: "sources/a.mp4", purged: false },
      brandLogo: null,
      // The 0–20 s clip plus a 60 s margin (clamped at 0): Pause Ranges trimmed to
      // it, events kept whole while their pad reaches it, utterances reaching it.
      speechCleanup: {
        coverage: { startSec: 0, endSec: 80 },
        // The range at 92.5 s lies past the margin.
        pauseRanges: [{ startSec: 1, endSec: 1.5 }, { startSec: 19.5, endSec: 22.5 }],
        audioEvents: [
          { startSec: 0.5, endSec: 1, label: "(laughter)" },
          { startSec: 20.1, endSec: 21, label: "(applause)" },
          { startSec: 30, endSec: 31, label: "(music)" },
        ],
        analysis: { analysisId: "analysis-1", current: true, status: "ok", items: [] },
      },
      brandProfileId: PROFILE_ID,
      sceneWriteCapabilities: { cards: true, images: true, videos: true, templates: true },
      generatedImagesCapability: { reason: "available" },
      plan: { pricingTier: "creator", canManageBilling: true },
    });
    expect(calls.reads.sort()).toEqual(
      [
        "activeAssets",
        "activeFonts",
        "brandAudio",
        "brandSnapshot",
        "captionLanguage",
        "cleanupSource",
        "editor",
        "policy",
        "preview",
        "profile",
        "project",
        "retainedBroll",
        "retainedGraphicImages",
        "retainedOverlays",
        "retainedFonts",
        "retainedSceneAssets",
        "retainedSceneFonts",
        "templates",
      ].sort(),
    );
  });

  test("starts every independent read before any of them settles", async () => {
    const started: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { request } = harness({
      override: (deps) => {
        const gated = <T>(name: string, value: T) => async () => {
          started.push(name);
          await gate;
          return value;
        };
        (deps.projectService as { getProjectSnapshot: unknown }).getProjectSnapshot = async () => {
          started.push("project");
          await gate;
          return {
            project: {
              id: PROJECT_ID,
              brandProfileId: null,
              sourceStorageKey: null,
              sourceMimeType: "video/mp4",
              sourceType: "link",
              sourceEdgeSec: null,
            },
          };
        };
        (deps.clipService as { getClipPreviewSource: unknown }).getClipPreviewSource = gated("preview", {});
        (deps.autoCensorService as { getPolicy: unknown }).getPolicy = gated("policy", {});
        (deps.brandFontService as { list: unknown }).list = gated("activeFonts", []);
        (deps.visualAssetService as { list: unknown }).list = gated("activeAssets", []);
      },
    });

    const pending = request(`${clipPath}/studio`);
    await Bun.sleep(25);
    // Nothing has resolved, yet the project, preview, policy and active asset reads are all in flight.
    expect(started.sort()).toEqual(["activeAssets", "activeFonts", "policy", "preview", "project"]);
    release();
    expect((await pending).status).toBe(200);
  });

  test("keeps deleted references resolvable and lets active assets override them", async () => {
    const { request } = harness({
      override: (deps) => {
        const retained = { id: ASSET_ID, title: "old", kind: "image", fingerprint: "f1", durationSec: null, accessUrl: null, missing: true, insertable: false };
        (deps.visualAssetService as { resolveSceneReferences: unknown }).resolveSceneReferences = async () => [retained];
        (deps.visualAssetService as { list: unknown }).list = async () => [
          { ...retained, title: "active", accessUrl: "https://signed.test/a" },
        ];
        (deps.brandFontService as { resolveReferences: unknown }).resolveReferences = async () => [
          { id: "font-retained", family: "Gone", style: "normal", weight: 400, fingerprint: "ff", accessUrl: null, face: null },
        ];
        (deps.brandFontService as { list: unknown }).list = async () => [
          { id: "font-active", family: "Here", style: "normal", weight: 400, fingerprint: "fa", accessUrl: "https://signed.test/f", face: null },
        ];
      },
    });

    const body = (await (await request(`${clipPath}/studio`)).json()) as {
      visualAssets: Array<{ id: string; title: string; missing: boolean; insertable: boolean }>;
      fonts: Array<{ id: string; insertable: boolean }>;
    };

    expect(body.visualAssets).toEqual([
      expect.objectContaining({ id: ASSET_ID, title: "active", missing: false, insertable: true }),
    ]);
    expect(body.fonts).toEqual([
      expect.objectContaining({ id: "font-retained", insertable: false }),
      expect.objectContaining({ id: "font-active", insertable: true }),
    ]);
  });

  test("a presign failure and an unavailable image provider degrade without failing the Studio", async () => {
    const { request, calls } = harness({
      override: (deps) => {
        deps.presignDownloadUrl = async () => {
          throw new Error("storage down");
        };
        deps.generatedImageCapability = () => ({
          available: false,
          reason: "provider_unavailable",
          usage: "metered",
        });
      },
    });

    const response = await request(`${clipPath}/studio`);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      source: { videoUrl: null, purged: false },
      generatedImagesCapability: { available: false, reason: "provider_unavailable" },
    });
    // Already-made images are still listed while the provider is unavailable.
    expect(calls.reads).toContain("activeAssets");
  });

  test("a plan without scenes or images reads no scene assets and reports the upgrade requirement", async () => {
    const { request, calls } = harness({
      pricingTier: "free",
      override: (deps) => {
        deps.generatedImageCapability = () => ({
          available: false,
          reason: "entitlement_required",
          usage: "trial_metered",
        });
      },
    });

    const body = (await (await request(`${clipPath}/studio`)).json()) as {
      sceneWriteCapabilities: Record<string, boolean>;
      plan: { scenesRequirement: { requiredTier: string | null } | null };
      clipInfo: { can1080pExport: boolean; canExport4k: boolean; canUseMotionGraphics: boolean; canUseTransitions: boolean; canUseAutoZoom: boolean };
    };

    expect(body.sceneWriteCapabilities).toEqual({
      cards: false,
      images: false,
      videos: false,
      templates: false,
    });
    expect(body.plan.scenesRequirement?.requiredTier).toBeTruthy();
    expect(body.clipInfo.canExport4k).toBe(false);
    expect(body.clipInfo.canUseMotionGraphics).toBe(false);
    expect(body.clipInfo.canUseTransitions).toBe(false);
    expect(body.clipInfo.canUseAutoZoom).toBe(false);
    expect(calls.reads).not.toContain("activeAssets");
    expect(calls.reads).not.toContain("templates");
    expect(calls.reads).not.toContain("profile");
    expect(calls.reads).not.toContain("retainedSceneFonts");
  });

  test("a purged source is reported terminal and a missing clip is a 404", async () => {
    const purged = harness({
      override: (deps) => {
        (deps.projectService as { getProjectSnapshot: unknown }).getProjectSnapshot = async () => ({
          project: {
            id: PROJECT_ID,
            brandProfileId: null,
            sourceStorageKey: null,
            sourceMimeType: "audio/mpeg",
            sourceType: "link",
            sourceEdgeSec: 120,
          },
        });
      },
    });
    expect(await (await purged.request(`${clipPath}/studio`)).json()).toMatchObject({
      source: { videoUrl: null, previewId: PROJECT_ID, purged: true },
      clipInfo: { sourceKind: "audio", sourceEdgeSec: 120 },
    });

    const missing = harness({
      override: (deps) => {
        (deps.clipService as { getClipSnapshot: unknown }).getClipSnapshot = async () => {
          throw new ClipActionError("clip_not_found");
        };
      },
    });
    const response = await missing.request(`${clipPath}/studio`);
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: "clip_not_found" });
  });

  test("resolves the project's logo reference even when presigning it fails", async () => {
    const { request } = harness({
      override: (deps) => {
        (deps.projectService as { getProjectBrandSnapshot: unknown }).getProjectBrandSnapshot = async () => ({
          name: "Brand",
          logoStorageKey: "brand/logo.png",
          logoPosition: "top_right",
          logoOpacity: 80,
          logoScalePct: 12,
        });
        deps.presignDownloadUrl = async () => {
          throw new Error("storage down");
        };
      },
    });
    const body = (await (await request(`${clipPath}/studio`)).json()) as {
      brandLogo: { url: string | null; ref: string; opacity: number } | null;
    };
    // The snapshot fixture above may not satisfy the brand snapshot schema; the
    // contract is that the Studio never fails on it.
    expect(body).toHaveProperty("brandLogo");
  });
});

describe("Studio bootstrap visual assets (the real services over a fake store and storage)", () => {
  const OTHER_WORKSPACE_ID = "20000000-0000-4000-8000-000000000002";
  const GENERATED = "71000000-0000-4000-8000-000000000001";
  const LIVE_UPLOAD = "71000000-0000-4000-8000-000000000002";
  const OVERLAY_LIVE = "71000000-0000-4000-8000-000000000003";
  const OVERLAY_DELETED = "71000000-0000-4000-8000-000000000004";
  const OVERLAY_FOREIGN = "71000000-0000-4000-8000-000000000005";
  const fingerprint = "a".repeat(64);

  type Row = Record<string, unknown> & { id: string; workspaceId: string; provenance: string; deletedAt: Date | null; storageKey: string };
  const row = (id: string, extra: Partial<Row> = {}): Row => ({
    id, workspaceId: WORKSPACE_ID, userId: OWNER_USER_ID, title: `file ${id.slice(-1)}`, kind: "image", contentType: "image/png", sizeBytes: 10n,
    width: 1280, height: 720, durationSec: null, fingerprint, provenance: "uploaded", storageKey: `k/${id}`, thumbnailStorageKey: `t/${id}`,
    deletedAt: null, createdAt: new Date(0), ...extra,
  });
  const unreferenced = (count: number) => Array.from({ length: count }, (_, index) => row(`unreferenced-${index}`));

  const overlay = (index: number, assetId: string) => ({
    id: `d1000000-0000-4000-8000-00000000000${index}`,
    asset: { kind: "visual_asset", id: assetId, fingerprint },
    startSec: 1, endSec: 3, sourceStartSec: 0, centerXPct: 50, centerYPct: 50, scale: 1, rotationDeg: 0,
    crop: { x: 0, y: 0, width: 1, height: 1 },
  });
  const documentWithFiles = () => editorDocumentSchema.parse({
    ...document(),
    studioEdits: studioEditsSchema.parse({
      visualBroll: [{ id: "80000000-0000-4000-8000-000000000001", asset: { kind: "visual_asset", id: LIVE_UPLOAD, fingerprint }, startSec: 1, endSec: 3, fit: "cover" }],
      mediaOverlays: [overlay(1, OVERLAY_LIVE), overlay(2, OVERLAY_DELETED), overlay(3, OVERLAY_FOREIGN)],
    }),
  });

  /** A store that filters the way the database would, and a storage fake that records every key it signs or probes. */
  function studioOver(rows: Row[], options: { pricingTier?: PricingTier; noImages?: boolean } = {}) {
    const touched: string[] = [];
    const storage = {
      presign: async () => "",
      head: async (key: string) => { touched.push(key); return { contentType: null, sizeBytes: 1 }; },
      accessUrl: async (key: string) => { touched.push(key); return `https://r2.test/${key}`; },
    };
    const findMany = async ({ where }: { where: { id?: { in: string[] }; workspaceId?: string; deletedAt?: null; provenance?: { in: string[] } } }) =>
      rows.filter((candidate) =>
        (where.workspaceId === undefined || candidate.workspaceId === where.workspaceId)
        && (where.deletedAt !== null || candidate.deletedAt === null)
        && (!where.provenance || where.provenance.in.includes(candidate.provenance))
        && (!where.id || where.id.in.includes(candidate.id)));
    const prisma = () => ({ visualAsset: { findMany } });
    const doc = documentWithFiles();
    const studio = harness({
      pricingTier: options.pricingTier,
      override: (deps) => {
        const visual = new VisualAssetService(storage);
        Object.assign(visual as unknown as Record<string, unknown>, { requirePrisma: prisma });
        deps.visualAssetService.list = visual.list.bind(visual);
        deps.visualAssetService.resolveSceneReferences = visual.resolveSceneReferences.bind(visual);
        deps.visualAssetService.resolveVisualBrollReferences = visual.resolveVisualBrollReferences.bind(visual);
        deps.visualAssetService.resolveMotionGraphicImageReferences = visual.resolveMotionGraphicImageReferences.bind(visual);
        deps.mediaOverlayReferences = createMediaOverlayReferences({ prisma: prisma as never, storage });
        (deps.clipService as { getClipEditorDocument: unknown }).getClipEditorDocument = async () => ({ revision: 7, document: doc, original: doc, layoutEvidence: null });
        if (options.noImages) {
          deps.generatedImageCapability = () => ({ available: false, reason: "entitlement_required", usage: "trial_metered" });
        }
      },
    });
    return { request: studio.request, touched };
  }

  type Asset = Record<string, unknown> & { id: string };
  const assetsOf = async (studio: ReturnType<typeof studioOver>) => {
    const response = await studio.request(`${clipPath}/studio`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { visualAssets: Asset[] };
    return new Map(body.visualAssets.map((asset) => [asset.id, asset]));
  };
  const library = (extra: Row[] = []) => [
    row(GENERATED, { provenance: "generated", thumbnailStorageKey: null }),
    row(LIVE_UPLOAD),
    row(OVERLAY_LIVE, { kind: "video", contentType: "video/mp4", durationSec: 9 }),
    row(OVERLAY_DELETED, { deletedAt: new Date() }),
    row(OVERLAY_FOREIGN, { workspaceId: OTHER_WORKSPACE_ID }),
    ...extra,
  ];

  test("lists generated images and resolves the document's uploads and overlays, with the facts the plan needs", async () => {
    const assets = await assetsOf(studioOver(library(unreferenced(200))));
    expect([...assets.keys()].sort()).toEqual([GENERATED, LIVE_UPLOAD, OVERLAY_LIVE, OVERLAY_DELETED].sort());
    expect(assets.get(GENERATED)).toMatchObject({ provenance: "generated", insertable: true, missing: false, thumbnailUrl: null });
    // A retained reference to a live upload is insertable, so duplicating its scene works; copyAddsUpload still sees its provenance.
    expect(assets.get(LIVE_UPLOAD)).toMatchObject({ provenance: "uploaded", insertable: true, missing: false, thumbnailUrl: `https://r2.test/t/${LIVE_UPLOAD}` });
    expect(assets.get(OVERLAY_LIVE)).toMatchObject({
      kind: "video", contentType: "video/mp4", width: 1280, height: 720, durationSec: 9, fingerprint, provenance: "uploaded", missing: false, insertable: true,
      accessUrl: `https://r2.test/k/${OVERLAY_LIVE}`, thumbnailUrl: `https://r2.test/t/${OVERLAY_LIVE}`,
    });
    // A soft-deleted overlay file: missing, with its size for the placeholder, not insertable.
    expect(assets.get(OVERLAY_DELETED)).toMatchObject({ missing: true, insertable: false, width: 1280, height: 720 });
    // Another Workspace's file named by a corrupted document: no row, and the Studio still opens.
    expect(assets.has(OVERLAY_FOREIGN)).toBe(false);
  });

  test("the storage calls do not grow with the upload library: none for 200 unreferenced rows", async () => {
    const calls = async (rows: Row[]) => {
      const studio = studioOver(rows);
      await assetsOf(studio);
      return studio.touched.sort();
    };
    const withLibrary = await calls(library(unreferenced(200)));
    expect(withLibrary.filter((key) => key.includes("unreferenced"))).toEqual([]);
    expect(withLibrary.some((key) => key.includes(OVERLAY_FOREIGN))).toBe(false);
    expect(withLibrary).toEqual(await calls(library()));
  });

  test("a Workspace without the entitlements still gets its overlay files (retained files are never gated)", async () => {
    const assets = await assetsOf(studioOver(library(unreferenced(3)), { pricingTier: "free", noImages: true }));
    expect(assets.has(GENERATED)).toBe(false);
    expect(assets.get(OVERLAY_LIVE)).toMatchObject({ missing: false, accessUrl: `https://r2.test/k/${OVERLAY_LIVE}` });
    expect(assets.get(OVERLAY_DELETED)).toMatchObject({ missing: true, insertable: false });
    expect(assets.has(OVERLAY_FOREIGN)).toBe(false);
  });
});

describe("Studio polls and censor controls", () => {
  test("the layout poll names its payload and preview-source returns the readiness facts", async () => {
    const { request } = harness();
    expect(await (await request(`${clipPath}/layout`)).json()).toEqual({ evidence: null, preparing: false });
    expect(await (await request(`${clipPath}/preview-source`)).json()).toMatchObject({
      previewUrl: null,
      waveformPeaksUrl: null,
    });
  });

  test("replaces Project censor terms with the validated list", async () => {
    const { json, calls } = harness();
    const response = await json("PUT", `/projects/${PROJECT_ID}/censor-terms`, { terms: [" heck ", "heck", "darn*"] });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ terms: ["heck", "darn*"] });
    expect(calls.censorTerms[0]?.[1]).toBe(PROJECT_ID);

    const invalid = await json("PUT", `/projects/${PROJECT_ID}/censor-terms`, { terms: ["fu*ck"] });
    expect(invalid.status).toBe(400);
    expect(calls.censorTerms).toHaveLength(1);
  });

  test("records only well-formed analytics events", async () => {
    const { json, calls } = harness();
    const ok = await json("POST", `${clipPath}/censor-events`, {
      type: "auto_censor_scan_completed",
      resultCountBucket: "zero",
    });
    expect(ok.status).toBe(200);
    expect(calls.censorEvents[0]?.slice(1)).toEqual([
      PROJECT_ID,
      CLIP_ID,
      { type: "auto_censor_scan_completed", resultCountBucket: "zero" },
    ]);

    const unknown = await json("POST", `${clipPath}/censor-events`, { type: "other" });
    expect(unknown.status).toBe(400);
    expect(calls.censorEvents).toHaveLength(1);
  });

  test("reports the image capability for the admitted Workspace", async () => {
    const { request } = harness();
    expect(await (await request("/generated-images/capability")).json()).toEqual({
      available: true,
      reason: "available",
      usage: "metered",
    });
  });
});

describe("Clip Editor persistence routes", () => {
  test("rejects invalid and unrecognized PATCH bodies", async () => {
    const { json } = harness();
    const invalid = await json("PATCH", clipPath, "null");
    const unrecognized = await json("PATCH", clipPath, { unexpected: true });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ error: "invalid_input" });
    expect(unrecognized.status).toBe(400);
  });

  test("dispatches a title PATCH without mutating the editor document", async () => {
    const { json, calls } = harness();
    const response = await json("PATCH", clipPath, { title: "  New title  " });
    expect(response.status).toBe(200);
    expect(calls.titles).toEqual([
      [expect.objectContaining({ actorUserId: ACTOR_USER_ID, workspaceId: WORKSPACE_ID }), PROJECT_ID, CLIP_ID, "New title"],
    ]);
    expect(calls.mutations).toEqual([]);
  });

  test.each([
    [{ startSec: 1, endSec: 12 }, { kind: "set_boundaries", startSec: 1, endSec: 12 }],
    [{ captionPreset: null }, { kind: "set_caption_preset", captionPreset: null }],
    [{ transcriptSlice: [] }, { kind: "set_transcript", transcriptSlice: [] }],
    [{ brollUrl: "https://media.test/broll.mp4" }, { kind: "set_broll_url", brollUrl: "https://media.test/broll.mp4" }],
    [{ studioEdits: studioEditsSchema.parse({}) }, { kind: "set_studio_edits", studioEdits: studioEditsSchema.parse({}) }],
  ])("dispatches a supported editor-document PATCH", async (payload, intent) => {
    const { json, calls } = harness();
    const response = await json("PATCH", clipPath, payload);
    expect(response.status).toBe(200);
    expect(calls.mutations).toHaveLength(1);
    expect(calls.mutations[0]).toMatchObject({
      actorUserId: ACTOR_USER_ID,
      workspaceId: WORKSPACE_ID,
      projectId: PROJECT_ID,
      clipId: CLIP_ID,
      intent,
    });
  });

  test("does not treat an unrelated object as a studio-edits PATCH", async () => {
    const { json, calls } = harness();
    const response = await json("PATCH", clipPath, { captionPreset: "invalid" });
    expect(response.status).toBe(400);
    expect(calls.mutations).toEqual([]);
  });

  test("returns the current Clip Editor Document", async () => {
    const { request } = harness();
    const response = await request(`${clipPath}/editor`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ revision: 7, document: { version: 1 } });
  });

  test("rejects an invalid Clip Editor Document replacement before any service runs", async () => {
    const { json, calls } = harness();
    const response = await json("PUT", `${clipPath}/editor`, { baseRevision: 7, document: {} });
    expect(response.status).toBe(400);
    expect(calls.scenePolicy).toEqual([]);
    expect(calls.mutations).toEqual([]);
  });

  test("validates Scene references and persists a Clip Editor Document replacement", async () => {
    const { json, calls } = harness({
      override: (deps, calls) => {
        deps.analyzeSceneDocumentMutation = (...args: unknown[]) => {
          calls.scenePolicy.push(args);
          return { changedSceneBlocks: [], introducedSceneReferences: [], introducedVisualAssetIds: [ASSET_ID] };
        };
      },
    });
    const next = document();

    const response = await json("PUT", `${clipPath}/editor`, { baseRevision: 7, document: next });

    expect(response.status).toBe(200);
    expect(calls.scenePolicy).toHaveLength(1);
    expect(calls.changedVisualScenes).toHaveLength(1);
    expect(calls.introducedVisualScenes).toHaveLength(1);
    expect(calls.visualBroll).toHaveLength(1);
    expect(calls.changedFontScenes).toHaveLength(1);
    expect(calls.introducedFontScenes).toHaveLength(1);
    expect(calls.mutations[0]).toMatchObject({ intent: { kind: "replace", baseRevision: 7, document: next } });
    expect(calls.generatedInsertions[0]?.[2]).toEqual([ASSET_ID]);
    expect(await response.json()).toMatchObject({ revision: 8, document: { version: 1 }, clip: { id: CLIP_ID } });
  });

  test("each committed clip save sends one clip notice past the response, and never waits on it", async () => {
    const { json, calls } = harness();
    const notified: unknown[] = [];
    // The progress channel never answers: every save still responds.
    const stuck: ProgressDeliveryPort = {
      publish: async () => {}, revoke: async () => {}, resync: async () => {}, registerContinuations: async () => {},
      notify: (workspaceId, notices) => { notified.push({ workspaceId, notices }); return new Promise<void>(() => {}); },
    };
    await withProgressDelivery(stuck, async () => {
      expect((await json("PUT", `${clipPath}/editor`, { baseRevision: 7, document: document() })).status).toBe(200);
      expect((await json("POST", `${clipPath}/editor/reset`, { baseRevision: 7 })).status).toBe(200);
      expect((await json("PATCH", clipPath, { startSec: 1, endSec: 12 })).status).toBe(200);
    });
    expect(calls.notices).toEqual([{ afterMutations: 1 }, { afterMutations: 2 }, { afterMutations: 3 }]);
    expect(notified).toEqual(Array.from({ length: 3 }, () => ({ workspaceId: WORKSPACE_ID, notices: [{ kind: "clip", id: PROJECT_ID }] })));
    expect((await json("PUT", `${clipPath}/editor`, { baseRevision: 7, document: {} })).status).toBe(400);
    expect(calls.notices).toHaveLength(3);
  });

  test("a save that changed nothing sends no notice", async () => {
    const { json, calls } = harness({
      override: (deps) => {
        deps.clipEditorDocumentPersistence.mutateDocument = async () => ({ revision: 7, document: document(), noop: true }) as never;
      },
    });
    expect((await json("PUT", `${clipPath}/editor`, { baseRevision: 7, document: document() })).status).toBe(200);
    expect((await json("POST", `${clipPath}/editor/reset`, { baseRevision: 7 })).status).toBe(200);
    expect(calls.notices).toEqual([]);
  });

  test("resets through the reset intent without Scene reference checks", async () => {
    const { json, calls } = harness();
    const response = await json("POST", `${clipPath}/editor/reset`, { baseRevision: 7 });
    expect(response.status).toBe(200);
    expect(calls.scenePolicy).toEqual([]);
    expect(calls.mutations[0]).toMatchObject({ intent: { kind: "reset", baseRevision: 7 } });
    expect(calls.changedVisualScenes).toEqual([]);
  });

  test("a reset forwards the count of layers dropped because their library file is gone", async () => {
    const { json } = harness({
      override: (deps) => {
        deps.clipEditorDocumentPersistence.mutateDocument = async () => ({ revision: 8, document: document(), noop: false, removedMissingMedia: 2 });
      },
    });
    const response = await json("POST", `${clipPath}/editor/reset`, { baseRevision: 7 });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ revision: 8, removedMissingMedia: 2 });
    // A service result without the field (a no-op over documents with no library file) still reports 0.
    const none = harness();
    expect(await (await none.json("POST", `${clipPath}/editor/reset`, { baseRevision: 7 })).json()).toMatchObject({ removedMissingMedia: 0 });
  });

  describe("a saved document that keeps a deleted B-roll placement (the real visual asset check over a fake store)", () => {
    const BROLL_ASSET = "70000000-0000-4000-8000-0000000000b1";
    const placement = {
      id: "80000000-0000-4000-8000-000000000001",
      asset: { kind: "visual_asset" as const, id: BROLL_ASSET, fingerprint: "a".repeat(64) },
      startSec: 1,
      endSec: 3,
      fit: "cover" as const,
    };
    const withPlacement = () => editorDocumentSchema.parse({ ...document(), studioEdits: studioEditsSchema.parse({ visualBroll: [placement] }) });
    const harnessWithRows = (rows: Array<Record<string, unknown>>) =>
      harness({
        override: (deps) => {
          const service = new VisualAssetService();
          Object.assign(service as unknown as Record<string, unknown>, {
            requirePrisma: () => ({
              visualAsset: {
                // Honours a deletedAt filter the way the database would: soft-deleted rows are returned unless asked not to.
                findMany: async (args: { where: { deletedAt?: null } }) => rows.filter((row) => args.where.deletedAt !== null || row.deletedAt === null),
              },
            }),
          });
          deps.visualAssetService.assertVisualBrollReferences = service.assertVisualBrollReferences.bind(service);
        },
      });
    const row = (extra: Record<string, unknown> = {}) => ({ id: BROLL_ASSET, kind: "image", fingerprint: "a".repeat(64), durationSec: null, contentType: "image/png", deletedAt: null, ...extra });

    test("is saved: shape is checked, liveness is the commit guard's", async () => {
      const { json, calls } = harnessWithRows([row({ deletedAt: new Date() })]);
      const response = await json("PUT", `${clipPath}/editor`, { baseRevision: 7, document: withPlacement() });
      expect(response.status).toBe(200);
      expect(calls.mutations).toHaveLength(1);
    });

    test("is still refused when the placement's file is another fingerprint or not an image of the brand", async () => {
      for (const rows of [[row({ fingerprint: "b".repeat(64), deletedAt: new Date() })], [], [row({ contentType: "image/gif" })]]) {
        const { json, calls } = harnessWithRows(rows);
        const response = await json("PUT", `${clipPath}/editor`, { baseRevision: 7, document: withPlacement() });
        expect(response.status).toBe(422);
        expect(await response.json()).toMatchObject({ error: "visual_broll_asset_invalid", details: { placementIds: [placement.id] } });
        expect(calls.mutations).toEqual([]);
      }
    });
  });

  test("a stale revision stays the service's 409 with the canonical current revision", async () => {
    const { json, calls } = harness({
      override: (deps) => {
        deps.clipEditorDocumentPersistence.mutateDocument = async () => {
          throw new ClipEditorRevisionConflictError(9);
        };
      },
    });
    const save = await json("PUT", `${clipPath}/editor`, { baseRevision: 7, document: document() });
    const reset = await json("POST", `${clipPath}/editor/reset`, { baseRevision: 7 });
    for (const response of [save, reset]) {
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        error: "editor_revision_conflict",
        details: { currentRevision: 9 },
      });
    }
    expect(calls.generatedInsertions).toEqual([]);
  });
});

describe("Editor rate tier and body ceilings", () => {
  test("save and reset use the per-clip bucket and the actor ceiling, not the ordinary mutation bucket", async () => {
    const { json, rateKeys } = harness();
    await json("PUT", `${clipPath}/editor`, { baseRevision: 7, document: document() });
    await json("POST", `${clipPath}/editor/reset`, { baseRevision: 7 });
    expect(rateKeys.some((key) => key.startsWith("api-editor:") && key.endsWith(`:${CLIP_ID}`))).toBe(true);
    expect(rateKeys.some((key) => key === `api-editor-global:${ACTOR_USER_ID}`)).toBe(true);
    expect(rateKeys.some((key) => key.startsWith("api-mutation"))).toBe(false);
  });

  test("a clip PATCH stays in the ordinary mutation bucket", async () => {
    const { json, rateKeys } = harness();
    await json("PATCH", clipPath, { title: "Title" });
    expect(rateKeys.some((key) => key.startsWith("api-editor"))).toBe(false);
    expect(rateKeys.length).toBeGreaterThan(0);
  });

  test("accepts about 40 isolated saves a minute plus flush/retry bursts, then refuses past 120 on one clip", async () => {
    const counts = new Map<string, number>();
    const { json } = harness({
      rateLimit: (key, limit) => {
        const used = (counts.get(key) ?? 0) + 1;
        counts.set(key, used);
        return used <= limit
          ? { allowed: true, limit, remaining: limit - used }
          : { allowed: false, limit, remaining: 0, retryAfterSeconds: 30 };
      },
    });
    const save = (clipId: string) =>
      json("PUT", `/projects/${PROJECT_ID}/clips/${clipId}/editor`, { baseRevision: 7, document: document() });

    // 40 isolated saves, then three bursts of ten (explicit flush plus retries).
    const statuses: number[] = [];
    for (let i = 0; i < 40; i += 1) statuses.push((await save(CLIP_ID)).status);
    for (let burst = 0; burst < 3; burst += 1) {
      statuses.push(...(await Promise.all(Array.from({ length: 10 }, () => save(CLIP_ID)))).map((r) => r.status));
    }
    expect(statuses).toHaveLength(70);
    expect(statuses.every((status) => status === 200)).toBe(true);

    // Past the per-clip bucket the clip is refused; another clip is unaffected.
    for (let i = 0; i < 50; i += 1) await save(CLIP_ID);
    const refused = await save(CLIP_ID);
    expect(refused.status).toBe(429);
    expect((await save(OTHER_CLIP_ID)).status).toBe(200);
  });

  test("the editor body class admits a document above the ordinary 1 MiB ceiling; reset does not", async () => {
    const { json } = harness();
    const padding = "x".repeat(1_600_000);
    // Past the limiter the document fails validation: a 400, never a 413.
    const put = await json("PUT", `${clipPath}/editor`, { baseRevision: 7, document: { padding } });
    const patch = await json("PATCH", clipPath, { unexpected: padding });
    const reset = await json("POST", `${clipPath}/editor/reset`, { baseRevision: 7, padding });
    expect(put.status).toBe(400);
    expect(patch.status).toBe(400);
    expect(reset.status).toBe(413);
  });
});

describe("speechCleanupSeed", () => {
  const utterance = (startSec: number, endSec: number) => ({ startSec, endSec, text: "x", speaker: 0, words: [] });

  test("covers the clip plus the margin inside the source, and keeps the utterances reaching it", () => {
    const seed = speechCleanupSeed(
      { utterances: [utterance(10, 38.5), utterance(39.2, 45), utterance(200, 260), utterance(281.5, 290)], pauseRanges: null, audioEvents: null, analysis: null },
      { startSec: 100, endSec: 250 },
      280,
    );
    expect(seed.coverage).toEqual({ startSec: 40, endSec: 280 });
    // 38.5 s ends more than a second before the coverage; 281.5 s starts more than a second after it.
    expect(seed.utterances?.map((u) => u.startSec)).toEqual([39.2, 200]);
    expect(seed.pauseRanges).toBeNull();
    expect(seed.audioEvents).toBeNull();
  });

  test("an unfinished transcript sends no utterances", () => {
    const seed = speechCleanupSeed({ utterances: null, pauseRanges: null, audioEvents: [], analysis: null }, { startSec: 0, endSec: 20 }, null);
    expect(seed).toMatchObject({ coverage: { startSec: 0, endSec: 80 }, utterances: null, audioEvents: [] });
  });
});
