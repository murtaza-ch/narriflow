import { describe, expect, test } from "bun:test";
import { FILE_URL_REFRESH_MS, exportFallbackPollMs } from "./export-delivery-poll";

describe("the export page's fallback poll", () => {
  test("polls an active export while the progress stream is not current, and only renews file URLs while it is", () => {
    for (const status of ["queued", "rendering", "partial_ready"] as const) {
      expect(exportFallbackPollMs({ status, streamOpen: false })).toBe(10_000);
      expect(exportFallbackPollMs({ status, streamOpen: true })).toBe(FILE_URL_REFRESH_MS);
    }
    // Before the 15-minute file URLs expire.
    expect(FILE_URL_REFRESH_MS).toBeLessThan(15 * 60_000);
  });

  test("a settled export or a missing read never polls", () => {
    for (const status of ["ready", "failed", undefined] as const) {
      expect(exportFallbackPollMs({ status, streamOpen: false })).toBe(false);
      expect(exportFallbackPollMs({ status, streamOpen: true })).toBe(false);
    }
  });
});
