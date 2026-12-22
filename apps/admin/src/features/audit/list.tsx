import { Box, Link as ChakraLink, Text, VisuallyHidden } from "@chakra-ui/react";
import { adminAuditFacetsOptions, adminAuditListOptions } from "@narriflow/api-client/admin/audit";
import {
  ADMIN_TARGET_TYPES,
  type AdminAuditListRow,
  adminAuditListQuery,
} from "@narriflow/validators/admin/audit";
import { STAFF_ROLE_LABELS } from "@narriflow/validators/admin/permissions";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CopyableId } from "../../components/copyable-id";
import type { FilterDefinition } from "../../components/filters/types";
import { Page } from "../../components/page";
import { createResourceColumns } from "../../components/table/columns";
import { ResourceList } from "../../components/table/resource-list";
import { formatDay, formatInstant } from "../../lib/format";
import { useOpenRecord } from "../../lib/open-record";
import { useAdminApi } from "../../lib/use-admin-api";
import { useListQuery } from "../../lib/use-list-query";
import { auditActionWords } from "../../lib/action-words";
import { AuditDrawer } from "./drawer";
import { clockTime, outcome, OutcomeMark, shortId, TARGET_LABELS, targetKind, targetName, targetPage } from "./labels";

const column = createResourceColumns<AdminAuditListRow>();

function Time({ event }: { event: AdminAuditListRow }) {
  const date = new Date(event.startedAt);
  const title = auditActionWords(event.action, outcome(event));
  return (
    <>
      <Box display={{ base: "none", md: "block" }}>
        <VisuallyHidden>{title}, </VisuallyHidden>
        <time dateTime={event.startedAt} title={formatInstant(date)}>
          <Text color="fg">{formatDay(date)}</Text>
          <Text fontSize="12px" lineHeight="16px" color="fg.muted">
            {clockTime(date)} UTC
          </Text>
        </time>
      </Box>
      {/* A phone row leads with what happened. */}
      <Box display={{ base: "block", md: "none" }} whiteSpace="normal">
        <Text fontWeight="500" color="fg">
          {title}
        </Text>
        {event.reason ? (
          <Text fontSize="12px" lineHeight="16px" color="fg.muted" lineClamp="2" overflowWrap="anywhere">
            {event.reason}
          </Text>
        ) : null}
        <Text fontSize="12px" lineHeight="16px" color="fg.muted" mt="0.5">
          {formatDay(date)}, {clockTime(date)} UTC
        </Text>
      </Box>
    </>
  );
}

function What({ event }: { event: AdminAuditListRow }) {
  const title = auditActionWords(event.action, outcome(event));
  return (
    // The event takes what the other columns leave, so its text is cut by width.
    <Box maxW={{ md: "170px", xl: "360px", "2xl": "560px" }}>
      <Text truncate fontWeight="500" color="fg" title={title}>
        {title}
      </Text>
      {event.reason ? (
        <Text truncate fontSize="12px" lineHeight="16px" color="fg.muted" title={event.reason}>
          {event.reason}
        </Text>
      ) : null}
    </Box>
  );
}

function Who({ event }: { event: AdminAuditListRow }) {
  return (
    <Box maxW={{ md: "140px", xl: "220px" }}>
      <ChakraLink asChild display="block" truncate title={event.staffEmail}>
        <Link to="/users/$id" params={{ id: event.staffUserId }}>
          {event.staffName ?? event.staffEmail}
        </Link>
      </ChakraLink>
      <Text display={{ base: "none", md: "block" }} fontSize="12px" lineHeight="16px" color="fg.muted">
        {STAFF_ROLE_LABELS[event.staffRole]}
      </Text>
    </Box>
  );
}

function On({ event }: { event: AdminAuditListRow }) {
  const name = targetName(event);
  const page = targetPage(event);
  const kind = targetKind(event);
  // Without a name the kind is the headline and the ID tells two of them apart.
  const title = name ?? kind;
  const detail = name ? kind : event.targetId === "new" ? null : shortId(event.targetId);
  return (
    <Box maxW={{ base: "full", md: "150px", xl: "240px" }}>
      {page ? (
        <ChakraLink asChild display="block" truncate title={name ?? event.targetId}>
          <Link {...page}>{title}</Link>
        </ChakraLink>
      ) : (
        <Text truncate title={event.targetId}>
          {title}
        </Text>
      )}
      {detail ? (
        <Text
          display={{ base: "none", md: "block" }}
          truncate
          fontSize="12px"
          lineHeight="16px"
          color="fg.muted"
          fontFamily={name ? undefined : "mono"}
        >
          {detail}
        </Text>
      ) : null}
    </Box>
  );
}

