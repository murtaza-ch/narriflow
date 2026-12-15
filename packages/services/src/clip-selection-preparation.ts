import type { ClipSelectionWindow, Prisma, PrismaClient } from "@prisma/client";
import { captionEmojiPicksSchema, clipLengthsExceedSource, fillerTaggingOutcomeSchema, listFillerClassifier, parseStoredContentPack, sourceProbeSchema, transcriptUtteranceSchema, type CaptionEmojiPick, type ClipSelectionInput,
  type ClipSelectionParent, type FillerTaggingOutcome, type TranscriptUtterance } from "@narriflow/validators";
import type { ExecutionDispatchReference } from "@narriflow/validators/execution";
import { appendExecutionDispatch } from "./execution-dispatch";
import { prepareDetectedClipSeed } from "./clip-detection-persistence";
import { resolveDefaultSceneBlocks } from "./clip-default-scenes";
import { clipSelectionContract, clipSelectionEditorInputHash, clipSelectionWindowInputHash, encodeClipSelectionInput, encodeClipSelectionResult } from "./clip-selection-input";
import { CLIP_EDITOR_REQUEST_VERSION } from "./clip-editor-pass";
import { buildClipSelectionPlan, clipSelectionWindowPrompt } from "./clip-selection-plan";
import { CLIP_SELECTION_ROLE_BUDGET, clipSelectionLineageCurrent, clipSelectionMembership, clipSelectionPhase, editorProposerIndex, isEditorSlot, lockClipSelectionParent, lockClipSelectionWindow, registerClipSelectionWindow,
  type ClipSelectionMembership, type ClipSelectionObjectReference, type ClipSelectionRole } from "./clip-selection-window";
import { WorkflowFailure } from "./workflow-attempt-contract";
import { clipSelectionProposerProofMatches, type ClipSelectionFinalizationProof, type ClipSelectionProposerReceipt, type ClipSelectionResultReceipt } from "./clip-selection-finalization";
import { admitMediaCleanupObligations } from "./media-cleanup";
import { lockPlannedExecutionObject } from "./execution-object-cleanup";

type Tx = Prisma.TransactionClient;
export interface ClipSelectionStorage {
  /** Return measured HEAD metadata after writing the exact bytes to this private key. */
  write(storageKey: string, bytes: Uint8Array): Promise<{ etag: string; byteLength: number; sha256: string }>;
  /** If-Match and a bounded body read are required. The codec rechecks SHA and length. */
  read(reference: ClipSelectionObjectReference): Promise<Uint8Array>;
}
/** `windowCount` is the run's proposer-row count, the plan's passes × windows (1 for caption-only). */
export type ClipSelectionPreparation = { kind: "prepared"; windowCount: number; windows: ExecutionDispatchReference[]; dispatchIds: string[] }
  | { kind: "completed" | "failed" | "cancelled" | "superseded"; dispatchIds: string[] }
  /** The source or its settings can never be searched, so no retry helps. Nothing was stored or spent. */
  | { kind: "refused"; errorCode: string; dispatchIds: string[] }
  /** The settings do not fit the length known so far, and the video that decides has not arrived yet. */
  | { kind: "wait"; dueAt: Date; dispatchIds: string[] };
export type ClipSelectionFinalizationRead =
  | { kind: "superseded" | "terminal" | "not_prepared" | "failed" }
  | { kind: "proposing" | "editing"; dueWindows: ExecutionDispatchReference[] }
  | { kind: "needs_editor"; parent: ClipSelectionParent; proof: ClipSelectionFinalizationProof }
  | { kind: "edited"; parent: ClipSelectionParent; proof: ClipSelectionFinalizationProof & Required<Pick<ClipSelectionFinalizationProof, "editors">> };
export type ClipSelectionEditorWindow = { kind: "created"; dispatchIds: string[] }
  | { kind: "exists"; statuses: string[]; dispatchIds: string[] }
  | { kind: "superseded" | "terminal"; dispatchIds: string[] };
/** One editor row to create: slot `windowCount + s` over the completed proposer in slot `s`. */
export interface ClipSelectionEditorRowRequest { windowIndex: number; inputHash: string; estimatedTokens: number }

const inputReferenceOf = (row: ClipSelectionWindow): ClipSelectionObjectReference =>
  ({ storageKey: row.inputStorageKey, etag: row.inputEtag, sha256: row.inputChecksumSha256, byteLength: Number(row.inputByteLength) });
/** A completed row's result columns, which the CHECK constraint requires together. */
const resultReceiptOf = (row: ClipSelectionWindow): ClipSelectionResultReceipt => ({ id: row.id, generation: row.generation,
  result: { storageKey: row.resultStorageKey!, etag: row.resultEtag!, sha256: row.resultHash!, byteLength: Number(row.resultByteLength!) },
  tokensUsed: row.tokensUsed!, providerRequestId: row.providerRequestId });
