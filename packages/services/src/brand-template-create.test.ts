import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { DEFAULT_CAPTION_PRESET, brandTemplateCreateSchema } from "@narriflow/validators";
import { BrandTemplateService } from "./brand-template.service";
import { BrandProfileNotFoundError } from "./brand-profile-failures";
import { workspaceService } from "./workspace.service";

const WORKSPACE = "00000000-0000-4000-8000-000000000001";
const OWNER = "00000000-0000-4000-8000-000000000002";
const PROFILE = "00000000-0000-4000-8000-000000000003";
const scope = { actorUserId: OWNER, workspaceId: WORKSPACE };
const actor = {
  actorUserId: OWNER,
  workspaceId: WORKSPACE,
  workspaceOwnerUserId: OWNER,
  role: "owner",
  status: "active",
  pricingTier: "pro",
  isPersonalWorkspace: true,
};

/** The rows a create touches. `transactions` counts `$transaction` calls: a
 * first look must be one of them, never three requests that can half-succeed. */
function fakePrisma(profiles: Array<{ id: string; userId: string; members: number[]; deletedAt?: Date }>) {
  const log: string[] = [];
  let transactions = 0;
  const tx = {
    $queryRaw: async () => [],
    brandTemplate: {
      count: async () => 0,
      create: async ({ data }: { data: Record<string, unknown> }) => {
        log.push("template.create");
        const now = new Date("2026-11-28T00:00:00Z");
        return { id: "00000000-0000-4000-8000-000000000100", builtInKey: null, deletedAt: null, createdAt: now, updatedAt: now, title: null, accentColor: null, ...data };
      },
    },
    // The kit check reads the owner's live kits and the default; only the editedAt write is logged.
    user: { findUnique: async () => ({ defaultBrandProfileId: null }) },
    workspace: { findUnique: async () => ({ defaultBrandProfileId: null }) },
    brandProfile: {
      findMany: async () => profiles.filter((profile) => profile.userId === OWNER && !profile.deletedAt).map((profile) => ({ id: profile.id, editedAt: new Date(0) })),
      // A read that ran before a concurrent delete committed: it still sees the profile live.
      findFirst: async ({ where }: { where: { id: string; userId?: string } }) =>
        profiles.find((profile) => profile.id === where.id && profile.userId === where.userId) ?? null,
      update: async ({ data }: { data: Record<string, unknown> }) => {
        log.push(`profile.update ${JSON.stringify(data)}`);
        return {};
      },
      // A row write re-checks its predicate on the committed row, as PostgreSQL does after waiting for the lock.
      updateMany: async ({ where, data }: { where: { id: string; userId?: string; deletedAt?: null }; data: Record<string, unknown> }) => {
        if ("editedAt" in data) {
          log.push("profile.edited");
          return { count: 1 };
        }
        const live = profiles.find((profile) => profile.id === where.id && profile.userId === where.userId && (where.deletedAt !== null || !profile.deletedAt));
        if (!live) return { count: 0 };
        log.push(`profile.update ${JSON.stringify(data)}`);
        return { count: 1 };
      },
    },
    brandProfileTemplate: {
      aggregate: async ({ where }: { where: { profileId: string } }) => {
        const members = profiles.find((profile) => profile.id === where.profileId)?.members ?? [];
        return { _max: { position: members.length ? Math.max(...members) : null } };
      },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        log.push(`membership.create ${JSON.stringify(data)}`);
        return {};
      },
    },
  };
  const client = {
    ...tx,
    $transaction: async (body: (client: typeof tx) => Promise<unknown>) => {
      transactions += 1;
      return body(tx);
    },
  };
  return { log, client, transactions: () => transactions };
}

describe("creating a look into a Brand Profile", () => {
  let actorSpy: ReturnType<typeof spyOn>;
  beforeEach(() => {
    actorSpy = spyOn(workspaceService, "requireActor").mockResolvedValue(actor as never);
  });
  afterEach(() => actorSpy.mockRestore());

  function serviceWith(prisma: ReturnType<typeof fakePrisma>) {
    const service = new BrandTemplateService();
    (service as unknown as { requirePrisma: () => unknown }).requirePrisma = () => prisma.client;
    return service;
  }

  test("the look joins the profile last and becomes its default in the create transaction", async () => {
    const prisma = fakePrisma([{ id: PROFILE, userId: OWNER, members: [0, 4] }]);
    const created = await serviceWith(prisma).create(scope, { name: "Bold", captionPreset: DEFAULT_CAPTION_PRESET, profileId: PROFILE, makeDefault: true });
    expect(prisma.transactions()).toBe(1);
    // The profile row is locked before the membership row, like every membership write.
    expect(prisma.log).toEqual([
      "template.create",
      `profile.update ${JSON.stringify({ revision: { increment: 1 }, updatedByUserId: OWNER, defaultTemplateId: created.id })}`,
      `membership.create ${JSON.stringify({ profileId: PROFILE, templateId: created.id, position: 5 })}`,
      "profile.edited",
    ]);
  });

  test("without makeDefault the profile's default stays", async () => {
    const prisma = fakePrisma([{ id: PROFILE, userId: OWNER, members: [] }]);
    await serviceWith(prisma).create(scope, { name: "Bold", captionPreset: DEFAULT_CAPTION_PRESET, profileId: PROFILE });
    expect(prisma.log[1]).not.toContain("defaultTemplateId");
    expect(prisma.log[2]).toContain('"position":0');
  });

  test("a profile the actor does not own fails the whole create", async () => {
    const prisma = fakePrisma([{ id: PROFILE, userId: "someone-else", members: [] }]);
    await expect(
      serviceWith(prisma).create(scope, { name: "Bold", captionPreset: DEFAULT_CAPTION_PRESET, profileId: PROFILE }),
    ).rejects.toBeInstanceOf(BrandProfileNotFoundError);
    expect(prisma.log).toEqual(["template.create"]);
  });

  test("a profile deleted after the look was admitted fails the whole create", async () => {
    const prisma = fakePrisma([{ id: PROFILE, userId: OWNER, members: [], deletedAt: new Date() }]);
    await expect(
      serviceWith(prisma).create(scope, { name: "Bold", captionPreset: DEFAULT_CAPTION_PRESET, profileId: PROFILE }),
    ).rejects.toBeInstanceOf(BrandProfileNotFoundError);
    expect(prisma.log).toEqual(["template.create"]);
  });

  test("a look without a profile touches no profile", async () => {
    const prisma = fakePrisma([{ id: PROFILE, userId: OWNER, members: [] }]);
    await serviceWith(prisma).create(scope, { name: "Bold", captionPreset: DEFAULT_CAPTION_PRESET });
    expect(prisma.log).toEqual(["template.create"]);
  });

  test("makeDefault needs a profile", () => {
    expect(brandTemplateCreateSchema.safeParse({ name: "Bold", captionPreset: DEFAULT_CAPTION_PRESET, makeDefault: true }).success).toBe(false);
  });
});
