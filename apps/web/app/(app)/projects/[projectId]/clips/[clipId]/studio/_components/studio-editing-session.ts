import { compositionAssetRef } from "@narriflow/composition-plan";
import {
  editedToSource,
  editorDocumentsEqual,
  getEffectiveClipTiming,
  isClipLayoutEvidenceFailure,
  layoutEvidenceCoverage,
  sourceToEdited,
  type ClipLayoutEvidenceOutcome,
  type EditedTimeMap,
  type EditorAction,
  type EditorDocument,
  type TranscriptUtterance,
} from "@narriflow/validators";
import {
  applyUnifiedEditorAction,
  canRedoUnified,
  canUndoUnified,
  createUnifiedEditorHistory,
  type UnifiedEditorHistory,
} from "./unified-editor-history";
import type { TimelineSegment } from "./studio-types";
import {
  decideDraftRecovery,
  editorDraftKey,
  LOCAL_DRAFT_WRITE_DEBOUNCE_MS,
  mergeEditorDocuments,
  type StoredEditorDraft,
} from "./local-editor-draft";
import { buildStudioCutPlan } from "./edited-timeline";
import { decidePendingEdits, NO_OTHER_WRITER, type OtherWriterProbe } from "./studio-pending-rule";
import { nextRippleCut, stepRipple } from "./ripple-playback";

type Listener = () => void;
const PREVIEW_POLL_INITIAL_MS = 2_000;
const PREVIEW_POLL_MAX_MS = 5_000;
/** While no render or export is preparing this clip, check slowly instead of hammering preview-source. */
const PREVIEW_POLL_SLOW_MS = 30_000;
const PREVIEW_POLL_MAX_ATTEMPTS = 45;
/** While one is, reads go on at the slow rate past those, for as long as a preparation may run (45 minutes): a
 * 15-minute clip's preview takes about twelve. */
const PREVIEW_POLL_SLOW_ATTEMPTS = 90;
const LAYOUT_EVIDENCE_POLL_INITIAL_MS = 2_000;
const LAYOUT_EVIDENCE_POLL_TARGET = "layout-evidence";
/** While evidence is pending, it can land at most this long before the Studio looks for it. */
const LAYOUT_EVIDENCE_POLL_MAX_MS = 5_000;
/** After this long the clip is probably not being prepared; keep looking, slowly, and never give up. */
const LAYOUT_EVIDENCE_POLL_SLOW_AFTER_MS = 6 * 60_000;
const LAYOUT_EVIDENCE_POLL_SLOW_MS = 30_000;
/** How long leaving the Studio waits for the last edits to reach the cloud before the Device Draft carries them. */
export const CLOSE_CHECKPOINT_TIMEOUT_MS = 5_000;
/** How long a take-over waits for the cloud head and the Device Draft before it gives up and stays a reader. */
export const TAKEOVER_READ_TIMEOUT_MS = 10_000;
/** Without a Device Draft, unsaved edits are committed this long after the last edit, and at most this long after the first. */
const DEGRADED_COMMIT_TRAILING_MS = 5_000;
const DEGRADED_COMMIT_MAX_WAIT_MS = 30_000;

function insertedSceneTimeline(document: EditorDocument) {
  let insertedBeforeSec = 0;
  const scenes = [...document.sceneBlocks]
    .sort((left, right) => left.anchorSec - right.anchorSec || left.id.localeCompare(right.id))
    .map((scene) => {
      const baseAnchorSec = scene.anchorSec - insertedBeforeSec;
      insertedBeforeSec += scene.durationSec;
      return { scene, baseAnchorSec };
    });
  return { scenes, insertedDurationSec: insertedBeforeSec };
}

export function baseEditedToComposite(document: EditorDocument, baseEditedTimeSec: number) {
  const timeline = insertedSceneTimeline(document);
  return baseEditedTimeSec + timeline.scenes
    .filter(({ baseAnchorSec }) => baseAnchorSec <= baseEditedTimeSec)
    .reduce((sum, { scene }) => sum + scene.durationSec, 0);
}

export function baseEditedRangeToCompositeRanges(
	document: EditorDocument,
	baseStartSec: number,
	baseEndSec: number,
) {
	if (baseEndSec <= baseStartSec) return [];
	const timeline = insertedSceneTimeline(document);
	const boundaries = [...new Set(timeline.scenes
		.map(({ baseAnchorSec }) => baseAnchorSec)
		.filter((anchorSec) => anchorSec > baseStartSec && anchorSec < baseEndSec))]
		.sort((left, right) => left - right);
	const points = [baseStartSec, ...boundaries, baseEndSec];
	return points.slice(0, -1).map((startSec, index) => {
		const endSec = points[index + 1]!;
		const insertedAtStart = timeline.scenes
			.filter(({ baseAnchorSec }) => baseAnchorSec <= startSec)
			.reduce((sum, { scene }) => sum + scene.durationSec, 0);
		const insertedBeforeEnd = timeline.scenes
			.filter(({ baseAnchorSec }) => baseAnchorSec < endSec)
			.reduce((sum, { scene }) => sum + scene.durationSec, 0);
		return {
			baseStartSec: startSec,
			baseEndSec: endSec,
			startSec: startSec + insertedAtStart,
			endSec: endSec + insertedBeforeEnd,
		};
	});
}

export function compositeToBaseEdited(document: EditorDocument, compositeTimeSec: number) {
  let insertedBeforeSec = 0;
  for (const { scene, baseAnchorSec } of insertedSceneTimeline(document).scenes) {
    if (compositeTimeSec < scene.anchorSec) break;
    if (compositeTimeSec < scene.anchorSec + scene.durationSec) return baseAnchorSec;
    insertedBeforeSec += scene.durationSec;
  }
  return compositeTimeSec - insertedBeforeSec;
}

export function insertedSceneAtCompositeTime(document: EditorDocument, compositeTimeSec: number) {
  return insertedSceneTimeline(document).scenes.find(({ scene }) =>
    compositeTimeSec >= scene.anchorSec && compositeTimeSec < scene.anchorSec + scene.durationSec)?.scene ?? null;
}
type Scalar = bigint | boolean | null | number | string | symbol | undefined;
export type DeepReadonly<T> = T extends Scalar
  ? T
  : T extends readonly (infer Item)[]
    ? readonly DeepReadonly<Item>[]
    : { readonly [Key in keyof T]: DeepReadonly<T[Key]> };
type SynchronousEditorAction = Exclude<
  EditorAction,
  { type: "reset" | "setClipBoundaries" | "trimClip" }
>;

/** Immutable projection rendered by React and observed by behavior tests. */
export interface StudioSessionSnapshot {
  document: DeepReadonly<EditorDocument>;
  segments: readonly DeepReadonly<TimelineSegment>[];
  history: {
    canUndo: boolean;
    canRedo: boolean;
  };
  status: "starting" | "ready" | "conflict" | "closed";
  recovery: {
    kind: "none" | "recovered" | "merged" | "conflict";
    conflictPaths: readonly string[];
  };
  durability: {
    device: "durable" | "pending" | "degraded";
    protectsNavigation: boolean;
  };
  ownership: {
    kind: "pending" | "writer" | "reader" | "degraded";
    generation: number | null;
  };
  cloud: {
    state:
      | "current"
      | "pending"
      | "saving"
      | "offline"
      | "retrying"
      | "rejected"
      | "authentication-lost"
      | "missing"
      | "revision-conflict";
    revision: number;
    dirty: boolean;
    rejectionCode: string | null;
    /** What the server said about a `rejected` save; only meaningful in that
     *  state (every other transition replaces or ignores it). */
    rejection?: StudioCloudRejection;
  };
  preview: StudioPreviewSnapshot;
  playback: StudioPlaybackSnapshot;
  capabilities: {
    mutate: boolean;
    play: boolean;
    takeOver: boolean;
  };
}

export interface StudioCloudRejection {
  message: string | null;
  details: Record<string, unknown> | null;
}

export type StudioSessionIntent =
  | {
      type: "document.edit";
      action: SynchronousEditorAction;
      coalesceKey?: string;
    }
  | { type: "segments.replace"; segments: TimelineSegment[] }
  | { type: "gesture.end" }
  /** `onlyStep` (from `latestHistoryStep`) undoes only while that step is still the newest, so a toast's Undo never reverts later work. */
  | { type: "history.undo"; onlyStep?: HistoryStep }
  | { type: "history.redo" }
  /** A render or export of this clip settled: read its preview proxy once immediately. */
  | { type: "preview.refresh-proxy" }
  /** A render or export of this clip settled: read its layout evidence once (a render writes it, and a covering export completes it). */
  | { type: "preview.refresh-layout-evidence" }
  | { type: "preview.set-source-audio-envelope"; gain: number }
  | { type: "playback.seek"; editedTimeSec: number }
  | { type: "playback.play" }
  | { type: "playback.pause" }
  | { type: "playback.toggle" }
  | { type: "playback.set-rate"; rate: number };

/** Names the newest undoable step of the unified history; it equals an earlier answer only while nothing was done or undone since. */
export type HistoryStep = object;

export type IntentReceipt =
  | { accepted: true }
  | { accepted: false; reason: "starting" | "read-only" | "conflict" | "closed" };

/** Typed asynchronous operation surface agreed by the Studio session ADR. */
export type StudioSessionOperation =
  | { type: "start" }
  | { type: "resume" }
  | { type: "reload-playback" }
  | {
      type: "trim";
      startSec: number;
      endSec: number;
      transcriptSlice: TranscriptUtterance[];
      segments: TimelineSegment[];
    }
  | { type: "checkpoint-cloud" }
  | { type: "prepare-cloud-revision" }
  | { type: "take-over" }
  | { type: "resolve-conflict"; choice: "device" | "cloud" }
  /** Try the blocked save again with the edits kept (after signing in again,
   *  or once the cause of a rejection was edited away). */
  | { type: "retry-cloud-save" }
  /** Return the document to the last saved version as an undoable edit. Only
   *  while the save is blocked and nothing is in flight. */
  | { type: "revert-to-cloud" }
  | { type: "reset-to-original" }
  /** "navigation": the Studio already waited for the cloud before leaving, so closing does not wait again. */
  | { type: "close"; reason: "unmount" | "navigation" | "pagehide" };

export type StudioOperationResult =
  | { kind: "unavailable"; reason: "not-implemented" | "invalid-state" }
  | { kind: "started" }
  | { kind: "trimmed" }
  | { kind: "playback-reloaded"; outcome: "refreshed" | "failed" | "superseded" }
  | { kind: "closed" }
  | { kind: "conflict-resolved"; choice: "device" | "cloud" }
  | {
      kind: "conflict-resolved-degraded";
      choice: "cloud";
      reason: "device-draft-unavailable";
    }
  | {
      kind: "conflict-resolution-blocked";
      choice: "cloud";
      reason: "ownership-lost";
    }
  | { kind: "cloud-current"; revision: number }
  | { kind: "cloud-retrying" }
  | { kind: "cloud-reverted"; revision: number }
  | {
      kind: "cloud-refreshed";
      revision: number;
      convergence: "current" | "merged" | "conflict";
    }
  | { kind: "cloud-prepared"; revision: number }
  | {
      kind: "cloud-blocked";
      reason:
        | "read-only"
        | "semantic-rejection"
        | "authentication-lost"
        | "missing"
        | "revision-conflict"
        | "unresolved-conflict"
        | "unsaved-in-another-tab"
        | "editing-in-another-tab"
        | "transient"
        | "closed";
      code?: string;
    }
  | {
      kind: "reset-complete";
      revision: number;
      document: DeepReadonly<EditorDocument>;
      reloadRequired: true;
    }
  | {
      kind: "ownership-acquired";
      forced: boolean;
      cloudRevision: number;
      cloudDocument: DeepReadonly<EditorDocument>;
    };

export interface StudioEditingSession {
  getSnapshot(): StudioSessionSnapshot;
  subscribe(listener: Listener): () => void;
  dispatch(intent: StudioSessionIntent): IntentReceipt;
  /** The newest undoable step now; `{ type: "history.undo", onlyStep }` undoes it only while it is still the newest. */
  latestHistoryStep(): HistoryStep;
  perform(operation: StudioSessionOperation): Promise<StudioOperationResult>;
  /**
   * The composite edited time for a media second of the loaded file, read-only: the display clock maps the active
   * deck's time through it between presented frames. Paused, or inside an inserted Scene, it is the playhead.
   */
  editedTimeAtMediaTime(mediaTimeSec: number): number;
}

export interface StudioSessionRoot {
  document: EditorDocument;
  segments: TimelineSegment[];
}

export interface StudioSessionIdentity {
  userId: string;
  projectId: string;
  clipId: string;
}

export interface StudioSessionSeed
  extends StudioSessionRoot,
    Partial<StudioSessionIdentity> {
  cloudRevision?: number;
  preview?: StudioPreviewSeed;
}

export type StudioDocumentWindowFingerprint = string;

export interface StudioProxySeed {
  url: string;
  startSec: number;
  durationSec: number | null;
  waveformPeaksUrl: string | null;
}

export interface StudioProxyStatus {
  previewUrl: string | null;
  previewStartSec: number;
  previewDurationSec: number | null;
  waveformPeaksUrl: string | null;
}

/** One read of the clip's layout: its evidence, and whether a render of it is queued or running. */
export interface StudioLayoutRead {
  evidence: ClipLayoutEvidenceOutcome | null;
  preparing: boolean;
}

export interface StudioPreviewSeed {
  /** The source has no video: its proxy is a waveform that bakes in the caption highlight colour. */
  audioOnly?: boolean;
  sourceUrl: string | null;
  sourcePurged: boolean;
  proxy: StudioProxySeed | null;
  layoutEvidence: ClipLayoutEvidenceOutcome | null;
}

export interface StudioProxyDescriptor extends StudioProxySeed {
  windowFingerprint: StudioDocumentWindowFingerprint;
}

export interface StudioPreviewSnapshot {
  windowFingerprint: StudioDocumentWindowFingerprint;
  proxy: DeepReadonly<StudioProxyDescriptor> | null;
  waveformPeaksUrl: string | null;
  layoutEvidence: DeepReadonly<ClipLayoutEvidenceOutcome> | null;
  /** Pending while a render of the clip is queued or running; unprepared when no evidence and none is coming. */
  layoutEvidenceStatus: "available" | "pending" | "unprepared" | "failed";
  /** Whether a render or export of the clip is queued or running, as of the last read. True until the first read. */
  layoutPreparing: boolean;
  activeAsset:
    | { kind: "proxy"; url: string; offsetSec: number }
    | { kind: "source"; url: string; offsetSec: 0 }
    | { kind: "unavailable"; url: null; offsetSec: 0 };
}

export interface StudioMediaBinding {
  sessionGeneration: number;
  mediaGeneration: number;
}

export interface StudioPlaybackSnapshot {
  editedTimeSec: number;
  durationSec: number;
  state: "paused" | "playing";
  rate: number;
  mediaBinding: StudioMediaBinding;
}

export type StudioMediaCommand =
  | {
      type: "load";
      binding: StudioMediaBinding;
      url: string;
      mediaTimeSec: number;
      rate: number;
      playing: boolean;
      muted: boolean;
      volume: number;
    }
  | { type: "unload"; binding: StudioMediaBinding }
  | { type: "seek"; binding: StudioMediaBinding; mediaTimeSec: number }
  | { type: "play"; binding: StudioMediaBinding }
  | { type: "pause"; binding: StudioMediaBinding }
  | { type: "set-rate"; binding: StudioMediaBinding; rate: number }
  | {
      type: "set-audio";
      binding: StudioMediaBinding;
      muted: boolean;
      volume: number;
    }
  /** Parks the standby deck on `resumeAtMediaTimeSec` so playback hands off to it at `cutAtMediaTimeSec`
   *  (decisions.md D18); a null target means no cut lies ahead. Sent after every load, seek, map edit and hand-off. */
  | { type: "arm"; binding: StudioMediaBinding; target: StudioMediaArmTarget | null };

/** A cut ahead of the playing segment, in the loaded file's media seconds. */
export interface StudioMediaArmTarget {
  cutAtMediaTimeSec: number;
  resumeAtMediaTimeSec: number;
}

export type StudioMediaEvent =
  | { type: "time"; binding: StudioMediaBinding; mediaTimeSec: number }
  | { type: "played"; binding: StudioMediaBinding }
  | { type: "paused"; binding: StudioMediaBinding }
  | { type: "ended"; binding: StudioMediaBinding }
  | { type: "seeked"; binding: StudioMediaBinding; mediaTimeSec: number }
  /** Playback crossed an armed cut: the standby deck now plays from `mediaTimeSec` (the armed resume second, or the
   *  active deck's own seek there when the standby could not load). */
  | { type: "handoff"; binding: StudioMediaBinding; mediaTimeSec: number };

export interface StudioMediaAdapter {
  subscribe(listener: (event: StudioMediaEvent) => void): () => void;
  command(command: StudioMediaCommand): void;
}

export interface StudioSessionOptions {
  deferStart?: boolean;
}

export type StudioDraftRecord = StoredEditorDraft;

export interface StudioCoordinationParticipant {
  onTakeoverRequested(): Promise<"checkpointed" | "unavailable">;
  onOwnershipLost(): void;
  /**
   * Whether this tab's working document differs from the cloud's, answered to other tabs that ask. `null`
   * when this tab cannot vouch for an answer (ownership or startup not settled, or a state it cannot
   * describe): a "clean" it has not earned would let another tab's server read pass.
   */
  isCloudDirty(): boolean | null;
}

