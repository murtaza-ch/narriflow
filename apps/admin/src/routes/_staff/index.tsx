import { adminOverviewSearch } from "@narriflow/validators/admin/metrics";
import { createFileRoute } from "@tanstack/react-router";
import { OverviewPage } from "../../features/metrics/overview";
import { listSearch } from "../../lib/search";

export const Route = createFileRoute("/_staff/")({
  validateSearch: listSearch(adminOverviewSearch),
  component: Overview,
});

function Overview() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <OverviewPage
      {...adminOverviewSearch.parse(search)}
      onChange={(patch) => void navigate({ search: (previous) => ({ ...previous, ...patch }), replace: true, resetScroll: false })}
    />
  );
}
