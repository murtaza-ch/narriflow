import { Stack, Text } from "@chakra-ui/react";
import type { AdminWorkspaceProjectRow } from "@narriflow/validators/admin/jobs";
import { Banknote } from "lucide-react";
import { ActionsMenu } from "../../components/actions-menu";
import { CopyableId } from "../../components/copyable-id";
import { RelativeTime } from "../../components/relative-time";
import { createResourceColumns } from "../../components/table/columns";
import { Identity } from "../../components/table/identity";
import { ToneBadge } from "../../components/tone-badge";
import { formatNumber } from "../../lib/format";
import { words } from "../../lib/words";
import { creditsWords } from "./diagnosis";
import { formatDuration } from "./format";
import { type RefundTarget, refundLabel, refundTarget } from "./job-actions";
import { causeWords } from "./words";

const column = createResourceColumns<AdminWorkspaceProjectRow>();

const SOURCES: Record<string, string> = { upload: "Upload", youtube: "YouTube", rss: "RSS", link: "Link", zoom: "Zoom" };
const source = (type: string) => SOURCES[type] ?? words(type);

function ImportStatus({ project }: { project: AdminWorkspaceProjectRow }) {
  const reason = project.errorCode ? causeWords(project.errorCode) : null;
  return (
    <Stack gap="0.5" align={{ base: "flex-end", md: "flex-start" }} minW="0">
      <ToneBadge tone={project.ingestStatus === "failed" ? "danger" : "neutral"}>{words(project.ingestStatus)}</ToneBadge>
      {reason ? (
        <Text display={{ base: "none", md: "block" }} maxW="full" fontSize="12px" lineHeight="16px" truncate title={reason}>
          {reason}
        </Text>
      ) : null}
    </Stack>
  );
}

/** `refund` is left out when staff are offered none. */
export function projectColumns(workspaceId: string, refund?: (target: RefundTarget) => void) {
  return column.columns([
    column.accessor("title", {
      header: "Project",
      meta: { lines: 2, width: "340px" },
      cell: (cell) => {
        const project = cell.row.original;
        return (
          <>
            <Identity title={cell.getValue()} detail={`${source(project.sourceType)} · ${formatDuration(project.durationSeconds)}`} />
            {project.errorCode ? (
              <Text display={{ base: "block", md: "none" }} fontSize="12px" lineHeight="16px" fontWeight="400" truncate>
                {causeWords(project.errorCode)}
              </Text>
            ) : null}
          </>
        );
      },
    }),
    column.accessor("ingestStatus", {
      header: "Import",
      meta: { mobile: "status", lines: 2, width: "280px" },
      cell: (cell) => <ImportStatus project={cell.row.original} />,
    }),
    column.accessor("clips", { header: "Clips", meta: { align: "end", width: "80px" }, cell: (cell) => formatNumber(cell.getValue()) }),
    column.accessor((project) => project.credits?.state ?? null, {
      id: "credits",
      header: "Credits",
      meta: { width: "128px" },
      cell: (cell) => <Text whiteSpace="nowrap">{creditsWords(cell.row.original.credits)}</Text>,
    }),
    column.accessor("expiresAt", { header: "Expires", cell: (cell) => <RelativeTime value={cell.getValue()} withTime /> }),
    column.accessor("createdAt", {
      header: "Created",
      meta: { sortField: "createdAt", mobile: "detail", mobileLabel: "Created" },
      cell: (cell) => <RelativeTime value={cell.getValue()} />,
    }),
    column.accessor("sourceType", { header: "Source", meta: { hidden: true }, cell: (cell) => source(cell.getValue()) }),
    column.accessor("durationSeconds", {
      header: "Video length",
      meta: { align: "end", hidden: true },
      cell: (cell) => formatDuration(cell.getValue()),
    }),
    column.accessor("errorCode", {
      header: "Error code",
      meta: { hidden: true },
      cell: (cell) => (
        <Text fontFamily="mono" fontSize="12px" color="fg.muted">
          {cell.getValue() ?? "—"}
        </Text>
      ),
    }),
    column.accessor("id", {
      header: "Project ID",
      meta: { hidden: true },
      cell: (cell) => <CopyableId value={cell.getValue()} label="project ID" />,
    }),
    column.display({
      id: "actions",
      header: "Actions",
      cell: (cell) => {
        const project = cell.row.original;
        const target = refund ? refundTarget({ id: workspaceId }, project, project.credits) : null;
        return target ? (
          <ActionsMenu
            iconOnly
            label={`Actions for ${project.title}`}
            groups={[
              {
                actions: [
                  {
                    key: "refund",
                    label: refundLabel(target.credits),
                    icon: Banknote,
                    permission: "usage.refund",
                    onSelect: () => refund?.(target),
                  },
                ],
              },
            ]}
          />
        ) : null;
      },
    }),
  ]);
}
