import {
  clipLayoutEvidenceFailureSchema,
  clipLayoutEvidenceSchema,
  LAYOUT_EVIDENCE_ENGINE,
  LAYOUT_EVIDENCE_VERSION,
  type ClipLayoutEvidenceFailure,
  type ClipLayoutEvidenceOutcome,
  type TranscriptUtterance,
} from "@narriflow/validators";
import { WorkflowFailure } from "@narriflow/services/workflow-attempt-contract";
import { setTimeout as delay } from "node:timers/promises";
import { WorkerProcessFailure } from "./worker-process";
import { speechWordsFromUtterances } from "./tasks/layout-engine";
import { buildSceneEvidence, type ScenePipDetection } from "./tasks/scene-evidence";
import type { MultiFaceSample } from "./tasks/two-up";

export interface LayoutDetectionInput {
  sourcePath: string;
  startSec: number;
  durationSec: number;
  /** Scene cuts only: the constant rate a variable-rate source is normalized to. The detector reads it on the source frame grid. */
  frameRate?: { numerator: number; denominator: number };
  logContext?: Record<string, unknown>;
}

export type PipDetectionResult = ScenePipDetection;

/** The three detectors scene evidence reads. Null = the detector saw nothing usable. */
export interface LayoutEvidenceDetectors {
  detectMultiFacePath(input: LayoutDetectionInput): Promise<{ samples: MultiFaceSample[] } | null>;
  detectPipPath(input: LayoutDetectionInput): Promise<PipDetectionResult | null>;
  detectSceneCuts(input: LayoutDetectionInput): Promise<number[]>;
}

/** Detector coordinates are normalized against the analysed frame; the
 * envelope records the original source's dimensions. */
export interface AnalyzeLayoutEvidenceInput {
  source: { identity: string; width: number; height: number };
  /** `utterances` are source transcript utterances covering `range`, never the caption slice. */
  clip: { id: string; utterances: TranscriptUtterance[] };
  /** The analysed source range: the preview proxy's padded window. Never the clip's trim or cuts. */
  range: { startSec: number; endSec: number };
  /** Local media covering the whole range from its first frame: faces and PiP are read from it. */
  segment: { path: string; durationSec: number };
  /** Camera cuts use the original video clock, never a retimed proxy. A variable-rate source carries its constant rate: cuts are read on the same frame grid the renderer uses. */
  sceneSource: { path: string; frameRate?: { numerator: number; denominator: number } };
  pipMotionThreshold: number;
  signal: AbortSignal;
  now(): number;
  /** Test seam for the retry backoff. */
  delay?(ms: number, signal: AbortSignal): Promise<void>;
}

/** Detection attempts before a transient failure is recorded as `analysis_unavailable`. */
export const LAYOUT_EVIDENCE_ATTEMPTS = 3;

/**
 * Runs the multi-face, PiP and scene-cut detectors over one source range and
 * returns the `Clip.layoutEvidence` envelope in source seconds, or a typed
 * failure the plan degrades from (one Fill scene with a `layout_<reason>`
 * notice). The result depends on the source, the range and the engine only,
 * so two clips differing only in trim or cuts get the same envelope.
 *
 * Detection that cannot speak for the clip gives `detection_unavailable`.
 * Transient detector failures retry with a short backoff, then give
 * `analysis_unavailable`. Executor configuration failures and permanent
 * source failures throw, so the preparation settles them.
 */
