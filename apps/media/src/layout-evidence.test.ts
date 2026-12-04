import { describe, expect, test } from "bun:test";
import { WorkflowFailure } from "@narriflow/services/workflow-attempt-contract";
import { isClipLayoutEvidenceFailure, type ClipLayoutEvidence } from "@narriflow/validators";
import {
  analyzeLayoutEvidence,
  LAYOUT_EVIDENCE_ATTEMPTS,
  type AnalyzeLayoutEvidenceInput,
  type LayoutDetectionInput,
  type LayoutEvidenceDetectors,
} from "./layout-evidence";
import { WorkerProcessFailure } from "./worker-process";

const face = (cx: number) => ({ cx, cy: 0.35, w: 0.1, h: 0.2, score: 0.95 });
const twoShot = Array.from({ length: 40 }, (_, i) => ({ t: i * 0.25, faces: [face(0.3), face(0.7)] }));

function input(overrides: Partial<AnalyzeLayoutEvidenceInput> = {}): AnalyzeLayoutEvidenceInput {
  return {
    source: { identity: "source:project-1", width: 1920, height: 1080 },
    clip: { id: "clip-1", startSec: 10, endSec: 20, deletedRanges: [], utterances: [] },
    segment: { path: "proxy.mp4", startSec: 4, durationSec: 10 },
    sceneSource: { path: "original.mp4", startSec: 10 },
    pipMotionThreshold: 0.12,
    signal: new AbortController().signal,
    now: () => 1_700_000_000_000,
    delay: async () => {},
    ...overrides,
  };
}

function detectors(overrides: Partial<LayoutEvidenceDetectors> = {}) {
  const requests: Record<string, LayoutDetectionInput[]> = { faces: [], pip: [], cuts: [] };
  const value: LayoutEvidenceDetectors = {
    detectMultiFacePath: async (request) => { requests.faces!.push(request); return { samples: twoShot }; },
    detectPipPath: async (request) => { requests.pip!.push(request); return { movingPxFrac: 0.8, insufficientSamples: false, candidates: [] }; },
    detectSceneCuts: async (request) => { requests.cuts!.push(request); return [5]; },
    ...overrides,
  };
  return { value, requests };
}

function evidence(outcome: Awaited<ReturnType<typeof analyzeLayoutEvidence>>): ClipLayoutEvidence {
  if (isClipLayoutEvidenceFailure(outcome)) throw new Error(`expected evidence, got ${outcome.reason}`);
  return outcome;
}

