import type { PublicationNativeCommand, PublicationNativeReply } from "@narriflow/validators/publication-execution";
import type { RenderGroupOutcome } from "@narriflow/validators/render-execution";
import type { Prisma } from "@prisma/client";
import type { ExecutionArtifactRole, ExecutionCommand, ExecutionDispatchReference, ExecutionDisposition } from "@narriflow/validators/execution";

export type ExecutorDomainTransaction = Prisma.TransactionClient;

export type ExecutorDomainLock<TRef> =
  | { kind: "current"; ref: TRef }
  | { kind: "terminal"; disposition: ExecutionDisposition; dispatchIds?: readonly string[];
    /** A restricted Workspace stops the executor but ends nothing: the domain row
     * stays live, so only its own deadline may close the attempt. */
    restricted?: true };

/** Constructed from locked authority and validated server-owned work inputs. */
export interface ExecutorMutationContext {
  reference: ExecutionDispatchReference;
  attemptToken: string;
  owner: string;
  now: Date;
  leaseExpiresAt: Date;
  operationDeadlineAt: Date;
  functionName: string;
  /** Expected provenance resolved from frozen server input, never callback claims. */
  fingerprints?: {
    source: string;
    analysis: string | null;
    toolchain: string;
  };
}

/** Storage HEAD and assigned-namespace validation happen before the transaction. */
export interface ExecutorArtifactCommit {
  artifactId: string;
  role: ExecutionArtifactRole;
  storageKey: string;
  contentType: string;
  byteLength: bigint;
  sha256: string;
  etag: string;
  bindingHash: string;
}

export type ExecutorFailureInput = Pick<Extract<ExecutionCommand, { action: "fail" }>, "failureCode" | "retryable">;
export type ExecutorReleaseInput = Pick<Extract<ExecutionCommand, { action: "release" }>, "reason">;
export type ExecutorProgressInput = Pick<Extract<ExecutionCommand, { action: "progress" }>, "phase" | "progress">;
export type ExecutorMutationResult = undefined | { dispatchIds: readonly string[]; renderGroup?: RenderGroupOutcome };

export interface ExecutorExpiryObservation {
  kind: "lease" | "operation";
  observedDeadlineAt: Date;
}
export type ExecutorExpiryResult =
  | { kind: "terminal" | "superseded" | "expired"; dispatchIds?: readonly string[] }
  | { kind: "sleep"; dueAt: Date };


/** Trusted TypeScript service ports. None is exposed as a generic remote command. */
export interface ExecutorDomainControl<TRef = unknown, TArtifact extends ExecutorArtifactCommit = ExecutorArtifactCommit> {
  publicationCommandExecution?(tx: ExecutorDomainTransaction, ref: TRef, context: ExecutorMutationContext, command: PublicationNativeCommand): Promise<{reply: PublicationNativeReply; dispatchIds?: readonly string[]; complete?: boolean}>;
  expireExecution?(tx: ExecutorDomainTransaction, reference: ExecutionDispatchReference, attemptToken: string, observation: ExecutorExpiryObservation): Promise<ExecutorExpiryResult>;
  /** Epoch is already locked. Take owner-defined domain locks before the attempt lock.
   * `progressOnly` marks a progress report: it changes no usage, so a domain may
   * take its usage lock shared, in the same order. */
  lockExecution(tx: ExecutorDomainTransaction, reference: ExecutionDispatchReference, attemptToken: string, options?: { progressOnly?: boolean }): Promise<ExecutorDomainLock<TRef>>;
  acquireExecution(tx: ExecutorDomainTransaction, ref: TRef, context: ExecutorMutationContext): Promise<ExecutorMutationResult>;
  renewExecution(tx: ExecutorDomainTransaction, ref: TRef, context: ExecutorMutationContext): Promise<ExecutorMutationResult>;
  startExecution(tx: ExecutorDomainTransaction, ref: TRef, context: ExecutorMutationContext): Promise<ExecutorMutationResult>;
  commitArtifactExecution(tx: ExecutorDomainTransaction, ref: TRef, context: ExecutorMutationContext, artifact: TArtifact): Promise<ExecutorMutationResult>;
  failExecution(tx: ExecutorDomainTransaction, ref: TRef, context: ExecutorMutationContext, failure: ExecutorFailureInput): Promise<ExecutorMutationResult>;
  releaseExecution(tx: ExecutorDomainTransaction, ref: TRef, context: ExecutorMutationContext, release: ExecutorReleaseInput): Promise<ExecutorMutationResult>;
  progressExecution(tx: ExecutorDomainTransaction, ref: TRef, context: ExecutorMutationContext, progress: ExecutorProgressInput): Promise<ExecutorMutationResult>;
}
