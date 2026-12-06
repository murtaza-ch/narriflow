import { describe, expect, spyOn, test } from "bun:test";
import type { BrandActorScope } from "./brand-ownership";
import * as nativeValidationRuntime from "./native-validation-runtime";
import { VisualAssetService } from "./visual-asset.service";

const WORKSPACE = "3a7c1e2d-4b5f-4c6d-8e9f-0a1b2c3d4e5f";
const OWNER = "9b8a7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const scope: BrandActorScope = {
  actorUserId: OWNER, workspaceId: WORKSPACE, workspaceOwnerUserId: OWNER, role: "owner", status: "active", pricingTier: "business", isPersonalWorkspace: false,
};
const ASSET = "f1e2d3c4-b5a6-4978-8a6b-5c4d3e2f1a0b";
const REPLACEMENT = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

/** Records the order of reads and writes inside the delete's transaction. */
function recorded(options: { kits?: Array<{ id: string; editedAt: Date }>; replacementProvenance?: string } = {}) {
  const log: string[] = [];
  const locks: string[][] = [];
  const clipQueries: string[] = [];
  const tx = {
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join("?");
      if (sql.includes("pg_advisory_xact_lock")) {
        log.push("lock owner");
        return [];
      }
      if (sql.includes('"VisualAsset"') && sql.includes("FOR UPDATE")) {
        log.push("lock assets");
        locks.push(values[0] as string[]);
        return [];
      }
      log.push("read clips");
      clipQueries.push(sql);
      return [];
    },
    visualAsset: {
      findFirst: async ({ where }: { where: { id: string } }) => {
        log.push(where.id === ASSET ? "read asset" : "read replacement");
        return where.id === ASSET
          ? { id: ASSET, kind: "image", provenance: "uploaded", profiles: [{ id: "m1", profileId: "p1", profile: { deletedAt: null } }], sceneTemplates: [] }
          : { id: REPLACEMENT, provenance: options.replacementProvenance ?? "uploaded" };
      },
      update: async () => { log.push("mark deleted"); return {}; },
    },
    // The kit check reads the owner's live kits and default; the one editedAt write is logged.
    brandProfile: {
      findMany: async () => options.kits ?? [{ id: "p1", editedAt: new Date(0) }],
      updateMany: async () => { log.push("mark edited"); return { count: 1 }; },
    },
    workspace: { findUnique: async () => ({ defaultBrandProfileId: null }) },
    user: { findUnique: async () => ({ defaultBrandProfileId: null }) },
    brandProfileAsset: {
      findUnique: async () => null,
      update: async () => { log.push("move membership"); return {}; },
      deleteMany: async () => { log.push("remove memberships"); return { count: 1 }; },
    },
  };
  const service = new VisualAssetService();
  Object.assign(service as unknown as Record<string, unknown>, { requirePrisma: () => ({ $transaction: async (run: (client: typeof tx) => Promise<unknown>) => run(tx) }) });
  return { service, log, locks, clipQueries };
}

describe("deleting a library asset", () => {
  test("locks the asset before it reads or moves any membership", async () => {
    const { service, log, locks } = recorded();
    await service.softDelete(scope, ASSET, {});
    expect(log).toEqual(["lock assets", "read asset", "read clips", "remove memberships", "mark deleted"]);
    expect(locks).toEqual([[ASSET]]);
  });

  test("a Project holds the asset until its purge starts, expired or not", async () => {
    const { service, clipQueries } = recorded();
    await service.softDelete(scope, ASSET, {});
    expect(clipQueries).toHaveLength(1);
    expect(clipQueries[0]).toContain('p."purgeStartedAt" IS NULL');
    expect(clipQueries[0]).not.toContain("expiresAt");
  });

  test("locks the replacement too, both in id order", async () => {
    const { service, log, locks } = recorded();
    await service.softDelete(scope, ASSET, { replacementId: REPLACEMENT });
    // The owner lock comes before any asset or kit row.
    expect(log).toEqual(["lock owner", "lock assets", "read asset", "read clips", "read replacement", "lock owner", "move membership", "mark edited", "mark deleted"]);
    expect(locks).toEqual([[REPLACEMENT, ASSET]]);
  });

  test("a replacement that would change a locked kit is refused whole, before any write", async () => {
    // Plan: Pro-sized (2 kits); p1 is the third most recent and not the default.
    const proScope = { ...scope, pricingTier: "pro", isPersonalWorkspace: true };
    const { service, log } = recorded({ kits: [
      { id: "p1", editedAt: new Date(1) }, { id: "p2", editedAt: new Date(3) }, { id: "p3", editedAt: new Date(2) },
    ] });
    await expect(service.softDelete(proScope, ASSET, { replacementId: REPLACEMENT })).rejects.toMatchObject({ code: "brand_kit_locked" });
    expect(log).not.toContain("move membership");
    expect(log).not.toContain("mark edited");
    expect(log).not.toContain("mark deleted");
  });

  test("a replacement that newly selects an upload is refused when the plan has no uploads, never when it is generated", async () => {
    const creator = { ...scope, pricingTier: "creator", isPersonalWorkspace: true };
    const uploaded = recorded();
    await expect(uploaded.service.softDelete(creator, ASSET, { replacementId: REPLACEMENT })).rejects.toMatchObject({ code: "plan_feature_required", details: { feature: "brand.customFonts" } });
    expect(uploaded.log).not.toContain("move membership");
    const generated = recorded({ replacementProvenance: "generated" });
    await generated.service.softDelete(creator, ASSET, { replacementId: REPLACEMENT });
    expect(generated.log).toContain("move membership");
  });

  test("a delete without a replacement takes no owner lock and never writes editedAt", async () => {
    const { service, log } = recorded();
    await service.softDelete({ ...scope, pricingTier: "creator", isPersonalWorkspace: true }, ASSET, {});
    expect(log).not.toContain("lock owner");
    expect(log).not.toContain("mark edited");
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
    await expect(service.assertUploadSelection(creator, { assetIds: [ASSET], fontCount: 0 })).rejects.toMatchObject({ code: "plan_feature_required", details: { feature: "brand.customFonts" } });
    await expect(service.assertUploadSelection(creator, { assetIds: [REPLACEMENT], fontCount: 0 })).resolves.toBeUndefined();
    await expect(service.assertUploadSelection(creator, { assetIds: [], fontCount: 0 })).resolves.toBeUndefined();
    const before = queries.length;
    await expect(service.assertUploadSelection(pro, { assetIds: [ASSET], fontCount: 2 })).resolves.toBeUndefined();
    expect(queries).toHaveLength(before);
  });

  test("a custom font is always an upload", async () => {
    const { service, queries } = withAssets([]);
    await expect(service.assertUploadSelection(creator, { assetIds: [], fontCount: 1 })).rejects.toMatchObject({ code: "plan_feature_required" });
    expect(queries).toEqual([]);
  });
});
