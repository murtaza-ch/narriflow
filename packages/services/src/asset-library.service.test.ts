import { describe, expect, test } from "bun:test";
import type { PrismaClient } from "@prisma/client";
import { encodeAssetLibraryCursor, planLimits, resolvePricingTier } from "@narriflow/validators";
import {
  AssetLibraryReadError,
  AssetLibraryService,
  assetLibraryMediaPageSql,
  libraryDownloadFileName,
  prismaAssetLibraryStore,
  type AssetLibraryFontRecord,
  type AssetLibraryMediaRecord,
  type AssetLibraryStore,
} from "./asset-library.service";
import type { BrandActorScope } from "./brand-ownership";
import { buildAttachmentContentDisposition } from "./r2-storage";

const WORKSPACE = "3a7c1e2d-4b5f-4c6d-8e9f-0a1b2c3d4e5f";
const OWNER = "9b8a7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const scope = (over: Partial<BrandActorScope> = {}): BrandActorScope => ({
  actorUserId: OWNER, workspaceId: WORKSPACE, workspaceOwnerUserId: OWNER, role: "owner", status: "active", pricingTier: "business", isPersonalWorkspace: false, ...over,
});

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const at = (second: number) => `2026-12-07T10:00:${String(second).padStart(2, "0")}.000Z`;

function record(n: number, over: Partial<AssetLibraryMediaRecord> = {}): AssetLibraryMediaRecord {
  return {
    id: uuid(n), kind: "image", storageKey: `workspaces/${WORKSPACE}/visual-assets/${n}.png`, title: `File ${n}`, contentType: "image/png",
    sizeBytes: 1000 + n, width: 640, height: 360, durationSec: null, fingerprint: `${n}`.padStart(64, "a"),
    thumbnailStorageKey: `workspaces/${WORKSPACE}/visual-assets/${n}.thumb.webp`, createdAt: at(n), ...over,
  };
}

/** The keyset the SQL implements, over rows in memory: newest first by `(createdAt, id)`, strictly after the cursor. */
function memoryStore(rows: AssetLibraryMediaRecord[], fonts: Array<AssetLibraryFontRecord & { id: string }> = []) {
  const calls = { list: 0 };
  const store: AssetLibraryStore = {
    async listMedia(_scope, query) {
      calls.list += 1;
      return rows
        .filter((row) => query.kind === "all" || row.kind === query.kind)
        .filter((row) => !query.after || row.createdAt < query.after.createdAt || (row.createdAt === query.after.createdAt && row.id < query.after.id))
        .sort((a, b) => (a.createdAt === b.createdAt ? (a.id < b.id ? 1 : -1) : a.createdAt < b.createdAt ? 1 : -1))
        .slice(0, query.limit);
    },
    async findMedia(_scope, id, source) {
      return rows.find((row) => row.id === id && (source === "audio") === (row.kind === "audio")) ?? null;
    },
    async findFont(_scope, id) {
      return fonts.find((font) => font.id === id) ?? null;
    },
    async usage() { return { usedBytes: 5_000, reservedBytes: 700 }; },
    async fontCount() { return fonts.length; },
    async storageLimitBytes(scope) { return planLimits(resolvePricingTier(scope.pricingTier)).libraryStorageBytes; },
  };
  return { store, calls };
}

function fakeStorage() {
  const signed: Array<{ key: string; expiresInSeconds: number; fileName?: string }> = [];
  return { signed, storage: { signedUrl: async (input: { key: string; expiresInSeconds: number; fileName?: string }) => { signed.push(input); return `https://r2.test/${input.key}`; } } };
}

function setup(rows: AssetLibraryMediaRecord[], fonts: Array<AssetLibraryFontRecord & { id: string }> = []) {
  const { store, calls } = memoryStore(rows, fonts);
  const { storage, signed } = fakeStorage();
  const service = new AssetLibraryService(store, { storage, now: () => Date.parse("2026-12-07T12:00:00.000Z") });
  return { service, signed, calls, rows };
}

const code = async (run: () => Promise<unknown>) => {
  try { await run(); } catch (error) { return error instanceof AssetLibraryReadError ? error.code : String(error); }
  return "no error";
};

