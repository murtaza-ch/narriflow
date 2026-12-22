import { Box, Flex, Link as ChakraLink, Stack, Text } from "@chakra-ui/react";
import { adminJobOptions } from "@narriflow/api-client/admin/jobs";
import { Bone } from "@narriflow/ui/components/page-loading";
import type { AdminJobDetail, AdminJobKind } from "@narriflow/validators/admin/jobs";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { CopyableId } from "../../components/copyable-id";
import { DetailDrawer } from "../../components/detail-drawer";
import { ErrorState } from "../../components/error-state";
import { Property, PropertyList } from "../../components/property-list";
import { RelativeTime } from "../../components/relative-time";
import { formatNumber, formatUtc } from "../../lib/format";
import { useAdminApi } from "../../lib/use-admin-api";
import { creditsText } from "./columns";
import { formatDuration } from "./format";
import { hasJobActions, JobActions, type RefundSlot } from "./job-actions";
import { JobError } from "./job-error";
import { KINDS, typeLabel } from "./kinds";
import { JobStatusBadge } from "./status";

/** Everything known about one job except its content, and what staff can do with it. */
export function JobDrawer({ kind, id, refund }: { kind: AdminJobKind; id: string; refund?: RefundSlot }) {
  const navigate = useNavigate();
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminJobOptions(transport, scope, kind, id));

  function close() {
    void navigate({
      to: ".",
      search: ((previous: Record<string, unknown>) => ({ ...previous, inspect: undefined })) as never,
      state: true,
      replace: true,
      resetScroll: false,
    });
  }

  const job = result.data?.job;
  return (
    <DetailDrawer
      open
      title={job?.project.title ?? "Job"}
      onClose={close}
      footer={job && hasJobActions(job, refund) ? <JobActions job={job} refund={refund} /> : undefined}
    >
      {result.data ? (
        <JobFacts detail={result.data} />
      ) : result.error ? (
        <ErrorState error={result.error} onRetry={() => void result.refetch()} />
      ) : (
        <Stack gap="3" aria-busy>
          <Bone h="6" w="40" />
          <Bone h="48" w="full" />
        </Stack>
      )}
    </DetailDrawer>
  );
}

function JobFacts({ detail: { job, fields, history } }: { detail: AdminJobDetail }) {
  const view = KINDS[job.kind];
  return (
    <>
      <JobStatusBadge status={job.status} stuck={job.stuck} />
      <PropertyList>
        <Property label="Workspace">
          <ChakraLink asChild>
            <Link to="/workspaces/$id" params={{ id: job.workspace.id }}>
              {job.workspace.name}
            </Link>
          </ChakraLink>
        </Property>
        <Property label="Job ID">
          <CopyableId value={job.id} label="job ID" />
        </Property>
        <Property label="Project ID">
          <CopyableId value={job.project.id} label="project ID" />
        </Property>
        <Property label="Video length">{formatDuration(job.project.durationSeconds)}</Property>
        <Property label={view.typeHeader}>{typeLabel(job.type)}</Property>
        {job.account ? <Property label="Account">{job.account}</Property> : null}
        {job.scheduledFor ? (
          <Property label="Scheduled for">
            <RelativeTime value={job.scheduledFor} />
          </Property>
        ) : null}
        {job.progress === null ? null : <Property label="Progress">{job.progress}%</Property>}
        <Property label={view.attemptsHeader}>{formatNumber(job.attempts)}</Property>
        <Property label="Error">
          <JobError code={job.errorCode} wrap />
        </Property>
        <Property label="Credits">{creditsText(job.credits)}</Property>
        <Property label="Created">
          <RelativeTime value={job.createdAt} />
        </Property>
        <Property label="Updated">
          <RelativeTime value={job.updatedAt} />
        </Property>
        {fields.map((field) => (
          <Property key={field.label} label={field.label}>
            <FieldValue field={field} />
          </Property>
        ))}
      </PropertyList>
      <Stack gap="2" as="section" aria-label={history.title}>
        <Text as="h3" fontSize="sm" fontWeight="500">
          {history.title}
        </Text>
        {history.entries.length === 0 ? (
          <Text fontSize="13px" color="fg.muted">
            None recorded.
          </Text>
        ) : (
          history.entries.map((entry) => (
            <Box key={entry.id} borderWidth="1px" borderColor="border.subtle" borderRadius="l2" px="3" py="2" fontSize="13px">
              <Flex justify="space-between" gap="3" wrap="wrap">
                <Text fontWeight="500">{entry.title}</Text>
                <JobStatusBadge status={entry.status} />
              </Flex>
              <Text color="fg.muted" fontSize="12px" fontVariantNumeric="tabular-nums">
                {entry.startedAt ? formatUtc(new Date(entry.startedAt)) : "Not started"}
                {entry.finishedAt ? ` to ${formatUtc(new Date(entry.finishedAt))}` : ""}
              </Text>
              {entry.errorCode ? <JobError code={entry.errorCode} wrap /> : null}
            </Box>
          ))
        )}
      </Stack>
    </>
  );
}

function FieldValue({ field }: { field: AdminJobDetail["fields"][number] }) {
  if (field.value === null) return "—";
  if (field.format === "id") return <CopyableId value={field.value} label={field.label} />;
  if (field.format === "time") return <RelativeTime value={field.value} />;
  return field.value;
}
