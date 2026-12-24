import { isApiErrorCode, type WorkspaceScope } from "@narriflow/api-client";
import { exportCommands, type ExportsClient, invalidateAfterExportDeleted } from "@narriflow/api-client/exports";
import { CLIP_EXPORT_RESOLUTION_LABELS, type ClipExportResolution } from "@narriflow/validators";
import { useQueryClient } from "@tanstack/react-query";
import { formatDateTime } from "@/lib/format";
import { useConfirmedDelete } from "./confirmed-delete";

export interface DeletableExport {
  id: string;
  projectId: string;
  /** The clip's title, or its hook when it has none. */
  clipName: string;
  /** Every format the export holds, such as "9:16". */
  ratios: string[];
  resolution: string;
  createdAt: string;
}

/** Deleting one export, from the Exports page and from its own page. */
export function useDeleteExport({ client, scope, onDeleted }: { client: ExportsClient; scope: WorkspaceScope; onDeleted?: () => void }) {
  const queryClient = useQueryClient();
  return useConfirmedDelete<DeletableExport>({
    question: ({ clipName, ratios, resolution, createdAt }) => ({
      title: `Delete this export of "${clipName}"?`,
      // A clip often has several exports: this is what tells them apart.
      detail: `${ratios.join(", ")} · ${CLIP_EXPORT_RESOLUTION_LABELS[resolution as ClipExportResolution] ?? resolution} · ${formatDateTime(createdAt)}`,
      description: "This permanently deletes its video files and share links. The clip stays in your project. This can't be undone.",
      confirmLabel: "Delete export",
    }),
    remove: async ({ id }) => {
      try {
        await exportCommands.remove(client, id);
      } catch (error) {
        if (!isApiErrorCode(error, "export_not_found")) throw error;
      }
    },
    refresh: ({ id, projectId }) => invalidateAfterExportDeleted(queryClient, scope, projectId, id),
    deletedMessage: "Export deleted",
    failedMessage: "The export could not be deleted. Please try again.",
    onDeleted,
  });
}