describe("listMedia", () => {
  test("maps the row shape, in one store call, with only tile pictures signed", async () => {
    const { service, signed, calls } = setup([
      record(1),
      record(2, { kind: "image", contentType: "image/gif" }),
      record(3, { kind: "video", contentType: "video/mp4", durationSec: 12.5 }),
      record(4, { kind: "audio", contentType: "audio/mpeg", width: null, height: null, thumbnailStorageKey: null, durationSec: 30 }),
      record(5, { thumbnailStorageKey: null }),
    ]);
    const page = await service.listMedia(scope(), { kind: "all", limit: 48 });
    expect(calls.list).toBe(1);
    expect(page.nextCursor).toBeNull();
    expect(page.items.map((row) => row.id)).toEqual([5, 4, 3, 2, 1].map(uuid));
    const byId = new Map(page.items.map((row) => [row.id, row]));
    expect(byId.get(uuid(2))).toMatchObject({ kind: "image", animated: true, sizeBytes: 1002, thumbnailUrl: expect.stringContaining("2.thumb.webp") });
    expect(byId.get(uuid(1))?.animated).toBe(false);
    expect(byId.get(uuid(3))).toMatchObject({ kind: "video", animated: false, durationSec: 12.5 });
    expect(byId.get(uuid(4))).toMatchObject({ kind: "audio", animated: false, width: null, height: null, thumbnailUrl: null, durationSec: 30 });
    expect(byId.get(uuid(5))?.thumbnailUrl).toBeNull();
    // Rows carry no storage key.
    expect(Object.keys(page.items[0]!).sort()).toEqual(["animated", "contentType", "createdAt", "durationSec", "fingerprint", "height", "id", "kind", "sizeBytes", "thumbnailUrl", "title", "width"]);
    // Three rows have a thumbnail key: three presigns, all of thumbnails, none a download, none a full file.
    expect(signed.map((call) => call.key).sort()).toEqual([1, 2, 3].map((n) => `workspaces/${WORKSPACE}/visual-assets/${n}.thumb.webp`).sort());
    expect(signed.every((call) => call.fileName === undefined)).toBe(true);
  });

  test("an empty library is an empty page", async () => {
    const { service, signed } = setup([]);
    expect(await service.listMedia(scope(), { kind: "all", limit: 48 })).toEqual({ items: [], nextCursor: null });
    expect(signed).toHaveLength(0);
  });

  test("the tab filters: image includes animated images, video never does", async () => {
    const { service } = setup([
      record(1), record(2, { contentType: "image/gif" }), record(3, { kind: "video", contentType: "video/mp4" }),
      record(4, { kind: "audio", contentType: "audio/mpeg", thumbnailStorageKey: null }),
    ]);
    const images = await service.listMedia(scope(), { kind: "image", limit: 48 });
    expect(images.items.map((row) => row.id)).toEqual([uuid(2), uuid(1)]);
    expect(images.items.some((row) => row.animated)).toBe(true);
    const videos = await service.listMedia(scope(), { kind: "video", limit: 48 });
    expect(videos.items.map((row) => row.id)).toEqual([uuid(3)]);
    expect(videos.items.some((row) => row.animated)).toBe(false);
  });

  test("paging is stable under inserts, deletes and equal timestamps", async () => {
    // Ten rows; 1..4 share one millisecond, so only the id orders them.
    const rows = [1, 2, 3, 4].map((n) => record(n, { createdAt: at(1) }));
    for (const n of [5, 6, 7, 8, 9, 10]) rows.push(record(n, { createdAt: at(n) }));
    const { service } = setup(rows);
    const first = await service.listMedia(scope(), { kind: "all", limit: 3 });
    expect(first.items.map((row) => row.id)).toEqual([10, 9, 8].map(uuid));
    expect(first.nextCursor).not.toBeNull();
    // Between pages: a newer row appears, an already seen row and a not yet seen row are deleted.
    rows.push(record(11, { createdAt: at(30) }));
    rows.splice(rows.findIndex((row) => row.id === uuid(9)), 1);
    rows.splice(rows.findIndex((row) => row.id === uuid(6)), 1);
    const seen = first.items.map((row) => row.id);
    let cursor = first.nextCursor;
    while (cursor) {
      const page = await service.listMedia(scope(), { kind: "all", limit: 3, cursor });
      seen.push(...page.items.map((row) => row.id));
      cursor = page.nextCursor;
    }
    expect(new Set(seen).size).toBe(seen.length);
    // Every row that existed throughout and was not seen on page one appears exactly once, in order.
    expect(seen).toEqual([10, 9, 8, 7, 5, 4, 3, 2, 1].map(uuid));
    // Same-millisecond rows are ordered by id, descending.
    expect(seen.slice(-4)).toEqual([4, 3, 2, 1].map(uuid));
  });

  test("a full last page has no next cursor, one more row does", async () => {
    const { service } = setup([1, 2, 3, 4].map((n) => record(n)));
    expect((await service.listMedia(scope(), { kind: "all", limit: 4 })).nextCursor).toBeNull();
    expect((await service.listMedia(scope(), { kind: "all", limit: 3 })).nextCursor).not.toBeNull();
  });

  test("limit 0 and 49 are refused", async () => {
    const { service, calls } = setup([record(1)]);
    expect(await code(() => service.listMedia(scope(), { kind: "all", limit: 0 }))).toBe("asset_library_query_invalid");
    expect(await code(() => service.listMedia(scope(), { kind: "all", limit: 49 }))).toBe("asset_library_query_invalid");
    expect(await code(() => service.listMedia(scope(), { kind: "all", limit: "49" as unknown as number }))).toBe("asset_library_query_invalid");
    expect(calls.list).toBe(0);
  });

  test("a malformed or foreign cursor is refused, never the first page", async () => {
    const { service, calls } = setup([record(1), record(2)]);
    const good = { w: WORKSPACE, k: "all" as const, t: at(2), i: uuid(2) };
    for (const cursor of [
      "not-a-cursor", "!!!", btoa("{}"), btoa("not json"),
      encodeAssetLibraryCursor({ ...good, w: "11111111-1111-4111-8111-111111111111" }),
      encodeAssetLibraryCursor({ ...good, k: "video" }),
      encodeAssetLibraryCursor({ ...good, t: "yesterday" }),
      encodeAssetLibraryCursor({ ...good, t: "2026-99-07T10:00:00.000Z" }),
      encodeAssetLibraryCursor({ ...good, t: "2025-02-29T00:00:00.000Z" }),
      encodeAssetLibraryCursor({ ...good, i: "x" }),
    ]) {
      expect(await code(() => service.listMedia(scope(), { kind: "all", limit: 10, cursor }))).toBe("asset_library_query_invalid");
    }
    expect(calls.list).toBe(0);
    const ok = await service.listMedia(scope(), { kind: "all", limit: 10, cursor: encodeAssetLibraryCursor(good) });
    expect(ok.items.map((row) => row.id)).toEqual([uuid(1)]);
  });
});

