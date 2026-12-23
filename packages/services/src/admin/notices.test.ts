import { describe, expect, test } from "bun:test";
import { readWorkspaceNotices } from "./notices";

const workspace = { id: "0f8fad5b-d9cb-469f-a165-70867728950e", tier: "pro" as const };
const now = new Date("2026-12-22T12:00:00.000Z");

function database(flag: { state: "off" | "on" } | null) {
  const reads: unknown[] = [];
  const announcement = { id: "a1", title: "Hi", body: "There", tone: "info", linkLabel: null, linkUrl: null, dismissible: true };
  return {
    reads,
    client: {
      featureFlag: {
        findMany: async () =>
          flag ? [{ key: "web.announcements", ...flag, tiers: [], workspaceIds: [], percentage: null }] : [],
      },
      announcement: {
        findMany: async (args: unknown) => {
          reads.push(args);
          return [announcement];
        },
      },
    } as never,
  };
}

describe("readWorkspaceNotices", () => {
  test("shows live announcements for the Workspace's plan", async () => {
    const { client, reads } = database(null);
    const notices = await readWorkspaceNotices(workspace, now, client);
    expect(notices.flags).toEqual({ "web.announcements": true });
    expect(notices.announcements.map((entry) => entry.id)).toEqual(["a1"]);
    expect(JSON.stringify(reads)).toContain('{"audienceTiers":{"has":"pro"}}');
    expect(JSON.stringify(reads)).toContain('"status":"published","archivedAt":null');
  });

  test("the web.announcements flag switches every banner off", async () => {
    const { client, reads } = database({ state: "off" });
    expect(await readWorkspaceNotices(workspace, now, client)).toEqual({
      flags: { "web.announcements": false },
      announcements: [],
    });
    expect(reads).toEqual([]);
  });
});
