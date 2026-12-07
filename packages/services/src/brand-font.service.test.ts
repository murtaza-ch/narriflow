import { describe, expect, spyOn, test } from "bun:test";
import type { BrandActorScope } from "./brand-ownership";
import { BrandFontService } from "./brand-font.service";
import * as nativeValidationRuntime from "./native-validation-runtime";

const WORKSPACE = "3a7c1e2d-4b5f-4c6d-8e9f-0a1b2c3d4e5f";
const OWNER = "9b8a7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const scope: BrandActorScope = {
  actorUserId: OWNER, workspaceId: WORKSPACE, workspaceOwnerUserId: OWNER, role: "owner", status: "active", pricingTier: "business", isPersonalWorkspace: false,
};
const FONT = "f1e2d3c4-b5a6-4978-8a6b-5c4d3e2f1a0b";
const REPLACEMENT = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const face = { name: "Acme", file: "", assName: "Acme", weight: 400, style: "normal", ascent: 1, descent: 0.25, capHeight: 0.75 };

function recordedDelete(options: { kits?: Array<{ id: string; editedAt: Date }>; sceneTemplates?: string[]; brandTemplates?: string[] } = {}) {
  const log: string[] = [];
  const tx = {
    $queryRaw: async () => { log.push("lock owner"); return []; },
    brandFont: {
      findFirst: async ({ where }: { where: { id: string } }) => where.id === FONT ? { id: FONT, profiles: [{ id: "m1", profileId: "p1" }] } : { id: REPLACEMENT, face },
      update: async () => { log.push("mark deleted"); return {}; },
    },
    sceneTemplate: { findMany: async () => (options.sceneTemplates ?? []).map((name) => ({ name })) },
    brandTemplate: { findMany: async () => (options.brandTemplates ?? []).map((name) => ({ name })) },
    // The kit check reads the owner's live kits and default.
    workspace: { findUnique: async () => ({ defaultBrandProfileId: null }) },
    user: { findUnique: async () => ({ defaultBrandProfileId: null }) },
    brandProfile: {
      findMany: async () => options.kits ?? [{ id: "p1", editedAt: new Date(0) }],
      updateMany: async ({ data }: { data: Record<string, unknown> }) => { log.push("editedAt" in data ? "mark edited" : "lock profiles"); return { count: 1 }; },
    },
    brandProfileFont: { updateMany: async () => { log.push("move memberships"); return { count: 1 }; } },
  };
  const service = new BrandFontService();
  Object.assign(service as unknown as Record<string, unknown>, { requirePrisma: () => ({ $transaction: async (run: (client: typeof tx) => Promise<unknown>) => run(tx) }) });
  return { service, log };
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
      const { service, log } = recordedDelete({ sceneTemplates: ["Hero intro"], brandTemplates: ["Launch captions", "Title card"] });
      const error = await service.softDelete(scope, FONT, input).catch((caught: unknown) => caught);
      expect(error).toMatchObject({
        code: "brand_font_in_use",
        kind: "conflict",
        message: "This font is used by a template. Change the font there first.",
        details: { sceneTemplates: ["Hero intro"], brandTemplates: ["Launch captions", "Title card"] },
      });
      expect(log).not.toContain("move memberships");
      expect(log).not.toContain("mark deleted");
    }
    const brandOnly = recordedDelete({ brandTemplates: ["Launch captions"] });
    await expect(brandOnly.service.softDelete(scope, FONT, {})).rejects.toMatchObject({ details: { sceneTemplates: [], brandTemplates: ["Launch captions"] } });
  });

  test("a kit use without a replacement is still refused as before; with one, the memberships move", async () => {
    const plain = recordedDelete();
    await expect(plain.service.softDelete(scope, FONT, {})).rejects.toMatchObject({ code: "brand_font_in_use" });
    const replaced = recordedDelete();
    await replaced.service.softDelete(scope, FONT, { replacementId: REPLACEMENT });
    expect(replaced.log).toContain("move memberships");
  });

  test("fontUsage names the kits, Scene Templates and Brand Templates that use the font", async () => {
    const wheres: Record<string, unknown> = {};
    const prisma = {
      brandProfile: { findMany: async (args: { where: unknown }) => { wheres.brandProfile = args.where; return [{ name: "Launch kit" }]; } },
      sceneTemplate: { findMany: async (args: { where: unknown }) => { wheres.sceneTemplate = args.where; return [{ name: "Hero intro" }]; } },
      brandTemplate: { findMany: async (args: { where: unknown }) => { wheres.brandTemplate = args.where; return [{ name: "Launch captions" }]; } },
    };
    const service = new BrandFontService();
    Object.assign(service as unknown as Record<string, unknown>, { requirePrisma: () => prisma });
    expect(await service.fontUsage(scope, FONT)).toEqual({ brandKits: ["Launch kit"], sceneTemplates: ["Hero intro"], brandTemplates: ["Launch captions"] });
    expect(wheres.brandProfile).toEqual({ workspaceId: WORKSPACE, deletedAt: null, fonts: { some: { fontId: FONT } } });
    expect(wheres.sceneTemplate).toEqual({ deletedAt: null, profile: { workspaceId: WORKSPACE, deletedAt: null }, definition: { path: ["content", "fontAsset", "id"], equals: FONT } });
    expect(wheres.brandTemplate).toEqual({
      deletedAt: null,
      workspaceId: WORKSPACE,
      OR: [{ captionPreset: { path: ["fontAsset", "id"], equals: FONT } }, { title: { path: ["style", "fontAsset", "id"], equals: FONT } }],
    });
  });
});

describe("font finalize and replay", () => {
  test("the finalize leaves the entitlement to native validation, which checks it after replay, so a retry survives a downgrade", async () => {
    const admitted: string[] = [];
    const runtime = spyOn(nativeValidationRuntime, "getNativeValidationService").mockReturnValue({ admit: async (_scope: unknown, input: { kind: string }) => { admitted.push(input.kind); return { replayed: true }; } } as never);
    try {
      const service = new BrandFontService();
      const creator = { ...scope, pricingTier: "creator", isPersonalWorkspace: true };
      const input = { key: `brand-fonts/${OWNER}/a.ttf`, contentType: "font/ttf" as const, sizeBytes: 1000, fingerprint: "a".repeat(64), licenseConfirmed: true as const };
      await expect(service.finalizeUpload(creator, input)).resolves.toEqual({ replayed: true });
      expect(admitted).toEqual(["font"]);
      await expect(service.finalizeUpload({ ...creator, role: "viewer" }, input)).rejects.toMatchObject({ code: "brand_forbidden" });
    } finally {
      runtime.mockRestore();
    }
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
      presignSingleUploadUrl: (async () => "") as never,
      isR2Configured: () => true,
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
