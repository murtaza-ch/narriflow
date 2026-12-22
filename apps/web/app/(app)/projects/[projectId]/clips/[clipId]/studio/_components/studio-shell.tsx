"use client";

import React, {
  createContext,
  memo,
  useContext,
  useState,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useMemo,
  useSyncExternalStore,
} from "react";
import { useRouter } from "next/navigation";
import { Box, Button, Flex, Heading, Stack, Text } from "@chakra-ui/react";
import { Monitor } from "lucide-react";
import { useConfirm } from "@narriflow/ui/components/confirm-dialog";
import { toaster } from "@narriflow/ui/components/toaster";
import { useAuth } from "@clerk/nextjs";
import type { StudioBootstrap } from "@narriflow/api-client/studio";
import { type CompositionCaptionVisualLayer } from "@narriflow/composition-plan";
import { layoutTrackEqual, type LayoutTrack } from "./layout/layout-menu-model";
import { removeAnimationBlock } from "./animation-commands";
import { removeSelectedTransition, selectionAfterPlanChange } from "./transition-commands";
import { showTransitionsPanelTab } from "./transitions-panel-tab";
import { plainDataEqual, useReportedState } from "./reported-state";
import {
  getEffectiveClipTiming,
  editedToSource,
  deletedRangesEqual,
  editorDocumentsEqual,
  normalizeDeletedRanges,
  buildTranscriptSliceForWindow,
  mergeCorrectedWordsIntoWindow,
  type TranscriptUtterance,
  type CaptionEmphasisOverride,
  type CaptionEmojiRef,
  type CaptionPreset,
  type CaptionAnimation,
  type LogoCenter,
  type LogoPosition,
  type StudioEdits,
  type EditorDocument,
  type EditedTimeMap,
  type SourceRange,
  type ClipWindow,
  type ClipLayoutEvidenceOutcome,
  type BrollCue,
  type SceneBlock,
  type SceneContent,
	type SceneMotion,
  type SceneTemplateDefinition,
  type CensorSegment,
  type WorkspaceCensorWords,
  type AutoCensorAnalyticsInput,
  type BrandAudioSnapshot,
  type ClipExportResolution,
} from "@narriflow/validators";
import { deliveredResolutionNotice } from "@/lib/export-4k";
import { TopBar, displayedSaveState } from "./top-bar";
import { anotherTabCopy, checkpointCloudWithin, saveToastFor, type CloudCheckpoint } from "./checkpoint-cloud";
import { missingMediaToast, removedMissingMediaOf, saveIssueFor, withoutMissingMedia, type SaveIssue } from "./save-issue";
import type { SaveIssueSessionActions } from "./save-issue-panel";
import { TranscriptPanel } from "./transcript/transcript-panel";
import { VideoPreview } from "./video-preview";
import { ToolSidebar } from "./tool-sidebar";
import { Timeline } from "./timeline";
import { zoomOutStep } from "./timeline-zoom";
import { KeyboardShortcutsModal } from "./keyboard-shortcuts-modal";
import { SpeechCleanupProvider } from "./speech-cleanup/speech-cleanup-provider";
import type { SpeechCleanupSeed } from "./speech-cleanup/speech-cleanup-review";
import type { DisplayClock, PlaybackClock } from "./playback-clock";
import { buildStudioCutPlan, buildSegmentsFromUtterances,
} from "./edited-timeline";
import { loadTrimTranscript } from "./trim-transcript-cache";
import {
  releaseTimelineThumbnailResources,
  type ThumbnailVideoKind,
} from "./timeline-preview-manager";
import {
  selectStudioCloud,
  selectStudioCanRedo,
  selectStudioCanUndo,
  selectStudioDocument,
  selectStudioDurability,
  selectStudioOwnership,
  selectStudioPlaybackPresentation,
  selectStudioPreview,
  selectStudioRecovery,
  selectStudioSegments,
  selectStudioStatus,
  studioPlaybackPresentationEqual,
  studioPreviewPresentationEqual,
  type StudioMediaDeckRefs,
  useStudioEditingSession,
  useStudioSessionSelector,
} from "./studio-editing-session-react";
import { checkpointBeforeLeaving, leaveNeedsConfirmation } from "./studio-leave";
import { splitBlock as splitMusicBlock } from "./music-blocks";
import { createNudgeBurst, motionGraphicKeyAction, motionGraphicNudgeStep, motionGraphicOnScreen, nudgeMotionGraphic, removeMotionGraphic as removeMotionGraphicFrom, selectionAfterRemove } from "./motion-graphic-commands";
import { showGraphicsPanelView } from "./graphics-panel-view";
import { commitFocusedField, isPlaybackSpace, keyBelongsToTarget, mediaOverlayKeyAction, takeSaveShortcut } from "./studio-shortcut-target";
import { nudgeMediaOverlay, removeMediaOverlay } from "./media-overlay-commands";
import { createMediaAccessResolver, invalidateMediaAccess, settleMediaAccess, withOverlayAccessBound } from "./use-media-overlay-commands";
import { assetLibraryQueries } from "@narriflow/api-client/asset-library";
import { baseEditedRangeToCompositeRanges, baseEditedToComposite, compositeToBaseEdited, insertedSceneAtCompositeTime, type HistoryStep, type IntentReceipt, type StudioLayoutRead, type StudioSessionSnapshot } from "./studio-editing-session";
import { refusedEditToast } from "./edit-refusal";
import { resolveToolOpening, type ToolOpening, type ToolTarget } from "./tool-target";
import { DraftRecoveryDialog } from "./draft-recovery-dialog";
import { LeaveUnsavedDialog } from "./leave-unsaved-dialog";
import {
  createStudioAccess,
  type StudioAccess,
  type StudioKeys,
} from "./studio-access";
import {
  labelForTimelineSegment,
  replaceSubtitleParagraphText,
  type CaptionRow,
} from "./subtitle-lines";
import { captionRowCommandActions, mergeCrossesSceneSplit, type CaptionRowCommand } from "./subtitle-row-commands";
import type { TimelineSegment } from "./studio-types";
import type { CompositionPlanQaFixture } from "./composition-plan-qa-fixture";
import { NO_STUDIO_UPGRADE_PROMPTS, type StudioUpgradePrompts } from "./studio-upgrade";
import type {
  StudioCompositionPlanStatus,
  StudioExportState,
} from "./studio-export-policy";
import {
  upgradePromptFromFailure,
} from "@/lib/authenticated-request-browser";
import { apiFailureBody, apiFailureStatus, createStudioExport, requireStudioApi, type StudioExportInput, studioReads, type StudioReads } from "./studio-api";
import { useStudioApi } from "./use-studio-api";
import { useLayoutEvidenceRefresh } from "./use-layout-evidence-refresh";
import { usePrefetchAudioLibrary } from "./tool-panels/audio-library";
import { CaptionEmojiPickerHost } from "./emoji/emoji-picker-host";
import { invalidateProjectClips } from "@narriflow/api-client/clips";
import { createTokenSnapshot, createStudioCloudHttp } from "./studio-cloud-http";
import { useUpgrade } from "@/app/(app)/_components/upgrade";

class StudioExportRequestError extends Error {
  constructor(
    readonly code:
      | "editor_revision_conflict"
      | "censor_segments_stale"
      | "export_refused"
      | "export_queue_failed",
    /** The server's own explanation, shown when the refusal has one. */
    readonly serverMessage: string | null = null,
  ) {
    super(code);
    this.name = "StudioExportRequestError";
  }
}

/** Refusals whose server message names what to fix; retrying won't help. */
const STUDIO_EXPORT_REFUSAL_CODES: ReadonlySet<string> = new Set([
  "plan_feature_required",
  "scene_asset_unavailable",
  "scene_font_unavailable",
  "source_unavailable",
]);

type GeneratedImageCapability = StudioBootstrap["generatedImagesCapability"];

/**
 * Below this width the transcript panel has already hidden (it collapses
 * under 1024px) and the 260px fixed inspector has nowhere left to go — the
 * three-pane editor stops being usable well before typical phone/small-tablet
 * widths. Gate it with an explicit message instead of shipping a silently
 * broken layout.
 */
const STUDIO_MIN_VIEWPORT_WIDTH = 900;

const TIMELINE_SNAP_THRESHOLD_SEC = 0.25;

/** Shared guard for `deleteSelectedSegment` (timeline), `deleteSourceRange`
 *  (transcript selection, Phase B step 11), and `applyDetectedCuts` (speech
 *  cleanup, which passes the whole batch of cuts at once):
 *  mirrors the worker's render-time `isEmpty` check (`buildClipCutPlan`) so a
 *  delete that would leave nothing renderable is rejected client-side
 *  before it's ever dispatched, instead of discovered later as a failed
 *  render. Pure/module-level so every caller shares one implementation
 *  rather than duplicating the normalize-then-check sequence. */
function computeDeleteCandidate(
  currentDeletedRanges: SourceRange[],
  window: { startSec: number; endSec: number },
  ranges: SourceRange | SourceRange[],
): { candidateRanges: SourceRange[]; blocked: boolean } {
  const additions = Array.isArray(ranges) ? ranges : [ranges];
  const candidateRanges = normalizeDeletedRanges([...currentDeletedRanges, ...additions], window,
  );
  return { candidateRanges, blocked: buildStudioCutPlan(candidateRanges, window).isEmpty,
  };
}

function nearestTimedWordBoundary(
  utterances: TranscriptUtterance[],
  sourceSec: number,
  minSec: number,
  maxSec: number,
): number {
  let nearest = sourceSec;
  let nearestDistance = Number.POSITIVE_INFINITY;
  for (const utterance of utterances) {
    for (const word of utterance.words) {
      for (const boundary of [word.startSec, word.endSec]) {
        if (boundary <= minSec || boundary >= maxSec) continue;
        const distance = Math.abs(boundary - sourceSec);
        if (distance < nearestDistance) {
          nearest = boundary;
          nearestDistance = distance;
        }
      }
    }
  }
  return nearestDistance <= TIMELINE_SNAP_THRESHOLD_SEC ? nearest : sourceSec;
}

/** Tracks whether the viewport is narrower than `px` via matchMedia. */
function useIsViewportBelow(px: number): boolean {
  // Lazily seeded from matchMedia (not hardcoded `false`) so a phone's very
  // first render already shows the small-viewport gate instead of flashing
  // the full three-pane studio for one frame before the effect below
  // corrects it. Guarded for SSR, where `window` doesn't exist — the server
  // has no viewport to check, so it renders the same `false` it always did.
  const [isBelow, setIsBelow] = useState(() =>
    typeof window === "undefined"
      ? false
      : window.matchMedia(`(max-width: ${px - 1}px)`).matches,
  );

  useEffect(() => {
    const mql = window.matchMedia(`(max-width: ${px - 1}px)`);
    const update = () => setIsBelow(mql.matches);
    update();
    mql.addEventListener("change", update);
    return () => mql.removeEventListener("change", update);
  }, [px]);

  return isBelow;
}

// ─── Types ────────────────────────────────────────────────────────────────────

export type AspectRatio = "9:16" | "1:1" | "16:9" | "4:5";
export type StudioSaveState =
  | "idle"
  | "local"
  | "saving"
  | "saved"
  | "offline"
  | "error"
  | "blocked"
  | "degraded"
  | "readonly";

function projectStudioSaveState(
  cloud: StudioSessionSnapshot["cloud"],
  ownership: StudioSessionSnapshot["ownership"],
): StudioSaveState {
  if (ownership.kind === "reader") return "readonly";
  switch (cloud.state) {
    case "current":
      return "idle";
    case "pending":
      return "local";
    case "saving":
      return "saving";
    case "offline":
      return "offline";
    case "retrying":
      return "error";
    case "rejected":
    case "authentication-lost":
    case "missing":
    case "revision-conflict":
      return "blocked";
  }
}
export type { CaptionAnimation, CaptionPreset };
/** One `setCaptionEmphasis` action: these Word Keys take `value`, or lose their override when it is null. */
export interface CaptionEmphasisChange {
  readonly keys: readonly string[];
  readonly value: CaptionEmphasisOverride | null;
}
export type ToolId =
  "ai"
  | "cleanup"
  | "emojis"
  | "captions"
  | "brand"
  | "broll"
  | "transitions"
  | "text"
  | "graphics"
  | "music"
  | "scenes"
  | "library"
  | "censor";

export interface StudioVisualAsset {
  id: string;
  title: string;
  kind: "image" | "video";
  fingerprint: string;
  durationSec: number | null;
  accessUrl: string | null;
	/** The file's tile picture; null when it has none or its object is gone. */
	thumbnailUrl?: string | null;
	/** Size, type and kind facts a Media Overlay is drawn and timed from (bootstrap overlay rows and library tiles carry them). */
	contentType?: string | null;
	width?: number | null;
	height?: number | null;
	/** An animated GIF (or other animated image), drawn frame by frame; bootstrap overlay rows carry it. */
	animated?: boolean;
	/** The URL resolver could not fetch this library file's URL; "Try again" (`retryMediaAccess`) fetches a new one. */
	accessFailed?: boolean;
	/** When `accessUrl` stops working (epoch ms), for files the URL resolver keeps fresh; absent for other rows. */
	accessExpiresAt?: number | null;
	missing: boolean;
	insertable: boolean;
	/** "uploaded" is a person's own file: it can't be newly picked without the upload entitlement. Generated media can. */
	provenance?: "uploaded" | "generated" | "extracted_frame";
}

export interface StudioSceneFont {
	id: string;
	family: string;
	style: string;
	weight: number;
	fingerprint: string;
	accessUrl: string | null;
	missing: boolean;
	insertable: boolean;
}

export interface StudioSceneTemplate {
  id: string;
  name: string;
  revision: number;
  fingerprint: string;
  role: string;
  definition: SceneTemplateDefinition;
}

export interface TranscriptItem {
  id: string;
  type: "speech" | "broll";
  text?: string;
  timestamp: number;
  highlights?: { word: string; color: "green" | "amber" | "orange" }[];
  description?: string;
}

/** The censored-word lists as edited this session. They live in the shell, not
 *  the Auto-censor panel, so switching tools doesn't revert saved edits. */
export interface StudioCensorWords {
  workspace: WorkspaceCensorWords;
  project: string[];
}

export interface StudioAutoCensorPolicy {
  locale: string;
  /** The Workspace's censored words (the defaults until someone edits them). */
  workspaceTerms: readonly string[];
  /** False until the Workspace edits its list; then only English and the clip's language are scanned. */
  workspaceTermsCustomized: boolean;
  /** Who may edit the Workspace list: roles that manage the workspace. */
  canEditWorkspaceTerms: boolean;
  brandTerms: readonly string[];
  projectTerms: readonly string[];
  canApply: boolean;
  planTier: "free" | "creator" | "pro" | "business";
}

export type { TimelineSegment } from "./studio-types";

/** The project's brand logo, pre-resolved server-side (studio/page.tsx) from
 *  the frozen project brand snapshot: a presigned download URL plus the
 *  snapshot's own position/opacity/scalePct/center (the per-clip defaults before
 *  any `studioEdits.logo` override — see `resolveEffectiveLogoSettings` in
 *  @narriflow/validators for how the two combine). `null` when the project
 *  has no logo. Immutable for the life of the studio session — swapping
 *  logos happens in Brand kit settings, not here. */
export interface StudioBrandLogo {
  /** A stable logical logo remains present when presigning fails so the
   * composition plan can surface deterministic optional-asset degradation. */
  url: string | null;
  ref: string;
  position: LogoPosition;
  opacity: number;
  scalePct: number;
  /** The snapshot's free placement; null sits the logo at `position`. */
  center: LogoCenter | null;
}

