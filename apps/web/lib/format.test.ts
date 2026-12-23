import { expect, test } from "bun:test";
import { formatComingTime, formatDateInputInTimeZone, formatFileSize, formatUtcDateTime } from "./format";

test("derives date-input defaults from the workspace calendar day", () => {
  const instant = new Date("2026-09-02T22:30:00.000Z");

  expect(formatDateInputInTimeZone(instant, "America/Los_Angeles", 1)).toBe(
    "2026-09-03",
  );
  expect(formatDateInputInTimeZone(instant, "Asia/Karachi", 1)).toBe(
    "2026-09-04",
  );
  expect(formatDateInputInTimeZone(instant, "Not/A-Timezone", 1)).toBe("");
});

test("formats file sizes in KB, MB and GB, and nothing for a missing size", () => {
  expect(formatFileSize(null)).toBeNull();
  expect(formatFileSize(0)).toBeNull();
  expect(formatFileSize(500)).toBe("1 KB");
  expect(formatFileSize(340 * 1024)).toBe("340 KB");
  expect(formatFileSize(12.4 * 1024 * 1024)).toBe("12 MB");
  expect(formatFileSize(3.25 * 1024 * 1024)).toBe("3.3 MB");
  expect(formatFileSize(2.4 * 1024 ** 3)).toBe("2.4 GB");
});

test("formats instants in UTC whatever the viewer's zone", () => {
  expect(formatUtcDateTime("2026-11-04T14:32:00.000Z")).toBe("Nov 4, 2026 at 2:32 PM UTC");
});

test("names today and tomorrow in the viewer's time, across a month's end", () => {
  const now = new Date(2026, 11, 31, 15, 40).getTime();
  const shown = (date: Date) => formatComingTime(date, now).replace(/\u202f/g, " ");
  expect(shown(new Date(2026, 11, 31, 23, 59))).toBe("today, 11:59 PM");
  expect(shown(new Date(2027, 0, 1, 15, 40))).toBe("tomorrow, 3:40 PM");
  expect(shown(new Date(2027, 0, 2, 0, 5))).toBe("Jan 2, 12:05 AM");
  expect(formatComingTime("nonsense", now)).toBe("");
});
