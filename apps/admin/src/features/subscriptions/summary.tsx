import { Box, Link as ChakraLink } from "@chakra-ui/react";
import { adminSubscriptionSummaryOptions } from "@narriflow/api-client/admin/subscriptions";
import { parseAdminListSearch } from "@narriflow/validators/admin/list";
import { adminSubscriptionsListQuery, type AdminSubscriptionsSummary } from "@narriflow/validators/admin/subscriptions";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "@tanstack/react-router";
import { PartialError } from "../../components/billing/partial-error";
import { type Metric, MetricStrip } from "../../components/metric-strip";
import { formatNumber } from "../../lib/format";
import { matchesView } from "../../lib/saved-views";
import { useAdminApi } from "../../lib/use-admin-api";

/** The preset views; the totals above the list link to the same ones. */
export const VIEWS = {
  all: { name: "All", search: {} },
  active: { name: "Active", search: { providerStatus: ["active"] } },
  attention: { name: "Past due or attention", search: { needsAttention: true } },
  trials: { name: "Free plans and trials", search: { providerStatus: ["trialing"] } },
  cancelling: { name: "Cancelling", search: { cancelAtPeriodEnd: true, providerStatus: ["active", "past_due"] } },
  ending: { name: "Ending in 7 days", search: { endsSoon: true } },
};

interface Total {
  key: keyof AdminSubscriptionsSummary;
  label: string;
  /** What the figure counts. */
  context: string;
  view: { search: Record<string, unknown> };
}

const TOTALS: Total[] = [
  { key: "needsAttention", label: "Needs attention", context: "Payment or billing sync", view: VIEWS.attention },
  { key: "cancelling", label: "Cancelling", context: "At period end", view: VIEWS.cancelling },
  { key: "trialing", label: "Free plans and trials", context: "Not billed yet", view: VIEWS.trials },
  { key: "active", label: "Active paid", context: "Billed by Stripe", view: VIEWS.active },
];

/** Totals over every Workspace, each one the way to its rows. */
export function SubscriptionSummary() {
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminSubscriptionSummaryOptions(transport, scope));
  const raw = useLocation({ select: (location) => location.search as Record<string, unknown> });
  const current = parseAdminListSearch(adminSubscriptionsListQuery, raw);
  if (result.error && !result.data) {
    return <PartialError what="The totals" error={result.error} onRetry={() => void result.refetch()} />;
  }

  const metrics: Metric[] = TOTALS.map(({ key, label, context, view }) => {
    const count = result.data?.[key] ?? 0;
    return {
      id: key,
      label,
      context,
      value: (
        // Stretched over the whole cell, which the wrapper below positions.
        <ChakraLink
          asChild
          color={key === "needsAttention" && count > 0 ? "danger.fg" : "inherit"}
          textDecoration="none"
          _before={{ content: '""', position: "absolute", inset: "0" }}
          // The ring goes round the cell: the figure's own box is clipped by the strip.
          _focus={{ outline: "none" }}
          _focusVisible={{ _before: { outline: "2px solid", outlineColor: "accent.solid", outlineOffset: "-2px" } }}
        >
          <Link
            to="/subscriptions"
            search={parseAdminListSearch(adminSubscriptionsListQuery, view.search) as never}
            // The same test as the views below, so both mark the same one.
            data-current={matchesView(current, view.search) || undefined}
            aria-label={`${label}: ${formatNumber(count)}. Show them`}
          >
            {formatNumber(count)}
          </Link>
        </ChakraLink>
      ),
    };
  });

  return (
    <Box
      css={{
        "& [role=group] > div": { position: "relative" },
        "& [role=group] > div:hover": { background: "var(--chakra-colors-bg-soft)" },
        "& [role=group] > div:has([data-current])": { boxShadow: "inset 0 -2px 0 var(--chakra-colors-accent-solid)" },
      }}
    >
      <MetricStrip label="Subscription totals" metrics={metrics} loading={result.isPending} />
    </Box>
  );
}
