import { describe, expect, spyOn, test } from "bun:test";
import { createDatabaseTestContext } from "@narriflow/db/testing";
import type { PrismaClient } from "@prisma/client";
import { allocateBundleFileNames, CampaignOperationService, exportBundleRetentionMs } from "./campaign-operation.service";
import { bindServiceTestEnvironment } from "./runtime-test-support";
import { workspaceService } from "./workspace.service";

describe("export bundle naming", () => {
  test("freezes collision-safe deterministic variant names", () => {
    const input = [
      { clipId: crypto.randomUUID(), title: "Launch Day!", variants: [{ id: crypto.randomUUID(), aspectRatio: "9:16" as const }, { id: crypto.randomUUID(), aspectRatio: "1:1" as const }] },
      { clipId: crypto.randomUUID(), title: "Launch day", variants: [{ id: crypto.randomUUID(), aspectRatio: "9:16" as const }] },
      { clipId: crypto.randomUUID(), title: "🔥", variants: [{ id: crypto.randomUUID(), aspectRatio: "16:9" as const }] },
    ];
    const first = allocateBundleFileNames(input);
    expect(first).toEqual(allocateBundleFileNames(input));
    expect(first.flatMap((clip) => clip.files.map((file) => file.name))).toEqual([
			"project/001-launch-day/9x16.mp4",
			"project/001-launch-day/1x1.mp4",
			"project/002-launch-day-2/9x16.mp4",
			"project/003-clip-3/16x9.mp4",
    ]);
  });
});

describe("export bundle retention", () => {
  test("defaults to seven days and accepts a bounded deployment override", () => {
    expect(exportBundleRetentionMs({})).toBe(7 * 24 * 60 * 60_000);
    expect(exportBundleRetentionMs({ EXPORT_BUNDLE_RETENTION_DAYS: "14" })).toBe(14 * 24 * 60 * 60_000);
    expect(() => exportBundleRetentionMs({ EXPORT_BUNDLE_RETENTION_DAYS: "0" })).toThrow();
    expect(() => exportBundleRetentionMs({ EXPORT_BUNDLE_RETENTION_DAYS: "31" })).toThrow();
    expect(() => exportBundleRetentionMs({ EXPORT_BUNDLE_RETENTION_DAYS: "7.5" })).toThrow();
  });
});

describe("listing campaign operations", () => {
  const globals = createDatabaseTestContext();

  test("reads named fields only, never claim tokens or idempotency keys", bindServiceTestEnvironment(globals.bind(async () => {
    const actor = spyOn(workspaceService, "requireActor").mockResolvedValue({} as never);
    let query: { select?: Record<string, unknown>; include?: unknown } = {};
    globals.client = {
      project: { findFirst: async () => ({ id: "project" }) },
      campaignOperation: {
        findMany: async (args: typeof query) => {
          query = args;
          return [];
        },
      },
    } as unknown as PrismaClient;
    await new CampaignOperationService().listOperations({ actorUserId: "user", workspaceId: "workspace", projectId: "project" });
    actor.mockRestore();

    expect(query.include).toBeUndefined();
    for (const secret of ["claimToken", "leaseExpiresAt", "idempotencyKey", "requestFingerprint", "validatedOptions"]) {
      expect(query.select).not.toHaveProperty(secret);
    }
  })));
});