describe("getMedia", () => {
  test("returns the list's row shape for one live asset", async () => {
    const { service } = setup([record(1, { contentType: "image/gif" }), record(2, { kind: "audio", contentType: "audio/mpeg", thumbnailStorageKey: null })]);
    const listed = (await service.listMedia(scope(), { kind: "all", limit: 10 })).items;
    expect(await service.getMedia(scope(), { id: uuid(1), kind: "visual" })).toEqual(listed.find((row) => row.id === uuid(1)));
    expect(await service.getMedia(scope(), { id: uuid(2), kind: "audio" })).toEqual(listed.find((row) => row.id === uuid(2)));
  });

  test("another Workspace's, a generated, a deleted or a malformed id is not found", async () => {
    // The store answers null for each of the first three: it filters by owner, provenance and deletedAt.
    const { service } = setup([record(1)]);
    expect(await code(() => service.getMedia(scope(), { id: uuid(99), kind: "visual" }))).toBe("asset_library_asset_not_found");
    expect(await code(() => service.getMedia(scope(), { id: uuid(1), kind: "audio" }))).toBe("asset_library_asset_not_found");
    expect(await code(() => service.getMedia(scope(), { id: "not-a-uuid", kind: "visual" }))).toBe("asset_library_asset_not_found");
    expect(await code(() => service.mediaAccess(scope(), { id: uuid(99), kind: "visual" }))).toBe("asset_library_asset_not_found");
    expect(await code(() => service.fontAccess(scope(), uuid(99)))).toBe("asset_library_asset_not_found");
    expect(await code(() => service.fontAccess(scope(), "nope"))).toBe("asset_library_asset_not_found");
  });
});

