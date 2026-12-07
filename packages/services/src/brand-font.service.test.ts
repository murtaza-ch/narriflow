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

function recordedDelete(options: { kits?: Array<{ id: string; editedAt: Date }>; sceneTemplates?: Array<{ id: string; name: string; profileId: string }>; brandTemplates?: Array<{ id: string; name: string; profileId: string | null }> } = {}) {
  const log: string[] = [];
  /** The `where` of each membership-touching write, by step. */
  const wheres: Record<string, unknown> = {};
  const tx = {
    $queryRaw: async () => { log.push("lock owner"); return []; },
    brandFont: {
      findFirst: async ({ where }: { where: { id: string } }) => where.id === FONT ? { id: FONT, profiles: [{ id: "m1", profileId: "p1" }] } : { id: REPLACEMENT, face },
      update: async () => { log.push("mark deleted"); return {}; },
    },
    sceneTemplate: { findMany: async () => options.sceneTemplates ?? [] },
    brandTemplate: { findMany: async () => (options.brandTemplates ?? []).map((template) => ({ id: template.id, name: template.name, profileMembership: template.profileId ? { profileId: template.profileId } : null })) },
    // The kit check reads the owner's live kits and default.
    workspace: { findUnique: async () => ({ defaultBrandProfileId: null }) },
    user: { findUnique: async () => ({ defaultBrandProfileId: null }) },
    brandProfile: {
      findMany: async () => options.kits ?? [{ id: "p1", editedAt: new Date(0) }],
      updateMany: async ({ where, data }: { where: unknown; data: Record<string, unknown> }) => {
        const step = "editedAt" in data ? "mark edited" : "lock profiles";
        log.push(step);
        wheres[step] = where;
        return { count: 1 };
      },
    },
    brandProfileFont: {
      updateMany: async ({ where }: { where: unknown }) => { log.push("move memberships"); wheres["move memberships"] = where; return { count: 1 }; },
      deleteMany: async ({ where }: { where: unknown }) => { log.push("remove memberships"); wheres["remove memberships"] = where; return { count: 1 }; },
    },
  };
  const service = new BrandFontService();
  Object.assign(service as unknown as Record<string, unknown>, { requirePrisma: () => ({ $transaction: async (run: (client: typeof tx) => Promise<unknown>) => run(tx) }) });
  return { service, log, wheres };
}

describe("deleting a brand font with a replacement", () => {
  test("takes the owner lock, then locks the profiles that hold it before it moves their memberships", async () => {
    const { service, log } = recordedDelete();
    await service.softDelete(scope, FONT, { replacementId: REPLACEMENT });
    expect(log).toEqual(["lock owner", "lock owner", "lock profiles", "move memberships", "mark edited", "mark deleted"]);
  });

  test("is refused whole when a kit holding the font is locked, before any write", async () => {
    // Pro-sized plan (2 kits): p1 is the oldest of three and not the default.
    const { service, log } = recordedDelete({ kits: [
      { id: "p1", editedAt: new Date(1) }, { id: "p2", editedAt: new Date(3) }, { id: "p3", editedAt: new Date(2) },
    ] });
    await expect(service.softDelete({ ...scope, pricingTier: "pro", isPersonalWorkspace: true }, FONT, { replacementId: REPLACEMENT }))
      .rejects.toMatchObject({ code: "brand_kit_locked" });
    expect(log).not.toContain("lock profiles");
    expect(log).not.toContain("move memberships");
    expect(log).not.toContain("mark deleted");
  });

  test("a plan without uploads cannot select the replacement font for a kit", async () => {
    const { service, log } = recordedDelete();
    await expect(service.softDelete({ ...scope, pricingTier: "creator", isPersonalWorkspace: true }, FONT, { replacementId: REPLACEMENT }))
      .rejects.toMatchObject({ code: "plan_feature_required", details: { feature: "brand.customFonts" } });
    expect(log).not.toContain("move memberships");
  });
});

