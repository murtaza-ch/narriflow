import { Link as ChakraLink, Text } from "@chakra-ui/react";
import type { AdminJobKind, AdminJobRow } from "@narriflow/validators/admin/jobs";
import { Link } from "@tanstack/react-router";
import { CopyableId } from "../../components/copyable-id";
import { RelativeTime } from "../../components/relative-time";
import { createResourceColumns } from "../../components/table/columns";
import { formatNumber } from "../../lib/format";
import { formatDuration } from "./format";
import { JobActions, type RefundSlot } from "./job-actions";
import { JobError } from "./job-error";
import { KINDS, typeLabel } from "./kinds";
import { JobStatusBadge } from "./status";

const column = createResourceColumns<AdminJobRow>();

export function creditsText(credits: AdminJobRow["credits"]): string {
  if (!credits) return "—";
  const amount = credits.settled === null ? "" : ` · ${formatNumber(credits.settled)}`;
  return `${credits.state}${amount}`;
}

/** `workspace` is off where every row belongs to the same one. */
export function jobColumns(kind: AdminJobKind, options: { workspace: boolean; refund?: RefundSlot }) {
  const view = KINDS[kind];
  return column.columns([
    column.accessor((job) => job.project.title, {
      id: "project",
      header: "Project",
      cell: (cell) => cell.getValue(),
    }),
    ...(options.workspace
      ? [
          column.accessor((job) => job.workspace.name, {
            id: "workspace",
            header: "Workspace",
            meta: { mobile: "detail" },
            cell: (cell) => (
              <ChakraLink asChild>
                <Link to="/workspaces/$id" params={{ id: cell.row.original.workspace.id }}>
                  {cell.getValue()}
                </Link>
              </ChakraLink>
            ),
          }),
        ]
      : []),
    column.accessor("type", {
      header: view.typeHeader,
      cell: (cell) => typeLabel(cell.getValue()),
    }),
    column.accessor("status", {
      header: "Status",
      meta: { mobile: "status" },
      cell: (cell) => <JobStatusBadge status={cell.getValue()} stuck={cell.row.original.stuck} />,
    }),
    ...(kind === "posts"
      ? [
          column.accessor("account", { header: "Account", cell: (cell) => cell.getValue() ?? "—" }),
          column.accessor("scheduledFor", {
            header: "Scheduled for",
            cell: (cell) => <RelativeTime value={cell.getValue()} />,
          }),
        ]
      : []),
    ...(kind === "runs" || kind === "exports"
      ? [
          column.accessor("progress", {
            header: "Progress",
            meta: { align: "end" },
            cell: (cell) => `${cell.getValue() ?? 0}%`,
          }),
        ]
      : []),
    ...(kind === "renders"
      ? [
          column.accessor("waitingSince", {
            header: "Waiting for permit",
            cell: (cell) => <RelativeTime value={cell.getValue()} />,
          }),
        ]
      : []),
    column.accessor("attempts", {
      header: view.attemptsHeader,
      meta: { align: "end" },
      cell: (cell) => formatNumber(cell.getValue()),
    }),
    column.accessor("errorCode", { header: "Error", cell: (cell) => <JobError code={cell.getValue()} /> }),
    column.accessor((job) => job.project.durationSeconds, {
      id: "duration",
      header: "Video length",
      meta: { align: "end" },
      cell: (cell) => formatDuration(cell.getValue()),
    }),
    column.accessor((job) => job.credits?.state ?? null, {
      id: "credits",
      header: "Credits",
      cell: (cell) => <Text whiteSpace="nowrap">{creditsText(cell.row.original.credits)}</Text>,
    }),
    column.accessor("updatedAt", {
      header: "Updated",
      meta: { sortField: "updatedAt", mobile: "detail", mobileLabel: "Updated" },
      cell: (cell) => <RelativeTime value={cell.getValue()} />,
    }),
    column.accessor("createdAt", { header: "Created", cell: (cell) => <RelativeTime value={cell.getValue()} /> }),
    column.accessor("id", {
      header: "ID",
      meta: { hidden: true },
      cell: (cell) => <CopyableId value={cell.getValue()} />,
    }),
    column.display({
      id: "actions",
      header: "Actions",
      cell: (cell) => <JobActions job={cell.row.original} refund={options.refund} />,
    }),
  ]);
}
