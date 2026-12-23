import { CLIP_EDITOR_MAX_CANDIDATES, speechCleanupAsksModel, type ClipSelectionInput, type ClipSelectionParent, type EmptyClipLength } from "@narriflow/validators";
import type { ExecutionDispatchReference } from "@narriflow/validators/execution";
import { databaseIsolateId, IsolateSlots } from "@narriflow/db/client";
import { buildClipEditorRequest, buildSelectionAudit, ClipEditorRequestTooLarge, clipIsInRange, cutIsWeak, deliverMergedClips, editedClipToDetectedClip, lastResortPrompt, mergeEditedClips, momentSentences, validateClipEditorResponse, CLIP_EDITOR_REQUEST_VERSION,
  type ClipEditorMergedClip, type ClipEditorMergeRejectReason, type ClipEditorRawClip, type ClipEditorRequest } from "./clip-editor-pass";
import { CLIP_EDITOR_JSON_SCHEMA } from "./clip-editor-prompt";
import { clipSelectionContractMatches, clipSelectionEditorInputHash, clipSelectionPrompts, clipSelectionWindowInputHash, decodeClipSelectionEditorResult, decodeClipSelectionInput,
  decodeClipSelectionResult, encodeClipSelectionEditorResult, encodeClipSelectionResult } from "./clip-selection-input";
import { buildClipSelectionPlan, clipSelectionSlots, clipSelectionWindowPrompt, type ClipSelectionSearch, type ClipSelectionSlot, type ParallelClipSelectionPlan } from "./clip-selection-plan";
import { CLIP_DETECTION_JSON_SCHEMA, normalizeLlmClip, type FinalDetectedClip } from "./clip-selection-policy";
import type { ClipSelectionProviderRequest, ClipSelectionProviderResult } from "./clip-selection-provider";
import { writeClipSelectionObject, type ClipSelectionEditorRowRequest, type ClipSelectionStorage, type createClipSelectionPreparation } from "./clip-selection-preparation";
import { CLIP_SELECTION_DECODE_WAIT_MS, CLIP_SELECTION_ROLE_BUDGET, providerBudget, type createClipSelectionLifecycle, type ClipSelectionObjectReference, type ClipSelectionRole,
  type ClipSelectionWindowAdmission, type ClipSelectionWindowSettlement } from "./clip-selection-window";
import { WorkflowFailure } from "./workflow-attempt-contract";
import { buildDetectedClipRows, clipAiCleanup, utterancesNear, type DetectedClip } from "./clip-detection-persistence";
import { createGenerationSpeechCleanup, PARENT_COMMAND_MS, type GenerationCleanupPorts, type GenerationCleanupSettlement } from "./generation-speech-cleanup";
import type { DetectedClipArtifactInput } from "./workflow-run-lifecycle";
import type { WorkflowRunLifecycle } from "./workflow-run-lifecycle";
import type { ClipSelectionFinalizationProof, ClipSelectionFinalizationResult, ClipSelectionProposerReceipt, PreparedClipSelectionFinalization, SelectionGaps } from "./clip-selection-finalization";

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
  /** Default: this isolate's. */
  decodes?: IsolateSlots;
  finalization?: Pick<WorkflowRunLifecycle, "finalizeClipSelection" | "refuseClipSelection">;
  /** AI speech cleanup of delivered clips. Without it every clip gets Rule-based cleanup. */
  speechCleanup?: GenerationCleanupPorts;
}

/** What AI speech cleanup of the delivered clips needs once the capsule is out of scope: the delivered clips, their
 * seed and the source utterances near them, never the capsule or the plan. */
interface DeliveredCleanup {
  rows: Parameters<typeof buildDetectedClipRows>[0];
  transcript: { id: string; contentHash: string };
  languageCode: string | null;
}

/** Capsules one isolate decodes at once. A decode peaks near 10 MB and a run's rows start, and answer, together. A step
 * never holds a Database Slot while it waits here, and opens no client while it decodes, so neither wait blocks the other. */
