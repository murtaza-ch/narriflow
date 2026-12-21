import { liveReadDelayMs } from "@narriflow/api-client/progress";
import type { ClipExportSnapshot } from "@narriflow/validators";

/** Statuses whose formats may still change, by the worker or a retry: the page follows the progress stream. */
export const ACTIVE_EXPORT_STATUSES: ReadonlySet<string> = new Set(["queued", "rendering", "partial_ready"]);

/** Statuses the worker is still rendering, without anyone's action: the live read follows them. */
const RENDERING_EXPORT_STATUSES: ReadonlySet<string> = new Set(["queued", "rendering"]);

/**
 * The snapshot's file URLs are signed for one hour (less when the Project's
 * retention ends sooner). A page left open refreshes them well before that.
 */
export const FILE_URL_REFRESH_MS = 45 * 60_000;

/**
 * The export detail's `refetchInterval`, which runs only while the page is
 * visible. The Project's progress stream publishes every format that starts,
 * finishes or fails; while the export renders the live read bounds a missed
 * one (60 to 90 s, 30 to 45 s with the stream down). A partly ready export
 * waits for a retry, which the stream still reports. A settled page holding
 * files renews their signed links every 45 minutes so they never expire on
 * screen. Otherwise it never repeats.
 */
export function exportRefreshMs(
  state: { status: ClipExportSnapshot["status"] | undefined; streamDown: boolean; hasFiles: boolean },
  delayMs: (down: boolean) => number = liveReadDelayMs,
): number | false {
  if (state.status && RENDERING_EXPORT_STATUSES.has(state.status)) return delayMs(state.streamDown);
  return state.status && state.hasFiles ? FILE_URL_REFRESH_MS : false;
}
