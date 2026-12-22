import { Box, Link as ChakraLink, Stack, Text } from "@chakra-ui/react";
import { adminAuditEventOptions } from "@narriflow/api-client/admin/audit";
import { Bone } from "@narriflow/ui/components/page-loading";
import type { AdminAuditDetail } from "@narriflow/validators/admin/audit";
import { STAFF_ROLE_LABELS } from "@narriflow/validators/admin/permissions";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CopyableId } from "../../components/copyable-id";
import { DetailDrawer } from "../../components/detail-drawer";
import { ErrorState } from "../../components/error-state";
import { Property, PropertyList } from "../../components/property-list";
import { outcomeOf } from "../../lib/audit-outcome";
import { formatUtc } from "../../lib/format";
import { useAdminApi } from "../../lib/use-admin-api";
import { OutcomeBadge, Target } from "./labels";

export function AuditDrawer({ id, onClose }: { id: string | undefined; onClose(): void }) {
  const { transport, scope } = useAdminApi();
  const result = useQuery({ ...adminAuditEventOptions(transport, scope, id ?? ""), enabled: id !== undefined });
  const event = result.data;

  return (
    <DetailDrawer open={id !== undefined} title={event?.action ?? "Audit event"} onClose={onClose}>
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

function duration({ startedAt, finishedAt }: AdminAuditDetail): string | null {
  return finishedAt ? `${((Date.parse(finishedAt) - Date.parse(startedAt)) / 1000).toFixed(1)} s` : null;
}

function Event({ event }: { event: AdminAuditDetail }) {
  return (
    <Stack gap="4">
      {outcomeOf(event, Date.now()) === "unknown" ? (
        <Box role="alert" bg="warning.subtle" color="warning.fg" borderRadius="l2" px="3" py="2.5" fontSize="13px">
          This action started and never finished. It may or may not have applied. Check the record before anyone tries
          again.
        </Box>
      ) : null}
      <PropertyList>
        <Property label="Status">
          <OutcomeBadge event={event} />
        </Property>
        <Property label="Staff">
          <ChakraLink asChild>
            <Link to="/users/$id" params={{ id: event.staffUserId }}>
              {event.staffEmail}
            </Link>
          </ChakraLink>
          <Text color="fg.muted">{STAFF_ROLE_LABELS[event.staffRole]}</Text>
        </Property>
        <Property label="Target">
          <Target event={event} />
        </Property>
        <Property label="Workspace">
          {event.workspaceId ? (
            <ChakraLink asChild>
              <Link to="/workspaces/$id" params={{ id: event.workspaceId }}>
                {event.workspaceName ?? event.workspaceId}
              </Link>
            </ChakraLink>
          ) : null}
        </Property>
        <Property label="Started">{formatUtc(new Date(event.startedAt))}</Property>
        <Property label="Finished">{event.finishedAt ? formatUtc(new Date(event.finishedAt)) : null}</Property>
        <Property label="Duration">{duration(event)}</Property>
        <Property label="Error">{event.errorCode}</Property>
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
      <Block title="Reason" text={event.reason} />
      <Block title="Before and after" text={event.changes} code />
      <Block title="Result" text={event.result} code />
    </Stack>
  );
}

function Block({ title, text, code = false }: { title: string; text: string | null; code?: boolean }) {
  if (!text) return null;
  return (
    <Stack gap="1.5">
      <Text as="h3" fontSize="13px" fontWeight="600">
        {title}
      </Text>
      <Box
        as={code ? "pre" : "p"}
        fontSize={code ? "12px" : "13px"}
        fontFamily={code ? "mono" : undefined}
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