export type StudioCloudSaveOutcome =
  | { kind: "saved"; revision: number; document: EditorDocument }
  | {
      kind: "transient";
      reason:
        | "network"
        | "offline"
        | "timeout"
        | "too-early"
        | "rate-limited"
        | "server";
    }
  | { kind: "authentication-lost" }
  | { kind: "missing" }
  | {
      kind: "rejected";
      code: string;
      message?: string;
      details?: Record<string, unknown>;
    }
  | { kind: "revision-conflict"; currentRevision?: number };

export type StudioCloudResetOutcome =
  | { kind: "reset"; revision: number; document: EditorDocument }
  | Exclude<StudioCloudSaveOutcome, { kind: "saved" }>;

type StudioCloudTerminalOutcome = Exclude<
  StudioCloudSaveOutcome,
  { kind: "saved" | "transient" }
>;

export interface StudioSessionDependencies {
  drafts: {
    load(key: string): Promise<StudioDraftRecord | null>;
    write(record: StudioDraftRecord): Promise<"written" | "stale">;
    remove(key: string, ownershipGeneration: number): Promise<"removed" | "stale">;
  };
  coordination: {
    start(participant: StudioCoordinationParticipant): Promise<
      | { kind: "writer"; generation: number }
      | { kind: "reader"; generation: number }
      | { kind: "degraded"; generation: number }
    >;
    takeOver(timeoutMs: number): Promise<
      | { kind: "acquired"; generation: number; forced: boolean }
      | { kind: "failed" }
    >;
    relinquish?(): void;
    /** Looks for another tab writing this clip and asks it whether it holds edits the cloud lacks. */
    probeOtherWriter?(): Promise<OtherWriterProbe>;
    close(): void;
  };
  cloud: {
    loadHead(): Promise<{ revision: number; document: EditorDocument }>;
    save?(input: {
      baseRevision: number;
      document: EditorDocument;
    }): Promise<StudioCloudSaveOutcome>;
    reset?(input: { baseRevision: number }): Promise<StudioCloudResetOutcome>;
    keepalive?(input: { baseRevision: number; document: EditorDocument }): void;
  };
  preview?: {
    fetchProxyStatus?(): Promise<StudioProxyStatus>;
    fetchSourceUrl?(): Promise<{ url: string | null }>;
    fetchLayout?(): Promise<StudioLayoutRead>;
  };
  media?: StudioMediaAdapter;
  runtime: {
    now(): number;
    createId(): string;
    setTimeout(callback: () => void, delayMs: number): number;
    clearTimeout(id: number): void;
    random?(): number;
    isOnline?(): boolean;
    subscribeOnline?(listener: (online: boolean) => void): () => void;
  };
}

interface SessionProjection {
  status: StudioSessionSnapshot["status"];
  recovery: StudioSessionSnapshot["recovery"];
  durability: StudioSessionSnapshot["durability"];
  ownership: StudioSessionSnapshot["ownership"];
  cloud: StudioSessionSnapshot["cloud"];
}

/** Cloud states that describe a save or head refresh still in progress, not something the server said. */
const TRANSIENT_CLOUD_STATES: ReadonlySet<StudioSessionSnapshot["cloud"]["state"]> = new Set([
  "pending",
  "saving",
  "offline",
  "retrying",
  "revision-conflict",
]);

type DeviceDraftCheckpointOutcome = "checkpointed" | "stale" | "unavailable";
type DraftFenceOutcome = "fenced" | "stale" | "unavailable";
type DraftRemovalOutcome = "removed" | "stale" | "unavailable";
type DraftLoadResult =
  | { kind: "loaded"; draft: StudioDraftRecord | null }
  | { kind: "failed"; draft: null; error: string };

function snapshotFor(
  unified: UnifiedEditorHistory,
  projection: SessionProjection,
  preview: StudioPreviewSnapshot,
  playback: StudioPlaybackSnapshot,
): StudioSessionSnapshot {
  const mutate =
    projection.status === "ready" &&
    (projection.ownership.kind === "writer" || projection.ownership.kind === "degraded");
  return deepFreeze({
    document: unified.doc.present as DeepReadonly<EditorDocument>,
    segments: unified.segments,
    history: {
      canUndo: canUndoUnified(unified),
      canRedo: canRedoUnified(unified),
    },
    ...projection,
    preview,
    playback,
    capabilities: {
      mutate,
      play: projection.status !== "closed",
      takeOver:
        projection.status !== "closed" && projection.ownership.kind === "reader",
    },
  });
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) {
    return value;
  }
  for (const nested of Object.values(value)) deepFreeze(nested);
  return Object.freeze(value);
}

function ownDocument(document: EditorDocument): EditorDocument {
  return deepFreeze(structuredClone(document));
}

function ownSegments(segments: readonly TimelineSegment[]): TimelineSegment[] {
  return deepFreeze(structuredClone(segments)) as TimelineSegment[];
}

export function studioPreviewSnapshotsEqual(
  left: StudioPreviewSnapshot,
  right: StudioPreviewSnapshot,
): boolean {
  return (
    left.windowFingerprint === right.windowFingerprint &&
    left.proxy === right.proxy &&
    left.waveformPeaksUrl === right.waveformPeaksUrl &&
    left.layoutEvidence === right.layoutEvidence &&
    left.layoutEvidenceStatus === right.layoutEvidenceStatus &&
    left.layoutPreparing === right.layoutPreparing &&
    left.activeAsset.kind === right.activeAsset.kind &&
    left.activeAsset.url === right.activeAsset.url &&
    left.activeAsset.offsetSec === right.activeAsset.offsetSec
  );
}

function snapshotsObservablyEqual(
  left: StudioSessionSnapshot,
  right: StudioSessionSnapshot,
): boolean {
  return (
    left.document === right.document &&
    left.segments === right.segments &&
    left.history.canUndo === right.history.canUndo &&
    left.history.canRedo === right.history.canRedo &&
    left.status === right.status &&
    left.recovery.kind === right.recovery.kind &&
    left.recovery.conflictPaths === right.recovery.conflictPaths &&
    left.durability.device === right.durability.device &&
    left.durability.protectsNavigation === right.durability.protectsNavigation &&
    left.ownership.kind === right.ownership.kind &&
    left.ownership.generation === right.ownership.generation &&
    left.cloud.state === right.cloud.state &&
    left.cloud.revision === right.cloud.revision &&
    left.cloud.dirty === right.cloud.dirty &&
    left.cloud.rejectionCode === right.cloud.rejectionCode &&
    left.cloud.rejection === right.cloud.rejection &&
    studioPreviewSnapshotsEqual(left.preview, right.preview) &&
    left.playback.editedTimeSec === right.playback.editedTimeSec &&
    left.playback.durationSec === right.playback.durationSec &&
    left.playback.state === right.playback.state &&
    left.playback.rate === right.playback.rate &&
    left.playback.mediaBinding.sessionGeneration ===
      right.playback.mediaBinding.sessionGeneration &&
    left.playback.mediaBinding.mediaGeneration ===
      right.playback.mediaBinding.mediaGeneration
  );
}

/**
 * What a proxy was cut for: the trim window and, for an audio-only source, the highlight colour its
 * waveform bakes in. The server retires such a proxy on a colour change, so the session drops it too
 * and acquires the new one; a video proxy bakes in no document value.
 */
function documentWindowFingerprint(
  document: Pick<EditorDocument, "clipStartSec" | "clipEndSec"> & { captionPreset?: Pick<EditorDocument["captionPreset"], "highlightColor"> },
  audioOnly = false,
): StudioDocumentWindowFingerprint {
  const window = `${document.clipStartSec.toFixed(3)}:${document.clipEndSec.toFixed(3)}`;
  return audioOnly && document.captionPreset ? `${window}:${document.captionPreset.highlightColor}` : window;
}

/**
 * Mirrors server proxy retention (`previewEffect` in clip-editor-document-persistence.ts):
 * a proxy covers every clip window strictly contained in its padded playable interval
 * `[startSec, startSec + durationSec]` (and, for audio-only sources, matching its baked
 * highlight colour). Small trims inside the ±4 s padding stay on the already-buffered proxy.
 */
function proxyCoversDocument(
  proxy: DeepReadonly<StudioProxyDescriptor>,
  document: Pick<EditorDocument, "clipStartSec" | "clipEndSec" | "transcriptSlice" | "captionPreset">,
  audioOnly: boolean,
): boolean {
  if (audioOnly) {
    const proxyColor = proxy.windowFingerprint.split(":")[2] ?? null;
    if (proxyColor !== document.captionPreset.highlightColor) return false;
  }
  if (proxy.durationSec === null || !Number.isFinite(proxy.durationSec) || proxy.durationSec <= 0) {
    return proxy.windowFingerprint === documentWindowFingerprint(document, audioOnly);
  }
  const effective = getEffectiveClipTiming({
    utterances: document.transcriptSlice,
    startSec: document.clipStartSec,
    endSec: document.clipEndSec,
    tailPadSec: 0,
  });
  const needStartMs = Math.round(Math.min(document.clipStartSec, effective.startSec) * 1000);
  const needEndMs = Math.round(Math.max(document.clipEndSec, effective.endSec) * 1000);
  const proxyStartMs = Math.round(proxy.startSec * 1000);
  const proxyEndMs = Math.round((proxy.startSec + proxy.durationSec) * 1000);
  return proxyStartMs <= needStartMs && proxyEndMs >= needEndMs;
}

function playbackInputFingerprint(
  document: Pick<
    EditorDocument,
    "clipStartSec" | "clipEndSec" | "deletedRanges" | "sceneBlocks"
  >,
): string {
  return JSON.stringify({
    window: documentWindowFingerprint(document),
    deletedRanges: document.deletedRanges,
    sceneBlocks: document.sceneBlocks,
  });
}

interface CloudAttempt {
  baseRevision: number;
  document: EditorDocument;
  documentVersion: number;
  retryCount: number;
}

interface CloudWaiter {
  kind: "checkpoint" | "prepare";
  resolve(result: StudioOperationResult): void;
}

class StudioEditingSessionImplementation implements StudioEditingSession {
  private readonly listeners = new Set<Listener>();
  private unified: UnifiedEditorHistory;
  private snapshot: StudioSessionSnapshot;
  private projection: SessionProjection;
  private readonly dependencies?: StudioSessionDependencies;
  private readonly seed: StudioSessionSeed;
  private readonly identity: StudioSessionIdentity | null;
  private readonly writerId: string;
  private cloudDocument: EditorDocument;
  private cloudRevision: number;
  private deviceDraftAvailable = true;
  private draftWriteTimer: number | null = null;
  private draftWriteChain: Promise<DeviceDraftCheckpointOutcome> = Promise.resolve(
    "checkpointed",
  );
  private pendingConflict: {
    deviceDocument: EditorDocument;
    cloudDocument: EditorDocument;
  } | null = null;
  private started: boolean;
  private sessionGeneration = 0;
  private documentVersion = 0;
  private cloudAttempt: CloudAttempt | null = null;
  private cloudSaveRunning = false;
  private cloudWakeRequested = false;
  /**
   * The newest document version a boundary (leave, export, window trim, explicit save...) asked the cloud
   * to hold, or null when nothing is owed. A save of an older version leaves it owed; a save of this version
   * or newer pays it unless a waiter still wants the cloud current. Only an owed commit retries, resumes when
   * the browser comes back online, or saves again after a merge; a plain edit never owes one.
   */
  private cloudCommitOwedVersion: number | null = null;
  /** Set once the session has been "ready" with an owned document: a later "starting" is a refresh, not a startup. */
  private hasBeenReady = false;
  /**
   * Only while the Device Draft is unavailable: the one timer that owes a commit without a boundary, since
   * nothing else holds unsaved edits. `degradedCommitFirstEditAt` is the first unsaved edit it covers.
   */
  private degradedCommitTimer: number | null = null;
  private degradedCommitFirstEditAt: number | null = null;
  private cloudRetryTimer: number | null = null;
  private cloudRefreshRetryTimer: number | null = null;
  private cloudRefreshRetryWake: (() => void) | null = null;
  private resetRetryTimer: number | null = null;
  private resetRetryWake: (() => void) | null = null;
  private readonly cloudWaiters: CloudWaiter[] = [];
  /** Barriers that are asking another tab; each resolves itself exactly once and removes itself here. */
  private readonly confirmingBarriers = new Set<(result: StudioOperationResult) => void>();
  private unsubscribeOnline: (() => void) | null = null;
  private resetInProgress = false;
  /**
   * The session generation a take-over started under. The exclusion (resume starts no refresh, no second
   * take-over) is active only while it equals `sessionGeneration`: take-over itself never bumps that
   * generation, while ownership loss and close do, which retires the exclusion of a transition they
   * invalidated (its pending reads must not keep recovery out). Only the owner of the value clears it.
   */
  private takeOverGeneration: number | null = null;

  private takeOverActive(): boolean {
    return this.takeOverGeneration === this.sessionGeneration;
  }
  private cloudRefreshGeneration = 0;
  private sourceUrl: string | null;
  private playbackRefreshGeneration = 0;
  private readonly sourcePurged: boolean;
  private readonly layoutEvidenceSourceIdentity: string | null;
  private retainedProxy: StudioProxyDescriptor | null;
  private retainedLayoutEvidence: ClipLayoutEvidenceOutcome | null;
  /** Whether a render of the clip is queued or running. Unknown until the first read, which reads as true. */
  private layoutPreparing = true;
  /** Whether a read said so: until then `layoutPreparing` is only assumed. */
  private layoutPreparingSeen = false;
  private proxyPollTimer: number | null = null;
  private readonly audioOnly: boolean;
  private proxyPollTarget: StudioDocumentWindowFingerprint | null = null;
  private proxyPollAttempts = 0;
  private proxyPollDelayMs = PREVIEW_POLL_INITIAL_MS;
  private proxyPollGeneration = 0;
  private proxyPollRunning = false;
  private proxyRead: Promise<StudioProxyStatus> | null = null;
  private proxyRefetchQueued = false;
  private layoutEvidencePollTimer: number | null = null;
  private layoutEvidencePollTarget: string | null = null;
  /** From this time on the poll runs at the slow rate instead of stopping. */
  private layoutEvidencePollSlowAt = 0;
  private layoutEvidencePollDelayMs = LAYOUT_EVIDENCE_POLL_INITIAL_MS;
  private layoutEvidenceFetching = false;
  /** A settle arrived while a read was in flight: that read may predate it, so read once more after it. */
  private layoutEvidenceRefetchQueued = false;
  private playbackMap: EditedTimeMap;
  private playbackDocument: EditorDocument;
  private playbackSourceTimeSec: number;
  private playback: StudioPlaybackSnapshot;
  private mediaGeneration = 0;
  private mediaAssetKey: string | null = null;
  private mediaOffsetSec = 0;
  private mediaAudioFingerprint: string | null = null;
  private sourceAudioEnvelope = 1;
  private unsubscribeMedia: (() => void) | null = null;
  private pendingCompositeSeekTimeSec: number | null = null;
  private insertedSceneTimer: number | null = null;
  private insertedSceneId: string | null = null;
  private insertedSceneTimerStartedAt = 0;
  private insertedSceneTimerStartSec = 0;

  constructor(
    seed: StudioSessionSeed,
    dependencies?: StudioSessionDependencies,
    options: StudioSessionOptions = {},
  ) {
    this.seed = seed;
    this.dependencies = dependencies;
    if (dependencies && (!seed.userId || !seed.projectId || !seed.clipId)) {
      throw new Error("Durable Studio sessions require a user, project and clip identity");
    }
    this.identity =
      seed.userId && seed.projectId && seed.clipId
        ? { userId: seed.userId, projectId: seed.projectId, clipId: seed.clipId }
        : null;
    this.writerId = dependencies?.runtime.createId() ?? "standalone-session";
    this.cloudDocument = ownDocument(seed.document);
    this.cloudRevision = seed.cloudRevision ?? 0;
    this.unified = createUnifiedEditorHistory(
      ownDocument(seed.document),
      ownSegments(seed.segments),
    );
    this.audioOnly = seed.preview?.audioOnly ?? false;
    this.sourceUrl = seed.preview?.sourceUrl ?? null;
    this.sourcePurged = seed.preview?.sourcePurged ?? false;
    this.layoutEvidenceSourceIdentity = seed.projectId
      ? compositionAssetRef("source", seed.projectId)
      : null;
    this.retainedProxy = seed.preview?.proxy
      ? deepFreeze({
          ...structuredClone(seed.preview.proxy),
          windowFingerprint: this.fingerprintOf(seed.document),
        })
      : null;
    this.retainedLayoutEvidence = seed.preview?.layoutEvidence
      ? deepFreeze(structuredClone(seed.preview.layoutEvidence))
      : null;
    this.playbackMap = this.playbackMapFor(seed.document);
    this.playbackDocument = this.unified.doc.present;
    this.playbackSourceTimeSec = editedToSource(this.playbackMap, 0);
    this.playback = deepFreeze({
      editedTimeSec: 0,
      durationSec: this.compositeDurationFor(seed.document, this.playbackMap),
      state: "paused",
      rate: 1,
      mediaBinding: {
        sessionGeneration: this.sessionGeneration,
        mediaGeneration: this.mediaGeneration,
      },
    });
    this.projection = dependencies
      ? {
          status: "starting",
          recovery: { kind: "none", conflictPaths: [] },
          durability: { device: "pending", protectsNavigation: true },
          ownership: { kind: "pending", generation: null },
          cloud: {
            state: "current",
            revision: this.cloudRevision,
            dirty: false,
            rejectionCode: null,
          },
        }
      : {
          status: "ready",
          recovery: { kind: "none", conflictPaths: [] },
          durability: { device: "durable", protectsNavigation: false },
          ownership: { kind: "writer", generation: 0 },
          cloud: {
            state: "current",
            revision: this.cloudRevision,
            dirty: false,
            rejectionCode: null,
          },
        };
    this.bindMediaToActiveAsset(this.previewSnapshot());
    this.snapshot = snapshotFor(
      this.unified,
      this.projection,
      this.previewSnapshot(),
      this.playback,
    );
    this.started = !dependencies || !options.deferStart;
    if (dependencies && this.started) void this.initialize();
  }

