import { adminFlagsListQuery } from "@narriflow/validators/admin/flags";
import { createFileRoute } from "@tanstack/react-router";
import { FlagList } from "../../../features/flags/list";
import { listSearchWithRecord } from "../../../lib/open-record";

export const Route = createFileRoute("/_staff/flags/")({
  validateSearch: listSearchWithRecord(adminFlagsListQuery),
  component: FlagList,
});