describe("font usage and the template refusal", () => {
  test("a Scene Template or Brand Template use refuses the delete, naming the templates, with or without a replacement", async () => {
    for (const input of [{}, { replacementId: REPLACEMENT }]) {
      const { service, log } = recordedDelete({
        sceneTemplates: [{ id: "s1", name: "Hero intro", profileId: "p1" }],
        brandTemplates: [{ id: "b1", name: "Launch captions", profileId: "p1" }, { id: "b2", name: "Title card", profileId: null }],
      });
      const error = await service.softDelete(scope, FONT, input).catch((caught: unknown) => caught);
      expect(error).toMatchObject({
        code: "brand_font_in_use",
        kind: "conflict",
        message: "This font is used by a template. Change the font there first.",
        details: {
          sceneTemplates: [{ id: "s1", name: "Hero intro", brandKitId: "p1" }],
          brandTemplates: [{ id: "b1", name: "Launch captions", brandKitId: "p1" }, { id: "b2", name: "Title card", brandKitId: null }],
        },
      });
      expect(log).not.toContain("move memberships");
      expect(log).not.toContain("mark deleted");
    }
    const brandOnly = recordedDelete({ brandTemplates: [{ id: "b1", name: "Launch captions", profileId: "p1" }] });
    await expect(brandOnly.service.softDelete(scope, FONT, {})).rejects.toMatchObject({ details: { sceneTemplates: [], brandTemplates: [{ id: "b1", name: "Launch captions", brandKitId: "p1" }] } });
  });

  test("a kit use without a replacement removes the font from the kit (it falls back to the default font); with one, the memberships move", async () => {
    const plain = recordedDelete();
    await plain.service.softDelete(scope, FONT, {});
    expect(plain.log).toEqual(["lock owner", "lock profiles", "remove memberships", "mark deleted"]);
    const replaced = recordedDelete();
    await replaced.service.softDelete(scope, FONT, { replacementId: REPLACEMENT });
    expect(replaced.log).toEqual(["lock owner", "lock owner", "lock profiles", "move memberships", "mark edited", "mark deleted"]);
  });

  test("only the live kits are written: a deleted kit that also held the font keeps its revision and its membership", async () => {
    // The font read lists live memberships only (here p1); a soft-deleted kit's membership is not among them.
    const plain = recordedDelete();
    await plain.service.softDelete(scope, FONT, {});
    expect(plain.wheres["lock profiles"]).toEqual({ id: { in: ["p1"] } });
    expect(plain.wheres["remove memberships"]).toEqual({ fontId: FONT, profileId: { in: ["p1"] } });
    const replaced = recordedDelete();
    await replaced.service.softDelete(scope, FONT, { replacementId: REPLACEMENT });
    expect(replaced.wheres["lock profiles"]).toEqual({ id: { in: ["p1"] } });
    expect(replaced.wheres["move memberships"]).toEqual({ fontId: FONT, profileId: { in: ["p1"] } });
  });

  test("removing the font is allowed from a locked kit (cleanup), and marks no kit edited", async () => {
    // Pro-sized plan (2 kits): p1 is the oldest of three and not the default, so it is locked.
    const locked = recordedDelete({ kits: [
      { id: "p1", editedAt: new Date(1) }, { id: "p2", editedAt: new Date(3) }, { id: "p3", editedAt: new Date(2) },
    ] });
    await locked.service.softDelete({ ...scope, pricingTier: "pro", isPersonalWorkspace: true }, FONT, {});
    expect(locked.log).toEqual(["lock owner", "lock profiles", "remove memberships", "mark deleted"]);
  });

  test("fontUsage names the kits, Scene Templates and Brand Templates that use the font", async () => {
    const wheres: Record<string, unknown> = {};
    const prisma = {
      brandProfile: { findMany: async (args: { where: unknown }) => { wheres.brandProfile = args.where; return [{ id: "k1", name: "Launch kit" }]; } },
      sceneTemplate: { findMany: async (args: { where: unknown }) => { wheres.sceneTemplate = args.where; return [{ id: "s1", name: "Hero intro", profileId: "k1" }]; } },
      brandTemplate: { findMany: async (args: { where: unknown }) => { wheres.brandTemplate = args.where; return [{ id: "b1", name: "Launch captions", profileMembership: { profileId: "k1" } }]; } },
    };
    const service = new BrandFontService();
    Object.assign(service as unknown as Record<string, unknown>, { requirePrisma: () => prisma });
    expect(await service.fontUsage(scope, FONT)).toEqual({
      brandKits: [{ id: "k1", name: "Launch kit" }],
      sceneTemplates: [{ id: "s1", name: "Hero intro", brandKitId: "k1" }],
      brandTemplates: [{ id: "b1", name: "Launch captions", brandKitId: "k1" }],
    });
    expect(wheres.brandProfile).toEqual({ workspaceId: WORKSPACE, deletedAt: null, fonts: { some: { fontId: FONT } } });
    expect(wheres.sceneTemplate).toEqual({ deletedAt: null, profile: { workspaceId: WORKSPACE, deletedAt: null }, definition: { path: ["content", "fontAsset", "id"], equals: FONT } });
    expect(wheres.brandTemplate).toEqual({
      deletedAt: null,
      workspaceId: WORKSPACE,
      OR: [{ captionPreset: { path: ["fontAsset", "id"], equals: FONT } }, { title: { path: ["style", "fontAsset", "id"], equals: FONT } }],
    });
  });
});

