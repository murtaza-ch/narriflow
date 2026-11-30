import { createHash } from "node:crypto";
import { RenderAttemptTelemetry, renderReplicaResources } from "../render-diagnostic-adapter";
import { executorProcessFailure } from "../worker-process";
import { statfs } from "node:fs/promises";
import { transportRenderCommand } from "../render-command-transport";
import { RenderFactCache, sourceProbeIdentity } from "../render-fact-cache";
import { documentFontReferences, resolveRenderBrandFonts, prepareCaptionFontsDirectory, prepareTextFontsDirectory, brandFontKey, type RenderBrandFonts } from "../brand-font-resolution";
import { AsyncLocalStorage } from "node:async_hooks";
import { basename, extname, join } from "node:path";
import {
	automaticLayoutInputFingerprint,
	compositionAssetRef,
	planClipComposition,
	sceneLayoutPresetShowsBackground,
	type ClipCompositionPlan,
	type ClipCompositionPlanInput,
	type CompositionMode,
} from "@narriflow/composition-plan";
import { decodeFrozenClipEditorDocument } from "@narriflow/services/clip-editor-document-codec";
import { motionRenderAnalyticsMetadata, type MotionRenderAnalyticsMetadata } from "@narriflow/services/motion-render-analytics";
import { type FrameRate, hasFeature } from "@narriflow/validators";
import type { RenderDub } from "@narriflow/validators/render-execution";
import { rethrowWorkflowAttemptLost, WorkflowAttemptLost, WorkflowFailure, workflowFailureFromUnknown, type WorkflowAttemptContext, type WorkflowAttemptRef } from "@narriflow/services/workflow-attempt-contract";
import type { audioAssetService as productionAudioAssetService, clipService as productionClipService, deleteObject as productionDeleteObject, DownloadObjectToFile as productionDownloadObjectToFile, presignDownloadUrl as productionPresignDownloadUrl, PutFileFromPath as productionPutFileFromPath, DurableLayoutEvidenceReader } from "@narriflow/services";
import {
	AUDIO_UPLOAD_MAX_BYTES,
	CLIP_AUTO_LAYOUT_ENGINE,
	CLIP_RENDER_CAPTION_DIAGNOSTICS_LIMIT,
	brandTemplateSnapshotSchema,
	brollCuesArraySchema,
	clipAspectRatioDbSchema,
	clipAspectRatioFromDb,
	clipAspectRatioOptions,
	clipRenderResolutionSchema,
	resolveClipRenderTiming,
	resolveEffectiveFramingMode,
	resolveEffectiveLogoSettings,
	SCREEN_LAYOUT_ENGINE_VERSION,
} from "@narriflow/validators";
import type {
	BrandTemplateSnapshot,
	ClipAspectRatio,
	ClipCategory,
	ClipRenderCaptionDiagnostics,
	ClipRenderResolution,
	EditorDocument,
	StudioEdits,
	StudioMusicBlock,
} from "@narriflow/validators";
import { buildClipCutPlan } from "./cut-plan";
import {
	LayoutEvidence,
	type LayoutEvidenceDetectors,
	type LayoutEvidenceAvailability,
} from "../layout-evidence";
import { planBrollWindow } from "@narriflow/validators";
import { compileBrollSearchRequest } from "@narriflow/services/broll-plan";
import type { getCachedBrollAssetPath, ResolveBrollCutaways, saveBrollAssetToCache, BrollCueInput } from "./broll";
import { type RenderConfig } from "../render-config";
import {
	RenderResourceDeferral,
	ScratchFileRefs,
	estimateRenderOutputBytes,
	renderEncodeDeadlineMs,
	renderResourceBudgetFor,
	type BudgetEnvironment,
	type RenderReservation,
	type ReservationRequest,
} from "../render-resource-budget";
import {
	clipExportAttemptStorageKey,
	clipRenderAttemptStorageKey,
	isAttemptUniqueProjectRenderObjectKey,
} from "../render-object-key";
import {
	resolveDisplayGeometry,
	WorkerProcessFailure,
	withAudioTimestampGaps,
	type WorkerMediaInspection,
	type WorkerProcessDiagnostic,
	type WorkerProcessModule,
} from "../worker-process";
import { compileCompositionPlanMotionGraphics, type MotionGraphicTrack } from "../motion-graphic-ass";
import { readExifOrientation } from "../motion-graphic-images";
import { compileCompositionPlanTextLayers, type TextLayerTrack } from "../text-layer-ass";
import {
	compileClipCompositionCommand,
	compileCompositionPlanCaptions,
	bindCompositionPlanAudioInputs,
	compileCompositionPlanAudioSchedule,
	hdrColorOf,
	renderOutputFrameRate,
	compositionFrameRate,
	type BoundCompositionAudioRenderRequest,
	type HdrColor,
	type MotionGraphicStage,
} from "../composition-ffmpeg-adapter";
import type { CaptionGeometryUnavailable, CaptionTrack } from "../caption-ass";
import { type CaptionEmojiArtMap, loadPlanCaptionEmojiArt } from "../caption-emoji-ass";
import {
	CAPTION_RENDER_DIAGNOSTIC_PATTERN,
	type CaptionGlyphUnavailableError,
	type OmittedGlyph,
	captionRenderDiagnosticsFailure,
	classifyCaptionRenderDiagnostics,
} from "../caption-glyphs";
import { classifyRenderObjectKey } from "../render-object-key";
import { compositionOutputExpectation, validateRenderOutput, type ValidatedRenderResult } from "../render-output-validation";
import { guardMixPeak, mixPeakMeasureDeadlineMs, type MixPeakResult } from "../render-mix-peak";
import {
	type RenderClockAdapter,
	type RenderWorkspaceAdapter,
} from "../render-runtime-adapters";

interface BrollCutaway {
	ref: string;
	path: string;
	window: { startSec: number; endSec: number };
}

interface BrollPlan {
	cutaways: BrollCutaway[];
	/** Compact per-cutaway attribution, attached to the render as object metadata and logs. */
	credits: Array<{
		query: string;
		startSec: number;
		endSec: number;
		authorName: string | null;
		authorUrl: string | null;
		pageUrl: string | null;
	}>;
}

interface ResolvedMusicAsset {
	/** The Music Block this download plays for. */
	id: string;
	path: string;
	ref: string;
	durationSec?: number;
}

/**
 * One resolved, downloaded SFX asset binding. Composition policy such as
 * edited-time placement and gain remains exclusively in the plan.
 */
interface ResolvedSfxAsset {
	path: string;
	id: string;
	ref: string;
	durationSec: number;
}

/**
 * Resolved per-clip canvas background (vizard-parity.md Phase C item 2) —
 * built once per clip render (see the main flow below, mirroring how
 * `ResolvedMusicAsset` is resolved from `studioEdits.music`) and threaded into
 * whichever per-output builder actually runs. `color` is always populated
 * (falls back to black) so it doubles as the mode="image" fallback when the
 * image URL was invalid or its download failed upstream. `imagePath` is the
 * local downloaded file, set only when mode="image" AND the download
 * actually succeeded. The composition plan compiler falls back to the solid
 * color whenever it's null, so a bad image URL degrades gracefully.
 */
interface BackgroundPlan {
	mode: "color" | "image";
	color: string;
	imagePath: string | null;
}

interface LogoOverlay {
	filePath: string;
	ref: string;
	position: BrandTemplateSnapshot["logoPosition"];
	opacity: number;
	scalePct: number;
	center: BrandTemplateSnapshot["logoCenter"];
}

/**
 * Merge a clip's `studioEdits.logo` override over the base logo overlay
 * (built once per project from the frozen brand snapshot + downloaded logo
 * file, see `brandLogo` below) via the shared `resolveEffectiveLogoSettings`
 * helper — the same one the studio preview overlay uses, so burn-in and
 * preview can't fork (vizard-parity.md Phase A step 6). `base: null` (no
 * logo asset at all, e.g. no snapshot/no logoStorageKey)
 * always yields `null` — there's nothing to override. `enabled: false`
 * yields `null` too, skipping the overlay filter entirely for this clip.
 */
function resolveClipLogoOverlay(
	base: LogoOverlay | null,
	overrides: StudioEdits["logo"] | null | undefined,
): LogoOverlay | null {
	if (!base) return null;
	const effective = resolveEffectiveLogoSettings(
		{
			position: base.position,
			opacity: base.opacity,
			scalePct: base.scalePct,
			center: base.center,
		},
		overrides,
	);
	if (!effective.enabled) return null;
	return {
		filePath: base.filePath,
		ref: base.ref,
		position: effective.position,
		opacity: effective.opacity,
		scalePct: effective.scalePct,
		center: effective.center,
	};
}

/** The parent run a group belongs to. */
interface WorkflowRunJob {
	id: string;
	projectId: string;
}

export type ClipRenderingWorkflowAttempt = Omit<WorkflowAttemptRef, "stage"> & {
	stage: "clip_rendering";
};

/** The group's durable settlement as the engine reports it. */
export interface RenderGroupOutcome {
	status: "queued" | "completed" | "partial" | "failed" | "superseded";
	requested: number;
	succeeded: number;
	failed: number;
	superseded: number;
}

/**
 * The engine renders one leased Render Group. `attemptId` is the group's
 * fencing token. Retries are decided by `finishRenderGroup` (the group
 * protocol), never by the engine.
 */
export interface ClipRenderAttemptLifecycle {
	/** The group's members that still need rendering. */
	beginRenderGroup(attempt: WorkflowAttemptRef): Promise<{
		variantIds: readonly string[];
	}>;
	/** Durable execution start, once a media process has been spawned. A crash
	 *  after it charges the group once; a graceful release does not. */
	startExecution(
		attempt: WorkflowAttemptRef,
		facts: { sourceFingerprint: string },
	): Promise<void>;
	finishRenderGroup(attempt: WorkflowAttemptRef): Promise<RenderGroupOutcome>;
}

type CompositionPeakRssScope =
	| "worker_and_command_cgroup"
	| "worker_and_command_processes"
	| "worker_only";

export interface CompositionResourceMeasurement {
	rssBytes: number;
	scope: CompositionPeakRssScope;
}

/** A dub video's narration: its stored audio and caption words, on the clip's
 *  edited timeline before inserted scenes. */
export interface FrozenRenderDub {
	audioStorageKey: string;
	language: string;
	segments: RenderDub["segments"];
}

export interface ClipRenderAttemptAdapters {
	workerProcess: WorkerProcessModule;
  state: Pick<typeof productionClipService, "getProjectRenderStorageReferences"> & {
    getFrozenRenderingStateForWorkSet(...args: Parameters<typeof productionClipService.getFrozenRenderingStateForWorkSet>):
      Promise<(NonNullable<Awaited<ReturnType<typeof productionClipService.getFrozenRenderingStateForWorkSet>>> & { frozenWatermark?: boolean; dub?: FrozenRenderDub | null }) | null>;
  };
	/** Layout evidence another group stored since this attempt's snapshot. */
	layoutEvidence: DurableLayoutEvidenceReader & { completedPreparation?: boolean };
	/** Immutable facts shared by every render in this worker process. */
	facts: RenderFactCache;
	clip: {
		markClipRenderVariantRendering(
			attempt: WorkflowAttemptRef,
			clipRenderId: string,
		): Promise<boolean>;
		completeClipRenderVariant(
			attempt: WorkflowAttemptRef,
			clipRenderId: string,
			input: {
				storageKey: string;
				sizeBytes: number;
				durationSec: number;
				motionAnalytics?: MotionRenderAnalyticsMetadata;
				captionDiagnostics?: ClipRenderCaptionDiagnostics | null;
			},
		): Promise<{ persisted: boolean }>;
		failClipRenderVariant(
			attempt: WorkflowAttemptRef,
			clipRenderId: string,
			errorCode: string,
			disposition?: "retryable" | "permanent",
			motionAnalytics?: MotionRenderAnalyticsMetadata,
		): Promise<void>;
		completeClipAutoLayoutAnalysis(
			attempt: WorkflowAttemptRef,
			clipId: string,
			analysis: unknown,
			expected: { editorRevision: number; previewStorageKey: string },
		): Promise<boolean>;
		completeClipSplitLayoutAnalysis(
			attempt: WorkflowAttemptRef,
			clipId: string,
			analysis: unknown,
			expected: { editorRevision: number; previewStorageKey: string },
		): Promise<boolean>;
		completeClipSplitLayoutFailure(
			attempt: WorkflowAttemptRef,
			clipId: string,
			failure: unknown,
			expected: { editorRevision: number; previewStorageKey: string },
		): Promise<boolean>;
		setClipLayoutAnalysis(
			attempt: WorkflowAttemptRef,
			clipId: string,
			analysis: unknown,
			expected: { editorRevision: number; previewStorageKey: string },
		): Promise<void>;
		setClipLayoutAnalysisFailure(
			attempt: WorkflowAttemptRef,
			clipId: string,
			failure: unknown,
			expected: { editorRevision: number; previewStorageKey: string },
		): Promise<void>;
	};
	audioAsset: Pick<typeof productionAudioAssetService, "resolveRenderSource">;
	assets: {
		loadSceneSources(input: {
			workspaceId: string;
			visualIds: readonly string[];
			fontIds: readonly string[];
		}): Promise<{
			visuals: Array<{
				id: string;
				kind: "image" | "video";
				fingerprint: string;
				storageKey: string;
			}>;
			fonts: Array<{
				id: string;
				family: string;
				fingerprint: string;
				storageKey: string;
				format: string;
			}>;
		}>;
	};
	optionalAssets: {
		assertUrlAllowed(url: string): void;
		downloadUrlToFile(
			url: string,
			path: string,
			errorCode?: string,
			options?: { maxBytes?: number },
		): Promise<void>;
		validateOptionalMedia(
			path: string,
			kind: "video" | "audio" | "image",
			window?: { startSec: number; durationSec: number },
		): Promise<boolean>;
		resolveBrollCutaways: ResolveBrollCutaways;
		getCachedBrollAssetPath: typeof getCachedBrollAssetPath;
		saveBrollAssetToCache: typeof saveBrollAssetToCache;
		probeMediaDurationSec(path: string): Promise<number | null>;
		probeBackgroundImageDecodable(path: string): Promise<boolean>;
	};
	analysis: LayoutEvidenceDetectors & {
		extractFaceDetectionSegment(params: {
			sourcePath: string;
			tempDir: string;
			clipId: string;
			workflowRunId: string;
			clipStartSec: number;
			durationSec: number;
			suffix?: string;
			/** The source's display matrix rotates or reflects the frame. Detectors
			 *  must read the autorotated segment, never the original. */
			orientedSource?: boolean;
		}): Promise<{ path: string; startSec: number } | null>;
	};
	storage: {
		deleteObject: typeof productionDeleteObject;
		downloadObjectToFile: productionDownloadObjectToFile;
		presignDownloadUrl: typeof productionPresignDownloadUrl;
		putFileFromPath: productionPutFileFromPath;
	};
	workspace: RenderWorkspaceAdapter & { statfs?: typeof statfs };
	clock: RenderClockAdapter;
	resource: {
		measure(): CompositionResourceMeasurement;
	};
	composition: { compileCommand: typeof compileClipCompositionCommand };
	diagnose(input: {
		level: "info" | "error";
		message: string;
		context?: Record<string, unknown>;
	}): void;
}

export type ClipRenderAttemptAdapterOverrides = Partial<
	Omit<
		ClipRenderAttemptAdapters,
		| "analysis"
		| "clip"
		| "composition"
		| "optionalAssets"
		| "storage"
		| "workspace"
		| "clock"
		| "resource"
		| "workerProcess"
	>
> & {
	analysis?: Partial<ClipRenderAttemptAdapters["analysis"]>;
	clip?: Partial<ClipRenderAttemptAdapters["clip"]>;
	optionalAssets?: Partial<ClipRenderAttemptAdapters["optionalAssets"]>;
	storage?: Partial<ClipRenderAttemptAdapters["storage"]>;
	workspace?: Partial<ClipRenderAttemptAdapters["workspace"]>;
	clock?: Partial<ClipRenderAttemptAdapters["clock"]>;
	resource?: Partial<ClipRenderAttemptAdapters["resource"]>;
	composition?: Partial<ClipRenderAttemptAdapters["composition"]>;
	workerProcess?: Partial<WorkerProcessModule>;
};

export interface ClipRenderAttemptDependencies {
	run: WorkflowRunJob;
	config: Readonly<RenderConfig>;
	lifecycle: ClipRenderAttemptLifecycle;
	adapters(
		signal: AbortSignal,
		withAttemptDiagnosticContext: (
			diagnose: ClipRenderAttemptAdapters["diagnose"],
		) => ClipRenderAttemptAdapters["diagnose"],
	): ClipRenderAttemptAdapters;
}

type SourceProbe = WorkerMediaInspection;

type CompositionPlannerSource = Parameters<
	typeof planClipComposition
>[0]["source"];

/** The render and golden runner share the exact evidence supplied to the planner. */
export function deriveRenderCompositionEvidence(input: {
 availability: LayoutEvidenceAvailability;
 framingDegraded?: ClipCompositionPlanInput["evidence"]["framingDegraded"];
 /** Frozen golden fixtures may deliberately request provisional evidence. */
 unavailableAutomaticState?: "missing" | "pending" | "failed" | "disabled";
 sourceIdentity: string;
 clipStartSec: number;
 clipEndSec: number;
 deletedRanges: EditorDocument["deletedRanges"];
}): ClipCompositionPlanInput["evidence"] {
 const automatic = input.availability.automaticLayout;
 return {
  automaticLayout: automatic.state === "available" ? {
   state: "available",
   value: {
    sourceIdentity: input.sourceIdentity,
    inputFingerprint: automaticLayoutInputFingerprint({
     sourceIdentity: input.sourceIdentity, clipStartSec: input.clipStartSec,
     clipEndSec: input.clipEndSec, deletedRanges: input.deletedRanges,
     engineVersion: CLIP_AUTO_LAYOUT_ENGINE,
    }),
    engineVersion: CLIP_AUTO_LAYOUT_ENGINE,
    analysis: automatic.value.analysis,
   },
  } : { state: automatic.state === "disabled" ? "disabled" : automatic.state === "failed" ? "failed" : input.unavailableAutomaticState ?? "failed" },
  ...(input.framingDegraded ? { framingDegraded: input.framingDegraded } : {}),
  splitLayout: input.availability.splitLayout,
  screenLayout: input.availability.screenLayout,
 };
}

type DurableLayoutEvidence = NonNullable<
	Awaited<ReturnType<DurableLayoutEvidenceReader["readCompatibleDurable"]>>
>;

/**
 * The durable evidence a render group plans from: its attempt-start snapshot,
 * completed by evidence another group stored for the same editor revision and
 * preview since. Evidence the snapshot holds always wins, so reuse never changes
 * a decision already made. Screen and Split evidence come only from renders and
 * are interchangeable. Automatic evidence is also written from the Studio
 * preview proxy, whose crops differ slightly from a render's own source
 * extraction, so late Automatic evidence is adopted only when a render wrote it.
 * Content compatibility (source, window, cuts, engine) is still checked by the
 * Layout Evidence owner's fingerprints.
 */
export function selectDurableLayoutEvidence(
	frozen: { automatic: unknown; screen: unknown; split: unknown },
	late: DurableLayoutEvidence | null,
): { automatic: unknown; screen: unknown; split: unknown } {
	if (!late) return frozen;
	const lateAutomatic = late.automatic as { analysisPath?: unknown } | null;
	return {
		automatic:
			frozen.automatic ??
			(lateAutomatic?.analysisPath === "source" ? late.automatic : null),
		screen: frozen.screen ?? late.screen,
		split: frozen.split ?? late.split,
	};
}

/** The one derivation of display-oriented planner source facts. */
export function compositionSourceFor(
	probe: SourceProbe,
	identity: string,
): CompositionPlannerSource {
	// Display-oriented, square-pixel dimensions: the coordinate system FFmpeg's
	// decoded frame and the compiler's crops share.
	const display = probe.hasVideo ? resolveDisplayGeometry(probe) : null;
	return {
		identity,
		kind: probe.hasVideo ? "video" : "audio",
		width: display?.width ?? 0,
		height: display?.height ?? 0,
		hasAudio: probe.hasAudio,
	};
}

/** Derives planner asset availability from the bindings this attempt resolved.
 * The golden runner uses this same boundary, including named missing bindings. */
