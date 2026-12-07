import { describe, expect, spyOn, test } from "bun:test";
import type { BrandActorScope } from "./brand-ownership";
import { assetLibraryDeleteService } from "./asset-library-delete";
import { emptyWorld, fakeDatabase, visualRow, type FakeWorld } from "./asset-library-delete-test-support";
import * as nativeValidationRuntime from "./native-validation-runtime";
import {
  assertMotionGraphicImageAssetReferences,
  assertVisualBrollAssetReferences,
  VisualAssetService,
} from "./visual-asset.service";

const WORKSPACE = "3a7c1e2d-4b5f-4c6d-8e9f-0a1b2c3d4e5f";
const OWNER = "9b8a7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const scope: BrandActorScope = {
  actorUserId: OWNER, workspaceId: WORKSPACE, workspaceOwnerUserId: OWNER, role: "owner", status: "active", pricingTier: "business", isPersonalWorkspace: false,
};
const ASSET = "f1e2d3c4-b5a6-4978-8a6b-5c4d3e2f1a0b";
const REPLACEMENT = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

/** The visual service's deletes run the library rule; these route it to the in-memory Workspace. */
function routed(build: (world: FakeWorld) => void = () => {}) {
  const env = fakeDatabase((() => {
    const world = emptyWorld();
    // Owned by the person too, so the personal-Workspace scopes below select the same rows.
    world.visual.push(visualRow(ASSET, { userId: OWNER }), visualRow(REPLACEMENT, { userId: OWNER }), visualRow(GENERATED, { provenance: "generated", userId: OWNER }));
    world.projects.push({ id: PROJECT, workspaceId: WORKSPACE, purgeStartedAt: null });
    world.profiles.push({ id: "p1", workspaceId: WORKSPACE, userId: OWNER, name: "Kit", deletedAt: null, editedAt: new Date(0) });
    world.assetMemberships.push({ id: "m1", profileId: "p1", assetId: ASSET });
    build(world);
    return world;
  })());
  const inputs: unknown[] = [];
  const spy = spyOn(assetLibraryDeleteService, "deleteMedia").mockImplementation(async (actor, input) => {
    inputs.push(input);
    return env.service.deleteMedia(actor, input);
  });
  return { ...env, inputs, restore: () => spy.mockRestore(), service: new VisualAssetService() };
}

const GENERATED = "5c4d3e2f-1a0b-4978-8a6b-f1e2d3c4b5a6";
const PROJECT = "6d5e4f3a-2b1c-4089-9a7b-0c1d2e3f4a5b";
const fingerprint = "a".repeat(64);
const graphicUsing = (id: string) => ({ motionGraphics: [{ id: "g1", templateId: "big-number-classic", startSec: 0, endSec: 2, images: { logo: { kind: "visual_asset", id, fingerprint } } }] });

