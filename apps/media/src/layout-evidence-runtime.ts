import { fileURLToPath } from "node:url";
import { CLIP_PREPARATION_POLICY } from "@narriflow/services/clip-preparation-policy";
import { WorkflowFailure } from "@narriflow/services/workflow-attempt-contract";
import type { LayoutDetectionInput, LayoutEvidenceDetectors, PipDetectionResult } from "./layout-evidence";
import type { RenderConfig } from "./render-config";
import { resolveSourceFrameGridSeek, sourceFrameGridFilter, sourceFrameGridInputArgs } from "./source-frame-grid";
import { WorkerProcessFailure, type WorkerProcessModule } from "./worker-process";
import { parseSceneScores, sceneCutTimes } from "./tasks/scene-cuts";
import type { MultiFaceSample } from "./tasks/two-up";

/** Every frame's score is about 75 bytes: the worker's 64 MiB cap holds hours of 60 fps footage. */
const SCENE_SCORE_MAX_STDOUT_BYTES = 64 * 1024 * 1024;

/** Process failures stay typed. Empty detector output alone means no content. */
export function createLayoutEvidenceDetectors(input: {
  workerProcess: WorkerProcessModule;
  config: Readonly<RenderConfig>;
  signal: AbortSignal;
  rethrowControl?: (error: unknown) => void;
}): LayoutEvidenceDetectors {
  const { workerProcess, config, signal } = input;
  const execute = async (command: string, args: string[], detector = false, maxStdoutBytes?: number) => {
    signal.throwIfAborted();
    try {
      const result = await workerProcess.execute({
        command, args, signal, deadlineMs: config.probeCommandTimeoutMs, captureStdout: true, ...(maxStdoutBytes ? { maxStdoutBytes } : {}),
        // Python helpers reserve these exits for usage, dependencies, unreadable
        // media and model initialization. Preserve configuration vs IO failure.
        ...(detector ? { acceptableExitCodes: [0, 2, 3, 4, 5] } : {}),
      });
      signal.throwIfAborted();
      if (detector && [2, 3, 5].includes(result.exitCode)) throw new WorkerProcessFailure("worker_command_unavailable", "retryable", "Layout detector configuration unavailable", "", result.exitCode, { executableClass: "python", failureScope: "configuration" });
      if (result.exitCode !== 0) throw new WorkflowFailure("analysis_input_unavailable", "retryable", "Layout detector could not read its input");
      return result.stdout.toString("utf8");
    } catch (error) {
      signal.throwIfAborted(); input.rethrowControl?.(error); throw error;
    }
  };
  const invalid = (): never => { throw new WorkflowFailure("analysis_output_invalid", "retryable", "Layout detector returned malformed output"); };
  const parse = (out: string): Record<string, unknown> => {
    let value: unknown;
    try { value = JSON.parse(out); } catch { return invalid(); }
    if (!value || typeof value !== "object" || Array.isArray(value)) return invalid();
    const parsed = value as Record<string, unknown>;
    if (parsed.error) {
      if (typeof parsed.error === "string" && /usage:|import failed:|detector init failed:/.test(parsed.error)) throw new WorkerProcessFailure("worker_command_unavailable", "retryable", "Layout detector configuration unavailable", "", null, { executableClass: "python", failureScope: "configuration" });
      throw new WorkflowFailure("analysis_input_unavailable", "retryable", "Layout detector could not read its input");
    }
    return parsed;
  };
  const number = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
  const unit = (value: unknown): value is number => number(value) && value >= 0 && value <= 1;
  const object = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
  const run = async (name: string, params: LayoutDetectionInput) => {
    const script = fileURLToPath(new URL(`../python/detectors/${name}`, import.meta.url));
    return parse(await execute(config.reframePython, [script, params.sourcePath, String(params.startSec), String(params.durationSec), ...(name === "reframe_detect.py" ? [String(config.reframeSampleFps), config.reframeModelPath, "--multi"] : [])], true));
  };
  const detectMultiFacePath = async (params: LayoutDetectionInput): Promise<{ samples: MultiFaceSample[] }> => {
    const parsed = await run("reframe_detect.py", params);
    if (!Array.isArray(parsed.samples)) return invalid();
    const samples = parsed.samples.map((sample: unknown): MultiFaceSample => {
      if (!object(sample) || !number(sample.t) || sample.faces !== undefined && !Array.isArray(sample.faces) || !Array.isArray(sample.seams)) return invalid();
      const faces = ((sample.faces ?? []) as unknown[]).map((face): MultiFaceSample["faces"][number] => {
        if (!object(face) || !number(face.cx) || !number(face.cy) || !number(face.w) || !number(face.h) || !number(face.score) || face.m != null && !number(face.m) || face.fm != null && !number(face.fm)) return invalid();
        return { cx: face.cx, cy: face.cy, w: face.w, h: face.h, score: face.score, ...(face.m !== undefined ? { m: face.m as number | null } : {}), ...(face.fm !== undefined ? { fm: face.fm as number | null } : {}) };
      });
      const seams = (sample.seams as unknown[]).map((seam): MultiFaceSample["seams"][number] => {
        if (!object(seam) || !unit(seam.x) || !unit(seam.h)) return invalid();
        return { x: seam.x, h: seam.h };
      });
      return { t: sample.t, faces, seams };
    });
    return { samples };
  };
  const detectPipPath = async (params: LayoutDetectionInput): Promise<PipDetectionResult> => {
    const parsed = await run("pip_detect.py", params);
    if (!Array.isArray(parsed.candidates) || parsed.movingPxFrac != null && !number(parsed.movingPxFrac)) return invalid();
    const candidates = parsed.candidates.map((candidate: unknown): PipDetectionResult["candidates"][number] => {
      if (!object(candidate) || !number(candidate.x) || !number(candidate.y) || !number(candidate.w) || !number(candidate.h) || !number(candidate.areaFrac) || !number(candidate.fillFrac) || typeof candidate.cornerAdjacent !== "boolean" || !number(candidate.medianDiffMean)) return invalid();
      return { x: candidate.x, y: candidate.y, w: candidate.w, h: candidate.h, areaFrac: candidate.areaFrac, fillFrac: candidate.fillFrac, cornerAdjacent: candidate.cornerAdjacent, medianDiffMean: candidate.medianDiffMean };
    });
    return { movingPxFrac: parsed.movingPxFrac as number | null | undefined ?? null, insufficientSamples: Boolean(parsed.insufficientSamples), candidates };
  };
  /**
   * Camera boundaries in seconds from the requested start, on the source's
   * true frame clock. FFmpeg shifts every frame by exactly the seek, so
   * `startSec` plus a returned time is source time whatever the first decoded
   * frame's own timestamp is. Each boundary is the midpoint between the last
   * frame of the old shot and the first frame of the new one (`setpts` sees
   * the previous frame as `PREV_INPTS`), the tolerant point for any later seek.
   * Times come from the integer microsecond pts, not the six-digit pts_time.
   * A variable-rate source is first put on the one frame grid the renderer and
   * the preview proxy use (`sourceFrameGridFilter`), so "adjacent frames" are
   * adjacent grid slots and a boundary splits every consumer's frames alike.
   * FFmpeg prints every frame's scene score; a cut is a peak among its
   * neighbours (`sceneCutTimes`), not a score over a fixed bar.
   */
  const detectSceneCuts = async (params: LayoutDetectionInput): Promise<number[]> => {
    // A variable-rate source decodes from a keyframe whose first picture is at or
    // before the range's first slot (`resolveSourceFrameGridSeek`), so the frame
    // before a range that opens inside a gap survives, and its frames keep their
    // true timestamps (`sourceFrameGridInputArgs`). The input `-t` would count
    // from that keyframe, so `trim` ends the range instead; it also stops the read.
    const gridSeek = params.frameRate && params.startSec > 0
      ? await resolveSourceFrameGridSeek({ workerProcess, sourcePath: params.sourcePath, seekSec: params.startSec, rate: params.frameRate, signal, deadlineMs: config.probeCommandTimeoutMs })
      : 0;
    const grid = params.frameRate
      ? { input: sourceFrameGridInputArgs(gridSeek), bound: [] as string[],
          filter: `${sourceFrameGridFilter(params.frameRate, params.startSec)},trim=end=${params.durationSec},` }
      : { input: params.startSec > 0 ? ["-ss", String(params.startSec)] : [], bound: ["-t", String(params.durationSec)], filter: "" };
    const out = await execute("ffmpeg", [
      "-hide_banner", "-nostats", ...grid.input, ...grid.bound, "-i", params.sourcePath, "-vf",
      `${grid.filter}settb=AVTB,setpts='if(isnan(PREV_INPTS),PTS,(PTS+PREV_INPTS)/2)',scale=320:-2,select='gte(scene,0)',metadata=print:key=lavfi.scene_score:file=-`,
      "-an", "-f", "null", "-",
    ], false, SCENE_SCORE_MAX_STDOUT_BYTES);
    return sceneCutTimes(parseSceneScores(out), CLIP_PREPARATION_POLICY.observations.sceneCuts);
  };
  return { detectMultiFacePath, detectPipPath, detectSceneCuts };
}
