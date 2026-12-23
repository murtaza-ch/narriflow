import { bindServiceTestEnvironment } from "./runtime-test-support";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { NARRIFLOW_WATERMARK_ART } from "@narriflow/composition-plan";
import { autoCensorWordId, editorDocumentSchema, MAX_4K_CLIP_SECONDS } from "@narriflow/validators";
import { brandOwnerForWorkspace } from "./brand-ownership";
import {
  assertClipExportDocumentAllowed,
  assertSceneExportReferenceRows,
  buildClipExportFingerprint,
  clipExportDownloadFileName,
  clipExportVariantStorageKey,
  deriveClipExportAggregate,
  hashClipShareToken,
  clipExportService,
  resolveClipExportOutput,
} from "./clip-export.service";

describe("clip export motion entitlement", () => {
  const motionDocument = editorDocumentSchema.parse({
    version: 1,
    clipStartSec: 0,
    clipEndSec: 10,
    captionPreset: {},
    transcriptSlice: [],
    studioEdits: {},
    brollUrl: null,
    deletedRanges: [],
  });

  test("a Scene Block's motion is gated by Scenes, so a downgrade cannot export it", bindServiceTestEnvironment(() => {
    const animated = editorDocumentSchema.parse({
      ...motionDocument,
      sceneBlocks: [{
        id: "8ab9d330-688f-4574-932c-27ac661245c1",
        schemaVersion: 1,
        anchorSec: 1,
        durationSec: 2,
        content: { kind: "color", color: "#111827" },
        motion: { entrance: "fade", exit: "scale-out", durationSec: 0.5 },
        templateSnapshot: null,
      }],
    });
    expect(() => assertClipExportDocumentAllowed("free", animated)).toThrow(
      expect.objectContaining({
        code: "plan_feature_required",
        kind: "payment_required",
        details: expect.objectContaining({ feature: "brand.scenes", requiredTier: "creator" }),
      }),
    );
    expect(() => assertClipExportDocumentAllowed("creator", animated)).not.toThrow();
  }));

  test("a downgraded Workspace keeps Scenes in the document but cannot export them", bindServiceTestEnvironment(() => {
    const withScene = editorDocumentSchema.parse({
      ...motionDocument,
      studioEdits: {},
      sceneBlocks: [{
        id: "8ab9d330-688f-4574-932c-27ac661245c1",
        schemaVersion: 1,
        anchorSec: 1,
        durationSec: 2,
        content: { kind: "color", color: "#111827" },
        motion: { entrance: "none", exit: "none" },
        templateSnapshot: null,
      }],
    });
    expect(withScene.sceneBlocks).toHaveLength(1);
    expect(() => assertClipExportDocumentAllowed("free", withScene)).toThrow(
      expect.objectContaining({
        code: "plan_feature_required",
        kind: "payment_required",
        details: expect.objectContaining({ feature: "brand.scenes", requiredTier: "creator" }),
      }),
    );
    expect(() => assertClipExportDocumentAllowed("creator", withScene)).not.toThrow();
    const without = editorDocumentSchema.parse({ ...motionDocument, studioEdits: {} });
    expect(() => assertClipExportDocumentAllowed("free", without)).not.toThrow();
  }));

  test("Motion Graphics export only on a plan with Motion Graphics; a downgrade keeps them in the document", bindServiceTestEnvironment(() => {
    const withGraphic = editorDocumentSchema.parse({
      ...motionDocument,
      studioEdits: {
        motionGraphics: [{ id: "g1", templateId: "big-number-classic", startSec: 1, endSec: 4 }],
      },
    });
    expect(withGraphic.studioEdits.motionGraphics).toHaveLength(1);
    expect(() => assertClipExportDocumentAllowed("free", withGraphic)).toThrow(
      expect.objectContaining({
        code: "plan_feature_required",
        kind: "payment_required",
        details: expect.objectContaining({ feature: "editor.motionGraphics", requiredTier: "creator" }),
      }),
    );
    expect(() => assertClipExportDocumentAllowed("creator", withGraphic)).not.toThrow();
    const without = editorDocumentSchema.parse({ ...motionDocument, studioEdits: {} });
    expect(() => assertClipExportDocumentAllowed("free", without)).not.toThrow();
  }));

  test("transitions, animations and Auto transitions export only with editor.transitions; Auto zoom needs nothing more", bindServiceTestEnvironment(() => {
    const withEdits = (studioEdits: Record<string, unknown>) =>
      editorDocumentSchema.parse({ ...motionDocument, studioEdits });
    const seam = withEdits({ transitions: { auto: { enabled: false, type: "wink" }, seams: [{ sourceMs: 3000, type: "wink" }] } });
    const auto = withEdits({ transitions: { auto: { enabled: true, type: "wink" }, seams: [] } });
    const block = withEdits({
      animations: {
        autoZoom: { enabled: true, style: "slow-push" },
        blocks: [{ id: "60000000-0000-4000-8000-000000000001", type: "slow-push", startSec: 1, endSec: 3, auto: true }],
      },
    });
    for (const document of [seam, auto, block]) {
      expect(() => assertClipExportDocumentAllowed("free", document)).toThrow(
        expect.objectContaining({
          code: "plan_feature_required",
          kind: "payment_required",
          details: expect.objectContaining({ feature: "editor.transitions", requiredTier: "creator" }),
        }),
      );
      expect(() => assertClipExportDocumentAllowed("creator", document)).not.toThrow();
    }
    // Opted-out seams and Auto zoom with no blocks use nothing.
    const optedOut = withEdits({ transitions: { auto: { enabled: false, type: "wink" }, seams: [{ sourceMs: 3000, type: "none" }] } });
    const autoZoomOnly = withEdits({ animations: { autoZoom: { enabled: true, style: "slow-push" }, blocks: [] } });
    expect(() => assertClipExportDocumentAllowed("free", optedOut)).not.toThrow();
    expect(() => assertClipExportDocumentAllowed("free", autoZoomOnly)).not.toThrow();
  }));

  test("refuses enabled Auto Censor segments that no longer match the transcript", bindServiceTestEnvironment(() => {
    const segment = {
      schemaVersion: 1,
      id: "50000000-0000-4000-8000-000000000001",
      sourceWordIds: ["word:gone"],
      sourceStartSec: 1,
      sourceEndSec: 1.4,
      treatment: "beep",
      paddingSec: 0.06,
      beepSettings: { frequencyHz: 1_000, levelDb: -8 },
      captionMaskPolicy: null,
      suggestionFingerprint: "e".repeat(64),
      policyVersion: "auto-censor-v1",
      enabled: true,
    };
    const stale = editorDocumentSchema.parse({ ...motionDocument, studioEdits: {}, censorSegments: [segment] });
    expect(() => assertClipExportDocumentAllowed("pro", stale)).toThrow(
      expect.objectContaining({ code: "censor_segments_stale", details: { staleCount: 1 } }),
    );
    const disabled = editorDocumentSchema.parse({ ...motionDocument, studioEdits: {}, censorSegments: [{ ...segment, enabled: false }] });
    expect(() => assertClipExportDocumentAllowed("free", disabled)).not.toThrow();
  }));

  describe("Auto Censor entitlement", () => {
    const words = [{ word: "heck", startSec: 1, endSec: 1.4, confidence: 0.9 }];
    const wordId = autoCensorWordId({ utteranceIndex: 0, wordIndex: 0, word: words[0]! });
    const segment = (enabled: boolean) => ({
      schemaVersion: 1,
      id: "50000000-0000-4000-8000-000000000002",
      sourceWordIds: [wordId],
      sourceStartSec: 1,
      sourceEndSec: 1.4,
      treatment: "beep",
      paddingSec: 0.06,
      beepSettings: { frequencyHz: 1_000, levelDb: -8 },
      captionMaskPolicy: null,
      suggestionFingerprint: "e".repeat(64),
      policyVersion: "auto-censor-v2",
      enabled,
    });
    const current = (enabled: boolean) => editorDocumentSchema.parse({
      version: 1, clipStartSec: 0, clipEndSec: 10, captionPreset: {},
      transcriptSlice: [{ index: 0, speaker: 0, speakerLabel: "Speaker 1", confidence: 0.9, startSec: 1, endSec: 1.4, text: "heck", words }],
      studioEdits: {}, brollUrl: null, deletedRanges: [], censorSegments: [segment(enabled)],
    });

    test("refuses current, enabled censor segments on Free (a downgraded workspace)", bindServiceTestEnvironment(() => {
      expect(() => assertClipExportDocumentAllowed("free", current(true))).toThrow(
        expect.objectContaining({
          code: "plan_feature_required",
          kind: "payment_required",
          details: expect.objectContaining({ feature: "editor.censoring", requiredTier: "creator" }),
        }),
      );
    }));

    test("allows only disabled censor segments on Free, and enabled ones on a paid plan", bindServiceTestEnvironment(() => {
      expect(() => assertClipExportDocumentAllowed("free", current(false))).not.toThrow();
      for (const tier of ["creator", "pro", "business"] as const) {
        expect(() => assertClipExportDocumentAllowed(tier, current(true))).not.toThrow();
      }
    }));
  });
});

