import { Box, Flex, Text } from "@chakra-ui/react";
import { adminFlagListOptions } from "@narriflow/api-client/admin/flags";
import { ADMIN_FLAG_MODES, type AdminFlagRow, adminFlagsListQuery } from "@narriflow/validators/admin/flags";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { CopyableId } from "../../components/copyable-id";
import type { FilterDefinition } from "../../components/filters/types";
import { Page } from "../../components/page";
import { RelativeTime } from "../../components/relative-time";
import { createResourceColumns } from "../../components/table/columns";
import { ResourceList } from "../../components/table/resource-list";
import { ToneBadge } from "../../components/tone-badge";
import { useOpenRecord } from "../../lib/open-record";
import { useAdminApi } from "../../lib/use-admin-api";
import { useListQuery } from "../../lib/use-list-query";
import { useStaffNames } from "../../lib/use-staff-names";
import { FlagDrawer } from "./drawer";
import { FlagState, MODE_LABELS } from "./labels";

const column = createResourceColumns<AdminFlagRow>();

const columnsFor = (names: ReadonlyMap<string, string>) =>
  column.columns([
    column.accessor("name", {
      header: "Flag",
      meta: { sortField: "key", sortFirst: "asc", lines: 2 },
      cell: (cell) => {
        const { description, declared } = cell.row.original;
        return (
          <Box maxW={{ md: "260px", lg: "280px", xl: "480px", "2xl": "600px" }} whiteSpace="normal">
            <Flex align="center" gap="2" wrap="wrap">
              <Text fontWeight="500" color="fg" overflowWrap="anywhere">
                {cell.getValue()}
              </Text>
              {declared ? null : <ToneBadge tone="warning">Removed from code</ToneBadge>}
            </Flex>
            <Text fontSize="12px" lineHeight="16px" color="fg.muted" fontWeight="400" lineClamp="2">
              {declared ? description : "No longer declared in code. It can only be reset."}
            </Text>
          </Box>
        );
      },
    }),
    column.accessor("key", {
      header: "Key",
      meta: { mobile: "detail" },
      // The whole key shows: it is what someone came to copy.
      cell: (cell) => <CopyableId full value={cell.getValue()} label="flag key" />,
    }),
    column.accessor("mode", {
      header: "State",
      meta: { mobile: "detail", lines: 2 },
      // On a phone the state takes its own line under the key.
      cell: (cell) => (
        <Box minW={{ base: "15rem", md: "0" }} maxW={{ md: "230px", xl: "300px" }}>
          <FlagState flag={cell.row.original} names={names} />
        </Box>
      ),
    }),
    column.accessor("defaultEnabled", {
      header: "Code default",
      meta: { hidden: true },
      cell: (cell) => (cell.getValue() ? "On" : "Off"),
    }),
    column.accessor("updatedAt", {
      header: "Updated",
      meta: { sortField: "updatedAt", hidden: true },
      cell: (cell) => <RelativeTime value={cell.getValue()} />,
    }),
    column.accessor("updatedBy", { header: "Updated by", meta: { hidden: true }, cell: (cell) => cell.getValue() ?? "—" }),
  ]);

const FILTERS: FilterDefinition[] = [
  {
    key: "mode",
    label: "State",
    type: "multi",
    options: ADMIN_FLAG_MODES.map((mode) => ({ value: mode, label: MODE_LABELS[mode] })),
  },
];

const VIEWS = [
  { name: "All", search: {} },
  { name: "On or targeted", search: { mode: ["on", "targeted"] } },
  { name: "Targeted", search: { mode: ["targeted"] } },
  { name: "Off", search: { mode: ["off"] } },
];

export function FlagList({ actionWords }: { actionWords(action: string): string }) {
  const list = useListQuery(adminFlagsListQuery);
  const record = useOpenRecord("/flags");
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminFlagListOptions(transport, scope, list.query));
  const { byEmail } = useStaffNames();
  const columns = useMemo(() => columnsFor(byEmail), [byEmail]);

  return (
    <Page title="Flags" note="Declared in code. Flags never grant plan features.">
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
      <FlagDrawer flagKey={record.openId} actionWords={actionWords} onClose={record.close} />
    </Page>
  );
}
