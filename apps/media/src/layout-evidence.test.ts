import { describe, expect, test } from "bun:test";
import { chooseSceneLayout } from "@narriflow/composition-plan";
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
const twoShot = Array.from({ length: 72 }, (_, i) => ({ t: i * 0.25, faces: [face(0.3), face(0.7)] }));

function input(overrides: Partial<AnalyzeLayoutEvidenceInput> = {}): AnalyzeLayoutEvidenceInput {
  return {
    source: { identity: "source:project-1", width: 1920, height: 1080 },
    clip: { id: "clip-1", utterances: [] },
    // The clip plays source 10..20; the preview proxy pads it by 4 s each side.
    range: { startSec: 6, endSec: 24 },
    segment: { path: "proxy.mp4", durationSec: 18 },
    sceneSource: { path: "original.mp4" },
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
    detectSceneCuts: async (request) => { requests.cuts!.push(request); return [9]; },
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
      version: 2, engine: "scene-evidence-v2", sourceIdentity: "source:project-1",
      analyzedAtISO: "2023-11-14T22:13:20.000Z", rangeStartSec: 6, rangeEndSec: 24,
      sourceWidth: 1920, sourceHeight: 1080, contentMotion: "moving", facecam: null,
    });
    // Scenes are absolute source seconds over the whole padded range.
    expect(result.scenes.map((scene) => [scene.startSec, scene.endSec, scene.subjects.length])).toEqual([[6, 15, 2], [15, 24, 2]]);
    // Faces and PiP read the whole proxy; cuts read the original's clock from the range start.
    expect(d.requests.faces).toEqual([{ sourcePath: "proxy.mp4", startSec: 0, durationSec: 18, logContext: { clipId: "clip-1" } }]);
    expect(d.requests.pip).toEqual(d.requests.faces);
    expect(d.requests.cuts).toEqual([{ sourcePath: "original.mp4", startSec: 6, durationSec: 18, logContext: { clipId: "clip-1" } }]);
  });

  test("records the original source dimensions whatever frame the detector analysed", async () => {
    for (const [width, height] of [[640, 338], [1080, 1080], [1080, 1920]] as const) {
      const result = evidence(await analyzeLayoutEvidence(input({ source: { identity: "source:zoom", width, height } }), detectors().value));
      expect([result.sourceWidth, result.sourceHeight]).toEqual([width, height]);
    }
  });

  test("the clip's cuts and trim never change the envelope", async () => {
    // Only the range is an input: a clip with deleted ranges or another trim inside it analyses identically.
    const whole = await analyzeLayoutEvidence(input(), detectors().value);
    const again = await analyzeLayoutEvidence(input({ clip: { id: "clip-1", utterances: [] } }), detectors().value);
    expect(again).toEqual(whole);
    expect(Object.keys(input().clip).sort()).toEqual(["id", "utterances"]);
  });

  test("speech maps onto the range, not the clip's cuts", async () => {
    const utterance = {
      speakerLabel: "A", startSec: 12, endSec: 14, text: "hi",
      words: [{ text: "hi", startSec: 12, endSec: 14, confidence: 1 }],
    };
    const result = evidence(await analyzeLayoutEvidence(
      input({ clip: { id: "clip-1", utterances: [utterance as never] } }),
      detectors().value,
    ));
    expect(result.scenes[0]!.subjects.map((subject) => subject.speechShare)).toEqual([null, null]);
  });

  test("speech dominance covers the whole analysed shot, padding included", async () => {
    // One two-person shot spans the padded range 6..24. The larger left person speaks 10..20 (the clip);
    // the right person speaks in both paddings, 6..10 and 20..24.
    const person = (cx: number, h: number, active: boolean) => ({ cx, cy: 0.4, w: h * 0.75, h, score: 0.99, m: active ? 0.08 : 0.02, fm: 0.03 });
    const samples = Array.from({ length: 72 }, (_, index) => {
      const t = index / 4;
      const leftTalking = t >= 4 && t < 14;
      return { t, faces: [person(0.3, 0.3, leftTalking), person(0.75, 0.15, !leftTalking)] };
    });
    const said = (speakerLabel: string, index: number, startSec: number, endSec: number) => ({
      index, speaker: index, speakerLabel, startSec, endSec, text: "w", confidence: 1,
      words: [{ word: "w", startSec, endSec, confidence: 1 }],
    });
    const clipOnly = [said("A", 1, 10, 20)];
    const wholeRange = [said("B", 0, 6, 10), said("A", 1, 10, 20), said("B", 2, 20, 24)];
    const detect = detectors({ detectMultiFacePath: async () => ({ samples }), detectPipPath: async () => null, detectSceneCuts: async () => [] }).value;
    const layoutFor = async (utterances: typeof wholeRange) => {
      const result = evidence(await analyzeLayoutEvidence(input({ clip: { id: "clip-1", utterances: utterances as never } }), detect));
      const scene = result.scenes[0]!;
      return { shares: scene.subjects.map((subject) => subject.speechShare), layout: chooseSceneLayout(scene, result, ["fill", "fit", "split"], "9:16") };
    };
    // The clip's own slice would make the left person the only speaker and choose Fill.
    expect(await layoutFor(clipOnly)).toEqual({ shares: [1, 0], layout: "fill" });
    // Both speakers count over the analysed range, so the shot is a conversation.
    const whole = await layoutFor(wholeRange);
    expect(whole.shares[0]).toBeCloseTo(10 / 18, 6);
    expect(whole.shares[1]).toBeCloseTo(8 / 18, 6);
    expect(whole.layout).toBe("split");
    // A clip that later extends into the padding sees the same envelope: speech is range input, not clip input.
    expect(await layoutFor(wholeRange)).toEqual(whole);
  });

  test("detection that cannot speak for the clip is detection_unavailable", async () => {
    const result = await analyzeLayoutEvidence(input(), detectors({ detectMultiFacePath: async () => ({ samples: [] }) }).value);
    expect(result).toEqual({
      version: 2, engine: "scene-evidence-v2", sourceIdentity: "source:project-1",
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

  test("a segment that does not cover the analysed range is retryable input loss", async () => {
    await expect(analyzeLayoutEvidence(input({ segment: { path: "proxy.mp4", durationSec: 14 } }), detectors().value))
      .rejects.toMatchObject({ code: "analysis_input_unavailable", disposition: "retryable" });
  });

  test("cancellation stops before publishing", async () => {
    const controller = new AbortController();
    const reason = new Error("claim lost");
    await expect(analyzeLayoutEvidence(input({ signal: controller.signal }), detectors({ detectSceneCuts: async () => { controller.abort(reason); return []; } }).value)).rejects.toBe(reason);
  });
});
