import { clipDurationBounds, type ClipSelectionInput, type ClipSelectionParent } from "@narriflow/validators";
import type { ExecutionDispatchReference } from "@narriflow/validators/execution";
import { buildClipEditorRequest, buildSelectionAudit, ClipEditorRequestTooLarge, editedClipToDetectedClip, mergeEditedClips, validateClipEditorResponse, CLIP_EDITOR_REQUEST_VERSION,
  type ClipEditorMergeRejectReason, type ClipEditorRawClip, type ClipEditorRequest } from "./clip-editor-pass";
import { CLIP_EDITOR_JSON_SCHEMA } from "./clip-editor-prompt";
import { clipEditorContractMatches, clipSelectionBytesHash, clipSelectionEditorInputHash, clipSelectionWindowInputHash, decodeClipSelectionEditorResult, decodeClipSelectionInput,
  decodeClipSelectionResult, encodeClipSelectionEditorResult, encodeClipSelectionResult } from "./clip-selection-input";
import { buildClipSelectionPlan, clipSelectionWindowPrompt, type ParallelClipSelectionPlan } from "./clip-selection-plan";
import { CLIP_DETECTION_JSON_SCHEMA, normalizeLlmClip, type FinalDetectedClip } from "./clip-selection-policy";
import type { ClipSelectionProviderRequest, ClipSelectionProviderResult } from "./clip-selection-provider";
import { writeClipSelectionObject, type ClipSelectionEditorRowRequest, type ClipSelectionStorage, type createClipSelectionPreparation } from "./clip-selection-preparation";
import { CLIP_SELECTION_ROLE_BUDGET, providerBudget, type createClipSelectionLifecycle, type ClipSelectionObjectReference, type ClipSelectionRole,
  type ClipSelectionWindowAdmission, type ClipSelectionWindowSettlement } from "./clip-selection-window";
import { WorkflowFailure } from "./workflow-attempt-contract";
import { buildDetectedClipRows } from "./clip-detection-persistence";
import type { WorkflowRunLifecycle } from "./workflow-run-lifecycle";
import type { ClipSelectionFinalizationProof, ClipSelectionProposerReceipt, PreparedClipSelectionFinalization } from "./clip-selection-finalization";

export type ClipSelectionControlResult = { kind: "complete"; outcome: "completed" | "failed" | "cancelled" | "superseded" | "retried" } | { kind: "wait"; dueAt: Date };
export interface ClipSelectionControlPorts {
  preparation: Preparation;
  lifecycle: ReturnType<typeof createClipSelectionLifecycle>;
  storage: ClipSelectionStorage;
  deliver(dispatchIds: readonly string[]): Promise<void>;
  /** Disposes the invocation's database client before a provider call; the next command opens a fresh one. */
  releaseDatabase(): Promise<void>;
  provider: { generate(input: ClipSelectionProviderRequest & { configuration: ClipSelectionInput["editorPass"]["provider"] }): Promise<ClipSelectionProviderResult> };
  observeProvider?(input: { windowId: string; role: ClipSelectionRole; providerRequestId: string | null; rateLimitHeaders: Readonly<Record<string, string>> }): void;
  now?: () => Date;
  finalization?: Pick<WorkflowRunLifecycle, "finalizeClipSelection">;
}

/** Phases only move forward, so a parent needs few passes; the next Workflow retry takes more. */
const PARENT_PASSES = 4;

type Preparation = ReturnType<typeof createClipSelectionPreparation>;
type WindowMetadata = NonNullable<Awaited<ReturnType<Preparation["readWindow"]>>>;
type FinalizationRead = Awaited<ReturnType<Preparation["readFinalization"]>>;
type CompletedProviderResult = Extract<ClipSelectionProviderResult, { kind: "completed" }>;
/** One role's frozen request, and how its answer becomes the row's result object. It is held across the
 * provider call, so it keeps the request and small bindings only, never the capsule or the plan. */
