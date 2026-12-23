import { type LiveReadQuery, liveRead } from "@narriflow/api-client/progress";
import type { ClipExportSnapshot, EditorPackageView } from "@narriflow/validators";

/** The part of the export detail its refresh reads. */
type ExportRefreshData = { status: ClipExportSnapshot["status"]; variants: readonly { hasAsset: boolean }[]; editorPackages: readonly Pick<EditorPackageView, "status">[] };

/** Statuses whose formats may still change, by the worker or a retry: the page follows the progress stream. */
export const ACTIVE_EXPORT_STATUSES: ReadonlySet<string> = new Set(["queued", "rendering", "partial_ready"]);

/** Statuses the worker is still rendering, without anyone's action: the live read follows them. */
const RENDERING_EXPORT_STATUSES: ReadonlySet<string> = new Set(["queued", "rendering"]);

/** Whether an editor package of any format is being made: the page follows it as it does a render. */
export function packagesPreparing(data: Pick<ExportRefreshData, "editorPackages">): boolean {
  return data.editorPackages.some((item) => item.status === "preparing");
}

/**
 * The snapshot's file URLs are signed for one hour (less when the Project's
 * retention ends sooner). A page left open refreshes them well before that.
 */
export const FILE_URL_REFRESH_MS = 45 * 60_000;

/**
 * The export detail's `refetchInterval`, which runs only while the page is
 * visible. The Project's progress stream publishes every format that starts,
 * finishes or fails; while the export or an editor package of it is
 * being made the live read bounds a missed one (60 to 90 s, 30 to 45 s with the stream down). A partly ready export
 * waits for a retry, which the stream still reports. A settled page holding
 * files renews their signed links every 45 minutes so they never expire on
 * screen. Otherwise it never repeats.
 */
export function exportRefreshMs(query: LiveReadQuery<ExportRefreshData>, streamDown: boolean): number | false {
  const live = liveRead<ExportRefreshData>({ inFlight: (data) => data !== undefined && (RENDERING_EXPORT_STATUSES.has(data.status) || packagesPreparing(data)), down: streamDown }).refetchInterval(query);
  return live || (query.state.data?.variants.some((variant) => variant.hasAsset) ? FILE_URL_REFRESH_MS : false);
}
