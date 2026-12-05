import { describe, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/query-core";
import { USER, WORKSPACE_A } from "../core/test-helpers";
import { invalidateAfterProgress, invalidateAfterTerminalProgress } from "../progress/invalidation";
import { invalidateProject } from "./mutations";
import { projectQueries } from "./queries";
import type { ProjectsClient } from "./index";

const scope = { userId: USER, workspaceId: WORKSPACE_A };
const client = {} as ProjectsClient;
const completed = { status: "completed", completedAt: "2026-12-01T10:00:00.000Z" };

describe("the full transcript", () => {
  test("stays fresh until its words change, and new words are a new read", () => {
    const first = projectQueries.transcript(client, scope, "p1", completed);
    expect(first.staleTime).toBe(Number.POSITIVE_INFINITY);
    expect(projectQueries.transcript(client, scope, "p1", { ...completed }).queryKey).toEqual(first.queryKey);
    // A re-transcription completes again with a newer time; a status change alone is a new read too.
    expect(
      projectQueries.transcript(client, scope, "p1", { ...completed, completedAt: "2026-12-02T10:00:00.000Z" }).queryKey,
    ).not.toEqual(first.queryKey);
    expect(projectQueries.transcript(client, scope, "p1", { status: "processing", completedAt: null }).queryKey).not.toEqual(
      first.queryKey,
    );
  });

  test("progress and Project refreshes never re-read it", async () => {
    const queryClient = new QueryClient();
    const key = projectQueries.transcript(client, scope, "p1", completed).queryKey;
    queryClient.setQueryData(key, { status: "completed" });
    await invalidateAfterProgress(queryClient, scope, "p1");
    await invalidateAfterTerminalProgress(queryClient, scope, "p1");
    await invalidateProject(queryClient, scope, "p1");
    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(false);
  });
});
