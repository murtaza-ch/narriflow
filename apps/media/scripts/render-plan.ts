import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ClipCompositionPlanInput, compositionAssetRef, compositionRenderPlan, compositionRenderScale, planClipComposition } from "@narriflow/composition-plan";
import { buildClipCutPlan } from "@narriflow/validators";
import { prepareAnimatedSequences } from "../src/animated-image-frames";
import { prepareCaptionFontsDirectory } from "../src/brand-font-resolution";
import { loadPlanCaptionEmojiArt } from "../src/caption-emoji-ass";
import {
  bindCompositionPlanAudioInputs,
  compileClipCompositionCommand,
  compileCompositionPlanAudioSchedule,
  compileCompositionPlanCaptions,
  compositionFrameRate,
  hdrColorOf,
  renderOutputFrameRate,
} from "../src/composition-ffmpeg-adapter";
import { compileCompositionPlanMotionGraphics } from "../src/motion-graphic-ass";
import { parseRenderConfig } from "../src/render-config";
import { ENCODER_CEILING_4K } from "../src/render-resource-budget";
import { compileCompositionPlanTextLayers } from "../src/text-layer-ass";
import { productionWorkerProcessModule } from "../src/worker-process";

/**
 * The FFmpeg command of one planned target, compiled from local files the way the render attempt compiles it: scripts
 * from the plan, the graph from `compositionRenderPlan`, the attempt's encoder. `files` holds each asset by its ref.
 */
export async function planRenderCommand(input: {
  readonly planInput: ClipCompositionPlanInput;
  readonly sourcePath: string;
  readonly files: Readonly<Record<string, string>>;
  readonly workDir: string;
  readonly outputPath: string;
}) {
  const { planInput, files, workDir } = input;
  await mkdir(workDir, { recursive: true });
  const signal = new AbortController().signal;
  const source = await productionWorkerProcessModule.inspectMedia({ sourcePath: input.sourcePath, signal, deadlineMs: 120_000 });
  const planned = planClipComposition(planInput);
  if (planned.status === "invalid") throw new Error(planned.error.code);
  const plan = planned.plan;
  const target = plan.targets[0]!;
  const frameRate = compositionFrameRate(source);
  const outputRate = renderOutputFrameRate(source);
  const script = async (name: string, ass: string) => {
    if (ass.length === 0) return null;
    const path = join(workDir, `${name}.ass`);
    await writeFile(path, ass, "utf8");
    return path;
  };

  const captions = compileCompositionPlanCaptions(plan, target.id, new Map(), undefined, outputRate.numerator / outputRate.denominator, await loadPlanCaptionEmojiArt(plan));
  const text = compileCompositionPlanTextLayers(plan, target.id, undefined, frameRate);
  const graphics = compileCompositionPlanMotionGraphics(plan, target.id, undefined, frameRate);
  const runs = await Promise.all(graphics.runs.map(async (run, index) => ({
    assPath: (await script(`graphics-${index}`, run.ass))!,
    images: run.images.map((overlay) => ({ overlay, imagePath: files[compositionAssetRef("visual_asset", overlay.sourceKey)]!, orientation: 1 })),
  })));

  const overlays = target.visualLayers.flatMap((layer) => (layer.kind === "media-overlay" ? [layer] : []));
  const animated = overlays.filter((layer) => layer.mediaKind === "animated-image");
  const sequences = await prepareAnimatedSequences({
    workDir,
    gifs: new Map(animated.map((layer) => [layer.sourceRef, files[layer.sourceRef]!])),
    requests: animated.map((layer) => ({ id: layer.id, sourceRef: layer.sourceRef, activeStartSec: layer.activeRange.startSec, activeEndSec: layer.activeRange.endSec, sourceStartSec: layer.sourceStartSec })),
    frameRate,
  });
  const logo = planInput.assets.logo?.state === "available" ? planInput.assets.logo : null;
  const hdr = hdrColorOf(source);
  const { x264Preset, x264Crf } = parseRenderConfig({});
  const { document } = planInput;
  const args = compileClipCompositionCommand({
    sourcePath: input.sourcePath,
    outputPath: input.outputPath,
    startSec: document.clipStartSec,
    endSec: document.clipEndSec,
    source,
    plan: compositionRenderPlan(plan),
    targetId: target.id,
    audio: bindCompositionPlanAudioInputs(compileCompositionPlanAudioSchedule(plan), {}),
    encoder: { preset: x264Preset, crf: x264Crf, ...(compositionRenderScale(target) === 1 ? {} : { ceiling: ENCODER_CEILING_4K }) },
    cutPlan: buildClipCutPlan(document.deletedRanges, { startSec: document.clipStartSec, endSec: document.clipEndSec }),
    assets: {
      subtitlePath: await script("captions", captions.ass),
      textAssPath: await script("text", text.ass),
      motionStage: runs.length > 0 ? { runs } : null,
      captionFontsDirectory: await prepareCaptionFontsDirectory(workDir, new Map(), null),
      logo: logo && { ...logo.settings, filePath: files[logo.ref]!, ref: logo.ref },
      mediaOverlays: Object.fromEntries(overlays.map((layer) => [layer.sourceRef, { path: files[layer.sourceRef]! }])),
      mediaOverlaySequences: Object.fromEntries(sequences),
      background: null,
      broll: Object.fromEntries(Object.entries(files).filter(([ref]) => planInput.assets.broll?.state === "available" && planInput.assets.broll.placements.some((placement) => placement.ref === ref))),
      scenes: Object.fromEntries(Object.entries(files).map(([ref, path]) => [ref, { path, kind: "image" as const, hasAudio: false }])),
      hdr: {},
      fonts: {},
    },
  });
  return { plan, target, source, hdr, args };
}
