import { Flex, SegmentGroup, Text } from "@chakra-ui/react";
import { ApiError } from "@narriflow/api-client";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { CopyableId } from "../components/copyable-id";
import type { FilterDefinition } from "../components/filters/types";
import { Money } from "../components/money";
import { RelativeTime } from "../components/relative-time";
import { createResourceColumns } from "../components/table/columns";
import { Identity } from "../components/table/identity";
import { ResourceList } from "../components/table/resource-list";
import { ToneBadge } from "../components/tone-badge";
import { formatNumber } from "../lib/format";
import { useListQuery } from "../lib/use-list-query";
import { type Account, accountListSchema, fixturePage, PLANS } from "./fixtures";

const column = createResourceColumns<Account>();

const STATUS = {
  active: { tone: "success", label: "Active" },
  suspended: { tone: "danger", label: "Suspended" },
  past_due: { tone: "warning", label: "Past due" },
} as const;

const columns = column.columns([
  column.accessor("name", {
    header: "Account",
    meta: { sortField: "name", sortFirst: "asc", lines: 2 },
    cell: (cell) => <Identity title={cell.getValue()} detail={cell.row.original.email} />,
  }),
  column.accessor("plan", { header: "Plan", meta: { mobile: "detail" } }),
  column.accessor("status", {
    header: "Status",
    meta: { mobile: "status" },
    cell: (cell) => <ToneBadge tone={STATUS[cell.getValue()].tone}>{STATUS[cell.getValue()].label}</ToneBadge>,
  }),
  column.accessor("credits", {
    header: "Credits used",
    meta: { sortField: "credits", align: "end", mobile: "detail", mobileLabel: "Credits" },
    cell: (cell) => formatNumber(cell.getValue()),
  }),
  column.accessor("spendMinor", {
    header: "Spend",
    meta: { sortField: "spend", align: "end" },
    cell: (cell) => <Money amountMinor={cell.getValue()} />,
  }),
  column.accessor("createdAt", {
    header: "Created",
    meta: { sortField: "created" },
    cell: (cell) => <RelativeTime value={cell.getValue()} />,
  }),
  column.accessor("id", { header: "ID", meta: { hidden: true }, cell: (cell) => <CopyableId value={cell.getValue()} /> }),
]);

const filters: FilterDefinition[] = [
  { key: "plan", label: "Plan", type: "multi", options: PLANS.map((plan) => ({ value: plan, label: plan })) },
  { key: "created", label: "Created", type: "date" },
  { key: "overLimit", label: "Over limit", type: "boolean" },
];

const VIEWS = [
  { name: "All accounts", search: {} },
  { name: "Over limit", search: { overLimit: true, sort: "credits:desc" } },
  { name: "New this month", search: { created: "30d" } },
];

const STATES = ["rows", "loading", "empty", "error"] as const;
type State = (typeof STATES)[number];

export function ListDemo() {
  const [state, setState] = useState<State>("rows");
  const list = useListQuery(accountListSchema);
  const result = useQuery({
    queryKey: ["nf-admin", "dev", "accounts", state, list.query],
    queryFn: async () => {
      if (state === "loading") return new Promise<never>(() => {});
      await new Promise((resolve) => setTimeout(resolve, 250));
      if (state === "error") {
        throw new ApiError({
          code: "internal_error",
          status: 500,
          message: "The list could not be read.",
          requestId: "req_fixture_1f3a9c",
        });
      }
      return state === "empty" ? { items: [], nextCursor: null } : fixturePage(list.query);
    },
    placeholderData: state === "rows" ? keepPreviousData : undefined,
    retry: false,
  });

  return (
    <Flex direction="column" gap="3" minW="0">
      <Flex align="center" gap="3" wrap="wrap">
        <Text fontSize="13px" color="fg.muted">
          Table state
        </Text>
        <SegmentGroup.Root size="xs" value={state} onValueChange={(details) => setState(details.value as State)}>
          <SegmentGroup.Indicator />
          <SegmentGroup.Items items={[...STATES]} />
        </SegmentGroup.Root>
      </Flex>
      <ResourceList
        id="dev-accounts"
        label="Accounts"
        columns={columns}
        list={list}
        result={result}
        getRowId={(account) => account.id}
        rowLink={() => ({ to: "/_dev/components", search: true })}
        empty={{ title: "No accounts yet", description: "They appear here after the first sign-up." }}
        searchPlaceholder="Name, email or ID"
        filters={filters}
        views={VIEWS}
      />
    </Flex>
  );
}
