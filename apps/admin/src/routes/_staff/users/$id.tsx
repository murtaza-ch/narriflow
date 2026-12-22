import { createFileRoute, Outlet } from "@tanstack/react-router";
import { UserDetail } from "../../../features/users/detail";

export const Route = createFileRoute("/_staff/users/$id")({
  component: UserLayout,
});

function UserLayout() {
  const { id } = Route.useParams();
  return (
    <UserDetail id={id}>
      <Outlet />
    </UserDetail>
  );
}
