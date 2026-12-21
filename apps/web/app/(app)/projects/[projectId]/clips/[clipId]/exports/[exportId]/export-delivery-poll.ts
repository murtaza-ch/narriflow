import { progressFallbackDelayMs } from "@narriflow/api-client/progress";
import type { ClipExportSnapshot } from "@narriflow/validators";

/** Statuses whose formats may still change. */
export const ACTIVE_EXPORT_STATUSES: ReadonlySet<string> = new Set(["queued", "rendering", "partial_ready"]);

/**
 * The snapshot's file URLs are signed for one hour (less when the Project's
 * retention ends sooner). A page left open refreshes them well before that.
 */
export const FILE_URL_REFRESH_MS = 45 * 60_000;

/**
 * The export detail's `refetchInterval`, which runs only while the page is
 * visible. The Project's progress stream publishes every format that starts,
 * finishes or fails, so an active export is read again on the shared
 * stream-down cadence only while that stream is known down. A page holding
 * files renews their signed links every 45 minutes so they never expire on
 * screen. Otherwise it never repeats.
 */
export function exportRefreshMs(
  state: { status: ClipExportSnapshot["status"] | undefined; streamDown: boolean; hasFiles: boolean },
  random: () => number = Math.random,
): number | false {
  if (state.status && ACTIVE_EXPORT_STATUSES.has(state.status) && state.streamDown) return progressFallbackDelayMs(random);
  return state.status && state.hasFiles ? FILE_URL_REFRESH_MS : false;
}
