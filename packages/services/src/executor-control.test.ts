import { expect, test } from "bun:test";
import type { ExecutionArtifact } from "@prisma/client";
import { createExecutorControl, type ExecutorArtifactHead } from "./executor-control";
import type { VerifiedExecutionRequest } from "./execution-signature";

const PART = 16 * 1024 * 1024, sha = "d".repeat(64);
const attemptToken = crypto.randomUUID(), owner = crypto.randomUUID(), artifactId = crypto.randomUUID();
const reference = { dispatchId: crypto.randomUUID(), deploymentEpoch: 1, generation: 1, kind: "modal_execution" as const,
  subject: { kind: "thumbnail_frame" as const, id: crypto.randomUUID() }, inputHash: "a".repeat(64) };
const prefix = `execution/1/${attemptToken}/${owner}/`;
/** How many times a commit read the stored object. */
let heads = 0;

/** The commit checks that run before any domain transaction: the assignment, its planned upload and the stored object. */
function commit(row: Partial<ExecutionArtifact>, head: ExecutorArtifactHead | null, reported: { byteLength?: number; sha256?: string } = {}) {
  const assignment = { id: artifactId, attemptToken, owner, role: "thumbnail", bindingHash: "b".repeat(64), storageKey: `${prefix}${artifactId}`,
    contentType: "image/png", maxBytes: BigInt(64 * PART), sourceEtag: null, uploadByteLength: null, checksumSha256: null, multipartUploadId: null,
    multipartAbortIntentAt: null, committedAt: null, ...row };
  const attempt = { attemptToken, dispatchId: reference.dispatchId, deploymentEpoch: 1, generation: 1, inputHash: reference.inputHash,
    dispatch: { kind: reference.kind, subjectKind: reference.subject.kind, subjectId: reference.subject.id } };
  const database = {
    executionInboxReceipt: { findUnique: async () => null },
    executionAttempt: { findUnique: async () => attempt },
    executionArtifact: { findUnique: async () => assignment },
    $transaction: async () => { throw new Error("unreachable"); },
  };
  const control = createExecutorControl({ database: database as never, subjectKind: "thumbnail_frame", domain: {} as never,
    // Reaching preparation means every storage check passed.
    artifacts: { head: async () => { heads++; return head; }, prepare: async () => { throw new Error("verified"); } } });
  return control.execute({ command: { action: "commit-artifact", fence: { reference, attemptToken, owner }, artifact: { artifactId, role: "thumbnail",
    bindingHash: "b".repeat(64), contentType: "image/png", byteLength: reported.byteLength ?? PART, sha256: reported.sha256 ?? sha, etag: '"stored"' } },
    verifiedRequest: { requestHash: "c".repeat(64), metadata: { audience: "executor-control", deliveryId: crypto.randomUUID(), keyId: "key" } } as unknown as VerifiedExecutionRequest });
}
const single = { uploadByteLength: BigInt(PART), checksumSha256: sha };
const stored = { etag: '"stored"', contentType: "image/png", byteLength: BigInt(PART) };

test("a single PUT commits only when the stored object reads back its granted length and SHA-256", async () => {
  await expect(commit(single, { ...stored, sha256: sha })).rejects.toThrow("verified");
  // R2 verified the checksum on write, so a stored object without one is not this grant's object.
  await expect(commit(single, stored)).rejects.toMatchObject({ code: "artifact_invalid" });
  await expect(commit(single, { ...stored, sha256: "e".repeat(64) })).rejects.toMatchObject({ code: "artifact_invalid" });
  await expect(commit(single, { ...stored, byteLength: BigInt(PART - 1), sha256: sha })).rejects.toMatchObject({ code: "artifact_invalid" });
  await expect(commit(single, null)).rejects.toMatchObject({ code: "artifact_invalid" });
});

test("a commit reporting other bytes than the planned upload is refused before storage is read", async () => {
  // Storage agrees with each wrong report, so only the plan can refuse it.
  heads = 0;
  const other = "e".repeat(64);
  await expect(commit(single, { ...stored, sha256: other }, { sha256: other })).rejects.toMatchObject({ code: "artifact_invalid" });
  await expect(commit(single, { ...stored, byteLength: BigInt(PART - 1), sha256: sha }, { byteLength: PART - 1 })).rejects.toMatchObject({ code: "artifact_invalid" });
  const multipart = { uploadByteLength: BigInt(PART + 1), checksumSha256: sha, multipartUploadId: "upload" };
  await expect(commit(multipart, { ...stored, byteLength: BigInt(PART + 1) }, { byteLength: PART + 1, sha256: other })).rejects.toMatchObject({ code: "artifact_invalid" });
  expect(heads).toBe(0);
});

test("a multipart upload keeps today's check: its SHA-256 is executor evidence, compared only when storage reports one", async () => {
  const multipart = { uploadByteLength: BigInt(PART + 1), checksumSha256: sha, multipartUploadId: "upload" };
  await expect(commit(multipart, { ...stored, byteLength: BigInt(PART + 1) }, { byteLength: PART + 1 })).rejects.toThrow("verified");
  // A pin of at most one part is still multipart.
  await expect(commit({ ...single, sourceEtag: '"frozen"', multipartUploadId: "upload" }, stored)).rejects.toThrow("verified");
});
