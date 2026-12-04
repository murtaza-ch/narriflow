import {
  clipLayoutEvidenceFailureSchema,
  clipLayoutEvidenceSchema,
  LAYOUT_EVIDENCE_ENGINE,
  LAYOUT_EVIDENCE_VERSION,
  type ClipLayoutEvidenceFailure,
  type ClipLayoutEvidenceOutcome,
  type SourceRange,
  type TranscriptUtterance,
} from "@narriflow/validators";
import { WorkflowFailure } from "@narriflow/services/workflow-attempt-contract";
import { setTimeout as delay } from "node:timers/promises";
import { WorkerProcessFailure } from "./worker-process";
import { buildClipCutPlan, type ClipCutPlan } from "./tasks/cut-plan";
import { speechWordsFromUtterances } from "./tasks/layout-engine";
import { buildSceneEvidence, type ScenePipDetection } from "./tasks/scene-evidence";
import { remapMultiFaceSamplesForCutPlan, type MultiFaceSample } from "./tasks/two-up";

export interface LayoutDetectionInput {
  sourcePath: string;
  startSec: number;
  durationSec: number;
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
  clip: {
    id: string;
    startSec: number;
    endSec: number;
    deletedRanges: SourceRange[];
    utterances: TranscriptUtterance[];
  };
  /** Local media covering the whole uncut clip window: faces and PiP are read from it. */
  segment: { path: string; startSec: number; durationSec: number };
  /** Camera cuts use the original video clock, never a retimed proxy. */
  sceneSource: { path: string; startSec: number };
  pipMotionThreshold: number;
  signal: AbortSignal;
  now(): number;
  /** Test seam for the retry backoff. */
  delay?(ms: number, signal: AbortSignal): Promise<void>;
}

/** Detection attempts before a transient failure is recorded as `analysis_unavailable`. */
export const LAYOUT_EVIDENCE_ATTEMPTS = 3;

/**
 * Runs the multi-face, PiP and scene-cut detectors over one clip window and
 * returns the `Clip.layoutEvidence` envelope, or a typed failure the plan
 * degrades from (one Fill scene with a `layout_<reason>` notice).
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
  const cutPlan = buildClipCutPlan(clip.deletedRanges, { startSec: clip.startSec, endSec: clip.endSec });
  const rawDurationSec = clip.endSec - clip.startSec;
  const editedDurationSec = cutPlan.isUncut ? rawDurationSec : cutPlan.editedDurationSec;
  if (cutPlan.isEmpty || editedDurationSec <= 0) throw new Error("clip has no renderable duration");
  if (input.segment.durationSec + 0.05 < rawDurationSec) {
    throw new WorkflowFailure("analysis_input_unavailable", "retryable", "Layout analysis segment does not cover the clip window");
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

  const detected = await detectWithRetries(input, detectors, rawDurationSec);
  if (!detected) return failure("analysis_unavailable");
  const evidence = buildSceneEvidence({
    samples: remapMultiFaceSamplesForCutPlan(detected.faces?.samples ?? [], cutPlan, clip.startSec),
    sceneCuts: remapSceneCutsForCutPlan(detected.sceneCuts, cutPlan, clip.startSec),
    words: speechWordsFromUtterances(clip.utterances, cutPlan, clip.startSec, clip.endSec),
    durationSec: editedDurationSec,
    pip: detected.pip,
    pipMotionThreshold: input.pipMotionThreshold,
  });
  if (!evidence) return failure("detection_unavailable");
  return clipLayoutEvidenceSchema.parse({
    ...identity,
    analyzedAtISO: new Date(input.now()).toISOString(),
    clipStartSec: clip.startSec,
    clipEndSec: clip.endSec,
    deletedRanges: clip.deletedRanges,
    editedDurationSec,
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
  rawDurationSec: number,
): Promise<Detected | null> {
  const { signal } = input;
  const window = { startSec: input.segment.startSec, durationSec: rawDurationSec, logContext: { clipId: input.clip.id } };
  for (let attempt = 1; attempt <= LAYOUT_EVIDENCE_ATTEMPTS; attempt++) {
    signal.throwIfAborted();
    // Drain every detector before retrying, including ones ignoring abort.
    const [faces, pip, sceneCuts] = await Promise.allSettled([
      detectors.detectMultiFacePath({ sourcePath: input.segment.path, ...window }),
      detectors.detectPipPath({ sourcePath: input.segment.path, ...window }),
      detectors.detectSceneCuts({ sourcePath: input.sceneSource.path, ...window, startSec: input.sceneSource.startSec }),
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

/** Source scene cuts (seconds from the clip start) on the edited timeline, plus every cut join. */
function remapSceneCutsForCutPlan(cuts: number[], cutPlan: ClipCutPlan, clipStartSec: number): number[] {
  if (cutPlan.isUncut) {
    return [...new Set(cuts)].sort((a, b) => a - b);
  }
  const out: number[] = [];
  for (const cut of cuts) {
    const sourceSec = clipStartSec + cut;
    const segment = cutPlan.segments.find(
      (s) => sourceSec >= s.sourceStartSec && sourceSec <= s.sourceEndSec,
    );
    if (!segment) continue;
    // Word/editor timing rounds to milliseconds. Camera boundaries must keep
    // their original frame precision within each retained source interval.
    out.push(segment.editedStartSec + sourceSec - segment.sourceStartSec);
  }
  for (const segment of cutPlan.segments.slice(1)) {
    out.push(segment.editedStartSec);
  }
  return [...new Set(out.map((t) => Math.round(t * 1_000_000) / 1_000_000))].sort(
    (a, b) => a - b,
  );
}
