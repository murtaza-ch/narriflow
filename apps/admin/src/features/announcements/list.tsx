import { Stack, Text } from "@chakra-ui/react";
import { adminAnnouncementListOptions } from "@narriflow/api-client/admin/announcements";
import { Button } from "@narriflow/ui/components/button";
import { PRICING_TIER_ORDER } from "@narriflow/validators";
import {
  ADMIN_ANNOUNCEMENT_STATES,
  type AdminAnnouncementRow,
  adminAnnouncementsListQuery,
} from "@narriflow/validators/admin/announcements";
import { ANNOUNCEMENT_TONES } from "@narriflow/validators/api/notices";
import { useQuery } from "@tanstack/react-query";
import { FilterBar } from "../../components/filters/filter-bar";
import type { FilterDefinition } from "../../components/filters/types";
import { Page } from "../../components/page";
import { RelativeTime } from "../../components/relative-time";
import { createResourceColumns } from "../../components/table/columns";
import { ResourceTable } from "../../components/table/resource-table";
import { tierName } from "../../components/workspace-status";
import { useOpenRecord } from "../../lib/open-record";
import { useCan } from "../../lib/staff";
import { useAdminApi } from "../../lib/use-admin-api";
import { useListQuery } from "../../lib/use-list-query";
import { AnnouncementEditor } from "./actions";
import { AnnouncementDrawer } from "./drawer";
import { audienceText, STATE, StateBadge, TONE_LABELS, windowText } from "./labels";

const column = createResourceColumns<AdminAnnouncementRow>();

const columns = column.columns([
  column.accessor("title", {
    header: "Announcement",
    cell: (cell) => (
      <Stack gap="0" maxW="280px">
        <Text truncate>{cell.getValue()}</Text>
        <Text truncate color="fg.muted" fontWeight="400">
          {cell.row.original.body}
        </Text>
      </Stack>
    ),
  }),
  column.accessor("state", { header: "State", cell: (cell) => <StateBadge state={cell.getValue()} /> }),
  column.accessor("tone", { header: "Tone", cell: (cell) => TONE_LABELS[cell.getValue()] }),
  column.accessor("audienceTiers", { header: "Plans", cell: (cell) => audienceText(cell.row.original) }),
  column.accessor("startsAt", {
    header: "Window",
    meta: { sortField: "startsAt" },
    cell: (cell) => windowText(cell.row.original),
  }),
  column.accessor("dismissible", { header: "Closable", cell: (cell) => (cell.getValue() ? "Yes" : "No") }),
  column.accessor("updatedAt", {
    header: "Updated",
    meta: { sortField: "updatedAt" },
    cell: (cell) => <RelativeTime value={cell.getValue()} />,
  }),
]);

const FILTERS: FilterDefinition[] = [
  {
    key: "state",
    label: "State",
    type: "multi",
    options: ADMIN_ANNOUNCEMENT_STATES.map((state) => ({ value: state, label: STATE[state].label })),
  },
  {
    key: "tone",
    label: "Tone",
    type: "multi",
    options: ANNOUNCEMENT_TONES.map((tone) => ({ value: tone, label: TONE_LABELS[tone] })),
  },
  {
    key: "tier",
    label: "Plan",
    type: "multi",
    options: PRICING_TIER_ORDER.map((tier) => ({ value: tier, label: tierName(tier) })),
  },
];

const VIEWS = [
  { name: "All", search: {} },
  { name: "Live and scheduled", search: { state: ["live", "scheduled"] } },
  { name: "Drafts", search: { state: ["draft"] } },
  { name: "Ended", search: { state: ["ended"] } },
];

export function AnnouncementList() {
  const list = useListQuery(adminAnnouncementsListQuery);
  const record = useOpenRecord("/announcements");
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminAnnouncementListOptions(transport, scope, list.query));
  const canManage = useCan("announcements.manage");
  const create = (
    <AnnouncementEditor title="New announcement" trigger={<Button size="sm">New announcement</Button>} />
  );

  return (
    <Page title="Announcements" description="Banners shown in the customer app." actions={create}>
      <FilterBar
        id="announcements"
        list={list}
        searchPlaceholder="Search by title, message or ID"
        filters={FILTERS}
        views={VIEWS}
      />
      <ResourceTable
        id="announcements"
        label="Announcements"
        columns={columns}
        list={list}
        result={result}
        getRowId={(announcement) => announcement.id}
        rowLink={(announcement) => record.link(announcement.id)}
        empty={{
          title: "No announcements yet",
          description: canManage ? "Write one as a draft, then publish it." : "Nothing has been written.",
        }}
      />
      <AnnouncementDrawer id={record.openId} onClose={record.close} />
    </Page>
  );
}
