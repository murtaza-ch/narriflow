import { expect, test } from "bun:test";
import type { Prisma } from "@prisma/client";
import { ProcessingUsage, type ProcessingUsageLogRecord } from "./processing-usage";

const PROJECT = "00000000-0000-4000-8000-000000000001";

/** One reservation and its Project, held in memory. */
function held(input: { reservedSeconds: number; othersSeconds?: number; state?: "reserved" | "settled" | "released"; ingestStatus?: string; audioSec?: number; probeSec?: number }) {
  const row = { projectId: PROJECT, workspaceId: "workspace", intakeKind: "link", state: input.state ?? "reserved", reservedSeconds: input.reservedSeconds };
  const project = { workspaceId: "workspace", ingestStatus: input.ingestStatus ?? "ready", sourceRevision: 1,
    sourceProbe: input.probeSec === undefined ? null : { durationSec: input.probeSec, video: null, audio: null } };
  const steps: string[] = [], logs: ProcessingUsageLogRecord[] = [];
  const tx = {
    $queryRaw: async (parts: TemplateStringsArray) => {
      if (parts.join("").includes("pg_advisory")) { steps.push("lock"); return [{ locked: true }]; }
      return [{ settled: 0, reserved: row.reservedSeconds + (input.othersSeconds ?? 0) }];
    },
    workspace: { findUnique: async () => ({ pricingTier: "free", status: "active" }) },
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

test("a link's one-credit hold grows to its measured cost while the credits and the length cap allow it", async () => {
  const held60 = { reservedSeconds: 60, probeSec: 703 };
  for (const [input, expected] of [
    [held60, 12 * 60],
    // Free's 60 credits: 48 held elsewhere leave exactly 12, 49 leave 11.
    [{ ...held60, othersSeconds: 48 * 60 }, 12 * 60],
    [{ ...held60, othersSeconds: 49 * 60 }, 60],
    // Longer than Free's 60-minute cap: settlement refuses it.
    [{ reservedSeconds: 60, probeSec: 61 * 60 }, 60],
  ] as const) {
    const link = held(input);
    await link.fit();
    expect(link.row.reservedSeconds).toBe(expected);
    expect(link.logs.map((log) => log.disposition)).toEqual(expected === 60 ? [] : ["grown"]);
  }
});

test("a hold never changes before a measurement or after settlement", async () => {
  for (const input of [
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

test("two links of unknown length are admitted together on Free, and each is charged its measured length", async () => {
  const rows = new Map<string, { projectId: string; workspaceId: string; state: string; reservedSeconds: number; settledSeconds: number | null; periodStart: Date }>();
  const minutes: Record<string, number> = { first: 40, second: 20, third: 5 };
  const total = (state: string, field: "reservedSeconds" | "settledSeconds") => [...rows.values()].reduce((sum, row) => sum + (row.state === state ? row[field] ?? 0 : 0), 0);
  const tx = {
    $queryRaw: async (parts: TemplateStringsArray) => {
      const sql = parts.join("");
      if (sql.includes("ExecutionEpoch")) return [{ epoch: 1, admissionOpen: true }];
      if (sql.includes("inFlight")) return [{ inFlight: [...rows.values()].filter((row) => row.state === "reserved").length }];
      if (sql.includes("settledSeconds")) return [{ settled: total("settled", "settledSeconds"), reserved: total("reserved", "reservedSeconds") }];
      return [{ locked: true }];
    },
    workspace: { findUnique: async () => ({ pricingTier: "free", status: "active" }) },
    project: {
      findUnique: async () => ({ workspaceId: "workspace" }),
      findUniqueOrThrow: async ({ where }: { where: { id: string } }) => ({ ingestStatus: "ready", sourceRevision: 1, sourceProbe: { durationSec: minutes[where.id]! * 60, video: null, audio: null } }),
    },
    sourceAudio: { findUnique: async () => null },
    processingUsageReservation: {
      findUnique: async ({ where }: { where: { projectId: string } }) => rows.get(where.projectId) ?? null,
      create: async ({ data }: { data: never }) => { const row = data as { projectId: string }; rows.set(row.projectId, data); return data; },
      updateMany: async ({ where, data }: { where: { projectId: string }; data: object }) => { Object.assign(rows.get(where.projectId)!, data); return { count: 1 }; },
    },
  } as unknown as Prisma.TransactionClient;
  const usage = new ProcessingUsage({ prisma: {} as never, log: () => {} });
  const link = (projectId: string) => usage.reserve(tx, { workspaceId: "workspace", projectId, actorUserId: null, intakeKind: "link" });

  expect((await link("first")).reservedSeconds).toBe(60);
  expect((await link("second")).reservedSeconds).toBe(60);
  await expect(link("third")).rejects.toMatchObject({ code: "workspace_processing_capacity_reached" });
  expect(await usage.settle(tx, "first")).toMatchObject({ outcome: "settled", settledSeconds: 40 * 60 });
  expect(await usage.settle(tx, "second")).toMatchObject({ outcome: "settled", settledSeconds: 20 * 60 });
  await expect(link("third")).rejects.toMatchObject({ code: "credits_exhausted" });
});