const proposerReceiptOf = (row: ClipSelectionWindow): ClipSelectionProposerReceipt => ({ ...resultReceiptOf(row), windowIndex: row.windowIndex });

/** The stable driver and operation-deadline dispatch of every row that still has work, editors included. */
export async function registerSelectionChildren(tx: Tx, { proposers, editors }: ClipSelectionMembership) {
  const windows: ExecutionDispatchReference[] = [], dispatchIds: string[] = [];
  for (const row of [...proposers, ...editors]) if (row.status === "queued" || row.status === "running") {
    const reference = await registerClipSelectionWindow(tx, row); windows.push(reference); dispatchIds.push(reference.dispatchId);
    const deadline = await appendExecutionDispatch(tx, { ...reference, subject: reference.subject, dueAt: row.operationDeadlineAt,
      wakeKind: "selection_deadline", deadlineKind: "operation", observedDeadlineAt: row.operationDeadlineAt });
    dispatchIds.push(deadline.reference.dispatchId);
  }
  return { windows, dispatchIds };
}

async function confirmWrite(storage: ClipSelectionStorage, storageKey: string, object: { bytes: Uint8Array; sha256: string; byteLength: number }): Promise<ClipSelectionObjectReference> {
  const measured = await storage.write(storageKey, object.bytes);
  if (!/^"[^\r\n"]+"$/.test(measured.etag) || measured.sha256 !== object.sha256 || measured.byteLength !== object.byteLength) throw new Error("Selection storage proof mismatch");
  return { storageKey, etag: measured.etag, sha256: object.sha256, byteLength: object.byteLength };
}
export { confirmWrite as writeClipSelectionObject };

/** Tags hesitation sounds for a language without a built-in list. Must
 *  finish by `deadline` (epoch ms) and never throw on provider failure. */
export interface ClipSelectionFillerTagger {
  tag(utterances: TranscriptUtterance[], languageCode: string, deadline: number): Promise<FillerTaggingOutcome>;
}

/** The utterances AI filler and emoji tagging cover: those the processing range keeps, as selection planning filters them. */
export function selectionTaggingUtterances(input: Pick<ClipSelectionInput, "planning">): TranscriptUtterance[] {
  const { processingStartSec: start, processingEndSec: end } = input.planning.contentPack;
  return input.planning.utterances.filter((utterance) => (start === null || utterance.endSec > start) && (end === null || utterance.startSec < end));
}

/** Tags once per preparation, only when this generation removes fillers in
 *  a language without a list. Optional enrichment: any failure or invalid
 *  outcome is null (no AI cuts), never a failed generation. */
export async function tagSelectionFillers(input: ClipSelectionInput, tagger: ClipSelectionFillerTagger | undefined, deadline: number): Promise<FillerTaggingOutcome | null> {
  const { removeFillerWords, languageCode } = input.editor.cleanup;
  if (!tagger || !removeFillerWords || !languageCode || listFillerClassifier(languageCode)) return null;
  const utterances = selectionTaggingUtterances(input);
  if (utterances.length === 0) return null;
  try {
    const outcome = fillerTaggingOutcomeSchema.safeParse(await tagger.tag(utterances, languageCode, deadline));
    if (!outcome.success) return null;
    const { keys: _keys, contract: _contract, ...counts } = outcome.data;
    console.warn(JSON.stringify({ level: "info", message: "clip_filler_tagging", workflowRunId: input.parent.id, languageCode, ...counts, keyCount: outcome.data.keys.length }));
    return outcome.data;
  } catch (error) {
    console.warn(JSON.stringify({ level: "warn", message: "clip_filler_tagging_failed", workflowRunId: input.parent.id, error: error instanceof Error ? error.message : String(error) }));
    return null;
  }
}

/** Suggests caption emojis over the source. Must finish by `deadline` (epoch
 *  ms); a failed chunk yields no picks. */
export interface ClipSelectionEmojiTagger {
  tag(input: { utterances: TranscriptUtterance[]; languageCode: string | null; title: string; deadline: number }): Promise<{ picks: CaptionEmojiPick[]; chunks: number;
    tagged: number; failed: number; skipped: number; tokensUsed: number }>;
}

/** Tags once per preparation, only when the pack adds emojis, over the same
 *  utterances as filler tagging. Optional enrichment: any failure or invalid
 *  outcome is null (clips without emojis), never a failed generation. */