describe("deleting a library asset runs the one library rule", () => {
  test("softDelete deletes any provenance the kit lists, with the library lock, scan and 24-hour grace", async () => {
    const env = routed();
    try {
      await env.service.softDelete(scope, ASSET, {});
      expect(env.inputs).toEqual([{ kind: "visual", ids: [ASSET], replacementId: null, provenances: ["uploaded", "generated", "extracted_frame"] }]);
      expect(env.labels()).toEqual(["BEGIN", "library lock", "lock rows", "scan clips", "scan templates", "scan exports", "scan kits", "remove memberships", "mark deleted", "admit cleanup", "COMMIT"]);
      expect(env.world.visual.find((row) => row.id === ASSET)!.deletedAt).not.toBeNull();
      expect(env.obligations).toHaveLength(2);
      // The kit lists generated images too, and its delete has always removed them.
      await env.service.softDelete(scope, GENERATED, {});
      expect(env.world.visual.find((row) => row.id === GENERATED)!.deletedAt).not.toBeNull();
    } finally {
      env.restore();
    }
  });

  test("softDeleteGenerated gets the same rule: a generated image used by a Motion Graphic slot is refused", async () => {
    const env = routed((world) => {
      world.clips.push({ id: "c1", projectId: PROJECT, title: "Stats", updatedAt: new Date(), sceneBlocks: [], studioEdits: graphicUsing(GENERATED) });
    });
    try {
      await expect(env.service.softDeleteGenerated(scope, GENERATED, {})).rejects.toMatchObject({ code: "asset_library_asset_in_use", details: { clips: [{ title: "Stats" }] } });
      expect(env.inputs).toEqual([{ kind: "visual", ids: [GENERATED], replacementId: null, provenances: ["generated"] }]);
      env.world.clips.length = 0;
      env.reset();
      await env.service.softDeleteGenerated(scope, GENERATED, {});
      expect(env.labels().slice(0, 3)).toEqual(["BEGIN", "library lock", "lock rows"]);
      // The fake's clock reads 2026-12-07T12:00Z: the grace is the same 24 hours as an upload's.
      expect(env.obligations.map((obligation) => [obligation.origin, obligation.notBefore])).toEqual([
        ["asset_library_delete", new Date("2026-12-08T12:00:00.000Z")],
        ["asset_library_delete", new Date("2026-12-08T12:00:00.000Z")],
      ]);
      // An upload is never deleted through the generated path.
      await env.service.softDeleteGenerated(scope, ASSET, {});
      expect(env.world.visual.find((row) => row.id === ASSET)!.deletedAt).toBeNull();
    } finally {
      env.restore();
    }
  });

  test("a viewer is refused by both, before any transaction", async () => {
    const env = routed();
    try {
      await expect(env.service.softDelete({ ...scope, role: "viewer" }, ASSET, {})).rejects.toMatchObject({ code: "brand_forbidden" });
      await expect(env.service.softDeleteGenerated({ ...scope, role: "viewer" }, GENERATED, {})).rejects.toMatchObject({ code: "brand_forbidden" });
      expect(env.transactions).toEqual([]);
    } finally {
      env.restore();
    }
  });

  test("a replacement moves the memberships after the library lock and the owner lock", async () => {
    const env = routed();
    try {
      await env.service.softDelete(scope, ASSET, { replacementId: REPLACEMENT });
      expect(env.labels().slice(0, 4)).toEqual(["BEGIN", "library lock", "owner lock", "lock rows"]);
      expect(env.labels()).toContain("mark edited");
      expect(env.world.assetMemberships).toEqual([{ id: "m1", profileId: "p1", assetId: REPLACEMENT }]);
    } finally {
      env.restore();
    }
  });

  test("a replacement that would change a locked kit is refused whole, before any write", async () => {
    // Plan: Pro-sized (2 kits); p1 is the third most recent and not the default.
    const env = routed((world) => {
      world.profiles[0]!.editedAt = new Date(1);
      world.profiles.push(
        { id: "p2", workspaceId: WORKSPACE, name: "Two", deletedAt: null, editedAt: new Date(3) },
        { id: "p3", workspaceId: WORKSPACE, name: "Three", deletedAt: null, editedAt: new Date(2) },
      );
    });
    try {
      await expect(env.service.softDelete({ ...scope, pricingTier: "pro", isPersonalWorkspace: true }, ASSET, { replacementId: REPLACEMENT })).rejects.toMatchObject({ code: "brand_kit_locked" });
      expect(env.labels()).not.toContain("move membership");
      expect(env.labels()).not.toContain("mark deleted");
      expect(env.world.visual.find((row) => row.id === ASSET)!.deletedAt).toBeNull();
    } finally {
      env.restore();
    }
  });

  test("a replacement that newly selects an upload is refused when the plan has no uploads; a plain delete is not", async () => {
    const env = routed();
    try {
      const creator = { ...scope, pricingTier: "creator", isPersonalWorkspace: true };
      await expect(env.service.softDelete(creator, ASSET, { replacementId: REPLACEMENT })).rejects.toMatchObject({ code: "plan_feature_required", details: { feature: "brand.customFonts" } });
      expect(env.labels()).not.toContain("move membership");
      await env.service.softDelete(creator, ASSET, {});
      expect(env.world.visual.find((row) => row.id === ASSET)!.deletedAt).not.toBeNull();
      expect(env.labels()).not.toContain("mark edited");
    } finally {
      env.restore();
    }
  });
});

