import type { ClipSelectionInput } from "@narriflow/validators";
import type { ExecutionDispatchReference } from "@narriflow/validators/execution";
import { clipSelectionBytesHash, clipSelectionWindowInputHash, decodeClipSelectionInput, decodeClipSelectionResult, encodeClipSelectionResult } from "./clip-selection-input";
import { buildClipSelectionPlan, finalizeClipSelectionCandidates } from "./clip-selection-plan";
import { CLIP_DETECTION_JSON_SCHEMA, normalizeLlmClip } from "./clip-selection-policy";
import type { ClipSelectionProviderRequest, ClipSelectionProviderResult } from "./clip-selection-provider";
import { writeClipSelectionObject, type ClipSelectionStorage, type createClipSelectionPreparation } from "./clip-selection-preparation";
import { type createClipSelectionLifecycle, type ClipSelectionWindowAdmission, type ClipSelectionWindowSettlement } from "./clip-selection-window";
import { WorkflowFailure } from "./workflow-attempt-contract";
import { buildDetectedClipRows } from "./clip-detection-persistence";
import type { WorkflowRunLifecycle } from "./workflow-run-lifecycle";
import type { ClipSelectionFinalizationResult, PreparedClipSelectionFinalization } from "./clip-selection-finalization";

export type ClipSelectionControlResult = { kind: "complete"; outcome: "completed" | "failed" | "cancelled" | "superseded" | "retried" } | { kind: "wait"; dueAt: Date };
export interface ClipSelectionControlPorts {
  preparation: ReturnType<typeof createClipSelectionPreparation>;
  lifecycle: ReturnType<typeof createClipSelectionLifecycle>;
  storage: ClipSelectionStorage;
  deliver(dispatchIds: readonly string[]): Promise<void>;
  provider: { generate(input: ClipSelectionProviderRequest & { configuration: ClipSelectionInput["provider"] }): Promise<ClipSelectionProviderResult> };
  observeProvider?(input: { windowId: string; providerRequestId: string | null; rateLimitHeaders: Readonly<Record<string, string>> }): void;
  now?: () => Date;
  finalization?: Pick<WorkflowRunLifecycle, "finalizeClipSelection">;
}

