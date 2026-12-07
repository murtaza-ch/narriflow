import { Prisma, type PrismaClient } from "@prisma/client";
import { brandTemplateSnapshotSchema, brollCuesArraySchema, buildClipCutPlan, clipAspectRatioFromDb, resolveClipRenderTiming, resolvePricingTier } from "@narriflow/validators";
import type { ExecutionDispatchReference } from "@narriflow/validators/execution";
import { renderAssetObjectSchema, renderExecutionInputSchema, type RenderExecutionInput } from "@narriflow/validators/render-execution";
import { compositionAssetRef } from "@narriflow/composition-plan";
import { chooseRenderLayoutEvidence } from "./clip-layout-evidence-choice";
import { compileBrollSearchRequest, resolveBrollCutaways, type BrollSearch } from "./broll-plan";
import { documentFontReferences } from "./brand-font-contract";
import type { ReadyClipPreparation } from "./clip-preparation";
import { effectiveCaptionLanguage } from "./clip-export-subtitles";
import type { ExecutorArtifactCommit } from "./executor-domain-control";
import { renderDubSegments, renderDubTimingArtifact, verifyRenderDub, type RenderDubSource } from "./render-dub";

type AssetObject = ReturnType<typeof renderAssetObjectSchema.parse>;
export interface RenderInputSnapshotDependencies {
  /** Exact server-selected keys only; HEAD metadata or committed full SHA, never media bytes. */
  object(key: string): Promise<AssetObject | null>;
  pexelsConfigured: boolean;
  searchStock: BrollSearch;
  /** Bounded read of a committed JSON artifact by its exact stored identity. */
  readArtifactJson(artifact: ExecutorArtifactCommit, maxBytes: number): Promise<unknown>;
}

