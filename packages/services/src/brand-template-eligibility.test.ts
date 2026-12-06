import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { DEFAULT_CAPTION_PRESET } from "@narriflow/validators";
import { BrandTemplateService } from "./brand-template.service";
import { brandFontService } from "./brand-font.service";
import { workspaceService } from "./workspace.service";

const WORKSPACE = "00000000-0000-4000-8000-000000000001";
const OWNER = "00000000-0000-4000-8000-000000000002";
const TEMPLATE = "00000000-0000-4000-8000-000000000100";
const KIT = "00000000-0000-4000-8000-000000000003";
const scope = { actorUserId: OWNER, workspaceId: WORKSPACE };
const actorOn = (pricingTier: string) => ({
  actorUserId: OWNER, workspaceId: WORKSPACE, workspaceOwnerUserId: OWNER, role: "owner", status: "active", pricingTier, isPersonalWorkspace: true,
});
const font = { kind: "brand_font" as const, id: "00000000-0000-4000-8000-000000000200", fingerprint: "f".repeat(64) };

/** A look, optionally inside a kit, with the kit check's reads and every write in order. */
function fake(options: { inKit: boolean; kits?: Array<{ id: string; editedAt: Date }>; defaultId?: string | null; captionFont?: typeof font }) {
  const log: string[] = [];
  const row = {
    id: TEMPLATE, userId: OWNER, workspaceId: WORKSPACE, name: "Bold", isBuiltIn: false, builtInKey: null, revision: 1, deletedAt: null, title: null, accentColor: null,
    primaryColor: "#112233", secondaryColor: "#445566", createdAt: new Date(0), updatedAt: new Date(0),
    captionPreset: { ...DEFAULT_CAPTION_PRESET, ...(options.captionFont ? { fontAsset: options.captionFont } : {}) },
  };
  const tx = {
    $queryRaw: async () => { log.push("lock owner"); return []; },
    brandTemplate: {
      findFirst: async () => row,
      create: async ({ data }: { data: Record<string, unknown> }) => { log.push("template.create"); return { ...row, ...data, id: "copy" }; },
      count: async () => 0,
      updateManyAndReturn: async () => { log.push("template.update"); return [{ ...row, revision: 2 }]; },
    },
    brandProfileTemplate: { findUnique: async () => (options.inKit ? { profileId: KIT } : null) },
    brandProfile: {
      findMany: async () => { log.push("read kits"); return options.kits ?? [{ id: KIT, editedAt: new Date(0) }]; },
      updateMany: async (args: { data: Record<string, unknown> }) => { log.push("editedAt" in args.data ? "mark edited" : "profile.update"); return { count: 1 }; },
    },
    user: { findUnique: async () => ({ defaultBrandProfileId: options.defaultId ?? null }) },
  };
  const client = { ...tx, $transaction: async (body: (client: typeof tx) => Promise<unknown>) => body(tx) };
  const service = new BrandTemplateService();
  (service as unknown as { requirePrisma: () => unknown }).requirePrisma = () => client;
  return { service, log, row };
}

describe("editing a look inside a kit", () => {
  let actor: ReturnType<typeof spyOn>;
  const useTier = (tier: string) => { actor.mockResolvedValue(actorOn(tier) as never); };
  beforeEach(() => { actor = spyOn(workspaceService, "requireActor").mockResolvedValue(actorOn("pro") as never); });
  afterEach(() => actor.mockRestore());

  // A Pro-sized plan (2 kits) with three: the look's kit is the oldest and not the default.
  const three = [{ id: KIT, editedAt: new Date(1) }, { id: "k2", editedAt: new Date(3) }, { id: "k3", editedAt: new Date(2) }];

  test("a look in a locked kit is refused after the owner lock and before any write", async () => {
    const { service, log } = fake({ inKit: true, kits: three });
    await expect(service.update(scope, TEMPLATE, { name: "Renamed", expectedRevision: 1 })).rejects.toMatchObject({ code: "brand_kit_locked" });
    expect(log).toEqual(["lock owner", "lock owner", "read kits"]);
  });

  test("an allowed edit writes the look, then makes its kit the most recent, and never bumps the kit's revision", async () => {
    const { service, log } = fake({ inKit: true, kits: three, defaultId: KIT });
    await service.update(scope, TEMPLATE, { name: "Renamed", expectedRevision: 1 });
    expect(log).toEqual(["lock owner", "lock owner", "read kits", "template.update", "mark edited"]);
    expect(log).not.toContain("profile.update");
  });

  test("a look in no kit is not a kit edit", async () => {
    const { service, log } = fake({ inKit: false, kits: three });
    await service.update(scope, TEMPLATE, { name: "Renamed", expectedRevision: 1 });
    expect(log).toEqual(["lock owner", "template.update"]);
  });

  test("a stale edit does not promote the kit", async () => {
    const { service, log } = fake({ inKit: true, kits: three, defaultId: KIT });
    const client = (service as unknown as { requirePrisma: () => { brandTemplate: { updateManyAndReturn: () => Promise<unknown[]> }; count?: unknown } }).requirePrisma();
    client.brandTemplate.updateManyAndReturn = async () => [];
    await expect(service.update(scope, TEMPLATE, { name: "Renamed", expectedRevision: 1 })).rejects.toBeDefined();
    expect(log).not.toContain("mark edited");
  });

  test("duplicating selects the source's custom font again: the font check a create gets runs, after the lookup of the source", async () => {
    const { service } = fake({ inKit: false, captionFont: font });
    const check = spyOn(brandFontService, "assertSelection").mockResolvedValue(undefined);
    try {
      await service.duplicate(scope, TEMPLATE);
      expect(check.mock.calls.map((call) => call[1])).toEqual([font, undefined]);
    } finally {
      check.mockRestore();
    }
  });

  test("duplicating a look with a custom font is refused on a plan without uploads; a look without one is not", async () => {
    useTier("creator");
    const withFont = fake({ inKit: false, captionFont: font });
    await expect(withFont.service.duplicate(scope, TEMPLATE)).rejects.toMatchObject({ code: "plan_feature_required", details: { feature: "brand.customFonts" } });
    expect(withFont.log).not.toContain("template.create");
    const plain = fake({ inKit: false });
    await expect(plain.service.duplicate(scope, TEMPLATE)).resolves.toBeDefined();
  });
});