interface PreparedWindowCall {
  request: Omit<ClipSelectionProviderRequest, "operationDeadlineAt" | "signal"> & { configuration: ClipSelectionInput["editorPass"]["provider"] };
  encode(result: CompletedProviderResult): Promise<{ bytes: Uint8Array; sha256: string; byteLength: number }>;
}

/** Keeps a storage failure apart from evidence that was read and does not decode. */
class SelectionReadFailed extends Error {
  constructor(readonly permanent: boolean) { super("Private selection evidence could not be read"); }
}

/** One proposer window's usable clips, in array order. */
function windowPool(result: Awaited<ReturnType<typeof decodeClipSelectionResult>>): ClipEditorRawClip[] {
  return result.clips.flatMap(raw => {
    const clip = normalizeLlmClip(raw);
    return clip ? [{ windowIndex: result.windowIndex, clip }] : [];
  });
}
function editorRequest(capsule: ClipSelectionInput, plan: ParallelClipSelectionPlan, rawClips: ClipEditorRawClip[]) {
  return buildClipEditorRequest({ plan, rawClips, projectTitle: capsule.planning.projectTitle, sourceLanguageCode: capsule.planning.sourceLanguageCode,
    clipLengthPreset: capsule.planning.contentPack.clipLengthPreset });
}
const totalTokens = (results: Array<{ tokensUsed: number }>) => results.reduce((sum, result) => sum + result.tokensUsed, 0);
function clipRows(parent: ClipSelectionParent, capsule: ClipSelectionInput, clips: FinalDetectedClip[], model: string, totalTokensUsed: number) {
  return buildDetectedClipRows({ projectId: parent.projectId, workflowRunId: parent.id, clips, seed: capsule.editor, utterances: capsule.planning.utterances,
    llmMeta: { provider: "openai", model, totalTokensUsed } });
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
  async function read(reference: ClipSelectionObjectReference): Promise<Uint8Array> {
    try { return await ports.storage.read(reference); }
    catch (error) { throw new SelectionReadFailed(error instanceof WorkflowFailure && error.disposition === "permanent"); }
  }
  /** The capsule's bytes go out of scope here, before any result is read. */
  async function readCapsule(reference: ClipSelectionObjectReference, parent: ClipSelectionParent) {
    return decodeClipSelectionInput(await read(reference), reference, parent);
  }
  /** At most six bounded result objects, read together. No model text leaves the step. */
  async function readProposerResults(parent: ClipSelectionParent, selectionHash: string, receipts: ClipSelectionProposerReceipt[]) {
    const bytes = await Promise.all(receipts.map(receipt => read(receipt.result)));
    return Promise.all(receipts.map(async (receipt, index) => {
      const result = await decodeClipSelectionResult(bytes[index]!, receipt.result, { parentId: parent.id, parentGeneration: parent.generation, selectionHash, windowIndex: receipt.windowIndex });
      if (result.tokensUsed !== receipt.tokensUsed || result.providerRequestId !== receipt.providerRequestId) throw new Error("Selection result metadata mismatch");
      return result;
    }));
  }

  async function proposerCall(reference: ExecutionDispatchReference, metadata: WindowMetadata): Promise<PreparedWindowCall> {
    const capsule = await readCapsule(metadata.input, metadata.parent);
    if (metadata.selectionHash !== metadata.input.sha256 || capsule.responseSchemaHash !== await responseSchemaHash) throw new Error("Selection contract mismatch");
    const plan = buildClipSelectionPlan(capsule.planning);
    const window = plan.kind === "selection" ? plan.windows[metadata.windowIndex] : null;
    const userPrompt = plan.kind === "selection" && window ? clipSelectionWindowPrompt(capsule.planning, plan, window) : null;
    if (!window || !userPrompt || window.startSec !== metadata.startSec || window.endSec !== metadata.endSec || await clipSelectionWindowInputHash({ selectionHash: metadata.selectionHash,
      windowIndex: metadata.windowIndex, startSec: metadata.startSec, endSec: metadata.endSec }) !== reference.inputHash) throw new Error("Selection window mismatch");
    const binding = { parentId: metadata.parent.id, parentGeneration: metadata.parent.generation, selectionHash: metadata.selectionHash, windowIndex: metadata.windowIndex };
    return {
      request: { configuration: capsule.provider, systemPrompt: capsule.systemPrompt, userPrompt, schemaName: "clip_detection", schema: CLIP_DETECTION_JSON_SCHEMA,
        maxOutputTokens: capsule.provider.maxOutputTokens },
      encode: result => encodeClipSelectionResult(binding, result.content, result),
    };
  }

  /** Everything an editor call is built from, read and checked. The editor reads it once for the request and
   * again for the answer, so the capsule, plan and candidates are not held during the call. Both reads see
   * the same immutable, hash-checked objects. */
  async function editorInput(reference: ExecutionDispatchReference, metadata: WindowMetadata) {
    const capsule = await readCapsule(metadata.input, metadata.parent);
    if (metadata.selectionHash !== metadata.input.sha256 || !metadata.proposer || !await clipEditorContractMatches(capsule.editorPass)) throw new Error("Selection contract mismatch");
    const [proposer] = await readProposerResults(metadata.parent, metadata.selectionHash, [metadata.proposer]);
    const plan = buildClipSelectionPlan(capsule.planning);
    const window = plan.kind === "selection" ? plan.windows[metadata.proposer.windowIndex] : null;
    if (plan.kind !== "selection" || !window || window.startSec !== metadata.startSec || window.endSec !== metadata.endSec) throw new Error("Selection window mismatch");
    // Only this window's candidates; their transcript context may cross the window's edges.
    const request = editorRequest(capsule, plan, windowPool(proposer!));
    const proposerResultHash = metadata.proposer.result.sha256;
    if (await clipSelectionEditorInputHash({ selectionHash: metadata.selectionHash, windowIndex: metadata.windowIndex, proposerResultHash,
      requestVersion: capsule.editorPass.requestVersion }) !== reference.inputHash) throw new Error("Selection window mismatch");
    return { capsule, plan, request, proposer: proposer!, proposerResultHash };
  }

  async function editorCall(reference: ExecutionDispatchReference, metadata: WindowMetadata): Promise<PreparedWindowCall> {
    const { capsule: { editorPass }, request: { userPrompt, maxOutputTokens } } = await editorInput(reference, metadata);
    return {
      request: { configuration: editorPass.provider, systemPrompt: editorPass.systemPrompt, userPrompt, schemaName: "clip_editor", schema: CLIP_EDITOR_JSON_SCHEMA, maxOutputTokens },
      async encode(result) {
        const { capsule, plan, request, proposer, proposerResultHash } = await editorInput(reference, metadata);
        if (request.userPrompt !== userPrompt) throw new Error("Selection window mismatch");
        // An answer that cannot be used gets the row's second attempt, as a failed call does.
        const invalid = () => new WorkflowFailure("selection_editor_result_invalid", "retryable", "The editor's answer could not be used");
        const validation = validateClipEditorResponse(result.content, request, plan, { sourceUtterances: plan.sourceUtterances, processingStartSec: capsule.planning.contentPack.processingStartSec,
          processingEndSec: capsule.planning.contentPack.processingEndSec, sourceEdgeSec: capsule.editor.sourceDurationSec, storedMaxDurationSec: clipDurationBounds(false).maxSec });
        if (validation.kind === "invalid") throw invalid();
        try {
          const audit = buildSelectionAudit({ plan, request, result: validation, lengthPreset: capsule.planning.contentPack.clipLengthPreset, editor: capsule.editorPass.provider,
            proposer: { model: capsule.provider.model, tokensUsed: proposer.tokensUsed } });
          return await encodeClipSelectionEditorResult({ version: 1, parentId: metadata.parent.id, parentGeneration: metadata.parent.generation, selectionHash: metadata.selectionHash,
            windowIndex: metadata.windowIndex, proposerResultHash, requestVersion: capsule.editorPass.requestVersion, inputTokens: result.inputTokens, outputTokens: result.outputTokens, tokensUsed: result.tokensUsed,
            providerRequestId: result.providerRequestId, audit });
        } catch { throw invalid(); }
      },
    };
  }

  /** Evidence that was read and does not hold fails the run; a transient read retries the step. */
  async function overEvidence<T>(proof: ClipSelectionFinalizationProof, build: () => Promise<T>): Promise<T | { evidence: PreparedClipSelectionFinalization }> {
    try { return await build(); }
    catch (error) {
      if (error instanceof SelectionReadFailed && !error.permanent) throw new WorkflowFailure("selection_result_unavailable", "retryable", "Private selection evidence is unavailable");
      return { evidence: { proof, outcome: { kind: "failure", code: "selection_result_invalid" } } };
    }
  }
  async function readProposals(parent: ClipSelectionParent, proof: ClipSelectionFinalizationProof) {
    if (proof.selectionHash !== proof.input.sha256) throw new Error("Selection input binding mismatch");
    const capsule = await readCapsule(proof.input, parent);
    return { capsule, results: await readProposerResults(parent, proof.selectionHash, proof.windows) };
  }

  /** Every proposer is done: either the run ends on the pool alone, or each window with candidates goes to its own editor row. */
  function judgePool({ parent, proof }: Extract<FinalizationRead, { kind: "needs_editor" }>) {
    return overEvidence<{ evidence: PreparedClipSelectionFinalization } | { editors: ClipSelectionEditorRowRequest[] }>(proof, async () => {
      const { capsule, results } = await readProposals(parent, proof);
      const plan = buildClipSelectionPlan(capsule.planning);
      if (plan.kind === "caption_only") return { evidence: { proof, outcome: { kind: "caption_only", contentPack: capsule.planning.contentPack,
        clips: clipRows(parent, capsule, plan.clips, "caption-only", totalTokens(results)) } } };
      const editors: ClipSelectionEditorRowRequest[] = [];
      for (const [index, result] of results.entries()) {
        let request: ClipEditorRequest;
        try { request = editorRequest(capsule, plan, windowPool(result)); }
        catch (error) {
          if (error instanceof ClipEditorRequestTooLarge) return { evidence: { proof, outcome: { kind: "failure", code: "selection_request_too_large" } } };
          throw error;
        }
        if (!request.candidates.length) continue;
        const windowIndex = proof.windows.length + index;
        editors.push({ windowIndex, estimatedTokens: Math.ceil((capsule.editorPass.systemPrompt.length + request.userPrompt.length) / 4) + request.maxOutputTokens,
          // The version the preparation recomputes. A capsule frozen under another one is refused by the editor window itself.
          inputHash: await clipSelectionEditorInputHash({ selectionHash: proof.selectionHash, windowIndex, proposerResultHash: proof.windows[index]!.result.sha256,
            requestVersion: CLIP_EDITOR_REQUEST_VERSION }) });
      }
      if (!editors.length) return { evidence: { proof, outcome: { kind: "empty_pool" } } };
      return { editors };
    });
  }
  /** Every editor row's stored picks, merged into one ranked list, as Clip rows. Each row's request is rebuilt from the same plan and its window's pool. */
  async function editedEvidence({ parent, proof }: Extract<FinalizationRead, { kind: "edited" }>): Promise<PreparedClipSelectionFinalization> {
    const built = await overEvidence(proof, async () => {
      const { capsule, results } = await readProposals(parent, proof);
      const plan = buildClipSelectionPlan(capsule.planning);
      if (plan.kind !== "selection") throw new Error("Selection window mismatch");
      const windowCount = proof.windows.length;
      const rows: Array<{ windowIndex: number; editor: Awaited<ReturnType<typeof decodeClipSelectionEditorResult>>; request: ClipEditorRequest }> = [];
      for (const receipt of proof.editors) {
        const proposerIndex = receipt.windowIndex - windowCount, proposer = proof.windows[proposerIndex];
        if (!proposer) throw new Error("Selection window mismatch");
        const editor = await decodeClipSelectionEditorResult(await read(receipt.result), receipt.result, { parentId: parent.id, parentGeneration: parent.generation, selectionHash: proof.selectionHash,
          windowIndex: receipt.windowIndex, proposerResultHash: proposer.result.sha256, requestVersion: capsule.editorPass.requestVersion });
        if (editor.tokensUsed !== receipt.tokensUsed || editor.providerRequestId !== receipt.providerRequestId) throw new Error("Selection result metadata mismatch");
        rows.push({ windowIndex: proposerIndex, editor, request: editorRequest(capsule, plan, windowPool(results[proposerIndex]!)) });
      }
      const lengthPreset = capsule.planning.contentPack.clipLengthPreset;
      const merge = mergeEditedClips(rows.map(row => ({ windowIndex: row.windowIndex, audit: row.editor.audit })), lengthPreset);
      const requests = new Map(rows.map(row => [row.windowIndex, row.request]));
      const clips = merge.clips.map(item => editedClipToDetectedClip(item.clip, requests.get(item.windowIndex)!, plan));
      const mergeRejected: Record<ClipEditorMergeRejectReason, number> = { same_payoff_line: 0, near_duplicate: 0, below_score_floor: 0, over_safety_cap: 0 };
      for (const rejection of merge.rejected) mergeRejected[rejection.reason]++;
      const sum = (value: (row: (typeof rows)[number]) => number) => rows.reduce((total, row) => total + value(row), 0);
      const evidence: PreparedClipSelectionFinalization = { proof, outcome: { kind: "edited", contentPack: capsule.planning.contentPack,
        clips: clipRows(parent, capsule, clips, capsule.editorPass.provider.model, totalTokens(results) + sum(row => row.editor.tokensUsed)),
        counts: { editors: rows.length, candidates: sum(row => row.editor.audit.candidates.length), delivered: sum(row => row.editor.audit.delivered),
          rejected: sum(row => row.editor.audit.rejectedTotal), noValidCuts: sum(row => row.editor.audit.outcome === "no_valid_cuts" ? 1 : 0), merged: merge.clips.length, mergeRejected,
          editorInputTokens: sum(row => row.editor.inputTokens), editorOutputTokens: sum(row => row.editor.outputTokens) } } };
      return { evidence };
    });
    return built.evidence;
  }

  return {
    async prepare(reference: ExecutionDispatchReference) {
      const prepared = await ports.preparation.prepare(reference);
      if (prepared.dispatchIds.length) await ports.deliver(prepared.dispatchIds);
      const { dispatchIds: _delivered, ...metadata } = prepared;
      return metadata;
    },
    async runParent(reference: ExecutionDispatchReference): Promise<ClipSelectionControlResult> {
      const { finalization } = ports;
      if (!finalization) throw new Error("Selection finalization port is required");
      /** Null asks for another pass: the rows moved past what this pass read. */
      async function finalize(evidence: PreparedClipSelectionFinalization | null): Promise<ClipSelectionControlResult | null> {
        const result = await finalization!.finalizeClipSelection(reference, evidence);
        if (result.kind === "phase_advanced") return null;
        if (result.dispatchIds.length) await ports.deliver(result.dispatchIds);
        if (result.kind === "not_prepared") throw new WorkflowFailure("selection_not_prepared", "retryable", "Selection has no frozen membership");
        return result.kind === "wait" ? { kind: "wait", dueAt: result.dueAt } : { kind: "complete", outcome: result.kind };
      }
      async function pass(): Promise<ClipSelectionControlResult | null> {
        const prepared = await ports.preparation.prepare(reference);
        if (prepared.dispatchIds.length) await ports.deliver(prepared.dispatchIds);
        if (prepared.kind !== "prepared") return prepared.kind === "superseded" ? { kind: "complete", outcome: "superseded" } : finalize(null);
        const state = await ports.preparation.readFinalization(reference);
        if (state.kind === "superseded") return { kind: "complete", outcome: "superseded" };
        if (state.kind === "edited") return finalize(await editedEvidence(state));
        if (state.kind === "needs_editor") {
          const next = await judgePool(state);
          if ("evidence" in next) return finalize(next.evidence);
          const editor = await ports.preparation.ensureEditorWindows(reference, { proof: state.proof, editors: next.editors });
          if (editor.kind === "superseded") return { kind: "complete", outcome: "superseded" };
          // Another invocation or a cancel ended the run: the terminal replay delivers what it committed.
          if (editor.kind === "terminal") return finalize(null);
          if (editor.dispatchIds.length) await ports.deliver(editor.dispatchIds);
          return null;
        }
        if (state.kind === "proposing" || state.kind === "editing") for (const child of state.dueWindows) {
          const expired = await ports.lifecycle.expire(child);
          if (expired.dispatchIds.length) await ports.deliver(expired.dispatchIds);
        }
        return finalize(null);
      }
      for (let count = 0; count < PARENT_PASSES; count++) {
        const result = await pass();
        if (result) return result;
      }
      throw new WorkflowFailure("selection_phase_busy", "retryable", "Selection phases kept advancing");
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
      const { role } = metadata, budget = CLIP_SELECTION_ROLE_BUDGET[role];
      let call: PreparedWindowCall;
      try { call = await (role === "editor" ? editorCall : proposerCall)(reference, metadata); }
      catch (error) {
        if (error instanceof SelectionReadFailed) return disposition(await ports.lifecycle.retry(admission.attempt, { code: "selection_input_unavailable",
          ...(error.permanent ? {} : { dueAt: new Date(now().getTime() + 30000) }) }));
        return disposition(await ports.lifecycle.retry(admission.attempt, { code: "selection_input_invalid" }));
      }
      options.signal?.throwIfAborted();
      // Sampled before `start`, so the time since the database's own `now` is never understated.
      const startRequestedAt = now().getTime();
      const started = await ports.lifecycle.start(admission.attempt, { minRemainingMs: budget.minRemainingAtStartMs });
      if (started.kind === "superseded") return disposition(await ports.lifecycle.expire(reference));
      if (started.kind === "already_started") return { kind: "wait", dueAt: started.leaseExpiresAt };
      // Out of time before a POST. A fresh lease can help only when the lease was the shorter limit.
      const outOfTime = async (limit: "lease" | "deadline", dueAt: Date) => disposition(await ports.lifecycle.retry(admission.attempt,
        limit === "deadline" ? { code: "operation_deadline_exceeded" } : { code: "executor_lease_expired", dueAt }));
      if (started.kind === "insufficient_time") return outOfTime(started.operationDeadlineAt.getTime() - started.now.getTime() < budget.minRemainingAtStartMs ? "deadline" : "lease", started.now);
      // A database client is about 21 MB, and up to six editors wait at once. The settlement below opens a fresh one.
      await ports.releaseDatabase();
      const allowance = providerBudget({ startedNow: started.now, leaseExpiresAt: started.leaseExpiresAt, operationDeadlineAt: started.operationDeadlineAt,
        elapsedMs: now().getTime() - startRequestedAt, role });
      if (allowance.kind === "too_late") return outOfTime(allowance.limit, now());
      let settlement: ClipSelectionWindowSettlement;
      try {
        const signal = AbortSignal.any([...(options.signal ? [options.signal] : []), AbortSignal.timeout(allowance.abortMs)]);
        const result = await ports.provider.generate({ ...call.request, operationDeadlineAt: started.operationDeadlineAt, signal });
        try { ports.observeProvider?.({ windowId: reference.subject.id, role, providerRequestId: result.providerRequestId, rateLimitHeaders: result.rateLimitHeaders }); } catch { /* Diagnostics cannot change a valid result. */ }
        if (result.kind === "retry") settlement = await ports.lifecycle.retry(admission.attempt, { code: result.code, dueAt: result.dueAt });
        else {
          const encoded = await call.encode(result);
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
