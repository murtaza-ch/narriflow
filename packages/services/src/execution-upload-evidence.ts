import type { ExecutionArtifact, Prisma } from "@prisma/client";
import { EXECUTION_TRANSFER_SINGLE_PUT_MAX_BYTES, isExecutionSinglePut } from "@narriflow/validators/execution-transfer";

/** An uncommitted output whose bytes may already be in storage: its multipart completion began, or it is a planned
 * single PUT. A PUT leaves no trace on the row before its commit, so the plan (length and SHA-256 fixed by its grant)
 * is the evidence. Only an exact HEAD of the assigned key proves the bytes are there. */
export const executionUploadMayBeStored = (row: Pick<ExecutionArtifact, "multipartCompleteIntentAt" | "sourceEtag" | "uploadByteLength" | "multipartUploadId">) =>
  row.multipartCompleteIntentAt !== null || isExecutionSinglePut(row);

/** The same rule as a query filter; keep it in step with `executionUploadMayBeStored`. */
export const executionUploadMayBeStoredWhere = [
  { multipartCompleteIntentAt: { not: null } },
  { sourceEtag: null, multipartUploadId: null, uploadByteLength: { not: null, lte: BigInt(EXECUTION_TRANSFER_SINGLE_PUT_MAX_BYTES) } },
] satisfies Prisma.ExecutionArtifactWhereInput[];