describe("clip export fingerprint", () => {
  test("is stable across caller ordering and duplicate aspect ratios", bindServiceTestEnvironment(() => {
    const first = buildClipExportFingerprint({
      editorRevision: 12,
      aspectRatios: ["16:9", "9:16", "9:16"],
      resolution: "1080p",
      watermark: false,
    });
    const second = buildClipExportFingerprint({
      editorRevision: 12,
      aspectRatios: ["9:16", "16:9"],
      resolution: "1080p",
      watermark: false,
    });
    expect(first).toBe(second);
    expect(first).toMatch(/^[a-f0-9]{64}$/);
  }));

  test("changes for every output-affecting contract field", bindServiceTestEnvironment(() => {
    const base = {
      editorRevision: 4,
      aspectRatios: ["9:16"] as const,
      resolution: "1080p" as const,
      watermark: false,
    };
    const fingerprint = buildClipExportFingerprint({ ...base, aspectRatios: [...base.aspectRatios] });
    expect(buildClipExportFingerprint({ ...base, editorRevision: 5, aspectRatios: [...base.aspectRatios] })).not.toBe(fingerprint);
    expect(buildClipExportFingerprint({ ...base, aspectRatios: ["1:1"] })).not.toBe(fingerprint);
    expect(buildClipExportFingerprint({ ...base, aspectRatios: [...base.aspectRatios], resolution: "720p" })).not.toBe(fingerprint);
    expect(buildClipExportFingerprint({ ...base, aspectRatios: [...base.aspectRatios], watermark: true })).not.toBe(fingerprint);
  }));

  test("a marked export is identified by its badge, so a mark drawn before the badge is never reused", bindServiceTestEnvironment(() => {
    const identity = (watermark: unknown) => createHash("sha256").update(JSON.stringify({
      contract: "clip-export-v1", editorRevision: 4, aspectRatios: ["9:16"], resolution: "720p", watermark,
    })).digest("hex");
    const marked = buildClipExportFingerprint({ editorRevision: 4, aspectRatios: ["9:16"], resolution: "720p", watermark: true });
    expect(marked).toBe(identity(NARRIFLOW_WATERMARK_ART.id));
    expect(marked).not.toBe(identity(true));
    // A clean export's identity is unchanged.
    expect(buildClipExportFingerprint({ editorRevision: 4, aspectRatios: ["9:16"], resolution: "720p", watermark: false })).toBe(identity(false));
  }));
});

