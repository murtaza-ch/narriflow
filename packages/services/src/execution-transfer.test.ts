import { expect, test } from "bun:test";
import type { ExecutorLiveAuthority } from "./executor-control";
import type { VerifiedExecutionRequest } from "./execution-signature";
import { ExecutionStorageError } from "./execution-storage";
import { createExecutionTransfer } from "./execution-transfer";
import { ExecutorControlError } from "./executor-control";

const md5 = "AQEBAQEBAQEBAQEBAQEBAQ==", sha = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=";
const PART = 16 * 1024 * 1024, LARGE = PART + 128;
const artifactId = crypto.randomUUID(), attemptToken = crypto.randomUUID(), owner = crypto.randomUUID();
const reference = { dispatchId: crypto.randomUUID(), deploymentEpoch: 1, generation: 1, kind: "modal_execution",
  subject: { kind: "render_group", id: crypto.randomUUID() }, inputHash: "a".repeat(64) };
const fence = { reference, attemptToken, owner };

/** One assigned output in memory, with the order of storage requests it causes. */
function fixture(stored: Record<string, unknown> = {}) {
  const calls: string[] = [];
  let sealed = false, loseAck = false, transactions = 0;
  const artifact: Record<string, unknown> = { id: artifactId, attemptToken, owner, role: "render_variant", storageKey: `execution/1/${attemptToken}/${owner}/${artifactId}`,
    bindingHash: "b".repeat(64), contentType: "video/mp4", maxBytes: BigInt(64 * PART), sourceEtag: null, sourceByteLength: null, uploadByteLength: null, multipartUploadId: null, multipartPartChecksums: [],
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
  const target = () => ({ key: String(artifact.storageKey), etag: '"sealed"', byteLength: Number(artifact.uploadByteLength ?? LARGE), contentType: "video/mp4" });
  let putStored: "own" | "other" | null = null, duringHead = () => {}, revoked = false;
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
    async signPut(value: { byteLength: number }, input: { checksumSha256: string }) {
      calls.push(`signPut:${value.byteLength}:${input.checksumSha256}`);
      return { url: "https://r2.example/private-put", headers: { "If-None-Match": "*" }, expiresAt: new Date(Date.now() + 60_000) };
    },
    async headPut(_value: unknown, checksum: string) {
      calls.push(`headPut:${checksum}`);
      duringHead();
      if (putStored === "other") throw new ExecutionStorageError("storage_object_mismatch");
      return putStored ? target() : null;
    },
  };
  /** Each authority transaction, by the delivery whose inbox lock it holds. */
  const locked: Array<string | null> = [];
  const live = { fence, leaseExpiresAt: new Date(Date.now() + 120_000), operationDeadlineAt: new Date(Date.now() + 600_000) } as unknown as ExecutorLiveAuthority;
  const transfer = createExecutionTransfer({ database: database as never, storage: storage as never,
    authority: { authorize: async () => live, withAuthority: async (_fence: unknown, _started: boolean, work: never, verified?: VerifiedExecutionRequest) => { transactions++;
      if (revoked) throw new ExecutorControlError("authority_lost"); locked.push(verified?.metadata.deliveryId ?? null); return (work as (tx: unknown, authority: unknown) => never)(database, live); } } as never });
  return { calls, artifact, receipts, locked, transactions: () => transactions, loseAck() { loseAck = true; }, seal() { sealed = true; }, storePut(value: "own" | "other") { putStored = value; }, duringHead(work: () => void) { duringHead = work; }, revoke() { revoked = true; },
    run: (command: object, deliveryId: string = crypto.randomUUID()) => transfer.execute({ command: { ...command, fence, artifactId },
      verifiedRequest: { requestHash: "c".repeat(64), metadata: { audience: "executor-control", deliveryId, keyId: "key" } } as unknown as VerifiedExecutionRequest }) };
}
const initialize = { action: "upload-initialize", byteLength: LARGE, contentType: "video/mp4" };
const complete = { action: "upload-complete", byteLength: LARGE, sha256: "d".repeat(64) };
const parts = [[PART, md5, sha], [128, md5, sha]];
const uploaded = { uploadByteLength: BigInt(LARGE), multipartUploadId: "created", multipartPartChecksums: parts };