const isolateDecodes = new IsolateSlots({ label: "selection_decode", capacity: 2,
  waitMs: { request: CLIP_SELECTION_DECODE_WAIT_MS, background: CLIP_SELECTION_DECODE_WAIT_MS } });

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
  /** A second request this answer calls for, sent in the same attempt when there is time. */
  followUp?(content: string): PreparedWindowCall["request"] | null;
  /** `fallback` is the first answer, used when the second one in `result` does not hold up. */
  encode(result: CompletedProviderResult, fallback?: string): Promise<{ bytes: Uint8Array; sha256: string; byteLength: number }>;
}

/** Keeps a storage failure apart from evidence that was read and does not decode. */
class SelectionReadFailed extends Error {
  constructor(readonly permanent: boolean) { super("Private selection evidence could not be read"); }
}

/** One proposer row's usable clips, in array order. `planWindow` is the plan window the row covered, never its slot. */
function windowPool(result: Awaited<ReturnType<typeof decodeClipSelectionResult>>, planWindow: number): ClipEditorRawClip[] {
  return result.clips.flatMap(raw => {
    const clip = normalizeLlmClip(raw);
    return clip ? [{ windowIndex: planWindow, clip }] : [];
  });
}
/** A selection plan meets rows only through this check: the rows' proposer count must be the plan's own,
 * or a slot would map to the wrong search or plan window. */
function slotFor(plan: ParallelClipSelectionPlan, windowCount: number, slot: number): ClipSelectionSlot {
  const slots = clipSelectionSlots(plan), found = slots[slot];
  if (windowCount !== slots.length || !found) throw new Error("Selection window mismatch");
  return found;
}
function editorRequest(capsule: ClipSelectionInput, plan: ParallelClipSelectionPlan, search: ClipSelectionSearch, rawClips: ClipEditorRawClip[]) {
  return buildClipEditorRequest({ plan, search, rawClips, projectTitle: capsule.planning.projectTitle, sourceLanguageCode: capsule.planning.sourceLanguageCode });
}
/** What a run did not look at or did not deliver. `uncheckedWindows` counts the plan windows it cannot vouch for, in any of its
 * searches. A window a search's editor read is checked for that search. Any other is checked only when its proposer found
 * nothing in it and none found a moment that no editor then judged. `editedSlots` are the proposer slots with a completed
 * editor row. `emptyLengths` says why a length the video has room for delivered nothing; a search with an unchecked window
 * cannot say that the length has no cut. */
function selectionGaps(plan: ParallelClipSelectionPlan, results: Array<Parameters<typeof windowPool>[0]>, editedSlots: ReadonlySet<number>,
  merged: readonly ClipEditorMergedClip[], delivered: readonly ClipEditorMergedClip[]): SelectionGaps {
  const slots = clipSelectionSlots(plan), uncheckedBy = new Map(plan.searches.map(search => [search, new Set<number>()]));
  for (const [search, unchecked] of uncheckedBy) {
    const edited = new Set<number>(), empty = new Set<number>(), unjudged = new Set<number>();
    for (const result of results) {
      const { search: own, planWindow } = slots[result.windowIndex]!;
      if (own === search) (editedSlots.has(result.windowIndex) ? edited : windowPool(result, planWindow).length ? unjudged : empty).add(planWindow);
    }
    for (const { windowIndex } of search.windows) if (!edited.has(windowIndex) && (unjudged.has(windowIndex) || !empty.has(windowIndex))) unchecked.add(windowIndex);
  }
  const emptyLengths = plan.offeredLengths.flatMap((range): EmptyClipLength[] => {
    if (range === "auto" || delivered.some(({ clip }) => clipIsInRange(clip, range))) return [];
    if (merged.some(({ clip }) => clipIsInRange(clip, range))) return [{ range, reason: "over_limit" }];
    const failed = plan.searches.some(search => search.ranges.includes(range) && uncheckedBy.get(search)!.size > 0);
    return [{ range, reason: failed ? "search_failed" : "no_cut" }];
  });
  return { uncheckedWindows: new Set([...uncheckedBy.values()].flatMap(windows => [...windows])).size, emptyLengths };
}
const totalTokens = (results: Array<{ tokensUsed: number }>) => results.reduce((sum, result) => sum + result.tokensUsed, 0);
function clipRowsInput(parent: ClipSelectionParent, capsule: ClipSelectionInput, clips: DetectedClip[], model: string, totalTokensUsed: number): Parameters<typeof buildDetectedClipRows>[0] {
  return { projectId: parent.projectId, workflowRunId: parent.id, clips, seed: capsule.editor, utterances: capsule.planning.utterances, llmMeta: { provider: "openai", model, totalTokensUsed } };
}
function clipRows(parent: ClipSelectionParent, capsule: ClipSelectionInput, clips: FinalDetectedClip[], model: string, totalTokensUsed: number) {
  return buildDetectedClipRows(clipRowsInput(parent, capsule, clips, model, totalTokensUsed));
}