describe("summary", () => {
  test("reports storage, fonts, requirement and role from the plan", async () => {
    const { service } = setup([], [{ id: uuid(1), storageKey: "k", family: "A", style: "Bold", format: "ttf" }]);
    const summary = await service.summary(scope({ pricingTier: "business" }));
    expect(summary.storage).toEqual({ usedBytes: 5000, reservedBytes: 700, limitBytes: 250 * 1024 ** 3 });
    expect(summary.fonts).toEqual({ used: 1, limit: 20 });
    expect(summary.requirement).toBeNull();
    expect(summary.canManage).toBe(true);
  });

  test("a Workspace without the entitlement still reads, and says what it needs", async () => {
    const { service } = setup([record(1)]);
    const free = scope({ pricingTier: "free", role: "viewer" });
    const summary = await service.summary(free);
    expect(summary.storage.limitBytes).toBe(0);
    expect(summary.requirement).not.toBeNull();
    expect(summary.requirement?.message.length).toBeGreaterThan(0);
    expect(summary.canManage).toBe(false);
    expect((await service.listMedia(free, { kind: "all", limit: 10 })).items).toHaveLength(1);
    expect((await service.mediaAccess(free, { id: uuid(1), kind: "visual", download: true })).url).toContain("https://");
  });
});

describe("mediaAccess and fontAccess", () => {
  test("a plain access signs the full file with no download header, and says when it expires", async () => {
    const { service, signed } = setup([record(1)]);
    const access = await service.mediaAccess(scope(), { id: uuid(1), kind: "visual" });
    expect(access).toEqual({ url: `https://r2.test/workspaces/${WORKSPACE}/visual-assets/1.png`, expiresAt: "2026-12-07T12:15:00.000Z" });
    expect(signed).toEqual([{ key: `workspaces/${WORKSPACE}/visual-assets/1.png`, expiresInSeconds: 900 }]);
  });

  test("a download is named from the title and the stored type, so a stored SVG conversion saves as .png", async () => {
    const { service, signed } = setup([
      record(1, { title: "Logo", contentType: "image/png" }),
      record(2, { kind: "video", title: "Clip.MP4", contentType: "video/mp4" }),
      record(3, { kind: "audio", title: "Song", contentType: "audio/x-m4a", thumbnailStorageKey: null }),
    ]);
    await service.mediaAccess(scope(), { id: uuid(1), kind: "visual", download: true });
    await service.mediaAccess(scope(), { id: uuid(2), kind: "visual", download: true });
    await service.mediaAccess(scope(), { id: uuid(3), kind: "audio", download: true });
    expect(signed.map((call) => call.fileName)).toEqual(["Logo.png", "Clip.MP4", "Song.m4a"]);
  });

  test("a hostile title makes a safe Content-Disposition", () => {
    for (const title of ['a"; filename="evil.exe', "x\r\nSet-Cookie: a=b", "../../etc/passwd", "a/b\\c", "日本語のファイル", "naïve café", ""]) {
      const header = buildAttachmentContentDisposition(libraryDownloadFileName(title, "png"));
      expect(header).not.toMatch(/[\r\n]/);
      expect(header.startsWith("attachment; filename=\"")).toBe(true);
      // Exactly one quoted ASCII fallback and one RFC 5987 name; no quote survives inside either.
      const match = /^attachment; filename="([^"]*)"; filename\*=UTF-8''([A-Za-z0-9%._~-]*)$/.exec(header);
      expect(match).not.toBeNull();
      expect(match![1]).toMatch(/^[\x20-\x7e]*$/);
      expect(decodeURIComponent(match![2]!)).toEndWith(".png");
    }
    expect(libraryDownloadFileName("a/b\\c", "png")).toBe("a-b-c.png");
    expect(buildAttachmentContentDisposition(libraryDownloadFileName("日本語", "png"))).toContain("filename*=UTF-8''%E6%97%A5%E6%9C%AC%E8%AA%9E.png");
  });

  test("a font downloads as family, style and format", async () => {
    const { service, signed } = setup([], [{ id: uuid(7), storageKey: "fonts/7.woff2", family: "Inter", style: "Bold Italic", format: "woff2" }]);
    const access = await service.fontAccess(scope(), uuid(7));
    expect(access.url).toBe("https://r2.test/fonts/7.woff2");
    expect(signed).toEqual([{ key: "fonts/7.woff2", expiresInSeconds: 900, fileName: "Inter Bold Italic.woff2" }]);
  });
});