describe("uploaded images and video need the upload entitlement", () => {
  const creator: BrandActorScope = { ...scope, pricingTier: "creator", isPersonalWorkspace: true };
  const pro: BrandActorScope = { ...scope, pricingTier: "pro", isPersonalWorkspace: true };
  const upload = { contentType: "image/png" as const, sizeBytes: 1024 };

  function withAssets(rows: Array<{ id: string; provenance: string }>) {
    const queries: unknown[] = [];
    const service = new VisualAssetService();
    Object.assign(service as unknown as Record<string, unknown>, { requirePrisma: () => ({ visualAsset: { findFirst: async (args: { where: { id: { in: string[] } } }) => {
      queries.push(args);
      return rows.find((row) => row.provenance === "uploaded" && args.where.id.in.includes(row.id)) ?? null;
    } } }) });
    return { service, queries };
  }

  // The finalize does not gate itself: native validation checks the entitlement after it resolves a replay (native-validation.test.ts).
  test("the presign is refused on a plan without uploads, before storage", async () => {
    const service = new VisualAssetService({ presign: async () => "https://upload.test", head: async () => null, accessUrl: async () => "" });
    await expect(service.presignUpload(creator, upload)).rejects.toMatchObject({ code: "plan_feature_required", details: { feature: "brand.customFonts" } });
    await expect(service.presignUpload({ ...creator, pricingTier: "free" }, upload)).rejects.toMatchObject({ code: "plan_feature_required" });
  });

  test("the finalize leaves the entitlement to native validation, which checks it after replay, so a retry survives a downgrade", async () => {
    const admitted: string[] = [];
    const runtime = spyOn(nativeValidationRuntime, "getNativeValidationService").mockReturnValue({ admit: async (_scope: unknown, input: { kind: string }) => { admitted.push(input.kind); return { replayed: true }; } } as never);
    try {
      const service = new VisualAssetService({ presign: async () => "https://upload.test", head: async () => null, accessUrl: async () => "" });
      const key = `visual-assets/${scope.workspaceOwnerUserId}/a.png`;
      await expect(service.finalizeUpload(creator, { key, ...upload, fingerprint: "a".repeat(64), title: "Hero", provenance: "uploaded" })).resolves.toEqual({ replayed: true });
      expect(admitted).toEqual(["visual"]);
      await expect(service.finalizeUpload({ ...creator, role: "viewer" }, { key, ...upload, fingerprint: "a".repeat(64), title: "Hero", provenance: "uploaded" })).rejects.toMatchObject({ code: "brand_forbidden" });
    } finally {
      runtime.mockRestore();
    }
  });

  test("selecting an uploaded asset is refused on a plan without uploads; a generated one, and a plan with uploads, pass", async () => {
    const { service, queries } = withAssets([{ id: ASSET, provenance: "uploaded" }, { id: REPLACEMENT, provenance: "generated" }]);
    await expect(service.assertUploadSelection(creator, { assetIds: [ASSET], audioIds: [], fontCount: 0 })).rejects.toMatchObject({ code: "plan_feature_required", details: { feature: "brand.customFonts" } });
    await expect(service.assertUploadSelection(creator, { assetIds: [REPLACEMENT], audioIds: [], fontCount: 0 })).resolves.toBeUndefined();
    await expect(service.assertUploadSelection(creator, { assetIds: [], audioIds: [], fontCount: 0 })).resolves.toBeUndefined();
    const before = queries.length;
    await expect(service.assertUploadSelection(pro, { assetIds: [ASSET], audioIds: [], fontCount: 2 })).resolves.toBeUndefined();
    expect(queries).toHaveLength(before);
  });

  test("a custom font is always an upload", async () => {
    const { service, queries } = withAssets([]);
    await expect(service.assertUploadSelection(creator, { assetIds: [], audioIds: [], fontCount: 1 })).rejects.toMatchObject({ code: "plan_feature_required" });
    expect(queries).toEqual([]);
  });
});

