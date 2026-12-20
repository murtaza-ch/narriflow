import { expect, test } from "bun:test";
import type { ExecutionArtifact } from "@prisma/client";
import { GeneratedMediaExecution } from "./generated-media-execution";
import { generatedMediaArtifactHead } from "./generated-media-runtime";
import type { ExecutorArtifactHead } from "./executor-control";

const MiB = 1024 * 1024, sha = "c".repeat(64), etag = '"stored"';
const claimId = crypto.randomUUID(), owner = crypto.randomUUID();

/** Just enough of Prisma's filter language to run the recovery query's own `where` against rows. */
function matches(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([field, condition]) => {
    if (field === "OR") return (condition as Record<string, unknown>[]).some(clause => matches(row, clause));
    const value = row[field];
    if (condition === null || typeof condition !== "object") return value === condition;
    const { not, lte } = condition as { not?: unknown; lte?: bigint };
    return (!("not" in condition) || value !== not) && (lte === undefined || (value !== null && (value as bigint) <= lte));
  });
}

const binaryId = crypto.randomUUID();
/** A job whose outcome is unknown after its binary upload lost its commit. The adoption transaction
 * runs for real past its locks and access checks; its job update is recorded and then stops the call
 * with "adopted", so reaching it means every storage check passed. */
function reconcile(stored: Partial<ExecutionArtifact>, head: ExecutorArtifactHead | null, resultState: object = {}) {
  const artifact = { id: binaryId, attemptToken: claimId, owner, bindingHash: "b".repeat(64), role: "validated_asset", storageKey: `execution/1/${claimId}/${owner}/binary`,
    contentType: "image/png", sourceEtag: null, multipartUploadId: null, committedAt: null, multipartCompleteIntentAt: null, uploadByteLength: null, byteLength: null, etag: null, checksumSha256: sha, ...stored };
  const heads: string[] = [], updates: Array<Record<string, unknown>> = [];
  const job = { id: "job", workspaceId: "w", projectId: "p", outcomeUnknown: true, claimId, resultState, outputByteLimit: 20 * MiB, providerRef: null, generation: 1, chargedAttempts: 1 };
  const tx = {
    $queryRaw: async () => [{ now: new Date() }],
    generatedMediaJob: { findUniqueOrThrow: async () => job, update: async ({ data }: { data: Record<string, unknown> }) => { updates.push(data); throw new Error("adopted"); } },
    executionArtifact: { findUniqueOrThrow: async () => artifact },
  };
  const database = {
    generatedMediaJob: { findFirst: async () => job },
    executionAttempt: { findUnique: async () => ({ owner, inputHash: "b".repeat(64) }) },
    executionArtifact: { findFirst: async ({ where }: { where: Record<string, unknown> }) => matches(artifact, where) ? artifact : null },
    $transaction: async (work: (value: unknown) => unknown) => work(tx),
  };
  const execution = new GeneratedMediaExecution(database as never, { model: "image-model", quality: "low", maxOutputBytes: 20 * MiB, maxAttempts: 3, maxPromptCharacters: 1000,
    promptProtection: {} as never, inputStorage: {} as never, register: async () => {}, assetUrl: async () => null,
    headArtifact: async row => { heads.push(row.storageKey); return head; } });
  // Locks and Workspace access are SQL this fake does not model.
  Object.assign(execution, { epoch: async () => 1, ownerLocks: async () => {}, current: async () => {} });
  return { result: execution.reconcile("w", "job", { kind: "completed", providerRef: "provider" }), heads, updates, artifact };
}
const single = { uploadByteLength: BigInt(MiB) }, png = { etag, contentType: "image/png", byteLength: BigInt(MiB) };

test("a single PUT whose commit was lost is recovered when storage reads back its exact bytes", async () => {
  const f = reconcile(single, { ...png, sha256: sha });
  await expect(f.result).rejects.toThrow("adopted");
  expect(f.heads).toHaveLength(1);
});

test("a single PUT is not recovered when its object is missing, differs, or has no stored SHA-256", async () => {
  for (const head of [null, { ...png }, { ...png, sha256: "e".repeat(64) }, { ...png, byteLength: BigInt(MiB - 1), sha256: sha }, { ...png, contentType: "image/jpeg", sha256: sha }]) {
    await expect(reconcile(single, head).result).rejects.toMatchObject({ code: "generated_media_provider_result_unavailable" });
  }
});

