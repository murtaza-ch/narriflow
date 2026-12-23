import { describe, expect, test } from "bun:test";
import { adminAnnouncementInputSchema, announcementState, isAnnouncementLink } from "./announcements";

describe("announcement links", () => {
  test.each(["/settings/billing", "https://narriflow.example/changelog?x=1"])("accepts %s", (link) => {
    expect(isAnnouncementLink(link)).toBe(true);
  });

  test.each([
    "//evil.example",
    "/\\evil.example",
    "/\t/evil.example",
    "http://evil.example",
    "javascript:alert(1)",
    "data:text/html,x",
    "https://",
    "settings",
  ])("refuses %s", (link) => {
    expect(isAnnouncementLink(link)).toBe(false);
  });

  test("the input schema enforces it", () => {
    const input = {
      title: "a",
      body: "b",
      tone: "info",
      linkLabel: "Go",
      linkUrl: "javascript:alert(1)",
      audienceTiers: [],
      startsAt: null,
      endsAt: null,
      dismissible: true,
    };
    expect(adminAnnouncementInputSchema.safeParse(input).success).toBe(false);
    expect(adminAnnouncementInputSchema.safeParse({ ...input, linkUrl: "/upload" }).success).toBe(true);
  });
});

describe("announcementState", () => {
  const now = new Date("2026-12-22T12:00:00.000Z");
  const published = { status: "published" as const, startsAt: null, endsAt: null, archivedAt: null };

  test("follows the window, with the end exclusive", () => {
    expect(announcementState(published, now)).toBe("live");
    expect(announcementState({ ...published, startsAt: now }, now)).toBe("live");
    expect(announcementState({ ...published, startsAt: new Date(now.getTime() + 1) }, now)).toBe("scheduled");
    expect(announcementState({ ...published, endsAt: now }, now)).toBe("ended");
  });

  test("an ended one stays ended and a draft stays a draft", () => {
    expect(announcementState({ ...published, archivedAt: now }, now)).toBe("ended");
    expect(announcementState({ ...published, status: "draft", endsAt: new Date(0) }, now)).toBe("draft");
  });
});
