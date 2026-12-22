import { adminAnnouncementsListQuery } from "@narriflow/validators/admin/announcements";
import { createFileRoute } from "@tanstack/react-router";
import { AnnouncementList } from "../../../features/announcements/list";
import { listSearchWithRecord } from "../../../lib/open-record";

export const Route = createFileRoute("/_staff/announcements/")({
  validateSearch: listSearchWithRecord(adminAnnouncementsListQuery),
  component: AnnouncementList,
});
