import { describe, expect, spyOn, test } from "bun:test";
import type { PrismaClient } from "@prisma/client";
import { IngestJobLifecycle, type IngestJobLifecycleDependencies } from "./ingest-job-lifecycle";

const LATEST = {
  id: "job-2",
  jobType: "link_import",
  payload: { acquisition: { audioPolicy: "required" } },
};

function build(ingestStatus: string) {
  const tx = {
    $queryRaw: async () => [{ epoch: 1, admissionOpen: true }],
    project: {
      findFirst: async () => ({ ingestStatus, sourceDurationSeconds: 60, ingestJobs: [LATEST] }),
      update: async () => ({}),
    },
    ingestJob: { findFirst: async () => LATEST, count: async () => 2 },
  };
  const lifecycle = new IngestJobLifecycle({
    prisma: { $transaction: (run: (client: typeof tx) => unknown) => run(tx) } as unknown as PrismaClient,
    usage: { reserve: async () => ({}) },
    requireRetryActor: async () => ({}),
  } as unknown as IngestJobLifecycleDependencies);
  const enqueue = spyOn(lifecycle, "enqueue").mockResolvedValue({ id: "job-3" } as never);
  const retry = (expectedJobId?: string) =>
    lifecycle.retry({ projectId: "project-1", workspaceId: "workspace-1", actorUserId: "user-1", expectedJobId });
  return { retry, enqueue };
}

describe("retrying one import attempt", () => {
  test.each(["failed", "queued"])("refuses an attempt that is no longer the latest (%s)", async (status) => {
    const { retry, enqueue } = build(status);
    await expect(retry("job-1")).rejects.toMatchObject({ code: "ingest_attempt_superseded", kind: "conflict" });
    expect(enqueue).not.toHaveBeenCalled();
  });

  test("retries the latest one, and a caller that names none", async () => {
    for (const expected of ["job-2", undefined]) {
      const { retry, enqueue } = build("failed");
      expect(await retry(expected)).toMatchObject({ queuedJobId: "job-3", attemptsUsed: 3 });
      expect(enqueue).toHaveBeenCalledTimes(1);
    }
  });
});