describe("font uploads go through the Asset Library", () => {
  test("the font service has no presign or finalize, and its storage only reads and signs", () => {
    const service = new BrandFontService() as unknown as Record<string, unknown> & { storage: Record<string, unknown> };
    expect(service.presignUpload).toBeUndefined();
    expect(service.finalizeUpload).toBeUndefined();
    expect(Object.keys(service.storage).sort()).toEqual(["headObject", "presignDownloadUrl"]);
  });
});

describe("the font list", () => {
  const fontRow = (id: string) => ({ id, family: "Acme", style: "normal", weight: 400, format: "ttf", sizeBytes: 10n, fingerprint: "a".repeat(64), storageKey: `fonts/${id}`, face, deletedAt: null, createdAt: new Date(0) });
  function listed(rows: Array<ReturnType<typeof fontRow>>) {
    const heads: string[] = [];
    const signed: string[] = [];
    const service = new BrandFontService({
      headObject: (async (key: string) => { heads.push(key); return { contentType: null, sizeBytes: 1 }; }) as never,
      presignDownloadUrl: (async ({ key }: { key: string }) => { signed.push(key); return `https://r2.test/${key}`; }) as never,
    });
    Object.assign(service as unknown as Record<string, unknown>, { requirePrisma: () => ({ brandFont: { findMany: async () => rows } }) });
    return { service, heads, signed };
  }

  test("signs each font without a HEAD and reports it present", async () => {
    const env = listed([fontRow(FONT), fontRow(REPLACEMENT)]);
    const fonts = await env.service.list(scope);
    expect(env.heads).toEqual([]);
    expect(env.signed).toEqual([`fonts/${FONT}`, `fonts/${REPLACEMENT}`]);
    expect(fonts.map((font) => [font.id, font.accessUrl, font.missing])).toEqual([
      [FONT, `https://r2.test/fonts/${FONT}`, false],
      [REPLACEMENT, `https://r2.test/fonts/${REPLACEMENT}`, false],
    ]);
  });

  test("retained references still check the object, since they are bounded by one document", async () => {
    const env = listed([fontRow(FONT)]);
    const [font] = await env.service.resolveReferences(scope, [{ id: FONT, fingerprint: "a".repeat(64) }]);
    expect(env.heads).toEqual([`fonts/${FONT}`]);
    expect(font).toMatchObject({ id: FONT, missing: false });
  });
});