/** Workflow steps receive only these metadata dispositions, never private input or model text. */
export function createClipSelectionControl(ports: ClipSelectionControlPorts) {
  const now = ports.now ?? (() => new Date());
  const responseSchemaHash = clipSelectionBytesHash(new TextEncoder().encode(JSON.stringify(CLIP_DETECTION_JSON_SCHEMA)));
  async function disposition(result: ClipSelectionWindowAdmission | ClipSelectionWindowSettlement): Promise<ClipSelectionControlResult> {
    if (result.dispatchIds.length) await ports.deliver(result.dispatchIds);
    if (result.kind === "acquired") throw new Error("An acquired owner requires a fresh start command");
    return result.kind === "wait" ? { kind: "wait", dueAt: result.dueAt } : { kind: "complete", outcome: result.kind };
  }
  async function parentDisposition(result: ClipSelectionFinalizationResult): Promise<ClipSelectionControlResult> {
    if (result.dispatchIds.length) await ports.deliver(result.dispatchIds);
    if (result.kind === "not_prepared") throw new WorkflowFailure("selection_not_prepared", "retryable", "Selection has no frozen membership");
    return result.kind === "wait" ? { kind: "wait", dueAt: result.dueAt } : { kind: "complete", outcome: result.kind };
  }
  return {
    async prepare(reference: ExecutionDispatchReference) {
      const prepared = await ports.preparation.prepare(reference);
      if (prepared.dispatchIds.length) await ports.deliver(prepared.dispatchIds);
      const { dispatchIds: _delivered, ...metadata } = prepared;
      return metadata;
    },
    async runParent(reference: ExecutionDispatchReference): Promise<ClipSelectionControlResult> {
      if (!ports.finalization) throw new Error("Selection finalization port is required");
      const prepared = await ports.preparation.prepare(reference);
      if (prepared.dispatchIds.length) await ports.deliver(prepared.dispatchIds);
      if (prepared.kind !== "prepared") return prepared.kind === "superseded" ? { kind: "complete", outcome: "superseded" }
        : parentDisposition(await ports.finalization.finalizeClipSelection(reference, null));
      const read = await ports.preparation.readFinalization(reference);
      if (read.kind === "superseded") return { kind: "complete", outcome: "superseded" };
      if (read.kind !== "ready") {
        if (read.kind === "pending") for (const child of read.dueWindows) {
          const expired = await ports.lifecycle.expire(child);
          if (expired.dispatchIds.length) await ports.deliver(expired.dispatchIds);
        }
        return parentDisposition(await ports.finalization.finalizeClipSelection(reference, null));
      }
      let inputBytes: Uint8Array, resultBytes: Uint8Array[];
      try {
        inputBytes = await ports.storage.read(read.proof.input);
        // Six bounded result objects at most. No model text leaves this step.
        resultBytes = [];
        for (const window of read.proof.windows) resultBytes.push(await ports.storage.read(window.result));
      } catch (error) {
        if (error instanceof WorkflowFailure && error.disposition === "permanent") return parentDisposition(await ports.finalization.finalizeClipSelection(reference,
          { proof: read.proof, outcome: { kind: "failure", code: "selection_result_invalid" } }));
        throw new WorkflowFailure("selection_result_unavailable", "retryable", "Private selection evidence is unavailable");
      }
      let evidence: PreparedClipSelectionFinalization;
      try {
        const capsule = await decodeClipSelectionInput(inputBytes, read.proof.input, read.parent);
        if (read.proof.selectionHash !== read.proof.input.sha256) throw new Error("Selection input binding mismatch");
        const results = await Promise.all(read.proof.windows.map(async (window, index) => {
          const result = await decodeClipSelectionResult(resultBytes[index]!, window.result, { parentId: read.parent.id, parentGeneration: read.parent.generation, selectionHash: read.proof.selectionHash, windowIndex: window.windowIndex });
          if (result.tokensUsed !== window.tokensUsed || result.providerRequestId !== window.providerRequestId) throw new Error("Selection result metadata mismatch");
          return result;
        }));
        const plan = buildClipSelectionPlan(capsule.planning);
        const clips = plan.kind === "caption_only" ? plan.clips : finalizeClipSelectionCandidates(plan, results.flatMap(result => result.clips.map(normalizeLlmClip).filter(clip => clip !== null))).clips;
        evidence = { proof: read.proof, outcome: { kind: "clips", contentPack: capsule.planning.contentPack,
          clips: buildDetectedClipRows({ projectId: read.parent.projectId, workflowRunId: read.parent.id, clips, seed: capsule.editor, utterances: capsule.planning.utterances,
            llmMeta: { provider: "openai", model: plan.kind === "caption_only" ? "caption-only" : capsule.provider.model, totalTokensUsed: results.reduce((sum, result) => sum + result.tokensUsed, 0) } }) } };
      } catch (error) {
        evidence = { proof: read.proof, outcome: { kind: "failure", code: error instanceof WorkflowFailure && error.code === "no_clips_detected" ? "no_clips_detected" : "selection_result_invalid" } };
      }
      return parentDisposition(await ports.finalization.finalizeClipSelection(reference, evidence));
    },
    async runWindow(reference: ExecutionDispatchReference, options: { signal?: AbortSignal } = {}): Promise<ClipSelectionControlResult> {
      options.signal?.throwIfAborted();
      const metadata = await ports.preparation.readWindow(reference);
      if (!metadata) return disposition(await ports.lifecycle.expire(reference));
      if (metadata.status !== "queued") return disposition(await ports.lifecycle.admit(reference, { owner: crypto.randomUUID() }));
      const admission = await ports.lifecycle.admit(reference, { owner: crypto.randomUUID() });
      if (admission.kind !== "acquired") return disposition(admission);
      // Confirmation failure leaves an uncharged live reservation. Its registered
      // lease observation, replay or absolute deadline can revoke it durably.
      if (admission.dispatchIds.length) await ports.deliver(admission.dispatchIds);
      options.signal?.throwIfAborted();
      let bytes: Uint8Array;
      try { bytes = await ports.storage.read(metadata.input); }
      catch (error) {
        return disposition(await ports.lifecycle.retry(admission.attempt, { code: "selection_input_unavailable",
          ...(error instanceof WorkflowFailure && error.disposition === "permanent" ? {} : { dueAt: new Date(now().getTime() + 30000) }) }));
      }
      let capsule: ClipSelectionInput, userPrompt: string;
      try {
        capsule = await decodeClipSelectionInput(bytes, metadata.input, metadata.parent);
        if (metadata.selectionHash !== metadata.input.sha256 || capsule.responseSchemaHash !== await responseSchemaHash) throw new Error("Selection contract mismatch");
        const plan = buildClipSelectionPlan(capsule.planning);
        const window = plan.kind === "selection" ? plan.windows[metadata.windowIndex] : null;
        if (!window?.userPrompt || window.startSec !== metadata.startSec || window.endSec !== metadata.endSec || await clipSelectionWindowInputHash({ selectionHash: metadata.selectionHash,
          windowIndex: metadata.windowIndex, startSec: metadata.startSec, endSec: metadata.endSec }) !== reference.inputHash) throw new Error("Selection window mismatch");
        userPrompt = window.userPrompt;
      } catch { return disposition(await ports.lifecycle.retry(admission.attempt, { code: "selection_input_invalid" })); }
      options.signal?.throwIfAborted();
      const startRequestedAt = now().getTime();
      const started = await ports.lifecycle.start(admission.attempt);
      if (started.kind === "superseded") return disposition(await ports.lifecycle.expire(reference));
      if (started.kind === "already_started") return { kind: "wait", dueAt: started.leaseExpiresAt };
      // The budget is the database's start time to the earlier of lease and deadline, less however
      // long the start reply took to reach this step. A paid request never begins past either.
      const leaseAt = started.leaseExpiresAt.getTime(), deadlineAt = started.operationDeadlineAt.getTime();
      const remaining = Math.min(leaseAt, deadlineAt) - started.now.getTime() - (now().getTime() - startRequestedAt);
      if (remaining < 1) return disposition(await ports.lifecycle.retry(admission.attempt,
        leaseAt <= deadlineAt ? { code: "executor_lease_expired", dueAt: now() } : { code: "operation_deadline_exceeded" }));
      let settlement: ClipSelectionWindowSettlement;
      try {
        const signal = AbortSignal.any([...(options.signal ? [options.signal] : []), AbortSignal.timeout(Math.min(90_000, remaining))]);
        const result = await ports.provider.generate({ configuration: capsule.provider, systemPrompt: capsule.systemPrompt, userPrompt,
          schemaName: "clip_detection", schema: CLIP_DETECTION_JSON_SCHEMA, maxOutputTokens: capsule.provider.maxOutputTokens,
          operationDeadlineAt: started.operationDeadlineAt, signal });
        try { ports.observeProvider?.({ windowId: reference.subject.id, providerRequestId: result.providerRequestId, rateLimitHeaders: result.rateLimitHeaders }); } catch { /* Diagnostics cannot change a valid result. */ }
        if (result.kind === "retry") settlement = await ports.lifecycle.retry(admission.attempt, { code: result.code, dueAt: result.dueAt });
        else {
          const encoded = await encodeClipSelectionResult({ parentId: metadata.parent.id, parentGeneration: metadata.parent.generation, selectionHash: metadata.selectionHash, windowIndex: metadata.windowIndex }, result.content, result);
          const planned = await ports.lifecycle.planResultWrite(admission.attempt, encoded.sha256);
          const stored = await writeClipSelectionObject(ports.storage, planned.storageKey, encoded);
          settlement = await ports.lifecycle.complete(admission.attempt, { ...stored, tokensUsed: result.tokensUsed, providerRequestId: result.providerRequestId });
        }
      } catch (error) {
        const failure = error instanceof WorkflowFailure ? error : new WorkflowFailure("selection_execution_failed", "retryable", "Selection could not be completed");
        settlement = await ports.lifecycle.retry(admission.attempt, { code: failure.code,
          ...(failure.disposition === "retryable" ? { dueAt: new Date(now().getTime() + 30_000) } : {}) });
      }
      return disposition(settlement);
    },
  };
}