test("a first upload opens without listing, and a repeated one adopts what the lost attempt left", async () => {
  const first = fixture();
  expect(await first.run(initialize)).toMatchObject({ disposition: "upload_ready", uploadId: "created" });
  expect(first.calls).toEqual(["create"]);
  const repeated = fixture({ uploadByteLength: BigInt(LARGE) });
  expect(await repeated.run(initialize)).toMatchObject({ uploadId: "left-behind" });
  expect(repeated.calls).toEqual(["findUnfinished"]);
});

test("a first completion goes straight to storage with the planned checksums", async () => {
  const f = fixture(uploaded);
  expect(await f.run(complete)).toMatchObject({ disposition: "upload_completed", object: { etag: '"sealed"', byteLength: LARGE } });
  expect(f.calls).toEqual([`complete:${md5},${md5}`]);
  expect(f.artifact).toMatchObject({ etag: '"sealed"', checksumSha256: "d".repeat(64) });
});

test("a lost completion answer is read back, and a repeated completion looks before it completes", async () => {
  const lost = fixture(uploaded);
  lost.loseAck();
  expect(await lost.run(complete)).toMatchObject({ object: { etag: '"sealed"' } });
  expect(lost.calls).toEqual([`complete:${md5},${md5}`, "head"]);
  const repeated = fixture({ ...uploaded, multipartCompleteIntentAt: new Date(), checksumSha256: "d".repeat(64) });
  repeated.seal();
  expect(await repeated.run(complete)).toMatchObject({ object: { etag: '"sealed"' } });
  expect(repeated.calls).toEqual(["head"]);
});

test("a few-part file's grants come with its upload, and no signed address is ever recorded", async () => {
  const f = fixture(), delivery = crypto.randomUUID(), opening = [{ partNumber: 1, byteLength: PART, checksumMd5: md5, checksumSha256: sha },
    { partNumber: 2, byteLength: 128, checksumMd5: md5, checksumSha256: sha }];
  const first = await f.run({ ...initialize, parts: opening }, delivery);
  expect(first).toMatchObject({ disposition: "upload_ready", uploadId: "created", partCount: 2, grants: [{ partNumber: 1, url: "https://r2.example/private-1" }, { partNumber: 2 }] });
  expect(f.calls).toEqual(["create", "sign:1", "sign:2"]);
  expect(f.artifact.multipartPartChecksums).toEqual(parts);
  expect(JSON.stringify([...f.receipts.values()])).not.toContain("r2.example");
  // A lost answer signs fresh grants for the same upload. It never opens a second one.
  expect(await f.run({ ...initialize, parts: opening }, delivery)).toMatchObject({ uploadId: "created", grants: [{ partNumber: 1 }, { partNumber: 2 }] });
  expect(f.calls).toEqual(["create", "sign:1", "sign:2", "sign:1", "sign:2"]);
  await expect(f.run({ ...initialize, parts: [{ ...opening[0]!, checksumMd5: "AgICAgICAgICAgICAgICAg==" }] })).rejects.toMatchObject({ code: "artifact_invalid" });
  await expect(f.run({ ...initialize, parts: [{ ...opening[1]!, byteLength: 64 }] })).rejects.toMatchObject({ code: "artifact_invalid" });
});

test("opening and completing an upload each take two transactions, and an exact replay repeats no storage work", async () => {
  const f = fixture(), opened = crypto.randomUUID(), completed = crypto.randomUUID();
  const ready = await f.run(initialize, opened);
  expect(f.transactions()).toBe(2);
  expect(f.locked).toEqual([opened, opened]);
  expect(await f.run(initialize, opened)).toEqual(ready);
  f.artifact.multipartPartChecksums = parts;
  const before = f.transactions(), sealed = await f.run(complete, completed);
  expect(f.transactions() - before).toBe(2);
  expect(f.locked.slice(-2)).toEqual([completed, completed]);
  expect(await f.run(complete, completed)).toEqual(sealed);
  expect(f.calls).toEqual(["create", `complete:${md5},${md5}`]);
});

