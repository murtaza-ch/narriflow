import { Box, Link as ChakraLink, Stack, Text } from "@chakra-ui/react";
import type { AdminJobKind, AdminJobRow } from "@narriflow/validators/admin/jobs";
import { Link } from "@tanstack/react-router";
import { ActionsMenu } from "../../components/actions-menu";
import { CopyableId } from "../../components/copyable-id";
import { RelativeTime } from "../../components/relative-time";
import { createResourceColumns } from "../../components/table/columns";
import { Identity } from "../../components/table/identity";
import { formatNumber } from "../../lib/format";
import { creditsWords, reasonLine, waitingForCapacity } from "./diagnosis";
import { formatDuration } from "./format";
import { type JobChoice, jobMenu, type RefundSlot } from "./job-actions";
import { KINDS } from "./kinds";
import { JobStatusBadge } from "./status";
import { typeLabel } from "./words";

const column = createResourceColumns<AdminJobRow>();

/** Full width at 1440; narrower screens keep the reason in view beside the name. */
const WIDTH = {
  identity: "clamp(180px, calc(24vw - 66px), 280px)",
  status: "clamp(170px, calc(33vw - 190px), 300px)",
  /** A post also shows its account. */
  postStatus: "clamp(170px, calc(33vw - 230px), 260px)",
  date: "150px",
};

/** Enough of the ID to tell one job of a Project from another. */
const suffix = (id: string) => id.slice(-6);

/** A record's name, one line under it and, on a phone, why it is where it is. */
function JobIdentity({ job, title, detail }: { job: AdminJobRow; title: string; detail?: React.ReactNode }) {
  const reason = reasonLine(job);
  return (
    <>
      <Identity title={title} detail={detail} />
      {reason ? (
        <Text display={{ base: "block", md: "none" }} fontSize="12px" lineHeight="16px" color="fg" fontWeight="400" truncate>
          {reason}
        </Text>
      ) : null}
    </>
  );
}

function StatusCell({ job }: { job: AdminJobRow }) {
  const reason = reasonLine(job);
  return (
    <Stack gap="0.5" align={{ base: "flex-end", md: "flex-start" }} minW="0">
      <JobStatusBadge status={job.status} stuck={job.stuck} waiting={waitingForCapacity(job)} />
      {reason ? (
        <Text
          display={{ base: "none", md: "block" }}
          maxW="full"
          fontSize="12px"
          lineHeight="16px"
          // The cause of a failure is what the row is read for.
          color={job.errorCode ? "fg" : "fg.muted"}
          truncate
          title={reason}
        >
          {reason}
        </Text>
      ) : null}
    </Stack>
  );
}

export interface JobColumnOptions {
  /** Off where every row belongs to the same Workspace. */
  workspace: boolean;
  refund?: RefundSlot;
  choose(choice: JobChoice): void;
  openWorkspace?(id: string): void;
  /** A tablet or a small laptop: the columns that would push the time off screen start hidden. */
  compact?: boolean;
}