const columns = column.columns([
  column.accessor("startedAt", {
    header: "Time",
    meta: { sortField: "startedAt", lines: 2 },
    cell: (cell) => <Time event={cell.row.original} />,
  }),
  column.accessor("action", {
    header: "Event",
    meta: { lines: 2 },
    cell: (cell) => <What event={cell.row.original} />,
  }),
  column.accessor("staffEmail", {
    header: "Who",
    meta: { mobile: "detail", lines: 2 },
    cell: (cell) => <Who event={cell.row.original} />,
  }),
  column.accessor("targetId", {
    header: "Target",
    meta: { mobile: "detail", lines: 2 },
    cell: (cell) => <On event={cell.row.original} />,
  }),
  column.accessor("status", {
    header: "Outcome",
    meta: { mobile: "status" },
    cell: (cell) => <OutcomeMark event={cell.row.original} />,
  }),
  column.accessor("workspaceName", {
    header: "Workspace",
    meta: { hidden: true },
    cell: (cell) => {
      const { workspaceId, workspaceName } = cell.row.original;
      if (!workspaceId) return "—";
      return (
        <ChakraLink asChild>
          <Link to="/workspaces/$id" params={{ id: workspaceId }}>
            {workspaceName ?? shortId(workspaceId)}
          </Link>
        </ChakraLink>
      );
    },
  }),
  column.accessor("action", {
    id: "actionKey",
    header: "Action key",
    meta: { hidden: true },
    cell: (cell) => (
      <Text fontFamily="mono" fontSize="12px" color="fg.muted">
        {cell.getValue()}
      </Text>
    ),
  }),
  column.accessor("requestId", {
    header: "Request ID",
    meta: { hidden: true },
    cell: (cell) => <CopyableId value={cell.getValue()} label="request ID" />,
  }),
]);

/** Grants, refunds, subscriptions and coupons. */
const MONEY_ACTIONS = [
  "credits.grant",
  "credits.revoke",
  "usage.refund",
  "payment.refund",
  "subscription.change_plan",
  "subscription.cancel_at_period_end",
  "subscription.cancel_now",
  "subscription.resume",
  "subscription.apply_coupon",
  "subscription.start_free_plan",
  "subscription.change_free_plan_end",
  "subscription.end_free_plan",
  "coupon.create",
  "coupon.create_code",
  "coupon.deactivate_code",
  "coupon.delete",
];

/** Who can get in, and who looked at an account. */
const ACCESS_ACTIONS = [
  "workspace.suspend",
  "workspace.unsuspend",
  "user.suspend",
  "user.unsuspend",
  "user.sessions_revoke",
  "support_session.start",
  "support_session.end",
  "staff.add",
  "staff.update",
];

/** The actions that ask staff to confirm who they are (`stepUp` in the API admission tables). */
const HIGH_RISK_ACTIONS = [
  "workspace.suspend",
  "workspace.unsuspend",
  "user.suspend",
  "user.unsuspend",
  "payment.refund",
  "subscription.change_plan",
  "subscription.cancel_at_period_end",
  "subscription.cancel_now",
  "subscription.resume",
  "subscription.apply_coupon",
  "subscription.start_free_plan",
  "subscription.change_free_plan_end",
  "subscription.end_free_plan",
  "support_session.start",
  "staff.add",
  "staff.update",
];

const VIEWS = [
  { name: "All", search: {} },
  { name: "Money and credits", search: { action: MONEY_ACTIONS } },
  { name: "Access", search: { action: ACCESS_ACTIONS } },
  { name: "Refused or failed", search: { status: ["refused", "failed"] } },
  { name: "Outcome unknown", search: { status: ["started"] } },
  { name: "Today", search: { started: "today" } },
  { name: "High-risk actions", search: { action: HIGH_RISK_ACTIONS } },
];

export function AuditList() {
  const list = useListQuery(adminAuditListQuery);
  const record = useOpenRecord("/audit");
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminAuditListOptions(transport, scope, list.query));
  const facets = useQuery(adminAuditFacetsOptions(transport, scope)).data;

  // A value from a link is offered even when the log's facets do not list it.
  const offered = (values: readonly string[] | undefined, chosen: readonly string[] | undefined) => [
    ...new Set([...(values ?? []), ...(chosen ?? [])]),
  ];
  const staffNames = new Map(facets?.staff.map((member) => [member.userId, member.name]));
  const search = list.search;

  const filters: FilterDefinition[] = [
    {
      key: "status",
      label: "Outcome",
      type: "multi",
      options: [
        { value: "succeeded", label: "Done" },
        { value: "refused", label: "Refused" },
        { value: "failed", label: "Failed" },
        { value: "started", label: "Outcome unknown" },
      ],
    },
    {
      key: "action",
      label: "Action",
      type: "multi",
      options: offered(facets?.actions, search.action)
        .map((action) => ({ value: action, label: auditActionWords(action) }))
        .sort((a, b) => a.label.localeCompare(b.label)),
    },
    {
      key: "targetType",
      label: "Target",
      type: "multi",
      options: ADMIN_TARGET_TYPES.map((type) => ({ value: type, label: TARGET_LABELS[type] })),
    },
    {
      key: "staffUserId",
      label: "Staff",
      type: "multi",
      options: offered([...staffNames.keys()], search.staffUserId).map((id) => ({
        value: id,
        label: staffNames.get(id) ?? shortId(id),
      })),
    },
    { key: "started", label: "Time", type: "date" },
    // Only offered once a link has set it; the search box finds a Workspace ID.
    ...(search.workspaceId
      ? [
          {
            key: "workspaceId",
            label: "Workspace",
            type: "multi" as const,
            options: search.workspaceId.map((id) => ({ value: id, label: shortId(id) })),
          },
        ]
      : []),
  ];

  return (
    <Page title="Audit">
      <ResourceList
        id="audit"
        label="Audit events"
        columns={columns}
        list={list}
        result={result}
        searchPlaceholder="ID, action or reason"
        searchHint="Search by ID, request ID, action or reason"
        filters={filters}
        views={VIEWS}
        getRowId={(event) => event.id}
        rowLink={(event) => record.link(event.id)}
        empty={{ title: "Nothing recorded yet", description: "Staff changes appear here." }}
      />
      <AuditDrawer id={record.openId} onClose={record.close} />
    </Page>
  );
}
