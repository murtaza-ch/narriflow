/** The catalog as the code defines it, with what the database and environment add. Read only. */
import { Box, Flex, Stack, Table, Text } from "@chakra-ui/react";
import { adminPlanFactsOptions } from "@narriflow/api-client/admin/plans";
import { Bone } from "@narriflow/ui/components/page-loading";
import { SegmentedControl } from "@narriflow/ui/components/segmented-control";
import {
  BUSINESS_ADDITIONAL_SEAT_PRICE_CENTS,
  PLAN_CATALOG,
  planComparison,
  PRICING_TIER_ORDER,
  type PricingTier,
} from "@narriflow/validators";
import type { AdminPlanFacts } from "@narriflow/validators/admin/plans";
import { useQuery } from "@tanstack/react-query";
import { Check, Minus } from "lucide-react";
import { type ReactNode, useState } from "react";
import { PartialError } from "../../components/billing/partial-error";
import { Panel } from "../../components/panel";
import { StatusText, ToneBadge } from "../../components/tone-badge";
import { formatMoney, formatNumber } from "../../lib/format";
import { useAdminApi } from "../../lib/use-admin-api";

/** What a cell needs while the facts load, and when they could not be read. */
interface Facts {
  data: AdminPlanFacts | undefined;
  loading: boolean;
}

interface Row {
  label: string;
  cell(tier: PricingTier, facts: Facts): ReactNode;
}

const none = (
  <Text as="span" color="fg.subtle" aria-label="Not applicable">
    —
  </Text>
);

const fromFacts = (facts: Facts, show: (data: AdminPlanFacts) => ReactNode) =>
  facts.data ? show(facts.data) : facts.loading ? <Bone h="3" w="12" /> : none;

const seatPrice = (interval: "monthly" | "annual") => formatMoney(BUSINESS_ADDITIONAL_SEAT_PRICE_CENTS[interval]);

/** What the catalog's feature table does not say: trials, seats and whether Stripe can sell the plan. */
const BILLING_ROWS: Row[] = [
  {
    label: "Extra seat",
    cell: (tier) =>
      tier === "business" ? (
        <>
          {seatPrice("monthly")} a month, {seatPrice("annual")} a year
        </>
      ) : (
        none
      ),
  },
  {
    label: "On trial now",
    cell: (tier, facts) =>
      tier === "free"
        ? none
        : fromFacts(facts, (data) => formatNumber(data.tiers.find((row) => row.tier === tier)?.trialing ?? 0)),
  },
  {
    label: "Prices in Stripe",
    cell: (tier, facts) => (tier === "free" ? none : fromFacts(facts, (data) => <Prices data={data} tier={tier} />)),
  },
];

function Prices({ data, tier }: { data: AdminPlanFacts; tier: PricingTier }) {
  const missing = data.prices
    .filter((price) => price.tier === tier && !price.configured)
    .map((price) => price.seat ? `Extra seat, ${price.interval}` : price.interval);
  return missing.length === 0 ? (
    <StatusText>Configured</StatusText>
  ) : (
    // The names go below the badge: a plan's column is too narrow for both on one line.
    <Stack gap="1" align="flex-start">
      <ToneBadge tone="warning">Missing price</ToneBadge>
      <Text fontSize="12px" lineHeight="16px" color="fg.muted">
        {missing.join(", ")}
      </Text>
    </Stack>
  );
}

const GROUPS: { title: string; rows: Row[] }[] = [
  { title: "Billing", rows: BILLING_ROWS },
  ...planComparison().map((group) => ({
    title: group.title,
    rows: group.rows.map((row) => ({
      label: row.label,
      cell: (tier: PricingTier) => <Value value={row.values[tier]} />,
    })),
  })),
];

function Value({ value }: { value: string | boolean }) {
  if (typeof value === "string") return <Text as="span">{value}</Text>;
  const Icon = value ? Check : Minus;
  return (
    <Box as="span" display="inline-flex" verticalAlign="middle" color={value ? "fg" : "fg.subtle"}>
      <Icon size={15} aria-label={value ? "Included" : "Not included"} role="img" />
    </Box>
  );
}

/** Price and who is on it: the head of a plan's column. */
function PlanHead({ tier, facts }: { tier: PricingTier; facts: Facts }) {
  const plan = PLAN_CATALOG[tier];
  const counts = facts.data?.tiers.find((row) => row.tier === tier);
  return (
    <Stack gap="0.5" align="flex-start" textAlign="start">
      <Text fontSize="14px" lineHeight="20px" fontWeight="600" color="fg">
        {plan.name}
      </Text>
      <Flex align="baseline" gap="1" wrap="wrap" color="fg">
        <Text fontSize="22px" lineHeight="28px" fontWeight="600" letterSpacing="-0.02em" fontVariantNumeric="tabular-nums">
          {formatMoney(plan.monthlyPriceCents)}
        </Text>
        {plan.monthlyPriceCents ? (
          <Text fontSize="12px" color="fg.muted" fontWeight="400">
            a month
          </Text>
        ) : null}
      </Flex>
      <Text fontSize="12px" lineHeight="16px" color="fg.muted" fontWeight="400">
        {plan.annualPriceCents ? `${formatMoney(plan.annualPriceCents)} a year` : "No charge"}
      </Text>
      <Box mt="1.5" fontSize="12px" lineHeight="16px" fontWeight="400" minH="4" color="fg">
        {tier === "free" ? null : counts ? (
          <>
            <Box as="span" whiteSpace="nowrap">
              {formatNumber(counts.subscribers)} paying ·
            </Box>{" "}
            <Box as="span" whiteSpace="nowrap">
              {formatMoney(Math.round(counts.estimatedMrrUsd * 100))} MRR
            </Box>
          </>
        ) : facts.loading ? (
          <Bone h="3" w="24" />
        ) : null}
      </Box>
    </Stack>
  );
}

