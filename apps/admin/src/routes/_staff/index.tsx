import { adminOverviewSearch } from "@narriflow/validators/admin/metrics";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { GROWTH_METRICS } from "../../features/metrics/growth";
import { OverviewPage } from "../../features/metrics/overview";
import { listSearch } from "../../lib/search";

/** Which growth figure is charted is the screen's own choice; the API never sees it. */
const search = adminOverviewSearch.extend({ metric: z.enum(GROWTH_METRICS).default("mrr") });

export const Route = createFileRoute("/_staff/")({
  validateSearch: listSearch(search),
  component: Overview,
});

function Overview() {
  const state = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <OverviewPage
      {...search.parse(state)}
      onChange={(patch) => void navigate({ search: (previous) => ({ ...previous, ...patch }), replace: true, resetScroll: false })}
    />
  );
}
