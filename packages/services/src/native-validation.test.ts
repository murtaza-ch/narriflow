import { afterEach, describe, expect, spyOn, test } from "bun:test";
import * as dispatch from "./execution-dispatch";
import type { BrandActorScope } from "./brand-ownership";
import { NativeValidationService, type NativeValidationCommit } from "./native-validation";

const OWNER = "00000000-0000-4000-8000-0000000000e1";
const WORKSPACE = "00000000-0000-4000-8000-0000000000a1";
const JOB = "00000000-0000-4000-8000-0000000000f1";
const FINGERPRINT = "a4ba3a92350ebb031da0cb47630ac49eb265082ca1bc0450442f4a83ab947cab";
const INPUT_HASH = "c".repeat(64);
const scopeOn = (pricingTier: string): BrandActorScope => ({
  actorUserId: OWNER, workspaceId: WORKSPACE, workspaceOwnerUserId: OWNER, role: "owner", status: "active", pricingTier, isPersonalWorkspace: true,
});

const face = { name: "Anton", file: "", assName: "Anton Regular", weight: 400, style: "normal", ascent: 1.4, descent: 0.3, capHeight: 0.8 };
const fontEvidence = { kind: "font", sha256: FINGERPRINT, byteLength: 1000, format: "ttf", family: "Anton", style: "Regular", weight: 400, face };

describe("admission needs the upload entitlement, for fonts and for uploaded images and video", () => {
  const font = { kind: "font" as const, key: `brand-fonts/${OWNER}/a.ttf`, contentType: "font/ttf" as const, sizeBytes: 1000, fingerprint: FINGERPRINT, licenseConfirmed: true as const };
  const visual = { kind: "visual" as const, key: `visual-assets/${OWNER}/a.png`, contentType: "image/png" as const, sizeBytes: 1000, fingerprint: FINGERPRINT, title: "Hero", provenance: "uploaded" as const };

  test("a Creator is refused for both after the replay lookup finds nothing, and before any storage read", async () => {
    const lookups: string[] = [];
    const database = { nativeValidationJob: { findUnique: async () => { lookups.push("replay"); return null; } } };
    const service = new NativeValidationService(database as never, { head: async () => { throw new Error("storage reached"); }, register: async () => {} });
    for (const input of [font, visual]) {
      await expect(service.admit(scopeOn("creator"), input)).rejects.toMatchObject({ code: "plan_feature_required", details: { feature: "brand.customFonts" } });
    }
    expect(lookups).toEqual(["replay", "replay"]);
  });

  test("a retry of an accepted upload still answers with its job after a downgrade to Creator", async () => {
    const job = { id: JOB, status: "completed", kind: "brand_font", result: { id: "font-1" }, errorCode: null };
    const database = { nativeValidationJob: { findUnique: async () => job } };
    const service = new NativeValidationService(database as never, { head: async () => { throw new Error("storage reached"); }, register: async () => {} });
    const internals = service as unknown as { registerJob: () => Promise<string[]>; confirm: () => Promise<void> };
    (database as unknown as { $transaction: (body: (tx: unknown) => unknown) => unknown }).$transaction = (body) => body({});
    internals.registerJob = async () => [];
    internals.confirm = async () => {};
    for (const input of [font, visual]) {
      await expect(service.admit(scopeOn("creator"), input)).resolves.toMatchObject({ jobId: JOB, status: "ready", replayed: true });
    }
  });

  test("a member without brand management is refused before the replay lookup", async () => {
    const service = new NativeValidationService({} as never, { head: async () => { throw new Error("storage reached"); }, register: async () => {} });
    await expect(service.admit({ ...scopeOn("pro"), role: "viewer" }, font)).rejects.toMatchObject({ code: "brand_forbidden" });
  });

  test("a Pro passes the entitlement and goes on to the replay lookup", async () => {
    const service = new NativeValidationService({ nativeValidationJob: { findUnique: async () => { throw new Error("replay lookup reached"); } } } as never, { head: async () => ({}) as never, register: async () => {} });
    for (const input of [font, visual]) {
      await expect(service.admit(scopeOn("pro"), input)).rejects.toThrow("replay lookup reached");
    }
  });
});