  getSnapshot = (): StudioSessionSnapshot => this.snapshot;

  latestHistoryStep = (): HistoryStep => this.unified.metaUndo;

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  dispatch = (intent: StudioSessionIntent): IntentReceipt => {
    if (intent.type.startsWith("playback.")) {
      if (this.projection.status === "closed") {
        return { accepted: false, reason: "closed" };
      }
      switch (intent.type) {
        case "playback.seek":
          this.seekPlayback(intent.editedTimeSec);
          break;
        case "playback.play":
          this.play();
          break;
        case "playback.pause":
          this.pause();
          break;
        case "playback.toggle":
          if (this.playback.state === "playing") this.pause();
          else this.play();
          break;
        case "playback.set-rate": {
          const rate = Number.isFinite(intent.rate)
            ? Math.max(0.5, Math.min(2, intent.rate))
            : 1;
          if (this.insertedSceneId) this.rebaseInsertedSceneTimer();
          this.replacePlayback({ rate });
          if (this.mediaAssetKey) {
            this.dependencies?.media?.command({
              type: "set-rate",
              binding: this.playback.mediaBinding,
              rate,
            });
          }
          break;
        }
      }
      this.publish();
      return { accepted: true };
    }
    if (intent.type === "preview.refresh-proxy") {
      if (this.projection.status !== "ready") {
        return { accepted: false, reason: this.projection.status === "closed" ? "closed" : "starting" };
      }
      this.requestProxyRead();
      return { accepted: true };
    }
    if (intent.type === "preview.refresh-layout-evidence") {
      if (this.projection.status !== "ready") {
        return { accepted: false, reason: this.projection.status === "closed" ? "closed" : "starting" };
      }
      this.requestLayoutEvidenceRead();
      return { accepted: true };
    }
    if (intent.type === "preview.set-source-audio-envelope") {
      if (this.projection.status === "closed") {
        return { accepted: false, reason: "closed" };
      }
      const next = Number.isFinite(intent.gain)
        ? Math.max(0, Math.min(1, intent.gain))
        : 1;
      if (next !== this.sourceAudioEnvelope) {
        this.sourceAudioEnvelope = next;
        this.reconcileMediaAudio();
      }
      return { accepted: true };
    }
    if (!this.snapshot.capabilities.mutate) {
      const reason =
        this.projection.status === "starting"
          ? "starting"
          : this.projection.status === "conflict"
            ? "conflict"
            : this.projection.status === "closed"
              ? "closed"
              : "read-only";
      return { accepted: false, reason };
    }
    const documentBefore = this.unified.doc.present;
    switch (intent.type) {
      case "document.edit":
        this.unified = applyUnifiedEditorAction(this.unified, {
          kind: "document",
          action: structuredClone(intent.action),
          coalesceKey: intent.coalesceKey,
        });
        deepFreeze(this.unified.doc.present);
        break;
      case "segments.replace":
        this.unified = applyUnifiedEditorAction(this.unified, {
          kind: "segments",
          segments: ownSegments(intent.segments),
        });
        break;
      case "gesture.end":
        this.unified = applyUnifiedEditorAction(this.unified, { kind: "endCoalesce" });
        break;
      case "history.undo":
        if (intent.onlyStep && intent.onlyStep !== this.unified.metaUndo) break;
        this.unified = applyUnifiedEditorAction(this.unified, { kind: "undo" });
        break;
      case "history.redo":
        this.unified = applyUnifiedEditorAction(this.unified, { kind: "redo" });
        break;
    }

    if (this.unified.doc.present !== documentBefore) {
      this.reconcilePlaybackAfterDocumentChange();
      this.scheduleDeviceDraftWrite();
      this.markCloudDirty();
      // Undoing or redoing a window trim moves the window as a trim does, so it commits by the same rule.
      if (
        (intent.type === "history.undo" || intent.type === "history.redo") &&
        this.fingerprintOf(documentBefore) !== this.fingerprintOf(this.unified.doc.present)
      ) {
        this.commitWindowChange();
      }
    }
    this.publish();
    return { accepted: true };
  };

  perform = async (operation: StudioSessionOperation): Promise<StudioOperationResult> => {
    if (operation.type === "start") {
      if (!this.dependencies || this.started || this.projection.status === "closed") {
        return { kind: "unavailable", reason: "invalid-state" };
      }
      this.started = true;
      void this.initialize();
      return { kind: "started" };
    }
    if (operation.type === "close") {
      if (this.projection.status === "closed") {
        return { kind: "closed" };
      }
      this.releaseMedia();
      // Leaving inside the app keeps the page alive, so the last edits go
      // through the regular save (and its responses stay valid) rather than a
      // size-capped keepalive. Only an unloading page uses the keepalive.
      if (operation.reason === "unmount" && this.canCheckpointBeforeClose()) {
        await this.checkpointBeforeClose();
        // A page hide can close the session while the checkpoint is waiting.
        if (this.getSnapshot().status === "closed") return { kind: "closed" };
      }
      this.sessionGeneration += 1;
      this.clearCloudTimers();
      this.clearDegradedCommit();
      this.clearDerivedPolling();
      this.unsubscribeOnline?.();
      this.unsubscribeOnline = null;
      if (
        operation.reason === "pagehide" &&
        !this.cloudSaveRunning &&
        this.projection.cloud.dirty &&
        this.dependencies?.cloud.keepalive &&
        (this.projection.ownership.kind === "writer" ||
          this.projection.ownership.kind === "degraded")
      ) {
        this.dependencies.cloud.keepalive({
          baseRevision: this.cloudRevision,
          document: ownDocument(this.unified.doc.present),
        });
      }
      this.projection = { ...this.projection, status: "closed" };
      this.publish();
      // Nothing below needs the owed commit or the waiters: the keepalive is sent above, the cloud timers are
      // cleared, the generation moved so an in-flight save is ignored, and a checkpoint waiting on the draft
      // queue sees the closed status and returns without saving. Waiters must not wait on draft I/O.
      this.settleCloudWaiters();
      this.invalidateHeadRefresh();
      if (
        this.projection.ownership.kind === "writer" ||
        this.projection.ownership.kind === "degraded"
      ) {
        if (this.draftWriteTimer !== null && this.dependencies) {
          this.dependencies.runtime.clearTimeout(this.draftWriteTimer);
          this.draftWriteTimer = null;
        }
        await this.queueDeviceDraftCheckpoint();
      }
      this.dependencies?.coordination.close();
      this.projection = {
        ...this.projection,
        status: "closed",
        ownership: {
          kind: "reader",
          generation: this.projection.ownership.generation,
        },
      };
      this.publish();
      return { kind: "closed" };
    }
    if (operation.type === "take-over") {
      return this.takeOver();
    }
    if (operation.type === "reload-playback") return this.reloadPlayback();
    if (operation.type === "trim") {
      if (!this.snapshot.capabilities.mutate) {
        return { kind: "unavailable", reason: "invalid-state" };
      }
      this.applyDocumentAndResegment({
        action: {
          type: "trimClip",
          startSec: operation.startSec,
          endSec: operation.endSec,
          transcriptSlice: structuredClone(operation.transcriptSlice),
        },
        segments: operation.segments,
      });
      this.commitWindowChange();
      return { kind: "trimmed" };
    }
    if (operation.type === "resume") {
      // Take-over loads the head itself: a resume during it is redundant, and one admitted there could
      // outlive the ownership change.
      if (
        !this.dependencies ||
        this.projection.status !== "ready" ||
        this.takeOverActive()
      ) {
        return { kind: "unavailable", reason: "invalid-state" };
      }
      const refreshed = await this.refreshCloudHeadAndConverge({ kind: "resume" });
      if (!refreshed) {
        return this.getSnapshot().status === "closed"
          ? { kind: "cloud-blocked", reason: "closed" }
          : { kind: "cloud-blocked", reason: "transient" };
      }
      return { kind: "cloud-refreshed", ...refreshed };
    }
    if (operation.type === "checkpoint-cloud") {
      if (this.resetInProgress && !this.projection.cloud.dirty) {
        this.resetRetryWake?.();
        return { kind: "cloud-current", revision: this.cloudRevision };
      }
      return this.waitForCloudCurrent("checkpoint");
    }
    if (operation.type === "prepare-cloud-revision") {
      return this.waitForCloudCurrent("prepare");
    }
    if (operation.type === "reset-to-original") {
      return this.resetToOriginal();
    }
    if (operation.type === "retry-cloud-save") {
      const cloud = this.projection.cloud;
      if (
        this.projection.status !== "ready" ||
        !cloud.dirty ||
        (cloud.state !== "rejected" && cloud.state !== "authentication-lost") ||
        (this.projection.ownership.kind !== "writer" &&
          this.projection.ownership.kind !== "degraded")
      ) {
        return { kind: "unavailable", reason: "invalid-state" };
      }
      this.projection = {
        ...this.projection,
        cloud: {
          state: (this.dependencies?.runtime.isOnline?.() ?? true) ? "pending" : "offline",
          revision: this.cloudRevision,
          dirty: true,
          rejectionCode: null,
        },
      };
      this.publish();
      this.wakeCloudCheckpoint();
      return { kind: "cloud-retrying" };
    }
    if (operation.type === "revert-to-cloud") {
      const cloudState = this.projection.cloud.state;
      if (
        this.projection.status !== "ready" ||
        !this.projection.cloud.dirty ||
        (cloudState !== "rejected" &&
          cloudState !== "authentication-lost" &&
          cloudState !== "revision-conflict") ||
        this.cloudSaveRunning ||
        this.cloudAttempt ||
        (this.projection.ownership.kind !== "writer" &&
          this.projection.ownership.kind !== "degraded")
      ) {
        return { kind: "unavailable", reason: "invalid-state" };
      }
      // An ordinary document edit back to the saved version: Undo restores the
      // discarded edits, and the device draft follows the document as usual.
      this.unified = applyUnifiedEditorAction(this.unified, {
        kind: "document",
        action: { type: "reset", original: ownDocument(this.cloudDocument) },
      });
      this.reconcilePlaybackAfterDocumentChange();
      this.scheduleDeviceDraftWrite();
      this.markCloudDirty();
      this.publish();
      return { kind: "cloud-reverted", revision: this.cloudRevision };
    }
    if (operation.type !== "resolve-conflict") {
      return { kind: "unavailable", reason: "not-implemented" };
    }
    if (!this.pendingConflict || this.projection.status !== "conflict") {
      return { kind: "unavailable", reason: "invalid-state" };
    }
    const conflict = this.pendingConflict;
    let cloudResolutionDegraded = false;
    if (operation.choice === "cloud") {
      const removal = await this.removeObsoleteDeviceDraft(null);
      if (removal === "stale") {
        this.publish();
        return {
          kind: "conflict-resolution-blocked",
          choice: "cloud",
          reason: "ownership-lost",
        };
      }
      cloudResolutionDegraded = removal === "unavailable";
    }
    const document =
      operation.choice === "device"
        ? conflict.deviceDocument
        : conflict.cloudDocument;
    this.unified = createUnifiedEditorHistory(
      ownDocument(document),
      ownSegments(this.unified.segments),
    );
    this.documentVersion += 1;
    this.cloudAttempt = null;
    this.clearCloudTimers();
    this.pendingConflict = null;
    this.projection = {
      ...this.projection,
      status: "ready",
      recovery: {
        kind: operation.choice === "device" ? "recovered" : "none",
        conflictPaths: [],
      },
      cloud:
        operation.choice === "device"
          ? {
              state: this.dependencies?.runtime.isOnline?.() === false
                ? "offline"
                : "pending",
              revision: this.cloudRevision,
              dirty: true,
              rejectionCode: null,
            }
          : {
              state: "current",
              revision: this.cloudRevision,
              dirty: false,
              rejectionCode: null,
            },
    };
    if (operation.choice === "device") {
      this.scheduleDeviceDraftWrite();
    } else if (!cloudResolutionDegraded && this.projection.ownership.generation !== null) {
      // The draft is gone and the working document is now the cloud's own.
      this.declareDraftRemoved(this.projection.ownership.generation, this.unified.doc.present);
    }
    this.publish();
    this.settleCloudWaiters();
    if (cloudResolutionDegraded) {
      return {
        kind: "conflict-resolved-degraded",
        choice: "cloud",
        reason: "device-draft-unavailable",
      };
    }
    return { kind: "conflict-resolved", choice: operation.choice };
  };

  private applyDocumentAndResegment(input: {
    action: EditorAction;
    segments: TimelineSegment[];
  }): void {
    const documentBefore = this.unified.doc.present;
    this.unified = applyUnifiedEditorAction(this.unified, {
      kind: "document",
      action: structuredClone(input.action),
    });
    deepFreeze(this.unified.doc.present);
    this.unified = applyUnifiedEditorAction(this.unified, {
      kind: "resegment",
      segments: ownSegments(input.segments),
    });
    if (this.unified.doc.present !== documentBefore) {
      this.reconcilePlaybackAfterDocumentChange();
      this.scheduleDeviceDraftWrite();
      this.markCloudDirty();
    }
    this.publish();
  }

  /**
   * A proxy is cut for one window and the preview only adopts it while the working window equals the
   * cloud's, so a change of window (a trim, or undoing or redoing one) commits at once. An edit inside the
   * same window waits for a boundary.
   */
  private commitWindowChange(): void {
    if (this.fingerprintOf(this.unified.doc.present) !== this.fingerprintOf(this.cloudDocument)) {
      this.wakeCloudCheckpoint();
    }
  }

  private markCloudDirty(): void {
    this.documentVersion += 1;
    if (editorDocumentsEqual(this.unified.doc.present, this.cloudDocument)) {
      this.cloudAttempt = null;
      this.clearDegradedCommit();
      this.clearCloudTimers();
      this.projection = {
        ...this.projection,
        cloud: {
          state: "current",
          revision: this.cloudRevision,
          dirty: false,
          rejectionCode: null,
        },
      };
      this.settleCloudWaiters();
      return;
    }
    const online = this.dependencies?.runtime.isOnline?.() ?? true;
    this.projection = {
      ...this.projection,
      cloud: {
        state: online ? "pending" : "offline",
        revision: this.cloudRevision,
        dirty: true,
        rejectionCode: null,
      },
    };
    this.armDegradedCommit();
  }

  /**
   * Without a Device Draft the only copy of unsaved edits is in memory, so an edit owes a commit: 5 s after
   * the last edit, and at the latest 30 s after the first one. It is the one commit no boundary asks for;
   * with a Device Draft nothing here runs. The commit goes through `wakeCloudCheckpoint` like every other.
   */
  private armDegradedCommit(): void {
    const dependencies = this.dependencies;
    if (!dependencies?.cloud.save || this.deviceDraftAvailable) return;
    if (this.projection.status === "closed") return;
    if (this.degradedCommitTimer !== null) dependencies.runtime.clearTimeout(this.degradedCommitTimer);
    const now = dependencies.runtime.now();
    this.degradedCommitFirstEditAt ??= now;
    const delay = Math.max(
      0,
      Math.min(
        DEGRADED_COMMIT_TRAILING_MS,
        this.degradedCommitFirstEditAt + DEGRADED_COMMIT_MAX_WAIT_MS - now,
      ),
    );
    this.degradedCommitTimer = dependencies.runtime.setTimeout(() => {
      this.degradedCommitTimer = null;
      this.degradedCommitFirstEditAt = null;
      if (
        this.projection.status === "closed" ||
        !this.projection.cloud.dirty ||
        this.cloudTerminalResult() !== null
      ) {
        return;
      }
      this.wakeCloudCheckpoint();
    }, delay);
  }

  private clearDegradedCommit(): void {
    if (this.degradedCommitTimer !== null && this.dependencies) {
      this.dependencies.runtime.clearTimeout(this.degradedCommitTimer);
    }
    this.degradedCommitTimer = null;
    this.degradedCommitFirstEditAt = null;
  }

  private canCheckpointBeforeClose(): boolean {
    return (
      !!this.dependencies?.cloud.save &&
      (this.dependencies.runtime.isOnline?.() ?? true) &&
      this.projection.status === "ready" &&
      this.projection.cloud.dirty &&
      (this.projection.ownership.kind === "writer" ||
        this.projection.ownership.kind === "degraded")
    );
  }

  /** Waits for the cloud to hold the latest edits, but never longer than the timeout. */
  private async checkpointBeforeClose(): Promise<void> {
    const runtime = this.dependencies!.runtime;
    let timer: number | null = null;
    const timeout = new Promise<void>((resolve) => {
      timer = runtime.setTimeout(resolve, CLOSE_CHECKPOINT_TIMEOUT_MS);
    });
    await Promise.race([this.waitForCloudCurrent("checkpoint"), timeout]);
    if (timer !== null) runtime.clearTimeout(timer);
  }

