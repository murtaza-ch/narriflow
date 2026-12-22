import { Box, Link as ChakraLink, Stack, Table, Text } from "@chakra-ui/react";
import { adminAuditEventOptions } from "@narriflow/api-client/admin/audit";
import { Bone } from "@narriflow/ui/components/page-loading";
import type { AdminAuditDetail } from "@narriflow/validators/admin/audit";
import { STAFF_ROLE_LABELS } from "@narriflow/validators/admin/permissions";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { CopyableId } from "../../components/copyable-id";
import { DetailDrawer, TechnicalDetails } from "../../components/detail-drawer";
import { ErrorState } from "../../components/error-state";
import { Property, PropertyList } from "../../components/property-list";
import { SimpleTable } from "../../components/simple-table";
import { formatDay, formatInstant } from "../../lib/format";
import { useAdminApi } from "../../lib/use-admin-api";
import { auditActionWords, auditSentence } from "../../lib/action-words";
import { type Changes, describeValue, fieldLabel, readChanges, words } from "./changes";
import { clockTime, outcome, OutcomeMark, TARGET_LABELS, targetName, targetPage } from "./labels";

export function AuditDrawer({ id, onClose }: { id: string | undefined; onClose(): void }) {
  const { transport, scope } = useAdminApi();
  const result = useQuery({ ...adminAuditEventOptions(transport, scope, id ?? ""), enabled: id !== undefined });
  const event = result.data;

  return (
    <DetailDrawer
      open={id !== undefined}
      title={event ? auditActionWords(event.action, outcome(event)) : "Audit event"}
      status={event ? <OutcomeMark event={event} /> : null}
      onClose={onClose}
    >
      {event ? (
        <Event event={event} />
      ) : result.error ? (
        <ErrorState error={result.error} onRetry={() => void result.refetch()} />
      ) : (
        <Bone h="40" w="full" />
      )}
    </DetailDrawer>
  );
}

/** Each block is a child of the drawer body, which draws the hairlines between them. */
function Event({ event }: { event: AdminAuditDetail }) {
  const started = new Date(event.startedAt);
  const changes = readChanges(event.changes);

  return (
    <>
      <Stack gap="3">
        <Box>
          <Sentence event={event} />
          <Text fontSize="12px" lineHeight="16px" color="fg.muted" mt="1" title={formatInstant(started)}>
            {formatDay(started)}, {clockTime(started)} UTC · {STAFF_ROLE_LABELS[event.staffRole]}
          </Text>
        </Box>
        <Problem event={event} />
      </Stack>
      {event.reason ? (
        <Section title="Reason">
          <Text fontSize="13px" lineHeight="20px" whiteSpace="pre-wrap" overflowWrap="anywhere">
            {event.reason}
          </Text>
        </Section>
      ) : null}
      {event.changes ? <WhatChanged changes={changes} raw={event.changes} /> : null}
      <Facts event={event} />
      <TechnicalDetails>
        <PropertyList>
          <Property label="Action">
            <Text as="span" fontFamily="mono" fontSize="12px">
              {event.action}
            </Text>
          </Property>
          <Property label="Error code">
            {event.errorCode ? (
              <Text as="span" fontFamily="mono" fontSize="12px">
                {event.errorCode}
              </Text>
            ) : null}
          </Property>
          <Property label="Started">{formatInstant(started)}</Property>
          <Property label="Finished">{event.finishedAt ? formatInstant(new Date(event.finishedAt)) : null}</Property>
          <Property label="Duration">{duration(event)}</Property>
          <Property label="Audit ID">
            <CopyableId value={event.id} label="audit ID" />
          </Property>
          <Property label="Target ID">
            <CopyableId value={event.targetId} label="target ID" />
          </Property>
          <Property label="Request ID">
            <CopyableId value={event.requestId} label="request ID" />
          </Property>
          <Property label="Idempotency key">
            <CopyableId value={event.idempotencyKey} label="idempotency key" />
          </Property>
          <Property label="Input hash">
            <CopyableId value={event.inputHash} label="input hash" />
          </Property>
        </PropertyList>
        <Raw title="Stored changes" text={event.changes} />
        <Raw title="Stored result" text={event.result} />
      </TechnicalDetails>
    </>
  );
}

function duration({ startedAt, finishedAt }: AdminAuditDetail): string | null {
  return finishedAt ? `${((Date.parse(finishedAt) - Date.parse(startedAt)) / 1000).toFixed(1)} s` : null;
}

const NOUNS: Partial<Record<AdminAuditDetail["targetType"], string>> = {
  announcement: "an announcement",
  coupon: "a coupon",
  job: "a job",
  payment: "a payment",
  subscription: "a subscription",
  support_session: "a support session",
  user: "a user",
  staff: "a staff member",
  workspace: "a workspace",
};

function Sentence({ event }: { event: AdminAuditDetail }) {
  const { lead, tail, about } = auditSentence(event.action, outcome(event));
  const onWorkspace = about === "workspace" && event.workspaceId;
  const name = onWorkspace ? event.workspaceName : targetName(event);
  const phrase = onWorkspace
    ? (name ?? "a workspace")
    : event.targetType === "feature_flag"
      ? `the flag ${event.targetId}`
      : (name ?? NOUNS[event.targetType] ?? TARGET_LABELS[event.targetType]);
  const page = onWorkspace
    ? ({ to: "/workspaces/$id", params: { id: event.workspaceId! } } as const)
    : targetPage(event);

  return (
    <Text fontSize="14px" lineHeight="22px" overflowWrap="anywhere">
      <Text as="span" fontWeight="600">
        {event.staffName ?? event.staffEmail}
      </Text>{" "}
      {lead}{" "}
      {page ? (
        <ChakraLink asChild fontWeight="500">
          <Link {...page}>{phrase}</Link>
        </ChakraLink>
      ) : (
        phrase
      )}
      {tail}
    </Text>
  );
}

