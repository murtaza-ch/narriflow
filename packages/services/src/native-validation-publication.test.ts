import { afterEach, describe, expect, spyOn, test } from "bun:test";
import * as dispatch from "./execution-dispatch";
import { NativeValidationService, type NativeValidationCommit } from "./native-validation";

const OWNER = "00000000-0000-4000-8000-0000000000e1";
const WORKSPACE = "00000000-0000-4000-8000-0000000000a1";
const JOB = "00000000-0000-4000-8000-0000000000f1";
const INPUT_HASH = "c".repeat(64);
const SHA = (n: number) => n.toString(16).padStart(64, "0");
const UPLOADED = SHA(1);
const TILE = { sha256: SHA(77), byteLength: 4000, width: 10, height: 10 };

const spies: Array<{ mockRestore: () => void }> = [];
afterEach(() => { for (const spy of spies.splice(0)) spy.mockRestore(); });

type Row = Record<string, unknown> & { id: string };
/** The rows the publishers see. Visual rows enforce the live partial unique index, as the database does. */
function library(initial: { visual?: Row[]; audio?: Row[] } = {}, hooks: { beforeVisualUpdate?: (visual: Row[]) => void } = {}) {
  const visual = initial.visual ?? [], audio = initial.audio ?? [];
  const writes: Array<{ table: string; op: string; where?: unknown; data: Record<string, unknown> }> = [];
  let count = 0;
  const matches = (row: Row, where: Record<string, unknown>) => Object.entries(where).every(([key, value]) =>
    value !== null && typeof value === "object" && "not" in value ? row[key] !== (value as { not: unknown }).not : row[key] === value);
  return {
    visual, audio, writes,
    visualAsset: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => visual.find((row) => matches(row, where)) ?? null,
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const clash = visual.some((row) => !row.deletedAt && !data.deletedAt && row.fingerprint === data.fingerprint && row.userId === data.userId && row.workspaceId === data.workspaceId);
        if (clash) throw new Error("unique violation");
        const row = { thumbnailStorageKey: null, ...data, id: `visual-${++count}` } as Row;
        visual.push(row); writes.push({ table: "visual", op: "create", data });
        return row;
      },
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const row = visual.find((candidate) => candidate.id === where.id)!;
        Object.assign(row, data); writes.push({ table: "visual", op: "update", where, data });
        return row;
      },
      /** As Postgres at Read Committed: a delete that commits first is seen, and a row it ended no longer matches. */
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        hooks.beforeVisualUpdate?.(visual);
        const matched = visual.filter((row) => matches(row, where));
        for (const row of matched) { Object.assign(row, data); writes.push({ table: "visual", op: "update", where, data }); }
        return { count: matched.length };
      },
    },
    audioAsset: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => audio.find((row) => matches(row, where)) ?? null,
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const row = { ...data, id: `audio-${++count}`, deletedAt: null } as Row;
        audio.push(row); writes.push({ table: "audio", op: "create", data });
        return row;
      },
    },
  };
}

const visualInput = (contentType: string, over: Record<string, unknown> = {}) =>
  ({ kind: "visual", key: `visual-assets/${OWNER}/uploads/a`, contentType, sizeBytes: 1000, fingerprint: UPLOADED, title: "Hero", provenance: "uploaded", ...over });
const audioInput = (over: Record<string, unknown> = {}) =>
  ({ kind: "audio", key: `workspaces/${WORKSPACE}/audio-assets/uploads/a.mp3`, contentType: "audio/mpeg", sizeBytes: 1000, fingerprint: UPLOADED, title: "Song", audioKind: "music", ...over });

const imageEvidence = (over: Record<string, unknown> = {}) =>
  ({ kind: "visual", sha256: UPLOADED, byteLength: 1000, contentType: "image/png", mediaKind: "image", width: 10, height: 8, durationSec: null, converted: false, thumbnail: TILE, ...over });
const audioEvidence = (over: Record<string, unknown> = {}) => ({ kind: "audio", sha256: UPLOADED, byteLength: 1000, contentType: "audio/mpeg", durationSec: 12.5, ...over });

type Artifact = NativeValidationCommit;
const binary = (contentType: string, over: Partial<Artifact> = {}): Artifact =>
  ({ artifactId: "bin", role: "validated_asset", storageKey: "execution/bin", contentType, byteLength: 1000n, sha256: UPLOADED, etag: "e", bindingHash: INPUT_HASH, ...over }) as Artifact;
