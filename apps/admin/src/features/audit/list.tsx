import { Badge, Link as ChakraLink, Flex, Stack, Text } from "@chakra-ui/react";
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
import { RelativeTime } from "../../components/relative-time";
import { createResourceColumns } from "../../components/table/columns";
import { ResourceList } from "../../components/table/resource-list";
import { useOpenRecord } from "../../lib/open-record";
import { useAdminApi } from "../../lib/use-admin-api";
import { useListQuery } from "../../lib/use-list-query";
import { AuditDrawer } from "./drawer";
import { OutcomeBadge, Target, TARGET_LABELS } from "./labels";

const column = createResourceColumns<AdminAuditListRow>();

const columns = column.columns([
  column.accessor("startedAt", {
    header: "Time",
    meta: { sortField: "startedAt" },
    cell: (cell) => <RelativeTime value={cell.getValue()} />,
  }),
  column.accessor("staffEmail", {
    header: "Staff",
    meta: { mobile: "detail" },
    cell: (cell) => (
      <Flex gap="1.5" align="center">
        <Text truncate maxW="200px">
          {cell.getValue()}
        </Text>
        <Badge variant="outline">{STAFF_ROLE_LABELS[cell.row.original.staffRole]}</Badge>
      </Flex>
    ),
  }),
  column.accessor("action", {
    header: "Action",
    meta: { mobile: "detail" },
    cell: (cell) => (
      <Text fontFamily="mono" fontSize="12px" whiteSpace="nowrap">
        {cell.getValue()}
      </Text>
    ),
  }),
  column.accessor("targetId", { header: "Target", cell: (cell) => <Target event={cell.row.original} /> }),
  column.accessor("workspaceName", {
    header: "Workspace",
    cell: (cell) => {
      const { workspaceId, workspaceName } = cell.row.original;
      if (!workspaceId) return "—";
      return (
        <ChakraLink asChild>
          <Link to="/workspaces/$id" params={{ id: workspaceId }}>
            {workspaceName ?? workspaceId.slice(0, 8)}
          </Link>
        </ChakraLink>
      );
    },
  }),
  column.accessor("reason", {
    header: "Reason",
    cell: (cell) => (
      <Stack maxW="240px">
        <Text truncate title={cell.getValue() ?? undefined}>
          {cell.getValue() ?? "—"}
        </Text>
      </Stack>
    ),
  }),
  column.accessor("status", { header: "Status", meta: { mobile: "status" }, cell: (cell) => <OutcomeBadge event={cell.row.original} /> }),
  column.accessor("requestId", {
    header: "Request ID",
    meta: { hidden: true },
    cell: (cell) => <CopyableId value={cell.getValue()} label="request ID" />,
  }),
]);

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
  { name: "Refused and failed", search: { status: ["refused", "failed"] } },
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
  const emails = new Map(facets?.staff.map((member) => [member.userId, member.email]));
  const search = list.search;

  const filters: FilterDefinition[] = [
    {
      key: "status",
      label: "Status",
      type: "multi",
      options: [
        { value: "succeeded", label: "Succeeded" },
        { value: "refused", label: "Refused" },
        { value: "failed", label: "Failed" },
        { value: "started", label: "Outcome unknown" },
      ],
    },
    {
      key: "action",
      label: "Action",
      type: "multi",
      options: offered(facets?.actions, search.action).map((action) => ({ value: action, label: action })),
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
      options: offered([...emails.keys()], search.staffUserId).map((id) => ({
        value: id,
        label: emails.get(id) ?? id.slice(0, 8),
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
            options: search.workspaceId.map((id) => ({ value: id, label: id.slice(0, 8) })),
          },
        ]
      : []),
  ];

  return (
    <Page title="Audit" description="Every change staff have made.">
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