export function deriveRenderCompositionAssets(input: {
	document: EditorDocument;
	resolvedSceneAssets: Record<string, { path: string }>;
	sceneVisualAvailability: NonNullable<
		ClipCompositionPlanInput["assets"]
	>["sceneVisuals"];
	sceneFontAvailability: NonNullable<
		ClipCompositionPlanInput["assets"]
	>["sceneFonts"];
	backgroundImage: NonNullable<
		ClipCompositionPlanInput["assets"]
	>["backgroundImage"];
	brollPlan: Pick<BrollPlan, "cutaways"> | null;
	userBrollUrl: string | null;
	brandLogo: LogoOverlay | null;
	brandLogoWasRequested: boolean;
	plannedLogoSettings: ReturnType<typeof resolveEffectiveLogoSettings> | null;
	musicPlans: ResolvedMusicAsset[];
	sfxPlans: ResolvedSfxAsset[];
	/** Motion Graphic image uploads this attempt resolved, keyed `id:fingerprint`. */
	motionGraphicImages?: NonNullable<ClipCompositionPlanInput["assets"]>["motionGraphicImages"];
}): NonNullable<ClipCompositionPlanInput["assets"]> {
	const {
		document,
		resolvedSceneAssets,
		sceneVisualAvailability,
		sceneFontAvailability,
		backgroundImage,
		brollPlan,
		userBrollUrl,
		brandLogo,
		brandLogoWasRequested,
		plannedLogoSettings,
		musicPlans,
		sfxPlans,
	} = input;
	const studioEdits = document.studioEdits;
	const visualBrollAvailable = studioEdits.visualBroll.every((placement) =>
		Boolean(
			resolvedSceneAssets[
				compositionAssetRef(
					"visual_asset",
					`${placement.asset.id}:${placement.asset.fingerprint}`,
				)
			],
		),
	);
	const brollAvailable = Boolean(brollPlan) || visualBrollAvailable;
	const logoAvailable = Boolean(brandLogo);
	const soundEffectsAvailable = sfxPlans.length > 0;
	return {
		backgroundImage,
		sceneVisuals: sceneVisualAvailability,
		sceneFonts: sceneFontAvailability,
		...(input.motionGraphicImages ? { motionGraphicImages: input.motionGraphicImages } : {}),
		music: Object.fromEntries(
			studioEdits.music.blocks.map((block) => {
				const resolved = musicPlans.find(
					(candidate) => candidate.id === block.id,
				);
				return [
					block.id,
					resolved?.ref
						? {
								state: "available" as const,
								ref: resolved.ref,
								durationSec: resolved.durationSec,
							}
						: { state: "failed" as const },
				];
			}),
		),
		soundEffects: Object.fromEntries(
			studioEdits.sfx.map((placement) => {
				const resolved = soundEffectsAvailable
					? sfxPlans.find((candidate) => candidate.id === placement.id)
					: undefined;
				return [
					placement.id,
					resolved?.ref
						? {
								state: "available" as const,
								ref: resolved.ref,
								durationSec: resolved.durationSec,
							}
						: { state: "failed" as const },
				];
			}),
		),
		...(studioEdits.visualBroll.length > 0 && brollAvailable
			? {
					broll: {
						state: "available" as const,
						placements: studioEdits.visualBroll.map((placement) => ({
							id: placement.id,
							ref: compositionAssetRef(
								"visual_asset",
								`${placement.asset.id}:${placement.asset.fingerprint}`,
							),
							kind: "image" as const,
							startSec: placement.startSec,
							endSec: placement.endSec,
						})),
					},
				}
			: brollPlan && brollAvailable
				? {
						broll: {
							state: "available" as const,
							placements: brollPlan.cutaways.map((cutaway, index) => ({
								id: `cutaway-${index}`,
								ref: cutaway.ref,
								startSec: cutaway.window.startSec,
								endSec: cutaway.window.endSec,
							})),
						},
					}
				: userBrollUrl || brollPlan || studioEdits.visualBroll.length > 0
					? { broll: { state: "failed" as const } }
					: {}),
		...(brandLogo && logoAvailable && plannedLogoSettings
			? {
					logo: {
						state: "available" as const,
						ref: brandLogo.ref,
						settings: plannedLogoSettings,
					},
				}
			: brandLogoWasRequested
				? { logo: { state: "failed" as const } }
				: {}),
	};
}

interface PendingRenderOutput {
	clipRenderId: string;
	clipId: string;
	clipIndex: number;
	aspectRatio: ClipAspectRatio;
	outputPath: string;
	storageKey: string;
	subtitlePath?: string | null;
	/** The target's Text Layer script, when it has Text Layers. */
	textAssPath?: string | null;
	/** The Text Layer script's fonts directory (`prepareTextFontsDirectory`). */
	textFontsDirectory?: string;
	/** The target's Motion Graphic stage (its run scripts written to files), when it has graphics. */
	motionStage?: MotionGraphicStage | null;
	/** Code points left out of the burned text. */
	captionWarnings?: CaptionWarnings;
	/** Code points forced out of the text after libass reported them. */
	captionOmitCodePoints?: Set<number>;
	/** Target resolution for this specific render row (vizard-parity Phase C
	 *  export options) — read off the ClipRender row, already entitlement-
	 *  clamped by clip.service's triggerClipRendering/autoQueueDefaultRenders.
	 *  Drives the per-output 2/3 downscale; independent of the watermark,
	 *  which is a run-level entitlement (see `applyWatermark` below). */
	resolution: ClipRenderResolution;
	watermark: boolean;
}

interface RenderExecutionContext {
 clipId?: string;
 exportId?: string | null;
 editorRevision?: number;
 telemetry: RenderAttemptTelemetry;
	config: Readonly<RenderConfig>;
	signal: AbortSignal;
	adapters: ClipRenderAttemptAdapters;
	attempt: ClipRenderingWorkflowAttempt;
	lifecycle: ClipRenderAttemptLifecycle;
	/** Identity of the frozen source object; set once the snapshot is loaded. */
	sourceFingerprint: string;
	executionStarted: Promise<void> | null;
}

const renderExecutionStorage = new AsyncLocalStorage<RenderExecutionContext>();
function requireExecutionContext(): RenderExecutionContext {
	const context = renderExecutionStorage.getStore();
	if (!context) throw new Error("clip_render_execution_context_missing");
	return context;
}

/** Records the durable execution start once; later calls share its promise. */
function ensureExecutionStarted(): Promise<void> {
	const context = requireExecutionContext();
	if (!context.executionStarted) {
		const started = context.lifecycle.startExecution(context.attempt, {
			sourceFingerprint: context.sourceFingerprint,
		});
		// A rejection surfaces where the start is awaited, not as an unhandled one.
		started.catch(() => undefined);
		context.executionStarted = started;
	}
	return context.executionStarted;
}

function currentRenderConfig(): Readonly<RenderConfig> {
	return requireExecutionContext().config;
}

function currentRenderSignal(): AbortSignal | undefined {
	return renderExecutionStorage.getStore()?.signal;
}

function rethrowRenderCancellation(error: unknown): void {
	const signal = currentRenderSignal();
	if (!signal?.aborted) return;
	if (signal.reason instanceof Error) throw signal.reason;
	if (error instanceof Error) throw error;
	throw new DOMException("Clip render cancelled", "AbortError");
}

/** A missing required HDR filter is image health, never corrupt clip content. */
export function normalizeRenderProcessFailure(error: unknown): unknown {
	if (!(error instanceof WorkerProcessFailure) || error.failureScope)
		return error;
	const filter = /No such filter:\s*['"]?(zscale|tonemap)\b/i.exec(
		error.diagnostic,
	)?.[1];
	if (!filter) return error;
	return new WorkerProcessFailure(
		"worker_render_filter_unavailable",
		"retryable",
		`Required render filter ${filter} is unavailable`,
		"",
		error.exitCode,
		{ cause: error, executableClass: "ffmpeg", failureScope: "configuration" },
	);
}

/** A failed source read says nothing about the media. Only these transport
 * diagnostics, from the sole process owner, keep a probe failure retryable
 * instead of calling the frozen source invalid. */
function isSourceTransportFailure(error: unknown): boolean {
	if (
		error instanceof WorkflowFailure &&
		error.code === "source_media_invalid" &&
		error.cause instanceof WorkerProcessFailure
	)
		error = error.cause;
	if (
		!(error instanceof WorkerProcessFailure) ||
		error.failureScope ||
		!["worker_command_failed", "worker_command_input_invalid"].includes(
			error.code,
		)
	)
		return false;
	return /HTTP error (?:403|408|429|5\d\d)\b|Server returned (?:403|408|429|5\d\d|5XX)\b|Connection (?:reset by peer|timed out)|Connection refused|Network is unreachable|Stream ends prematurely|HTTP server does not support (?:byte )?range|(?:Cannot|Unable to) seek (?:backward|in HTTP)/i.test(
		error.diagnostic,
	);
}

function rethrowRenderControlFlow(error: unknown): void {
	rethrowWorkflowAttemptLost(error);
	rethrowRenderCancellation(error);
	// Deferred work belongs to no clip: the attempt is released, not failed.
	if (error instanceof RenderResourceDeferral) throw error;
	const failure = normalizeRenderProcessFailure(error);
	if (executorProcessFailure(failure))
		throw failure;
}

async function withRenderOperationDeadline<T>(input: {
	operation: () => Promise<T>;
	deadlineMs: number;
	timeoutFailure: () => WorkflowFailure;
}): Promise<T> {
	const signal = currentRenderSignal();
	const clock = currentRenderAdapters().clock;
	signal?.throwIfAborted();

	return new Promise<T>((resolve, reject) => {
		let settled = false;
		const timeout = clock.setTimeout(() => {
			finish(() => reject(input.timeoutFailure()));
		}, input.deadlineMs);
		const cleanup = () => {
			clock.clearTimeout(timeout);
			signal?.removeEventListener("abort", onAbort);
		};
		const finish = (settle: () => void) => {
			if (settled) return;
			settled = true;
			cleanup();
			settle();
		};
		const onAbort = () => {
			finish(() => {
				if (signal?.reason instanceof Error) reject(signal.reason);
				else reject(new DOMException("Clip render cancelled", "AbortError"));
			});
		};

		signal?.addEventListener("abort", onAbort, { once: true });
		if (signal?.aborted) {
			onAbort();
			return;
		}
		Promise.resolve()
			.then(input.operation)
			.then(
				(value) => {
					if (signal?.aborted) onAbort();
					else finish(() => resolve(value));
				},
				(error: unknown) => finish(() => reject(error)),
			);
	});
}

function currentRenderAdapters(): ClipRenderAttemptAdapters {
	return requireExecutionContext().adapters;
}

function currentTimeMs(): number {
	return currentRenderAdapters().clock.nowMs();
}

/**
 * Attempt-unique render storage key — mirrors `clipPreviewAttemptStorageKey`
 * from clip-preview.ts (see its comment for the full race it closes; the
 * short version below is render-specific).
 *
 * The key used to be a pure function of `(projectId, clipId, aspectRatio)`,
 * so two overlapping encodes for the same clip+aspect (e.g. an in-flight
 * render R1, an editor save that deletes R1's ClipRender row, then a
 * freshly-queued R2 that completes first) uploaded to the *same* object.
 * `completeClipRenderVariant`'s DB claim happens strictly after the upload,
 * so R1 — arriving late, its own row already gone — would still overwrite
 * R2's just-uploaded bytes at that shared key before its own row-update
 * failed, leaving downloads serving stale video with no error anywhere to
 * explain it.
 *
 * Each encode attempt now gets its own key. `completeClipRenderVariant`
 * persists this attempt's key as-is; nothing else re-derives a render's
 * storage key from `(projectId, clipId, aspectRatio)` — every reader (the
 * download endpoint, the project/clip storage deletion planner) reads the
 * persisted `ClipRender.storageKey` column verbatim.
 */
class WorkflowWorkerError extends WorkflowFailure {
	constructor(
		code: string,
		message: string,
		disposition: "retryable" | "permanent" = "retryable",
	) {
		super(code, disposition, message);
	}
}

function compositionContractFailure(
	error: unknown,
): WorkflowWorkerError | null {
	if (!(error instanceof Error)) return null;
	if (
		!error.message.startsWith("invalid_clip_composition_") &&
		!error.message.startsWith("clip_composition_") &&
		error.message !== "unsupported_clip_composition_plan_version"
	) {
		return null;
	}
	return new WorkflowWorkerError(
		"invalid_clip_composition_plan",
		`Clip Composition Plan adapter rejected ${error.message}`,
		"permanent",
	);
}

class RenderPersistenceFailure extends WorkflowWorkerError {
	readonly cleanupResult: "deleted" | "orphan_candidate";

	constructor(cause: unknown, cleanupResult: "deleted" | "orphan_candidate") {
		super(
			"render_persistence_failed",
			cause instanceof Error
				? `Guarded render persistence failed: ${cause.message}`
				: "Guarded render persistence failed",
			"retryable",
		);
		this.name = "RenderPersistenceFailure";
		this.cleanupResult = cleanupResult;
		this.cause = cause;
	}
}

const aspectRatioConfig = new Map(
	clipAspectRatioOptions.map((option) => [option.value, option]),
);

const RENDER_DIAGNOSTIC_SECRET_KEY =
	/(?:authorization|credential|password|secret|signature|token)/i;

