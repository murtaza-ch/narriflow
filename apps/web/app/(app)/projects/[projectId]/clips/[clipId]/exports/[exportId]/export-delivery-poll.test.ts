import { describe, expect, test } from "bun:test";
import { PROGRESS_FALLBACK_POLL_MS } from "@narriflow/api-client/progress";
import { FILE_URL_REFRESH_MS, exportRefreshMs } from "./export-delivery-poll";

/** Snapshot file URLs are signed for one hour. */
const SNAPSHOT_URL_TTL_MS = 60 * 60_000;

describe("the export page's refresh", () => {
  test("an active export repeats only while its stream is known down, on the shared 30 to 45 s cadence", () => {
    for (const status of ["queued", "rendering", "partial_ready"] as const) {
      expect(exportRefreshMs({ status, streamDown: false, hasFiles: false })).toBe(false);
      expect(exportRefreshMs({ status, streamDown: true, hasFiles: false }, () => 0)).toBe(PROGRESS_FALLBACK_POLL_MS);
      expect(exportRefreshMs({ status, streamDown: true, hasFiles: true }, () => 1)).toBe(PROGRESS_FALLBACK_POLL_MS * 1.5);
    }
  });

  test("a page holding files renews its links before they expire, stream or not", () => {
    expect(exportRefreshMs({ status: "ready", streamDown: false, hasFiles: true })).toBe(FILE_URL_REFRESH_MS);
    expect(exportRefreshMs({ status: "partial_ready", streamDown: false, hasFiles: true })).toBe(FILE_URL_REFRESH_MS);
    // Aged past the refresh, the page has read a fresh snapshot while every link it holds is still valid.
    expect(FILE_URL_REFRESH_MS).toBeLessThan(SNAPSHOT_URL_TTL_MS);
  });

  test("a settled export without files, or a missing read, never repeats", () => {
    expect(exportRefreshMs({ status: "failed", streamDown: true, hasFiles: false })).toBe(false);
    expect(exportRefreshMs({ status: "ready", streamDown: false, hasFiles: false })).toBe(false);
    expect(exportRefreshMs({ status: undefined, streamDown: true, hasFiles: true })).toBe(false);
  });
});
