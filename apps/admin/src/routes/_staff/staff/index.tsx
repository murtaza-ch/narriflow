import { adminStaffListQuery } from "@narriflow/validators/admin/staff";
import { createFileRoute } from "@tanstack/react-router";
import { StaffList } from "../../../features/staff/list";
import { listSearch } from "../../../lib/search";

export const Route = createFileRoute("/_staff/staff/")({
  validateSearch: listSearch(adminStaffListQuery),
  component: StaffList,
});
