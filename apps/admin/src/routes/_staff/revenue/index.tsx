import { adminRevenueSearch } from "@narriflow/validators/admin/metrics";
import { createFileRoute } from "@tanstack/react-router";
import { RevenuePage } from "../../../features/metrics/revenue";
import { listSearch } from "../../../lib/search";

export const Route = createFileRoute("/_staff/revenue/")({
  validateSearch: listSearch(adminRevenueSearch),
  component: Revenue,
});

function Revenue() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <RevenuePage
      {...adminRevenueSearch.parse(search)}
      onChange={(patch) => void navigate({ search: (previous) => ({ ...previous, ...patch }), replace: true, resetScroll: false })}
    />
  );
}