describe("user audio needs the upload entitlement", () => {
  const creator: BrandActorScope = { ...scope, pricingTier: "creator", isPersonalWorkspace: true };
  const pro: BrandActorScope = { ...scope, pricingTier: "pro", isPersonalWorkspace: true };
  const free: BrandActorScope = { ...scope, pricingTier: "free", isPersonalWorkspace: true };
  const USER_TRACK = "50000000-0000-4000-8000-000000000001";
  const CURATED_TRACK = "50000000-0000-4000-8000-000000000002";
  const FOREIGN_TRACK = "50000000-0000-4000-8000-000000000003";

  /** AudioAsset rows by id: `workspaceId` and `userId` as the table holds them (curated rows have no owner). */
  function withAudio() {
    const queries: Array<{ where: { id: { in: string[] }; workspaceId: string; userId: { not: null } } }> = [];
    const rows = [
      { id: USER_TRACK, workspaceId: WORKSPACE, userId: OWNER },
      { id: CURATED_TRACK, workspaceId: null, userId: null },
      { id: FOREIGN_TRACK, workspaceId: "someone-else", userId: "someone-else" },
    ];
    const service = new VisualAssetService();
    Object.assign(service as unknown as Record<string, unknown>, { requirePrisma: () => ({ audioAsset: { findFirst: async (args: (typeof queries)[number]) => {
      queries.push(args);
      return rows.find((row) => args.where.id.in.includes(row.id) && row.workspaceId === args.where.workspaceId && row.userId !== null) ?? null;
    } } }) });
    return { service, queries };
  }
  const select = (audioIds: string[]) => ({ assetIds: [], audioIds, fontCount: 0 });

  test("Creator and Free are refused a user-uploaded track; curated music and a plan with uploads pass", async () => {
    const { service } = withAudio();
    for (const plan of [creator, free]) {
      await expect(service.assertUploadSelection(plan, select([USER_TRACK]))).rejects.toMatchObject({ code: "plan_feature_required", details: { feature: "brand.customFonts" } });
      await expect(service.assertUploadSelection(plan, select([CURATED_TRACK]))).resolves.toBeUndefined();
      await expect(service.assertUploadSelection(plan, select([]))).resolves.toBeUndefined();
    }
    await expect(service.assertUploadSelection(pro, select([USER_TRACK]))).resolves.toBeUndefined();
  });

  test("audio of another Workspace is not gated here: the library guard refuses it as missing", async () => {
    const { service } = withAudio();
    await expect(service.assertUploadSelection(creator, select([FOREIGN_TRACK]))).resolves.toBeUndefined();
  });

  test("the lookup is one query over the Workspace's own user audio, and none on a plan with uploads", async () => {
    const { service, queries } = withAudio();
    await service.assertUploadSelection(pro, select([USER_TRACK]));
    expect(queries).toEqual([]);
    await expect(service.assertUploadSelection(creator, select([USER_TRACK, CURATED_TRACK]))).rejects.toBeDefined();
    expect(queries).toHaveLength(1);
    expect(queries[0]!.where).toEqual({ id: { in: [USER_TRACK, CURATED_TRACK] }, workspaceId: WORKSPACE, userId: { not: null } });
  });
});