export function jobColumns(kind: AdminJobKind, options: JobColumnOptions) {
  const view = KINDS[kind];
  const imports = kind === "imports";
  const posts = kind === "posts";
  const renders = kind === "renders";

  const identity = posts
    ? column.accessor((job) => job.account ?? "No account", {
        id: "account",
        header: "Account",
        meta: { lines: 2, width: "clamp(150px, 15vw, 210px)" },
        cell: (cell) => <JobIdentity job={cell.row.original} title={cell.getValue()} detail={typeLabel(cell.row.original.type)} />,
      })
    : column.accessor((job) => job.project.title, {
        id: "project",
        header: "Project",
        meta: { lines: 2, width: WIDTH.identity },
        cell: (cell) => {
          const job = cell.row.original;
          const code = renders ? (
            <Box as="span" fontFamily="mono">
              #{suffix(job.id)}
            </Box>
          ) : null;
          return (
            <JobIdentity
              job={job}
              title={cell.getValue()}
              detail={
                options.workspace && code ? (
                  // The suffix first: a long Workspace name is what gets cut.
                  <>
                    {code} · {job.workspace.name}
                  </>
                ) : options.workspace ? (
                  job.workspace.name
                ) : (
                  code
                )
              }
            />
          );
        },
      });

  const status = column.accessor("status", {
    header: "Status",
    meta: { mobile: "status", lines: 2, width: posts ? WIDTH.postStatus : WIDTH.status },
    cell: (cell) => <StatusCell job={cell.row.original} />,
  });

  const type = column.accessor("type", {
    header: view.typeHeader,
    meta: { width: "110px", hidden: posts || (imports && options.compact), mobile: "detail" },
    cell: (cell) => <Text whiteSpace="nowrap">{typeLabel(cell.getValue())}</Text>,
  });

  const attempts = column.accessor("attempts", {
    header: view.attemptsHeader,
    meta: { align: "end", width: "80px", hidden: !(kind === "runs" || (imports && !options.compact)) },
    cell: (cell) => formatNumber(cell.getValue()),
  });

  const credits = column.accessor((job) => job.credits?.state ?? null, {
    id: "credits",
    header: "Credits",
    meta: { width: "110px", hidden: !imports },
    cell: (cell) => <Text whiteSpace="nowrap">{creditsWords(cell.row.original.credits)}</Text>,
  });

  const updated = column.accessor("updatedAt", {
    header: "Updated",
    meta: { sortField: "updatedAt", mobile: "detail", mobileLabel: "Updated", width: WIDTH.date },
    cell: (cell) => <RelativeTime value={cell.getValue()} withTime />,
  });

  const projectOfPost = column.accessor((job) => job.project.title, {
    id: "project",
    header: "Project",
    meta: { lines: 2, mobile: "detail", width: WIDTH.identity },
    cell: (cell) => <Identity title={cell.getValue()} detail={options.workspace ? cell.row.original.workspace.name : undefined} />,
  });

  const scheduled = column.accessor("scheduledFor", {
    header: "Scheduled for",
    meta: { width: WIDTH.date, hidden: options.compact },
    cell: (cell) => <RelativeTime value={cell.getValue()} withTime />,
  });

  const visible = posts
    ? [identity, projectOfPost, status, scheduled, updated]
    : [identity, status, type, attempts, credits, updated];

  return column.columns([
    ...visible,
    // Off until asked for.
    ...(posts ? [type, attempts, credits] : []),
    ...(options.workspace
      ? [
          column.accessor((job) => job.workspace.name, {
            id: "workspace",
            header: "Workspace",
            meta: { hidden: true },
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
    ...(kind === "runs" || kind === "exports"
      ? [
          column.accessor("progress", {
            header: "Progress",
            meta: { align: "end", hidden: true },
            cell: (cell) => (cell.getValue() === null ? "—" : `${cell.getValue()}%`),
          }),
        ]
      : []),
    ...(renders
      ? [
          column.accessor("waitingSince", {
            header: "Waiting since",
            meta: { hidden: true },
            cell: (cell) => <RelativeTime value={cell.getValue()} withTime />,
          }),
        ]
      : []),
    column.accessor("errorCode", {
      header: "Error code",
      meta: { hidden: true },
      cell: (cell) => (
        <Text fontFamily="mono" fontSize="12px" color="fg.muted">
          {cell.getValue() ?? "—"}
        </Text>
      ),
    }),
    column.accessor((job) => job.project.durationSeconds, {
      id: "duration",
      header: "Video length",
      meta: { align: "end", hidden: true },
      cell: (cell) => formatDuration(cell.getValue()),
    }),
    column.accessor("createdAt", {
      header: "Created",
      meta: { hidden: true },
      cell: (cell) => <RelativeTime value={cell.getValue()} withTime />,
    }),
    column.accessor("id", {
      header: "Job ID",
      meta: { hidden: true },
      cell: (cell) => <CopyableId value={cell.getValue()} label="job ID" />,
    }),
    column.accessor((job) => job.project.id, {
      id: "projectId",
      header: "Project ID",
      meta: { hidden: true },
      cell: (cell) => <CopyableId value={cell.getValue()} label="project ID" />,
    }),
    column.display({
      id: "actions",
      header: "Actions",
      cell: (cell) => (
        <ActionsMenu
          iconOnly
          label={`Actions for ${cell.row.original.project.title}`}
          groups={jobMenu(cell.row.original, options)}
        />
      ),
    }),
  ]);
}
