import { Box, Link as ChakraLink, Flex, Heading, Stack, Text } from "@chakra-ui/react";
import { adminJobOptions } from "@narriflow/api-client/admin/jobs";
import { Bone } from "@narriflow/ui/components/page-loading";
import { hasUserErrorMessage, userErrorMessage } from "@narriflow/validators";
import type { AdminJobDetail, AdminJobKind, AdminJobRow } from "@narriflow/validators/admin/jobs";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CopyableId } from "../../components/copyable-id";
import { DetailDrawer, TechnicalDetails } from "../../components/detail-drawer";
import { ErrorState } from "../../components/error-state";
import { Property, PropertyList } from "../../components/property-list";
import { RelativeTime } from "../../components/relative-time";
import { Timeline, type TimelineEntry } from "../../components/timeline";
import { formatNumber } from "../../lib/format";
import { useAdminApi } from "../../lib/use-admin-api";
import { words } from "../../lib/words";
import { creditsSentence, diagnose, waitingForCapacity } from "./diagnosis";
import { formatDuration, formatTook } from "./format";
import { hasJobActions, JobButtons, type JobChoice, type RefundSlot } from "./job-actions";
import { KINDS } from "./kinds";
import { JobStatusBadge, statusOf } from "./status";
import { causeWords, stepLabel, typeLabel } from "./words";

/** Everything known about one job except its content, and what staff can do with it. */
export function JobDrawer({
  kind,
  id,
  refund,
  choose,
  onClose,
}: {
  kind: AdminJobKind;
  id: string;
  refund?: RefundSlot;
  choose(choice: JobChoice): void;
  onClose(): void;
}) {
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminJobOptions(transport, scope, kind, id));

  const job = result.data?.job;
  return (
    <DetailDrawer
      open
      title={job?.project.title ?? "Job"}
      status={job ? <JobStatusBadge status={job.status} stuck={job.stuck} waiting={waitingForCapacity(job)} /> : null}
      onClose={onClose}
      footer={job && hasJobActions(job, refund) ? <JobButtons job={job} refund={refund} choose={choose} /> : undefined}
    >
      {result.data ? (
        <JobRecord detail={result.data} />
      ) : result.error ? (
        <ErrorState error={result.error} onRetry={() => void result.refetch()} />
      ) : (
        <Stack gap="2" aria-busy>
          <Bone h="5" w="48" />
          <Bone h="4" w="full" />
          <Bone h="4" w="72" />
          <Bone h="40" w="full" mt="4" />
        </Stack>
      )}
    </DetailDrawer>
  );
}

function JobRecord({ detail }: { detail: AdminJobDetail }) {
  return (
    <>
      <Summary job={detail.job} />
      <Facts detail={detail} />
      <Attempts detail={detail} />
      <Technical detail={detail} />
    </>
  );
}

/** The cause once, what to do about it and where the credits went. */
function Summary({ job }: { job: AdminJobRow }) {
  const { cause, next } = diagnose(job);
  const credits = creditsSentence(job.credits);
  if (!cause && !credits) return null;
  return (
    <Stack gap="1.5" fontSize="13px" lineHeight="20px">
      {cause ? (
        <Heading as="h3" fontSize="14px" lineHeight="20px" fontWeight="600" letterSpacing="0">
          {cause}
        </Heading>
      ) : null}
      {next ? <Text>{next}</Text> : null}
      {credits ? <Text color="fg.muted">{credits}</Text> : null}
    </Stack>
  );
}

type Field = AdminJobDetail["fields"][number];

/** Leases, deadlines and IDs are for whoever debugs; `Source` only repeats the type. */
const DIAGNOSTIC = new Set(["Source", "Lease ends", "Heartbeat", "Deadline", "Next attempt", "Next poll", "Failure", "Provider calls", "Import error"]);

const isDiagnostic = (field: Field) => field.format === "id" || field.value === null || DIAGNOSTIC.has(field.label);

function FieldValue({ field }: { field: Field }) {
  if (field.value === null) return "—";
  if (field.format === "id") return <CopyableId value={field.value} label={field.label} />;
  if (field.format === "time") return <RelativeTime value={field.value} withTime absolute />;
  return /^[a-z0-9_]+$/.test(field.value) ? words(field.value) : field.value;
}

