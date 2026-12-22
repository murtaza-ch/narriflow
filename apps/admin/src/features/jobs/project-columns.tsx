import { Text } from "@chakra-ui/react";
import type { AdminWorkspaceProjectRow } from "@narriflow/validators/admin/jobs";
import { CopyableId } from "../../components/copyable-id";
import { RelativeTime } from "../../components/relative-time";
import { createResourceColumns } from "../../components/table/columns";
import { formatNumber } from "../../lib/format";
import { creditsText } from "./columns";
import { formatDuration } from "./format";
import { type RefundSlot, refundTarget, RowControls } from "./job-actions";
import { JobError } from "./job-error";

const column = createResourceColumns<AdminWorkspaceProjectRow>();

const SOURCES: Record<string, string> = { upload: "Upload", youtube: "YouTube", rss: "RSS", link: "Link", zoom: "Zoom" };

export function projectColumns(workspaceId: string, refund?: RefundSlot) {
  return column.columns([
    column.accessor("title", { header: "Project", cell: (cell) => cell.getValue() }),
    column.accessor("sourceType", { header: "Source", meta: { mobile: "detail" }, cell: (cell) => SOURCES[cell.getValue()] ?? cell.getValue() }),
    column.accessor("durationSeconds", {
      header: "Video length",
      meta: { align: "end" },
      cell: (cell) => formatDuration(cell.getValue()),
    }),
    column.accessor("ingestStatus", { header: "Import status", meta: { mobile: "status" }, cell: (cell) => cell.getValue() }),
    column.accessor("errorCode", { header: "Error", cell: (cell) => <JobError code={cell.getValue()} /> }),
    column.accessor("clips", { header: "Clips", meta: { align: "end" }, cell: (cell) => formatNumber(cell.getValue()) }),
    column.accessor((project) => project.credits?.state ?? null, {
      id: "credits",
      header: "Credits",
      cell: (cell) => <Text whiteSpace="nowrap">{creditsText(cell.row.original.credits)}</Text>,
    }),
    column.accessor("expiresAt", { header: "Expires", cell: (cell) => <RelativeTime value={cell.getValue()} /> }),
    column.accessor("createdAt", {
      header: "Created",
      meta: { sortField: "createdAt", mobile: "detail" },
      cell: (cell) => <RelativeTime value={cell.getValue()} />,
    }),
    column.accessor("id", { header: "ID", meta: { hidden: true }, cell: (cell) => <CopyableId value={cell.getValue()} /> }),
    column.display({
      id: "actions",
      header: "Actions",
      cell: (cell) => {
        const project = cell.row.original;
        const target = refund ? refundTarget(workspaceId, project.id, project.credits) : null;
        return target ? <RowControls>{refund?.(target)}</RowControls> : null;
      },
    }),
  ]);
}
