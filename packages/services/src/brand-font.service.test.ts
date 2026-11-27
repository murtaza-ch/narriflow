import { describe, expect, test } from "bun:test";
import type { BrandActorScope } from "./brand-ownership";
import { BrandFontService } from "./brand-font.service";

const WORKSPACE = "3a7c1e2d-4b5f-4c6d-8e9f-0a1b2c3d4e5f";
const OWNER = "9b8a7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const scope: BrandActorScope = {
  actorUserId: OWNER, workspaceId: WORKSPACE, workspaceOwnerUserId: OWNER, role: "owner", status: "active", pricingTier: "business", isPersonalWorkspace: false,
};
const FONT = "f1e2d3c4-b5a6-4978-8a6b-5c4d3e2f1a0b";
const REPLACEMENT = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const face = { name: "Acme", file: "", assName: "Acme", weight: 400, style: "normal", ascent: 1, descent: 0.25, capHeight: 0.75 };

describe("deleting a brand font with a replacement", () => {
  test("locks the profiles that hold it before it moves their memberships", async () => {
    const log: string[] = [];
    const tx = {
      brandFont: {
        findFirst: async ({ where }: { where: { id: string } }) => where.id === FONT ? { id: FONT, profiles: [{ id: "m1" }] } : { id: REPLACEMENT, face },
        update: async () => { log.push("mark deleted"); return {}; },
      },
      sceneTemplate: { findFirst: async () => null },
      brandTemplate: { findFirst: async () => null },
      brandProfile: { updateMany: async () => { log.push("lock profiles"); return { count: 1 }; } },
      brandProfileFont: { updateMany: async () => { log.push("move memberships"); return { count: 1 }; } },
    };
    const service = new BrandFontService();
    Object.assign(service as unknown as Record<string, unknown>, { requirePrisma: () => ({ $transaction: async (run: (client: typeof tx) => Promise<unknown>) => run(tx) }) });
    await service.softDelete(scope, FONT, { replacementId: REPLACEMENT });
    expect(log).toEqual(["lock profiles", "move memberships", "mark deleted"]);
  });
});
