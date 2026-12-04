import type { TranscriptUtterance } from "@narriflow/validators";
import type { ClipPreparationInput, ClipPreparationObject, ClipPreparationResult } from "@narriflow/validators/clip-preparation";
import type { EditorDocument } from "@narriflow/validators";
import { shouldPublishLayoutEvidence } from "./clip-layout-evidence-choice";
import { clipPreparationBinding } from "./clip-preparation-input";
import { clipPreparationSpeech } from "./clip-preparation-policy";
import { preparationContains, preparationNeed, previewWindowOf, type MsWindow } from "./clip-preparation-window";

/** Run statuses that end a preparation's reason to exist (the cancel fence). */
export const RUN_ENDED_STATUSES: ReadonlySet<string> = new Set(["cancelled", "failed"]);

/**
 * The facts of one preparation key that are not stored on the row: the committed
 * source, its probe and the project transcript. Every field is read after the locks
 * of the command that uses it.
 */
export interface PreparationLiveFacts {
  projectId: string;
  clipId: string;
  sourceRevision: number;
  source: ClipPreparationObject;
  sourceProbe: ClipPreparationInput["sourceProbe"];
  /** The project transcript's utterances; speech in a window is derived from them. */
  utterances: readonly TranscriptUtterance[];
  toolchainFingerprint: string;
  engineHash: string;
}

/** The parts of a `ClipPreparation` row the key is rebuilt from. */
export interface PreparationRowKey {
  id: string;
  projectId: string;
  clipId: string;
  deploymentEpoch: number;
  sourceRevision: number;
  engineHash: string;
  bindingHash: string;
  windowStartMs: number;
  windowEndMs: number;
  audiogramColor: string | null;
}

export type PreparationKeyBase = Omit<ClipPreparationInput, "preparationId" | "bindingHash">;

/** The key of a preparation over `window` (and `audiogramColor`) under the live facts. */
export function preparationKey(live: PreparationLiveFacts, window: MsWindow, audiogramColor: string | null): PreparationKeyBase {
  return { version: 2, kind: "prepare_clip", projectId: live.projectId, clipId: live.clipId, sourceRevision: live.sourceRevision,
    toolchainFingerprint: live.toolchainFingerprint, engineHash: live.engineHash, source: live.source, sourceProbe: live.sourceProbe,
    window: { startMs: window.startMs, endMs: window.endMs }, speech: clipPreparationSpeech(live.utterances, previewWindowOf(window)), audiogramColor };
}

export const preparationBindingHash = async (live: PreparationLiveFacts, window: MsWindow, audiogramColor: string | null): Promise<string> =>
  clipPreparationBinding({ ...preparationKey(live, window, audiogramColor), preparationId: "00000000-0000-0000-0000-000000000000" });

const rowWindow = (row: Pick<PreparationRowKey, "windowStartMs" | "windowEndMs">): MsWindow => ({ startMs: row.windowStartMs, endMs: row.windowEndMs });

/**
 * The sealed input a row's key rebuilds to under the live facts, or null when
 * the live key is no longer the row's. Needs no stored copy of the input.
 */
export async function rebuildPreparationInput(row: PreparationRowKey, live: PreparationLiveFacts): Promise<ClipPreparationInput | null> {
  if (row.projectId !== live.projectId || row.clipId !== live.clipId || row.sourceRevision !== live.sourceRevision || row.engineHash !== live.engineHash) return null;
  const base = preparationKey(live, rowWindow(row), row.audiogramColor);
  const bindingHash = await clipPreparationBinding({ ...base, preparationId: row.id });
  return bindingHash === row.bindingHash ? { ...base, preparationId: row.id, bindingHash } : null;
}

/** What a group needs of a preparation: its document, the model that decides its timing, and its lineage. */
export interface PreparationGroupNeed {
  projectId: string;
  clipId: string;
  deploymentEpoch: number;
  document: Pick<EditorDocument, "transcriptSlice" | "clipStartSec" | "clipEndSec" | "captionPreset">;
  llmModel: string;
}

/**
 * `serves(P, G, live)`: lineage, the live key, strict containment of the group's effective
 * window and, for an audio-only source, the baked colour. The document is validated by the
 * caller and never changes for a valid group, so only the live-key half can turn false later.
 */
export async function preparationServes(row: PreparationRowKey, group: PreparationGroupNeed, live: PreparationLiveFacts): Promise<boolean> {
  if (row.projectId !== group.projectId || row.clipId !== group.clipId || row.deploymentEpoch !== group.deploymentEpoch) return false;
  if (!preparationContains(rowWindow(row), preparationNeed(group.document, group.llmModel))) return false;
  if (row.audiogramColor !== null && row.audiogramColor !== group.document.captionPreset.highlightColor) return false;
  return await rebuildPreparationInput(row, live) !== null;
}

/**
 * `unusable(P, live)`: a failed or superseded row, or a completed row whose live key broke (or whose live facts are gone).
 * Needs no group document, so `failPreparation` evaluates it in its own transaction.
 */
export async function preparationUnusable(row: PreparationRowKey & { status: string }, live: PreparationLiveFacts | null): Promise<boolean> {
  if (row.status === "failed" || row.status === "superseded") return true;
  return row.status === "completed" && (live === null || await rebuildPreparationInput(row, live) === null);
}

