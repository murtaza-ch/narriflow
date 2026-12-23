import { compositionAssetRef } from "@narriflow/composition-plan";
import { type BrandActorScope } from "@narriflow/services/brand-ownership";
import { ClipActionError, type clipService } from "@narriflow/services/clip.service";
import { type autoCensorService } from "@narriflow/services/auto-censor.service";
import { type brandFontService } from "@narriflow/services/brand-font.service";
import { type brandProfileService } from "@narriflow/services/brand-profile.service";
import { type generatedImageCapability } from "@narriflow/services/generation-usage";
import { type mediaOverlayReferences } from "@narriflow/services/media-overlay-references";
import { hasFeature } from "@narriflow/services/plan-features";
import { type presignDownloadUrl } from "@narriflow/services/r2-storage";
import { type projectService } from "@narriflow/services/project.service";
import { type sceneTemplateService } from "@narriflow/services/scene-template.service";
import { type visualAssetService } from "@narriflow/services/visual-asset.service";
import {
  AUDIO_EVENT_PAD_SEC,
  brandPlanRequirement,
  decodePauseRanges,
  type EditorDocument,
  intersectRanges,
  type SourceRange,
  brandTemplateSnapshotSchema,
  getEffectiveClipTiming,
  planFeatureRequirement,
  sceneTemplateDefinitionSchema,
} from "@narriflow/validators";

/** The services the Studio aggregate reads, injected so tests can observe them. */
export interface StudioReadDeps {
  clipService: Pick<
    typeof clipService,
    "getClipSnapshot" | "getClipPreviewSource" | "getClipEditorDocument"
  >;
  projectService: Pick<
    typeof projectService,
    "getProjectSnapshot" | "getProjectBrandSnapshot" | "getProjectBrandAudio" | "getCaptionLanguage" | "getClipSpeechCleanupSource"
  >;
  autoCensorService: Pick<typeof autoCensorService, "getPolicy">;
  visualAssetService: Pick<
    typeof visualAssetService,
    "list" | "resolveSceneReferences" | "resolveVisualBrollReferences" | "resolveMotionGraphicImageReferences"
  >;
  mediaOverlayReferences: Pick<typeof mediaOverlayReferences, "resolveMediaOverlayReferences">;
  sceneTemplateService: Pick<typeof sceneTemplateService, "list">;
  brandFontService: Pick<
    typeof brandFontService,
    "list" | "resolveReferences" | "resolveSceneReferences"
  >;
  brandProfileService: Pick<typeof brandProfileService, "getFonts">;
  presignDownloadUrl: typeof presignDownloadUrl;
  generatedImageCapability: typeof generatedImageCapability;
}

const PRESIGN_SECONDS = 3600;

/** How far past each clip edge the Studio's speech cleanup evidence reaches,
 *  so a trim within it keeps measured pauses and the analysis's source words.
 *  Beyond it the Studio treats the audio as unmeasured until the clip is
 *  opened again. */
export const SPEECH_CLEANUP_COVERAGE_MARGIN_SEC = 60;
/** Utterances reaching this far past the coverage are sent too, so every word
 *  `speechCleanupWords` keeps for a window inside the coverage is present. */
const COVERAGE_UTTERANCE_SLACK_SEC = 1;

/**
 * Speech cleanup's evidence for the Studio, around one clip window: the
 * coverage (the window plus a margin on each side, inside the source), the
 * source utterances, Pause Ranges trimmed to the coverage, whole audio events
 * whose padding reaches it, and the clip's settled analysis. Null stays null
 * (not measured, or no completed transcript).
 */