/** Stays in view while the rows scroll. The rule is a shadow: a collapsed border does not stick. */
const HEAD = {
  position: "sticky",
  top: "var(--admin-sticky-top, 0px)",
  zIndex: 2,
  bg: "bg.panel",
  borderBottomWidth: "0",
  boxShadow: "inset 0 -1px 0 var(--chakra-colors-border-subtle)",
} as const;

export function PlanCatalog() {
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminPlanFactsOptions(transport, scope));
  const facts: Facts = { data: result.data, loading: result.isPending };
  // A phone shows one plan's column at a time.
  const [picked, setPicked] = useState<PricingTier>("pro");
  const column = (tier: PricingTier) => (tier === picked ? undefined : { base: "none", md: "table-cell" });
  const readOnly = "Plans are defined in code. Read only. MRR is an estimate at list price.";

  return (
    <Stack gap="4">
      {result.error && !result.data ? (
        <PartialError what="Subscriber counts and Stripe prices" error={result.error} onRetry={() => void result.refetch()} />
      ) : null}
      <Panel label="Plans compared" flush>
        <Box display={{ base: "block", md: "none" }} px="4" pt="4">
          <SegmentedControl
            aria-label="Plan to show"
            value={picked}
            items={PRICING_TIER_ORDER.map((tier) => ({ value: tier, label: PLAN_CATALOG[tier].name }))}
            onValueChange={(tier) => setPicked(tier as PricingTier)}
          />
          <Text fontSize="12px" lineHeight="16px" color="fg.muted" mt="3">
            {readOnly}
          </Text>
        </Box>
        <Table.Root
          size="sm"
          fontSize="13px"
          lineHeight="20px"
          tableLayout="fixed"
          css={{
            "& th, & td": { paddingInline: { base: "12px", md: "8px", xl: "12px" } },
            "& th:first-of-type": { paddingInlineStart: "16px" },
            "& tbody tr:last-of-type > *": { borderBottomWidth: "0" },
          }}
        >
          <Table.Caption srOnly>Prices, limits and features by plan</Table.Caption>
          <Table.Header>
            <Table.Row bg="transparent">
              <Table.ColumnHeader
                w={{ base: "55%", md: "28%", xl: "32%" }}
                verticalAlign="bottom"
                py="3"
                fontSize="12px"
                lineHeight="16px"
                fontWeight="400"
                color="fg.muted"
                {...HEAD}
              >
                <Box display={{ base: "none", md: "block" }} maxW="28ch">
                  {readOnly}
                </Box>
              </Table.ColumnHeader>
              {PRICING_TIER_ORDER.map((tier) => (
                <Table.ColumnHeader key={tier} verticalAlign="top" py="3" display={column(tier)} {...HEAD}>
                  <PlanHead tier={tier} facts={facts} />
                </Table.ColumnHeader>
              ))}
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {GROUPS.flatMap((group) => [
              // One cell per column, not `colSpan`: spanning hidden columns would squeeze a phone's.
              <Table.Row key={group.title} bg="transparent">
                <Table.ColumnHeader
                  scope="row"
                  h="11"
                  pt="4"
                  pb="1.5"
                  verticalAlign="bottom"
                  fontSize="13px"
                  fontWeight="600"
                  color="fg"
                >
                  {group.title}
                </Table.ColumnHeader>
                {PRICING_TIER_ORDER.map((tier) => (
                  <Table.Cell key={tier} display={column(tier)} />
                ))}
              </Table.Row>,
              ...group.rows.map((row) => (
                <Table.Row key={`${group.title}-${row.label}`} bg="transparent" _hover={{ bg: "bg.soft" }}>
                  <Table.Cell as="th" scope="row" h="9" py="1.5" textAlign="start" fontWeight="400" color="fg.muted">
                    {row.label}
                  </Table.Cell>
                  {PRICING_TIER_ORDER.map((tier) => (
                    <Table.Cell key={tier} h="9" py="1.5" fontVariantNumeric="tabular-nums" display={column(tier)}>
                      {row.cell(tier, facts)}
                    </Table.Cell>
                  ))}
                </Table.Row>
              )),
            ])}
          </Table.Body>
        </Table.Root>
      </Panel>
    </Stack>
  );
}
