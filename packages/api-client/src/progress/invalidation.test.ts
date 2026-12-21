import { describe, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/query-core";
import { USER, WORKSPACE_A } from "../core/test-helpers";
import type { ClipsClient } from "../clips";
import { clipQueries } from "../clips/queries";
import type { ExportsClient } from "../exports";
import { exportQueries } from "../exports/queries";
import { applyProgressChanges, emptyProgressWork, progressWorkIsEmpty, refreshAfterProgress } from "./invalidation";

const scope = { userId: USER, workspaceId: WORKSPACE_A };
const CLIP = "c0000000-0000-4000-8000-000000000001";
const RENDER = "d0000000-0000-4000-8000-000000000001";
const EXPORT = "e0000000-0000-4000-8000-000000000001";

describe("the items a progress event names", () => {
  test("a format of an export refreshes that export page and no other, even of the same Project", async () => {
    const queryClient = new QueryClient();
    const mine = exportQueries.detail({} as ExportsClient, scope, "p1", CLIP, EXPORT).queryKey;
    const sibling = exportQueries.detail({} as ExportsClient, scope, "p1", "c2", "e2").queryKey;
    const other = exportQueries.detail({} as ExportsClient, scope, "p2", CLIP, EXPORT).queryKey;
    for (const key of [mine, sibling, other]) queryClient.setQueryData(key, { status: "rendering" });
    const work = emptyProgressWork();
    applyProgressChanges(queryClient, scope, "p1", [{ kind: "export", id: EXPORT, clipId: CLIP, status: "completed" }], work);
    await refreshAfterProgress(queryClient, scope, "p1", work);
    expect(queryClient.getQueryState(mine)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(sibling)?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(other)?.isInvalidated).toBe(false);
  });

  test("a clip render's status is written into the clip list with nothing left to read, until it finishes", () => {
    const queryClient = new QueryClient();
    const list = clipQueries.list({} as ClipsClient, scope, "p1").queryKey;
    queryClient.setQueryData(list, { clips: [{ id: CLIP, renderVariants: [{ aspectRatio: "1:1", status: "pending", hasAsset: false }] }] });
    const rendering = emptyProgressWork();
    applyProgressChanges(queryClient, scope, "p1", [{ kind: "render", id: RENDER, clipId: CLIP, aspectRatio: "1:1", status: "rendering" }], rendering);
    expect(progressWorkIsEmpty(rendering)).toBe(true);
    expect(queryClient.getQueryData(list)).toEqual({ clips: [{ id: CLIP, renderVariants: [{ aspectRatio: "1:1", status: "rendering", hasAsset: false }] }] });

    const completed = emptyProgressWork();
    applyProgressChanges(queryClient, scope, "p1", [{ kind: "render", id: RENDER, clipId: CLIP, aspectRatio: "1:1", status: "completed" }], completed);
    expect([...completed.previews]).toEqual(["1:1"]);
    expect(completed.project).toBe(false);
  });

  test("a render the cached list does not hold re-reads the Project instead", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(clipQueries.list({} as ClipsClient, scope, "p1").queryKey, { clips: [] });
    const work = emptyProgressWork();
    applyProgressChanges(queryClient, scope, "p1", [{ kind: "render", id: RENDER, clipId: CLIP, aspectRatio: "9:16", status: "failed" }], work);
    expect(work.project).toBe(true);
  });

  test("preview grants of the named format only; a read without a format is 9:16", async () => {
    const queryClient = new QueryClient();
    const vertical = clipQueries.previews({} as ClipsClient, scope, "p1").queryKey;
    const square = clipQueries.previews({} as ClipsClient, scope, "p1", { aspectRatio: "1:1" }).queryKey;
    for (const key of [vertical, square]) queryClient.setQueryData(key, { previews: {} });
    const work = emptyProgressWork();
    work.previews.add("9:16");
    await refreshAfterProgress(queryClient, scope, "p1", work);
    expect(queryClient.getQueryState(vertical)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(square)?.isInvalidated).toBe(false);
  });
});