export async function analyzeLayoutEvidence(
  input: AnalyzeLayoutEvidenceInput,
  detectors: LayoutEvidenceDetectors,
): Promise<ClipLayoutEvidenceOutcome> {
  const { source, clip, signal } = input;
  signal.throwIfAborted();
  if (!Number.isInteger(source.width) || source.width <= 0 || !Number.isInteger(source.height) || source.height <= 0) {
    throw new Error("layout evidence requires original source dimensions");
  }
  const rangeDurationSec = input.range.endSec - input.range.startSec;
  if (!(rangeDurationSec > 0)) throw new Error("layout evidence range is empty");
  if (input.segment.durationSec + 0.05 < rangeDurationSec) {
    throw new WorkflowFailure("analysis_input_unavailable", "retryable", "Layout analysis segment does not cover the analysed range");
  }
  const identity = {
    version: LAYOUT_EVIDENCE_VERSION,
    engine: LAYOUT_EVIDENCE_ENGINE,
    sourceIdentity: source.identity,
  };
  const failure = (reason: ClipLayoutEvidenceFailure["reason"]): ClipLayoutEvidenceFailure =>
    clipLayoutEvidenceFailureSchema.parse({
      ...identity,
      analyzedAtISO: new Date(input.now()).toISOString(),
      state: "failed",
      reason,
    });

  const detected = await detectWithRetries(input, detectors, rangeDurationSec);
  if (!detected) return failure("analysis_unavailable");
  const evidence = buildSceneEvidence({
    samples: detected.faces?.samples ?? [],
    sceneCuts: [...new Set(detected.sceneCuts)].sort((a, b) => a - b),
    words: speechWordsFromUtterances(clip.utterances, input.range.startSec, input.range.endSec),
    durationSec: rangeDurationSec,
    originSec: input.range.startSec,
    pip: detected.pip,
    pipMotionThreshold: input.pipMotionThreshold,
  });
  if (!evidence) return failure("detection_unavailable");
  return clipLayoutEvidenceSchema.parse({
    ...identity,
    analyzedAtISO: new Date(input.now()).toISOString(),
    rangeStartSec: input.range.startSec,
    rangeEndSec: input.range.endSec,
    sourceWidth: source.width,
    sourceHeight: source.height,
    ...evidence,
  });
}

type Detected = {
  faces: { samples: MultiFaceSample[] } | null;
  pip: PipDetectionResult | null;
  sceneCuts: number[];
};

/** Null once every attempt failed transiently. */
async function detectWithRetries(
  input: AnalyzeLayoutEvidenceInput,
  detectors: LayoutEvidenceDetectors,
  rangeDurationSec: number,
): Promise<Detected | null> {
  const { signal } = input;
  const window = { startSec: 0, durationSec: rangeDurationSec, logContext: { clipId: input.clip.id } };
  for (let attempt = 1; attempt <= LAYOUT_EVIDENCE_ATTEMPTS; attempt++) {
    signal.throwIfAborted();
    // Drain every detector before retrying, including ones ignoring abort.
    const [faces, pip, sceneCuts] = await Promise.allSettled([
      detectors.detectMultiFacePath({ sourcePath: input.segment.path, ...window }),
      detectors.detectPipPath({ sourcePath: input.segment.path, ...window }),
      detectors.detectSceneCuts({ sourcePath: input.sceneSource.path, ...window, startSec: input.range.startSec, ...(input.sceneSource.frameRate ? { frameRate: input.sceneSource.frameRate } : {}) }),
    ]);
    signal.throwIfAborted();
    if (faces.status === "fulfilled" && pip.status === "fulfilled" && sceneCuts.status === "fulfilled") {
      return { faces: faces.value, pip: pip.value, sceneCuts: sceneCuts.value };
    }
    for (const result of [faces, pip, sceneCuts]) {
      if (result.status === "rejected" && settlesPreparation(result.reason)) throw result.reason;
    }
    if (attempt < LAYOUT_EVIDENCE_ATTEMPTS) {
      const ms = attempt * 1000;
      if (input.delay) await input.delay(ms, signal);
      else await delay(ms, undefined, { signal });
    }
  }
  return null;
}

/** Startup/configuration and permanent source failures keep their identity. */
function settlesPreparation(error: unknown): boolean {
  return (
    (error instanceof WorkerProcessFailure && Boolean(error.failureScope)) ||
    (error instanceof WorkflowFailure && error.disposition === "permanent")
  );
}
