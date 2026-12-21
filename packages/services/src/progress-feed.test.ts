import { describe, expect, test } from "bun:test";
import { progressEvent } from "./progress-feed";

const PROJECT = "00000000-0000-4000-8000-000000000001";
const RUN = "00000000-0000-4000-8000-0000000000a1";
const CLIP = "00000000-0000-4000-8000-000000000003";
const RENDER = "00000000-0000-4000-8000-0000000000a5";

const row = (payload: unknown) => ({
  projectId: PROJECT, workflowRunId: RUN, ingestJobId: null, seq: 4, stage: "clip_rendering", status: "running", progress: 30,
  errorCode: null, emittedAt: new Date("2026-12-21T00:00:00.000Z"), payload: payload as never,
});

describe("a progress frame", () => {
  test("carries the items its event changed, and none of the stored generation payload", () => {
    const changes = [{ kind: "render", id: RENDER, clipId: CLIP, aspectRatio: "9:16", status: "completed", completedAt: "2026-12-21T00:00:00.000Z" }];
    const frame = progressEvent(row({ changes, generationRenderResults: [{ renderId: RENDER, status: "completed", errorCode: null }] }));
    expect(frame.changes).toEqual(changes as never);
    expect(frame).not.toHaveProperty("generationRenderResults");
  });

  test("a percent or stage event names nothing", () => {
    expect(progressEvent(row(null))).not.toHaveProperty("changes");
    expect(progressEvent(row({ progress: 30 }))).not.toHaveProperty("changes");
  });

  test("stored changes that no longer parse name the Project, so a viewer re-reads it", () => {
    expect(progressEvent(row({ changes: [{ kind: "render", id: "not-a-uuid" }] })).changes).toEqual([{ kind: "project" }]);
  });
});