  private waitForCloudCurrent(
    kind: CloudWaiter["kind"],
  ): Promise<StudioOperationResult> {
    if (this.projection.status === "closed") {
      return Promise.resolve({ kind: "cloud-blocked", reason: "closed" });
    }
    const liveRefresh = this.liveHeadRefresh;
    if (liveRefresh) {
      // A refresh in flight (also inside a reset's checkpoint) publishes transient states: answer after it.
      // Tracked like a confirmation, so a close or another terminal event does not wait for the head load.
      this.cloudRefreshRetryWake?.();
      return this.trackBarrier(async (isLive) => {
        await liveRefresh.ended;
        return isLive() ? this.waitForCloudCurrent(kind) : null;
      });
    }
    if (this.projection.status === "starting" && !this.resetInProgress) {
      this.cloudRefreshRetryWake?.();
      return new Promise((resolve) => {
        const unsubscribe = this.subscribe(() => {
          if (this.projection.status === "starting") return;
          unsubscribe();
          void this.waitForCloudCurrent(kind).then(resolve);
        });
      });
    }
    const terminal = this.cloudTerminalResult();
    if (terminal) return Promise.resolve(terminal);
    if (!this.projection.cloud.dirty && this.projection.cloud.state === "current") {
      if (this.projection.ownership.kind === "writer") {
        // A draft that still differs from its base records edits the cloud now holds, and other tabs read that
        // as unsaved work: clear it, but never make the barrier wait on the draft store.
        this.dropObsoleteDraft();
        return Promise.resolve(this.currentResult(kind));
      }
      if (this.projection.ownership.kind === "degraded") this.dropObsoleteDraft();
      // A reader holds no edits of its own and a degraded owner is not exclusive, so another tab may hold edits
      // the cloud lacks.
      return this.confirmNoPendingElsewhere(kind);
    }
    return new Promise((resolve) => {
      this.cloudWaiters.push({ kind, resolve });
      this.wakeCloudCheckpoint();
    });
  }

  private currentResult(kind: CloudWaiter["kind"]): StudioOperationResult {
    return kind === "prepare"
      ? { kind: "cloud-prepared", revision: this.cloudRevision }
      : { kind: "cloud-current", revision: this.cloudRevision };
  }

  /** What a barrier's answer depends on: if any of it moves while another tab is being asked, the answer is stale. */
  private barrierBasis() {
    return {
      ownershipKind: this.projection.ownership.kind,
      generation: this.projection.ownership.generation,
      documentVersion: this.documentVersion,
      cloudRevision: this.cloudRevision,
      dirty: this.projection.cloud.dirty,
      state: this.projection.cloud.state,
    };
  }

  /**
   * A tab that is not the exclusive writer (a reader, or a degraded owner) may report the cloud current only
   * after asking the other tabs. The question is asynchronous: when this tab's own state moved meanwhile (a
   * take-over, an edit, a save), the answer says nothing about it, so the barrier starts over from the state
   * the tab is in now, including the save an edit now owes.
   */
  private confirmNoPendingElsewhere(kind: CloudWaiter["kind"]): Promise<StudioOperationResult> {
    return this.trackBarrier((isLive) => this.runConfirmation(kind, isLive));
  }

  /**
   * Runs a barrier that waits on something outside the session (another tab's answer, a head refresh) and
   * keeps a handle to it until its answer, so a terminal event (`settleCloudWaiters`) resolves it without
   * waiting for that. Once the handle is gone the work is cancelled: `start` is told through `isLive`, does
   * nothing further, and returns `null`; only the handle's own resolution is ever delivered.
   */
  private trackBarrier(
    start: (isLive: () => boolean) => Promise<StudioOperationResult | null>,
  ): Promise<StudioOperationResult> {
    return new Promise((resolve) => {
      const finish = (result: StudioOperationResult) => {
        if (!this.confirmingBarriers.delete(finish)) return;
        resolve(result);
      };
      this.confirmingBarriers.add(finish);
      void start(() => this.confirmingBarriers.has(finish)).then((result) => {
        if (result) finish(result);
      });
    });
  }

  /** `null` means the confirmation was cancelled while it waited, and nothing may follow from it. */
  private async runConfirmation(kind: CloudWaiter["kind"], isLive: () => boolean): Promise<StudioOperationResult | null> {
    const before = this.barrierBasis();
    const pending = await this.pendingInAnotherTab();
    if (!isLive()) return null;
    // A check that ends during a refresh must not read the refresh's transient projection (a recoverable
    // revision conflict looks terminal): wait for it to end and answer from the state it leaves.
    // `waitForCloudCurrent` waits out a refresh in flight, then answers from the state it leaves.
    if (this.headRefreshInFlight()) return this.waitForCloudCurrent(kind);
    const terminal = this.cloudTerminalResult();
    if (terminal) return terminal;
    const after = this.barrierBasis();
    if ((Object.keys(before) as Array<keyof typeof before>).some((key) => before[key] !== after[key])) {
      return this.waitForCloudCurrent(kind);
    }
    if (pending === "unsaved") return { kind: "cloud-blocked", reason: "unsaved-in-another-tab" };
    if (pending === "unknown") return { kind: "cloud-blocked", reason: "editing-in-another-tab" };
    return this.currentResult(kind);
  }

  /**
   * What the writing tab may hold that the cloud lacks, decided by `decidePendingEdits`. Its `"draft"`
   * verdict (no writer answer, Device Draft differs from the cloud document) is reported here as
   * `"unsaved"`, since this tab must not read the cloud as final either way. `"unknown"`: a live writer
   * stays silent and no draft shows its edits. `null`: the writer says it is clean, or no writer is present
   * and no draft differs.
   */
  private async pendingInAnotherTab(): Promise<"unsaved" | "unknown" | null> {
    const dependencies = this.dependencies;
    if (!dependencies) return null;
    const verdict = await decidePendingEdits({
      probeWriter: async () => (await dependencies.coordination.probeOtherWriter?.()) ?? NO_OTHER_WRITER,
      draftDiffers: async () => {
        const draft = await dependencies.drafts.load(this.deviceDraftKey);
        return draft !== null && !editorDocumentsEqual(draft.document, this.cloudDocument);
      },
    });
    // A lingering draft and the writer's own "unsaved" both mean this tab must not read the cloud as final.
    return verdict === "draft" ? "unsaved" : verdict;
  }

  /** What this tab tells another tab that asks whether it holds edits the cloud lacks; `null` is "cannot say". */
  private answerUnsavedQuery(): boolean | null {
    const { ownership, status, cloud } = this.projection;
    if (ownership.kind !== "writer" && ownership.kind !== "degraded") return null;
    if (status === "conflict") return true;
    if (status === "ready") return cloud.dirty;
    // A refresh or a handoff holds the session in "starting": it still knows it has edits, not that it has none.
    if (status === "starting" && this.hasBeenReady && cloud.dirty) return true;
    return null;
  }

  private cloudTerminalResult(): StudioOperationResult | null {
    if (this.projection.status === "closed") {
      return { kind: "cloud-blocked", reason: "closed" };
    }
    if (this.projection.status === "conflict") {
      return { kind: "cloud-blocked", reason: "unresolved-conflict" };
    }
    if (
      this.projection.ownership.kind !== "writer" &&
      this.projection.ownership.kind !== "degraded" &&
      this.projection.cloud.dirty
    ) {
      return { kind: "cloud-blocked", reason: "read-only" };
    }
    // What the server said (a rejection, a lost sign-in, a missing clip) answers a clean reader too: it cannot
    // save, so waiting for the state to change would park its barrier.
    switch (this.projection.cloud.state) {
      case "rejected":
        return {
          kind: "cloud-blocked",
          reason: "semantic-rejection",
          ...(this.projection.cloud.rejectionCode
            ? { code: this.projection.cloud.rejectionCode }
            : {}),
        };
      case "authentication-lost":
        return { kind: "cloud-blocked", reason: "authentication-lost" };
      case "missing":
        return { kind: "cloud-blocked", reason: "missing" };
      case "revision-conflict":
        return { kind: "cloud-blocked", reason: "revision-conflict" };
      default:
        return null;
    }
  }

  private settleCloudWaiters(): void {
    const terminal = this.cloudTerminalResult();
    const current =
      !this.projection.cloud.dirty && this.projection.cloud.state === "current";
    if (!terminal && !current) return;
    // Barriers waiting on another tab or on a head refresh have no other owner: a terminal event settles them
    // with the waiters.
    if (terminal) {
      for (const finish of [...this.confirmingBarriers]) finish(terminal);
    }
    this.cloudCommitOwedVersion = null;
    const waiters = this.cloudWaiters.splice(0);
    for (const waiter of waiters) {
      if (terminal) waiter.resolve(terminal);
      else if (this.projection.ownership.kind === "writer") waiter.resolve(this.currentResult(waiter.kind));
      else void this.confirmNoPendingElsewhere(waiter.kind).then(waiter.resolve);
    }
  }

  /** A boundary asks the cloud to hold the document as it is now: owe that version, then save. */
  private wakeCloudCheckpoint(): void {
    if (!this.dependencies?.cloud.save) return;
    this.cloudCommitOwedVersion = this.documentVersion;
    this.resumeCloudCheckpoint();
  }

  /** Transport recovery (back online, a merge after a conflict): continue the commit already owed now, without owing a newer version. */
  private resumeCloudCheckpoint(): void {
    const dependencies = this.dependencies;
    if (!dependencies?.cloud.save || this.cloudCommitOwedVersion === null) return;
    if (this.cloudRetryTimer !== null) {
      dependencies.runtime.clearTimeout(this.cloudRetryTimer);
      this.cloudRetryTimer = null;
    }
    if (this.cloudSaveRunning) {
      this.cloudWakeRequested = true;
      return;
    }
    void this.startCloudCheckpoint();
  }

  private async startCloudCheckpoint(): Promise<void> {
    const dependencies = this.dependencies;
    if (
      !dependencies?.cloud.save ||
      this.cloudSaveRunning ||
      // Every save answers a boundary. A retry or wake whose obligation was paid or dropped meanwhile
      // (an undo back to the saved version) must not carry later ordinary edits to the cloud.
      this.cloudCommitOwedVersion === null ||
      !this.projection.cloud.dirty ||
      (this.projection.status !== "ready" && !this.resetInProgress) ||
      (this.projection.ownership.kind !== "writer" &&
        this.projection.ownership.kind !== "degraded")
    ) {
      return;
    }
    const expectedSessionGeneration = this.sessionGeneration;
    // A retained retry envelope is only valid on the revision it was built against. Adopting a newer
    // head (a resume that merged another writer's change) makes it obsolete: save the merged document.
    const retained =
      this.cloudAttempt?.baseRevision === this.cloudRevision ? this.cloudAttempt : null;
    const attempt =
      retained ??
      ({
        baseRevision: this.cloudRevision,
        document: ownDocument(this.unified.doc.present),
        documentVersion: this.documentVersion,
        retryCount: 0,
      } satisfies CloudAttempt);
    this.cloudAttempt = attempt;
    this.cloudSaveRunning = true;
    this.projection = {
      ...this.projection,
      cloud: { ...this.projection.cloud, state: "saving", rejectionCode: null },
    };
    this.publish();

    if (this.draftWriteTimer !== null) {
      dependencies.runtime.clearTimeout(this.draftWriteTimer);
      this.draftWriteTimer = null;
    }
    await this.queueDeviceDraftCheckpoint();
    if (
      this.sessionGeneration !== expectedSessionGeneration ||
      this.projection.status === "closed"
    ) {
      this.cloudSaveRunning = false;
      return;
    }

    let outcome: StudioCloudSaveOutcome;
    if (!(dependencies.runtime.isOnline?.() ?? true)) {
      outcome = { kind: "transient", reason: "offline" };
    } else {
      try {
        outcome = await dependencies.cloud.save({
          baseRevision: attempt.baseRevision,
          document: ownDocument(attempt.document),
        });
      } catch {
        outcome = { kind: "transient", reason: "network" };
      }
    }
    if (this.sessionGeneration !== expectedSessionGeneration) {
      this.cloudSaveRunning = false;
      return;
    }
    await this.handleCloudOutcome(attempt, outcome);
    this.cloudSaveRunning = false;
    const wakeQueued = this.cloudWakeRequested;
    this.cloudWakeRequested = false;
    // Continue only while a commit is still owed and nothing stopped saving: a paid obligation leaves
    // later edits dirty on this device, and a blocked save waits for the person.
    if (
      this.cloudCommitOwedVersion === null ||
      !this.projection.cloud.dirty ||
      this.cloudTerminalResult() !== null
    ) {
      return;
    }
    // A boundary that arrived during this save skips the retry backoff, as it would have outside one.
    if (wakeQueued && this.cloudAttempt) {
      if (this.cloudRetryTimer !== null) {
        dependencies.runtime.clearTimeout(this.cloudRetryTimer);
        this.cloudRetryTimer = null;
      }
      void this.startCloudCheckpoint();
      return;
    }
    // The document changed while the owed commit was in flight: save the newer version.
    if (this.projection.cloud.state === "pending" && !this.cloudAttempt) {
      void this.startCloudCheckpoint();
    }
  }

  /** A save of `settledVersion` answered the boundary that asked for it, unless a newer one asked since or a waiter still wants the cloud current. */
  private payOwedCommit(settledVersion: number): void {
    if (
      this.cloudCommitOwedVersion !== null &&
      this.cloudCommitOwedVersion <= settledVersion &&
      this.cloudWaiters.length === 0
    ) {
      this.cloudCommitOwedVersion = null;
    }
  }

  private async handleCloudOutcome(
    attempt: CloudAttempt,
    outcome: StudioCloudSaveOutcome,
  ): Promise<void> {
    if (outcome.kind === "saved") {
      this.cloudAttempt = null;
      this.cloudRevision = outcome.revision;
      this.retireDerivedAssetsForAcknowledgedChange(
        this.cloudDocument,
        outcome.document,
      );
      this.cloudDocument = ownDocument(outcome.document);
      this.payOwedCommit(attempt.documentVersion);
      // Edits made while the save was in flight that end up equal to what it saved (an edit and its undo, or
      // the same value typed again) leave nothing the cloud lacks: compare content, not versions.
      const isCurrent =
        this.documentVersion === attempt.documentVersion ||
        editorDocumentsEqual(this.unified.doc.present, outcome.document);
      if (isCurrent) {
        this.unified = {
          ...this.unified,
          doc: { ...this.unified.doc, present: ownDocument(outcome.document) },
        };
        this.projection = {
          ...this.projection,
          cloud: {
            state: "current",
            revision: this.cloudRevision,
            dirty: false,
            rejectionCode: null,
          },
        };
        this.clearDegradedCommit();
        if ((await this.removeObsoleteDeviceDraft(this.unified.doc.present)) === "stale") return;
      } else {
        this.projection = {
          ...this.projection,
          cloud: {
            state: "pending",
            revision: this.cloudRevision,
            dirty: true,
            rejectionCode: null,
          },
        };
        // The working document was last recorded against the previous baseline (an undo back to it removed
        // the draft while this save was in flight): record it against the one just acknowledged. No cloud save.
        this.scheduleDeviceDraftWrite();
        // The save may have moved the cloud to a window the person has since left (an undo back to the
        // old window cleared the obligation while this save was in flight): that is boundary 4 again.
        this.commitWindowChange();
      }
      this.publish();
      this.settleCloudWaiters();
      return;
    }

    if (outcome.kind === "transient" && this.cloudCommitOwedVersion === null) {
      // The boundary this save answered is gone (an undo back to the saved version cleared it): nothing
      // to retry. Later edits stay dirty on this device until the next boundary.
      this.cloudAttempt = null;
      this.projection = {
        ...this.projection,
        cloud: {
          state: this.projection.cloud.dirty ? "pending" : "current",
          revision: this.cloudRevision,
          dirty: this.projection.cloud.dirty,
          rejectionCode: null,
        },
      };
      this.publish();
      return;
    }

    if (outcome.kind === "transient") {
      attempt.retryCount += 1;
      this.projection = {
        ...this.projection,
        cloud: {
          ...this.projection.cloud,
          state: outcome.reason === "offline" ? "offline" : "retrying",
          dirty: true,
          rejectionCode: null,
        },
      };
      this.publish();
      this.scheduleCloudRetry(attempt.retryCount - 1);
      return;
    }

    if (outcome.kind === "revision-conflict") {
      this.cloudAttempt = null;
      // The conflict is relative to the base this save carried. A resume during the save may already
      // have adopted the head it conflicted with; asking for a revision past that would never succeed.
      await this.refreshCloudHeadAndConverge({
        kind: "revision-conflict",
        minimumRevision:
          outcome.currentRevision === undefined
            ? attempt.baseRevision + 1
            : Math.max(attempt.baseRevision + 1, outcome.currentRevision),
      });
      return;
    }

    this.cloudAttempt = null;
    const newerDocumentExists = this.documentVersion !== attempt.documentVersion;
    if (outcome.kind === "rejected" && newerDocumentExists) {
      this.payOwedCommit(attempt.documentVersion);
      this.projection = {
        ...this.projection,
        cloud: {
          state: "pending",
          revision: this.cloudRevision,
          dirty: true,
          rejectionCode: null,
        },
      };
      this.publish();
      return;
    }
    this.projectTerminalCloudOutcome(outcome);
    this.publish();
    this.settleCloudWaiters();
  }

  /**
   * The one live cloud-head refresh (a save-conflict or resume refresh that loads and merges the head), if
   * any. Its projection (`starting`, a revision-conflict or retrying cloud state) is transient and says
   * nothing final, so a barrier that meets it waits for `ended`. A newer refresh, ownership loss and close
   * end the token (they supersede or kill the refresh: its result is discarded), so a fetch that never
   * settles cannot hold anyone.
   */
  private liveHeadRefresh: { ended: Promise<void>; end: () => void } | null = null;

  private endLiveHeadRefresh(): void {
    const live = this.liveHeadRefresh;
    this.liveHeadRefresh = null;
    live?.end();
  }

  /**
   * A head refresh belongs to the ownership state it started in: any ownership transition (take-over acquired,
   * ownership lost, close) calls this. A late result then fails `refreshIsCurrent` and publishes nothing, and
   * barriers waiting on the token are released to re-evaluate against the new state.
   */
  private invalidateHeadRefresh(): void {
    this.cloudRefreshGeneration += 1;
    this.endLiveHeadRefresh();
  }

  private headRefreshInFlight(): boolean {
    return this.liveHeadRefresh !== null;
  }