export async function tagSelectionEmojis(input: ClipSelectionInput, tagger: ClipSelectionEmojiTagger | undefined, deadline: number): Promise<CaptionEmojiPick[] | null> {
  if (!tagger || !input.planning.contentPack.addEmojis) return null;
  const utterances = selectionTaggingUtterances(input);
  if (utterances.length === 0) return null;
  try {
    const startedAt = Date.now();
    const { picks, ...counts } = await tagger.tag({ utterances, languageCode: input.planning.sourceLanguageCode, title: input.planning.projectTitle, deadline });
    const parsed = captionEmojiPicksSchema.safeParse(picks);
    console.warn(JSON.stringify({ level: "info", message: "clip_emoji_tagging", workflowRunId: input.parent.id, languageCode: input.planning.sourceLanguageCode,
      chunks: counts.chunks, tagged: counts.tagged, failed: counts.failed, skipped: counts.skipped, tokensUsed: counts.tokensUsed,
      pickCount: parsed.success ? parsed.data.length : 0, valid: parsed.success, elapsedMs: Date.now() - startedAt }));
    return parsed.success ? parsed.data : null;
  } catch (error) {
    console.warn(JSON.stringify({ level: "warn", message: "clip_emoji_tagging_failed", workflowRunId: input.parent.id, error: error instanceof Error ? error.message : String(error) }));
    return null;
  }
}

/**
 * The richest capsule that fits. Optional tags never make an input that fits
 * without them too large: emoji picks are dropped first, then filler tags. An
 * input too large even without tags throws as before.
 */
export async function fitSelectionTags(withTags: (aiFillers: FillerTaggingOutcome | null, emojiPicks: CaptionEmojiPick[] | null) => ClipSelectionInput,
  aiFillers: FillerTaggingOutcome | null, emojiPicks: CaptionEmojiPick[] | null, encode: typeof encodeClipSelectionInput = encodeClipSelectionInput) {
  const options = [{ aiFillers, emojiPicks }, ...(emojiPicks ? [{ aiFillers, emojiPicks: null }] : []), ...(aiFillers ? [{ aiFillers: null, emojiPicks: null }] : [])];
  for (const [index, option] of options.entries()) {
    try { return { ...option, encoded: await encode(withTags(option.aiFillers, option.emojiPicks)) }; }
    catch (error) { if (index === options.length - 1) throw error; }
  }
  throw new Error("unreachable");
}

/**
 * The capsule staged outside the commit transaction must still be the run's capsule. When the
 * run is still current but its inputs changed meanwhile (a brand or Content Pack edit), the run
 * is not superseded: this throws a retryable failure, the commit rolls back, and the next attempt
 * stages the current capsule. The staged objects keep their delayed cleanup obligations and are
 * deleted by media cleanup, since no window row ever references them.
 */
export function requireStagedCapsuleCurrent(stagedSha256: string, currentSha256: string): void {
  if (stagedSha256 !== currentSha256) throw new WorkflowFailure("selection_input_changed", "retryable", "Selection inputs changed while the capsule was staged");
}

/** The proposer rows a run stages, in slot order. Each plan window's prompt is built once and every pass sends it
 * unchanged, so each call is an independent sample. Pass `p` over plan window `i` takes slot `p × W + i`: pass-major,
 * so a crowded queue loses late passes, not whole windows. A caption-only plan stages one placeholder row. */
export function plannedProposerRows(planning: ClipSelectionInput["planning"], plan: ReturnType<typeof buildClipSelectionPlan>): Array<{ windowIndex: number; startSec: number; endSec: number; userPrompt: string | null }> {
  if (plan.kind !== "selection") return [{ windowIndex: 0, startSec: plan.clips[0]!.startSec, endSec: plan.clips[0]!.endSec, userPrompt: null }];
  const prompted = plan.windows.map(window => ({ windowIndex: window.windowIndex, startSec: window.startSec, endSec: window.endSec, userPrompt: clipSelectionWindowPrompt(planning, plan, window) }));
  return Array.from({ length: plan.passes }, (_, pass) => prompted.map(window => ({ ...window, windowIndex: pass * prompted.length + window.windowIndex }))).flat();
}

/** The guidance line, then the client released, then filler and emoji tagging, which may spend up to
 * `deadline` on provider I/O with no transaction open. A live client is ~22 MB of heap, so it is released
 * first. Guidance is a database read, so it now runs before tagging instead of beside it: a slow read
 * spends the shared tagging budget, and a tagger that finds the deadline passed skips its optional
 * enrichment (accepted 2026-12-14; the 2-minute command timeout is unchanged). A failed guidance read
 * gives `null` and the release still happens. */