const hex = "d".repeat(64), base64 = Buffer.from(hex, "hex").toString("base64");
const put = { action: "upload-put", byteLength: PART, contentType: "video/mp4", sha256: hex };

test("exactly one part is a single PUT grant that fixes length, type and SHA-256, and one byte more is multipart", async () => {
  const f = fixture(), delivery = crypto.randomUUID();
  const granted = await f.run(put, delivery);
  expect(granted).toEqual({ disposition: "upload_put", artifactId, key: String(f.artifact.storageKey), byteLength: PART, sha256: hex,
    grant: { url: "https://r2.example/private-put", headers: { "If-None-Match": "*" }, expiresAt: expect.any(String) } });
  expect(f.calls).toEqual([`signPut:${PART}:${base64}`]);
  expect(f.artifact).toMatchObject({ uploadByteLength: BigInt(PART), contentType: "video/mp4", checksumSha256: hex, multipartUploadId: null });
  expect(JSON.stringify([...f.receipts.values()])).not.toContain("r2.example");
  // A lost answer is signed again for the same bytes. Other bytes never get a grant for this key.
  expect(await f.run(put, delivery)).toMatchObject({ disposition: "upload_put", sha256: hex });
  await expect(f.run({ ...put, sha256: "e".repeat(64) })).rejects.toMatchObject({ code: "artifact_invalid" });
  // An output of at most one part never opens multipart, and the schema refuses a single PUT of one byte more.
  await expect(fixture().run({ ...initialize, byteLength: PART })).rejects.toMatchObject({ code: "artifact_invalid" });
  await expect(fixture().run({ ...put, byteLength: PART + 1 })).rejects.toThrow();
  expect(await fixture().run({ ...initialize, byteLength: PART + 1 })).toMatchObject({ disposition: "upload_ready", partCount: 2 });
});

test("a source pin of at most one part keeps multipart and never gets a single PUT", async () => {
  const pin = { sourceEtag: '"frozen"', sourceByteLength: 128n };
  expect(await fixture(pin).run({ ...initialize, byteLength: 128 })).toMatchObject({ disposition: "upload_ready", partCount: 1 });
  await expect(fixture(pin).run({ ...put, byteLength: 128 })).rejects.toMatchObject({ code: "artifact_invalid" });
});

test("a single PUT completes only when R2 holds its exact length and SHA-256, never on a 412 alone", async () => {
  const granted = { uploadByteLength: BigInt(PART), checksumSha256: hex };
  const confirm = { action: "upload-complete", byteLength: PART, sha256: hex };
  const own = fixture(granted);
  own.storePut("own");
  expect(await own.run(confirm)).toEqual({ disposition: "upload_completed", artifactId,
    object: { key: String(own.artifact.storageKey), etag: '"sealed"', byteLength: PART, contentType: "video/mp4", sha256: hex } });
  expect(own.calls).toEqual([`headPut:${base64}`]);
  expect(own.artifact).toMatchObject({ etag: '"sealed"', byteLength: BigInt(PART) });
  const other = fixture(granted);
  other.storePut("other");
  await expect(other.run(confirm)).rejects.toMatchObject({ code: "storage_object_mismatch" });
  expect(other.artifact.etag).toBeNull();
  const nothing = fixture(granted);
  await expect(nothing.run(confirm)).rejects.toMatchObject({ code: "storage_object_missing" });
  // A completion for bytes other than the granted ones never reaches storage.
  const changed = fixture(granted);
  await expect(changed.run({ ...confirm, sha256: "e".repeat(64) })).rejects.toMatchObject({ code: "artifact_invalid" });
  expect(changed.calls).toEqual([]);
});

test("a second type the role allows cannot replace the granted one", async () => {
  const f = fixture({ role: "thumbnail", contentType: "image/png" });
  expect(await f.run({ ...put, contentType: "image/png" })).toMatchObject({ disposition: "upload_put" });
  await expect(f.run({ ...put, contentType: "image/jpeg" })).rejects.toMatchObject({ code: "artifact_invalid" });
  expect(f.artifact.contentType).toBe("image/png");
});