export interface ClipInfo {
  id: string;
  projectId: string;
  /** The clip's hook text — what it actually says. Deliberately NOT the
   *  user-facing title: the B-roll panel derives its stock-footage query from
   *  this, and that query should follow the spoken content, not a title someone
   *  renamed for the clip list. */
  title: string;
  /** The user- or AI-authored display title (`Clip.title`), or null when the
   *  clip has never been titled. Falls back to `title` where shown. */
  clipTitle: string | null;
  duration: number;
  startSec: number;
  endSec: number;
  aspectRatio: AspectRatio;
  viralityScore: number;
  category: string;
  /** The language captions are cased, shaped and directed in: the transcript's
   *  language, else the one the project asked for. Null when neither is known. */
  captionLanguage: string | null;
  sourceKind: "video" | "audio";
  /** The clip is its whole source (a caption-only video), so its trim bounds are
   *  `clipDurationBounds(true)`, not the detected-clip 10 to 900 seconds. */
  wholeSource: boolean;
  /** Where the source ends: its probed duration, exact, else the rounded one. A
   *  whole-source clip's trim handles stop here. */
  sourceEdgeSec: number | null;
  /** The rate the clip's renders are delivered at (`renderFrameRate`): the Studio builds Scene Styles and places
   *  emojis on its frame grid, as the export does. Fixed for the clip. */
  renderFrameRate: { numerator: number; denominator: number };
  /** Detection-time visual cues, clip-relative. The studio uses the same
   *  cues as the worker so its automatic-cutaway plan never falls back to
   *  one repeated title query when richer timing data already exists. */
  brollCues: BrollCue[];
  can1080pExport: boolean;
  canExport4k: boolean;
  /** The source has the pixels for a 4K export. */
  sourceSupports4k: boolean;
  /** The source is wider than tall, so a tall export crops it. */
  sourceIsWide: boolean;
  exportHasWatermark: boolean;
  /** The plan adds and exports Motion Graphics. Saves are not gated: a downgraded
   *  clip keeps and previews its graphics, and only the export is refused. */
  canUseMotionGraphics: boolean;
  /** The plan adds and exports transitions, animations and Auto transitions. A downgrade can still remove them. */
  canUseTransitions: boolean;
  /** The plan turns Auto zoom on. Export needs only `canUseTransitions`. */
  canUseAutoZoom: boolean;
}

export interface StudioExportOptions {
  aspectRatios: AspectRatio[];
  resolution: ClipExportResolution;
}

export interface StudioBrollPreviewAsset {
  url: string;
  durationSec: number;
  posterUrl: string | null;
  authorName: string | null;
  pageUrl: string | null;
}

interface StudioState {
  isPlaying: boolean;
  playbackRate: number;
  duration: number;
  activeTool: ToolId | null;
  showTimeline: boolean;
  timelineSnapping: boolean;
  aspectRatio: AspectRatio;
  /** The preview target's layout scenes, as the preview reports them (null before the first plan). */
  layoutTrack: LayoutTrack | null;
  showShortcuts: boolean;
  timelineZoom: number;
  selectedSegmentId: string | null;
  transcriptSelectionRange: SourceRange | null;
  captionPreset: CaptionPreset;
  captionSelected: boolean;
  /** Vizard-parity Phase C step 1: the one text overlay currently selected on
   *  the canvas/panel/timeline, or null. Mutually exclusive with
   *  `captionSelected` — selecting one deselects the other, matching the
   *  "single selected canvas object" rule. */
  selectedTextLayerId: string | null;
  /** The Music Block selected on the timeline, or null. Joins the same
   *  single-selection rule as the caption, text layers and segments. */
  selectedMusicBlockId: string | null;
  /** The Motion Graphic selected on the canvas, timeline or Graphics panel, or null. Joins the same
   *  single-selection rule; selecting one opens the Graphics panel on its settings. */
  selectedMotionGraphicId: string | null;
  /** The Media Overlay selected on the canvas or timeline, or null. Joins the same single-selection rule. */
  selectedMediaOverlayId: string | null;
  /** The seam (cut) selected on the layout lane, by its Seam Key, or null. Joins the same single-selection rule. */
  selectedSeamSourceMs: number | null;
  /** The Animation Block selected on the timeline, or null. Joins the same single-selection rule. */
  selectedAnimationBlockId: string | null;
  segments: readonly TimelineSegment[];
  studioEdits: StudioEdits;
  /** Current B-roll cutaway URL — lives in the editor document (undoable,
   *  saved with the document), not a locally-PATCHed side channel. */
  brollUrl: string | null;
  /** Session metadata for the applied B-roll URL. The URL itself remains in
   *  the editor document; this lightweight companion lets preview/timeline
   *  match the renderer's duration-bounded placement immediately. */
  brollPreviewAsset: StudioBrollPreviewAsset | null;
  sceneBlocks: readonly SceneBlock[];
  visualAssets: readonly StudioVisualAsset[];
  brandProfileId: string | null;
  /** Music and sound effects frozen into the Project's brand snapshot; the
   *  Music and SFX tabs list them first. */
  brandAudio: BrandAudioSnapshot;
	registerVisualAsset: (asset: StudioVisualAsset) => void;
	unregisterVisualAsset: (assetId: string) => void;
	sceneFonts: readonly StudioSceneFont[];
  sceneTemplates: readonly StudioSceneTemplate[];
  sceneWriteCapabilities: Readonly<{ cards: boolean; images: boolean; videos: boolean; templates: boolean }>;
  generatedImagesCapability: Readonly<Pick<GeneratedImageCapability, "available" | "reason">>;
  autoCensorPolicy: StudioAutoCensorPolicy;
  /** Upgrade dialog content for each plan-locked tool (null = not locked). */
  upgradePrompts: StudioUpgradePrompts;
  /** 'blocked' is a distinct terminal state from 'error': it means saving
   *  has permanently stopped (a 409/422 that a reload is needed to clear),
   *  as opposed to 'error''s transient/retryable failure. */
  saveState: StudioSaveState;
  /** True while the local document differs from what the server last
   *  confirmed. Live-QA finding 2026-08-06: the top-bar indicator used to
   *  show "Saved" whenever saveState was 'idle' — including the window
   *  after a failed save timed back to idle with the retry still pending —
   *  so it must consult this to say "Unsaved changes" instead. */
  isDocDirty: boolean;
  exportState: StudioExportState;
  compositionPlanStatus: StudioCompositionPlanStatus;
  /** The composition plan's caption layers for the current aspect ratio, in
   *  edited time: the one cue derivation the overlay and the Captions panel
   *  preview read (reported by the video preview, which builds the plan). */
  captionLayers: readonly CompositionCaptionVisualLayer[];
  /** Where the target's Scene Style captions are cut (`captionSceneCutRanges`: inserted scenes and Hide captions
   *  ranges), composition seconds, reported with `captionLayers`. */
  captionSceneCuts: readonly { readonly startSec: number; readonly endSec: number }[];
  resetState: "idle" | "resetting";
  canUndo: boolean;
  canRedo: boolean;
  /** False once resetting would be a no-op — see the canReset computation
   *  below for exactly what "nothing to reset" means. */
  canReset: boolean;
}

interface StudioFields extends StudioState {
  /** Another tab holds the write lease, so this tab is read-only. */
  editingElsewhere: boolean;
  handleTakeOverEditing: () => void;
  /** Why saving is stopped (null unless the save status is blocked). */
  saveIssue: SaveIssue | null;
  saveIssueActions: SaveIssueSessionActions;
  /** Current immutable Clip Editor Document projection owned by the session. */
  editorDocument: EditorDocument;
  editorRevision: number;
  baseEditedToComposite: (timeSec: number) => number;
	baseEditedRangeToComposite: (startSec: number, endSec: number) => ReturnType<typeof baseEditedRangeToCompositeRanges>;
  compositeToBaseEdited: (timeSec: number) => number;
  isInsertedSceneTime: (timeSec: number) => boolean;
  transcript: TranscriptItem[];
  clipInfo: ClipInfo;
  mediaDeckRefs: StudioMediaDeckRefs;
  playbackClock: PlaybackClock;
  displayClock: DisplayClock;
  setSourceAudioEnvelope: (gain: number) => void;
  sourceVideoUrl: string | null;
  sourcePreviewId: string;
  clipStartSec: number;
  clipEndSec: number;
  /** Presigned URL of the clip's lightweight preview proxy, or null when one
   *  hasn't been generated yet. The proxy's own t=0 is `previewStartSec`
   *  seconds into the *source* — video-preview.tsx / studio-shell.tsx map
   *  between the two via `playerClipStartSec`/`playerClipEndSec` below
   *  rather than ever comparing raw `clipStartSec`/`clipEndSec` against the
   *  proxy's `currentTime` directly. */
  previewVideoUrl: string | null;
  previewStartSec: number;
  /** Same-origin authenticated endpoint for the proxy's amplitude peaks. */
  waveformPeaksUrl: string | null;
  /** True when the project's source has been purged (`Project.sourceStorageKey`
   *  is null). Once true, a still-missing `previewVideoUrl` can never arrive
   *  — the worker that cuts proxies reads straight from source storage — so
   *  video-preview.tsx shows a terminal unavailable message instead of polling
   *  or spinning forever. */
  sourcePurged: boolean;
  reloadPlayback: () => Promise<"refreshed" | "failed" | "superseded">;
  /** Whichever URL the session selected for the `<video>` element: a covering
   *  preview proxy when ready, else the original source immediately, or null
   *  when no playable media is available. */
  activeVideoUrl: string | null;
  /** Source time -> `activeVideoUrl`-local time offset: `previewStartSec`
   *  when `activeVideoUrl` is the proxy, 0 when it's the source (or null).
   *  Same role as `playerClipStartSec`/`playerClipEndSec` below but as a
   *  standalone delta — the timeline thumbnail pipeline seeks arbitrary
   *  in-clip points rather than clip start/end, so it subtracts this
   *  directly (see `sourceTimeToVideoTime` in timeline-preview-manager.ts)
   *  instead of reusing the start/end pair. */
  activeOffsetSec: number;
  /** Which physical file `activeVideoUrl` resolves to. Threaded through to
   *  the timeline's thumbnail cache keys so a strip captured from the
   *  source before the proxy existed is never handed back once the proxy
   *  takes over (see `ThumbnailVideoKind` in timeline-preview-manager.ts). */
  activeVideoKind: ThumbnailVideoKind;
  /** `clipStartSec`/`clipEndSec` re-expressed in *whichever* file
   *  `activeVideoUrl` points at — identical to `clipStartSec`/`clipEndSec`
   *  when playing the source, shifted back by `previewStartSec` when
   *  playing the proxy. Everything that seeks/bounds the actual
   *  `videoRef.current.currentTime` must use these, not the raw
   *  `clipStartSec`/`clipEndSec` (which stay in source time for the
   *  caption/transcript/timeline consumers that key off them). */
  playerClipStartSec: number;
  playerClipEndSec: number;
  /** Vizard-parity Phase B step 8 (docs/plans/vizard-parity.md §4): the
   *  edited-time map derived from `doc.deletedRanges` — the SINGLE source of
   *  truth every consumer of clip time (captions, transcript sync, the
   *  timeline ruler/segments, playback) converts through so cuts can never
   *  drift between what plays and what's displayed. Identity (one segment,
   *  no cuts) when `deletedRanges` is empty — the fast path that keeps
   *  pre-ripple behavior byte-for-byte unchanged. `duration` above IS
   *  `editedTimeMap.editedDurationSec` — never compute it separately. */
  editedTimeMap: EditedTimeMap;
  /** `doc.deletedRanges` — absolute source seconds, already normalized by
   *  the reducer. Exposed directly (not just via `editedTimeMap`) so the
   *  timeline can render one Revert-able cut marker per range; see
   *  `deletedRangesToCutMarkers` in edited-timeline.ts. */
  deletedRanges: SourceRange[];
  /** The same (window, deletedRanges) window `editedTimeMap` was built
   *  from — speech cleanup proposes against it, so its review can never
   *  disagree with what `applyDetectedCuts` actually dispatches. */
  clipWindow: ClipWindow;
  /** Server-seeded brand logo (URL + snapshot defaults), or null when the
   *  project has none. See `StudioBrandLogo`'s doc comment. */
  brandLogo: StudioBrandLogo | null;
  /** Speech cleanup's evidence from the bootstrap (source words, Pause Ranges, audio events, the
   *  settled analysis) around the clip as opened; null in harnesses without one. */
  speechCleanupSeed: SpeechCleanupSeed | null;
  /** Clip Preparation's layout evidence (or its typed failure). It is
   *  server-seeded, then polled while the clip has none and read again
   *  when a render of the Project settles. This read-only measurement never enters the editor document,
   *  undo/redo history, or saved body; the composition plan checks its
   *  source and window before choosing layouts from it. */
  layoutEvidence: ClipLayoutEvidenceOutcome | null;
  /** Whether a render or export of this clip is queued or running: the only thing that can write layout evidence. */
  layoutPreparing: boolean;
  utterances: TranscriptUtterance[];
  updateParagraphText: (indices: number[], newText: string) => void;
  // The caption row commands name rows by index into `slice`, the transcript they were read from. Each
  // returns "stale" when `slice` is no longer the document's transcript: nothing was applied.
  /** Rewrites one caption row's words (`replaceCaptionRowText`) as one undo step, carrying censor
   *  marks, emojis and emphasis of the words it did not rewrite. An empty text deletes the row's words. */
  editCaptionRow: (slice: readonly TranscriptUtterance[], row: CaptionRow, text: string) => "applied" | "stale";
  /** Find and replace: rewrites the source words each match covers (`sourceSpanEdits`) as one undo step. */
  replaceCaptionWords: (slice: readonly TranscriptUtterance[], edits: readonly { readonly row: CaptionRow; readonly text: string }[]) => "applied" | "stale";
  /** Adds a placeholder caption after a row, splitting its utterance there when needed. */
  addCaptionRowAfter: (slice: readonly TranscriptUtterance[], row: CaptionRow) => "applied" | "stale";
  /** Deletes a row's words from the subtitles; the footage is not cut. */
  deleteCaptionRow: (slice: readonly TranscriptUtterance[], row: CaptionRow) => "applied" | "stale";
  /** Makes a row and the next one a single caption (`mergeCaptionRowWithNext`); refused across a manual scene split. */
  mergeCaptionRowWithNext: (slice: readonly TranscriptUtterance[], row: CaptionRow, next: CaptionRow) => "applied" | "stale";
  /** Word-level Correct (vizard-parity.md Phase B step 10) — changes only
   *  this one word's text, no proportional retiming. `utteranceIndex`/
   *  `wordIndex` are indices into the displayed `utterances` array, which
   *  transcript-panel.tsx's callers already assume line up 1:1 with
   *  `doc.transcriptSlice`. */
  updateWord: (utteranceIndex: number, wordIndex: number, text: string) => void;
  /** Transcript selection Delete (vizard-parity.md Phase B step 11) — same
   *  isEmpty guard as `deleteSelectedSegment`, over an arbitrary absolute-
   *  source-second range instead of a timeline segment. Returns false (and
   *  toasts) when the delete was rejected, true once it was dispatched. */
  deleteSourceRange: (range: SourceRange) => boolean;
  /** Speech cleanup's Apply (`speech-cleanup/`): unions
   *  `detected` with the existing manual `deletedRanges` and dispatches ONE
   *  undoable `setDeletedRanges` action. Same isEmpty guard/toast as every
   *  other delete path; returns false when blocked, empty, a no-op, or
   *  refused by the session (which toasts why). */
  applyDetectedCuts: (detected: SourceRange[]) => boolean;
  setPlaybackRate: (v: number) => void;
  setActiveTool: (t: ToolId | null) => void;
  /** Opens a tool, or a tool at a place (`tool-target.ts`). */
  openTool: (opening: ToolOpening) => void;
  /** Where the open tool was asked to open; its panel reads it once on mount, then clears it. */
  toolTarget: ToolTarget | null;
  clearToolTarget: () => void;
  setShowTimeline: (v: boolean) => void;
  setTimelineSnapping: (v: boolean) => void;
  setAspectRatio: (r: AspectRatio) => void;
  reportLayoutTrack: (track: LayoutTrack | null) => void;
  setShowShortcuts: (v: boolean) => void;
  setTimelineZoom: React.Dispatch<React.SetStateAction<number>>;
  setSelectedSegmentId: (id: string | null) => void;
  setTranscriptSelectionRange: (range: SourceRange | null) => void;
  setCaptionPreset: (
    p: CaptionPreset | ((prev: CaptionPreset) => CaptionPreset),
    coalesceKey?: string,
  ) => void;
  selectCaption: () => void;
  deselectCaption: () => void;
  /** Selects one text overlay by id — deselects the caption (single-selection
   *  rule) and switches the tool sidebar to the Text panel, mirroring
   *  `selectCaption`. */
  selectTextLayer: (id: string) => void;
  deselectTextLayer: () => void;
  /** Selects one Music Block and opens the Music tool on it; clears every
   *  other selection (single-selection rule). */
  selectMusicBlock: (id: string) => void;
  deselectMusicBlock: () => void;
  /** Splits the selected Music Block at the playhead. Returns false when no
   *  block is selected or the playhead is not far enough inside it, so the
   *  caller can fall through to the segment split. */
  splitSelectedMusicBlock: () => boolean;
  deleteSelectedMusicBlock: () => void;
  /** Selects one Motion Graphic and opens the Graphics panel on its settings; clears every other selection. */
  selectMotionGraphic: (id: string) => void;
  deselectMotionGraphic: () => void;
  /** Removes a Motion Graphic; removing the selected one clears the selection and shows the library. */
  removeMotionGraphic: (id: string) => void;
  /** Selects one Media Overlay (clearing every other selection), or clears it with null. Works read-only. */
  selectMediaOverlay: (id: string | null) => void;
  /** Selects the seam keyed `sourceMs` (null clears), deselecting everything else. It opens no tool. */
  selectSeam: (sourceMs: number | null) => void;
  /** Selects one Animation Block (clearing every other selection) and shows the Transitions tool's Animation tab; null clears it. */
  selectAnimationBlock: (id: string | null) => void;
  /** Removes the selected Animation Block (Delete, Backspace, the lane's menu). */
  deleteSelectedAnimationBlock: () => void;
  /** This tab may change the document: it holds the write lease and no draft conflict is open. */
  documentWritable: boolean;
  /** The session's document now (fresher than `editorDocument` between renders). */
  getEditorDocument: () => EditorDocument;
  /** "Try again": forgets a library file's URL (expired or not) and its failure, so the resolver fetches a new one. */
  retryMediaAccess: (assetId: string) => void;
  setSegments: (s: TimelineSegment[]) => void;
  setStudioEdits: (
    p: StudioEdits | ((prev: StudioEdits) => StudioEdits),
    coalesceKey?: string,
  ) => IntentReceipt;
  /** Applies caption emphasis changes in order as one undo step (`setCaptionEmphasis` actions). */
  setCaptionEmphasis: (changes: readonly CaptionEmphasisChange[]) => void;
  /** Caption Emojis by Word Key as one undo step (`setCaptionEmojis`); a null entry removes that emoji. */
  setCaptionEmojis: (entries: Record<string, CaptionEmojiRef | null>) => void;
  /** Every Caption Emoji at once as one undo step (`replaceCaptionEmojis`); returns the emojis the document holds afterwards. */
  replaceCaptionEmojis: (value: Record<string, CaptionEmojiRef>) => Readonly<Record<string, CaptionEmojiRef>> | undefined;
  /** Saves the document to the cloud now; true once the cloud holds the current revision. */
  checkpointCloud: () => Promise<CloudCheckpoint>;
  /** The revision the cloud holds now (fresher than `editorRevision` right after a checkpoint). */
  getCloudRevision: () => number;
  /** No Device Draft can hold the edits (browser storage unavailable): unsaved edits live only in this tab. */
  deviceDraftDegraded: boolean;
  setBrollUrl: (url: string | null, coalesceKey?: string) => void;
  setBrollPreviewAsset: (asset: StudioBrollPreviewAsset | null) => void;
  /** Breaks the document's coalesce chain without recording an undo step —
   *  wire to `onValueChangeEnd` of every slider that passes a coalesceKey
   *  (and pointer-up of the caption-resize drag) so the NEXT gesture never
   *  accidentally merges into one that already finished. */
  endCoalesce: () => void;
  /** Restores a previously deleted source range (the Vizard-parity "Revert"
   *  affordance on a timeline cut marker) — dispatches `revertRange` through
   *  the same undo/redo history as every other document mutation. */
  revertDeletedRange: (range: SourceRange) => void;
  togglePlay: () => void;
  seekTo: (t: number) => void;
  splitAtPlayhead: () => void;
  deleteSelectedSegment: () => void;
  handleSave: () => void;
  /** Leaves the Studio for another page once the latest edits are saved (or the wait times out). */
  leaveStudio: (href: string) => void;
  /** True from the moment Back is pressed until the Studio unmounts. */
  leavingStudio: boolean;
  handleExport: (options: StudioExportOptions) => void;
  reportCompositionPlanStatus: (status: StudioCompositionPlanStatus) => void;
  reportCaptionLayers: (layers: readonly CompositionCaptionVisualLayer[], sceneCuts?: readonly { readonly startSec: number; readonly endSec: number }[]) => void;
  compositionPlanQaFixture: CompositionPlanQaFixture | null;
  handleUndo: () => void;
  /** The newest undoable step now (see `HistoryStep`). */
  latestHistoryStep: () => HistoryStep;
  /** Undoes `step` only while it is still the newest step: later edits make this do nothing. */
  undoHistoryStep: (step: HistoryStep) => void;
  handleRedo: () => void;
  handleReset: () => void;
  /** In-studio trim (vizard-parity.md Phase B step 13): commits a drag on
   *  either timeline trim handle. `newStartSec`/`newEndSec` are absolute
   *  SOURCE seconds, already word-snapped and guard-clamped by the caller
   *  (min duration, source-duration ceiling — see timeline.tsx's trim
   *  handles). Builds the new transcriptSlice from the full project
   *  transcript and dispatches ONE composite `trimClip` action (bounds +
   *  slice, one undo step) plus a silent `resegment` so the timeline's
   *  utterance-grouped blocks rebuild against the new window in the SAME
   *  update — see unified-editor-history.ts's `resegment` doc comment for
   *  why that second part doesn't cost its own ⌘Z press. */
  commitTrim: (newStartSec: number, newEndSec: number) => Promise<void>;
  /** True while a save (or reset) is in flight — the trim handles disable
   *  themselves rather than let a second trim stack on an unsaved one
   *  (Phase B step 13 guard item 8; the single-flight save queue already
   *  serializes the actual requests, this just reflects that in the UI). */
  trimHandlesDisabled: boolean;
  insertSceneBlock: (scene: SceneBlock) => void;
  moveSceneBlock: (id: string, anchorSec: number) => void;
  trimSceneBlock: (id: string, durationSec: number) => void;
  duplicateSceneBlock: (id: string) => void;
	replaceSceneBlock: (id: string, content: SceneContent, durationSec?: number) => void;
	updateSceneMotion: (id: string, motion: SceneMotion) => void;
  deleteSceneBlock: (id: string) => void;
  setCensorSegments: (segments: CensorSegment[]) => boolean;
  censorWords: StudioCensorWords;
  setCensorWords: React.Dispatch<React.SetStateAction<StudioCensorWords>>;
  updateProjectCensorTerms: (terms: string[]) => Promise<unknown>;
  /** The Workspace word list's API commands, handed through so the word-list dialog stays transport-free. */
  replaceWorkspaceCensorWords: (words: string[]) => Promise<unknown>;
  resetWorkspaceCensorWords: () => Promise<unknown>;
  recordAutoCensorEvent: (input: AutoCensorAnalyticsInput) => Promise<unknown>;
  /** Reads behind the module-level trim-transcript and waveform-peaks caches. */
  reads: StudioReads;
}