const tile = (over: Partial<Artifact> = {}): Artifact =>
  ({ artifactId: "tile", role: "thumbnail", storageKey: "execution/tile", contentType: "image/webp", byteLength: 4000n, sha256: TILE.sha256, etag: "e", bindingHash: INPUT_HASH, ...over }) as Artifact;
const probe = (evidence: unknown, over: Partial<Artifact> = {}): Artifact =>
  ({ artifactId: "probe", role: "probe", storageKey: "execution/probe", contentType: "application/json", byteLength: 500n, sha256: SHA(88), etag: "e", bindingHash: INPUT_HASH, evidence, ...over }) as Artifact;

/** A started job. `commit` runs one artifact commit and then, as ExecutorControl does, marks the artifact committed. */
function publication(input: Record<string, unknown>, rows = library(), options: { jobOver?: Record<string, unknown> } = {}) {
  spies.push(spyOn(dispatch, "appendExecutionDispatch").mockResolvedValue({ reference: { dispatchId: "d1" } } as never));
  const committed = new Set<string>();
  const job: Record<string, unknown> = {
    id: JOB, workspaceId: WORKSPACE, createdByUserId: OWNER, ownerUserId: OWNER, ownerWorkspaceId: null, status: "processing", attemptToken: "t1", executorOwner: "x",
    generation: 1, deploymentEpoch: 1, inputHash: INPUT_HASH, input, maxAttempts: 3, chargedAttempts: 1, createdAt: new Date(0), retryAt: null,
    operationDeadlineAt: new Date(1e13), leaseExpiresAt: new Date(1e13), result: null, errorCode: null, ...options.jobOver,
  };
  const statements: string[] = [];
  const tx = {
    $queryRaw: async () => [{ now: new Date(1e12) }],
    nativeValidationJob: {
      findFirst: async () => job,
      update: async ({ data }: { data: Record<string, unknown> }) => { Object.assign(job, data); if ("status" in data) statements.push(`job.${String(data.status)}`); return job; },
    },
    executionArtifact: { findFirst: async ({ where }: { where: { id: string } }) => committed.has(where.id) ? { id: where.id } : null },
    visualAsset: rows.visualAsset, audioAsset: rows.audioAsset,
  };
  const service = new NativeValidationService({} as never, { head: async () => ({}) as never, register: async () => {} });
  const context = { attemptToken: "t1", owner: "x", reference: { deploymentEpoch: 1, generation: 1 } };
  return {
    job, rows, statements,
    async commit(artifact: Artifact) {
      await service.commitArtifactExecution(tx as never, { id: JOB, attemptToken: "t1", generation: 1, deploymentEpoch: 1 }, context as never, artifact);
      committed.add(artifact.artifactId);
    },
  };
}
const creates = (rows: ReturnType<typeof library>, table: string) => rows.writes.filter((write) => write.table === table && write.op === "create");