  private refreshCloudHeadAndConverge(
    request:
      | { kind: "resume" }
      | { kind: "revision-conflict"; minimumRevision: number },
  ): Promise<{
    revision: number;
    convergence: "current" | "merged" | "conflict";
  } | null> {
    this.endLiveHeadRefresh();
    let end!: () => void;
    const ended = new Promise<void>((resolve) => {
      end = resolve;
    });
    const token = { ended, end };
    this.liveHeadRefresh = token;
    return this.runCloudHeadRefresh(request).finally(() => {
      if (this.liveHeadRefresh === token) this.endLiveHeadRefresh();
    });
  }

  private async runCloudHeadRefresh(
    request:
      | { kind: "resume" }
      | { kind: "revision-conflict"; minimumRevision: number },
  ): Promise<{
    revision: number;
    convergence: "current" | "merged" | "conflict";
  } | null> {
    const dependencies = this.dependencies;
    if (!dependencies) return null;
    const expectedSessionGeneration = this.sessionGeneration;
    const expectedDocumentVersion = this.documentVersion;
    const refreshGeneration = ++this.cloudRefreshGeneration;
    const projectionBeforeRefresh = this.projection;
    const baselineRevision = this.cloudRevision;
    const refreshPolicy =
      request.kind === "resume"
        ? {
            minimumRevision: baselineRevision,
            enteringCloudState: this.projection.cloud.state,
          }
        : {
            minimumRevision: request.minimumRevision,
            enteringCloudState: "revision-conflict" as const,
          };
    this.projection = {
      ...this.projection,
      status: "starting",
      cloud: {
        ...this.projection.cloud,
        state: refreshPolicy.enteringCloudState,
        revision: this.cloudRevision,
        rejectionCode: null,
      },
    };
    this.publish();

    const refreshIsCurrent = () =>
      this.sessionGeneration === expectedSessionGeneration &&
      this.documentVersion === expectedDocumentVersion &&
      this.cloudRefreshGeneration === refreshGeneration;
    let head: { revision: number; document: EditorDocument } | null = null;
    let retryAttempt = 0;
    while (refreshIsCurrent()) {
      let error: unknown;
      if (!(dependencies.runtime.isOnline?.() ?? true)) {
        error = new Error("offline");
      } else {
        try {
          const candidate = await dependencies.cloud.loadHead();
          if (!refreshIsCurrent()) return null;
          const currentBaseline =
            candidate.revision === baselineRevision &&
            editorDocumentsEqual(candidate.document, this.cloudDocument);
          if (
            candidate.revision >= refreshPolicy.minimumRevision &&
            (candidate.revision > baselineRevision || currentBaseline)
          ) {
            head = candidate;
            break;
          }
          error = new Error(`stale cloud revision ${candidate.revision}`);
        } catch (loadError) {
          error = loadError;
        }
      }
      if (!refreshIsCurrent()) return null;
      this.diagnose("studio_cloud_refresh_retrying", "transient", error);
      this.projection = {
        ...this.projection,
        status: "starting",
        cloud: {
          ...this.projection.cloud,
          state: (dependencies.runtime.isOnline?.() ?? true)
            ? "retrying"
            : "offline",
          rejectionCode: null,
        },
      };
      this.publish();
      await this.waitForCloudRefreshRetry(retryAttempt);
      retryAttempt += 1;
    }
    if (!head || !refreshIsCurrent()) return null;
    if (
      head.revision === baselineRevision &&
      editorDocumentsEqual(head.document, this.cloudDocument)
    ) {
      // Ownership is not the refresh's to restore: a take-over that began while this refresh ran keeps its
      // "starting" and pending ownership, or the snapshot would offer a take-over that the session refuses.
      const takeOverState = this.takeOverActive()
        ? { status: this.projection.status, ownership: this.projection.ownership }
        : null;
      this.projection =
        request.kind === "revision-conflict"
          ? {
              // The conflicting save was overtaken by a head this session already holds: drop its
              // "saving" state so the save's tail rebuilds the commit on that head.
              ...projectionBeforeRefresh,
              status: "ready",
              cloud: {
                state: projectionBeforeRefresh.cloud.dirty ? "pending" : "current",
                revision: this.cloudRevision,
                dirty: projectionBeforeRefresh.cloud.dirty,
                rejectionCode: null,
              },
            }
          : { ...projectionBeforeRefresh, status: "ready" };
      if (takeOverState) this.projection = { ...this.projection, ...takeOverState };
      this.publish();
      if (request.kind === "revision-conflict") this.settleCloudWaiters();
      // A retry that fired while the refresh held the session in "starting" was refused, and an owed
      // commit would otherwise wait forever (an export kept pending). Continue it now.
      if (
        this.projection.cloud.dirty &&
        this.cloudRetryTimer === null &&
        !this.cloudSaveRunning
      ) {
        this.resumeCloudCheckpoint();
      }
      if (!this.projection.cloud.dirty) this.dropObsoleteDraft();
      return {
        revision: this.cloudRevision,
        convergence: "current",
      };
    }

    const deviceDocument = ownDocument(this.unified.doc.present);
    const merged = mergeEditorDocuments(
      this.cloudDocument,
      deviceDocument,
      head.document,
    );
    this.cloudRevision = head.revision;
    this.retireDerivedAssetsForAcknowledgedChange(
      this.cloudDocument,
      head.document,
    );
    this.cloudDocument = ownDocument(head.document);
    this.clearCloudTimers();

    if (merged.conflicts.length > 0) {
      this.pendingConflict = {
        deviceDocument,
        cloudDocument: this.cloudDocument,
      };
      this.projection = {
        ...this.projection,
        status: "conflict",
        recovery: { kind: "conflict", conflictPaths: merged.conflicts },
        cloud: {
          state: "revision-conflict",
          revision: this.cloudRevision,
          dirty: true,
          rejectionCode: null,
        },
      };
      this.publish();
      this.settleCloudWaiters();
      return { revision: this.cloudRevision, convergence: "conflict" };
    }

    this.pendingConflict = null;
    this.unified = createUnifiedEditorHistory(
      ownDocument(merged.document),
      ownSegments(this.unified.segments),
    );
    this.documentVersion += 1;
    const dirty = !editorDocumentsEqual(merged.document, this.cloudDocument);
    this.projection = {
      ...this.projection,
      status: "ready",
      recovery: {
        kind: dirty ? "merged" : "none",
        conflictPaths: [],
      },
      cloud: {
        state: dirty ? "pending" : "current",
        revision: this.cloudRevision,
        dirty,
        rejectionCode: null,
      },
    };
    if (dirty) this.scheduleDeviceDraftWrite();
    this.publish();
    this.settleCloudWaiters();
    // A boundary still owes the cloud a commit that the refresh interrupted: the merged document is
    // what it must now save. Inside a save, the save's own tail does it.
    if (dirty && this.cloudCommitOwedVersion !== null && !this.cloudSaveRunning) this.resumeCloudCheckpoint();
    // The cloud now holds exactly the working document (a save whose response was lost): its draft is obsolete.
    if (!dirty) this.dropObsoleteDraft();
    return {
      revision: this.cloudRevision,
      convergence: dirty ? "merged" : "current",
    };
  }

  private scheduleCloudRetry(attempt: number): void {
    const dependencies = this.dependencies;
    if (!dependencies || this.cloudRetryTimer !== null) return;
    const delayMs = this.retryDelayMs(attempt);
    this.cloudRetryTimer = dependencies.runtime.setTimeout(() => {
      this.cloudRetryTimer = null;
      void this.startCloudCheckpoint();
    }, delayMs);
  }

  private clearCloudTimers(): void {
    const dependencies = this.dependencies;
    if (!dependencies) return;
    this.cloudWakeRequested = false;
    if (this.cloudRetryTimer !== null) {
      dependencies.runtime.clearTimeout(this.cloudRetryTimer);
      this.cloudRetryTimer = null;
    }
    this.cloudRefreshRetryWake?.();
    this.resetRetryWake?.();
  }

  private projectTerminalCloudOutcome(
    outcome: StudioCloudTerminalOutcome,
    dirty = true,
  ): void {
    this.projection = {
      ...this.projection,
      cloud: {
        state: outcome.kind,
        revision: this.cloudRevision,
        dirty,
        rejectionCode: outcome.kind === "rejected" ? outcome.code : null,
        ...(outcome.kind === "rejected"
          ? {
              rejection: {
                message: outcome.message ?? null,
                details: outcome.details ?? null,
              },
            }
          : {}),
      },
    };
  }

  private retryDelayMs(attempt: number): number {
    const dependencies = this.dependencies;
    const base = Math.min(30_000, 1_000 * 2 ** Math.min(5, Math.max(0, attempt)));
    const jitter = 0.75 + (dependencies?.runtime.random?.() ?? Math.random()) * 0.5;
    return Math.min(30_000, Math.round(base * jitter));
  }

  private waitForCloudRefreshRetry(attempt: number): Promise<void> {
    const dependencies = this.dependencies;
    if (!dependencies) return Promise.resolve();
    return new Promise((resolve) => {
      let settled = false;
      const wake = () => {
        if (settled) return;
        settled = true;
        if (this.cloudRefreshRetryTimer !== null) {
          dependencies.runtime.clearTimeout(this.cloudRefreshRetryTimer);
          this.cloudRefreshRetryTimer = null;
        }
        this.cloudRefreshRetryWake = null;
        resolve();
      };
      this.cloudRefreshRetryWake = wake;
      this.cloudRefreshRetryTimer = dependencies.runtime.setTimeout(
        wake,
        this.retryDelayMs(attempt),
      );
    });
  }

  private waitForResetRetry(attempt: number): Promise<void> {
    const dependencies = this.dependencies;
    if (!dependencies) return Promise.resolve();
    return new Promise((resolve) => {
      let settled = false;
      const wake = () => {
        if (settled) return;
        settled = true;
        if (this.resetRetryTimer !== null) {
          dependencies.runtime.clearTimeout(this.resetRetryTimer);
          this.resetRetryTimer = null;
        }
        this.resetRetryWake = null;
        resolve();
      };
      this.resetRetryWake = wake;
      this.resetRetryTimer = dependencies.runtime.setTimeout(
        wake,
        this.retryDelayMs(attempt),
      );
    });
  }

  private async resetToOriginal(): Promise<StudioOperationResult> {
    const dependencies = this.dependencies;
    if (
      !dependencies?.cloud.reset ||
      this.resetInProgress ||
      this.projection.status !== "ready" ||
      (this.projection.ownership.kind !== "writer" &&
        this.projection.ownership.kind !== "degraded")
    ) {
      return { kind: "unavailable", reason: "invalid-state" };
    }
    this.resetInProgress = true;
    const expectedSessionGeneration = this.sessionGeneration;
    this.projection = { ...this.projection, status: "starting" };
    this.publish();

    const checkpoint = await this.waitForCloudCurrent("checkpoint");
    if (this.sessionGeneration !== expectedSessionGeneration) {
      this.resetInProgress = false;
      return { kind: "cloud-blocked", reason: "closed" };
    }
    if (checkpoint.kind !== "cloud-current") {
      this.resetInProgress = false;
      this.projection = { ...this.projection, status: "ready" };
      this.publish();
      return checkpoint;
    }

    let outcome: StudioCloudResetOutcome;
    let resetAttempt = 0;
    while (true) {
      if (this.sessionGeneration !== expectedSessionGeneration) {
        this.resetInProgress = false;
        return { kind: "cloud-blocked", reason: "closed" };
      }
      if (!(dependencies.runtime.isOnline?.() ?? true)) {
        outcome = { kind: "transient", reason: "offline" };
      } else {
        try {
          outcome = await dependencies.cloud.reset({
            baseRevision: checkpoint.revision,
          });
        } catch {
          outcome = { kind: "transient", reason: "network" };
        }
      }
      if (this.sessionGeneration !== expectedSessionGeneration) {
        this.resetInProgress = false;
        return { kind: "cloud-blocked", reason: "closed" };
      }
      if (outcome.kind !== "transient") break;
      this.projection = {
        ...this.projection,
        cloud: {
          ...this.projection.cloud,
          state: outcome.reason === "offline" ? "offline" : "retrying",
        },
      };
      this.publish();
      await this.waitForResetRetry(resetAttempt);
      resetAttempt += 1;
    }
    if (outcome.kind !== "reset") {
      this.resetInProgress = false;
      this.projection = { ...this.projection, status: "ready" };
      this.projectTerminalCloudOutcome(outcome, this.projection.cloud.dirty);
      this.publish();
      this.settleCloudWaiters();
      return (
        this.cloudTerminalResult() ?? {
          kind: "unavailable",
          reason: "invalid-state",
        }
      );
    }

    this.cloudRevision = outcome.revision;
    this.cloudDocument = ownDocument(outcome.document);
    this.unified = createUnifiedEditorHistory(
      ownDocument(outcome.document),
      ownSegments(this.seed.segments),
    );
    this.documentVersion += 1;
    this.clearCloudTimers();
    this.unsubscribeOnline?.();
    this.unsubscribeOnline = null;
    dependencies.coordination.close();
    this.projection = {
      ...this.projection,
      status: "closed",
      ownership: {
        kind: "reader",
        generation: this.projection.ownership.generation,
      },
      cloud: {
        state: "current",
        revision: this.cloudRevision,
        dirty: false,
        rejectionCode: null,
      },
    };
    this.resetInProgress = false;
    this.publish();
    this.settleCloudWaiters();
    this.invalidateHeadRefresh();
    return {
      kind: "reset-complete",
      revision: this.cloudRevision,
      document: this.cloudDocument,
      reloadRequired: true,
    };
  }

  private publish(): void {
    if (this.projection.status === "ready") this.hasBeenReady = true;
    if (this.playbackDocument !== this.unified.doc.present) {
      this.reconcilePlaybackAfterDocumentChange();
    }
    const preview = this.previewSnapshot();
    this.bindMediaToActiveAsset(preview);
    this.reconcileMediaAudio();
    const next = snapshotFor(
      this.unified,
      this.projection,
      preview,
      this.playback,
    );
    if (!snapshotsObservablyEqual(next, this.snapshot)) {
      this.snapshot = next;
      for (const listener of this.listeners) listener();
    }
    this.reconcileProxyPolling();
    this.reconcileLayoutEvidencePolling();
  }

  /** What a proxy for `document` must have been cut for (`documentWindowFingerprint`). */
  private fingerprintOf(document: Parameters<typeof documentWindowFingerprint>[0]): StudioDocumentWindowFingerprint {
    return documentWindowFingerprint(document, this.audioOnly);
  }

  private previewSnapshot(): StudioPreviewSnapshot {
    const document = this.unified.doc.present;
    const windowFingerprint = this.fingerprintOf(this.unified.doc.present);
    const proxy =
      this.retainedProxy && proxyCoversDocument(this.retainedProxy, document, this.audioOnly)
        ? this.retainedProxy
        : null;
    const activeAsset: StudioPreviewSnapshot["activeAsset"] = proxy
      ? { kind: "proxy", url: proxy.url, offsetSec: proxy.startSec }
      : this.sourceUrl
        ? { kind: "source", url: this.sourceUrl, offsetSec: 0 }
        : { kind: "unavailable", url: null, offsetSec: 0 };
    const retained = this.retainedLayoutEvidence;
    const evidenceIsCurrent = Boolean(
      retained && this.layoutEvidenceMatchesDocument(retained, document),
    );
    // A failure names no range: it stands until a new analysis replaces it.
    const layoutEvidence =
      retained &&
      (evidenceIsCurrent ||
        (isClipLayoutEvidenceFailure(retained) &&
          retained.sourceIdentity === this.layoutEvidenceSourceIdentity))
        ? retained
        : null;
    return deepFreeze({
      windowFingerprint,
      proxy,
      waveformPeaksUrl: proxy?.waveformPeaksUrl ?? null,
      layoutEvidence,
      // The state of the data, never of a clock: no evidence yet is pending, however long it takes.
      layoutEvidenceStatus: evidenceIsCurrent
        ? "available"
        : layoutEvidence && isClipLayoutEvidenceFailure(layoutEvidence)
          ? "failed"
          : this.layoutPreparing
            ? "pending"
            : "unprepared",
      layoutPreparing: this.layoutPreparing,
      activeAsset,
    });
  }

  private playbackMapFor(document: EditorDocument): EditedTimeMap {
    const endSec =
      document.clipEndSec > document.clipStartSec
        ? document.clipEndSec
        : document.clipStartSec;
    return buildStudioCutPlan(document.deletedRanges, {
      startSec: document.clipStartSec,
      endSec,
    }).map;
  }

  private compositeDurationFor(document: EditorDocument, map = this.playbackMap) {
    return map.editedDurationSec + insertedSceneTimeline(document).insertedDurationSec;
  }

  private currentMediaBinding(): StudioMediaBinding {
    return deepFreeze({
      sessionGeneration: this.sessionGeneration,
      mediaGeneration: this.mediaGeneration,
    });
  }

  private replacePlayback(
    patch: Partial<Omit<StudioPlaybackSnapshot, "mediaBinding">> & {
      mediaBinding?: StudioMediaBinding;
    },
  ): void {
    this.playback = deepFreeze({
      ...this.playback,
      ...patch,
    });
  }

  private seekPlayback(editedTimeSec: number): void {
    const wasPlayingInsertedScene = this.playback.state === "playing" && this.insertedSceneId !== null;
    this.clearInsertedScenePlayback();
    const bounded = Number.isFinite(editedTimeSec)
      ? Math.max(0, Math.min(this.compositeDurationFor(this.unified.doc.present), editedTimeSec))
      : 0;
    this.playbackSourceTimeSec = this.sourceAnchorForEditedTime(bounded);
    this.pendingCompositeSeekTimeSec = bounded;
    this.replacePlayback({ editedTimeSec: bounded });
    if (this.playback.state === "playing" && this.startInsertedSceneAt(bounded)) return;
    if (this.mediaAssetKey) {
      this.seekMedia();
      if (wasPlayingInsertedScene) {
        this.dependencies?.media?.command({ type: "play", binding: this.playback.mediaBinding });
      }
    }
  }