const StudioContext = createContext<StudioAccess<StudioFields> | null>(null);

/** The caption layers and Scene Style cuts the preview reports from its composition plan, kept as one value. */
type ReportedCaptions = {
  readonly layers: readonly CompositionCaptionVisualLayer[];
  readonly sceneCuts: readonly { readonly startSec: number; readonly endSec: number }[];
};
const NO_CAPTIONS: ReportedCaptions = { layers: [], sceneCuts: [] };

export type { StudioFields };

/** Mounts Studio components over fields a harness supplies (the subtitle panel prototype); the Studio itself uses `StudioShell`. */
export function StudioFieldsProvider({ fields, children }: { fields: StudioFields; children: React.ReactNode }) {
  const [source] = useState(() => createStudioAccess(fields));
  useLayoutEffect(() => {
    source.publish(fields);
  });
  return <StudioContext.Provider value={source.access}>{children}</StudioContext.Provider>;
}

export function useStudio<const Keys extends StudioKeys<StudioFields>>(
  ...keys: Keys
): Readonly<Pick<StudioFields, Keys[number]>> {
  const access = useContext(StudioContext);
  if (!access) throw new Error("useStudio must be used within StudioShell");
  const selection = access.select(keys);
  return useSyncExternalStore(
    selection.subscribe,
    selection.getSnapshot,
    selection.getServerSnapshot,
  );
}

const StudioEditorTree = memo(function StudioEditorTree() {
  return (
    // Speech cleanup's review spans the tool panel, the transcript and the timeline's entry point.
    <SpeechCleanupProvider>
      {/* Separate rounded panels on the frame, 8px apart: header, transcript,
          preview, tools and timeline each read as their own surface. */}
      <TopBar />
      <Flex flex="1" minH="0" gap="2" position="relative">
        <TranscriptPanel />
        <Box flex="1" minW="0" overflow="hidden" position="relative" bg="studio.canvas" borderRadius="12px">
          <VideoPreview />
        </Box>
        <ToolSidebar />
      </Flex>
      <Timeline />
      <KeyboardShortcutsModal />
      <CaptionEmojiPickerHost />
    </SpeechCleanupProvider>
  );
});

// ─── Shell ────────────────────────────────────────────────────────────────────

interface StudioShellProps {
  clipInfo: ClipInfo;
  timelineSegments: TimelineSegment[];
  /** The revisioned editor document (docs/plans/vizard-parity.md Phase A) —
   *  the single source of truth for captionPreset/transcriptSlice/
   *  studioEdits/brollUrl/deletedRanges. Everything the studio can mutate
   *  flows through this one value's undo/redo history instead of four
   *  independently-PATCHed fragments. */
  initialEditorDocument: EditorDocument;
  initialEditorRevision: number;
  /** The immutable revision-zero snapshot Reset-to-original restores. Reset
   *  itself is still a server round-trip followed by a re-seed from a fresh
   *  Studio bootstrap (see handleReset below — boundaries/preview proxy may
   *  change, so re-seeding is simpler and safer than patching client state in
   *  place) — but this is read client-side to derive `canReset`: reset is
   *  only offered when the live document (or what the server already held
   *  at load) actually differs from this snapshot, not just because
   *  `revision > 0`. Optional so a caller without a real original (e.g. a
   *  test harness) still gets a sane fallback — see the canReset
   *  computation below. */
  initialEditorOriginal?: EditorDocument;
  sourceVideoUrl?: string | null;
  sourcePreviewId?: string;
  /** Vizard-parity Phase B step 13 (in-studio trim): these are seeds ONLY —
   *  the server's page-load-time effective timing, used for the very first
   *  render before any trim has happened. Every internal computation
   *  (playerClipStartSec/EndSec, the derived transcript, split/delete range
   *  math, and everything exposed on context as `clipStartSec`/`clipEndSec`)
   *  derives LIVE from `doc.transcriptSlice`/`doc.clipStartSec`/
   *  `doc.clipEndSec` instead (see the `effectiveTiming` memo below) — by
   *  the "finalize-once" boundary invariant these two already agree with
   *  the document's own bounds on first paint, so this is a no-op seed, not
   *  a second source of truth. */
  clipStartSec?: number;
  clipEndSec?: number;
  /** Presigned preview-proxy URL from studio/page.tsx, or null when no
   *  proxy has been generated for this clip yet. */
  previewVideoUrl?: string | null;
  /** The proxy's t=0 expressed in source time (`Clip.previewStartSec`).
   *  Meaningless when `previewVideoUrl` is null. */
  previewStartSec?: number;
  /** Duration of the generated proxy window, used by the session-owned
   * descriptor to keep the server asset and its fingerprint together. */
  previewDurationSec?: number | null;
  /** Same-origin endpoint for validated real amplitude peaks, or null when
   *  no preview exists yet. */
  waveformPeaksUrl?: string | null;
  /** True when the project's source has been purged — see the doc comment
   *  on `StudioFields.sourcePurged`. */
  sourcePurged?: boolean;
  /** Re-checks this clip's preview-proxy readiness through the Studio API
   *  (polled by the session while `previewVideoUrl` is still null); omitted
   *  (e.g. in tests) simply disables polling. Rejects with the typed API error. */
  fetchPreviewStatus?: () => Promise<{
    previewUrl: string | null;
    previewStartSec: number;
    previewDurationSec: number | null;
    waveformPeaksUrl: string | null;
  }>;
  fetchSourceUrl?: () => Promise<{ url: string | null }>;
  /** Used while layout evidence is still pending. The client accepts only
   *  evidence matching its live clip window and deleted ranges. */
  fetchLayout?: () => Promise<StudioLayoutRead>;
  /** Server-seeded brand logo (see studio/page.tsx and `StudioBrandLogo`'s
   *  doc comment), or null/omitted when the project has none. */
  brandLogo?: StudioBrandLogo | null;
  /** Speech cleanup's evidence from the bootstrap (`SpeechCleanupSeed`). */
  speechCleanup?: SpeechCleanupSeed | null;
  /** Server-seeded layout evidence (see `StudioFields.layoutEvidence`), or
   *  null/omitted when the clip has none yet. */
  layoutEvidence?: ClipLayoutEvidenceOutcome | null;
  /** Development-only browser fixture. The server page never forwards this
   *  in production. It exists so Chrome QA can prove the invalid-plan alert
   *  and export block without corrupting a Clip Editor Document. */
  compositionPlanQaFixture?: CompositionPlanQaFixture | null;
  visualAssets?: StudioVisualAsset[];
	brandProfileId?: string | null;
  brandAudio?: BrandAudioSnapshot;
	sceneFonts?: StudioSceneFont[];
  sceneTemplates?: StudioSceneTemplate[];
  sceneWriteCapabilities?: Readonly<{ cards: boolean; images: boolean; videos: boolean; templates: boolean }>;
  generatedImagesCapability?: Readonly<Pick<GeneratedImageCapability, "available" | "reason">>;
  autoCensorPolicy: StudioAutoCensorPolicy;
  upgradePrompts?: StudioUpgradePrompts;
  updateProjectCensorTerms: (terms: string[]) => Promise<unknown>;
  /** The Workspace word list's API commands, handed through so the word-list dialog stays transport-free. */
  replaceWorkspaceCensorWords: (words: string[]) => Promise<unknown>;
  resetWorkspaceCensorWords: () => Promise<unknown>;
  recordAutoCensorEvent: (input: AutoCensorAnalyticsInput) => Promise<unknown>;
  /** The session reset the clip and closed itself. The host re-reads the Studio
   *  bootstrap and mounts a fresh shell: boundaries and the preview proxy may have
   *  changed, so they are re-seeded rather than patched in place. */
  onResetComplete: () => void;
}

const EMPTY_BRAND_AUDIO: BrandAudioSnapshot = { music: [], sfx: [] };

