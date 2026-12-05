import { describe, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/query-core";
import { USER, WORKSPACE_A } from "../core/test-helpers";
import { exportQueries } from "../exports/queries";
import type { ExportsClient } from "../exports";
import { invalidateAfterProgress } from "./invalidation";

const scope = { userId: USER, workspaceId: WORKSPACE_A };

describe("non-terminal progress", () => {
  // A format that finishes mid-export publishes a progress event; an open export page relies on it instead of polling.
  test("refreshes the Project's open export pages and no other Project's", async () => {
    const queryClient = new QueryClient();
    const mine = exportQueries.detail({} as ExportsClient, scope, "p1", "c1", "e1").queryKey;
    const other = exportQueries.detail({} as ExportsClient, scope, "p2", "c2", "e2").queryKey;
    queryClient.setQueryData(mine, { status: "rendering" });
    queryClient.setQueryData(other, { status: "rendering" });
    await invalidateAfterProgress(queryClient, scope, "p1");
    expect(queryClient.getQueryState(mine)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(other)?.isInvalidated).toBe(false);
  });
});