  private play(): void {
    if (this.playback.editedTimeSec >= this.playback.durationSec - 0.02) {
      this.seekPlayback(0);
    }
    this.replacePlayback({ state: "playing" });
    if (this.startInsertedSceneAt(this.playback.editedTimeSec)) return;
    if (this.mediaAssetKey) {
      this.dependencies?.media?.command({
        type: "play",
        binding: this.playback.mediaBinding,
      });
    }
  }

  private pause(): void {
    this.clearInsertedScenePlayback();
    this.replacePlayback({ state: "paused" });
    if (this.mediaAssetKey) {
      this.dependencies?.media?.command({
        type: "pause",
        binding: this.playback.mediaBinding,
      });
    }
  }

  private reconcilePlaybackAfterDocumentChange(): void {
    if (
      playbackInputFingerprint(this.playbackDocument) ===
      playbackInputFingerprint(this.unified.doc.present)
    ) {
      this.playbackDocument = this.unified.doc.present;
      return;
    }
    const map = this.playbackMapFor(this.unified.doc.present);
    const wasPlaying = this.playback.state === "playing";
    const wasPlayingInsertedScene = wasPlaying && this.insertedSceneId !== null;
    if (wasPlayingInsertedScene) this.clearInsertedScenePlayback();
    let pauseForEndRelocation = false;
    this.playbackDocument = this.unified.doc.present;
    const containing = map.segments.find(
      (segment) =>
        this.playbackSourceTimeSec >= segment.sourceStartSec &&
        this.playbackSourceTimeSec < segment.sourceEndSec,
    );
    if (containing) {
      this.playbackMap = map;
      this.replacePlayback({
        editedTimeSec: baseEditedToComposite(this.unified.doc.present, sourceToEdited(map, this.playbackSourceTimeSec)),
        durationSec: this.compositeDurationFor(this.unified.doc.present, map),
      });
    } else {
      const next = map.segments.find(
        (segment) => segment.sourceStartSec >= this.playbackSourceTimeSec,
      );
      this.playbackMap = map;
      if (next) {
        this.playbackSourceTimeSec = next.sourceStartSec;
        this.replacePlayback({
          editedTimeSec: baseEditedToComposite(this.unified.doc.present, next.editedStartSec),
          durationSec: this.compositeDurationFor(this.unified.doc.present, map),
        });
      } else if (map.segments.length > 0) {
        this.playbackSourceTimeSec = editedToSource(
          map,
          Math.max(0, map.editedDurationSec - 0.001),
        );
        this.replacePlayback({
          editedTimeSec: this.compositeDurationFor(this.unified.doc.present, map),
          durationSec: this.compositeDurationFor(this.unified.doc.present, map),
          state: "paused",
        });
        pauseForEndRelocation = wasPlaying;
      } else {
        this.playbackSourceTimeSec = map.clipStartSec;
        this.replacePlayback({
          editedTimeSec: 0,
          durationSec: 0,
          state: "paused",
        });
        pauseForEndRelocation = wasPlaying;
      }
    }
    if (this.mediaAssetKey) {
      if (pauseForEndRelocation) {
        this.dependencies?.media?.command({
          type: "pause",
          binding: this.playback.mediaBinding,
        });
      }
      this.seekMedia();
    }
    if (wasPlayingInsertedScene && !pauseForEndRelocation) this.play();
  }

  private async reloadPlayback(): Promise<StudioOperationResult> {
    const asset = this.previewSnapshot().activeAsset;
    const generation = ++this.playbackRefreshGeneration;
    const sessionGeneration = this.sessionGeneration;
    const mediaGeneration = this.mediaGeneration;
    const target = this.fingerprintOf(this.unified.doc.present);
    const current = () => {
      const selected = this.previewSnapshot().activeAsset;
      return this.projection.status === "ready" &&
        generation === this.playbackRefreshGeneration &&
        sessionGeneration === this.sessionGeneration &&
        mediaGeneration === this.mediaGeneration &&
        target === this.fingerprintOf(this.unified.doc.present) &&
        (asset.kind !== "proxy" || target === this.fingerprintOf(this.cloudDocument)) &&
        selected.kind === asset.kind && selected.url === asset.url;
    };
    const result = (outcome: "refreshed" | "failed" | "superseded"): StudioOperationResult => ({
      kind: "playback-reloaded", outcome,
    });
    if (!current()) return result("superseded");
    try {
      if (asset.kind === "proxy" && this.dependencies?.preview?.fetchProxyStatus) {
        const status = await this.dependencies.preview.fetchProxyStatus();
        if (!current()) return result("superseded");
        if (!status.previewUrl) return result("failed");
        this.retainedProxy = deepFreeze({
          url: status.previewUrl,
          startSec: status.previewStartSec,
          durationSec: status.previewDurationSec,
          waveformPeaksUrl: status.waveformPeaksUrl,
          windowFingerprint: target,
        });
      } else if (asset.kind === "source" && this.dependencies?.preview?.fetchSourceUrl) {
        const source = await this.dependencies.preview.fetchSourceUrl();
        if (!current()) return result("superseded");
        if (!source.url) return result("failed");
        this.sourceUrl = source.url;
      } else return result("failed");
    } catch {
      return result(current() ? "failed" : "superseded");
    }
    // Refresh only playback access. The document, history and source-time anchor stay owned by the session.
    this.mediaAssetKey = null;
    this.publish();
    return result("refreshed");
  }

  private bindMediaToActiveAsset(preview: StudioPreviewSnapshot): void {
    const media = this.dependencies?.media;
    if (!media || this.projection.status === "closed") return;
    if (!this.unsubscribeMedia) {
      this.unsubscribeMedia = media.subscribe((event) => this.onMediaEvent(event));
    }
    const asset = preview.activeAsset;
    const key = asset.url ? `${asset.kind}:${asset.url}:${asset.offsetSec}` : null;
    if (
      key === this.mediaAssetKey &&
      this.playback.mediaBinding.sessionGeneration === this.sessionGeneration
    ) {
      return;
    }
    this.mediaAssetKey = key;
    this.mediaOffsetSec = asset.offsetSec;
    this.mediaGeneration += 1;
    const binding = this.currentMediaBinding();
    this.replacePlayback({ mediaBinding: binding });
    if (!asset.url) {
      media.command({ type: "unload", binding });
      return;
    }
    media.command({
      type: "load",
      binding,
      url: asset.url,
      mediaTimeSec: this.playbackSourceTimeSec - asset.offsetSec,
      rate: this.playback.rate,
      playing: this.playback.state === "playing",
      ...this.sourceAudioCommand(),
    });
    this.mediaAudioFingerprint = this.sourceAudioFingerprint();
    this.armMedia();
  }

  /** Moves the active deck to the playhead's source second and parks the standby on the next cut. */
  private seekMedia(): void {
    this.dependencies?.media?.command({
      type: "seek",
      binding: this.playback.mediaBinding,
      mediaTimeSec: this.playbackSourceTimeSec - this.mediaOffsetSec,
    });
    this.armMedia();
  }

  /** Arms the standby deck from the playback map: the next cut after the playhead's source second, or none. */
  private armMedia(): void {
    if (!this.mediaAssetKey) return;
    const cut = nextRippleCut(this.playbackMap, this.playbackSourceTimeSec);
    this.dependencies?.media?.command({
      type: "arm",
      binding: this.playback.mediaBinding,
      target: cut
        ? {
            cutAtMediaTimeSec: cut.cutAtSourceSec - this.mediaOffsetSec,
            resumeAtMediaTimeSec: cut.resumeAtSourceSec - this.mediaOffsetSec,
          }
        : null,
    });
  }

  editedTimeAtMediaTime = (mediaTimeSec: number): number => {
    if (this.playback.state !== "playing" || this.insertedSceneId || !this.mediaAssetKey) {
      return this.playback.editedTimeSec;
    }
    const step = stepRipple(this.playbackMap, mediaTimeSec + this.mediaOffsetSec);
    if (step.atEnd) return this.playback.editedTimeSec;
    // The presented frame's time is the floor: the display clock only ever runs ahead of it, within the frame.
    return Math.max(
      this.playback.editedTimeSec,
      baseEditedToComposite(this.unified.doc.present, step.editedTime),
    );
  };

  private sourceAudioCommand(): { muted: boolean; volume: number } {
    const sourceAudio = this.unified.doc.present.studioEdits.sourceAudio;
    return {
      muted: sourceAudio.muted,
      volume:
        Math.max(0, Math.min(1, sourceAudio.volume / 100)) *
        this.sourceAudioEnvelope,
    };
  }

  private sourceAudioFingerprint(): string {
    const audio = this.sourceAudioCommand();
    return `${audio.muted}:${audio.volume}`;
  }

  private reconcileMediaAudio(): void {
    if (!this.mediaAssetKey) return;
    const fingerprint = this.sourceAudioFingerprint();
    if (fingerprint === this.mediaAudioFingerprint) return;
    this.mediaAudioFingerprint = fingerprint;
    this.dependencies?.media?.command({
      type: "set-audio",
      binding: this.playback.mediaBinding,
      ...this.sourceAudioCommand(),
    });
  }

  private releaseMedia(): void {
    this.clearInsertedScenePlayback();
    const media = this.dependencies?.media;
    if (media && this.mediaAssetKey) {
      media.command({ type: "pause", binding: this.playback.mediaBinding });
      media.command({ type: "unload", binding: this.playback.mediaBinding });
    }
    this.unsubscribeMedia?.();
    this.unsubscribeMedia = null;
    this.mediaAssetKey = null;
    this.mediaAudioFingerprint = null;
    this.replacePlayback({ state: "paused" });
  }

  private onMediaEvent(event: StudioMediaEvent): void {
    if (
      event.binding.sessionGeneration !== this.sessionGeneration ||
      event.binding.mediaGeneration !== this.mediaGeneration
    ) {
      return;
    }
    switch (event.type) {
      case "played":
        if (this.insertedSceneId) return;
        this.replacePlayback({ state: "playing" });
        break;
      case "paused":
        if (this.insertedSceneId) return;
        this.replacePlayback({ state: "paused" });
        break;
      case "ended":
        if (this.insertedSceneId) return;
        // The element reports "pause" just before "ended"; the end still parks the playhead.
        this.projectMediaTime(this.playbackMap.clipEndSec - this.mediaOffsetSec, true);
        return;
      case "seeked":
      case "time":
        this.projectMediaTime(event.mediaTimeSec);
        return;
      case "handoff":
        if (this.insertedSceneId) return;
        this.projectMediaTime(event.mediaTimeSec);
        // Park the freed deck on the cut after this segment (unless the hand-off ended playback or entered a Scene).
        if (!this.insertedSceneId && this.playback.state === "playing") this.armMedia();
        return;
    }
    this.publish();
  }

  private projectMediaTime(mediaTimeSec: number, ended = false): void {
    if (this.insertedSceneId) return;
    // A paused playhead stays where it was put; media acknowledgments never
    // move it. The video shows the frame covering that instant, which starts
    // at or before it, so projecting the frame's time back would move a seek
    // to a scene's first instant into the scene before it. Inside an inserted
    // Scene every instant shares one source anchor, and projecting it would
    // jump to the end of the insertion.
    if (this.playback.state === "paused" && !ended) {
      this.pendingCompositeSeekTimeSec = null;
      return;
    }
    // Cuts are crossed by the media adapter's deck hand-off, never by seeking here: a second inside a cut (a frame
    // presented just before the hand-off lands) already reads as the next kept segment's start.
    const step = stepRipple(this.playbackMap, mediaTimeSec + this.mediaOffsetSec);
    this.playbackSourceTimeSec = step.sourceTimeSec;
    const pendingComposite = this.pendingCompositeSeekTimeSec;
    this.pendingCompositeSeekTimeSec = null;
    if (pendingComposite === null && this.playback.state === "playing") {
      const previousBaseTime = compositeToBaseEdited(
        this.unified.doc.present,
        this.playback.editedTimeSec,
      );
      const crossedScene = insertedSceneTimeline(this.unified.doc.present).scenes.find(
        ({ baseAnchorSec }) =>
          baseAnchorSec > previousBaseTime + 0.0005 &&
          baseAnchorSec <= step.editedTime + 0.0005,
      );
      if (crossedScene && this.startInsertedSceneAt(crossedScene.scene.anchorSec)) {
        return;
      }
    }
    if (step.atEnd) {
      this.parkPlaybackAtEnd();
      this.publish();
      return;
    }
    this.replacePlayback({
      editedTimeSec: pendingComposite ?? baseEditedToComposite(this.unified.doc.present, step.editedTime),
    });
    this.publish();
  }

  private parkPlaybackAtEnd(): void {
    this.clearInsertedScenePlayback();
    const editedTimeSec = this.compositeDurationFor(this.unified.doc.present);
    this.playbackSourceTimeSec = this.sourceAnchorForEditedTime(editedTimeSec);
    this.replacePlayback({ editedTimeSec, state: "paused" });
    if (this.mediaAssetKey) {
      this.dependencies?.media?.command({
        type: "pause",
        binding: this.playback.mediaBinding,
      });
      this.seekMedia();
    }
  }

  private sourceAnchorForEditedTime(editedTimeSec: number): number {
    const baseTimeSec = compositeToBaseEdited(this.unified.doc.present, editedTimeSec);
    const baseDurationSec = this.playbackMap.editedDurationSec;
    const anchoredBaseTimeSec = baseDurationSec > 0 && baseTimeSec >= baseDurationSec
      ? Math.max(0, baseDurationSec - 0.001)
      : baseTimeSec;
    return editedToSource(this.playbackMap, anchoredBaseTimeSec);
  }

  private insertedSceneAt(editedTimeSec: number) {
    return insertedSceneTimeline(this.unified.doc.present).scenes.find(
      ({ scene }) =>
        editedTimeSec >= scene.anchorSec - 0.0005 &&
        editedTimeSec < scene.anchorSec + scene.durationSec - 0.0005,
    ) ?? null;
  }

  private startInsertedSceneAt(editedTimeSec: number): boolean {
    const dependencies = this.dependencies;
    const entry = this.insertedSceneAt(editedTimeSec);
    if (!dependencies || !entry || this.playback.state !== "playing") return false;
    this.clearInsertedScenePlayback();
    // The virtual Scene clock now owns the requested composite position.
    // A delayed source acknowledgment after it finishes must not restore it.
    this.pendingCompositeSeekTimeSec = null;
    const bounded = Math.max(entry.scene.anchorSec, editedTimeSec);
    this.insertedSceneId = entry.scene.id;
    this.insertedSceneTimerStartedAt = dependencies.runtime.now();
    this.insertedSceneTimerStartSec = bounded;
    this.playbackSourceTimeSec = this.sourceAnchorForEditedTime(bounded);
    this.replacePlayback({ editedTimeSec: bounded });
    if (this.mediaAssetKey) {
      dependencies.media?.command({ type: "pause", binding: this.playback.mediaBinding });
      this.seekMedia();
    }
    this.scheduleInsertedSceneTick();
    this.publish();
    return true;
  }

  private rebaseInsertedSceneTimer(): void {
    const dependencies = this.dependencies;
    if (!dependencies || !this.insertedSceneId) return;
    this.insertedSceneTimerStartSec = this.playback.editedTimeSec;
    this.insertedSceneTimerStartedAt = dependencies.runtime.now();
  }

  private scheduleInsertedSceneTick(): void {
    const dependencies = this.dependencies;
    if (!dependencies || !this.insertedSceneId) return;
    this.insertedSceneTimer = dependencies.runtime.setTimeout(() => {
      this.insertedSceneTimer = null;
      this.tickInsertedScene();
    }, 33);
  }

  private tickInsertedScene(): void {
    const dependencies = this.dependencies;
    const sceneId = this.insertedSceneId;
    if (!dependencies || !sceneId || this.playback.state !== "playing") return;
    const entry = insertedSceneTimeline(this.unified.doc.present).scenes.find(
      ({ scene }) => scene.id === sceneId,
    );
    if (!entry) {
      this.clearInsertedScenePlayback();
      return;
    }
    const elapsedSec = Math.max(0, dependencies.runtime.now() - this.insertedSceneTimerStartedAt) / 1_000;
    const nextTime = this.insertedSceneTimerStartSec + elapsedSec * this.playback.rate;
    const endTime = entry.scene.anchorSec + entry.scene.durationSec;
    if (nextTime < endTime - 0.0005) {
      this.replacePlayback({ editedTimeSec: nextTime });
      this.publish();
      this.scheduleInsertedSceneTick();
      return;
    }
    this.clearInsertedScenePlayback();
    this.replacePlayback({ editedTimeSec: endTime });
    this.playbackSourceTimeSec = this.sourceAnchorForEditedTime(endTime);
    if (this.startInsertedSceneAt(endTime)) return;
    if (endTime >= this.compositeDurationFor(this.unified.doc.present) - 0.0005) {
      this.parkPlaybackAtEnd();
      this.publish();
      return;
    }
    if (this.mediaAssetKey) {
      this.seekMedia();
      dependencies.media?.command({ type: "play", binding: this.playback.mediaBinding });
    }
    this.publish();
  }

  private clearInsertedScenePlayback(): void {
    if (this.insertedSceneTimer !== null && this.dependencies) {
      this.dependencies.runtime.clearTimeout(this.insertedSceneTimer);
    }
    this.insertedSceneTimer = null;
    this.insertedSceneId = null;
  }