describe("clip export aggregate state", () => {
  test("covers queued, rendering, ready, partial and failed terminal states", bindServiceTestEnvironment(() => {
    expect(deriveClipExportAggregate(["pending", "pending"])).toEqual({
      status: "queued",
      progress: 0,
      terminal: false,
    });
    expect(deriveClipExportAggregate(["rendering", "pending"]).status).toBe("rendering");
    expect(deriveClipExportAggregate(["completed", "completed"])).toEqual({
      status: "ready",
      progress: 100,
      terminal: true,
    });
    expect(deriveClipExportAggregate(["completed", "failed"])).toEqual({
      status: "partial_ready",
      progress: 100,
      terminal: true,
    });
    expect(deriveClipExportAggregate(["failed", "failed"])).toEqual({
      status: "failed",
      progress: 100,
      terminal: true,
    });
  }));

  test("fails closed for a corrupt empty export", bindServiceTestEnvironment(() => {
    expect(deriveClipExportAggregate([])).toEqual({
      status: "failed",
      progress: 100,
      terminal: true,
    });
  }));
});

describe("clip export storage and sharing", () => {
  test("blocks export admission when a frozen Scene file identity is unavailable", bindServiceTestEnvironment(() => {
    const visualId = "11111111-1111-4111-8111-111111111111";
    const fontId = "22222222-2222-4222-8222-222222222222";
    const document = editorDocumentSchema.parse({
      version: 1,
      clipStartSec: 0,
      clipEndSec: 10,
      captionPreset: {},
      transcriptSlice: [],
      studioEdits: {},
      brollUrl: null,
      deletedRanges: [],
      sceneBlocks: [
        {
          id: "33333333-3333-4333-8333-333333333333",
          schemaVersion: 1,
          anchorSec: 0,
          durationSec: 2,
          content: { kind: "image", asset: { kind: "visual_asset", id: visualId, fingerprint: "a".repeat(64) }, fit: "cover", backgroundColor: "#000000" },
          motion: { entrance: "none", exit: "none" },
          templateSnapshot: null,
        },
        {
          id: "44444444-4444-4444-8444-444444444444",
          schemaVersion: 1,
          anchorSec: 4,
          durationSec: 2,
          content: { kind: "text", text: "Opening", fontFamily: "Acme", fontAsset: { kind: "brand_font", id: fontId, fingerprint: "b".repeat(64) }, color: "#FFFFFF", backgroundColor: "#111827" },
          motion: { entrance: "fade", exit: "fade" },
          templateSnapshot: null,
        },
      ],
    });
    const visuals = [{ id: visualId, kind: "image", fingerprint: "a".repeat(64) }];
    const fonts = [{ id: fontId, family: "Acme", fingerprint: "b".repeat(64) }];
    expect(() => assertSceneExportReferenceRows(document, visuals, fonts)).not.toThrow();
    expect(() => assertSceneExportReferenceRows(document, [], fonts)).toThrow("unavailable Scene asset");
    expect(() => assertSceneExportReferenceRows(document, visuals, [])).toThrow("unavailable Brand font");
  }));

  test("resolves Scene asset ownership from the Workspace kind, never its plan", bindServiceTestEnvironment(() => {
    expect(brandOwnerForWorkspace({ id: "personal-workspace", personalOwnerUserId: "owner" }))
      .toEqual({ userId: "owner", workspaceId: null });
    expect(brandOwnerForWorkspace({ id: "shared-workspace", personalOwnerUserId: null }))
      .toEqual({ userId: null, workspaceId: "shared-workspace" });
  }));

  test("builds a safe, descriptive download filename", bindServiceTestEnvironment(() => {
    expect(
      clipExportDownloadFileName({
        clipTitle: 'My: “launch” / clip\r\n',
        aspectRatio: "16:9",
        resolution: "1080p",
        editorRevision: 12,
      }),
    ).toBe("My-launch-clip-16x9-1080p-v12.mp4");
  }));

  test("uses export and variant identities in immutable storage keys", bindServiceTestEnvironment(() => {
    expect(
      clipExportVariantStorageKey({
        projectId: "project-id",
        exportId: "export-id",
        variantId: "variant-id",
        aspectRatio: "9:16",
      }),
    ).toBe("projects/project-id/exports/export-id/variant-id-9x16.mp4");
  }));

  test("hashes share tokens deterministically without retaining the token", bindServiceTestEnvironment(() => {
    const token = "VwSuLaxd0mI6uP7Xa0xbsK_kulNPQruUB6PR6Oa7y_E";
    const hash = hashClipShareToken(token);
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
    expect(hash).not.toContain(token);
    expect(hashClipShareToken(token)).toBe(hash);
    expect(hashClipShareToken(`${token}x`)).not.toBe(hash);
  }));
});

