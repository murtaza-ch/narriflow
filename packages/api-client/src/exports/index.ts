import type { ExportsRoutes } from "@narriflow/api/types/exports";
import { type RpcTransport, createRpcClient } from "../rpc";

export type { ExportsRoutes };
export type { EditorPackageDownload, EditorPackageView } from "@narriflow/validators/api/exports";

/** Typed client for the exports routes. Pass a bound transport (`runtime.transport.scoped(scope)`). */
export function createExportsClient(transport: RpcTransport) {
  return createRpcClient<ExportsRoutes>(transport);
}

export type ExportsClient = ReturnType<typeof createExportsClient>;

export {
  EXPORT_ATTACHMENT_MAX_BYTES,
  fetchSubtitleFile,
  type ExportAttachment,
} from "./attachments";
export {
  exportCommands,
  exportMutationOptions,
  invalidateAfterExportChange,
  invalidateAfterExportDeleted,
  invalidateWorkspaceExports,
} from "./mutations";
export {
  EXPORT_RESOURCES,
  RENDERING_EXPORT_STATUSES,
  exportQueries,
  rendersActive,
  type ClipExportDetailData,
  type CurrentProjectExportsData,
  type ExportBundleData,
  type ExportBundleListData,
  type ExportDownloadGrantData,
  type ProjectRenderStatesData,
  type WorkspaceExportPageData,
  type WorkspaceExportProjectsData,
} from "./queries";