  private retireDerivedAssetsForAcknowledgedChange(
    previous: EditorDocument,
    current: EditorDocument,
  ): void {
    if (
      this.fingerprintOf(previous) !== this.fingerprintOf(current) &&
      this.retainedProxy &&
      !proxyCoversDocument(this.retainedProxy, current, this.audioOnly)
    ) {
      this.retainedProxy = null;
    }
  }

  /** Whether the saved clip has no preview that covers it, and one can still be made. */
  private needsProxy(): boolean {
    const document = this.unified.doc.present;
    return (
      Boolean(this.dependencies?.preview?.fetchProxyStatus) &&
      !this.sourcePurged &&
      !(this.retainedProxy && proxyCoversDocument(this.retainedProxy, document, this.audioOnly)) &&
      this.fingerprintOf(document) === this.fingerprintOf(this.cloudDocument)
    );
  }

  private reconcileProxyPolling(): void {
    const dependencies = this.dependencies;
    const target = this.fingerprintOf(this.unified.doc.present);
    if (this.projection.status !== "ready" || !this.needsProxy()) {
      if (this.proxyPollTarget !== null) this.clearProxyPolling();
      return;
    }
    if (!dependencies) return;
    if (this.proxyPollTarget !== target) {
      this.clearProxyPolling();
      this.proxyPollTarget = target;
    }
    if (
      !dependencies?.preview?.fetchProxyStatus ||
      this.proxyPollTimer !== null ||
      this.proxyPollRunning ||
      this.proxyPollAttempts >= PREVIEW_POLL_MAX_ATTEMPTS + (this.layoutPreparing ? PREVIEW_POLL_SLOW_ATTEMPTS : 0)
    ) {
      return;
    }
    const fast = this.layoutPreparing && this.proxyPollAttempts < PREVIEW_POLL_MAX_ATTEMPTS;
    const delayMs = fast ? this.proxyPollDelayMs : PREVIEW_POLL_SLOW_MS;
    if (fast) {
      this.proxyPollDelayMs = Math.min(
        PREVIEW_POLL_MAX_MS,
        Math.round(delayMs * 1.7),
      );
    }
    const pollGeneration = this.proxyPollGeneration;
    this.proxyPollTimer = dependencies.runtime.setTimeout(() => {
      this.proxyPollTimer = null;
      void this.pollProxy(target, pollGeneration);
    }, delayMs);
  }

  /** One immediate read of proxy readiness when a render/export starts or settles, or the layout evidence arrives. */
  private requestProxyRead(): void {
    const dependencies = this.dependencies;
    if (!dependencies || !this.needsProxy()) return;
    const target = this.fingerprintOf(this.unified.doc.present);
    this.proxyPollDelayMs = PREVIEW_POLL_INITIAL_MS;
    this.proxyPollAttempts = 0;
    if (this.proxyPollRunning && this.proxyPollTarget === target) {
      this.proxyRefetchQueued = true;
      return;
    }
    if (this.proxyPollTimer !== null) {
      dependencies.runtime.clearTimeout(this.proxyPollTimer);
      this.proxyPollTimer = null;
    }
    if (this.proxyPollTarget !== target) {
      this.clearProxyPolling();
      this.proxyPollTarget = target;
    }
    void this.pollProxy(target, this.proxyPollGeneration);
  }

  private async pollProxy(
    target: StudioDocumentWindowFingerprint,
    pollGeneration: number,
  ): Promise<void> {
    const dependencies = this.dependencies;
    if (!dependencies?.preview?.fetchProxyStatus) return;
    const expectedSessionGeneration = this.sessionGeneration;
    this.proxyPollRunning = true;
    this.proxyPollAttempts += 1;
    let status: StudioProxyStatus | null = null;
    try {
      // The API client joins a read to one already running, so a read for an earlier window ends before this one starts.
      while (this.proxyRead) await this.proxyRead.catch(() => null);
      if (this.proxyPollGeneration !== pollGeneration || this.sessionGeneration !== expectedSessionGeneration) return;
      this.proxyRead = dependencies.preview.fetchProxyStatus();
      status = await this.proxyRead;
    } catch {
      // Readiness is eventually consistent; a later bounded poll may succeed.
    }
    this.proxyRead = null;
    if (
      this.proxyPollGeneration !== pollGeneration ||
      this.sessionGeneration !== expectedSessionGeneration ||
      this.proxyPollTarget !== target
    ) {
      return;
    }
    this.proxyPollRunning = false;
    const document = this.unified.doc.present;
    if (
      status?.previewUrl &&
      this.fingerprintOf(document) === target &&
      this.fingerprintOf(this.cloudDocument) === target
    ) {
      const candidate: StudioProxyDescriptor = deepFreeze({
        url: status.previewUrl,
        startSec: status.previewStartSec,
        durationSec: status.previewDurationSec,
        waveformPeaksUrl: status.waveformPeaksUrl,
        windowFingerprint: target,
      });
      if (proxyCoversDocument(candidate, document, this.audioOnly)) {
        this.retainedProxy = candidate;
        this.proxyRefetchQueued = false;
        this.publish();
        return;
      }
    }
    if (this.proxyRefetchQueued) {
      this.proxyRefetchQueued = false;
      void this.pollProxy(target, pollGeneration);
      return;
    }
    this.reconcileProxyPolling();
  }

  private clearProxyPolling(): void {
    if (this.proxyPollTimer !== null && this.dependencies) {
      this.dependencies.runtime.clearTimeout(this.proxyPollTimer);
    }
    this.proxyPollTimer = null;
    this.proxyPollTarget = null;
    this.proxyPollAttempts = 0;
    this.proxyPollDelayMs = PREVIEW_POLL_INITIAL_MS;
    this.proxyPollRunning = false;
    this.proxyRefetchQueued = false;
    this.proxyPollGeneration += 1;
  }

  private reconcileLayoutEvidencePolling(): void {
    const dependencies = this.dependencies;
    const document = this.unified.doc.present;
    // Evidence is source-time and survives every edit, so one poll serves the whole session: it runs while the clip
    // has none (a render may be queued behind others, or start later). It also says when a preparation starts, so it
    // goes on at the slow rate while the clip still needs its proxy. A purged source can bring neither, and an
    // audio-only one has no evidence to wait for.
    const target = LAYOUT_EVIDENCE_POLL_TARGET;
    const layoutEvidenceIsSettled = Boolean(
      this.retainedLayoutEvidence &&
        this.layoutEvidenceMatchesDocument(
          this.retainedLayoutEvidence,
          document,
        ),
    );
    const needsEvidence = !layoutEvidenceIsSettled && !this.sourcePurged && !this.audioOnly;
    const shouldPoll =
      Boolean(dependencies?.preview?.fetchLayout) &&
      this.projection.status === "ready" &&
      (needsEvidence || this.needsProxy());
    if (!shouldPoll) {
      if (this.layoutEvidencePollTarget !== null) {
        this.clearLayoutEvidencePolling();
      }
      return;
    }
    if (!dependencies) return;
    const nowMs = dependencies.runtime.now();
    if (this.layoutEvidencePollTarget !== target) {
      this.clearLayoutEvidencePolling();
      this.layoutEvidencePollTarget = target;
      this.layoutEvidencePollSlowAt = nowMs + LAYOUT_EVIDENCE_POLL_SLOW_AFTER_MS;
    }
    if (this.layoutEvidencePollTimer !== null || this.layoutEvidenceFetching) {
      return;
    }
    const slow = !needsEvidence || nowMs >= this.layoutEvidencePollSlowAt;
    const delayMs = slow
      ? LAYOUT_EVIDENCE_POLL_SLOW_MS
      : this.layoutEvidencePollDelayMs;
    if (!slow) {
      this.layoutEvidencePollDelayMs = Math.min(
        LAYOUT_EVIDENCE_POLL_MAX_MS,
        Math.round(delayMs * 1.7),
      );
    }
    this.layoutEvidencePollTimer = dependencies.runtime.setTimeout(() => {
      this.layoutEvidencePollTimer = null;
      // A read in flight reconciles when it ends.
      if (!this.layoutEvidenceFetching) void this.readLayoutEvidence();
    }, delayMs);
  }

  /** One read of the clip's layout evidence now, however the poll stands; a read already in flight is read again after. */
  private requestLayoutEvidenceRead(): void {
    if (!this.dependencies?.preview?.fetchLayout) return;
    if (this.layoutEvidenceFetching) {
      this.layoutEvidenceRefetchQueued = true;
      return;
    }
    void this.readLayoutEvidence();
  }

  private async readLayoutEvidence(): Promise<void> {
    const dependencies = this.dependencies;
    if (!dependencies?.preview?.fetchLayout) return;
    const expectedSessionGeneration = this.sessionGeneration;
    this.layoutEvidenceFetching = true;
    let outcome: ClipLayoutEvidenceOutcome | null = null;
    let preparing: boolean | null = null;
    try {
      ({ evidence: outcome, preparing } = await dependencies.preview.fetchLayout());
    } catch {
      // Readiness is eventually consistent; a later poll or settle may succeed.
    }
    if (this.sessionGeneration !== expectedSessionGeneration) return;
    this.layoutEvidenceFetching = false;
    let changed = this.adoptLayoutEvidence(outcome);
    // The server publishes the preview proxy with the evidence, while the render that needed them still runs.
    // Evidence also ends this poll, so a read that brings it may be the last sign that the proxy is ready.
    let proxyMayBeReady = changed;
    if (preparing !== null && preparing !== this.layoutPreparing) {
      this.layoutPreparing = preparing;
      changed = true;
      if (!preparing) proxyMayBeReady ||= this.layoutPreparingSeen;
      else {
        // A new preparation: the proxy poll starts over, even one that had stopped.
        if (this.proxyPollTimer !== null) dependencies.runtime.clearTimeout(this.proxyPollTimer);
        this.proxyPollTimer = null;
        this.proxyPollDelayMs = PREVIEW_POLL_INITIAL_MS;
        this.proxyPollAttempts = 0;
      }
    }
    if (preparing !== null) this.layoutPreparingSeen = preparing;
    if (changed) this.publish();
    if (proxyMayBeReady) this.requestProxyRead();
    if (this.layoutEvidenceRefetchQueued) {
      this.layoutEvidenceRefetchQueued = false;
      void this.readLayoutEvidence();
      return;
    }
    if (!changed) this.reconcileLayoutEvidencePolling();
  }

  /** Keeps what a read returned when it is evidence for this clip; true when the retained evidence changed. */
  private adoptLayoutEvidence(outcome: ClipLayoutEvidenceOutcome | null): boolean {
    if (!outcome) return false;
    const document = this.unified.doc.present;
    if (this.layoutEvidenceMatchesDocument(outcome, document)) {
      this.retainedLayoutEvidence = deepFreeze(structuredClone(outcome));
      return true;
    }
    // A failure is shown until evidence arrives, and never replaces evidence the clip already has: a later
    // export that could not analyse leaves the measured layouts as they were.
    const hasEvidence = Boolean(
      this.retainedLayoutEvidence &&
        this.layoutEvidenceMatchesDocument(this.retainedLayoutEvidence, document),
    );
    if (
      !hasEvidence &&
      isClipLayoutEvidenceFailure(outcome) &&
      outcome.sourceIdentity === this.layoutEvidenceSourceIdentity &&
      this.retainedLayoutEvidence?.analyzedAtISO !== outcome.analyzedAtISO
    ) {
      this.retainedLayoutEvidence = deepFreeze(structuredClone(outcome));
      return true;
    }
    return false;
  }

  private clearLayoutEvidencePolling(): void {
    if (this.layoutEvidencePollTimer !== null && this.dependencies) {
      this.dependencies.runtime.clearTimeout(this.layoutEvidencePollTimer);
    }
    this.layoutEvidencePollTimer = null;
    this.layoutEvidencePollTarget = null;
    this.layoutEvidencePollSlowAt = 0;
    this.layoutEvidencePollDelayMs = LAYOUT_EVIDENCE_POLL_INITIAL_MS;
  }

  /** Evidence measured for this source whose analysed range reaches the clip's window (never a failure). */
  private layoutEvidenceMatchesDocument(
    outcome: ClipLayoutEvidenceOutcome,
    document: EditorDocument,
  ): boolean {
    return (
      !isClipLayoutEvidenceFailure(outcome) &&
      (this.layoutEvidenceSourceIdentity === null ||
        outcome.sourceIdentity === this.layoutEvidenceSourceIdentity) &&
      layoutEvidenceCoverage(outcome, {
        startSec: document.clipStartSec,
        endSec: document.clipEndSec,
      }) !== "none"
    );
  }

  private clearDerivedPolling(): void {
    this.clearProxyPolling();
    this.clearLayoutEvidencePolling();
    this.layoutEvidenceFetching = false;
    this.layoutEvidenceRefetchQueued = false;
  }

  private get deviceDraftKey(): string {
    if (!this.identity) throw new Error("Device Draft identity is unavailable");
    return editorDraftKey(this.identity.userId, this.identity.projectId, this.identity.clipId);
  }

  private diagnose(message: string, outcome: string, error?: unknown): void {
    console.warn(
      JSON.stringify({
        level: "warn",
        message,
        projectId: this.identity?.projectId,
        clipId: this.identity?.clipId,
        sessionGeneration: this.sessionGeneration,
        documentVersion: this.documentVersion,
        cloudRevision: this.cloudRevision,
        ownershipGeneration: this.projection.ownership.generation,
        outcome,
        ...(error === undefined
          ? {}
          : { error: error instanceof Error ? error.message : String(error) }),
      }),
    );
  }

  private loseOwnership(): void {
    this.sessionGeneration += 1;
    this.clearCloudTimers();
    this.clearDegradedCommit();
    this.clearDerivedPolling();
    if (this.draftWriteTimer !== null && this.dependencies) {
      this.dependencies.runtime.clearTimeout(this.draftWriteTimer);
      this.draftWriteTimer = null;
    }
    // The refresh in flight (if any) is dead now; barriers waiting on it re-evaluate as a reader.
    this.invalidateHeadRefresh();
    if (this.projection.status === "closed") return;
    const cloud = this.projection.cloud;
    this.projection = {
      ...this.projection,
      status: "ready",
      ownership: {
        kind: "reader",
        generation: this.projection.ownership.generation,
      },
      // A reader saves nothing, so a clean tab's save or refresh in progress (retrying, offline) ended with its
      // ownership: left as it was, every barrier on the reader would wait for a save that never comes.
      cloud:
        !cloud.dirty && TRANSIENT_CLOUD_STATES.has(cloud.state)
          ? { ...cloud, state: "current", rejectionCode: null }
          : cloud,
    };
    this.publish();
    this.settleCloudWaiters();
  }

  private ownsGeneration(generation: number): boolean {
    return (
      this.projection.ownership.generation === generation &&
      (this.projection.ownership.kind === "writer" ||
        this.projection.ownership.kind === "degraded")
    );
  }

  private async initialize(): Promise<void> {
    const dependencies = this.dependencies;
    if (!dependencies) return;
    const expectedSessionGeneration = this.sessionGeneration;
    this.unsubscribeOnline = dependencies.runtime.subscribeOnline?.((online) => {
      if (!online) {
        if (this.projection.cloud.dirty) {
          this.projection = {
            ...this.projection,
            cloud: { ...this.projection.cloud, state: "offline" },
          };
          this.publish();
        }
        return;
      }
      this.cloudRefreshRetryWake?.();
      this.resetRetryWake?.();
      if (!this.projection.cloud.dirty) return;
      if (this.cloudCommitOwedVersion !== null) {
        if (
          this.projection.cloud.state === "offline" ||
          this.projection.cloud.state === "retrying"
        ) {
          this.resumeCloudCheckpoint();
        }
      } else if (this.projection.cloud.state === "offline") {
        // Back online with edits no boundary has asked to save: they wait on this device.
        this.projection = {
          ...this.projection,
          cloud: { ...this.projection.cloud, state: "pending" },
        };
        this.publish();
      }
    }) ?? null;
    const participant: StudioCoordinationParticipant = {
      isCloudDirty: () => this.answerUnsavedQuery(),
      onTakeoverRequested: async () => {
        const priorOwnership = this.projection.ownership;
        if (priorOwnership.kind !== "writer" && priorOwnership.kind !== "degraded") {
          return "unavailable";
        }
        this.projection = { ...this.projection, status: "starting" };
        this.publish();
        if (this.draftWriteTimer !== null) {
          dependencies.runtime.clearTimeout(this.draftWriteTimer);
          this.draftWriteTimer = null;
        }
        const outcome = await this.queueDeviceDraftCheckpoint();
        if (outcome === "checkpointed") return "checkpointed";
        this.diagnose("studio_handoff_checkpoint_failed", outcome);
        if (this.projection.ownership.kind !== "reader") {
          this.projection = {
            ...this.projection,
            status: "ready",
            ownership: priorOwnership,
          };
          this.publish();
        }
        return "unavailable";
      },
      onOwnershipLost: () => this.loseOwnership(),
    };

    const [draftResult, ownership] = await Promise.all([
      dependencies.drafts.load(this.deviceDraftKey).then<
        DraftLoadResult,
        DraftLoadResult
      >(
        (draft) => ({ kind: "loaded", draft }),
        (error: unknown) => ({
          kind: "failed",
          draft: null,
          error: error instanceof Error ? error.message : String(error),
        }),
      ),
      dependencies.coordination.start(participant).catch((error: unknown) => {
        this.diagnose("studio_coordination_start_failed", "degraded", error);
        return {
          kind: "degraded" as const,
          generation: Math.max(1, dependencies.runtime.now()),
        };
      }),
    ]);
    if (this.sessionGeneration !== expectedSessionGeneration) return;
    this.projection = {
      ...this.projection,
      ownership: { kind: "pending", generation: ownership.generation },
    };
    if (ownership.kind === "reader") {
      this.deviceDraftAvailable = draftResult.kind === "loaded";
      this.projection = {
        ...this.projection,
        ownership,
      };
      if (draftResult.kind === "failed") {
        this.diagnose("studio_device_draft_load_failed", "degraded", draftResult.error);
      }
      this.projection = {
        status: "ready",
        recovery: { kind: "none", conflictPaths: [] },
        durability: this.deviceDraftAvailable
          ? { device: "durable", protectsNavigation: false }
          : { device: "degraded", protectsNavigation: true },
        ownership,
        cloud: {
          state: "current",
          revision: this.cloudRevision,
          dirty: false,
          rejectionCode: null,
        },
      };
      this.publish();
      return;
    }
    if (ownership.kind === "degraded") {
      this.diagnose("studio_coordination_degraded", "degraded");
    }
    const projection = await this.reconcileOwnedDraft({
      draftResult,
      cloudDocument: this.seed.document,
      cloudRevision: this.seed.cloudRevision ?? 0,
      ownershipKind: ownership.kind,
      ownershipGeneration: ownership.generation,
      expectedSessionGeneration,
    });
    if (!projection || this.sessionGeneration !== expectedSessionGeneration) return;
    this.projection = projection;
    this.publish();
  }