describe("analyzeLayoutEvidence", () => {
  test("builds the envelope from one pass of the three detectors", async () => {
    const d = detectors();
    const result = evidence(await analyzeLayoutEvidence(input(), d.value));
    expect(result).toMatchObject({
      version: 1, engine: "scene-evidence-v1", sourceIdentity: "source:project-1",
      analyzedAtISO: "2023-11-14T22:13:20.000Z", clipStartSec: 10, clipEndSec: 20,
      editedDurationSec: 10, sourceWidth: 1920, sourceHeight: 1080, contentMotion: "moving", facecam: null,
    });
    expect(result.scenes.map((scene) => [scene.startSec, scene.endSec, scene.subjects.length])).toEqual([[0, 5, 2], [5, 10, 2]]);
    // Faces and PiP read the proxy segment; cuts read the original's clock.
    expect(d.requests.faces).toEqual([{ sourcePath: "proxy.mp4", startSec: 4, durationSec: 10, logContext: { clipId: "clip-1" } }]);
    expect(d.requests.pip).toEqual(d.requests.faces);
    expect(d.requests.cuts).toEqual([{ sourcePath: "original.mp4", startSec: 10, durationSec: 10, logContext: { clipId: "clip-1" } }]);
  });

  test("records the original source dimensions whatever frame the detector analysed", async () => {
    for (const [width, height] of [[640, 338], [1080, 1080], [1080, 1920]] as const) {
      const result = evidence(await analyzeLayoutEvidence(input({ source: { identity: "source:zoom", width, height } }), detectors().value));
      expect([result.sourceWidth, result.sourceHeight]).toEqual([width, height]);
    }
  });

  test("remaps faces and cuts onto the edited timeline", async () => {
    const result = evidence(await analyzeLayoutEvidence(
      input({ clip: { id: "clip-1", startSec: 10, endSec: 20, deletedRanges: [{ startSec: 12, endSec: 14 }], utterances: [] } }),
      detectors().value,
    ));
    expect(result.editedDurationSec).toBe(8);
    expect(result.deletedRanges).toEqual([{ startSec: 12, endSec: 14 }]);
    // The join at edited 2 and the source cut at 15 (edited 3) both start scenes.
    expect(result.scenes.map((scene) => scene.startSec)).toEqual([0, 2, 3]);
  });

  test("detection that cannot speak for the clip is detection_unavailable", async () => {
    const result = await analyzeLayoutEvidence(input(), detectors({ detectMultiFacePath: async () => ({ samples: [] }) }).value);
    expect(result).toEqual({
      version: 1, engine: "scene-evidence-v1", sourceIdentity: "source:project-1",
      analyzedAtISO: "2023-11-14T22:13:20.000Z", state: "failed", reason: "detection_unavailable",
    });
    const nothing = await analyzeLayoutEvidence(input(), detectors({ detectMultiFacePath: async () => null }).value);
    expect(nothing).toMatchObject({ state: "failed", reason: "detection_unavailable" });
  });

  test("a transient detector failure retries with backoff, then succeeds", async () => {
    let calls = 0;
    const waits: number[] = [];
    const result = await analyzeLayoutEvidence(
      input({ delay: async (ms) => { waits.push(ms); } }),
      detectors({ detectPipPath: async () => {
        calls += 1;
        if (calls === 1) throw new WorkflowFailure("worker_command_timeout", "retryable", "timeout");
        return { movingPxFrac: 0.8, insufficientSamples: false, candidates: [] };
      } }).value,
    );
    expect(evidence(result).scenes.length).toBeGreaterThan(0);
    expect(calls).toBe(2);
    expect(waits).toEqual([1000]);
  });

  test("transient failures on every attempt record analysis_unavailable", async () => {
    let calls = 0;
    const result = await analyzeLayoutEvidence(input(), detectors({ detectSceneCuts: async () => {
      calls += 1;
      throw new WorkflowFailure("analysis_input_unavailable", "retryable", "unreadable");
    } }).value);
    expect(result).toMatchObject({ state: "failed", reason: "analysis_unavailable" });
    expect(calls).toBe(LAYOUT_EVIDENCE_ATTEMPTS);
  });

  test("configuration and permanent source failures settle the preparation", async () => {
    for (const failure of [
      new WorkerProcessFailure("worker_command_unavailable", "retryable", "missing", "", null, { failureScope: "configuration" }),
      new WorkflowFailure("source_media_invalid", "permanent", "invalid"),
    ]) {
      let calls = 0;
      await expect(analyzeLayoutEvidence(input(), detectors({ detectMultiFacePath: async () => { calls += 1; throw failure; } }).value)).rejects.toBe(failure);
      expect(calls).toBe(1);
    }
  });

  test("a segment that does not cover the clip window is retryable input loss", async () => {
    await expect(analyzeLayoutEvidence(input({ segment: { path: "proxy.mp4", startSec: 4, durationSec: 8 } }), detectors().value))
      .rejects.toMatchObject({ code: "analysis_input_unavailable", disposition: "retryable" });
  });

  test("cancellation stops before publishing", async () => {
    const controller = new AbortController();
    const reason = new Error("claim lost");
    await expect(analyzeLayoutEvidence(input({ signal: controller.signal }), detectors({ detectSceneCuts: async () => { controller.abort(reason); return []; } }).value)).rejects.toBe(reason);
  });
});