function sanitizeRenderDiagnosticValue(value: unknown): unknown {
	if (typeof value === "string") {
		return value.replace(/\bhttps?:\/\/[^\s"'?]+\?[^\s"']+/gi, (url) =>
			url.replace(/\?.*$/, "?[redacted]"),
		);
	}
	if (Array.isArray(value)) {
		return value.map(sanitizeRenderDiagnosticValue);
	}
	if (
		value &&
		typeof value === "object" &&
		(Object.getPrototypeOf(value) === Object.prototype ||
			Object.getPrototypeOf(value) === null)
	) {
		return Object.fromEntries(
			Object.entries(value).map(([key, nestedValue]) => [
				key,
				RENDER_DIAGNOSTIC_SECRET_KEY.test(key)
					? "[redacted]"
					: sanitizeRenderDiagnosticValue(nestedValue),
			]),
		);
	}
	return value;
}

function log(
	level: "info" | "error",
	message: string,
	context?: Record<string, unknown>,
) {
	try {
		renderExecutionStorage.getStore()?.telemetry.record({ level, message, context });
		currentRenderAdapters().diagnose({
			level,
			message,
			context: sanitizeRenderDiagnosticValue(context) as
				| Record<string, unknown>
				| undefined,
		});
	} catch {
		// Diagnostic delivery must never change Clip Render Attempt settlement.
	}
}

type OptionalAssetClass =
	| "logo"
	| "broll"
	| "music"
	| "sound_effect"
	| "background";

function diagnoseOptionalAssetFallback(input: {
	assetClass: OptionalAssetClass;
	phase:
		| "lookup"
		| "parse"
		| "presign"
		| "download"
		| "probe"
		| "decode"
		| "command"
		| "cleanup";
	failureCode: string;
	context: Record<string, unknown>;
}): void {
	log("error", "clip_render_optional_asset_fallback", {
		...input.context,
		phase: input.phase,
		assetClass: input.assetClass,
		bindingId: input.context.assetRef ?? input.context.sfxId ?? `${input.assetClass}:${input.context.clipId ?? input.context.projectId}`,
		failureCode: input.failureCode,
		disposition: "degraded",
	});
}

function rethrowOptionalAssetFailure(error: unknown): void {
	rethrowRenderControlFlow(error);
	// Typed validation returns false only for this binding's invalid bytes.
	// A failed decoder start, timeout or OOM is never that proof.
	if (error instanceof WorkerProcessFailure) throw error;
}

function optionalAccessFailure(
	error: unknown,
	assetClass: "music" | "sound_effect",
) {
	const code =
		error instanceof Error && "code" in error && typeof error.code === "string"
			? error.code
			: "";
	const presignFailure =
		code.includes("presign") || code.includes("access_url");
	return {
		phase: presignFailure ? ("presign" as const) : ("lookup" as const),
		failureCode: presignFailure
			? `${assetClass}_presign_failed`
			: `${assetClass}_asset_unavailable`,
	};
}

function commandSizeBytes(command: string, args: readonly string[]): number {
	const encoder = new TextEncoder();
	return [command, ...args].reduce(
		(total, value) => total + encoder.encode(value).byteLength + 1,
		0,
	);
}

function assertCompositionCommandWithinBudget(
	args: readonly string[],
	context: Record<string, unknown>,
): void {
	const measuredBytes = commandSizeBytes("ffmpeg", args);
	const maximumBytes = currentRenderConfig().compositionCommandMaxBytes;
	if (measuredBytes <= maximumBytes) return;
	log("error", "clip_composition_budget_rejected", {
		...context,
		phase: "composition_command",
		failureCode: "composition_command_budget_exceeded",
		disposition: "permanent",
		budget: "command_bytes",
		measured: measuredBytes,
		maximum: maximumBytes,
		commandGrouping: "independent",
	});
	throw new WorkflowWorkerError(
		"composition_command_budget_exceeded",
		"Clip Composition Plan command exceeds the configured byte budget",
		"permanent",
	);
}

function startCompositionResourceSampling(
	record?: (rssBytes: number) => void,
): () => void {
	if (!record) return () => {};
	const clock = currentRenderAdapters().clock;
	let active = true;
	let timer: ReturnType<typeof setTimeout> | null = null;
	const sample = () => {
		if (!active) return;
		const measurement = measureCompositionResourceSafely();
		if (measurement) {
			recordCompositionResourceSampleSafely(record, measurement.rssBytes);
		}
		timer = clock.setTimeout(sample, 100);
	};
	sample();
	return () => {
		active = false;
		if (timer) clock.clearTimeout(timer);
		const measurement = measureCompositionResourceSafely();
		if (measurement) {
			recordCompositionResourceSampleSafely(record, measurement.rssBytes);
		}
	};
}

const resourceMeasurementFallback: CompositionResourceMeasurement = {
	rssBytes: 0,
	scope: "worker_only",
};

function diagnoseCompositionResourceFailure(
	failureCode: "resource_probe_failed" | "resource_record_failed",
): void {
	log(
		"error",
		failureCode === "resource_probe_failed"
			? "clip_composition_resource_probe_failed"
			: "clip_composition_resource_record_failed",
		{
			phase: "diagnostics",
			failureCode,
			disposition: "degraded",
		},
	);
}

function measureCompositionResourceSafely(): CompositionResourceMeasurement | null {
	try {
		const measurement = currentRenderAdapters().resource.measure();
		if (!Number.isFinite(measurement.rssBytes) || measurement.rssBytes < 0) {
			throw new Error("invalid resource measurement");
		}
		return measurement;
	} catch {
		diagnoseCompositionResourceFailure("resource_probe_failed");
		return null;
	}
}

function recordCompositionResourceSampleSafely(
	record: ((rssBytes: number) => void) | undefined,
	rssBytes: number,
): void {
	if (!record) return;
	try {
		record(rssBytes);
	} catch {
		diagnoseCompositionResourceFailure("resource_record_failed");
	}
}

/** One compiled mode (primary, or the optional-asset fallback) of a render:
 *  its audio plan and how to compile the same command with the mix limiter. */
interface MixPeakGuardMode {
	audio: Pick<BoundCompositionAudioRenderRequest, "music" | "soundEffects">;
	limitedArgs: (ceiling: number) => string[];
}

/** What a caption burn-in had to leave out for one output. Recorded on the
 *  render's analytics (`fallbackCode`) and logged with the details. */
interface CaptionWarnings {
	omitted: Map<string, OmittedGlyph>;
	/** Cues whose pills, plate and overlays were dropped because HarfBuzz could not shape their font. */
	geometryUnavailable: CaptionGeometryUnavailable[];
}

/** The caption script with its emoji layer, and the glyph notices, for one
 *  output. A character no pinned face draws is left out of the text (that code
 *  point only): the clip still renders, and it is logged and recorded. An emoji
 *  with no art or no room is left out and counted in one log line, never a
 *  warning on the render. */
function compileCaptionTrack(
	plan: Parameters<typeof compileCompositionPlanCaptions>[0],
	targetId: string,
	fonts: Parameters<typeof compileCompositionPlanCaptions>[2],
	context: Record<string, unknown>,
	emojiArt: CaptionEmojiArtMap,
	omitCodePoints?: ReadonlySet<number>,
	fps?: number,
): CaptionTrack {
	const track = compileCompositionPlanCaptions(plan, targetId, fonts, omitCodePoints, fps, emojiArt);
	for (const notice of track.notices) {
		if (notice.code === "caption_scene_failed") {
			// The cues burned as the classic line: the clip still renders.
			log("error", notice.code, { ...context, phase: "caption_scene", disposition: "degraded", scene: notice.scene, cues: notice.cues, error: notice.message });
			continue;
		}
		log("info", notice.code, {
			...context,
			phase: "caption_glyphs",
			disposition: "degraded",
			cluster: notice.cluster,
			font: notice.font,
			sequenceSplit: notice.sequenceSplit,
		});
	}
	for (const glyph of track.omitted) {
		log("error", "caption_glyph_omitted", {
			...context,
			phase: "caption_glyphs",
			disposition: "degraded",
			codePoint: glyph.codePoint,
			cueIndex: glyph.cueIndex,
		});
	}
	for (const cue of track.geometryUnavailable) {
		log("error", cue.code, {
			...context,
			phase: "caption_geometry",
			disposition: "degraded",
			cueIndex: cue.cueIndex,
			fontPath: cue.fontPath,
		});
	}
	if (Object.keys(track.emojis.dropped).length > 0) {
		log("info", "caption_emojis_dropped", { ...context, phase: "caption_emojis", placed: track.emojis.placed, dropped: track.emojis.dropped });
	}
	return track;
}

/** The Text Layer script for one output. A code point no pinned face draws is left out of that layer's text and logged by layer. */
function compileTextLayerTrack(
	plan: Parameters<typeof compileCompositionPlanTextLayers>[0],
	targetId: string,
	context: Record<string, unknown>,
	frameRate: FrameRate,
	fonts: RenderBrandFonts,
	omitCodePoints?: ReadonlySet<number>,
): TextLayerTrack {
	const track = compileCompositionPlanTextLayers(plan, targetId, omitCodePoints, frameRate, fonts);
	for (const collision of track.collisions) {
		// Two faces with one internal name cannot both reach libass: the layer draws the face that won (textLayerFaces).
		log("info", "text_layer_font_name_collision", { ...context, phase: "text_layer_fonts", disposition: "degraded", layerId: collision.layerId, fontId: collision.requested.id, name: collision.name, drawnAs: collision.drawnAs.kind === "upload" ? collision.drawnAs.upload.id : collision.drawnAs.face });
	}
	for (const notice of track.notices) {
		log("info", notice.code, { ...context, phase: "text_layer_glyphs", disposition: "degraded", cluster: notice.cluster, font: notice.font, sequenceSplit: notice.sequenceSplit });
	}
	for (const glyph of track.omitted) {
		log("error", "text_layer_glyph_omitted", { ...context, phase: "text_layer_glyphs", disposition: "degraded", layerId: glyph.layerId, codePoint: glyph.codePoint });
	}
	return track;
}

/** The Motion Graphic script for one output. A code point no pinned face draws is left out of that graphic's text and logged by graphic. */
function compileMotionGraphicTrack(
	plan: Parameters<typeof compileCompositionPlanMotionGraphics>[0],
	targetId: string,
	context: Record<string, unknown>,
	frameRate: FrameRate,
	omitCodePoints?: ReadonlySet<number>,
): MotionGraphicTrack {
	const track = compileCompositionPlanMotionGraphics(plan, targetId, omitCodePoints, frameRate);
	for (const notice of track.notices) {
		log("info", notice.code, { ...context, phase: "motion_graphic_glyphs", disposition: "degraded", cluster: notice.cluster, font: notice.font, sequenceSplit: notice.sequenceSplit });
	}
	for (const glyph of track.omitted) {
		log("error", "motion_graphic_glyph_omitted", { ...context, phase: "motion_graphic_glyphs", disposition: "degraded", graphicId: glyph.graphicId, codePoint: glyph.codePoint });
	}
	return track;
}

function recordCaptionWarnings(output: PendingRenderOutput, track: CaptionTrack): void {
	const warnings: CaptionWarnings = output.captionWarnings ?? { omitted: new Map(), geometryUnavailable: [] };
	output.captionWarnings = warnings;
	for (const glyph of track.omitted) warnings.omitted.set(`${glyph.cueIndex}:${glyph.codePoint}`, glyph);
	warnings.geometryUnavailable = [...track.geometryUnavailable];
 log("info", "clip_render_glyph_omissions", { clipId: output.clipId, clipRenderId: output.clipRenderId, count: track.omitted.length });
}

/** What the render left out of its captions, for the clip row; null when nothing. */
export function captionDiagnosticsOf(
  validated: Pick<ValidatedRenderResult, "captionGlyphsOmitted">,
): ClipRenderCaptionDiagnostics | null {
  const omittedCodePoints = [...new Set(validated.captionGlyphsOmitted.map((glyph) => glyph.codePoint))].sort().slice(0, CLIP_RENDER_CAPTION_DIAGNOSTICS_LIMIT);
  return omittedCodePoints.length > 0 ? { omittedCodePoints } : null;
}

/** Analytics for an output, with its caption warnings added as fallback codes. */
function withCaptionWarningCodes(
	analytics: MotionRenderAnalyticsMetadata,
	output: PendingRenderOutput,
): MotionRenderAnalyticsMetadata {
	const warnings = output.captionWarnings;
	const codes = [
		...(warnings && warnings.omitted.size > 0 ? ["caption_glyph_omitted"] : []),
		...(warnings && warnings.geometryUnavailable.length > 0 ? ["caption_geometry_unavailable"] : []),
	];
	if (codes.length === 0) return analytics;
	return { ...analytics, fallbackCode: [...new Set([...analytics.fallbackCode.filter((code) => code !== "none"), ...codes])].sort() };
}

/** libass and drawtext report missing glyphs and unparsable text on stderr
 *  while still exiting zero. Returns the code points libass found no glyph
 *  for (the caller re-renders without them); host-dependent fallbacks and
 *  parse errors are surfaced in the log. */
function inspectCaptionRenderDiagnostics(
	lines: readonly string[],
	context: Record<string, unknown>,
): { missing: ReadonlySet<number>; failure: CaptionGlyphUnavailableError | null } {
	if (lines.length === 0) return { missing: new Set(), failure: null };
	const diagnostics = classifyCaptionRenderDiagnostics(lines);
	const failure = captionRenderDiagnosticsFailure(diagnostics);
	if (diagnostics.hostFallbacks.length > 0 || diagnostics.parseErrors.length > 0 || failure) {
		log("error", failure ? "clip_render_caption_glyph_missing" : "clip_render_caption_diagnostics", {
			...context,
			phase: "caption_burn_in",
			disposition: "degraded",
			missingGlyphs: diagnostics.missingGlyphs.slice(0, 5),
			hostFallbacks: diagnostics.hostFallbacks.slice(0, 5),
			parseErrors: diagnostics.parseErrors.slice(0, 5),
		});
	}
	const missing = new Set((failure?.glyphs ?? []).flatMap((glyph) => glyph.codePoints.map((codePoint) => Number.parseInt(codePoint.slice(2), 16))));
	return { missing, failure };
}

async function executeRenderCommand(input: Parameters<typeof executeRenderCommandInternal>[0]): Promise<void> {
 return requireExecutionContext().telemetry.measure("encode", "ffmpeg", () => executeRenderCommandInternal(input), input.context);
}

async function executeRenderCommandInternal(input: {
	directory: string;
	/** Work-size deadline for each ffmpeg invocation of this output (encode, caption retry, limiter). */
	deadlineMs: number;
	primaryArgs: string[];
	context: Record<string, unknown>;
	recordCommand?: (args: readonly string[]) => void;
	recordSourceDecodeCompleted?: () => void;
	recordResourceSample?: (rssBytes: number) => void;
	/** libass found no glyph for these code points although ffmpeg exited zero:
	 *  rewrite the caption script without them; the command is then run once
	 *  more. A second report fails the variant. */
	captionRecovery?: (codePoints: ReadonlySet<number>) => Promise<void>;
	/** Music/SFX mixes are decoded once after encoding; a peak above full
	 *  scale buys one limiter re-encode (`render-mix-peak.ts`). */
	mixPeak?: {
		outputPath: string;
		editedDurationSec: number;
		primary: MixPeakGuardMode;
	};
	recordMixPeak?(result: MixPeakResult | null): void;
}): Promise<void> {
	let captionDiagnostics: readonly string[] = [];
	const execute = async (args: string[]): Promise<void> => {
		assertCompositionCommandWithinBudget(args, input.context);
		input.recordCommand?.(args);
		const safeRecordResourceSample = input.recordResourceSample
			? (rssBytes: number): void =>
					recordCompositionResourceSampleSafely(
						input.recordResourceSample,
						rssBytes,
					)
			: undefined;
		const stopSampling = startCompositionResourceSampling(
			safeRecordResourceSample,
		);
		try {
			const transportedArgs = await transportRenderCommand({
				args,
				directory: input.directory,
				writeGraph: (path, graph) =>
					currentRenderAdapters().workspace.writeFile(path, graph, "utf8"),
			});
			log("info", "clip_render_command_transport", {
				...input.context,
				graphBytes: args.reduce(
					(total, arg, index) =>
						total +
						(args[index - 1] === "-filter_complex"
							? Buffer.byteLength(arg)
							: 0),
					0,
				),
				maxArgBytes: Math.max(
					...transportedArgs.map((arg) => Buffer.byteLength(arg)),
				),
				fileBacked: transportedArgs.includes("-filter_complex_script"),
			});
			await execCommand("ffmpeg", transportedArgs, {
				timeoutMs: input.deadlineMs,
				recordResourceSample: safeRecordResourceSample,
				onSpawn: () => {
					void ensureExecutionStarted();
				},
				onStderrLines: (lines) => {
					captionDiagnostics = lines;
				},
			});
			// The encode only counts once its start is durable.
			await ensureExecutionStarted();
			input.recordSourceDecodeCompleted?.();
		} finally {
			stopSampling();
		}
	};
	const enforceMixPeak = async (): Promise<void> => {
		const guard = input.mixPeak?.primary;
		if (!input.mixPeak || !guard) return;
		const { outputPath, editedDurationSec } = input.mixPeak;
		const result = await guardMixPeak({
			audio: guard.audio,
			outputPath,
			limitedArgs: guard.limitedArgs,
			measureStdout: (args) =>
				runCommand("ffmpeg", args, {
					timeoutMs: mixPeakMeasureDeadlineMs(editedDurationSec),
					captureStdout: true,
				}),
			execute,
		});
		input.recordMixPeak?.(result);
		if (!result) return;
		log(
			"info",
			result.outcome === "limited"
				? "render_mix_peak_limited"
				: "clip_render_mix_peak",
			{
				...input.context,
				phase: "mix_peak",
				...(result.outcome === "limited"
					? {
							tier: result.tier,
							ceiling: result.ceiling,
							before: result.initial,
							after: result.measured,
						}
					: { outcome: result.outcome, measured: result.measured }),
			},
		);
	};
	await execute(input.primaryArgs);
	let captionOutcome = inspectCaptionRenderDiagnostics(
		captionDiagnostics,
		input.context,
	);
	if (captionOutcome.missing.size > 0 && input.captionRecovery) {
		await input.captionRecovery(captionOutcome.missing);
		await execute(input.primaryArgs);
		captionOutcome = inspectCaptionRenderDiagnostics(
			captionDiagnostics,
			input.context,
		);
	}
	if (captionOutcome.failure) {
		throw new WorkflowWorkerError(
			captionOutcome.failure.code,
			captionOutcome.failure.message,
			"permanent",
		);
	}
	await enforceMixPeak();
}

// Encoding is the dominant cost of a render. veryfast/CRF21 measured
// quality-neutral against the previous medium/CRF23 on this codebase's own
// footage while cutting 34-47s per 60-minute source. Overridable per-env so
// it can be retuned without a deploy.
const DEFAULT_X264_PRESET = "veryfast";
const DEFAULT_X264_CRF = "21";

function x264Preset(): string {
	return currentRenderConfig().x264Preset || DEFAULT_X264_PRESET;
}

function x264Crf(): string {
	return currentRenderConfig().x264Crf || DEFAULT_X264_CRF;
}

function runCommand(
	command: string,
	args: string[],
	options: {
		timeoutMs: number;
		captureStdout: boolean;
		recordResourceSample?: (rssBytes: number) => void;
		/** Receives the libass/drawtext stderr lines of a successful run. */
		onStderrLines?: (lines: readonly string[]) => void;
		onSpawn?: () => void;
	},
): Promise<string> {
	return currentRenderAdapters()
		.workerProcess.execute({
			command,
			args,
			signal: currentRenderSignal() ?? new AbortController().signal,
			deadlineMs: options.timeoutMs,
			captureStdout: options.captureStdout,
			recordResourceSample: options.recordResourceSample,
			diagnose: (event) => {
                if (event.operation === "spawn" && event.status === "completed") options.onSpawn?.();
                diagnoseRenderProcessOperation(event);
            },
			...(options.onStderrLines ? { stderrLinePattern: CAPTION_RENDER_DIAGNOSTIC_PATTERN } : {}),
		})
		.then((result) => {
			options.onSpawn?.();
			options.onStderrLines?.(result.stderrLines ?? []);
			return result.stdout.toString("utf8");
		}).catch((error: unknown) => { throw normalizeRenderProcessFailure(error); });
}

function diagnoseRenderProcessOperation(event: WorkerProcessDiagnostic): void {
	log(
		event.status === "failed" ? "error" : "info",
		"clip_render_command_operation",
		{
			phase: "command_execution",
			...event,
		},
	);
}

async function execCommand(
	command: string,
	args: string[],
	options?: {
		timeoutMs?: number;
		recordResourceSample?: (rssBytes: number) => void;
		onStderrLines?: (lines: readonly string[]) => void;
		onSpawn?: () => void;
	},
) {
	await runCommand(command, args, {
		timeoutMs:
			options?.timeoutMs ?? currentRenderConfig().renderCommandTimeoutMs,
		captureStdout: false,
		recordResourceSample: options?.recordResourceSample,
		onStderrLines: options?.onStderrLines,
		onSpawn: options?.onSpawn,
	});
}

/** Ranged source reads (default): every builder already puts `-ss` before
 *  `-i`, so handing ffmpeg a presigned HTTPS URL makes it range-request only
 *  the clip windows instead of the whole object — clip-preview.ts measured
 *  11.72s wall for a 38s cut off a 531MB 4K source with this exact pattern.
 *  For a 2h podcast, 6-10 clips read ~5-8% of the source bytes vs 100% for
 *  the old full-file download. Only demonstrated ranged transport failures
 *  permit recovery. */
const RENDER_SOURCE_URL_TTL_SEC = 12 * 60 * 60;

function isHttpSource(input: string): boolean {
	return /^https?:\/\//i.test(input);
}

async function probeSource(sourcePath: string): Promise<SourceProbe> {
	const config = currentRenderConfig();
	return currentRenderAdapters().workerProcess.inspectMedia({
		sourcePath,
		signal: currentRenderSignal() ?? new AbortController().signal,
		deadlineMs: config.probeCommandTimeoutMs,
		diagnose: diagnoseRenderProcessOperation,
	});
}

type RequiredSourceOperation = "source_presign" | "ranged_probe";

function diagnoseRequiredSourceOperation(input: {
	attempt: ClipRenderingWorkflowAttempt;
	operation: RequiredSourceOperation;
	startedAtMs: number;
	failure?: WorkflowFailure;
	cacheHit?: boolean;
}): void {
	log(
		input.failure ? "error" : "info",
		input.failure
			? "clip_render_source_operation_failed"
			: "clip_render_source_operation_completed",
		{
			workflowRunId: input.attempt.workflowRunId,
			projectId: input.attempt.projectId,
			workflowAttemptId: input.attempt.attemptId,
			phase: "source_resolution",
			operation: input.operation,
			...(input.failure
				? {
						failureCode: input.failure.code,
						disposition: input.failure.disposition,
					}
				: {}),
			...(input.cacheHit ? { cacheHit: true } : {}),
			elapsedMs: currentTimeMs() - input.startedAtMs,
		},
	);
}

async function resolveRequiredSource(input: {
	sourceStorageKey: string | null;
	sourceSizeBytes: number | null;
	attempt: ClipRenderingWorkflowAttempt;
}): Promise<{ sourcePath: string; probe: SourceProbe }> {
	const sourceStorageKey = input.sourceStorageKey;
	if (!sourceStorageKey) {
		throw new WorkflowFailure(
			"source_storage_key_missing",
			"permanent",
			"The project source file is unavailable",
		);
	}

	currentRenderSignal()?.throwIfAborted();
	let presignedUrl: string | null = null;
	const presignStartedAtMs = currentTimeMs();
	try {
		presignedUrl = await withRenderOperationDeadline({
			operation: () =>
				currentRenderAdapters().storage.presignDownloadUrl({
					key: sourceStorageKey,
					expiresIn: RENDER_SOURCE_URL_TTL_SEC,
				}),
			deadlineMs: currentRenderConfig().storageOperationTimeoutMs,
			timeoutFailure: () =>
				new WorkflowFailure(
					"source_presign_timeout",
					"retryable",
					"Required source presigning timed out",
				),
		});
		currentRenderSignal()?.throwIfAborted();
		diagnoseRequiredSourceOperation({
			attempt: input.attempt,
			operation: "source_presign",
			startedAtMs: presignStartedAtMs,
		});
	} catch (error) {
		rethrowRenderControlFlow(error);
		const failure =
			error instanceof WorkflowFailure
				? error
				: new WorkflowFailure(
						"source_presign_failed",
						"retryable",
						"Required source could not be presigned",
					);
		diagnoseRequiredSourceOperation({
			attempt: input.attempt,
			operation: "source_presign",
			startedAtMs: presignStartedAtMs,
			failure,
		});
		throw failure;
	}

	if (!presignedUrl || !isHttpSource(presignedUrl)) {
		throw new WorkflowFailure(
			"source_presign_failed",
			"retryable",
			"Required source access location is unavailable",
		);
	}

	currentRenderSignal()?.throwIfAborted();
	const probeStartedAtMs = currentTimeMs();
	// The signed URL is always fresh; only the probe of the immutable
	// object behind it is reused.
	const facts = currentRenderAdapters().facts;
	const probeIdentity = sourceProbeIdentity(
		sourceStorageKey,
		input.sourceSizeBytes,
	);
	const cachedProbe = facts.sourceProbe(probeIdentity);
	if (cachedProbe) {
		diagnoseRequiredSourceOperation({
			attempt: input.attempt,
			operation: "ranged_probe",
			startedAtMs: probeStartedAtMs,
			cacheHit: true,
		});
		return { sourcePath: presignedUrl, probe: cachedProbe };
	}
	try {
		const probe = await probeSource(presignedUrl);
		currentRenderSignal()?.throwIfAborted();
		facts.rememberSourceProbe(probeIdentity, probe);
		diagnoseRequiredSourceOperation({
			attempt: input.attempt,
			operation: "ranged_probe",
			startedAtMs: probeStartedAtMs,
		});
		return { sourcePath: presignedUrl, probe };
	} catch (error) {
		rethrowRenderControlFlow(error);
		const transport = isSourceTransportFailure(error);
		const failure = transport
			? new WorkflowFailure(
					"source_download_failed",
					"retryable",
					"Failed to read required source",
					error instanceof Error ? { cause: error } : undefined,
				)
			: workflowFailureFromUnknown(error);
		diagnoseRequiredSourceOperation({
			attempt: input.attempt,
			operation: "ranged_probe",
			startedAtMs: probeStartedAtMs,
			failure,
		});
		throw transport ? failure : error;
	}
}

/**
 * Decides whether a downloaded canvas-background image should be used as-is
 * or degraded to the solid-color fallback, given whether ffprobe found a
 * decodable video/image stream in it. Kept as a pure function, separate from
 * the ffprobe I/O in `probeBackgroundImageDecodable` below, specifically so
 * the degrade decision is unit-testable without shelling out to ffprobe —
 * tests can stub `decodable` directly.
 */
function resolveBackgroundPlanForDownloadedImage(params: {
	decodable: boolean;
	color: string;
	imagePath: string;
}): BackgroundPlan {
	if (!params.decodable) {
		return { mode: "color", color: params.color, imagePath: null };
	}
	return { mode: "image", color: params.color, imagePath: params.imagePath };
}

/**
 * Probes a downloaded canvas-background file for a decodable video/image
 * stream. `downloadUrlToFile` only validates HTTP status/size/SSRF — a URL
 * that 200s with an HTML page (e.g. the user pasted a page URL instead of a
 * direct image URL) downloads "successfully" but isn't actually decodable,
 * and feeding it to ffmpeg as `-i` fails every render variant. Mirrors
 * `probeSource`'s ffprobe invocation; returns false (never throws) on any
 * probe failure or parse error so the caller can degrade to the color
 * fallback exactly like a download failure.
 */
/**
 * Bounded background task queue for overlapping R2 uploads with the next
 * clip's detection/encode (measured: upload is ~50-60% of per-clip wall time
 * on a residential uplink and is pure network wait while ffmpeg sits idle).
 *
 * Semantics callers rely on:
 *  - At most `limit` tasks run concurrently; excess tasks queue FIFO.
 *  - `schedule` never throws. Task rejection is recorded immediately, every
 *    later task still gets its turn, and `drain()` rethrows the first error
 *    only after the complete scheduled set has settled.
 *  - Attempt cancellation rejects queued tasks without starting them. An active
 *    upload belongs to the signed control server, whose transfer stops with the
 *    session.
 *  - `drain()` resolves only when every scheduled task (including ones
 *    scheduled after a previous drain) has settled. Idempotent; safe to call
 *    from both the success path and `finally`.
 */
function createBoundedTaskQueue(
	limit: number,
	signal?: AbortSignal,
): {
	schedule: (task: () => Promise<void>) => void;
	drain: () => Promise<void>;
	/** Number of tasks scheduled over the queue's lifetime (for logging). */
	scheduledCount: () => number;
} {
	const concurrency = Math.min(4, Math.max(1, Math.floor(limit)));
	let active = 0;
	let scheduled = 0;
	let settled = 0;
	let firstError: unknown = null;
	const waiting: Array<() => Promise<void>> = [];
	const inFlight = new Set<Promise<void>>();

	const cancellationReason = () =>
		signal?.reason instanceof Error
			? signal.reason
			: new DOMException("Clip render cancelled", "AbortError");

	const recordError = (error: unknown) => {
		if (firstError === null) firstError = error;
	};

	signal?.addEventListener(
		"abort",
		() => {
			const rejectedCount = waiting.splice(0, waiting.length).length;
			settled += rejectedCount;
			if (rejectedCount > 0) recordError(cancellationReason());
		},
		{ once: true },
	);

	const pump = () => {
		while (active < concurrency && waiting.length > 0) {
			const task = waiting.shift()!;
			active += 1;
			const p = Promise.resolve()
				.then(task)
				.catch(recordError)
				.finally(() => {
					active -= 1;
					settled += 1;
					inFlight.delete(p);
					pump();
				});
			inFlight.add(p);
		}
	};

	return {
		schedule: (task) => {
			scheduled += 1;
			if (signal?.aborted) {
				settled += 1;
				recordError(cancellationReason());
				return;
			}
			waiting.push(task);
			pump();
		},
		drain: async () => {
			// New tasks can be scheduled while draining (not expected today, but
			// cheap to be correct about): loop until truly quiet.
			while (inFlight.size > 0 || waiting.length > 0) {
				await Promise.all([...inFlight]);
			}
			if (settled !== scheduled) {
				throw new Error(
					"Upload queue drained before every scheduled task settled",
				);
			}
			if (firstError !== null) throw firstError;
		},
		scheduledCount: () => scheduled,
	};
}

/** Everything one attempt holds in the worker's scratch space beyond its directory:
 *  reference-counted files and ledger reservations, all released at the end of the run. */
interface RunScratch {
	files: ScratchFileRefs;
	held: RenderReservation[];
}

function createRunScratch(): RunScratch {
	return {
		files: new ScratchFileRefs(undefined, (path, error) =>
			log("error", "clip_render_scratch_unlink_failed", {
				phase: "cleanup",
				operation: "scratch_unlink",
				failureCode: "scratch_unlink_failed",
				errorCode: error instanceof Error ? error.name : "unlink_failed",
				fileName: basename(path),
			}),
		),
		held: [],
	};
}

function releaseRunScratch(scratch: RunScratch): void {
	for (const reservation of scratch.held.splice(0)) reservation.release();
}

function sleepOnRenderClock(
	ms: number,
	signal: AbortSignal | undefined,
): Promise<void> {
	const clock = currentRenderAdapters().clock;
	return new Promise<void>((resolve, reject) => {
		const timer = clock.setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		const onAbort = () => {
			clock.clearTimeout(timer);
			reject(
				signal?.reason instanceof Error
					? signal.reason
					: new DOMException("Clip render cancelled", "AbortError"),
			);
		};
		signal?.addEventListener("abort", onAbort, { once: true });
		if (signal?.aborted) onAbort();
	});
}

function resourceBudget() {
	return renderResourceBudgetFor(currentRenderConfig());
}

function budgetEnvironment(): BudgetEnvironment {
	const adapters = currentRenderAdapters();
	return {
		statfs: adapters.workspace.statfs,
		nowMs: () => adapters.clock.nowMs(),
		sleep: sleepOnRenderClock,
		signal: currentRenderSignal(),
	};
}

async function reserveScratch(
	scratch: RunScratch,
	request: ReservationRequest,
): Promise<RenderReservation> {
	const reservation = await resourceBudget().reserve(
		request,
		budgetEnvironment(),
	);
	scratch.held.push(reservation);
	return reservation;
}

/** Blocks the producer until the upload backlog and disk allow another output,
 *  then makes the output file this attempt's responsibility until it uploads. */
async function reserveOutputSlot(
	scratch: RunScratch,
	output: PendingRenderOutput,
	editedDurationSec: number,
	directory: string,
): Promise<RenderReservation> {
	const reservation = await reserveScratch(scratch, {
		directory,
		bytes: estimateRenderOutputBytes(editedDurationSec),
		kind: "output",
	});
	scratch.files.retain(output.outputPath);
	return reservation;
}

/** An output that never reached an upload: free its reservation and partial file. */
async function abandonOutputSlot(
	scratch: RunScratch,
	output: PendingRenderOutput,
	reservation: RenderReservation | null,
): Promise<void> {
	if (!reservation) return;
	reservation.release();
	await scratch.files.release(output.outputPath);
}

function encodeDeadlineFor(
	probe: SourceProbe,
	editedDurationSec: number,
	hdr: boolean,
): number {
	return renderEncodeDeadlineMs(
		{
			editedDurationSec,
			sourceWidth: probe.width,
			sourceHeight: probe.height,
			hdr: hdr || hdrColorOf(probe) !== null,
		},
		currentRenderConfig(),
	);
}

/** Upload concurrency for the Clip Render Attempt's bounded queue —
 *  2 keeps one upload streaming while a burst finishes, without letting a
 *  slow uplink stack every clip's file into concurrent connections. */
function uploadConcurrency(): number {
	return currentRenderConfig().uploadConcurrency;
}

async function commitProvisionalRenderUpload<T>(input: {
	signal?: AbortSignal;
	complete: () => Promise<T>;
	discard: (
		reason: string,
	) => Promise<"deleted" | "referenced" | "orphan_candidate">;
	retain: (reason: string) => void;
}): Promise<T> {
	if (input.signal?.aborted) {
		// Completion has never been invoked for this attempt-unique object.
		await input.discard("attempt_cancelled_after_upload");
		input.signal.throwIfAborted();
	}
	try {
		return await input.complete();
	} catch (error) {
		// A thrown call is not proof of rollback, even on ownership loss or
		// cancellation. The transaction may have committed before losing its ACK.
		input.retain("completion_uncertain");
		if (input.signal?.aborted || error instanceof WorkflowAttemptLost) {
			throw error;
		}
		throw new RenderPersistenceFailure(error, "orphan_candidate");
	}
}

async function uploadRenderedOutput(params: {
	attempt: WorkflowAttemptRef;
	workflowRunId: string;
	projectId: string;
	output: PendingRenderOutput;
	validated: ValidatedRenderResult;
	/** Compact JSON-encoded Pexels attribution for any B-roll used in this
	 *  render, so crediting is possible after the fact. There's no dedicated
	 *  DB column reachable without a migration or editing clip.service.ts (out
	 *  of scope here) — object storage metadata is the persistence mechanism
	 *  this task owns end-to-end. See the B-roll upgrade report for the exact
	 *  `Clip.brollAttribution Json?` follow-up if durable, per-clip-queryable
	 *  attribution is wanted later. */
	brollCredits?: string | null;
	/** Wall-clock of the ffmpeg encode that produced this output. For the
	 *  shared multi-output encode the same value is reported for every output
	 *  it covered. */
	encodeMs?: number;
	motionAnalytics: MotionRenderAnalyticsMetadata;
}): Promise<boolean> {
	const orphanCandidate = (reason: string, error?: unknown) => {
		log(
			"error",
			reason === "completion_uncertain"
				? "clip_render_provisional_object_retained"
				: "clip_render_provisional_cleanup_failed",
			{
				workflowRunId: params.workflowRunId,
				attemptId: params.attempt.attemptId,
				projectId: params.projectId,
				clipId: params.output.clipId,
				clipRenderId: params.output.clipRenderId,
				phase: "cleanup",
				operation:
					reason === "completion_uncertain"
						? "reconcile_object"
						: "storage_delete",
				reason,
				objectKey: params.output.storageKey,
				objectKeyClass: classifyRenderObjectKey(params.output.storageKey),
				failureCode:
					reason === "completion_uncertain"
						? "render_commit_uncertain"
						: "provisional_object_delete_failed",
				disposition: "orphan_candidate",
				cleanupResult: "orphan_candidate",
				...(error
					? {
							errorCode:
								error instanceof Error ? error.name : "storage_delete_failed",
						}
					: {}),
			},
		);
	};
	const deleteProvisionalObject = async (reason: string) => {
		// Cleanup gets a fresh budget after cancellation, independent of PUT's
		// deadline. Race the operation as well, so a stuck adapter cannot hang it.
		const controller = new AbortController();
		const clock = currentRenderAdapters().clock;
		let timer: ReturnType<typeof clock.setTimeout> | undefined;
		try {
			return await new Promise<"deleted" | "referenced">((resolve, reject) => {
				timer = clock.setTimeout(() => {
					const error = new DOMException(
						"Render object cleanup timed out",
						"TimeoutError",
					);
					controller.abort(error);
					reject(error);
				}, 5_000);
				Promise.resolve()
					.then(async () => {
						if (
							!isAttemptUniqueProjectRenderObjectKey(
								params.output.storageKey,
								params.projectId,
							)
						) {
							throw new Error("Unexpected provisional render object key");
						}
						const references =
							await currentRenderAdapters().state.getProjectRenderStorageReferences(
								params.projectId,
							);
						controller.signal.throwIfAborted();
						if (references.has(params.output.storageKey))
							return "referenced" as const;
						await currentRenderAdapters().storage.deleteObject(
							params.output.storageKey,
							{ signal: controller.signal },
						);
						return "deleted" as const;
					})
					.then(resolve, reject);
			});
		} catch (error) {
			orphanCandidate(reason, error);
			return "orphan_candidate" as const;
		} finally {
			if (timer !== undefined) clock.clearTimeout(timer);
		}
	};

	const uploadStartedAtMs = currentTimeMs();
	await currentRenderAdapters().storage.putFileFromPath({
		key: params.output.storageKey,
		filePath: params.output.outputPath,
		contentType: "video/mp4",
		metadata: {
			project_id: params.projectId,
			clip_id: params.output.clipId,
			workflow_run_id: params.workflowRunId,
			format: params.output.aspectRatio,
			...(params.brollCredits ? { broll_credits: params.brollCredits } : {}),
		},
	});
	const uploadMs = currentTimeMs() - uploadStartedAtMs;

	const { persisted } = await commitProvisionalRenderUpload({
		signal: currentRenderSignal(),
		complete: () =>
			currentRenderAdapters().clip.completeClipRenderVariant(
				params.attempt,
				params.output.clipRenderId,
				{
					storageKey: params.output.storageKey,
					sizeBytes: params.validated.sizeBytes,
					durationSec: params.validated.durationSec,
					motionAnalytics: params.motionAnalytics,
					captionDiagnostics: captionDiagnosticsOf(params.validated),
				},
			),
		discard: deleteProvisionalObject,
		retain: orphanCandidate,
	});

	if (!persisted) {
		// Acknowledged false proves this call did not publish its unique key.
		// Recheck references before deleting, including a same-token replay.
		// Thrown calls never reach this deletion path.
		const cleanupResult = await deleteProvisionalObject("variant_superseded");
		log("info", "clip_render_variant_completion_stale_discarded", {
			workflowRunId: params.workflowRunId,
			clipId: params.output.clipId,
			clipRenderId: params.output.clipRenderId,
			aspectRatio: params.output.aspectRatio,
			phase: "persistence",
			operation: "complete_clip_render_variant",
			failureCode: "variant_superseded",
			disposition: "superseded",
			objectKeyClass: classifyRenderObjectKey(params.output.storageKey),
			cleanupResult,
		});
		return false;
	}

	log("info", "clip_render_variant_completed", {
		workflowRunId: params.workflowRunId,
		clipId: params.output.clipId,
		clipRenderId: params.output.clipRenderId,
		clipIndex: params.output.clipIndex,
		aspectRatio: params.output.aspectRatio,
		sizeBytes: params.validated.sizeBytes,
		uploadMs,
		...(params.encodeMs !== undefined ? { encodeMs: params.encodeMs } : {}),
	});
	return true;
}

function currentTimeMsForTelemetry(): number { return performance.now(); }

export class ClipRenderAttempt {
	readonly #run: WorkflowRunJob;
	readonly #config: Readonly<RenderConfig>;
	readonly #lifecycle: ClipRenderAttemptLifecycle;
	readonly #makeAdapters: ClipRenderAttemptDependencies["adapters"];

	constructor(dependencies: ClipRenderAttemptDependencies) {
		this.#run = dependencies.run;
		this.#config = dependencies.config;
		this.#lifecycle = dependencies.lifecycle;
		this.#makeAdapters = dependencies.adapters;
	}

	async execute(
		attempt: ClipRenderingWorkflowAttempt,
		context: WorkflowAttemptContext,
	): Promise<RenderGroupOutcome> {
		if (
			attempt.workflowRunId !== this.#run.id ||
			attempt.projectId !== this.#run.projectId
		) {
			throw new WorkflowAttemptLost(attempt);
		}
		const ownershipController = new AbortController();
		const signal = AbortSignal.any([
			context.signal,
			ownershipController.signal,
		]);
		const withAttemptDiagnosticContext =
			(
				diagnose: ClipRenderAttemptAdapters["diagnose"],
			): ClipRenderAttemptAdapters["diagnose"] =>
			(event) =>
				diagnose({
					...event,
					context: sanitizeRenderDiagnosticValue({
						...event.context,
						workflowRunId: attempt.workflowRunId,
						workflowAttemptId: attempt.attemptId,
						projectId: attempt.projectId,
						stage: attempt.stage,
 clipId: renderExecutionStorage.getStore()?.clipId,
 exportId: renderExecutionStorage.getStore()?.exportId,
 editorRevision: renderExecutionStorage.getStore()?.editorRevision,
 sourceFingerprint: renderExecutionStorage.getStore()?.sourceFingerprint,
 retryLimit: 3,
						attemptCount: attempt.attemptCount,
					}) as Record<string, unknown>,
				});
		const providedAdapters = this.#makeAdapters(
			signal,
			withAttemptDiagnosticContext,
		);
		const emitTelemetry = withAttemptDiagnosticContext(providedAdapters.diagnose);
    const telemetry = new RenderAttemptTelemetry((event) => emitTelemetry({ ...event, context: { ...event.context, resources: resourceBudget().snapshot(), ...renderReplicaResources() } }), currentTimeMsForTelemetry);
		const adapters = {
			...providedAdapters,
 workerProcess: telemetry.wrap(providedAdapters.workerProcess, { inspectMedia: "probe" }),
 storage: telemetry.wrap(providedAdapters.storage, { presignDownloadUrl: "presign", downloadObjectToFile: "download", putFileFromPath: "upload", deleteObject: "cleanup" }),
 analysis: telemetry.wrap(providedAdapters.analysis, { extractFaceDetectionSegment: "download", detectFacePath: "analysis", detectMultiFacePath: "analysis", detectSceneCuts: "analysis", detectPipPath: "analysis" }),
 optionalAssets: telemetry.wrap(providedAdapters.optionalAssets, { downloadUrlToFile: "download", validateOptionalMedia: "asset_validation" }),
 clip: telemetry.wrap(providedAdapters.clip, { markClipRenderVariantRendering: "persistence", completeClipRenderVariant: "persistence", failClipRenderVariant: "persistence" }),
 composition: telemetry.wrap(providedAdapters.composition, { compileCommand: "compose" }),
 ...(providedAdapters.layoutEvidence ? { layoutEvidence: telemetry.wrap(providedAdapters.layoutEvidence, { readCompatibleDurable: "evidence_read" }) } : {}),
			diagnose: withAttemptDiagnosticContext(providedAdapters.diagnose),
		};
		return renderExecutionStorage.run(
			{
				config: this.#config,
 telemetry,
				signal,
				adapters,
				attempt,
				lifecycle: this.#lifecycle,
				sourceFingerprint: "unresolved",
				executionStarted: null,
			},
			async () => {
				const attemptStartedAtMs = currentTimeMs();
				try {
					signal.throwIfAborted();
					const workSet = await this.#lifecycle.beginRenderGroup(attempt);
					signal.throwIfAborted();
					const outcome =
						workSet.variantIds.length === 0
							? await settleRenderGroup(this.#lifecycle, attempt)
							: await executeClipRenderAttempt(
									this.#run,
									signal,
									attempt,
									this.#lifecycle,
									workSet.variantIds,
									(error) => ownershipController.abort(error),
								);
					log("info", "clip_render_attempt_settled", {
						phase: "settlement",
						operation: "finish_render_group",
						disposition: outcome.status,
						retryState:
							outcome.status === "queued" ? "retry_scheduled" : "terminal",
						requested: outcome.requested,
						succeeded: outcome.succeeded,
						failed: outcome.failed,
						superseded: outcome.superseded,
						elapsedMs: currentTimeMs() - attemptStartedAtMs,
					});
					return outcome;
				} catch (error) {
					if (error instanceof WorkflowAttemptLost) {
						log("error", "clip_render_attempt_interrupted", {
							phase: "ownership",
							operation: "execute",
							failureCode: error.code,
							disposition: "control",
							retryState: "reaper_owned",
							elapsedMs: currentTimeMs() - attemptStartedAtMs,
						});
					}
					throw error;
				} finally {
 telemetry.finish({ elapsedMs: currentTimeMs() - attemptStartedAtMs, resources: resourceBudget().snapshot(), ...renderReplicaResources() });
}
			},
		);
	}
}

type FrozenRenderingState = NonNullable<
	Awaited<
		ReturnType<
			ClipRenderAttemptAdapters["state"]["getFrozenRenderingStateForWorkSet"]
		>
	>
>;

/** Records the group's durable start (every settlement is a charged
 *  execution, so retries stay bounded), then its settlement. */
async function settleRenderGroup(
	lifecycle: ClipRenderAttemptLifecycle,
	attempt: ClipRenderingWorkflowAttempt,
): Promise<RenderGroupOutcome> {
	await ensureExecutionStarted();
	return lifecycle.finishRenderGroup(attempt);
}

async function executeClipRenderAttempt(
	run: WorkflowRunJob,
	signal: AbortSignal,
	attempt: ClipRenderingWorkflowAttempt,
	lifecycle: ClipRenderAttemptLifecycle,
	workSetVariantIds: readonly string[],
	abortAttempt: (error: WorkflowAttemptLost) => void,
): Promise<RenderGroupOutcome> {
	signal.throwIfAborted();
	const frozenState =
		await currentRenderAdapters().state.getFrozenRenderingStateForWorkSet(
			run.projectId,
			run.id,
			workSetVariantIds,
		);
	signal.throwIfAborted();
	if (frozenState) {
		requireExecutionContext().sourceFingerprint = createHash("sha256").update(`${frozenState.sourceStorageKey ?? "none"}#${frozenState.sourceSizeBytes ?? "unknown"}`).digest("hex");
	}

	const pendingRenders = (frozenState?.pendingRenders ?? []).filter((render) =>
		workSetVariantIds.includes(render.id),
	);
	if (!frozenState || pendingRenders.length === 0) {
		return settleRenderGroup(lifecycle, attempt);
	}

	// Watermark presence is a run-level entitlement (vizard-parity Phase C
	// export options) — looked up once per run, same as before, but now
	// through the shared hasFeature helper instead of a bare tier check so
	// this is the only place billing.service's PLAN_FEATURES matrix needs to
	// be consulted for it. Resolution, by contrast, is per-row (see
	// `PendingRenderOutput.resolution`, already entitlement-clamped when the
	// row was created by clip.service's triggerClipRendering/
	// autoQueueDefaultRenders) — a single run can, in principle, cover rows at
	// different resolutions.
 const executionContext = requireExecutionContext();
 executionContext.clipId = pendingRenders[0]?.clipId;
 executionContext.exportId = pendingRenders[0]?.exportVariant?.exportId ?? null;
 executionContext.editorRevision = pendingRenders[0]?.clip?.editorRevision;
	const pricingTier = frozenState.pricingTier;
  const applyWatermark = frozenState.frozenWatermark ?? !hasFeature(pricingTier, "export.noWatermark");

	const runStartedAtMs = currentTimeMs();
	const limits = currentRenderConfig();
	log("info", "clip_rendering_run_started", {
		workflowRunId: run.id,
		projectId: run.projectId,
		pricingTier,
		// Effective resource policy, recorded so a slow or deferred run is explainable.
		resourcePolicy: {
			encodeDeadlineFloorMs: limits.renderDeadlineFloorMs,
			encodeDeadlineCeilingMs: limits.renderCommandTimeoutMs,
			uploadMaxWaitingJobs: limits.uploadMaxWaitingJobs,
			uploadMaxWaitingBytes: limits.uploadMaxWaitingBytes,
			diskMinFreeBytes: limits.diskMinFreeBytes,
			diskMinFreeFraction: limits.diskMinFreeFraction,
			scratchMaxBytes: limits.scratchMaxBytes,
			scratchMaxVolumeFraction: limits.scratchMaxVolumeFraction,
			brollCacheMaxBytes: limits.brollCacheMaxBytes,
		},
	});

	const touchedOptionalAssetClasses = new Set<OptionalAssetClass>();
	return currentRenderAdapters().workerProcess.withScratchDirectory(
		"narriflow-render-",
		(tempDir) =>
			executeClipRenderAttemptInScratch({
				run,
				signal,
				attempt,
				lifecycle,
				workSetVariantIds,
				abortAttempt,
				frozenState,
				pendingRenders,
				applyWatermark,
				runStartedAtMs,
				tempDir,
				touchedOptionalAssetClasses,
			}),
		(event) => {
			for (const assetClass of touchedOptionalAssetClasses) {
				diagnoseOptionalAssetFallback({
					assetClass,
					phase: "cleanup",
					failureCode: "optional_asset_cleanup_failed",
					context: { workflowRunId: run.id, projectId: run.projectId },
				});
			}
			log("error", "clip_render_workspace_cleanup_failed", {
				workflowRunId: run.id,
				projectId: run.projectId,
				phase: "cleanup",
				...event,
			});
		},
		{ workflowRunId: run.id, attemptId: attempt.attemptId },
	);
}

/** A dub's narration is the clip's dialogue, not an optional asset: an
 *  unavailable or undecodable file fails the render instead of degrading it. */
async function resolveDubAudio(input: {
	dub: FrozenRenderDub;
	clip: { id: string };
	tempDir: string;
}): Promise<{ path: string }> {
	const path = join(input.tempDir, `dub-${input.clip.id}.mp3`);
	await currentRenderAdapters().storage.downloadObjectToFile({
		key: input.dub.audioStorageKey,
		filePath: path,
	});
	const inspected = await probeSource(path);
	if (!inspected.hasAudio || inspected.hasVideo) {
		throw new WorkflowWorkerError(
			"dub_audio_invalid",
			"The dub's narration has no decodable audio",
			"permanent",
		);
	}
	return { path };
}

async function resolveClipAudioAssets(input: {
	run: WorkflowRunJob;
	clip: { id: string };
	frozenState: FrozenRenderingState;
	studioEdits: StudioEdits;
	clipDurationSec: number;
	tempDir: string;
	touchedOptionalAssetClasses: Set<OptionalAssetClass>;
}) {
	const {
		run,
		clip,
		frozenState,
		studioEdits,
		clipDurationSec,
		tempDir,
		touchedOptionalAssetClasses,
	} = input;
	// Music Blocks (`studioEdits.music.blocks`). A library asset
	// (vizard-parity.md "Music/SFX library" — `studioMusicBlockSchema.assetId`)
	// wins over the pasted `url` at render time, the precedence the schema's
	// own doc comment documents. Each block is resolved independently and
	// best-effort: a lookup, download or decode failure is logged and skips
	// THAT block only, never the clip (the existing `music_download_failed`
	// policy). Blocks that reuse a track share one download, keyed by asset
	// id or URL.
	const musicPlans: ResolvedMusicAsset[] = [];
	const musicSources = new Map<
		string,
		Promise<{ path: string; durationSec: number | undefined } | null>
	>();
	const resolveMusicSource = async (
		block: StudioMusicBlock,
		sourceIndex: number,
	) => {
		let musicUrl: string | null = null;
		let musicDurationSec: number | undefined;
		// M6 (vizard-parity.md "Music/SFX library"): an AudioAsset-resolved
		// music track already passed the AUDIO_UPLOAD_MAX_BYTES gate once at
		// upload time (or is a curated row seeded well under it) — downloading
		// it back down for a render must not silently inherit the much larger
		// 250MB pasted-URL/B-roll budget. A pasted `url` (no assetId) predates
		// this change and keeps the original 250MB policy.
		let musicUrlIsAssetResolved = false;
		const context = {
			workflowRunId: run.id,
			clipId: clip.id,
			musicBlockId: block.id,
		};
		if (block.assetId) {
			try {
				const resolved =
					await currentRenderAdapters().audioAsset.resolveRenderSource(
						frozenState.workspaceOwnerUserId,
						block.assetId,
						frozenState.workspaceId,
					);
				musicUrl = resolved?.url ?? null;
				musicDurationSec = resolved?.durationSec;
				musicUrlIsAssetResolved = Boolean(resolved);
				if (!resolved) {
					diagnoseOptionalAssetFallback({
						assetClass: "music",
						phase: "lookup",
						failureCode: "music_asset_unavailable",
						context,
					});
				}
			} catch (error) {
				rethrowOptionalAssetFailure(error);
				const accessFailure = optionalAccessFailure(error, "music");
				diagnoseOptionalAssetFallback({
					assetClass: "music",
					...accessFailure,
					context,
				});
			}
		} else {
			musicUrl = block.url;
		}
		if (!musicUrl) return null;

		try {
			currentRenderAdapters().optionalAssets.assertUrlAllowed(musicUrl);
		} catch {
			diagnoseOptionalAssetFallback({
				assetClass: "music",
				phase: "lookup",
				failureCode: "music_url_rejected",
				context,
			});
			return null;
		}
		touchedOptionalAssetClasses.add("music");
		const musicPath = join(tempDir, `music-${clip.id}-${sourceIndex}.bin`);
		try {
			await currentRenderAdapters().optionalAssets.downloadUrlToFile(
				musicUrl,
				musicPath,
				"music_download_failed",
				musicUrlIsAssetResolved
					? { maxBytes: AUDIO_UPLOAD_MAX_BYTES }
					: undefined,
			);
		} catch (error) {
			rethrowOptionalAssetFailure(error);
			diagnoseOptionalAssetFallback({
				assetClass: "music",
				phase: "download",
				failureCode: "music_download_failed",
				context,
			});
			return null;
		}
		return { path: musicPath, durationSec: musicDurationSec };
	};
	for (const block of studioEdits.music.blocks) {
		const blockStartSec = block.startSec;
		const blockEndSec = Math.min(block.endSec ?? clipDurationSec, clipDurationSec);
		if (!(blockEndSec > blockStartSec)) {
			log("info", "clip_music_block_skipped_beyond_duration", {
				workflowRunId: run.id,
				clipId: clip.id,
				musicBlockId: block.id,
				startSec: block.startSec,
				clipDurationSec,
			});
			continue;
		}
		const sourceKey = block.assetId ? `asset:${block.assetId}` : `url:${block.url}`;
		let source = musicSources.get(sourceKey);
		if (!source) {
			source = resolveMusicSource(block, musicSources.size);
			musicSources.set(sourceKey, source);
		}
		const resolved = await source;
		if (!resolved) continue;
		try {
			// The block plays the track from its in-point and loops it, so the
			// probe window is the block's own length, with the in-point folded
			// into the track when its length is known.
			const inPointSec =
				resolved.durationSec && resolved.durationSec > 0
					? block.sourceStartSec % resolved.durationSec
					: block.sourceStartSec;
			const decodable =
				await currentRenderAdapters().optionalAssets.validateOptionalMedia(
					resolved.path,
					"audio",
					{ startSec: inPointSec, durationSec: blockEndSec - blockStartSec },
				);
			if (decodable) {
				musicPlans.push({
					id: block.id,
					path: resolved.path,
					ref: compositionAssetRef("music", block.assetId ?? block.url!),
					durationSec: resolved.durationSec,
				});
			} else {
				diagnoseOptionalAssetFallback({
					assetClass: "music",
					phase: "decode",
					failureCode: "music_media_invalid",
					context: {
						workflowRunId: run.id,
						clipId: clip.id,
						musicBlockId: block.id,
					},
				});
			}
		} catch (error) {
			rethrowOptionalAssetFailure(error);
			diagnoseOptionalAssetFallback({
				assetClass: "music",
				phase: "decode",
				failureCode: "music_media_invalid",
				context: {
					workflowRunId: run.id,
					clipId: clip.id,
					musicBlockId: block.id,
				},
			});
		}
	}

	// One-shot SFX placements (vizard-parity.md "Music/SFX library" —
	// `studioEdits.sfx[]`). Each placement is resolved/downloaded
	// independently and best-effort: a single bad placement is skipped
	// (logged) rather than failing every other placement or the whole
	// clip, mirroring the music download policy above.
	const sfxPlans: ResolvedSfxAsset[] = [];
	for (const placement of studioEdits.sfx) {
		if (placement.startSec >= clipDurationSec) {
			log("info", "clip_sfx_skipped_beyond_duration", {
				workflowRunId: run.id,
				clipId: clip.id,
				sfxId: placement.id,
				startSec: placement.startSec,
				clipDurationSec,
			});
			continue;
		}

		let sfxUrl: string | null = null;
		let sfxDurationSec: number | null = null;
		try {
			const resolved =
				await currentRenderAdapters().audioAsset.resolveRenderSource(
					frozenState.workspaceOwnerUserId,
					placement.assetId,
					frozenState.workspaceId,
				);
			sfxUrl = resolved?.url ?? null;
			sfxDurationSec = resolved?.durationSec ?? null;
			if (!resolved) {
				diagnoseOptionalAssetFallback({
					assetClass: "sound_effect",
					phase: "lookup",
					failureCode: "sound_effect_asset_unavailable",
					context: {
						workflowRunId: run.id,
						clipId: clip.id,
						sfxId: placement.id,
					},
				});
			}
		} catch (error) {
			rethrowOptionalAssetFailure(error);
			const accessFailure = optionalAccessFailure(error, "sound_effect");
			diagnoseOptionalAssetFallback({
				assetClass: "sound_effect",
				...accessFailure,
				context: {
					workflowRunId: run.id,
					clipId: clip.id,
					sfxId: placement.id,
				},
			});
		}
		if (!sfxUrl) continue;

		let sfxUrlSafe = false;
		try {
			currentRenderAdapters().optionalAssets.assertUrlAllowed(sfxUrl);
			sfxUrlSafe = true;
		} catch (error) {
			rethrowOptionalAssetFailure(error);
			diagnoseOptionalAssetFallback({
				assetClass: "sound_effect",
				phase: "lookup",
				failureCode: "sound_effect_url_rejected",
				context: {
					workflowRunId: run.id,
					clipId: clip.id,
					sfxId: placement.id,
				},
			});
		}
		if (!sfxUrlSafe) continue;

		const sfxPath = join(tempDir, `sfx-${clip.id}-${placement.id}.bin`);
		touchedOptionalAssetClasses.add("sound_effect");
		try {
			// M6: SFX placements are always resolved through an AudioAsset
			// (`assetId` is required by `studioSfxPlacementSchema`) — bounded
			// by the same AUDIO_UPLOAD_MAX_BYTES the upload gate enforced,
			// not the larger 250MB B-roll/pasted-URL budget.
			await currentRenderAdapters().optionalAssets.downloadUrlToFile(
				sfxUrl,
				sfxPath,
				"sfx_download_failed",
				{
					maxBytes: AUDIO_UPLOAD_MAX_BYTES,
				},
			);
			const decodable =
				await currentRenderAdapters().optionalAssets.validateOptionalMedia(
					sfxPath,
					"audio",
     { startSec: 0, durationSec: Math.min(sfxDurationSec ?? clipDurationSec, clipDurationSec - placement.startSec) },
				);
			if (decodable && sfxDurationSec && sfxDurationSec > 0) {
				sfxPlans.push({
					path: sfxPath,
					id: placement.id,
					ref: compositionAssetRef("sound-effect", placement.assetId),
					durationSec: sfxDurationSec,
				});
			} else {
				diagnoseOptionalAssetFallback({
					assetClass: "sound_effect",
					phase: "decode",
					failureCode: "sound_effect_media_invalid",
					context: {
						workflowRunId: run.id,
						clipId: clip.id,
						sfxId: placement.id,
					},
				});
			}
		} catch (error) {
			rethrowOptionalAssetFailure(error);
			diagnoseOptionalAssetFallback({
				assetClass: "sound_effect",
				phase: "download",
				failureCode: "sound_effect_download_failed",
				context: {
					workflowRunId: run.id,
					clipId: clip.id,
					sfxId: placement.id,
				},
			});
		}
	}

	return { musicPlans, sfxPlans };
}

// Private clip-group phase. Frozen revisions share evidence and assets; their
// failures affect only the variants in this group. Source and settlement failures
// remain owned by the enclosing Clip Render Attempt.
async function renderClipGroup(input: {
	run: WorkflowRunJob;
	attempt: ClipRenderingWorkflowAttempt;
	renderGroup: FrozenRenderingState["pendingRenders"];
	frozenState: FrozenRenderingState;
	probe: SourceProbe;
	sourcePath: string;
	tempDir: string;
	brandLogo: LogoOverlay | null;
	brandLogoWasRequested: boolean;
	touchedOptionalAssetClasses: Set<OptionalAssetClass>;
	motionAnalyticsByRenderId: Map<string, MotionRenderAnalyticsMetadata>;
	applyWatermark: boolean;
	scratch: RunScratch;
	/** Takes over the output's reservation and file reference: both are released
	 *  when its upload settles, whatever the outcome. */
	scheduleUpload(
		output: PendingRenderOutput,
		metadata: {
			validated: ValidatedRenderResult;
			brollCredits?: string | null;
			encodeMs: number;
			motionAnalytics: MotionRenderAnalyticsMetadata;
			reservation: RenderReservation;
		},
	): void;
}) {
	const {
		run,
		attempt,
		renderGroup,
		frozenState,
		probe: sourceProbe,
		sourcePath,
		tempDir,
		brandLogo,
		brandLogoWasRequested,
		touchedOptionalAssetClasses,
		motionAnalyticsByRenderId,
		applyWatermark,
		scratch,
		scheduleUpload,
	} = input;
	const storedClip = renderGroup[0]!.clipSnapshot ?? renderGroup[0]!.clip;
	const editorDocument = decodeFrozenClipEditorDocument(
		storedClip,
		frozenState.sourceDurationSeconds,
	);
	let motionAnalytics = motionRenderAnalyticsMetadata(editorDocument, {
		applyScope: "clip",
		renderOutcome: "completed",
	});
	// Export-bound rows carry a complete frozen rendering snapshot. This
	// metadata view deliberately excludes document decoding: every
	// document-owned field above crossed the canonical persistence codec.
	const clip = renderGroup[0]!.clipSnapshot
		? (renderGroup[0]!
				.clipSnapshot as unknown as (typeof renderGroup)[number]["clip"])
		: renderGroup[0]!.clip;
	const effective = resolveClipRenderTiming({
		llmModel: clip.llmModel,
		utterances: editorDocument.transcriptSlice,
		startSec: editorDocument.clipStartSec,
		endSec: editorDocument.clipEndSec,
	});
	const clipStartSec = effective.startSec;
	const clipEndSec = effective.endSec;
	const utterances = effective.transcriptSlice;
	// Holes in the source audio's own timestamps inside this clip's window are
	// invisible to the header facts; a bounded packet scan attaches them so the
	// compiler realigns the dialogue (the golden harness calls the same function).
	const probe = await requireExecutionContext().telemetry.measure("probe", "audio_gap_scan", () => withAudioTimestampGaps(currentRenderAdapters().workerProcess, sourceProbe, {
		sourcePath,
		startSec: clipStartSec,
		endSec: clipEndSec,
		signal: currentRenderSignal() ?? new AbortController().signal,
		deadlineMs: currentRenderConfig().probeCommandTimeoutMs,
		diagnose: diagnoseRenderProcessOperation,
	}));

	const deletedRanges = editorDocument.deletedRanges;
	const cutPlan = buildClipCutPlan(deletedRanges, {
		startSec: clipStartSec,
		endSec: clipEndSec,
	});
	if (cutPlan.droppedSliverCount > 0) {
		log("info", "clip_cut_plan_slivers_dropped", {
			workflowRunId: run.id,
			clipId: clip.id,
			droppedSliverCount: cutPlan.droppedSliverCount,
		});
	}
	// Every downstream duration-dependent consumer (captions, text layers,
	// transitions, music, B-roll cutaway planning, the audiogram
	// waveform/background, and the final `-t` output bound) reads THIS
	// value — the edited (post-cut) duration when the clip has real cuts,
	// otherwise the exact original `effective.durationSec` (not
	// `cutPlan.editedDurationSec`, which is ms-rounded — keeping the raw
	// value for the untouched common case is what makes the no-deletions
	// render byte-identical to before this change).
	const clipDurationSec = cutPlan.isUncut
		? effective.durationSec
		: cutPlan.editedDurationSec;
	const initialResourceMeasurement =
		measureCompositionResourceSafely() ?? resourceMeasurementFallback;
	const compositionResources = {
		planVersion: null as number | null,
		planFingerprint: null as string | null,
		requestedMode: null as CompositionMode | null,
		effectiveModes: [] as CompositionMode[],
		sceneCount: 0,
		visualLayerCount: 0,
		planningDurationMs: 0,
		analysisRequestKeys: new Set<string>(),
		analysisAttempts: 0,
		analysisExecutionCount: 0,
		detectorExecutionCount: 0,
		evidenceReadMs: 0,
		evidenceReused: [] as string[],
		extractedSegmentCount: 0,
		commandCount: 0,
		sourceDecodeCount: 0,
		commandBytes: 0,
		encodeDurationMs: 0,
		peakRssBytes: initialResourceMeasurement.rssBytes,
		peakRssScope: initialResourceMeasurement.scope,
	};
	const recordCompositionCommand = (args: readonly string[]): void => {
		compositionResources.commandCount += 1;
		compositionResources.commandBytes += commandSizeBytes("ffmpeg", args);
		const measurement = measureCompositionResourceSafely();
		if (measurement) {
			compositionResources.peakRssScope = measurement.scope;
			recordCompositionResourceSample(measurement.rssBytes);
		}
	};
	const recordCompositionResourceSample = (rssBytes: number): void => {
		compositionResources.peakRssBytes = Math.max(
			compositionResources.peakRssBytes,
			rssBytes,
		);
	};
	const recordCompositionSourceDecodeCompleted = (): void => {
		compositionResources.sourceDecodeCount += 1;
	};
	const recordCompositionEncodeCompleted = (startedAtMs: number): number => {
		const durationMs = Math.max(0, currentTimeMs() - startedAtMs);
		compositionResources.encodeDurationMs += durationMs;
		const measurement = measureCompositionResourceSafely();
		if (measurement) {
			compositionResources.peakRssScope = measurement.scope;
			recordCompositionResourceSample(measurement.rssBytes);
		}
		return durationMs;
	};
	const getAnalysisSegment = async () => {
		const segment =
			await currentRenderAdapters().analysis.extractFaceDetectionSegment({
				sourcePath,
				tempDir,
				clipId: clip.id,
				workflowRunId: run.id,
				clipStartSec,
				durationSec: effective.durationSec,
				...(resolveDisplayGeometry(probe).oriented
					? { orientedSource: true }
					: {}),
			});
		if (segment && segment.path !== sourcePath)
			compositionResources.extractedSegmentCount += 1;
		return segment ? { ...segment, durationSec: effective.durationSec } : null;
	};

	const captionPreset = editorDocument.captionPreset;
	const studioEdits = editorDocument.studioEdits;

	// Per-clip effective logo: this clip's studioEdits.logo override
	// merged over the project-wide brandLogo (frozen snapshot + already
	// -downloaded file). `null` whenever there's no logo asset at all, or
	// this clip's override disables it.
	const logo = resolveClipLogoOverlay(brandLogo, studioEdits.logo);
	const plannedLogoSettings = brandLogo
		? resolveEffectiveLogoSettings(
				{
					position: brandLogo.position,
					opacity: brandLogo.opacity,
					scalePct: brandLogo.scalePct,
					center: brandLogo.center,
				},
				studioEdits.logo,
			)
		: null;

	const outputs: PendingRenderOutput[] = renderGroup.map((render) => {
		const aspectRatio =
			clipAspectRatioFromDb[clipAspectRatioDbSchema.parse(render.aspectRatio)];
		const slug =
			clipAspectRatioOptions.find((option) => option.value === aspectRatio)
				?.slug ?? "9x16";
		// Tolerant parse, same fallback as clip.service's
		// toClipRenderVariantSnapshot — a row written before this column
		// existed (or an unexpected value) degrades to the column's own DB
		// default rather than failing the whole clip.
		const resolution =
			clipRenderResolutionSchema.safeParse(render.resolution).data ?? "1080p";

		return {
			clipRenderId: render.id,
			clipId: clip.id,
			clipIndex: clip.index,
			aspectRatio,
			outputPath: join(tempDir, `clip-${clip.id}-${render.id}-${slug}.mp4`),
			storageKey: render.exportVariant
				? clipExportAttemptStorageKey({
						projectId: run.projectId,
						exportId: render.exportVariant.exportId,
						variantId: render.exportVariantId!,
						aspectRatioSlug: slug,
						attemptId: attempt.attemptId,
					})
				: clipRenderAttemptStorageKey(
						run.projectId,
						clip.id,
						slug,
						attempt.attemptId,
					),
			resolution,
			watermark: render.exportVariant?.watermark ?? applyWatermark,
		};
	});
	for (const output of outputs) {
		motionAnalyticsByRenderId.set(output.clipRenderId, motionAnalytics);
	}

	// Claim the variants before every terminal branch. Lifecycle failure
	// settlement is fenced to rows owned by this render attempt; failing a
	// still-pending row is intentionally rejected as stale.
	await Promise.all(
		outputs.map((output) =>
			currentRenderAdapters().clip.markClipRenderVariantRendering(
				attempt,
				output.clipRenderId,
			),
		),
	);

	// Guard (vizard-parity Phase B step 7): deletedRanges covering the
	// whole clip window (or leaving only sub-50ms slivers) leaves nothing
	// renderable. Fail every variant in this group with a structured error
	// instead of ever attempting a zero/near-zero-duration encode, and
	// skip straight to the next clip group.
	if (cutPlan.isEmpty) {
		log("error", "clip_cut_plan_empty", {
			workflowRunId: run.id,
			clipId: clip.id,
			clipIndex: clip.index,
			deletedRangeCount: deletedRanges.length,
		});
		await Promise.all(
			outputs.map((output) =>
				currentRenderAdapters().clip.failClipRenderVariant(
					attempt,
					output.clipRenderId,
					"clip_cut_plan_empty",
					"permanent",
					{ ...motionAnalytics, renderOutcome: "failed" },
				),
			),
		);
		return;
	}

	// Stock B-roll: when a Pexels key is set, plan 2-4 recurring cutaways
	// (driven by the detection LLM's cues when present on the clip, else
	// the keyword-derived query spaced evenly across the clip) — a single
	// cutaway reads as accidental and is a known quality complaint about
	// competitors. Best-effort: any failure renders normally without
	// B-roll. The studio picker's explicit choice, when present, always
	// wins and stays a single cutaway — a user who hand-picked one asset
	// didn't ask to see it repeated.
	/** Downloaded B-roll files this group owns (one reference each, released after its encodes). */
	const brollGroupFiles: string[] = [];
	let brollPlan: BrollPlan | null = null;
	const brollEnabled =
		currentRenderConfig().pexelsConfigured;
	const userBrollUrl = editorDocument.brollUrl;
	if (
		(brollEnabled || userBrollUrl) &&
		probe.hasVideo &&
		clipDurationSec >= 12
	) {
		let safeUserBrollUrl: string | null = null;
		if (userBrollUrl) {
			try {
				currentRenderAdapters().optionalAssets.assertUrlAllowed(userBrollUrl);
				safeUserBrollUrl = userBrollUrl;
			} catch {
				diagnoseOptionalAssetFallback({
					assetClass: "broll",
					phase: "lookup",
					failureCode: "broll_url_rejected",
					context: { workflowRunId: run.id, clipId: clip.id },
				});
			}
		}

		if (safeUserBrollUrl) {
			touchedOptionalAssetClasses.add("broll");
			const brollPath = join(tempDir, `broll-${clip.id}-manual.mp4`);
			try {
				await currentRenderAdapters().optionalAssets.downloadUrlToFile(
					safeUserBrollUrl,
					brollPath,
					"broll_download_failed",
				);
				const decodable =
					await currentRenderAdapters().optionalAssets.validateOptionalMedia(
						brollPath,
						"video",
      { startSec: 0, durationSec: clipDurationSec },
					);
				if (!decodable) {
					diagnoseOptionalAssetFallback({
						assetClass: "broll",
						phase: "decode",
						failureCode: "broll_media_invalid",
						context: { workflowRunId: run.id, clipId: clip.id },
					});
				} else {
					// A manual pick has no reported duration — probe the downloaded
					// file so the cutaway window (and therefore the B-roll input's
					// own -t trim in buildBrollVideoArgs) is sized against real
					// footage rather than a guess.
					const effectiveDurationSec =
						await currentRenderAdapters().optionalAssets.probeMediaDurationSec(
							brollPath,
						);
					const window =
						effectiveDurationSec !== null
							? planBrollWindow(clipDurationSec, effectiveDurationSec)
							: null;

					if (window) {
						brollPlan = {
							cutaways: [
								{
									ref: compositionAssetRef("broll", safeUserBrollUrl),
									path: brollPath,
									window,
								},
							],
							credits: [],
						};
						log("info", "clip_broll_selected", {
							workflowRunId: run.id,
							clipId: clip.id,
							source: "studio_pick",
							cutawayCount: 1,
							brollDurationSec: effectiveDurationSec,
						});
					} else {
						diagnoseOptionalAssetFallback({
							assetClass: "broll",
							phase: "probe",
							failureCode: "broll_media_unusable",
							context: { workflowRunId: run.id, clipId: clip.id },
						});
					}
				}
			} catch (error) {
				rethrowOptionalAssetFailure(error);
				brollPlan = null;
				diagnoseOptionalAssetFallback({
					assetClass: "broll",
					phase: "download",
					failureCode: "broll_download_failed",
					context: {
						workflowRunId: run.id,
						clipId: clip.id,
						source: "studio_pick",
					},
				});
			}
		} else {
			// Auto path: consume LLM-provided cues when the clip carries them
			// (optional column — absent on existing rows and any clip not yet
			// produced by a detect-clips.ts that writes it), else fall back to
			// the keyword-derived query for every auto-placed slot.
			const rawBrollCues = (clip as { brollCues?: unknown }).brollCues;
			const brollCuesParsed = rawBrollCues
				? brollCuesArraySchema.safeParse(rawBrollCues)
				: null;
			if (brollCuesParsed && !brollCuesParsed.success) {
				diagnoseOptionalAssetFallback({
					assetClass: "broll",
					phase: "parse",
					failureCode: "broll_cues_invalid",
					context: { workflowRunId: run.id, clipId: clip.id },
				});
			}
			const rawCues: BrollCueInput[] | null =
				brollCuesParsed?.success && brollCuesParsed.data.length > 0
					? brollCuesParsed.data
					: null;
			// Fix #2: brollCues[].atSec are uncut clip-relative seconds, but
			// clipDurationSec/planBrollCutaways below operate on the edited
			// (post-cut) timeline once deletedRanges are in play — remap
			// through the same cutPlan.map every other cut-concat consumer
			// (captions, reframe) uses, dropping cues whose moment was cut.
            const searchRequest = compileBrollSearchRequest({ rawCues, cutPlan, clipStartSec, clipDurationSec,
              title: clip.title, hookText: clip.hookText, category: clip.category as ClipCategory, aspects: outputs.map(output => output.aspectRatio) });
            if (searchRequest) {
                try {
                    const resolvedCutaways = await currentRenderAdapters().optionalAssets.resolveBrollCutaways(searchRequest);

					const cutaways: BrollCutaway[] = [];
					const credits: BrollPlan["credits"] = [];

					for (const [index, resolved] of resolvedCutaways.entries()) {
						try {
							touchedOptionalAssetClasses.add("broll");
							let brollPath =
								await currentRenderAdapters().optionalAssets.getCachedBrollAssetPath(
									resolved.downloadUrl,
									currentRenderConfig().brollAssetCacheTtlMs,
								);
							let downloadedForCache = false;
							if (!brollPath) {
								const downloadedPath = join(
									tempDir,
									`broll-${clip.id}-${index}.mp4`,
								);
								await currentRenderAdapters().optionalAssets.downloadUrlToFile(
									resolved.downloadUrl,
									downloadedPath,
									"broll_download_failed",
								);
								brollPath = downloadedPath;
								downloadedForCache = true;
								scratch.files.retain(downloadedPath);
								brollGroupFiles.push(downloadedPath);
							}
							const decodable =
								await currentRenderAdapters().optionalAssets.validateOptionalMedia(
									brollPath,
									"video",
         { startSec: 0, durationSec: resolved.endSec - resolved.startSec },
								);
							if (!decodable) {
								diagnoseOptionalAssetFallback({
									assetClass: "broll",
									phase: "decode",
									failureCode: "broll_media_invalid",
									context: {
										workflowRunId: run.id,
										clipId: clip.id,
										query: resolved.query,
          assetRef: compositionAssetRef("broll", resolved.downloadUrl),
									},
								});
								continue;
							}
							if (downloadedForCache) {
								try {
									await currentRenderAdapters().optionalAssets.saveBrollAssetToCache(
										resolved.downloadUrl,
										brollPath,
										{
											maxBytes: currentRenderConfig().brollCacheMaxBytes,
											ttlMs: currentRenderConfig().brollAssetCacheTtlMs,
										},
									);
								} catch (error) {
									rethrowOptionalAssetFailure(error);
									diagnoseOptionalAssetFallback({
										assetClass: "broll",
										phase: "cleanup",
										failureCode: "broll_cache_write_failed",
										context: {
											workflowRunId: run.id,
											clipId: clip.id,
											query: resolved.query,
          assetRef: compositionAssetRef("broll", resolved.downloadUrl),
										},
									});
								}
							}
							cutaways.push({
								ref: compositionAssetRef("broll", resolved.downloadUrl),
								path: brollPath,
								window: {
									startSec: resolved.startSec,
									endSec: resolved.endSec,
								},
							});
							credits.push({
								query: resolved.query,
								startSec: resolved.startSec,
								endSec: resolved.endSec,
								authorName: resolved.attribution.authorName,
								authorUrl: resolved.attribution.authorUrl,
								pageUrl: resolved.attribution.pageUrl,
							});
						} catch (error) {
							rethrowOptionalAssetFailure(error);
							diagnoseOptionalAssetFallback({
								assetClass: "broll",
								phase: "download",
								failureCode: "broll_download_failed",
								context: {
									workflowRunId: run.id,
									clipId: clip.id,
									query: resolved.query,
          assetRef: compositionAssetRef("broll", resolved.downloadUrl),
								},
							});
						}
					}

					if (cutaways.length > 0) {
						brollPlan = { cutaways, credits };
						log("info", "clip_broll_selected", {
							workflowRunId: run.id,
							clipId: clip.id,
              source: searchRequest.cues ? "cues" : "auto",
							cutawayCount: cutaways.length,
							credits,
						});
					}
				} catch (error) {
					rethrowOptionalAssetFailure(error);
					diagnoseOptionalAssetFallback({
						assetClass: "broll",
						phase: "lookup",
						failureCode: "broll_provider_unavailable",
						context: {
							workflowRunId: run.id,
							clipId: clip.id,
							source: "auto",
						},
					});
				}
			}
		}
	}

	// Missing or unavailable evidence stays planner input and produces an
	// explicit Center fallback. The persisted plan is shared with Studio.
	const compositionSourceIdentity = compositionAssetRef(
		"source",
		run.projectId,
	);
	const plannerSource = compositionSourceFor(probe, compositionSourceIdentity);
	const compositionDocument: EditorDocument = {
		...editorDocument,
		clipStartSec,
		clipEndSec,
		captionPreset,
		transcriptSlice: utterances,
		studioEdits,
		brollUrl: editorDocument.brollUrl,
		deletedRanges,
	};
	const sceneAssetReferences = [
		...new Map([
			...compositionDocument.sceneBlocks.flatMap((block) =>
				block.content.kind === "image" || block.content.kind === "video"
					? [
							[
								block.content.asset.id,
								{ ...block.content.asset, kind: block.content.kind },
							] as const,
						]
					: [],
			),
			...studioEdits.visualBroll.map(
				(placement) =>
					[
						placement.asset.id,
						{ ...placement.asset, kind: "image" as const },
					] as const,
			),
		]).values(),
	];
	const customFontReferences = documentFontReferences(compositionDocument);
	const sceneFontReferences = [
		...new Map(
			compositionDocument.sceneBlocks.flatMap((block) =>
				block.content.kind === "text" && block.content.fontAsset
					? [
							[
								block.content.fontAsset.id,
								{
									...block.content.fontAsset,
									family: block.content.fontFamily,
								},
							] as const,
						]
					: [],
			),
		).values(),
	];
	const resolvedSceneAssets: Record<
		string,
		{ path: string; kind: "image" | "video"; hasAudio: boolean }
	> = {};
	const resolvedSceneFonts: Record<string, string> = {};
	/** HDR optional video layers (inserted scenes, B-roll) by asset ref. */
	const hdrAssets: Record<string, HdrColor> = {};
	// Motion Graphic image uploads, once each: optional media (an unavailable one draws its slot's placeholder).
	const motionGraphicImageReferences = [
		...new Map(
			studioEdits.motionGraphics.flatMap((graphic) =>
				Object.values(graphic.images).map((reference) => [`${reference.id}:${reference.fingerprint}`, reference] as const),
			),
		).values(),
	];
	const sceneSources =
		sceneAssetReferences.length > 0 || sceneFontReferences.length > 0 || customFontReferences.length > 0 || motionGraphicImageReferences.length > 0
			? await currentRenderAdapters().assets.loadSceneSources({
					workspaceId: frozenState.workspaceId,
					visualIds: [...new Set([...sceneAssetReferences.map((asset) => asset.id), ...motionGraphicImageReferences.map((reference) => reference.id)])],
					fontIds: [...new Set([...sceneFontReferences.map((font) => font.id), ...customFontReferences.map((font) => font.id)])],
				})
			: { visuals: [], fonts: [] };
	if (sceneAssetReferences.length > 0) {
		const assets = sceneSources.visuals;
		const byId = new Map(assets.map((asset) => [asset.id, asset]));
		for (const reference of sceneAssetReferences) {
			const asset = byId.get(reference.id);
			if (
				!asset ||
				asset.fingerprint !== reference.fingerprint ||
				asset.kind !== reference.kind
			) {
				throw new WorkflowWorkerError(
					"scene_asset_unavailable",
					"An inserted scene asset is missing or changed",
					"permanent",
				);
			}
			const path = join(
				tempDir,
				`scene-${asset.id}${extname(asset.storageKey) || (asset.kind === "image" ? ".png" : ".mp4")}`,
			);
			await currentRenderAdapters().storage.downloadObjectToFile({
				key: asset.storageKey,
				filePath: path,
			});
   const windows = compositionDocument.sceneBlocks.flatMap((block) =>
    block.content.kind === "video" && block.content.asset.id === asset.id
     ? [{ startSec: block.content.sourceStartSec, durationSec: block.content.sourceEndSec - block.content.sourceStartSec }] : []);
   for (const window of windows.length ? windows : [undefined]) {
    const decodable = await currentRenderAdapters().optionalAssets.validateOptionalMedia(path, asset.kind, window);
    if (!decodable) throw new WorkflowWorkerError("scene_asset_invalid", "An inserted scene asset is not decodable", "permanent");
   }
			const sceneProbe =
				asset.kind === "video" ? await probeSource(path) : null;
			if (sceneProbe) {
				const sceneDurationSec =
					await currentRenderAdapters().optionalAssets.probeMediaDurationSec(
						path,
					);
				const invalidRange = compositionDocument.sceneBlocks.some(
					(block) =>
						block.content.kind === "video" &&
						block.content.asset.id === asset.id &&
						(sceneDurationSec === null ||
							block.content.sourceEndSec > sceneDurationSec + 0.05),
				);
				if (invalidRange || sceneDurationSec === null) {
					throw new WorkflowWorkerError(
						"scene_asset_range_invalid",
						"An inserted video scene exceeds its source duration",
						"permanent",
					);
				}
			}
			const sceneRef = compositionAssetRef(
				"visual_asset",
				`${asset.id}:${asset.fingerprint}`,
			);
			resolvedSceneAssets[sceneRef] = {
				path,
				kind: asset.kind,
				hasAudio: sceneProbe?.hasAudio ?? false,
			};
			const sceneHdr = sceneProbe ? hdrColorOf(sceneProbe) : null;
			if (sceneHdr) hdrAssets[sceneRef] = sceneHdr;
		}
	}
	/** Local files of the Motion Graphic image uploads that resolved, and every upload's availability, by `id:fingerprint`. */
	const motionGraphicImagePaths = new Map<string, { path: string; orientation: number }>();
	const motionGraphicImageAvailability: Record<string, { state: "available"; ref: string } | { state: "failed" }> = {};
	for (const reference of motionGraphicImageReferences) {
		const key = `${reference.id}:${reference.fingerprint}`;
		const ref = compositionAssetRef("visual_asset", key);
		const asset = sceneSources.visuals.find((candidate) => candidate.id === reference.id);
		let path: string | null = resolvedSceneAssets[ref]?.kind === "image" ? resolvedSceneAssets[ref]!.path : null;
		if (!path && asset && asset.fingerprint === reference.fingerprint && asset.kind === "image") {
			const target = join(tempDir, `graphic-image-${asset.id}${extname(asset.storageKey) || ".png"}`);
			try {
				await currentRenderAdapters().storage.downloadObjectToFile({ key: asset.storageKey, filePath: target });
				if (await currentRenderAdapters().optionalAssets.validateOptionalMedia(target, "image")) path = target;
			} catch (error) {
				log("error", "motion_graphic_image_download_failed", { workflowRunId: run.id, clipId: clip.id, assetId: reference.id, error: error instanceof Error ? error.message : String(error) });
			}
		}
		if (path) {
			// Browsers draw the upload upright by its EXIF orientation; the export turns it the same way.
			motionGraphicImagePaths.set(key, { path, orientation: await readExifOrientation(path) });
			motionGraphicImageAvailability[key] = { state: "available", ref };
		} else {
			log("error", "motion_graphic_image_unavailable", { workflowRunId: run.id, clipId: clip.id, assetId: reference.id, phase: "motion_graphic_images", disposition: "degraded" });
			motionGraphicImageAvailability[key] = { state: "failed" };
		}
	}
	if (sceneFontReferences.length > 0) {
		const fonts = sceneSources.fonts;
		const byId = new Map(fonts.map((font) => [font.id, font]));
		for (const reference of sceneFontReferences) {
			const font = byId.get(reference.id);
			if (
				!font ||
				font.fingerprint !== reference.fingerprint ||
				font.family !== reference.family
			) {
				throw new WorkflowWorkerError(
					"scene_font_unavailable",
					"An inserted scene font is missing or changed",
					"permanent",
				);
			}
			const path = join(
				tempDir,
				`scene-font-${font.id}.${font.format.toLowerCase()}`,
			);
			await currentRenderAdapters().storage.downloadObjectToFile({
				key: font.storageKey,
				filePath: path,
			});
			resolvedSceneFonts[
				compositionAssetRef("brand_font", `${font.id}:${font.fingerprint}`)
			] = path;
		}
	}
 const customFonts = await resolveRenderBrandFonts({
   references: customFontReferences, fonts: sceneSources.fonts, directory: tempDir, signal: currentRenderSignal(),
   download: async (key, filePath) => {
     await currentRenderAdapters().storage.downloadObjectToFile({ key, filePath });
   },
   cache: currentRenderAdapters().facts,
 });
 for (const reference of customFontReferences) {
   const font = customFonts.get(brandFontKey(reference));
   if (font) resolvedSceneFonts[compositionAssetRef("brand_font", brandFontKey(reference))] = font.path;
 }
 const captionFontsDirectory = await prepareCaptionFontsDirectory(tempDir, customFonts, captionPreset.fontAsset, captionPreset.scene !== undefined);
	const sceneVisualAvailability = Object.fromEntries(
		compositionDocument.sceneBlocks.flatMap((scene) =>
			scene.content.kind === "image" || scene.content.kind === "video"
				? [
						[
							scene.id,
							{
								state: "available" as const,
								ref: compositionAssetRef(
									"visual_asset",
									`${scene.content.asset.id}:${scene.content.asset.fingerprint}`,
								),
							},
						],
					]
				: [],
		),
	);
	const sceneFontAvailability = Object.fromEntries(
		compositionDocument.sceneBlocks.flatMap((scene) =>
			scene.content.kind === "text" && scene.content.fontAsset
				? [
						[
							scene.id,
							{
								state: "available" as const,
								ref: compositionAssetRef(
									"brand_font",
									`${scene.content.fontAsset.id}:${scene.content.fontAsset.fingerprint}`,
								),
							},
						],
					]
				: [],
		),
	);
	// Re-read only the stored layout evidence, as late as planning allows, so
	// evidence a sibling group stored after this attempt's snapshot is reused
	// instead of detected again. The editor document is never re-read.
	const frozenDurable = {
		automatic: clip.autoLayoutAnalysis,
		screen: clip.layoutAnalysis,
		split: clip.splitLayoutAnalysis,
	};
	let lateEvidence: DurableLayoutEvidence | null = null;
	const evidenceReadStartedAtMs = currentTimeMs();
	if (
		clip.previewStorageKey &&
		(frozenDurable.automatic == null ||
			frozenDurable.screen == null ||
			frozenDurable.split == null)
	) {
		const previewStorageKey = clip.previewStorageKey;
		try {
			lateEvidence = await withRenderOperationDeadline({
				operation: () =>
					currentRenderAdapters().layoutEvidence.readCompatibleDurable(
						clip.id,
						{ editorRevision: clip.editorRevision, previewStorageKey },
					),
				deadlineMs: currentRenderConfig().storageOperationTimeoutMs,
				timeoutFailure: () =>
					new WorkflowFailure(
						"layout_evidence_refresh_timeout",
						"retryable",
						"Layout evidence refresh timed out",
					),
			});
		} catch (error) {
			rethrowRenderControlFlow(error);
			// A missed refresh only costs the analysis it would have saved.
			log("error", "layout_evidence_refresh_failed", {
				workflowRunId: run.id,
				clipId: clip.id,
				phase: "evidence_read",
				failureCode:
					error instanceof WorkflowFailure
						? error.code
						: "layout_evidence_refresh_failed",
			});
		}
	}
	const durableEvidence = selectDurableLayoutEvidence(frozenDurable, lateEvidence);
	compositionResources.evidenceReadMs = currentTimeMs() - evidenceReadStartedAtMs;
	compositionResources.evidenceReused = (
		["automatic", "screen", "split"] as const
	).filter(
		(kind) => frozenDurable[kind] == null && durableEvidence[kind] != null,
	);
	const layoutEvidence = new LayoutEvidence(
		{
			source: {
				identity: compositionSourceIdentity,
				hasVideo: probe.hasVideo,
				width: plannerSource.width || 1,
				height: plannerSource.height || 1,
			},
			clip: {
				id: clip.id,
				startSec: clipStartSec,
				endSec: clipEndSec,
				deletedRanges,
				utterances,
				editorRevision: clip.editorRevision,
				previewStorageKey: clip.previewStorageKey,
			},
			durable: durableEvidence,
			enabled: {
				automatic: true,
				screen: true,
				split: true,
			},
			hasBroll: Boolean(brollPlan),
            completedPreparation: currentRenderAdapters().layoutEvidence.completedPreparation,
			pipMotionThreshold: currentRenderConfig().pipMotionThreshold,
			signal: currentRenderSignal() ?? new AbortController().signal,
			getSegment: getAnalysisSegment,
			sceneSource: { path: sourcePath, startSec: clipStartSec },
		},
		{
			detectors: currentRenderAdapters().analysis,
			now: currentTimeMs,
			rethrowControl: rethrowRenderControlFlow,
			diagnose: (message, context) =>
				log(message.includes("failed") ? "error" : "info", message, {
					workflowRunId: run.id,
					...context,
				}),
			persist: async (write, snapshot) => {
				if (!snapshot.previewStorageKey) return false;
				const expected = {
					editorRevision: snapshot.editorRevision,
					previewStorageKey: snapshot.previewStorageKey,
				};
				const adapter = currentRenderAdapters().clip;
				if (write.kind === "automatic")
					return adapter.completeClipAutoLayoutAnalysis(
						attempt,
						clip.id,
						{ ...write.value, analysisPath: "source" },
						expected,
					);
				if (write.kind === "split")
					return adapter.completeClipSplitLayoutAnalysis(
						attempt,
						clip.id,
						write.value,
						expected,
					);
				if (write.kind === "split-failure")
					return adapter.completeClipSplitLayoutFailure(
						attempt,
						clip.id,
						write.value,
						expected,
					);
				if (write.kind === "screen")
					await adapter.setClipLayoutAnalysis(
						attempt,
						clip.id,
						write.value,
						expected,
					);
				else
					await adapter.setClipLayoutAnalysisFailure(
						attempt,
						clip.id,
						write.value,
						expected,
					);
				return undefined;
			},
		},
	);
	// Ask the shared planner which evidence this exact document and target set
	// needs. Scene layout selections can require speaker analysis even when the
	// clip-wide framing mode is Center or Fit, so the global mode is not a
	// complete scheduling signal.
	const layoutEvidenceProbe = probe.hasVideo
		? planClipComposition({
				document: compositionDocument,
				captionLanguage: frozenState.captionLanguage,
				source: {
					identity: compositionSourceIdentity,
					kind: "video",
					width: plannerSource.width,
					height: plannerSource.height,
				},
				evidence: layoutEvidence.availability,
				assets: {
					backgroundImage: { state: "missing" },
					sceneVisuals: sceneVisualAvailability,
					sceneFonts: sceneFontAvailability,
				},
				capabilities: {
					automaticSpeakerLayout: true,
					automaticSpeakerEngineVersion: CLIP_AUTO_LAYOUT_ENGINE,
					explicitSplitLayout: true,
					splitEngineVersion: "explicit-split-v1",
					screenLayout: true,
					screenEngineVersion: SCREEN_LAYOUT_ENGINE_VERSION,
				},
				targets: outputs.map((output) => {
					const target = aspectRatioConfig.get(output.aspectRatio)!;
					return {
						id: output.clipRenderId,
						aspectRatio: output.aspectRatio,
						width: target.width,
						height: target.height,
					};
				}),
			})
		: null;
	const requestedLayoutEvidence =
		layoutEvidenceProbe && layoutEvidenceProbe.status !== "invalid"
			? layoutEvidenceProbe.plan.evidenceRequests
			: [];
	await layoutEvidence.fulfill(requestedLayoutEvidence);
	for (const key of layoutEvidence.resources.requestKeys)
		compositionResources.analysisRequestKeys.add(key);
	compositionResources.analysisAttempts += layoutEvidence.resources.analysisAttempts;
	compositionResources.analysisExecutionCount +=
		layoutEvidence.resources.analysisExecutionCount;
	compositionResources.detectorExecutionCount +=
		layoutEvidence.resources.detectorExecutionCount;
	const automaticAvailability = layoutEvidence.availability.automaticLayout;
	const automaticLayoutAnalysisForPlan =
		automaticAvailability.state === "available"
			? automaticAvailability.value.analysis
			: null;
 const compositionEvidence = deriveRenderCompositionEvidence({
  availability: layoutEvidence.availability, framingDegraded: layoutEvidence.framingDegraded, sourceIdentity: compositionSourceIdentity,
  clipStartSec, clipEndSec, deletedRanges,
 });
	const automaticLayoutEvidenceSource = layoutEvidence.automaticSource;
	const splitLayoutEvidenceForPlan = layoutEvidence.availability.splitLayout;
	const screenLayoutEvidenceForPlan = layoutEvidence.availability.screenLayout;

	const { musicPlans, sfxPlans } = await resolveClipAudioAssets({
		run,
		clip,
		frozenState,
		studioEdits,
		clipDurationSec,
		tempDir,
		touchedOptionalAssetClasses,
	});

	const dubAudio = frozenState.dub
		? await resolveDubAudio({ dub: frozenState.dub, clip, tempDir })
		: null;
	// The narration's words replace the transcript for captions and ducking, in
	// the dub's language. Layout evidence stays source-bound (planned above).
	const captionOverride = frozenState.dub
		? { language: frozenState.dub.language, segments: frozenState.dub.segments }
		: null;

	const renderedAspectRatios = new Set(
		outputs.map((output) => output.aspectRatio),
	);
	const needsCanvasBackground =
		resolveEffectiveFramingMode(studioEdits) === "fit" ||
		studioEdits.sceneLayouts.some(
			(selection) =>
				sceneLayoutPresetShowsBackground(selection.preset) &&
				renderedAspectRatios.has(selection.aspectRatio),
		);

	// Canvas background (vizard-parity Phase C item 2): mirrors the music
	// plan above — resolve once per clip, downloading the background image
	// (if any) to a local file so the per-output builders never touch the
	// network themselves. A bad/unsafe image URL, a failed download, or a
	// downloaded file that ffprobe can't find a decodable video/image
	// stream in (e.g. the URL 200s with an HTML page instead of an image)
	// degrades to the solid-color fallback (black if no color was chosen
	// either) rather than failing the render — same "best effort, never
	// fail the clip" policy the music/B-roll downloads follow.
	//
	// Timed templates with gaps, contained source, or masked corners expose the
	// canvas just like Fit. Limit that work to aspect ratios rendered here.
	let backgroundPlan: BackgroundPlan | null = null;
	if (needsCanvasBackground) {
		const fallbackColor = studioEdits.background.color ?? "#000000";
		backgroundPlan = {
			mode: "color",
			color: fallbackColor,
			imagePath: null,
		};

		if (
			studioEdits.background.mode === "image" &&
			studioEdits.background.imageUrl
		) {
			let imageUrlSafe = false;
			try {
				currentRenderAdapters().optionalAssets.assertUrlAllowed(studioEdits.background.imageUrl);
				imageUrlSafe = true;
			} catch {
				diagnoseOptionalAssetFallback({
					assetClass: "background",
					phase: "lookup",
					failureCode: "background_image_url_rejected",
					context: { workflowRunId: run.id, clipId: clip.id },
				});
			}
			if (imageUrlSafe) {
				touchedOptionalAssetClasses.add("background");
				const backgroundImagePath = join(tempDir, `background-${clip.id}.bin`);
				try {
					await currentRenderAdapters().optionalAssets.downloadUrlToFile(
						studioEdits.background.imageUrl,
						backgroundImagePath,
						"background_image_download_failed",
					);
					const probeDecodable =
						await currentRenderAdapters().optionalAssets.probeBackgroundImageDecodable(
							backgroundImagePath,
						);
					const decodable =
						probeDecodable &&
						(await currentRenderAdapters().optionalAssets.validateOptionalMedia(
							backgroundImagePath,
							"image",
						));
					if (!decodable) {
						diagnoseOptionalAssetFallback({
							assetClass: "background",
							phase: probeDecodable ? "decode" : "probe",
							failureCode: probeDecodable
								? "background_image_decode_failed"
								: "background_image_invalid",
							context: { workflowRunId: run.id, clipId: clip.id },
						});
					}
					backgroundPlan = resolveBackgroundPlanForDownloadedImage({
						decodable,
						color: fallbackColor,
						imagePath: backgroundImagePath,
					});
				} catch (error) {
					rethrowOptionalAssetFailure(error);
					diagnoseOptionalAssetFallback({
						assetClass: "background",
						phase: "download",
						failureCode: "background_image_download_failed",
						context: { workflowRunId: run.id, clipId: clip.id },
					});
					// backgroundPlan stays the color fallback set above.
				}
			}
		}
	}

	// Scene Style captions are written for the frame times of the rate the render is delivered at.
	const outputRate = renderOutputFrameRate(probe);
	const captionFps = outputRate.numerator / outputRate.denominator;
	// Text Layers are timed on the frames their `ass` stage sees (the audiogram's 25 fps for audio-only sources).
	const textFrameRate = compositionFrameRate(probe);
	const requestedCompositionMode = resolveEffectiveFramingMode(studioEdits);
	let plannedAudio: BoundCompositionAudioRenderRequest | null = null;
	let compositionPlan: ClipCompositionPlan | null = null;
	/** The plan's caption emoji art, loaded once before any caption script is written. */
	let captionEmojiArt: CaptionEmojiArtMap = new Map();
	/** Rewrites an output's caption, Text Layer and Motion Graphic scripts without code points libass found no glyph for (one run burns all three). */
	const captionRecoveryFor =
		(output: PendingRenderOutput) =>
		async (codePoints: ReadonlySet<number>): Promise<void> => {
			if (!compositionPlan || (!output.subtitlePath && !output.textAssPath && !output.motionStage)) return;
			const omit = output.captionOmitCodePoints ?? new Set<number>();
			output.captionOmitCodePoints = omit;
			for (const codePoint of codePoints) omit.add(codePoint);
			if (output.textAssPath) {
				const text = compileTextLayerTrack(compositionPlan, output.clipRenderId, { workflowRunId: run.id, clipId: clip.id, clipRenderId: output.clipRenderId }, textFrameRate, customFonts, omit);
				await currentRenderAdapters().workspace.writeFile(output.textAssPath, text.ass, "utf-8");
			}
			if (output.motionStage) {
				const motion = compileMotionGraphicTrack(compositionPlan, output.clipRenderId, { workflowRunId: run.id, clipId: clip.id, clipRenderId: output.clipRenderId }, textFrameRate, omit);
				// Leaving out a code point changes text only: the runs and their images stay where they were.
				if (motion.runs.length !== output.motionStage.runs.length) throw new Error("clip_composition_motion_graphic_asset_missing");
				for (const [index, run] of motion.runs.entries()) await currentRenderAdapters().workspace.writeFile(output.motionStage.runs[index]!.assPath, run.ass, "utf-8");
			}
			if (!output.subtitlePath) return;
			const track = compileCaptionTrack(
				compositionPlan,
				output.clipRenderId,
				customFonts,
				{ workflowRunId: run.id, clipId: clip.id, clipRenderId: output.clipRenderId },
				captionEmojiArt,
				omit,
				captionFps,
			);
			recordCaptionWarnings(output, track);
			await currentRenderAdapters().workspace.writeFile(output.subtitlePath, track.ass, "utf-8");
		};
	{
		const backgroundImageAvailability =
			needsCanvasBackground &&
			backgroundPlan?.mode === "image" &&
			backgroundPlan.imagePath &&
			studioEdits.background.imageUrl
				? {
						state: "available" as const,
						ref: compositionAssetRef(
							"background",
							studioEdits.background.imageUrl,
						),
					}
				: needsCanvasBackground && studioEdits.background.mode === "image"
					? ({ state: "failed" } as const)
					: ({ state: "missing" } as const);
		const planningStartedAtMs = currentTimeMs();
		const planned = planClipComposition({
			document: compositionDocument,
			captionLanguage: frozenState.captionLanguage,
			// A dub is dialogue even over a source without audio.
			source: dubAudio ? { ...plannerSource, hasAudio: true } : plannerSource,
			...(captionOverride ? { captionOverride } : {}),
			evidence: compositionEvidence,
			assets: deriveRenderCompositionAssets({
				document: compositionDocument, resolvedSceneAssets, sceneVisualAvailability, sceneFontAvailability,
				backgroundImage: backgroundImageAvailability, brollPlan, userBrollUrl, brandLogo,
				brandLogoWasRequested, plannedLogoSettings, musicPlans, sfxPlans,
				...(motionGraphicImageReferences.length > 0 ? { motionGraphicImages: motionGraphicImageAvailability } : {}),
			}),
			capabilities: {
				automaticSpeakerLayout: true,
				automaticSpeakerEngineVersion: CLIP_AUTO_LAYOUT_ENGINE,
				explicitSplitLayout: true,
				splitEngineVersion: "explicit-split-v1",
				screenLayout: true,
				screenEngineVersion: SCREEN_LAYOUT_ENGINE_VERSION,
			},
			targets: outputs.map((output) => {
				const target = aspectRatioConfig.get(output.aspectRatio)!;
				return {
					id: output.clipRenderId,
					aspectRatio: output.aspectRatio,
					width: target.width,
					height: target.height,
					outputTreatment: {
						resolution: output.resolution,
						watermark: output.watermark,
					},
				};
			}),
		});
		const planningDurationMs = Math.max(
			0,
			currentTimeMs() - planningStartedAtMs,
		);
		if (planned.status === "invalid") {
			throw new WorkflowWorkerError(
				planned.error.code,
				`Clip Composition Plan rejected ${planned.error.code}`,
				"permanent",
			);
		}
		compositionResources.planVersion = planned.plan.version;
		compositionResources.planFingerprint = planned.plan.fingerprint;
		compositionResources.requestedMode = requestedCompositionMode;
		compositionResources.effectiveModes = planned.plan.targets.map(
			(target) => target.effectiveMode,
		);
		compositionResources.planningDurationMs = planningDurationMs;
		const sceneCount = planned.plan.targets.reduce(
			(count, target) => count + target.scenes.length,
			0,
		);
		const visualLayerCount = planned.plan.targets.reduce(
			(count, target) => count + target.visualLayers.length,
			0,
		);
		compositionResources.sceneCount = sceneCount;
		compositionResources.visualLayerCount = visualLayerCount;
		const compositionEvidenceDiagnostics =
			requestedCompositionMode === "auto"
				? {
						source: automaticLayoutEvidenceSource,
						version: automaticLayoutAnalysisForPlan?.version ?? null,
					}
				: requestedCompositionMode === "split" &&
						splitLayoutEvidenceForPlan.state === "available"
					? {
							source: splitLayoutEvidenceForPlan.value.source,
							version: splitLayoutEvidenceForPlan.value.engineVersion,
						}
					: requestedCompositionMode === "screen" &&
							screenLayoutEvidenceForPlan.state === "available"
						? {
								source: screenLayoutEvidenceForPlan.value.source,
								version: screenLayoutEvidenceForPlan.value.engineVersion,
							}
						: { source: null, version: null };
		log("info", "clip_composition_plan", {
			workflowRunId: run.id,
			clipId: clip.id,
			adapter: "ffmpeg",
			planVersion: planned.plan.version,
			planFingerprint: planned.plan.fingerprint,
			planFidelity: planned.plan.fidelity,
			audioScheduleFingerprint: planned.plan.audioSchedule.fingerprint,
			audioSchedule: {
				sourceAvailable: planned.plan.audioSchedule.source.available,
				musicBlockCount: planned.plan.audioSchedule.music.length,
				duckingWindowCount:
					planned.plan.audioSchedule.music[0]?.ducking.windows.length ?? 0,
				soundEffectCount: planned.plan.audioSchedule.soundEffects.length,
			},
			planningDurationMs,
			requestedMode: requestedCompositionMode,
			evidenceSource: compositionEvidenceDiagnostics.source,
			evidenceVersion: compositionEvidenceDiagnostics.version,
			evidenceRequestCount: planned.plan.evidenceRequests.length,
			effectiveModes: planned.plan.targets.map(
				(target) => target.effectiveMode,
			),
			targets: planned.plan.targets.map((target) => ({
				id: target.id,
				aspectRatio: target.aspectRatio,
				canvas: target.canvas,
				scenes: target.scenes.map((scene) => ({
					startSec: scene.startSec,
					endSec: scene.endSec,
					layerKinds: scene.layers.map((layer) => layer.kind),
				})),
				visualLayerKinds: target.visualLayers.map((layer) => layer.kind),
			})),
			sceneCount,
			visualLayerCount,
			noticeCodes: planned.plan.notices.map((notice) => notice.code),
			optionalDegradationCount: planned.plan.notices.filter(
				(notice) => notice.fidelity === "degraded",
			).length,
		});
		compositionPlan = planned.plan;
		motionAnalytics = motionRenderAnalyticsMetadata(compositionDocument, {
			applyScope: "clip",
			fallbackCodes: planned.plan.notices
				.map((notice) => notice.code)
				.filter((code) => code.includes("motion") || /(?:music|sound_effect|broll|logo|background)/.test(code)),
			renderOutcome: "completed",
		});
		for (const output of outputs) {
			motionAnalyticsByRenderId.set(output.clipRenderId, motionAnalytics);
		}
		plannedAudio = bindCompositionPlanAudioInputs(
			compileCompositionPlanAudioSchedule(compositionPlan),
			{
				music: musicPlans.map((music) => ({
					id: music.id,
					sourceRef: music.ref,
					path: music.path,
				})),
				soundEffects: sfxPlans.map((effect) => ({
					id: effect.id,
					sourceRef: effect.ref,
					path: effect.path,
				})),
				...(dubAudio ? { dub: dubAudio } : {}),
			},
		);
		try {
			captionEmojiArt = await loadPlanCaptionEmojiArt(compositionPlan);
		} catch (error) {
			// The art ships in the image; without it the captions still burn, with no emoji drawn.
			log("error", "caption_emoji_art_unavailable", { workflowRunId: run.id, clipId: clip.id, phase: "caption_emojis", disposition: "degraded", error: error instanceof Error ? error.message : String(error) });
		}
		for (const output of outputs) {
			const target = compositionPlan.targets.find(
				(candidate) => candidate.id === output.clipRenderId,
			);
			if (!target) {
				throw new WorkflowWorkerError(
					"invalid_clip_composition_plan",
					`Clip Composition Plan target missing for ${output.clipRenderId}`,
					"permanent",
				);
			}
			const captions = compileCaptionTrack(
				compositionPlan,
				output.clipRenderId,
				customFonts,
				{ workflowRunId: run.id, clipId: clip.id, clipRenderId: output.clipRenderId },
				captionEmojiArt,
				undefined,
				captionFps,
			);
			recordCaptionWarnings(output, captions);
			if (captions.ass.length > 0) {
				const assPath = join(
					tempDir,
					`clip-${clip.id}-${output.aspectRatio.replace(":", "x")}.ass`,
				);
				await currentRenderAdapters().workspace.writeFile(
					assPath,
					captions.ass,
					"utf-8",
				);
				output.subtitlePath = assPath;
			}
			const text = compileTextLayerTrack(
				compositionPlan,
				output.clipRenderId,
				{ workflowRunId: run.id, clipId: clip.id, clipRenderId: output.clipRenderId },
				textFrameRate,
				customFonts,
			);
			if (text.ass.length > 0) {
				const textAssPath = join(tempDir, `clip-${clip.id}-${output.aspectRatio.replace(":", "x")}-text.ass`);
				await currentRenderAdapters().workspace.writeFile(textAssPath, text.ass, "utf-8");
				output.textAssPath = textAssPath;
				output.textFontsDirectory = await prepareTextFontsDirectory(tempDir, customFonts, text.uploads);
			}
			// Graphics burn in the same pass as the text, on the same frames.
			const motion = compileMotionGraphicTrack(
				compositionPlan,
				output.clipRenderId,
				{ workflowRunId: run.id, clipId: clip.id, clipRenderId: output.clipRenderId },
				textFrameRate,
			);
			if (motion.runs.length > 0) {
				const runs: MotionGraphicStage["runs"][number][] = [];
				for (const [index, graphicsRun] of motion.runs.entries()) {
					const assPath = join(tempDir, `clip-${clip.id}-${output.aspectRatio.replace(":", "x")}-graphics-${index}.ass`);
					await currentRenderAdapters().workspace.writeFile(assPath, graphicsRun.ass, "utf-8");
					runs.push({
						assPath,
						images: graphicsRun.images.map((overlay) => {
							// The plan only keeps an upload that resolved here.
							const image = motionGraphicImagePaths.get(overlay.sourceKey);
							if (!image) throw new Error("clip_composition_motion_graphic_asset_missing");
							return { overlay, imagePath: image.path, orientation: image.orientation };
						}),
					});
				}
				output.motionStage = { runs };
			}
		}
	}

  const validateOutput = (output: PendingRenderOutput, plan: ClipCompositionPlan, audio: BoundCompositionAudioRenderRequest, mixPeak: MixPeakResult | null) => requireExecutionContext().telemetry.measure("validate", "output", () => validateRenderOutput({
    path: output.outputPath,
    expected: compositionOutputExpectation({ plan, targetId: output.clipRenderId, source: probe, audio, hdrAssets: Object.keys(hdrAssets).length > 0 }),
    workerProcess: currentRenderAdapters().workerProcess,
    signal: currentRenderSignal() ?? new AbortController().signal,
    statFile: currentRenderAdapters().workspace.stat,
    mixPeak,
    captionGlyphsOmitted: [...(output.captionWarnings?.omitted.values() ?? [])],
    diagnose: (event) => log(event.accepted ? "info" : "error", "clip_render_output_validation", {
      workflowRunId: run.id, clipId: output.clipId, clipRenderId: output.clipRenderId, ...event,
    }),
  }), { clipId: output.clipId, clipRenderId: output.clipRenderId });

	if (!probe.hasVideo) {
		if (!compositionPlan || !plannedAudio) {
			throw new WorkflowWorkerError(
				"clip_composition_plan_missing",
				"Audio-only render requires a Clip Composition Plan",
				"permanent",
			);
		}
		for (const output of outputs) {
			let outputSlot: RenderReservation | null = null;
			try {
				const compositionForOutput = {
					plan: compositionPlan,
					targetId: output.clipRenderId,
				};
				const compileAudioOnly = (mixPeakCeiling: number | null) =>
					currentRenderAdapters().composition.compileCommand({
						sourcePath,
						outputPath: output.outputPath,
						startSec: clipStartSec,
						endSec: clipEndSec,
						audio: plannedAudio,
						cutPlan,
						source: probe,
						plan: compositionForOutput.plan,
						targetId: compositionForOutput.targetId,
						encoder: { preset: x264Preset(), crf: x264Crf() },
						...(mixPeakCeiling === null ? {} : { mixPeakCeiling }),
						assets: {
							subtitlePath: output.subtitlePath ?? null,
							textAssPath: output.textAssPath ?? null,
							...(output.textFontsDirectory ? { textFontsDirectory: output.textFontsDirectory } : {}),
							motionStage: output.motionStage ?? null,
							logo: logo,
							scenes: resolvedSceneAssets,
							fonts: resolvedSceneFonts,
 captionFontsDirectory,
						},
					});
				const ffmpegArgs = compileAudioOnly(null);

				outputSlot = await reserveOutputSlot(
					scratch,
					output,
					compositionPlan.editedDurationSec,
					tempDir,
				);
				const encodeStartedAtMs = currentTimeMs();
				let mixPeak: MixPeakResult | null = null;
				await resourceBudget().trackEncode(() => executeRenderCommand({
          directory: tempDir,
          deadlineMs: encodeDeadlineFor(probe, compositionPlan.editedDurationSec, false),
          recordMixPeak: (result) => { mixPeak = result; },
					primaryArgs: ffmpegArgs,
					captionRecovery: captionRecoveryFor(output),
					mixPeak: {
						outputPath: output.outputPath,
						editedDurationSec: compositionPlan.editedDurationSec,
						primary: {
							audio: plannedAudio,
							limitedArgs: (ceiling) => compileAudioOnly(ceiling),
						},
					},
					context: {
						workflowRunId: run.id,
						clipId: clip.id,
						clipRenderId: output.clipRenderId,
					},
					recordCommand: recordCompositionCommand,
					recordSourceDecodeCompleted: recordCompositionSourceDecodeCompleted,
					recordResourceSample: recordCompositionResourceSample,
				}));
				const encodeDurationMs =
					recordCompositionEncodeCompleted(encodeStartedAtMs);
				// Upload runs in the bounded background queue (overlaps the next
				// clip's work). The stale-discard/`persisted` counting and the
				// upload-failure variant marking both live in `scheduleUpload`;
				// this catch now only ever sees ENCODE failures.
				scheduleUpload(output, {
					validated: await validateOutput(output,
            compositionPlan,
            plannedAudio, mixPeak),
					encodeMs: encodeDurationMs,
					motionAnalytics: withCaptionWarningCodes(motionAnalytics, output),
					reservation: outputSlot,
				});
				outputSlot = null;
			} catch (error) {
				await abandonOutputSlot(scratch, output, outputSlot);
				rethrowRenderControlFlow(error);
				const errorCode =
					error instanceof WorkflowFailure
						? error.code
						: "ffmpeg_render_failed";

				await currentRenderAdapters().clip.failClipRenderVariant(
					attempt,
					output.clipRenderId,
					errorCode,
					error instanceof WorkflowFailure ? error.disposition : "retryable",
					{ ...motionAnalytics, renderOutcome: "failed" },
				);

				log("error", "clip_render_variant_failed", {
					workflowRunId: run.id,
					clipId: output.clipId,
					clipRenderId: output.clipRenderId,
					clipIndex: output.clipIndex,
					aspectRatio: output.aspectRatio,
					code: errorCode,
 disposition: error instanceof WorkflowFailure ? error.disposition : "retryable",
					message:
						error instanceof Error ? error.message : "Unknown render error",
				});
			}
		}
	} else {
		// Every video output is compiled from the shared composition plan.
		const plan = brollPlan;
		const brollCredits =
			plan && plan.credits.length > 0 ? JSON.stringify(plan.credits) : null;
		for (const cutaway of plan?.cutaways ?? []) {
			const cutawayProbe = await probeSource(cutaway.path);
			const cutawayHdr = hdrColorOf(cutawayProbe);
			if (cutawayHdr) hdrAssets[cutaway.ref] = cutawayHdr;
		}
		for (const output of outputs) {
			if (!compositionPlan || !plannedAudio) {
				throw new WorkflowWorkerError(
					"clip_composition_plan_missing",
					"Video render requires a Clip Composition Plan",
					"permanent",
				);
			}
			const compositionForOutput = {
				plan: compositionPlan,
				targetId: output.clipRenderId,
			};
			let outputSlot: RenderReservation | null = null;
			try {
				const resolvedBrollAssets = {
					...Object.fromEntries(
						plan?.cutaways.map((cutaway) => [cutaway.ref, cutaway.path]) ?? [],
					),
					...Object.fromEntries(
						studioEdits.visualBroll.flatMap((placement) => {
							const ref = compositionAssetRef(
								"visual_asset",
								`${placement.asset.id}:${placement.asset.fingerprint}`,
							);
							const asset = resolvedSceneAssets[ref];
							return asset ? [[ref, asset.path] as const] : [];
						}),
					),
				};
				const compileVideo = (mixPeakCeiling: number | null) =>
					currentRenderAdapters().composition.compileCommand({
						sourcePath,
						outputPath: output.outputPath,
						startSec: clipStartSec,
						endSec: clipEndSec,
						source: probe,
						plan: compositionForOutput.plan,
						targetId: compositionForOutput.targetId,
						audio: plannedAudio,
						cutPlan,
						encoder: { preset: x264Preset(), crf: x264Crf() },
						...(mixPeakCeiling === null ? {} : { mixPeakCeiling }),
						assets: {
							broll: resolvedBrollAssets,
							hdr: hdrAssets,
							subtitlePath: output.subtitlePath ?? null,
							textAssPath: output.textAssPath ?? null,
							...(output.textFontsDirectory ? { textFontsDirectory: output.textFontsDirectory } : {}),
							motionStage: output.motionStage ?? null,
							logo,
							background: backgroundPlan,
							scenes: resolvedSceneAssets,
							fonts: resolvedSceneFonts,
 captionFontsDirectory,
						},
					});
				const ffmpegArgs = compileVideo(null);
				outputSlot = await reserveOutputSlot(
					scratch,
					output,
					compositionPlan.editedDurationSec,
					tempDir,
				);
				const encodeStartedAtMs = currentTimeMs();
				let mixPeak: MixPeakResult | null = null;
				await resourceBudget().trackEncode(() => executeRenderCommand({
          directory: tempDir,
          deadlineMs: encodeDeadlineFor(
            probe,
            compositionPlan.editedDurationSec,
            Object.keys(hdrAssets).length > 0,
          ),
          recordMixPeak: (result) => { mixPeak = result; },
					primaryArgs: ffmpegArgs,
					captionRecovery: captionRecoveryFor(output),
					mixPeak: {
						outputPath: output.outputPath,
						editedDurationSec: compositionPlan.editedDurationSec,
						primary: {
							audio: plannedAudio,
							limitedArgs: (ceiling) => compileVideo(ceiling),
						},
					},
					context: {
						workflowRunId: run.id,
						clipId: clip.id,
						clipRenderId: output.clipRenderId,
					},
					recordCommand: recordCompositionCommand,
					recordSourceDecodeCompleted: recordCompositionSourceDecodeCompleted,
					recordResourceSample: recordCompositionResourceSample,
				}));
				const encodeDurationMs =
					recordCompositionEncodeCompleted(encodeStartedAtMs);
				// Bounded background upload — see `scheduleUpload`. This catch
				// now only ever sees encode/build failures.
				scheduleUpload(output, {
					validated: await validateOutput(output,
            compositionPlan,
            plannedAudio, mixPeak),
					brollCredits: brollCredits,
					encodeMs: encodeDurationMs,
					motionAnalytics: withCaptionWarningCodes(motionAnalytics, output),
					reservation: outputSlot,
				});
				outputSlot = null;
			} catch (error) {
				await abandonOutputSlot(scratch, output, outputSlot);
				rethrowRenderControlFlow(error);
				const contractFailure = compositionContractFailure(error);
				const renderFailure =
					error instanceof WorkflowFailure ? error : contractFailure;
				const errorCode = renderFailure
					? renderFailure.code
					: "ffmpeg_render_failed";
				await currentRenderAdapters().clip.failClipRenderVariant(
					attempt,
					output.clipRenderId,
					errorCode,
					renderFailure ? renderFailure.disposition : "retryable",
					{ ...motionAnalytics, renderOutcome: "failed" },
				);
				log("error", "clip_render_variant_failed", {
					workflowRunId: run.id,
					clipId: output.clipId,
					clipRenderId: output.clipRenderId,
					clipIndex: output.clipIndex,
					aspectRatio: output.aspectRatio,
					code: errorCode,
 disposition: error instanceof WorkflowFailure ? error.disposition : "retryable",
					message:
						error instanceof Error ? error.message : "Unknown render error",
				});
			}
		}
	}

	// Every output of this group has been encoded: its downloaded B-roll is done.
	await Promise.all(
		brollGroupFiles.splice(0).map((path) => scratch.files.release(path)),
	);

	const finalResourceMeasurement = measureCompositionResourceSafely();
	if (finalResourceMeasurement) {
		compositionResources.peakRssScope = finalResourceMeasurement.scope;
		recordCompositionResourceSample(finalResourceMeasurement.rssBytes);
	}
	log("info", "clip_composition_resources", {
		workflowRunId: run.id,
		clipId: clip.id,
		planVersion: compositionResources.planVersion,
		planFingerprint: compositionResources.planFingerprint,
		requestedMode: compositionResources.requestedMode,
		effectiveModes: compositionResources.effectiveModes,
		sceneCount: compositionResources.sceneCount,
		visualLayerCount: compositionResources.visualLayerCount,
		commandGrouping: "independent",
		targetCount: outputs.length,
		analysisRequestCount: compositionResources.analysisRequestKeys.size,
		analysisRequestKeys: [...compositionResources.analysisRequestKeys].sort(),
		analysisAttempts: compositionResources.analysisAttempts,
		analysisAttemptLimit: 3,
		analysisExecutionCount: compositionResources.analysisExecutionCount,
		detectorExecutionCount: compositionResources.detectorExecutionCount,
		evidenceReadMs: compositionResources.evidenceReadMs,
		evidenceReused: compositionResources.evidenceReused,
		renderFactCache: currentRenderAdapters().facts.stats(),
		extractedSegmentCount: compositionResources.extractedSegmentCount,
		commandCount: compositionResources.commandCount,
		sourceDecodeCount: compositionResources.sourceDecodeCount,
		commandBytes: compositionResources.commandBytes,
		planningDurationMs: compositionResources.planningDurationMs,
		encodeDurationMs: compositionResources.encodeDurationMs,
		peakRssBytes: compositionResources.peakRssBytes,
		peakRssScope: compositionResources.peakRssScope,
	});
}

async function executeClipRenderAttemptInScratch(params: {
	run: WorkflowRunJob;
	signal: AbortSignal;
	attempt: ClipRenderingWorkflowAttempt;
	lifecycle: ClipRenderAttemptLifecycle;
	workSetVariantIds: readonly string[];
	abortAttempt: (error: WorkflowAttemptLost) => void;
	frozenState: FrozenRenderingState;
	pendingRenders: FrozenRenderingState["pendingRenders"];
	applyWatermark: boolean;
	runStartedAtMs: number;
	tempDir: string;
	touchedOptionalAssetClasses: Set<OptionalAssetClass>;
}): Promise<RenderGroupOutcome> {
	const {
		run,
		signal,
		attempt,
		lifecycle,
		workSetVariantIds,
		abortAttempt,
		frozenState,
		pendingRenders,
		applyWatermark,
		runStartedAtMs,
		tempDir,
		touchedOptionalAssetClasses,
	} = params;
	// Captured outside the try so `finally` can settle in-flight background
	// uploads before deleting tempDir (their source files live there).
	let uploadQueueRef: { drain: () => Promise<void> } | null = null;
	let settlementStarted = false;
	const scratch = createRunScratch();
	const motionAnalyticsByRenderId = new Map<
		string,
		MotionRenderAnalyticsMetadata
	>();

	try {
		// Freeze the document-derived baseline before any source I/O. Source
		// resolution and probing can fail before composition planning, but those
		// failures still belong in motion outcome analytics. Planner notices
		// enrich this baseline later when planning is reached.
		for (const render of pendingRenders) {
			const storedClip = render.clipSnapshot ?? render.clip;
			try {
				const editorDocument = decodeFrozenClipEditorDocument(
					storedClip,
					frozenState.sourceDurationSeconds,
				);
				motionAnalyticsByRenderId.set(
					render.id,
					motionRenderAnalyticsMetadata(editorDocument, {
						applyScope: "clip",
						renderOutcome: "completed",
					}),
				);
			} catch {
				// Keep document corruption on its existing post-source failure path.
				// There is no trustworthy motion payload to classify here.
			}
		}

		// `sourcePath` is what every ffmpeg builder receives as input: a presigned
		// URL in ranged mode (see RENDER_SOURCE_URL_TTL_SEC above), or the local
		// download in fallback/download mode. All builders seek with -ss before
		// -i, so both forms behave identically apart from what gets transferred.
		const { sourcePath, probe } = await resolveRequiredSource({
			sourceStorageKey: frozenState.sourceStorageKey,
			sourceSizeBytes: frozenState.sourceSizeBytes,
			attempt,
		});

		log("info", "clip_rendering_source_probed", {
			workflowRunId: run.id,
			width: probe.width,
			height: probe.height,
			hasVideo: probe.hasVideo,
			hasAudio: probe.hasAudio,
		});

		let brandLogo: LogoOverlay | null = null;
		let brandLogoWasRequested = false;
		let rawBrandSnapshot: unknown = null;
		if (frozenState.brandSnapshot.status === "available") {
			rawBrandSnapshot = frozenState.brandSnapshot.value;
		} else {
			diagnoseOptionalAssetFallback({
				assetClass: "logo",
				phase: "lookup",
				failureCode: "brand_snapshot_unavailable",
				context: { workflowRunId: run.id, projectId: run.projectId },
			});
		}
		if (rawBrandSnapshot) {
			try {
				const snapshot = brandTemplateSnapshotSchema.parse(rawBrandSnapshot);
				if (snapshot.logoStorageKey) {
					brandLogoWasRequested = true;
					touchedOptionalAssetClasses.add("logo");
					const logoExt = extname(snapshot.logoStorageKey) || ".png";
					const logoPath = join(tempDir, `brand-logo${logoExt}`);
					try {
						await currentRenderAdapters().storage.downloadObjectToFile({
							key: snapshot.logoStorageKey,
							filePath: logoPath,
						});
						const decodable =
							await currentRenderAdapters().optionalAssets.validateOptionalMedia(
								logoPath,
								"image",
							);
						if (decodable) {
							brandLogo = {
								filePath: logoPath,
								ref: compositionAssetRef("logo", snapshot.logoStorageKey),
								position: snapshot.logoPosition,
								opacity: snapshot.logoOpacity,
								scalePct: snapshot.logoScalePct,
								center: snapshot.logoCenter,
							};
						} else {
							diagnoseOptionalAssetFallback({
								assetClass: "logo",
								phase: "decode",
								failureCode: "brand_logo_invalid",
								context: {
									workflowRunId: run.id,
									projectId: run.projectId,
								},
							});
						}
					} catch (error) {
						rethrowOptionalAssetFailure(error);
						diagnoseOptionalAssetFallback({
							assetClass: "logo",
							phase: "download",
							failureCode: "brand_logo_download_failed",
							context: {
								workflowRunId: run.id,
								projectId: run.projectId,
							},
						});
					}
				}
			} catch (error) {
				rethrowOptionalAssetFailure(error);
				diagnoseOptionalAssetFallback({
					assetClass: "logo",
					phase: "parse",
					failureCode: "brand_snapshot_invalid",
					context: { workflowRunId: run.id, projectId: run.projectId },
				});
			}
		}

		// A clip may now have several immutable export revisions queued at once.
		// Group by export (or by clip for the ordinary mutable latest-render row)
		// so aspect variants from different frozen snapshots can never be encoded
		// together.
		const rendersByClipId = new Map<string, typeof pendingRenders>();

		for (const render of pendingRenders) {
			const groupKey = render.exportVariant
				? `export:${render.exportVariant.exportId}`
				: `latest:${render.clipId}`;
			const existing = rendersByClipId.get(groupKey) ?? [];
			existing.push(render);
			rendersByClipId.set(groupKey, existing);
		}

		const clipGroups = [...rendersByClipId.values()].sort(
			(left, right) => left[0]!.clip.index - right[0]!.clip.index,
		);

		let renderedVariantCount = 0;

		// Uploads run in a bounded background queue so the next clip's
		// detection/encode overlaps the previous clip's R2 upload (the dominant
		// per-clip wall-time cost on a slow uplink). Every task owns its own
		// error handling — an upload failure marks ITS variant failed and never
		// fails the run — and `renderedVariantCount` is only read after
		// `uploadQueue.drain()` below, so the all-failed check and run
		// completion always see the settled truth.
		const uploadQueue = createBoundedTaskQueue(uploadConcurrency(), signal);
		uploadQueueRef = uploadQueue;
		const scheduleUpload = (
			output: PendingRenderOutput,
			params: {
				validated: ValidatedRenderResult;
				brollCredits?: string | null;
				encodeMs: number;
				motionAnalytics: MotionRenderAnalyticsMetadata;
				reservation: RenderReservation;
			},
		) => {
			params.reservation.queued(params.validated.sizeBytes);
			uploadQueue.schedule(async () => {
				params.reservation.uploading();
				try {
					const persisted = await uploadRenderedOutput({
						attempt,
						workflowRunId: run.id,
						projectId: run.projectId,
						output,
						validated: params.validated,
						brollCredits: params.brollCredits,
						encodeMs: params.encodeMs,
						motionAnalytics: params.motionAnalytics,
					});
					if (persisted) renderedVariantCount += 1;
				} catch (error) {
					if (error instanceof WorkflowAttemptLost) {
						abortAttempt(error);
						return;
					}
					rethrowRenderCancellation(error);
					const errorCode =
						error instanceof WorkflowFailure
							? error.code
							: "render_upload_failed";
					const disposition =
						error instanceof WorkflowFailure ? error.disposition : "retryable";
					await currentRenderAdapters().clip.failClipRenderVariant(
						attempt,
						output.clipRenderId,
						errorCode,
						disposition,
						{ ...params.motionAnalytics, renderOutcome: "failed" },
					);
					const persistenceFailure =
						error instanceof RenderPersistenceFailure ? error : null;
					log("error", "clip_render_variant_failed", {
						workflowRunId: run.id,
						attemptId: attempt.attemptId,
						clipId: output.clipId,
						clipRenderId: output.clipRenderId,
						clipIndex: output.clipIndex,
						aspectRatio: output.aspectRatio,
						code: errorCode,
						failureCode: errorCode,
						disposition,
						phase: persistenceFailure ? "persistence" : "upload",
						operation: persistenceFailure
							? "complete_clip_render_variant"
							: "storage_put",
						...(persistenceFailure
							? { cleanupResult: persistenceFailure.cleanupResult }
							: {}),
						message:
							error instanceof Error ? error.message : "Unknown render error",
					});
				} finally {
					// The upload has settled either way: the committed (or failed) file
					// goes now, not at the end of the run.
					params.reservation.release();
					await scratch.files.release(output.outputPath);
				}
			});
		};

		for (
			let clipGroupIndex = 0;
			clipGroupIndex < clipGroups.length;
			clipGroupIndex++
		) {
			signal?.throwIfAborted();
			const renderGroup = clipGroups[clipGroupIndex]!;
			try {
				await renderClipGroup({
					run,
					attempt,
					renderGroup,
					frozenState,
					probe,
					sourcePath,
					tempDir,
					brandLogo,
					brandLogoWasRequested,
					touchedOptionalAssetClasses,
					motionAnalyticsByRenderId,
					applyWatermark,
					scratch,
					scheduleUpload,
				});
			} catch (error) {
				rethrowRenderControlFlow(error);
				// Any delivery already scheduled must settle before failure writes.
				await requireExecutionContext().telemetry.measure("drain", "uploads", () => uploadQueue.drain());
				signal.throwIfAborted();
				if (executorProcessFailure(error)) throw error;
				const failure = workflowFailureFromUnknown(error);
				for (const render of renderGroup) {
					await currentRenderAdapters().clip.markClipRenderVariantRendering(
						attempt,
						render.id,
					);
					const motionAnalytics = motionAnalyticsByRenderId.get(render.id);
					await currentRenderAdapters().clip.failClipRenderVariant(
						attempt,
						render.id,
						failure.code,
						failure.disposition,
						motionAnalytics
							? { ...motionAnalytics, renderOutcome: "failed" }
							: undefined,
					);
				}
				log("error", "clip_render_group_failed", {
					workflowRunId: run.id,
					clipId: renderGroup[0]!.clipId,
					failureCode: failure.code,
					disposition: failure.disposition,
					...unexpectedFailureFacts(error),
				});
			}
		}

		// Settle every in-flight upload before reading `renderedVariantCount` —
		// the all-failed check and run completion below must see the final
		// truth, and render settlement must never race a
		// completeClipRenderVariant write.
		const drainStartedAtMs = currentTimeMs();
		await requireExecutionContext().telemetry.measure("drain", "uploads", () => uploadQueue.drain());
		signal.throwIfAborted();
		log("info", "clip_render_upload_drain", {
			workflowRunId: run.id,
			projectId: run.projectId,
			scheduledUploads: uploadQueue.scheduledCount(),
			drainMs: currentTimeMs() - drainStartedAtMs,
			resources: resourceBudget().snapshot(),
		});

		settlementStarted = true;
		const outcome = await settleRenderGroup(lifecycle, attempt);

		log("info", "clip_rendering_run_completed", {
			workflowRunId: run.id,
			projectId: run.projectId,
			totalClipGroups: clipGroups.length,
			totalVariantCount: pendingRenders.length,
			renderedVariantCount,
			failedVariantCount: pendingRenders.length - renderedVariantCount,
			totalMs: currentTimeMs() - runStartedAtMs,
			encoder: "libx264",
			preset: x264Preset(),
			status: outcome.status,
			supersededVariantCount: outcome.superseded,
		});
		return outcome;
	} catch (error) {
		if (error instanceof WorkflowAttemptLost) {
			abortAttempt(error);
			throw error;
		}
		rethrowRenderCancellation(error);
		rethrowRenderControlFlow(error);
		if (settlementStarted) throw error;
		if (uploadQueueRef) {
			await uploadQueueRef.drain();
		}
		if (executorProcessFailure(error)) throw error;
		if (error instanceof RenderResourceDeferral) throw error;
		const failure = workflowFailureFromUnknown(error);
		const code = failure.code;

		const message =
			error instanceof Error ? error.message : "Unknown worker error";
		for (const clipRenderId of workSetVariantIds) {
			await currentRenderAdapters().clip.markClipRenderVariantRendering(
				attempt,
				clipRenderId,
			);
			await currentRenderAdapters().clip.failClipRenderVariant(
				attempt,
				clipRenderId,
				code,
				failure.disposition,
				motionAnalyticsByRenderId.has(clipRenderId)
					? {
							...motionAnalyticsByRenderId.get(clipRenderId)!,
							renderOutcome: "failed",
						}
					: undefined,
			);
		}

		log("error", "clip_rendering_run_failed", {
			workflowRunId: run.id,
			projectId: run.projectId,
			code,
			message,
		});
		return settleRenderGroup(lifecycle, attempt);
	} finally {
		// A failure path can reach here with uploads still in flight (their
		// output files live in tempDir) — settle them before deleting it, so a
		// late-succeeding upload can't read a half-deleted file. Idempotent on
		// the success path (already drained above). Never let a drain error
		// block cleanup.
		if (uploadQueueRef) await uploadQueueRef.drain().catch(() => {});
		// Reservations are process-wide: whatever a failed or cancelled run still
		// holds is returned before its scratch directory is removed.
		releaseRunScratch(scratch);
	}
}

/** An uncoded failure is a defect; its class, code-level detail and top stack
 * frames identify it. The diagnostic logger still redacts URLs. */
function unexpectedFailureFacts(error: unknown): Record<string, unknown> {
	if (error instanceof WorkflowFailure || !(error instanceof Error)) return {};
	return {
		errorClass: error.name,
		errorDetail: error.message.slice(0, 300),
		stackTop: (error.stack ?? "").split("\n").slice(1, 4).map((frame) => frame.trim()),
	};
}