describe("a visual job publishes only when every listed output is committed", () => {
  test("binary and probe without the tile publish nothing; the tile completes it", async () => {
    const run = publication(visualInput("image/png"));
    await run.commit(binary("image/png"));
    await run.commit(probe(imageEvidence()));
    expect(run.rows.writes).toEqual([]);
    expect(run.job.status).toBe("processing");
    await run.commit(tile());
    expect(run.job.status).toBe("completed");
    expect(creates(run.rows, "visual")).toHaveLength(1);
  });

  test("the outputs may commit in any order", async () => {
    for (const order of [["tile", "probe", "bin"], ["probe", "tile", "bin"], ["bin", "tile", "probe"]]) {
      const run = publication(visualInput("image/png"));
      const parts: Record<string, Artifact> = { bin: binary("image/png"), tile: tile(), probe: probe(imageEvidence()) };
      for (const [index, name] of order.entries()) {
        await run.commit(parts[name]!);
        expect(run.job.status).toBe(index < 2 ? "processing" : "completed");
      }
      expect(creates(run.rows, "visual")).toHaveLength(1);
    }
  });

  test("an output the attempt did not commit is a conflict, and nothing is published", async () => {
    const run = publication(visualInput("image/png"));
    await run.commit(binary("image/png"));
    await run.commit(probe(imageEvidence()));
    const service = new NativeValidationService({} as never, { head: async () => ({}) as never, register: async () => {} });
    // The tile arrives, but the binary was never committed by this attempt.
    const tx = { $queryRaw: async () => [{ now: new Date(1e12) }], nativeValidationJob: { findFirst: async () => run.job, update: async () => run.job }, executionArtifact: { findFirst: async () => null }, visualAsset: run.rows.visualAsset };
    await expect(service.commitArtifactExecution(tx as never, { id: JOB, attemptToken: "t1", generation: 1, deploymentEpoch: 1 }, { attemptToken: "t1", owner: "x", reference: { deploymentEpoch: 1, generation: 1 } } as never, tile()))
      .rejects.toMatchObject({ code: "native_validation_conflict" });
    expect(run.rows.writes).toEqual([]);
  });

  test("the tile must be a WebP of at most 256 KiB, and only a visual job lists one", async () => {
    const run = publication(visualInput("image/png"));
    await expect(run.commit(tile({ contentType: "image/png" }))).rejects.toMatchObject({ code: "native_validation_object_invalid" });
    await expect(run.commit(tile({ byteLength: 262_145n }))).rejects.toMatchObject({ code: "native_validation_object_invalid" });
    await run.commit(tile({ byteLength: 262_144n, artifactId: "t" }));
    await expect(run.commit(tile({ artifactId: "other" }))).rejects.toMatchObject({ code: "native_validation_conflict" });
    const audio = publication(audioInput());
    await expect(audio.commit(tile())).rejects.toMatchObject({ code: "native_validation_object_invalid" });
  });

  test("the tile the probe names must be the tile that was committed", async () => {
    const run = publication(visualInput("image/png"));
    await run.commit(binary("image/png"));
    await run.commit(tile());
    await expect(run.commit(probe(imageEvidence({ thumbnail: { ...TILE, sha256: SHA(99) } })))).rejects.toMatchObject({ code: "native_validation_object_invalid" });
    expect(run.rows.writes).toEqual([]);
  });
});

