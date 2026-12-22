import { Box, Text, VisuallyHidden } from "@chakra-ui/react";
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
import type { FilterDefinition } from "../../components/filters/types";
import { Page } from "../../components/page";
import { RelativeTime } from "../../components/relative-time";
import { createResourceColumns } from "../../components/table/columns";
import { Identity } from "../../components/table/identity";
import { ResourceList } from "../../components/table/resource-list";
import { TONE_STYLE } from "../../components/tone-badge";
import { tierName } from "../../components/workspace-status";
import { formatInstant } from "../../lib/format";
import { useOpenRecord } from "../../lib/open-record";
import { useCan } from "../../lib/staff";
import { useAdminApi } from "../../lib/use-admin-api";
import { useListQuery } from "../../lib/use-list-query";
import { AnnouncementEditor } from "./actions";
import { AnnouncementDrawer } from "./drawer";
import { audienceText, STATE_LABELS, StateMark, TONE_LABELS } from "./labels";
import { runsText } from "./runs";

const column = createResourceColumns<AdminAnnouncementRow>();

/** Only a warning or danger banner is marked: most are information. */
function ToneMark({ tone }: { tone: AdminAnnouncementRow["tone"] }) {
  if (tone === "info") return null;
  const Icon = TONE_STYLE[tone].icon;
  return (
    <Box as="span" color={`${tone}.fg`} flexShrink={0} title={`${TONE_LABELS[tone]} banner`}>
      <Icon size={13} aria-hidden />
      <VisuallyHidden>{TONE_LABELS[tone]} banner</VisuallyHidden>
    </Box>
  );
}

const instant = (value: string | null) => (value ? formatInstant(new Date(value)) : "not set");

const columns = column.columns([
  column.accessor("title", {
    header: "Announcement",
    meta: { lines: 2 },
    cell: (cell) => (
      // Takes what the other columns leave, so its two lines are cut by width.
      <Box maxW={{ md: "210px", xl: "440px", "2xl": "560px" }}>
        <Identity title={cell.getValue()} badge={<ToneMark tone={cell.row.original.tone} />} detail={cell.row.original.body} />
      </Box>
    ),
  }),
  column.accessor("state", { header: "Status", meta: { mobile: "status" }, cell: (cell) => <StateMark state={cell.getValue()} /> }),
  column.accessor("audienceTiers", {
    header: "Audience",
    meta: { mobile: "detail" },
    cell: (cell) => (
      <Text truncate maxW={{ md: "110px", xl: "180px" }} title={audienceText(cell.row.original)}>
        {audienceText(cell.row.original)}
      </Text>
    ),
  }),
  column.accessor("startsAt", {
    header: "Runs",
    meta: { sortField: "startsAt", mobile: "detail" },
    cell: (cell) => {
      const { startsAt, endsAt } = cell.row.original;
      return (
        <Text whiteSpace={{ md: "nowrap" }} title={`Starts ${instant(startsAt)}. Ends ${instant(endsAt)}.`}>
          {runsText(cell.row.original)}
        </Text>
      );
    },
  }),
  column.accessor("updatedAt", {
    header: "Updated",
    meta: { sortField: "updatedAt" },
    cell: (cell) => <RelativeTime value={cell.getValue()} />,
  }),
  column.accessor("tone", { header: "Tone", meta: { hidden: true }, cell: (cell) => TONE_LABELS[cell.getValue()] }),
  column.accessor("dismissible", { header: "Dismissible", meta: { hidden: true }, cell: (cell) => (cell.getValue() ? "Yes" : "No") }),
]);

const FILTERS: FilterDefinition[] = [
  {
    key: "state",
    label: "Status",
    type: "multi",
    options: ADMIN_ANNOUNCEMENT_STATES.map((state) => ({ value: state, label: STATE_LABELS[state] })),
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
  { name: "Live", search: { state: ["live"] } },
  { name: "Scheduled", search: { state: ["scheduled"] } },
  { name: "Drafts", search: { state: ["draft"] } },
  { name: "Ended", search: { state: ["ended"] } },
  { name: "Live and scheduled", search: { state: ["live", "scheduled"] } },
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
    <Page title="Announcements" actions={create}>
      <ResourceList
        id="announcements"
        label="Announcements"
        columns={columns}
        list={list}
        result={result}
        searchPlaceholder="Title, message or ID"
        filters={FILTERS}
        views={VIEWS}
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