describe("animated images cannot be drawn as B-roll or in a graphic image slot", () => {
  const assetId = "70000000-0000-4000-8000-000000000001";
  const reference = { kind: "visual_asset" as const, id: assetId, fingerprint: "a".repeat(64) };
  const placement = { id: "80000000-0000-4000-8000-000000000001", asset: reference, startSec: 1, endSec: 3, fit: "cover" as const };
  const graphics = [{ id: "g1", images: { avatar: reference } }];
  const still = { id: assetId, kind: "image" as const, fingerprint: "a".repeat(64), durationSec: null, contentType: "image/png" };
  const gif = { ...still, contentType: "image/gif" };

  test("a stored GIF is refused through the existing code, naming the placement or graphic", () => {
    expect(() => assertVisualBrollAssetReferences([placement], [still])).not.toThrow();
    expect(() => assertVisualBrollAssetReferences([placement], [gif])).toThrow(
      expect.objectContaining({ code: "visual_broll_asset_invalid", details: { placementIds: [placement.id] } }),
    );
    expect(() => assertMotionGraphicImageAssetReferences(graphics, [still])).not.toThrow();
    expect(() => assertMotionGraphicImageAssetReferences(graphics, [gif])).toThrow(
      expect.objectContaining({ code: "motion_graphic_image_invalid", details: { graphicIds: ["g1"] } }),
    );
  });

  test("other image types, and a record without a content type, are not animated", () => {
    for (const contentType of ["image/jpeg", "image/webp", "image/png"]) {
      expect(() => assertVisualBrollAssetReferences([placement], [{ ...still, contentType }])).not.toThrow();
    }
    const { contentType: _omitted, ...bare } = still;
    expect(() => assertVisualBrollAssetReferences([placement], [bare])).not.toThrow();
  });

  test("the services select the content type, so the check sees it", async () => {
    const selects: unknown[] = [];
    const service = new VisualAssetService();
    Object.assign(service as unknown as Record<string, unknown>, { requirePrisma: () => ({ visualAsset: { findMany: async (args: { select: unknown }) => { selects.push(args.select); return [gif]; } } }) });
    await expect(service.assertVisualBrollReferences(scope, [placement])).rejects.toMatchObject({ code: "visual_broll_asset_invalid" });
    await expect(service.assertMotionGraphicImageReferences(scope, graphics)).rejects.toMatchObject({ code: "motion_graphic_image_invalid" });
    expect(selects).toEqual([expect.objectContaining({ contentType: true }), expect.objectContaining({ contentType: true })]);
  });

  test("shape only: a deleted row passes (the commit guard decides liveness), a foreign or missing one and a GIF do not", async () => {
    const wheres: Array<Record<string, unknown>> = [];
    let rows: Array<typeof still> = [still];
    const service = new VisualAssetService();
    Object.assign(service as unknown as Record<string, unknown>, { requirePrisma: () => ({ visualAsset: { findMany: async (args: { where: Record<string, unknown> }) => { wheres.push(args.where); return rows; } } }) });
    // The service selects deleted rows too: it never filters on deletedAt, so a kept deleted file is not refused here.
    await expect(service.assertVisualBrollReferences(scope, [placement])).resolves.toBeUndefined();
    await expect(service.assertMotionGraphicImageReferences(scope, graphics)).resolves.toBeUndefined();
    expect(wheres.every((where) => !("deletedAt" in where))).toBe(true);
    rows = [];
    await expect(service.assertVisualBrollReferences(scope, [placement])).rejects.toMatchObject({ code: "visual_broll_asset_invalid" });
    await expect(service.assertMotionGraphicImageReferences(scope, graphics)).rejects.toMatchObject({ code: "motion_graphic_image_invalid" });
    rows = [gif];
    await expect(service.assertVisualBrollReferences(scope, [placement])).rejects.toMatchObject({ code: "visual_broll_asset_invalid" });
  });
});