export function speechCleanupSeed(
  source: Awaited<ReturnType<StudioReadDeps["projectService"]["getClipSpeechCleanupSource"]>>,
  window: { startSec: number; endSec: number },
  sourceEdgeSec: number | null,
) {
  const coverage: SourceRange = {
    startSec: Math.max(0, window.startSec - SPEECH_CLEANUP_COVERAGE_MARGIN_SEC),
    endSec: Math.max(window.endSec, Math.min(sourceEdgeSec ?? Number.POSITIVE_INFINITY, window.endSec + SPEECH_CLEANUP_COVERAGE_MARGIN_SEC)),
  };
  const reach = { startSec: coverage.startSec - COVERAGE_UTTERANCE_SLACK_SEC, endSec: coverage.endSec + COVERAGE_UTTERANCE_SLACK_SEC };
  return {
    coverage,
    utterances: source.utterances
      ? source.utterances.filter((utterance) => utterance.endSec >= reach.startSec && utterance.startSec <= reach.endSec)
      : null,
    pauseRanges: source.pauseRanges ? intersectRanges([coverage], decodePauseRanges(source.pauseRanges)) : null,
    audioEvents: source.audioEvents
      ? source.audioEvents.filter((event) =>
          event.endSec + AUDIO_EVENT_PAD_SEC > coverage.startSec && event.startSec - AUDIO_EVENT_PAD_SEC < coverage.endSec)
      : null,
    analysis: source.analysis,
  };
}

