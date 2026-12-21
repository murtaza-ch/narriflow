import { describe, expect, test } from "bun:test";
import { PROGRESS_CHANGES_MAX, type ProgressChange, boundedProgressChanges, workflowStageUpdatedEventSchema } from "./workflow";

const uuid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
const render = (i: number): ProgressChange => ({ kind: "render", id: uuid(i), clipId: uuid(10_000 + i), aspectRatio: "9:16", status: "completed", completedAt: "2026-12-21T00:00:00.000Z" });

describe("the items one event names", () => {
  test("none is no list, and a list within the cap is kept", () => {
    expect(boundedProgressChanges([])).toBeUndefined();
    expect(boundedProgressChanges([render(1), render(2)])).toEqual([render(1), render(2)]);
  });

  test("a bulk change past the cap names the Project once instead", () => {
    const bulk = Array.from({ length: 500 }, (_, i) => render(i));
    expect(boundedProgressChanges(bulk)).toEqual([{ kind: "project" }]);
    expect(boundedProgressChanges(bulk.slice(0, PROGRESS_CHANGES_MAX))).toHaveLength(PROGRESS_CHANGES_MAX);
  });

  test("a Project marker covers the items beside it", () => {
    expect(boundedProgressChanges([render(1), { kind: "project" }])).toEqual([{ kind: "project" }]);
  });

  test("frames reject a list past the cap and any item carrying more than its state", () => {
    const base = { event: "workflow.stage.updated", projectId: uuid(1), workflowRunId: uuid(2), seq: 1, stage: "clip_rendering", status: "running",
      progress: 10, errorCode: null, emittedAt: "2026-12-21T00:00:00.000Z" };
    expect(workflowStageUpdatedEventSchema.safeParse({ ...base, changes: [render(1)] }).success).toBe(true);
    expect(workflowStageUpdatedEventSchema.safeParse({ ...base, changes: Array.from({ length: PROGRESS_CHANGES_MAX + 1 }, (_, i) => render(i)) }).success).toBe(false);
    expect(workflowStageUpdatedEventSchema.safeParse({ ...base, changes: [{ ...render(1), downloadUrl: "https://signed.example/x" }] }).success).toBe(false);
    expect(workflowStageUpdatedEventSchema.safeParse({ ...base, changes: [{ ...render(1), completedAt: undefined }] }).success).toBe(false);
  });
});
