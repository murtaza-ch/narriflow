import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { Prisma } from "@prisma/client";
import { analyticsService } from "./analytics.service";
import { libraryStorageUsage } from "./asset-library-storage";
import * as cleanup from "./media-cleanup-admission";
import type { BrandActorScope } from "./brand-ownership";
import { plannedOutputKeys } from "./worker-asset-validation";
import {
  AssetUploadService,
  FAST_PATH_OUTPUT_GRACE_MS,
  FAST_PATH_PUBLISH_WINDOW_MS,
  FAST_PATH_WRITE_WINDOW_MS,
  prismaAssetUploadStore,
  type AssetUploadRow,
  type AssetUploadStore,
  type AssetUploadTransaction,
  type AssetUploadValidation,
} from "./asset-upload.service";

// The service against an in-memory store. The store mirrors the SQL predicates of `asset-library-storage.ts` and the
// Prisma store in JavaScript; PostgreSQL's locks and snapshots are not exercised here (plan section 8).

const OWNER = "00000000-0000-4000-8000-0000000000e1";
const WORKSPACE = "00000000-0000-4000-8000-0000000000a1";
const OTHER_WORKSPACE = "00000000-0000-4000-8000-0000000000a2";
const MIB = 1024 ** 2;
const GIB = 1024 ** 3;
const PRO_LIMIT = 100 * GIB;
const FP = (n: number) => n.toString(16).padStart(64, "0");
const T0 = Date.parse("2026-12-07T10:00:00.000Z");

const scopeOn = (pricingTier = "pro", overrides: Partial<BrandActorScope> = {}): BrandActorScope => ({
  actorUserId: OWNER, workspaceId: WORKSPACE, workspaceOwnerUserId: OWNER, role: "owner", status: "active", pricingTier, isPersonalWorkspace: true, ...overrides,
});

type JobStatus = "queued" | "processing" | "completed" | "failed" | "cancelled";
interface FakeJob { id: string; key: string; status: JobStatus }
interface LiveFile { bytes: number }
const TERMINAL = new Set<JobStatus>(["completed", "failed", "cancelled"]);

/** A pause point: the call waits at `wait()` until the test calls `open()`; `arrived` resolves when it is reached. */
function gate() {
  let open!: () => void, arrive!: () => void;
  const opened = new Promise<void>((resolve) => { open = resolve; });
  const arrived = new Promise<void>((resolve) => { arrive = resolve; });
  return { arrived, open, wait: async () => { arrive(); await opened; } };
}

