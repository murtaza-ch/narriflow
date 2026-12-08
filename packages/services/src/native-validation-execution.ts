import type { ExecutionArtifact, PrismaClient } from "@prisma/client";
import type { ExecutionDeadline } from "@narriflow/validators/execution";
import { nativeValidationEvidenceSchema, type NativeValidationEvidence } from "@narriflow/validators/native-validation";
import type { ExecutorArtifactCommit } from "./executor-domain-control";
import { createExecutorControl, ExecutorControlError, type ExecutorArtifactHead } from "./executor-control";
import { createExecutionTransfer } from "./execution-transfer";
import type { createExecutionStorage } from "./execution-storage";
import type { ThumbnailFrameExecution } from "./thumbnail-frame-execution";

/** What a domain's `prepareExecution` answers: the Workflow sleeps, waits, or stops. */
export type NativeValidationPreparation =
  | { kind: "terminal" | "superseded" }
  | { kind: "sleep" | "capacity_wait"; dueAt: Date }
  | { kind: "dependency_wait"; dueAt: Date; deadlineDispatchId: string; dispatchIds: readonly string[] }
  | { kind: "waiting"; deadline: ExecutionDeadline; deliveryId: string; dispatchIds: readonly string[] };

/** A committed `asset_validation` output; a probe carries the evidence read from it. */
export interface NativeValidationCommit extends ExecutorArtifactCommit { evidence?: NativeValidationEvidence }

export interface NativeValidationDependencies {
  head(key: string): Promise<{ contentType: string | null; sizeBytes: number | null; etag: string }>;
  register(ids: readonly string[]): Promise<void>;
}

/** The root storage adapter reads only this exact assigned key, capped at 64 KiB.
 * Native metadata is sealed in storage rather than trusted from a callback. */
export async function prepareNativeValidationArtifact(artifact: ExecutorArtifactCommit, readJson: (key: string, maxBytes: number) => Promise<unknown>): Promise<NativeValidationCommit> {
  if (artifact.role === "probe") {
    if (artifact.contentType !== "application/json" || artifact.byteLength > 65536n) throw new ExecutorControlError("invalid_reference");
    return { ...artifact, evidence: nativeValidationEvidenceSchema.parse(await readJson(artifact.storageKey, 65536)) };
  }
  if (artifact.role !== "thumbnail") throw new ExecutorControlError("invalid_reference");
  return artifact;
}

/** The production composition of the Modal `asset_validation` function, which extracts thumbnail frames, for the
 * HTTP control boundary and the Workflow watchdog. */
export function createNativeValidationExecution(options: {
  domain: ThumbnailFrameExecution;
  database: PrismaClient;
  storage: ReturnType<typeof createExecutionStorage>;
  artifacts: {
    head: (assignment: Readonly<ExecutionArtifact>) => Promise<ExecutorArtifactHead | null>;
    readJson: (artifact: ExecutorArtifactCommit, maxBytes: number) => Promise<unknown>;
  };
  deliverWakes: (ids: readonly string[]) => Promise<void>;
}) {
  const control = createExecutorControl({ database: options.database, subjectKind: "thumbnail_frame", domain: options.domain,
    artifacts: { head: options.artifacts.head, prepare: (_assignment, artifact) =>
      prepareNativeValidationArtifact(artifact, (_key, maxBytes) => options.artifacts.readJson(artifact, maxBytes)) },
    deliverWakes: options.deliverWakes,
  });
  const transfer = createExecutionTransfer({ database: options.database, authority: control, storage: options.storage,
    resolvePackage: async authority => {
      const reference = authority.fence.reference;
      if (reference.subject.kind !== "thumbnail_frame" || reference.kind !== "modal_execution" || authority.functionName !== "asset_validation") throw new ExecutorControlError("invalid_reference");
      const work = await options.domain.workInput(reference.subject.id);
      if (work.inputHash !== reference.inputHash) throw new ExecutorControlError("authority_lost");
      return { input: { kind: "inline", command: work.command },
        sources: [{ ...work.source, name: "asset_source", byteLength: Number(work.source.byteLength) }],
        outputs: work.outputs.map(output => ({ ...output, maxBytes: Number(output.maxBytes) })) };
    },
  });
  return { control, transfer };
}
