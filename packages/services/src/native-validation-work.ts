import type { PrismaClient } from "@prisma/client";
import { ASSET_LIBRARY_CONVERTED_MAX_BYTES } from "@narriflow/validators";
import { VALIDATION_THUMBNAIL_MAX_BYTES, nativeValidationEvidenceSchema, nativeValidationInputSchema, storedContentTypesFor } from "@narriflow/validators/native-validation";
import type { ExecutorArtifactCommit } from "./executor-domain-control";
import { NativeValidationError, type NativeValidationCommit } from "./native-validation";

/** Read by the root work-package factory between live-authority checks.
 * Paths and upload URLs are supplied only by that factory/native scratch owner. */
export async function nativeValidationWorkInput(database: PrismaClient, id: string) {
  const job = await database.nativeValidationJob.findUnique({ where: { id } });
  if (!job || !job.attemptToken || job.status !== "processing") throw new NativeValidationError("native_validation_missing");
  const input = nativeValidationInputSchema.parse(job.input);
  // What the job may store: the upload itself, or the PNG (or GIF) an SVG or GIF converts to (`storedContentTypesFor`).
  // A converted PNG can be larger than the file it came from, so SVG and GIF jobs get the converted ceiling.
  const stored = input.kind === "font" ? null : storedContentTypesFor(input.contentType);
  const converting = input.contentType === "image/svg+xml" || input.contentType === "image/gif";
  const binaryMaxBytes = converting && job.inputByteLength < BigInt(ASSET_LIBRARY_CONVERTED_MAX_BYTES) ? BigInt(ASSET_LIBRARY_CONVERTED_MAX_BYTES) : job.inputByteLength;
  const expected = { contentType: input.contentType, byteLength: Number(job.inputByteLength), sha256: input.fingerprint };
  return {
    functionName: "asset_validation" as const, inputHash: job.inputHash,
    command: { kind: input.kind, expected: stored ? { ...expected, storedContentTypes: [...stored] } : expected },
    source: { storageKey: job.inputStorageKey, etag: job.inputEtag, byteLength: job.inputByteLength, sha256: input.fingerprint },
    outputs: [
      { role: input.kind === "font" ? "validated_font" as const : "validated_asset" as const, contentType: stored ? stored[0]! : input.contentType, maxBytes: binaryMaxBytes, bindingHash: job.inputHash },
      { role: "probe" as const, contentType: "application/json", maxBytes: 65536n, bindingHash: job.inputHash },
      // Every picture and video gets a library tile; audio and fonts have none.
      ...(input.kind === "visual" ? [{ role: "thumbnail" as const, contentType: "image/webp", maxBytes: BigInt(VALIDATION_THUMBNAIL_MAX_BYTES), bindingHash: job.inputHash }] : []),
    ],
  };
}

/** The root storage adapter reads only this exact assigned key, capped64KiB.
 * Native metadata is sealed in storage rather than trusted from a callback. */
export async function prepareNativeValidationArtifact(artifact: ExecutorArtifactCommit, readJson: (key: string, maxBytes: number) => Promise<unknown>): Promise<NativeValidationCommit> {
  if (artifact.role === "probe") {
    if (artifact.contentType !== "application/json" || artifact.byteLength > 65536n) throw new NativeValidationError("native_validation_object_invalid");
    return { ...artifact, evidence: nativeValidationEvidenceSchema.parse(await readJson(artifact.storageKey, 65536)) };
  }
  if (artifact.role !== "validated_font" && artifact.role !== "validated_asset" && artifact.role !== "thumbnail") throw new NativeValidationError("native_validation_object_invalid");
  return artifact;
}
