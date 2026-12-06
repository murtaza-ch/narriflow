import { writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { compositionAssetRef } from "@narriflow/composition-plan";
import { encodeClipPreparationInput, encodeClipPreparationResult } from "@narriflow/services/clip-preparation-input";
import { CLIP_PREPARATION_POLICY, clipPreparationEngineHash } from "@narriflow/services/clip-preparation-policy";
import { previewWindowOf } from "@narriflow/services/clip-preparation-window";
import { sourceProbeSchema } from "@narriflow/validators";
import type { ClipPreparationInput, ClipPreparationResult } from "@narriflow/validators/clip-preparation";
import { analyzeLayoutEvidence, type LayoutDetectionInput, type LayoutEvidenceDetectors } from "./layout-evidence";
import { createLayoutEvidenceDetectors } from "./layout-evidence-runtime";
import { hdrColorOf } from "./composition-ffmpeg-adapter";
import type { RenderConfig } from "./render-config";
import { renderEncodeDeadlineMs } from "./render-resource-budget";
import { executorProcessFailure, resolveDisplayGeometry, type WorkerProcessModule } from "./worker-process";
import { resolveSourceFrameGridSeek } from "./source-frame-grid";
import { buildAudiogramPreviewArgs, buildClipPreviewArgs, clipPreviewOutputExpectation, encodeAndValidateClipPreview, generateClipPreviewPeaks, HTTP_SOURCE_ARGS } from "./tasks/clip-preview";
import { renderFfmpegArgs } from "./ffmpeg-thread-policy";

/** Source observations are prepared once. Optional B-roll's application gate
 * remains with the renderer after its actual native asset validation. */
export async function prepareClip(options: {
  input: ClipPreparationInput; sourcePath: string; work: string;
  previewArtifactId: string; peaksArtifactId: string;
  workerProcess: WorkerProcessModule; config: Readonly<RenderConfig>; signal: AbortSignal;
  detectors?: LayoutEvidenceDetectors;
}) {
  const { input } = await encodeClipPreparationInput(options.input);
  if (input.engineHash !== await clipPreparationEngineHash(input.toolchainFingerprint)) throw new Error("clip_preparation_engine_invalid");
  const { signal } = options;
  const native = options.workerProcess;
  const phaseMs: Record<string, number> = {};
  const timed = async <T>(phase: string, work: () => Promise<T>): Promise<T> => {
    const startedAt = performance.now();
    try { return await work(); } finally { phaseMs[phase] = (phaseMs[phase] ?? 0) + Math.round(performance.now() - startedAt); }
  };
  const workerProcess: WorkerProcessModule = {
    execute: request => native.execute({ ...request, args: basename(request.command) === "ffmpeg" ? renderFfmpegArgs(request.args) : request.args }),
    inspectMedia: native.inspectMedia.bind(native), withScratchDirectory: native.withScratchDirectory.bind(native),
  };
  const policy = CLIP_PREPARATION_POLICY;
  const config = { ...options.config, reframeSampleFps: policy.observations.sampleFps, reframeSceneThreshold: policy.observations.sceneThreshold,
    pipMotionThreshold: policy.observations.pipMotionThreshold, probeCommandTimeoutMs: policy.observations.probeTimeoutMs,
    reframePython: policy.observations.python, reframeModelPath: policy.observations.modelPath };
  signal.throwIfAborted();
  const probe = await timed("probe", () => workerProcess.inspectMedia({ sourcePath: options.sourcePath, signal, deadlineMs: config.probeCommandTimeoutMs }));
  if (JSON.stringify(sourceProbeSchema.parse(probe.sourceProbe)) !== JSON.stringify(sourceProbeSchema.parse(input.sourceProbe))) throw new Error("source_identity_mismatch");
  const window = previewWindowOf(input.window);
  if (window.durationSec <= 0) throw new Error("clip_preparation_window_invalid");
  const previewPath = join(options.work, "preview.mp4"), layoutPath = join(options.work, "layout.json");
  const geometry = resolveDisplayGeometry(probe);
  const expected = clipPreviewOutputExpectation(probe, window, policy.preview.maxHeight);
  const shared = { sourcePath: options.sourcePath, outputPath: previewPath, windowStartSec: window.startSec, windowDurationSec: window.durationSec, ...policy.preview };
  const gridRate = probe.hasVideo ? probe.videoClock?.constantRate : null;
  const gridSeekSec = gridRate ? await timed("gridSeek", () => resolveSourceFrameGridSeek({ workerProcess, sourcePath: options.sourcePath, seekSec: window.startSec, rate: gridRate, signal,
    deadlineMs: config.probeCommandTimeoutMs, openArgs: HTTP_SOURCE_ARGS })) : 0;
  const args = probe.hasVideo ? buildClipPreviewArgs({ ...shared, hasAudio: probe.hasAudio, frameRate: expected.frameRate, variableClock: Boolean(gridRate), gridSeekSec,
    ...(geometry.anamorphic ? { squarePixelAspect: geometry.width / geometry.height } : {}) })
    : buildAudiogramPreviewArgs({ ...shared, highlightColor: input.audiogramColor });
  const deadlineMs = renderEncodeDeadlineMs({ editedDurationSec: window.durationSec, sourceWidth: probe.width, sourceHeight: probe.height, hdr: hdrColorOf(probe) !== null }, config);
  await timed("preview", () => encodeAndValidateClipPreview({ workerProcess, signal, args, outputPath: previewPath, expected, deadlineMs }));
  const extractPeaks = async (): Promise<string | null> => {
    if (!probe.hasAudio) return null;
    try {
      const peaks = await timed("peaks", () => generateClipPreviewPeaks({ workerProcess, signal, proxyFilePath: previewPath,
        windowStartSec: window.startSec, windowDurationSec: window.durationSec, settings: policy.peaks }));
      const path = join(options.work, "preview.peaks.json");
      await writeFile(path, JSON.stringify(peaks));
      return path;
    } catch (error) {
      signal.throwIfAborted();
      if (executorProcessFailure(error)) throw error;
      return null;
    }
  };
  const sourceIdentity = compositionAssetRef("source", input.projectId);
  const detectors = options.detectors ?? createLayoutEvidenceDetectors({ workerProcess, config, signal });
  const [peaksPath, layout] = await Promise.all([
    extractPeaks(),
    !probe.hasVideo ? Promise.resolve(null) : analyzeLayoutEvidence({
      source: { identity: sourceIdentity, width: geometry.width || 1, height: geometry.height || 1 },
      // Speech shares cover the whole analysed range: the source transcript, not the clip's caption slice.
      clip: { id: input.clipId, utterances: input.speech },
      range: { startSec: window.startSec, endSec: window.endSec },
      segment: { path: previewPath, durationSec: window.durationSec },
      sceneSource: { path: options.sourcePath, ...(probe.videoClock?.constantRate ? { frameRate: probe.videoClock.constantRate } : {}) },
      pipMotionThreshold: config.pipMotionThreshold, signal, now: Date.now,
    }, {
      detectMultiFacePath: (request: LayoutDetectionInput) => timed("multiFaces", () => detectors.detectMultiFacePath(request)),
      detectPipPath: (request: LayoutDetectionInput) => timed("pip", () => detectors.detectPipPath(request)),
      detectSceneCuts: (request: LayoutDetectionInput) => timed("sceneCuts", () => detectors.detectSceneCuts(request)),
    }),
  ]);
  const result: ClipPreparationResult = {
    version: 1, preparationId: input.preparationId, bindingHash: input.bindingHash,
    preview: { artifactId: options.previewArtifactId, startSec: window.startSec, durationSec: window.durationSec },
    peaks: peaksPath ? { state: "ready", artifactId: options.peaksArtifactId } : { state: "unavailable", reason: probe.hasAudio ? "peaks_unavailable" : "no_audio" },
    layout,
  };
  const encoded = await encodeClipPreparationResult(result);
  await writeFile(layoutPath, encoded.bytes);
  return { previewPath, peaksPath, layoutPath, result: encoded.result, phaseMs };
}
