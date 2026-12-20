import { expect, test } from "bun:test";
import type { ExecutionArtifact } from "@prisma/client";
import { GeneratedMediaExecution } from "./generated-media-execution";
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

/** A job whose outcome is unknown after its binary upload lost its commit. Reaching the adoption
 * transaction means every storage check passed. */
function reconcile(stored: Partial<ExecutionArtifact>, head: ExecutorArtifactHead | null) {
  const artifact = { id: crypto.randomUUID(), attemptToken: claimId, owner, bindingHash: "b".repeat(64), role: "validated_asset", storageKey: `execution/1/${claimId}/${owner}/binary`,
    contentType: "image/png", sourceEtag: null, committedAt: null, multipartCompleteIntentAt: null, uploadByteLength: null, byteLength: null, etag: null, checksumSha256: sha, ...stored };
  const heads: string[] = [];
  const database = {
    generatedMediaJob: { findFirst: async () => ({ id: "job", workspaceId: "w", projectId: "p", outcomeUnknown: true, claimId, resultState: {}, outputByteLimit: 20 * MiB, providerRef: null, generation: 1 }) },
    executionAttempt: { findUnique: async () => ({ owner, inputHash: "b".repeat(64) }) },
    executionArtifact: { findFirst: async ({ where }: { where: Record<string, unknown> }) => matches(artifact, where) ? artifact : null },
    $transaction: async () => { throw new Error("adopted"); },
  };
  const execution = new GeneratedMediaExecution(database as never, { model: "image-model", quality: "low", maxOutputBytes: 20 * MiB, maxAttempts: 3, maxPromptCharacters: 1000,
    promptProtection: {} as never, inputStorage: {} as never, register: async () => {}, assetUrl: async () => null,
    headArtifact: async row => { heads.push(row.storageKey); return head; } });
  return { result: execution.reconcile("w", "job", { kind: "completed", providerRef: "provider" }), heads };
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
  for (const stored of [{ uploadByteLength: BigInt(18 * MiB) }, { uploadByteLength: null }, { ...single, sourceEtag: '"pin"' }]) {
    const f = reconcile(stored, { ...png, sha256: sha });
    await expect(f.result).rejects.toMatchObject({ code: "generated_media_provider_result_unavailable" });
    expect(f.heads).toEqual([]);
  }
});
