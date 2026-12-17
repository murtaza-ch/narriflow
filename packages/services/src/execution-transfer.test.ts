import { expect, test } from "bun:test";
import type { ExecutorLiveAuthority } from "./executor-control";
import type { VerifiedExecutionRequest } from "./execution-signature";
import { ExecutionStorageError } from "./execution-storage";
import { createExecutionTransfer } from "./execution-transfer";

const md5 = "AQEBAQEBAQEBAQEBAQEBAQ==", sha = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=";
const artifactId = crypto.randomUUID(), attemptToken = crypto.randomUUID(), owner = crypto.randomUUID();
const reference = { dispatchId: crypto.randomUUID(), deploymentEpoch: 1, generation: 1, kind: "modal_execution",
  subject: { kind: "render_group", id: crypto.randomUUID() }, inputHash: "a".repeat(64) };
const fence = { reference, attemptToken, owner };

/** One assigned output in memory, with the order of storage requests it causes. */
function fixture(stored: Record<string, unknown> = {}) {
  const calls: string[] = [];
  let sealed = false, loseAck = false;
  const artifact: Record<string, unknown> = { id: artifactId, attemptToken, owner, role: "render_variant", storageKey: `execution/1/${attemptToken}/${owner}/${artifactId}`,
    bindingHash: "b".repeat(64), contentType: "video/mp4", maxBytes: 1_000n, sourceByteLength: null, uploadByteLength: null, multipartUploadId: null, multipartPartChecksums: [],
    multipartCompleteIntentAt: null, multipartAbortIntentAt: null, committedAt: null, checksumSha256: null, etag: null, byteLength: null, ...stored };
  const receipts = new Map<string, { requestHash: string; disposition: unknown }>();
  const receiptId = (where: { audience_deliveryId: { deliveryId: string } }) => where.audience_deliveryId.deliveryId;
  const database = {
    $queryRaw: async () => [{ epoch: 1, now: new Date(), locked: true }],
    $transaction: async (work: (tx: unknown) => unknown) => work(database),
    executionArtifact: { findUnique: async () => ({ ...artifact }), update: async ({ data }: { data: object }) => ({ ...Object.assign(artifact, data) }) },
    executionInboxReceipt: {
      findUnique: async ({ where }: { where: never }) => receipts.get(receiptId(where)) ?? null,
      findUniqueOrThrow: async ({ where }: { where: never }) => receipts.get(receiptId(where)),
      create: async ({ data }: { data: { deliveryId: string; requestHash: string; disposition: unknown } }) => { receipts.set(data.deliveryId, { ...data }); },
      updateMany: async ({ where, data }: { where: { deliveryId: string }; data: object }) => { Object.assign(receipts.get(where.deliveryId)!, data); },
    },
  };
  const target = () => ({ key: String(artifact.storageKey), etag: '"sealed"', byteLength: 128, contentType: "video/mp4" });
  const storage = {
    async findUnfinished() { calls.push("findUnfinished"); return [{ uploadId: "left-behind", initiatedAt: new Date() }]; },
    async create(value: object) { calls.push("create"); return { ...value, uploadId: "created" }; },
    async complete(_upload: unknown, checksums: readonly string[]) {
      calls.push(`complete:${checksums.join()}`);
      if (sealed) throw new ExecutionStorageError("storage_upload_missing");
      sealed = true;
      if (loseAck) throw new ExecutionStorageError("storage_completion_unconfirmed");
      return target();
    },
    async head() { calls.push("head"); return sealed ? target() : null; },
  };
  const live = { fence } as unknown as ExecutorLiveAuthority;
  const transfer = createExecutionTransfer({ database: database as never, storage: storage as never,
    authority: { authorize: async () => live, withAuthority: async (_fence: unknown, _started: boolean, work: never) => (work as (tx: unknown, authority: unknown) => never)(database, live) } as never });
  return { calls, artifact, loseAck() { loseAck = true; }, seal() { sealed = true; },
    run: (command: object) => transfer.execute({ command: { ...command, fence, artifactId },
      verifiedRequest: { requestHash: "c".repeat(64), metadata: { audience: "executor-control", deliveryId: crypto.randomUUID(), keyId: "key" } } as unknown as VerifiedExecutionRequest }) };
}
const initialize = { action: "upload-initialize", byteLength: 128, contentType: "video/mp4" };
const complete = { action: "upload-complete", byteLength: 128, sha256: "d".repeat(64) };
const uploaded = { uploadByteLength: 128n, multipartUploadId: "created", multipartPartChecksums: [[128, md5, sha]] };

test("a first upload opens without listing, and a repeated one adopts what the lost attempt left", async () => {
  const first = fixture();
  expect(await first.run(initialize)).toMatchObject({ disposition: "upload_ready", uploadId: "created" });
  expect(first.calls).toEqual(["create"]);
  const repeated = fixture({ uploadByteLength: 128n });
  expect(await repeated.run(initialize)).toMatchObject({ uploadId: "left-behind" });
  expect(repeated.calls).toEqual(["findUnfinished"]);
});

test("a first completion goes straight to storage with the planned checksums", async () => {
  const f = fixture(uploaded);
  expect(await f.run(complete)).toMatchObject({ disposition: "upload_completed", object: { etag: '"sealed"', byteLength: 128 } });
  expect(f.calls).toEqual([`complete:${md5}`]);
  expect(f.artifact).toMatchObject({ etag: '"sealed"', checksumSha256: "d".repeat(64) });
});

test("a lost completion answer is read back, and a repeated completion looks before it completes", async () => {
  const lost = fixture(uploaded);
  lost.loseAck();
  expect(await lost.run(complete)).toMatchObject({ object: { etag: '"sealed"' } });
  expect(lost.calls).toEqual([`complete:${md5}`, "head"]);
  const repeated = fixture({ ...uploaded, multipartCompleteIntentAt: new Date(), checksumSha256: "d".repeat(64) });
  repeated.seal();
  expect(await repeated.run(complete)).toMatchObject({ object: { etag: '"sealed"' } });
  expect(repeated.calls).toEqual(["head"]);
});
