import { afterEach, expect, spyOn, test } from "bun:test";
import * as admission from "./media-cleanup-admission";
import { releaseExecutionFiles } from "./media-cleanup-release";

let spy: { mockRestore(): void } | undefined;
afterEach(() => spy?.mockRestore());

test("wakes the obligation every committed file already has", async () => {
  const admitted: unknown[] = [];
  spy = spyOn(admission, "admitMediaCleanupObligations").mockImplementation((async (_tx: unknown, rows: unknown[]) => { admitted.push(...rows); return 0; }) as never);
  let asked: unknown;
  const tx = { executionArtifact: { findMany: async ({ where }: { where: unknown }) => { asked = where; return [{ storageKey: "a.mp4" }, { storageKey: "a.zip" }]; } } };
  await releaseExecutionFiles(tx as never, { storageKey: { in: ["a.mp4", "a.zip", "uncommitted"] } });
  // A key that was never committed is not ours to release: its own grant and operation deadlines govern it.
  expect(asked).toEqual({ AND: [{ storageKey: { in: ["a.mp4", "a.zip", "uncommitted"] } }, { committedAt: { not: null } }] });
  // Exactly the identity `execution-transfer.ts` admitted, so nothing is inserted and the parked row is asked again.
  expect(admitted).toEqual(["a.mp4", "a.zip"].map((objectKey) => ({ origin: "assigned_execution_artifact", cleanupClass: "assigned_artifact", objectKey })));
});
