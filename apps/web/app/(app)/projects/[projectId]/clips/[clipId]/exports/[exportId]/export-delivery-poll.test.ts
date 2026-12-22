import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { QueryClient, QueryObserver, environmentManager, focusManager } from "@tanstack/react-query";
import { DOWN_READ_MS, LIVE_READ_MS } from "@narriflow/api-client/progress";
import { ACTIVE_EXPORT_STATUSES, FILE_URL_REFRESH_MS, exportRefreshMs } from "./export-delivery-poll";

/** Snapshot file URLs are signed for one hour. */
const SNAPSHOT_URL_TTL_MS = 60 * 60_000;

type Status = "queued" | "rendering" | "partial_ready" | "ready" | "failed";
/** The export's query, just read (or, with no status, never answered). */
const read = (status: Status | undefined, hasFiles: boolean) =>
  ({ state: { data: status && { status, variants: [{ hasAsset: hasFiles }] }, dataUpdatedAt: Date.now(), errorUpdatedAt: 0 } });

describe("the export page's refresh", () => {
  test("an active export reads at most once a minute with its stream up, twice with it down", () => {
    for (const status of ["queued", "rendering"] as const) {
      const up = exportRefreshMs(read(status, false), false) as number;
      expect(up).toBeGreaterThan(LIVE_READ_MS - 1_000);
      expect(up).toBeLessThanOrEqual(LIVE_READ_MS * 1.5);
      const down = exportRefreshMs(read(status, true), true) as number;
      expect(down).toBeGreaterThan(DOWN_READ_MS - 1_000);
      expect(down).toBeLessThanOrEqual(DOWN_READ_MS * 1.5);
    }
  });

  test("a partly ready export waits for a retry without a live read; its stream stays on and its links renew", () => {
    expect(exportRefreshMs(read("partial_ready", false), false)).toBe(false);
    expect(exportRefreshMs(read("partial_ready", false), true)).toBe(false);
    expect(exportRefreshMs(read("partial_ready", true), false)).toBe(FILE_URL_REFRESH_MS);
    // A teammate's retry still arrives on the progress stream.
    expect(ACTIVE_EXPORT_STATUSES.has("partial_ready")).toBe(true);
  });

  test("a settled page holding files renews its links before they expire, stream or not", () => {
    expect(exportRefreshMs(read("ready", true), false)).toBe(FILE_URL_REFRESH_MS);
    expect(exportRefreshMs(read("ready", true), true)).toBe(FILE_URL_REFRESH_MS);
    // Aged past the refresh, the page has read a fresh snapshot while every link it holds is still valid.
    expect(FILE_URL_REFRESH_MS).toBeLessThan(SNAPSHOT_URL_TTL_MS);
  });

  test("a settled export without files, or a missing read, never repeats", () => {
    expect(exportRefreshMs(read("failed", false), true)).toBe(false);
    expect(exportRefreshMs(read("ready", false), false)).toBe(false);
    expect(exportRefreshMs(read(undefined, true), true)).toBe(false);
  });
});

describe("an export page that renders again every 5 s", () => {
  // Bun has no `window`, so query-core would treat it as a server and schedule no interval timers.
  beforeEach(() => { jest.useFakeTimers(); environmentManager.setIsServer(() => false); focusManager.setFocused(true); });
  afterEach(() => { jest.useRealTimers(); environmentManager.setIsServer(() => typeof window === "undefined"); focusManager.setFocused(undefined); });

  for (const [streamDown, fewest, most] of [[false, 6, 10], [true, 13, 20]] as const) {
    test(`still reads a rendering export on cadence, stream down=${streamDown}`, async () => {
      let reads = 0;
      // As the delivery client mounts it.
      const options = () => ({
        queryKey: ["export"],
        queryFn: async () => { reads += 1; return { status: "rendering" as const, variants: [{ hasAsset: false }] }; },
        refetchOnMount: false, refetchOnWindowFocus: false, refetchIntervalInBackground: false,
        refetchInterval: (query: Parameters<typeof exportRefreshMs>[0]) => exportRefreshMs(query, streamDown),
      });
      const observer = new QueryObserver(new QueryClient(), options());
      const stop = observer.subscribe(() => {});
      for (let elapsed = 0; elapsed < 10 * 60_000; elapsed += 250) {
        if (elapsed % 5_000 === 0) observer.setOptions(options());
        jest.advanceTimersByTime(250);
        for (let round = 0; round < 6; round += 1) await new Promise((resolve) => setImmediate(resolve));
      }
      expect(reads - 1).toBeGreaterThanOrEqual(fewest);
      expect(reads - 1).toBeLessThanOrEqual(most);
      stop();
    });
  }
});
