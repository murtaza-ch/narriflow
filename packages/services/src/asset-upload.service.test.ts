import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Prisma } from "@prisma/client";
import { analyticsService } from "./analytics.service";
import { ASSET_UPLOAD_THUMBNAIL_ALLOWANCE_BYTES, libraryStorageUsage } from "./asset-library-storage";
import * as cleanup from "./media-cleanup-admission";
import type { BrandActorScope } from "./brand-ownership";
import {
  AssetUploadService,
  assetUploadThumbnailKey,
  magicMatches,
  prismaAssetUploadStore,
  publishAssetUploadWithin,
  type AssetUploadFacts,
  type AssetUploadRow,
  type AssetUploadStorage,
  type AssetUploadStore,
  type AssetUploadTransaction,
} from "./asset-upload.service";

// The service against an in-memory store. The store mirrors the SQL predicates of `asset-library-storage.ts` and the
// Prisma store in JavaScript; PostgreSQL's locks and snapshots are not exercised here.

const OWNER = "00000000-0000-4000-8000-0000000000e1";
const WORKSPACE = "00000000-0000-4000-8000-0000000000a1";
const OTHER_WORKSPACE = "00000000-0000-4000-8000-0000000000a2";
const MIB = 1024 ** 2;
const GIB = 1024 ** 3;
const PRO_LIMIT = 100 * GIB;
const ALLOWANCE = ASSET_UPLOAD_THUMBNAIL_ALLOWANCE_BYTES;
const FP = (n: number) => n.toString(16).padStart(64, "0");
const T0 = Date.parse("2026-12-07T10:00:00.000Z");

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const ascii = (text: string) => new TextEncoder().encode(text);
/** `length` bytes that begin with `head`. */
const file = (head: readonly number[] | Uint8Array, length = 64) => { const bytes = new Uint8Array(length); bytes.set(head); return bytes; };
const PNG = file([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const HTML = file(ascii("<!doctype html><script>"));
const WEBP_TILE = file([...ascii("RIFF"), 0, 0, 0, 0, ...ascii("WEBP")], 2048);
const FONT = new Uint8Array(readFileSync(resolve(import.meta.dir, "../../caption-fonts/fonts/Anton-Regular.ttf")));

const scopeOn = (pricingTier = "pro", overrides: Partial<BrandActorScope> = {}): BrandActorScope => ({
  actorUserId: OWNER, workspaceId: WORKSPACE, workspaceOwnerUserId: OWNER, role: "owner", status: "active", pricingTier, isPersonalWorkspace: true, ...overrides,
});

/** A pause point: the call waits at `wait()` until the test calls `open()`; `arrived` resolves when it is reached. */
function gate() {
  let open!: () => void, arrive!: () => void;
  const opened = new Promise<void>((resolve) => { open = resolve; });
  const arrived = new Promise<void>((resolve) => { arrive = resolve; });
  return { arrived, open, wait: async () => { arrive(); await opened; } };
}

/** A Workspace's state, the storage lock as a FIFO mutex, and the injected storage. */
function world(options: { usedBytes?: number; fontSlots?: number; storageOverrideBytes?: number } = {}) {
  const state = {
    now: T0,
    uploads: new Map<string, AssetUploadRow>(),
    files: [{ bytes: options.usedBytes ?? 0 }] as Array<{ bytes: number }>,
    cleanup: [] as Array<{ objectKeys: readonly string[]; notBefore: Date }>,
    /** A live row that already holds the next publication's bytes: the publication answers with it. */
    existing: null as string | null,
  };
  const objects = new Map<string, { bytes: Uint8Array; sha256: string | null; contentType?: string }>();
  const deleted: string[] = [];
  const published: Array<{ row: AssetUploadRow; facts: AssetUploadFacts }> = [];
  const log: string[] = [];
  const presigned: Array<Parameters<AssetUploadStorage["presignPut"]>[0]> = [];
  const pauses: { head?: ReturnType<typeof gate> } = {};
  let inTransaction = 0;
  let tail: Promise<void> = Promise.resolve();
  let assets = 0;

  /** Mirror of `OPEN_ASSET_UPLOAD`. */
  const open = (row: AssetUploadRow) => row.publishedAssetId === null && row.expiresAt.getTime() > state.now;
  /** Mirror of `libraryStorageUsage`. */
  const usage = () => ({
    usedBytes: state.files.reduce((sum, entry) => sum + entry.bytes, 0),
    reservedBytes: [...state.uploads.values()].filter((row) => row.workspaceId === WORKSPACE && open(row))
      .reduce((sum, row) => sum + row.declaredBytes + (row.kind === "image" || row.kind === "video" ? ALLOWANCE : 0), 0),
  });
  const stale = (row: AssetUploadRow) => row.expiresAt.getTime() < state.now - 86_400_000;

  const store: AssetUploadStore = {
    async transaction(scope, run) {
      inTransaction += 1;
      let release: (() => void) | null = null;
      let saved: { uploads: Map<string, AssetUploadRow>; cleanup: typeof state.cleanup; files: typeof state.files } | null = null;
      const tx: AssetUploadTransaction = {
        async lockStorage() {
          const previous = tail;
          let unlock!: () => void;
          tail = new Promise<void>((resolve) => { unlock = resolve; });
          await previous;
          release = unlock;
          saved = { uploads: new Map([...state.uploads].map(([id, row]) => [id, { ...row }])), cleanup: [...state.cleanup], files: [...state.files] };
          log.push("lock");
        },
        clock: async () => new Date(state.now),
        offerSnapshot: async (isFont) => ({
          clock: new Date(state.now), usage: usage(), hasStaleUploads: [...state.uploads.values()].some(stale),
          storageOverrideBytes: options.storageOverrideBytes ?? null,
          fontSlotsTaken: isFont ? (options.fontSlots ?? 0) + [...state.uploads.values()].filter((row) => row.kind === "font" && open(row)).length : 0,
        }),
        async sweepExpired() { log.push("sweep"); for (const [id, row] of state.uploads) if (stale(row)) state.uploads.delete(id); },
        async insert(row) { log.push("insert"); state.uploads.set(row.id, { ...row }); },
        async admitCleanup(objectKeys, notBefore) { state.cleanup.push({ objectKeys, notBefore }); },
        async lockUpload(id) { const row = state.uploads.get(id); return row && row.workspaceId === scope.workspaceId ? { ...row } : null; },
        async publish(row, facts) {
          log.push("publish");
          published.push({ row, facts });
          const assetId = state.existing ?? `asset-${++assets}`;
          if (!state.existing) state.files.push({ bytes: row.declaredBytes });
          state.uploads.get(row.id)!.publishedAssetId = assetId;
          return { assetId, unadoptedKeys: state.existing ? [row.storageKey, ...(facts.thumbnailStorageKey ? [facts.thumbnailStorageKey] : [])] : [] };
        },
        async deleteOpen(id) { if (state.uploads.get(id)?.publishedAssetId === null) { log.push("delete"); state.uploads.delete(id); } },
      };
      try {
        return await run(tx);
      } catch (error) {
        if (saved) { state.uploads = saved.uploads; state.cleanup = saved.cleanup; state.files = saved.files; }
        throw error;
      } finally {
        inTransaction -= 1;
        (release as (() => void) | null)?.();
      }
    },
    find: async (workspaceId, id) => { const row = state.uploads.get(id); return row && row.workspaceId === workspaceId ? { ...row } : null; },
    findDuplicate: async () => null,
  };

  const storageCalls: Array<{ call: string; inTransaction: boolean }> = [];
  const record = (call: string) => storageCalls.push({ call, inTransaction: inTransaction > 0 });
  const storage: AssetUploadStorage = {
    async presignPut(input) { record("presign"); presigned.push(input); return `https://r2.test/${input.key}?expires=${input.expiresInSeconds}`; },
    async head(key) {
      record("head");
      if (pauses.head) await pauses.head.wait();
      const object = objects.get(key);
      return object ? { sizeBytes: object.bytes.byteLength, sha256: object.sha256 } : null;
    },
    async readPrefix(key, length) { record("readPrefix"); return objects.get(key)!.bytes.subarray(0, length); },
    async read(key, maxBytes) { record("read"); const bytes = objects.get(key)!.bytes; if (bytes.byteLength > maxBytes) throw new Error("too large"); return bytes; },
    async put(key, bytes, contentType) { record("put"); objects.set(key, { bytes, sha256: sha(bytes), contentType }); },
    async deleteObject(key) { record("delete"); deleted.push(key); objects.delete(key); },
  };

  const service = new AssetUploadService(store, { storage, now: () => state.now });
  return {
    service, state, log, storageCalls, objects, deleted, published, presigned, pauses, store, storage, usage,
    /** The PUT R2 accepted: the stored bytes and the checksum R2 verified. */
    put(uploadId: string, bytes: Uint8Array, checksum: string | null = sha(bytes)) {
      objects.set(state.uploads.get(uploadId)!.storageKey, { bytes, sha256: checksum });
    },
  };
}

const offerOf = (bytes: Uint8Array, filename: string, contentType: string, extra: Record<string, unknown> = {}) =>
  ({ filename, contentType, sizeBytes: bytes.byteLength, fingerprint: sha(bytes), ...extra });
const png = (sizeBytes: number, fingerprint = FP(1)) => ({ filename: "Hero shot.png", contentType: "image/png", sizeBytes, fingerprint });
const font = (sizeBytes = 1000) => ({ filename: "Anton.ttf", contentType: "font/ttf", sizeBytes, fingerprint: FP(9) });
const thumbnail = (bytes: Uint8Array, contentType = "image/webp") => ({ contentType, base64: Buffer.from(bytes).toString("base64") }) as { contentType: "image/webp" | "image/jpeg"; base64: string };

let warnings: string[] = [];
const spies: Array<{ mockRestore: () => void }> = [];
beforeEach(() => {
  warnings = [];
  spies.push(spyOn(console, "warn").mockImplementation((line: string) => { warnings.push(line); }));
  spies.push(spyOn(analyticsService, "recordBrandProgramEventBestEffort").mockResolvedValue(undefined));
});
afterEach(() => { for (const spy of spies.splice(0)) spy.mockRestore(); });

async function offered(env: ReturnType<typeof world>, input: Record<string, unknown> = png(MIB)) {
  const result = await env.service.offer(scopeOn(), input as never);
  if (result.status !== "upload") throw new Error("expected an upload");
  return result;
}

describe("offer", () => {
  test("reserves the bytes and a tile allowance under the lock, admits cleanup of both keys and signs an exact PUT", async () => {
    const env = world();
    const result = await offered(env);
    const row = env.state.uploads.get(result.uploadId)!;
    expect(row).toMatchObject({ kind: "image", contentType: "image/png", declaredBytes: MIB, publishedAssetId: null, filename: "Hero shot.png" });
    expect(row.storageKey).toBe(`visual-assets/${OWNER}/${result.uploadId}.png`);
    expect(result.expiresAt.getTime()).toBe(T0 + 3_600_000);
    expect(result.uploadUrl).toEndWith("?expires=3600");
    expect(env.presigned).toEqual([{ key: row.storageKey, contentType: "image/png", sizeBytes: MIB, sha256Base64: Buffer.from(FP(1), "hex").toString("base64"), expiresInSeconds: 3600 }]);
    expect(env.state.cleanup).toEqual([{ objectKeys: [row.storageKey, assetUploadThumbnailKey(row)!], notBefore: new Date(T0 + 3_600_000 + 15 * 60_000) }]);
    expect(assetUploadThumbnailKey(row)).toBe(`visual-assets/${OWNER}/thumbnails/${result.uploadId}`);
    expect(env.log).toEqual(["lock", "insert"]);
    expect(env.storageCalls).toEqual([{ call: "presign", inTransaction: false }]);
    expect(env.usage()).toEqual({ usedBytes: 0, reservedBytes: MIB + ALLOWANCE });
  });

  test("a font is keyed under the owner's font prefix with no tile; a team Workspace's media under the Workspace", async () => {
    const env = world();
    const fontUpload = await offered(env, font());
    const row = env.state.uploads.get(fontUpload.uploadId)!;
    expect(row.storageKey).toBe(`brand-fonts/${OWNER}/${fontUpload.uploadId}.ttf`);
    expect(assetUploadThumbnailKey(row)).toBeNull();
    expect(env.state.cleanup[0]!.objectKeys).toEqual([row.storageKey]);
    const team = await env.service.offer(scopeOn("business", { isPersonalWorkspace: false }), png(MIB, FP(2)));
    expect(team.status === "upload" && env.state.uploads.get(team.uploadId)!.storageKey).toStartWith(`workspaces/${WORKSPACE}/visual-assets/`);
  });

  test("storage full: refused with used, reserved, limit, available and the plan that fits; nothing reserved", async () => {
    const env = world({ usedBytes: PRO_LIMIT - GIB });
    await offered(env, png(600 * MIB));
    const error = await env.service.offer(scopeOn(), png(600 * MIB, FP(2))).catch((caught) => caught);
    expect(error).toMatchObject({ code: "asset_library_storage_full", kind: "conflict", details: {
      usedBytes: PRO_LIMIT - GIB, reservedBytes: 600 * MIB + ALLOWANCE, limitBytes: PRO_LIMIT, availableBytes: 424 * MIB - ALLOWANCE, requiredTier: "business",
    } });
    expect(env.state.uploads.size).toBe(1);
    expect(env.state.cleanup.length).toBe(1);
  });

  test("a staff override raises the storage limit, and only raises it", async () => {
    const raised = world({ usedBytes: PRO_LIMIT, storageOverrideBytes: PRO_LIMIT + GIB });
    await offered(raised, png(MIB));
    expect(await raised.service.offer(scopeOn(), png(GIB, FP(2))).catch((caught) => caught)).toMatchObject({
      code: "asset_library_storage_full", details: { limitBytes: PRO_LIMIT + GIB },
    });
    const below = world({ usedBytes: PRO_LIMIT - GIB, storageOverrideBytes: GIB });
    await offered(below, png(MIB));
  });

  test("an offer that exactly fills the limit is accepted", async () => {
    const env = world({ usedBytes: PRO_LIMIT - MIB - ALLOWANCE });
    await offered(env, png(MIB));
    expect(env.usage().usedBytes + env.usage().reservedBytes).toBe(PRO_LIMIT);
  });

  test("two offers that together exceed the limit: the second sees the first's reservation and is refused", async () => {
    const env = world({ usedBytes: PRO_LIMIT - GIB });
    const results = await Promise.allSettled([env.service.offer(scopeOn(), png(600 * MIB)), env.service.offer(scopeOn(), png(600 * MIB, FP(2)))]);
    expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    const refused = results.find((result) => result.status === "rejected") as PromiseRejectedResult;
    expect(refused.reason).toMatchObject({ code: "asset_library_storage_full", details: { reservedBytes: 600 * MIB + ALLOWANCE } });
    expect(env.usage().usedBytes + env.usage().reservedBytes).toBeLessThanOrEqual(PRO_LIMIT);
  });

  test("font cap: live validated fonts plus open font uploads at the cap refuse the next font; media still pass", async () => {
    const env = world({ fontSlots: 2 });
    await env.service.offer(scopeOn(), font());
    await expect(env.service.offer(scopeOn(), { ...font(), fingerprint: FP(10) })).rejects.toMatchObject({ code: "asset_library_font_limit_reached", kind: "conflict", details: { limit: 3, requiredTier: "business" } });
    await offered(env, png(MIB));
  });

  test("a duplicate returns the live asset and creates no upload", async () => {
    const env = world();
    env.store.findDuplicate = async (_scope, kind, fingerprint) => (fingerprint === FP(1) ? { kind, assetId: "asset-1" } : null);
    expect(await env.service.offer(scopeOn(), png(MIB))).toEqual({ status: "duplicate", kind: "image", assetId: "asset-1" });
    expect(env.state.uploads.size).toBe(0);
    expect(env.log).toEqual([]);
  });

  test("audio and GIF are accepted at their own size; audio under the Workspace's audio prefix with no tile", async () => {
    const env = world();
    const audio = await offered(env, { filename: "Theme song.mp3", contentType: "audio/mpeg", sizeBytes: MIB, fingerprint: FP(5), audioKind: "sfx" });
    const audioRow = env.state.uploads.get(audio.uploadId)!;
    expect(audioRow).toMatchObject({ kind: "audio", contentType: "audio/mpeg", audioKind: "sfx" });
    expect(audioRow.storageKey).toBe(`workspaces/${WORKSPACE}/audio-assets/${audio.uploadId}.mp3`);
    const gif = await offered(env, { filename: "Loop.gif", contentType: "image/gif", sizeBytes: 5 * MIB, fingerprint: FP(7) });
    expect(env.state.uploads.get(gif.uploadId)).toMatchObject({ kind: "image", contentType: "image/gif" });
    expect(env.usage().reservedBytes).toBe(MIB + 5 * MIB + ALLOWANCE);
  });

  test("an expired row is swept only when one is over a day old", async () => {
    const env = world();
    await offered(env);
    env.state.now = T0 + 2 * 86_400_000;
    await offered(env, png(MIB, FP(2)));
    expect(env.log).toEqual(["lock", "insert", "lock", "sweep", "insert"]);
    expect(env.state.uploads.size).toBe(1);
  });

  test("if signing fails, the reservation is given back", async () => {
    const env = world();
    const service = new AssetUploadService(env.store, { storage: { ...env.storage, presignPut: async () => { throw new Error("r2 down"); } }, now: () => env.state.now });
    await expect(service.offer(scopeOn(), png(MIB))).rejects.toThrow("r2 down");
    expect(env.state.uploads.size).toBe(0);
  });

  describe("refusals", () => {
    test.each([
      ["0 bytes", png(0), "asset_upload_empty", undefined],
      ["2 GiB + 1", png(2 * GIB + 1), "asset_upload_too_large", { maxBytes: 2 * GIB }],
      ["a 21 MiB font", font(21 * MIB), "asset_upload_too_large", { maxBytes: 20 * MIB }],
      ["SVG (the browser converts it to PNG)", { ...png(10), filename: "a.svg", contentType: "image/svg+xml" }, "asset_upload_type_unsupported", { reason: "other" }],
      ["HEIC", { ...png(10), filename: "a.heic", contentType: "image/heic" }, "asset_upload_type_unsupported", { reason: "heic" }],
      ["AVIF", { ...png(10), filename: "a.avif", contentType: "image/avif" }, "asset_upload_type_unsupported", { reason: "avif" }],
      ["MKV", { ...png(10), filename: "a.mkv", contentType: "video/x-matroska" }, "asset_upload_type_unsupported", { reason: "mkv" }],
      ["WebM", { ...png(10), filename: "a.webm", contentType: "video/webm" }, "asset_upload_type_unsupported", { reason: "webm" }],
      ["OGG", { ...png(10), filename: "a.ogg", contentType: "audio/ogg" }, "asset_upload_type_unsupported", { reason: "ogg" }],
      ["WOFF", { ...png(10), filename: "a.woff", contentType: "font/woff" }, "asset_upload_type_unsupported", { reason: "woff" }],
      ["an unknown type", { ...png(10), filename: "a.zip", contentType: "application/zip" }, "asset_upload_type_unsupported", { reason: "other" }],
    ])("%s", async (_name, input, code, details) => {
      const env = world();
      const error = await env.service.offer(scopeOn(), input).catch((caught) => caught);
      expect(error).toMatchObject({ code });
      if (details) expect(error.details).toEqual(details);
      expect(env.state.uploads.size).toBe(0);
    });

    test("a viewer, a Creator Workspace and a team Workspace on Pro are refused before anything is read", async () => {
      const env = world();
      await expect(env.service.offer(scopeOn("pro", { role: "viewer" }), png(MIB))).rejects.toMatchObject({ code: "brand_forbidden" });
      await expect(env.service.offer(scopeOn("creator"), png(MIB))).rejects.toMatchObject({ code: "plan_feature_required", details: { requiredTier: "pro" } });
      await expect(env.service.offer(scopeOn("pro", { isPersonalWorkspace: false }), png(MIB))).rejects.toMatchObject({ code: "plan_feature_required", details: { requiredTier: "business" } });
      expect(env.log).toEqual([]);
    });

    test("refusal logs are structured and name no URL, key or file name", async () => {
      const env = world({ usedBytes: PRO_LIMIT });
      await env.service.offer(scopeOn(), png(MIB)).catch(() => undefined);
      await env.service.offer(scopeOn(), { ...png(10), filename: "secret-name.heic", contentType: "image/heic" }).catch(() => undefined);
      expect(warnings.length).toBe(2);
      for (const line of warnings) {
        expect(JSON.parse(line)).toMatchObject({ level: "warn", message: "asset_upload_refused", workspaceId: WORKSPACE });
        expect(line).not.toContain("Hero shot");
        expect(line).not.toContain("secret-name");
        expect(line).not.toContain("visual-assets");
        expect(line).not.toContain("https://");
      }
    });
  });
});

describe("complete", () => {
  test("an image: HEAD and reads outside the transaction, the tile stored at its key, one publication, the reservation released", async () => {
    const env = world();
    const upload = await offered(env, offerOf(PNG, "Hero shot.png", "image/png"));
    env.put(upload.uploadId, PNG);
    const result = await env.service.complete(scopeOn(), upload.uploadId, { width: 1920, height: 1080, thumbnail: thumbnail(WEBP_TILE) });
    expect(result).toEqual({ kind: "image", assetId: "asset-1" });
    const row = env.state.uploads.get(upload.uploadId)!;
    expect(env.storageCalls.slice(1)).toEqual(["head", "readPrefix", "put"].map((call) => ({ call, inTransaction: false })));
    expect(env.objects.get(assetUploadThumbnailKey(row)!)).toMatchObject({ bytes: WEBP_TILE, contentType: "image/webp" });
    expect(env.published[0]!.facts).toEqual({ title: "Hero shot", width: 1920, height: 1080, durationSec: null, thumbnailStorageKey: assetUploadThumbnailKey(row), font: null });
    expect(row.publishedAssetId).toBe("asset-1");
    expect(env.usage()).toEqual({ usedBytes: PNG.byteLength, reservedBytes: 0 });
  });

  test("a replay answers with the published asset and touches no storage", async () => {
    const env = world();
    const upload = await offered(env, offerOf(PNG, "a.png", "image/png"));
    env.put(upload.uploadId, PNG);
    await env.service.complete(scopeOn(), upload.uploadId, { width: 2, height: 2 });
    const calls = env.storageCalls.length;
    env.state.now = T0 + 2 * 3_600_000;
    expect(await env.service.complete(scopeOn(), upload.uploadId, { width: 2, height: 2 })).toEqual({ kind: "image", assetId: "asset-1" });
    expect(env.storageCalls.length).toBe(calls);
    expect(env.published.length).toBe(1);
  });

  test("a font is read whole and parsed; its face goes to the publication", async () => {
    const env = world();
    const upload = await offered(env, offerOf(FONT, "Anton-Regular.ttf", "font/ttf"));
    env.put(upload.uploadId, FONT);
    expect(await env.service.complete(scopeOn(), upload.uploadId, {})).toEqual({ kind: "font", assetId: "asset-1" });
    expect(env.published[0]!.facts.font).toMatchObject({ format: "ttf", family: expect.any(String) });
    expect(env.storageCalls.slice(1).map((entry) => entry.call)).toEqual(["head", "read"]);
  });

  test("audio publishes with the browser's duration and the file name as the title", async () => {
    const env = world();
    const mp3 = file(ascii("ID3"));
    const upload = await offered(env, offerOf(mp3, "Theme song.mp3", "audio/mpeg", { audioKind: "music" }));
    env.put(upload.uploadId, mp3);
    expect(await env.service.complete(scopeOn(), upload.uploadId, { durationSec: 12.5 })).toEqual({ kind: "audio", assetId: "asset-1" });
    expect(env.published[0]!.facts).toMatchObject({ title: "Theme song", durationSec: 12.5, width: null, height: null, thumbnailStorageKey: null });
  });

  test("after expiry: refused and nothing published", async () => {
    const env = world();
    const upload = await offered(env, offerOf(PNG, "a.png", "image/png"));
    env.put(upload.uploadId, PNG);
    env.state.now = T0 + 3_600_000;
    await expect(env.service.complete(scopeOn(), upload.uploadId, { width: 2, height: 2 })).rejects.toMatchObject({ code: "asset_upload_expired", kind: "conflict" });
    expect(env.published.length).toBe(0);
  });

  test("before the PUT: object missing, and the reservation stays", async () => {
    const env = world();
    const upload = await offered(env, offerOf(PNG, "a.png", "image/png"));
    await expect(env.service.complete(scopeOn(), upload.uploadId, { width: 2, height: 2 })).rejects.toMatchObject({ code: "asset_upload_object_missing" });
    expect(env.usage().reservedBytes).toBe(PNG.byteLength + ALLOWANCE);
  });

  test("a stored size that differs from the offer is refused", async () => {
    const env = world();
    const upload = await offered(env, offerOf(PNG, "a.png", "image/png"));
    env.put(upload.uploadId, file(PNG.subarray(0, 8), 65));
    await expect(env.service.complete(scopeOn(), upload.uploadId, { width: 2, height: 2 })).rejects.toMatchObject({ code: "asset_upload_size_mismatch", kind: "unprocessable" });
    expect(env.published.length).toBe(0);
  });

  test("a stored checksum that differs from the offer's fingerprint, or none at all, is refused", async () => {
    const env = world();
    const upload = await offered(env, offerOf(PNG, "a.png", "image/png"));
    env.put(upload.uploadId, PNG, FP(3));
    await expect(env.service.complete(scopeOn(), upload.uploadId, { width: 2, height: 2 })).rejects.toMatchObject({ code: "asset_upload_checksum_mismatch", kind: "unprocessable" });
    env.put(upload.uploadId, PNG, null);
    await expect(env.service.complete(scopeOn(), upload.uploadId, { width: 2, height: 2 })).rejects.toMatchObject({ code: "asset_upload_checksum_mismatch" });
    expect(env.published.length).toBe(0);
  });

  test("bytes without the declared type's signature are refused: HTML never passes as PNG", async () => {
    const env = world();
    const upload = await offered(env, offerOf(HTML, "a.png", "image/png"));
    env.put(upload.uploadId, HTML);
    await expect(env.service.complete(scopeOn(), upload.uploadId, { width: 2, height: 2 })).rejects.toMatchObject({ code: "asset_upload_invalid", details: { reason: "signature_mismatch" } });
    expect(env.published.length).toBe(0);
  });

  test("a font that does not parse is refused", async () => {
    const env = world();
    const garbage = file(ascii("not a font"), 512);
    const upload = await offered(env, offerOf(garbage, "a.ttf", "font/ttf"));
    env.put(upload.uploadId, garbage);
    await expect(env.service.complete(scopeOn(), upload.uploadId, {})).rejects.toMatchObject({ code: "asset_upload_invalid", details: { reason: "font_unreadable" } });
  });

  test("a font whose format differs from the declared type is refused", async () => {
    const env = world();
    const upload = await offered(env, offerOf(FONT, "Anton.woff2", "font/woff2"));
    env.put(upload.uploadId, FONT);
    await expect(env.service.complete(scopeOn(), upload.uploadId, {})).rejects.toMatchObject({ code: "asset_upload_invalid", details: { reason: "font_unreadable" } });
  });

  test("a tile over the cap or without a WebP/JPEG signature is refused before anything is stored", async () => {
    const env = world();
    const upload = await offered(env, offerOf(PNG, "a.png", "image/png"));
    env.put(upload.uploadId, PNG);
    const oversized = file([...ascii("RIFF"), 0, 0, 0, 0, ...ascii("WEBP")], 262_145);
    await expect(env.service.complete(scopeOn(), upload.uploadId, { width: 2, height: 2, thumbnail: thumbnail(oversized) })).rejects.toMatchObject({ code: "asset_upload_invalid", details: { reason: "thumbnail_size" } });
    await expect(env.service.complete(scopeOn(), upload.uploadId, { width: 2, height: 2, thumbnail: thumbnail(PNG) })).rejects.toMatchObject({ code: "asset_upload_invalid", details: { reason: "thumbnail_signature" } });
    await expect(env.service.complete(scopeOn(), upload.uploadId, { width: 2, height: 2, thumbnail: thumbnail(file([], 400_000)) })).rejects.toMatchObject({ name: "ZodError" });
    expect(env.storageCalls.some((entry) => entry.call === "put")).toBe(false);
  });

  test.each([
    ["an image with a duration", "image/png", PNG, { width: 2, height: 2, durationSec: 1 }],
    ["an image without a size", "image/png", PNG, { thumbnail: thumbnail(WEBP_TILE) }],
    ["a GIF without a duration", "image/gif", file(ascii("GIF89a")), { width: 2, height: 2 }],
    ["a GIF over 60 seconds", "image/gif", file(ascii("GIF89a")), { width: 2, height: 2, durationSec: 61 }],
    ["a video without a duration", "video/mp4", file([0, 0, 0, 24, ...ascii("ftyp")]), { width: 2, height: 2 }],
    ["audio without a duration", "audio/mpeg", file(ascii("ID3")), {}],
    ["audio with a tile", "audio/mpeg", file(ascii("ID3")), { durationSec: 1, thumbnail: thumbnail(WEBP_TILE) }],
    ["a font with a size", "font/ttf", FONT, { width: 2, height: 2 }],
  ])("metadata that does not fit the kind is refused: %s", async (_name, contentType, bytes, body) => {
    const env = world();
    const extension = { "image/png": "png", "image/gif": "gif", "video/mp4": "mp4", "audio/mpeg": "mp3", "font/ttf": "ttf" }[contentType];
    const upload = await offered(env, offerOf(bytes, `a.${extension}`, contentType));
    env.put(upload.uploadId, bytes);
    await expect(env.service.complete(scopeOn(), upload.uploadId, body)).rejects.toMatchObject({ code: "asset_upload_invalid", details: { reason: "metadata_unexpected" } });
    expect(env.storageCalls.some((entry) => entry.call === "head")).toBe(false);
  });

  test("a duplicate race: another row already holds the bytes, so the upload's object and tile are deleted", async () => {
    const env = world();
    const upload = await offered(env, offerOf(PNG, "a.png", "image/png"));
    env.put(upload.uploadId, PNG);
    env.state.existing = "asset-existing";
    expect(await env.service.complete(scopeOn(), upload.uploadId, { width: 2, height: 2, thumbnail: thumbnail(WEBP_TILE) })).toEqual({ kind: "image", assetId: "asset-existing" });
    const row = env.state.uploads.get(upload.uploadId)!;
    expect(env.deleted).toEqual([row.storageKey, assetUploadThumbnailKey(row)!]);
    expect(env.usage()).toEqual({ usedBytes: 0, reservedBytes: 0 });
  });

  test("another Workspace's upload, an unknown id and a malformed id are not found", async () => {
    const env = world();
    const upload = await offered(env, offerOf(PNG, "a.png", "image/png"));
    env.put(upload.uploadId, PNG);
    await expect(env.service.complete(scopeOn("business", { workspaceId: OTHER_WORKSPACE, isPersonalWorkspace: false }), upload.uploadId, { width: 2, height: 2 })).rejects.toMatchObject({ code: "asset_upload_not_found", kind: "missing" });
    await expect(env.service.complete(scopeOn(), "00000000-0000-4000-8000-00000000ffff", { width: 2, height: 2 })).rejects.toMatchObject({ code: "asset_upload_not_found" });
    await expect(env.service.complete(scopeOn(), "not-a-uuid", { width: 2, height: 2 })).rejects.toMatchObject({ code: "asset_upload_not_found" });
  });

  test("a viewer may not complete", async () => {
    const env = world();
    const upload = await offered(env, offerOf(PNG, "a.png", "image/png"));
    await expect(env.service.complete(scopeOn("pro", { role: "viewer" }), upload.uploadId, { width: 2, height: 2 })).rejects.toMatchObject({ code: "brand_forbidden" });
  });
});

describe("cancel", () => {
  test("deletes an open upload at once; a published one stays; unknown and malformed ids succeed; a viewer may not", async () => {
    const env = world();
    const open = await offered(env, offerOf(PNG, "a.png", "image/png"));
    await env.service.cancel(scopeOn(), open.uploadId);
    expect(env.state.uploads.has(open.uploadId)).toBe(false);
    expect(env.usage().reservedBytes).toBe(0);
    const done = await offered(env, offerOf(PNG, "a.png", "image/png"));
    env.put(done.uploadId, PNG);
    await env.service.complete(scopeOn(), done.uploadId, { width: 2, height: 2 });
    await env.service.cancel(scopeOn(), done.uploadId);
    expect(env.state.uploads.get(done.uploadId)!.publishedAssetId).toBe("asset-1");
    await env.service.cancel(scopeOn(), "00000000-0000-4000-8000-00000000ffff");
    await env.service.cancel(scopeOn(), "not-a-uuid");
    await expect(env.service.cancel(scopeOn("pro", { role: "viewer" }), done.uploadId)).rejects.toMatchObject({ code: "brand_forbidden" });
  });

  test("another Workspace cannot cancel the upload", async () => {
    const env = world();
    const upload = await offered(env);
    await env.service.cancel(scopeOn("business", { workspaceId: OTHER_WORKSPACE, isPersonalWorkspace: false }), upload.uploadId);
    expect(env.state.uploads.has(upload.uploadId)).toBe(true);
  });
});

describe("interleavings", () => {
  test("complete stalls after HEAD past expiry while another offer takes the freed space: expired, nothing published, never over the limit", async () => {
    const env = world({ usedBytes: PRO_LIMIT - 64 - ALLOWANCE });
    const upload = await offered(env, offerOf(PNG, "a.png", "image/png"));
    env.put(upload.uploadId, PNG);
    env.pauses.head = gate();
    const completing = env.service.complete(scopeOn(), upload.uploadId, { width: 2, height: 2 });
    await env.pauses.head.arrived;
    env.state.now = T0 + 3_600_000;
    await offered(env, offerOf(file(PNG, 64).map((byte, index) => (index === 63 ? 1 : byte)), "b.png", "image/png"));
    env.pauses.head.open();
    await expect(completing).rejects.toMatchObject({ code: "asset_upload_expired" });
    expect(env.published.length).toBe(0);
    expect(env.usage().usedBytes + env.usage().reservedBytes).toBeLessThanOrEqual(PRO_LIMIT);
  });

  test("cancel wins over a complete that already passed HEAD: complete is not found and nothing is published", async () => {
    const env = world();
    const upload = await offered(env, offerOf(PNG, "a.png", "image/png"));
    env.put(upload.uploadId, PNG);
    env.pauses.head = gate();
    const completing = env.service.complete(scopeOn(), upload.uploadId, { width: 2, height: 2 });
    await env.pauses.head.arrived;
    await env.service.cancel(scopeOn(), upload.uploadId);
    env.pauses.head.open();
    await expect(completing).rejects.toMatchObject({ code: "asset_upload_not_found" });
    expect(env.published.length).toBe(0);
  });

  test("two completes of one upload publish once and answer the same asset", async () => {
    const env = world();
    const upload = await offered(env, offerOf(PNG, "a.png", "image/png"));
    env.put(upload.uploadId, PNG);
    const results = await Promise.all([1, 2].map(() => env.service.complete(scopeOn(), upload.uploadId, { width: 2, height: 2 })));
    expect(results).toEqual([{ kind: "image", assetId: "asset-1" }, { kind: "image", assetId: "asset-1" }]);
    expect(env.published.length).toBe(1);
  });
});

describe("magicMatches", () => {
  test.each([
    ["image/png", PNG, true], ["image/png", HTML, false],
    ["image/jpeg", file([0xff, 0xd8, 0xff]), true], ["image/jpeg", PNG, false],
    ["image/webp", WEBP_TILE, true], ["image/webp", file(ascii("RIFF....WAVE")), false],
    ["image/gif", file(ascii("GIF87a")), true], ["image/gif", file(ascii("GIF89a")), true], ["image/gif", file(ascii("<svg")), false],
    ["video/mp4", file([0, 0, 0, 24, ...ascii("ftypisom")]), true], ["video/quicktime", file([0, 0, 0, 20, ...ascii("ftypqt  ")]), true], ["video/mp4", HTML, false],
    ["audio/mp4", file([0, 0, 0, 24, ...ascii("ftypM4A ")]), true],
    ["audio/mpeg", file(ascii("ID3")), true], ["audio/mpeg", file([0xff, 0xfb, 0x90]), true], ["audio/mpeg", file([0xff, 0xf1]), false],
    ["audio/wav", file(ascii("RIFF....WAVE")), true], ["audio/wav", WEBP_TILE, false],
    ["image/svg+xml", file(ascii("<svg")), false],
  ] as const)("%s", (contentType, bytes, expected) => {
    expect(magicMatches(contentType, bytes.subarray(0, 12))).toBe(expected);
  });
});

describe("publishAssetUploadWithin", () => {
  const row = (over: Partial<AssetUploadRow> = {}): AssetUploadRow => ({
    id: "00000000-0000-4000-8000-0000000000b1", workspaceId: WORKSPACE, createdByUserId: OWNER, kind: "image", filename: "a.png", contentType: "image/png",
    declaredBytes: 64, fingerprint: FP(1), audioKind: null, storageKey: `visual-assets/${OWNER}/u.png`, expiresAt: new Date(T0 + 1000), publishedAssetId: null, ...over,
  });
  const facts = (over: Partial<AssetUploadFacts> = {}): AssetUploadFacts => ({ title: "a", width: 2, height: 2, durationSec: null, thumbnailStorageKey: `visual-assets/${OWNER}/thumbnails/u`, font: null, ...over });
  /** A transaction whose library tables answer from `rows`; every statement is recorded. */
  function tx(rows: { visual?: Record<string, unknown> | null; font?: Record<string, unknown> | null; liveFonts?: unknown[]; audio?: { id: string } | null; tier?: string; status?: string } = {}) {
    const statements: string[] = [];
    const client = {
      $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const text = Prisma.sql(strings, ...(values as Prisma.Sql[])).sql;
        if (text.includes("FOR SHARE")) { statements.push("workspace"); return [{ status: rows.status ?? "active" }]; }
        if (text.includes("pg_advisory_xact_lock")) { statements.push(`owner lock ${values[0]}`); return [{ locked: false }]; }
        if (text.includes("AS \"now\"")) return [{ now: new Date(T0) }];
        throw new Error(`unexpected ${text}`);
      },
      workspace: { findUnique: async () => ({ pricingTier: rows.tier ?? "pro" }) },
      visualAsset: {
        findFirst: async () => rows.visual ?? null,
        create: async ({ data }: { data: Record<string, unknown> }) => { statements.push("visual create"); return { id: "visual-new", fingerprint: data.fingerprint }; },
        updateMany: async () => { statements.push("visual promote"); return { count: 1 }; },
      },
      brandFont: {
        findFirst: async () => rows.font ?? null,
        findMany: async () => (rows.liveFonts ?? []).map((face) => ({ face })),
        create: async () => { statements.push("font create"); return { id: "font-new" }; },
        update: async () => { statements.push("font update"); return { id: (rows.font as { id: string }).id }; },
      },
      audioAsset: {
        findFirst: async () => rows.audio ?? null,
        create: async () => { statements.push("audio create"); return { id: "audio-new" }; },
      },
    };
    return { client: client as never, statements };
  }
  const face = { name: "Anton", file: "", assName: "Anton Regular", weight: 400, style: "normal", ascent: 1.4, descent: 0.3, capHeight: 0.8 };
  const parsed = { family: "Anton", style: "normal", weight: 400, format: "ttf", face } as never;

  test("a new visual is created with the upload's keys under the Workspace row and the owner lock", async () => {
    const { client, statements } = tx();
    expect(await publishAssetUploadWithin(client, scopeOn(), row(), facts())).toEqual({ assetId: "visual-new", unadoptedKeys: [] });
    expect(statements).toEqual(["workspace", `owner lock native-validation-owner:${OWNER}`, "visual create"]);
  });

  test("a Workspace closed while complete checked storage publishes nothing", async () => {
    const { client, statements } = tx({ status: "closed" });
    await expect(publishAssetUploadWithin(client, scopeOn(), row(), facts())).rejects.toMatchObject({ code: "asset_upload_not_found" });
    expect(statements).toEqual(["workspace"]);
  });

  test("a live uploaded visual with these bytes is the answer; the upload's file and tile are unadopted", async () => {
    const { client } = tx({ visual: { id: "visual-live", fingerprint: FP(1), provenance: "uploaded", thumbnailStorageKey: "t" } });
    expect(await publishAssetUploadWithin(client, scopeOn(), row(), facts())).toEqual({ assetId: "visual-live", unadoptedKeys: [row().storageKey, facts().thumbnailStorageKey] });
  });

  test("a generated row with these bytes is promoted: it keeps its own file, and the upload's file is unadopted", async () => {
    const { client, statements } = tx({ visual: { id: "visual-generated", fingerprint: FP(1), provenance: "generated", thumbnailStorageKey: null } });
    expect(await publishAssetUploadWithin(client, scopeOn(), row(), facts())).toEqual({ assetId: "visual-generated", unadoptedKeys: [row().storageKey] });
    expect(statements).toContain("visual promote");
  });

  test("a font at the plan's cap is refused with the plan that fits", async () => {
    const { client, statements } = tx({ liveFonts: [face, face, face] });
    await expect(publishAssetUploadWithin(client, scopeOn(), row({ kind: "font", contentType: "font/ttf" }), facts({ font: parsed, thumbnailStorageKey: null })))
      .rejects.toMatchObject({ code: "asset_library_font_limit_reached", details: { limit: 3, requiredTier: "business" } });
    expect(statements).not.toContain("font create");
  });

  test("a new font is created at the upload's key; an existing live font answers and the upload's file is unadopted", async () => {
    const fresh = tx();
    expect(await publishAssetUploadWithin(fresh.client, scopeOn(), row({ kind: "font", contentType: "font/ttf", storageKey: "f.ttf" }), facts({ font: parsed, thumbnailStorageKey: null })))
      .toEqual({ assetId: "font-new", unadoptedKeys: [] });
    const existing = tx({ font: { id: "font-live", deletedAt: null, face } });
    expect(await publishAssetUploadWithin(existing.client, scopeOn(), row({ kind: "font", contentType: "font/ttf", storageKey: "f.ttf" }), facts({ font: parsed, thumbnailStorageKey: null })))
      .toEqual({ assetId: "font-live", unadoptedKeys: ["f.ttf"] });
  });

  test("audio reuses a live user file of this Workspace, else creates one", async () => {
    const audioRow = row({ kind: "audio", contentType: "audio/mpeg", audioKind: "sfx", storageKey: "a.mp3" });
    expect(await publishAssetUploadWithin(tx().client, scopeOn(), audioRow, facts({ durationSec: 3, thumbnailStorageKey: null }))).toEqual({ assetId: "audio-new", unadoptedKeys: [] });
    expect(await publishAssetUploadWithin(tx({ audio: { id: "audio-live" } }).client, scopeOn(), audioRow, facts({ durationSec: 3, thumbnailStorageKey: null }))).toEqual({ assetId: "audio-live", unadoptedKeys: ["a.mp3"] });
  });
});

describe("the Prisma store", () => {
  /** A client that records each statement in order. */
  function recording(options: { fontFaces?: unknown[]; upload?: Record<string, unknown> | null; hasStaleUploads?: boolean } = {}) {
    const statements: string[] = [];
    const sql = (strings: TemplateStringsArray, ...values: unknown[]) => Prisma.sql(strings, ...(values as Prisma.Sql[])).sql.replace(/\s+/g, " ");
    const client = {
      $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const text = sql(strings, ...values);
        if (text.includes("asset-library-storage") || (text.includes("pg_advisory_xact_lock") && String(values[0]).startsWith("asset-library-storage"))) { statements.push("storage lock"); return [{ locked: false }]; }
        if (text.includes("pg_advisory_xact_lock")) { statements.push("owner lock"); return [{ locked: false }]; }
        if (text.includes("FOR SHARE")) { statements.push("workspace"); return [{ id: WORKSPACE }]; }
        if (text.includes("AS \"hasStaleUploads\"")) {
          statements.push("offer snapshot");
          return [{ clock: new Date(T0), usedBytes: 0n, reservedBytes: 0n, storageOverride: null, openFonts: 0, hasStaleUploads: options.hasStaleUploads ?? false }];
        }
        if (text.includes("AS \"now\"")) { statements.push("clock"); return [{ now: new Date(T0) }]; }
        if (text.includes("FOR UPDATE")) { statements.push("row for update"); return options.upload ? [{ id: options.upload.id }] : []; }
        throw new Error(`unexpected ${text}`);
      },
      $executeRaw: async () => { statements.push("sweep"); return 0; },
      brandFont: { findMany: async () => { statements.push("live fonts"); return (options.fontFaces ?? []).map((face) => ({ face })); } },
      audioAsset: {
        findFirst: async () => { statements.push("audio lookup"); return null; },
        create: async () => { statements.push("audio create"); return { id: "audio-new" }; },
      },
      assetUpload: {
        create: async () => { statements.push("insert"); },
        findFirst: async () => options.upload ?? null,
        findUnique: async () => options.upload ?? null,
        update: async ({ data }: { data: Record<string, unknown> }) => { statements.push(`mark ${JSON.stringify(data)}`); },
        deleteMany: async () => { statements.push("delete"); return { count: 1 }; },
      },
    };
    const database = { ...client, $transaction: async (run: (tx: typeof client) => unknown) => run(client) };
    spies.push(spyOn(cleanup, "admitMediaCleanupObligations").mockImplementation(async () => { statements.push("admit cleanup"); return 1; }));
    return { database: database as never, statements };
  }
  const mp3 = file(ascii("ID3"));
  const storage: AssetUploadStorage = {
    presignPut: async () => "https://r2.test/put",
    head: async () => ({ sizeBytes: mp3.byteLength, sha256: sha(mp3) }),
    readPrefix: async () => mp3.subarray(0, 12),
    read: async () => mp3,
    put: async () => undefined,
    deleteObject: async () => undefined,
  };

  test("offer: storage lock, one snapshot query, the sweep only when stale, insert, cleanup", async () => {
    const clean = recording({ hasStaleUploads: false });
    await new AssetUploadService(prismaAssetUploadStore(clean.database), { storage, now: () => T0 }).offer(scopeOn(), font());
    // The duplicate check reads the live fonts before the transaction.
    expect(clean.statements).toEqual(["live fonts", "storage lock", "offer snapshot", "live fonts", "insert", "admit cleanup"]);

    const stale = recording({ hasStaleUploads: true });
    await new AssetUploadService(prismaAssetUploadStore(stale.database), { storage, now: () => T0 }).offer(scopeOn(), font());
    expect(stale.statements).toEqual(["live fonts", "storage lock", "offer snapshot", "live fonts", "sweep", "insert", "admit cleanup"]);
  });

  test("complete: storage lock, the row for update, clock, the Workspace and owner locks, the library row, the published mark", async () => {
    const upload = { id: "00000000-0000-4000-8000-0000000000b1", workspaceId: WORKSPACE, createdByUserId: OWNER, kind: "audio", filename: "Song.mp3", contentType: "audio/mpeg",
      declaredBytes: BigInt(mp3.byteLength), fingerprint: sha(mp3), audioKind: "music", storageKey: `workspaces/${WORKSPACE}/audio-assets/x.mp3`, expiresAt: new Date(T0 + 1000), publishedAssetId: null };
    const { database, statements } = recording({ upload });
    const service = new AssetUploadService(prismaAssetUploadStore(database), { storage, now: () => T0 });
    expect(await service.complete(scopeOn(), upload.id, { durationSec: 4 })).toEqual({ kind: "audio", assetId: "audio-new" });
    expect(statements).toEqual(["storage lock", "row for update", "clock", "workspace", "owner lock", "audio lookup", "audio create", `mark {"publishedAssetId":"audio-new"}`]);
  });

  test("cancel: storage lock, the row for update, delete", async () => {
    const upload = { id: "00000000-0000-4000-8000-0000000000b1", workspaceId: WORKSPACE, declaredBytes: 1n, publishedAssetId: null };
    const { database, statements } = recording({ upload });
    await new AssetUploadService(prismaAssetUploadStore(database), { storage }).cancel(scopeOn(), upload.id);
    expect(statements).toEqual(["storage lock", "row for update", "delete"]);
  });

  describe("duplicates", () => {
    const rows = [
      { id: "generated", userId: OWNER, fingerprint: FP(1), provenance: "generated", deletedAt: null, kind: "image" },
      { id: "deleted", userId: OWNER, fingerprint: FP(2), provenance: "uploaded", deletedAt: new Date(0), kind: "image" },
      { id: "live", userId: OWNER, fingerprint: FP(3), provenance: "uploaded", deletedAt: null, kind: "video" },
    ];
    /** `findFirst` that applies the equality filters the store passes. */
    const visualAsset = { findFirst: async ({ where }: { where: Record<string, unknown> }) => rows.find((row) => Object.entries(where).every(([key, value]) => (row as Record<string, unknown>)[key] === value)) ?? null };
    const store = prismaAssetUploadStore({ visualAsset } as never);

    test("only a live uploaded file of the owner is a duplicate", async () => {
      expect(await store.findDuplicate(scopeOn(), "video", FP(3))).toEqual({ kind: "video", assetId: "live" });
      expect(await store.findDuplicate(scopeOn(), "image", FP(1))).toBeNull();
      expect(await store.findDuplicate(scopeOn(), "image", FP(2))).toBeNull();
    });

    test("an offer matching only a generated image or a deleted file proceeds to an upload", async () => {
      const env = world();
      env.store.findDuplicate = store.findDuplicate;
      expect((await env.service.offer(scopeOn(), png(MIB, FP(1)))).status).toBe("upload");
      expect((await env.service.offer(scopeOn(), png(MIB, FP(2)))).status).toBe("upload");
      expect(await env.service.offer(scopeOn(), png(MIB, FP(3)))).toEqual({ status: "duplicate", kind: "video", assetId: "live" });
    });

    test("audio is a duplicate only as a live user file of this Workspace", async () => {
      const audio = [
        { id: "mine", workspaceId: WORKSPACE, userId: OWNER, fingerprint: FP(4), deletedAt: null },
        { id: "deleted", workspaceId: WORKSPACE, userId: OWNER, fingerprint: FP(5), deletedAt: new Date(0) },
        { id: "curated", workspaceId: null, userId: null, fingerprint: FP(6), deletedAt: null },
        { id: "elsewhere", workspaceId: OTHER_WORKSPACE, userId: OWNER, fingerprint: FP(7), deletedAt: null },
      ];
      // Applies the equality filters and the `userId: { not: null }` the store passes.
      const matches = (row: Record<string, unknown>, where: Record<string, unknown>) => Object.entries(where).every(([key, value]) =>
        value !== null && typeof value === "object" && "not" in value ? row[key] !== (value as { not: unknown }).not : row[key] === value);
      const audioStore = prismaAssetUploadStore({ audioAsset: { findFirst: async ({ where }: { where: Record<string, unknown> }) => audio.find((row) => matches(row, where)) ?? null } } as never);
      expect(await audioStore.findDuplicate(scopeOn(), "audio", FP(4))).toEqual({ kind: "audio", assetId: "mine" });
      for (const n of [5, 6, 7]) expect(await audioStore.findDuplicate(scopeOn(), "audio", FP(n))).toBeNull();
    });

    test("a font is a duplicate only when it is live and has a valid face", async () => {
      const face = { name: "Anton", file: "", assName: "Anton Regular", weight: 400, style: "normal", ascent: 1.4, descent: 0.3, capHeight: 0.8 };
      const fonts = (found: Array<{ id: string; face: unknown }>) => prismaAssetUploadStore({ brandFont: { findMany: async () => found } } as never);
      expect(await fonts([{ id: "f1", face }]).findDuplicate(scopeOn(), "font", FP(9))).toEqual({ kind: "font", assetId: "f1" });
      expect(await fonts([{ id: "f1", face: null }]).findDuplicate(scopeOn(), "font", FP(9))).toBeNull();
    });
  });
});