/** Frozen metadata retains source ownership and the existing optional-media policy. */
export function createRenderInputSnapshot(database: PrismaClient, dependencies: RenderInputSnapshotDependencies) {
  return async (reference: ExecutionDispatchReference, ready: ReadyClipPreparation): Promise<RenderExecutionInput> => {
    const { preparation, edit } = ready;
    const metadata = await database.$transaction(async tx => {
      const group = await tx.renderGroup.findUniqueOrThrow({ where: { id: reference.subject.id }, include: { workflowRun: { include: { project: { include: { workspace: true, transcript: { select: { languageCode: true } } } } } }, members: true } });
      const project = group.workflowRun.project;
      if (reference.subject.kind !== "render_group" || group.generation !== reference.generation || group.deploymentEpoch !== reference.deploymentEpoch || group.preparationId !== ready.preparationId ||
        project.id !== preparation.projectId || project.sourceRevision !== preparation.sourceRevision || project.sourceStorageKey !== preparation.source.storageKey || group.clipId !== preparation.clipId) throw new Error("render_input_unavailable");
      const variants = await tx.clipRender.findMany({ where: { id: { in: group.members.map(member => member.clipRenderId) }, workflowRunId: group.workflowRunId }, include: { exportVariant: true }, orderBy: { id: "asc" } });
      if (!variants.length || variants.length > 4 || variants.length !== group.members.length || group.members.some(member => member.invalidatedAt)) throw new Error("render_input_unavailable");
      // A dub's video is an export bound to its dub; its narration and caption words come from the dub's sealed artifacts.
      const exportIds = [...new Set(variants.flatMap(variant => variant.exportVariant ? [variant.exportVariant.exportId] : []))];
      const exports = exportIds.length ? await tx.clipExport.findMany({ where: { id: { in: exportIds } }, select: { dubId: true } }) : [];
      const dubIds = [...new Set(exports.flatMap(value => value.dubId ? [value.dubId] : []))];
      if (dubIds.length > 1 || dubIds.length === 1 && exports.some(value => !value.dubId)) throw new Error("render_input_invalid");
      let dub: RenderDubSource | null = null;
      if (dubIds[0]) {
        const row = await tx.clipDub.findUnique({ where: { id: dubIds[0] } });
        if (!row?.audioArtifactId || !row.timingArtifactId) throw new Error("render_input_invalid");
        const artifacts = await tx.executionArtifact.findMany({ where: { id: { in: [row.audioArtifactId, row.timingArtifactId] } } });
        const audio = artifacts.find(value => value.id === row.audioArtifactId), timing = artifacts.find(value => value.id === row.timingArtifactId);
        if (!audio || !timing) throw new Error("render_input_invalid");
        dub = { dub: row, audio, timing };
      }
      const clip = await tx.clip.findFirst({ where: { id: group.clipId, projectId: project.id } });
      const stored = (variants[0]!.exportVariant ? variants[0]!.clipSnapshot : clip) as Record<string, unknown> | null;
      if (!stored) throw new Error("render_input_invalid");
      const doc = edit.document, workspace = project.workspace;
      const owner = workspace.personalOwnerUserId ? { userId: workspace.personalOwnerUserId, workspaceId: null } : { workspaceId: workspace.id };
      const visualIds = [...new Set([...doc.sceneBlocks.flatMap(block => block.content.kind === "image" || block.content.kind === "video" ? [block.content.asset.id] : []), ...doc.studioEdits.visualBroll.map(item => item.asset.id), ...doc.studioEdits.motionGraphics.flatMap(graphic => Object.values(graphic.images).map(image => image.id)), ...doc.studioEdits.mediaOverlays.map(overlay => overlay.asset.id)])];
      const fontIds = [...new Set([...documentFontReferences(doc).map(font => font.id), ...doc.sceneBlocks.flatMap(block => block.content.kind === "text" && block.content.fontAsset ? [block.content.fontAsset.id] : [])])];
      const audioIds = [...new Set([...doc.studioEdits.music.blocks.map(block => block.assetId), ...doc.studioEdits.sfx.map(item => item.assetId)].filter((id): id is string => id !== null))];
      // The frozen document names these exact library rows. Deleting an asset or font
      // only hides it from the library and keeps its stored object, so accepted work
      // still resolves it; `freeze` then checks the object against the row's fingerprint.
      const [visuals, fonts, audio] = await Promise.all([
        visualIds.length ? tx.visualAsset.findMany({ where: { id: { in: visualIds }, ...owner } }) : [],
        fontIds.length ? tx.brandFont.findMany({ where: { id: { in: fontIds }, ...owner } }) : [],
        // A Workspace's own audio is read deleted or not, like its visuals and fonts; curated audio is read only while live.
        audioIds.length ? tx.audioAsset.findMany({ where: { id: { in: audioIds }, OR: [{ userId: null, workspaceId: null, deletedAt: null }, { workspaceId: workspace.id }] } }) : [],
      ]);
      const broll = brollCuesArraySchema.safeParse(stored.brollCues);
      return { group, project, variants, visuals, fonts, audio, dub, layoutEvidence: stored.layoutEvidence, clip: { index: stored.index, title: stored.title, hookText: stored.hookText, category: stored.category, brollCues: broll.success ? broll.data : null } };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    const { group, project } = metadata;
    const configuration: unknown = JSON.parse(group.exportIdentity);
    if (!Array.isArray(configuration) || configuration.length !== 5 || typeof configuration[4] !== "boolean") throw new Error("render_input_invalid");
    const freeze = async (key: string, expectedSha?: string, expectedBytes?: number): Promise<AssetObject | null> => {
      const value = await dependencies.object(key);
      if (!value) return null;
      const object = renderAssetObjectSchema.parse(value);
      if (object.storageKey !== key || expectedSha && object.sha256 && expectedSha !== object.sha256 || expectedBytes !== undefined && expectedBytes !== object.byteLength) throw new Error("render_asset_identity_invalid");
      return expectedSha ? { ...object, sha256: expectedSha } : object;
    };
    async function boundedMap<T, R>(values: readonly T[], operation: (value: T) => Promise<R>) {
      const result: R[] = [];
      for (let offset = 0; offset < values.length; offset += 4) result.push(...await Promise.all(values.slice(offset, offset+4).map(operation)));
      return result;
    }
    const visuals = (await boundedMap(metadata.visuals, async asset => { const object = await freeze(asset.storageKey, asset.fingerprint, Number(asset.sizeBytes)); return object ? { name: `visual_${asset.id.replaceAll("-", "")}`, id: asset.id, kind: asset.kind, fingerprint: asset.fingerprint, width: asset.width, height: asset.height, durationSec: asset.durationSec, contentType: asset.contentType, object } : null; })).filter(value => value !== null);
    const fonts = (await boundedMap(metadata.fonts, async font => { const object = await freeze(font.storageKey, font.fingerprint, Number(font.sizeBytes)); return object ? { name: `font_${font.id.replaceAll("-", "")}`, id: font.id, family: font.family, format: font.format, fingerprint: font.fingerprint, object } : null; })).filter(value => value !== null);
    const audio = (await boundedMap(metadata.audio, async asset => { const object = await freeze(asset.storageKey); return object ? { name: `audio_${asset.id.replaceAll("-", "")}`, id: asset.id, title: asset.title, durationSec: asset.durationSec, object } : null; })).filter(value => value !== null);
    // The committed narration is a required source: unlike an optional asset, it is never skipped.
    const dubObjects = metadata.dub ? await verifyRenderDub(metadata.dub, { projectId: project.id, clipId: group.clipId, editorRevision: edit.editorRevision }) : null;
    const dubAudio = dubObjects ? await freeze(dubObjects.audio.storageKey, dubObjects.audio.sha256, dubObjects.audio.byteLength) : null;
    if (metadata.dub && dubObjects && (!dubAudio || dubAudio.etag !== dubObjects.audio.etag)) throw new Error("render_input_unavailable");
    const dubInput = metadata.dub && dubAudio ? { audio: { name: "dub_audio", object: dubAudio }, language: metadata.dub.dub.targetLanguageCode,
      segments: renderDubSegments(await dependencies.readArtifactJson(renderDubTimingArtifact(metadata.dub.timing), 1024 ** 2), metadata.dub.dub) } : null;
    const brand = brandTemplateSnapshotSchema.safeParse(project.brandSnapshot);
    const logoObject = brand.success && brand.data.logoStorageKey ? await freeze(brand.data.logoStorageKey) : null;
    const variants = metadata.variants.map(variant => ({ renderId: variant.id, aspectRatio: variant.aspectRatio, resolution: variant.resolution,
      exportVariantId: variant.exportVariantId, export: variant.exportVariant ? { id: variant.exportVariant.exportId, watermark: variant.exportVariant.watermark } : null }));
    const timing = resolveClipRenderTiming({ llmModel: edit.llmModel, startSec: edit.document.clipStartSec, endSec: edit.document.clipEndSec, utterances: edit.document.transcriptSlice });
    const cutPlan = buildClipCutPlan(edit.document.deletedRanges, { startSec: timing.startSec, endSec: timing.endSec });
    const duration = cutPlan.isUncut ? timing.durationSec : cutPlan.editedDurationSec;
    const clip = renderExecutionInputSchema.shape.clip.parse(metadata.clip);
    // An export carries the clip's own evidence as frozen at export time (`stored` is its snapshot), so a render matches the
    // preview the person approved; the preparation's result only fills in when that evidence does not fully cover the window
    // the render actually renders (the effective timing, which sentence expansion moves past the raw trim).
    const layout = chooseRenderLayoutEvidence({ clipEvidence: metadata.layoutEvidence, prepared: ready.result.layout,
      window: { startSec: timing.startSec, endSec: timing.endSec }, sourceIdentity: compositionAssetRef("source", preparation.projectId) });
    const request = dependencies.pexelsConfigured && preparation.sourceProbe.video && duration >= 12 && !edit.document.brollUrl ? compileBrollSearchRequest({
      clipDurationSec: duration, rawCues: clip.brollCues, cutPlan, clipStartSec: timing.startSec, title: clip.title, hookText: clip.hookText, category: clip.category,
      aspects: variants.map(variant => clipAspectRatioFromDb[variant.aspectRatio]) }) : null;
    const resolved = request ? await resolveBrollCutaways(request, dependencies.searchStock) : [];
    return renderExecutionInputSchema.parse({ version: 1, kind: "render_group", groupId: group.id, workflowRunId: group.workflowRunId, workSetGeneration: group.workSetGeneration,
      watermark: configuration[4],
      preparation, edit, prepared: { result: ready.result, layout }, workspace: { id: project.workspaceId, ownerUserId: project.workspace.ownerUserId, pricingTier: resolvePricingTier(project.workspace.pricingTier) },
      captionLanguage: dubInput ? dubInput.language : effectiveCaptionLanguage(project), brandSnapshot: project.brandSnapshot, dub: dubInput, clip, variants,
      assets: { visuals, fonts, audio, logo: logoObject ? { name: "brand_logo", object: logoObject } : null }, autoBroll: { configured: dependencies.pexelsConfigured, request, resolved } });
  };
}