/** A started validation job whose binary and probe are both sealed, and the rows publication reads and writes. */
function publishing(options: { kind: "font"; tier?: string; liveFaces?: unknown[]; existing?: Record<string, unknown> | null }) {
  const log: string[] = [];
  const writes: Array<{ table: string; data: Record<string, unknown> }> = [];
  const input = { kind: "font", key: `brand-fonts/${OWNER}/a.ttf`, contentType: "font/ttf", sizeBytes: 1000, fingerprint: FINGERPRINT, licenseConfirmed: true };
  const evidence = fontEvidence;
  const job = {
    id: JOB, workspaceId: WORKSPACE, createdByUserId: OWNER, ownerUserId: OWNER, ownerWorkspaceId: null, status: "processing", attemptToken: "t1", executorOwner: "x",
    generation: 1, deploymentEpoch: 1, inputHash: INPUT_HASH, input, maxAttempts: 3, chargedAttempts: 1, createdAt: new Date(0), retryAt: null, operationDeadlineAt: new Date(1e13),
    leaseExpiresAt: new Date(1e13),
    result: { binary: { artifactId: "bin", storageKey: "execution/out.bin" }, evidence, probeArtifactId: "probe" },
  };
  const tx = {
    $queryRaw: async () => [{ now: new Date(1e12) }],
    nativeValidationJob: {
      findFirst: async () => job,
      update: async ({ data }: { data: Record<string, unknown> }) => { log.push(`job.${String(data.status)}`); writes.push({ table: "job", data }); return job; },
    },
    executionArtifact: { findFirst: async () => ({ id: "probe" }) },
    workspace: { findUnique: async () => ({ pricingTier: options.tier ?? "pro" }) },
    brandFont: {
      findFirst: async () => options.existing ?? null,
      findMany: async () => (options.liveFaces ?? []).map((value) => ({ face: value })),
      create: async ({ data }: { data: Record<string, unknown> }) => { log.push("font.create"); writes.push({ table: "font", data }); return { id: "font", fingerprint: FINGERPRINT }; },
      update: async ({ data }: { data: Record<string, unknown> }) => { log.push("font.update"); writes.push({ table: "font", data }); return { id: "font", fingerprint: FINGERPRINT }; },
    },
  };
  const service = new NativeValidationService({} as never, { head: async () => ({}) as never, register: async () => {} });
  const commit: NativeValidationCommit = {
    artifactId: "bin", role: "validated_font", storageKey: "execution/out.bin",
    contentType: input.contentType, byteLength: 1000n, sha256: FINGERPRINT, etag: "e", bindingHash: INPUT_HASH,
  };
  const context = { attemptToken: "t1", owner: "x", reference: { deploymentEpoch: 1, generation: 1 } };
  return { log, writes, run: () => service.commitArtifactExecution(tx as never, { id: JOB, attemptToken: "t1", generation: 1, deploymentEpoch: 1 }, context as never, commit) };
}

