import { describe, expect, test } from "bun:test";
import { DEFAULT_CAPTION_PRESET, editorDocumentSchema, type StudioMediaOverlay } from "@narriflow/validators";
import type { BrandActorScope } from "./brand-ownership";
import {
  assertMediaOverlayAssetReferences,
  createMediaOverlayReferences,
  introducedMediaOverlays,
  type MediaOverlayStorage,
} from "./media-overlay-references";

const WORKSPACE = "3a7c1e2d-4b5f-4c6d-8e9f-0a1b2c3d4e5f";
const OWNER = "9b8a7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const scope: BrandActorScope = {
  actorUserId: OWNER, workspaceId: WORKSPACE, workspaceOwnerUserId: OWNER, role: "owner", status: "active", pricingTier: "pro", isPersonalWorkspace: false,
};
const IMAGE = "a1000000-0000-4000-8000-000000000001";
const VIDEO = "a1000000-0000-4000-8000-000000000002";
const GIF = "a1000000-0000-4000-8000-000000000003";
const MISSING = "a1000000-0000-4000-8000-000000000004";
const AUDIO = "b1000000-0000-4000-8000-000000000001";
const fingerprint = "e".repeat(32);

function overlay(index: number, assetId: string, extra: Partial<StudioMediaOverlay> = {}): StudioMediaOverlay {
  return {
    id: `d1000000-0000-4000-8000-00000000000${index}`,
    asset: { kind: "visual_asset", id: assetId, fingerprint },
    startSec: 2, endSec: 6, sourceStartSec: 0, centerXPct: 50, centerYPct: 50, scale: 1, rotationDeg: 0,
    crop: { x: 0, y: 0, width: 1, height: 1 },
    ...extra,
  };
}

const live = (id: string, kind: "image" | "video", durationSec: number | null = null) => ({ id, kind, fingerprint, durationSec });

describe("assertMediaOverlayAssetReferences", () => {
  const assets = [live(IMAGE, "image"), live(VIDEO, "video", 10)];

  test("an image, and a video that is long enough, pass", () => {
    expect(() => assertMediaOverlayAssetReferences([overlay(1, IMAGE), overlay(2, VIDEO, { sourceStartSec: 6 })], assets)).not.toThrow();
    // Exactly at the end, and within the 1 ms slack.
    expect(() => assertMediaOverlayAssetReferences([overlay(2, VIDEO, { sourceStartSec: 6 })], [live(VIDEO, "video", 9.9995)])).not.toThrow();
  });

  test("a video overlay longer than its source is refused, naming it", () => {
    expect(() => assertMediaOverlayAssetReferences([overlay(1, IMAGE), overlay(2, VIDEO, { sourceStartSec: 6.01 })], assets)).toThrow(
      expect.objectContaining({ code: "media_overlay_asset_invalid", kind: "unprocessable", details: { overlayIds: [overlay(2, VIDEO).id] } }),
    );
    expect(() => assertMediaOverlayAssetReferences([overlay(2, VIDEO, { endSec: 20 })], assets)).toThrow(expect.objectContaining({ code: "media_overlay_asset_invalid" }));
    expect(() => assertMediaOverlayAssetReferences([overlay(2, VIDEO)], [live(VIDEO, "video", null)])).toThrow(expect.objectContaining({ code: "media_overlay_asset_invalid" }));
  });

  test("an asset that is not in the live uploads, another fingerprint, or an audio id is refused with that overlay's id", () => {
    for (const bad of [overlay(1, MISSING), overlay(1, AUDIO), { ...overlay(1, IMAGE), asset: { kind: "visual_asset" as const, id: IMAGE, fingerprint: "f".repeat(32) } }]) {
      expect(() => assertMediaOverlayAssetReferences([overlay(2, VIDEO), bad], assets)).toThrow(
        expect.objectContaining({ code: "media_overlay_asset_invalid", details: { overlayIds: [bad.id] } }),
      );
    }
  });
});

describe("assertMediaOverlayReferences", () => {
  function service(rows: Array<ReturnType<typeof live>>) {
    const queries: Array<{ where: Record<string, unknown>; select: unknown }> = [];
    const media = createMediaOverlayReferences({
      prisma: () => ({ visualAsset: { findMany: async (args: (typeof queries)[number]) => { queries.push(args); return rows; } } }) as never,
      storage: { head: async () => null, accessUrl: async () => "" },
    });
    return { media, queries };
  }

  test("loads only uploads of the brand owner (deleted rows included: liveness is the commit guard's), once, and skips the query for no overlays", async () => {
    const { media, queries } = service([live(IMAGE, "image")]);
    await media.assertMediaOverlayReferences(scope, []);
    expect(queries).toEqual([]);
    await media.assertMediaOverlayReferences(scope, [overlay(1, IMAGE), overlay(2, IMAGE, { startSec: 8, endSec: 9 })]);
    expect(queries).toHaveLength(1);
    expect(queries[0]!.where).toEqual({ id: { in: [IMAGE] }, workspaceId: WORKSPACE, provenance: "uploaded" });
  });

  test("a personal Workspace's overlays are checked against its owner's files", async () => {
    const { media, queries } = service([live(IMAGE, "image")]);
    await media.assertMediaOverlayReferences({ ...scope, isPersonalWorkspace: true }, [overlay(1, IMAGE)]);
    expect(queries[0]!.where).toEqual({ id: { in: [IMAGE] }, userId: OWNER, provenance: "uploaded" });
  });

  test("an overlay whose asset the query did not return (other Workspace, generated) is refused", async () => {
    const { media } = service([]);
    await expect(media.assertMediaOverlayReferences(scope, [overlay(1, IMAGE)])).rejects.toMatchObject({ code: "media_overlay_asset_invalid", details: { overlayIds: [overlay(1, IMAGE).id] } });
  });
});