describe("explicit export output", () => {
  const sharp = { sourceSupports4k: true, durationSec: 60 };
  const soft = { sourceSupports4k: false, durationSec: 60 };
  const long = { sourceSupports4k: true, durationSec: MAX_4K_CLIP_SECONDS + 1 };
  const softAndLong = { sourceSupports4k: false, durationSec: MAX_4K_CLIP_SECONDS + 1 };

  test.each([
    ["free", "720p", sharp, "720p", true, "plan_limit"],
    ["free", "1080p", sharp, "720p", true, "plan_limit"],
    ["free", "4k", sharp, "720p", true, "plan_limit"],
    ["creator", "1080p", soft, "1080p", false, null],
    ["creator", "4k", sharp, "1080p", false, "plan_limit"],
    // The plan is named first: a sharper source alone would not help.
    ["creator", "4k", softAndLong, "1080p", false, "plan_limit"],
    ["pro", "4k", sharp, "4k", false, null],
    ["pro", "4k", { sourceSupports4k: true, durationSec: MAX_4K_CLIP_SECONDS }, "4k", false, null],
    // Shown to the person as the limit itself.
    ["pro", "4k", { sourceSupports4k: true, durationSec: MAX_4K_CLIP_SECONDS + 0.04 }, "4k", false, null],
    ["pro", "4k", soft, "1080p", false, "source_resolution"],
    ["pro", "4k", long, "1080p", false, "clip_length"],
    ["pro", "4k", softAndLong, "1080p", false, "source_resolution"],
    // Only 4K depends on the clip.
    ["pro", "720p", softAndLong, "720p", false, null],
    ["business", "1080p", softAndLong, "1080p", false, null],
    ["business", "4k", sharp, "4k", false, null],
  ] as const)("%s asks for %s: %p grants %s", (tier, requested, clip, resolution, watermark, reason) => {
    expect(resolveClipExportOutput(tier, requested, clip)).toEqual({ requested: { resolution: requested }, granted: { resolution, watermark }, reason });
  });
});

