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
  let sealed = false, loseAck = false, transactions = 0;
  const artifact: Record<string, unknown> = { id: artifactId, attemptToken, owner, role: "render_variant", storageKey: `execution/1/${attemptToken}/${owner}/${artifactId}`,
    bindingHash: "b".repeat(64), contentType: "video/mp4", maxBytes: 1_000n, sourceByteLength: null, uploadByteLength: null, multipartUploadId: null, multipartPartChecksums: [],
    multipartCompleteIntentAt: null, multipartAbortIntentAt: null, committedAt: null, grantExpiresAt: new Date(0), checksumSha256: null, etag: null, byteLength: null, ...stored };
  const receipts = new Map<string, { requestHash: string; disposition: unknown }>();
  const receiptId = (where: { audience_deliveryId: { deliveryId: string } }) => where.audience_deliveryId.deliveryId;
  const database = {
    $queryRaw: async () => [{ epoch: 1, now: new Date(), locked: true }],
    $transaction: async (work: (tx: unknown) => unknown) => { transactions++; return work(database); },
    executionArtifact: { findUnique: async () => ({ ...artifact }), update: async ({ data }: { data: object }) => ({ ...Object.assign(artifact, data) }) },
    executionInboxReceipt: {
      findUnique: async ({ where }: { where: never }) => receipts.get(receiptId(where)) ?? null,
      findUniqueOrThrow: async ({ where }: { where: never }) => receipts.get(receiptId(where)),
      create: async ({ data }: { data: { deliveryId: string; requestHash: string; disposition: unknown } }) => { receipts.set(data.deliveryId, { ...data }); },
      upsert: async ({ create, update }: { create: { deliveryId: string; requestHash: string; disposition: unknown }; update: object }) => { receipts.set(create.deliveryId, { ...(receipts.get(create.deliveryId) ?? create), ...update }); },
      updateMany: async ({ where, data }: { where: { deliveryId: string }; data: object }) => { Object.assign(receipts.get(where.deliveryId)!, data); },
    },
  };
  const target = () => ({ key: String(artifact.storageKey), etag: '"sealed"', byteLength: 128, contentType: "video/mp4" });
  const storage = {
    async findUnfinished() { calls.push("findUnfinished"); return [{ uploadId: "left-behind", initiatedAt: new Date() }]; },
    async signPart(_upload: unknown, part: { partNumber: number }) { calls.push(`sign:${part.partNumber}`); return { url: `https://r2.example/private-${part.partNumber}`, headers: {}, expiresAt: new Date(Date.now() + 60_000) }; },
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
  /** Each authority transaction, by the delivery whose inbox lock it holds. */
  const locked: Array<string | null> = [];
  const live = { fence, leaseExpiresAt: new Date(Date.now() + 120_000), operationDeadlineAt: new Date(Date.now() + 600_000) } as unknown as ExecutorLiveAuthority;
  const transfer = createExecutionTransfer({ database: database as never, storage: storage as never,
    authority: { authorize: async () => live, withAuthority: async (_fence: unknown, _started: boolean, work: never, verified?: VerifiedExecutionRequest) => { transactions++; locked.push(verified?.metadata.deliveryId ?? null); return (work as (tx: unknown, authority: unknown) => never)(database, live); } } as never });
  return { calls, artifact, receipts, locked, transactions: () => transactions, loseAck() { loseAck = true; }, seal() { sealed = true; },
    run: (command: object, deliveryId: string = crypto.randomUUID()) => transfer.execute({ command: { ...command, fence, artifactId },
      verifiedRequest: { requestHash: "c".repeat(64), metadata: { audience: "executor-control", deliveryId, keyId: "key" } } as unknown as VerifiedExecutionRequest }) };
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

test("a small file's grants come with its upload, and no signed address is ever recorded", async () => {
  const f = fixture(), delivery = crypto.randomUUID(), parts = [{ partNumber: 1, byteLength: 128, checksumMd5: md5, checksumSha256: sha }];
  const first = await f.run({ ...initialize, parts }, delivery);
  expect(first).toMatchObject({ disposition: "upload_ready", uploadId: "created", grants: [{ partNumber: 1, url: "https://r2.example/private-1" }] });
  expect(f.calls).toEqual(["create", "sign:1"]);
  expect(f.artifact.multipartPartChecksums).toEqual([[128, md5, sha]]);
  expect(JSON.stringify([...f.receipts.values()])).not.toContain("r2.example");
  // A lost answer signs fresh grants for the same upload. It never opens a second one.
  expect(await f.run({ ...initialize, parts }, delivery)).toMatchObject({ uploadId: "created", grants: [{ partNumber: 1 }] });
  expect(f.calls).toEqual(["create", "sign:1", "sign:1"]);
  await expect(f.run({ ...initialize, parts: [{ ...parts[0]!, checksumMd5: "AgICAgICAgICAgICAgICAg==" }] })).rejects.toMatchObject({ code: "artifact_invalid" });
  await expect(f.run({ ...initialize, parts: [{ ...parts[0]!, byteLength: 64 }] })).rejects.toMatchObject({ code: "artifact_invalid" });
});

test("opening and completing an upload each take two transactions, and an exact replay repeats no storage work", async () => {
  const f = fixture(), opened = crypto.randomUUID(), completed = crypto.randomUUID();
  const ready = await f.run(initialize, opened);
  expect(f.transactions()).toBe(2);
  expect(f.locked).toEqual([opened, opened]);
  expect(await f.run(initialize, opened)).toEqual(ready);
  f.artifact.multipartPartChecksums = [[128, md5, sha]];
  const before = f.transactions(), sealed = await f.run(complete, completed);
  expect(f.transactions() - before).toBe(2);
  expect(f.locked.slice(-2)).toEqual([completed, completed]);
  expect(await f.run(complete, completed)).toEqual(sealed);
  expect(f.calls).toEqual(["create", `complete:${md5}`]);
});
