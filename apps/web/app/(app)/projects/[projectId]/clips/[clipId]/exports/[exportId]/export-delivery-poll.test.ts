import { describe, expect, test } from "bun:test";
import { exportFallbackPollMs } from "./export-delivery-poll";

describe("the export page's fallback poll", () => {
  test("runs only while the export is active and the progress stream is not open", () => {
    for (const status of ["queued", "rendering", "partial_ready"] as const) {
      expect(exportFallbackPollMs({ status, streamOpen: false })).toBe(10_000);
      expect(exportFallbackPollMs({ status, streamOpen: true })).toBe(false);
    }
  });

  test("a settled export or a missing read never polls", () => {
    for (const status of ["ready", "failed", undefined] as const) {
      expect(exportFallbackPollMs({ status, streamOpen: false })).toBe(false);
      expect(exportFallbackPollMs({ status, streamOpen: true })).toBe(false);
    }
  });
});
