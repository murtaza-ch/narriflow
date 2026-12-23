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
  /** Attempts already committed under an ID the caller chose. */
  const committed = new Set<string>();
  let refused = false;
  const lifecycle = new IngestJobLifecycle({
    prisma: {
      $transaction: (run: (client: typeof tx) => unknown) => run(tx),
      ingestJob: {
        findFirst: async ({ where }: { where: { id: string } }) => (committed.has(where.id) ? { createdAt: new Date() } : null),
        count: async () => 3,
      },
    } as unknown as PrismaClient,
    usage: { reserve: async () => ({}) },
    requireRetryActor: async () => {
      if (refused) throw new Error("owner cannot act");
    },
  } as unknown as IngestJobLifecycleDependencies);
  const enqueue = spyOn(lifecycle, "enqueue").mockImplementation(async (_tx, input) => {
    if (input.id) committed.add(input.id);
    return { id: input.id ?? "job-3" } as never;
  });
  const retry = (expectedJobId?: string, attemptId?: string) =>
    lifecycle.retry({ projectId: "project-1", workspaceId: "workspace-1", actorUserId: "user-1", expectedJobId, attemptId });
  const refuseActor = () => {
    refused = true;
  };
  return { retry, enqueue, refuseActor };
}

describe("retrying one import attempt", () => {
  test.each(["failed", "queued"])("refuses an attempt that is no longer the latest (%s)", async (status) => {
    const { retry, enqueue } = build(status);
    await expect(retry("job-1")).rejects.toMatchObject({ code: "ingest_attempt_superseded", kind: "conflict" });
    expect(enqueue).not.toHaveBeenCalled();
  });

  test("asked again with the same attempt ID, answers with that attempt whatever changed since", async () => {
    const { retry, enqueue, refuseActor } = build("failed");
    const first = await retry("job-2", "audit-1");
    expect(first).toMatchObject({ queuedJobId: "audit-1", attemptsUsed: 3 });
    refuseActor();
    expect(await retry("job-2", "audit-1")).toEqual(first);
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  test("retries the latest one, and a caller that names none", async () => {
    for (const expected of ["job-2", undefined]) {
      const { retry, enqueue } = build("failed");
      expect(await retry(expected)).toMatchObject({ queuedJobId: "job-3", attemptsUsed: 3 });
      expect(enqueue).toHaveBeenCalledTimes(1);
    }
  });
});