describe("libraryStorageUsage", () => {
  function capture(result = { usedBytes: 7n, reservedBytes: 3n }) {
    const seen: Prisma.Sql[] = [];
    const tx = { $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => { seen.push(Prisma.sql(strings, ...(values as Prisma.Sql[]))); return [result]; } };
    return { tx, seen };
  }

  test("one statement, four scalar subqueries, numbers out; an upload reserves until it is published or expires", async () => {
    const { tx, seen } = capture();
    expect(await libraryStorageUsage(tx, scopeOn())).toEqual({ usedBytes: 7, reservedBytes: 3 });
    expect(seen.length).toBe(1);
    const text = seen[0]!.sql;
    expect(text.match(/\(SELECT COALESCE\(SUM\(/g)?.length).toBe(4);
    expect(text).toContain("\"provenance\" = 'uploaded'");
    expect(text).toContain("\"userId\" IS NOT NULL");
    expect(text).toContain("u.\"publishedAssetId\" IS NULL AND u.\"expiresAt\" >");
    expect(text).toContain("AT TIME ZONE 'UTC'");
    expect(text).not.toContain("NativeValidationJob");
  });

  test("a personal Workspace's visuals and fonts are the owner's; a team's are the Workspace's; audio is always the Workspace's", async () => {
    // The first value is the tile allowance each live visual with a thumbnail counts; the fourth from last is an open upload's.
    const personal = capture();
    await libraryStorageUsage(personal.tx, scopeOn());
    expect(personal.seen[0]!.text.match(/"userId" = \$\d+::uuid/g)?.length).toBe(2);
    expect(personal.seen[0]!.values).toEqual([ALLOWANCE, OWNER, OWNER, WORKSPACE, ALLOWANCE, WORKSPACE]);
    const team = capture();
    await libraryStorageUsage(team.tx, scopeOn("business", { isPersonalWorkspace: false }));
    expect(team.seen[0]!.values).toEqual([ALLOWANCE, WORKSPACE, WORKSPACE, WORKSPACE, ALLOWANCE, WORKSPACE]);
    expect(team.seen[0]!.text).not.toContain("\"userId\" =");
  });
});
