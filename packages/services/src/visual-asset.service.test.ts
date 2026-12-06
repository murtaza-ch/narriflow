import { describe, expect, test } from "bun:test";
import type { BrandActorScope } from "./brand-ownership";
import { VisualAssetService } from "./visual-asset.service";

const WORKSPACE = "3a7c1e2d-4b5f-4c6d-8e9f-0a1b2c3d4e5f";
const OWNER = "9b8a7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const scope: BrandActorScope = {
  actorUserId: OWNER, workspaceId: WORKSPACE, workspaceOwnerUserId: OWNER, role: "owner", status: "active", pricingTier: "business", isPersonalWorkspace: false,
};
const ASSET = "f1e2d3c4-b5a6-4978-8a6b-5c4d3e2f1a0b";
const REPLACEMENT = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

/** Records the order of reads and writes inside the delete's transaction. */
function recorded() {
  const log: string[] = [];
  const locks: string[][] = [];
  const clipQueries: string[] = [];
  const tx = {
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join("?");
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
        return where.id === ASSET ? { id: ASSET, kind: "image", provenance: "uploaded", profiles: [{ id: "m1", profileId: "p1" }], sceneTemplates: [] } : { id: REPLACEMENT };
      },
      update: async () => { log.push("mark deleted"); return {}; },
    },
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
    expect(log).toEqual(["lock assets", "read asset", "read clips", "read replacement", "move membership", "mark deleted"]);
    expect(locks).toEqual([[REPLACEMENT, ASSET]]);
  });
});
