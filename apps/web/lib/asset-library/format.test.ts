import { describe, expect, test } from "bun:test";
import { formatDuration, formatStorage, formatStorageLimit, splitFileName, truncateFileName } from "./format";

const MB = 1024 * 1024;
const GB = 1024 * MB;

describe("formatStorage", () => {
  test("MB under 1 GB, one decimal in GB, whole GB from 100 GB", () => {
    expect(formatStorage(0)).toBe("0 MB");
    expect(formatStorage(512 * MB)).toBe("512 MB");
    expect(formatStorage(GB)).toBe("1.0 GB");
    expect(formatStorage(12.4 * GB)).toBe("12.4 GB");
    expect(formatStorage(182 * GB)).toBe("182 GB");
  });

  test("never writes 1024 MB or 100.0 GB", () => {
    expect(formatStorage(GB - 1)).toBe("1.0 GB");
    expect(formatStorage(99.97 * GB)).toBe("100 GB");
  });

  test("negative or broken input reads as nothing", () => {
    expect(formatStorage(-5)).toBe("0 MB");
    expect(formatStorage(Number.NaN)).toBe("0 MB");
  });

  test("limits drop a trailing .0", () => {
    expect(formatStorageLimit(100 * GB)).toBe("100 GB");
    expect(formatStorageLimit(250 * GB)).toBe("250 GB");
    expect(formatStorageLimit(2 * GB)).toBe("2 GB");
    expect(formatStorageLimit(1.5 * GB)).toBe("1.5 GB");
  });
});

describe("formatDuration", () => {
  test("m:ss under an hour, h:mm:ss from an hour", () => {
    expect(formatDuration(0)).toBe("0:00");
    expect(formatDuration(42)).toBe("0:42");
    expect(formatDuration(41.6)).toBe("0:42");
    expect(formatDuration(725)).toBe("12:05");
    expect(formatDuration(3599.4)).toBe("59:59");
    expect(formatDuration(3600)).toBe("1:00:00");
    expect(formatDuration(3723)).toBe("1:02:03");
  });
});

describe("file names", () => {
  test("split keeps the extension with its dot", () => {
    expect(splitFileName("launch.mp4")).toEqual({ stem: "launch", extension: ".mp4" });
    expect(splitFileName("a.b.final.png")).toEqual({ stem: "a.b.final", extension: ".png" });
    expect(splitFileName(".env")).toEqual({ stem: ".env", extension: "" });
    expect(splitFileName("noext")).toEqual({ stem: "noext", extension: "" });
    expect(splitFileName("v1.final draft")).toEqual({ stem: "v1.final draft", extension: "" });
  });

  test("truncation keeps the extension visible", () => {
    expect(truncateFileName("short.mp4", 20)).toBe("short.mp4");
    const long = `${"x".repeat(200)}.mp4`;
    const cut = truncateFileName(long, 24);
    expect(Array.from(cut).length).toBe(24);
    expect(cut.endsWith("….mp4")).toBe(true);
    expect(truncateFileName("abcdefghijklmnop", 8)).toBe("abcdefg…");
  });
});
