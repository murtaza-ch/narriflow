import { expect, test } from "bun:test";
import type { Prisma } from "@prisma/client";
import { ProcessingUsage, type ProcessingUsageLogRecord } from "./processing-usage";

const PROJECT = "00000000-0000-4000-8000-000000000001";

/** One reservation and its Project, held in memory. */
function held(input: { reservedSeconds: number; state?: "reserved" | "settled" | "released"; ingestStatus?: string; audioSec?: number; probeSec?: number }) {
  const row = { projectId: PROJECT, workspaceId: "workspace", intakeKind: "link", state: input.state ?? "reserved", reservedSeconds: input.reservedSeconds };
  const project = { workspaceId: "workspace", ingestStatus: input.ingestStatus ?? "ready", sourceRevision: 1,
    sourceProbe: input.probeSec === undefined ? null : { durationSec: input.probeSec, video: null, audio: null } };
  const steps: string[] = [], logs: ProcessingUsageLogRecord[] = [];
  const tx = {
    $queryRaw: async () => { steps.push("lock"); return [{ locked: true }]; },
    project: { findUnique: async () => project, findUniqueOrThrow: async () => project },
    sourceAudio: { findUnique: async () => input.audioSec === undefined ? null : { durationSeconds: input.audioSec } },
    processingUsageReservation: {
      findUnique: async () => { steps.push("read"); return { ...row }; },
      updateMany: async ({ data }: { data: object }) => { steps.push("write"); Object.assign(row, data); return { count: 1 }; },
    },
  } as unknown as Prisma.TransactionClient;
  const usage = new ProcessingUsage({ prisma: {} as never, log: (record) => logs.push(record) });
  return { row, steps, logs, fit: () => usage.fitToSource(tx, PROJECT) };
}

test("an import that waits for its settings holds only the measured source's credits", async () => {
  // 703 seconds is 12 credits; the link had no length, so the largest allowed one was held.
  const imported = held({ reservedSeconds: 180 * 60, probeSec: 703 });
  await imported.fit();
  expect(imported.row.reservedSeconds).toBe(12 * 60);
  expect(imported.steps).toEqual(["lock", "read", "write"]);
  expect(imported.logs).toMatchObject([{ message: "processing_usage_fitted", previousReservedSeconds: 10_800, reservedSeconds: 720 }]);
  // Settlement measures the audio first, so this does too, and a second handoff changes nothing.
  const audio = held({ reservedSeconds: 600, ingestStatus: "normalizing", audioSec: 60.2, probeSec: undefined });
  await audio.fit(); await audio.fit();
  expect([audio.row.reservedSeconds, audio.steps.filter((step) => step === "write").length]).toEqual([60, 1]);
});

test("a hold never grows, and never changes before a measurement or after settlement", async () => {
  for (const input of [
    { reservedSeconds: 60, probeSec: 703 },
    { reservedSeconds: 600, ingestStatus: "uploading", audioSec: 60 },
    { reservedSeconds: 600, ingestStatus: "ready" },
    { reservedSeconds: 600, state: "settled" as const, probeSec: 60 },
    { reservedSeconds: 600, state: "released" as const, probeSec: 60 },
  ]) {
    const unchanged = held(input);
    await unchanged.fit();
    expect([unchanged.row.reservedSeconds, unchanged.steps.includes("write")]).toEqual([input.reservedSeconds, false]);
  }
});