/** The stored snapshot, or null when the project has none or it no longer parses. */
function parseBrandSnapshot(raw: unknown) {
  if (!raw) return null;
  const parsed = brandTemplateSnapshotSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

type BrandSnapshot = NonNullable<ReturnType<typeof parseBrandSnapshot>>;

/**
 * The project's logo as the Studio shows it: a stable logical reference that
 * stays present when presigning fails (so the composition plan can degrade
 * deterministically), plus the snapshot's own per-clip defaults.
 */
function brandLogoOf(snapshot: BrandSnapshot | null, url: string | null) {
  if (!snapshot?.logoStorageKey) return null;
  return {
    url,
    ref: compositionAssetRef("logo", snapshot.logoStorageKey),
    position: snapshot.logoPosition,
    opacity: snapshot.logoOpacity,
    scalePct: snapshot.logoScalePct,
    center: snapshot.logoCenter,
  };
}

/** A presign failure only means no playback or overlay; it never breaks the Studio. */
function presignOrNull(deps: StudioReadDeps, key: string | null | undefined) {
  return key
    ? deps.presignDownloadUrl({ key, expiresIn: PRESIGN_SECONDS }).catch(() => null)
    : Promise.resolve(null);
}

/**
 * Whether the plan allows Scenes in a clip. Inserting and editing template-backed
 * scenes needs only the plan feature; creating reusable Scene Templates follows
 * the shared-Workspace branding rule in Brand kit.
 */
function scenesRequirementOf(actor: BrandActorScope) {
  return planFeatureRequirement(actor.pricingTier, "brand.scenes");
}

/** A temporarily unavailable provider still shows the images already made. */
function imagesEntitled(
  deps: StudioReadDeps,
  actor: BrandActorScope,
): boolean {
  return deps.generatedImageCapability(actor).reason !== "entitlement_required";
}

type ActiveAssets = {
  visualAssets: ReturnType<StudioReadDeps["visualAssetService"]["list"]>;
  fonts: ReturnType<StudioReadDeps["brandFontService"]["list"]>;
};

/**
 * Starts the document-independent reads, so they overlap the project and clip reads. The active visual list is the
 * generated and extracted images only: uploads reach the Studio as the document's retained references or through
 * the library panel, so opening the Studio never lists or signs the upload library.
 */
function startActiveAssetReads(
  deps: StudioReadDeps,
  actor: BrandActorScope,
): ActiveAssets {
  const scenesEntitled = scenesRequirementOf(actor) === null;
  const visualAssets =
    scenesEntitled || imagesEntitled(deps, actor)
      ? deps.visualAssetService.list(actor, { provenance: ["generated", "extracted_frame"] })
      : Promise.resolve([]);
  const fonts = deps.brandFontService.list(actor);
  // These start before the reads that can fail first (a missing clip). Mark
  // them handled so a later rejection is never reported as unhandled; the
  // consumer still sees it when it awaits them.
  visualAssets.catch(() => undefined);
  fonts.catch(() => undefined);
  return { visualAssets, fonts };
}

/**
 * `later` entries replace `earlier` ones with the same id while keeping the
 * earlier position, so active (insertable) rows win over retained references.
 */
function mergeById<A extends { id: string }, B extends { id: string }>(
  earlier: readonly A[],
  later: readonly B[],
): Array<A | B> {
  const merged = new Map<string, A | B>();
  for (const row of earlier) merged.set(row.id, row);
  for (const row of later) merged.set(row.id, row);
  return [...merged.values()];
}

/**
 * The asset facts the Studio needs for a document: retained references (the
 * files the document points at, deleted ones included, which stay resolvable;
 * a live one is insertable, a deleted one is not) merged under the active,
 * insertable generated and extracted images. Media Overlay files are never
 * gated: a downgraded Workspace still paints the overlays it has.
 */
async function resolveStudioAssets(
  deps: StudioReadDeps,
  actor: BrandActorScope,
  input: {
    brandProfileId: string | null;
    document: EditorDocument;
    active: ActiveAssets;
  },
) {
  const { document } = input;
  const scenesEntitled = scenesRequirementOf(actor) === null;
  const fontReferences = [
    document.captionPreset.fontAsset,
    ...document.studioEdits.textLayers.map((layer) => layer.style.fontAsset),
  ].filter((ref): ref is NonNullable<typeof ref> => Boolean(ref));

  const [
    activeVisualAssets,
    activeFonts,
    activeProfileFonts,
    retainedSceneVisualAssets,
    retainedBrollVisualAssets,
    retainedGraphicImages,
    retainedOverlayAssets,
    retainedSceneFonts,
    retainedFonts,
  ] = await Promise.all([
    input.active.visualAssets,
    input.active.fonts,
    scenesEntitled && input.brandProfileId
      ? deps.brandProfileService.getFonts(actor, input.brandProfileId).catch(() => null)
      : Promise.resolve(null),
    deps.visualAssetService.resolveSceneReferences(actor, document.sceneBlocks),
    deps.visualAssetService.resolveVisualBrollReferences(
      actor,
      document.studioEdits.visualBroll,
    ),
    deps.visualAssetService.resolveMotionGraphicImageReferences(actor, document.studioEdits.motionGraphics),
    deps.mediaOverlayReferences.resolveMediaOverlayReferences(actor, document.studioEdits.mediaOverlays),
    scenesEntitled
      ? deps.brandFontService.resolveSceneReferences(actor, document.sceneBlocks)
      : Promise.resolve([]),
    deps.brandFontService.resolveReferences(actor, fontReferences),
  ]);

  // An asset held in several places resolves to one row; an overlay's row (with its thumbnail) wins.
  const retainedVisualAssets = mergeById(
    mergeById(mergeById(retainedSceneVisualAssets, retainedBrollVisualAssets), retainedGraphicImages),
    retainedOverlayAssets.map((asset) => ({ ...asset, insertable: !asset.deleted })),
  );
  const visualAssets = mergeById(
    retainedVisualAssets,
    activeVisualAssets.map((asset) => ({
      ...asset,
      missing: asset.accessUrl === null,
      insertable: true as const,
    })),
  );

  const activeSceneFonts = (activeProfileFonts ?? []).map((font) => ({
    id: font.id,
    family: font.family,
    style: font.style,
    weight: font.weight,
    fingerprint: font.fingerprint,
    accessUrl: font.accessUrl,
    missing: font.missing,
    insertable: !font.missing,
  }));
  const sceneFonts = mergeById(retainedSceneFonts, activeSceneFonts);

  const fonts = mergeById(
    retainedFonts.map((font) => ({ ...font, insertable: false as const })),
    activeFonts.map((font) => ({ ...font, insertable: true as const })),
  );

  return { visualAssets, sceneFonts, fonts };
}

/**
 * `GET /projects/:id/brand-snapshot`: the frozen brand snapshot, its presigned
 * logo and the frozen brand audio, as the Studio's brand panels read them.
 */
export async function loadBrandSnapshot(
  deps: StudioReadDeps,
  actor: BrandActorScope,
  projectId: string,
) {
  const [raw, audio] = await Promise.all([
    deps.projectService.getProjectBrandSnapshot(actor, projectId),
    deps.projectService.getProjectBrandAudio(actor, projectId),
  ]);
  const snapshot = parseBrandSnapshot(raw);
  const logoUrl = await presignOrNull(deps, snapshot?.logoStorageKey);
  return { snapshot, brandLogo: brandLogoOf(snapshot, logoUrl), audio };
}

/**
 * `GET .../editor-assets`: the retained and active asset facts for one clip's
 * current document, without the rest of the Studio.
 */
export async function loadEditorAssets(
  deps: StudioReadDeps,
  actor: BrandActorScope,
  projectId: string,
  clipId: string,
) {
  const active = startActiveAssetReads(deps, actor);
  const [snapshot, editorDoc] = await Promise.all([
    deps.projectService.getProjectSnapshot(actor, projectId),
    deps.clipService.getClipEditorDocument(actor, projectId, clipId),
  ]);
  if (!snapshot.project) throw new ClipActionError("clip_not_found");
  return resolveStudioAssets(deps, actor, {
    brandProfileId: snapshot.project.brandProfileId,
    document: editorDoc.document,
    active,
  });
}

/**
 * The Studio's complete first paint in one read: everything the Studio page
 * used to gather with its own `Promise.all` chain, in two overlapping waves.
 * The QA composition-plan fixture stays web-only.
 */
export async function loadStudioBootstrap(
  deps: StudioReadDeps,
  actor: BrandActorScope,
  projectId: string,
  clipId: string,
) {
  const scenesRequirement = scenesRequirementOf(actor);
  const scenesEntitled = scenesRequirement === null;
  const active = startActiveAssetReads(deps, actor);

  // A missing clip fails the whole read as clip_not_found, whichever read
  // settles first.
  const [snapshot, clip, previewSource, rawBrandSnapshot, brandAudio, autoCensorPolicy, editorDoc, captionLanguage, cleanupSource] =
    await Promise.all([
      deps.projectService.getProjectSnapshot(actor, projectId),
      deps.clipService.getClipSnapshot(actor, projectId, clipId),
      deps.clipService.getClipPreviewSource(actor, projectId, clipId),
      // The frozen brand snapshot captured at ingest: the source of truth for
      // the logo asset. The Studio only overrides how it is shown per clip.
      deps.projectService.getProjectBrandSnapshot(actor, projectId),
      // Brand music/SFX frozen with the profile; the Music and SFX tabs list them first.
      deps.projectService.getProjectBrandAudio(actor, projectId),
      deps.autoCensorService.getPolicy(actor, projectId),
      deps.clipService.getClipEditorDocument(actor, projectId, clipId),
      deps.projectService.getCaptionLanguage(actor, projectId),
      deps.projectService.getClipSpeechCleanupSource(actor, projectId, clipId),
    ]);
  const project = snapshot.project;
  if (!project) throw new ClipActionError("clip_not_found");

  const brandSnapshot = parseBrandSnapshot(rawBrandSnapshot);

  const [assets, sourceVideoUrl, brandLogoUrl, rawSceneTemplates] = await Promise.all([
    resolveStudioAssets(deps, actor, {
      brandProfileId: project.brandProfileId,
      document: editorDoc.document,
      active,
    }),
    // Source playback works for uploads and YouTube alike: both live in R2.
    presignOrNull(deps, project.sourceStorageKey),
    // The preview logo URL expires with the presign TTL; the render pipeline
    // downloads the logo fresh and is unaffected.
    presignOrNull(deps, brandSnapshot?.logoStorageKey),
    scenesEntitled && project.brandProfileId
      ? deps.sceneTemplateService.list(actor, project.brandProfileId)
      : Promise.resolve([]),
  ]);

  const sceneTemplates = rawSceneTemplates.flatMap((template) => {
    const definition = sceneTemplateDefinitionSchema.safeParse(template.definition);
    return definition.success
      ? [
          {
            id: template.id,
            name: template.name,
            revision: template.revision,
            fingerprint: template.fingerprint,
            role: template.role,
            definition: definition.data,
          },
        ]
      : [];
  });

  // tailPadSec 0: slice-only input, stored bounds are final. Must stay in
  // lockstep with toClipSnapshot, preview and render, or the timeline shows a
  // different duration than the rendered clip.
  const effective = getEffectiveClipTiming({
    utterances: clip.transcriptSlice,
    startSec: clip.startSec,
    endSec: clip.endSec,
    sourceDurationSec: project.sourceEdgeSec,
    tailPadSec: 0,
  });

  const generatedImagesCapability = deps.generatedImageCapability(actor);

  return {
    clipInfo: {
      id: clip.id,
      projectId: clip.projectId,
      title: clip.hookText,
      clipTitle: clip.title,
      duration: effective.durationSec,
      startSec: effective.startSec,
      endSec: effective.endSec,
      aspectRatio: clip.renderVariants[0]?.aspectRatio ?? ("9:16" as const),
      viralityScore: clip.viralityScore,
      category: clip.category,
      /** What captions are cased, shaped and directed in: the transcript's language, else the project's. */
      captionLanguage,
      sourceKind:
        project.sourceMimeType?.startsWith("audio/") || project.sourceType === "rss"
          ? ("audio" as const)
          : ("video" as const),
      wholeSource: clip.wholeSource,
      sourceEdgeSec: project.sourceEdgeSec,
      /** The rate the clip's renders are delivered at: Scene Styles and emojis are planned on its frame grid, as in the export. */
      renderFrameRate: project.renderFrameRate,
      brollCues: clip.brollCues ?? [],
      can1080pExport: hasFeature(actor.pricingTier, "export.1080p"),
      canExport4k: hasFeature(actor.pricingTier, "export.4k"),
      /** The other half of 4K eligibility is the clip's length, which the Studio's own cuts change: see `clip4kRefusal`. */
      sourceSupports4k: project.sourceSupports4k,
      sourceIsWide: project.sourceIsWide,
      exportHasWatermark: !hasFeature(actor.pricingTier, "export.noWatermark"),
      /** Adding Motion Graphics and exporting them; saves are never gated, so a downgrade keeps them. */
      canUseMotionGraphics: hasFeature(actor.pricingTier, "editor.motionGraphics"),
      /** Adding transitions, animations and Auto transitions, and exporting them; a downgrade can still remove them. */
      canUseTransitions: hasFeature(actor.pricingTier, "editor.transitions"),
      /** Turning Auto zoom on; export needs only `editor.transitions`. */
      canUseAutoZoom: hasFeature(actor.pricingTier, "editor.autoZoom"),
    },
    /** Effective transcript for the clip window; the web builds timeline segments from it. */
    utterances: effective.transcriptSlice,
    /** Speech cleanup's evidence around the clip (`speechCleanupSeed`):
     *  `coverage`, the source `utterances` the AI analysis numbers, measured
     *  `pauseRanges` (VAD non-speech, loud runs excluded) and tagged
     *  `audioEvents` (null when not measured), and the settled `analysis`. */
    speechCleanup: speechCleanupSeed(cleanupSource, effective, project.sourceEdgeSec),
    editor: {
      revision: editorDoc.revision,
      document: editorDoc.document,
      original: editorDoc.original,
      layoutEvidence: editorDoc.layoutEvidence,
    },
    source: {
      videoUrl: sourceVideoUrl,
      previewId: project.sourceStorageKey ?? project.id,
      // Once the source is purged a missing proxy can never arrive: the worker
      // that cuts it reads straight from source storage.
      purged: !project.sourceStorageKey,
    },
    preview: previewSource,
    brandLogo: brandLogoOf(brandSnapshot, brandLogoUrl),
    brandProfileId: project.brandProfileId,
    brandAudio,
    visualAssets: assets.visualAssets,
    sceneFonts: assets.sceneFonts,
    fonts: assets.fonts,
    sceneTemplates,
    sceneWriteCapabilities: {
      cards: scenesEntitled,
      images: scenesEntitled,
      videos: scenesEntitled,
      templates: scenesEntitled,
    },
    generatedImagesCapability,
    autoCensorPolicy,
    plan: {
      pricingTier: actor.pricingTier,
      scenesRequirement,
      fontRequirement: brandPlanRequirement(actor, "brand.customFonts"),
      canManageBilling: actor.role === "owner",
    },
  };
}

export type StudioBootstrap = Awaited<ReturnType<typeof loadStudioBootstrap>>;
export type StudioEditorAssets = Awaited<ReturnType<typeof loadEditorAssets>>;