/** The message a refusal stored, so the drawer can say why. */
function refusalMessage(result: string | null): string | null {
  try {
    const stored: unknown = JSON.parse(result ?? "null");
    const message = (stored as { message?: unknown } | null)?.message;
    return typeof message === "string" ? message : null;
  } catch {
    return null;
  }
}

/** Why it did not simply work, and what to do about it. */
function Problem({ event }: { event: AdminAuditDetail }) {
  const kind = outcome(event);
  if (kind === "succeeded") return null;
  const code = event.errorCode ? words(event.errorCode) : null;
  const { palette, title, body } = {
    refused: {
      palette: "warning",
      title: refusalMessage(event.result) ?? code ?? "The request was refused.",
      body: null,
    },
    failed: {
      palette: "danger",
      title: code ? `Failed: ${code}` : "The action failed.",
      body: "It may have applied in part. Check the record before anyone tries again.",
    },
    unknown: {
      palette: "warning",
      title: "This action started and never finished.",
      body: "It may or may not have applied. Check the record before anyone tries again.",
    },
    running: { palette: "accent", title: "This action is still running.", body: null },
  }[kind];

  return (
    <Box role="alert" bg={`${palette}.subtle`} borderRadius="l2" px="3" py="2.5" fontSize="13px" lineHeight="20px">
      <Text fontWeight="500" color={`${palette}.fg`} overflowWrap="anywhere">
        {title}
      </Text>
      {body ? <Text mt="0.5">{body}</Text> : null}
    </Box>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Stack gap="2" minW="0">
      <Text as="h3" fontSize="14px" lineHeight="20px" fontWeight="600">
        {title}
      </Text>
      {children}
    </Stack>
  );
}

function WhatChanged({ changes, raw }: { changes: Changes | null; raw: string }) {
  if (!changes) {
    return (
      <Section title="What changed">
        <Raw text={raw} />
      </Section>
    );
  }
  const { changed, facts } = changes;
  if (changed.length === 0 && facts.length === 0) return null;
  return (
    <Section title="What changed">
      {changed.length > 0 ? (
        <SimpleTable label="Before and after" columns={["Field", "Before", "After"]} empty="">
          {changed.map(({ field, before, after }) => (
            <Table.Row key={field}>
              <Table.Cell color="fg.muted">{fieldLabel(field)}</Table.Cell>
              <Table.Cell color="fg.muted" overflowWrap="anywhere">
                {describeValue(field, before)}
              </Table.Cell>
              <Table.Cell fontWeight="500" overflowWrap="anywhere">
                {describeValue(field, after)}
              </Table.Cell>
            </Table.Row>
          ))}
        </SimpleTable>
      ) : null}
      {facts.length > 0 ? (
        <PropertyList>
          {facts.map(({ field, value }) => (
            <Property key={field} label={fieldLabel(field)}>
              {describeValue(field, value)}
            </Property>
          ))}
        </PropertyList>
      ) : null}
    </Section>
  );
}

function Facts({ event }: { event: AdminAuditDetail }) {
  const name = targetName(event);
  const page = targetPage(event);
  const label = name ?? (event.targetId === "new" ? "Not created" : TARGET_LABELS[event.targetType]);
  return (
    <PropertyList>
      <Property label="Staff">
        <ChakraLink asChild>
          <Link to="/users/$id" params={{ id: event.staffUserId }}>
            {event.staffName ?? event.staffEmail}
          </Link>
        </ChakraLink>
        {(event.staffName ?? event.staffEmail) === event.staffEmail ? null : <Text color="fg.muted">{event.staffEmail}</Text>}
      </Property>
      <Property label={TARGET_LABELS[event.targetType]}>
        {page ? (
          <ChakraLink asChild>
            <Link {...page}>{label}</Link>
          </ChakraLink>
        ) : (
          label
        )}
      </Property>
      {event.workspaceId && event.targetType !== "workspace" ? (
        <Property label="Workspace">
          <ChakraLink asChild>
            <Link to="/workspaces/$id" params={{ id: event.workspaceId }}>
              {event.workspaceName ?? event.workspaceId}
            </Link>
          </ChakraLink>
        </Property>
      ) : null}
    </PropertyList>
  );
}

function Raw({ title, text }: { title?: string; text: string | null }) {
  if (!text) return null;
  return (
    <Stack gap="1.5" minW="0">
      {title ? (
        <Text fontSize="12px" lineHeight="16px" color="fg.muted">
          {title}
        </Text>
      ) : null}
      <Box
        as="pre"
        fontFamily="mono"
        fontSize="12px"
        lineHeight="18px"
        whiteSpace="pre-wrap"
        overflowWrap="anywhere"
        bg="bg.soft"
        borderRadius="l2"
        px="3"
        py="2.5"
        m="0"
      >
        {text}
      </Box>
    </Stack>
  );
}
