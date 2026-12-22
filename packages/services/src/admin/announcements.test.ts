import { describe, expect, test } from "bun:test";
import type { Announcement, Prisma } from "@prisma/client";
import { endAnnouncement, publishAnnouncement, updateAnnouncement } from "./announcements";

const now = new Date("2026-12-22T12:00:00.000Z");

const draft: Announcement = {
  id: "a1",
  title: "Maintenance",
  body: "Exports pause at noon.",
  tone: "info",
  linkLabel: null,
  linkUrl: null,
  audienceTiers: [],
  startsAt: null,
  endsAt: null,
  dismissible: true,
  status: "draft",
  createdByUserId: "u1",
  publishedAt: null,
  archivedAt: null,
  createdAt: now,
  updatedAt: now,
};

function build(row: Announcement | null, matched = 1) {
  const writes: unknown[] = [];
  const tx = {
    announcement: {
      findUnique: async () => row,
      updateMany: async (args: unknown) => {
        writes.push(args);
        return { count: matched };
      },
    },
  } as unknown as Prisma.TransactionClient;
  return { tx, writes };
}

const input = {
  title: "New",
  body: "New text.",
  tone: "info" as const,
  linkLabel: null,
  linkUrl: null,
  audienceTiers: [],
  startsAt: null,
  endsAt: null,
  dismissible: true,
};

describe("publishing", () => {
  test("publishes only the draft as it was read", async () => {
    const { tx, writes } = build(draft);
    await publishAnnouncement(tx, "a1", now);
    expect(writes).toEqual([{ where: { id: "a1", updatedAt: now }, data: { status: "published", publishedAt: now } }]);
  });

  test("refuses when the row changed underneath", async () => {
    const { tx } = build(draft, 0);
    await expect(publishAnnouncement(tx, "a1", now)).rejects.toMatchObject({ code: "announcement_conflict" });
  });

  test.each([
    ["already published", { status: "published" as const }],
    ["already ended", { archivedAt: now }],
    ["past its end", { endsAt: new Date(now.getTime() - 1) }],
  ])("refuses one %s", async (_name, change) => {
    const { tx, writes } = build({ ...draft, ...change });
    await expect(publishAnnouncement(tx, "a1", now)).rejects.toMatchObject({ code: "announcement_conflict" });
    expect(writes).toEqual([]);
  });

  test("a published announcement cannot be edited", async () => {
    const { tx, writes } = build({ ...draft, status: "published" });
    await expect(updateAnnouncement(tx, "a1", input)).rejects.toMatchObject({ code: "announcement_conflict" });
    expect(writes).toEqual([]);
  });

  test("the audit log keeps no message text", async () => {
    const { tx } = build(draft);
    const outcome = await updateAnnouncement(tx, "a1", input);
    expect(JSON.stringify(outcome.changes)).not.toContain("text.");
    expect(outcome.changes).toMatchObject({ bodyChanged: true });
  });

  test("only a live or scheduled one can be ended", async () => {
    await expect(endAnnouncement(build(draft).tx, "a1", now)).rejects.toMatchObject({ code: "announcement_conflict" });
    const live = build({ ...draft, status: "published" });
    await endAnnouncement(live.tx, "a1", now);
    expect(live.writes).toMatchObject([{ data: { archivedAt: now } }]);
  });

  test("a missing one is not found", async () => {
    await expect(endAnnouncement(build(null).tx, "a1", now)).rejects.toMatchObject({ code: "not_found" });
  });
});