describe("what the stored file may be", () => {
  test("a PNG binary for a JPEG input is refused at once, with nothing pending or published", async () => {
    const run = publication(visualInput("image/jpeg"));
    await expect(run.commit(binary("image/png"))).rejects.toMatchObject({ code: "native_validation_object_invalid" });
    expect(run.job.result).toBeNull();
    expect(run.rows.writes).toEqual([]);
  });

  test("a probe whose type is outside the stored types is refused", async () => {
    const run = publication(visualInput("image/jpeg"));
    await expect(run.commit(probe(imageEvidence({ contentType: "image/png" })))).rejects.toMatchObject({ code: "native_validation_object_invalid" });
  });

  test("an unconverted file keeps the upload's bytes: a different hash settles the job as failed and publishes nothing", async () => {
    const run = publication(visualInput("image/svg+xml"));
    const other = SHA(5);
    await run.commit(binary("image/png", { sha256: other }));
    await run.commit(tile());
    await run.commit(probe(imageEvidence({ sha256: other, converted: false })));
    expect(run.job).toMatchObject({ status: "failed", errorCode: "asset_validation_fingerprint_mismatch" });
    expect(run.rows.writes).toEqual([]);
  });

  test("evidence that disagrees with the committed binary is refused", async () => {
    const run = publication(visualInput("image/png"));
    await run.commit(binary("image/png"));
    await run.commit(tile());
    await expect(run.commit(probe(imageEvidence({ sha256: SHA(6) })))).rejects.toMatchObject({ code: "native_validation_object_invalid" });
  });

  test("a PNG claimed as converted from a PNG is the same bytes and the wrong claim", async () => {
    const run = publication(visualInput("image/png"));
    await run.commit(binary("image/png"));
    await run.commit(tile());
    await run.commit(probe(imageEvidence({ converted: true })));
    expect(run.job).toMatchObject({ status: "failed", errorCode: "asset_validation_fingerprint_mismatch" });
  });

  test("an SVG publishes the PNG it rendered to: the PNG's hash, size and type, and a .png title", async () => {
    const run = publication(visualInput("image/svg+xml", { title: "logo.svg", sizeBytes: 300, fingerprint: SHA(2) }));
    const png = SHA(3);
    await run.commit(binary("image/png", { sha256: png, byteLength: 90_000n }));
    await run.commit(tile());
    await run.commit(probe(imageEvidence({ sha256: png, byteLength: 90_000, converted: true, width: 4096, height: 2048 })));
    expect(run.job.status).toBe("completed");
    expect(run.rows.visual).toHaveLength(1);
    expect(run.rows.visual[0]).toMatchObject({ fingerprint: png, sizeBytes: 90_000n, contentType: "image/png", title: "logo.png", width: 4096, height: 2048, provenance: "uploaded",
      storageKey: "execution/bin", thumbnailStorageKey: "execution/tile", userId: OWNER, workspaceId: null, createdByUserId: OWNER });
    expect(run.job.result).toEqual({ assetId: "visual-1", fingerprint: png });
  });

  test("the same SVG uploaded twice resolves to the first row", async () => {
    const rows = library();
    const png = SHA(3);
    const publish = async (suffix: string) => {
      const run = publication(visualInput("image/svg+xml", { fingerprint: SHA(2) }), rows);
      await run.commit(binary("image/png", { sha256: png, storageKey: `execution/bin-${suffix}` }));
      await run.commit(tile({ storageKey: `execution/tile-${suffix}` }));
      await run.commit(probe(imageEvidence({ sha256: png, converted: true })));
      return run;
    };
    const first = await publish("1"), second = await publish("2");
    expect(rows.visual).toHaveLength(1);
    expect(second.job.result).toEqual(first.job.result);
    expect(rows.visual[0]).toMatchObject({ storageKey: "execution/bin-1", thumbnailStorageKey: "execution/tile-1" });
  });

  test("an animated GIF is an image with a duration; its row is the GIF", async () => {
    const run = publication(visualInput("image/gif", { sizeBytes: 5000 }));
    await run.commit(binary("image/gif", { byteLength: 5000n }));
    await run.commit(tile());
    await run.commit(probe(imageEvidence({ contentType: "image/gif", byteLength: 5000, durationSec: 1.2, frameCount: 12 })));
    expect(run.job.status).toBe("completed");
    expect(run.rows.visual[0]).toMatchObject({ kind: "image", contentType: "image/gif", durationSec: 1.2, sizeBytes: 5000n, fingerprint: UPLOADED });
  });

  test("GIF evidence without a duration is refused at the evidence schema, and nothing is published", async () => {
    const run = publication(visualInput("image/gif"));
    await run.commit(binary("image/gif"));
    await run.commit(tile());
    await expect(run.commit(probe(imageEvidence({ contentType: "image/gif", durationSec: null, frameCount: 12 })))).rejects.toThrow();
    expect(run.rows.writes).toEqual([]);
    expect(run.job.status).toBe("processing");
  });

  test("a video row carries its duration and the tile key", async () => {
    const run = publication(visualInput("video/mp4"));
    await run.commit(binary("video/mp4"));
    await run.commit(tile());
    await run.commit(probe(imageEvidence({ contentType: "video/mp4", mediaKind: "video", durationSec: 3.5 })));
    expect(run.rows.visual[0]).toMatchObject({ kind: "video", contentType: "video/mp4", durationSec: 3.5, thumbnailStorageKey: "execution/tile" });
  });
});

describe("a deleted file is never brought back", () => {
  const deleted = (over: Record<string, unknown> = {}): Row => ({ id: "old", userId: OWNER, workspaceId: null, fingerprint: UPLOADED, deletedAt: new Date(5), provenance: "uploaded",
    storageKey: "execution/old-bin", thumbnailStorageKey: "execution/old-tile", title: "Old", ...over });

  test("the same bytes after a deleted visual make a new row with the new keys; the deleted row is untouched", async () => {
    const rows = library({ visual: [deleted()] });
    const run = publication(visualInput("image/png"), rows);
    await run.commit(binary("image/png"));
    await run.commit(tile());
    await run.commit(probe(imageEvidence()));
    expect(rows.visual).toHaveLength(2);
    expect(rows.visual[0]).toEqual(deleted());
    expect(rows.visual[1]).toMatchObject({ id: "visual-1", storageKey: "execution/bin", thumbnailStorageKey: "execution/tile", deletedAt: null });
    expect(run.job.result).toMatchObject({ assetId: "visual-1" });
    expect(rows.writes.filter((write) => write.op === "update")).toEqual([]);
  });

  test("deleted audio is not revived either: a new row", async () => {
    const old: Row = { id: "old-audio", userId: OWNER, workspaceId: WORKSPACE, fingerprint: UPLOADED, deletedAt: new Date(5), storageKey: "execution/old" };
    const rows = library({ audio: [old] });
    const run = publication(audioInput(), rows);
    await run.commit(binary("audio/mpeg"));
    await run.commit(probe(audioEvidence()));
    expect(rows.audio).toHaveLength(2);
    expect(rows.audio[0]).toEqual(old);
    expect(rows.audio[1]).toMatchObject({ id: "audio-1", storageKey: "execution/bin", deletedAt: null });
    expect(run.job.result).toEqual({ assetId: "audio-1", fingerprint: UPLOADED });
  });
});

