import { Stack, Text } from "@chakra-ui/react";
import { adminFlagListOptions } from "@narriflow/api-client/admin/flags";
import { ADMIN_FLAG_MODES, type AdminFlagRow, adminFlagsListQuery } from "@narriflow/validators/admin/flags";
import { useQuery } from "@tanstack/react-query";
import type { FilterDefinition } from "../../components/filters/types";
import { Page } from "../../components/page";
import { RelativeTime } from "../../components/relative-time";
import { createResourceColumns } from "../../components/table/columns";
import { ResourceList } from "../../components/table/resource-list";
import { ToneBadge } from "../../components/tone-badge";
import { useOpenRecord } from "../../lib/open-record";
import { useAdminApi } from "../../lib/use-admin-api";
import { useListQuery } from "../../lib/use-list-query";
import { FlagDrawer } from "./drawer";
import { targetingText } from "./form";
import { MODE, ModeBadge } from "./labels";

const column = createResourceColumns<AdminFlagRow>();

const columns = column.columns([
  column.accessor("name", {
    header: "Flag",
    meta: { sortField: "key", sortFirst: "asc" },
    cell: (cell) => {
      const { key, description, declared } = cell.row.original;
      return (
        <Stack gap="0.5" maxW="280px" align="flex-start">
          <Text truncate maxW="full">
            {cell.getValue()}
          </Text>
          <Text fontFamily="mono" fontSize="12px" color="fg.muted" fontWeight="400">
            {key}
          </Text>
          {declared ? (
            <Text truncate maxW="full" color="fg.muted" fontWeight="400">
              {description}
            </Text>
          ) : (
            <ToneBadge tone="warning">Removed from code</ToneBadge>
          )}
        </Stack>
      );
    },
  }),
  column.accessor("mode", { header: "State", meta: { mobile: "status" }, cell: (cell) => <ModeBadge flag={cell.row.original} /> }),
  column.accessor((row) => targetingText(row), { id: "targeting", header: "On for", meta: { mobile: "detail" } }),
  column.accessor("defaultEnabled", { header: "Code default", cell: (cell) => (cell.getValue() ? "On" : "Off") }),
  column.accessor("updatedAt", {
    header: "Updated",
    meta: { sortField: "updatedAt", mobile: "detail", mobileLabel: "Updated" },
    cell: (cell) => <RelativeTime value={cell.getValue()} />,
  }),
  column.accessor("updatedBy", { header: "Updated by", cell: (cell) => cell.getValue() ?? "—" }),
]);

const FILTERS: FilterDefinition[] = [
  {
    key: "mode",
    label: "State",
    type: "multi",
    options: ADMIN_FLAG_MODES.map((mode) => ({ value: mode, label: MODE[mode].label })),
  },
];

const VIEWS = [
  { name: "All", search: {} },
  { name: "On or targeted", search: { mode: ["on", "targeted"] } },
  { name: "Targeted", search: { mode: ["targeted"] } },
  { name: "Off", search: { mode: ["off"] } },
];

export function FlagList() {
  const list = useListQuery(adminFlagsListQuery);
  const record = useOpenRecord("/flags");
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminFlagListOptions(transport, scope, list.query));

  return (
    <Page title="Flags" description="Feature flags declared in code, and who they are on for.">
      <ResourceList
        id="flags"
        label="Flags"
        columns={columns}
        list={list}
        result={result}
        searchPlaceholder="Key or name"
        filters={FILTERS}
        views={VIEWS}
        getRowId={(flag) => flag.key}
        rowLink={(flag) => record.link(flag.key)}
        empty={{ title: "No flags", description: "Flags are declared in code." }}
      />
      <FlagDrawer flagKey={record.openId} onClose={record.close} />
    </Page>
  );
}