export function StudioShell({
  clipInfo,
  timelineSegments,
  initialEditorDocument,
  initialEditorRevision,
  initialEditorOriginal,
  sourceVideoUrl = null,
  sourcePreviewId = "source",
  // clipStartSec/clipEndSec are accepted (see the prop's doc comment above)
  // but deliberately not read here — every internal use now derives from
  // `doc` via the `effectiveTiming` memo below.
  previewVideoUrl: initialPreviewVideoUrl = null,
  previewStartSec: initialPreviewStartSec = 0,
  previewDurationSec: initialPreviewDurationSec = null,
  waveformPeaksUrl: initialWaveformPeaksUrl = null,
  sourcePurged = false,
  fetchPreviewStatus,
  fetchSourceUrl,
  fetchLayout,
  brandLogo = null,
  speechCleanup: speechCleanupSeed = null,
  layoutEvidence: initialLayoutEvidence = null,
  compositionPlanQaFixture = null,
  visualAssets = [],
	brandProfileId = null,
  brandAudio = EMPTY_BRAND_AUDIO,
	sceneFonts = [],
  sceneTemplates = [],
  sceneWriteCapabilities = { cards: false, images: false, videos: false, templates: false },
  generatedImagesCapability = { available: false, reason: "entitlement_required" },
  autoCensorPolicy,
  upgradePrompts = NO_STUDIO_UPGRADE_PROMPTS,
  updateProjectCensorTerms,
  replaceWorkspaceCensorWords,
  resetWorkspaceCensorWords,
  recordAutoCensorEvent,
  onResetComplete,
}: StudioShellProps) {
  const studioApi = useStudioApi();
  // Warm the Music and Sound effects lists so opening that panel paints at once.
  usePrefetchAudioLibrary();
  // One Export intent per shell: a retry after a lost response reuses its key until the API accepts.
  const exportRuntime = studioApi?.runtime;
  const exportIntent = useMemo(() => exportRuntime?.createIntent<StudioExportInput>() ?? null, [exportRuntime]);
  const { getToken } = useAuth();
  const getTokenRef = useRef(getToken);
  getTokenRef.current = getToken;
  // One HTTP adapter and token snapshot per shell: the page keys the shell by
  // Workspace, so the captured scope is the one this session lives in.
  const [transport] = useState(() => {
    const api = requireStudioApi(studioApi);
    const tokens = createTokenSnapshot({ getToken: () => getTokenRef.current() });
    const cloud = createStudioCloudHttp({
      api,
      projectId: clipInfo.projectId,
      clipId: clipInfo.id,
      tokens,
      // The Project page shows each clip's revision; a stored edit makes its cached copy stale.
      onWritten: () => void invalidateProjectClips(api.runtime.queryClient, api.scope, clipInfo.projectId),
    });
    // What the last reset left out because its files were deleted, for the reset notice.
    const resetReport = { removedMissingMedia: 0 };
    return {
      tokens,
      reads: studioReads(api),
      resetReport,
      cloud: {
        ...cloud,
        reset: async (input: { baseRevision: number }) => {
          const response = await cloud.reset(input);
          resetReport.removedMissingMedia = removedMissingMediaOf(response.body);
          return response;
        },
      },
      library: assetLibraryQueries({ transport: api.runtime.transport, scope: api.scope }),
    };
  });
  // Keep an in-memory token ready for the close-time write: Clerk tokens live about
  // a minute and nothing can be awaited during unload. Never stored or logged.
  useEffect(() => {
    const refresh = () => void transport.tokens.refresh();
    refresh();
    const timer = window.setInterval(refresh, 20_000);
    const onVisibility = () => {
      if (document.visibilityState === "hidden") refresh();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", refresh);
    };
  }, [transport]);
  const isViewportTooSmall = useIsViewportBelow(STUDIO_MIN_VIEWPORT_WIDTH);
  const [brollPreviewAsset, setBrollPreviewAsset] =
    useState<StudioBrollPreviewAsset | null>(null);
	const [studioVisualAssets, setStudioVisualAssets] = useState(visualAssets);
	const registerVisualAsset = useCallback((asset: StudioVisualAsset) => {
		setStudioVisualAssets((current) => [
			asset,
			...current.filter((candidate) => candidate.id !== asset.id),
		]);
	}, []);
	const unregisterVisualAsset = useCallback((assetId: string) => {
		setStudioVisualAssets((current) => current.filter((candidate) => candidate.id !== assetId));
	}, []);
	// Library files registered without a URL (an add never waits for one) get it here, by asset id, and a URL
	// about to expire is replaced. The answer only fills the registry entry; it never touches the document.
	const [studioLoadedAtMs] = useState(() => Date.now());
	const [mediaAccessResolver] = useState(() =>
		createMediaAccessResolver({
			fetchAccess: (id) => transport.library.mediaAccess({ id, kind: "visual" }),
			settle: (id, result) => setStudioVisualAssets((current) => settleMediaAccess(current, id, result)),
		}),
	);
	useEffect(() => {
		mediaAccessResolver.sync(studioVisualAssets);
	}, [mediaAccessResolver, studioVisualAssets]);
	useEffect(() => mediaAccessResolver.dispose, [mediaAccessResolver]);
	const retryMediaAccess = useCallback((assetId: string) => {
		setStudioVisualAssets((current) => invalidateMediaAccess(current, assetId));
	}, []);

  // React creates one clip-scoped session, then subscribes to focused
  // immutable projections below. All editing protocols remain owned by the
  // session; this component only translates snapshots and user gestures for
  // presentation consumers.
  const {
    session: studioSession,
    mediaDeckRefs,
    playbackClock,
    displayClock,
    setSourceAudioEnvelope,
    suppressNavigationWarning,
    markLeaving,
  } = useStudioEditingSession(
    {
      userId: requireStudioApi(studioApi).scope.userId,
      projectId: clipInfo.projectId,
      clipId: clipInfo.id,
      cloudRevision: initialEditorRevision,
      document: initialEditorDocument,
      segments: timelineSegments,
      preview: {
        audioOnly: clipInfo.sourceKind === "audio",
        sourceUrl: sourceVideoUrl,
        sourcePurged,
        proxy: initialPreviewVideoUrl
          ? {
              url: initialPreviewVideoUrl,
              startSec: initialPreviewStartSec,
              durationSec: initialPreviewDurationSec,
              waveformPeaksUrl: initialWaveformPeaksUrl,
            }
          : null,
        layoutEvidence: initialLayoutEvidence,
      },
    },
    {
      cloud: transport.cloud,
      preview: {
        ...(fetchPreviewStatus ? { fetchProxyStatus: fetchPreviewStatus } : {}),
        ...(fetchSourceUrl ? { fetchSourceUrl } : {}),
        ...(fetchLayout ? { fetchLayout } : {}),
      },
    },
  );

  // A render or export of the Project settling may have published this clip's preview proxy and layout evidence.
  useLayoutEvidenceRefresh(clipInfo.projectId, () => {
    studioSession.dispatch({ type: "preview.refresh-layout-evidence" });
    studioSession.dispatch({ type: "preview.refresh-proxy" });
  });

  const doc = useStudioSessionSelector(studioSession, selectStudioDocument);
  const segments = useStudioSessionSelector(studioSession, selectStudioSegments,
  );
  const canUndo = useStudioSessionSelector(studioSession, selectStudioCanUndo);
  const canRedo = useStudioSessionSelector(studioSession, selectStudioCanRedo);
  const status = useStudioSessionSelector(studioSession, selectStudioStatus);
  const recovery = useStudioSessionSelector(studioSession, selectStudioRecovery,
  );
  const durability = useStudioSessionSelector(studioSession, selectStudioDurability,
  );
  const ownership = useStudioSessionSelector(studioSession, selectStudioOwnership,
  );
  const cloud = useStudioSessionSelector(studioSession, selectStudioCloud);
  const preview = useStudioSessionSelector(
    studioSession,
    selectStudioPreview,
    studioPreviewPresentationEqual,
  );
  const playbackPresentation = useStudioSessionSelector(
    studioSession,
    selectStudioPlaybackPresentation,
    studioPlaybackPresentationEqual,
  );
  const getStudioDocument = useCallback(
    () => studioSession.getSnapshot().document as EditorDocument,
    [studioSession],
  );

  const previewVideoUrl = preview.proxy?.url ?? null;
  const previewStartSec = preview.proxy?.startSec ?? 0;
  const waveformPeaksUrl = preview.waveformPeaksUrl;
  const layoutEvidence = preview.layoutEvidence as ClipLayoutEvidenceOutcome | null;
  const layoutPreparing = preview.layoutPreparing;
  const activeVideoUrl = preview.activeAsset.url;
  const activeOffsetSec = preview.activeAsset.offsetSec;
  const reloadPlayback = useCallback(async () => {
    const result = await studioSession.perform({ type: "reload-playback" });
    return result.kind === "playback-reloaded" ? result.outcome : "superseded";
  }, [studioSession]);

  // Named `doc` (not `document`) to avoid shadowing the global DOM object.
  const captionPreset = doc.captionPreset;
  const studioEdits = doc.studioEdits;
  const brollUrl = doc.brollUrl;

  // Derived from `doc.transcriptSlice`/`doc.clipStartSec`/`doc.clipEndSec`
  // via the exact same pure effective-timing computation studio/page.tsx
  // runs server-side (tailPadSec 0 — slice-only, matching the stored
  // bounds). Idempotent on the document's own (already-effective) bounds, so
  // first paint is visually identical to before; only diverges once a
  // transcript edit or an in-studio trim (vizard-parity.md Phase B step 13)
  // actually changes the slice/window.
  //
  // Phase B step 13 reverses an earlier assumption: `clipStartSec`/
  // `clipEndSec` used to be frozen server-seeded PROPS (the page's
  // page-load-time effective timing) because boundaries were immutable.
  // Now that a trim can move `doc.clipStartSec`/`doc.clipEndSec` live, this
  // memo — not the props — is the single source of truth for "effective"
  // clip timing; `effectiveClipStartSec`/`effectiveClipEndSec` below feed
  // every consumer that used to read the props directly (playerClipStartSec/
  // EndSec, the derived transcript, split/delete range math, and the
  // `clipStartSec`/`clipEndSec` values exposed on context to transcript-
  // panel.tsx/interactive-caption-overlay.tsx/caption-style-engine.tsx/
  // timeline.tsx — all of which only ever read them THROUGH context, so
  // swapping what this produces is enough to make them doc-derived with no
  // changes of their own). The prop seeds remain only as the initial values
  // (see the `clipStartSec`/`clipEndSec` prop doc comments above).
  const effectiveTiming = useMemo(
    () =>
      getEffectiveClipTiming({
        utterances: doc.transcriptSlice,
        startSec: doc.clipStartSec,
        endSec: doc.clipEndSec,
        tailPadSec: 0,
      }),
    [doc.transcriptSlice, doc.clipStartSec, doc.clipEndSec],
  );
  const utterances = effectiveTiming.transcriptSlice;
  const effectiveClipStartSec = effectiveTiming.startSec;
  const effectiveClipEndSec = effectiveTiming.endSec;

  const activeVideoKind: ThumbnailVideoKind =
    preview.activeAsset.kind === "proxy" ? "proxy" : "source";
  const playerClipStartSec = effectiveClipStartSec - activeOffsetSec;
  const playerClipEndSec = effectiveClipEndSec - activeOffsetSec;

  // ─── Edited-timeline model (vizard-parity.md Phase B step 8) ────────────
  // The SINGLE map every time-based consumer (playback, captions, transcript
  // sync, the timeline) converts through. Falls back to `clipInfo.duration`
  // for the same degenerate case the old `duration` computation guarded
  // (clipStartSec/clipEndSec both unset, e.g. a test harness) — building the
  // map from an empty window would otherwise yield a bogus zero duration.
  // Same (window, deletedRanges) window every delete-candidate check
  // (computeDeleteCandidate, speech cleanup's proposal/apply) must use, kept
  // as one memo so they can never disagree with editedTimeMap about where
  // the clip's bounds actually are.
  const clipWindow: ClipWindow = useMemo(() => {
    const hasRealBounds = doc.clipEndSec > doc.clipStartSec;
    return hasRealBounds
      ? { startSec: doc.clipStartSec, endSec: doc.clipEndSec }
      : { startSec: doc.clipStartSec, endSec: doc.clipStartSec + Math.max(0, clipInfo.duration),
        };
  }, [doc.clipStartSec, doc.clipEndSec, clipInfo.duration]);

  const editedTimeMap: EditedTimeMap = useMemo(
    () => buildStudioCutPlan(doc.deletedRanges, clipWindow).map,
    [doc.deletedRanges, clipWindow],
  );

  // `duration` IS the edited duration — identical to the old
  // `clipEndSec - clipStartSec` computation whenever `deletedRanges` is
  // empty (the fast path), strictly shorter once cuts exist.
  const duration = playbackPresentation.durationSec;

  // Derive TranscriptItem[] from utterances for existing TranscriptPanel
  const derivedTranscript: TranscriptItem[] = useMemo(
    () =>
      utterances.map((u, i) => ({
        id: `u-${u.index ?? i}`,
        type: "speech" as const,
        text: u.text,
        timestamp: u.startSec - effectiveClipStartSec,
      })),
    [utterances, effectiveClipStartSec],
  );

  const isPlaying = playbackPresentation.state === "playing";
  const playbackRate = playbackPresentation.rate;
  const [activeTool, setActiveTool] = useState<ToolId | null>(null);
  const [toolTarget, setToolTarget] = useState<ToolTarget | null>(null);
  const openTool = useCallback((opening: ToolOpening) => {
    const { tool, target } = resolveToolOpening(opening);
    setToolTarget(target);
    setActiveTool(tool);
  }, []);
  const clearToolTarget = useCallback(() => setToolTarget(null), []);
  const [censorWords, setCensorWords] = useState<StudioCensorWords>(() => ({
    workspace: {
      words: [...autoCensorPolicy.workspaceTerms],
      customized: autoCensorPolicy.workspaceTermsCustomized,
    },
    project: [...autoCensorPolicy.projectTerms],
  }));
  const [showTimeline, setShowTimeline] = useState(true);
  const [timelineSnapping, setTimelineSnapping] = useState(true);
  const router = useRouter();
  const { openUpgrade } = useUpgrade();
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>(clipInfo.aspectRatio,
  );
  const [layoutTrack, reportLayoutTrack] = useReportedState<LayoutTrack | null>(null, layoutTrackEqual);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [timelineZoom, setTimelineZoom] = useState(1);
  const [selectedSegmentId, setSelectedSegmentId] = useState<string | null>(null,
  );
  const [transcriptSelectionRange, setTranscriptSelectionRange] =
    useState<SourceRange | null>(null);
  const [captionSelected, setCaptionSelected] = useState(false);
  const [selectedTextLayerId, setSelectedTextLayerId] = useState<string | null>(null,
  );
  const [selectedMusicBlockId, setSelectedMusicBlockId] = useState<string | null>(null);
  const [selectedMotionGraphicId, setSelectedMotionGraphicId] = useState<string | null>(null);
  const [selectedMediaOverlayId, setSelectedMediaOverlayId] = useState<string | null>(null);
  const [selectedSeamSourceMs, setSelectedSeamSourceMs] = useState<number | null>(null);
  const [selectedAnimationBlockId, setSelectedAnimationBlockId] = useState<string | null>(null);
  // Choosing a segment is part of the single-selection rule too: a stale Music
  // Block selection would otherwise take the next Delete or split.
  const chooseSegment = useCallback((id: string | null) => {
    setSelectedSegmentId(id);
    if (id) {
      setSelectedMusicBlockId(null);
      setSelectedMotionGraphicId(null);
      setSelectedMediaOverlayId(null);
      setSelectedSeamSourceMs(null);
      setSelectedAnimationBlockId(null);
    }
  }, []);
  const [exportState, setExportState] = useState<StudioExportState>("idle");
  const [compositionPlanStatus, setCompositionPlanStatus] =
    useState<StudioCompositionPlanStatus>("unresolved");
  const reportCompositionPlanStatus = useCallback(
    (status: StudioCompositionPlanStatus) => setCompositionPlanStatus(status),
    [],
  );
  const [{ layers: captionLayers, sceneCuts: captionSceneCuts }, reportCaptions] = useReportedState<ReportedCaptions>(NO_CAPTIONS, plainDataEqual);
  const reportCaptionLayers = useCallback(
    (layers: readonly CompositionCaptionVisualLayer[], sceneCuts: ReportedCaptions["sceneCuts"] = []) => reportCaptions({ layers, sceneCuts }),
    [reportCaptions],
  );
  const [resetState, setResetState] = useState<"idle" | "resetting">("idle");
  const revision = cloud.revision;
  const isDocDirty = cloud.dirty;
  const saveState = projectStudioSaveState(cloud, ownership);
  const hasWriteOwnership =
    ownership.kind === "writer" || ownership.kind === "degraded";
  const writeOwnershipReady = ownership.kind !== "pending";
  const draftRecoveryReady = status !== "starting";
  const sessionDraftConflict = status === "conflict";
  const sessionSafetyDegraded =
    durability.device === "degraded" || ownership.kind === "degraded";
  const recoveryNoticeRef = useRef<StudioSessionSnapshot["recovery"]["kind"]>("none");

  useEffect(() => {
    const kind = recovery.kind;
    if (kind === recoveryNoticeRef.current) return;
    recoveryNoticeRef.current = kind;
    let notice: Parameters<typeof toaster.create>[0] | null = null;
    if (kind === "recovered" || kind === "merged") {
      notice = {
        type: "info",
        title: kind === "merged" ? "Draft recovered and merged" : "Draft recovered",
        description:
          kind === "merged"
            ? "Your device draft was safely combined with newer cloud changes."
            : "Unsynced edits from this device are ready to continue.",
      };
    }
    if (!notice) return;

    // Chakra updates its toast store synchronously. Defer the update until
    // after React finishes this effect's commit so recovery never calls
    // flushSync from inside a lifecycle method.
    const timeoutId = window.setTimeout(() => toaster.create(notice), 0);
    return () => window.clearTimeout(timeoutId);
  }, [recovery.kind]);

  // Without recovery storage the cloud is the only copy, so the Studio saves on a short timer instead:
  // say so once. (The notice above runs only when the recovery kind changes, and losing storage does not.)
  const degradedNoticeShownRef = useRef(false);
  useEffect(() => {
    if (durability.device !== "degraded" || degradedNoticeShownRef.current) return;
    const timeoutId = window.setTimeout(() => {
      degradedNoticeShownRef.current = true;
      toaster.create({
        type: "warning",
        title: "Local recovery is unavailable",
        description:
          "This browser could not open its recovery storage, so Narriflow saves your edits to the cloud every few seconds instead.",
      });
    }, 0);
    return () => window.clearTimeout(timeoutId);
  }, [durability.device]);

  // Fix 4: canReset used to be `revision > 0 || isDocDirty`, which offered
  // Reset even when nothing would actually change (e.g. right after a fresh
  // save with the document still equal to the original). Derive it
  // instead from an actual difference against the immutable revision-zero
  // snapshot: either the LIVE local document already differs from it, or the
  // document the server was already holding differed from it AT LOAD time
  // (edits from a previous session that this session hasn't touched yet).
  // Falls back to the old load-time document when no explicit original was
  // provided (e.g. a test harness that omits the prop) rather than silently
  // disabling reset.
  const originalDoc = initialEditorOriginal ?? initialEditorDocument;
  const canReset = useMemo(() => {
    const localDiffersFromOriginal = !editorDocumentsEqual(doc, originalDoc);
    const serverDifferedFromOriginalAtLoad =
      !editorDocumentsEqual(initialEditorDocument, originalDoc);
    return (
      localDiffersFromOriginal || (revision > 0 && serverDifferedFromOriginalAtLoad)
    );
  }, [doc, originalDoc, initialEditorDocument, revision]);

  // Dispatch helpers — thin wrappers that turn context setter calls into
  // reducer actions through the unified history. Signatures match the old
  // per-field useState setters (functional-update form supported) so no
  // consuming panel needs to change shape, plus an OPTIONAL trailing
  // coalesceKey for continuous gestures (slider drags etc.) so one gesture
  // collapses into one undo step instead of one per tick.
  const setCaptionPreset = useCallback(
    (
      updater: CaptionPreset | ((prev: CaptionPreset) => CaptionPreset),
      coalesceKey?: string,
    ) => {
      const current = getStudioDocument().captionPreset;
      const next = typeof updater === "function" ? updater(current) : updater;
      studioSession.dispatch({
        type: "document.edit",
        action: { type: "setCaptionPreset", captionPreset: next },
        coalesceKey,
      });
    },
    [getStudioDocument, studioSession],
  );

  const setStudioEdits = useCallback(
    (
      updater: StudioEdits | ((prev: StudioEdits) => StudioEdits),
      coalesceKey?: string,
    ) => {
      const current = getStudioDocument().studioEdits;
      const next = typeof updater === "function" ? updater(current) : updater;
      return studioSession.dispatch({
        type: "document.edit",
        action: { type: "setStudioEdits", studioEdits: next },
        coalesceKey,
      });
    },
    [getStudioDocument, studioSession],
  );

  // One emphasis gesture (clear a cue, then pick its hero) is one undo step:
  // its actions share a coalescing key nothing else uses, then the chain ends.
  const emphasisGestureRef = useRef(0);
  const setCaptionEmphasis = useCallback(
    (changes: readonly CaptionEmphasisChange[]) => {
      const coalesceKey = `caption-emphasis:${++emphasisGestureRef.current}`;
      for (const change of changes) {
        studioSession.dispatch({
          type: "document.edit",
          action: { type: "setCaptionEmphasis", keys: [...change.keys], value: change.value },
          coalesceKey,
        });
      }
      studioSession.dispatch({ type: "gesture.end" });
    },
    [studioSession],
  );

  const setCaptionEmojis = useCallback(
    (entries: Record<string, CaptionEmojiRef | null>) => {
      studioSession.dispatch({ type: "document.edit", action: { type: "setCaptionEmojis", entries } });
    },
    [studioSession],
  );

  const replaceCaptionEmojis = useCallback(
    (value: Record<string, CaptionEmojiRef>) => {
      studioSession.dispatch({ type: "document.edit", action: { type: "replaceCaptionEmojis", value } });
      return (studioSession.getSnapshot().document as EditorDocument).studioEdits.captionEmojis;
    },
    [studioSession],
  );

  // Fix 8b: gesture end (slider pointer-up, resize-drag pointer-up) breaks
  // the coalesce chain so the NEXT gesture never merges into one that
  // already finished, even if it happens to reuse the same coalesceKey.
  const endCoalesce = useCallback(() => {
    studioSession.dispatch({ type: "gesture.end" });
  }, [studioSession]);

  const setBrollUrl = useCallback((url: string | null, coalesceKey?: string) => {
    studioSession.dispatch({
      type: "document.edit",
      action: { type: "setBrollUrl", brollUrl: url },
      coalesceKey,
    });
  }, [studioSession],
  );

  const insertSceneBlock = useCallback((scene: SceneBlock) => {
    studioSession.dispatch({ type: "document.edit", action: { type: "insertSceneBlock", scene } });
  }, [studioSession]);
  const moveSceneBlock = useCallback((id: string, anchorSec: number) => {
    studioSession.dispatch({ type: "document.edit", action: { type: "moveSceneBlock", id, anchorSec } });
  }, [studioSession]);
  const trimSceneBlock = useCallback((id: string, durationSec: number) => {
    studioSession.dispatch({ type: "document.edit", action: { type: "trimSceneBlock", id, durationSec } });
  }, [studioSession]);
  const duplicateSceneBlock = useCallback((id: string) => {
    studioSession.dispatch({ type: "document.edit", action: { type: "duplicateSceneBlock", id, duplicateId: crypto.randomUUID() } });
  }, [studioSession]);
	const replaceSceneBlock = useCallback((id: string, content: SceneContent, durationSec?: number) => {
		studioSession.dispatch({ type: "document.edit", action: { type: "replaceSceneBlock", id, content, ...(durationSec === undefined ? {} : { durationSec }) } });
  }, [studioSession]);
	const updateSceneMotion = useCallback((id: string, motion: SceneMotion) => {
		studioSession.dispatch({ type: "document.edit", action: { type: "updateSceneMotion", id, motion } });
	}, [studioSession]);
  const deleteSceneBlock = useCallback((id: string) => {
    studioSession.dispatch({ type: "document.edit", action: { type: "deleteSceneBlock", id } });
  }, [studioSession]);
  const setCensorSegments = useCallback((segments: CensorSegment[]) => {
    const before = studioSession.getSnapshot().document;
    const receipt = studioSession.dispatch({
      type: "document.edit",
      action: { type: "setCensorSegments", segments },
    });
    return receipt.accepted && studioSession.getSnapshot().document !== before;
  }, [studioSession]);

  const setSegments = useCallback((next: TimelineSegment[]) => {
    studioSession.dispatch({ type: "segments.replace", segments: next });
  }, [studioSession],
  );

  const updateParagraphText = useCallback((indices: number[], newText: string) => {
    const nextSlice = replaceSubtitleParagraphText(
      getStudioDocument().transcriptSlice,
      indices,
      newText,
    );
    studioSession.dispatch({
      type: "document.edit",
      action: { type: "setTranscriptSlice", transcriptSlice: nextSlice },
    });
  }, [getStudioDocument, studioSession],
  );

  // A row command is one undo step: its actions (the slice, then the censor marks and Word-Keyed
  // edits that follow its words) dispatched under one coalesce key.
  const runCaptionRowCommand = useCallback((command: CaptionRowCommand): "applied" | "stale" => {
    const actions = captionRowCommandActions(getStudioDocument(), command);
    if (actions === "stale") return "stale";
    if (actions.length === 0) return "applied";
    const coalesceKey = `caption-row:${crypto.randomUUID()}`;
    for (const action of actions) studioSession.dispatch({ type: "document.edit", action, coalesceKey });
    studioSession.dispatch({ type: "gesture.end" });
    return "applied";
  }, [getStudioDocument, studioSession]);

  const editCaptionRow = useCallback(
    (slice: readonly TranscriptUtterance[], row: CaptionRow, text: string) => runCaptionRowCommand({ type: "edit", slice, row, text }),
    [runCaptionRowCommand],
  );
  const replaceCaptionWords = useCallback(
    (slice: readonly TranscriptUtterance[], edits: readonly { readonly row: CaptionRow; readonly text: string }[]) =>
      runCaptionRowCommand({ type: "replace", slice, edits }),
    [runCaptionRowCommand],
  );
  const addCaptionRowAfter = useCallback(
    (slice: readonly TranscriptUtterance[], row: CaptionRow) => runCaptionRowCommand({ type: "add-after", slice, row }),
    [runCaptionRowCommand],
  );
  const deleteCaptionRow = useCallback(
    (slice: readonly TranscriptUtterance[], row: CaptionRow) => runCaptionRowCommand({ type: "delete", slice, row }),
    [runCaptionRowCommand],
  );

  const mergeCaptionRowWithNext = useCallback((slice: readonly TranscriptUtterance[], row: CaptionRow, next: CaptionRow): "applied" | "stale" => {
    if (slice !== getStudioDocument().transcriptSlice) return "stale";
    if (mergeCrossesSceneSplit(slice, row, next, segments, effectiveClipStartSec)) {
      toaster.create({
        type: "error",
        title: "Subtitles cannot be merged across scenes",
        description: "Remove the scene split first, then merge these subtitle lines.",
      });
      return "applied";
    }
    return runCaptionRowCommand({ type: "merge-next", slice, row, next });
  }, [effectiveClipStartSec, getStudioDocument, runCaptionRowCommand, segments]);

  const setPlaybackRate = useCallback((rate: number) => {
    studioSession.dispatch({ type: "playback.set-rate", rate });
  }, [studioSession],
  );

  const togglePlay = useCallback(() => {
    studioSession.dispatch({ type: "playback.toggle" });
  }, [studioSession]);

  // `t` is EDITED-timeline seconds (the clock's own unit) — converted to an
  // absolute source second via the map, then to the active file's own
  // local time, so a seek can never land inside a cut (editedToSource only
  // ever returns kept-segment seconds; see edit-ranges.ts).
  const seekTo = useCallback((t: number) => {
    studioSession.dispatch({ type: "playback.seek", editedTimeSec: t });
  }, [studioSession],
  );

  // Split stays client-only (vizard-parity.md Phase B step 9) — it only
  // ever defines selection boundaries within the `segments` array, which is
  // still stored clip-relative-to-source (see edited-timeline.ts's doc
  // comment on `projectSegmentToEdited`). The playhead itself is EDITED
  // time, so it's converted back to that same source-relative convention
  // before searching for the segment it falls in.
  const splitAtPlayhead = useCallback(() => {
    const editedTime = playbackClock.getSnapshot();
    // Same base rule as deleteSelectedSegment's fix 8 below: `segments` are
    // authored against the EFFECTIVE clip start (`effectiveClipStartSec`),
    // not `doc.clipStartSec` — the two can disagree momentarily right after a
    // trim if this runs before the resegment dispatch settles.
    const unsnappedSourceSec = editedToSource(editedTimeMap, editedTime);
    const unsnappedRelativeTime = unsnappedSourceSec - effectiveClipStartSec;
    const active = segments.find(
      (s) => unsnappedRelativeTime >= s.startSec && unsnappedRelativeTime <= s.endSec,
    );
    if (!active) return;
    const snappedSourceSec = timelineSnapping
      ? nearestTimedWordBoundary(
          utterances,
          unsnappedSourceSec,
          effectiveClipStartSec + active.startSec,
          effectiveClipStartSec + active.endSec,
        )
      : unsnappedSourceSec;
    const sourceRelativeTime = snappedSourceSec - effectiveClipStartSec;
    if (
      sourceRelativeTime <= active.startSec + 0.1 ||
      sourceRelativeTime >= active.endSec - 0.1
    ) return;

    const newSegments = segments.flatMap((s) => {
      if (s.id !== active.id) return [s];
      return [
        {
          ...s,
          label: labelForTimelineSegment(
            utterances,
            effectiveClipStartSec,
            s.startSec,
            sourceRelativeTime,
            s.label,
          ),
          endSec: sourceRelativeTime,
        },
        {
          id: `${s.id}-b`,
          label: labelForTimelineSegment(
            utterances,
            effectiveClipStartSec,
            sourceRelativeTime,
            s.endSec,
            s.label,
          ),
          startSec: sourceRelativeTime,
          endSec: s.endSec,
        },
      ];
    });
    setSegments(newSegments);
  }, [
    segments,
    playbackClock,
    setSegments,
    editedTimeMap,
    effectiveClipStartSec,
    timelineSnapping,
    utterances,
  ]);

  // Vizard-parity Phase B step 9: Backspace/Delete on a selected segment
  // persists the cut through `doc.deletedRanges` (undoable, saved with the document,
  // renders invalidated — see clip.service.ts) instead of the old
  // cosmetic-only array splice. The `segments` array itself is left
  // untouched: once `deletedRanges` covers a segment's whole source range,
  // it simply stops being drawn (edited-timeline.ts's
  // `projectSegmentToEdited` returns null for it) — reverting the range
  // (see `revertDeletedRange`) makes it reappear for free, with no separate
  // "segments" undo step needed.
  const deleteSelectedSegment = useCallback(() => {
    if (!selectedSegmentId) return;
    const seg = segments.find((s) => s.id === selectedSegmentId);
    if (!seg) {
      // Stale selection (segment no longer exists) — nothing to reject, so
      // clearing it here is just cleanup, not the "blocked delete" case
      // fix 9 cares about below.
      setSelectedSegmentId(null);
      return;
    }

    // Fix 8: `segments` (built server-side at load, or client-side by the
    // `resegment` dispatch after a trim — see edited-timeline.ts's
    // `buildSegmentsFromUtterances`) are built against the EFFECTIVE clip
    // start (`effectiveClipStartSec` below), which is NOT always
    // `doc.clipStartSec` (the persisted, raw `clip.startSec`): they can
    // disagree right after a trim, before the resegment dispatch settles. Rebase
    // against the SAME base the segments were actually built from, not the
    // document's, so the absolute range handed to `deleteRange` can't
    // silently shift by however far the two happen to disagree.
    const range: SourceRange = {
      startSec: effectiveClipStartSec + seg.startSec,
      endSec: effectiveClipStartSec + seg.endSec,
    };
    const window = { startSec: doc.clipStartSec, endSec: doc.clipEndSec };
    const { blocked } = computeDeleteCandidate(doc.deletedRanges, window, range,
    );
    if (blocked) {
      toaster.create({
        type: "error",
        title: "Can't delete the only remaining content",
        description: "Keep at least one segment in the clip.",
      });
      // Fix 9: a REJECTED delete must not clear the user's selection —
      // only a delete that actually goes through does (below). Otherwise
      // the error toast is followed by the selected block silently
      // deselecting, which reads as "the delete happened" when it didn't.
      return;
    }

    setSelectedSegmentId(null);
    studioSession.dispatch({
      type: "document.edit",
      action: { type: "deleteRange", range },
    });
  }, [
    selectedSegmentId,
    segments,
    effectiveClipStartSec,
    doc.clipStartSec,
    doc.clipEndSec,
    doc.deletedRanges,
    studioSession,
  ]);

  const revertDeletedRange = useCallback((range: SourceRange) => {
    studioSession.dispatch({
      type: "document.edit",
      action: { type: "revertRange", range },
    });
  }, [studioSession],
  );

  // Vizard-parity Phase B step 11: deletes an arbitrary absolute-source-
  // second range selected in the transcript panel (as opposed to
  // `deleteSelectedSegment`'s timeline-segment range) — same isEmpty guard
  // (shared via `computeDeleteCandidate`), same undoable `deleteRange`
  // dispatch. Returns whether the delete actually went through so the
  // caller (transcript-panel.tsx) knows whether to clear its own selection
  // state — mirroring fix 9's "a rejected delete must not clear the
  // selection" rule above.
  const deleteSourceRange = useCallback(
    (range: SourceRange): boolean => {
      const window = { startSec: doc.clipStartSec, endSec: doc.clipEndSec };
      const { candidateRanges, blocked } = computeDeleteCandidate(
        doc.deletedRanges,
        window,
        range,
      );
      if (blocked) {
        toaster.create({
          type: "error",
          title: "Can't delete the only remaining content",
          description: "Keep at least one segment in the clip.",
        });
        return false;
      }
      // Guard 4 (vizard-parity.md §4 step 11): the selection is already
      // fully covered by existing deletedRanges — dispatching would be a
      // guaranteed no-op the reducer would just bounce back (jsonEqual
      // check in `applyEditorAction`'s "deleteRange" branch). The panel
      // itself should never reach this path (an all-deleted selection shows
      // Revert, not Delete), but skip the dispatch defensively rather than
      // relying on that alone.
      if (deletedRangesEqual(candidateRanges, doc.deletedRanges, window)) {
        return false;
      }
      studioSession.dispatch({
        type: "document.edit",
        action: { type: "deleteRange", range },
      });
      return true;
    },
    [doc.clipStartSec, doc.clipEndSec, doc.deletedRanges, studioSession],
  );

  // Speech cleanup's Apply. `detected` is the batch of cuts the review
  // already finalized for the person's selection — what's shown before Apply
  // is exactly what gets unioned and dispatched here, never recomputed.
  // Unions with the existing manual
  // `deletedRanges` (never replaces them — a manual cut always survives)
  // and reuses the same isEmpty guard/toast every other delete path uses,
  // via `computeDeleteCandidate`'s multi-range form. One `setDeletedRanges`
  // dispatch = one undo step, so ⌘Z restores exactly the pre-Apply
  // deletedRanges (manual cuts included) in a single action.
  const applyDetectedCuts = useCallback(
    (detected: SourceRange[]): boolean => {
      if (detected.length === 0) return false;
      const { candidateRanges, blocked } = computeDeleteCandidate(
        doc.deletedRanges,
        clipWindow,
        detected,
      );
      if (blocked) {
        toaster.create({
          type: "error",
          title: "Can't delete the only remaining content",
          description: "Keep at least one segment in the clip.",
        });
        return false;
      }
      // Guard against a stale review whose cuts add nothing new.
      if (deletedRangesEqual(candidateRanges, doc.deletedRanges, clipWindow)) {
        return false;
      }
      const receipt = studioSession.dispatch({
        type: "document.edit",
        action: { type: "setDeletedRanges", ranges: candidateRanges },
      });
      if (!receipt.accepted) {
        toaster.create({ type: "error", ...refusedEditToast(receipt) });
        return false;
      }
      return true;
    },
    [doc.deletedRanges, clipWindow, studioSession],
  );

  // Vizard-parity Phase B step 10: word-level Correct — changes only ONE
  // word's text via the reducer's non-retiming `updateWordText` action
  // (distinct from the caption row edits above, which may re-time a row). This is what the
  // transcript panel's double-click-to-correct UI dispatches; no
  // coalesceKey is passed, so every correction is its own undo step.
  const updateWord = useCallback((utteranceIndex: number, wordIndex: number, text: string) => {
    studioSession.dispatch({
      type: "document.edit",
      action: { type: "updateWordText", utteranceIndex, wordIndex, text },
    });
  }, [studioSession],
  );

  // Vizard-parity Phase B step 13 (in-studio trim): commits a drag on either
  // timeline trim handle. `newStartSec`/`newEndSec` arrive already
  // word-snapped and guard-clamped (min/max duration, source-duration
  // ceiling — see timeline.tsx's handles), so this only needs to turn them
  // into a document mutation: rebuild transcriptSlice from the FULL project
  // transcript for the new window (the same primitives the server's own
  // boundary paths use — see buildTranscriptSliceForWindow's doc comment),
  // then dispatch ONE composite `trimClip` action (bounds + slice, one undo
  // step covering deletedRanges/textLayers rebase too) plus a silent
  // `resegment` so the timeline's utterance blocks rebuild against the new
  // window in the SAME state update — see unified-editor-history.ts's
  // `resegment` doc comment for why that doesn't cost a second ⌘Z press.
  //
  // `loadTrimTranscript` is normally already resolved from cache by the
  // time a drag ends (the handle prefetches on pointerdown) — awaiting it
  // here is a safety net for a commit that somehow races ahead of that
  // fetch, not the common path.
  const commitTrim = useCallback(
    async (newStartSec: number, newEndSec: number) => {
      const { rawUtterances } = await loadTrimTranscript(clipInfo.projectId, transport.reads);
      const rawSlice = buildTranscriptSliceForWindow(rawUtterances, {
        startSec: newStartSec,
        endSec: newEndSec,
      });
      // Phase B closing review finding 1: `rawSlice` is built purely from
      // the RAW project transcript, which carries none of this session's
      // word-level corrections (updateWordText) — merging the CURRENT doc's
      // corrected words back in is what stops a trim from silently
      // discarding them (see mergeCorrectedWordsIntoWindow's own doc
      // comment for the exact matching rule).
      const newSlice = mergeCorrectedWordsIntoWindow(rawSlice, doc.transcriptSlice,
      );
      // Same effective-timing pass the `effectiveTiming` memo above runs —
      // computed explicitly here (not read from that memo) because segments
      // need to be built against the window this dispatch is ABOUT to
      // produce, in the SAME synchronous state update, not next render.
      const newEffective = getEffectiveClipTiming({
        utterances: newSlice,
        startSec: newStartSec,
        endSec: newEndSec,
        tailPadSec: 0,
      });
      const newSegments = buildSegmentsFromUtterances(
        newEffective.transcriptSlice,
        newEffective.startSec,
        newEffective.durationSec,
      );
      await studioSession.perform({
        type: "trim",
        startSec: newStartSec,
        endSec: newEndSec,
        transcriptSlice: newSlice,
        segments: newSegments,
      });
    },
    [clipInfo.projectId, doc.transcriptSlice, studioSession, transport.reads],
  );

  // Cloud checkpoint and reset barriers are projected by the session.
  const trimHandlesDisabled = saveState === "saving" || resetState === "resetting";

  const applyHistoryIntent = useCallback(
    (type: "history.undo" | "history.redo") => {
      studioSession.dispatch({ type });
    },
    [studioSession],
  );

  const handleUndo = useCallback(() => {
    applyHistoryIntent("history.undo");
  }, [applyHistoryIntent]);

  const latestHistoryStep = useCallback(() => studioSession.latestHistoryStep(), [studioSession]);

  const undoHistoryStep = useCallback(
    (step: HistoryStep) => {
      studioSession.dispatch({ type: "history.undo", onlyStep: step });
    },
    [studioSession],
  );

  const handleRedo = useCallback(() => {
    applyHistoryIntent("history.redo");
  }, [applyHistoryIntent]);

  // A degraded owner is never blocked by Take over (it has no such control), so its copy must not offer it.
  const canTakeOver = ownership.kind !== "degraded";
  const checkpointCloud = useCallback(
    () =>
      checkpointCloudWithin(
        () => studioSession.perform({ type: "checkpoint-cloud" }),
        undefined,
        canTakeOver,
      ),
    [studioSession, canTakeOver],
  );
  const getCloudRevision = useCallback(() => studioSession.getSnapshot().cloud.revision, [studioSession]);
  const deviceDraftDegraded = durability.device === "degraded";

  const handleSave = useCallback(async () => {
    const result = await studioSession.perform({ type: "checkpoint-cloud" });
    if (result.kind === "cloud-current") return;
    toaster.create({
      type: "error",
      ...saveToastFor(result, deviceDraftDegraded, canTakeOver),
    });
  }, [studioSession, deviceDraftDegraded, canTakeOver]);

  const leavingRef = useRef(false);
  const [leavingStudio, setLeavingStudio] = useState(false);
  // Where the person asked to go while their edits are held nowhere (see `leaveNeedsConfirmation`).
  const [confirmLeaveHref, setConfirmLeaveHref] = useState<string | null>(null);
  // The retry may land while the dialog is open: nothing is at risk then, so the question goes away and the person stays.
  const leaveStillRisky = leaveNeedsConfirmation({ cloud, durability });
  useEffect(() => {
    if (!leaveStillRisky) setConfirmLeaveHref(null);
  }, [leaveStillRisky]);
  const goTo = useCallback(
    (href: string) => {
      // The page stays pending until the route changes; the unmount close need not wait again.
      markLeaving();
      router.push(href);
    },
    [router, markLeaving],
  );
  const leaveStudio = useCallback(
    async (href: string) => {
      if (leavingRef.current) return;
      leavingRef.current = true;
      setLeavingStudio(true);
      let decision: "leave" | "confirm";
      try {
        decision = await checkpointBeforeLeaving(studioSession);
      } finally {
        leavingRef.current = false;
      }
      if (decision === "confirm") {
        setLeavingStudio(false);
        setConfirmLeaveHref(href);
        return;
      }
      goTo(href);
    },
    [studioSession, goTo],
  );

  const handleExport = useCallback(async (options: StudioExportOptions) => {
    if (compositionPlanStatus === "invalid" || compositionPlanStatus === "blocked") {
      toaster.create({
        type: "error",
        title: "Export blocked",
        description: "Fix the invalid composition before exporting.",
      });
      return;
    }
    setExportState("exporting");
    try {
      const prepared = await studioSession.perform({
        type: "prepare-cloud-revision",
      });
      if (prepared.kind === "cloud-blocked" && prepared.reason === "unsaved-in-another-tab") {
        throw new StudioExportRequestError("export_refused", anotherTabCopy(prepared.reason, canTakeOver));
      }
      if (prepared.kind === "cloud-blocked" && prepared.reason === "editing-in-another-tab") {
        throw new StudioExportRequestError("export_refused", anotherTabCopy(prepared.reason, canTakeOver));
      }
      if (prepared.kind !== "cloud-prepared") {
        throw new Error("save failed before export");
      }
      const api = requireStudioApi(studioApi);
      if (!exportIntent) throw new Error("Select a Workspace to continue.");
      let created: Awaited<ReturnType<typeof createStudioExport>>;
      try {
        created = await createStudioExport(api, exportIntent, {
          projectId: clipInfo.projectId,
          clipId: clipInfo.id,
          expectedRevision: prepared.revision,
          aspectRatios: options.aspectRatios,
          resolution: options.resolution,
        });
      } catch (failure) {
        const body = apiFailureBody(failure);
        if (apiFailureStatus(failure) === 409 && body.error !== "workspace_selection_changed") {
          throw new StudioExportRequestError("editor_revision_conflict");
        }
        if (body.error === "censor_segments_stale") {
          throw new StudioExportRequestError("censor_segments_stale");
        }
        if (typeof body.error === "string" && STUDIO_EXPORT_REFUSAL_CODES.has(body.error)) {
          const upgrade = upgradePromptFromFailure(body);
          if (upgrade) openUpgrade(upgrade);
          throw new StudioExportRequestError(
            "export_refused",
            typeof body.message === "string" ? body.message : null,
          );
        }
        throw new StudioExportRequestError("export_queue_failed");
      }
      setExportState("queued");
      const lowered = deliveredResolutionNotice(created.output);
      if (lowered) toaster.create({ type: "info", ...lowered });
      // The export is queued: the clip now has a render in flight, so its layout read changes from "chosen when exported"
      // and proxy polling wakes on the fast cadence.
      studioSession.dispatch({ type: "preview.refresh-layout-evidence" });
      studioSession.dispatch({ type: "preview.refresh-proxy" });
      router.push(
        `/projects/${clipInfo.projectId}/clips/${clipInfo.id}/exports/${created.export.id}`,
      );
    } catch (error) {
      setExportState("idle");
      toaster.create({
        type: "error",
        title: "Export failed",
        description:
          error instanceof StudioExportRequestError && error.code === "editor_revision_conflict"
            ? "The clip changed in another session. Reload before exporting."
            : error instanceof StudioExportRequestError && error.code === "censor_segments_stale"
              ? "Review or remove stale Auto Censor segments before exporting."
            : error instanceof StudioExportRequestError && error.code === "export_refused"
              ? error.serverMessage ?? "Something in this clip can't be exported yet."
            : "The render couldn't be queued. Try again.",
      });
    }
  }, [
    compositionPlanStatus,
    studioSession,
    studioApi,
    exportIntent,
    clipInfo.projectId,
    clipInfo.id,
    router,
    openUpgrade,
    canTakeOver,
  ],
  );

  // ─── Reset to original (vizard-parity.md Phase A step 4) ────────────────
  const handleReset = useCallback(async () => {
    if (resetState === "resetting" || !hasWriteOwnership) return;
    setResetState("resetting");
    transport.resetReport.removedMissingMedia = 0;
    try {
      const result = await studioSession.perform({ type: "reset-to-original" });
      if (result.kind !== "reset-complete") {
        throw new Error(
          result.kind === "cloud-blocked" ? result.reason : "reset unavailable",
        );
      }
      suppressNavigationWarning();
      const leftOut = missingMediaToast(transport.resetReport.removedMissingMedia);
      if (leftOut) toaster.create({ type: "info", ...leftOut });
      onResetComplete();
    } catch {
      toaster.create({
        type: "error",
        title: "Reset failed",
        description: "This clip couldn't be reset to its original version. Try again.",
      });
    } finally {
      setResetState((s) => (s === "resetting" ? "idle" : s));
    }
  }, [hasWriteOwnership, resetState, studioSession, suppressNavigationWarning, onResetComplete, transport]);

  const handleTakeOverEditing = useCallback(() => {
    void studioSession.perform({ type: "take-over" }).then((result) => {
      if (result.kind !== "ownership-acquired") {
        toaster.create({
          type: "error",
          title: "Could not take over editing",
          description: "Try again in a moment. Your open draft has not been changed.",
        });
      }
    });
  }, [studioSession]);

  const handleKeepCloudDraft = useCallback(() => {
    if (!sessionDraftConflict) return;
    void studioSession
      .perform({ type: "resolve-conflict", choice: "cloud" })
      .then((result) => {
        if (result.kind === "conflict-resolved-degraded") {
          toaster.create({
            type: "warning",
            title: "Cloud version kept with reduced recovery",
            description:
              "Cloud editing can continue, but this browser could not remove its obsolete device draft.",
          });
          return;
        }
        if (result.kind !== "conflict-resolution-blocked") return;
        toaster.create({
          type: "error",
          title: "Cloud choice could not be completed",
          description: "Another tab took ownership. Reload before choosing a version.",
        });
      });
  }, [sessionDraftConflict, studioSession]);

  const saveIssue = useMemo(
    () => (saveState === "blocked" ? saveIssueFor(cloud, status) : null),
    [saveState, cloud, status],
  );
  const removeMissingMediaRef = useRef(0);
  // Local edits are never discarded without an explicit choice.
  const { confirm: confirmDiscard, dialog: discardDialog } = useConfirm();
  const saveIssueActions = useMemo<SaveIssueSessionActions>(
    () => ({
      retry: () => {
        void studioSession.perform({ type: "retry-cloud-save" });
      },
      loadLastSaved: () => {
        void (async () => {
          const confirmed = await confirmDiscard({
            title: "Discard your unsaved changes?",
            description:
              "The clip goes back to its last saved version. You can still undo this until you leave the Studio.",
            confirmLabel: "Discard changes",
            destructive: true,
          });
          if (!confirmed) return;
          const result = await studioSession.perform({ type: "revert-to-cloud" });
          if (result.kind === "cloud-reverted") return;
          toaster.create({
            type: "error",
            title: "Could not load the last saved version",
            description:
              "Wait for the current save to finish, then try again. Your edits have not been changed.",
          });
        })();
      },
      removeMissingMedia: (layers) => {
        // Exactly the layers the refusal named, as one undo step: scene deletes and the edit share one coalesce key.
        const document = studioSession.getSnapshot().document as EditorDocument;
        const { sceneBlockIds, studioEdits: next } = withoutMissingMedia(document, layers);
        const coalesceKey = `remove-missing-media:${++removeMissingMediaRef.current}`;
        for (const id of sceneBlockIds) {
          studioSession.dispatch({ type: "document.edit", action: { type: "deleteSceneBlock", id }, coalesceKey });
        }
        studioSession.dispatch({ type: "document.edit", action: { type: "setStudioEdits", studioEdits: next }, coalesceKey });
        studioSession.dispatch({ type: "gesture.end" });
        // Removing the cause answers a stopped save, so commit now, as Retry does.
        void studioSession.perform({ type: "checkpoint-cloud" });
      },
      resolveConflict: (choice) => {
        void (async () => {
          if (
            choice === "cloud" &&
            !(await confirmDiscard({
              title: "Discard your unsaved changes?",
              description:
                "Your edits on this device are replaced by the newer version. This can't be undone.",
              confirmLabel: "Load latest",
              destructive: true,
            }))
          ) {
            return;
          }
          await studioSession.perform({ type: "resolve-conflict", choice });
        })();
      },
    }),
    [studioSession, confirmDiscard],
  );

  const handleRecoverConflictingDraft = useCallback(() => {
    if (!sessionDraftConflict) return;
    void studioSession
      .perform({ type: "resolve-conflict", choice: "device" })
      .then(() => undefined);
  }, [sessionDraftConflict, studioSession]);


  const selectCaption = useCallback(() => {
    setCaptionSelected(true);
    setSelectedTextLayerId(null);
    setSelectedMusicBlockId(null);
    setSelectedMotionGraphicId(null);
    setSelectedMediaOverlayId(null);
    setSelectedSeamSourceMs(null);
    setSelectedAnimationBlockId(null);
    // `selectedSegmentId` sits outside the caption<->text-layer
    // single-selection invariant these two setters otherwise enforce — left
    // set here, a stale segment selection survives selecting the caption
    // and a subsequent Delete/Backspace would delete THAT segment instead
    // of doing anything caption-related.
    setSelectedSegmentId(null);
    setActiveTool("captions");
  }, []);

  const deselectCaption = useCallback(() => {
    setCaptionSelected(false);
    setActiveTool((prev) => (prev === "captions" ? null : prev));
  }, []);

  const selectTextLayer = useCallback((id: string) => {
    setSelectedTextLayerId(id);
    setSelectedMusicBlockId(null);
    setSelectedMotionGraphicId(null);
    setSelectedMediaOverlayId(null);
    setSelectedSeamSourceMs(null);
    setSelectedAnimationBlockId(null);
    setCaptionSelected(false);
    // See selectCaption's comment above — same gap, same fix.
    setSelectedSegmentId(null);
    setActiveTool("text");
  }, []);

  const deselectTextLayer = useCallback(() => {
    setSelectedTextLayerId(null);
    setActiveTool((prev) => (prev === "text" ? null : prev));
  }, []);

  // Delete/Backspace with a text layer selected deletes THAT layer, not a
  // timeline segment — mirrors text-panel.tsx's `removeLayer` but lives
  // here so the keyboard handler (which has no direct handle on the panel)
  // can call it.
  const deleteSelectedTextLayer = useCallback(() => {
    if (!selectedTextLayerId) return;
    const id = selectedTextLayerId;
    setStudioEdits((prev) => ({
      ...prev,
      textLayers: prev.textLayers.filter((layer) => layer.id !== id),
    }));
    // Back to Text → Presets (title-text spec section 6), not a closed panel.
    setSelectedTextLayerId(null);
    setActiveTool("text");
  }, [selectedTextLayerId, setStudioEdits]);

  const selectMusicBlock = useCallback((id: string) => {
    setSelectedMusicBlockId(id);
    setSelectedTextLayerId(null);
    setSelectedMotionGraphicId(null);
    setSelectedMediaOverlayId(null);
    setSelectedSeamSourceMs(null);
    setSelectedAnimationBlockId(null);
    setCaptionSelected(false);
    setSelectedSegmentId(null);
    setActiveTool("music");
  }, []);

  const deselectMusicBlock = useCallback(() => {
    setSelectedMusicBlockId(null);
    setActiveTool((prev) => (prev === "music" ? null : prev));
  }, []);

  // Undo, a cut that rebases a block away, or the panel's remove can delete
  // the selected block; a stale id would swallow the next Delete.
  const musicBlocks = studioEdits.music.blocks;
  useEffect(() => {
    if (selectedMusicBlockId && !musicBlocks.some((block) => block.id === selectedMusicBlockId)) {
      deselectMusicBlock();
    }
  }, [musicBlocks, selectedMusicBlockId, deselectMusicBlock]);

  const deleteSelectedMusicBlock = useCallback(() => {
    if (!selectedMusicBlockId) return;
    const id = selectedMusicBlockId;
    setStudioEdits((prev) => ({
      ...prev,
      music: { ...prev.music, blocks: prev.music.blocks.filter((block) => block.id !== id) },
    }));
    deselectMusicBlock();
  }, [selectedMusicBlockId, setStudioEdits, deselectMusicBlock]);

  // ─── Motion Graphic selection (motion-graphics spec 2.9) ───
  const selectMotionGraphic = useCallback((id: string) => {
    setSelectedMotionGraphicId(id);
    setSelectedTextLayerId(null);
    setSelectedMusicBlockId(null);
    setSelectedMediaOverlayId(null);
    setSelectedSeamSourceMs(null);
    setSelectedAnimationBlockId(null);
    setCaptionSelected(false);
    setSelectedSegmentId(null);
    setActiveTool("graphics");
    showGraphicsPanelView("settings");
  }, []);

  const deselectMotionGraphic = useCallback(() => {
    setSelectedMotionGraphicId(null);
    showGraphicsPanelView("library");
    setActiveTool((prev) => (prev === "graphics" ? null : prev));
  }, []);

  const removeMotionGraphic = useCallback((id: string) => {
    setStudioEdits((prev) => ({ ...prev, motionGraphics: removeMotionGraphicFrom(prev.motionGraphics, id) }));
    const nextSelection = selectionAfterRemove(selectedMotionGraphicId, id);
    if (nextSelection !== selectedMotionGraphicId) {
      setSelectedMotionGraphicId(nextSelection);
      showGraphicsPanelView("library");
    }
  }, [selectedMotionGraphicId, setStudioEdits]);

  // Undo or a cut that rebases the selected graphic away: drop the stale id (it would swallow the
  // next Delete) and show the library, leaving the panel open.
  const motionGraphics = studioEdits.motionGraphics;
  useEffect(() => {
    if (selectedMotionGraphicId && !motionGraphics.some((graphic) => graphic.id === selectedMotionGraphicId)) {
      setSelectedMotionGraphicId(null);
      showGraphicsPanelView("library");
    }
  }, [motionGraphics, selectedMotionGraphicId]);
  // ─── end Motion Graphic selection ───

  // ─── Media Overlay selection (asset library ticket 18) ───
  // Selecting an overlay clears every other selection; it works read-only too (no command is offered there).
  const selectMediaOverlay = useCallback((id: string | null) => {
    setSelectedMediaOverlayId(id);
    if (!id) return;
    setSelectedTextLayerId(null);
    setSelectedMusicBlockId(null);
    setSelectedMotionGraphicId(null);
    setSelectedSeamSourceMs(null);
    setSelectedAnimationBlockId(null);
    setCaptionSelected(false);
    setSelectedSegmentId(null);
  }, []);
  // Undo, a cut or a removal can take the selected overlay away; a stale id would swallow the next Delete.
  const mediaOverlays = studioEdits.mediaOverlays;
  useEffect(() => {
    if (selectedMediaOverlayId && !mediaOverlays.some((overlay) => overlay.id === selectedMediaOverlayId)) {
      setSelectedMediaOverlayId(null);
    }
  }, [mediaOverlays, selectedMediaOverlayId]);
  // Every file an overlay uses (loaded, restored from a draft, added, brought back by undo) gets a URL freshness bound.
  useEffect(() => {
    const fileIds = new Set(mediaOverlays.map((overlay) => overlay.asset.id));
    setStudioVisualAssets((current) => withOverlayAccessBound(current, fileIds, studioLoadedAtMs));
  }, [mediaOverlays, studioLoadedAtMs]);

  // ─── Seam selection (transitions) ───
  // Selecting a seam clears every other selection and opens no tool (the lane's marker opens the Transitions tool).
  const selectSeam = useCallback((sourceMs: number | null) => {
    setSelectedSeamSourceMs(sourceMs);
    if (sourceMs === null) return;
    setSelectedTextLayerId(null);
    setSelectedMusicBlockId(null);
    setSelectedMotionGraphicId(null);
    setSelectedMediaOverlayId(null);
    setSelectedAnimationBlockId(null);
    setCaptionSelected(false);
    setSelectedSegmentId(null);
  }, []);
  // A cut, an undo or a layout change can take the seam away; a stale key would swallow the next Delete. Only a
  // live plan decides (no track yet is not "gone"). A seam with a matched record is held by the record's key, so a
  // boundary that shifts within the tolerance of the record keeps the selection. This sets state only when the key
  // really changes.
  useEffect(() => {
    if (selectedSeamSourceMs === null || !layoutTrack) return;
    const next = selectionAfterPlanChange(layoutTrack.seams, selectedSeamSourceMs);
    if (next !== selectedSeamSourceMs) setSelectedSeamSourceMs(next);
  }, [layoutTrack, selectedSeamSourceMs]);
  // Delete or Backspace on the selected seam is None for it: the record goes, or a `none` record keeps Auto off it.
  const deleteSelectedSeam = useCallback(() => {
    if (selectedSeamSourceMs === null || !layoutTrack) return;
    const current = getStudioDocument().studioEdits.transitions;
    const edit = removeSelectedTransition({ transitions: current, seams: layoutTrack.seams, selectedKey: selectedSeamSourceMs });
    if (edit.ok && edit.transitions !== current) setStudioEdits((prev) => ({ ...prev, transitions: edit.transitions }));
  }, [selectedSeamSourceMs, layoutTrack, getStudioDocument, setStudioEdits]);
  // ─── end Seam selection ───

  // ─── Animation Block selection (transitions T12) ───
  // Selecting a block clears every other selection (the seam's too) and shows the Transitions tool's Animation tab.
  const selectAnimationBlock = useCallback((id: string | null) => {
    setSelectedAnimationBlockId(id);
    if (!id) return;
    setSelectedTextLayerId(null);
    setSelectedMusicBlockId(null);
    setSelectedMotionGraphicId(null);
    setSelectedMediaOverlayId(null);
    setSelectedSeamSourceMs(null);
    setCaptionSelected(false);
    setSelectedSegmentId(null);
    showTransitionsPanelTab("animation");
    setActiveTool("transitions");
  }, []);
  // Undo, a cut that rebases the block away or its removal can take the selected block; a stale id would swallow the next Delete.
  const animationBlocks = studioEdits.animations.blocks;
  useEffect(() => {
    if (selectedAnimationBlockId && !animationBlocks.some((block) => block.id === selectedAnimationBlockId)) {
      setSelectedAnimationBlockId(null);
    }
  }, [animationBlocks, selectedAnimationBlockId]);
  const deleteSelectedAnimationBlock = useCallback(() => {
    if (!selectedAnimationBlockId) return;
    const id = selectedAnimationBlockId;
    setStudioEdits((prev) => {
      const blocks = removeAnimationBlock(prev.animations.blocks, id);
      return blocks === prev.animations.blocks ? prev : { ...prev, animations: { ...prev.animations, blocks } };
    });
    setSelectedAnimationBlockId(null);
  }, [selectedAnimationBlockId, setStudioEdits]);
  // ─── end Animation Block selection ───

  // D / S / Ctrl+B with a Music Block selected cut the block when the playhead
  // sits inside it; anywhere else the shortcut keeps splitting the segment.
  const splitSelectedMusicBlock = useCallback((): boolean => {
    if (!selectedMusicBlockId) return false;
    const document = getStudioDocument();
    const blocks = document.studioEdits.music.blocks;
    if (!blocks.some((block) => block.id === selectedMusicBlockId)) return false;
    const clipDurationSec = editedTimeMap.editedDurationSec;
    const playheadSec = compositeToBaseEdited(document, playbackClock.getSnapshot());
    const result = splitMusicBlock(
      blocks,
      selectedMusicBlockId,
      playheadSec,
      clipDurationSec,
      crypto.randomUUID(),
    );
    if (!result.ok) {
      if (result.reason === "limit") {
        toaster.create({
          type: "error",
          title: "The music lane is full",
          description: "Delete a block before splitting another.",
        });
        return true;
      }
      return false;
    }
    setStudioEdits((prev) => ({ ...prev, music: { ...prev.music, blocks: result.blocks } }));
    return true;
  }, [selectedMusicBlockId, getStudioDocument, editedTimeMap, playbackClock, setStudioEdits]);

  // The open burst of arrow-key nudges on a graphic: one undo step, closed on key up, a selection
  // change, window blur or unmount. It lives outside the shortcut effect, which re-subscribes when the
  // selection changes, so a re-subscription never forgets an open burst.
  const nudgeBurst = useMemo(() => createNudgeBurst(endCoalesce), [endCoalesce]);
  useEffect(() => {
    nudgeBurst.follow(selectedMotionGraphicId ?? selectedMediaOverlayId);
  }, [nudgeBurst, selectedMotionGraphicId, selectedMediaOverlayId]);
  useEffect(() => {
    window.addEventListener("blur", nudgeBurst.end);
    return () => {
      window.removeEventListener("blur", nudgeBurst.end);
      nudgeBurst.end();
    };
  }, [nudgeBurst]);

  // Save is the one shortcut text entry does not own: the browser's "Save page" must never open. It
  // listens in the capture phase because caption and search fields stop their keys from bubbling.
  useEffect(() => {
    function onSaveKey(e: KeyboardEvent) {
      takeSaveShortcut(e, () => {
        // The field being typed in commits on blur; save what it holds, then let typing go on.
        const restoreFocus = commitFocusedField(document.activeElement);
        void handleSave();
        restoreFocus();
      });
    }
    window.addEventListener("keydown", onSaveKey, { capture: true });
    return () => window.removeEventListener("keydown", onSaveKey, { capture: true });
  }, [handleSave]);

  // Space plays and pauses from anywhere but typing, an open picker or a modal (`isPlaybackSpace`). It
  // listens in the capture phase, before any focused control can take Space: a clicked panel button,
  // tab, tile, transcript word or timeline chip keeps focus, and Space would otherwise press it again.
  // The key up is swallowed too, since buttons and checkboxes act on Space's key up.
  useEffect(() => {
    let spaceTaken = false;
    function onSpaceDown(e: KeyboardEvent) {
      if (!isPlaybackSpace(e)) return;
      e.preventDefault();
      e.stopPropagation();
      spaceTaken = true;
      if (!e.repeat) togglePlay();
    }
    function onSpaceUp(e: KeyboardEvent) {
      if (e.key !== " " || !spaceTaken) return;
      spaceTaken = false;
      e.preventDefault();
      e.stopPropagation();
    }
    // A Space held while the window lost focus never sends its key up here; forget it, or the next
    // Space key up (on a dialog button, say) would be swallowed.
    function onBlur() {
      spaceTaken = false;
    }
    window.addEventListener("keydown", onSpaceDown, { capture: true });
    window.addEventListener("keyup", onSpaceUp, { capture: true });
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onSpaceDown, { capture: true });
      window.removeEventListener("keyup", onSpaceUp, { capture: true });
      window.removeEventListener("blur", onBlur);
    };
  }, [togglePlay]);

  // Keyboard shortcuts
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const canMutate = hasWriteOwnership && !sessionDraftConflict;
      // Text entry owns every key; a focused control owns Space, Enter and arrows; a key already
      // taken (defaultPrevented) is not a shortcut (`studio-shortcut-target.ts`).
      if (keyBelongsToTarget(e)) return;

      // A selected Media Overlay owns Delete, Backspace and Escape, and the arrows nudge it (one undo step per burst).
      if (selectedMediaOverlayId) {
        const action = mediaOverlayKeyAction(e);
        if (action?.kind === "deselect") {
          selectMediaOverlay(null);
          return;
        }
        if (action) {
          e.preventDefault();
          if (!canMutate) return;
          const id = selectedMediaOverlayId;
          if (action.kind === "remove") {
            setStudioEdits((prev) => removeMediaOverlay(prev, id));
          } else {
            nudgeBurst.begin(id);
            setStudioEdits((prev) => nudgeMediaOverlay(prev, id, action.dxPct, action.dyPct), `media-overlay-nudge-${id}`);
          }
          return;
        }
      }

      // A selected Motion Graphic owns Delete and Escape, the arrows move it while it is on screen
      // (one undo step per burst, ended on key up), and D/S/Ctrl+B never cut the video under it.
      if (selectedMotionGraphicId) {
        const current = getStudioDocument();
        const graphic = current.studioEdits.motionGraphics.find((candidate) => candidate.id === selectedMotionGraphicId);
        const playhead = playbackClock.getSnapshot();
        const onScreen = motionGraphicOnScreen(graphic, graphic ? baseEditedRangeToCompositeRanges(current, graphic.startSec, graphic.endSec) : [], playhead);
        const action = motionGraphicKeyAction(e, { onScreen });
        if (action === "deselect") {
          deselectMotionGraphic();
          return;
        }
        if (action) {
          e.preventDefault();
          if (action === "remove" && canMutate) removeMotionGraphic(selectedMotionGraphicId);
          const step = action === "nudge" ? motionGraphicNudgeStep(e) : null;
          if (step && canMutate) {
            const id = selectedMotionGraphicId;
            nudgeBurst.begin(id);
            setStudioEdits((prev) => ({ ...prev, motionGraphics: nudgeMotionGraphic(prev.motionGraphics, id, step) }), `motion-graphic-nudge-${id}`);
          }
          return;
        }
      }

      switch (e.key) {
        case "ArrowRight":
          e.preventDefault();
          seekTo(playbackClock.getSnapshot() + (e.shiftKey ? 5 : 1 / 30));
          break;
        case "ArrowLeft":
          e.preventDefault();
          seekTo(playbackClock.getSnapshot() - (e.shiftKey ? 5 : 1 / 30));
          break;
        case "d":
        case "D":
        case "s":
        case "S":
          // A selected Music Block owns the cut, and never falls through to
          // cutting the video (a held key after a split sits on the block's
          // edge); with no block selected the shortcut splits the segment.
          if (canMutate && !e.ctrlKey && !e.metaKey && !e.altKey) {
            if (selectedMusicBlockId) splitSelectedMusicBlock();
            else splitAtPlayhead();
          }
          break;
        case "b":
        case "B":
          if (canMutate && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            if (selectedMusicBlockId) splitSelectedMusicBlock();
            else splitAtPlayhead();
          }
          break;
        case "Backspace":
        case "Delete":
          // A selected text layer takes priority: `selectedSegmentId` and
          // `selectedTextLayerId` can both be stale-set at once (segment
          // selection is a raw setter the timeline calls directly, outside
          // the caption<->text-layer invariant) — without this check,
          // Delete could destroy a real document mutation (the segment)
          // while the user's visible selection is the text layer.
          if (!canMutate) break;
          if (selectedSeamSourceMs !== null) {
            deleteSelectedSeam();
          } else if (selectedAnimationBlockId) {
            deleteSelectedAnimationBlock();
          } else if (selectedTextLayerId) {
            deleteSelectedTextLayer();
          } else if (selectedMusicBlockId) {
            deleteSelectedMusicBlock();
          } else {
            deleteSelectedSegment();
          }
          break;
        case "1":
        case "Home":
          e.preventDefault();
          seekTo(0);
          break;
        case "End":
          e.preventDefault();
          seekTo(duration);
          break;
        case "+":
        case "=":
          setTimelineZoom((z) => Math.min(8, z + 0.25));
          break;
        case "-":
          setTimelineZoom((z) => zoomOutStep(z, duration));
          break;
        case "n":
        case "N":
          if (!e.ctrlKey && !e.metaKey) setTimelineSnapping((value) => !value);
          break;
        case "h":
        case "H":
          if (!e.ctrlKey && !e.metaKey) setShowTimeline((v) => !v);
          break;
        case "?":
          setShowShortcuts(true);
          break;
        case "z":
        case "Z":
          if (canMutate && (e.ctrlKey || e.metaKey) && e.shiftKey) {
            e.preventDefault();
            handleRedo();
          } else if (canMutate && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            handleUndo();
          }
          break;
        case "Escape":
          if (captionSelected) { deselectCaption(); break; }
          if (selectedTextLayerId) { deselectTextLayer(); break; }
          if (selectedMusicBlockId) { deselectMusicBlock(); break; }
          if (selectedSeamSourceMs !== null) { setSelectedSeamSourceMs(null); break; }
          if (selectedAnimationBlockId) { setSelectedAnimationBlockId(null); break; }
          setShowShortcuts(false);
          break;
      }
    }
    function onKeyUp(e: KeyboardEvent) {
      if (e.key.startsWith("Arrow")) nudgeBurst.end();
    }
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [seekTo, playbackClock, duration, splitAtPlayhead, splitSelectedMusicBlock, deleteSelectedMusicBlock, selectedMusicBlockId, deselectMusicBlock, deleteSelectedSegment, deleteSelectedTextLayer, handleUndo, handleRedo, captionSelected, deselectCaption, selectedTextLayerId, deselectTextLayer, hasWriteOwnership, sessionDraftConflict,
    selectedMotionGraphicId, deselectMotionGraphic, removeMotionGraphic, getStudioDocument, setStudioEdits, nudgeBurst,
    selectedMediaOverlayId, selectMediaOverlay, selectedSeamSourceMs, deleteSelectedSeam, selectedAnimationBlockId, deleteSelectedAnimationBlock,
  ]);

  // The timeline's thumbnail cache and hidden scrub <video> elements
  // (timeline-preview-manager.ts) live in module scope, not React state, so
  // they survive across re-renders on purpose (that's the whole point of the
  // cache) but never get released on their own. Free them once, when the
  // studio itself unmounts — not when the timeline panel is merely toggled
  // hidden, which unmounts <Timeline /> far more often.
  useEffect(() => {
    return () => {
      releaseTimelineThumbnailResources();
    };
  }, []);

  const shownSaveState = displayedSaveState(saveState, sessionSafetyDegraded);

  const mapBaseEditedToComposite = useCallback(
    (timeSec: number) => baseEditedToComposite(getStudioDocument(), timeSec),
    [getStudioDocument],
  );
  const mapBaseEditedRangeToComposite = useCallback(
    (startSec: number, endSec: number) =>
      baseEditedRangeToCompositeRanges(
        getStudioDocument(),
        startSec,
        endSec,
      ),
    [getStudioDocument],
  );
  const mapCompositeToBaseEdited = useCallback(
    (timeSec: number) => compositeToBaseEdited(getStudioDocument(), timeSec),
    [getStudioDocument],
  );
  const isInsertedSceneTime = useCallback(
    (timeSec: number) =>
      insertedSceneAtCompositeTime(getStudioDocument(), timeSec) !== null,
    [getStudioDocument],
  );

  const fields: StudioFields = {
    isPlaying, playbackRate, duration, activeTool, showTimeline, timelineSnapping, aspectRatio,
    layoutTrack, showShortcuts, timelineZoom, selectedSegmentId, transcriptSelectionRange,
    captionPreset, captionSelected, selectedTextLayerId, selectedMusicBlockId, selectedMotionGraphicId, selectedMediaOverlayId, selectedSeamSourceMs, selectedAnimationBlockId, segments, studioEdits, brollUrl,
    brollPreviewAsset,
    sceneBlocks: doc.sceneBlocks, visualAssets: studioVisualAssets, brandProfileId, brandAudio, registerVisualAsset, unregisterVisualAsset, sceneFonts, sceneTemplates, sceneWriteCapabilities, generatedImagesCapability, autoCensorPolicy, upgradePrompts,
    saveState: shownSaveState, isDocDirty, exportState, compositionPlanStatus, captionLayers, captionSceneCuts,
    resetState, canUndo, canRedo, canReset,
    editingElsewhere: draftRecoveryReady && writeOwnershipReady && !hasWriteOwnership,
    handleTakeOverEditing,
    saveIssue,
    saveIssueActions,
    editorDocument: doc,
    editorRevision: cloud.revision,
    baseEditedToComposite: mapBaseEditedToComposite,
    baseEditedRangeToComposite: mapBaseEditedRangeToComposite,
    compositeToBaseEdited: mapCompositeToBaseEdited,
    isInsertedSceneTime,
    transcript: derivedTranscript, clipInfo, mediaDeckRefs, playbackClock, displayClock, setSourceAudioEnvelope,
    sourceVideoUrl, sourcePreviewId,
    clipStartSec: effectiveClipStartSec, clipEndSec: effectiveClipEndSec, sourcePurged,
    previewVideoUrl, previewStartSec, waveformPeaksUrl, reloadPlayback,
    activeVideoUrl, activeOffsetSec, activeVideoKind, playerClipStartSec, playerClipEndSec,
    editedTimeMap, deletedRanges: doc.deletedRanges, clipWindow,
    brandLogo, speechCleanupSeed, layoutEvidence, layoutPreparing, utterances,
    updateParagraphText, editCaptionRow, replaceCaptionWords, addCaptionRowAfter, deleteCaptionRow, mergeCaptionRowWithNext,
    updateWord, deleteSourceRange, applyDetectedCuts,
    setPlaybackRate, setActiveTool, openTool, toolTarget, clearToolTarget, setShowTimeline, setTimelineSnapping, setAspectRatio,
    reportLayoutTrack, setShowShortcuts, setTimelineZoom,
    setSelectedSegmentId: chooseSegment, setTranscriptSelectionRange, setCaptionPreset, selectCaption, deselectCaption,
    selectTextLayer, deselectTextLayer, selectMusicBlock, deselectMusicBlock, splitSelectedMusicBlock, deleteSelectedMusicBlock,
    selectMotionGraphic, deselectMotionGraphic, removeMotionGraphic,
    selectMediaOverlay, selectSeam, selectAnimationBlock, deleteSelectedAnimationBlock, documentWritable: hasWriteOwnership && !sessionDraftConflict, getEditorDocument: getStudioDocument, retryMediaAccess,
    setSegments, setStudioEdits, setCaptionEmphasis, setCaptionEmojis, replaceCaptionEmojis, checkpointCloud, getCloudRevision, deviceDraftDegraded, setBrollUrl, setBrollPreviewAsset, endCoalesce,
    revertDeletedRange,
    togglePlay, seekTo, splitAtPlayhead, deleteSelectedSegment, handleSave, leaveStudio, leavingStudio, handleExport,
    reportCompositionPlanStatus, reportCaptionLayers, compositionPlanQaFixture,
    handleUndo, latestHistoryStep, undoHistoryStep, handleRedo, handleReset, commitTrim, trimHandlesDisabled,
    insertSceneBlock, moveSceneBlock, trimSceneBlock, duplicateSceneBlock, replaceSceneBlock, updateSceneMotion, deleteSceneBlock,
    setCensorSegments, censorWords, setCensorWords, updateProjectCensorTerms, replaceWorkspaceCensorWords, resetWorkspaceCensorWords, recordAutoCensorEvent,
    reads: transport.reads,
  };
  const [studioAccessSource] = useState(() => createStudioAccess(fields));
  useLayoutEffect(() => {
    studioAccessSource.publish(fields);
  });

  // Below the minimum usable width, skip the three-pane editor entirely
  // rather than rendering a transcript-less, inspector-cramped studio. All
  // hooks above have already run unconditionally, so this early return is
  // safe with respect to the rules of hooks.
  if (isViewportTooSmall) {
    return (
      <Flex minH="100dvh" align="center" justify="center" p="6" bg="studio.canvas" color="studio.fg">
        <Stack gap="5" maxW="360px" align="center" textAlign="center" animation="fade-up">
          <Flex
            w="72px"
            h="72px"
            align="center"
            justify="center"
            borderWidth="1px"
            borderStyle="dashed"
            borderColor="studio.borderStrong"
            borderRadius="l2"
            color="studio.fgSubtle"
          >
            <Monitor size={28} strokeWidth={1.5} />
          </Flex>
          <Stack gap="2" align="center">
            <Text textStyle="eyebrow" color="studio.fgMuted">
              Studio
            </Text>
            <Heading textStyle="title" fontSize="20px" color="studio.fg">
              Open the studio on a larger screen
            </Heading>
            <Text color="studio.fgMuted" fontSize="14px">
              The editor needs more room for the transcript, preview, and
              tools — try a tablet in landscape or a desktop display.
            </Text>
          </Stack>
          <Button
            size="sm"
            variant="solid"
            colorPalette="brand"
            onClick={() => router.push(`/projects/${clipInfo.projectId}`)}
          >
            Back to project
          </Button>
        </Stack>
      </Flex>
    );
  }

  return (
    <StudioContext.Provider value={studioAccessSource.access}>
      <Flex
        direction="column"
        h="100dvh"
        bg="studio.frame"
        p="2"
        gap="2"
        overflow="hidden"
        position="relative"
      >
        <StudioEditorTree />
        {discardDialog}
        <LeaveUnsavedDialog
          open={confirmLeaveHref !== null}
          onStay={() => setConfirmLeaveHref(null)}
          onLeave={() => {
            const href = confirmLeaveHref;
            setConfirmLeaveHref(null);
            if (href) goTo(href);
          }}
        />

        <DraftRecoveryDialog
          open={sessionDraftConflict}
          conflictPaths={[...recovery.conflictPaths]}
          onKeepCloud={handleKeepCloudDraft}
          onRecoverLocal={handleRecoverConflictingDraft}
        />
      </Flex>
    </StudioContext.Provider>
  );
}
