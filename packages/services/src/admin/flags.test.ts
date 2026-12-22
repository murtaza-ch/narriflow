import { describe, expect, test } from "bun:test";
import { adminFlagsListQuery } from "@narriflow/validators/admin/flags";
import type { FeatureFlag, Prisma } from "@prisma/client";
import { flagRows, resetFeatureFlag, setFeatureFlag } from "./flags";

const now = new Date("2026-12-22T12:00:00.000Z");
const KEY = "web.announcements";
const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";

function build(existing: FeatureFlag | null = null, workspaces = 1) {
  const writes: Array<{ create?: object; where: object }> = [];
  const tx = {
    workspace: { count: async () => workspaces },
    featureFlag: {
      findUnique: async () => existing,
      upsert: async (args: { create: object; where: object }) => {
        writes.push(args);
        return { ...args.create, updatedAt: now };
      },
      delete: async (args: { where: object }) => void writes.push(args),
    },
  } as unknown as Prisma.TransactionClient;
  return { tx, writes };
}

const input = { state: "targeted" as const, tiers: ["pro" as const], workspaceIds: [ID], percentage: 10 };

describe("setting a flag", () => {
  test("refuses a key the code does not declare", async () => {
    const { tx, writes } = build();
    await expect(setFeatureFlag(tx, "web.unknown", input)).rejects.toMatchObject({ code: "not_found" });
    expect(writes).toEqual([]);
  });

  test("refuses a Workspace that does not exist", async () => {
    const { tx, writes } = build(null, 0);
    await expect(setFeatureFlag(tx, KEY, input)).rejects.toMatchObject({ code: "unknown_workspace" });
    expect(writes).toEqual([]);
  });

  test("keeps rules only while targeted", async () => {
    const { tx, writes } = build();
    const outcome = await setFeatureFlag(tx, KEY, { ...input, state: "off" });
    expect(writes[0]?.create).toEqual({ key: KEY, state: "off", tiers: [], workspaceIds: [], percentage: null });
    expect(outcome.changes).toMatchObject({ before: { state: "default" }, after: { state: "off" } });
  });

  test("resetting a flag that has no row is refused", async () => {
    await expect(resetFeatureFlag(build().tx, KEY)).rejects.toMatchObject({ code: "flag_already_default" });
  });
});

describe("flagRows", () => {
  const stored: FeatureFlag = { key: "web.gone", state: "on", tiers: [], workspaceIds: [], percentage: null, updatedAt: now };
  const rows = (search: Record<string, string> = {}) =>
    flagRows([stored], new Map(), new Map(), adminFlagsListQuery.parse(search));

  test("lists declared flags on their default, and stored keys the code dropped", () => {
    expect(rows().map((row) => [row.key, row.mode, row.declared])).toEqual([
      [KEY, "default", true],
      ["web.gone", "on", false],
    ]);
  });

  test("filters by state and text", () => {
    expect(rows({ mode: "on" }).map((row) => row.key)).toEqual(["web.gone"]);
    expect(rows({ q: "banner" }).map((row) => row.key)).toEqual([KEY]);
  });
});
