import type { ClipExportSnapshot } from "@narriflow/validators";

/** Statuses whose formats may still change. */
export const ACTIVE_EXPORT_STATUSES: ReadonlySet<string> = new Set(["queued", "rendering", "partial_ready"]);

/** Covers only a stream that is down: an open stream publishes every format that starts, finishes or fails. */
const STREAMLESS_POLL_MS = 10_000;
/** The snapshot's file URLs expire in 15 minutes. A current stream that stays quiet still renews them before then. */
export const FILE_URL_REFRESH_MS = 10 * 60_000;

/**
 * The export detail's `refetchInterval` while the export is active: every 10 s
 * while the progress stream is not current, and only to renew file URLs while
 * it is, since the stream's events refresh the read.
 */
export function exportFallbackPollMs(state: { status: ClipExportSnapshot["status"] | undefined; streamOpen: boolean }): number | false {
  if (!state.status || !ACTIVE_EXPORT_STATUSES.has(state.status)) return false;
  return state.streamOpen ? FILE_URL_REFRESH_MS : STREAMLESS_POLL_MS;
}