  private async reconcileOwnedDraft(input: {
    draftResult: DraftLoadResult;
    cloudDocument: EditorDocument;
    cloudRevision: number;
    ownershipKind: "writer" | "degraded";
    ownershipGeneration: number;
    expectedSessionGeneration: number;
  }): Promise<SessionProjection | null> {
    let ownershipGeneration = input.ownershipGeneration;
    if (
      input.draftResult.kind === "loaded" &&
      input.draftResult.draft &&
      input.draftResult.draft.writerId !== this.writerId
    ) {
      ownershipGeneration = Math.max(
        ownershipGeneration,
        input.draftResult.draft.ownershipGeneration + 1,
      );
    }

    this.deviceDraftAvailable = input.draftResult.kind === "loaded";
    if (input.draftResult.kind === "failed") {
      this.diagnose(
        "studio_device_draft_load_failed",
        "degraded",
        input.draftResult.error,
      );
    } else if (input.draftResult.draft) {
      const fence = await this.fenceLoadedDraft(
        input.draftResult.draft,
        ownershipGeneration,
      );
      if (this.sessionGeneration !== input.expectedSessionGeneration) return null;
      if (fence === "stale") {
        this.projection = {
          ...this.projection,
          ownership: { kind: "pending", generation: ownershipGeneration },
        };
        this.diagnose("studio_device_draft_fence_rejected", "stale");
        this.dependencies?.coordination.relinquish?.();
        this.loseOwnership();
        return null;
      }
      if (fence === "unavailable") {
        this.deviceDraftAvailable = false;
        this.diagnose("studio_device_draft_fence_failed", "degraded");
      }
    }

    let status: SessionProjection["status"] = "ready";
    let recovery: SessionProjection["recovery"] = {
      kind: "none",
      conflictPaths: [],
    };
    let document = input.cloudDocument;
    this.pendingConflict = null;
    if (input.draftResult.kind === "loaded") {
      const decision = decideDraftRecovery(
        input.draftResult.draft,
        input.cloudDocument,
        input.cloudRevision,
      );
      if (decision.kind === "recover") {
        document = decision.document;
        recovery = {
          kind: decision.merged ? "merged" : "recovered",
          conflictPaths: [],
        };
      } else if (decision.kind === "conflict") {
        this.pendingConflict = {
          deviceDocument: ownDocument(decision.document),
          cloudDocument: ownDocument(input.cloudDocument),
        };
        status = "conflict";
        recovery = { kind: "conflict", conflictPaths: decision.paths };
      }
    }
    this.unified = createUnifiedEditorHistory(
      ownDocument(document),
      ownSegments(this.seed.segments),
    );
    return {
      status,
      recovery,
      durability: this.deviceDraftAvailable
        ? { device: "durable", protectsNavigation: false }
        : { device: "degraded", protectsNavigation: true },
      ownership: {
        kind: input.ownershipKind,
        generation: ownershipGeneration,
      },
      cloud: editorDocumentsEqual(document, input.cloudDocument)
        ? {
            state: "current",
            revision: input.cloudRevision,
            dirty: false,
            rejectionCode: null,
          }
        : {
            state: this.dependencies?.runtime.isOnline?.() === false
              ? "offline"
              : "pending",
            revision: input.cloudRevision,
            dirty: true,
            rejectionCode: null,
          },
    };
  }

  private async takeOver(): Promise<StudioOperationResult> {
    if (this.takeOverActive()) return { kind: "unavailable", reason: "invalid-state" };
    const generation = this.sessionGeneration;
    this.takeOverGeneration = generation;
    try {
      return await this.runTakeOver();
    } finally {
      if (this.takeOverGeneration === generation) this.takeOverGeneration = null;
    }
  }

  private async runTakeOver(): Promise<StudioOperationResult> {
    const dependencies = this.dependencies;
    if (!dependencies || this.projection.ownership.kind !== "reader") {
      return { kind: "unavailable", reason: "invalid-state" };
    }
    const expectedSessionGeneration = this.sessionGeneration;
    this.projection = {
      ...this.projection,
      status: "starting",
      ownership: {
        kind: "pending",
        generation: this.projection.ownership.generation,
      },
    };
    this.publish();
    const acquired = await dependencies.coordination.takeOver(2_000);
    if (this.sessionGeneration !== expectedSessionGeneration) {
      return { kind: "unavailable", reason: "invalid-state" };
    }
    if (acquired.kind === "failed") {
      this.diagnose("studio_takeover_failed", "unavailable");
      this.projection = {
        ...this.projection,
        status: "ready",
        ownership: {
          kind: "reader",
          generation: this.projection.ownership.generation,
        },
      };
      this.publish();
      return { kind: "unavailable", reason: "invalid-state" };
    }
    // Ownership changed: a resume or conflict refresh started as a reader is dead, and so are the barriers
    // waiting on it (they re-evaluate against this state, then against the reconciled one).
    this.invalidateHeadRefresh();
    // Stay in "starting" through acquisition and reconciliation, even when a refresh that began before the
    // take-over restored "ready" while coordination was awaited.
    this.projection = {
      ...this.projection,
      status: "starting",
      ownership: { kind: "pending", generation: acquired.generation },
    };
    this.publish();

    let readDeadline: number | null = null;
    const readTimedOut = new Promise<null>((resolve) => {
      readDeadline = dependencies.runtime.setTimeout(() => resolve(null), TAKEOVER_READ_TIMEOUT_MS);
    });
    const reads = await Promise.race([Promise.all([
      dependencies.cloud.loadHead().then(
        (head) => ({ kind: "loaded" as const, head }),
        (error: unknown) => ({
          kind: "failed" as const,
          head: null,
          error: error instanceof Error ? error.message : String(error),
        }),
      ),
      dependencies.drafts.load(this.deviceDraftKey).then<
        DraftLoadResult,
        DraftLoadResult
      >(
        (draft) => ({ kind: "loaded", draft }),
        (error: unknown) => ({
          kind: "failed",
          draft: null,
          error: error instanceof Error ? error.message : String(error),
        }),
      ),
    ]), readTimedOut]);
    if (readDeadline !== null) dependencies.runtime.clearTimeout(readDeadline);
    if (this.sessionGeneration !== expectedSessionGeneration) {
      return { kind: "unavailable", reason: "invalid-state" };
    }
    if (!reads) {
      // A read that never answers must not hold the tab in "starting": give the lock back and stay a reader,
      // so the take-over can be tried again. A late answer finds a new session generation and changes nothing.
      this.diagnose("studio_takeover_read_timed_out", "unavailable");
      dependencies.coordination.relinquish?.();
      this.loseOwnership();
      return { kind: "unavailable", reason: "invalid-state" };
    }
    const [cloudResult, draftResult] = reads;
    if (cloudResult.kind === "failed") {
      this.projection = {
        ...this.projection,
        ownership: { kind: "pending", generation: acquired.generation },
      };
      this.diagnose(
        "studio_takeover_cloud_refresh_failed",
        "unavailable",
        cloudResult.error,
      );
      dependencies.coordination.relinquish?.();
      this.loseOwnership();
      return { kind: "unavailable", reason: "invalid-state" };
    }
    if (
      cloudResult.head.revision < this.cloudRevision ||
      (cloudResult.head.revision === this.cloudRevision &&
        !editorDocumentsEqual(cloudResult.head.document, this.cloudDocument))
    ) {
      this.diagnose("studio_takeover_cloud_refresh_stale", "unavailable");
      dependencies.coordination.relinquish?.();
      this.loseOwnership();
      return { kind: "unavailable", reason: "invalid-state" };
    }

    this.retireDerivedAssetsForAcknowledgedChange(
      this.cloudDocument,
      cloudResult.head.document,
    );
    this.cloudDocument = ownDocument(cloudResult.head.document);
    this.cloudRevision = cloudResult.head.revision;
    const projection = await this.reconcileOwnedDraft({
      draftResult,
      cloudDocument: this.cloudDocument,
      cloudRevision: this.cloudRevision,
      ownershipKind: "writer",
      ownershipGeneration: acquired.generation,
      expectedSessionGeneration,
    });
    if (!projection || this.sessionGeneration !== expectedSessionGeneration) {
      return { kind: "unavailable", reason: "invalid-state" };
    }
    // Local invariant: no refresh admitted at any point of the transition survives the final installation.
    this.invalidateHeadRefresh();
    this.projection = projection;
    this.publish();
    // The reconciled projection can be an unresolved conflict (terminal for a barrier that is waiting).
    this.settleCloudWaiters();
    return {
      kind: "ownership-acquired",
      forced: acquired.forced,
      cloudRevision: this.cloudRevision,
      cloudDocument: this.cloudDocument,
    };
  }

  /**
   * The cloud holds the working document, so a Device Draft that differs from its base is obsolete, and other
   * tabs read that difference as unsaved work. Through the draft queue, fire and forget: it compares the
   * document with the cloud when it runs (removing with ownership fencing when equal, rewriting a draft that
   * covers edits made meanwhile), and no barrier ever waits on the draft store.
   */
  private dropObsoleteDraft(): void {
    if (
      !this.dependencies ||
      !this.deviceDraftAvailable ||
      (this.projection.ownership.kind !== "writer" && this.projection.ownership.kind !== "degraded")
    ) {
      return;
    }
    void this.queueDeviceDraftCheckpoint();
  }

  /**
   * The one rule for calling the Device Draft gone after a removal resolves: this tab still owns the
   * generation, the working document is still the one that authorized the removal, and that document still
   * equals the cloud's (content, not identity: an acknowledgement can move the cloud baseline under the same
   * document object, which makes it differ from the cloud again and owes a new draft). Otherwise durability
   * stays as it is, because the draft write queued for the newer state declares it when it lands. A session
   * whose draft store has failed (`deviceDraftAvailable` false) never declares it.
   */
  private declareDraftRemoved(generation: number, authorizing: EditorDocument): void {
    if (
      // A store that failed a write stays unusable for this session: a removal that happened to succeed says
      // nothing about edits made later, which no draft will hold.
      !this.deviceDraftAvailable ||
      !this.ownsGeneration(generation) ||
      this.unified.doc.present !== authorizing ||
      !editorDocumentsEqual(authorizing, this.cloudDocument)
    ) {
      return;
    }
    this.projection = {
      ...this.projection,
      durability: { device: "durable", protectsNavigation: false },
    };
  }

  /**
   * Removes the Device Draft because `authorizing`, the working document, has become the cloud's. Pass `null`
   * when the caller is about to replace the working document with the cloud's itself (choosing the cloud
   * version in a conflict) and will declare durability once it has.
   */
  private async removeObsoleteDeviceDraft(authorizing: EditorDocument | null): Promise<DraftRemovalOutcome> {
    const dependencies = this.dependencies;
    const generation = this.projection.ownership.generation;
    if (!dependencies || generation === null) {
      this.projection = {
        ...this.projection,
        durability: { device: "durable", protectsNavigation: false },
      };
      return "removed";
    }
    try {
      const outcome = await dependencies.drafts.remove(
        this.deviceDraftKey,
        generation,
      );
      if (outcome === "stale") {
        this.diagnose("studio_cloud_current_draft_remove_rejected", "stale");
        dependencies.coordination.relinquish?.();
        this.loseOwnership();
        return "stale";
      }
      if (authorizing) this.declareDraftRemoved(generation, authorizing);
      return "removed";
    } catch (error) {
      this.deviceDraftAvailable = false;
      this.projection = {
        ...this.projection,
        durability: { device: "degraded", protectsNavigation: true },
      };
      this.diagnose(
        "studio_cloud_current_draft_remove_failed",
        "degraded",
        error,
      );
      // Edits made while the removal was pending have no draft now and no boundary owes them a commit.
      if (this.projection.cloud.dirty) this.armDegradedCommit();
      return "unavailable";
    }
  }

  private scheduleDeviceDraftWrite(): void {
    const dependencies = this.dependencies;
    if (!dependencies) return;
    if (!this.deviceDraftAvailable) {
      // No draft can hold these edits (a conflict resolved to this device, a merge left them dirty):
      // the degraded-draft commit protects them instead.
      if (this.projection.cloud.dirty) this.armDegradedCommit();
      return;
    }
    if (this.draftWriteTimer !== null) {
      dependencies.runtime.clearTimeout(this.draftWriteTimer);
    }
    this.projection = {
      ...this.projection,
      durability: { device: "pending", protectsNavigation: true },
    };
    this.draftWriteTimer = dependencies.runtime.setTimeout(() => {
      this.draftWriteTimer = null;
      this.queueDeviceDraftCheckpoint();
    }, LOCAL_DRAFT_WRITE_DEBOUNCE_MS);
  }

  private queueDeviceDraftCheckpoint(): Promise<DeviceDraftCheckpointOutcome> {
    this.draftWriteChain = this.draftWriteChain
      .catch((error: unknown) => {
        this.diagnose("studio_device_draft_queue_failed", "unavailable", error);
        return "unavailable" as const;
      })
      .then(() => this.checkpointDeviceDraft());
    return this.draftWriteChain;
  }

  private async checkpointDeviceDraft(): Promise<DeviceDraftCheckpointOutcome> {
    const dependencies = this.dependencies;
    const generation = this.projection.ownership.generation;
    if (!dependencies || generation === null) return "unavailable";
    const document = this.unified.doc.present;
    if (!this.deviceDraftAvailable) {
      return editorDocumentsEqual(document, this.cloudDocument)
        ? "checkpointed"
        : "unavailable";
    }
    const key = this.deviceDraftKey;
    try {
      if (editorDocumentsEqual(document, this.cloudDocument)) {
        const outcome = await dependencies.drafts.remove(key, generation);
        if (!this.ownsGeneration(generation)) return "stale";
        if (outcome === "stale") {
          this.diagnose("studio_device_draft_remove_rejected", "stale");
          dependencies.coordination.relinquish?.();
          this.loseOwnership();
          return "stale";
        } else {
          this.declareDraftRemoved(generation, document);
        }
        this.publish();
        return "checkpointed";
      }
      if (!this.identity) return "unavailable";
      const outcome = await dependencies.drafts.write({
        formatVersion: 1,
        key,
        userId: this.identity.userId,
        projectId: this.identity.projectId,
        clipId: this.identity.clipId,
        baseRevision: this.cloudRevision,
        baseDocument: ownDocument(this.cloudDocument),
        document: ownDocument(document),
        updatedAt: dependencies.runtime.now(),
        writerId: this.writerId,
        ownershipGeneration: generation,
      });
      if (!this.ownsGeneration(generation)) return "stale";
      if (outcome === "stale") {
        this.diagnose("studio_device_draft_write_rejected", "stale");
        dependencies.coordination.relinquish?.();
        this.loseOwnership();
        return "stale";
      } else if (this.unified.doc.present === document) {
        this.projection = {
          ...this.projection,
          durability: { device: "durable", protectsNavigation: false },
        };
      }
    } catch (error) {
      this.deviceDraftAvailable = false;
      this.projection = {
        ...this.projection,
        durability: { device: "degraded", protectsNavigation: true },
      };
      this.diagnose("studio_device_draft_checkpoint_failed", "degraded", error);
      // The edits so far exist only in memory now.
      if (this.projection.cloud.dirty) this.armDegradedCommit();
      this.publish();
      return "unavailable";
    }
    this.publish();
    return "checkpointed";
  }

  private async fenceLoadedDraft(
    draft: StudioDraftRecord,
    ownershipGeneration: number,
  ): Promise<DraftFenceOutcome> {
    const dependencies = this.dependencies;
    if (!dependencies) return "unavailable";
    if (
      draft.ownershipGeneration === ownershipGeneration &&
      draft.writerId === this.writerId
    ) {
      return "fenced";
    }
    try {
      const outcome = await dependencies.drafts.write({
        ...draft,
        formatVersion: 1,
        ownershipGeneration,
        writerId: this.writerId,
        updatedAt: dependencies.runtime.now(),
      });
      return outcome === "written" ? "fenced" : "stale";
    } catch (error) {
      this.diagnose("studio_device_draft_fence_write_failed", "unavailable", error);
      return "unavailable";
    }
  }
}

export function createStudioEditingSession(
  seed: StudioSessionSeed,
  dependencies?: StudioSessionDependencies,
  options?: StudioSessionOptions,
): StudioEditingSession {
  const implementation = new StudioEditingSessionImplementation(
    seed,
    dependencies,
    options,
  );
  const session: StudioEditingSession = {
    getSnapshot: implementation.getSnapshot,
    subscribe: implementation.subscribe,
    dispatch: implementation.dispatch,
    latestHistoryStep: implementation.latestHistoryStep,
    perform: implementation.perform,
    editedTimeAtMediaTime: implementation.editedTimeAtMediaTime,
  };
  return session;
}
