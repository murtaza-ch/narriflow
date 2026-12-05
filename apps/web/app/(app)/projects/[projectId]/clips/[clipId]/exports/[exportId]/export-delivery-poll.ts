import type { ClipExportSnapshot } from "@narriflow/validators";

/** Statuses whose formats may still change. */
export const ACTIVE_EXPORT_STATUSES: ReadonlySet<string> = new Set(["queued", "rendering", "partial_ready"]);

/** Covers only a stream that is down: an open stream publishes every format that starts, finishes or fails. */
const STREAMLESS_POLL_MS = 10_000;

/** The export detail's `refetchInterval`: poll an active export only while the progress stream is not open. */
export function exportFallbackPollMs(state: { status: ClipExportSnapshot["status"] | undefined; streamOpen: boolean }): number | false {
  return state.status && ACTIVE_EXPORT_STATUSES.has(state.status) && !state.streamOpen ? STREAMLESS_POLL_MS : false;
}