/** A database whose raw and model calls are recorded, to read the statement and the filters the store sends. */
function recordedDatabase() {
  const raw: Array<{ sql: string; values: unknown[] }> = [];
  const finds: Array<{ model: string; where: Record<string, unknown> }> = [];
  const database = {
    $queryRaw: async (query: { text: string; values: unknown[] }) => {
      raw.push({ sql: query.text, values: query.values });
      return [];
    },
    audioAsset: { findFirst: async ({ where }: { where: Record<string, unknown> }) => { finds.push({ model: "audio", where }); return null; } },
    visualAsset: { findFirst: async ({ where }: { where: Record<string, unknown> }) => { finds.push({ model: "visual", where }); return null; } },
    brandFont: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        finds.push({ model: "font", where });
        return { storageKey: "k", family: "F", style: "S", format: "ttf", face: null };
      },
    },
  };
  return { database: database as unknown as PrismaClient, raw, finds };
}

describe("the Postgres store", () => {
  test("a page is one statement: both tables, each with its owner, then one ORDER BY and LIMIT", async () => {
    const { database, raw } = recordedDatabase();
    await prismaAssetLibraryStore(database).listMedia(scope(), { kind: "all", after: { createdAt: at(5), id: uuid(5) }, limit: 49 });
    expect(raw).toHaveLength(1);
    const sql = raw[0]!.sql;
    expect(sql.match(/UNION ALL/g)).toHaveLength(1);
    expect(sql.match(/ORDER BY/g)).toHaveLength(1);
    expect(sql).toContain('FROM "VisualAsset"');
    expect(sql).toContain('FROM "AudioAsset"');
    expect(sql).toContain(`"provenance" = 'uploaded'`);
    expect(sql).toContain(`"userId" IS NOT NULL`);
    expect(sql.match(/"deletedAt" IS NULL/g)).toHaveLength(2);
    expect(sql).toContain('ORDER BY "createdAt" DESC, "id" DESC');
    expect(sql.match(/\("createdAt", "id"\) < \(\$\d+::timestamp, \$\d+::uuid\)/g)).toHaveLength(2);
    expect(raw[0]!.values).toContain(49);
    expect(raw[0]!.values).toContain(at(5));
  });

  test("the first page has no cursor predicate; the tab removes the other table's rows", () => {
    const first = assetLibraryMediaPageSql(scope(), { kind: "video", after: null, limit: 10 });
    expect(first.text).not.toContain("::timestamp");
    expect(first.text).toContain(`"kind"::text = $`);
    expect(first.values).toContain("video");
    expect(first.text).toMatch(/AND FALSE/);
    const audio = assetLibraryMediaPageSql(scope(), { kind: "audio", after: null, limit: 10 });
    expect(audio.text).toMatch(/AND FALSE/);
    expect(audio.text).not.toContain(`"kind"::text = $`);
    const all = assetLibraryMediaPageSql(scope(), { kind: "all", after: null, limit: 10 });
    expect(all.text).not.toContain("AND FALSE");
  });

  test("a personal Workspace's visuals are selected by user, a team's by Workspace", () => {
    const team = assetLibraryMediaPageSql(scope(), { kind: "image", after: null, limit: 1 });
    expect(team.text).toContain('"workspaceId" = $');
    const personal = assetLibraryMediaPageSql(scope({ isPersonalWorkspace: true }), { kind: "image", after: null, limit: 1 });
    expect(personal.text).toContain('"userId" = $');
  });

  test("a read by id filters by owner, provenance and deletion; audio by Workspace and user ownership", async () => {
    const { database, finds } = recordedDatabase();
    const store = prismaAssetLibraryStore(database);
    expect(await store.findMedia(scope(), uuid(1), "visual")).toBeNull();
    expect(await store.findMedia(scope(), uuid(1), "audio")).toBeNull();
    expect(finds[0]).toEqual({ model: "visual", where: { id: uuid(1), workspaceId: WORKSPACE, provenance: "uploaded", deletedAt: null } });
    expect(finds[1]).toEqual({ model: "audio", where: { id: uuid(1), workspaceId: WORKSPACE, userId: { not: null }, deletedAt: null } });
  });

  test("a font whose face was never validated is not found", async () => {
    const { database, finds } = recordedDatabase();
    expect(await prismaAssetLibraryStore(database).findFont(scope(), uuid(1))).toBeNull();
    expect(finds[0]).toEqual({ model: "font", where: { id: uuid(1), workspaceId: WORKSPACE, deletedAt: null } });
  });
});
