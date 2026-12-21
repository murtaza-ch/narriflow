import { describe, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/query-core";
import type { ProgressChange } from "@narriflow/validators/api/progress";
import { USER, WORKSPACE_A } from "../core/test-helpers";
import type { ClipsClient } from "../clips";
import { clipQueries } from "../clips/queries";
import type { ExportsClient } from "../exports";
import { exportQueries } from "../exports/queries";
import type { ProjectsClient } from "../projects";
import { projectQueries } from "../projects/queries";
import { applyProgressChanges, emptyProgressWork, progressWorkIsEmpty, refreshAfterProgress } from "./invalidation";

const scope = { userId: USER, workspaceId: WORKSPACE_A };
const CLIP = "c0000000-0000-4000-8000-000000000001";
const RENDER = "d0000000-0000-4000-8000-000000000001";
const EXPORT = "e0000000-0000-4000-8000-000000000001";
const FINISHED = "2026-12-21T10:00:00.000Z";

const detailKey = (projectId = "p1") => projectQueries.detail({} as ProjectsClient, scope, projectId, "clips").queryKey;
const render = (status: "pending" | "rendering" | "completed" | "failed", aspectRatio: "9:16" | "1:1" = "1:1"): ProgressChange =>
  ({ kind: "render", id: RENDER, clipId: CLIP, aspectRatio, status, completedAt: status === "completed" ? FINISHED : null });
const variant = (over: Record<string, unknown> = {}) =>
  ({ aspectRatio: "1:1", status: "pending", hasAsset: false, completedAt: null, errorCode: null, sizeBytes: null, ...over });
const detail = (lastSeq: number, variants = [variant()]) => ({ snapshot: { lastSeq }, clips: [{ id: CLIP, renderVariants: variants }] });

function apply(queryClient: QueryClient, seq: number, ...changes: ProgressChange[]) {
  const work = emptyProgressWork();
  applyProgressChanges(queryClient, scope, "p1", seq, changes, work);
  return work;
}

describe("the items a progress event names", () => {
  test("a format of an export refreshes that export page and no other, even of the same Project", async () => {
    const queryClient = new QueryClient();
    const mine = exportQueries.detail({} as ExportsClient, scope, "p1", CLIP, EXPORT).queryKey;
    const sibling = exportQueries.detail({} as ExportsClient, scope, "p1", "c2", "e2").queryKey;
    const other = exportQueries.detail({} as ExportsClient, scope, "p2", CLIP, EXPORT).queryKey;
    for (const key of [mine, sibling, other]) queryClient.setQueryData(key, { status: "rendering" });
    await refreshAfterProgress(queryClient, scope, "p1", apply(queryClient, 5, { kind: "export", id: EXPORT, clipId: CLIP, status: "completed" }));
    expect(queryClient.getQueryState(mine)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(sibling)?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(other)?.isInvalidated).toBe(false);
  });

  test("a Project marker refreshes every export read of that Project, and none of another", async () => {
    const queryClient = new QueryClient();
    const keys = [
      exportQueries.detail({} as ExportsClient, scope, "p1", CLIP, EXPORT).queryKey,
      exportQueries.renderStates({} as ExportsClient, scope, "p1").queryKey,
      exportQueries.current({} as ExportsClient, scope, "p1").queryKey,
    ];
    const other = exportQueries.renderStates({} as ExportsClient, scope, "p2").queryKey;
    for (const key of [...keys, other]) queryClient.setQueryData(key, {});
    await refreshAfterProgress(queryClient, scope, "p1", apply(queryClient, 5, { kind: "project" }));
    expect(keys.map((key) => queryClient.getQueryState(key)?.isInvalidated)).toEqual([true, true, true]);
    expect(queryClient.getQueryState(other)?.isInvalidated).toBe(false);
  });

  test("a clip render's state is written into the Project screen with nothing left to read, keeping the read's age", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(detailKey(), detail(4, [variant({ status: "failed", errorCode: "render_failed" })]), { updatedAt: 1_000 });
    const rendering = apply(queryClient, 5, render("rendering"));
    expect(progressWorkIsEmpty(rendering)).toBe(true);
    expect(queryClient.getQueryData(detailKey())).toEqual(detail(4, [variant({ status: "rendering" })]));
    expect(queryClient.getQueryState(detailKey())?.dataUpdatedAt).toBe(1_000);

    const completed = apply(queryClient, 6, render("completed"));
    expect(queryClient.getQueryData(detailKey())).toEqual(detail(4, [variant({ status: "completed", hasAsset: true, completedAt: FINISHED })]));
    expect([...completed.previews]).toEqual(["1:1"]);
    expect(completed.project).toBe(false);
  });

  test("a failed render is re-read, so its reason (and what the row offers) is the server's", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(detailKey(), detail(4, [variant({ status: "rendering" })]));
    expect(apply(queryClient, 5, render("failed")).project).toBe(true);
    expect(queryClient.getQueryData(detailKey())).toEqual(detail(4, [variant({ status: "rendering" })]));
  });

  test("an event the cached read may already hold is re-read, never written over it", () => {
    const queryClient = new QueryClient();
    // Read after a Studio save queued the render again; a replay brings its earlier completion.
    queryClient.setQueryData(detailKey(), detail(9, [variant({ status: "pending" })]));
    expect(apply(queryClient, 7, render("completed")).project).toBe(true);
    expect(queryClient.getQueryData(detailKey())).toEqual(detail(9, [variant({ status: "pending" })]));
  });

  test("a read already marked stale is left stale, not written into and marked fresh", async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(detailKey(), detail(4));
    await queryClient.invalidateQueries({ queryKey: detailKey() });
    const work = apply(queryClient, 5, render("rendering"));
    expect(queryClient.getQueryState(detailKey())?.isInvalidated).toBe(true);
    expect(queryClient.getQueryData(detailKey())).toEqual(detail(4));
    expect(work.project).toBe(false);
  });

  test("a render the cached read does not hold re-reads the Project instead", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(detailKey(), { snapshot: { lastSeq: 1 }, clips: [] });
    expect(apply(queryClient, 5, render("rendering")).project).toBe(true);
  });

  test("a finished render marks that format's preview grants stale off screen, and reads none", async () => {
    const queryClient = new QueryClient();
    const vertical = clipQueries.previews({} as ClipsClient, scope, "p1").queryKey;
    const square = clipQueries.previews({} as ClipsClient, scope, "p1", { aspectRatio: "1:1" }).queryKey;
    for (const key of [vertical, square]) queryClient.setQueryData(key, { previews: {} });
    const work = emptyProgressWork();
    work.previews.add("9:16");
    await refreshAfterProgress(queryClient, scope, "p1", work);
    expect(queryClient.getQueryState(vertical)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(square)?.isInvalidated).toBe(false);
    expect(queryClient.isFetching()).toBe(0);
  });
});