describe("resolveMediaOverlayReferences", () => {
  const row = (id: string, extra: Record<string, unknown> = {}) => ({
    id, title: `file ${id.slice(-1)}`, provenance: "uploaded", kind: "image", storageKey: `k/${id}`, thumbnailStorageKey: `t/${id}`, contentType: "image/png", width: 640, height: 480, durationSec: null, fingerprint, deletedAt: null, ...extra,
  });

  test("returns deleted rows too, with URLs where the object exists and missing where it does not", async () => {
    const rows = [
      row(IMAGE),
      row(GIF, { contentType: "image/gif" }),
      row(VIDEO, { kind: "video", contentType: "video/mp4", durationSec: 8, thumbnailStorageKey: null }),
      row(MISSING),
      row(AUDIO, { deletedAt: new Date() }),
    ];
    const gone = new Set([`k/${MISSING}`]);
    const queries: Array<{ where: Record<string, unknown> }> = [];
    const storage: MediaOverlayStorage = {
      head: async (key) => (gone.has(key) ? null : { contentType: null, sizeBytes: 1 }),
      accessUrl: async (key) => `https://r2.test/${key}`,
    };
    const media = createMediaOverlayReferences({
      prisma: () => ({ visualAsset: { findMany: async (args: { where: Record<string, unknown> }) => { queries.push(args); return rows; } } }) as never,
      storage,
    });
    const resolved = await media.resolveMediaOverlayReferences(scope, [overlay(1, IMAGE), overlay(2, IMAGE, { startSec: 8, endSec: 9 }), overlay(3, GIF), overlay(4, VIDEO), overlay(5, MISSING), overlay(6, AUDIO)]);
    // One query, owner-filtered, with no deletedAt filter.
    expect(queries).toHaveLength(1);
    expect(queries[0]!.where).toEqual({ id: { in: [IMAGE, GIF, VIDEO, MISSING, AUDIO] }, workspaceId: WORKSPACE });
    const byId = new Map(resolved.map((item) => [item.id, item]));
    expect(byId.get(IMAGE)).toEqual({
      id: IMAGE, title: "file 1", provenance: "uploaded", kind: "image", contentType: "image/png", width: 640, height: 480, durationSec: null, fingerprint, animated: false,
      accessUrl: `https://r2.test/k/${IMAGE}`, thumbnailUrl: `https://r2.test/t/${IMAGE}`, deleted: false, missing: false,
    });
    expect(byId.get(GIF)).toMatchObject({ animated: true, missing: false });
    expect(byId.get(VIDEO)).toMatchObject({ kind: "video", durationSec: 8, thumbnailUrl: null, animated: false });
    expect(byId.get(MISSING)).toMatchObject({ accessUrl: null, thumbnailUrl: null, missing: true, deleted: false });
    expect(byId.get(AUDIO)).toMatchObject({ deleted: true, missing: true });
  });

  test("makes no query for no overlays", async () => {
    let queried = false;
    const media = createMediaOverlayReferences({
      prisma: () => ({ visualAsset: { findMany: async () => { queried = true; return []; } } }) as never,
      storage: { head: async () => null, accessUrl: async () => "" },
    });
    await expect(media.resolveMediaOverlayReferences(scope, [])).resolves.toEqual([]);
    expect(queried).toBe(false);
  });
});

describe("introducedMediaOverlays", () => {
  const document = (overlays: StudioMediaOverlay[]) => editorDocumentSchema.parse({
    version: 1, clipStartSec: 10, clipEndSec: 40, captionPreset: DEFAULT_CAPTION_PRESET, transcriptSlice: [], brollUrl: null, deletedRanges: [],
    studioEdits: { mediaOverlays: overlays },
  });

  test("new overlays and kept ones whose file or play range changed are listed; a move, scale, rotation or crop is not", () => {
    const held = document([overlay(1, IMAGE), overlay(2, VIDEO, { startSec: 10, endSec: 12 })]);
    const adjusted = document([
      { ...overlay(1, IMAGE), centerXPct: 10, scale: 1.5, rotationDeg: 30, crop: { x: 0.1, y: 0, width: 0.9, height: 1 } },
      overlay(2, VIDEO, { startSec: 10, endSec: 12 }),
    ]);
    expect(introducedMediaOverlays(held, adjusted)).toEqual([]);
    expect(introducedMediaOverlays(held, document([overlay(1, IMAGE)]))).toEqual([]);
    const changed = document([overlay(1, IMAGE, { endSec: 7 }), overlay(2, GIF, { startSec: 10, endSec: 12 }), overlay(3, VIDEO, { startSec: 20, endSec: 22 })]);
    expect(introducedMediaOverlays(held, changed).map((item) => item.id)).toEqual([overlay(1, IMAGE).id, overlay(2, VIDEO).id, overlay(3, VIDEO).id]);
    expect(introducedMediaOverlays(held, document([overlay(1, IMAGE), overlay(2, VIDEO, { startSec: 10, endSec: 12, sourceStartSec: 1 })])).map((item) => item.id)).toEqual([overlay(2, VIDEO).id]);
  });
});