/**
 * Whether the preparation's analysis is still wanted and still true, whatever
 * happened to any clip's document since admission. Returns the rebuilt input to run
 * against, or null when the job is superseded: the source was replaced or is unavailable,
 * its probe or the transcript inside the window changed, the project or workspace is
 * inaccessible, the clip is gone, the engine changed, or every admitting run is cancelled
 * or failed. A document edit alone passes: it is not an input of the key.
 */
export interface PreparationLiveInputFacts {
  job: PreparationRowKey;
  /** Null when the Project is deleted, expired, inaccessible or its source is not a valid ready one. */
  project: { ingestReady: boolean; workspaceActive: boolean; live: PreparationLiveFacts | null } | null;
  clipInProject: boolean;
  /** Status of every run that has a group linked to this preparation at its epoch. */
  runStatuses: readonly string[];
}
export async function preparationLiveInput(facts: PreparationLiveInputFacts): Promise<ClipPreparationInput | null> {
  const { job, project } = facts;
  if (!project || !project.workspaceActive || !project.ingestReady || !project.live || !facts.clipInProject) return null;
  if (!facts.runStatuses.some(status => !RUN_ENDED_STATUSES.has(status))) return null;
  return rebuildPreparationInput(job, project.live);
}

export type LinkedPreparationDecision =
  | { kind: "failed"; code: "clip_preparation_failed" | "clip_preparation_stale" }
  | { kind: "admit" }
  /** In flight with a broken live key: wait, and wake the preparation so it supersedes itself. */
  | { kind: "wait_with_stale_wake" };

/**
 * What a group already linked to P may do (§3.4 steps 2-5). An ended row fails before `serves`
 * is evaluated; a usable row is admitted; an in-flight row whose live key broke waits for its
 * own supersession; a completed row whose live key broke is stale. Never ready on a stale read,
 * never silently unlinked.
 */
export async function linkedPreparationAdmission(row: { status: string }, serves: () => Promise<boolean>): Promise<LinkedPreparationDecision> {
  if (row.status === "failed" || row.status === "superseded") return { kind: "failed", code: "clip_preparation_failed" };
  if (await serves()) return { kind: "admit" };
  return row.status === "completed" ? { kind: "failed", code: "clip_preparation_stale" } : { kind: "wait_with_stale_wake" };
}

/** The reads a candidate search makes; each applies its filters before its limit. */
export interface PreparationCandidateStore<Row extends PreparationRowKey> {
  /** (a) completed rows whose proxy is the clip's current one and whose layout did not fail transiently, `LIMIT 2`. */
  completed(): Promise<Row[]>;
  /** (b1) the in-flight row with the exact key. */
  exact(bindingHash: string): Promise<Row | null>;
  /** (b2) other in-flight rows whose window covers `need`, oldest first, bounded. */
  covering(need: MsWindow): Promise<Row[]>;
}
export type PreparationAdoption<Row> =
  | { kind: "adopt"; row: Row; via: "completed" | "exact" | "covering" }
  /** Nothing serves the group and no in-flight row has its exact key: a new row may be inserted. */
  | { kind: "insert" };

/**
 * The fixed adoption order (§3.2). Only the exact-key read proves the absence an insert needs;
 * the bounded covering read is an efficiency step, so a miss there can never cause a duplicate key.
 */
export async function selectPreparationAdoption<Row extends PreparationRowKey>(options: {
  store: PreparationCandidateStore<Row>;
  need: MsWindow;
  exactBindingHash: string;
  serves(row: Row): Promise<boolean>;
  onBrokenInvariant?(rows: readonly Row[]): void;
}): Promise<PreparationAdoption<Row>> {
  const completed = await options.store.completed();
  if (completed.length > 1) options.onBrokenInvariant?.(completed);
  else if (completed[0] && await options.serves(completed[0])) return { kind: "adopt", row: completed[0], via: "completed" };
  const exact = await options.store.exact(options.exactBindingHash);
  if (exact) return { kind: "adopt", row: exact, via: "exact" };
  for (const row of await options.store.covering(options.need)) if (await options.serves(row)) return { kind: "adopt", row, via: "covering" };
  return { kind: "insert" };
}

/** A broken-live-key observation's wake kind: stable per observed hash, within the 40-character pattern. */
export const stalePreparationWakeKind = (liveBindingHash: string) => `stale_${liveBindingHash.slice(0, 32)}`;

/**
 * What a finished preparation may write to its Clip.
 * - `preview`: the proxy was cut over a window; it publishes when that window strictly contains the
 *   live document's effective window (and, for an audio-only source, bakes in its colour).
 * - `evidence`: depends only on source, range and engine, so it publishes by coverage of the clip's
 *   live window (`shouldPublishLayoutEvidence`).
 */
export function preparationPublication(
  clip: { llmModel: string; layoutEvidence: unknown },
  input: Pick<ClipPreparationInput, "window" | "audiogramColor">,
  result: Pick<ClipPreparationResult, "layout">,
  liveDocument: Pick<EditorDocument, "transcriptSlice" | "clipStartSec" | "clipEndSec" | "captionPreset"> | null,
): { preview: boolean; evidence: boolean } {
  const preview = liveDocument !== null && preparationContains(input.window, preparationNeed(liveDocument, clip.llmModel)) &&
    (input.audiogramColor === null || input.audiogramColor === liveDocument.captionPreset.highlightColor);
  const evidence = liveDocument !== null && shouldPublishLayoutEvidence({ stored: clip.layoutEvidence, incoming: result.layout,
    window: { startSec: liveDocument.clipStartSec, endSec: liveDocument.clipEndSec } });
  return { preview, evidence };
}