test("one assignment never switches between a single PUT and multipart, in either direction", async () => {
  const single = fixture();
  await single.run(put);
  await expect(single.run({ ...initialize, byteLength: PART + 1 })).rejects.toMatchObject({ code: "artifact_invalid" });
  await expect(single.run({ ...put, byteLength: PART - 1 })).rejects.toMatchObject({ code: "artifact_invalid" });
  expect(single.artifact).toMatchObject({ uploadByteLength: BigInt(PART), multipartUploadId: null });
  const multipart = fixture();
  await multipart.run(initialize);
  await expect(multipart.run(put)).rejects.toMatchObject({ code: "artifact_invalid" });
  await expect(multipart.run({ ...put, byteLength: 128 })).rejects.toMatchObject({ code: "artifact_invalid" });
  // A multipart plan whose upload ID is not recorded yet refuses a PUT as well.
  const waiting = fixture({ uploadByteLength: BigInt(LARGE), contentType: "video/mp4" });
  await expect(waiting.run(put)).rejects.toMatchObject({ code: "artifact_invalid" });
  expect([...multipart.calls, ...waiting.calls].filter(call => call.startsWith("signPut"))).toEqual([]);
});

test("a single PUT is never aborted, so a confirmed object stays committable", async () => {
  const f = fixture({ uploadByteLength: BigInt(PART), checksumSha256: hex }), delivery = crypto.randomUUID();
  const confirm = { action: "upload-complete", byteLength: PART, sha256: hex };
  f.storePut("own");
  expect(await f.run(confirm, delivery)).toMatchObject({ disposition: "upload_completed" });
  await expect(f.run({ action: "upload-abort" })).rejects.toMatchObject({ code: "storage_completion_unconfirmed" });
  expect(f.artifact.multipartAbortIntentAt).toBeNull();
  expect(await f.run(confirm, delivery)).toMatchObject({ disposition: "upload_completed" });
  // Granted but not yet confirmed: there is no multipart upload to abort either.
  const planned = fixture({ uploadByteLength: BigInt(PART), checksumSha256: hex });
  await expect(planned.run({ action: "upload-abort" })).rejects.toMatchObject({ code: "storage_completion_unconfirmed" });
  expect(planned.artifact.multipartAbortIntentAt).toBeNull();
});

test("an abort recorded while a completion reads storage stops that completion", async () => {
  const f = fixture({ uploadByteLength: BigInt(PART), checksumSha256: hex });
  f.storePut("own");
  f.duringHead(() => { f.artifact.multipartAbortIntentAt = new Date(); });
  await expect(f.run({ action: "upload-complete", byteLength: PART, sha256: hex })).rejects.toMatchObject({ code: "artifact_invalid" });
  expect(f.artifact.etag).toBeNull();
});

test("an empty key is reported as missing only to an owner whose authority held after the read", async () => {
  const confirm = { action: "upload-complete", byteLength: PART, sha256: hex };
  const owned = fixture({ uploadByteLength: BigInt(PART), checksumSha256: hex });
  await expect(owned.run(confirm)).rejects.toMatchObject({ code: "storage_object_missing" });
  expect(owned.transactions()).toBe(2);
  // Revoked while storage was read: the authority refusal wins, so the executor stops.
  const revoked = fixture({ uploadByteLength: BigInt(PART), checksumSha256: hex });
  revoked.duringHead(() => revoked.revoke());
  await expect(revoked.run(confirm)).rejects.toMatchObject({ code: "authority_lost" });
  // Any other refusal after the read keeps its own error.
  const aborted = fixture({ uploadByteLength: BigInt(PART), checksumSha256: hex });
  aborted.duringHead(() => { aborted.artifact.multipartAbortIntentAt = new Date(); });
  await expect(aborted.run(confirm)).rejects.toMatchObject({ code: "artifact_invalid" });
});