/** Workflow steps receive only these metadata dispositions, never private input or model text. */
export function createClipSelectionControl(ports: ClipSelectionControlPorts) {
  const now = ports.now ?? (() => new Date());
  /** Runs one capsule decode under the isolate's cap. After the longest wait it goes ahead over the cap, because it may
   * hold a paid answer. What `build` returns must not reference the capsule or the plan. */
  async function decoding<T>(build: () => Promise<T>): Promise<T> {
    await ports.releaseDatabase();
    const slots = ports.decodes ?? isolateDecodes, askedAt = slots.now();
    const permit = await slots.acquire("background", "overdraft"), waitedMs = Math.round(permit.acquiredAt - askedAt);
    const log = (level: "info" | "warn", message: string, fields: object) => console.warn(JSON.stringify({ level, message, isolate: databaseIsolateId(), live: slots.live, waitedMs, ...fields }));
    if (slots.live > slots.capacity) log("warn", "selection_decode_overdraft", {});
    try { return await build(); }
    finally {
      slots.release(permit);
      log("info", "selection_decode_close", { heldMs: Math.round(slots.now() - permit.acquiredAt) });
    }
  }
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
  /** Bounded result objects, read together: at most 30 proposers of about 20–80 KB each. No model text leaves the step. */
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
    if (metadata.selectionHash !== metadata.input.sha256 || !await clipSelectionContractMatches(capsule)) throw new Error("Selection contract mismatch");
    const plan = buildClipSelectionPlan(capsule.planning);
    const slot = plan.kind === "selection" ? slotFor(plan, metadata.windowCount, metadata.windowIndex) : null, window = slot?.window;
    const userPrompt = plan.kind === "selection" && slot ? clipSelectionWindowPrompt(capsule.planning, plan, slot.search, slot.window) : null;
    if (!slot || !window || !userPrompt || window.startSec !== metadata.startSec || window.endSec !== metadata.endSec || await clipSelectionWindowInputHash({ selectionHash: metadata.selectionHash,
      windowIndex: metadata.windowIndex, startSec: metadata.startSec, endSec: metadata.endSec }) !== reference.inputHash) throw new Error("Selection window mismatch");
    // Edges only: the closure is held across the provider call, and the transcript's words are not.
    const sentences = plan.kind === "selection" ? plan.utterances.map(sentence => ({ ...sentence, text: "", words: [] })) : [];
    const binding = { parentId: metadata.parent.id, parentGeneration: metadata.parent.generation, selectionHash: metadata.selectionHash, windowIndex: metadata.windowIndex };
    return {
      request: { configuration: capsule.provider, systemPrompt: clipSelectionPrompts(capsule, slot.search.family).proposer, userPrompt, schemaName: "clip_detection", schema: CLIP_DETECTION_JSON_SCHEMA,
        maxOutputTokens: capsule.provider.maxOutputTokens },
      encode: result => encodeClipSelectionResult(binding, result.content, result, clip => momentSentences(sentences, clip) !== null),
    };
  }

  /** Everything an editor call is built from, read and checked. The editor reads it once for the request and
   * again for the answer, so the capsule, plan and candidates are not held during the call. Both reads see
   * the same immutable, hash-checked objects. */
  async function editorInput(reference: ExecutionDispatchReference, metadata: WindowMetadata) {
    const capsule = await readCapsule(metadata.input, metadata.parent);
    if (metadata.selectionHash !== metadata.input.sha256 || !metadata.proposer || !await clipSelectionContractMatches(capsule)) throw new Error("Selection contract mismatch");
    const [proposer] = await readProposerResults(metadata.parent, metadata.selectionHash, [metadata.proposer]);
    const plan = buildClipSelectionPlan(capsule.planning);
    if (plan.kind !== "selection" || metadata.proposer.windowIndex !== metadata.windowIndex - metadata.windowCount) throw new Error("Selection window mismatch");
    const { search, window, planWindow } = slotFor(plan, metadata.windowCount, metadata.proposer.windowIndex);
    if (window.startSec !== metadata.startSec || window.endSec !== metadata.endSec) throw new Error("Selection window mismatch");
    // Only this proposer row's candidates; their transcript context may cross the window's edges.
    const request = editorRequest(capsule, plan, search, windowPool(proposer!, planWindow));
    const proposerResultHash = metadata.proposer.result.sha256;
    if (await clipSelectionEditorInputHash({ selectionHash: metadata.selectionHash, windowIndex: metadata.windowIndex, proposerResultHash,
      requestVersion: capsule.editorPass.requestVersion }) !== reference.inputHash) throw new Error("Selection window mismatch");
    return { capsule, plan, request, proposer: proposer!, proposerResultHash };
  }

  async function editorCall(reference: ExecutionDispatchReference, metadata: WindowMetadata): Promise<PreparedWindowCall> {
    const { capsule: { editorPass, systemPrompts }, request: { family, userPrompt, maxOutputTokens } } = await editorInput(reference, metadata);
    const request = { configuration: editorPass.provider, systemPrompt: clipSelectionPrompts({ systemPrompts }, family).editor, userPrompt, schemaName: "clip_editor", schema: CLIP_EDITOR_JSON_SCHEMA, maxOutputTokens,
      // Only the longer families can owe a last-resort request, which repeats the prompt.
      userPromptSentOnce: family === "short" };
    return {
      request,
      followUp(content) {
        const next = lastResortPrompt({ family, userPrompt }, content);
        return next === null ? null : { ...request, userPrompt: next };
      },
      async encode(result, fallback) {
        const { capsule, plan, request, proposer, proposerResultHash } = await editorInput(reference, metadata);
        if (request.userPrompt !== userPrompt) throw new Error("Selection window mismatch");
        for (const content of fallback === undefined ? [result.content] : [result.content, fallback]) {
          const validation = validateClipEditorResponse(content, request, plan, { sourceUtterances: plan.sourceUtterances, processingStartSec: capsule.planning.contentPack.processingStartSec,
            processingEndSec: capsule.planning.contentPack.processingEndSec, sourceEdgeSec: capsule.editor.sourceDurationSec });
          // A second answer that picks nothing either leaves the first one's verdicts, judged by the plain request, on record.
          if (validation.kind === "invalid" || (fallback !== undefined && content !== fallback && !validation.clips.length)) continue;
          try {
            const audit = buildSelectionAudit({ request, result: validation, clipLengthRanges: capsule.planning.contentPack.clipLengthRanges, editor: capsule.editorPass.provider,
              proposer: { model: capsule.provider.model, tokensUsed: proposer.tokensUsed } });
            return await encodeClipSelectionEditorResult({ version: 1, parentId: metadata.parent.id, parentGeneration: metadata.parent.generation, selectionHash: metadata.selectionHash,
              windowIndex: metadata.windowIndex, proposerResultHash, requestVersion: capsule.editorPass.requestVersion, inputTokens: result.inputTokens, outputTokens: result.outputTokens, tokensUsed: result.tokensUsed,
              providerRequestId: result.providerRequestId, audit });
          } catch { /* As unusable as an invalid answer. */ }
        }
        // An answer that cannot be used gets the row's next attempt, as a failed call does.
        throw new WorkflowFailure("selection_editor_result_invalid", "retryable", "The editor's answer could not be used");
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

  /** Every proposer has ended: either the run ends on the pools alone, or each completed proposer with candidates goes to
   * its own editor row. An oversized pool loses only its own editor. */
  function judgePool({ parent, proof }: Extract<FinalizationRead, { kind: "needs_editor" }>) {
    return overEvidence<{ evidence: PreparedClipSelectionFinalization } | { editors: ClipSelectionEditorRowRequest[] }>(proof, async () => {
      const { capsule, results } = await readProposals(parent, proof);
      const plan = buildClipSelectionPlan(capsule.planning);
      // The plan's proposer count, checked before either outcome as restore checks it: a caption-only plan stages one placeholder row.
      if ((plan.kind === "selection" ? clipSelectionSlots(plan).length : 1) !== proof.windowCount) throw new Error("Selection window mismatch");
      if (plan.kind === "caption_only") return { evidence: { proof, outcome: { kind: "caption_only", contentPack: capsule.planning.contentPack,
        clips: clipRows(parent, capsule, plan.clips, "caption-only", totalTokens(results)) } } };
      const editors: ClipSelectionEditorRowRequest[] = [];
      let oversizedPools = 0;
      for (const [index, result] of results.entries()) {
        const receipt = proof.windows[index]!;
        const { search, planWindow } = slotFor(plan, proof.windowCount, receipt.windowIndex);
        let request: ClipEditorRequest;
        try { request = editorRequest(capsule, plan, search, windowPool(result, planWindow)); }
        catch (error) {
          if (error instanceof ClipEditorRequestTooLarge) { oversizedPools++; continue; }
          throw error;
        }
        if (!request.candidates.length) continue;
        const windowIndex = proof.windowCount + receipt.windowIndex;
        editors.push({ windowIndex, estimatedTokens: Math.ceil((clipSelectionPrompts(capsule, search.family).editor.length + request.userPrompt.length) / 4) + request.maxOutputTokens,
          // The version the preparation recomputes. A capsule frozen under another one is refused by the editor window itself.
          inputHash: await clipSelectionEditorInputHash({ selectionHash: proof.selectionHash, windowIndex, proposerResultHash: receipt.result.sha256,
            requestVersion: CLIP_EDITOR_REQUEST_VERSION }) });
      }
      if (oversizedPools) console.warn(JSON.stringify({ level: "warn", message: "clip_selection_oversized_pools", workflowRunId: parent.id, oversizedPools }));
      if (!editors.length) return { evidence: { proof, outcome: oversizedPools ? { kind: "failure", code: "selection_request_too_large" }
        : { kind: "empty_pool", ...selectionGaps(plan, results, new Set(), [], []) } } };
      return { editors };
    });
  }
  /** Every editor row's stored picks, merged into one ranked list across passes, as Clip rows with Rule-based cleanup. Each
   * row's request is rebuilt from the same plan and its own proposer row's pool, so a kept clip maps back through its own
   * pass. When the run asks for AI cleanup, `cleanup` carries what the delivered clips need for it. */
  async function editedEvidence({ parent, proof }: Extract<FinalizationRead, { kind: "edited" }>): Promise<{ evidence: PreparedClipSelectionFinalization; cleanup?: DeliveredCleanup }> {
    return overEvidence(proof, async () => {
      const { capsule, results } = await readProposals(parent, proof);
      const plan = buildClipSelectionPlan(capsule.planning);
      if (plan.kind !== "selection") throw new Error("Selection window mismatch");
      const { windowCount } = proof;
      const proposerResults = new Map(proof.windows.map((receipt, index) => [receipt.windowIndex, { receipt, result: results[index]! }]));
      const rows: Array<{ slot: number; windowIndex: number; pass: number; editor: Awaited<ReturnType<typeof decodeClipSelectionEditorResult>>; request: ClipEditorRequest }> = [];
      for (const receipt of proof.editors) {
        const slot = receipt.windowIndex - windowCount, proposer = proposerResults.get(slot);
        if (!proposer) throw new Error("Selection window mismatch");
        const { search, planWindow, pass } = slotFor(plan, windowCount, slot);
        const editor = await decodeClipSelectionEditorResult(await read(receipt.result), receipt.result, { parentId: parent.id, parentGeneration: parent.generation, selectionHash: proof.selectionHash,
          windowIndex: receipt.windowIndex, proposerResultHash: proposer.receipt.result.sha256, requestVersion: capsule.editorPass.requestVersion });
        if (editor.tokensUsed !== receipt.tokensUsed || editor.providerRequestId !== receipt.providerRequestId) throw new Error("Selection result metadata mismatch");
        rows.push({ slot, windowIndex: planWindow, pass, editor, request: editorRequest(capsule, plan, search, windowPool(proposer.result, planWindow)) });
      }
      // A length the video is too short for is owed no clip.
      const lengths = { maxClips: capsule.planning.contentPack.maxClips, clipLengthRanges: plan.offeredLengths };
      const merge = mergeEditedClips(rows.map(row => ({ windowIndex: row.windowIndex, pass: row.pass, audit: row.editor.audit })), lengths);
      const delivery = deliverMergedClips(merge.clips, lengths);
      // Every pass has a row over each plan window, so a kept clip finds its request by its own pass and window.
      const requests = new Map(rows.map(row => [`${row.pass}:${row.windowIndex}`, row.request]));
      const mergeRejected: Record<ClipEditorMergeRejectReason, number> = { same_payoff_line: 0, near_duplicate: 0, below_score_floor: 0, over_safety_cap: 0 };
      for (const rejection of merge.rejected) mergeRejected[rejection.reason]++;
      const sum = (value: (row: (typeof rows)[number]) => number) => rows.reduce((total, row) => total + value(row), 0);
      // A plan window is covered when every search has a completed editor row over it; failed rows, empty and oversized pools leave none.
      const editedSlots = new Set(rows.map(row => row.slot));
      const covered = (planWindow: number) => plan.searches.every(search => rows.some(row => row.windowIndex === planWindow && row.pass >= search.firstPass && row.pass < search.firstPass + search.passes));
      const tokensUsed = totalTokens(results) + sum(row => row.editor.tokensUsed);
      const detected = (items: typeof merge.clips) => items.map(item => editedClipToDetectedClip(item.clip, requests.get(`${item.pass}:${item.windowIndex}`)!, plan));
      const prepared = (items: typeof merge.clips) => clipRows(parent, capsule, detected(items), capsule.editorPass.provider.model, tokensUsed);
      const delivered = detected(delivery.delivered);
      const { cleanup } = capsule.editor;
      const evidence: PreparedClipSelectionFinalization = { proof, outcome: { kind: "edited", contentPack: capsule.planning.contentPack,
        clips: clipRows(parent, capsule, delivered, capsule.editorPass.provider.model, tokensUsed), spares: prepared(delivery.spares), belowFloor: delivery.delivered.some(({ clip }) => cutIsWeak(clip)),
        ...selectionGaps(plan, results, editedSlots, merge.clips, delivery.delivered),
        counts: { editors: rows.length, passes: plan.passes, failedProposers: windowCount - proof.windows.length,
          // The editor request refuses exactly these pools (`ClipEditorRequestTooLarge`).
          oversizedPools: results.filter(result => windowPool(result, 0).length > CLIP_EDITOR_MAX_CANDIDATES).length,
          uncoveredWindows: plan.searches[0]!.windows.map(window => window.windowIndex).filter(index => !covered(index)), screened: merge.screened,
          candidates: sum(row => row.editor.audit.candidates.length), delivered: sum(row => row.editor.audit.delivered),
          rejected: sum(row => row.editor.audit.rejectedTotal), noValidCuts: sum(row => row.editor.audit.outcome === "no_valid_cuts" ? 1 : 0), merged: merge.clips.length, mergeRejected,
          editorInputTokens: sum(row => row.editor.inputTokens), editorOutputTokens: sum(row => row.editor.outputTokens) } } };
      if (!ports.speechCleanup || !delivered.length || !speechCleanupAsksModel(cleanup.settings)) return { evidence };
      const deliveredRows = clipRowsInput(parent, capsule, delivered, capsule.editorPass.provider.model, tokensUsed);
      return { evidence, cleanup: { rows: { ...deliveredRows, utterances: utterancesNear(deliveredRows.utterances, delivered) },
        transcript: { id: capsule.transcript.id, contentHash: capsule.transcript.contentHash }, languageCode: cleanup.languageCode } };
    });
  }

  /** The delivered clips' AI speech cleanup, outside the decode permit and any transaction: a clip with an analysis gets a row
   * with its cuts, and a fresh result goes to finalization to settle with its Rule-based row as the fallback. `deferUntil`:
   * another owner is analyzing one of the clips, so the command finalizes nothing and waits. */
  async function withSpeechCleanup(run: ReturnType<typeof createGenerationSpeechCleanup> | null,
    built: { evidence: PreparedClipSelectionFinalization; cleanup?: DeliveredCleanup }): Promise<PreparedClipSelectionFinalization | { deferUntil: Date }> {
    const { evidence, cleanup } = built;
    if (!run || !cleanup || evidence.outcome.kind !== "edited") return evidence;
    const { rows } = cleanup, parent = { workflowRunId: rows.workflowRunId, projectId: rows.projectId };
    const windowOf = (clip: (typeof rows.clips)[number]) => ({ startSec: clip.startSec, endSec: clip.endSec });
    const outcomes = await run.analyze({ ...parent, transcript: cleanup.transcript, languageCode: cleanup.languageCode, utterances: rows.utterances,
      clips: rows.clips.map((clip, index) => ({ index, window: windowOf(clip) })) });
    const defer = [...outcomes.values()].find(outcome => outcome.kind === "defer");
    if (defer) return { deferUntil: defer.until };
    // AI cuts past 30% of a clip reject the analysis for that clip: it keeps its Rule-based row, and a fresh hold goes back unpaid.
    const ai = new Map([...outcomes].flatMap(([index, outcome]) => outcome.kind === "ai"
      ? [[index, { outcome, ...clipAiCleanup(rows.seed.cleanup, rows.utterances, windowOf(rows.clips[index]!), outcome.items) }] as const] : []));
    const overLimit = [...ai.values()].flatMap(({ outcome, overLimit }) => overLimit && outcome.settlement ? [outcome.settlement.hold] : []);
    if (overLimit.length) await run.release(overLimit, "over_limit");
    const aiItems = new Map([...ai].flatMap(([index, { outcome, overLimit }]) => overLimit ? [] : [[index, outcome.items] as const]));
    if (!aiItems.size) return evidence;
    const aiRows = buildDetectedClipRows({ ...rows, aiItems });
    const settlements: GenerationCleanupSettlement<DetectedClipArtifactInput>[] = [];
    const clips = evidence.outcome.clips.map((ruleClip, index) => {
      const clip = ai.get(index);
      if (!clip || clip.overLimit) return ruleClip;
      if (clip.outcome.settlement) settlements.push({ clipIndex: index, ...clip.outcome.settlement, ruleClip });
      return aiRows[index]!;
    });
    return { ...evidence, outcome: { ...evidence.outcome, clips, speechCleanup: settlements } };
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
      // One command's AI cleanup: its holds last until shortly after this command's own timeout.
      const cleanup = ports.speechCleanup ? createGenerationSpeechCleanup(ports.speechCleanup, { endsAt: now().getTime() + PARENT_COMMAND_MS }) : null;
      /** Null asks for another pass: the rows moved past what this pass read. */
      async function finalize(evidence: PreparedClipSelectionFinalization | null): Promise<ClipSelectionControlResult | null> {
        return settle(await finalization!.finalizeClipSelection(reference, evidence));
      }
      async function settle(result: ClipSelectionFinalizationResult): Promise<ClipSelectionControlResult | null> {
        if (result.kind === "phase_advanced") return null;
        if (result.dispatchIds.length) await ports.deliver(result.dispatchIds);
        if (result.kind === "not_prepared") throw new WorkflowFailure("selection_not_prepared", "retryable", "Selection has no frozen membership");
        return result.kind === "wait" ? { kind: "wait", dueAt: result.dueAt } : { kind: "complete", outcome: result.kind };
      }
      async function pass(): Promise<ClipSelectionControlResult | null> {
        const prepared = await ports.preparation.prepare(reference);
        if (prepared.kind === "refused") return settle(await finalization!.refuseClipSelection(reference, prepared.errorCode));
        if (prepared.kind === "wait") return { kind: "wait", dueAt: prepared.dueAt };
        if (prepared.dispatchIds.length) await ports.deliver(prepared.dispatchIds);
        if (prepared.kind !== "prepared") return prepared.kind === "superseded" ? { kind: "complete", outcome: "superseded" } : finalize(null);
        const state = await ports.preparation.readFinalization(reference);
        if (state.kind === "superseded") return { kind: "complete", outcome: "superseded" };
        if (state.kind === "edited") {
          const evidence = await withSpeechCleanup(cleanup, await decoding(() => editedEvidence(state)));
          return "deferUntil" in evidence ? { kind: "wait", dueAt: evidence.deferUntil } : finalize(evidence);
        }
        if (state.kind === "needs_editor") {
          const next = await decoding(() => judgePool(state));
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
      try {
        for (let count = 0; count < PARENT_PASSES; count++) {
          const result = await pass();
          if (result) return result;
        }
        throw new WorkflowFailure("selection_phase_busy", "retryable", "Selection phases kept advancing");
      } finally {
        // A hold that settled with its clips is left alone; any other is freed now, so a step retry can reserve afresh.
        await cleanup?.releaseStaged("command_ended").catch(error => console.warn(JSON.stringify({ level: "warn", message: "generation_speech_cleanup_release_failed",
          workflowRunId: reference.subject.id, error: error instanceof Error ? error.message : String(error) })));
      }
    },
    /** `owner` names the Workflow instance (`clipSelectionWindowOwner`), so a step's retry finds the attempt an earlier try left. */
    async runWindow(reference: ExecutionDispatchReference, options: { owner: string; signal?: AbortSignal }): Promise<ClipSelectionControlResult> {
      options.signal?.throwIfAborted();
      const metadata = await ports.preparation.readWindow(reference);
      if (!metadata) return disposition(await ports.lifecycle.expire(reference));
      const admission = await ports.lifecycle.admit(reference, { owner: options.owner });
      if (metadata.status !== "queued" || admission.kind !== "acquired") return disposition(admission);
      // Confirmation failure leaves an uncharged live reservation. This instance's next try replaces it at once;
      // its registered lease observation or absolute deadline can revoke it too.
      if (admission.dispatchIds.length) await ports.deliver(admission.dispatchIds);
      options.signal?.throwIfAborted();
      const { role } = metadata, budget = CLIP_SELECTION_ROLE_BUDGET[role];
      let call: PreparedWindowCall;
      try { call = await decoding(() => (role === "editor" ? editorCall : proposerCall)(reference, metadata)); }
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
      // A waiting row needs no client, and a run's rows can wait by the dozen. The settlement below opens a fresh one.
      await ports.releaseDatabase();
      const timeLeft = () => providerBudget({ startedNow: started.now, leaseExpiresAt: started.leaseExpiresAt, operationDeadlineAt: started.operationDeadlineAt,
        elapsedMs: now().getTime() - startRequestedAt, role });
      const allowance = timeLeft();
      if (allowance.kind === "too_late") return outOfTime(allowance.limit, now());
      let settlement: ClipSelectionWindowSettlement;
      try {
        // A first call that failed usually ran out of time on a slow default tier, and a retry there runs out too.
        // On 2026-12-22 that lost 8 of 10 editors; priority answered the same requests in 23 to 31 s.
        const ask = async (request: PreparedWindowCall["request"], abortMs: number) => {
          const signal = AbortSignal.any([...(options.signal ? [options.signal] : []), AbortSignal.timeout(abortMs)]);
          const answer = await ports.provider.generate({ ...request, ...(started.attempt > 1 ? { serviceTier: "priority" as const } : {}), operationDeadlineAt: started.operationDeadlineAt, signal });
          try { ports.observeProvider?.({ windowId: reference.subject.id, role, providerRequestId: answer.providerRequestId, rateLimitHeaders: answer.rateLimitHeaders }); } catch { /* Diagnostics cannot change a valid result. */ }
          return answer;
        };
        /** The second answer a first one calls for, with both calls' tokens. It is optional: whatever stops it leaves the first answer. */
        const askAgain = async (first: CompletedProviderResult): Promise<CompletedProviderResult | null> => {
          const request = call.followUp?.(first.content), left = timeLeft();
          if (!request || left.kind === "too_late") return null;
          const second = await ask(request, left.abortMs).catch(() => null);
          return second?.kind !== "completed" ? null : { ...second, tokensUsed: first.tokensUsed + second.tokensUsed, inputTokens: first.inputTokens + second.inputTokens,
            outputTokens: first.outputTokens + second.outputTokens };
        };
        const first = await ask(call.request, allowance.abortMs);
        if (first.kind === "retry") settlement = await ports.lifecycle.retry(admission.attempt, { code: first.code, dueAt: first.dueAt });
        else {
          const second = await askAgain(first), result = second ?? first;
          const encoded = await decoding(() => call.encode(result, second ? first.content : undefined));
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
