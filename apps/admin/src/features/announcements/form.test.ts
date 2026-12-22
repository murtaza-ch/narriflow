import { describe, expect, test } from "bun:test";
import { announcementForm, EMPTY_ANNOUNCEMENT, readAnnouncementForm } from "./form";

const filled = { ...EMPTY_ANNOUNCEMENT, title: "Maintenance", body: "Exports pause at noon." };

describe("announcement form", () => {
  test("typed times are UTC, and survive a round trip through a saved row", () => {
    const { input } = readAnnouncementForm({ ...filled, startsAt: "2026-12-24T12:00", endsAt: "2026-12-24T13:30" });
    expect(input).toMatchObject({ startsAt: "2026-12-24T12:00:00.000Z", endsAt: "2026-12-24T13:30:00.000Z" });
    const saved = announcementForm({
      ...input!,
      id: "a",
      state: "draft",
      publishedAt: null,
      createdAt: "2026-12-22T00:00:00.000Z",
      updatedAt: "2026-12-22T00:00:00.000Z",
    });
    expect(saved).toEqual({ ...filled, startsAt: "2026-12-24T12:00", endsAt: "2026-12-24T13:30" });
  });

  test("empty link and time fields are saved as none", () => {
    expect(readAnnouncementForm(filled).input).toMatchObject({ linkLabel: null, linkUrl: null, startsAt: null, endsAt: null });
  });

  test("says what is wrong", () => {
    expect(readAnnouncementForm({ ...filled, title: " " }).problem).toBe("Write a title.");
    expect(readAnnouncementForm({ ...filled, linkLabel: "Read" }).problem).toBe("A link needs both a label and an address.");
    expect(
      readAnnouncementForm({ ...filled, startsAt: "2026-12-24T12:00", endsAt: "2026-12-24T12:00" }).problem,
    ).toBe("The end must be after the start.");
  });
});