describe("audio publication", () => {
  test("a new file creates an AudioAsset with the uploader, the Workspace, the title and the facts", async () => {
    const rows = library();
    const run = publication(audioInput({ audioKind: "sfx", title: "Whoosh" }), rows);
    await run.commit(binary("audio/mpeg"));
    expect(run.job.status).toBe("processing");
    await run.commit(probe(audioEvidence()));
    expect(run.job.status).toBe("completed");
    expect(rows.audio).toEqual([{ id: "audio-1", kind: "sfx", userId: OWNER, workspaceId: WORKSPACE, createdByUserId: OWNER, storageKey: "execution/bin", title: "Whoosh",
      durationSec: 12.5, sizeBytes: 1000n, fingerprint: UPLOADED, contentType: "audio/mpeg", deletedAt: null }]);
    expect(run.job.result).toEqual({ assetId: "audio-1", fingerprint: UPLOADED });
  });

  test("a live user file of the Workspace with these bytes is returned; nothing is created", async () => {
    const live: Row = { id: "live", userId: "someone-else", workspaceId: WORKSPACE, fingerprint: UPLOADED, deletedAt: null, storageKey: "execution/first" };
    const rows = library({ audio: [live] });
    const run = publication(audioInput(), rows);
    await run.commit(probe(audioEvidence()));
    await run.commit(binary("audio/mpeg"));
    expect(run.job.result).toEqual({ assetId: "live", fingerprint: UPLOADED });
    expect(rows.writes).toEqual([]);
  });

  test("curated audio and another Workspace's audio are not duplicates", async () => {
    const rows = library({ audio: [
      { id: "curated", userId: null, workspaceId: null, fingerprint: UPLOADED, deletedAt: null },
      { id: "elsewhere", userId: OWNER, workspaceId: "00000000-0000-4000-8000-0000000000a2", fingerprint: UPLOADED, deletedAt: null },
    ] });
    const run = publication(audioInput(), rows);
    await run.commit(binary("audio/mpeg"));
    await run.commit(probe(audioEvidence()));
    expect(creates(rows, "audio")).toHaveLength(1);
  });

  test("the stored type is the uploaded type, and the evidence must name the uploaded bytes", async () => {
    const wrongType = publication(audioInput());
    await expect(wrongType.commit(binary("audio/wav"))).rejects.toMatchObject({ code: "native_validation_object_invalid" });
    const wrongBytes = publication(audioInput());
    await expect(wrongBytes.commit(probe(audioEvidence({ sha256: SHA(9) })))).rejects.toMatchObject({ code: "native_validation_object_invalid" });
    const wrongEvidenceType = publication(audioInput());
    await expect(wrongEvidenceType.commit(probe(audioEvidence({ contentType: "audio/wav" })))).rejects.toMatchObject({ code: "native_validation_object_invalid" });
    const visualEvidenceForAudio = publication(audioInput());
    await expect(visualEvidenceForAudio.commit(probe(imageEvidence()))).rejects.toMatchObject({ code: "native_validation_object_invalid" });
  });

  test("the job view reports audio", async () => {
    const rows = library();
    const run = publication(audioInput(), rows);
    await run.commit(binary("audio/mpeg"));
    await run.commit(probe(audioEvidence()));
    const service = new NativeValidationService({ nativeValidationJob: { findFirst: async () => ({ ...run.job, kind: "audio_asset" }) } } as never, { head: async () => ({}) as never, register: async () => {} });
    const scope = { actorUserId: OWNER, workspaceId: WORKSPACE, workspaceOwnerUserId: OWNER, role: "owner", status: "active", pricingTier: "pro", isPersonalWorkspace: true } as never;
    expect(await service.get(scope, JOB)).toMatchObject({ jobId: JOB, kind: "audio", status: "ready", result: { assetId: "audio-1", fingerprint: UPLOADED } });
  });
});