describe("Studio reads: the active list and the retained references", () => {
  const UPLOAD = "7a000000-0000-4000-8000-000000000001";
  const DELETED = "7a000000-0000-4000-8000-000000000002";
  const record = (id: string, extra: Record<string, unknown> = {}) => ({
    id, workspaceId: WORKSPACE, userId: OWNER, title: `file ${id.slice(-1)}`, kind: "image", contentType: "image/png", sizeBytes: 10n, width: 640, height: 360,
    durationSec: null, fingerprint, provenance: "uploaded", storageKey: `k/${id}`, thumbnailStorageKey: `t/${id}`, deletedAt: null, createdAt: new Date(0), ...extra,
  });
  function service(rows: Array<ReturnType<typeof record>>) {
    const queries: Array<{ where: Record<string, unknown> }> = [];
    const signed: string[] = [];
    const heads: string[] = [];
    const visual = new VisualAssetService({
      presign: async () => "",
      head: async (key) => { heads.push(key); return { contentType: null, sizeBytes: 1 }; },
      accessUrl: async (key) => { signed.push(key); return `https://r2.test/${key}`; },
    });
    Object.assign(visual as unknown as Record<string, unknown>, {
      requirePrisma: () => ({ visualAsset: { findMany: async (args: { where: Record<string, unknown> }) => { queries.push(args); return rows; } } }),
    });
    return { visual, queries, signed, heads };
  }

  test("a provenance filter narrows the query itself; no filter keeps every live row (the Brand page)", async () => {
    const env = service([record(GENERATED, { provenance: "generated", thumbnailStorageKey: null })]);
    const rows = await env.visual.list(scope, { provenance: ["generated", "extracted_frame"] });
    expect(env.queries[0]!.where).toEqual({ workspaceId: WORKSPACE, deletedAt: null, provenance: { in: ["generated", "extracted_frame"] } });
    expect(rows[0]).toMatchObject({ id: GENERATED, accessUrl: `https://r2.test/k/${GENERATED}`, thumbnailUrl: null });
    await env.visual.list(scope);
    expect(env.queries[1]!.where).toEqual({ workspaceId: WORKSPACE, deletedAt: null });
    expect(env.heads).toEqual([]);
  });

  test("a retained live file is insertable and a deleted one is not; both carry sizes, URL and thumbnail", async () => {
    const env = service([record(UPLOAD), record(DELETED, { deletedAt: new Date() })]);
    const placements = [UPLOAD, DELETED].map((id, index) => ({ id: `80000000-0000-4000-8000-00000000000${index}`, asset: { kind: "visual_asset" as const, id, fingerprint }, startSec: 0, endSec: 1, fit: "cover" as const }));
    const rows = await env.visual.resolveVisualBrollReferences(scope, placements);
    const byId = new Map(rows.map((row) => [row.id, row]));
    expect(byId.get(UPLOAD)).toMatchObject({ insertable: true, missing: false, width: 640, height: 360, provenance: "uploaded", thumbnailUrl: `https://r2.test/t/${UPLOAD}` });
    expect(byId.get(DELETED)).toMatchObject({ insertable: false, width: 640, height: 360 });
    // Owner-scoped, deleted rows included, only the ids asked for.
    expect(env.queries[0]!.where).toEqual({ id: { in: [UPLOAD, DELETED] }, workspaceId: WORKSPACE });
    expect(env.heads.sort()).toEqual([`k/${UPLOAD}`, `k/${DELETED}`]);
  });

  test("a retained file whose object is gone is missing, with no thumbnail", async () => {
    const gone = new VisualAssetService({ presign: async () => "", head: async () => null, accessUrl: async (key) => `https://r2.test/${key}` });
    Object.assign(gone as unknown as Record<string, unknown>, { requirePrisma: () => ({ visualAsset: { findMany: async () => [record(UPLOAD)] } }) });
    const [row] = await gone.resolveMotionGraphicImageReferences(scope, [{ images: { logo: { kind: "visual_asset", id: UPLOAD, fingerprint } } }]);
    expect(row).toMatchObject({ accessUrl: null, thumbnailUrl: null, missing: true, insertable: true });
  });
});
