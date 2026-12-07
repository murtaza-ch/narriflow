import { bindServiceTestEnvironment } from "./runtime-test-support";
import { createDatabaseTestContext } from "@narriflow/db/testing";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { Pool } from "pg";
import { AudioAssetService } from "./audio-asset.service";

const databaseUrl = process.env.AUDIO_ASSET_TEST_DATABASE_URL;
const dbDescribe = databaseUrl ? describe : describe.skip;

dbDescribe("Audio library PostgreSQL contracts", () => {
  const schema = `audio_asset_test_${randomUUID().replaceAll("-", "")}`;
  const prismaGlobal = createDatabaseTestContext();
  let priorPrisma: PrismaClient | undefined;
  let priorDatabaseUrl: string | undefined;
  let pool: Pool;
  let prisma: PrismaClient;
  let userId: string;
  let workspaceId: string;
  const storage = {
    presignDownloadUrl: mock(async ({ key }: { key: string }) => `https://audio.example.test/${key}`),
  };
  const service = new AudioAssetService(storage);
  let pricingTier = "creator";
  const scope = () => ({
    workspaceId, actorUserId: userId, workspaceOwnerUserId: userId,
    role: "owner" as const, status: "active" as const, pricingTier, isPersonalWorkspace: true,
  });

  beforeAll(bindServiceTestEnvironment(prismaGlobal.bind(async () => {
    if (!databaseUrl || !["localhost", "127.0.0.1", "[::1]"].includes(new URL(databaseUrl).hostname)) {
      throw new Error("Audio tests require throwaway local PostgreSQL");
    }
    pool = new Pool({ connectionString: databaseUrl, options: `-csearch_path=${schema},public` });
    await pool.query(`CREATE SCHEMA "${schema}"`);
    const migrations = resolve(import.meta.dir, "../../db/prisma/migrations");
    for (const name of readdirSync(migrations).sort()) {
      if (!/^\d/.test(name)) continue;
      await pool.query(readFileSync(resolve(migrations, name, "migration.sql"), "utf8"));
    }
    prisma = new PrismaClient({ adapter: new PrismaPg(pool, { schema }) });
    priorPrisma = prismaGlobal.client;
    priorDatabaseUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = databaseUrl;
    prismaGlobal.client = prisma;
  })), 120_000);

  beforeEach(bindServiceTestEnvironment(prismaGlobal.bind(async () => {
    storage.presignDownloadUrl.mockClear();
    const user = await prisma.user.create({ data: { clerkId: `audio-${randomUUID()}`, primaryEmail: `${randomUUID()}@example.test` } });
    pricingTier = "creator";
    userId = user.id;
    workspaceId = (await prisma.workspace.create({ data: { name: "Audio tests", ownerUserId: userId } })).id;
  })));

  afterEach(bindServiceTestEnvironment(prismaGlobal.bind(async () => {
    await prisma.audioAssetFavorite.deleteMany();
    await prisma.audioAsset.deleteMany();
    await prisma.workspace.deleteMany();
    await prisma.user.deleteMany();
  })));

  afterAll(bindServiceTestEnvironment(prismaGlobal.bind(async () => {
    prismaGlobal.client = priorPrisma;
    if (priorDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = priorDatabaseUrl;
    await prisma?.$disconnect();
    if (pool) {
      await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await pool.end();
    }
  })));

  async function asset(title: string, options: { curated?: boolean; moodTags?: string[]; kind?: "music" | "sfx"; deleted?: boolean; workspaceId?: string } = {}) {
    return prisma.audioAsset.create({ data: {
      kind: options.kind ?? "music", title, storageKey: `fixtures/${randomUUID()}.mp3`,
      userId: options.curated ? null : userId,
      workspaceId: options.curated ? null : options.workspaceId ?? workspaceId,
      moodTags: options.moodTags ?? [], durationSec: 10,
      deletedAt: options.deleted ? new Date() : null,
    } });
  }

  test("list returns bounded metadata pages, followed by uploads, without signing any URL", bindServiceTestEnvironment(prismaGlobal.bind(async () => {
    const a = await asset("A track", { curated: true, moodTags: ["Calm"] });
    const b = await asset("B track", { curated: true, moodTags: ["Happy"] });
    const mine = await asset("My track");
    await asset("Hidden deleted track", { curated: true, deleted: true, moodTags: ["Hidden"] });
    const first = await service.listAssets(userId, { kind: "music", limit: 2 }, scope());
    expect(first.assets.map((row) => row.id)).toEqual([a.id, b.id]);
    expect(first.nextOffset).toBe(2);
    expect(first.moodTags).toEqual(["Calm", "Happy"]);
    const second = await service.listAssets(userId, { kind: "music", limit: 2, offset: first.nextOffset! }, scope());
    expect(second.assets.map((row) => row.id)).toEqual([mine.id]);
    expect(second.nextOffset).toBeNull();
    expect(first.assets[0]).not.toHaveProperty("playbackUrl");
    expect(first.assets[0]).not.toHaveProperty("storageKey");
    expect(storage.presignDownloadUrl).not.toHaveBeenCalled();
    expect(await service.getPlaybackSource(userId, a.id, scope())).toEqual({ url: `https://audio.example.test/${a.storageKey}`, durationSec: 10, attribution: null });
    expect(storage.presignDownloadUrl).toHaveBeenCalledTimes(1);
  })));

  test("search and mood filters run before pagination across the entire catalog", bindServiceTestEnvironment(prismaGlobal.bind(async () => {
    await asset("A no match", { curated: true });
    const tagged = await asset("B track", { curated: true, moodTags: ["Upbeat", "Happy"] });
    const titled = await asset("C UPBEAT track", { curated: true, moodTags: ["Happy"] });
    await asset("Deleted upbeat", { curated: true, moodTags: ["Happy"], deleted: true });
    await asset("Wrong kind upbeat", { curated: true, kind: "sfx", moodTags: ["Happy"] });
    const first = await service.listAssets(userId, { kind: "music", search: " upbeat ", mood: "hap", limit: 1 }, scope());
    expect(first.assets.map((row) => row.id)).toEqual([tagged.id]);
    expect(first.nextOffset).toBe(1);
    const second = await service.listAssets(userId, { kind: "music", search: "upbeat", mood: "HAP", limit: 1, offset: 1 }, scope());
    expect(second.assets.map((row) => row.id)).toEqual([titled.id]);
    expect(second.nextOffset).toBeNull();
  })));

  test("uploads pages exclude curated, deleted, and other Workspace rows", bindServiceTestEnvironment(prismaGlobal.bind(async () => {
    const otherWorkspace = await prisma.workspace.create({ data: { ownerUserId: userId, name: "Other" } });
    await asset("Curated", { curated: true });
    await asset("Other Workspace", { workspaceId: otherWorkspace.id });
    await asset("Deleted", { deleted: true });
    const mine = await asset("Mine");
    const page = await service.listAssets(userId, { kind: "music", scope: "user", limit: 1 }, scope());
    expect(page.assets.map((row) => row.id)).toEqual([mine.id]);
    expect(page.nextOffset).toBeNull();
    expect(await service.getPlaybackSource(userId, (await asset("Other", { workspaceId: otherWorkspace.id })).id, scope())).toBeNull();
  })));

  test("Saved pages and favorite flags are scoped to the current Workspace", bindServiceTestEnvironment(prismaGlobal.bind(async () => {
    const otherWorkspace = await prisma.workspace.create({ data: { ownerUserId: userId, name: "Other" } });
    const a = await asset("A", { curated: true });
    const b = await asset("B", { curated: true });
    await prisma.audioAssetFavorite.createMany({ data: [
      { userId, workspaceId: otherWorkspace.id, assetId: a.id },
      { userId, workspaceId, assetId: b.id },
    ] });
    const page = await service.listAssets(userId, { kind: "music", favorited: true, limit: 1 }, scope());
    expect(page.assets.map((row) => ({ id: row.id, favorited: row.favorited }))).toEqual([{ id: b.id, favorited: true }]);
    expect(page.nextOffset).toBeNull();
  })));

  test("ties have stable ordering and pages are bounded by default", bindServiceTestEnvironment(prismaGlobal.bind(async () => {
    await prisma.audioAsset.createMany({ data: Array.from({ length: 35 }, () => ({ kind: "music", title: "Same", storageKey: `fixtures/${randomUUID()}` })) });
    const first = await service.listAssets(userId, { kind: "music" }, scope());
    expect(first.assets.length).toBe(30);
    const replay = await service.listAssets(userId, { kind: "music" }, scope());
    expect(replay).toEqual(first);
    const last = await service.listAssets(userId, { kind: "music", offset: first.nextOffset! }, scope());
    expect(last.assets.length).toBe(5);
    expect(new Set([...first.assets, ...last.assets].map((row) => row.id)).size).toBe(35);
    expect(last.nextOffset).toBeNull();
  })));
});