describe("a generated image and an upload of the same bytes", () => {
  const generated = (over: Record<string, unknown> = {}): Row => ({ id: "gen", userId: OWNER, workspaceId: null, fingerprint: UPLOADED, deletedAt: null, provenance: "generated",
    storageKey: "generation/bin", thumbnailStorageKey: null, title: "A cat", ...over });

  test("the upload promotes a live generated row: uploaded, its title and tile, and the generation's storage key", async () => {
    const rows = library({ visual: [generated()] });
    const run = publication(visualInput("image/png", { title: "Cat photo" }), rows);
    await run.commit(binary("image/png"));
    await run.commit(tile());
    await run.commit(probe(imageEvidence()));
    expect(rows.visual).toHaveLength(1);
    expect(rows.visual[0]).toMatchObject({ id: "gen", provenance: "uploaded", title: "Cat photo", storageKey: "generation/bin", thumbnailStorageKey: "execution/tile" });
    expect(run.job.result).toEqual({ assetId: "gen", fingerprint: UPLOADED });
    const update = rows.writes.find((write) => write.op === "update")!;
    expect(Object.keys(update.data).sort()).toEqual(["provenance", "thumbnailStorageKey", "title"]);
  });

  test("the generated row is deleted between the read and the promotion: the upload creates a live row from its own binary", async () => {
    const deletedAt = new Date(5);
    // softDeleteGenerated commits while the publisher waits on the row: the promotion's statement then sees it deleted.
    const rows = library({ visual: [generated()] }, { beforeVisualUpdate: (visual) => { if (!visual[0]!.deletedAt) visual[0]!.deletedAt = deletedAt; } });
    const run = publication(visualInput("image/png", { title: "Cat photo" }), rows);
    await run.commit(binary("image/png"));
    await run.commit(tile());
    await run.commit(probe(imageEvidence()));
    expect(rows.visual).toHaveLength(2);
    expect(rows.visual[0]).toEqual(generated({ deletedAt }));
    expect(rows.visual[1]).toMatchObject({ id: "visual-1", provenance: "uploaded", title: "Cat photo", storageKey: "execution/bin", thumbnailStorageKey: "execution/tile", deletedAt: null });
    expect(run.job.status).toBe("completed");
    expect(run.job.result).toEqual({ assetId: "visual-1", fingerprint: UPLOADED });
    expect(rows.writes.filter((write) => write.op === "update")).toEqual([]);
  });

  test("a live uploaded file is returned unchanged", async () => {
    const live = generated({ provenance: "uploaded", title: "Mine", thumbnailStorageKey: "execution/mine-tile" });
    const rows = library({ visual: [live] });
    const run = publication(visualInput("image/png", { title: "Again" }), rows);
    await run.commit(binary("image/png"));
    await run.commit(tile());
    await run.commit(probe(imageEvidence()));
    expect(rows.writes).toEqual([]);
    expect(run.job.result).toEqual({ assetId: "gen", fingerprint: UPLOADED });
  });
});

describe("downgrade between the offer and the execution", () => {
  const ref = { kind: "modal_execution", subject: { kind: "native_validation", id: JOB }, generation: 1, deploymentEpoch: 1, inputHash: INPUT_HASH } as never;
  function lockWith(pricingTier: string) {
    const updates: Array<Record<string, unknown>> = [];
    const job = { id: JOB, workspaceId: WORKSPACE, createdByUserId: OWNER, ownerUserId: OWNER, ownerWorkspaceId: null, status: "queued", attemptToken: "t1", generation: 1, deploymentEpoch: 1, inputHash: INPUT_HASH, input: audioInput() };
    const tx = {
      $queryRaw: async () => [{ now: new Date(1e12) }],
      nativeValidationJob: { findUnique: async () => job, findUniqueOrThrow: async () => job, update: async ({ data }: { data: Record<string, unknown> }) => { updates.push(data); return job; } },
      workspace: { findUnique: async () => ({ id: WORKSPACE, personalOwnerUserId: OWNER, ownerUserId: OWNER, status: "active", pricingTier }) },
      workspaceMember: { findUnique: async () => null },
      user: { findUnique: async () => ({ deletedAt: null }) },
    };
    const service = new NativeValidationService({} as never, { head: async () => ({}) as never, register: async () => {} });
    return { updates, lock: () => service.lockExecution(tx as never, ref, "t1") };
  }

  test("an audio job whose Workspace fell to Creator is cancelled; on Pro it continues", async () => {
    const downgraded = lockWith("creator");
    expect(await downgraded.lock()).toMatchObject({ kind: "terminal", disposition: { disposition: "cancelled" } });
    expect(downgraded.updates[0]).toMatchObject({ status: "cancelled" });
    const pro = lockWith("pro");
    expect(await pro.lock()).toMatchObject({ kind: "current" });
    expect(pro.updates).toEqual([]);
  });
});