/** A Workspace's state, the storage lock as a FIFO mutex, and the injected storage and validation. */
function world(options: { usedBytes?: number; fontSlots?: number } = {}) {
  const state = {
    now: T0,
    uploads: new Map<string, AssetUploadRow>(),
    jobs: new Map<string, FakeJob>(),
    files: [{ bytes: options.usedBytes ?? 0 }] as LiveFile[],
    cleanup: [] as Array<{ objectKey: string; notBefore: Date }>,
    outputCleanup: [] as Array<{ objectKeys: readonly string[]; notBefore: Date }>,
  };
  const objects = new Map<string, { sizeBytes: number; contentType: string }>();
  const log: string[] = [];
  const registrations: string[] = [];
  const admittedInputs: unknown[] = [];
  const pauses: { head?: ReturnType<typeof gate>; admit?: ReturnType<typeof gate> } = {};
  let failNextRegistration = false;
  let inTransaction = 0;
  let tail: Promise<void> = Promise.resolve();
  let jobs = 0;

  /** Mirror of `OPEN_ASSET_UPLOAD`. */
  const open = (row: AssetUploadRow) => row.jobId === null
    ? row.expiresAt.getTime() > state.now
    : (() => { const job = state.jobs.get(row.jobId!); return !!job && !TERMINAL.has(job.status); })();
  /** Mirror of `libraryStorageUsage`. */
  const usage = () => ({
    usedBytes: state.files.reduce((sum, file) => sum + file.bytes, 0),
    reservedBytes: [...state.uploads.values()].filter((row) => row.workspaceId === WORKSPACE && open(row)).reduce((sum, row) => sum + row.reservedBytes, 0),
  });

  const client = { marker: "transaction client" } as unknown as Prisma.TransactionClient;
  const store: AssetUploadStore = {
    async transaction(scope, run) {
      inTransaction += 1;
      let release: (() => void) | null = null;
      let saved: { uploads: Map<string, AssetUploadRow>; jobs: Map<string, FakeJob>; cleanup: typeof state.cleanup } | null = null;
      const tx: AssetUploadTransaction = {
        client,
        async lockStorage() {
          const previous = tail;
          let unlock!: () => void;
          tail = new Promise<void>((resolve) => { unlock = resolve; });
          await previous;
          release = unlock;
          saved = { uploads: new Map([...state.uploads].map(([id, row]) => [id, { ...row }])), jobs: new Map([...state.jobs].map(([id, job]) => [id, { ...job }])), cleanup: [...state.cleanup] };
          log.push("lock");
        },
        clock: async () => new Date(state.now),
        async sweepFinished() {
          for (const [id, row] of state.uploads) if (row.jobId === null && row.expiresAt.getTime() < state.now - 86_400_000) state.uploads.delete(id);
        },
        usage: async () => usage(),
        fontSlotsTaken: async () => (options.fontSlots ?? 0) + [...state.uploads.values()].filter((row) => row.kind === "font" && open(row)).length,
        async insert(row) { log.push("insert"); state.uploads.set(row.id, { ...row }); },
        async admitInputCleanup(objectKey, notBefore) { state.cleanup.push({ objectKey, notBefore }); },
        async admitOutputCleanup(objectKeys, notBefore) { log.push("output-cleanup"); state.outputCleanup.push({ objectKeys, notBefore }); },
        async lockUpload(id) { const row = state.uploads.get(id); return row && row.workspaceId === scope.workspaceId ? { ...row } : null; },
        async bindJob(id, jobId) { log.push("bind"); state.uploads.get(id)!.jobId = jobId; },
        async deleteUnbound(id) { if (state.uploads.get(id)?.jobId === null) { log.push("delete"); state.uploads.delete(id); } },
      };
      try {
        return await run(tx);
      } catch (error) {
        if (saved) { state.uploads = saved.uploads; state.jobs = saved.jobs; state.cleanup = saved.cleanup; }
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
  const storage = {
    async head(key: string) {
      storageCalls.push({ call: "head", inTransaction: inTransaction > 0 });
      if (pauses.head) await pauses.head.wait();
      const object = objects.get(key);
      return object ? { etag: "\"e\"", ...object } : null;
    },
    async presignPut(input: { key: string; contentType: string; expiresInSeconds: number }) {
      storageCalls.push({ call: "presign", inTransaction: inTransaction > 0 });
      return `https://r2.test/${input.key}?expires=${input.expiresInSeconds}`;
    },
  };

  const view = (job: FakeJob, replayed: boolean) => ({
    jobId: job.id, kind: "visual" as const, result: null, errorCode: null, replayed,
    status: job.status === "completed" ? "ready" as const : TERMINAL.has(job.status) ? "failed" as const : "pending" as const,
  });
  const validation: AssetUploadValidation = {
    async admitWithin(tx, _scope, input) {
      if (tx !== client || inTransaction === 0) throw new Error("admitted outside the transaction");
      if (pauses.admit) await pauses.admit.wait();
      admittedInputs.push(input);
      const existing = [...state.jobs.values()].find((job) => job.key === input.key);
      const job = existing ?? { id: `job-${++jobs}`, key: input.key, status: "queued" as const };
      state.jobs.set(job.id, job);
      log.push("admit");
      return {
        job: view(job, !!existing),
        registerDispatch: async () => {
          registrations.push(job.id);
          if (failNextRegistration) { failNextRegistration = false; throw new Error("register failed"); }
        },
      };
    },
    async resume(_scope, jobId) {
      const job = state.jobs.get(jobId)!;
      if (!TERMINAL.has(job.status)) registrations.push(job.id);
      return view(job, true);
    },
  };

  const service = new AssetUploadService(store, { storage, validation, now: () => state.now });
  return {
    service, state, log, registrations, admittedInputs, storageCalls, objects, pauses, store, storage, validation, usage,
    failNextRegistration: () => { failNextRegistration = true; },
    put(uploadId: string, override: Partial<{ sizeBytes: number; contentType: string }> = {}) {
      const row = state.uploads.get(uploadId)!;
      objects.set(row.storageKey, { sizeBytes: row.declaredBytes, contentType: row.contentType, ...override });
    },
    /** Publication: the job completes and its file becomes live, in one step. */
    publish(jobId: string, bytes: number) { state.jobs.get(jobId)!.status = "completed"; state.files.push({ bytes }); },
  };
}

const png = (sizeBytes: number, fingerprint = FP(1)) => ({ filename: "Hero shot.png", contentType: "image/png", sizeBytes, fingerprint });
const font = (sizeBytes = 1000) => ({ filename: "Anton.ttf", contentType: "font/ttf", sizeBytes, fingerprint: FP(9) });

let warnings: string[] = [];
const spies: Array<{ mockRestore: () => void }> = [];
beforeEach(() => {
  warnings = [];
  spies.push(spyOn(console, "warn").mockImplementation((line: string) => { warnings.push(line); }));
  spies.push(spyOn(analyticsService, "recordBrandProgramEventBestEffort").mockResolvedValue(undefined));
});
afterEach(() => { for (const spy of spies.splice(0)) spy.mockRestore(); });

async function offered(env: ReturnType<typeof world>, input = png(MIB)) {
  const result = await env.service.offer(scopeOn(), input);
  if (result.status !== "upload") throw new Error("expected an upload");
  return result;
}

describe("offer", () => {
  test("reserves the bytes under the lock, admits the input cleanup and signs the PUT for the time left", async () => {
    const env = world();
    const result = await offered(env);
    const row = env.state.uploads.get(result.uploadId)!;
    expect(row).toMatchObject({ kind: "image", contentType: "image/png", declaredBytes: MIB, reservedBytes: MIB, jobId: null, filename: "Hero shot.png" });
    expect(row.storageKey).toBe(`visual-assets/${OWNER}/uploads/${result.uploadId}.png`);
    expect(result.expiresAt.getTime()).toBe(T0 + 3_600_000);
    expect(result.uploadUrl).toEndWith("?expires=3600");
    expect(env.state.cleanup).toEqual([{ objectKey: row.storageKey, notBefore: new Date(T0 + 3_600_000 + 15 * 60_000) }]);
    expect(env.log).toEqual(["lock", "insert"]);
    expect(env.storageCalls).toEqual([{ call: "presign", inTransaction: false }]);
    expect(env.usage()).toEqual({ usedBytes: 0, reservedBytes: MIB });
  });

  test("a font is keyed under the owner's font prefix; a team Workspace's media under the Workspace", async () => {
    const env = world();
    const fontUpload = await env.service.offer(scopeOn(), font());
    expect(fontUpload.status === "upload" && env.state.uploads.get(fontUpload.uploadId)!.storageKey).toBe(`brand-fonts/${OWNER}/uploads/${fontUpload.status === "upload" ? fontUpload.uploadId : ""}.ttf`);
    const team = await env.service.offer(scopeOn("business", { isPersonalWorkspace: false }), png(MIB, FP(2)));
    expect(team.status === "upload" && env.state.uploads.get(team.uploadId)!.storageKey).toStartWith(`workspaces/${WORKSPACE}/visual-assets/uploads/`);
  });

  test("storage full: refused with used, reserved, limit, available and the plan that fits; nothing reserved", async () => {
    const env = world({ usedBytes: PRO_LIMIT - GIB });
    await offered(env, png(600 * MIB));
    const error = await env.service.offer(scopeOn(), png(600 * MIB, FP(2))).catch((caught) => caught);
    expect(error).toMatchObject({ code: "asset_library_storage_full", kind: "conflict", details: {
      usedBytes: PRO_LIMIT - GIB, reservedBytes: 600 * MIB, limitBytes: PRO_LIMIT, availableBytes: 424 * MIB, requiredTier: "business",
    } });
    expect(env.state.uploads.size).toBe(1);
    expect(env.state.cleanup.length).toBe(1);
  });

  test("an offer that exactly fills the limit is accepted", async () => {
    const env = world({ usedBytes: PRO_LIMIT - MIB });
    await offered(env, png(MIB));
    expect(env.usage().usedBytes + env.usage().reservedBytes).toBe(PRO_LIMIT);
  });

  test("two offers that together exceed the limit: the second sees the first's reservation and is refused", async () => {
    const env = world({ usedBytes: PRO_LIMIT - GIB });
    const results = await Promise.allSettled([env.service.offer(scopeOn(), png(600 * MIB)), env.service.offer(scopeOn(), png(600 * MIB, FP(2)))]);
    expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    const refused = results.find((result) => result.status === "rejected") as PromiseRejectedResult;
    expect(refused.reason).toMatchObject({ code: "asset_library_storage_full", details: { reservedBytes: 600 * MIB } });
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

  test("audio, SVG and GIF are accepted: audio under the Workspace's audio prefix, converted files reserving the PNG ceiling", async () => {
    const env = world();
    const audio = await offered(env, { filename: "Theme song.mp3", contentType: "audio/mpeg", sizeBytes: MIB, fingerprint: FP(5), audioKind: "sfx" } as never);
    expect(env.state.uploads.get(audio.uploadId)).toMatchObject({ kind: "audio", contentType: "audio/mpeg", audioKind: "sfx", reservedBytes: MIB });
    expect(env.state.uploads.get(audio.uploadId)!.storageKey).toBe(`workspaces/${WORKSPACE}/audio-assets/uploads/${audio.uploadId}.mp3`);
    const svg = await offered(env, { filename: "Logo.svg", contentType: "image/svg+xml", sizeBytes: 1000, fingerprint: FP(6) });
    expect(env.state.uploads.get(svg.uploadId)).toMatchObject({ kind: "image", contentType: "image/svg+xml", reservedBytes: 32 * MIB });
    const gif = await offered(env, { filename: "Loop.gif", contentType: "image/gif", sizeBytes: 5 * MIB, fingerprint: FP(7) });
    expect(env.state.uploads.get(gif.uploadId)).toMatchObject({ kind: "image", contentType: "image/gif", reservedBytes: 32 * MIB });
  });

  test("complete admits audio with its kind and the file name, without the extension, as the title", async () => {
    const env = world();
    const audio = await offered(env, { filename: "Theme song.mp3", contentType: "audio/mpeg", sizeBytes: MIB, fingerprint: FP(5), audioKind: "music" } as never);
    env.put(audio.uploadId);
    await env.service.complete(scopeOn(), audio.uploadId);
    expect(env.admittedInputs).toEqual([{ kind: "audio", key: env.state.uploads.get(audio.uploadId)!.storageKey, sizeBytes: MIB, fingerprint: FP(5), contentType: "audio/mpeg", title: "Theme song", audioKind: "music" }]);
  });

  test("if signing fails, the reservation is given back", async () => {
    const env = world();
    const service = new AssetUploadService(env.store, {
      storage: { head: async () => null, presignPut: async () => { throw new Error("r2 down"); } },
      validation: {} as AssetUploadValidation,
      now: () => env.state.now,
    });
    await expect(service.offer(scopeOn(), png(MIB))).rejects.toThrow("r2 down");
    expect(env.state.uploads.size).toBe(0);
  });

  describe("refusals", () => {
    test.each([
      ["0 bytes", png(0), "asset_upload_empty", undefined],
      ["2 GiB + 1", png(2 * GIB + 1), "asset_upload_too_large", { maxBytes: 2 * GIB }],
      ["a 21 MiB font", font(21 * MIB), "asset_upload_too_large", { maxBytes: 20 * MIB }],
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

    test("a font with a licence field is a validation error: the field is gone", async () => {
      const env = world();
      await expect(env.service.offer(scopeOn(), { ...font(), licenseConfirmed: true } as never)).rejects.toMatchObject({ name: "ZodError" });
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
  test("binds the job in the transaction and registers its dispatch after commit, with HEAD outside it", async () => {
    const env = world();
    const { uploadId } = await offered(env);
    env.put(uploadId);
    const job = await env.service.complete(scopeOn(), uploadId);
    expect(job).toMatchObject({ jobId: "job-1", status: "pending" });
    expect(env.state.uploads.get(uploadId)!.jobId).toBe("job-1");
    expect(env.log.slice(-3)).toEqual(["lock", "admit", "bind"]);
    expect(env.registrations).toEqual(["job-1"]);
    expect(env.storageCalls.every((call) => !call.inTransaction)).toBe(true);
  });

  test("a second complete returns the same job and registers it again while it is not terminal", async () => {
    const env = world();
    const { uploadId } = await offered(env);
    env.put(uploadId);
    await env.service.complete(scopeOn(), uploadId);
    expect(await env.service.complete(scopeOn(), uploadId)).toMatchObject({ jobId: "job-1", replayed: true });
    expect(env.registrations).toEqual(["job-1", "job-1"]);
    expect(env.state.jobs.size).toBe(1);
  });

  test("registration fails after commit: the row keeps its job; the next complete returns it and registers; one job", async () => {
    const env = world();
    const { uploadId } = await offered(env);
    env.put(uploadId);
    env.failNextRegistration();
    await expect(env.service.complete(scopeOn(), uploadId)).rejects.toThrow("register failed");
    expect(env.state.uploads.get(uploadId)!.jobId).toBe("job-1");
    expect(await env.service.complete(scopeOn(), uploadId)).toMatchObject({ jobId: "job-1" });
    expect(env.registrations).toEqual(["job-1", "job-1"]);
    expect(env.state.jobs.size).toBe(1);
  });

  test("before the PUT: object missing, and the reservation stays", async () => {
    const env = world();
    const { uploadId } = await offered(env);
    await expect(env.service.complete(scopeOn(), uploadId)).rejects.toMatchObject({ code: "asset_upload_object_missing", kind: "missing" });
    expect(env.state.uploads.has(uploadId)).toBe(true);
  });

  test("a stored size or type that differs from the offer deletes the unbound row and refuses", async () => {
    for (const override of [{ sizeBytes: MIB + 1 }, { contentType: "image/jpeg" }]) {
      const env = world();
      const { uploadId } = await offered(env);
      env.put(uploadId, override);
      await expect(env.service.complete(scopeOn(), uploadId)).rejects.toMatchObject({ code: "asset_upload_size_mismatch" });
      expect(env.state.uploads.has(uploadId)).toBe(false);
      expect(env.state.jobs.size).toBe(0);
    }
  });

  test("another Workspace's upload, an unknown id and a malformed id are not found", async () => {
    const env = world();
    const { uploadId } = await offered(env);
    env.put(uploadId);
    await expect(env.service.complete(scopeOn("pro", { workspaceId: OTHER_WORKSPACE }), uploadId)).rejects.toMatchObject({ code: "asset_upload_not_found" });
    await expect(env.service.complete(scopeOn(), "00000000-0000-4000-8000-000000000999")).rejects.toMatchObject({ code: "asset_upload_not_found" });
    await expect(env.service.complete(scopeOn(), "not-a-uuid")).rejects.toMatchObject({ code: "asset_upload_not_found" });
    expect(env.state.jobs.size).toBe(0);
  });

  test("after expiry with no job: expired, nothing admitted", async () => {
    const env = world();
    const { uploadId, expiresAt } = await offered(env);
    env.put(uploadId);
    env.state.now = expiresAt.getTime();
    await expect(env.service.complete(scopeOn(), uploadId)).rejects.toMatchObject({ code: "asset_upload_expired", kind: "conflict" });
    expect(env.state.jobs.size).toBe(0);
  });

  test("an upload whose job failed returns the failed job and creates nothing", async () => {
    const env = world();
    const { uploadId } = await offered(env);
    env.put(uploadId);
    await env.service.complete(scopeOn(), uploadId);
    env.state.jobs.get("job-1")!.status = "failed";
    expect(await env.service.complete(scopeOn(), uploadId)).toMatchObject({ jobId: "job-1", status: "failed" });
    expect(env.state.jobs.size).toBe(1);
    expect(env.registrations).toEqual(["job-1"]);
  });

  test("a viewer may not complete", async () => {
    const env = world();
    await expect(env.service.complete(scopeOn("pro", { role: "viewer" }), "00000000-0000-4000-8000-000000000999")).rejects.toMatchObject({ code: "brand_forbidden" });
  });
});

describe("cancel", () => {
  test("deletes an unbound upload at once; unknown and malformed ids succeed; a viewer may not", async () => {
    const env = world();
    const { uploadId } = await offered(env);
    await env.service.cancel(scopeOn(), uploadId);
    expect(env.state.uploads.size).toBe(0);
    expect(env.usage().reservedBytes).toBe(0);
    await env.service.cancel(scopeOn(), uploadId);
    await env.service.cancel(scopeOn(), "not-a-uuid");
    await expect(env.service.cancel(scopeOn("pro", { role: "viewer" }), uploadId)).rejects.toMatchObject({ code: "brand_forbidden" });
  });

  test("another Workspace cannot cancel the upload", async () => {
    const env = world();
    const { uploadId } = await offered(env);
    await env.service.cancel(scopeOn("pro", { workspaceId: OTHER_WORKSPACE }), uploadId);
    expect(env.state.uploads.has(uploadId)).toBe(true);
  });
});

describe("interleavings", () => {
  test("complete stalls after HEAD past expiry while another offer takes the freed space: expired, no job, never over the limit", async () => {
    const env = world({ usedBytes: PRO_LIMIT - GIB });
    const first = await offered(env, png(GIB));
    env.put(first.uploadId);
    const head = gate();
    env.pauses.head = head;
    const stalled = env.service.complete(scopeOn(), first.uploadId);
    await head.arrived;
    env.pauses.head = undefined;
    env.state.now = first.expiresAt.getTime() + 1;
    await offered(env, png(GIB, FP(2)));
    const usageAfterSecondOffer = env.usage();
    expect(usageAfterSecondOffer.usedBytes + usageAfterSecondOffer.reservedBytes).toBe(PRO_LIMIT);
    head.open();
    await expect(stalled).rejects.toMatchObject({ code: "asset_upload_expired" });
    expect(env.state.jobs.size).toBe(0);
    expect(env.state.uploads.get(first.uploadId)!.jobId).toBeNull();
    const total = env.usage();
    expect(total.usedBytes + total.reservedBytes).toBeLessThanOrEqual(PRO_LIMIT);
  });

  test("cancel wins over a complete that already passed HEAD: complete is not found and no job exists", async () => {
    const env = world();
    const { uploadId } = await offered(env);
    env.put(uploadId);
    const head = gate();
    env.pauses.head = head;
    const completing = env.service.complete(scopeOn(), uploadId);
    await head.arrived;
    await env.service.cancel(scopeOn(), uploadId);
    head.open();
    await expect(completing).rejects.toMatchObject({ code: "asset_upload_not_found" });
    expect(env.state.jobs.size).toBe(0);
  });

  test("cancel before complete starts: complete is not found", async () => {
    const env = world();
    const { uploadId } = await offered(env);
    env.put(uploadId);
    await env.service.cancel(scopeOn(), uploadId);
    await expect(env.service.complete(scopeOn(), uploadId)).rejects.toMatchObject({ code: "asset_upload_not_found" });
  });

  test("complete wins: the cancel is a no-op and the job exists", async () => {
    const env = world();
    const { uploadId } = await offered(env);
    env.put(uploadId);
    const admit = gate();
    env.pauses.admit = admit;
    const completing = env.service.complete(scopeOn(), uploadId);
    await admit.arrived;
    // The complete holds the storage lock; the cancel queues behind it.
    const cancelling = env.service.cancel(scopeOn(), uploadId);
    admit.open();
    await Promise.all([completing, cancelling]);
    expect(env.state.uploads.get(uploadId)!.jobId).toBe("job-1");
    expect(env.state.jobs.size).toBe(1);
    expect(env.log.filter((entry) => entry === "delete")).toEqual([]);
  });

  test("usage read while a publication commits: the bytes are reserved before and used after, the same total", async () => {
    const env = world({ usedBytes: 5 * GIB });
    const { uploadId } = await offered(env, png(GIB));
    env.put(uploadId);
    await env.service.complete(scopeOn(), uploadId);
    const before = env.usage();
    env.publish("job-1", GIB);
    const after = env.usage();
    expect(before).toEqual({ usedBytes: 5 * GIB, reservedBytes: GIB });
    expect(after).toEqual({ usedBytes: 6 * GIB, reservedBytes: 0 });
    expect(before.usedBytes + before.reservedBytes).toBe(after.usedBytes + after.reservedBytes);
  });

  test("a reservation ends at expiresAt with no write; a cancel ends it at once; a bound one lasts until its job is terminal", async () => {
    const env = world();
    const expiring = await offered(env, png(MIB));
    const cancelled = await offered(env, png(2 * MIB, FP(2)));
    const bound = await offered(env, png(4 * MIB, FP(3)));
    expect(env.usage().reservedBytes).toBe(7 * MIB);
    await env.service.cancel(scopeOn(), cancelled.uploadId);
    expect(env.usage().reservedBytes).toBe(5 * MIB);
    env.put(bound.uploadId);
    await env.service.complete(scopeOn(), bound.uploadId);
    const rows = JSON.stringify([...env.state.uploads.values()]);
    env.state.now = expiring.expiresAt.getTime();
    expect(env.usage().reservedBytes).toBe(4 * MIB);
    expect(JSON.stringify([...env.state.uploads.values()])).toBe(rows);
    env.state.jobs.get("job-1")!.status = "processing";
    expect(env.usage().reservedBytes).toBe(4 * MIB);
    env.state.jobs.get("job-1")!.status = "failed";
    expect(env.usage().reservedBytes).toBe(0);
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
        if (text.includes("pg_advisory_xact_lock")) { statements.push("storage lock"); return [{ locked: false }]; }
        if (text.includes("AS \"hasStaleUploads\"")) {
          statements.push("offer snapshot");
          return [{ clock: new Date(T0), usedBytes: 0n, reservedBytes: 0n, openFonts: 0, hasStaleUploads: options.hasStaleUploads ?? false }];
        }
        if (text.includes("AS \"now\"")) { statements.push("clock"); return [{ now: new Date(T0) }]; }
        if (text.includes("\"usedBytes\"")) { statements.push("usage"); return [{ usedBytes: 0n, reservedBytes: 0n }]; }
        if (text.includes("COUNT(*)")) { statements.push("open font uploads"); return [{ count: 0 }]; }
        if (text.includes("FOR UPDATE")) { statements.push("row for update"); return options.upload ? [{ id: options.upload.id }] : []; }
        throw new Error(`unexpected ${text}`);
      },
      $executeRaw: async () => { statements.push("sweep"); return 0; },
      brandFont: { findMany: async () => { statements.push("live fonts"); return (options.fontFaces ?? []).map((face) => ({ face })); } },
      assetUpload: {
        create: async () => { statements.push("insert"); },
        findFirst: async () => options.upload ?? null,
        findUnique: async () => options.upload ?? null,
        update: async () => { statements.push("bind"); },
        deleteMany: async () => { statements.push("delete"); return { count: 1 }; },
      },
    };
    const database = { ...client, $transaction: async (run: (tx: typeof client) => unknown) => run(client) };
    spies.push(spyOn(cleanup, "admitMediaCleanupObligations").mockImplementation(async () => { statements.push("admit cleanup"); return 1; }));
    return { database: database as never, statements };
  }
  const storage = { head: async () => ({ etag: "\"e\"", sizeBytes: 1000, contentType: "font/ttf" }), presignPut: async () => "https://r2.test/put" };

  test("offer: storage lock, single snapshot query, lazy sweep only when stale, insert, cleanup", async () => {
    const clean = recording({ hasStaleUploads: false });
    const cleanService = new AssetUploadService(prismaAssetUploadStore(clean.database), { storage, validation: {} as AssetUploadValidation, now: () => T0 });
    await cleanService.offer(scopeOn(), font());
    // The duplicate check reads the live fonts before the transaction; sweep is skipped when no stale rows exist.
    expect(clean.statements).toEqual(["live fonts", "storage lock", "offer snapshot", "live fonts", "insert", "admit cleanup"]);

    const stale = recording({ hasStaleUploads: true });
    const staleService = new AssetUploadService(prismaAssetUploadStore(stale.database), { storage, validation: {} as AssetUploadValidation, now: () => T0 });
    await staleService.offer(scopeOn(), font());
    expect(stale.statements).toEqual(["live fonts", "storage lock", "offer snapshot", "live fonts", "sweep", "insert", "admit cleanup"]);
  });

  test("complete: storage lock, the row for update, clock, admission, bind", async () => {
    const upload = { id: "00000000-0000-4000-8000-0000000000b1", workspaceId: WORKSPACE, createdByUserId: OWNER, kind: "font", filename: "Anton.ttf", contentType: "font/ttf",
      declaredBytes: 1000n, reservedBytes: 1000n, fingerprint: FP(9), audioKind: null, storageKey: `brand-fonts/${OWNER}/uploads/x.ttf`, expiresAt: new Date(T0 + 1000), jobId: null };
    const { database, statements } = recording({ upload });
    const admitted: unknown[] = [];
    const validation: AssetUploadValidation = {
      admitWithin: async (_tx, _scope, input, object) => { statements.push("admit"); admitted.push({ input, object }); return { job: { jobId: "job-1" } as never, registerDispatch: async () => { statements.push("register"); } }; },
      resume: async () => { throw new Error("not bound"); },
    };
    const service = new AssetUploadService(prismaAssetUploadStore(database), { storage, validation });
    await service.complete(scopeOn(), upload.id);
    expect(statements).toEqual(["storage lock", "row for update", "clock", "admit", "bind", "register"]);
    expect(admitted[0]).toEqual({
      input: { kind: "font", key: upload.storageKey, sizeBytes: 1000, fingerprint: FP(9), contentType: "font/ttf" },
      object: { etag: "\"e\"", sizeBytes: 1000, contentType: "font/ttf" },
    });
  });

  test("cancel: storage lock, the row for update, delete", async () => {
    const upload = { id: "00000000-0000-4000-8000-0000000000b1", workspaceId: WORKSPACE, declaredBytes: 1n, reservedBytes: 1n, jobId: null };
    const { database, statements } = recording({ upload });
    const service = new AssetUploadService(prismaAssetUploadStore(database), { storage, validation: {} as AssetUploadValidation });
    await service.cancel(scopeOn(), upload.id);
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

  describe("synchronous Worker validation fast path", () => {
    test("publishes directly when validateDirect succeeds, skips Modal dispatch, and cleans up the temp upload", async () => {
      const w = world();
      const deleted: string[] = [];
      const directService = new AssetUploadService(w.store, {
        storage: { ...w.storage, deleteObject: async (key) => { deleted.push(key); } },
        validation: {
          ...w.validation,
          async publishDirectWithin(_tx, _scope, _input, _object, outcome) {
            expect(outcome.mode).toBe("validated");
            return {
              job: { jobId: "direct-job-1", kind: "font", status: "ready", result: { assetId: "font-1", fingerprint: FP(1) }, errorCode: null, replayed: false },
              unadoptedKeys: [],
            };
          },
        },
        validateDirect: async (request) => ({
          mode: "validated",
          publishedKey: plannedOutputKeys(request.input, request.attemptId).publishedKey,
          thumbnailKey: null,
          evidence: {
            kind: "font", sha256: FP(1), byteLength: 1024, format: "ttf", family: "Inter", style: "Regular", weight: 400,
            face: { name: "Inter", file: "", assName: "Inter Regular", weight: 400, style: "normal", ascent: 0.9, descent: 0.2, capHeight: 0.7 },
          },
        }),
        now: () => w.state.now,
      });

      const offered = await directService.offer(scopeOn(), { filename: "Inter.ttf", contentType: "font/ttf", sizeBytes: 1024, fingerprint: FP(1) });
      expect(offered.status).toBe("upload");
      if (offered.status !== "upload") throw new Error("expected upload");
      const uploadRow = w.state.uploads.get(offered.uploadId)!;
      w.objects.set(uploadRow.storageKey, { sizeBytes: 1024, contentType: "font/ttf" });

      const completed = await directService.complete(scopeOn(), offered.uploadId);
      expect(completed).toMatchObject({ jobId: "direct-job-1", status: "ready", kind: "font" });
      expect(w.admittedInputs).toHaveLength(0);
      expect(w.registrations).toHaveLength(0);
      expect(deleted).toEqual([uploadRow.storageKey]);
    });

    test("admits the outputs' cleanup before validating, and deletes nothing when the publication's commit fails", async () => {
      const w = world();
      const deleted: string[] = [];
      const seen: Array<{ attemptId: string; keys: readonly string[] }> = [];
      const service = new AssetUploadService(w.store, {
        storage: { ...w.storage, deleteObject: async (key) => { deleted.push(key); } },
        validation: { ...w.validation, publishDirectWithin: async () => { throw new Error("connection lost at commit"); } },
        validateDirect: async (request) => {
          // The obligation is already committed when the attempt starts writing.
          seen.push({ attemptId: request.attemptId, keys: w.state.outputCleanup.at(-1)?.objectKeys ?? [] });
          const keys = plannedOutputKeys(request.input, request.attemptId);
          return { mode: "validated", publishedKey: keys.publishedKey, thumbnailKey: keys.thumbnailKey, evidence: {} as never };
        },
        now: () => w.state.now,
      });
      const offered = await service.offer(scopeOn(), png(2048));
      if (offered.status !== "upload") throw new Error("expected upload");
      w.put(offered.uploadId);

      await expect(service.complete(scopeOn(), offered.uploadId)).rejects.toThrow("connection lost at commit");
      expect(seen).toHaveLength(1);
      const planned = plannedOutputKeys({ kind: "visual", key: w.state.uploads.get(offered.uploadId)!.storageKey, contentType: "image/png" }, seen[0]!.attemptId);
      expect(seen[0]!.keys).toEqual(planned.all);
      expect(planned.all).toHaveLength(2);
      expect(w.state.outputCleanup[0]!.notBefore.getTime()).toBe(T0 + FAST_PATH_OUTPUT_GRACE_MS);
      expect(deleted).toEqual([]);
    });

    test("a publication later than its window adopts nothing, re-admits its outputs' cleanup, and hands the upload on", async () => {
      const w = world();
      let clock: { mockRestore(): void } | null = null;
      let planned: readonly string[] = [];
      const service = new AssetUploadService(w.store, {
        storage: w.storage,
        validation: { ...w.validation, publishDirectWithin: async () => { throw new Error("must not adopt late"); } },
        validateDirect: async (request) => {
          // The attempt outlived the publish window, on both the database clock and the Worker clock.
          w.state.now += FAST_PATH_PUBLISH_WINDOW_MS + 1;
          const late = Date.now() + FAST_PATH_PUBLISH_WINDOW_MS + 1;
          clock = spyOn(Date, "now").mockReturnValue(late);
          planned = plannedOutputKeys(request.input, request.attemptId).all;
          const keys = plannedOutputKeys(request.input, request.attemptId);
          return { mode: "validated", publishedKey: keys.publishedKey, thumbnailKey: keys.thumbnailKey, evidence: {} as never };
        },
        now: () => w.state.now,
      });
      const offered = await service.offer(scopeOn(), png(2048));
      if (offered.status !== "upload") throw new Error("expected upload");
      w.put(offered.uploadId);
      try {
        expect((await service.complete(scopeOn(), offered.uploadId)).status).toBe("pending");
      } finally {
        clock?.mockRestore();
      }
      expect(w.admittedInputs).toHaveLength(1);
      // A fresh obligation per output, due now: one that ran before a slow write landed would have missed it.
      expect(planned).toHaveLength(2);
      for (const key of planned) expect(w.state.cleanup).toContainEqual({ objectKey: key, notBefore: new Date(w.state.now) });
      expect(FAST_PATH_OUTPUT_GRACE_MS).toBeGreaterThan(FAST_PATH_PUBLISH_WINDOW_MS + FAST_PATH_WRITE_WINDOW_MS);
    });

    test("a complete whose object a concurrent complete already published answers that job", async () => {
      const w = world();
      const offered = await w.service.offer(scopeOn(), png(2048));
      if (offered.status !== "upload") throw new Error("expected upload");
      // The other request bound the row and removed the object between this request's read and its HEAD.
      w.state.jobs.set("job-other", { id: "job-other", key: "k", status: "completed" });
      const original = w.store.find;
      let reads = 0;
      w.store.find = async (workspaceId, id) => {
        reads += 1;
        const row = await original(workspaceId, id);
        if (reads === 1 && row) return { ...row, jobId: null };
        return row ? { ...row, jobId: "job-other" } : null;
      };
      expect(await w.service.complete(scopeOn(), offered.uploadId)).toMatchObject({ jobId: "job-other", status: "ready" });
    });

    test("falls back to Modal admitWithin when validateDirect returns fallback", async () => {
      const w = world();
      const fallbackService = new AssetUploadService(w.store, {
        storage: w.storage,
        validation: {
          ...w.validation,
          publishDirectWithin: async () => { throw new Error("should not be called on fallback"); },
        },
        validateDirect: async () => ({ mode: "fallback" }),
        now: () => w.state.now,
      });

      const offered = await fallbackService.offer(scopeOn(), { filename: "logo.svg", contentType: "image/svg+xml", sizeBytes: 512, fingerprint: FP(2) });
      if (offered.status !== "upload") throw new Error("expected upload");
      const uploadRow = w.state.uploads.get(offered.uploadId)!;
      w.objects.set(uploadRow.storageKey, { sizeBytes: 512, contentType: "image/svg+xml" });

      const completed = await fallbackService.complete(scopeOn(), offered.uploadId);
      expect(completed.status).toBe("pending");
      expect(w.admittedInputs).toHaveLength(1);
      expect(w.registrations).toHaveLength(1);
    });
  });
});

describe("libraryStorageUsage", () => {
  function capture(result = { usedBytes: 7n, reservedBytes: 3n }) {
    const seen: Prisma.Sql[] = [];
    const tx = { $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => { seen.push(Prisma.sql(strings, ...(values as Prisma.Sql[]))); return [result]; } };
    return { tx, seen };
  }

  test("one statement, four scalar subqueries, numbers out", async () => {
    const { tx, seen } = capture();
    expect(await libraryStorageUsage(tx, scopeOn())).toEqual({ usedBytes: 7, reservedBytes: 3 });
    expect(seen.length).toBe(1);
    const text = seen[0]!.sql;
    expect(text.match(/\(SELECT COALESCE\(SUM\(/g)?.length).toBe(4);
    expect(text).toContain("\"provenance\" = 'uploaded'");
    expect(text).toContain("\"userId\" IS NOT NULL");
    expect(text).toContain("j.\"status\" NOT IN ('completed','failed','cancelled')");
    expect(text).toContain("AT TIME ZONE 'UTC'");
  });

  test("a personal Workspace's visuals and fonts are the owner's; a team's are the Workspace's; audio is always the Workspace's", async () => {
    const personal = capture();
    await libraryStorageUsage(personal.tx, scopeOn());
    expect(personal.seen[0]!.text.match(/"userId" = \$\d+::uuid/g)?.length).toBe(2);
    expect(personal.seen[0]!.values).toEqual([OWNER, OWNER, WORKSPACE, WORKSPACE]);
    const team = capture();
    await libraryStorageUsage(team.tx, scopeOn("business", { isPersonalWorkspace: false }));
    expect(team.seen[0]!.values).toEqual([WORKSPACE, WORKSPACE, WORKSPACE, WORKSPACE]);
    expect(team.seen[0]!.text).not.toContain("\"userId\" =");
  });
});