function Facts({ detail: { job, fields } }: { detail: AdminJobDetail }) {
  const view = KINDS[job.kind];
  return (
    <PropertyList>
      <Property label="Workspace">
        <ChakraLink asChild>
          <Link to="/workspaces/$id" params={{ id: job.workspace.id }}>
            {job.workspace.name}
          </Link>
        </ChakraLink>
      </Property>
      <Property label={view.typeHeader}>{typeLabel(job.type)}</Property>
      {job.account ? <Property label="Account">{job.account}</Property> : null}
      {job.scheduledFor ? (
        <Property label="Scheduled for">
          <RelativeTime value={job.scheduledFor} withTime absolute />
        </Property>
      ) : null}
      {job.progress !== null && (job.status === "running" || job.status === "rendering") ? (
        <Property label="Progress">{job.progress}%</Property>
      ) : null}
      <Property label={view.attemptsHeader}>{formatNumber(job.attempts)}</Property>
      <Property label="Video length">{formatDuration(job.project.durationSeconds)}</Property>
      <Property label="Created">
        <RelativeTime value={job.createdAt} withTime absolute />
      </Property>
      <Property label="Updated">
        <RelativeTime value={job.updatedAt} withTime absolute />
      </Property>
      {fields
        .filter((field) => !isDiagnostic(field))
        .map((field) => (
          // A failed job has an end time too.
          <Property key={field.label} label={field.label === "Completed" ? "Finished" : field.label}>
            <FieldValue field={field} />
          </Property>
        ))}
    </PropertyList>
  );
}

type Entry = AdminJobDetail["history"]["entries"][number];

function duration({ startedAt, finishedAt, status }: Entry): string {
  if (!startedAt) return "Not started";
  if (finishedAt) return `Took ${formatTook(Date.parse(finishedAt) - Date.parse(startedAt))}`;
  return statusOf(status).tone === "info" ? `Running for ${formatTook(Date.now() - Date.parse(startedAt))}` : "No end recorded";
}

function Attempts({ detail: { job, history } }: { detail: AdminJobDetail }) {
  const entries: TimelineEntry[] = history.entries.map((entry) => {
    const { tone, label } = statusOf(entry.status);
    // The job's own cause is said once, above.
    const cause = entry.errorCode && entry.errorCode !== job.errorCode ? causeWords(entry.errorCode) : null;
    return {
      id: entry.id,
      tone,
      at: entry.startedAt ?? "",
      title: (
        <>
          {stepLabel(entry.title)}
          <Box as="span" fontWeight="400" color={tone === "danger" ? "danger.fg" : "fg.muted"}>
            {" · "}
            {label}
          </Box>
        </>
      ),
      children: cause ? `${duration(entry)} · ${cause}` : duration(entry),
    };
  });
  return (
    <Stack gap="3" as="section" aria-label={history.title}>
      <Heading as="h3" fontSize="14px" lineHeight="20px" fontWeight="600" letterSpacing="0">
        {history.title}
      </Heading>
      <Timeline entries={entries} empty="None recorded." />
    </Stack>
  );
}

function Technical({ detail: { job, fields, history } }: { detail: AdminJobDetail }) {
  const code = job.errorCode;
  return (
    <TechnicalDetails>
      <PropertyList>
        <Property label="Job ID">
          <CopyableId value={job.id} label="job ID" />
        </Property>
        <Property label="Project ID">
          <CopyableId value={job.project.id} label="project ID" />
        </Property>
        {code ? (
          <Property label="Error code">
            <CopyableId value={code} label="error code" />
          </Property>
        ) : null}
        {code && hasUserErrorMessage(code) ? <Property label="Customer sees">{userErrorMessage(code)}</Property> : null}
        {fields.filter(isDiagnostic).map((field) => (
          <Property key={field.label} label={field.label}>
            <FieldValue field={field} />
          </Property>
        ))}
      </PropertyList>
      {history.entries.length > 0 ? (
        <Stack gap="1.5">
          <Text fontSize="12px" lineHeight="16px" color="fg.muted">
            {history.title}, newest first
          </Text>
          {history.entries.map((entry) => (
            <Flex key={entry.id} columnGap="3" wrap="wrap" align="center">
              <CopyableId value={entry.id} label={`${stepLabel(entry.title)} ID`} />
              <Text fontFamily="mono" fontSize="12px" lineHeight="18px" color="fg.muted" overflowWrap="anywhere">
                {entry.status}
                {entry.errorCode ? ` · ${entry.errorCode}` : ""}
              </Text>
            </Flex>
          ))}
        </Stack>
      ) : null}
    </TechnicalDetails>
  );
}