test("only a finished multipart upload or a planned single PUT is a recovery candidate", async () => {
  // Multipart keeps its rule: completion intent, and no stored SHA-256 to compare.
  await expect(reconcile({ uploadByteLength: BigInt(18 * MiB), multipartCompleteIntentAt: new Date() }, { ...png, byteLength: BigInt(18 * MiB) }).result).rejects.toThrow("adopted");
  // A small output that opened a multipart upload before single PUTs existed stays multipart.
  for (const stored of [{ uploadByteLength: BigInt(18 * MiB) }, { uploadByteLength: null }, { ...single, sourceEtag: '"pin"' }, { ...single, multipartUploadId: "upload" }]) {
    const f = reconcile(stored, { ...png, sha256: sha });
    await expect(f.result).rejects.toMatchObject({ code: "generated_media_provider_result_unavailable" });
    expect(f.heads).toEqual([]);
  }
});

test("a committed probe's image fixes the bytes recovery may adopt, and recovery records exactly those", async () => {
  const probe = (image: { sha256: string; byteLength: number }) => ({ evidence: { outcome: "completed", binaryArtifactId: binaryId, providerRef: "provider", image } });
  const exact = reconcile(single, { ...png, sha256: sha }, probe({ sha256: sha, byteLength: MiB }));
  await expect(exact.result).rejects.toThrow("adopted");
  expect(exact.updates).toHaveLength(1);
  expect(exact.updates[0]).toMatchObject({ status: "queued", executionMode: "recover", providerRef: "provider",
    resultState: { recovery: { artifactId: binaryId, storageKey: exact.artifact.storageKey, etag, byteLength: MiB, sha256: sha } } });
  // Storage agrees with the plan each time; only the probe disagrees.
  for (const image of [{ sha256: "e".repeat(64), byteLength: MiB }, { sha256: sha, byteLength: MiB - 1 }]) {
    const f = reconcile(single, { ...png, sha256: sha }, probe(image));
    await expect(f.result).rejects.toMatchObject({ code: "generated_media_provider_result_unavailable" });
    expect(f.updates).toEqual([]);
  }
});

test("the storage adapter reads the exact key, asks for the checksum only for a single PUT and returns it as hex", async () => {
  const digest = Buffer.from(sha, "hex").toString("base64");
  const row = { id: binaryId, bindingHash: "b".repeat(64), storageKey: "execution/1/key", sourceEtag: null, uploadByteLength: BigInt(MiB) } as ExecutionArtifact;
  const asked: Array<[string, unknown]> = [];
  const head = (metadata: Record<string, string>, checksumSha256: string | null = digest) => generatedMediaArtifactHead(async (key, options) => {
    asked.push([key, options]);
    return { contentType: "image/png", sizeBytes: MiB, etag, metadata, checksumSha256 };
  });
  const own = { "execution-artifact-id": binaryId, "execution-binding-hash": "b".repeat(64) };
  expect(await head(own)(row)).toEqual({ etag, byteLength: BigInt(MiB), contentType: "image/png", sha256: sha });
  expect(asked).toEqual([["execution/1/key", { checksum: true }]]);
  // Multipart objects carry no whole-object SHA-256, so none is asked for or reported.
  expect(await head(own)({ ...row, uploadByteLength: BigInt(18 * MiB) })).not.toHaveProperty("sha256");
  expect(asked[1]).toEqual(["execution/1/key", { checksum: false }]);
  expect(await head(own, null)(row)).not.toHaveProperty("sha256");
  for (const foreign of [{ ...own, "execution-artifact-id": crypto.randomUUID() }, { ...own, "execution-binding-hash": "c".repeat(64) }]) {
    await expect(head(foreign)(row)).rejects.toMatchObject({ code: "generated_media_provider_result_unavailable" });
  }
  const missing = generatedMediaArtifactHead(async () => { throw Object.assign(new Error("NotFound"), { $metadata: { httpStatusCode: 404 } }); });
  expect(await missing(row)).toBeNull();
});
