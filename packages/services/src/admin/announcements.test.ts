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

const seen = now.toISOString();

describe("publishing", () => {
  test("every change is conditional on the version the staff member saw", async () => {
    const earlier = new Date(now.getTime() - 60_000);
    const edited = build(draft);
    await updateAnnouncement(edited.tx, "a1", { ...input, updatedAt: earlier.toISOString() });
    const published = build(draft);
    await publishAnnouncement(published.tx, "a1", earlier.toISOString(), now);
    const ended = build({ ...draft, status: "published" });
    await endAnnouncement(ended.tx, "a1", earlier.toISOString(), now);
    for (const { writes } of [edited, published, ended]) {
      expect(writes).toMatchObject([{ where: { id: "a1", updatedAt: earlier } }]);
    }
    // The seen version is a condition, never a value written back.
    expect(edited.writes).not.toMatchObject([{ data: { updatedAt: expect.anything() } }]);
  });

  test("refuses when the row changed since then", async () => {
    const { tx } = build(draft, 0);
    await expect(publishAnnouncement(tx, "a1", seen, now)).rejects.toMatchObject({ code: "announcement_conflict" });
    await expect(updateAnnouncement(tx, "a1", { ...input, updatedAt: seen })).rejects.toMatchObject({
      code: "announcement_conflict",
    });
  });

  test.each([
    ["already published", { status: "published" as const }],
    ["already ended", { archivedAt: now }],
    ["past its end", { endsAt: new Date(now.getTime() - 1) }],
  ])("refuses one %s", async (_name, change) => {
    const { tx, writes } = build({ ...draft, ...change });
    await expect(publishAnnouncement(tx, "a1", seen, now)).rejects.toMatchObject({ code: "announcement_conflict" });
    expect(writes).toEqual([]);
  });

  test("a published announcement cannot be edited", async () => {
    const { tx, writes } = build({ ...draft, status: "published" });
    await expect(updateAnnouncement(tx, "a1", { ...input, updatedAt: seen })).rejects.toMatchObject({ code: "announcement_conflict" });
    expect(writes).toEqual([]);
  });

  test("the audit log keeps no message text", async () => {
    const { tx } = build(draft);
    const outcome = await updateAnnouncement(tx, "a1", { ...input, updatedAt: seen });
    expect(JSON.stringify(outcome.changes)).not.toContain("text.");
    expect(outcome.changes).toMatchObject({ bodyChanged: true });
  });

  test("only a live or scheduled one can be ended", async () => {
    await expect(endAnnouncement(build(draft).tx, "a1", seen, now)).rejects.toMatchObject({ code: "announcement_conflict" });
    const live = build({ ...draft, status: "published" });
    await endAnnouncement(live.tx, "a1", seen, now);
    expect(live.writes).toMatchObject([{ data: { archivedAt: now } }]);
  });

  test("a missing one is not found", async () => {
    await expect(endAnnouncement(build(null).tx, "a1", seen, now)).rejects.toMatchObject({ code: "not_found" });
  });
});