describe("publishing a validated upload", () => {
  const spies: Array<{ mockRestore: () => void }> = [];
  afterEach(() => { for (const spy of spies.splice(0)) spy.mockRestore(); });
  const stubDispatch = () => spies.push(spyOn(dispatch, "appendExecutionDispatch").mockResolvedValue({ reference: { dispatchId: "d1" } } as never));
  const validFaces = (count: number) => Array.from({ length: count }, () => face);

  test("a font over the plan's cap settles as failed with its own code and publishes nothing", async () => {
    stubDispatch();
    const { run, log, writes } = publishing({ kind: "font", tier: "pro", liveFaces: validFaces(3) });
    await run();
    expect(log).toEqual(["job.failed"]);
    expect(writes[0]!.data).toMatchObject({ status: "failed", errorCode: "brand_font_cap_reached", executorOwner: null, leaseExpiresAt: null });
  });

  test("a Creator, whose cap is zero, publishes no font either", async () => {
    stubDispatch();
    const { run, log } = publishing({ kind: "font", tier: "creator", liveFaces: [] });
    await run();
    expect(log).toEqual(["job.failed"]);
  });

  test("a font under the cap publishes; fonts with no validated face do not count", async () => {
    stubDispatch();
    const { run, log, writes } = publishing({ kind: "font", tier: "pro", liveFaces: [face, { name: "broken" }] });
    await run();
    expect(log).toEqual(["font.create", "job.completed"]);
    expect(writes[0]!.data).toMatchObject({ fingerprint: FINGERPRINT, deletedAt: null });
  });

  test("the same bytes keep their slot at the cap; a deleted font coming back needs one", async () => {
    stubDispatch();
    const kept = publishing({ kind: "font", tier: "pro", liveFaces: validFaces(3), existing: { id: "font", deletedAt: null, face } });
    await kept.run();
    expect(kept.log).toEqual(["font.update", "job.completed"]);
    expect(kept.writes[0]!.data).toEqual({});
    const resurrected = publishing({ kind: "font", tier: "pro", liveFaces: validFaces(3), existing: { id: "font", deletedAt: new Date(0), face } });
    await resurrected.run();
    expect(resurrected.log).toEqual(["job.failed"]);
  });

  test("Business publishes up to its cap of 20 and refuses the 21st", async () => {
    stubDispatch();
    const under = publishing({ kind: "font", tier: "business", liveFaces: validFaces(19) });
    await under.run();
    expect(under.log).toEqual(["font.create", "job.completed"]);
    stubDispatch();
    const over = publishing({ kind: "font", tier: "business", liveFaces: validFaces(20) });
    await over.run();
    expect(over.writes[0]!.data).toMatchObject({ status: "failed", errorCode: "brand_font_cap_reached" });
  });

  test("a deleted font under the cap comes back with the key it has, never the new job's", async () => {
    stubDispatch();
    const revived = publishing({ kind: "font", tier: "pro", liveFaces: validFaces(2), existing: { id: "font", deletedAt: new Date(0), face } });
    await revived.run();
    expect(revived.log).toEqual(["font.update", "job.completed"]);
    expect(revived.writes[0]!.data).toMatchObject({ deletedAt: null, fingerprint: FINGERPRINT });
    expect(revived.writes[0]!.data).not.toHaveProperty("storageKey");
    const unvalidated = publishing({ kind: "font", tier: "pro", liveFaces: validFaces(2), existing: { id: "font", deletedAt: null, face: null } });
    await unvalidated.run();
    expect(unvalidated.writes[0]!.data).not.toHaveProperty("storageKey");
    const created = publishing({ kind: "font", tier: "pro", liveFaces: [] });
    await created.run();
    expect(created.writes[0]!.data).toMatchObject({ storageKey: "execution/out.bin" });
  });
});

