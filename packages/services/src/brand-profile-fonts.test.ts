import { afterEach, describe, expect, spyOn, test } from "bun:test";
import type { BrandActorScope } from "./brand-ownership";
import { BrandProfileService } from "./brand-profile.service";
import * as r2 from "./r2-storage";

const WORKSPACE = "3a7c1e2d-4b5f-4c6d-8e9f-0a1b2c3d4e5f";
const OWNER = "4b8d2f3e-5c6a-4d7e-9f0a-1b2c3d4e5f6a";
const PROFILE = "5c9e3a4f-6d7b-4e8f-8a1b-2c3d4e5f6a7b";
const scope = { actorUserId: OWNER, workspaceId: WORKSPACE, workspaceOwnerUserId: OWNER, role: "owner", status: "active", pricingTier: "pro", isPersonalWorkspace: false } as unknown as BrandActorScope;
const face = { name: "Brand Sans", file: "", assName: "Brand Sans", weight: 700, style: "normal", ascent: 1, descent: 0.25, capHeight: 0.75 };
const font = (id: string, extra: Record<string, unknown> = {}) => ({
  id, family: "Brand Sans", style: "normal", weight: 700, fingerprint: "f".repeat(64), storageKey: `fonts/${id}`, face, deletedAt: null, ...extra,
});

const spies: Array<{ mockRestore(): void }> = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

describe("a kit's fonts alone (the Studio bootstrap's read)", () => {
  test("reads only the font memberships and signs only fonts, never the kit's images", async () => {
    const touched: string[] = [];
    spies.push(spyOn(r2, "headObject").mockImplementation((async (key: string) => { touched.push(key); return {}; }) as never));
    spies.push(spyOn(r2, "presignDownloadUrl").mockImplementation((async ({ key }: { key: string }) => { touched.push(key); return `https://signed.test/${key}`; }) as never));
    const queries: unknown[] = [];
    const service = new BrandProfileService();
    Object.assign(service as unknown as Record<string, unknown>, {
      requirePrisma: () => ({
        brandProfile: {
          findFirst: async (args: { select?: Record<string, unknown> }) => {
            queries.push(args);
            return {
              fonts: [
                { role: "heading", position: 0, font: font("font-live") },
                { role: "body", position: 1, font: font("font-deleted", { deletedAt: new Date() }) },
              ],
            };
          },
        },
      }),
    });

    const fonts = await service.getFonts(scope, PROFILE);

    expect(Object.keys((queries[0] as { select: Record<string, unknown> }).select)).toEqual(["fonts"]);
    expect(fonts).toEqual([
      { id: "font-live", family: "Brand Sans", style: "normal", weight: 700, role: "heading", position: 0, fingerprint: "f".repeat(64), accessUrl: "https://signed.test/fonts/font-live", missing: false },
    ]);
    expect(touched.every((key) => key.startsWith("fonts/"))).toBe(true);
  });

  test("another owner's or a deleted kit is not found", async () => {
    const service = new BrandProfileService();
    Object.assign(service as unknown as Record<string, unknown>, { requirePrisma: () => ({ brandProfile: { findFirst: async () => null } }) });
    await expect(service.getFonts(scope, PROFILE)).rejects.toMatchObject({ code: "brand_profile_not_found" });
  });
});
