import { describe, expect, spyOn, test } from "bun:test";
import { QueryClient } from "@tanstack/query-core";
import type { ProgressChange } from "@narriflow/validators/api/progress";
import { USER, WORKSPACE_A } from "../core/test-helpers";
import type { ClipsClient } from "../clips";
import { clipQueries } from "../clips/queries";
import type { ExportsClient } from "../exports";
import { exportQueries } from "../exports/queries";
import type { ProjectsClient } from "../projects";
import { projectQueries } from "../projects/queries";
import { applyProgressChanges, emptyProgressWork, refreshAfterProgress } from "./invalidation";

const scope = { userId: USER, workspaceId: WORKSPACE_A };
const CLIP = "c0000000-0000-4000-8000-000000000001";
const RENDER = "d0000000-0000-4000-8000-000000000001";
const EXPORT = "e0000000-0000-4000-8000-000000000001";

const render = (status: "rendering" | "completed" | "failed", aspectRatio: "9:16" | "1:1" = "9:16"): ProgressChange =>
  ({ kind: "render", id: RENDER, clipId: CLIP, aspectRatio, status });

/** Seeds each key, refreshes after `changes`, and answers which keys were marked stale. */
async function staleAfter(changes: ProgressChange[], keys: readonly (readonly unknown[])[]) {
  const queryClient = new QueryClient();
  for (const key of keys) queryClient.setQueryData(key, { seeded: true });
  const writes = spyOn(queryClient, "setQueryData");
  const work = emptyProgressWork();
  applyProgressChanges(changes, work);
  await refreshAfterProgress(queryClient, scope, "p1", work);
  // Events choose what to re-read; they never write into the cache.
  expect(writes).not.toHaveBeenCalled();
  expect(keys.map((key) => queryClient.getQueryData(key))).toEqual(keys.map(() => ({ seeded: true })));
  expect(queryClient.isFetching()).toBe(0);
  return keys.map((key) => queryClient.getQueryState(key)?.isInvalidated);
}

const detail = projectQueries.detail({} as ProjectsClient, scope, "p1", "clips").queryKey;
const snapshot = projectQueries.snapshot({} as ProjectsClient, scope, "p1").queryKey;
const clipList = clipQueries.list({} as ClipsClient, scope, "p1").queryKey;
const vertical = clipQueries.previews({} as ClipsClient, scope, "p1").queryKey;
const square = clipQueries.previews({} as ClipsClient, scope, "p1", { aspectRatio: "1:1" }).queryKey;
const exportPage = exportQueries.detail({} as ExportsClient, scope, "p1", CLIP, EXPORT).queryKey;
const sibling = exportQueries.detail({} as ExportsClient, scope, "p1", "c2", "e2").queryKey;
const renderStates = exportQueries.renderStates({} as ExportsClient, scope, "p1").queryKey;
const current = exportQueries.current({} as ExportsClient, scope, "p1").queryKey;
const otherProject = exportQueries.renderStates({} as ExportsClient, scope, "p2").queryKey;

describe("the items a progress event names choose what to re-read", () => {
  test("a clip render: the Project screen and its clip list, not the rest of the Project or its exports", async () => {
    expect(await staleAfter([render("rendering")], [detail, clipList, snapshot, renderStates, vertical]))
      .toEqual([true, true, false, false, false]);
  });

  test("a finished render also marks that format's preview grants stale off screen, and reads none", async () => {
    expect(await staleAfter([render("completed")], [vertical, square])).toEqual([true, false]);
  });

  test("an export: that export page, the render states and current exports, and no other export", async () => {
    expect(await staleAfter([{ kind: "export", id: EXPORT, clipId: CLIP, status: "completed" }], [exportPage, sibling, renderStates, current, detail]))
      .toEqual([true, false, true, true, false]);
  });

  test("the Project marker: the Project and every export read of it, and none of another Project", async () => {
    expect(await staleAfter([{ kind: "project" }], [detail, snapshot, clipList, exportPage, sibling, renderStates, current, otherProject]))
      .toEqual([true, true, true, true, true, true, true, false]);
  });
});
