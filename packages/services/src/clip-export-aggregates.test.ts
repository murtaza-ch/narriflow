import { afterEach, expect, spyOn, test } from "bun:test";
import type { Prisma } from "@prisma/client";
import { EDITOR_PACKAGE_RETENTION_MS } from "@narriflow/validators";
import { syncClipExportAggregate } from "./clip-export-aggregates";
import * as finishing from "./generation-finishing-producers";
import * as operationFinished from "./operation-finished";
import * as publications from "./publication-producers";

const NOW = new Date("2026-12-23T12:00:00.000Z");
const spies: Array<{ mockRestore(): void }> = [];
afterEach(() => { for (const spy of spies.splice(0)) spy.mockRestore(); });

/** Runs the aggregate of one export with one variant; returns what it wrote and whom it told. */
async function sync(current: { kind: "video" | "editor_package"; packageExpiresAt?: Date }, variantStatus: string) {
  const told: string[] = [];
  spies.push(spyOn(publications, "appendPublicationExportWake").mockImplementation((async () => { told.push("publication"); }) as never));
  spies.push(spyOn(finishing, "appendFinishingExportWake").mockImplementation(async () => { told.push("finishing"); return null; }));
  spies.push(spyOn(operationFinished, "queueExportFinished").mockImplementation(async () => { told.push("finished"); }));
  let data: Record<string, unknown> = {};
  await syncClipExportAggregate({
    $queryRaw: async (query: TemplateStringsArray) => query.join("").includes("clock_timestamp") ? [{ now: NOW }]
      : [{ status: "rendering", progress: 40, packageExpiresAt: null, ...current }],
    clipExportVariant: { findMany: async () => [{ id: "variant", status: variantStatus, errorCode: variantStatus === "failed" ? "render_failed" : null }] },
    clipExport: { update: async (args: { data: Record<string, unknown> }) => { data = args.data; } },
  } as unknown as Prisma.TransactionClient, "export");
  return { data, told };
}

test("a ready Editor Package gets its day of storage, by the database clock, and tells nobody", async () => {
  const { data, told } = await sync({ kind: "editor_package" }, "completed");
  expect(data).toMatchObject({ status: "ready", packageExpiresAt: new Date(NOW.getTime() + EDITOR_PACKAGE_RETENTION_MS) });
  expect(told).toEqual([]);
});

test("its day is written once, and never for one that is not ready", async () => {
  expect((await sync({ kind: "editor_package", packageExpiresAt: NOW }, "completed")).data).not.toHaveProperty("packageExpiresAt");
  for (const status of ["rendering", "failed"]) {
    const { data, told } = await sync({ kind: "editor_package" }, status);
    expect(data).not.toHaveProperty("packageExpiresAt");
    expect(told).toEqual([]);
  }
});

test("a finished video still wakes publishing and finishing and reports its end", async () => {
  const { data, told } = await sync({ kind: "video" }, "completed");
  expect(data).not.toHaveProperty("packageExpiresAt");
  expect(told).toEqual(["publication", "finishing", "finished"]);
});

test("the export-finished event refuses an Editor Package on its own as well", async () => {
  const touched: PropertyKey[] = [];
  const tx = new Proxy({ clipExport: { findUnique: async () => ({ projectId: "p", workspaceId: "w", status: "ready", progress: 100, errorCode: null, retryCount: 0, dubId: null, kind: "editor_package", clip: {}, variants: [] }) } },
    { get(target, key) {
      if (key in target) return target[key as "clipExport"];
      touched.push(key);
    } });
  await operationFinished.queueExportFinished(tx as never, "export");
  expect(touched).toEqual([]);
});
