import { describe, expect, test } from "bun:test";
import type { WorkflowStageUpdatedEvent } from "@narriflow/validators";
import { deriveProcessingProgress, type ProcessingPipelineInput } from "./processing-progress";

const RUN = "11111111-1111-4111-8111-111111111111";
const stage = (status: string | null, errorCode: string | null = null) => ({ status, progress: 0, errorCode }) as ProcessingPipelineInput["detect"];
const pipeline = (overrides: Partial<ProcessingPipelineInput> = {}): ProcessingPipelineInput => ({
  ingestStatus: "ready",
  ingestErrorCode: null,
  transcribe: stage("completed"),
  detect: stage("waiting"),
  render: stage(null),
  mode: "clip",
  sourceSeconds: 600,
  ...overrides,
});
const run = (stageId: string, status: string) => ({ workflowRunId: RUN, stage: stageId, status, progress: 0, createdAt: "2026-12-21T10:00:00.000Z", updatedAt: "2026-12-21T10:00:00.000Z" });
const derive = (input: ProcessingPipelineInput, latestByStage: Record<string, WorkflowStageUpdatedEvent> = {}, activeRun = run("moment_detection", "waiting")) =>
  deriveProcessingProgress({ pipeline: input, lastSeq: 10, activeRun, projectCreatedAt: "2026-12-21T09:59:00.000Z", ingestJob: null, latestByStage, records: {} });

describe("the processing progress model", () => {
  test("a captioned video prepares the video instead of finding moments", () => {
    expect(derive(pipeline()).current.label).toBe("Finding the best moments");
    const captioned = derive(pipeline({ mode: "caption_only" }));
    expect(captioned.current.label).toBe("Preparing your video");
    expect(captioned.nodes.find((node) => node.id === "detect")?.label).toBe("Prepare your video");
  });

  test("any failed step stops the run, a failed render included", () => {
    const failed = derive(pipeline({ detect: stage("completed"), render: stage("failed", "render_failed") }), {}, run("clip_rendering", "failed"));
    expect(failed.stopped).toBe(true);
    expect(failed.current.node?.id).toBe("render");
    expect(derive(pipeline()).stopped).toBe(false);
  });

  test("a live failure newer than the snapshot stops the run before the refetch", () => {
    const live = { event: "workflow.stage.updated", projectId: "p", workflowRunId: RUN, seq: 11, stage: "moment_detection", status: "failed", progress: 100, errorCode: "detection_failed", emittedAt: "2026-12-21T10:01:00.000Z" } as WorkflowStageUpdatedEvent;
    expect(derive(pipeline(), { moment_detection: live }).stopped).toBe(true);
  });

  test("complete only once every stage is done", () => {
    expect(derive(pipeline({ detect: stage("completed"), render: stage("completed") }), {}, run("clip_rendering", "completed")).complete).toBe(true);
    expect(derive(pipeline()).complete).toBe(false);
  });
});
