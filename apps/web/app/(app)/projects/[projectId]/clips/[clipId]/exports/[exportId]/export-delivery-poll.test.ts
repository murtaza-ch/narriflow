import { describe, expect, test } from "bun:test";
import { DOWN_READ_MS, LIVE_READ_MS } from "@narriflow/api-client/progress";
import { ACTIVE_EXPORT_STATUSES, FILE_URL_REFRESH_MS, exportRefreshMs } from "./export-delivery-poll";

/** Snapshot file URLs are signed for one hour. */
const SNAPSHOT_URL_TTL_MS = 60 * 60_000;

describe("the export page's refresh", () => {
  test("an active export reads at most once a minute with its stream up, twice with it down", () => {
    for (const status of ["queued", "rendering"] as const) {
      const up = exportRefreshMs({ status, streamDown: false, hasFiles: false }) as number;
      expect(up).toBeGreaterThanOrEqual(LIVE_READ_MS);
      expect(up).toBeLessThanOrEqual(LIVE_READ_MS * 1.5);
      const down = exportRefreshMs({ status, streamDown: true, hasFiles: true }) as number;
      expect(down).toBeGreaterThanOrEqual(DOWN_READ_MS);
      expect(down).toBeLessThanOrEqual(DOWN_READ_MS * 1.5);
    }
  });

  test("a partly ready export waits for a retry without a live read; its stream stays on and its links renew", () => {
    expect(exportRefreshMs({ status: "partial_ready", streamDown: false, hasFiles: false })).toBe(false);
    expect(exportRefreshMs({ status: "partial_ready", streamDown: true, hasFiles: false })).toBe(false);
    expect(exportRefreshMs({ status: "partial_ready", streamDown: false, hasFiles: true })).toBe(FILE_URL_REFRESH_MS);
    // A teammate's retry still arrives on the progress stream.
    expect(ACTIVE_EXPORT_STATUSES.has("partial_ready")).toBe(true);
  });

  test("a settled page holding files renews its links before they expire, stream or not", () => {
    expect(exportRefreshMs({ status: "ready", streamDown: false, hasFiles: true })).toBe(FILE_URL_REFRESH_MS);
    expect(exportRefreshMs({ status: "ready", streamDown: true, hasFiles: true })).toBe(FILE_URL_REFRESH_MS);
    // Aged past the refresh, the page has read a fresh snapshot while every link it holds is still valid.
    expect(FILE_URL_REFRESH_MS).toBeLessThan(SNAPSHOT_URL_TTL_MS);
  });

  test("a settled export without files, or a missing read, never repeats", () => {
    expect(exportRefreshMs({ status: "failed", streamDown: true, hasFiles: false })).toBe(false);
    expect(exportRefreshMs({ status: "ready", streamDown: false, hasFiles: false })).toBe(false);
    expect(exportRefreshMs({ status: undefined, streamDown: true, hasFiles: true })).toBe(false);
  });
});
