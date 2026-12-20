import type { ClipExportSnapshot } from "@narriflow/validators";

/** Statuses whose formats may still change. */
export const ACTIVE_EXPORT_STATUSES: ReadonlySet<string> = new Set(["queued", "rendering", "partial_ready"]);

/** Covers only a stream that is down: an open stream publishes every format that starts, finishes or fails. */
const STREAMLESS_POLL_MS = 10_000;
/** A slow safety net under a current stream, for an event that landed during the read it should refresh. */
export const STREAM_SAFETY_POLL_MS = 60_000;
/**
 * The snapshot's file URLs are signed for one hour (less when the Project's
 * retention ends sooner). A page left open refreshes them well before that.
 */
export const FILE_URL_REFRESH_MS = 45 * 60_000;

/**
 * The export detail's `refetchInterval`, which runs only while the page is
 * visible: an active export every 10 s while the progress stream is not current
 * and every 60 s while it is; a settled export with files every 45 minutes, so
 * its links never expire on screen; otherwise never.
 */
export function exportFallbackPollMs(state: {
  status: ClipExportSnapshot["status"] | undefined;
  streamOpen: boolean;
  hasFiles: boolean;
}): number | false {
  if (state.status && ACTIVE_EXPORT_STATUSES.has(state.status)) return state.streamOpen ? STREAM_SAFETY_POLL_MS : STREAMLESS_POLL_MS;
  return state.status && state.hasFiles ? FILE_URL_REFRESH_MS : false;
}