export async function tagSelection(input: { capsule: ClipSelectionInput; workspaceId: string; guidance?: { promptLine(workspaceId: string): Promise<string | null> };
  releaseDatabase?: () => Promise<void>; fillerTagger?: ClipSelectionFillerTagger; emojiTagger?: ClipSelectionEmojiTagger; deadline: number }) {
  const audienceDataLine = await (input.guidance?.promptLine(input.workspaceId).catch(() => null) ?? Promise.resolve(null));
  await input.releaseDatabase?.();
  const [tagged, taggedEmojis] = await Promise.all([
    tagSelectionFillers(input.capsule, input.fillerTagger, input.deadline),
    tagSelectionEmojis(input.capsule, input.emojiTagger, input.deadline),
  ]);
  return { audienceDataLine, tagged, taggedEmojis };
}

/** How soon a run that needs the video's own length looks again. A video that never arrives cancels the run. */
const SOURCE_EDGE_WAIT_MS = 15_000;
/** The most an accepted video's length differs from its audio's, give or take a slow frame rate (source-readiness.ts). */
const SOURCE_EDGE_DRIFT_SEC = 1;

/** `database` is read for each command, like the lifecycle's. */
export function createClipSelectionPreparation(config: { database: () => PrismaClient; storage: ClipSelectionStorage; provider: ClipSelectionInput["provider"];
  editorProvider: ClipSelectionInput["editorPass"]["provider"]; guidance?: { promptLine(workspaceId: string): Promise<string | null> };
  fillerTagger?: ClipSelectionFillerTagger; emojiTagger?: ClipSelectionEmojiTagger; fillerTaggingBudgetMs?: number; now?: () => number;
  /** Disposes the invocation's client before tagging; every later transaction reads `database()` afresh. */
  releaseDatabase?: () => Promise<void> }) {
  const transaction = <T>(body: (tx: Tx) => Promise<T>) => config.database().$transaction(body, { maxWait: 10_000, timeout: 30_000 });
  async function capsule(tx: Tx, state: NonNullable<Awaited<ReturnType<typeof lockClipSelectionParent>>>, parentReference: ExecutionDispatchReference, audienceDataLine: string | null,
    aiFillers: FillerTaggingOutcome | null, emojiPicks: CaptionEmojiPick[] | null): Promise<ClipSelectionInput> {
    if (!state.run.contentPack || state.run.contentPack.draft) throw new WorkflowFailure("workflow_content_pack_invalid", "permanent", "Selection requires its committed Content Pack");
    // The parent lock reads only lineage. The capsule is the one place that needs the words.
    const pack = parseStoredContentPack(state.run.contentPack), transcript = await tx.transcript.findUniqueOrThrow({ where: { id: state.transcript.id }, include: { sourceAudio: true } });
    // Selection can start on the audio alone. Until the video is probed, its verified audio is the one measured length:
    // what a feed or Drive stated can be wrong by any amount.
    const probe = sourceProbeSchema.safeParse(state.project.sourceProbe), audioSec = transcript.sourceAudio?.durationSeconds;
    const source = probe.success || !audioSec ? state.project : { ...state.project, sourceDurationSeconds: Math.ceil(audioSec), sourceProbe: { durationSec: audioSec } };
    // Caption-only output is the whole source and gets no default scenes.
    const defaultScenes = pack.mode === "caption_only" ? null : await resolveDefaultSceneBlocks(tx, state.project);
    const contract = await clipSelectionContract(pack.clipLengthRanges);
    return { version: 4, parent: { id: state.run.id, projectId: state.project.id, generation: state.run.generation, deploymentEpoch: state.run.deploymentEpoch, inputHash: parentReference.inputHash },
      transcript: { id: transcript.id, generation: transcript.selectionGeneration, attemptId: transcript.workflowAttemptId, contentHash: transcript.selectionContentHash,
        sourceRevision: transcript.sourceRevision, sourceAudioId: transcript.sourceAudioId, sourceAudioBindingHash: transcript.sourceAudio?.bindingHash ?? null },
      planning: { projectTitle: state.project.title, contentPack: pack, sourceDurationSec: (source.sourceDurationSeconds ?? transcript.durationSeconds) || null,
        sourceProbeDurationSec: probe.success ? probe.data.durationSec : audioSec || null, utterances: transcriptUtteranceSchema.array().parse(transcript.utterancesJson ?? []), fullText: transcript.text ?? "",
        speakerCount: transcript.speakerCount, sourceLanguageCode: transcript.languageCode, audienceDataLine },
      editor: prepareDetectedClipSeed(source, pack, { quietRanges: transcript.sourceAudio?.quietRanges ?? null, languageCode: transcript.languageCode, aiFillers, emojiPicks, defaultScenes }), provider: config.provider, ...contract,
      editorPass: { provider: { model: config.editorProvider.model, reasoningEffort: config.editorProvider.reasoningEffort }, ...contract.editorPass } };
  }
  async function register(tx: Tx, rows: ClipSelectionWindow[]): Promise<ClipSelectionPreparation> {
    const membership = clipSelectionMembership(rows);
    return { kind: "prepared", windowCount: membership.proposers.length, ...await registerSelectionChildren(tx, membership) };
  }
  return {
    async prepare(reference: ExecutionDispatchReference): Promise<ClipSelectionPreparation> {
      // Filler and emoji tagging share this deadline; it must end well inside
      // the 2-minute workflow command that runs preparation.
      const taggingDeadline = (config.now ?? Date.now)() + (config.fillerTaggingBudgetMs ?? 60_000);
      const initial = await transaction(async tx => {
        const state = await lockClipSelectionParent(tx, reference);
        if (!state) return { kind: "superseded" as const, dispatchIds: [] };
        if (["completed", "failed", "cancelled"].includes(state.run.status)) return { kind: state.run.status as "completed" | "failed" | "cancelled", dispatchIds: [] };
        const rows = await tx.clipSelectionWindow.findMany({ where: { workflowRunId: state.run.id, workflowGeneration: state.run.generation, deploymentEpoch: state.run.deploymentEpoch }, orderBy: { windowIndex: "asc" } });
        if (rows.length) return register(tx, rows);
        return { kind: "new" as const, state, capsule: await capsule(tx, state, reference, null, null, null) };
      });
      if (initial.kind !== "new") return initial;
      const { project } = initial.state;
      // The original was removed to save space, so nothing selected here could ever be rendered.
      if (project.ingestStatus === "ready" && !project.sourceStorageKey) return { kind: "refused", errorCode: "source_video_unavailable", dispatchIds: [] };
      // Before tagging, so a run no plan exists for ends with nothing spent and no window rows. Tags and guidance do not change the plan.
      const waitForVideo = () => ({ kind: "wait" as const, dueAt: new Date(initial.state.now.getTime() + SOURCE_EDGE_WAIT_MS), dispatchIds: [] });
      let plan: ReturnType<typeof buildClipSelectionPlan>;
      try { plan = buildClipSelectionPlan(initial.capsule.planning); }
      catch (error) {
        if (!(error instanceof WorkflowFailure) || error.disposition !== "permanent") throw error;
        // Until the video is in, its length is what a feed or the audio said, which can be wrong by any amount.
        return project.ingestStatus === "ready" ? { kind: "refused", errorCode: error.code, dispatchIds: [] }
          : waitForVideo();
      }
      // A length that only just fits could still be longer than the video itself.
      const { contentPack, sourceDurationSec, sourceProbeDurationSec } = initial.capsule.planning, knownSec = sourceProbeDurationSec ?? sourceDurationSec;
      if (project.ingestStatus !== "ready" && knownSec !== null && clipLengthsExceedSource(contentPack, { durationSec: knownSec - SOURCE_EDGE_DRIFT_SEC, probeDurationSec: null })) return waitForVideo();
      // A failed optional guidance read keeps the current product's degradation.
      // Tagging is frozen here once. Spend policy (accepted): until the windows
      // commit, a failed command attempt or a concurrent preparation may tag
      // again, at most 11 times per command sequence (1 + 10 workflow retries),
      // about $0.84 each for a 3-hour source (emoji tagging adds about $0.12
      // when the pack adds emojis). The first committed capsule wins
      // and losers reuse its windows below; once windows exist, nothing tags.
      const { audienceDataLine, tagged, taggedEmojis } = await tagSelection({ capsule: initial.capsule, workspaceId: initial.state.project.workspaceId, guidance: config.guidance,
        releaseDatabase: config.releaseDatabase, fillerTagger: config.fillerTagger, emojiTagger: config.emojiTagger, deadline: taggingDeadline });
      const withTags = (aiFillers: FillerTaggingOutcome | null, emojiPicks: CaptionEmojiPick[] | null): ClipSelectionInput => ({ ...initial.capsule, planning: { ...initial.capsule.planning, audienceDataLine },
        editor: { ...initial.capsule.editor, cleanup: { ...initial.capsule.editor.cleanup, aiFillers }, emojiPicks } });
      // The final check below reuses this choice of tags.
      const { aiFillers, emojiPicks, encoded } = await fitSelectionTags(withTags, tagged, taggedEmojis), input = withTags(aiFillers, emojiPicks);
      const inputKey = `projects/${input.parent.projectId}/selection/${input.parent.id}/${crypto.randomUUID()}/${encoded.sha256}.json`;
      const planned = plannedProposerRows(input.planning, plan);
      const staged = await Promise.all(planned.map(async window => {
        const id = crypto.randomUUID(), inputHash = await clipSelectionWindowInputHash({ selectionHash: encoded.sha256, windowIndex: window.windowIndex, startSec: window.startSec, endSec: window.endSec });
        const empty = window.userPrompt === null ? await encodeClipSelectionResult({ parentId: input.parent.id, parentGeneration: input.parent.generation, selectionHash: encoded.sha256, windowIndex: window.windowIndex }, '{"clips":[]}', { tokensUsed: 0, providerRequestId: null }) : null;
        const resultKey = empty ? `execution/${input.parent.deploymentEpoch}/clip_selection_window/${id}/1/server/selection_window/${crypto.randomUUID()}/${empty.sha256}.json` : null;
        return { id, window, inputHash, empty, resultKey, estimatedTokens: Math.max(1, Math.ceil(((window.userPrompt?.length ?? 0) + input.systemPrompt.length) / 4) + input.provider.maxOutputTokens) };
      }));
      const objectKeys = [inputKey, ...staged.flatMap(item => item.resultKey ? [item.resultKey] : [])];
      const intent = await transaction(async tx => {
        const state = await lockClipSelectionParent(tx, reference);
        if (!state || !["queued", "waiting"].includes(state.run.status)) return { kind: "superseded" as const, dispatchIds: [] };
        const existing = await tx.clipSelectionWindow.findMany({ where: { workflowRunId: state.run.id, workflowGeneration: state.run.generation, deploymentEpoch: state.run.deploymentEpoch }, orderBy: { windowIndex: "asc" } });
        if (existing.length) return register(tx, existing);
        await admitMediaCleanupObligations(tx, objectKeys.map(objectKey => ({ origin: "selection_execution" as const, cleanupClass: "execution_input" as const,
          projectId: state.project.id, objectKey, notBefore: new Date(state.now.getTime() + 720_000) })));
        return { kind: "planned" as const };
      });
      if (intent.kind !== "planned") return intent;
      const inputReference = await confirmWrite(config.storage, inputKey, encoded);
      const proposed = await Promise.all(staged.map(async item => ({ ...item, result: item.empty ? await confirmWrite(config.storage, item.resultKey!, item.empty) : null })));
      return transaction(async tx => {
        const state = await lockClipSelectionParent(tx, reference);
        if (!state || !["queued", "waiting"].includes(state.run.status)) return { kind: "superseded", dispatchIds: [] };
        const existing = await tx.clipSelectionWindow.findMany({ where: { workflowRunId: state.run.id, workflowGeneration: state.run.generation, deploymentEpoch: state.run.deploymentEpoch }, orderBy: { windowIndex: "asc" } });
        if (existing.length) return register(tx, existing);
        requireStagedCapsuleCurrent(encoded.sha256, (await encodeClipSelectionInput(await capsule(tx, state, reference, audienceDataLine, aiFillers, emojiPicks))).sha256);
        for (const storageKey of objectKeys.slice().sort()) await lockPlannedExecutionObject(tx, { origin: "selection_execution", storageKey });
        await tx.mediaCleanupObligation.updateMany({ where: { origin: "selection_execution", cleanupClass: "execution_input", objectKey: { in: objectKeys } }, data: { nextAttemptAt: new Date(state.now.getTime() + 720_000) } });
        const rows: ClipSelectionWindow[] = [];
        for (const item of proposed) rows.push(await tx.clipSelectionWindow.create({ data: { id: item.id, projectId: input.parent.projectId, workflowRunId: input.parent.id,
          workflowGeneration: input.parent.generation, deploymentEpoch: input.parent.deploymentEpoch, transcriptId: input.transcript.id, transcriptGeneration: input.transcript.generation,
          transcriptAttemptId: input.transcript.attemptId, transcriptContentHash: input.transcript.contentHash, sourceRevision: input.transcript.sourceRevision,
          sourceAudioId: input.transcript.sourceAudioId, sourceAudioBindingHash: input.transcript.sourceAudioBindingHash, selectionHash: encoded.sha256,
          windowCount: proposed.length, windowIndex: item.window.windowIndex, startSec: item.window.startSec, endSec: item.window.endSec, inputHash: item.inputHash,
          inputStorageKey: inputReference.storageKey, inputEtag: inputReference.etag, inputChecksumSha256: inputReference.sha256, inputByteLength: BigInt(inputReference.byteLength), estimatedTokens: item.estimatedTokens,
          operationDeadlineAt: new Date(state.now.getTime() + CLIP_SELECTION_ROLE_BUDGET.proposer.operationMs), createdAt: state.now, providerQueuedAt: state.now,
          ...(item.result ? { status: "completed", completedAt: state.now, resultStorageKey: item.result.storageKey, resultEtag: item.result.etag, resultHash: item.result.sha256,
            resultByteLength: BigInt(item.result.byteLength), tokensUsed: 0 } : {}) } }));
        await tx.workflowRun.update({ where: { id: state.run.id }, data: { status: "waiting", attemptId: null, leaseOwner: null, leaseExpiresAt: null, heartbeatAt: null, nextAttemptAt: null } });
        return register(tx, rows);
      });
    },
    async readWindow(reference: ExecutionDispatchReference) {
      return transaction(async tx => {
        const state = await lockClipSelectionWindow(tx, reference, true);
        if (!state?.current) return null;
        const { row } = state;
        const parentRegistration = await tx.executionDispatch.findFirstOrThrow({ where: { subjectKind: "workflow_run", subjectId: row.workflowRunId, kind: "operation_driver",
          deploymentEpoch: row.deploymentEpoch, generation: row.workflowGeneration, wakeKind: null, deadlineKind: null }, orderBy: { createdAt: "asc" } });
        const parent: ClipSelectionParent = { id: row.workflowRunId, projectId: row.projectId, generation: row.workflowGeneration, deploymentEpoch: row.deploymentEpoch, inputHash: parentRegistration.inputHash };
        const role: ClipSelectionRole = isEditorSlot(row) ? "editor" : "proposer";
        // Completed rows cannot change, so an editor's input needs no lock of its own. An editor reads only its own window's proposer.
        const proposer = role === "editor" ? clipSelectionMembership(await tx.clipSelectionWindow.findMany({ where: { workflowRunId: row.workflowRunId,
          workflowGeneration: row.workflowGeneration, deploymentEpoch: row.deploymentEpoch }, orderBy: { windowIndex: "asc" } })).proposers[editorProposerIndex(row)] : undefined;
        if (role === "editor" && proposer?.status !== "completed") throw new Error("Selection membership is incomplete");
        return { parent, status: row.status, role, selectionHash: row.selectionHash, windowCount: row.windowCount, windowIndex: row.windowIndex, startSec: row.startSec, endSec: row.endSec,
          input: inputReferenceOf(row), proposer: proposer ? proposerReceiptOf(proposer) : null };
      });
    },
    async readFinalization(reference: ExecutionDispatchReference): Promise<ClipSelectionFinalizationRead> {
      return transaction(async (tx): Promise<ClipSelectionFinalizationRead> => {
        const state = await lockClipSelectionParent(tx, reference);
        if (!state) return { kind: "superseded" };
        if (["completed", "failed", "cancelled"].includes(state.run.status)) return { kind: "terminal" };
        const rows = await tx.clipSelectionWindow.findMany({ where: { workflowRunId: state.run.id, workflowGeneration: state.run.generation, deploymentEpoch: state.run.deploymentEpoch }, orderBy: { windowIndex: "asc" } });
        if (!rows.length) return { kind: "not_prepared" };
        const membership = clipSelectionMembership(rows);
        if (!clipSelectionLineageCurrent(rows, state.transcript)) return { kind: "superseded" };
        const phase = clipSelectionPhase(membership);
        if (phase === "failed") return { kind: "failed" };
        if (phase === "proposing" || phase === "editing") {
          const due = rows.filter(row => (row.status === "queued" && row.operationDeadlineAt <= state.now) ||
            (row.status === "running" && (row.operationDeadlineAt <= state.now || row.leaseExpiresAt! <= state.now)));
          return { kind: phase, dueWindows: await Promise.all(due.map(row => registerClipSelectionWindow(tx, row))) };
        }
        const first = membership.proposers[0]!;
        const parent: ClipSelectionParent = { id: state.run.id, projectId: state.project.id, generation: state.run.generation, deploymentEpoch: state.run.deploymentEpoch, inputHash: reference.inputHash };
        // A failed proposer lost only its own row and has no receipt to bind.
        const proof: ClipSelectionFinalizationProof = { selectionHash: first.selectionHash, input: inputReferenceOf(first), windowCount: first.windowCount,
          windows: membership.proposers.filter(row => row.status === "completed").map(proposerReceiptOf) };
        // Edited: every editor has ended. A failed one lost only its own row and has no receipt to bind.
        const editors = membership.editors.filter(row => row.status === "completed");
        return phase === "edited" ? { kind: "edited", parent, proof: { ...proof, editors: editors.map(row => ({ ...resultReceiptOf(row), windowIndex: row.windowIndex, inputHash: row.inputHash })) } }
          : { kind: "needs_editor", parent, proof };
      });
    },
    /** Creates every editor row of a parent generation together, or reports the set there is. Parent lock,
     * then the generation's window rows by id, then dispatch registration. No provider or R2 I/O. */
    async ensureEditorWindows(reference: ExecutionDispatchReference, request: { proof: ClipSelectionFinalizationProof; editors: ClipSelectionEditorRowRequest[] }): Promise<ClipSelectionEditorWindow> {
      return transaction(async (tx): Promise<ClipSelectionEditorWindow> => {
        const state = await lockClipSelectionParent(tx, reference);
        if (!state) return { kind: "superseded", dispatchIds: [] };
        const { run, now } = state;
        if (["completed", "failed", "cancelled"].includes(run.status)) return { kind: "terminal", dispatchIds: [] };
        if (run.status !== "waiting") throw new Error("selection_parent_not_waiting");
        await tx.$queryRaw`SELECT id FROM "ClipSelectionWindow" WHERE "workflowRunId" = ${run.id}::uuid AND "workflowGeneration" = ${run.generation} ORDER BY id FOR UPDATE`;
        const rows = await tx.clipSelectionWindow.findMany({ where: { workflowRunId: run.id, workflowGeneration: run.generation, deploymentEpoch: run.deploymentEpoch }, orderBy: { windowIndex: "asc" } });
        const membership = clipSelectionMembership(rows);
        if (!clipSelectionLineageCurrent(rows, state.transcript)) return { kind: "superseded", dispatchIds: [] };
        if (membership.editors.length) return { kind: "exists", statuses: membership.editors.map(row => row.status), dispatchIds: (await registerSelectionChildren(tx, membership)).dispatchIds };
        // Editors are created only once every proposer has ended. The proof binds completed rows alone, so it cannot enforce this.
        if (clipSelectionPhase(membership) !== "needs_editor") throw new Error("selection_editor_phase_invalid");
        if (!clipSelectionProposerProofMatches(membership.proposers, request.proof)) throw new Error("selection_finalization_proof_conflict");
        const first = membership.proposers[0]!;
        // One slot per completed proposer with a usable pool, ascending; a failed proposer, an empty pool or an oversized one gets no row.
        const proposerOf = (windowIndex: number) => membership.proposers[editorProposerIndex({ windowIndex, windowCount: first.windowCount })];
        if (!request.editors.length || request.editors.some((editor, index) => !Number.isInteger(editor.windowIndex) || editor.windowIndex < first.windowCount ||
          editor.windowIndex >= 2 * first.windowCount || editor.windowIndex <= (request.editors[index - 1]?.windowIndex ?? -1) ||
          proposerOf(editor.windowIndex)?.status !== "completed")) throw new Error("selection_editor_slot_invalid");
        // Every row is checked before the first insert; the transaction makes the set all-or-nothing as well.
        const planned = await Promise.all(request.editors.map(async editor => {
          const proposer = proposerOf(editor.windowIndex)!;
          const inputHash = await clipSelectionEditorInputHash({ selectionHash: first.selectionHash, windowIndex: editor.windowIndex, proposerResultHash: proposer.resultHash!,
            requestVersion: CLIP_EDITOR_REQUEST_VERSION });
          if (inputHash !== editor.inputHash) throw new Error("selection_editor_input_conflict");
          return { editor, proposer, inputHash };
        }));
        const created: ClipSelectionWindow[] = [];
        for (const { editor, proposer, inputHash } of planned) {
          created.push(await tx.clipSelectionWindow.create({ data: { projectId: first.projectId, workflowRunId: first.workflowRunId, workflowGeneration: first.workflowGeneration,
            deploymentEpoch: first.deploymentEpoch, transcriptId: first.transcriptId, transcriptGeneration: first.transcriptGeneration, transcriptAttemptId: first.transcriptAttemptId,
            transcriptContentHash: first.transcriptContentHash, sourceRevision: first.sourceRevision, sourceAudioId: first.sourceAudioId, sourceAudioBindingHash: first.sourceAudioBindingHash,
            selectionHash: first.selectionHash, windowCount: first.windowCount, windowIndex: editor.windowIndex, startSec: proposer.startSec, endSec: proposer.endSec, inputHash,
            inputStorageKey: first.inputStorageKey, inputEtag: first.inputEtag, inputChecksumSha256: first.inputChecksumSha256, inputByteLength: first.inputByteLength,
            estimatedTokens: editor.estimatedTokens, maxAttempts: CLIP_SELECTION_ROLE_BUDGET.editor.maxAttempts, operationDeadlineAt: new Date(now.getTime() + CLIP_SELECTION_ROLE_BUDGET.editor.operationMs),
            createdAt: now, providerQueuedAt: now } }));
        }
        return { kind: "created", dispatchIds: (await registerSelectionChildren(tx, { proposers: membership.proposers, editors: created })).dispatchIds };
      });
    },
  };
}