describe("admitWithin: the job inside the caller's transaction", () => {
  const spies: Array<{ mockRestore: () => void }> = [];
  afterEach(() => { for (const spy of spies.splice(0)) spy.mockRestore(); });
  const visual = { kind: "visual" as const, key: `visual-assets/${OWNER}/uploads/a.png`, contentType: "image/png" as const, sizeBytes: 1000, fingerprint: FINGERPRINT, title: "Hero", provenance: "uploaded" as const };
  const object = { etag: "\"etag-1\"", sizeBytes: 1000, contentType: "image/png" };

  /** A caller's transaction: records each statement, answers the epoch, the locks, the Workspace and the clock. */
  function within(existing: Record<string, unknown> | null = null) {
    spies.push(spyOn(dispatch, "appendExecutionDispatch").mockResolvedValue({ reference: { dispatchId: "d1" } } as never));
    const log: string[] = [];
    const created: Array<Record<string, unknown>> = [];
    const tx = {
      $queryRaw: async (strings: TemplateStringsArray) => {
        const sql = strings.join("?");
        if (sql.includes("ExecutionEpoch")) { log.push("epoch"); return [{ epoch: 1, admissionOpen: true }]; }
        if (sql.includes("pg_advisory_xact_lock")) { log.push("request lock"); return [{ locked: false }]; }
        if (sql.includes("\"Workspace\"")) { log.push("workspace"); return [{ status: "active" }]; }
        if (sql.includes("clock_timestamp")) return [{ now: new Date(1e12) }];
        throw new Error(`unexpected statement ${sql}`);
      },
      nativeValidationJob: {
        findUnique: async () => existing,
        create: async ({ data }: { data: Record<string, unknown> }) => { log.push("create"); created.push(data); return { ...data, status: "queued", generation: 1, result: null, errorCode: null }; },
      },
    };
    const service = new NativeValidationService({} as never, {
      head: async () => { log.push("storage"); throw new Error("storage reached"); },
      register: async () => { log.push("register"); },
    });
    return { tx: tx as never, service, log, created };
  }

  test("builds the job from the object it was given, with no storage call and no registration until the caller asks", async () => {
    const { tx, service, log, created } = within();
    const admitted = await service.admitWithin(tx, scopeOn("pro"), visual, object);
    expect(log).toEqual(["epoch", "request lock", "workspace", "create"]);
    expect(created[0]).toMatchObject({ kind: "visual_asset", inputStorageKey: visual.key, inputEtag: "\"etag-1\"", inputByteLength: 1000n, workspaceId: WORKSPACE, ownerUserId: OWNER });
    expect(admitted.job).toMatchObject({ status: "pending", replayed: false });
    await admitted.registerDispatch();
    expect(log.at(-1)).toBe("register");
  });

  test("a replay of the same request returns the existing job and creates nothing", async () => {
    const existing = { id: JOB, status: "processing", kind: "visual_asset", result: null, errorCode: null, deploymentEpoch: 1, generation: 1, inputHash: INPUT_HASH, createdAt: new Date(0) };
    const { tx, service, log } = within(existing);
    const admitted = await service.admitWithin(tx, scopeOn("pro"), visual, object);
    expect(admitted.job).toMatchObject({ jobId: JOB, status: "pending", replayed: true });
    expect(log).toEqual(["epoch", "request lock"]);
    await admitted.registerDispatch();
    expect(log).toEqual(["epoch", "request lock", "register"]);
  });

  test("an object that does not match the input, or a key outside the owner's prefix, is refused before any statement", async () => {
    const { tx, service, log } = within();
    await expect(service.admitWithin(tx, scopeOn("pro"), visual, { ...object, sizeBytes: 999 })).rejects.toMatchObject({ code: "native_validation_object_invalid" });
    await expect(service.admitWithin(tx, scopeOn("pro"), visual, { ...object, contentType: "image/jpeg" })).rejects.toMatchObject({ code: "native_validation_object_invalid" });
    await expect(service.admitWithin(tx, scopeOn("pro"), visual, { ...object, etag: null })).rejects.toMatchObject({ code: "native_validation_object_invalid" });
    await expect(service.admitWithin(tx, scopeOn("pro"), { ...visual, key: "visual-assets/someone-else/a.png" }, object)).rejects.toMatchObject({ code: "native_validation_object_invalid" });
    await expect(service.admitWithin(tx, { ...scopeOn("pro"), role: "viewer" }, visual, object)).rejects.toMatchObject({ code: "brand_forbidden" });
    expect(log).toEqual([]);
  });

  test("audio is admitted as its own kind under the Workspace's audio prefix, and only through admitWithin", async () => {
    const audio = { kind: "audio" as const, key: `workspaces/${WORKSPACE}/audio-assets/uploads/a.mp3`, contentType: "audio/mpeg" as const, sizeBytes: 1000, fingerprint: FINGERPRINT, title: "Song", audioKind: "music" as const };
    const { tx, service, created } = within();
    await service.admitWithin(tx, scopeOn("pro"), audio, { ...object, contentType: "audio/mpeg" });
    expect(created[0]).toMatchObject({ kind: "audio_asset" });
    const lookups: string[] = [];
    const direct = new NativeValidationService({ nativeValidationJob: { findUnique: async () => { lookups.push("replay"); return null; } } } as never, { head: async () => { throw new Error("storage reached"); }, register: async () => {} });
    await expect(direct.admit(scopeOn("pro"), audio)).rejects.toMatchObject({ code: "native_validation_object_invalid" });
    expect(lookups).toEqual([]);
  });
});
