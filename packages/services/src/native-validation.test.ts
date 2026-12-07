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
const visualEvidence = { kind: "visual", sha256: FINGERPRINT, byteLength: 1000, contentType: "image/png", mediaKind: "image", width: 10, height: 10, durationSec: null };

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
function publishing(options: { kind: "font" | "visual"; tier?: string; liveFaces?: unknown[]; existing?: Record<string, unknown> | null }) {
  const log: string[] = [];
  const writes: Array<{ table: string; data: Record<string, unknown> }> = [];
  const input = options.kind === "font"
    ? { kind: "font", key: `brand-fonts/${OWNER}/a.ttf`, contentType: "font/ttf", sizeBytes: 1000, fingerprint: FINGERPRINT, licenseConfirmed: true }
    : { kind: "visual", key: `visual-assets/${OWNER}/a.png`, contentType: "image/png", sizeBytes: 1000, fingerprint: FINGERPRINT, title: "Hero", provenance: "uploaded" };
  const evidence = options.kind === "font" ? fontEvidence : visualEvidence;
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
    visualAsset: {
      findFirst: async () => null,
      create: async ({ data }: { data: Record<string, unknown> }) => { log.push("asset.create"); writes.push({ table: "asset", data }); return { id: "asset", fingerprint: FINGERPRINT }; },
    },
  };
  const service = new NativeValidationService({} as never, { head: async () => ({}) as never, register: async () => {} });
  const commit: NativeValidationCommit = {
    artifactId: "bin", role: options.kind === "font" ? "validated_font" : "validated_asset", storageKey: "execution/out.bin",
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

  test("an uploaded image is always recorded as uploaded, and no font cap applies to it", async () => {
    stubDispatch();
    const { run, log, writes } = publishing({ kind: "visual", tier: "pro", liveFaces: validFaces(2) });
    await run();
    expect(log).toEqual(["asset.create", "job.completed"]);
    expect(writes[0]!.data).toMatchObject({ provenance: "uploaded", title: "Hero" });
  });
});
