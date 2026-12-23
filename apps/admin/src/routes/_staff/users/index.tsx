import { adminUsersListQuery } from "@narriflow/validators/admin/users";
import { createFileRoute } from "@tanstack/react-router";
import { UserList } from "../../../features/users/list";
import { listSearch } from "../../../lib/search";

export const Route = createFileRoute("/_staff/users/")({
  validateSearch: listSearch(adminUsersListQuery),
  component: UserList,
});
