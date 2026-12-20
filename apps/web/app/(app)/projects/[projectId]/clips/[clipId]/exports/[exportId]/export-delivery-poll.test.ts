import { describe, expect, test } from "bun:test";
import { FILE_URL_REFRESH_MS, STREAM_SAFETY_POLL_MS, exportFallbackPollMs } from "./export-delivery-poll";

/** Snapshot file URLs are signed for one hour. */
const SNAPSHOT_URL_TTL_MS = 60 * 60_000;

describe("the export page's refresh", () => {
  test("polls an active export every 10 s without a current stream and every 60 s with one", () => {
    for (const status of ["queued", "rendering", "partial_ready"] as const) {
      expect(exportFallbackPollMs({ status, streamOpen: false, hasFiles: false })).toBe(10_000);
      expect(exportFallbackPollMs({ status, streamOpen: true, hasFiles: true })).toBe(STREAM_SAFETY_POLL_MS);
    }
  });

  test("a ready page left visible renews its links before they expire", () => {
    const interval = exportFallbackPollMs({ status: "ready", streamOpen: false, hasFiles: true });
    expect(interval).toBe(FILE_URL_REFRESH_MS);
    // Aged past the refresh, the page has read a fresh snapshot while every link it holds is still valid.
    expect(FILE_URL_REFRESH_MS).toBeLessThan(SNAPSHOT_URL_TTL_MS);
  });

  test("a settled export without files, or a missing read, never polls", () => {
    expect(exportFallbackPollMs({ status: "failed", streamOpen: false, hasFiles: false })).toBe(false);
    expect(exportFallbackPollMs({ status: "ready", streamOpen: true, hasFiles: false })).toBe(false);
    expect(exportFallbackPollMs({ status: undefined, streamOpen: false, hasFiles: true })).toBe(false);
  });
});