describe("Workspace export delivery", () => {
  const scope = { actorUserId: "actor", workspaceId: "workspace" };
  const R2_ENV = {
    R2_ACCOUNT_ID: "account",
    R2_ACCESS_KEY_ID: "access",
    R2_SECRET_ACCESS_KEY: "secret",
    R2_BUCKET: "bucket",
  };
  const previous = { ...process.env };
  beforeEach(bindServiceTestEnvironment(() => {
    Object.assign(process.env, R2_ENV);
  }));
  afterEach(bindServiceTestEnvironment(() => {
    for (const key of Object.keys(R2_ENV)) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }));

  const item = (variants: Array<{ id: string; status: "pending" | "rendering" | "completed" | "failed"; storageKey: string | null }>) => ({
    id: "export-1",
    projectId: "project-1",
    clipId: "clip-1",
    status: "ready" as const,
    progress: 100,
    resolution: "1080p",
    watermark: false,
    createdAt: "2026-10-29T00:00:00.000Z",
    completedAt: null,
    errorCode: null,
    project: { title: "Launch" },
    clip: { title: null, hookText: "Hook" },
    variants: variants.map((variant) => ({ ...variant, aspectRatio: "ratio_9_16" as const, sizeBytes: 10 })),
  });

  test("a page never exposes storage keys and previews only finished files", bindServiceTestEnvironment(async () => {
    const page = await clipExportService.presentWorkspaceExports({
      items: [
        item([
          { id: "done", status: "completed", storageKey: "projects/p/exports/e/done.mp4" },
          { id: "failed", status: "failed", storageKey: null },
          { id: "lost", status: "completed", storageKey: null },
        ]),
      ],
      nextCursor: "next",
    });
    expect(page.nextCursor).toBe("next");
    const [done, failed, lost] = page.items[0]!.variants;
    expect(done).toMatchObject({ id: "done", hasAsset: true });
    // Longer than the longest clip plays.
    expect(new URL(done!.previewUrl!).searchParams.get("X-Amz-Expires")).toBe("3600");
    expect(failed).toMatchObject({ hasAsset: false, previewUrl: null });
    expect(lost).toMatchObject({ hasAsset: false, previewUrl: null });
    expect(JSON.stringify(page)).not.toContain("storageKey");
  }));

  test("a grant is the first finished variant's file, name and expiry, without the subtitles", bindServiceTestEnvironment(async () => {
    const grants = spyOn(clipExportService, "issueDownloadGrants").mockResolvedValue({
      exportId: "export-1",
      projectId: "project-1",
      clipId: "clip-1",
      editorRevision: 3,
      variants: [
        { variantId: "v1", aspectRatio: "9:16", resolution: "720p", watermark: false, fileName: "a.mp4", sizeBytes: 5, downloadUrl: "https://files.example/a", expiresAt: "2026-10-29T00:15:00.000Z" },
        { variantId: "v2", aspectRatio: "1:1", resolution: "720p", watermark: false, fileName: "b.mp4", sizeBytes: 6, downloadUrl: "https://files.example/b", expiresAt: "2026-10-29T00:15:00.000Z" },
      ],
      subtitles: [],
    } as never);
    try {
      const grant = await clipExportService.issueWorkspaceDownloadGrant(scope, "export-1", "v1");
      expect(grants).toHaveBeenCalledWith(scope, "export-1", { variantId: "v1", credentialKind: "session" });
      expect(grant).toEqual({
        exportId: "export-1",
        variantId: "v1",
        fileName: "a.mp4",
        sizeBytes: 5,
        downloadUrl: "https://files.example/a",
        expiresAt: "2026-10-29T00:15:00.000Z",
      });
      await clipExportService.issueWorkspaceDownloadGrant(scope, "export-1");
      expect(grants).toHaveBeenLastCalledWith(scope, "export-1", { credentialKind: "session" });
    } finally {
      grants.mockRestore();
    }
  }));

  test("a Workspace retry resolves the export's project and clip, and a foreign export is not found", bindServiceTestEnvironment(async () => {
    const owned = spyOn(clipExportService, "getWorkspaceOwned");
    const retry = spyOn(clipExportService, "retryFailed").mockResolvedValue({ id: "export-1" } as never);
    try {
      owned.mockResolvedValueOnce({ id: "export-1", projectId: "project-1", clipId: "clip-1" } as never);
      await clipExportService.retryWorkspaceExport(scope, "export-1");
      expect(retry).toHaveBeenCalledWith(scope, "project-1", "clip-1", "export-1");

      owned.mockResolvedValueOnce(null);
      await expect(clipExportService.retryWorkspaceExport(scope, "other")).rejects.toMatchObject({
        code: "export_not_found",
        kind: "missing",
      });
      expect(retry).toHaveBeenCalledTimes(1);
    } finally {
      owned.mockRestore();
      retry.mockRestore();
    }
  }));
});
